-- Tratar fluxos padrão por canal sem misturar escopos antigos do WhatsApp.
create or replace function public.crm_validar_fluxo_padrao_por_integracao()
returns trigger language plpgsql set search_path to 'public' as $function$
declare
  v_fluxo_conflitante_id uuid;
  v_fluxo_conflitante_nome text;
  v_instagram_ids_new text[];
begin
  if coalesce(new.fluxo_padrao, false) = false or new.status = 'arquivado' then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext(new.empresa_id::text));
  select coalesce(array_agg(id_valor), array[]::text[])
    into v_instagram_ids_new
  from jsonb_array_elements_text(
    case when jsonb_typeof(new.configuracao_json->'integracoes_instagram'->'ids')='array'
      then new.configuracao_json->'integracoes_instagram'->'ids'
      else '[]'::jsonb end
  ) as id_valor;
  select fluxo.id, fluxo.nome
    into v_fluxo_conflitante_id, v_fluxo_conflitante_nome
  from public.automacao_fluxos as fluxo
  where fluxo.empresa_id = new.empresa_id
    and fluxo.fluxo_padrao = true
    and fluxo.status <> 'arquivado'
    and fluxo.id <> new.id
    and (
      (
        new.canal = 'whatsapp' and fluxo.canal = 'whatsapp'
        and public.crm_automacao_fluxos_escopos_padrao_conflitam(
          new.configuracao_json, fluxo.configuracao_json
        )
      )
      or
      (
        cardinality(v_instagram_ids_new) > 0
        and exists (
          select 1 from unnest(v_instagram_ids_new) as novo_id
          join jsonb_array_elements_text(
            case when jsonb_typeof(fluxo.configuracao_json->'integracoes_instagram'->'ids')='array'
              then fluxo.configuracao_json->'integracoes_instagram'->'ids'
              else '[]'::jsonb end
          ) as atual_id on atual_id.value = novo_id
        )
      )
    )
  limit 1;
  if v_fluxo_conflitante_id is not null then
    raise exception 'Uma ou mais integrações deste fluxo já possuem outro fluxo padrão.'
    using errcode = '23505',
    constraint = 'automacao_fluxos_padrao_por_integracao_unique',
    detail = format('Fluxo conflitante: %s (%s)',
      coalesce(v_fluxo_conflitante_nome,'sem nome'),v_fluxo_conflitante_id);
  end if;
  return new;
end;
$function$;
