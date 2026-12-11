create or replace function public.whatsapp_disparo_manutencao_pode_executar()
returns jsonb
language plpgsql
set search_path to ''
as $function$
declare
  v_pressao jsonb;
  v_campanhas integer := 0;
  v_nivel integer := 0;
  v_protocolos integer := 0;
  v_idade integer := 0;
begin
  v_pressao := public.whatsapp_disparo_controle_adaptativo();
  v_nivel := coalesce((v_pressao->>'nivel_numero')::integer,0);
  v_protocolos := coalesce((v_pressao->>'backlog_protocolos')::integer,0);
  v_idade := coalesce((v_pressao->>'idade_protocolo_segundos')::integer,0);
  select count(*)::integer into v_campanhas
  from public.whatsapp_disparo_campanhas c
  where c.status in ('enviando','processando')
    and coalesce(c.updated_at,c.created_at)>=now()-interval '30 minutes'
    and (coalesce(c.total_pendentes,0)>0 or coalesce(c.total_processando,0)>0
      or exists(select 1 from public.whatsapp_disparo_itens i where i.campanha_id=c.id and i.status in ('pendente','processando') limit 1));
  return jsonb_build_object(
    'permitido',v_campanhas=0 and v_nivel=0 and v_protocolos=0,
    'campanhas_ativas',v_campanhas,'nivel_pressao',v_nivel,
    'protocolos_pendentes',v_protocolos,'idade_protocolo_segundos',v_idade,
    'motivo',case when v_campanhas>0 then 'campanha_ativa'
      when v_nivel>0 or v_protocolos>0 then 'materializacao_em_pressao' else 'normal' end);
end
$function$;
revoke all on function public.whatsapp_disparo_manutencao_pode_executar() from public,anon,authenticated;
grant execute on function public.whatsapp_disparo_manutencao_pode_executar() to service_role;
