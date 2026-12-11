-- Materializa pequenos lotes na mesma RPC/transacao, reutilizando a rotina
-- unitaria para preservar locks, idempotencia e retry individual.

create or replace function public.materializar_lote_protocolos_disparo(p_limite integer default 5)
returns integer
language plpgsql
set search_path to ''
as $function$
declare
  v_limite integer := least(greatest(coalesce(p_limite,5),1),10);
  v_processados integer := 0;
  v_processou boolean;
begin
  loop
    exit when v_processados >= v_limite;

    v_processou := public.materializar_proximo_protocolo_disparo();
    exit when not coalesce(v_processou,false);

    v_processados := v_processados + 1;
  end loop;

  return v_processados;
end
$function$;

revoke all on function public.materializar_lote_protocolos_disparo(integer) from public, anon, authenticated;
grant execute on function public.materializar_lote_protocolos_disparo(integer) to service_role;
