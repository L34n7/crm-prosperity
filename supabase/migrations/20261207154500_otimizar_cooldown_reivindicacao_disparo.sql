-- Evita executar a limpeza global de cooldowns no caminho critico de cada item.
-- Com p_item_id informado, primeiro faz uma consulta pontual e so executa UPDATE
-- quando o contato realmente possui cooldown ativo.

create or replace function public.cancelar_itens_numero_invalido_em_cooldown(p_item_id uuid default null)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare v_total integer := 0;
begin
  if p_item_id is null then
    update public.whatsapp_disparo_cooldowns c
    set ativo=false, updated_at=now(),
        metadata_json=coalesce(c.metadata_json,'{}'::jsonb)||jsonb_build_object('liberado_automaticamente_em',now(),'motivo_liberacao','fim_cooldown_numero_invalido_24h')
    where c.ativo=true and c.motivo='meta_131026' and c.expira_em<=now();
  elsif not exists (
    select 1
    from public.whatsapp_disparo_itens i
    join public.whatsapp_disparo_cooldowns c
      on c.empresa_id=i.empresa_id
     and c.telefone_normalizado=regexp_replace(coalesce(i.telefone_normalizado,i.numero,''),'[^0-9]','','g')
    where i.id=p_item_id and i.status='pendente'
      and c.motivo='meta_131026' and c.ativo=true and c.expira_em>now()
  ) then return 0;
  end if;

  update public.whatsapp_disparo_itens i
  set status='cancelado',
      erro='Envio bloqueado por 24 horas: o numero esta marcado para revisao apos erro 131026 da Meta.',
      locked_at=null, processed_at=now(), updated_at=now(),
      metadata_json=coalesce(i.metadata_json,'{}'::jsonb)||jsonb_build_object(
        'motivo_cancelamento','numero_invalido_131026_cooldown_24h','cooldown_escopo','contato',
        'contato_em_revisao',true,'cancelado_antes_envio_meta',true,'cancelado_em',now())
  where i.status='pendente' and (p_item_id is null or i.id=p_item_id)
    and exists (
      select 1 from public.whatsapp_disparo_cooldowns c
      where c.empresa_id=i.empresa_id
        and c.telefone_normalizado=regexp_replace(coalesce(i.telefone_normalizado,i.numero,''),'[^0-9]','','g')
        and c.motivo='meta_131026' and c.ativo=true and c.expira_em>now()
    );
  get diagnostics v_total=row_count;
  return v_total;
end; $$;

create or replace function public.cancelar_itens_rate_limit_em_cooldown(p_item_id uuid default null)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare v_total integer := 0;
begin
  if p_item_id is null then
    update public.whatsapp_disparo_cooldowns c
    set ativo=false, updated_at=now(),
        metadata_json=coalesce(c.metadata_json,'{}'::jsonb)||jsonb_build_object('liberado_automaticamente_em',now(),'motivo_liberacao','fim_cooldown_rate_limit_131048_12h')
    where c.ativo=true and c.erro_codigo_meta=131048 and c.expira_em<=now();
  elsif not exists (
    select 1
    from public.whatsapp_disparo_itens i
    join public.whatsapp_disparo_cooldowns c
      on c.empresa_id=i.empresa_id
     and c.telefone_normalizado=regexp_replace(coalesce(i.telefone_normalizado,i.numero,''),'[^0-9]','','g')
    where i.id=p_item_id and i.status='pendente'
      and c.erro_codigo_meta=131048 and c.ativo=true and c.expira_em>now()
  ) then return 0;
  end if;

  update public.whatsapp_disparo_itens i
  set status='cancelado',
      erro='Envio bloqueado: este contato esta em pausa de 12 horas apos rate limit 131048 da Meta.',
      locked_at=null, processed_at=now(), updated_at=now(),
      metadata_json=coalesce(i.metadata_json,'{}'::jsonb)||jsonb_build_object(
        'motivo_cancelamento','rate_limit_131048_cooldown_12h','cooldown_escopo','contato',
        'cancelado_antes_envio_meta',true,'cancelado_em',now())
  where i.status='pendente' and (p_item_id is null or i.id=p_item_id)
    and exists (
      select 1 from public.whatsapp_disparo_cooldowns c
      where c.empresa_id=i.empresa_id
        and c.telefone_normalizado=regexp_replace(coalesce(i.telefone_normalizado,i.numero,''),'[^0-9]','','g')
        and c.erro_codigo_meta=131048 and c.ativo=true and c.expira_em>now()
    );
  get diagnostics v_total=row_count;
  return v_total;
end; $$;
