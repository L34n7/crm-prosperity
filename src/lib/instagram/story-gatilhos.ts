// Arbitragem pura e determinística do gatilho multicanal.
export type GatilhoComStory = {
  fluxo_id: string;
  tipo_gatilho: string;
  valor: string | null;
  condicao: string | null;
  instagram_story_id?: string | null;
  instagram_integracao_id?: string | null;
};

function normalizar(texto: unknown) {
  return String(texto ?? "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
}

export function correspondePalavraInstagram(gatilho: GatilhoComStory, texto: string) {
  if (gatilho.tipo_gatilho !== "palavra_chave") return false;
  const palavra = normalizar(gatilho.valor);
  const recebido = normalizar(texto);
  // Palavras-chave são usadas apenas para mensagens gerais do Direct.
  if (!palavra) return false;
  if (!recebido) return false;
  if (gatilho.condicao === "exata") return palavra === recebido;
  if (gatilho.condicao === "inicia_com") return recebido.startsWith(palavra);
  if (gatilho.condicao === "regex") return false; // Igual ao executor Instagram anterior.
  return recebido.includes(palavra);
}

// Ordem: Story exato > qualquer Story da conta > palavra-chave geral.
// O Story seleciona seu fluxo independentemente da palavra enviada.
// Somente o ID recebido no webhook pode acionar um gatilho de Story.
// Mensagens enviadas no Direct e no WhatsApp nunca acionam Story.
export function escolherGatilhoInstagram(
  gatilhos: readonly GatilhoComStory[],
  entrada: { texto: string; integracaoId: string;
    storyId?: string | null; storyIds?: string[] | null },
): { gatilho: GatilhoComStory; prioridade: "story" | "story_geral" | "palavra" } | null {
  const storyIds=[...new Set([
    entrada.storyId,...(entrada.storyIds||[]),
  ].map(v=>String(v||"").trim()).filter(Boolean))];
  if (storyIds.length) {
    const exato = gatilhos.find((g) =>
      storyIds.includes(String(g.instagram_story_id || "")) &&
      g.instagram_integracao_id === entrada.integracaoId &&
      g.tipo_gatilho === "palavra_chave");
    if (exato) return {gatilho:exato,prioridade:"story"};
    const qualquerStory = gatilhos.find((g) =>
      g.instagram_story_id === "*" &&
      g.instagram_integracao_id === entrada.integracaoId &&
      g.tipo_gatilho === "palavra_chave");
    if (qualquerStory) return {gatilho:qualquerStory,prioridade:"story_geral"};
  }
  const geral = gatilhos.find((g) =>
    !g.instagram_story_id && correspondePalavraInstagram(g, entrada.texto));
  return geral ? {gatilho:geral,prioridade:"palavra"} : null;
}
