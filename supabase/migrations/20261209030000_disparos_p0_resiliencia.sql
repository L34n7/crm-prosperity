-- Fase P0: proteger a fronteira de envio externo e reduzir conflito com FK.
alter table public.whatsapp_disparo_itens add column if not exists meta_envio_iniciado_em timestamptz;

CREATE OR REPLACE FUNCTION public.processar_conversa_expirada_id(p_conversa_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_conversa public.conversas%rowtype;
  v_agora timestamptz := clock_timestamp();
begin
  select *
    into v_conversa
    from public.conversas
   where id = p_conversa_id
   for no key update;

  if not found then
    return false;
  end if;

  if v_conversa.status not in (
    'aberta',
    'bot',
    'fila',
    'em_atendimento',
    'aguardando_cliente'
  ) then
    return false;
  end if;

  if v_conversa.window_expires_at is null
     or v_conversa.window_expires_at > v_agora
     or (
       v_conversa.atendimento_humano_ate is not null
       and v_conversa.atendimento_humano_ate > v_agora
     )
  then
    return false;
  end if;

  update public.conversas
     set status = 'encerrado_24h',
         bot_ativo = false,
         responsavel_id = null,
         aguardando_atendente = false,
         agente_ia_id = null,
         agente_ia_protocolo_id = null,
         agente_ia_fallback_ativo = false,
         atendimento_humano_ate = null,
         closed_at = v_agora,
         updated_at = v_agora
   where id = v_conversa.id
     and empresa_id = v_conversa.empresa_id;

  update public.conversa_protocolos
     set ativo = false,
         closed_at = v_agora,
         updated_at = v_agora
   where empresa_id = v_conversa.empresa_id
     and conversa_id = v_conversa.id
     and ativo = true;

  update public.automacao_execucoes
     set status = 'cancelado',
         finished_at = v_agora,
         updated_at = v_agora,
         metadata_json =
           coalesce(metadata_json, '{}'::jsonb)
           || jsonb_build_object('motivo_cancelamento', 'janela_24h_expirada')
   where empresa_id = v_conversa.empresa_id
     and conversa_id = v_conversa.id
     and status in ('rodando', 'aguardando', 'pausado');

  insert into public.mensagens (
    empresa_id,
    conversa_id,
    remetente_tipo,
    conteudo,
    tipo_mensagem,
    origem,
    status_envio,
    created_at,
    updated_at
  )
  values (
    v_conversa.empresa_id,
    v_conversa.id,
    'sistema',
    'Conversa encerrada automaticamente porque a janela de 24 horas do WhatsApp expirou sem nova resposta do cliente.',
    'texto',
    'automatica',
    'lida',
    v_agora,
    v_agora
  );

  return true;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reivindicar_whatsapp_disparo_itens(p_limite integer DEFAULT 10, p_lock_timeout_minutos integer DEFAULT 5, p_apenas_sem_qstash boolean DEFAULT false)
 RETURNS SETOF whatsapp_disparo_itens
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_limite integer := least(greatest(coalesce(p_limite, 10), 1), 100);
  v_timeout integer := least(greatest(coalesce(p_lock_timeout_minutos, 5), 1), 60);
  v_lock_expirado timestamptz := now() - make_interval(mins => v_timeout);
begin
  if not public.whatsapp_disparo_autorizar_fila('fallback') then return; end if;
  v_limite := 1;
  update public.whatsapp_disparo_itens i
  set
    status = 'pendente',
    locked_at = null,
    next_attempt_at = now() + interval '30 seconds',
    erro = coalesce(i.erro, 'Lock de processamento expirado. Item liberado para nova tentativa.'),
    updated_at = now()
  from public.whatsapp_disparo_campanhas c
  where i.campanha_id = c.id
    and i.status = 'processando'
    and i.locked_at < v_lock_expirado
    and i.tentativas = 0
    and i.meta_envio_iniciado_em is null
    and i.message_id is null
    and c.status in ('pendente', 'enviando')
    and i.tentativas < i.max_tentativas;

  perform public.cancelar_itens_numero_invalido_em_cooldown(null);

  return query
    with candidatos as (
      select i.id
      from public.whatsapp_disparo_itens i
      join public.whatsapp_disparo_campanhas c on c.id = i.campanha_id
      where i.status = 'pendente'
        and i.meta_envio_iniciado_em is null
        and i.message_id is null
        and not exists(select 1 from public.whatsapp_disparos_logs log where log.item_disparo_id=i.id)
        and coalesce(i.next_attempt_at, i.created_at) <= now()
        and i.tentativas < i.max_tentativas
        and c.status in ('pendente', 'enviando')
        and (
          not p_apenas_sem_qstash
          or i.qstash_message_id is null
        )
      order by i.next_attempt_at asc, i.created_at asc
      limit v_limite
      for update of i skip locked
    ),
    atualizados as (
      update public.whatsapp_disparo_itens i
      set
        status = 'processando',
        tentativas = i.tentativas + 1,
        locked_at = now(),
        updated_at = now()
      from candidatos c
      where i.id = c.id
      returning i.*
    ),
    campanhas_atualizadas as (
      update public.whatsapp_disparo_campanhas c
      set
        status = 'enviando',
        started_at = coalesce(c.started_at, now()),
        updated_at = now()
      from (select distinct campanha_id from atualizados) a
      where c.id = a.campanha_id
        and c.status = 'pendente'
      returning c.id
    )
    select a.*
    from atualizados a
    left join campanhas_atualizadas c on c.id = a.campanha_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reivindicar_whatsapp_disparo_item(p_item_id uuid)
 RETURNS SETOF whatsapp_disparo_itens
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_bloqueio text;
begin
  if not public.whatsapp_disparo_autorizar_fila('item') then return; end if;

  select case
    when bool_or(c.motivo='meta_131026') then '131026'
    when bool_or(c.erro_codigo_meta=131048) then '131048'
    else null
  end
  into v_bloqueio
  from public.whatsapp_disparo_itens i
  join public.whatsapp_disparo_cooldowns c
    on c.empresa_id=i.empresa_id
   and c.telefone_normalizado=regexp_replace(coalesce(i.telefone_normalizado,i.numero,''),'[^0-9]','','g')
   and c.ativo=true
   and c.expira_em>now()
   and (c.motivo='meta_131026' or c.erro_codigo_meta=131048)
  where i.id=p_item_id and i.status='pendente';

  if v_bloqueio is not null then
    update public.whatsapp_disparo_itens i
    set status='cancelado',
        erro=case when v_bloqueio='131026'
          then 'Envio bloqueado por 24 horas: o numero esta marcado para revisao apos erro 131026 da Meta.'
          else 'Envio bloqueado: este contato esta em pausa de 12 horas apos rate limit 131048 da Meta.' end,
        locked_at=null, processed_at=now(), updated_at=now(),
        metadata_json=coalesce(i.metadata_json,'{}'::jsonb) ||
          case when v_bloqueio='131026'
            then jsonb_build_object('motivo_cancelamento','numero_invalido_131026_cooldown_24h','cooldown_escopo','contato','contato_em_revisao',true,'cancelado_antes_envio_meta',true,'cancelado_em',now())
            else jsonb_build_object('motivo_cancelamento','rate_limit_131048_cooldown_12h','cooldown_escopo','contato','cancelado_antes_envio_meta',true,'cancelado_em',now()) end
    where i.id=p_item_id and i.status='pendente';
    return;
  end if;

  return query
    with candidato as (
      select item.id
      from public.whatsapp_disparo_itens item
      join public.whatsapp_disparo_campanhas campanha on campanha.id=item.campanha_id
      where item.id=p_item_id
        and item.meta_envio_iniciado_em is null
        and item.message_id is null
        and not exists(select 1 from public.whatsapp_disparos_logs log where log.item_disparo_id=item.id)
        and ((item.status='pendente' and coalesce(item.next_attempt_at,item.created_at)<=now())
          or (item.status='processando' and item.locked_at<now()-interval '5 minutes'
            and item.message_id is null
            and not exists(select 1 from public.whatsapp_disparos_logs log where log.item_disparo_id=item.id)))
        and item.tentativas<item.max_tentativas
        and campanha.status in ('pendente','enviando')
      limit 1 for update of item skip locked
    ), atualizado as (
      update public.whatsapp_disparo_itens item
      set status='processando',tentativas=item.tentativas+1,locked_at=now(),
          erro=case when item.status='processando' then coalesce(item.erro,'Lock órfão recuperado automaticamente para nova tentativa.') else item.erro end,
          updated_at=now()
      from candidato where item.id=candidato.id returning item.*
    ), campanha_atualizada as (
      update public.whatsapp_disparo_campanhas campanha
      set status='enviando',started_at=coalesce(campanha.started_at,now()),updated_at=now()
      from (select distinct campanha_id from atualizado) atualizados
      where campanha.id=atualizados.campanha_id and campanha.status='pendente'
      returning campanha.id
    )
    select atualizado.* from atualizado
    left join campanha_atualizada on campanha_atualizada.id=atualizado.campanha_id;
end; $function$
;

-- Recuperação limitada, transacional e idempotente; nunca repetir uma chamada Meta incerta.
create or replace function public.reconciliar_itens_orfaos_disparo(p_campanha_id uuid)
returns integer language plpgsql set search_path = public, pg_temp as $$
declare
  v_item public.whatsapp_disparo_itens%rowtype;
  v_log public.whatsapp_disparos_logs%rowtype;
  v_total integer := 0;
begin
  for v_item in
    select i.* from public.whatsapp_disparo_itens i
    join public.whatsapp_disparo_campanhas c on c.id=i.campanha_id and c.empresa_id=i.empresa_id
    where i.campanha_id=p_campanha_id and c.status in ('pendente','enviando')
      and ((i.status='processando' and i.locked_at < now()-interval '5 minutes')
        or (i.status='pendente' and exists(select 1 from public.whatsapp_disparos_logs l where l.item_disparo_id=i.id and l.empresa_id=i.empresa_id)))
      and (i.meta_envio_iniciado_em is null or exists (
        select 1 from public.whatsapp_disparos_logs l where l.item_disparo_id=i.id and l.empresa_id=i.empresa_id
      ))
    order by i.locked_at, i.id limit 10 for update of i skip locked
  loop
    select l.* into v_log from public.whatsapp_disparos_logs l
      where l.item_disparo_id=v_item.id and l.empresa_id=v_item.empresa_id
        and l.campanha_disparo_id=v_item.campanha_id and l.integracao_whatsapp_id=v_item.integracao_whatsapp_id
      order by l.created_at desc, l.id desc limit 1;
    if found then
      if v_log.status='falha' or (v_log.status='sucesso' and v_log.message_id is not null) then
        update public.whatsapp_disparo_itens set
          status=case when v_log.status='falha' then 'falha' else 'enviado' end,
          message_id=v_log.message_id, status_http=v_log.status_http,
          erro=v_log.erro, erro_codigo_meta=case when coalesce(v_log.meta_response->'error'->>'code',v_log.metadata_json->>'erro_codigo_meta','') ~ '^[0-9]{1,9}$'
            then coalesce(v_log.meta_response->'error'->>'code',v_log.metadata_json->>'erro_codigo_meta')::integer else null end,
          meta_response=v_log.meta_response, contato_id=v_log.contato_id, conversa_id=v_log.conversa_id,
          conversa_protocolo_id=v_log.conversa_protocolo_id, locked_at=null, processed_at=now(), updated_at=now()
        where id=v_item.id and status=v_item.status;
        v_total:=v_total+1;
      end if;
    elsif v_item.meta_envio_iniciado_em is null and v_item.message_id is null and v_item.tentativas<v_item.max_tentativas then
      update public.whatsapp_disparo_itens set status='pendente', locked_at=null, next_attempt_at=now(), updated_at=now(),
        erro='Lock órfão recuperado automaticamente pelo watchdog.' where id=v_item.id and status='processando';
      v_total:=v_total+1;
    end if;
  end loop;
  return v_total;
end;
$$;
revoke all on function public.reconciliar_itens_orfaos_disparo(uuid) from public, anon, authenticated;
grant execute on function public.reconciliar_itens_orfaos_disparo(uuid) to service_role;
