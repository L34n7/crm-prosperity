// Contrato compartilhado pelo editor React Flow e pelo executor Instagram.
// Apenas os nós efetivamente executados pela API oficial recebem suporte.
export const TIPOS_NO_INSTAGRAM_SUPORTADOS = new Set([
  "inicio", "enviar_texto", "enviar_imagem", "enviar_video", "enviar_audio", "encerrar",
]);

export const AVISO_INSTAGRAM_NAO_SUPORTADO =
  "Esta funcionalidade não funciona no Instagram. O fluxo do Instagram para neste bloco; no WhatsApp o comportamento permanece inalterado.";

export function escopoInstagramDoFluxo(configuracao: unknown): string[] {
  if (!configuracao || typeof configuracao !== "object" || Array.isArray(configuracao)) return [];
  const escopo = (configuracao as Record<string, unknown>).integracoes_instagram;
  if (!escopo || typeof escopo !== "object" || Array.isArray(escopo)) return [];
  const ids = (escopo as Record<string, unknown>).ids;
  return Array.isArray(ids)
    ? [...new Set(ids.filter((item): item is string => typeof item === "string" && item.length > 0))]
    : [];
}

export function fluxoPermiteInstagram(configuracao: unknown, integracaoId: string) {
  return escopoInstagramDoFluxo(configuracao).includes(integracaoId);
}

export function motivoNoInstagramIncompativel(
  tipo: string, configuracao?: unknown, delaySegundos?: number | null
): string | null {
  if (Number(delaySegundos || 0) > 3) {
    return "O Instagram aceita nesta fase até 3 segundos de atraso por bloco. Reduza o delay para que o fluxo possa executar neste canal.";
  }
  if (!TIPOS_NO_INSTAGRAM_SUPORTADOS.has(tipo)) {
    return AVISO_INSTAGRAM_NAO_SUPORTADO;
  }
  if (tipo === "enviar_audio") {
    const cfg = configuracao && typeof configuracao === "object"
      ? configuracao as Record<string, unknown> : {};
    const url = String(cfg.midia_url || cfg.url || "").split("?")[0].toLowerCase();
    if (!url.endsWith(".m4a") && !url.endsWith(".mp4")) {
      return "Áudio no Instagram requer mídia M4A/AAC. O arquivo atual não é compatível; este bloco não será executado nesse canal.";
    }
  }
  return null;
}
