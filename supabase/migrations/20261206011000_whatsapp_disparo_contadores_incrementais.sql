-- Contadores transacionais separados do registro operacional da campanha.
-- O resumo legado continua sendo publicado pela mesma RPC, sem recontagem
-- por envio e sem duplicar os incrementos feitos pela rotina de reservas.
set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- Inicialização consistente: nenhuma escrita de itens entre a contagem e
-- a instalação dos triggers. Falha rapidamente se o banco estiver ocupado.
lock table public.whatsapp_disparo_campanhas, public.whatsapp_disparo_itens in share row exclusive mode;

create table public.whatsapp_disparo_contadores (
  campanha_id uuid primary key references public.whatsapp_disparo_campanhas(id) on delete cascade,
  pendentes integer not null default 0 check (pendentes >= 0),
  processando integer not null default 0 check (processando >= 0),
  enviados integer not null default 0 check (enviados >= 0),
  falhas integer not null default 0 check (falhas >= 0),
  cancelados integer not null default 0 check (cancelados >= 0),
  total integer generated always as (pendentes + processando + enviados + falhas + cancelados) stored
) with (fillfactor = 75);

alter table public.whatsapp_disparo_contadores enable row level security;
revoke all on public.whatsapp_disparo_contadores from public, anon, authenticated;
grant select, insert, update, delete on public.whatsapp_disparo_contadores to service_role;

insert into public.whatsapp_disparo_contadores(campanha_id, pendentes, processando, enviados, falhas, cancelados)
select c.id,
  count(*) filter (where i.status='pendente')::integer,
  count(*) filter (where i.status='processando')::integer,
  count(*) filter (where i.status='enviado')::integer,
  count(*) filter (where i.status='falha')::integer,
  count(*) filter (where i.status='cancelado')::integer
from public.whatsapp_disparo_campanhas c
left join public.whatsapp_disparo_itens i on i.campanha_id=c.id
group by c.id;

create function public.inicializar_whatsapp_disparo_contadores()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  insert into public.whatsapp_disparo_contadores(campanha_id) values(new.id);
  return new;
end;
$$;
revoke all on function public.inicializar_whatsapp_disparo_contadores() from public, anon, authenticated;
grant execute on function public.inicializar_whatsapp_disparo_contadores() to service_role;
create trigger trg_inicializar_whatsapp_disparo_contadores
after insert on public.whatsapp_disparo_campanhas
for each row execute function public.inicializar_whatsapp_disparo_contadores();

-- Transition tables: um delta por campanha e por comando, inclusive
-- inserções em lote, cancelamentos, retentativas e callbacks repetidos.
create function public.aplicar_whatsapp_disparo_contadores()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  v_delta record;
  v_origem text;
begin
  if tg_op = 'INSERT' then
    v_origem := 'select campanha_id, status, 1 as sinal from novos';
  elsif tg_op = 'DELETE' then
    v_origem := 'select campanha_id, status, -1 as sinal from antigos';
  else
    v_origem := 'select campanha_id, status, 1 as sinal from novos union all select campanha_id, status, -1 as sinal from antigos';
  end if;
  -- SQL fixo, sem interpolação de dados externos. Ordem estável de locks.
  for v_delta in execute
    'select campanha_id,
       coalesce(sum(sinal) filter(where status=''pendente''),0)::integer as pendentes,
       coalesce(sum(sinal) filter(where status=''processando''),0)::integer as processando,
       coalesce(sum(sinal) filter(where status=''enviado''),0)::integer as enviados,
       coalesce(sum(sinal) filter(where status=''falha''),0)::integer as falhas,
       coalesce(sum(sinal) filter(where status=''cancelado''),0)::integer as cancelados
     from (' || v_origem || ') movimentos group by campanha_id order by campanha_id'
  loop
    if (v_delta.pendentes, v_delta.processando, v_delta.enviados, v_delta.falhas, v_delta.cancelados)
      = (0,0,0,0,0) then continue; end if;

    update public.whatsapp_disparo_contadores s
    set pendentes=s.pendentes+v_delta.pendentes,
        processando=s.processando+v_delta.processando,
        enviados=s.enviados+v_delta.enviados,
        falhas=s.falhas+v_delta.falhas,
        cancelados=s.cancelados+v_delta.cancelados
    where s.campanha_id=v_delta.campanha_id;

    -- Em exclusão em cascata, o resumo pode já ter sido removido.
    if not found and (tg_op <> 'DELETE' or exists (
      select 1 from public.whatsapp_disparo_campanhas c where c.id=v_delta.campanha_id
    )) then
      raise exception 'Contadores ausentes para campanha %', v_delta.campanha_id;
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public.aplicar_whatsapp_disparo_contadores() from public, anon, authenticated;
grant execute on function public.aplicar_whatsapp_disparo_contadores() to service_role;

create trigger trg_disparo_contadores_insert
after insert on public.whatsapp_disparo_itens
referencing new table as novos for each statement
execute function public.aplicar_whatsapp_disparo_contadores();
create trigger trg_disparo_contadores_update
after update on public.whatsapp_disparo_itens
referencing old table as antigos new table as novos for each statement
execute function public.aplicar_whatsapp_disparo_contadores();
create trigger trg_disparo_contadores_delete
after delete on public.whatsapp_disparo_itens
referencing old table as antigos for each statement
execute function public.aplicar_whatsapp_disparo_contadores();

