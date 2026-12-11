-- Controle adaptativo global: inclui a pressao da materializacao de protocolos
-- e aplica pacing aos novos claims sem cancelar itens da campanha.

alter table public.whatsapp_disparo_controle_fila
  add column if not exists pressao_protocolo_backlog integer not null default 0,
  add column if not exists pressao_protocolo_idade_segundos integer not null default 0,
  add column if not exists item_proximo_em timestamptz;

create or replace function public.whatsapp_disparo_controle_adaptativo()
returns jsonb
language plpgsql
set search_path to ''
as $function$
declare
  v_agora timestamptz := clock_timestamp();
  v_controle public.whatsapp_disparo_controle_fila%rowtype;
  v_backlog integer := 0;
  v_mais_antigo timestamptz;
  v_idade integer := 0;
  v_protocolo_backlog integer := 0;
  v_protocolo_mais_antigo timestamptz;
  v_protocolo_idade integer := 0;
  v_alvo_webhook smallint := 0;
  v_alvo_protocolo smallint := 0;
  v_alvo smallint := 0;
  v_nivel smallint := 0;
  v_atraso integer := 0;
  v_nome text := 'normal';
begin
  select * into v_controle from public.whatsapp_disparo_controle_fila where id=true;
  if not found then
    return jsonb_build_object('nivel','normal','nivel_numero',0,'atraso_segundos',0,'backlog_status',0,'idade_mais_antigo_segundos',0,'backlog_protocolos',0,'idade_protocolo_segundos',0,'medido_em',null);
  end if;

  if v_controle.pressao_webhook_medido_em is not null and v_controle.pressao_webhook_medido_em > v_agora-interval '5 seconds' then
    v_nivel:=v_controle.pressao_webhook_nivel;
    v_atraso:=v_controle.pressao_webhook_atraso_segundos;
    v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;
    return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_controle.pressao_webhook_backlog,'idade_mais_antigo_segundos',v_controle.pressao_webhook_idade_segundos,'backlog_protocolos',v_controle.pressao_protocolo_backlog,'idade_protocolo_segundos',v_controle.pressao_protocolo_idade_segundos,'medido_em',v_controle.pressao_webhook_medido_em);
  end if;

  if not pg_try_advisory_xact_lock(829173,2) then
    v_nivel:=v_controle.pressao_webhook_nivel;
    v_atraso:=v_controle.pressao_webhook_atraso_segundos;
    v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;
    return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_controle.pressao_webhook_backlog,'idade_mais_antigo_segundos',v_controle.pressao_webhook_idade_segundos,'backlog_protocolos',v_controle.pressao_protocolo_backlog,'idade_protocolo_segundos',v_controle.pressao_protocolo_idade_segundos,'medido_em',v_controle.pressao_webhook_medido_em);
  end if;

  select coalesce(sum(backlog),0)::integer into v_backlog from public.whatsapp_webhook_backpressure_contadores;
  select created_at into v_mais_antigo
  from public.whatsapp_webhook_eventos
  where coalesce((metadata_json->>'incoming_statuses')::integer,0)>0
    and (status in ('pendente','processando') or (status='erro' and tentativas<5))
  order by created_at limit 1;
  if v_mais_antigo is not null then v_idade:=greatest(0,extract(epoch from(v_agora-v_mais_antigo))::integer); end if;

  select count(*)::integer,min(confirmado_em)
  into v_protocolo_backlog,v_protocolo_mais_antigo
  from public.whatsapp_disparo_protocolos_outbox
  where processado_em is null and confirmado_em is not null;
  if v_protocolo_mais_antigo is not null then v_protocolo_idade:=greatest(0,extract(epoch from(v_agora-v_protocolo_mais_antigo))::integer); end if;

  v_alvo_webhook:=case when v_idade>=120 or v_backlog>=10000 then 3 when v_idade>=45 or v_backlog>=7500 then 2 when v_idade>=15 or v_backlog>=5000 then 1 else 0 end;
  v_alvo_protocolo:=case when v_protocolo_idade>=45 or v_protocolo_backlog>=50 then 3 when v_protocolo_idade>=20 or v_protocolo_backlog>=25 then 2 when v_protocolo_idade>=10 or v_protocolo_backlog>=10 then 1 else 0 end;
  v_alvo:=greatest(v_alvo_webhook,v_alvo_protocolo);

  if v_alvo>=v_controle.pressao_webhook_nivel then v_nivel:=v_alvo; else v_nivel:=greatest(v_alvo,v_controle.pressao_webhook_nivel-1); end if;
  v_atraso:=case v_nivel when 1 then 1 when 2 then 3 when 3 then 10 else 0 end;
  v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;

  update public.whatsapp_disparo_controle_fila
  set pressao_webhook_nivel=v_nivel,
      pressao_webhook_atraso_segundos=v_atraso,
      pressao_webhook_backlog=v_backlog,
      pressao_webhook_idade_segundos=v_idade,
      pressao_protocolo_backlog=v_protocolo_backlog,
      pressao_protocolo_idade_segundos=v_protocolo_idade,
      pressao_webhook_medido_em=v_agora
  where id=true;

  return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_backlog,'idade_mais_antigo_segundos',v_idade,'backlog_protocolos',v_protocolo_backlog,'idade_protocolo_segundos',v_protocolo_idade,'medido_em',v_agora);
end
$function$;

create or replace function public.whatsapp_disparo_autorizar_fila(p_tipo text)
returns boolean
language plpgsql
set search_path to 'public'
as $function$
declare
  v_agora timestamptz:=clock_timestamp();
  v_controle public.whatsapp_disparo_controle_fila%rowtype;
  v_pressao jsonb;
  v_atraso integer:=0;
begin
  select * into v_controle from public.whatsapp_disparo_controle_fila where id=true;
  if not found or v_controle.suspenso_ate>v_agora then return false; end if;

  if p_tipo='item' then
    v_pressao:=public.whatsapp_disparo_controle_adaptativo();
    v_atraso:=greatest(0,coalesce((v_pressao->>'atraso_segundos')::integer,0));
    if v_atraso=0 then return true; end if;
    if not pg_try_advisory_xact_lock(829173,3) then return false; end if;

    update public.whatsapp_disparo_controle_fila
    set item_proximo_em=v_agora+make_interval(secs=>v_atraso)
    where id=true
      and (suspenso_ate is null or suspenso_ate<=v_agora)
      and (item_proximo_em is null or item_proximo_em<=v_agora);
    return found;
  end if;

  if p_tipo not in ('fallback','reservas') then return false; end if;
  if not pg_try_advisory_xact_lock(829173,1) then return false; end if;

  if p_tipo='fallback' then
    update public.whatsapp_disparo_controle_fila set fallback_proximo_em=v_agora+interval '60 seconds'
    where id=true and (suspenso_ate is null or suspenso_ate<=v_agora) and (fallback_proximo_em is null or fallback_proximo_em<=v_agora);
  else
    update public.whatsapp_disparo_controle_fila set reservas_proximo_em=v_agora+interval '60 seconds'
    where id=true and (suspenso_ate is null or suspenso_ate<=v_agora) and (reservas_proximo_em is null or reservas_proximo_em<=v_agora);
  end if;
  return found;
end
$function$;
