-- Consolida a validacao dos cooldowns 131026/131048 no proprio claim.
-- Evita duas chamadas de funcao por item sem alterar a protecao contra duplicidade.

create or replace function public.reivindicar_whatsapp_disparo_item(p_item_id uuid)
returns setof public.whatsapp_disparo_itens
language plpgsql security definer set search_path to 'public' as $$
declare v_bloqueio text;
begin
  if not public.whatsapp_disparo_autorizar_fila('item') then return; end if;

  select case
    when bool_or(c.motivo='meta_131026') then '131026'
    when bool_or(c.erro_codigo_meta=131048) then '131048'
    else null
  end into v_bloqueio
  from public.whatsapp_disparo_itens i
  join public.whatsapp_disparo_cooldowns c
    on c.empresa_id=i.empresa_id
   and c.telefone_normalizado=regexp_replace(coalesce(i.telefone_normalizado,i.numero,''),'[^0-9]','','g')
   and c.ativo=true and c.expira_em>now()
   and (c.motivo='meta_131026' or c.erro_codigo_meta=131048)
  where i.id=p_item_id and i.status='pendente';

  if v_bloqueio is not null then
    update public.whatsapp_disparo_itens i
    set status='cancelado',
        erro=case when v_bloqueio='131026'
          then 'Envio bloqueado por 24 horas: o numero esta marcado para revisao apos erro 131026 da Meta.'
          else 'Envio bloqueado: este contato esta em pausa de 12 horas apos rate limit 131048 da Meta.' end,
        locked_at=null,processed_at=now(),updated_at=now(),
        metadata_json=coalesce(i.metadata_json,'{}'::jsonb) ||
          case when v_bloqueio='131026'
            then jsonb_build_object('motivo_cancelamento','numero_invalido_131026_cooldown_24h','cooldown_escopo','contato','contato_em_revisao',true,'cancelado_antes_envio_meta',true,'cancelado_em',now())
            else jsonb_build_object('motivo_cancelamento','rate_limit_131048_cooldown_12h','cooldown_escopo','contato','cancelado_antes_envio_meta',true,'cancelado_em',now()) end
    where i.id=p_item_id and i.status='pendente';
    return;
  end if;

  return query
  with candidato as (
    select item.id
    from public.whatsapp_disparo_itens item
    join public.whatsapp_disparo_campanhas campanha on campanha.id=item.campanha_id
    where item.id=p_item_id
      and ((item.status='pendente' and coalesce(item.next_attempt_at,item.created_at)<=now())
        or (item.status='processando' and item.locked_at<now()-interval '5 minutes'
          and item.message_id is null
          and not exists(select 1 from public.whatsapp_disparos_logs log where log.item_disparo_id=item.id)))
      and item.tentativas<item.max_tentativas
      and campanha.status in ('pendente','enviando')
    limit 1 for update of item skip locked
  ), atualizado as (
    update public.whatsapp_disparo_itens item
    set status='processando',tentativas=item.tentativas+1,locked_at=now(),
        erro=case when item.status='processando' then coalesce(item.erro,'Lock órfão recuperado automaticamente para nova tentativa.') else item.erro end,
        updated_at=now()
    from candidato where item.id=candidato.id returning item.*
  ), campanha_atualizada as (
    update public.whatsapp_disparo_campanhas campanha
    set status='enviando',started_at=coalesce(campanha.started_at,now()),updated_at=now()
    from (select distinct campanha_id from atualizado) atualizados
    where campanha.id=atualizados.campanha_id and campanha.status='pendente'
    returning campanha.id
  )
  select atualizado.* from atualizado
  left join campanha_atualizada on campanha_atualizada.id=atualizado.campanha_id;
end; $$;

revoke all on function public.reivindicar_whatsapp_disparo_item(uuid) from public, anon, authenticated;
grant execute on function public.reivindicar_whatsapp_disparo_item(uuid) to service_role;
