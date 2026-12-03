/** Texto efetivo de uma mensagem: marcadores de mídia, nomes de arquivo e URLs de armazenamento não representam intenção comercial. */
export type MensagemConteudoClassificavel = {
  conteudo?: string | null;
  tipo_mensagem?: string | null;
  metadata_json?: unknown;
};

const TIPOS_MIDIA = new Set([
  "imagem", "image", "foto", "photo", "audio", "video", "documento", "document", "arquivo", "file", "midia", "media", "sticker", "figurinha", "unsupported",
]);

const ETIQUETAS_VAZIAS = new Set([
  "imagem", "imagem recebida", "foto", "foto recebida", "audio", "audio recebido",
  "video", "video recebido", "documento", "documento recebido", "arquivo", "arquivo recebido",
  "midia", "midia recebida", "sticker", "figurinha", "figurinhas",
  "mensagem nao suportada pela api do whatsapp", "mensagem nao suportada", "unsupported",
  "image", "image received", "photo", "audio message", "voice message", "video received", "document", "file", "media",
]);

function normalizarEtiqueta(texto: string) {
  return texto.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/[\u200D\uFE0E\uFE0F]/g, "")
    .replace(/^[\s\[\](){}:.,;!\-–—]+|[\s\[\](){}:.,;!\-–—]+$/g, "")
    .replace(/\s+/g, " ")
    .trim().toLowerCase();
}

function limparTexto(valor: unknown, tipo: string) {
  if (typeof valor !== "string") return "";
  const texto = valor.trim();
  if (!texto || ETIQUETAS_VAZIAS.has(normalizarEtiqueta(texto))) return "";

  // O link isolado de uma mídia é um localizador do arquivo, não uma legenda.
  if (TIPOS_MIDIA.has(tipo) && /^https?:\/\/\S+$/i.test(texto)) return "";

  const semEmoji = normalizarEtiqueta(texto);
  if (TIPOS_MIDIA.has(tipo) &&
    /^(?:documento|arquivo)\s*:\s*[^\n]+\.(?:pdf|docx?|xlsx?|pptx?|txt|csv|vcf|xml|zip|rar|jpe?g|png|webp|heic|p7m)$/i.test(semEmoji)) return "";

  // Legendas podem começar com "📷 Imagem: ..." ou "🎤 Áudio: ...".
  const semPrefixo = texto.replace(/^\s*[\p{Extended_Pictographic}\u200D\uFE0E\uFE0F\s]*(?:imagem|foto|[áa]udio|v[íi]deo|documento|arquivo|m[íi]dia)\s*:\s*/iu, "").trim();
  if (semPrefixo !== texto && !ETIQUETAS_VAZIAS.has(normalizarEtiqueta(semPrefixo))) {
    return semPrefixo.slice(0, 1800);
  }
  return texto.slice(0, 1800);
}

function campoTexto(metadata: unknown, campo: string) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return "";
  const valor = (metadata as Record<string, unknown>)[campo];
  return typeof valor === "string" ? valor : "";
}

/** Preserva a legenda ou transcrição real, inclusive quando o corpo original é só "📷 Imagem" ou "🎤 Áudio". */
export function extrairTextoClassificavel(mensagem: MensagemConteudoClassificavel) {
  const tipo = String(mensagem.tipo_mensagem || "texto").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  if (tipo === "audio") {
    const transcricao = limparTexto(campoTexto(mensagem.metadata_json, "transcricao_audio"), tipo);
    if (transcricao) return transcricao;
  }
  const conteudo = limparTexto(mensagem.conteudo, tipo);
  if (conteudo) return conteudo;
  if (TIPOS_MIDIA.has(tipo)) {
    for (const campo of ["caption", "legenda"]) {
      const legenda = limparTexto(campoTexto(mensagem.metadata_json, campo), tipo);
      if (legenda) return legenda;
    }
  }
  return "";
}
