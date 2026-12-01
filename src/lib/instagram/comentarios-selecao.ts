// Seleção determinística: mídia específica tem prioridade sobre regras gerais.
// Mantém a regra de um único Direct privado por comentário do Instagram.
export type RegraComentarioInstagram = {
  id: string;
  condicao: string;
  termo: string;
  instagram_media_id?: string | null;
};

export function normalizarComentarioInstagram(texto: string): string {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR").trim();
}

export function correspondeComentarioInstagram(
  regra: Pick<RegraComentarioInstagram, "condicao" | "termo">, texto: string,
): boolean {
  if (regra.condicao === "qualquer") return true;
  const termo = normalizarComentarioInstagram(regra.termo);
  const recebido = normalizarComentarioInstagram(texto);
  if (!termo || !recebido) return false;
  if (regra.condicao === "exata") return termo === recebido;
  if (regra.condicao === "contem") return recebido.includes(termo);
  return false;
}

export function escolherRegraComentarioInstagram<T extends RegraComentarioInstagram>(
  regras: readonly T[], texto: string, mediaId: string | null | undefined,
): T | null {
  const id = String(mediaId || "").trim();
  const elegiveis = regras.filter(regra =>
    (!regra.instagram_media_id || regra.instagram_media_id === id) &&
    correspondeComentarioInstagram(regra, texto));
  const peso = (regra: T) =>
    (regra.instagram_media_id ? 100 : 0) +
    (regra.condicao === "exata" ? 30 : regra.condicao === "contem" ? 20 : 10);
  return [...elegiveis].sort((a, b) => peso(b) - peso(a))[0] || null;
}
