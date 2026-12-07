create or replace function public.reivindicar_whatsapp_disparo_item(p_item_id uuid)
returns setof public.whatsapp_disparo_itens
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.whatsapp_disparo_autorizar_fila('item') then return; end if;
  perform public.cancelar_itens_numero_invalido_em_cooldown(p_item_id);
  perform public.cancelar_itens_rate_limit_em_cooldown(p_item_id);
  return query
    with candidato as (
      select item.id from public.whatsapp_disparo_itens item
      join public.whatsapp_disparo_campanhas campanha on campanha.id = item.campanha_id
      where item.id = p_item_id
        and ((item.status = 'pendente' and coalesce(item.next_attempt_at,item.created_at) <= now())
          or (item.status = 'processando' and item.locked_at < now() - interval '5 minutes'
            and item.message_id is null and not exists (select 1 from public.whatsapp_disparos_logs log where log.item_disparo_id=item.id)))
        and item.tentativas < item.max_tentativas and campanha.status in ('pendente','enviando')
      limit 1 for update of item skip locked
    ), atualizado as (
      update public.whatsapp_disparo_itens item set status='processando',tentativas=item.tentativas+1,locked_at=now(),
        erro=case when item.status='processando' then coalesce(item.erro,'Lock órfão recuperado automaticamente para nova tentativa.') else item.erro end,
        updated_at=now() from candidato where item.id=candidato.id returning item.*
    ), campanha_atualizada as (
      update public.whatsapp_disparo_campanhas campanha set status='enviando',started_at=coalesce(campanha.started_at,now()),updated_at=now()
      from (select distinct campanha_id from atualizado) atualizados where campanha.id=atualizados.campanha_id and campanha.status='pendente' returning campanha.id
    ) select atualizado.* from atualizado left join campanha_atualizada on campanha_atualizada.id=atualizado.campanha_id;
end;
$function$;
