// O arquivo original permanece reproduzível no CRM, mas a IA deve receber
// o que foi efetivamente transcrito, não a URL efêmera do Instagram.
export function conteudoAudioInstagramParaIa(params: {
  conteudo: unknown;
  tipoMensagem: unknown;
  metadataJson: unknown;
  limite?: number;
}): string | null {
  if (params.tipoMensagem !== "audio") return null;
  const metadata = params.metadataJson && typeof params.metadataJson === "object" &&
    !Array.isArray(params.metadataJson)
    ? params.metadataJson as Record<string, unknown> : null;
  if (!metadata || !metadata.instagram) return null;
  const transcricao = typeof metadata.transcricao_audio === "string"
    ? metadata.transcricao_audio.trim() : "";
  if (!transcricao) {
    return "[O contato enviou um áudio pelo Instagram, mas não há transcrição disponível. Não infira o conteúdo pelo link da mídia.]";
  }
  const limite = Number.isFinite(params.limite) ? Math.max(100, Math.min(4000, Number(params.limite))) : 2800;
  return "[Transcrição do áudio recebido no Instagram: " +
    transcricao.slice(0, limite) + "]";
}
