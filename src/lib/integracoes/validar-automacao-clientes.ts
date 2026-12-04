import { getSupabaseAdmin } from "@/lib/supabase/admin";

const supabase = getSupabaseAdmin();
type Acao = { tipo_acao?: string; configuracao_json?: Record<string, unknown> };
type Gatilho = { evento?: string; tipo?: string; configuracao_json?: Record<string, unknown> };

export const ACAO_SINCRONIZAR_CLIENTES = "integracao.sincronizar_clientes";
export const EVENTO_AGENDAMENTO_CLIENTES = "integracao.agendamento";

export function validarDefinicaoAgendamento(
  gatilhos: Gatilho[],
  acoes: Acao[],
  condicoes: unknown[] = [],
) {
  const sincronizacoes = acoes.filter((acao) => acao.tipo_acao === ACAO_SINCRONIZAR_CLIENTES);
  if (!sincronizacoes.length) return false;
  if (sincronizacoes.length !== 1 || acoes.length !== 1 || gatilhos.length !== 1 ||
      gatilhos[0]?.tipo !== "agendamento" ||
      gatilhos[0]?.evento !== EVENTO_AGENDAMENTO_CLIENTES ||
      condicoes.length > 0) {
    throw new Error("A sincronização geral deve usar somente o gatilho Horário programado e a ação Sincronizar clientes, sem outras ações ou condições.");
  }
  const horario = String(gatilhos[0].configuracao_json?.horario_local || "07:00");
  const frequencia = String(gatilhos[0].configuracao_json?.frequencia || "diaria");
  const diaSemana = Number(gatilhos[0].configuracao_json?.dia_semana ?? 1);
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(horario) ||
      !["diaria", "semanal"].includes(frequencia) ||
      (frequencia === "semanal" && (!Number.isInteger(diaSemana) || diaSemana < 0 || diaSemana > 6))) {
    throw new Error("Configure corretamente a frequência, o dia da semana e o horário da sincronização.");
  }
  if (!String(sincronizacoes[0].configuracao_json?.integracao_id || "").trim()) {
    throw new Error("Selecione uma integração externa antes de salvar a sincronização.");
  }
  return true;
}

export async function validarConectorClientes(
  empresaId: string, integracaoId: string, exigirListagemValidada: boolean,
) {
  const { data, error } = await supabase.from("integracoes_api_externas")
    .select("id,tipo,status,clientes_listagem_validada_em,clientes_mapeamento_json")
    .eq("empresa_id", empresaId).eq("id", integracaoId).maybeSingle();
  if (error) throw error;
  if (!data || data.tipo !== "sgp" || data.status !== "ativa") {
    throw new Error("Selecione uma conexão SGP ativa e mapeada para clientes.");
  }
  if (exigirListagemValidada && (!data.clientes_listagem_validada_em ||
      (data.clientes_mapeamento_json as Record<string, unknown> | null)?.paginacao_confirmada !== true)) {
    throw new Error("Antes de ativar, valide a consulta em massa do SGP na etapa Ações da automação.");
  }
  return data;
}

export async function validarConfiguracaoSincronizacao(params: {
  empresaId: string;
  gatilhos: Gatilho[];
  acoes: Acao[];
  condicoes?: unknown[];
  exigirListagemValidada: boolean;
}) {
  const existe = validarDefinicaoAgendamento(params.gatilhos, params.acoes, params.condicoes || []);
  if (!existe) return false;
  const id = String(params.acoes[0].configuracao_json?.integracao_id || "").trim();
  await validarConectorClientes(params.empresaId, id, params.exigirListagemValidada);
  return true;
}
