-- O estado interno 'reserva' representa um item ainda não ativado.
alter table public.whatsapp_disparo_itens
  drop constraint if exists whatsapp_disparo_itens_status_check;
alter table public.whatsapp_disparo_itens
  add constraint whatsapp_disparo_itens_status_check
  check (status = any(array[
    'pendente','processando','enviado','falha','cancelado','reserva'
  ]::text[])) not valid;
alter table public.whatsapp_disparo_itens
  validate constraint whatsapp_disparo_itens_status_check;

create index if not exists whatsapp_disparo_itens_reserva_fila_idx
  on public.whatsapp_disparo_itens(campanha_id, created_at, id)
  where status = 'reserva';

create or replace function public.ativar_contatos_reserva_disparo(p_campanha_id uuid)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_campanha public.whatsapp_disparo_campanhas%rowtype;
  v_resumo public.whatsapp_disparo_contadores%rowtype;
  v_modelo text;
  v_meta integer;
  v_expira timestamptz;
  v_deficit integer;
  v_item public.whatsapp_disparo_itens%rowtype;
  v_phone_number_id text;
  v_reserva record;
  v_ids uuid[] := array[]::uuid[];
  v_ativados integer := 0;
  -- variáveis do modelo legado
  v_candidatos jsonb; v_candidato jsonb; v_cursor integer; v_tamanho integer;
  v_alvo integer; v_ativos integer; v_falhas_aptas integer; v_permitidos integer;
  v_numero text; v_reserva_legado record;
