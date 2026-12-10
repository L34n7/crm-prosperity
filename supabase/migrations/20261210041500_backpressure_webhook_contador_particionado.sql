-- Backpressure O(1): contador particionado + indice dedicado para idade do backlog.
create table if not exists public.whatsapp_webhook_backpressure_contadores (
  bucket smallint primary key check (bucket between 0 and 15),
  backlog integer not null default 0 check (backlog >= 0),
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_webhook_backpressure_contadores enable row level security;
revoke all on table public.whatsapp_webhook_backpressure_contadores from public, anon, authenticated;
grant select, insert, update on table public.whatsapp_webhook_backpressure_contadores to service_role;
insert into public.whatsapp_webhook_backpressure_contadores(bucket,backlog)
select g,0 from generate_series(0,15) g on conflict(bucket) do nothing;

create or replace function public.whatsapp_webhook_evento_conta_backpressure(p_status text,p_tentativas integer,p_metadata jsonb)
returns boolean language sql immutable set search_path='' as $$
 select coalesce((p_metadata->>'incoming_statuses')::integer,0)>0
 and (p_status in ('pendente','processando') or (p_status='erro' and coalesce(p_tentativas,0)<5))
$$;
revoke all on function public.whatsapp_webhook_evento_conta_backpressure(text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.whatsapp_webhook_evento_conta_backpressure(text,integer,jsonb) to service_role;

create or replace function public.atualizar_whatsapp_webhook_backpressure_contador()
returns trigger language plpgsql security definer set search_path='' as $$
declare old_q boolean:=false; new_q boolean:=false; b smallint; delta integer:=0;
begin
 if tg_op<>'INSERT' then old_q:=public.whatsapp_webhook_evento_conta_backpressure(old.status,old.tentativas,old.metadata_json); end if;
 if tg_op<>'DELETE' then new_q:=public.whatsapp_webhook_evento_conta_backpressure(new.status,new.tentativas,new.metadata_json); end if;
 if old_q=new_q then return coalesce(new,old); end if;
 delta:=case when new_q then 1 else -1 end;
 b:=mod(abs(hashtextextended(coalesce(new.id,old.id)::text,829173)),16)::smallint;
 insert into public.whatsapp_webhook_backpressure_contadores(bucket,backlog,updated_at)
 values(b,greatest(delta,0),clock_timestamp())
 on conflict(bucket) do update set backlog=greatest(0,public.whatsapp_webhook_backpressure_contadores.backlog+delta),updated_at=excluded.updated_at;
 return coalesce(new,old);
end $$;
revoke all on function public.atualizar_whatsapp_webhook_backpressure_contador() from public,anon,authenticated;

drop trigger if exists whatsapp_webhook_backpressure_contador_trg on public.whatsapp_webhook_eventos;
create trigger whatsapp_webhook_backpressure_contador_trg
after insert or delete or update of status,tentativas,metadata_json on public.whatsapp_webhook_eventos
for each row execute function public.atualizar_whatsapp_webhook_backpressure_contador();

with c as (
 select mod(abs(hashtextextended(id::text,829173)),16)::smallint bucket,count(*)::integer n
 from public.whatsapp_webhook_eventos
 where public.whatsapp_webhook_evento_conta_backpressure(status,tentativas,metadata_json)
 group by 1
)
update public.whatsapp_webhook_backpressure_contadores x set backlog=c.n,updated_at=clock_timestamp()
from (select b.bucket,coalesce(c.n,0) n from public.whatsapp_webhook_backpressure_contadores b left join c using(bucket)) c
where x.bucket=c.bucket;

create index if not exists whatsapp_webhook_eventos_backpressure_oldest_idx
on public.whatsapp_webhook_eventos(created_at)
where coalesce((metadata_json->>'incoming_statuses')::integer,0)>0
and (status in ('pendente','processando') or (status='erro' and tentativas<5));

create or replace function public.whatsapp_disparo_controle_adaptativo()
returns jsonb language plpgsql set search_path='' as $$
declare
 v_agora timestamptz:=clock_timestamp(); v_controle public.whatsapp_disparo_controle_fila%rowtype;
 v_backlog integer:=0; v_mais_antigo timestamptz; v_idade integer:=0; v_alvo smallint:=0; v_nivel smallint:=0; v_atraso integer:=0; v_nome text:='normal';
begin
 select * into v_controle from public.whatsapp_disparo_controle_fila where id=true;
 if not found then return jsonb_build_object('nivel','normal','nivel_numero',0,'atraso_segundos',0,'backlog_status',0,'idade_mais_antigo_segundos',0,'medido_em',null); end if;
 if v_controle.pressao_webhook_medido_em is not null and v_controle.pressao_webhook_medido_em>v_agora-interval '5 seconds' then
  v_nivel:=v_controle.pressao_webhook_nivel;v_atraso:=v_controle.pressao_webhook_atraso_segundos;v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;
  return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_controle.pressao_webhook_backlog,'idade_mais_antigo_segundos',v_controle.pressao_webhook_idade_segundos,'medido_em',v_controle.pressao_webhook_medido_em);
 end if;
 if not pg_try_advisory_xact_lock(829173,2) then
  v_nivel:=v_controle.pressao_webhook_nivel;v_atraso:=v_controle.pressao_webhook_atraso_segundos;v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;
  return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_controle.pressao_webhook_backlog,'idade_mais_antigo_segundos',v_controle.pressao_webhook_idade_segundos,'medido_em',v_controle.pressao_webhook_medido_em);
 end if;
 select coalesce(sum(backlog),0)::integer into v_backlog from public.whatsapp_webhook_backpressure_contadores;
 select created_at into v_mais_antigo from public.whatsapp_webhook_eventos
 where coalesce((metadata_json->>'incoming_statuses')::integer,0)>0
 and (status in ('pendente','processando') or (status='erro' and tentativas<5))
 order by created_at limit 1;
 if v_mais_antigo is not null then v_idade:=greatest(0,extract(epoch from(v_agora-v_mais_antigo))::integer); end if;
 v_alvo:=case when v_idade>=120 or v_backlog>=10000 then 3 when v_idade>=45 or v_backlog>=7500 then 2 when v_idade>=15 or v_backlog>=5000 then 1 else 0 end;
 if v_alvo>=v_controle.pressao_webhook_nivel then v_nivel:=v_alvo; else v_nivel:=greatest(v_alvo,v_controle.pressao_webhook_nivel-1); end if;
 v_atraso:=case v_nivel when 1 then 1 when 2 then 3 when 3 then 10 else 0 end;
 v_nome:=case v_nivel when 1 then 'moderado' when 2 then 'reduzido' when 3 then 'protecao' else 'normal' end;
 update public.whatsapp_disparo_controle_fila set pressao_webhook_nivel=v_nivel,pressao_webhook_atraso_segundos=v_atraso,pressao_webhook_backlog=v_backlog,pressao_webhook_idade_segundos=v_idade,pressao_webhook_medido_em=v_agora where id=true;
 return jsonb_build_object('nivel',v_nome,'nivel_numero',v_nivel,'atraso_segundos',v_atraso,'backlog_status',v_backlog,'idade_mais_antigo_segundos',v_idade,'medido_em',v_agora);
end $$;
revoke all on function public.whatsapp_disparo_controle_adaptativo() from public,anon,authenticated;
grant execute on function public.whatsapp_disparo_controle_adaptativo() to service_role;
