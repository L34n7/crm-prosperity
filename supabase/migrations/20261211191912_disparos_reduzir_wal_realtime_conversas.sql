drop trigger if exists trg_set_updated_at_conversas on public.conversas;
drop trigger if exists trg_set_updated_at_mensagens on public.mensagens;

create or replace function public.atualizar_atividade_conversa_whatsapp(p_empresa_id uuid,p_conversa_id uuid,p_last_message_at timestamptz,p_last_inbound_message_at timestamptz default null)
returns text language plpgsql security invoker set search_path to '' as $function$
declare v_status text;
begin
  update public.conversas c set
    last_message_at=greatest(coalesce(c.last_message_at,'-infinity'::timestamptz),coalesce(p_last_message_at,c.last_message_at)),
    last_inbound_message_at=case when p_last_inbound_message_at is null then c.last_inbound_message_at else greatest(coalesce(c.last_inbound_message_at,'-infinity'::timestamptz),p_last_inbound_message_at) end
  where c.empresa_id=p_empresa_id and c.id=p_conversa_id
    and ((p_last_message_at is not null and (c.last_message_at is null or p_last_message_at>c.last_message_at))
      or (p_last_inbound_message_at is not null and (c.last_inbound_message_at is null or p_last_inbound_message_at>c.last_inbound_message_at)))
  returning c.status into v_status;
  if v_status is null then select c.status into v_status from public.conversas c where c.empresa_id=p_empresa_id and c.id=p_conversa_id; end if;
  return v_status;
end $function$;
revoke all on function public.atualizar_atividade_conversa_whatsapp(uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.atualizar_atividade_conversa_whatsapp(uuid,uuid,timestamptz,timestamptz) to service_role;