begin
  select * into v_campanha from public.whatsapp_disparo_campanhas where id=p_campanha_id for update;
  if not found then return 0; end if;
  v_modelo := coalesce(v_campanha.metadata_json->>'contingencia_modelo','legado');
  -- Fila única: sem throttle de 60s; continua respeitando a suspensão global.
  if v_modelo='fila_unica' then
    if not public.whatsapp_disparo_autorizar_fila('item') then return 0; end if;
  elsif not public.whatsapp_disparo_autorizar_fila('reservas') then return 0;
  end if;

  if v_modelo = 'fila_unica' then
    if coalesce(v_campanha.metadata_json->>'contingencia_reserva_ativa','false') <> 'true'
      or coalesce(v_campanha.limite_meta,0) <= 0
      or v_campanha.status not in ('pendente','enviando','concluida') then
      return 0;
    end if;

    v_expira := nullif(v_campanha.metadata_json->>'contingencia_expira_em','')::timestamptz;
    if v_expira is not null and v_expira < now() then
      select * into strict v_resumo from public.whatsapp_disparo_contadores where campanha_id=p_campanha_id;
      if v_resumo.pendentes=0 and v_resumo.processando=0 and v_campanha.status in ('pendente','enviando') then
        update public.whatsapp_disparo_campanhas set status='concluida',finished_at=coalesce(finished_at,now()),updated_at=now() where id=p_campanha_id;
      end if;
      return 0;
    end if;

    -- Restrições sistêmicas do remetente nunca devem escalar a fila.
    if exists (
      select 1 from public.whatsapp_disparo_itens i
      where i.campanha_id=p_campanha_id
        and i.erro_codigo_meta in (131048,131031,133010)
        and i.processed_at > now()-interval '24 hours'
    ) then return 0; end if;

    if v_campanha.status='concluida' and exists (
      select 1 from public.whatsapp_disparo_campanhas outra
      where outra.integracao_whatsapp_id=v_campanha.integracao_whatsapp_id
        and outra.id<>p_campanha_id and outra.status in ('pendente','enviando')
    ) then return 0; end if;

    select * into strict v_resumo from public.whatsapp_disparo_contadores
    where campanha_id=p_campanha_id for update;

    v_meta := greatest(0,coalesce((v_campanha.metadata_json->>'contingencia_meta_quantidade_desejada')::integer,0));
    if v_meta=0 or v_resumo.enviados>=v_meta then return 0; end if;

    -- Pendentes e processando já representam envios comprometidos. Só promove
    -- o déficit necessário para alcançar a meta, nunca toda a reserva.
    v_deficit := greatest(v_meta-(v_resumo.enviados+v_resumo.processando+v_resumo.pendentes),0);
    v_deficit := least(v_deficit,10);
    if v_deficit<=0 then return 0; end if;

    select phone_number_id into v_phone_number_id
    from public.integracoes_whatsapp
    where id=v_campanha.integracao_whatsapp_id and empresa_id=v_campanha.empresa_id;

    while v_ativados < v_deficit loop
      select * into v_item
      from public.whatsapp_disparo_itens i
      where i.campanha_id=p_campanha_id and i.status='reserva'
      order by i.created_at,i.id
      limit 1 for update skip locked;
      if not found then exit; end if;

      select * into v_reserva
      from public.reservar_whatsapp_meta_limite(
        v_campanha.empresa_id,v_campanha.integracao_whatsapp_id,
        coalesce(v_phone_number_id,''),array[v_item.telefone_normalizado],
        v_campanha.limite_meta,'disparo_template_contingencia',
        v_campanha.template_id,v_campanha.template_nome,v_campanha.usuario_id,
        jsonb_build_object('campanha_disparo_id',p_campanha_id,'origem','fila_unica_reserva')
      );
      if not coalesce(v_reserva.ok,false) then exit; end if;

      update public.whatsapp_disparo_itens
      set status='pendente',
          consome_limite_meta=coalesce(v_reserva.reservados,0)>0,
          next_attempt_at=now(),
          qstash_message_id='chain_pending',
          metadata_json=coalesce(metadata_json,'{}'::jsonb) ||
            jsonb_build_object('reserva_promovida_em',now(),'origem','contingencia_fila_unica'),
          updated_at=now()
      where id=v_item.id;

      v_ids := v_ids || coalesce(v_reserva.reserva_ids,array[]::uuid[]);
      v_ativados := v_ativados+1;
    end loop;

    if v_ativados>0 then
      update public.whatsapp_disparo_campanhas
      set status=case when status='concluida' then 'pendente' else status end,
          finished_at=case when status='concluida' then null else finished_at end,
          limite_meta_reserva_ids=coalesce(limite_meta_reserva_ids,array[]::uuid[]) || v_ids,
          metadata_json=jsonb_set(coalesce(metadata_json,'{}'::jsonb),
            '{contingencia_reserva_cursor}',
            to_jsonb(coalesce((metadata_json->>'contingencia_reserva_cursor')::integer,0)+v_ativados)),
          updated_at=now()
      where id=p_campanha_id;
    end if;
    return v_ativados;
  end if;

  -- Compatibilidade integral com campanhas criadas pelo modelo anterior.
  if v_campanha.status not in ('pendente','enviando','concluida')
    or coalesce(v_campanha.metadata_json->>'contingencia_reserva_ativa','false')<>'true'
    or coalesce(v_campanha.limite_meta,0)<=0 then return 0; end if;
  v_expira:=nullif(v_campanha.metadata_json->>'contingencia_expira_em','')::timestamptz;
  if v_expira is not null and v_expira<now() then return 0; end if;
  v_candidatos:=coalesce(v_campanha.metadata_json->'contingencia_reserva_contatos','[]'::jsonb);
  if jsonb_typeof(v_candidatos)<>'array' then return 0; end if;
  v_tamanho:=jsonb_array_length(v_candidatos);
  v_cursor:=greatest(0,coalesce((v_campanha.metadata_json->>'contingencia_reserva_cursor')::integer,0));
  if v_cursor>=v_tamanho then return 0; end if;
  v_alvo:=greatest(0,coalesce((v_campanha.metadata_json->>'contingencia_meta_contatos_principais')::integer,0));
  if v_alvo=0 then return 0; end if;
  if exists(select 1 from public.whatsapp_disparo_itens i where i.campanha_id=p_campanha_id
    and i.erro_codigo_meta in(131048,131031,133010) and i.processed_at>now()-interval '24 hours') then return 0; end if;
  if v_campanha.status='concluida' and exists(select 1 from public.whatsapp_disparo_campanhas outra
    where outra.integracao_whatsapp_id=v_campanha.integracao_whatsapp_id and outra.id<>p_campanha_id
    and outra.status in('pendente','enviando')) then return 0; end if;
  select count(*) filter(where status in('pendente','processando','enviado'))::integer,
    count(*) filter(where status='falha' and erro_codigo_meta in(131026,130472,131049))::integer
    into v_ativos,v_falhas_aptas from public.whatsapp_disparo_itens where campanha_id=p_campanha_id;
  v_permitidos:=least(greatest(v_alvo-v_ativos,0),greatest(v_falhas_aptas-v_cursor,0),v_tamanho-v_cursor,10);
  if v_permitidos<=0 then return 0; end if;
  select phone_number_id into v_phone_number_id from public.integracoes_whatsapp
    where id=v_campanha.integracao_whatsapp_id and empresa_id=v_campanha.empresa_id;
  while v_ativados<v_permitidos loop
    v_candidato:=v_candidatos->v_cursor;
    v_numero:=regexp_replace(coalesce(v_candidato->>'numero',''),'[^0-9]','','g');
    if length(v_numero)<10 then v_cursor:=v_cursor+1; continue; end if;
    select * into v_reserva_legado from public.reservar_whatsapp_meta_limite(
      v_campanha.empresa_id,v_campanha.integracao_whatsapp_id,coalesce(v_phone_number_id,''),
      array[v_numero],v_campanha.limite_meta,'disparo_template_contingencia',
      v_campanha.template_id,v_campanha.template_nome,v_campanha.usuario_id,
      jsonb_build_object('campanha_disparo_id',p_campanha_id,'origem','contatos_reserva'));
    if not coalesce(v_reserva_legado.ok,false) then exit; end if;
    insert into public.whatsapp_disparo_itens(campanha_id,empresa_id,integracao_whatsapp_id,template_id,
      usuario_id,contato_id,numero,telefone_normalizado,nome_contato,variaveis,status,consome_limite_meta,next_attempt_at,metadata_json)
    values(p_campanha_id,v_campanha.empresa_id,v_campanha.integracao_whatsapp_id,v_campanha.template_id,
      v_campanha.usuario_id,nullif(v_candidato->>'contato_id','')::uuid,v_numero,v_numero,
      nullif(v_candidato->>'nome_contato',''),coalesce(v_candidato->'variaveis','[]'::jsonb),
      'pendente',true,now(),jsonb_build_object('origem','contingencia_automatica','contato_reserva',true,'ordem_reserva',v_cursor+1));
    v_ids:=v_ids||coalesce(v_reserva_legado.reserva_ids,array[]::uuid[]);
    v_ativados:=v_ativados+1; v_cursor:=v_cursor+1;
  end loop;
  if v_cursor>coalesce((v_campanha.metadata_json->>'contingencia_reserva_cursor')::integer,0) then
    update public.whatsapp_disparo_campanhas set
      status=case when status='concluida' and v_ativados>0 then 'pendente' else status end,
      finished_at=case when v_ativados>0 then null else finished_at end,
      total_pendentes=total_pendentes+v_ativados,total_itens=total_itens+v_ativados,
      limite_meta_reserva_ids=coalesce(limite_meta_reserva_ids,array[]::uuid[])||v_ids,
      metadata_json=jsonb_set(coalesce(metadata_json,'{}'::jsonb),'{contingencia_reserva_cursor}',to_jsonb(v_cursor)),
      updated_at=now() where id=p_campanha_id;
  end if;
  return v_ativados;
