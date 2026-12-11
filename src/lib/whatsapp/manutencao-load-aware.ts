import { getSupabaseAdmin } from "@/lib/supabase/admin";

export type EstadoManutencaoDisparos = {
  permitido: boolean;
  campanhas_ativas: number;
  nivel_pressao: number;
  protocolos_pendentes: number;
  idade_protocolo_segundos: number;
  motivo: string;
};

export async function verificarManutencaoDuranteDisparos(): Promise<EstadoManutencaoDisparos> {
  const { data, error } = await getSupabaseAdmin().rpc("whatsapp_disparo_manutencao_pode_executar");
  if (error) {
    console.warn("[DISPAROS] Manutencao adiada: controle de carga indisponivel", { erro: error.message });
    return {
      permitido: false,
      campanhas_ativas: 0,
      nivel_pressao: 3,
      protocolos_pendentes: 0,
      idade_protocolo_segundos: 0,
      motivo: "controle_indisponivel",
    };
  }
  const estado = (data || {}) as Partial<EstadoManutencaoDisparos>;
  return {
    permitido: estado.permitido === true,
    campanhas_ativas: Number(estado.campanhas_ativas || 0),
    nivel_pressao: Number(estado.nivel_pressao || 0),
    protocolos_pendentes: Number(estado.protocolos_pendentes || 0),
    idade_protocolo_segundos: Number(estado.idade_protocolo_segundos || 0),
    motivo: String(estado.motivo || "desconhecido"),
  };
}

export function respostaManutencaoAdiada(estado: EstadoManutencaoDisparos) {
  return {
    ok: true,
    adiado_por_disparo: true,
    motivo: estado.motivo,
    campanhas_ativas: estado.campanhas_ativas,
    nivel_pressao: estado.nivel_pressao,
    protocolos_pendentes: estado.protocolos_pendentes,
    idade_protocolo_segundos: estado.idade_protocolo_segundos,
  };
}
