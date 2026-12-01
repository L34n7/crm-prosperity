-- Permitir remarcar agendamento do próprio contato mesmo que ele tenha
-- sido feito em outra conversa; a conversa Instagram atual precisa pertencer
-- ao mesmo contato. Mantém trava por calendário e bloqueio de colisões.
create or replace function public.instagram_agendar_remarcar_piloto(
  p_conversa uuid,p_contato uuid,p_agendamento uuid,
  p_inicio timestamptz,p_fim timestamptz
) returns boolean language plpgsql security definer set search_path=public as $$
declare
  v_agenda uuid;
  v_empresa uuid := '4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid;
begin
  if p_inicio <= now() or p_fim <= p_inicio then
    raise exception 'O novo horário é inválido.';
  end if;
  if not exists (
    select 1 from public.conversas
      where id=p_conversa and empresa_id=v_empresa
        and contato_id=p_contato and canal='instagram'
  ) then raise exception 'Conversa Instagram não autorizada.'; end if;
  select agenda_id into v_agenda from public.agenda_agendamentos
    where id=p_agendamento and contato_id=p_contato
      and empresa_id=v_empresa and status in ('agendado','confirmado');
  if v_agenda is null then
    raise exception 'Agendamento não encontrado ou já finalizado.';
  end if;
  perform pg_advisory_xact_lock(hashtext('agenda_instagram:'||v_agenda::text));
  if exists (
    select 1 from public.agenda_agendamentos a
    where a.empresa_id=v_empresa and a.agenda_id=v_agenda and a.id<>p_agendamento
      and a.status in ('agendado','confirmado')
      and a.inicio_at<p_fim and a.fim_at>p_inicio
  ) then raise exception 'O horário foi reservado por outro cliente.'; end if;
  update public.agenda_agendamentos set
    inicio_at=p_inicio,fim_at=p_fim,status='agendado',updated_at=now()
  where id=p_agendamento and empresa_id=v_empresa and contato_id=p_contato;
  return found;
end;
$$;
revoke all on function public.instagram_agendar_remarcar_piloto(uuid,uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.instagram_agendar_remarcar_piloto(uuid,uuid,uuid,timestamptz,timestamptz) to service_role;