end;$function$;

-- A projeção considera somente itens efetivamente ativados. Reservas ainda
-- não utilizadas ficam invisíveis no total da campanha e nos relatórios.
create or replace function public.recalcular_whatsapp_disparo_campanha(p_campanha_id uuid)
returns table(campanha_id uuid,status text,total_itens integer,total_pendentes integer,
 total_processando integer,total_enviados integer,total_falhas integer,total_cancelados integer)
language plpgsql security invoker set search_path='' as $function$
declare
  v_campanha public.whatsapp_disparo_campanhas%rowtype;
  v_resumo public.whatsapp_disparo_contadores%rowtype;
  v_status text; v_finalizar boolean:=false; v_meta integer; v_tem_reserva boolean:=false;
begin
  select * into v_campanha from public.whatsapp_disparo_campanhas c where c.id=p_campanha_id for update;
  if not found then return; end if;
  if coalesce(v_campanha.metadata_json->>'preparacao_status','concluida') in('aguardando','processando','criando_itens','erro') then
    return query select v_campanha.id,v_campanha.status,v_campanha.total_itens,v_campanha.total_pendentes,
      v_campanha.total_processando,v_campanha.total_enviados,v_campanha.total_falhas,v_campanha.total_cancelados; return;
  end if;
  select * into strict v_resumo from public.whatsapp_disparo_contadores s where s.campanha_id=p_campanha_id;
  v_status:=v_campanha.status;
  v_meta:=greatest(0,coalesce((v_campanha.metadata_json->>'contingencia_meta_quantidade_desejada')::integer,0));

  if coalesce(v_campanha.metadata_json->>'contingencia_modelo','')='fila_unica' then
    select exists(select 1 from public.whatsapp_disparo_itens i where i.campanha_id=p_campanha_id and i.status='reserva')
      into v_tem_reserva;
    if v_status in('pendente','enviando') and (
      (v_meta>0 and v_resumo.enviados>=v_meta and v_resumo.processando=0)
      or (v_resumo.pendentes=0 and v_resumo.processando=0 and not v_tem_reserva)
    ) then
      if public.auditar_whatsapp_disparo_contadores(p_campanha_id) then
        select * into strict v_resumo from public.whatsapp_disparo_contadores s where s.campanha_id=p_campanha_id;
        if (v_meta>0 and v_resumo.enviados>=v_meta and v_resumo.processando=0)
          or (v_resumo.pendentes=0 and v_resumo.processando=0 and not v_tem_reserva) then
          v_status:='concluida'; v_finalizar:=true;
        end if;
      end if;
    end if;
  elsif v_status in('pendente','enviando') and v_resumo.pendentes=0 and v_resumo.processando=0 then
    if public.auditar_whatsapp_disparo_contadores(p_campanha_id) then
      select * into strict v_resumo from public.whatsapp_disparo_contadores s where s.campanha_id=p_campanha_id;
      if v_resumo.pendentes=0 and v_resumo.processando=0 then v_status:='concluida';v_finalizar:=true;end if;
    end if;
  end if;

  if (v_campanha.status,v_campanha.total_itens,v_campanha.total_pendentes,v_campanha.total_processando,
      v_campanha.total_enviados,v_campanha.total_falhas,v_campanha.total_cancelados)
    is distinct from (v_status,v_resumo.total,v_resumo.pendentes,v_resumo.processando,
      v_resumo.enviados,v_resumo.falhas,v_resumo.cancelados) then
    update public.whatsapp_disparo_campanhas c set status=v_status,total_itens=v_resumo.total,
      total_pendentes=v_resumo.pendentes,total_processando=v_resumo.processando,total_enviados=v_resumo.enviados,
      total_falhas=v_resumo.falhas,total_cancelados=v_resumo.cancelados,
      finished_at=case when v_finalizar then coalesce(c.finished_at,now()) else c.finished_at end,updated_at=now()
    where c.id=p_campanha_id;
  end if;
  return query select p_campanha_id,v_status,v_resumo.total,v_resumo.pendentes,v_resumo.processando,
    v_resumo.enviados,v_resumo.falhas,v_resumo.cancelados;
end;$function$;
