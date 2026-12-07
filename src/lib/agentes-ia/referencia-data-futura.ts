/**
 * Referência temporal compartilhada pelos agentes de IA do CRM.
 * Datas sem ano representam a próxima ocorrência futura; anos explícitos nunca são alterados.
 * Funções puras para testes e reuso em hospedagem, agenda e serviços.
 */
const MESES = [
  "janeiro", "fevereiro", "marco", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
] as const;
const MESES_REGEX = MESES.join("|");

export type PeriodoFuturoInferido = {
  inicio: string;
  fim: string | null;
  mesReferencia: number;
  anoReferencia: number;
};

function simplificar(texto: string) {
  return String(texto || "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function hojeNaZona(timezone = "America/Sao_Paulo", agora = new Date()) {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
    });
  }
  const partes = formatter.formatToParts(agora);
  const valor = (nome: string) => Number(partes.find(p => p.type === nome)?.value || 0);
  const ano = valor("year");
  const mes = valor("month");
  const dia = valor("day");
  return [ano, String(mes).padStart(2, "0"), String(dia).padStart(2, "0")].join("-");
}

function isoValido(ano: number, mes: number, dia: number): string | null {
  if (ano < 1900 || mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  if (data.getUTCFullYear() !== ano || data.getUTCMonth() + 1 !== mes
      || data.getUTCDate() !== dia) return null;
  return [ano, String(mes).padStart(2, "0"), String(dia).padStart(2, "0")].join("-");
}

function proximaOcorrencia(mes: number, dia: number, minimo: string): string | null {
  const anoInicial = Number(minimo.slice(0, 4));
  for (let ano = anoInicial; ano < anoInicial + 9; ano++) {
    const data = isoValido(ano, mes, dia);
    if (data && data >= minimo) return data;
  }
  return null;
}

const ANO_EXPLICITO = /\b(?:19|20)\d{2}\b|\b\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2}\b/;

/** Interpreta somente referências sem ano. Não transforma anos explícitos ou datas históricas. */
export function inferirPeriodoFuturo(
  mensagem: string,
  timezone = "America/Sao_Paulo",
  agora = new Date(),
): PeriodoFuturoInferido | null {
  const texto = simplificar(mensagem);
  if (!texto || ANO_EXPLICITO.test(texto)) return null;

  const hoje = hojeNaZona(timezone, agora);
  const anoAtual = Number(hoje.slice(0, 4));
  const proximoAnoExplicito = /\b(?:ano que vem|proximo ano|ano seguinte)\b/.test(texto);
  const inicioMinimo = proximoAnoExplicito ? String(anoAtual + 1) + "-01-01" : hoje;

  const meses = new RegExp("\\b(" + MESES_REGEX + ")\\b");
  const monthNumber = (nome: string) => MESES.indexOf(nome as typeof MESES[number]) + 1;

  let diaInicial: number | null = null;
  let mesInicial: number | null = null;
  let diaFinal: number | null = null;
  let mesFinal: number | null = null;

  const intervaloNumerico = texto.match(/\b(\d{1,2})[\/.-](\d{1,2})\s*(?:a|ate|e|-)\s*(\d{1,2})[\/.-](\d{1,2})\b/);
  const intervaloExtenso = texto.match(new RegExp("\\b(\\d{1,2})\\s*(?:a|ate|e|-)\\s*(\\d{1,2})\\s+de\\s+(" + MESES_REGEX + ")\\b"));
  const dataNumerica = texto.match(/\b(\d{1,2})[\/.-](\d{1,2})\b/);
  const dataExtenso = texto.match(new RegExp("\\b(\\d{1,2})\\s+de\\s+(" + MESES_REGEX + ")\\b"));
  const nomeMes = texto.match(meses);

  if (intervaloNumerico) {
    diaInicial = Number(intervaloNumerico[1]);
    mesInicial = Number(intervaloNumerico[2]);
    diaFinal = Number(intervaloNumerico[3]);
    mesFinal = Number(intervaloNumerico[4]);
  } else if (intervaloExtenso) {
    diaInicial = Number(intervaloExtenso[1]);
    diaFinal = Number(intervaloExtenso[2]);
    mesInicial = mesFinal = monthNumber(intervaloExtenso[3]);
  } else if (dataNumerica) {
    diaInicial = Number(dataNumerica[1]);
    mesInicial = Number(dataNumerica[2]);
  } else if (dataExtenso) {
    diaInicial = Number(dataExtenso[1]);
    mesInicial = monthNumber(dataExtenso[2]);
  } else if (nomeMes) {
    mesInicial = monthNumber(nomeMes[1]);
  }

  if (!mesInicial || mesInicial > 12) return null;
  if (diaInicial !== null && (diaInicial < 1 || diaInicial > 31)) return null;
  if (diaFinal !== null && (diaFinal < 1 || diaFinal > 31)) return null;

  // Sem dia, mês atual ainda pode receber solicitações; caso contrário, use o próximo ano.
  const inicio = proximaOcorrencia(mesInicial, diaInicial ?? 1,
    diaInicial === null
      ? (inicioMinimo.slice(0, 4) + "-" + inicioMinimo.slice(5, 7) + "-01")
      : inicioMinimo);
  if (!inicio) return null;
  let inicioReal = inicio;
  if (diaInicial === null) {
    const mesSolicitado = String(mesInicial).padStart(2, "0");
    const mesHoje = inicioMinimo.slice(5, 7);
    if (mesHoje === mesSolicitado && inicio.slice(0, 4) === inicioMinimo.slice(0, 4)) {
      inicioReal = inicioMinimo; // mês corrente: não volte ao dia 1.
    }
  }

  let fim: string | null = null;
  if (diaFinal !== null && mesFinal !== null) {
    // Não interprete intervalo invertido no mesmo mês como ano seguinte.
    if (mesFinal === mesInicial && diaFinal < (diaInicial || 1)) return null;
    fim = proximaOcorrencia(mesFinal, diaFinal, inicioReal);
    if (!fim || fim < inicioReal) return null;
  }
  return {
    inicio: inicioReal, fim, mesReferencia: mesInicial,
    anoReferencia: Number(inicioReal.slice(0, 4)),
  };
}

