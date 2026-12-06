alter table public.whatsapp_disparo_controle_fila
  add column if not exists pressao_webhook_nivel smallint not null default 0,
  add column if not exists pressao_webhook_atraso_segundos integer not null default 0,
  add column if not exists pressao_webhook_backlog integer not null default 0,
  add column if not exists pressao_webhook_idade_segundos integer not null default 0,
  add column if not exists pressao_webhook_medido_em timestamptz;

create index if not exists whatsapp_webhook_eventos_status_backpressure_idx
on public.whatsapp_webhook_eventos (status, created_at)
where coalesce((metadata_json->>'incoming_statuses')::integer, 0) > 0
  and (status in ('pendente','processando') or (status='erro' and tentativas < 5));

create or replace function public.whatsapp_disparo_controle_adaptativo()
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_agora timestamptz := clock_timestamp();
  v_controle public.whatsapp_disparo_controle_fila%rowtype;
  v_backlog integer := 0;
  v_mais_antigo timestamptz;
  v_idade integer := 0;
  v_alvo smallint := 0;
  v_nivel smallint := 0;
  v_atraso integer := 0;
  v_nome text := 'normal';
begin
  select * into v_controle from public.whatsapp_disparo_controle_fila where id=true;
  if not found then
    return jsonb_build_object('nivel','normal','nivel_numero',0,'atraso_segundos',0,'backlog_status',0,'idade_mais_antigo_segundos',0,'medido_em',null);
  end if;
  if v_controle.pressao_webhook_medido_em is not null and v_controle.pressao_webhook_medido_em > v_agora-interval '5 seconds' then
    v_nivel:=v_controle.pressao_webhook_nivel; v_atraso:=v_controle.pressao_webhook_atraso_segundos;
    v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;
    return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_controle.pressao_webhook_backlog,'idade_mais_antigo_segundos',v_controle.pressao_webhook_idade_segundos,'medido_em',v_controle.pressao_webhook_medido_em);
  end if;
  if not pg_try_advisory_xact_lock(829173,2) then
    v_nivel:=v_controle.pressao_webhook_nivel; v_atraso:=v_controle.pressao_webhook_atraso_segundos;
    v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;
    return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_controle.pressao_webhook_backlog,'idade_mais_antigo_segundos',v_controle.pressao_webhook_idade_segundos,'medido_em',v_controle.pressao_webhook_medido_em);
  end if;
  select count(*)::integer,min(created_at) into v_backlog,v_mais_antigo
  from public.whatsapp_webhook_eventos
  where coalesce((metadata_json->>'incoming_statuses')::integer,0)>0
    and (status in ('pendente','processando') or (status='erro' and tentativas<5));
  if v_mais_antigo is not null then v_idade:=greatest(0,extract(epoch from (v_agora-v_mais_antigo))::integer); end if;
  v_alvo:=case when v_backlog>=2000 or v_idade>=90 then 3 when v_backlog>=500 or v_idade>=30 then 2 when v_backlog>=100 or v_idade>=10 then 1 else 0 end;
  if v_alvo>=v_controle.pressao_webhook_nivel then v_nivel:=v_alvo; else v_nivel:=greatest(v_alvo,v_controle.pressao_webhook_nivel-1); end if;
  v_atraso:=case v_nivel when 1 then 2 when 2 then 6 when 3 then 15 else 0 end;
  v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;
  update public.whatsapp_disparo_controle_fila set pressao_webhook_nivel=v_nivel,pressao_webhook_atraso_segundos=v_atraso,pressao_webhook_backlog=v_backlog,pressao_webhook_idade_segundos=v_idade,pressao_webhook_medido_em=v_agora where id=true;
  return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_backlog,'idade_mais_antigo_segundos',v_idade,'medido_em',v_agora);
end;
$$;

revoke execute on function public.whatsapp_disparo_controle_adaptativo() from public, anon, authenticated;
grant execute on function public.whatsapp_disparo_controle_adaptativo() to service_role;
