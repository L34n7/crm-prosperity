set lock_timeout = '3s';
create table if not exists public.whatsapp_disparo_controle_fila (
  id boolean primary key default true check (id),
  suspenso_ate timestamptz,
  fallback_proximo_em timestamptz,
  reservas_proximo_em timestamptz
);
alter table public.whatsapp_disparo_controle_fila enable row level security;
revoke all on public.whatsapp_disparo_controle_fila from public, anon, authenticated;
grant select, update on public.whatsapp_disparo_controle_fila to service_role;
insert into public.whatsapp_disparo_controle_fila(id,suspenso_ate)
values(true,clock_timestamp()+interval '10 minutes')
on conflict(id) do update set suspenso_ate=excluded.suspenso_ate;

create or replace function public.whatsapp_disparo_autorizar_fila(p_tipo text)
returns boolean language plpgsql security invoker set search_path=public as $$
declare v_agora timestamptz := clock_timestamp(); v_controle public.whatsapp_disparo_controle_fila%rowtype;
begin
  select * into v_controle from public.whatsapp_disparo_controle_fila where id=true;
  if not found or v_controle.suspenso_ate > v_agora then return false; end if;
  if p_tipo = 'item' then return true; end if;
  if p_tipo not in ('fallback','reservas') then return false; end if;
  if not pg_try_advisory_xact_lock(829173,1) then return false; end if;
  if p_tipo = 'fallback' then
    update public.whatsapp_disparo_controle_fila set fallback_proximo_em=v_agora+interval '60 seconds'
    where id=true and (suspenso_ate is null or suspenso_ate<=v_agora)
      and (fallback_proximo_em is null or fallback_proximo_em<=v_agora);
  else
    update public.whatsapp_disparo_controle_fila set reservas_proximo_em=v_agora+interval '60 seconds'
    where id=true and (suspenso_ate is null or suspenso_ate<=v_agora)
      and (reservas_proximo_em is null or reservas_proximo_em<=v_agora);
  end if;
  return found;
end; $$;
revoke all on function public.whatsapp_disparo_autorizar_fila(text) from public, anon, authenticated;
grant execute on function public.whatsapp_disparo_autorizar_fila(text) to service_role;

-- Preserva as assinaturas e regras existentes; rejeita uma versão inesperada.
do $migration$
declare v_def text; v_original text;
begin
  v_def := pg_get_functiondef('public.reivindicar_whatsapp_disparo_itens(integer,integer,boolean)'::regprocedure);
  v_original := v_def;
  v_def := replace(v_def, E'begin\n  update public.whatsapp_disparo_itens i', E'begin\n  if not public.whatsapp_disparo_autorizar_fila(''fallback'') then return; end if;\n  v_limite := 1;\n  update public.whatsapp_disparo_itens i');
  if v_def = v_original then raise exception 'Definição inesperada da fila'; end if;
  v_original := v_def;
  v_def := replace(v_def, E'and i.locked_at < v_lock_expirado\n', E'and i.locked_at < v_lock_expirado\n    and i.tentativas = 0\n    and i.message_id is null\n');
  if v_def = v_original then raise exception 'Definição inesperada do lock'; end if;
  execute v_def;
  v_def := pg_get_functiondef('public.reivindicar_whatsapp_disparo_item(uuid)'::regprocedure);
  v_original := v_def;
  v_def := replace(v_def, E'begin\n  perform public.cancelar_itens_numero_invalido_em_cooldown', E'begin\n  if not public.whatsapp_disparo_autorizar_fila(''item'') then return; end if;\n  perform public.cancelar_itens_numero_invalido_em_cooldown');
  if v_def = v_original then raise exception 'Definição inesperada do item'; end if;
  execute v_def;
  v_def := pg_get_functiondef('public.ativar_contatos_reserva_disparo(uuid)'::regprocedure);
  v_original := v_def;
  v_def := replace(v_def, E'begin\n  select * into v_campanha', E'begin\n  if not public.whatsapp_disparo_autorizar_fila(''reservas'') then return 0; end if;\n  select * into v_campanha');
  if v_def = v_original then raise exception 'Definição inesperada das reservas'; end if;
  execute v_def;
end; $migration$;
