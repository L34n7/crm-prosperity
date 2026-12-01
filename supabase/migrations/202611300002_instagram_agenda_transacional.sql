-- Criar/remarcar horários Instagram com trava transacional por calendário.
-- Serviços de disponibilidade e Google Calendar são validados pela aplicação antes
-- da chamada; a transação confirma que não surgiu uma reserva concorrente.
create or replace function public.instagram_agendar_confirmar_piloto(
  p_conversa uuid,p_contato uuid,p_agenda uuid,
  p_inicio timestamptz,p_fim timestamptz,p_fluxo uuid,p_no uuid,p_nome text
) returns uuid language plpgsql security definer set search_path=public as $$
declare
  v_id uuid;
  v_empresa uuid := '4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid;
begin
  if p_inicio <= now() or p_fim <= p_inicio then
    raise exception 'Intervalo de agendamento inválido.';
  end if;
  if not exists (
    select 1 from public.conversas where id=p_conversa
      and contato_id=p_contato and canal='instagram' and empresa_id=v_empresa
  ) or not exists (
    select 1 from public.calendarios where id=p_agenda
      and empresa_id=v_empresa and status='ativo'
  ) then
    raise exception 'Conversa ou calendário do Instagram inválido.';
  end if;
  perform pg_advisory_xact_lock(hashtext('agenda_instagram:'||p_agenda::text));
  if exists (
    select 1 from public.agenda_agendamentos a
    where a.empresa_id=v_empresa and a.agenda_id=p_agenda
      and a.status in ('agendado','confirmado')
      and a.inicio_at < p_fim and a.fim_at > p_inicio
  ) then
    raise exception 'O horário foi reservado por outro cliente.';
  end if;
  insert into public.agenda_agendamentos(
    empresa_id,agenda_id,contato_id,conversa_id,automacao_fluxo_id,automacao_no_id,
    titulo,nome_cliente,inicio_at,fim_at,status,origem,metadata_json
  ) values (
    v_empresa,p_agenda,p_contato,p_conversa,p_fluxo,p_no,
    'Agendamento pelo Instagram',left(nullif(trim(p_nome),''),120),p_inicio,p_fim,
    'agendado','automacao','{"canal":"instagram"}'::jsonb
  ) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.instagram_agendar_confirmar_piloto(uuid,uuid,uuid,timestamptz,timestamptz,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.instagram_agendar_confirmar_piloto(uuid,uuid,uuid,timestamptz,timestamptz,uuid,uuid,text) to service_role;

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
  select agenda_id into v_agenda from public.agenda_agendamentos
    where id=p_agendamento and contato_id=p_contato and conversa_id=p_conversa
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
  ) then
    raise exception 'O novo horário foi reservado por outro cliente.';
  end if;
  update public.agenda_agendamentos set
    inicio_at=p_inicio,fim_at=p_fim,status='agendado',updated_at=now()
  where id=p_agendamento and empresa_id=v_empresa and contato_id=p_contato and conversa_id=p_conversa;
  return found;
end;
$$;
revoke all on function public.instagram_agendar_remarcar_piloto(uuid,uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.instagram_agendar_remarcar_piloto(uuid,uuid,uuid,timestamptz,timestamptz) to service_role;
