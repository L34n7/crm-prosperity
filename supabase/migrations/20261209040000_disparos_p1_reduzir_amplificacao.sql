-- P1: evitar trabalho sem efeito e busca de telefone por toda a empresa.
set local lock_timeout = '3s';
create index if not exists idx_contatos_empresa_telefone_digitos
on public.contatos (empresa_id, (regexp_replace(coalesce(telefone, ''), '[^0-9]', '', 'g')));

CREATE OR REPLACE FUNCTION public.estender_cooldown_numero_invalido_131026()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_telefone text;
  v_referencia timestamptz;
begin
  if new.status <> 'falha' or new.erro_codigo_meta is distinct from 131026 then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and old.status = 'falha'
     and old.erro_codigo_meta = 131026 then
    return new;
  end if;

  v_telefone := regexp_replace(
    coalesce(new.telefone_normalizado, new.numero, ''),
    '[^0-9]',
    '',
    'g'
  );

  if char_length(v_telefone) < 10 then
    return new;
  end if;

  v_referencia := coalesce(new.processed_at, new.updated_at, now());

  update public.whatsapp_disparo_cooldowns c
  set
    expira_em = v_referencia + interval '24 hours',
    ativo = true,
    contato_id = coalesce(new.contato_id, c.contato_id),
    integracao_whatsapp_id = new.integracao_whatsapp_id,
    campanha_id = new.campanha_id,
    item_id = new.id,
    mensagem_externa_id = coalesce(new.message_id, c.mensagem_externa_id),
    erro_codigo_meta = 131026,
    ultima_ocorrencia_em = v_referencia,
    metadata_json =
      (coalesce(c.metadata_json, '{}'::jsonb) - 'cooldown_dias') ||
      jsonb_build_object(
        'cooldown_horas', 24,
        'politica', 'numero_invalido_131026_24h_revisao',
        'erro', new.erro,
        'ultima_campanha_id', new.campanha_id,
        'ultimo_item_id', new.id
      ),
    updated_at = now()
  where c.empresa_id = new.empresa_id
    and c.telefone_normalizado = v_telefone
    and c.motivo = 'meta_131026'
    and c.ativo = true;

  update public.contatos contato
  set
    telefone_revisar = true,
    updated_at = now()
  where contato.empresa_id = new.empresa_id
    and contato.telefone_revisar is distinct from true
    and (
      (new.contato_id is not null and contato.id = new.contato_id)
      or regexp_replace(
        coalesce(contato.telefone, ''),
        '[^0-9]',
        '',
        'g'
      ) = v_telefone
    );

  return new;
end;
$function$
;

-- A função de reserva não altera nenhuma tabela nos estados pendente/processando.
create or replace trigger trg_sincronizar_whatsapp_meta_reserva_item_insert
after insert on public.whatsapp_disparo_itens for each row
when (new.status in ('falha','cancelado','enviado'))
execute function public.sincronizar_whatsapp_meta_reserva_por_item();

create or replace trigger trg_sincronizar_whatsapp_meta_reserva_item_update
after update of status, erro_codigo_meta, metadata_json, processed_at on public.whatsapp_disparo_itens
for each row when (
  new.status in ('falha','cancelado','enviado')
  and (new.status is distinct from 'cancelado' or old.status not in ('pendente','processando')
       or (new.metadata_json->>'cancelamento_campanha_seguro') is distinct from 'true')
)
execute function public.sincronizar_whatsapp_meta_reserva_por_item();

create or replace trigger trg_limpar_revisao_telefone_apos_disparo_enviado
after insert or update of status on public.whatsapp_disparo_itens for each row
when (new.status='enviado')
execute function public.limpar_revisao_telefone_apos_disparo_enviado();

create or replace trigger trg_z_estender_cooldown_numero_invalido_131026
after insert or update of status, erro_codigo_meta on public.whatsapp_disparo_itens for each row
when (new.status='falha' and new.erro_codigo_meta=131026)
execute function public.estender_cooldown_numero_invalido_131026();

