import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { normalizeIntegrationIds } from "@/lib/agendas/integration-scope";
import { podeAcessarInstagram } from "@/lib/instagram/config";

// Nunca vincular uma conta de outra empresa ou fora do piloto Instagram.
export async function validarIntegracoesInstagramCalendario(
  empresaId: string, valor: unknown,
) {
  const ids = normalizeIntegrationIds(valor);
  if (!ids.length) return { ids, error: "" };
  if (!podeAcessarInstagram(empresaId)) {
    return { ids: [], error: "Instagram não está disponível para esta empresa." };
  }
  const { data, error } = await getSupabaseAdmin().from("integracoes_instagram")
    .select("id,status").eq("empresa_id",empresaId).in("id",ids);
  if (error) return { ids: [], error: "Não foi possível validar as contas Instagram." };
  const ativos = new Set((data || []).filter(item => item.status === "ativa").map(item=>item.id));
  if (ids.some(id => !ativos.has(id))) {
    return { ids: [], error: "Uma conta Instagram não está ativa ou não pertence à empresa." };
  }
  return { ids, error: "" };
}