function dataBR(iso: string) {
  return iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4);
}

/** Contexto injetado pelo backend, não depende do prompt individual. */
export function orientacaoTemporalDoBackend(
  mensagem: string,
  timezone = "America/Sao_Paulo",
  agora = new Date(),
) {
  const hoje = hojeNaZona(timezone, agora);
  const referencia = inferirPeriodoFuturo(mensagem, timezone, agora);
  const regra = [
    "REGRA GLOBAL PRIORITÁRIA DE DATAS (SERVIDOR):",
    "Hoje na empresa (" + timezone + "): " + dataBR(hoje) + ".",
    "Para reservas, hospedagens, passeios e agendamentos: se o cliente informar dia/mês ou só o mês SEM ano, considere a próxima ocorrência futura. Se a data já passou neste ano, use o próximo ano.",
    "Não pergunte nem sugira ano passado em uma solicitação futura sem ano. Não confunda 'próxima ocorrência de maio' com 'próximo mês'.",
    "Se o cliente especificar um ano, RESPEITE o ano informado, mesmo se estiver no passado: nesse caso peça correção, sem alterar silenciosamente.",
    "Só pergunte o ano se houver contradição real. Não trate um agendamento como reserva confirmada sem executar a ferramenta correspondente.",
  ];
  if (referencia) {
    const periodo = referencia.fim
      ? dataBR(referencia.inicio) + " até " + dataBR(referencia.fim)
      : dataBR(referencia.inicio);
    regra.push("REFERÊNCIA DA ÚLTIMA MENSAGEM CALCULADA NO BACKEND: " + periodo
      + ". Use o ano dessas datas; não solicite confirmação do ano se o cliente não apresentou contradição.");
  }
  return regra.join("\n");
}

/** Última barreira contra o erro específico: ano passado associado à data implícita do cliente. */
export function protegerAnoFuturoNaResposta(
  mensagens: string[], mensagemCliente: string,
  timezone = "America/Sao_Paulo", agora = new Date(),
) {
  const referencia = inferirPeriodoFuturo(mensagemCliente, timezone, agora);
  if (!referencia) return mensagens;
  const anoCorrigido = referencia.anoReferencia;
  const mesesExtenso = "janeiro|fevereiro|março|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro";
  const padraoMesAno = new RegExp("\\b(" + mesesExtenso + ")\\s+de\\s+((?:19|20)\\d{2})\\b", "gi");
  const padraoDiaMesAno = /\b(\d{1,2})([\/.-])(\d{1,2})\2((?:19|20)\d{2})\b/g;
  return mensagens.map(mensagem => {
    const corrigida = mensagem
      .replace(padraoMesAno, (original, mesNome: string, ano: string) => {
        const mes = MESES.indexOf(simplificar(mesNome) as typeof MESES[number]) + 1;
        return mes === referencia.mesReferencia && Number(ano) < anoCorrigido
          ? mesNome + " de " + anoCorrigido : original;
      })
      .replace(padraoDiaMesAno, (original, dia: string, separador: string, mes: string, ano: string) => {
        const dataISO = isoValido(Number(anoCorrigido), Number(mes), Number(dia));
        const reconhecida = dataISO && (dataISO === referencia.inicio || dataISO === referencia.fim);
        return reconhecida && Number(ano) < anoCorrigido
          ? dia + separador + mes + separador + anoCorrigido : original;
      });

    // Uma pergunta de confirmação do ano é desnecessária quando o ano
    // foi inferido de forma inequívoca pela próxima ocorrência futura.
    const perguntaAno = /(?:confirmar\s+(?:o\s+)?ano|qual\s+(?:é\s+|e\s+|seria\s+)?(?:o\s+)?ano|de\s+que\s+ano|voc[eê]\s+se\s+refere\s+a[^\n.!?]{0,100}(?:19|20)\d{2})/i;
    if (!perguntaAno.test(corrigida)) return corrigida;
    const periodo = referencia.fim
      ? dataBR(referencia.inicio) + " a " + dataBR(referencia.fim)
      : dataBR(referencia.inicio);
    return "Considerei o período de " + periodo
      + ", a próxima ocorrência futura. Se desejar outro ano, é só me informar.";
  });
}
