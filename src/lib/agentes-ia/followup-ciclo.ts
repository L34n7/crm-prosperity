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

/** Os horários novos são de bloqueio; janelas antigas, sem modo, eram permitidas.
 * Converter ao complemento preserva o comportamento de todos os agentes existentes.
 */
export type JanelaEnvioFollowup={
  ativo?:boolean;inicio?:string;fim?:string;timezone?:string;modo?:"bloquear"|"permitir";
};
export function normalizarJanelaEnvioFollowup(valor:unknown):Required<JanelaEnvioFollowup> {
  const v=valor&&typeof valor==="object"&&!Array.isArray(valor)?valor as Record<string,unknown>:{};
  const ativo=v.ativo===true,legado=ativo&&v.modo!=="bloquear";
  return {ativo,modo:"bloquear",
    inicio:legado?String(v.fim||"20:00"):v.modo==="bloquear"?String(v.inicio||"22:00"):"22:00",
    fim:legado?String(v.inicio||"09:00"):v.modo==="bloquear"?String(v.fim||"07:00"):"07:00",
    timezone:String(v.timezone||"America/Sao_Paulo"),
  };
}
function minutosLocais(ms:number,timezone:string){
  const p=new Intl.DateTimeFormat("en-GB",{
    timeZone:timezone,hour:"2-digit",minute:"2-digit",hourCycle:"h23",
  }).formatToParts(new Date(ms));
  return Number(p.find(x=>x.type==="hour")?.value||0)*60+Number(p.find(x=>x.type==="minute")?.value||0);
}
export function envioFollowupDentroDoHorario(ms:number,janela:JanelaEnvioFollowup|null|undefined){
  const j=normalizarJanelaEnvioFollowup(janela);
  if(!j.ativo)return true;
  const inicio=String(j.inicio||""),fim=String(j.fim||"");
  const hhmm=/^([01]\d|2[0-3]):[0-5]\d$/;
  if(!hhmm.test(inicio)||!hhmm.test(fim)||inicio===fim)return true;
  const a=Number(inicio.slice(0,2))*60+Number(inicio.slice(3));
  const b=Number(fim.slice(0,2))*60+Number(fim.slice(3));
  const h=minutosLocais(ms,j.timezone||"America/Sao_Paulo");
  const bloqueado=a<b?h>=a&&h<b:h>=a||h<b;
  return !bloqueado;
}
/** Pula definitivamente as tentativas previstas dentro do silêncio, sem fila de amanhecer. */
export function selecionarProximaTentativaFollowup(q:{
  referenciaInatividadeMs:number;intervalosMinutos:number[];tentativaInicial:number;
  limiteJanelaMs:number;janela:JanelaEnvioFollowup|null|undefined;
  intervaloAnteriorEnviadoMinutos?:number;ultimaTentativaEnviadaMs?:number|null;agoraMs?:number;
}):{tentativa:number;executarEmMs:number;ignoradas:number[]}|null {
  const ignoradas:number[]=[],agora=q.agoraMs??Date.now();
  for(let n=Math.max(1,q.tentativaInicial);n<=q.intervalosMinutos.length;n++){
    const intervalo=q.intervalosMinutos[n-1];
    if(!Number.isFinite(intervalo)||intervalo<=0)continue;
    const nominal=q.referenciaInatividadeMs+intervalo*60_000;
    if(nominal>=q.limiteJanelaMs)return null;
    const estimado=calcularProximaExecucaoFollowupMs({
      referenciaInatividadeMs:q.referenciaInatividadeMs,intervaloMinutos:intervalo,
      intervaloAnteriorMinutos:q.intervaloAnteriorEnviadoMinutos||0,
      ultimaTentativaEnviadaMs:q.ultimaTentativaEnviadaMs,
    });
    const executarEmMs=Math.max(agora+1000,estimado);
    if(!envioFollowupDentroDoHorario(nominal,q.janela)||
       !envioFollowupDentroDoHorario(executarEmMs,q.janela)){
      ignoradas.push(n);continue;
    }
    if(executarEmMs>=q.limiteJanelaMs)return null;
    return {tentativa:n,executarEmMs,ignoradas};
  }
  return null;
}