-- Status repetido sem mudança material não produz nova versão MVCC.
CREATE OR REPLACE FUNCTION public.registrar_whatsapp_pricing_status_evento(p_empresa_id uuid, p_integracao_id uuid, p_phone_number_id text, p_mensagem_externa_id text, p_recipient_id text, p_status_meta text, p_event_at timestamp with time zone, p_pricing_category text, p_pricing_type text, p_pricing_model text, p_pricing_billable boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_status text := lower(coalesce(p_status_meta, ''));
  v_rank smallint;
  v_delivery_at timestamptz;
begin
  if nullif(trim(p_phone_number_id), '') is null
     or nullif(trim(p_mensagem_externa_id), '') is null
     or p_empresa_id is null then
    return;
  end if;

  v_rank := case v_status
    when 'sent' then 1
    when 'enviada' then 1
    when 'delivered' then 2
    when 'entregue' then 2
    when 'read' then 3
    when 'lida' then 3
    when 'failed' then 4
    when 'falha' then 4
    else 1
  end;

  v_delivery_at := case
    when v_status in ('delivered','entregue','read','lida')
      then coalesce(p_event_at, now())
    else null
  end;

  insert into public.whatsapp_pricing_status_eventos (
    empresa_id,
    integracao_whatsapp_id,
    phone_number_id,
    mensagem_externa_id,
    recipient_id,
    status_meta,
    status_rank,
    pricing_category,
    pricing_type,
    pricing_model,
    pricing_billable,
    delivered_at,
    last_event_at,
    updated_at
  ) values (
    p_empresa_id,
    p_integracao_id,
    trim(p_phone_number_id),
    trim(p_mensagem_externa_id),
    nullif(trim(coalesce(p_recipient_id, '')), ''),
    coalesce(nullif(v_status, ''), 'enviada'),
    v_rank,
    p_pricing_category,
    p_pricing_type,
    p_pricing_model,
    p_pricing_billable,
    v_delivery_at,
    coalesce(p_event_at, now()),
    now()
  )
  on conflict (phone_number_id, mensagem_externa_id) do update
  set empresa_id = excluded.empresa_id,
      integracao_whatsapp_id = coalesce(excluded.integracao_whatsapp_id, public.whatsapp_pricing_status_eventos.integracao_whatsapp_id),
      recipient_id = coalesce(excluded.recipient_id, public.whatsapp_pricing_status_eventos.recipient_id),
      status_meta = case
        when excluded.status_rank >= public.whatsapp_pricing_status_eventos.status_rank
          then excluded.status_meta
        else public.whatsapp_pricing_status_eventos.status_meta
      end,
      status_rank = greatest(public.whatsapp_pricing_status_eventos.status_rank, excluded.status_rank),
      pricing_category = coalesce(excluded.pricing_category, public.whatsapp_pricing_status_eventos.pricing_category),
      pricing_type = coalesce(excluded.pricing_type, public.whatsapp_pricing_status_eventos.pricing_type),
      pricing_model = coalesce(excluded.pricing_model, public.whatsapp_pricing_status_eventos.pricing_model),
      pricing_billable = coalesce(excluded.pricing_billable, public.whatsapp_pricing_status_eventos.pricing_billable),
      delivered_at = case
        when public.whatsapp_pricing_status_eventos.delivered_at is null then excluded.delivered_at
        when excluded.delivered_at is null then public.whatsapp_pricing_status_eventos.delivered_at
        else least(public.whatsapp_pricing_status_eventos.delivered_at, excluded.delivered_at)
      end,
      last_event_at = greatest(public.whatsapp_pricing_status_eventos.last_event_at, excluded.last_event_at),
      updated_at = now()
  where public.whatsapp_pricing_status_eventos.empresa_id is distinct from excluded.empresa_id
     or (excluded.integracao_whatsapp_id is not null and public.whatsapp_pricing_status_eventos.integracao_whatsapp_id is distinct from excluded.integracao_whatsapp_id)
     or (excluded.recipient_id is not null and public.whatsapp_pricing_status_eventos.recipient_id is distinct from excluded.recipient_id)
     or excluded.status_rank > public.whatsapp_pricing_status_eventos.status_rank
     or (excluded.status_rank = public.whatsapp_pricing_status_eventos.status_rank and public.whatsapp_pricing_status_eventos.status_meta is distinct from excluded.status_meta)
     or (excluded.pricing_category is not null and public.whatsapp_pricing_status_eventos.pricing_category is distinct from excluded.pricing_category)
     or (excluded.pricing_type is not null and public.whatsapp_pricing_status_eventos.pricing_type is distinct from excluded.pricing_type)
     or (excluded.pricing_model is not null and public.whatsapp_pricing_status_eventos.pricing_model is distinct from excluded.pricing_model)
     or (excluded.pricing_billable is not null and public.whatsapp_pricing_status_eventos.pricing_billable is distinct from excluded.pricing_billable)
     or (excluded.delivered_at is not null and (public.whatsapp_pricing_status_eventos.delivered_at is null or excluded.delivered_at < public.whatsapp_pricing_status_eventos.delivered_at))
     or public.whatsapp_pricing_status_eventos.last_event_at is null
     or excluded.last_event_at > public.whatsapp_pricing_status_eventos.last_event_at;
end;
$function$
;