-- Auditoria explícita: bloqueia apenas o resumo, nunca os itens.
-- NOWAIT evita inversão de locks quando chamada na conclusão da campanha.
-- As alterações concorrentes ainda não confirmadas serão somadas pelo trigger.
create function public.auditar_whatsapp_disparo_contadores(p_campanha_id uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  v_atual public.whatsapp_disparo_contadores%rowtype;
  v_real record;
begin
  begin
    select * into v_atual from public.whatsapp_disparo_contadores s
    where s.campanha_id=p_campanha_id for update nowait;
  exception when lock_not_available then
    return false;
  end;
  if not found then return false; end if;

  select count(*) filter(where i.status='pendente')::integer as pendentes,
         count(*) filter(where i.status='processando')::integer as processando,
         count(*) filter(where i.status='enviado')::integer as enviados,
         count(*) filter(where i.status='falha')::integer as falhas,
         count(*) filter(where i.status='cancelado')::integer as cancelados
  into v_real from public.whatsapp_disparo_itens i where i.campanha_id=p_campanha_id;

  if (v_atual.pendentes,v_atual.processando,v_atual.enviados,v_atual.falhas,v_atual.cancelados)
    is distinct from (v_real.pendentes,v_real.processando,v_real.enviados,v_real.falhas,v_real.cancelados) then
    update public.whatsapp_disparo_contadores s
    set pendentes=v_real.pendentes, processando=v_real.processando, enviados=v_real.enviados,
        falhas=v_real.falhas, cancelados=v_real.cancelados
    where s.campanha_id=p_campanha_id;
    raise log 'Contadores de disparo reconciliados: %', p_campanha_id;
  end if;
  return true;
end;
$$;
revoke all on function public.auditar_whatsapp_disparo_contadores(uuid) from public, anon, authenticated;
grant execute on function public.auditar_whatsapp_disparo_contadores(uuid) to service_role;

-- Mantém o contrato da RPC para os workers atuais e anteriores.
-- A projeção é serializada na campanha, mas a leitura é de uma única linha.
create or replace function public.recalcular_whatsapp_disparo_campanha(p_campanha_id uuid)
returns table(campanha_id uuid, status text, total_itens integer, total_pendentes integer,
  total_processando integer, total_enviados integer, total_falhas integer, total_cancelados integer)
language plpgsql security invoker set search_path='' as $$
declare
  v_campanha public.whatsapp_disparo_campanhas%rowtype;
  v_resumo public.whatsapp_disparo_contadores%rowtype;
  v_status text;
  v_finalizar boolean := false;
begin
  select * into v_campanha from public.whatsapp_disparo_campanhas c
  where c.id=p_campanha_id for update;
  if not found then return; end if;

  -- A criação em lotes mantém os totais planejados até concluir a preparação.
  if coalesce(v_campanha.metadata_json->>'preparacao_status','concluida')
    in ('aguardando','processando','criando_itens','erro') then
    return query select v_campanha.id,v_campanha.status,v_campanha.total_itens,
      v_campanha.total_pendentes,v_campanha.total_processando,v_campanha.total_enviados,
      v_campanha.total_falhas,v_campanha.total_cancelados;
    return;
  end if;

  select * into strict v_resumo from public.whatsapp_disparo_contadores s
  where s.campanha_id=p_campanha_id;

  v_status := v_campanha.status;
  if v_status in ('pendente','enviando') and v_resumo.pendentes=0 and v_resumo.processando=0 then
    -- Única recontagem no caminho normal: confirmar o encerramento.
    if public.auditar_whatsapp_disparo_contadores(p_campanha_id) then
      select * into strict v_resumo from public.whatsapp_disparo_contadores s
      where s.campanha_id=p_campanha_id;
      if v_resumo.pendentes=0 and v_resumo.processando=0 then
        v_status := 'concluida';
        v_finalizar := true;
      end if;
    end if;
  end if;

  if (v_campanha.status,v_campanha.total_itens,v_campanha.total_pendentes,
      v_campanha.total_processando,v_campanha.total_enviados,v_campanha.total_falhas,v_campanha.total_cancelados)
    is distinct from (v_status,v_resumo.total,v_resumo.pendentes,v_resumo.processando,
      v_resumo.enviados,v_resumo.falhas,v_resumo.cancelados) then
    update public.whatsapp_disparo_campanhas c
    set status=v_status,total_itens=v_resumo.total,total_pendentes=v_resumo.pendentes,
        total_processando=v_resumo.processando,total_enviados=v_resumo.enviados,
        total_falhas=v_resumo.falhas,total_cancelados=v_resumo.cancelados,
        finished_at=case when v_finalizar then coalesce(c.finished_at,now()) else c.finished_at end,
        updated_at=now()
    where c.id=p_campanha_id;
  end if;
  return query select p_campanha_id,v_status,v_resumo.total,v_resumo.pendentes,
    v_resumo.processando,v_resumo.enviados,v_resumo.falhas,v_resumo.cancelados;
end;
$$;
revoke all on function public.recalcular_whatsapp_disparo_campanha(uuid) from public, anon, authenticated;
grant execute on function public.recalcular_whatsapp_disparo_campanha(uuid) to service_role;
