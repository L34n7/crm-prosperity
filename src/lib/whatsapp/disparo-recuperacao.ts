export const INTERVALO_RECUPERACAO_DISPARO_MS = 5 * 60 * 1000;

type ItemRecuperacao = {
  status: string;
  tentativas: number;
  message_id: string | null;
  qstash_message_id: string | null;
  qstash_publicado_at: string | null;
  next_attempt_at: string | null;
  created_at: string;
};

export function deveRecuperarEncadeamentoDisparo(
  item: ItemRecuperacao,
  agora: number
) {
  // Somente itens que nunca chegaram ao envio. Retentativas com resultado
  // incerto continuam sob a política normal do worker.
  if (
    item.status !== "pendente" ||
    item.tentativas !== 0 ||
    item.message_id ||
    !item.qstash_message_id
  ) return false;

  const devido = Date.parse(item.next_attempt_at || item.created_at);
  const publicado = Date.parse(item.qstash_publicado_at || item.created_at);
  return Number.isFinite(devido) && Number.isFinite(publicado) &&
    agora - Math.max(devido, publicado) >= INTERVALO_RECUPERACAO_DISPARO_MS;
}

export function tentativaPublicacaoRecuperacaoDisparo(agora: number) {
  // Chave distinta da publicação original e estável durante a janela.
  return Math.floor(agora / INTERVALO_RECUPERACAO_DISPARO_MS);
}
