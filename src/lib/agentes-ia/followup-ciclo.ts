/** Ciclo de inatividade novo para cada mensagem recebida; limite de tentativas só dentro desse ciclo. */
export function podeIniciarCicloFollowup(p: {
  respostaEnviada: boolean;
  acaoCriticaExecutada: boolean;
  transferidoHumano?: boolean;
  ultimaMensagemContatoId?: string | null;
  numeroDestino?: string | null;
  mensagensSaida: string[];
}): boolean {
  return p.respostaEnviada && !p.acaoCriticaExecutada &&
    p.transferidoHumano !== true &&
    Boolean(String(p.ultimaMensagemContatoId || "").trim()) &&
    Boolean(String(p.numeroDestino || "").trim()) &&
    p.mensagensSaida.some((texto) => Boolean(String(texto || "").trim()));
}
/** Não exigir interrogação no fechamento de um pitch comercial. */
export function mensagemPermiteAcompanhamento(texto: unknown): boolean {
  return Boolean(String(texto || "").trim());
}

/** Respeita pedidos explícitos de pausa, recusa ou não contato.
 * Uma objeção como "vou pensar" não configura pedido de parar. */
export function contatoPediuPausaExplicita(valor: unknown): boolean {
  const texto = String(valor || "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!texto) return false;
  return /\b(?:nao quero|nao tenho interesse|sem interesse|pare|para de|nao me chame|nao me mande)\b/.test(texto) ||
    /\b(?:agora|por enquanto)\s+nao\b/.test(texto) ||
    /\b(?:te retorno|te chamo|falo com voce)\s+(?:depois|mais tarde)\b/.test(texto) ||
    /\b(?:depois|mais tarde)\s+(?:te retorno|te chamo|falo)\b/.test(texto) ||
    /\b(?:vou|irei)\s+(?:te\s+)?(?:chamar|retornar|voltar)\s+(?:depois|mais tarde)\b/.test(texto);
}

/**
 * Preserva a distância entre follow-ups mesmo se uma tentativa foi recuperada
 * depois do horário original; evita vários envios seguidos por atraso no job.
 * Os intervalos configurados são cumulativos desde a última entrada do cliente.
 */
export function calcularProximaExecucaoFollowupMs(params: {
  referenciaInatividadeMs: number;
  intervaloMinutos: number;
  intervaloAnteriorMinutos: number;
  ultimaTentativaEnviadaMs?: number | null;
}): number {
  const base = params.referenciaInatividadeMs + params.intervaloMinutos * 60_000;
  if (typeof params.ultimaTentativaEnviadaMs !== "number" ||
      !Number.isFinite(params.ultimaTentativaEnviadaMs)) {
    return base;
  }
  const entreTentativasMinutos = Math.max(
    1,
    params.intervaloMinutos - params.intervaloAnteriorMinutos,
  );
  return Math.max(
    base,
    params.ultimaTentativaEnviadaMs + entreTentativasMinutos * 60_000,
  );
}

/** Restringe mensagens de retomada a um intervalo diário opcional e local. */
export type JanelaEnvioFollowup = {
  ativo?: boolean;
  inicio?: string;
  fim?: string;
  timezone?: string;
};

function minutosLocais(instanteMs: number, timezone: string): number {
  const partes = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(instanteMs));
  return Number(partes.find((x) => x.type === "hour")?.value || 0) * 60
    + Number(partes.find((x) => x.type === "minute")?.value || 0);
}

function limitesDaJanela(janela: JanelaEnvioFollowup | null | undefined) {
  if (!janela?.ativo) return null;
  const inicio = String(janela.inicio || ""), fim = String(janela.fim || "");
  if (!/^([01]\\d|2[0-3]):[0-5]\\d$/.test(inicio) ||
      !/^([01]\\d|2[0-3]):[0-5]\\d$/.test(fim)) return null;
  const inicioMin = Number(inicio.slice(0,2)) * 60 + Number(inicio.slice(3));
  const fimMin = Number(fim.slice(0,2)) * 60 + Number(fim.slice(3));
  if (fimMin <= inicioMin) return null;
  return {inicioMin, fimMin, timezone: janela.timezone || "America/Sao_Paulo"};
}

export function envioFollowupDentroDoHorario(instanteMs: number, janela: JanelaEnvioFollowup | null | undefined) {
  const limites = limitesDaJanela(janela);
  if (!limites) return true;
  const minutos = minutosLocais(instanteMs, limites.timezone);
  return minutos >= limites.inicioMin && minutos < limites.fimMin;
}

export function ajustarEnvioFollowupParaHorario(instanteMs: number, janela: JanelaEnvioFollowup | null | undefined) {
  const limites = limitesDaJanela(janela);
  if (!limites) return instanteMs;
  let futuroMs = instanteMs;
  for (let tentativa = 0; tentativa < 4; tentativa++) {
    const minutos = minutosLocais(futuroMs, limites.timezone);
    if (minutos >= limites.inicioMin && minutos < limites.fimMin) return futuroMs;
    const espera = minutos < limites.inicioMin
      ? limites.inicioMin - minutos
      : 24 * 60 - minutos + limites.inicioMin;
    futuroMs += espera * 60_000;
  }
  return futuroMs;
}
