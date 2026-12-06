-- Pré-carrega em uma única ida ao Postgres o contexto necessário para um lote de status da Meta.
create or replace function public.carregar_contexto_whatsapp_status_webhook(p_message_ids text[])
returns jsonb language sql stable security invoker set search_path='' as $function$
  select jsonb_build_object(
    'mensagens',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select distinct on (m.mensagem_externa_id) m.id,m.empresa_id,m.conversa_id,m.mensagem_externa_id,m.status_envio,m.metadata_json,m.created_at,m.pricing_moeda,m.pricing_tarifa_unitaria,m.pricing_custo_usd,m.pricing_custo_brl,m.pricing_rate_card_id
      from public.mensagens m where m.mensagem_externa_id=any(p_message_ids) order by m.mensagem_externa_id,m.created_at desc
    ) x),'[]'::jsonb),
    'logs',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select distinct on (l.message_id) l.id,l.message_id,l.status,l.erro,l.metadata_json
      from public.whatsapp_disparos_logs l where l.message_id=any(p_message_ids) order by l.message_id,l.created_at desc
    ) x),'[]'::jsonb),
    'itens',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select distinct on (i.message_id) i.id,i.message_id,i.campanha_id,i.empresa_id,i.integracao_whatsapp_id,i.template_id,i.contato_id,i.numero,i.telefone_normalizado,i.status,i.erro_codigo_meta,i.metadata_json
      from public.whatsapp_disparo_itens i where i.message_id=any(p_message_ids) order by i.message_id,i.created_at desc
    ) x),'[]'::jsonb)
  );
$function$;
revoke execute on function public.carregar_contexto_whatsapp_status_webhook(text[]) from public,anon,authenticated;
grant execute on function public.carregar_contexto_whatsapp_status_webhook(text[]) to service_role;
