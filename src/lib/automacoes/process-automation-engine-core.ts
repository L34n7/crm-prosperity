import { publicarMensagemEnviadaRegistrada } from "@/lib/rotinas-automacao/mensagem-enviada-dispatch";
import crypto from "crypto";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  envioAutomaticoEstaBloqueado,
  MOTIVO_ENVIO_AUTOMATICO_BLOQUEADO_130403,
} from "@/lib/whatsapp/bloqueio-automatico-conversa";
import type {
  AutomationEngineInput,
  AutomacaoGatilho,
  AutomacaoNo,
} from "./types";
import { gatilhoCombinaComMensagem } from "./match-trigger";
import { sendWhatsAppTextMessage } from "@/lib/whatsapp/send-text-message";
import { sendWhatsAppInteractiveCtaUrlMessage } from "@/lib/whatsapp/send-interactive-cta-url-message";
import { canSendFreeformWhatsAppMessage } from "@/lib/whatsapp/can-send-message";
import { sendAutomationNotificationEmail } from "@/lib/email/send-automation-notification-email";
import { sendAppointmentCreatedEmail } from "@/lib/email/send-appointment-created-email";
import { interpretarConexaoComIA } from "@/lib/ia/interpretar-conexao";
import { interpretarArquivoComIA } from "@/lib/ia/interpretar-arquivo";
import {
  aplicarClassificacaoLeadContato,
  classificacaoLeadPorEventoRastreamento,
} from "@/lib/leads/classificacao";
import { baixarMidiaWhatsapp } from "@/lib/whatsapp/download-arquivo";
import { salvarArquivoAnaliseStorage } from "@/lib/automacoes/salvar-arquivo-analise";
import {
  fluxoPermiteIntegracaoWhatsapp,
  obterConfiguracaoEncerramentoInatividade,
} from "@/lib/automacoes/normalizar-configuracao-fluxo";
import { resolverAtribuicaoTransferencia } from "@/lib/conversas/resolver-atribuicao-transferencia";
import { automacoesContatoEstaoDesabilitadas } from "@/lib/contatos/automacoes";
import {
  chaveEhVariavelFixaContato,
  chaveEhVariavelNomeWhatsapp,
  montarMapaVariaveisFixasContato,
} from "@/lib/automacoes/variaveis-fixas-contato";
import {
  existeConflitoAgenda,
  filtrarSlotsPorPreferencia,
  formatarSlotAgenda,
  interpretarDataHorarioAgenda,
  listarSlotsDisponiveis,
  type PreferenciaHorarioAgenda,
} from "@/lib/agendas/agenda-service";
import { sincronizarAgendamentoGoogleCalendar } from "@/lib/agendas/google-calendar";
import {
  listarSlotsGrupoDistribuicao,
  obterGrupoDistribuicao,
} from "@/lib/agendas/distribuicao";
import { registrarUsoGrupoDistribuicao } from "@/lib/agendas/capacidade";
import { automacoesEmpresaEstaoBloqueadas } from "@/lib/assinaturas/bloqueio-operacional";
import { Client as QstashClient } from "@upstash/qstash";
import { getWhatsAppAccessToken } from "@/lib/whatsapp/access-token";
import {
  confirmarEnvioAposCooldownPagamentoMeta,
  extrairCodigoErroMetaPagamentoResposta,
  registrarFalhaFinanceiraMetaResposta,
  reservarEnvioAposCooldownPagamentoMeta,
  type MetaPaymentSendGate,
} from "@/lib/whatsapp/meta-payment-block";
import {
  condicaoCombinaComCandidatos,
  condicaoCombinaComMensagem,
  condicaoPrecisaDeResposta,
  normalizarTexto,
  resolverRespostaInterativa,
} from "./resposta-conexao-policy";
import { validarCaptura } from "./captura-normalizacao";
import { consultarClienteIntegracaoAgente, solicitarCobrancaVencidaMaisAntigaAgente } from "@/lib/agentes-ia/ferramentas-negocio";
import { resolverConexaoClientes, prepararSelecaoContratoSgp, solicitarLiberacaoConfiancaSgp } from "@/lib/integracoes/clientes-externos";

const supabaseAdmin = getSupabaseAdmin();

function logOperacional(...args: unknown[]) {
  if (String(process.env.LOG_OPERACIONAL_DEBUG || "").toLowerCase() !== "true") {
    return;
  }

  console.log(...args);
}

async function tentarIntencaoComoFallbackDeRespostaInvalida(
  input: AutomationEngineInput
) {
  try {
    const { processarIntencoesMensagem } = await import("./intencoes-runtime");

    return await processarIntencoesMensagem(
      {
        empresaId: input.empresaId,
        conversaId: input.conversaId,
        contatoId: input.contatoId || null,
        mensagemId: input.mensagemId || null,
        mensagemTexto: input.mensagemTexto || "",
        mensagemTipo: input.mensagemTipo || null,
        mensagemEstruturada: input.mensagemEstruturada === true,
        numeroDestino: input.numeroDestino || null,
      },
      { modo: "ia_fallback" }
    );
  } catch (error) {
    console.error(
      "[AUTOMATION_ENGINE] Falha no fallback de intenção para resposta inválida:",
      error
    );
    return null;
  }
}

function normalizarInteiroAmbiente(
  valor: string | undefined,
  fallback: number,
  minimo: number,
  maximo: number
) {
  const numero = Number(valor);

  if (!Number.isFinite(numero)) {
    return fallback;
  }

  return Math.min(maximo, Math.max(minimo, Math.floor(numero)));
}

const LIMITE_DELAY_DIRETO_SEGUNDOS = normalizarInteiroAmbiente(
  process.env.AUTOMACAO_DELAY_DIRETO_MAX_SEGUNDOS,
  3,
  0,
  180
);
const LIMITE_DELAY_POS_MIDIA_DIRETO_MS = LIMITE_DELAY_DIRETO_SEGUNDOS * 1000;
const RETRY_ENVIO_AUTOMACAO_DELAY_MS = normalizarInteiroAmbiente(
  process.env.AUTOMACAO_RETRY_ENVIO_DELAY_MS,
  20000,
  1000,
  300000
);
const RETRY_ENVIO_AUTOMACAO_MAX_TENTATIVAS = normalizarInteiroAmbiente(
  process.env.AUTOMACAO_RETRY_ENVIO_MAX_TENTATIVAS,
  3,
  1,
  10
);

function perf(label: string, inicio: number, extra?: Record<string, any>) {
  logOperacional(`[PERF] ${label}`, {
    tempo_ms: Date.now() - inicio,
    ...(extra || {}),
  });
}

type TipoEventoFluxoRastreamento =
  | "fluxo_iniciado"
  | "fluxo_finalizado"
  | "fluxo_transferido_atendimento"
  | "fluxo_incompleto_timeout";

type ResultadoFluxoRastreamento = "positivo" | "negativo" | "neutro";

function normalizarResultadoFluxoRastreamento(
  valor: unknown
): ResultadoFluxoRastreamento {
  const resultado = String(valor || "neutro").trim().toLowerCase();

  if (
    resultado === "positivo" ||
    resultado === "negativo" ||
    resultado === "neutro"
  ) {
    return resultado;
  }

  return "neutro";
}

function normalizarValorMonetarioRastreamento(valor: unknown) {
  if (valor === null || valor === undefined) return null;

  if (typeof valor === "number") {
    return Number.isFinite(valor) && valor >= 0 ? Number(valor.toFixed(2)) : null;
  }

  const texto = String(valor).trim();
  if (!texto) return null;

  const normalizado = texto
    .replace(/[R$\s]/g, "")
    .replace(/\.(?=\d{3}(\D|$))/g, "")
    .replace(",", ".");

  const numero = Number(normalizado);
  return Number.isFinite(numero) && numero >= 0 ? Number(numero.toFixed(2)) : null;
}

function normalizarNomeVariavelFluxo(valor: unknown) {
  return String(valor || "")
    .trim()
    .replace(/^\{\{\s*/, "")
    .replace(/\s*\}\}$/, "")
    .replace(/^variaveis\./, "")
    .trim();
}

function normalizarEmailFluxo(valor: unknown) {
  const email = String(valor || "").trim().toLowerCase();

  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : "";
}

function lerVariavelExecucao(metadata: any, nome: string) {
  if (!nome) return null;

  const variaveis = metadata?.variaveis || {};
  return variaveis[nome] ?? metadata?.[nome] ?? null;
}

async function carregarNomePerfilWhatsappConversa(params: {
  empresaId: string;
  conversaId?: string | null;
}) {
  const { empresaId, conversaId } = params;

  if (!conversaId) return "";

  const { data, error } = await supabaseAdmin
    .from("mensagens")
    .select("metadata_json")
    .eq("empresa_id", empresaId)
    .eq("conversa_id", conversaId)
    .eq("remetente_tipo", "contato")
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar nome de perfil do WhatsApp:",
      error
    );

    return "";
  }

  for (const mensagem of data || []) {
    const metadata = mensagem.metadata_json || {};
    const nomeWhatsapp = String(
      metadata.whatsapp_profile_name ||
        metadata.profile_name ||
        metadata.nome_perfil_whatsapp ||
        ""
    ).trim();

    if (nomeWhatsapp) return nomeWhatsapp;
  }

  return "";
}

async function carregarVariaveisFixasContatoExecucao(params: {
  empresaId: string;
  execucaoId?: string | null;
  chaves: string[];
}) {
  const { empresaId, execucaoId, chaves } = params;

  if (!execucaoId || !chaves.some(chaveEhVariavelFixaContato)) {
    return new Map<string, string>();
  }

  const { data: execucao, error: execucaoError } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("contato_id, conversa_id, conversa_protocolo_id")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (execucaoError) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar execucao para variaveis fixas do contato:",
      execucaoError
    );

    return new Map<string, string>();
  }

  const precisaNomeWhatsapp = chaves.some(chaveEhVariavelNomeWhatsapp);
  const nomeWhatsapp = precisaNomeWhatsapp
    ? await carregarNomePerfilWhatsappConversa({
        empresaId,
        conversaId: execucao?.conversa_id,
      })
    : "";

  if (!execucao?.contato_id) {
    return montarMapaVariaveisFixasContato(null, {
      nome_whatsapp: nomeWhatsapp,
    });
  }

  const { data: contato, error: contatoError } = await supabaseAdmin
    .from("contatos")
    .select(
      "id, nome, whatsapp_profile_name, email, telefone, campo_contato, interesse, campanha, origem, status_lead, classificacao"
    )
    .eq("id", execucao.contato_id)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (contatoError) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar contato para variaveis fixas:",
      contatoError
    );
  }

  let protocoloAtual = "";
  let ultimoProtocolo = "";

  if (execucao.conversa_protocolo_id) {
    const { data: protocoloAtivo, error: protocoloAtivoError } =
      await supabaseAdmin
        .from("conversa_protocolos")
        .select("protocolo")
        .eq("id", execucao.conversa_protocolo_id)
        .eq("empresa_id", empresaId)
        .eq("ativo", true)
        .maybeSingle();

    if (protocoloAtivoError) {
      console.error(
        "[AUTOMATION_ENGINE] Erro ao buscar protocolo atual:",
        protocoloAtivoError
      );
    }

    protocoloAtual = protocoloAtivo?.protocolo || "";
  }

  if (!protocoloAtual && execucao.conversa_id) {
    const { data: protocoloAtivoDaConversa } = await supabaseAdmin
      .from("conversa_protocolos")
      .select("protocolo")
      .eq("empresa_id", empresaId)
      .eq("conversa_id", execucao.conversa_id)
      .eq("ativo", true)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    protocoloAtual = protocoloAtivoDaConversa?.protocolo || "";
  }

  const { data: conversasContato, error: conversasContatoError } =
    await supabaseAdmin
      .from("conversas")
      .select("id")
      .eq("empresa_id", empresaId)
      .eq("contato_id", execucao.contato_id);

  if (conversasContatoError) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar conversas do contato para ultimo protocolo:",
      conversasContatoError
    );
  }

  const conversaIds = (conversasContato || [])
    .map((conversa) => conversa.id)
    .filter(Boolean);

  if (conversaIds.length > 0) {
    const { data: ultimoProtocoloInativo, error: ultimoProtocoloError } =
      await supabaseAdmin
        .from("conversa_protocolos")
        .select("protocolo")
        .eq("empresa_id", empresaId)
        .in("conversa_id", conversaIds)
        .eq("ativo", false)
        .order("closed_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

    if (ultimoProtocoloError) {
      console.error(
        "[AUTOMATION_ENGINE] Erro ao buscar ultimo protocolo:",
        ultimoProtocoloError
      );
    }

    ultimoProtocolo = ultimoProtocoloInativo?.protocolo || "";
  }

  return montarMapaVariaveisFixasContato(contato || null, {
    nome_whatsapp: nomeWhatsapp,
    protocolo_atual: protocoloAtual,
    ultimo_protocolo: ultimoProtocolo,
  });
}

async function carregarVariaveisGlobaisEmpresa(params: {
  empresaId: string;
  chaves: string[];
}) {
  const { empresaId, chaves } = params;

  if (chaves.length === 0) {
    return new Map<string, string>();
  }

  const { data, error } = await supabaseAdmin
    .from("automacao_variaveis")
    .select("chave, valor")
    .eq("empresa_id", empresaId)
    .is("execucao_id", null)
    .is("contato_id", null)
    .eq("metadata_json->>tipo", "global_empresa")
    .eq("metadata_json->>ativo", "true")
    .in("chave", chaves);

  if (error) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar variaveis globais da empresa:",
      error
    );

    return new Map<string, string>();
  }

  const mapa = new Map<string, string>();

  for (const item of data || []) {
    mapa.set(
      String(item.chave || "").trim().toLowerCase(),
      String(item.valor || "")
    );
  }

  return mapa;
}

const VARIAVEIS_FIXAS_EMPRESA = new Set([
  "nome_empresa",
  "empresa_nome",
]);

// CRM_SYSTEM_CANONICAL_VARIABLES_RUNTIME_V1
async function carregarVariaveisFixasEmpresa(params: {
  empresaId: string;
  chaves: string[];
}) {
  const { empresaId, chaves } = params;

  if (
    !chaves.some((chave) =>
      VARIAVEIS_FIXAS_EMPRESA.has(String(chave || "").trim().toLowerCase())
    )
  ) {
    return new Map<string, string>();
  }

  const { data: empresa, error } = await supabaseAdmin
    .from("empresas")
    .select("nome_fantasia")
    .eq("id", empresaId)
    .maybeSingle();

  if (error) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar variáveis fixas da empresa:",
      error
    );

    return new Map<string, string>();
  }

  const nomeEmpresa = String(empresa?.nome_fantasia || "").trim();

  return new Map<string, string>([
    ["nome_empresa", nomeEmpresa],
    ["empresa_nome", nomeEmpresa],
  ]);
}

async function resolverValorConversaoEncerramento(params: {
  empresaId: string;
  execucaoId: string;
  config: Record<string, any>;
}) {
  const { empresaId, execucaoId, config } = params;
  const tipoValor = String(config.valor_conversao_tipo || "sem_valor").trim();

  if (tipoValor === "valor_fixo") {
    return normalizarValorMonetarioRastreamento(config.valor_conversao);
  }

  if (tipoValor !== "variavel") {
    return null;
  }

  const nomeVariavel = normalizarNomeVariavelFluxo(
    config.valor_conversao_variavel
  );

  if (!nomeVariavel) return null;

  const { data: execucao } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("metadata_json")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  return normalizarValorMonetarioRastreamento(
    lerVariavelExecucao(execucao?.metadata_json || {}, nomeVariavel)
  );
}

export async function registrarEventoRastreamentoFluxo(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  noId?: string | null;
  tipo: TipoEventoFluxoRastreamento;
  resultado?: ResultadoFluxoRastreamento | null;
  valor?: number | null;
  metadata?: Record<string, any>;
}) {
  const {
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noId,
    tipo,
    resultado,
    valor,
    metadata,
  } = params;

  const [{ data: execucao }, { data: fluxo }, { data: no }] = await Promise.all([
    supabaseAdmin
      .from("automacao_execucoes")
      .select("contato_id, conversa_protocolo_id, metadata_json")
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId)
      .maybeSingle(),
    supabaseAdmin
      .from("automacao_fluxos")
      .select("nome")
      .eq("id", fluxoId)
      .eq("empresa_id", empresaId)
      .maybeSingle(),
    noId
      ? supabaseAdmin
          .from("automacao_nos")
          .select("titulo, tipo_no")
          .eq("id", noId)
          .eq("empresa_id", empresaId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const { error } = await supabaseAdmin.rpc("rastreamento_criar_evento", {
    p_empresa_id: empresaId,
    p_tipo: tipo,
    p_contato_id: execucao?.contato_id || null,
    p_conversa_id: conversaId,
    p_valor: valor ?? null,
    p_origem_registro: "automacao",
    p_idempotency_key: `automacao:${execucaoId}:${tipo}`,
    p_metadata_json: {
      origem: "automacao_fluxo",
      fluxo_id: fluxoId,
      fluxo_nome: fluxo?.nome || null,
      execucao_id: execucaoId,
      conversa_protocolo_id: execucao?.conversa_protocolo_id || null,
      no_id: noId || null,
      no_titulo: no?.titulo || null,
      no_tipo: no?.tipo_no || null,
      resultado_fluxo: resultado || null,
      ...(metadata || {}),
    },
  });

  if (error) {
    console.error("[AUTOMATION_ENGINE] Erro ao registrar evento de rastreamento:", {
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId,
      tipo,
      error,
    });
  }

  const classificacao = classificacaoLeadPorEventoRastreamento(tipo, resultado);

  if (!error && classificacao) {
    try {
      await aplicarClassificacaoLeadContato({
        empresaId,
        contatoId: execucao?.contato_id || null,
        classificacao,
        protocoloId: execucao?.conversa_protocolo_id || null,
        origem: "automacao_fluxo",
      });
    } catch (classificacaoError) {
      console.error(
        "[AUTOMATION_ENGINE] Erro ao atualizar classificação do lead:",
        {
          empresaId,
          conversaId,
          execucaoId,
          fluxoId,
          noId,
          tipo,
          resultado,
          error: classificacaoError,
        }
      );
    }
  }
}

function aguardar(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type TipoMidiaAutomacao = "image" | "video" | "audio" | "document";
type TipoFilaProcessamentoAuto = "delay_no" | "pos_midia" | "retry_envio_mensagem";

type ResultadoEnvioAutomacao = {
  ok?: boolean;
  status?: number | null;
  status_envio?: string | null;
  messageId?: string | null;
  metaResponse?: unknown;
  erro?: unknown;
  mensagemId?: string | null;
  retryAfterMs?: number | null;
  cooldownRetryAt?: string | null;
  erroCodigoMeta?: number | null;
};

function resultadoCooldownPagamentoMeta(
  gate: MetaPaymentSendGate
): ResultadoEnvioAutomacao {
  return {
    ok: false,
    status: null,
    status_envio: "cooldown_meta_financeiro",
    messageId: null,
    metaResponse: null,
    erro:
      gate.modo === "aguardando_probe"
        ? "Aguardando a tentativa controlada da integração após falha financeira da Meta."
        : "Integração em cooldown temporário após falha financeira da Meta.",
    retryAfterMs: Math.max(1000, gate.delayMs || 1000),
    cooldownRetryAt: gate.retryAt,
  };
}

async function finalizarTentativaCooldownPagamentoMeta(params: {
  empresaId: string;
  integracaoId?: string | null;
  gate: MetaPaymentSendGate;
  ok: boolean;
  metaResponse?: unknown;
  erro?: unknown;
  messageId?: string | null;
}) {
  const codigo =
    extrairCodigoErroMetaPagamentoResposta(params.metaResponse) ||
    extrairCodigoErroMetaPagamentoResposta(params.erro);

  if (codigo) {
    const falha = await registrarFalhaFinanceiraMetaResposta({
      empresaId: params.empresaId,
      integracaoId: params.integracaoId,
      codigo,
      detalhe: textoErroMeta(params.metaResponse) || textoErroMeta(params.erro),
      mensagemExternaId: params.messageId || null,
    });

    return {
      erroCodigoMeta: codigo,
      cooldownRetryAt: falha?.cooldownAte || null,
      retryAfterMs: falha?.cooldownAte
        ? Math.max(
            1000,
            new Date(falha.cooldownAte).getTime() - Date.now() + 250
          )
        : 60_000,
    };
  }

  if (params.ok && params.gate.modo === "probe") {
    await confirmarEnvioAposCooldownPagamentoMeta({
      empresaId: params.empresaId,
      integracaoId: params.integracaoId,
    });
  }

  return {
    erroCodigoMeta: null,
    cooldownRetryAt: null,
    retryAfterMs: null,
  };
}

type FilaProcessamentoAutoJob = {
  id: string;
  empresa_id: string;
  execucao_id: string;
  fluxo_id: string;
  conversa_id: string;
  no_id: string;
  tipo_job: TipoFilaProcessamentoAuto;
  status: string;
  executar_em: string;
  payload_json: Record<string, unknown> | null;
  idempotency_key: string;
  tentativas: number | null;
  qstash_message_id?: string | null;
};

function isRecord(valor: unknown): valor is Record<string, unknown> {
  return !!valor && typeof valor === "object" && !Array.isArray(valor);
}

function parseJsonSeguro(valor: unknown) {
  if (typeof valor !== "string") {
    return valor;
  }

  const texto = valor.trim();

  if (!texto) {
    return valor;
  }

  try {
    return JSON.parse(texto);
  } catch {
    return valor;
  }
}

function stringDoRecord(
  record: Record<string, unknown>,
  chave: string
): string {
  const valor = record[chave];
  return typeof valor === "string" ? valor.trim() : "";
}

function numeroDoRecord(
  record: Record<string, unknown>,
  chave: string
): number | null {
  const valor = record[chave];
  const numero = typeof valor === "number" ? valor : Number(valor);

  return Number.isFinite(numero) ? numero : null;
}

function normalizarErroMeta(valor: unknown) {
  const normalizado = parseJsonSeguro(valor);

  if (isRecord(normalizado) && isRecord(normalizado.error)) {
    return normalizado.error;
  }

  return normalizado;
}

function textoErroMeta(valor: unknown): string {
  const erro = normalizarErroMeta(valor);

  if (typeof erro === "string") {
    return erro.trim();
  }

  if (!isRecord(erro)) {
    return "";
  }

  const errorData = isRecord(erro.error_data) ? erro.error_data : null;

  return (
    stringDoRecord(erro, "message") ||
    stringDoRecord(erro, "error_user_msg") ||
    stringDoRecord(erro, "error_user_title") ||
    (errorData ? stringDoRecord(errorData, "details") : "")
  );
}

function descreverErroEnvioAutomacao(resultado: ResultadoEnvioAutomacao) {
  return (
    textoErroMeta(resultado.metaResponse) ||
    textoErroMeta(resultado.erro) ||
    (typeof resultado.erro === "string" ? resultado.erro.trim() : "") ||
    "Falha ao enviar mensagem da automacao."
  );
}

function erroMetaEhTransitorio(valor: unknown) {
  const erro = normalizarErroMeta(valor);

  if (!isRecord(erro)) {
    const texto = typeof erro === "string" ? erro.toLowerCase() : "";
    return (
      texto.includes("temporarily unavailable") ||
      texto.includes("service unavailable") ||
      texto.includes("try again") ||
      texto.includes("retry") ||
      texto.includes("timeout") ||
      texto.includes("rate limit")
    );
  }

  const errorData = isRecord(erro.error_data) ? erro.error_data : {};
  const codigo = numeroDoRecord(erro, "code");
  const codigosTransitorios = new Set([1, 2, 4, 17, 613, 80007]);
  const texto = [
    stringDoRecord(erro, "message"),
    stringDoRecord(erro, "error_user_msg"),
    stringDoRecord(erro, "error_user_title"),
    stringDoRecord(errorData, "details"),
  ]
    .join(" ")
    .toLowerCase();

  return (
    erro.is_transient === true ||
    (codigo !== null && codigosTransitorios.has(codigo)) ||
    texto.includes("temporarily unavailable") ||
    texto.includes("service unavailable") ||
    texto.includes("try again") ||
    texto.includes("retry") ||
    texto.includes("timeout") ||
    texto.includes("rate limit") ||
    texto.includes("too many calls")
  );
}

function falhaEnvioAutomacaoEhTransitoria(
  resultado: ResultadoEnvioAutomacao
) {
  if (resultado.ok !== false) {
    return false;
  }

  const status = Number(resultado.status);
  const statusTransitorios = new Set([408, 425, 429, 500, 502, 503, 504]);

  return (
    (Number.isFinite(status) && statusTransitorios.has(status)) ||
    erroMetaEhTransitorio(resultado.metaResponse) ||
    erroMetaEhTransitorio(resultado.erro)
  );
}

function delayAposMidia(tipo: TipoMidiaAutomacao) {
  if (tipo === "video") return 4500;
  if (tipo === "audio") return 2500;
  if (tipo === "image") return 1800;
  if (tipo === "document") return 1200;

  return 1000;
}

function delaySegundosDoNo(no: {
  tipo_no: string;
  delay_segundos?: number | string | null;
}) {
  if (no.tipo_no === "inicio") {
    return 0;
  }

  if (no.delay_segundos == null) {
    return 0;
  }

  const delay = Number(no.delay_segundos);

  if (!Number.isFinite(delay)) {
    return 0;
  }

  return Math.max(0, delay);
}

function obterUrlWorkerFilaAutomacao() {
  const urlConfigurada =
    process.env.QSTASH_AUTOMACAO_WORKER_URL ||
    process.env.AUTOMACAO_QSTASH_WORKER_URL;

  if (urlConfigurada) {
    return urlConfigurada;
  }

  const host =
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    process.env.VERCEL_URL;

  if (!host) {
    return "";
  }

  const base = host.startsWith("http") ? host : `https://${host}`;
  return `${base.replace(/\/$/, "")}/api/worker/processar-fila-automacao`;
}

async function publicarFilaProcessamentoAutoQstash(params: {
  jobId: string;
  delayMs: number;
}) {
  const { jobId, delayMs } = params;
  const qstashToken = process.env.QSTASH_TOKEN;

  if (!qstashToken) {
    console.warn("[FILA AUTO] QSTASH_TOKEN ausente. Cron fallback fara a retomada.", {
      jobId,
    });

    return null;
  }

  const url = obterUrlWorkerFilaAutomacao();

  if (!url) {
    console.warn("[FILA AUTO] URL do worker QStash ausente. Cron fallback fara a retomada.", {
      jobId,
    });

    return null;
  }

  try {
    const delaySegundos = Math.max(1, Math.ceil(delayMs / 1000));
    const qstashClient = new QstashClient({
      token: qstashToken,
    });
    const resultado = await qstashClient.publishJSON({
      url,
      body: {
        jobId,
      },
      delay: delaySegundos,
      retries: 3,
    });

    const messageId =
      resultado &&
      typeof resultado === "object" &&
      "messageId" in resultado
        ? String(resultado.messageId || "").trim() || null
        : null;

    await supabaseAdmin
      .from("fila_processamento_auto")
      .update({
        qstash_message_id: messageId,
        qstash_publicado_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", jobId);

    return messageId;
  } catch (error) {
    console.error("[FILA AUTO] Erro ao publicar job no QStash:", {
      jobId,
      erro: error,
    });

    return null;
  }
}

async function agendarFilaProcessamentoAuto(params: {
  tipoJob: TipoFilaProcessamentoAuto;
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: AutomacaoNo;
  numeroDestino: string;
  delayMs: number;
  payloadExtra?: Record<string, unknown>;
  idempotencySuffix?: string;
}) {
  const {
    tipoJob,
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    no,
    numeroDestino,
    delayMs,
    payloadExtra,
    idempotencySuffix,
  } = params;

  const visitaNo = await obterVisitaAtualNoExecucao({
    empresaId,
    execucaoId,
    noId: no.id,
  });
  const executarEm = new Date(Date.now() + delayMs).toISOString();
  const idempotencyKey = [
    tipoJob,
    execucaoId,
    no.id,
    visitaNo,
    idempotencySuffix,
  ]
    .filter(Boolean)
    .join(":");
  const payloadJson = {
    conversa_id: conversaId,
    numero_destino: numeroDestino,
    delay_ms: delayMs,
    delay_segundos: delayMs / 1000,
    no_titulo: no.titulo,
    no_tipo: no.tipo_no,
    visita_no: visitaNo,
    ...(payloadExtra || {}),
  };

  let job: FilaProcessamentoAutoJob | null = null;

  const payloadInsert = {
    empresa_id: empresaId,
    execucao_id: execucaoId,
    fluxo_id: fluxoId,
    conversa_id: conversaId,
    no_id: no.id,
    tipo_job: tipoJob,
    executar_em: executarEm,
    status: "pendente",
    payload_json: payloadJson,
    idempotency_key: idempotencyKey,
  };

  const { data, error } = await supabaseAdmin
    .from("fila_processamento_auto")
    .upsert(payloadInsert, {
      onConflict: "idempotency_key",
      ignoreDuplicates: true,
    })
    .select("*")
    .maybeSingle();

  if (error) {
    throw new Error(
      `Erro ao agendar fila de processamento da automacao: ${error.message}`
    );
  }

  const jobFoiCriado = !!data;

  if (data) {
    job = data as FilaProcessamentoAutoJob;
  } else {
    const { data: existente, error: existenteError } = await supabaseAdmin
      .from("fila_processamento_auto")
      .select("*")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (existenteError || !existente) {
      throw new Error(
        `Erro ao recuperar job existente da fila de processamento: ${
          existenteError?.message || "registro nao encontrado"
        }`
      );
    }

    job = existente as FilaProcessamentoAutoJob;
  }

  if (jobFoiCriado && job.status === "pendente" && !job.qstash_message_id) {
    await publicarFilaProcessamentoAutoQstash({
      jobId: job.id,
      delayMs,
    });
  }

  const logFila =
    tipoJob === "delay_no"
      ? {
          tipoEvento: "fila_processamento_auto_delay_agendado",
          descricao: `Delay de ${delayMs / 1000}s registrado na fila de processamento da automacao.`,
        }
      : tipoJob === "pos_midia"
      ? {
          tipoEvento: "fila_processamento_auto_pos_midia_agendado",
          descricao: `Pausa pos-midia de ${delayMs / 1000}s registrada na fila de processamento da automacao.`,
        }
      : {
          tipoEvento: "fila_processamento_auto_retry_envio_agendado",
          descricao: `Retry de envio em ${delayMs / 1000}s registrado na fila de processamento da automacao.`,
        };

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    tipoEvento: logFila.tipoEvento,
    descricao: logFila.descricao,
    entrada: {
      tipo_job: tipoJob,
      delay_ms: delayMs,
    },
    saida: {
      executar_em: job.executar_em || executarEm,
      job_id: job.id,
    },
  });

  return job;
}

export async function validarExecucaoAutomacaoAtiva(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
}) {
  const { empresaId, conversaId, execucaoId } = params;

  if (await automacoesEmpresaEstaoBloqueadas(empresaId)) {
    return { ok: false, motivo: "assinatura_bloqueada" };
  }

  const { data: execucao, error: execucaoError } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("id, status, finished_at, metadata_json, conversa_protocolo_id")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (execucaoError || !execucao) {
    return {
      ok: false,
      motivo: "execucao_nao_encontrada",
    };
  }

  const metadata = execucao.metadata_json || {};

  if (
    execucao.finished_at ||
    metadata.cancelado_em ||
    !["rodando", "aguardando"].includes(String(execucao.status || ""))
  ) {
    return {
      ok: false,
      motivo: "execucao_cancelada_ou_finalizada",
    };
  }

  const { data: conversa, error: conversaError } = await supabaseAdmin
    .from("conversas")
    .select("id, contato_id, integracao_whatsapp_id, status, bot_ativo, responsavel_id, envios_automaticos_bloqueados_em")
    .eq("id", conversaId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (conversaError || !conversa) {
    return {
      ok: false,
      motivo: "conversa_nao_encontrada",
    };
  }

  if (conversa.envios_automaticos_bloqueados_em) {
    return { ok: false, motivo: MOTIVO_ENVIO_AUTOMATICO_BLOQUEADO_130403 };
  }

  if (
    await automacoesContatoEstaoDesabilitadas({
      empresaId,
      contatoId: conversa.contato_id,
      conversaId,
      integracaoWhatsappId: conversa.integracao_whatsapp_id,
    })
  ) {
    return {
      ok: false,
      motivo: "contato_automacoes_desabilitadas",
    };
  }

  const conversaSobControleDoBot =
    conversa.status === "bot" &&
    conversa.bot_ativo === true &&
    !conversa.responsavel_id;

  if (!conversaSobControleDoBot) {
    return {
      ok: false,
      motivo: "conversa_assumida_ou_bot_desativado",
    };
  }

  if (execucao.conversa_protocolo_id) {
    const { data: protocolo } = await supabaseAdmin
      .from("conversa_protocolos")
      .select("id, ativo, closed_at")
      .eq("id", execucao.conversa_protocolo_id)
      .eq("empresa_id", empresaId)
      .eq("conversa_id", conversaId)
      .maybeSingle();

    if (!protocolo || protocolo.ativo !== true || protocolo.closed_at) {
      return {
        ok: false,
        motivo: "protocolo_da_execucao_nao_esta_ativo",
      };
    }
  }

  return {
    ok: true,
    motivo: null,
  };
}

async function interromperExecucaoSeInativa(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  noId: string;
  etapa: string;
}) {
  const { empresaId, conversaId, execucaoId, fluxoId, noId, etapa } = params;

  const validacao = await validarExecucaoAutomacaoAtiva({
    empresaId,
    conversaId,
    execucaoId,
  });

  if (validacao.ok) {
    return false;
  }

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId,
    tipoEvento: "execucao_interrompida_por_cancelamento",
    descricao:
      "Execução interrompida porque a conversa foi assumida, o bot foi desativado ou a automação foi cancelada.",
    entrada: {
      etapa,
      motivo: validacao.motivo,
    },
    saida: {},
  });

  return true;
}

function tipoMidiaDoNo(no: AutomacaoNo): TipoMidiaAutomacao | null {
  if (no.tipo_no === "enviar_imagem") return "image";
  if (no.tipo_no === "enviar_video") return "video";
  if (no.tipo_no === "enviar_audio") return "audio";
  if (no.tipo_no === "enviar_arquivo") return "document";

  return null;
}

function descricaoMidiaEnviada(no: AutomacaoNo) {
  if (no.tipo_no === "enviar_imagem") {
    return "Imagem enviada pela automacao.";
  }

  if (no.tipo_no === "enviar_video") {
    return "Video enviado pela automacao.";
  }

  if (no.tipo_no === "enviar_arquivo") {
    return "Arquivo enviado pela automacao.";
  }

  return "Audio enviado pela automacao.";
}

async function concluirNoMidiaAposDelay(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: AutomacaoNo;
  numeroDestino: string;
  tipoMidia: TipoMidiaAutomacao;
  midiaUrl: string;
  legenda: string;
  runtimeCache?: FluxoRuntimeCache;
}) {
  const {
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    no,
    numeroDestino,
    tipoMidia,
    midiaUrl,
    legenda,
    runtimeCache,
  } = params;

  const execucaoInterrompidaDepoisDaMidia =
    await interromperExecucaoSeInativa({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      etapa: "depois_do_delay_pos_midia",
    });

  if (execucaoInterrompidaDepoisDaMidia) {
    return;
  }

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    tipoEvento: "no_executado",
    descricao: descricaoMidiaEnviada(no),
    entrada: no.configuracao_json,
    saida: {
      midia_url: midiaUrl,
      legenda,
      tipo_midia: tipoMidia,
    },
  });

  await seguirParaProximoNo({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noAtualId: no.id,
    numeroDestino,
    runtimeCache,
  });
}

async function atualizarStatusFilaProcessamentoAuto(params: {
  jobId: string;
  status: "pendente" | "executando" | "executado" | "cancelado" | "erro";
  payload?: Record<string, unknown>;
  erro?: string | null;
  executedAt?: string | null;
}) {
  const { jobId, status, payload, erro, executedAt } = params;

  await supabaseAdmin
    .from("fila_processamento_auto")
    .update({
      status,
      payload_json: payload,
      erro: erro || null,
      executed_at: executedAt,
      locked_at: status === "executando" ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", jobId);
}

export async function processarFilaProcessamentoAutoPorId(jobId: string) {
  let jobTravado: FilaProcessamentoAutoJob | null = null;

  const { data: jobOriginal, error: jobOriginalError } = await supabaseAdmin
    .from("fila_processamento_auto")
    .select("*")
    .eq("id", jobId)
    .maybeSingle();

  if (jobOriginalError) {
    throw new Error(
      `Erro ao buscar job da fila de processamento: ${jobOriginalError.message}`
    );
  }

  if (!jobOriginal) {
    return {
      ok: true,
      processado: false,
      ignorado: true,
      motivo: "job_nao_encontrado",
    };
  }

  const jobAtual = jobOriginal as FilaProcessamentoAutoJob;

  if (jobAtual.status !== "pendente") {
    return {
      ok: true,
      processado: jobAtual.status === "executado",
      ignorado: true,
      motivo: "job_ja_resolvido",
      status: jobAtual.status,
    };
  }

  if (new Date(jobAtual.executar_em).getTime() > Date.now() + 1000) {
    return {
      ok: true,
      processado: false,
      ignorado: true,
      motivo: "job_ainda_nao_venceu",
    };
  }

  const { data: lock, error: lockError } = await supabaseAdmin
    .from("fila_processamento_auto")
    .update({
      status: "executando",
      tentativas: (jobAtual.tentativas || 0) + 1,
      locked_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", jobId)
    .eq("status", "pendente")
    .select("*")
    .maybeSingle();

  if (lockError) {
    throw new Error(
      `Erro ao travar job da fila de processamento: ${lockError.message}`
    );
  }

  if (!lock) {
    return {
      ok: true,
      processado: false,
      ignorado: true,
      motivo: "job_travado_por_outro_worker",
    };
  }

  jobTravado = lock as FilaProcessamentoAutoJob;
  const payload = jobTravado.payload_json || {};

  try {
    if (!payload.numero_destino) {
      await atualizarStatusFilaProcessamentoAuto({
        jobId,
        status: "erro",
        payload: {
          ...payload,
          motivo_erro: "numero_destino_ausente",
        },
        erro: "numero_destino_ausente",
        executedAt: new Date().toISOString(),
      });

      return {
        ok: false,
        processado: false,
        motivo: "numero_destino_ausente",
      };
    }

    const { data: execucao, error: execucaoError } = await supabaseAdmin
      .from("automacao_execucoes")
      .select("id, status, finished_at, no_atual_id")
      .eq("id", jobTravado.execucao_id)
      .eq("empresa_id", jobTravado.empresa_id)
      .maybeSingle();

    if (execucaoError) {
      throw new Error(
        `Erro ao buscar execucao da fila de processamento: ${execucaoError.message}`
      );
    }

    if (
      !execucao ||
      execucao.status !== "rodando" ||
      execucao.finished_at ||
      execucao.no_atual_id !== jobTravado.no_id
    ) {
      await atualizarStatusFilaProcessamentoAuto({
        jobId,
        status: "cancelado",
        payload: {
          ...payload,
          motivo_cancelamento:
            "execucao_cancelada_finalizada_ou_em_outro_bloco",
        },
        executedAt: new Date().toISOString(),
      });

      return {
        ok: true,
        processado: false,
        cancelado: true,
        motivo: "execucao_cancelada_finalizada_ou_em_outro_bloco",
      };
    }

    const validacao = await validarExecucaoAutomacaoAtiva({
      empresaId: jobTravado.empresa_id,
      conversaId: jobTravado.conversa_id,
      execucaoId: jobTravado.execucao_id,
    });

    if (!validacao.ok) {
      await atualizarStatusFilaProcessamentoAuto({
        jobId,
        status: "cancelado",
        payload: {
          ...payload,
          motivo_cancelamento: validacao.motivo,
        },
        executedAt: new Date().toISOString(),
      });

      return {
        ok: true,
        processado: false,
        cancelado: true,
        motivo: validacao.motivo,
      };
    }

    const { data: no, error: noError } = await supabaseAdmin
      .from("automacao_nos")
      .select("*")
      .eq("id", jobTravado.no_id)
      .eq("empresa_id", jobTravado.empresa_id)
      .eq("fluxo_id", jobTravado.fluxo_id)
      .eq("ativo", true)
      .maybeSingle();

    if (noError) {
      throw new Error(
        `Erro ao buscar bloco da fila de processamento: ${noError.message}`
      );
    }

    if (!no) {
      await atualizarStatusFilaProcessamentoAuto({
        jobId,
        status: "erro",
        payload: {
          ...payload,
          motivo_erro: "bloco_nao_encontrado",
        },
        erro: "bloco_nao_encontrado",
        executedAt: new Date().toISOString(),
      });

      return {
        ok: false,
        processado: false,
        motivo: "bloco_nao_encontrado",
      };
    }

    if (jobTravado.tipo_job === "delay_no") {
      await executarNo({
        empresaId: jobTravado.empresa_id,
        conversaId: jobTravado.conversa_id,
        execucaoId: jobTravado.execucao_id,
        fluxoId: jobTravado.fluxo_id,
        no,
        numeroDestino: String(payload.numero_destino),
        retomadaDelayAgendado: true,
      });
    } else if (jobTravado.tipo_job === "pos_midia") {
      const tipoMidiaPayload = String(payload.tipo_midia || "");
      const tipoMidia =
        tipoMidiaPayload === "image" ||
        tipoMidiaPayload === "video" ||
        tipoMidiaPayload === "audio" ||
        tipoMidiaPayload === "document"
          ? tipoMidiaPayload
          : tipoMidiaDoNo(no);

      if (!tipoMidia) {
        throw new Error("tipo_midia_invalido_para_retomada");
      }

      await concluirNoMidiaAposDelay({
        empresaId: jobTravado.empresa_id,
        conversaId: jobTravado.conversa_id,
        execucaoId: jobTravado.execucao_id,
        fluxoId: jobTravado.fluxo_id,
        no,
        numeroDestino: String(payload.numero_destino),
        tipoMidia,
        midiaUrl: String(payload.midia_url || no.configuracao_json?.midia_url || ""),
        legenda: String(payload.legenda || no.configuracao_json?.mensagem || ""),
      });
    } else if (jobTravado.tipo_job === "retry_envio_mensagem") {
      await executarNo({
        empresaId: jobTravado.empresa_id,
        conversaId: jobTravado.conversa_id,
        execucaoId: jobTravado.execucao_id,
        fluxoId: jobTravado.fluxo_id,
        no,
        mensagemTexto: String(payload.mensagem_texto || ""),
        numeroDestino: String(payload.numero_destino),
        retomadaDelayAgendado: true,
      });
    } else {
      throw new Error(`tipo_job_invalido:${jobTravado.tipo_job}`);
    }

    await atualizarStatusFilaProcessamentoAuto({
      jobId,
      status: "executado",
      payload: {
        ...payload,
        processado_em: new Date().toISOString(),
      },
      executedAt: new Date().toISOString(),
    });

    return {
      ok: true,
      processado: true,
      jobId,
      tipoJob: jobTravado.tipo_job,
    };
  } catch (error) {
    const mensagemErro =
      error instanceof Error ? error.message : String(error);
    const tentativas = jobTravado?.tentativas || 1;
    const statusFinal = tentativas >= 3 ? "erro" : "pendente";

    await atualizarStatusFilaProcessamentoAuto({
      jobId,
      status: statusFinal,
      payload: {
        ...payload,
        erro: mensagemErro,
        ultima_tentativa_em: new Date().toISOString(),
      },
      erro: mensagemErro,
      executedAt: statusFinal === "erro" ? new Date().toISOString() : null,
    });

    throw error;
  }
}

export async function processarFilaProcessamentoAutoPendentes(limite = 50) {
  const { data: jobs, error } = await supabaseAdmin
    .from("fila_processamento_auto")
    .select("id")
    .eq("status", "pendente")
    .lte("executar_em", new Date().toISOString())
    .order("executar_em", { ascending: true })
    .limit(limite);

  if (error) {
    throw new Error(
      `Erro ao buscar fila de processamento da automacao: ${error.message}`
    );
  }

  let processados = 0;
  let erros = 0;
  let ignorados = 0;

  for (const job of jobs || []) {
    try {
      const resultado = await processarFilaProcessamentoAutoPorId(job.id);
      const resultadoResumo = resultado as {
        processado?: unknown;
        ignorado?: unknown;
        cancelado?: unknown;
      };

      if (resultadoResumo.processado) {
        processados += 1;
      } else if (resultadoResumo.ignorado || resultadoResumo.cancelado) {
        ignorados += 1;
      }
    } catch (error) {
      erros += 1;
      console.error("[FILA AUTO] Erro no cron fallback:", {
        jobId: job.id,
        erro: error,
      });
    }
  }

  return {
    encontrados: jobs?.length || 0,
    processados,
    ignorados,
    erros,
  };
}


function calcularSegundosAgendamentoDisparo(config: Record<string, any>) {
  const quantidade = Math.max(1, Number(config.tempo_quantidade || 1));
  const unidade = String(config.tempo_unidade || "horas");

  if (unidade === "dias") {
    return quantidade * 24 * 60 * 60;
  }

  return quantidade * 60 * 60;
}

function normalizarTemplatesPorIntegracao(
  valor: unknown
): Record<string, string> {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(valor as Record<string, unknown>)
      .map(([integracaoId, templateId]) => [
        String(integracaoId || "").trim(),
        String(templateId || "").trim(),
      ])
      .filter(([integracaoId, templateId]) => integracaoId && templateId)
  );
}

function obterTemplateIdAgendarDisparo(
  config: Record<string, unknown>,
  integracaoWhatsappId?: string | null
) {
  const templatesPorIntegracao = normalizarTemplatesPorIntegracao(
    config.templates_por_integracao
  );
  const templatePorIntegracao = integracaoWhatsappId
    ? templatesPorIntegracao[integracaoWhatsappId]
    : "";

  return String(templatePorIntegracao || config.template_id || "").trim();
}

function calcularSegundosAntecedenciaAgendamento(config: Record<string, any>) {
  const quantidade = Math.max(
    1,
    Number(
      config.lembrete_agendamento_quantidade ||
        config.lembrete_quantidade ||
        2
    )
  );
  const unidade = String(
    config.lembrete_agendamento_unidade || config.lembrete_unidade || "horas"
  );

  if (unidade === "dias") return quantidade * 24 * 60 * 60;
  if (unidade === "minutos") return quantidade * 60;

  return quantidade * 60 * 60;
}

function normalizarConfigLembreteAgendamento(config: Record<string, any>) {
  const ativo =
    config.lembrete_agendamento_ativo === true || config.ativo === true;
  const enviarWhatsapp =
    config.lembrete_agendamento_whatsapp === true ||
    config.enviar_whatsapp === true;
  const enviarEmail =
    config.lembrete_agendamento_email === true ||
    config.enviar_email === true;
  const quantidade = Math.max(
    1,
    Number(config.lembrete_agendamento_quantidade || config.quantidade || 2)
  );
  const unidadeRaw = String(config.lembrete_agendamento_unidade || "horas");
  const unidadeConfig = String(
    config.lembrete_agendamento_unidade || config.unidade || unidadeRaw
  );
  const unidade = ["minutos", "horas", "dias"].includes(unidadeConfig)
    ? unidadeConfig
    : "horas";

  return {
    ativo,
    enviar_whatsapp: enviarWhatsapp,
    enviar_email: enviarEmail,
    quantidade,
    unidade,
    segundos: calcularSegundosAntecedenciaAgendamento({
      lembrete_agendamento_quantidade: quantidade,
      lembrete_agendamento_unidade: unidade,
    }),
    template_id: String(
      config.lembrete_agendamento_template_id || config.template_id || ""
    ).trim(),
    variaveis: Array.isArray(config.lembrete_agendamento_variaveis)
      ? config.lembrete_agendamento_variaveis
          .map((item: any) => String(item || "").trim())
          .filter(Boolean)
      : Array.isArray(config.variaveis)
      ? config.variaveis
          .map((item: any) => String(item || "").trim())
          .filter(Boolean)
      : [],
  };
}

type FluxoRuntimeCache = {
  nosPorId: Map<string, AutomacaoNo>;
  conexoesPorOrigem: Map<string, any[]>;
};

function normalizarVisitasNos(metadata: unknown): Record<string, number> {
  const metadataRecord =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>)
      : {};
  const visitasOriginais = metadataRecord.visitas_nos;
  const visitas: Record<string, number> = {};

  if (!visitasOriginais || typeof visitasOriginais !== "object") {
    return visitas;
  }

  for (const [noId, quantidade] of Object.entries(
    visitasOriginais as Record<string, unknown>
  )) {
    const valor = Number(quantidade);

    if (noId && Number.isFinite(valor) && valor > 0) {
      visitas[noId] = Math.floor(valor);
    }
  }

  return visitas;
}

function visitaAtualNo(metadata: unknown, noId: string) {
  return normalizarVisitasNos(metadata)[noId] || 1;
}

async function obterVisitaAtualNoExecucao(params: {
  empresaId: string;
  execucaoId: string;
  noId: string;
}) {
  const { empresaId, execucaoId, noId } = params;

  const { data } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("metadata_json")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  return visitaAtualNo(data?.metadata_json || {}, noId);
}

const MENSAGEM_PADRAO_FALHA_ARQUIVO_IA =
  "Tive uma falha ao analisar o arquivo agora. Vou te transferir para um atendente para continuar o atendimento.";

async function carregarFluxoRuntimeCache(params: {
  empresaId: string;
  fluxoId: string;
}): Promise<FluxoRuntimeCache> {
  const { empresaId, fluxoId } = params;

  const [{ data: nos, error: nosError }, { data: conexoes, error: conexoesError }] =
    await Promise.all([
      supabaseAdmin
        .from("automacao_nos")
        .select("*")
        .eq("empresa_id", empresaId)
        .eq("fluxo_id", fluxoId)
        .eq("ativo", true),

      supabaseAdmin
        .from("automacao_conexoes")
        .select("*")
        .eq("empresa_id", empresaId)
        .eq("fluxo_id", fluxoId)
        .eq("ativo", true)
        .order("ordem", { ascending: true }),
    ]);

  if (nosError) {
    throw new Error(`Erro ao carregar nós do fluxo: ${nosError.message}`);
  }

  if (conexoesError) {
    throw new Error(`Erro ao carregar conexões do fluxo: ${conexoesError.message}`);
  }

  const nosPorId = new Map<string, AutomacaoNo>();
  const conexoesPorOrigem = new Map<string, any[]>();

  for (const no of nos || []) {
    nosPorId.set(no.id, no);
  }

  for (const conexao of conexoes || []) {
    const lista = conexoesPorOrigem.get(conexao.no_origem_id) || [];
    lista.push(conexao);
    conexoesPorOrigem.set(conexao.no_origem_id, lista);
  }

  return {
    nosPorId,
    conexoesPorOrigem,
  };
}

async function interromperNoPorFalhaEnvioAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: AutomacaoNo;
  numeroDestino: string;
  resultado: ResultadoEnvioAutomacao;
  tipoEnvio: string;
  mensagemTexto?: string;
}) {
  const {
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    no,
    numeroDestino,
    resultado,
    tipoEnvio,
    mensagemTexto,
  } = params;

  const statusEnvio = String(resultado.status_envio || "").trim();

  if (resultado.ok !== false && statusEnvio !== "falha") {
    return false;
  }

  if (statusEnvio === "cancelado") {
    return true;
  }

  const agora = new Date().toISOString();

  if (
    statusEnvio === "cooldown_meta_financeiro" ||
    resultado.erroCodigoMeta === 131042 ||
    resultado.erroCodigoMeta === 131044
  ) {
    const delayMs = Math.max(
      1000,
      Number(resultado.retryAfterMs || RETRY_ENVIO_AUTOMACAO_DELAY_MS)
    );
    const retryAt =
      resultado.cooldownRetryAt ||
      new Date(Date.now() + delayMs).toISOString();

    const { data: execucaoCooldown, error: execucaoCooldownError } =
      await supabaseAdmin
        .from("automacao_execucoes")
        .select("metadata_json")
        .eq("id", execucaoId)
        .eq("empresa_id", empresaId)
        .maybeSingle();

    if (execucaoCooldownError) {
      throw new Error(
        `Erro ao preparar retry financeiro da Meta: ${execucaoCooldownError.message}`
      );
    }

    const metadataCooldown = isRecord(execucaoCooldown?.metadata_json)
      ? execucaoCooldown.metadata_json
      : {};
    const retryPagamentoAtual = isRecord(
      metadataCooldown.retry_pagamento_meta
    )
      ? metadataCooldown.retry_pagamento_meta
      : {};
    const tentativasPagamento =
      Number(retryPagamentoAtual[no.id] || 0) + 1;

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "rodando",
        no_atual_id: no.id,
        metadata_json: {
          ...metadataCooldown,
          retry_pagamento_meta: {
            ...retryPagamentoAtual,
            [no.id]: tentativasPagamento,
            ultimo_retry_em: agora,
            proximo_retry_em: retryAt,
          },
        },
        updated_at: agora,
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await agendarFilaProcessamentoAuto({
      tipoJob: "retry_envio_mensagem",
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      no,
      numeroDestino,
      delayMs,
      idempotencySuffix: `meta_payment:${new Date(retryAt).getTime()}`,
      payloadExtra: {
        tipo_envio: tipoEnvio,
        retry_pagamento_meta: true,
        retry_pagamento_tentativa: tentativasPagamento,
        cooldown_ate: retryAt,
        erro_codigo_meta: resultado.erroCodigoMeta || null,
        mensagem_texto: mensagemTexto || "",
      },
    });

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "retry_pagamento_meta_agendado",
      descricao:
        "Envio preservado em fila durante cooldown financeiro temporário da Meta.",
      entrada: {
        tipo_envio: tipoEnvio,
        tentativa: tentativasPagamento,
        delay_ms: delayMs,
      },
      saida: {
        cooldown_ate: retryAt,
        erro_codigo_meta: resultado.erroCodigoMeta || null,
      },
    });

    return true;
  }
  const erroTexto = descreverErroEnvioAutomacao(resultado);
  const falhaTransitoria = falhaEnvioAutomacaoEhTransitoria(resultado);

  const { data: execucao, error: execucaoError } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("id, status, finished_at, metadata_json")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (execucaoError) {
    throw new Error(
      `Erro ao buscar execucao para retry de envio: ${execucaoError.message}`
    );
  }

  if (!execucao || execucao.finished_at) {
    return true;
  }

  const metadataAtual: Record<string, unknown> = isRecord(execucao.metadata_json)
    ? execucao.metadata_json
    : {};
  const retryAtual: Record<string, unknown> = isRecord(
    metadataAtual.retry_envio_mensagem
  )
    ? metadataAtual.retry_envio_mensagem
    : {};
  const retryDoNo: Record<string, unknown> = isRecord(retryAtual[no.id])
    ? (retryAtual[no.id] as Record<string, unknown>)
    : {};
  const tentativasAnteriores = numeroDoRecord(retryDoNo, "tentativas") || 0;
  const proximaTentativa = tentativasAnteriores + 1;

  if (falhaTransitoria && proximaTentativa <= RETRY_ENVIO_AUTOMACAO_MAX_TENTATIVAS) {
    const proximoRetryEm = new Date(
      Date.now() + RETRY_ENVIO_AUTOMACAO_DELAY_MS
    ).toISOString();

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "rodando",
        no_atual_id: no.id,
        metadata_json: {
          ...metadataAtual,
          retry_envio_mensagem: {
            ...retryAtual,
            [no.id]: {
              tentativas: proximaTentativa,
              max_tentativas: RETRY_ENVIO_AUTOMACAO_MAX_TENTATIVAS,
              delay_ms: RETRY_ENVIO_AUTOMACAO_DELAY_MS,
              ultimo_tipo_envio: tipoEnvio,
              ultimo_erro: erroTexto,
              ultima_mensagem_id: resultado.mensagemId || null,
              ultimo_status_http: resultado.status || null,
              ultimo_status_envio: statusEnvio || null,
              proximo_retry_em: proximoRetryEm,
              atualizado_em: agora,
            },
          },
        },
        updated_at: agora,
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await agendarFilaProcessamentoAuto({
      tipoJob: "retry_envio_mensagem",
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      no,
      numeroDestino,
      delayMs: RETRY_ENVIO_AUTOMACAO_DELAY_MS,
      idempotencySuffix: `${tipoEnvio}:tentativa_${proximaTentativa}`,
      payloadExtra: {
        tipo_envio: tipoEnvio,
        retry_tentativa: proximaTentativa,
        retry_max_tentativas: RETRY_ENVIO_AUTOMACAO_MAX_TENTATIVAS,
        erro: erroTexto,
        mensagem_id: resultado.mensagemId || null,
        mensagem_texto: mensagemTexto || "",
      },
    });

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "retry_envio_mensagem_agendado",
      descricao:
        "Falha transitoria no envio; fluxo pausado no bloco atual e retry agendado.",
      entrada: {
        tipo_envio: tipoEnvio,
        tentativa: proximaTentativa,
        delay_ms: RETRY_ENVIO_AUTOMACAO_DELAY_MS,
      },
      saida: {
        erro: erroTexto,
        proximo_retry_em: proximoRetryEm,
      },
    });

    return true;
  }

  await supabaseAdmin
    .from("automacao_execucoes")
    .update({
      status: "erro",
      finished_at: agora,
      no_atual_id: no.id,
      metadata_json: {
        ...metadataAtual,
        retry_envio_mensagem: {
          ...retryAtual,
          [no.id]: {
            ...retryDoNo,
            tentativas: tentativasAnteriores,
            max_tentativas: RETRY_ENVIO_AUTOMACAO_MAX_TENTATIVAS,
            ultimo_tipo_envio: tipoEnvio,
            ultimo_erro: erroTexto,
            ultima_mensagem_id: resultado.mensagemId || null,
            ultimo_status_http: resultado.status || null,
            ultimo_status_envio: statusEnvio || null,
            encerrado_em: agora,
            motivo: falhaTransitoria
              ? "retry_envio_mensagem_esgotado"
              : "falha_envio_mensagem_permanente",
          },
        },
      },
      updated_at: agora,
    })
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId);

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    tipoEvento: falhaTransitoria
      ? "retry_envio_mensagem_esgotado"
      : "falha_envio_mensagem_automacao",
    descricao: falhaTransitoria
      ? "Falha transitoria persistiu apos o limite de retries; execucao marcada como erro."
      : "Falha permanente no envio; execucao marcada como erro para nao avancar o fluxo sem entrega.",
    entrada: {
      tipo_envio: tipoEnvio,
      tentativas: tentativasAnteriores,
      max_tentativas: RETRY_ENVIO_AUTOMACAO_MAX_TENTATIVAS,
    },
    saida: {
      erro: erroTexto,
      mensagem_id: resultado.mensagemId || null,
      status_http: resultado.status || null,
      status_envio: statusEnvio || null,
    },
  });

  return true;
}

async function buscarConfiguracaoEncerramentoInatividade(params: {
  empresaId: string;
  fluxoId: string;
}) {
  const { empresaId, fluxoId } = params;

  const { data: fluxo, error } = await supabaseAdmin
    .from("automacao_fluxos")
    .select("configuracao_json")
    .eq("empresa_id", empresaId)
    .eq("id", fluxoId)
    .maybeSingle();

  if (error) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar configuração de inatividade do fluxo:",
      error
    );

    return null;
  }

  if (!fluxo) {
    return null;
  }

  return obterConfiguracaoEncerramentoInatividade(fluxo.configuracao_json);
}


async function cancelarEncerramentoInatividadePendente(params: {
  empresaId: string;
  execucaoId: string;
}) {
  const { empresaId, execucaoId } = params;

  const { error } = await supabaseAdmin
    .from("automacao_agendamentos")
    .update({
      status: "cancelado",
    })
    .eq("empresa_id", empresaId)
    .eq("execucao_id", execucaoId)
    .eq("tipo_agendamento", "encerramento_inatividade_fluxo")
    .eq("status", "pendente");

  if (error) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao cancelar encerramento por inatividade pendente:",
      error
    );
  }
}


async function agendarEncerramentoInatividadeFluxoSeAtivo(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  noId: string;
  numeroDestino: string;
}) {
  const { empresaId, conversaId, execucaoId, fluxoId, noId, numeroDestino } =
    params;

  const config = await buscarConfiguracaoEncerramentoInatividade({
    empresaId,
    fluxoId,
  });

  if (!config) return;

  await cancelarEncerramentoInatividadePendente({
    empresaId,
    execucaoId,
  });

  const executarEm = new Date(Date.now() + config.segundos * 1000).toISOString();

  const { error } = await supabaseAdmin
    .from("automacao_agendamentos")
    .insert({
      empresa_id: empresaId,
      execucao_id: execucaoId,
      fluxo_id: fluxoId,
      no_id: noId,
      tipo_agendamento: "encerramento_inatividade_fluxo",
      executar_em: executarEm,
      status: "pendente",
      payload_json: {
        conversa_id: conversaId,
        numero_destino: numeroDestino,
        no_atual_id: noId,
        timeout_segundos: config.segundos,
        tempo_quantidade: config.quantidade,
        tempo_unidade: config.unidade,
        mensagem: config.mensagem,
      },
    });

  if (error) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao agendar encerramento por inatividade:",
      error
    );

    return;
  }

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId,
    tipoEvento: "encerramento_inatividade_fluxo_agendado",
    descricao: "Encerramento automático por inatividade do fluxo agendado.",
    entrada: {
      tempo_quantidade: config.quantidade,
      tempo_unidade: config.unidade,
      timeout_segundos: config.segundos,
    },
    saida: {
      executar_em: executarEm,
    },
  });
}


export async function processAutomationEngine(input: AutomationEngineInput) {
  const { empresaId, conversaId, contatoId, mensagemTexto, numeroDestino } = input;

  logOperacional("[AUTOMATION_ENGINE] Iniciando motor", {
    empresaId,
    conversaId,
    contatoId,
    mensagemTexto,
  });

  if (await automacoesEmpresaEstaoBloqueadas(empresaId)) {
    logOperacional("[AUTOMATION_ENGINE] Automacao ignorada: assinatura bloqueada.", {
      empresaId,
      conversaId,
      status: "bloqueada",
    });

    return {
      ok: true,
      status: "assinatura_bloqueada",
    };
  }

  const { data: conversaAtual, error: conversaAtualError } = await supabaseAdmin
    .from("conversas")
    .select(
      "id, status, responsavel_id, bot_ativo, aguardando_atendente, integracao_whatsapp_id, envios_automaticos_bloqueados_em"
    )
    .eq("empresa_id", empresaId)
    .eq("id", conversaId)
    .maybeSingle();

  if (conversaAtualError) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar conversa antes de processar automação:",
      conversaAtualError
    );

    return { ok: false, error: "Erro ao buscar conversa." };
  }

  if (conversaAtual?.envios_automaticos_bloqueados_em) {
    return { ok: true, status: MOTIVO_ENVIO_AUTOMATICO_BLOQUEADO_130403 };
  }

  const integracaoWhatsappIdConversa =
    input.integracaoWhatsappId ||
    conversaAtual?.integracao_whatsapp_id ||
    null;

  const conversaEmAtendimentoHumano =
    conversaAtual?.status === "em_atendimento" &&
    !!conversaAtual?.responsavel_id &&
    conversaAtual?.bot_ativo !== true;

  const conversaAguardandoAtendente =
    conversaAtual?.aguardando_atendente === true;

  if (conversaEmAtendimentoHumano || conversaAguardandoAtendente) {
    const agora = new Date().toISOString();
    const motivoCancelamento = conversaAguardandoAtendente
      ? "conversa_aguardando_atendente"
      : "atendimento_humano_assumiu_conversa";

    const { data: execucoesParaCancelar } = await supabaseAdmin
      .from("automacao_execucoes")
      .select("id")
      .eq("empresa_id", empresaId)
      .eq("conversa_id", conversaId)
      .in("status", ["rodando", "aguardando"]);

    const execucaoIds = (execucoesParaCancelar || []).map((execucao) => execucao.id);

    if (execucaoIds.length > 0) {
      await supabaseAdmin
        .from("automacao_execucoes")
        .update({
          status: "cancelado",
          finished_at: agora,
          updated_at: agora,
          metadata_json: {
            motivo_cancelamento: motivoCancelamento,
            cancelado_em: agora,
          },
        })
        .eq("empresa_id", empresaId)
        .eq("conversa_id", conversaId)
        .in("status", ["rodando", "aguardando"]);

      await supabaseAdmin
        .from("automacao_agendamentos")
        .update({
          status: "cancelado",
        })
        .eq("empresa_id", empresaId)
        .in("execucao_id", execucaoIds)
        .eq("status", "pendente");
    }

    logOperacional(
      "[AUTOMATION_ENGINE] Automação ignorada/cancelada: conversa sob atendimento humano.",
      {
        conversaId,
        status: conversaAtual.status,
        responsavelId: conversaAtual.responsavel_id,
        aguardandoAtendente: conversaAtual.aguardando_atendente,
        execucoesCanceladas: execucaoIds.length,
      }
    );

    return {
      ok: true,
      status: conversaAguardandoAtendente
        ? "ignorado_aguardando_atendente"
        : "ignorado_atendimento_humano",
    };
  }  

  const { data: execucoesExistentes, error: execucaoError } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("*")
    .eq("empresa_id", empresaId)
    .eq("conversa_id", conversaId)
    .in("status", ["rodando", "aguardando"])
    .order("created_at", { ascending: false })
    .limit(5);

  if (execucaoError) {
    console.error("[AUTOMATION_ENGINE] Erro ao buscar execução:", execucaoError);
    return { ok: false, error: "Erro ao buscar execução." };
  }

  const execucoesValidas: NonNullable<typeof execucoesExistentes> = [];
  const execucoesInvalidas: Array<{
    execucao: NonNullable<typeof execucoesExistentes>[number];
    motivo: string | null;
  }> = [];

  for (const execucao of execucoesExistentes || []) {
    const validacaoExecucao = await validarExecucaoAutomacaoAtiva({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
    });

    if (validacaoExecucao.ok) {
      execucoesValidas.push(execucao);
    } else {
      execucoesInvalidas.push({
        execucao,
        motivo: validacaoExecucao.motivo,
      });
    }
  }

  if (execucoesInvalidas.length > 0) {
    const agora = new Date().toISOString();
    const execucaoIdsInvalidas = execucoesInvalidas.map(
      ({ execucao }) => execucao.id
    );

    const resultadosCancelamento = await Promise.all(
      execucoesInvalidas.map(({ execucao, motivo }) =>
        supabaseAdmin
          .from("automacao_execucoes")
          .update({
            status: "cancelado",
            finished_at: agora,
            updated_at: agora,
            metadata_json: {
              ...(execucao.metadata_json || {}),
              motivo_cancelamento: "execucao_invalida_ao_processar_mensagem",
              motivo_validacao: motivo,
              cancelado_em: agora,
            },
          })
          .eq("empresa_id", empresaId)
          .eq("id", execucao.id)
          .in("status", ["rodando", "aguardando"])
      )
    );

    const erroCancelamento = resultadosCancelamento.find(
      (resultado) => resultado.error
    )?.error;

    if (erroCancelamento) {
      console.error(
        "[AUTOMATION_ENGINE] Erro ao cancelar execucao invalida:",
        erroCancelamento
      );

      return {
        ok: false,
        error: "Erro ao cancelar execucao invalida.",
      };
    }

    const { error: agendamentosInvalidosError } = await supabaseAdmin
      .from("automacao_agendamentos")
      .update({
        status: "cancelado",
      })
      .eq("empresa_id", empresaId)
      .in("execucao_id", execucaoIdsInvalidas)
      .eq("status", "pendente");

    if (agendamentosInvalidosError) {
      console.error(
        "[AUTOMATION_ENGINE] Erro ao cancelar agendamentos de execucao invalida:",
        agendamentosInvalidosError
      );

      return {
        ok: false,
        error: "Erro ao cancelar agendamentos de execucao invalida.",
      };
    }

    console.warn("[AUTOMATION_ENGINE] Execucoes invalidas canceladas", {
      conversaId,
      execucoes: execucoesInvalidas.map(({ execucao, motivo }) => ({
        id: execucao.id,
        motivo,
      })),
    });
  }

  const execucaoExistente = execucoesValidas[0] || null;

  const execucoesDuplicadas = execucoesValidas.slice(1);

  if (execucoesDuplicadas.length > 0) {
    const agora = new Date().toISOString();

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "cancelado",
        finished_at: agora,
        updated_at: agora,
        metadata_json: {
          motivo_cancelamento: "execucao_duplicada_concorrencia",
          cancelado_em: agora,
        },
      })
      .eq("empresa_id", empresaId)
      .in(
        "id",
        execucoesDuplicadas.map((execucao) => execucao.id)
      );

    console.warn("[AUTOMATION_ENGINE] Execuções duplicadas canceladas", {
      conversaId,
      mantida: execucaoExistente?.id,
      canceladas: execucoesDuplicadas.map((execucao) => execucao.id),
    });
  }

  if (execucaoExistente) {
    logOperacional("[AUTOMATION_ENGINE] Continuando execução existente", {
      execucaoId: execucaoExistente.id,
      noAtualId: execucaoExistente.no_atual_id,
      status: execucaoExistente.status,
    });

    const runtimeCache = await carregarFluxoRuntimeCache({
      empresaId,
      fluxoId: execucaoExistente.fluxo_id,
    });

    const { data: noAtual, error: noAtualError } = await supabaseAdmin
      .from("automacao_nos")
      .select("*")
      .eq("id", execucaoExistente.no_atual_id)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    if (noAtualError || !noAtual) {
      console.error("[AUTOMATION_ENGINE] Erro ao buscar nó atual:", noAtualError);
      return { ok: false, error: "Erro ao buscar nó atual." };
    }

    if (execucaoExistente.status === "aguardando") {
      const metadataExecucao = execucaoExistente.metadata_json || {};

      await cancelarAgendamentosTimeoutPendentes({
        empresaId,
        execucaoId: execucaoExistente.id,
        noId: execucaoExistente.no_atual_id,
      });

      await cancelarEncerramentoInatividadePendente({
        empresaId,
        execucaoId: execucaoExistente.id,
      });

      if (
        noAtual.tipo_no === "avaliacao" &&
        metadataExecucao.avaliacao_pendente_comentario === true &&
        metadataExecucao.avaliacao_id
      ) {
        const comentarioRegistrado = await registrarComentarioAvaliacaoAutomacao({
          empresaId,
          conversaId,
          execucao: execucaoExistente,
          no: noAtual,
          mensagemTexto,
          numeroDestino,
        });

        if (!comentarioRegistrado.ok) {
          return comentarioRegistrado;
        }

        await seguirParaProximoNo({
          empresaId,
          conversaId,
          execucaoId: execucaoExistente.id,
          fluxoId: execucaoExistente.fluxo_id,
          noAtualId: execucaoExistente.no_atual_id,
          mensagemTexto,
          numeroDestino,
          runtimeCache,
        });

        return {
          ok: true,
          status: "comentario_avaliacao_registrado",
          execucaoId: execucaoExistente.id,
        };
      }

      if (noAtual.tipo_no === "avaliacao") {
        const avaliacaoRegistrada = await registrarAvaliacaoAutomacao({
          empresaId,
          conversaId,
          execucao: execucaoExistente,
          no: noAtual,
          mensagemTexto,
          numeroDestino,
        });

      if (!avaliacaoRegistrada.ok) {
        return avaliacaoRegistrada;
      }

      if ((avaliacaoRegistrada as any).aguardando === true) {
        return {
          ok: true,
          status: "avaliacao_invalida_aguardando_nova_resposta",
          execucaoId: execucaoExistente.id,
        };
      }

      if (avaliacaoRegistrada.aguardandoComentario) {
        await agendarEncerramentoInatividadeFluxoSeAtivo({
          empresaId,
          conversaId,
          execucaoId: execucaoExistente.id,
          fluxoId: execucaoExistente.fluxo_id,
          noId: execucaoExistente.no_atual_id,
          numeroDestino,
        });

        return {
          ok: true,
          status: "aguardando_comentario_avaliacao",
          execucaoId: execucaoExistente.id,
        };
      }
    }

      if (noAtual.tipo_no === "agenda_buscar_agendamento") {
        const agendamentoSelecionado =
          await registrarEscolhaAgendamentoAgendaAutomacao({
            empresaId,
            conversaId,
            execucao: execucaoExistente,
            no: noAtual,
            mensagemTexto,
            numeroDestino,
          });

        if (!agendamentoSelecionado.ok) {
          return agendamentoSelecionado;
        }

        if (agendamentoSelecionado.aguardando) {
          await agendarEncerramentoInatividadeFluxoSeAtivo({
            empresaId,
            conversaId,
            execucaoId: execucaoExistente.id,
            fluxoId: execucaoExistente.fluxo_id,
            noId: execucaoExistente.no_atual_id,
            numeroDestino,
          });

          return {
            ok: true,
            status: "agenda_aguardando_escolha_agendamento",
            execucaoId: execucaoExistente.id,
          };
        }

        if (agendamentoSelecionado.excedeuTentativas) {
          await executarAcaoExcessoTentativas({
            empresaId,
            conversaId,
            execucao: execucaoExistente,
            no: noAtual,
            numeroDestino,
            tipo: "resposta_invalida",
          });

          return {
            ok: true,
            status: "agenda_tentativas_excedidas",
            execucaoId: execucaoExistente.id,
          };
        }

        await seguirParaProximoNo({
          empresaId,
          conversaId,
          execucaoId: execucaoExistente.id,
          fluxoId: execucaoExistente.fluxo_id,
          noAtualId: execucaoExistente.no_atual_id,
          mensagemTexto: "encontrado",
          numeroDestino,
          runtimeCache,
          permitirFallbackSempreAposValidacao: true,
        });

        return {
          ok: true,
          status: "agenda_agendamento_selecionado",
          execucaoId: execucaoExistente.id,
        };
      }

      if (noAtual.tipo_no === "agenda_escolher_horario") {
        const slotRegistrado = await registrarEscolhaSlotAgendaAutomacao({
          empresaId,
          conversaId,
          execucao: execucaoExistente,
          no: noAtual,
          mensagemTexto,
          numeroDestino,
        });

        if (!slotRegistrado.ok) {
          return slotRegistrado;
        }

        if (
          "saidaProcessada" in slotRegistrado &&
          slotRegistrado.saidaProcessada === "sem_horarios"
        ) {
          return {
            ok: true,
            status: "agenda_sem_horarios",
            execucaoId: execucaoExistente.id,
          };
        }

        if (slotRegistrado.aguardando) {
          await agendarEncerramentoInatividadeFluxoSeAtivo({
            empresaId,
            conversaId,
            execucaoId: execucaoExistente.id,
            fluxoId: execucaoExistente.fluxo_id,
            noId: execucaoExistente.no_atual_id,
            numeroDestino,
          });

          return {
            ok: true,
            status: "agenda_aguardando_escolha_horario",
            execucaoId: execucaoExistente.id,
          };
        }

        if (slotRegistrado.excedeuTentativas) {
          await executarAcaoExcessoTentativas({
            empresaId,
            conversaId,
            execucao: execucaoExistente,
            no: noAtual,
            numeroDestino,
            tipo: "resposta_invalida",
          });

          return {
            ok: true,
            status: "agenda_tentativas_excedidas",
            execucaoId: execucaoExistente.id,
          };
        }

        await seguirParaProximoNo({
          empresaId,
          conversaId,
          execucaoId: execucaoExistente.id,
          fluxoId: execucaoExistente.fluxo_id,
          noAtualId: execucaoExistente.no_atual_id,
          mensagemTexto: "slot_escolhido",
          numeroDestino,
          runtimeCache,
          permitirFallbackSempreAposValidacao: true,
        });

        return {
          ok: true,
          status: "agenda_slot_escolhido",
          execucaoId: execucaoExistente.id,
        };
      }

      if (noAtual.tipo_no === "interpretar_arquivo_ia") {
        const resultadoAnalise = await registrarInterpretacaoArquivoAutomacao({
          empresaId,
          conversaId,
          execucao: execucaoExistente,
          no: noAtual,
          input,
          numeroDestino,
        });

        if (!resultadoAnalise.ok) {
          return resultadoAnalise;
        }

        if (!resultadoAnalise.valido && !resultadoAnalise.excedeuTentativas) {
          await agendarEncerramentoInatividadeFluxoSeAtivo({
            empresaId,
            conversaId,
            execucaoId: execucaoExistente.id,
            fluxoId: execucaoExistente.fluxo_id,
            noId: execucaoExistente.no_atual_id,
            numeroDestino,
          });

          return {
            ok: true,
            status: "arquivo_invalido_aguardando_novo_envio",
            execucaoId: execucaoExistente.id,
          };
        }

        if (resultadoAnalise.excedeuTentativas) {
          await executarAcaoExcessoTentativas({
            empresaId,
            conversaId,
            execucao: execucaoExistente,
            no: noAtual,
            numeroDestino,
            tipo: "resposta_invalida",
          });

          return {
            ok: true,
            status: "arquivo_tentativas_excedidas",
            execucaoId: execucaoExistente.id,
          };
        }

        await seguirParaProximoNo({
          empresaId,
          conversaId,
          execucaoId: execucaoExistente.id,
          fluxoId: execucaoExistente.fluxo_id,
          noAtualId: execucaoExistente.no_atual_id,
          mensagemTexto: resultadoAnalise.status,
          numeroDestino,
          runtimeCache,
        });

        return {
          ok: true,
          status: "arquivo_interpretado",
          execucaoId: execucaoExistente.id,
        };
      }

      if (noAtual.tipo_no === "capturar_resposta") {
        const capturaRegistrada = await registrarCapturaRespostaAutomacao({
          empresaId,
          conversaId,
          execucao: execucaoExistente,
          no: noAtual,
          mensagemTexto,
          numeroDestino,
        });

        if (!capturaRegistrada.ok) {
          return capturaRegistrada;
        }


        if (!capturaRegistrada.valido && !capturaRegistrada.excedeuTentativas) {
          await agendarTimeoutSemRespostaSeExistir({
            empresaId,
            conversaId,
            execucaoId: execucaoExistente.id,
            fluxoId: execucaoExistente.fluxo_id,
            noId: execucaoExistente.no_atual_id,
            numeroDestino,
          });

          await agendarEncerramentoInatividadeFluxoSeAtivo({
            empresaId,
            conversaId,
            execucaoId: execucaoExistente.id,
            fluxoId: execucaoExistente.fluxo_id,
            noId: execucaoExistente.no_atual_id,
            numeroDestino,
          });

          return {
            ok: true,
            status: "captura_invalida_aguardando_nova_resposta",
            execucaoId: execucaoExistente.id,
          };
        }

        if (capturaRegistrada.excedeuTentativas) {
          await executarAcaoExcessoTentativas({
            empresaId,
            conversaId,
            execucao: execucaoExistente,
            no: noAtual,
            numeroDestino,
            tipo: "resposta_invalida",
          });

          return {
            ok: true,
            status: "captura_tentativas_excedidas",
            execucaoId: execucaoExistente.id,
          };
        }

        await seguirParaProximoNo({
          empresaId,
          conversaId,
          execucaoId: execucaoExistente.id,
          fluxoId: execucaoExistente.fluxo_id,
          noAtualId: execucaoExistente.no_atual_id,
          mensagemTexto,
          numeroDestino,
          runtimeCache,
        });

        return {
          ok: true,
          status: capturaRegistrada.excedeuTentativas
            ? "captura_tentativas_excedidas"
            : "captura_registrada",
          execucaoId: execucaoExistente.id,
        };
      }

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId: execucaoExistente.id,
        fluxoId: execucaoExistente.fluxo_id,
        noAtualId: execucaoExistente.no_atual_id,
        mensagemTexto,
        numeroDestino,
        runtimeCache,
        intencaoFallbackInput: input,
      });
    } else {
      await executarNo({
        empresaId,
        conversaId,
        execucaoId: execucaoExistente.id,
        fluxoId: execucaoExistente.fluxo_id,
        no: noAtual,
        mensagemTexto,
        numeroDestino,
        runtimeCache,
      });
    }

    return {
      ok: true,
      status: "execucao_continuada",
      execucaoId: execucaoExistente.id,
    };
  }

  const { data: fluxosAtivos, error: fluxosAtivosError } = await supabaseAdmin
    .from("automacao_fluxos")
    .select("id, configuracao_json")
    .eq("empresa_id", empresaId)
    .eq("status", "ativo")
    .eq("canal", "whatsapp");

  if (fluxosAtivosError) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao buscar fluxos ativos:",
      fluxosAtivosError
    );
    return { ok: false, error: "Erro ao buscar fluxos ativos." };
  }

  const fluxosAtivosPermitidos = (fluxosAtivos || []).filter((fluxo) =>
    fluxoPermiteIntegracaoWhatsapp(
      fluxo.configuracao_json,
      integracaoWhatsappIdConversa
    )
  );
  const fluxoIdsAtivos = fluxosAtivosPermitidos.map((fluxo) => fluxo.id);
  const { data: gatilhos, error: gatilhosError } =
    fluxoIdsAtivos.length > 0
      ? await supabaseAdmin
          .from("automacao_gatilhos")
          .select("*")
          .eq("empresa_id", empresaId)
          .eq("ativo", true)
          .in("fluxo_id", fluxoIdsAtivos)
      : { data: [], error: null };

  if (gatilhosError) {
    console.error("[AUTOMATION_ENGINE] Erro ao buscar gatilhos:", gatilhosError);
    return { ok: false, error: "Erro ao buscar gatilhos." };
  }

  const gatilhoEncontrado = (gatilhos || []).find((gatilho: AutomacaoGatilho) =>
    gatilhoCombinaComMensagem(gatilho, mensagemTexto)
  );

  let fluxoIdParaExecutar = "";
  let gatilhoIdParaMetadata: string | null = null;
  let tipoInicioExecucao: "gatilho" | "fluxo_padrao" = "gatilho";

  if (gatilhoEncontrado) {
    fluxoIdParaExecutar = gatilhoEncontrado.fluxo_id;
    gatilhoIdParaMetadata = gatilhoEncontrado.id;
  } else {
    logOperacional("[AUTOMATION_ENGINE] Nenhum gatilho encontrado. Buscando fluxo padrão.");

    const { data: fluxosPadrao, error: fluxoPadraoError } = await supabaseAdmin
      .from("automacao_fluxos")
      .select("*")
      .eq("empresa_id", empresaId)
      .eq("status", "ativo")
      .eq("fluxo_padrao", true)
      .eq("canal", "whatsapp")
      .order("created_at", { ascending: true });

    if (fluxoPadraoError) {
      console.error("[AUTOMATION_ENGINE] Erro ao buscar fluxo padrão:", fluxoPadraoError);
      return { ok: false, error: "Erro ao buscar fluxo padrão." };
    }

    const fluxoPadrao = (fluxosPadrao || []).find((fluxo) =>
      fluxoPermiteIntegracaoWhatsapp(
        fluxo.configuracao_json,
        integracaoWhatsappIdConversa
      )
    );

    if (!fluxoPadrao) {
      logOperacional("[AUTOMATION_ENGINE] Nenhum fluxo padrão ativo encontrado.");
      return { ok: true, status: "sem_gatilho" };
    }

    fluxoIdParaExecutar = fluxoPadrao.id;
    tipoInicioExecucao = "fluxo_padrao";
  }

  const { data: fluxo, error: fluxoError } = await supabaseAdmin
    .from("automacao_fluxos")
    .select("*")
    .eq("id", fluxoIdParaExecutar)
    .eq("empresa_id", empresaId)
    .eq("status", "ativo")
    .maybeSingle();

  if (fluxoError) {
    console.error("[AUTOMATION_ENGINE] Erro ao buscar fluxo:", fluxoError);
    return { ok: false, error: "Erro ao buscar fluxo." };
  }

  if (!fluxo) {
    logOperacional("[AUTOMATION_ENGINE] Fluxo encontrado, mas não está ativo.");
    return { ok: true, status: "fluxo_inativo" };
  }

  const configuracaoFluxo =
    fluxo.configuracao_json &&
    typeof fluxo.configuracao_json === "object" &&
    !Array.isArray(fluxo.configuracao_json)
      ? fluxo.configuracao_json
      : {};
  const executarApenasUmaVezPorConversa =
    configuracaoFluxo.executar_apenas_uma_vez_por_conversa === true;

  if (executarApenasUmaVezPorConversa) {
    const {
      data: execucaoAnteriorDoFluxo,
      error: execucaoAnteriorDoFluxoError,
    } = await supabaseAdmin
      .from("automacao_execucoes")
      .select("id, status, created_at")
      .eq("empresa_id", empresaId)
      .eq("conversa_id", conversaId)
      .eq("fluxo_id", fluxo.id)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (execucaoAnteriorDoFluxoError) {
      console.error(
        "[AUTOMATION_ENGINE] Erro ao verificar execução anterior do fluxo:",
        execucaoAnteriorDoFluxoError
      );
      return {
        ok: false,
        error: "Erro ao verificar histórico do fluxo da conversa.",
      };
    }

    if (execucaoAnteriorDoFluxo) {
      logOperacional(
        "[AUTOMATION_ENGINE] Fluxo configurado para uma execução por conversa já foi executado. Novo início ignorado.",
        {
          empresaId,
          conversaId,
          fluxoId: fluxo.id,
          execucaoAnteriorId: execucaoAnteriorDoFluxo.id,
          execucaoAnteriorStatus: execucaoAnteriorDoFluxo.status,
        }
      );

      return {
        ok: true,
        status: "fluxo_ja_executado_conversa",
        execucaoId: execucaoAnteriorDoFluxo.id,
        fluxoId: fluxo.id,
      };
    }
  }

  const { data: noInicial, error: noInicialError } = await supabaseAdmin
    .from("automacao_nos")
    .select("*")
    .eq("empresa_id", empresaId)
    .eq("fluxo_id", fluxo.id)
    .eq("tipo_no", "inicio")
    .eq("ativo", true)
    .maybeSingle();

  if (noInicialError) {
    console.error("[AUTOMATION_ENGINE] Erro ao buscar nó inicial:", noInicialError);
    return { ok: false, error: "Erro ao buscar nó inicial." };
  }

  if (!noInicial) {
    logOperacional("[AUTOMATION_ENGINE] Fluxo não possui nó inicial.");
    return { ok: false, error: "Fluxo sem nó inicial." };
  }

  const agora = new Date().toISOString();

  const { error: atualizarConversaParaBotError } = await supabaseAdmin
    .from("conversas")
    .update({
      status: "bot",
      bot_ativo: true,
      aguardando_atendente: false,
      origem_atendimento: "bot",
      responsavel_id: null,
      closed_at: null,
      updated_at: agora,
      last_message_at: agora,
    })
    .eq("empresa_id", empresaId)
    .eq("id", conversaId);

  if (atualizarConversaParaBotError) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao atualizar conversa para bot:",
      atualizarConversaParaBotError
    );

    return {
      ok: false,
      error: "Erro ao atualizar conversa para bot.",
    };
  }

  const protocoloAtivo = await buscarOuCriarProtocoloAutomacao({
    empresaId,
    conversaId,
  });

  const { data: execucaoCriada, error: criarExecucaoError } = await supabaseAdmin
    .from("automacao_execucoes")
    .insert({
      empresa_id: empresaId,
      fluxo_id: fluxo.id,
      contato_id: contatoId,
      conversa_id: conversaId,
      conversa_protocolo_id: protocoloAtivo.id,
      no_atual_id: noInicial.id,
      status: "rodando",
      metadata_json: {
        gatilho_id: gatilhoIdParaMetadata,
        tipo_inicio: tipoInicioExecucao,
        mensagem_inicial: mensagemTexto,
        integracao_whatsapp_id: integracaoWhatsappIdConversa,
        visitas_nos: {
          [noInicial.id]: 1,
        },
      },
    })
    .select("*")
    .single();

  if (criarExecucaoError) {
    if (criarExecucaoError.code === "23505") {
      console.warn("[AUTOMATION_ENGINE] Execução ativa já existe para esta conversa", {
        empresaId,
        conversaId,
      });

      return {
        ok: true,
        status: "execucao_ativa_existente_concorrencia",
      };
    }

    console.error(
      "[AUTOMATION_ENGINE] Erro ao criar execução:",
      criarExecucaoError
    );

    return { ok: false, error: "Erro ao criar execução." };
  }

  await registrarLog({
    empresaId,
    execucaoId: execucaoCriada.id,
    fluxoId: fluxo.id,
    noId: noInicial.id,
    tipoEvento: "execucao_iniciada",
    descricao:
      tipoInicioExecucao === "gatilho"
        ? "Execução iniciada por palavra-chave."
        : "Execução iniciada pelo fluxo padrão.",
    entrada: {
      mensagemTexto,
      gatilho: gatilhoEncontrado || null,
      tipo_inicio: tipoInicioExecucao,
      integracao_whatsapp_id: integracaoWhatsappIdConversa,
    },
    saida: {
      execucaoId: execucaoCriada.id,
    },
  });

  await registrarEventoRastreamentoFluxo({
    empresaId,
    conversaId,
    execucaoId: execucaoCriada.id,
    fluxoId: fluxo.id,
    noId: noInicial.id,
    tipo: "fluxo_iniciado",
    metadata: {
      tipo_inicio: tipoInicioExecucao,
      gatilho: gatilhoEncontrado || null,
      mensagem_inicial: mensagemTexto,
    },
  });

  const runtimeCache = await carregarFluxoRuntimeCache({
    empresaId,
    fluxoId: fluxo.id,
  });

  await executarNo({
    empresaId,
    conversaId,
    execucaoId: execucaoCriada.id,
    fluxoId: fluxo.id,
    no: noInicial,
    mensagemTexto,
    numeroDestino,
    runtimeCache,
  });

  return {
    ok: true,
    status: "execucao_criada",
    execucaoId: execucaoCriada.id,
    fluxoId: fluxo.id,
  };
}

async function tentarTravarExecucaoNo(params: {
  empresaId: string;
  execucaoId: string;
  fluxoId: string;
  noId: string;
  visitaNo: number;
}) {
  const { empresaId, execucaoId, fluxoId, noId, visitaNo } = params;
  const visitaNormalizada =
    Number.isFinite(visitaNo) && visitaNo > 0 ? Math.floor(visitaNo) : 1;

  const { error } = await supabaseAdmin
    .from("automacao_execucao_logs")
    .insert({
      empresa_id: empresaId,
      execucao_id: execucaoId,
      fluxo_id: fluxoId,
      no_id: noId,
      tipo_evento: `lock_execucao_no:${visitaNormalizada}`,
      descricao: "Trava de idempotência para impedir execução duplicada do nó.",
      entrada_json: {
        visita_no: visitaNormalizada,
      },
      saida_json: {},
    });

  if (error) {
    if (error.code === "23505") {
      return false;
    }

    throw error;
  }

  return true;
}

export async function executarNo(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: AutomacaoNo;
  mensagemTexto?: string;
  numeroDestino: string;
  runtimeCache?: FluxoRuntimeCache;
  retomadaDelayAgendado?: boolean;
}) {
  const {
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    no,
    mensagemTexto,
    numeroDestino,
    runtimeCache,
    retomadaDelayAgendado = false,
  } = params;

  const execucaoInterrompidaAntesDoNo = await interromperExecucaoSeInativa({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    etapa: "antes_de_executar_no",
  });

  if (execucaoInterrompidaAntesDoNo) {
    return;
  }

  logOperacional("[AUTOMATION_ENGINE] Executando nó", {
    noId: no.id,
    tipoNo: no.tipo_no,
  });

  if (no.tipo_no !== "inicio" && !retomadaDelayAgendado) {
    const visitaNo = await obterVisitaAtualNoExecucao({
      empresaId,
      execucaoId,
      noId: no.id,
    });

    const podeExecutar = await tentarTravarExecucaoNo({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      visitaNo,
    });

    if (!podeExecutar) {
      console.warn("[AUTOMATION_ENGINE] Nó já executado. Ignorando duplicado.", {
        execucaoId,
        noId: no.id,
        tipoNo: no.tipo_no,
        visitaNo,
      });

      return;
    }
  }

  if (!retomadaDelayAgendado) {
    await registrarNotificacaoChegadaNoBloco({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      no,
      numeroDestino,
    });
  }

  const delaySegundos = delaySegundosDoNo(no);

  if (
    delaySegundos > LIMITE_DELAY_DIRETO_SEGUNDOS &&
    !retomadaDelayAgendado
  ) {
    await agendarFilaProcessamentoAuto({
      tipoJob: "delay_no",
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      no,
      numeroDestino,
      delayMs: delaySegundos * 1000,
    });

    return;
  }

  if (
    delaySegundos > 0 &&
    !retomadaDelayAgendado
  ) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "delay_no",
      descricao: `Aguardando ${delaySegundos}s antes de executar o bloco.`,
      entrada: {
        delay_segundos: delaySegundos,
      },
      saida: {},
    });

    await aguardar(delaySegundos * 1000);

    const execucaoInterrompidaDepoisDoDelay =
      await interromperExecucaoSeInativa({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        etapa: "depois_do_delay_do_no",
      });

    if (execucaoInterrompidaDepoisDoDelay) {
      return;
    }
  }

  if (no.tipo_no === "inicio") {
    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "consultar_cliente" || no.tipo_no === "solicitar_cobranca" || no.tipo_no === "desbloqueio_confianca") {
    const config=no.configuracao_json||{};
    const documento=(await substituirVariaveisMensagem({empresaId,execucaoId,texto:String(config.documento||"{{cpf_cnpj}}")})).replace(/\D/g,"");
    const integracaoId=String(config.integracao_id||"").trim();
    const contratoConfigurado=(await substituirVariaveisMensagem({empresaId,execucaoId,texto:String(config.contrato||"")})).trim();
    const contratoNaoResolvido=contratoConfigurado.startsWith("{{")&&contratoConfigurado.endsWith("}}");
    const contratoSelecionado=(await substituirVariaveisMensagem({empresaId,execucaoId,texto:"{{contrato_selecionado}}"})).trim();
    const contratoSelecionadoValido=contratoSelecionado.startsWith("{{")&&contratoSelecionado.endsWith("}}")?"":contratoSelecionado;
    const contrato=contratoNaoResolvido||!contratoConfigurado?contratoSelecionadoValido:contratoConfigurado;
    const {data:execucao}=await supabaseAdmin.from("automacao_execucoes").select("*").eq("id",execucaoId).eq("empresa_id",empresaId).maybeSingle();
    if(!execucao)return;
    let resultado:any={ok:false,error:"Não foi possível executar a operação."};
    try {
      if(no.tipo_no==="consultar_cliente"){
        resultado=await consultarClienteIntegracaoAgente(empresaId,integracaoId,documento);
        if(resultado?.ok&&resultado.cliente){
          const cliente=resultado.cliente;const titulos=Array.isArray(cliente.titulos)?cliente.titulos:[];
          const contratos=(Array.isArray(cliente.contratos)?cliente.contratos:[]).filter((c:any)=>String(c?.id||"").trim()&&!/cancelad|inativ|encerrad|rescind|desativ/i.test(String(c?.status||"")));
          if(contratos.length>1){
            const contratosOpcoes=contratos.map((c:any)=>{
              const detalhes=[c.plano?"Plano: "+c.plano:"",c.endereco?"Endereço: "+c.endereco:"",c.valor!==null&&c.valor!==undefined&&Number.isFinite(Number(c.valor))?"Valor: "+Number(c.valor).toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):"",c.status?"Status: "+c.status:""].filter(Boolean);
              return "Contrato "+String(c.id)+(detalhes.length?"\n"+detalhes.join(" · "):"");
            }).join("\n\n");
            resultado={...resultado,ok:false,code:"SELECIONAR_CONTRATO",error:"Selecione um contrato para continuar."};
            await salvarVariaveisAutomacao({empresaId,execucao,valores:{contratos_opcoes:contratosOpcoes,contrato_selecionado:"",cliente_contrato:""},origem:"consultar_cliente"});
          } else if(contratos.length===1){
            await salvarVariaveisAutomacao({empresaId,execucao,valores:{contrato_selecionado:String(contratos[0].id||""),cliente_contrato:String(contratos[0].id||"")},origem:"consultar_cliente"});
          }
          const abertos=titulos.filter((t:any)=>!t.pagamento&&!t.cancelamento&&!/pago|quitad|cancelad|liquidad|baixad/i.test(String(t.status||""))).sort((a:any,b:any)=>String(a.vencimento||"").localeCompare(String(b.vencimento||"")));
          const titulo=abertos[0]||null;
          if(resultado?.code!=="SELECIONAR_CONTRATO") await salvarVariaveisAutomacao({empresaId,execucao,valores:{cliente_encontrado:"true",cliente_nome:String(cliente.nome||""),cliente_documento:String(cliente.documento||documento),cliente_status:String(cliente.status||""),cliente_plano:String(cliente.plano||""),cliente_contrato:String(cliente.contrato||""),cliente_titulo_id:String(titulo?.id||""),cliente_titulo_valor:String(titulo?.valor_corrigido||titulo?.valor||""),cliente_titulo_vencimento:String(titulo?.vencimento||""),cliente_titulos_json:JSON.stringify(titulos)},origem:"consultar_cliente",metadata:{integracao_id:resultado.integracao_id||null,origem:resultado.origem}});
        } else await salvarVariaveisAutomacao({empresaId,execucao,valores:{cliente_encontrado:"false"},origem:"consultar_cliente"});
      } else if(no.tipo_no==="solicitar_cobranca") {
        resultado=await solicitarCobrancaVencidaMaisAntigaAgente(empresaId,integracaoId,documento,contrato);
        if(resultado?.ok&&resultado.cobranca){const cobranca=resultado.cobranca;const titulo=resultado.titulo_selecionado||{};const valorCobrancaNumero=Number(titulo.valor_corrigido||cobranca.valor||titulo.valor||0);
        const valorCobrancaComercial=Number.isFinite(valorCobrancaNumero)&&valorCobrancaNumero>0
          ?valorCobrancaNumero.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2})
          :"";
        const vencimentoCobranca=String(titulo.vencimento||cobranca.vencimento||"");
        const [anoVencimento,mesVencimento,diaVencimento]=vencimentoCobranca.split("-");
        const vencimentoCobrancaComercial=anoVencimento&&mesVencimento&&diaVencimento
          ?`${diaVencimento}/${mesVencimento}/${anoVencimento}`:vencimentoCobranca;await salvarVariaveisAutomacao({empresaId,execucao,valores:{cobranca_pix:String(cobranca.pix_copia_cola||""),cobranca_boleto:String(cobranca.link||""),cobranca_linha_digitavel:String(cobranca.linha_digitavel||""),cobranca_codigo_barras:String(cobranca.codigo_barras||""),cobranca_valor:valorCobrancaComercial,cobranca_vencimento:vencimentoCobrancaComercial,cobranca_protocolo:String(cobranca.protocolo||""),cobranca_titulo_id:String(titulo.id||cobranca.titulo_externo_id||""),cobranca_quantidade_vencidas:String(resultado.quantidade_vencidas||1),contrato_selecionado:String(resultado.contrato_selecionado||cobranca.contrato||contrato||"")},origem:"solicitar_cobranca",metadata:{integracao_id:resultado.integracao_id||null,selecao:"vencida_mais_antiga"}});}
      } else { const conexao=await resolverConexaoClientes(empresaId,integracaoId); const selecao=await prepararSelecaoContratoSgp(conexao,documento,contrato); if(selecao.requerSelecao){resultado={ok:false,code:"CONTRATO_OBRIGATORIO",error:"Selecione o contrato para continuar.",contratos_opcoes:selecao.contratosOpcoes};await salvarVariaveisAutomacao({empresaId,execucao,valores:{contratos_opcoes:selecao.contratosOpcoes,contrato_selecionado:""},origem:"desbloqueio_confianca"});} else { const liberacao=await solicitarLiberacaoConfiancaSgp(conexao,documento,selecao.contrato?.id||contrato); resultado=liberacao.liberado?{ok:true,liberacao}:{ok:false,code:"LIBERACAO_RECUSADA",error:liberacao.mensagem,liberacao}; await salvarVariaveisAutomacao({empresaId,execucao,valores:{desbloqueio_liberado:liberacao.liberado?"true":"false",desbloqueio_cliente:liberacao.cliente_nome,desbloqueio_contrato:liberacao.contrato,desbloqueio_protocolo:liberacao.protocolo,desbloqueio_dias:liberacao.liberado_dias===null?"":String(liberacao.liberado_dias),desbloqueio_mensagem:liberacao.mensagem},origem:"desbloqueio_confianca",metadata:{integracao_id:liberacao.integracao_id}}); } }
    } catch(error:any){resultado={ok:false,error:error?.message||"Falha ao executar operação externa."};}
    if(resultado?.code==="CONTRATO_OBRIGATORIO"&&no.tipo_no==="solicitar_cobranca"){
      const contratos=Array.isArray(resultado?.contratos)?resultado.contratos:[];
      const opcoes=contratos.map((c:any)=>{const detalhes=[c.plano?"Plano: "+c.plano:"",c.endereco?"Endereço: "+c.endereco:"",c.valor!==null&&c.valor!==undefined&&Number.isFinite(Number(c.valor))?"Valor: "+Number(c.valor).toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):"",c.status?"Status: "+c.status:""].filter(Boolean);return "Contrato "+String(c.id)+(detalhes.length?"\n"+detalhes.join(" · "):"");}).join("\n\n");
      await salvarVariaveisAutomacao({empresaId,execucao,valores:{contratos_opcoes:opcoes,contrato_selecionado:""},origem:"solicitar_cobranca"});
    }
    const semResultadoEsperado =
      no.tipo_no==="desbloqueio_confianca" && resultado?.code==="LIBERACAO_RECUSADA";
    if(semResultadoEsperado){
      const mensagemPadrao=no.tipo_no==="desbloqueio_confianca"
        ?"Não foi possível realizar o desbloqueio, pois o contrato não possui nenhum bloqueio ativo."
        :"Não foi possível gerar a 2° via pois não tem contas vencidas";
      const mensagemTerminal=String(config.mensagem_sem_resultado||mensagemPadrao).trim()||mensagemPadrao;
      const envio=await enviarMensagemAutomacao({empresaId,conversaId,numeroDestino,conteudo:mensagemTerminal,execucaoId,noId:no.id});
      if(await interromperNoPorFalhaEnvioAutomacao({empresaId,conversaId,execucaoId,fluxoId,no,numeroDestino,resultado:envio,tipoEnvio:no.tipo_no+"_sem_resultado",mensagemTexto}))return;
      const dataEncerramento=new Date().toISOString();
      await supabaseAdmin.from("automacao_execucoes").update({status:"finalizado",finished_at:dataEncerramento,updated_at:dataEncerramento}).eq("id",execucaoId).eq("empresa_id",empresaId);
      await registrarLog({empresaId,execucaoId,fluxoId,noId:no.id,tipoEvento:no.tipo_no+"_sem_resultado",descricao:"Operação encerrada por resultado esperado sem ação disponível.",entrada:{integracao_id:integracaoId||null,documento,contrato:contrato||null},saida:{code:resultado?.code||null,mensagem:mensagemTerminal}});
      return;
    }
    const saida=(resultado?.code==="SELECIONAR_CONTRATO"||resultado?.code==="CONTRATO_OBRIGATORIO")?"selecionar_contrato":resultado?.ok===true?"sucesso":"falha";
    const chaveResultado=no.tipo_no==="consultar_cliente"?"cliente_consulta_resultado":no.tipo_no==="solicitar_cobranca"?"cobranca_resultado":"desbloqueio_resultado"; const chaveErro=no.tipo_no==="consultar_cliente"?"cliente_consulta_erro":no.tipo_no==="solicitar_cobranca"?"cobranca_erro":"desbloqueio_erro"; await salvarVariaveisAutomacao({empresaId,execucao,valores:{[chaveResultado]:saida,[chaveErro]:resultado?.ok?"":String(resultado?.error||resultado?.message||"Falha na operação.")},origem:no.tipo_no});
    await registrarLog({empresaId,execucaoId,fluxoId,noId:no.id,tipoEvento:no.tipo_no+"_executado",descricao:no.tipo_no==="consultar_cliente"?"Consulta de cliente executada.":no.tipo_no==="solicitar_cobranca"?"Solicitação de cobrança executada.":"Desbloqueio de confiança executado.",entrada:{integracao_id:integracaoId||null,documento,contrato:contrato||null},saida:{resultado:saida,code:resultado?.code||null,error:resultado?.error||null}});
    await seguirParaProximoNo({empresaId,conversaId,execucaoId,fluxoId,noAtualId:no.id,mensagemTexto:saida,numeroDestino,runtimeCache});
    return;
  }

  if (no.tipo_no === "agendar_disparo") {
    const config = no.configuracao_json || {};

    const segundosParaAgendar = calcularSegundosAgendamentoDisparo(config);

    const executarEm = new Date(
      Date.now() + segundosParaAgendar * 1000
    ).toISOString();

    const variaveisConfiguradas = Array.isArray(config.variaveis)
      ? config.variaveis
          .map((item: any) => String(item || "").trim())
          .filter(Boolean)
      : [];

    const variaveis = await Promise.all(
      variaveisConfiguradas.map((variavel: string) =>
        substituirVariaveisMensagem({
          empresaId,
          execucaoId,
          texto: `{{${variavel}}}`,
        })
      )
    );

    const { data: execucaoAtual } = await supabaseAdmin
      .from("automacao_execucoes")
      .select("contato_id, conversa_protocolo_id")
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    const { data: conversa } = await supabaseAdmin
      .from("conversas")
      .select("id, contato_id, integracao_whatsapp_id")
      .eq("id", conversaId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    const integracaoWhatsappIdConversa =
      String(conversa?.integracao_whatsapp_id || "").trim() || null;
    const templateId = obterTemplateIdAgendarDisparo(
      config,
      integracaoWhatsappIdConversa
    );

    if (!templateId) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "agendar_disparo_erro",
        descricao: "Bloco Agendar disparo sem template configurado.",
        entrada: config,
        saida: {
          conversa_integracao_whatsapp_id: integracaoWhatsappIdConversa,
        },
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        mensagemTexto,
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    const { data: template } = await supabaseAdmin
      .from("whatsapp_templates")
      .select(`
        id,
        nome,
        idioma,
        status,
        integracao_whatsapp_id,
        waba_id,
        payload
      `)
      .eq("id", templateId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    if (!template) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "agendar_disparo_template_nao_encontrado",
        descricao: "Template configurado no bloco Agendar disparo não foi encontrado.",
        entrada: config,
        saida: {
          template_id: templateId,
        },
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        mensagemTexto,
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    if (String(template.status || "").toUpperCase() !== "APPROVED") {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "agendar_disparo_template_nao_aprovado",
        descricao: "Template configurado no bloco Agendar disparo não está aprovado.",
        entrada: config,
        saida: {
          template_id: template.id,
          template_nome: template.nome,
          status: template.status,
        },
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        mensagemTexto,
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    const integracaoWhatsappId =
      integracaoWhatsappIdConversa || template.integracao_whatsapp_id || null;

    const { data: integracaoConversa } = integracaoWhatsappIdConversa
      ? await supabaseAdmin
          .from("integracoes_whatsapp")
          .select("id, waba_id")
          .eq("id", integracaoWhatsappIdConversa)
          .eq("empresa_id", empresaId)
          .maybeSingle()
      : { data: null };

    const templateIntegracaoId = String(
      template.integracao_whatsapp_id || ""
    ).trim();
    const templateWabaId = String(template.waba_id || "").trim();
    const integracaoConversaWabaId = String(
      integracaoConversa?.waba_id || ""
    ).trim();
    const templateIncompativel =
      Boolean(integracaoWhatsappIdConversa && templateIntegracaoId) &&
      templateIntegracaoId !== integracaoWhatsappIdConversa &&
      (!templateWabaId ||
        !integracaoConversaWabaId ||
        templateWabaId !== integracaoConversaWabaId);

    if (templateIncompativel) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "agendar_disparo_template_integracao_incompativel",
        descricao:
          "Template configurado no bloco Agendar disparo pertence a outra integração WhatsApp.",
        entrada: config,
        saida: {
          template_id: template.id,
          template_integracao_whatsapp_id: template.integracao_whatsapp_id,
          template_waba_id: template.waba_id,
          conversa_integracao_whatsapp_id: integracaoWhatsappId,
          conversa_waba_id: integracaoConversaWabaId,
        },
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        mensagemTexto,
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    const { error: insertAgendamentoError } = await supabaseAdmin
      .from("automacao_agendamentos")
      .insert({
        empresa_id: empresaId,
        execucao_id: execucaoId,
        fluxo_id: fluxoId,
        no_id: no.id,
        tipo_agendamento: "disparo_template",
        executar_em: executarEm,
        status: "pendente",
        payload_json: {
          conversa_id: conversaId,
          contato_id: execucaoAtual?.contato_id || conversa?.contato_id || null,
          conversa_protocolo_id: execucaoAtual?.conversa_protocolo_id || null,
          numero_destino: numeroDestino,

          template_id: template.id,
          template_nome: template.nome,
          template_idioma: template.idioma,
          template_payload: template.payload || null,
          integracao_whatsapp_id: integracaoWhatsappId,

          variaveis,
          tempo_quantidade: config.tempo_quantidade || null,
          tempo_unidade: config.tempo_unidade || null,
          segundos_para_agendar: segundosParaAgendar,

          origem: "fluxo_automacao",
          automacao_no_titulo: no.titulo,
        },
      });

    if (insertAgendamentoError) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "agendar_disparo_erro_insert",
        descricao: "Erro ao criar agendamento de disparo template.",
        entrada: config,
        saida: {
          erro: insertAgendamentoError.message,
        },
      });

      return;
    }

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "disparo_template_agendado",
      descricao: "Disparo de template WhatsApp agendado com sucesso.",
      entrada: config,
      saida: {
        executar_em: executarEm,
        template_id: template.id,
        template_nome: template.nome,
        integracao_whatsapp_id: integracaoWhatsappId,
        variaveis,
      },
    });

    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "agenda_buscar_agendamento") {
    await buscarAgendamentoAutomacao({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      no,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "agenda_escolher_horario") {
    const { data: execucaoAtual } = await supabaseAdmin
      .from("automacao_execucoes")
      .select("*")
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    if (!execucaoAtual) return;

    await enviarOpcoesEscolhaHorarioAgenda({
      empresaId,
      conversaId,
      execucao: execucaoAtual,
      no,
      numeroDestino,
      mensagemTexto: String(mensagemTexto || ""),
    });

    return;
  }

  if (no.tipo_no === "agenda_criar_agendamento") {
    await criarAgendamentoAutomacao({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      no,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "agenda_remarcar_agendamento") {
    await remarcarAgendamentoAutomacao({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      no,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "agenda_cancelar_agendamento") {
    await cancelarAgendamentoAutomacao({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      no,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "enviar_texto") {
    const mensagem = no.configuracao_json?.mensagem;

    if (mensagem) {
      const envio = await enviarMensagemAutomacao({
        empresaId,
        conversaId,
        numeroDestino,
        conteudo: mensagem,
        execucaoId,
        noId: no.id,
      });

      if (
        await interromperNoPorFalhaEnvioAutomacao({
          empresaId,
          conversaId,
          execucaoId,
          fluxoId,
          no,
          numeroDestino,
          resultado: envio,
          tipoEnvio: "texto",
          mensagemTexto,
        })
      ) {
        return;
      }
    }

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "no_executado",
      descricao: "Mensagem de texto registrada no banco.",
      entrada: no.configuracao_json,
      saida: { mensagem },
    });

    const conexoesDoNo = runtimeCache
      ? runtimeCache.conexoesPorOrigem.get(no.id) || []
      : (
          await supabaseAdmin
            .from("automacao_conexoes")
            .select("id, condicao_json, usar_ia")
            .eq("empresa_id", empresaId)
            .eq("fluxo_id", fluxoId)
            .eq("no_origem_id", no.id)
            .eq("ativo", true)
        ).data || [];

    const precisaAguardarResposta = conexoesDoNo.some(
      (c) => condicaoPrecisaDeResposta(c.condicao_json) || c.usar_ia === true
    );

    if (precisaAguardarResposta) {
      await supabaseAdmin
        .from("automacao_execucoes")
        .update({
          no_atual_id: no.id,
          status: "aguardando",
          updated_at: new Date().toISOString(),
        })
        .eq("id", execucaoId)
        .eq("empresa_id", empresaId);

      await agendarEncerramentoInatividadeFluxoSeAtivo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        numeroDestino,
      });

      return;
    }

    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "pergunta_livre_ia") {
    const mensagem =
      String(no.configuracao_json?.mensagem || "").trim() ||
      "Como posso te ajudar?";

    const envio = await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagem,
      execucaoId,
      noId: no.id,
    });

    if (
      await interromperNoPorFalhaEnvioAutomacao({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        resultado: envio,
        tipoEnvio: "pergunta_livre_ia",
        mensagemTexto,
      })
    ) {
      return;
    }

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "aguardando_pergunta_livre_ia",
      descricao: "Automacao aguardando resposta livre para roteamento por IA.",
      entrada: no.configuracao_json,
      saida: { mensagem },
    });

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        no_atual_id: no.id,
        status: "aguardando",
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await agendarTimeoutSemRespostaSeExistir({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    return;
  }

  if (no.tipo_no === "pergunta_opcoes") {
    let mensagem = no.configuracao_json?.mensagem || "";

    const opcoes = Array.isArray(no.configuracao_json?.opcoes)
      ? no.configuracao_json.opcoes
      : [];

    if (opcoes.length > 0) {
      const textoOpcoes = opcoes
        .map((op: any) => `${op.valor} - ${op.titulo}`)
        .join("\n");

      mensagem = `${mensagem}\n\n${textoOpcoes}`;
    }

    const envio = await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagem,
      execucaoId,
      noId: no.id,
    });

    if (
      await interromperNoPorFalhaEnvioAutomacao({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        resultado: envio,
        tipoEnvio: "pergunta_opcoes",
        mensagemTexto,
      })
    ) {
      return;
    }

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        no_atual_id: no.id,
        status: "aguardando",
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await agendarTimeoutSemRespostaSeExistir({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    return;
  }

  if (no.tipo_no === "enviar_botoes") {
    const mensagem = String(no.configuracao_json?.mensagem || "").trim();
    const botoes = Array.isArray(no.configuracao_json?.botoes)
      ? no.configuracao_json.botoes
      : [];

    if (!mensagem || botoes.length === 0) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "erro_no_botoes",
        descricao: "Nó de botões sem mensagem ou sem botões configurados.",
        entrada: no.configuracao_json,
        saida: {},
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    const envio = await enviarBotoesAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      mensagem,
      botoes,
      execucaoId,
      noId: no.id,
    });

    if (
      await interromperNoPorFalhaEnvioAutomacao({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        resultado: envio,
        tipoEnvio: "botoes",
        mensagemTexto,
      })
    ) {
      return;
    }

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "no_executado",
      descricao: "Mensagem com botões enviada pela automação.",
      entrada: no.configuracao_json,
      saida: {
        mensagem,
        botoes,
      },
    });

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        no_atual_id: no.id,
        status: "aguardando",
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await agendarTimeoutSemRespostaSeExistir({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    return;
  }

  if (no.tipo_no === "botao_redirect") {
    const mensagem = String(no.configuracao_json?.mensagem || "").trim();
    const botaoTexto = String(
      no.configuracao_json?.botao_texto || "Acessar"
    ).trim();
    const url = String(no.configuracao_json?.url || "").trim();

    if (!mensagem || !botaoTexto || !url) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "erro_botao_redirect",
        descricao:
          "No Botao redirect sem mensagem, texto do botao ou URL configurados.",
        entrada: no.configuracao_json,
        saida: {},
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    let envio;

    try {
      envio = await enviarBotaoRedirectAutomacao({
        empresaId,
        conversaId,
        numeroDestino,
        mensagem,
        botaoTexto,
        url,
        execucaoId,
        noId: no.id,
      });
    } catch (error) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "erro_envio_botao_redirect",
        descricao: "Erro ao enviar mensagem CTA URL pela automacao.",
        entrada: no.configuracao_json,
        saida: {
          erro: error instanceof Error ? error.message : String(error),
        },
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    if (
      await interromperNoPorFalhaEnvioAutomacao({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        resultado: envio,
        tipoEnvio: "botao_redirect",
        mensagemTexto,
      })
    ) {
      return;
    }

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "botao_redirect_enviado",
      descricao: "Mensagem CTA URL enviada pela automacao.",
      entrada: no.configuracao_json,
      saida: {
        mensagem,
        botao_texto: botaoTexto,
        url,
        ok: envio.ok,
        status_envio: envio.status_envio,
        mensagem_externa_id: envio.messageId,
        erro: envio.erro,
      },
    });

    const timeoutSemRespostaAgendado =
      await agendarTimeoutSemRespostaSeExistir({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        numeroDestino,
      });

    if (timeoutSemRespostaAgendado) {
      const { error: aguardarError } = await supabaseAdmin
        .from("automacao_execucoes")
        .update({
          no_atual_id: no.id,
          status: "aguardando",
          updated_at: new Date().toISOString(),
        })
        .eq("id", execucaoId)
        .eq("empresa_id", empresaId);

      if (aguardarError) {
        await cancelarAgendamentosTimeoutPendentes({
          empresaId,
          execucaoId,
          noId: no.id,
        });

        throw new Error(
          `Erro ao colocar botão redirect em espera: ${aguardarError.message}`
        );
      }

      await agendarEncerramentoInatividadeFluxoSeAtivo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        numeroDestino,
      });

      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "botao_redirect_aguardando_timeout",
        descricao:
          "Botão redirect enviado; execução aguardando resposta ou timeout configurado.",
        entrada: {
          url,
          botao_texto: botaoTexto,
        },
        saida: {
          status_execucao: "aguardando",
        },
      });

      return;
    }

    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "avaliacao") {
    const mensagem =
      String(no.configuracao_json?.mensagem || "").trim() ||
      "De 1 a 5, como você avalia este atendimento?";

    const envio = await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagem,
      execucaoId,
      noId: no.id,
    });

    if (
      await interromperNoPorFalhaEnvioAutomacao({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        resultado: envio,
        tipoEnvio: "avaliacao",
        mensagemTexto,
      })
    ) {
      return;
    }

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        no_atual_id: no.id,
        status: "aguardando",
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "avaliacao_solicitada",
      descricao: "Pergunta de avaliação enviada ao cliente.",
      entrada: no.configuracao_json,
      saida: { mensagem },
    });

      await agendarEncerramentoInatividadeFluxoSeAtivo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        numeroDestino,
      });

    return;
  }

  if (no.tipo_no === "interpretar_arquivo_ia") {
    const mensagem =
      String(no.configuracao_json?.mensagem || "").trim() ||
      "Envie o arquivo para análise.";

    const envio = await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagem,
      execucaoId,
      noId: no.id,
    });

    if (
      await interromperNoPorFalhaEnvioAutomacao({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        resultado: envio,
        tipoEnvio: "interpretar_arquivo_ia",
        mensagemTexto,
      })
    ) {
      return;
    }

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "aguardando",
        no_atual_id: no.id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "aguardando_arquivo_ia",
      descricao: "Automação aguardando arquivo para interpretação com IA.",
      entrada: no.configuracao_json,
      saida: {},
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    return;
  }

  if (no.tipo_no === "capturar_resposta") {
    const mensagem =
      String(no.configuracao_json?.mensagem || "").trim() ||
      "Por favor, envie sua resposta.";

    const envio = await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagem,
      execucaoId,
      noId: no.id,
    });

    if (
      await interromperNoPorFalhaEnvioAutomacao({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        resultado: envio,
        tipoEnvio: "capturar_resposta",
        mensagemTexto,
      })
    ) {
      return;
    }

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "aguardando",
        no_atual_id: no.id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "aguardando_captura",
      descricao: "Automação aguardando resposta para captura.",
      entrada: no.configuracao_json,
      saida: {},
    });

    await agendarTimeoutSemRespostaSeExistir({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    return;
  }

  if (
    no.tipo_no === "enviar_imagem" ||
    no.tipo_no === "enviar_video" ||
    no.tipo_no === "enviar_audio" ||
    no.tipo_no === "enviar_arquivo"
  ) {
    const midiaUrl = String(no.configuracao_json?.midia_url || "").trim();
    const midiaNome = String(no.configuracao_json?.midia_nome || "").trim();
    const legenda = String(no.configuracao_json?.mensagem || "").trim();

    if (!midiaUrl) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "erro_no_midia",
        descricao: `Nó ${no.tipo_no} sem URL de mídia configurada.`,
        entrada: no.configuracao_json,
        saida: {},
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    const tipoMidia =
      no.tipo_no === "enviar_imagem"
        ? "image"
        : no.tipo_no === "enviar_video"
        ? "video"
        : no.tipo_no === "enviar_audio"
        ? "audio"
        : "document";

    if (tipoMidia === "audio" && legenda) {
      const envioLegenda = await enviarMensagemAutomacao({
        empresaId,
        conversaId,
        numeroDestino,
        conteudo: legenda,
        execucaoId,
        noId: no.id,
      });

      if (
        await interromperNoPorFalhaEnvioAutomacao({
          empresaId,
          conversaId,
          execucaoId,
          fluxoId,
          no,
          numeroDestino,
          resultado: envioLegenda,
          tipoEnvio: "audio_legenda",
          mensagemTexto,
        })
      ) {
        return;
      }
    }

    const envioMidia = await enviarMidiaAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      tipo: tipoMidia,
      midiaUrl,
      legenda: tipoMidia === "audio" ? "" : legenda,
      nomeArquivo: tipoMidia === "document" ? midiaNome : "",
      execucaoId,
      noId: no.id,
    });

    if (
      await interromperNoPorFalhaEnvioAutomacao({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        resultado: envioMidia,
        tipoEnvio: tipoMidia,
        mensagemTexto,
      })
    ) {
      return;
    }

    const delayPosMidiaMs = delayAposMidia(tipoMidia);

    if (delayPosMidiaMs > LIMITE_DELAY_POS_MIDIA_DIRETO_MS) {
      await agendarFilaProcessamentoAuto({
        tipoJob: "pos_midia",
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        no,
        numeroDestino,
        delayMs: delayPosMidiaMs,
        payloadExtra: {
          tipo_midia: tipoMidia,
          midia_url: midiaUrl,
          legenda,
        },
      });

      return;
    }

    await aguardar(delayPosMidiaMs);

    const execucaoInterrompidaDepoisDaMidia =
      await interromperExecucaoSeInativa({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        etapa: "depois_do_delay_pos_midia",
      });

    if (execucaoInterrompidaDepoisDaMidia) {
      return;
    }

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "no_executado",
      descricao:
        no.tipo_no === "enviar_imagem"
          ? "Imagem enviada pela automação."
          : no.tipo_no === "enviar_video"
          ? "Vídeo enviado pela automação."
          : no.tipo_no === "enviar_audio"
          ? "Áudio enviado pela automação."
          : "Arquivo enviado pela automação.",
      entrada: no.configuracao_json,
      saida: {
        midia_url: midiaUrl,
        legenda,
        tipo_midia: tipoMidia,
      },
    });

    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  if (no.tipo_no === "encerrar") {
    const config = no.configuracao_json || {};
    const mensagem = String(config.mensagem || "").trim();
    const resultadoFluxo = normalizarResultadoFluxoRastreamento(
      config.resultado_fluxo
    );
    const tipoValorConversao =
      resultadoFluxo === "positivo"
        ? String(config.valor_conversao_tipo || "sem_valor").trim()
        : "sem_valor";
    const valorConversao =
      resultadoFluxo === "positivo"
        ? await resolverValorConversaoEncerramento({
            empresaId,
            execucaoId,
            config,
          })
        : null;

    if (mensagem) {
      const envio = await enviarMensagemAutomacao({
        empresaId,
        conversaId,
        numeroDestino,
        conteudo: mensagem,
        execucaoId,
        noId: no.id,
      });

      if (
        await interromperNoPorFalhaEnvioAutomacao({
          empresaId,
          conversaId,
          execucaoId,
          fluxoId,
          no,
          numeroDestino,
          resultado: envio,
          tipoEnvio: "encerrar",
          mensagemTexto,
        })
      ) {
        return;
      }
    }

    const dataEncerramento = new Date().toISOString();

    const { data: execucaoAtual } = await supabaseAdmin
      .from("automacao_execucoes")
      .select("conversa_protocolo_id")
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "finalizado",
        finished_at: dataEncerramento,
        updated_at: dataEncerramento,
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await supabaseAdmin
      .from("conversas")
      .update({
        status: "encerrado_aut",
        bot_ativo: false,
        aguardando_atendente: false,
        closed_at: dataEncerramento,
        updated_at: dataEncerramento,
      })
      .eq("id", conversaId)
      .eq("empresa_id", empresaId)
      .eq("status", "bot");

    if (execucaoAtual?.conversa_protocolo_id) {
      const { error: protocoloEncerramentoError } = await supabaseAdmin
        .from("conversa_protocolos")
        .update({
          ativo: false,
          closed_at: dataEncerramento,
          updated_at: dataEncerramento,
        })
        .eq("id", execucaoAtual.conversa_protocolo_id)
        .eq("empresa_id", empresaId)
        .eq("conversa_id", conversaId)
        .eq("ativo", true);

      if (protocoloEncerramentoError) {
        console.error(
          "[AUTOMATION_ENGINE] Erro ao encerrar protocolo do bloco encerrar:",
          protocoloEncerramentoError
        );
      }
    }

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "execucao_finalizada",
      descricao: mensagem
        ? "Execução finalizada pelo nó encerrar com mensagem de encerramento."
        : "Execução finalizada pelo nó encerrar sem mensagem de encerramento.",
      entrada: config,
      saida: {
        mensagem_enviada: !!mensagem,
        mensagem,
        resultado_fluxo: resultadoFluxo,
        valor_conversao_tipo: tipoValorConversao,
        valor_conversao: valorConversao,
      },
    });

    await registrarEventoRastreamentoFluxo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipo: "fluxo_finalizado",
      resultado: resultadoFluxo,
      valor: valorConversao,
      metadata: {
        tipo_encerramento: "bloco_encerrar",
        valor_conversao_tipo: tipoValorConversao,
        valor_conversao_variavel:
          tipoValorConversao === "variavel"
            ? normalizarNomeVariavelFluxo(config.valor_conversao_variavel)
            : null,
      },
    });

    return;
  }

  if (no.tipo_no === "transferir_setor") {
    const configTransferencia = no.configuracao_json || {};
    const mensagem = String(configTransferencia.mensagem || "").trim();
    const destinoTipo =
      String(configTransferencia.destino_tipo || "") === "agente_ia"
        ? "agente_ia"
        : "humano";
    const protocoloAtivo = await buscarOuCriarProtocoloAutomacao({
      empresaId,
      conversaId,
    });

    if (mensagem) {
      const envio = await enviarMensagemAutomacao({
        empresaId,
        conversaId,
        numeroDestino,
        conteudo: mensagem,
        execucaoId,
        noId: no.id,
      });

      if (
        await interromperNoPorFalhaEnvioAutomacao({
          empresaId,
          conversaId,
          execucaoId,
          fluxoId,
          no,
          numeroDestino,
          resultado: envio,
          tipoEnvio: "transferir_setor",
          mensagemTexto,
        })
      ) {
        return;
      }
    }

    const agora = new Date().toISOString();

    if (destinoTipo === "agente_ia") {
      const agenteId = String(configTransferencia.agente_ia_id || "").trim();
      if (!agenteId) {
        throw new Error("O bloco Transferir não possui um Agente de IA configurado.");
      }

      const [{ data: agente, error: agenteError }, { data: conversa, error: conversaError }] =
        await Promise.all([
          supabaseAdmin
            .from("agentes_ia")
            .select("id,nome,status,atende_whatsapp,integracoes_whatsapp_ids,debounce_ms")
            .eq("empresa_id", empresaId)
            .eq("id", agenteId)
            .maybeSingle(),
          supabaseAdmin
            .from("conversas")
            .select("id,contato_id,integracao_whatsapp_id,status,responsavel_id,aguardando_atendente")
            .eq("empresa_id", empresaId)
            .eq("id", conversaId)
            .maybeSingle(),
        ]);

      if (agenteError) throw new Error(agenteError.message);
      if (conversaError) throw new Error(conversaError.message);
      if (!agente || agente.status !== "ativo" || agente.atende_whatsapp === false) {
        throw new Error("O Agente de IA selecionado está inativo ou não atende WhatsApp.");
      }
      if (!conversa) {
        throw new Error("A conversa não foi encontrada para transferir ao Agente de IA.");
      }
      if (conversa.responsavel_id || conversa.aguardando_atendente === true) {
        throw new Error("A conversa já está sob responsabilidade de atendimento humano.");
      }

      const integracoesAgente = Array.isArray(agente.integracoes_whatsapp_ids)
        ? agente.integracoes_whatsapp_ids.map(String).filter(Boolean)
        : [];
      if (
        integracoesAgente.length > 0 &&
        (!conversa.integracao_whatsapp_id ||
          !integracoesAgente.includes(String(conversa.integracao_whatsapp_id)))
      ) {
        throw new Error(
          `O Agente de IA "${agente.nome}" não está habilitado para a integração WhatsApp desta conversa.`
        );
      }

      await supabaseAdmin
        .from("automacao_execucoes")
        .update({
          status: "finalizado",
          finished_at: agora,
          updated_at: agora,
        })
        .eq("id", execucaoId)
        .eq("empresa_id", empresaId);

      const { error: conversaUpdateError } = await supabaseAdmin
        .from("conversas")
        .update({
          setor_id: null,
          escopo_fila: "geral",
          status: "bot",
          responsavel_id: null,
          bot_ativo: true,
          aguardando_atendente: false,
          origem_atendimento: "bot",
          agente_ia_id: agente.id,
          agente_ia_protocolo_id: protocoloAtivo.id,
          agente_ia_fallback_ativo: false,
          closed_at: null,
          updated_at: agora,
        })
        .eq("id", conversaId)
        .eq("empresa_id", empresaId);

      if (conversaUpdateError) {
        throw new Error(conversaUpdateError.message);
      }

      // A mensagem que escolheu a opção do Fluxo também precisa ser entregue ao
      // agente recém-selecionado. Sem isso, a conversa muda de responsável mas
      // o agente só responde se o cliente enviar uma segunda mensagem.
      const { data: mensagemEntrada, error: mensagemEntradaError } = await supabaseAdmin
        .from("mensagens")
        .select("id,conteudo,tipo_mensagem")
        .eq("empresa_id", empresaId)
        .eq("conversa_id", conversaId)
        .eq("remetente_tipo", "contato")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (mensagemEntradaError) {
        throw new Error(mensagemEntradaError.message);
      }

      if (mensagemEntrada?.id && String(mensagemEntrada.conteudo || "").trim()) {
        const { despacharMensagemParaAgente } = await import("@/lib/agentes-ia/dispatch");
        await despacharMensagemParaAgente({
          input: {
            empresaId,
            conversaId,
            contatoId: String(conversa.contato_id || ""),
            mensagemTexto: String(mensagemEntrada.conteudo || ""),
            mensagemTipo:
              ["texto", "imagem", "documento", "audio", "video"].includes(
                String(mensagemEntrada.tipo_mensagem || "")
              )
                ? (String(mensagemEntrada.tipo_mensagem) as
                    | "texto"
                    | "imagem"
                    | "documento"
                    | "audio"
                    | "video")
                : "texto",
            mensagemId: String(mensagemEntrada.id),
            numeroDestino,
            integracaoWhatsappId: conversa.integracao_whatsapp_id || null,
          },
          agente,
          contatoId: conversa.contato_id || null,
        });
      }

      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "execucao_transferida_agente_ia",
        descricao: "Execução finalizada com transferência de responsabilidade para Agente de IA.",
        entrada: configTransferencia,
        saida: {
          mensagem_enviada: !!mensagem,
          mensagem,
          agente_ia_id: agente.id,
          agente_ia_nome: agente.nome,
          conversa_protocolo_id: protocoloAtivo.id,
        },
      });

      await registrarEventoRastreamentoFluxo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipo: "fluxo_transferido_atendimento",
        metadata: {
          tipo_encerramento: "transferencia_agente_ia",
          agente_ia_id: agente.id,
          agente_ia_nome: agente.nome,
          conversa_protocolo_id: protocoloAtivo.id,
        },
      });

      return;
    }

    // CRM_QUEUE_SCOPE_ENGINE_V1
    const escopoFilaTransferencia =
      String(configTransferencia.escopo_fila || "").trim() === "geral"
        ? "geral"
        : "setor";
    const setorDestino =
      escopoFilaTransferencia === "geral"
        ? null
        : String(configTransferencia.setor_id || "").trim() || null;
    const atribuicao = await resolverAtribuicaoTransferencia({
      empresaId,
      setorId: setorDestino,
      escopoFila: escopoFilaTransferencia,
      estrategia: configTransferencia.estrategia_transferencia,
      atendenteId: configTransferencia.atendente_id,
      incluirAdministradores:
        configTransferencia.incluir_administradores_distribuicao,
    });

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "finalizado",
        finished_at: agora,
        updated_at: agora,
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId);

    await supabaseAdmin
      .from("conversas")
      .update({
        setor_id: atribuicao.setorId,
        escopo_fila: atribuicao.escopoFila,
        status: atribuicao.responsavelId ? "em_atendimento" : "fila",
        responsavel_id: atribuicao.responsavelId,
        bot_ativo: false,
        aguardando_atendente: !atribuicao.responsavelId,
        agente_ia_id: null,
        agente_ia_protocolo_id: null,
        agente_ia_fallback_ativo: false,
        updated_at: agora,
      })
      .eq("id", conversaId)
      .eq("empresa_id", empresaId);

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "execucao_transferida_atendimento",
      descricao: atribuicao.responsavelId
        ? "Execução finalizada com transferência direta para atendente."
        : "Execução finalizada com transferência para a fila do setor.",
      entrada: configTransferencia,
      saida: {
        mensagem_enviada: !!mensagem,
        mensagem,
        setor_id: setorDestino,
        responsavel_id: atribuicao.responsavelId,
        atendente_nome: atribuicao.atendenteNome,
        estrategia_solicitada: atribuicao.estrategiaSolicitada,
        estrategia_aplicada: atribuicao.estrategiaAplicada,
        fallback_motivo: atribuicao.fallbackMotivo,
        conversa_protocolo_id: protocoloAtivo.id,
      },
    });

    await registrarEventoRastreamentoFluxo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipo: "fluxo_transferido_atendimento",
      metadata: {
        tipo_encerramento: "transferencia_atendimento",
        setor_id: setorDestino,
        responsavel_id: atribuicao.responsavelId,
        estrategia_solicitada: atribuicao.estrategiaSolicitada,
        estrategia_aplicada: atribuicao.estrategiaAplicada,
        fallback_motivo: atribuicao.fallbackMotivo,
        conversa_protocolo_id: protocoloAtivo.id,
      },
    });

    return;
  }

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    tipoEvento: "tipo_no_nao_implementado",
    descricao: `Tipo de nó ainda não implementado: ${no.tipo_no}`,
    entrada: no.configuracao_json,
    saida: {},
  });
}

async function registrarNotificacaoChegadaNoBloco(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: AutomacaoNo;
  numeroDestino: string;
}) {
  const { empresaId, conversaId, execucaoId, fluxoId, no, numeroDestino } = params;

  const config = no.configuracao_json || {};

  if (config.notificar_ao_chegar !== true) {
    return;
  }

  const titulo =
    String(config.notificacao_titulo || "").trim() ||
    `Automação chegou no bloco: ${no.titulo}`;

  const mensagem =
    String(config.notificacao_mensagem || "").trim() ||
    `Um contato chegou no bloco "${no.titulo}".`;

  const { data: execucao } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("contato_id, conversa_protocolo_id")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  const { data: fluxo } = await supabaseAdmin
    .from("automacao_fluxos")
    .select("nome")
    .eq("id", fluxoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  const { data: contato } = execucao?.contato_id
    ? await supabaseAdmin
        .from("contatos")
        .select("nome, telefone")
        .eq("id", execucao.contato_id)
        .eq("empresa_id", empresaId)
        .maybeSingle()
    : { data: null };

  const { error: criarNotificacaoError } = await supabaseAdmin
    .from("notificacoes")
    .insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      contato_id: execucao?.contato_id || null,
      automacao_execucao_id: execucaoId,
      automacao_fluxo_id: fluxoId,
      automacao_no_id: no.id,
      tipo: "automacao",
      titulo,
      mensagem,
      lida: false,
      metadata_json: {
        tipo_no: no.tipo_no,
        titulo_no: no.titulo,
        notificar_email: config.notificar_email === true,
        conversa_protocolo_id: execucao?.conversa_protocolo_id || null,
      },
    });

  if (criarNotificacaoError) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao criar notificação:",
      criarNotificacaoError
    );
    return;
  }

  if (config.notificar_email === true) {
  await sendAutomationNotificationEmail({
    empresaId,
    conversaId,
    titulo,
    mensagem,
    fluxoNome: fluxo?.nome || null,
    blocoTitulo: no.titulo || null,
    blocoTipo: no.tipo_no || null,
    contatoNome: contato?.nome || null,
    contatoTelefone: contato?.telefone || numeroDestino || null,
  });
}

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    tipoEvento: "notificacao_bloco_criada",
    descricao: "Notificação criada ao chegar no bloco.",
    entrada: {
      notificar_ao_chegar: config.notificar_ao_chegar,
      notificacao_titulo: config.notificacao_titulo,
      notificacao_mensagem: config.notificacao_mensagem,
      notificar_email: config.notificar_email,
    },
    saida: {
      titulo,
      mensagem,
    },
  });
}

async function substituirVariaveisMensagem(params: {
  empresaId: string;
  execucaoId?: string | null;
  texto: string;
}) {
  const { empresaId, execucaoId, texto } = params;

  if (!texto || !execucaoId) {
    return texto;
  }

  const regex = /{{\s*([^}]+)\s*}}/g;
  const matches = [...texto.matchAll(regex)];

  if (matches.length === 0) {
    return texto;
  }

  const chaves = Array.from(
    new Set(
      matches.map((match) =>
        String(match[1] || "")
          .trim()
          .toLowerCase()
      )
    )
  );

  const [
    variaveisExecucaoResult,
    variaveisFixasContato,
    variaveisGlobais,
    variaveisFixasEmpresa,
  ] = await Promise.all([
      supabaseAdmin
        .from("automacao_variaveis")
        .select("chave, valor")
        .eq("empresa_id", empresaId)
        .eq("execucao_id", execucaoId)
        .in("chave", chaves),

      carregarVariaveisFixasContatoExecucao({
        empresaId,
        execucaoId,
        chaves,
      }),

      carregarVariaveisGlobaisEmpresa({
        empresaId,
        chaves,
      }),

      carregarVariaveisFixasEmpresa({
        empresaId,
        chaves,
      }),
    ]);

  const { data: variaveisExecucao, error } = variaveisExecucaoResult;

  if (error) {
    console.error("[AUTOMATION_ENGINE] Erro ao buscar variáveis:", error);
  }

  const mapaVariaveis = new Map<string, string>();

  /*
    Ordem de prioridade:
    1. Variáveis globais cadastradas pela empresa
    2. Variáveis fixas do contato/sistema
    3. Variáveis capturadas na execução do fluxo

    A última que entrar no mapa vence.
    Assim, se o fluxo capturar uma variável com mesmo nome, ela pode sobrescrever.
  */

  for (const [chave, valor] of variaveisGlobais) {
    mapaVariaveis.set(chave, valor);
  }

  for (const [chave, valor] of variaveisFixasContato) {
    mapaVariaveis.set(chave, valor);
  }

  for (const [chave, valor] of variaveisFixasEmpresa) {
    mapaVariaveis.set(chave, valor);
  }

  for (const variavel of (error ? [] : variaveisExecucao || [])) {
    mapaVariaveis.set(
      String(variavel.chave || "").trim().toLowerCase(),
      String(variavel.valor || "")
    );
  }

  return texto.replace(regex, (_, chaveOriginal) => {
    const chave = String(chaveOriginal || "").trim().toLowerCase();

    return mapaVariaveis.has(chave)
      ? mapaVariaveis.get(chave) ?? ""
      : `{{${chave}}}`;
  });
}

async function registrarCapturaRespostaAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucao: any;
  no: any;
  mensagemTexto: string;
  numeroDestino: string;
}) {
  const { empresaId, conversaId, execucao, no, mensagemTexto, numeroDestino } =
    params;

  const config = no.configuracao_json || {};
  const tipoCaptura = String(config.tipo_captura || "texto");
  const chave = normalizarNomeVariavelFluxo(config.variavel || "resposta") || "resposta";
  const maxTentativas = Math.max(1, Number(config.max_tentativas_invalidas || 3));
  const mensagemErro =
    String(config.mensagem_erro || "").trim() ||
    "Não consegui identificar essa informação. Por favor, envie novamente.";

  const validacao = validarCaptura(tipoCaptura, mensagemTexto);

  const metadataAtual = execucao.metadata_json || {};
  const tentativas = metadataAtual.tentativas_captura || {};
  const tentativasDoNo = Number(tentativas[no.id] || 0);

  if (!validacao.valido) {
    const novasTentativas = tentativasDoNo + 1;

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "aguardando",
        metadata_json: {
          ...metadataAtual,
          tentativas_captura: {
            ...tentativas,
            [no.id]: novasTentativas,
          },
        },
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucao.id)
      .eq("empresa_id", empresaId);

    if (novasTentativas >= maxTentativas) {
      await registrarLog({
        empresaId,
        execucaoId: execucao.id,
        fluxoId: execucao.fluxo_id,
        noId: no.id,
        tipoEvento: "captura_tentativas_excedidas",
        descricao: "Cliente excedeu o limite de tentativas da captura.",
        entrada: {
          tipo_captura: tipoCaptura,
          mensagemTexto,
          tentativas: novasTentativas,
        },
        saida: {},
      });

      return {
        ok: true,
        valido: false,
        excedeuTentativas: true,
      };
    }

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemErro,
      execucaoId: execucao.id,
      noId: no.id,
    });

    return {
      ok: true,
      valido: false,
      excedeuTentativas: false,
    };
  }

  const { error: variavelError } = await supabaseAdmin
    .from("automacao_variaveis")
    .upsert(
      {
        empresa_id: empresaId,
        execucao_id: execucao.id,
        contato_id: execucao.contato_id,
        chave,
        valor: validacao.valorLimpo,
        metadata_json: {
          tipo_captura: tipoCaptura,
          valor_original: mensagemTexto,
          valor_formatado: validacao.valorFormatado,
          valor_normalizado: validacao.valorNormalizado,
          precisao_data: validacao.precisaoData,
          formato_data: validacao.formatoData,
        },
        updated_at: new Date().toISOString(),
      },
      {
        onConflict: "empresa_id,execucao_id,chave",
      }
    );

  if (variavelError) {
    console.error("[AUTOMATION_ENGINE] Erro ao salvar variável:", variavelError);

    return {
      ok: false,
      valido: false,
      excedeuTentativas: false,
      error: "Erro ao salvar variável da automação.",
    };
  }

  // A variável é a informação essencial para esta execução. A cópia
  // permanente no contato é deliberadamente secundária: uma indisponibilidade
  // dessa tabela jamais pode interromper o atendimento automático.
  await persistirInformacaoCapturaContato({
    empresaId,
    execucao,
    no,
    tipoCaptura,
    chave,
    validacao,
  });

  await supabaseAdmin
    .from("automacao_execucoes")
    .update({
      metadata_json: {
        ...metadataAtual,
        tentativas_captura: {
          ...tentativas,
          [no.id]: 0,
        },
        variaveis: {
          ...(metadataAtual.variaveis || {}),
          [chave]: validacao.valorLimpo,
        },
      },
      updated_at: new Date().toISOString(),
    })
    .eq("id", execucao.id)
    .eq("empresa_id", empresaId);

  await registrarLog({
    empresaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    tipoEvento: "captura_registrada",
    descricao: `Resposta capturada na variável ${chave}.`,
    entrada: {
      tipo_captura: tipoCaptura,
      mensagemTexto,
    },
    saida: {
      chave,
      valor: validacao.valorLimpo,
      valor_formatado: validacao.valorFormatado,
      valor_normalizado: validacao.valorNormalizado,
      precisao_data: validacao.precisaoData,
      formato_data: validacao.formatoData,
    },
  });

  return {
    ok: true,
    valido: true,
    excedeuTentativas: false,
  };
}

const TIPOS_CAPTURA_CONTATO = new Set([
  "nome",
  "email",
  "telefone",
  "cpf",
  "cnpj",
  "cpf_cnpj",
  "data",
  "cep",
  "numero",
  "moeda",
  "texto",
]);

async function persistirInformacaoCapturaContato(params: {
  empresaId: string;
  execucao: {
    id: string;
    contato_id?: string | null;
    fluxo_id?: string | null;
  };
  no: { id: string };
  tipoCaptura: string;
  chave: string;
  validacao: ReturnType<typeof validarCaptura>;
}) {
  const { empresaId, execucao, no, chave, validacao } = params;
  const tipo = String(params.tipoCaptura || "texto").trim().toLowerCase();
  const tipoCaptura = TIPOS_CAPTURA_CONTATO.has(tipo) ? tipo : "texto";
  const contatoId = String(execucao?.contato_id || "").trim();

  if (!contatoId || !validacao.valido || !validacao.valorNormalizado) return;

  try {
    const { data: contato, error: contatoError } = await supabaseAdmin
      .from("contatos")
      .select("id, nome, email, telefone")
      .eq("id", contatoId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    if (contatoError) throw contatoError;
    if (!contato) return;

    const valorPrincipalNormalizado =
      tipoCaptura === "nome"
        ? validarCaptura("nome", String(contato.nome || "")).valorNormalizado
        : tipoCaptura === "email"
          ? validarCaptura("email", String(contato.email || "")).valorNormalizado
          : tipoCaptura === "telefone"
            ? validarCaptura("telefone", String(contato.telefone || "")).valorNormalizado
            : "";

    if (
      valorPrincipalNormalizado &&
      valorPrincipalNormalizado === validacao.valorNormalizado
    ) {
      return;
    }

    const { data: existente, error: existenteError } = await supabaseAdmin
      .from("contato_informacoes_captura")
      .select("id")
      .eq("empresa_id", empresaId)
      .eq("contato_id", contatoId)
      .eq("tipo", tipoCaptura)
      .eq("valor_normalizado", validacao.valorNormalizado)
      .eq("ativo", true)
      .maybeSingle();

    if (existenteError) throw existenteError;
    if (existente) return;

    // A tabela mantém a maior sequência já usada, inclusive para itens
    // excluídos. Recalculamos em uma tentativa curta para cobrir duas
    // respostas simultâneas do mesmo contato/tipo.
    for (let tentativa = 0; tentativa < 2; tentativa += 1) {
      const { data: ultima, error: ultimaError } = await supabaseAdmin
        .from("contato_informacoes_captura")
        .select("sequencia")
        .eq("empresa_id", empresaId)
        .eq("contato_id", contatoId)
        .eq("tipo", tipoCaptura)
        .order("sequencia", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (ultimaError) throw ultimaError;

      const sequencia = Number(ultima?.sequencia ?? -1) + 1;
      const { error: insertError } = await supabaseAdmin
        .from("contato_informacoes_captura")
        .insert({
          empresa_id: empresaId,
          contato_id: contatoId,
          tipo: tipoCaptura,
          nome_campo: "pendente",
          sequencia,
          valor: validacao.valorLimpo,
          valor_normalizado: validacao.valorNormalizado,
          precisao_data: validacao.precisaoData,
          fluxo_id: execucao.fluxo_id,
          no_id: no.id,
          execucao_id: execucao.id,
          variavel_origem: chave,
          metadata_json: {
            valor_original: validacao.valorFormatado,
            formato_data: validacao.formatoData,
            origem: "automacao",
          },
        });

      if (!insertError) return;

      if (insertError.code !== "23505" || tentativa === 1) {
        throw insertError;
      }

      const { data: duplicada } = await supabaseAdmin
        .from("contato_informacoes_captura")
        .select("id")
        .eq("empresa_id", empresaId)
        .eq("contato_id", contatoId)
        .eq("tipo", tipoCaptura)
        .eq("valor_normalizado", validacao.valorNormalizado)
        .eq("ativo", true)
        .maybeSingle();

      if (duplicada) return;
    }
  } catch (error) {
    console.error("[AUTOMATION_ENGINE] Erro ao persistir captura no contato:", error);

    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "captura_contato_falhou",
      descricao: "A captura foi mantida na execução, mas não foi salva no contato.",
      entrada: { tipo_captura: tipoCaptura, chave, valor: validacao.valorLimpo },
      saida: {},
    }).catch((logError) =>
      console.error("[AUTOMATION_ENGINE] Erro ao registrar falha de captura:", logError)
    );
  }
}

function extrairIndiceOpcaoAgenda(mensagemTexto: string) {
  const texto = String(mensagemTexto || "").trim();
  const match = texto.match(/\d+/);

  if (!match) return null;

  const indice = Number(match[0]);

  return Number.isFinite(indice) && indice > 0 ? indice : null;
}

function substituirVariaveisAgenda(
  texto: string,
  valores: Record<string, string>
) {
  return String(texto || "").replace(/\{\{\s*([^}]+)\s*\}\}/g, (match, chaveRaw) => {
    const chave = String(chaveRaw || "").trim().toLowerCase();

    return valores[chave] ?? match;
  });
}

function formatarDataAgenda(data: string, timezone = "America/Sao_Paulo") {
  const [ano, mes, dia] = String(data || "").split("-").map(Number);

  if (!ano || !mes || !dia) return data;

  const dataUtcMeioDia = new Date(Date.UTC(ano, mes - 1, dia, 12, 0, 0));
  const diaSemana = new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
    weekday: "long",
  })
    .format(dataUtcMeioDia)
    .replace("-feira", "");

  const dataCurta = `${String(dia).padStart(2, "0")}/${String(mes).padStart(2, "0")}`;

  return `${diaSemana}, ${dataCurta}`;
}

function formatarMinutosAgenda(minutos: number | null | undefined) {
  if (minutos == null || !Number.isFinite(Number(minutos))) return "";

  const hora = Math.floor(Number(minutos) / 60);
  const minuto = Number(minutos) % 60;

  return `${String(hora).padStart(2, "0")}:${String(minuto).padStart(2, "0")}`;
}

function descreverPreferenciaAgenda(
  preferencia: PreferenciaHorarioAgenda | null | undefined
) {
  if (!preferencia) return "";

  if (preferencia.tipo === "periodo" && preferencia.periodo) {
    return `no periodo da ${preferencia.periodo}`;
  }

  if (preferencia.tipo === "a_partir_de") {
    return `a partir das ${formatarMinutosAgenda(preferencia.hora_minutos)}`;
  }

  if (preferencia.tipo === "antes_de") {
    return `antes das ${formatarMinutosAgenda(preferencia.hora_minutos)}`;
  }

  if (preferencia.tipo === "por_volta") {
    return `por volta das ${formatarMinutosAgenda(preferencia.hora_minutos)}`;
  }

  if (preferencia.tipo === "exato") {
    return `para as ${formatarMinutosAgenda(preferencia.hora_minutos)}`;
  }

  return "";
}

function ordenarSlotsAlternativosAgenda(
  slots: any[],
  preferencia: PreferenciaHorarioAgenda | null | undefined,
  timezone: string
) {
  if (preferencia?.hora_minutos == null) return slots;

  return filtrarSlotsPorPreferencia(
    slots,
    {
      tipo: "por_volta",
      hora_minutos: preferencia.hora_minutos,
    },
    timezone
  );
}

function normalizarSlotsAgenda(slots: any[]) {
  return slots.map((slot, index) => ({
    ...slot,
    indice: index + 1,
  }));
}

async function obterContatoAutomacao(empresaId: string, execucao: any) {
  if (!execucao?.contato_id) return null;

  const { data } = await supabaseAdmin
    .from("contatos")
    .select("id, nome, telefone, email, campo_contato, interesse")
    .eq("id", execucao.contato_id)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  return data || null;
}

function resolverEmailAgendamentoAutomacao(params: {
  contato: { email?: string | null } | null;
  metadata: Record<string, unknown> | null | undefined;
  config: Record<string, unknown>;
}) {
  const origem =
    params.config.email_agendamento_origem === "variavel"
      ? "variavel"
      : "contato";

  if (origem === "variavel") {
    const variavelEmail = normalizarNomeVariavelFluxo(
      String(params.config.email_agendamento_variavel || "email")
    ).toLowerCase();

    return {
      email: normalizarEmailFluxo(
        lerVariavelExecucao(params.metadata || {}, variavelEmail)
      ),
      origem,
      variavel: variavelEmail,
    };
  }

  return {
    email: normalizarEmailFluxo(params.contato?.email),
    origem,
    variavel: null,
  };
}

async function obterAgendaAutomacao(empresaId: string, agendaId: string) {
  if (!agendaId) return null;

  const { data } = await supabaseAdmin
    .from("calendarios")
    .select("id, nome, timezone, responsavel_id")
    .eq("id", agendaId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  return data || null;
}

async function obterNomeFluxoAutomacao(empresaId: string, fluxoId: string) {
  const { data, error } = await supabaseAdmin
    .from("automacao_fluxos")
    .select("nome")
    .eq("empresa_id", empresaId)
    .eq("id", fluxoId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return String(data?.nome || "").trim();
}

async function resolverResponsavelAgendamentoAutomacao(
  empresaId: string,
  valor: unknown,
) {
  const responsavelId = String(valor || "").trim();
  if (!responsavelId) return null;

  const { data, error } = await supabaseAdmin
    .from("usuarios")
    .select("id")
    .eq("empresa_id", empresaId)
    .eq("id", responsavelId)
    .eq("status", "ativo")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data?.id ? String(data.id) : null;
}

function emailLembreteValido(valor: string | null | undefined) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(
    String(valor || "").trim()
  );
}

async function cancelarLembretesAgendamentoPendentes(params: {
  empresaId: string;
  agendamentoId: string;
}) {
  const { empresaId, agendamentoId } = params;

  if (!agendamentoId) return;

  const { error } = await supabaseAdmin
    .from("automacao_agendamentos")
    .update({
      status: "cancelado",
    })
    .eq("empresa_id", empresaId)
    .eq("status", "pendente")
    .in("tipo_agendamento", [
      "disparo_template",
      "email_lembrete_agendamento",
    ])
    .contains("payload_json", {
      origem: "lembrete_agendamento",
      agenda_agendamento_id: agendamentoId,
    });

  if (error) {
    console.error(
      "[AUTOMATION_ENGINE] Erro ao cancelar lembretes do agendamento:",
      error
    );
  }
}

async function agendarLembretesAgendamento(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  noId: string;
  noTitulo?: string | null;
  numeroDestino: string;
  agendamento: any;
  agenda: any | null;
  contato: any | null;
  valores: Record<string, string>;
  config: Record<string, any>;
  emailCliente?: string | null;
}) {
  const {
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noId,
    noTitulo,
    numeroDestino,
    agendamento,
    agenda,
    contato,
    valores,
    config,
    emailCliente,
  } = params;

  const configLembrete = normalizarConfigLembreteAgendamento(config);

  if (!configLembrete.ativo) return;

  if (!configLembrete.enviar_whatsapp && !configLembrete.enviar_email) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId,
      tipoEvento: "agenda_lembrete_sem_canal",
      descricao: "Lembrete de agendamento ativo, mas sem canal selecionado.",
      entrada: configLembrete,
      saida: {},
    });

    return;
  }

  const inicioMs = new Date(String(agendamento.inicio_at || "")).getTime();

  if (!Number.isFinite(inicioMs)) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId,
      tipoEvento: "agenda_lembrete_data_invalida",
      descricao: "Nao foi possivel calcular o horario do lembrete.",
      entrada: configLembrete,
      saida: {
        inicio_at: agendamento.inicio_at || null,
      },
    });

    return;
  }

  const executarEmDate = new Date(inicioMs - configLembrete.segundos * 1000);

  if (executarEmDate.getTime() <= Date.now()) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId,
      tipoEvento: "agenda_lembrete_ignorado_passado",
      descricao:
        "Lembrete de agendamento ignorado porque o horario calculado ja passou.",
      entrada: configLembrete,
      saida: {
        executar_em: executarEmDate.toISOString(),
        inicio_at: agendamento.inicio_at || null,
      },
    });

    return;
  }

  await cancelarLembretesAgendamentoPendentes({
    empresaId,
    agendamentoId: agendamento.id,
  });

  const executarEm = executarEmDate.toISOString();
  const contatoId = agendamento.contato_id || contato?.id || null;
  const contatoNome =
    contato?.nome || agendamento.nome_cliente || "Contato";
  const emailDestino = String(emailCliente || agendamento.email_cliente || "")
    .trim()
    .toLowerCase();
  const registrosWhatsapp: any[] = [];
  const registrosEmail: any[] = [];

  const payloadBase = {
    conversa_id: conversaId,
    contato_id: contatoId,
    conversa_protocolo_id: agendamento.conversa_protocolo_id || null,
    numero_destino: numeroDestino || agendamento.telefone_cliente || null,
    origem: "lembrete_agendamento",
    agenda_agendamento_id: agendamento.id,
    agenda_id: agendamento.agenda_id || agenda?.id || null,
    agenda_nome: agenda?.nome || null,
    agenda_inicio_at: agendamento.inicio_at || null,
    agenda_fim_at: agendamento.fim_at || null,
    agenda_data: valores.agenda_data || null,
    agenda_hora: valores.agenda_hora || null,
    contato_nome: contatoNome,
    automacao_no_titulo: noTitulo || "Lembrete do agendamento",
    lembrete_antecedencia_quantidade: configLembrete.quantidade,
    lembrete_antecedencia_unidade: configLembrete.unidade,
    segundos_para_agendar: configLembrete.segundos,
  };

  if (configLembrete.enviar_whatsapp) {
    if (!configLembrete.template_id) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId,
        tipoEvento: "agenda_lembrete_template_nao_configurado",
        descricao:
          "Lembrete WhatsApp ativo, mas sem template configurado.",
        entrada: configLembrete,
        saida: {},
      });
    } else {
      const [{ data: conversa }, { data: template }] = await Promise.all([
        supabaseAdmin
          .from("conversas")
          .select("id, contato_id, integracao_whatsapp_id")
          .eq("id", conversaId)
          .eq("empresa_id", empresaId)
          .maybeSingle(),
        supabaseAdmin
          .from("whatsapp_templates")
          .select(
            "id, nome, idioma, status, integracao_whatsapp_id, payload"
          )
          .eq("id", configLembrete.template_id)
          .eq("empresa_id", empresaId)
          .maybeSingle(),
      ]);

      if (!template) {
        await registrarLog({
          empresaId,
          execucaoId,
          fluxoId,
          noId,
          tipoEvento: "agenda_lembrete_template_nao_encontrado",
          descricao: "Template do lembrete de agendamento nao encontrado.",
          entrada: configLembrete,
          saida: {
            template_id: configLembrete.template_id,
          },
        });
      } else if (String(template.status || "").toUpperCase() !== "APPROVED") {
        await registrarLog({
          empresaId,
          execucaoId,
          fluxoId,
          noId,
          tipoEvento: "agenda_lembrete_template_nao_aprovado",
          descricao:
            "Template do lembrete de agendamento nao esta aprovado.",
          entrada: configLembrete,
          saida: {
            template_id: template.id,
            template_nome: template.nome,
            status: template.status,
          },
        });
      } else {
        const integracaoWhatsappId =
          conversa?.integracao_whatsapp_id ||
          template.integracao_whatsapp_id ||
          null;

        if (
          integracaoWhatsappId &&
          template.integracao_whatsapp_id &&
          template.integracao_whatsapp_id !== integracaoWhatsappId
        ) {
          await registrarLog({
            empresaId,
            execucaoId,
            fluxoId,
            noId,
            tipoEvento: "agenda_lembrete_template_integracao_incompativel",
            descricao:
              "Template do lembrete pertence a outra integração WhatsApp.",
            entrada: configLembrete,
            saida: {
              template_id: template.id,
              template_integracao_whatsapp_id: template.integracao_whatsapp_id,
              conversa_integracao_whatsapp_id: integracaoWhatsappId,
            },
          });
        } else {
        registrosWhatsapp.push({
          empresa_id: empresaId,
          execucao_id: execucaoId,
          fluxo_id: fluxoId,
          no_id: noId,
          tipo_agendamento: "disparo_template",
          executar_em: executarEm,
          status: "pendente",
          payload_json: {
            ...payloadBase,
            contato_id: contatoId || conversa?.contato_id || null,
            template_id: template.id,
            template_nome: template.nome,
            template_idioma: template.idioma,
            template_payload: template.payload || null,
            integracao_whatsapp_id: integracaoWhatsappId,
            variaveis: configLembrete.variaveis,
            tempo_quantidade: configLembrete.quantidade,
            tempo_unidade: configLembrete.unidade,
          },
        });
        }
      }
    }
  }

  if (configLembrete.enviar_email && emailLembreteValido(emailDestino)) {
    registrosEmail.push({
      empresa_id: empresaId,
      execucao_id: execucaoId,
      fluxo_id: fluxoId,
      no_id: noId,
      tipo_agendamento: "email_lembrete_agendamento",
      executar_em: executarEm,
      status: "pendente",
      payload_json: {
        ...payloadBase,
        email_destino: emailDestino,
      },
    });
  }

  if (configLembrete.enviar_email && !emailLembreteValido(emailDestino)) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId,
      tipoEvento: "agenda_lembrete_email_invalido",
      descricao: "Lembrete por email ativo, mas contato sem email valido.",
      entrada: configLembrete,
      saida: {
        email_destino: emailDestino || null,
      },
    });
  }

  const registrosCriados: any[] = [];

  async function inserirRegistrosLembrete(params: {
    registros: any[];
    tipoEventoErro: string;
    descricaoErro: string;
  }) {
    const { registros, tipoEventoErro, descricaoErro } = params;

    if (registros.length === 0) return;

    const { error } = await supabaseAdmin
      .from("automacao_agendamentos")
      .insert(registros);

    if (error) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId,
        tipoEvento: tipoEventoErro,
        descricao: descricaoErro,
        entrada: configLembrete,
        saida: {
          erro: error.message,
          tipos_agendamento: registros.map(
            (registro) => registro.tipo_agendamento
          ),
          agendamento_id: agendamento.id,
        },
      });

      return;
    }

    registrosCriados.push(...registros);
  }

  await inserirRegistrosLembrete({
    registros: registrosWhatsapp,
    tipoEventoErro: "agenda_lembrete_whatsapp_erro_insert",
    descricaoErro: "Erro ao criar lembrete WhatsApp de agendamento.",
  });

  await inserirRegistrosLembrete({
    registros: registrosEmail,
    tipoEventoErro: "agenda_lembrete_email_erro_insert",
    descricaoErro: "Erro ao criar lembrete por email de agendamento.",
  });

  if (registrosCriados.length === 0) return;

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId,
    tipoEvento: "agenda_lembrete_agendado",
    descricao: "Lembrete de agendamento criado com sucesso.",
    entrada: configLembrete,
    saida: {
      executar_em: executarEm,
      canais: registrosCriados.map((registro) => registro.tipo_agendamento),
      agendamento_id: agendamento.id,
    },
  });
}

async function salvarVariaveisAutomacao(params: {
  empresaId: string;
  execucao: any;
  valores: Record<string, string>;
  origem: string;
  metadata?: Record<string, any>;
}) {
  const { empresaId, execucao, valores, origem, metadata = {} } = params;
  const chaves = Object.keys(valores);

  if (!chaves.length) return;

  await supabaseAdmin
    .from("automacao_variaveis")
    .delete()
    .eq("empresa_id", empresaId)
    .eq("execucao_id", execucao.id)
    .in("chave", chaves);

  await supabaseAdmin.from("automacao_variaveis").insert(
    Object.entries(valores).map(([chave, valor]) => ({
      empresa_id: empresaId,
      execucao_id: execucao.id,
      contato_id: execucao.contato_id || null,
      chave,
      valor,
      metadata_json: {
        origem,
        ...metadata,
      },
      updated_at: new Date().toISOString(),
    }))
  );
}

function valoresSlotAgenda(slot: any, agenda: any | null, sufixo = "_nova") {
  const sufixoCalendario = sufixo === "_nova" ? "_novo" : sufixo;

  return {
    [`agenda_data${sufixo}`]: String(slot.data_label || ""),
    [`agenda_hora${sufixo}`]: String(slot.hora_label || ""),
    [`agenda_inicio_at${sufixo}`]: String(slot.inicio_at || ""),
    [`agenda_fim_at${sufixo}`]: String(slot.fim_at || ""),
    [`agenda_label${sufixo}`]: String(slot.label || ""),
    [`calendario_id${sufixoCalendario}`]: String(
      slot.agenda_id || agenda?.id || ""
    ),
    [`calendario_nome${sufixoCalendario}`]: String(agenda?.nome || ""),
  };
}

function valoresAgendamentoAgenda(agendamento: any, agenda: any | null) {
  // CRM_SYSTEM_CALENDAR_FLOW_CONTEXT_V1
  const labels = formatarSlotAgenda(
    String(agendamento.inicio_at || ""),
    String(agendamento.fim_at || ""),
    agenda?.timezone || "America/Sao_Paulo"
  );

  return {
    agenda_agendamento_id: String(agendamento.id || ""),
    agenda_id: String(agendamento.agenda_id || ""),
    calendario_id: String(agendamento.agenda_id || agenda?.id || ""),
    calendario_nome: String(agenda?.nome || ""),
    agendamento_titulo: String(agendamento.titulo || ""),
    agenda_data: labels.data_label,
    agenda_hora: labels.hora_label,
    agenda_inicio_at: String(agendamento.inicio_at || ""),
    agenda_fim_at: String(agendamento.fim_at || ""),
    agenda_label: labels.label,
    agenda_status: String(agendamento.status || ""),
  };
}

async function montarOpcoesAgendamentosAgenda(
  empresaId: string,
  agendamentos: any[]
) {
  const cacheAgendas = new Map<string, any | null>();
  const opcoes = [];

  for (const [index, agendamento] of agendamentos.entries()) {
    const agendaId = String(agendamento.agenda_id || "");

    if (!cacheAgendas.has(agendaId)) {
      cacheAgendas.set(agendaId, await obterAgendaAutomacao(empresaId, agendaId));
    }

    const agenda = cacheAgendas.get(agendaId) || null;
    const valores = valoresAgendamentoAgenda(agendamento, agenda);

    opcoes.push({
      indice: index + 1,
      id: agendamento.id,
      agenda_id: agendamento.agenda_id,
      titulo: agendamento.titulo,
      status: agendamento.status,
      inicio_at: agendamento.inicio_at,
      fim_at: agendamento.fim_at,
      calendario_nome: valores.calendario_nome,
      data_label: valores.agenda_data,
      hora_label: valores.agenda_hora,
      label: `${valores.agenda_data} as ${valores.agenda_hora}${
        valores.calendario_nome ? ` - ${valores.calendario_nome}` : ""
      }`,
    });
  }

  return opcoes;
}

async function salvarEstadoExecucaoAgenda(params: {
  empresaId: string;
  execucaoId: string;
  metadataAtual: Record<string, any>;
  patch: Record<string, any>;
  status?: string;
  noAtualId?: string | null;
}) {
  const update: Record<string, any> = {
    metadata_json: {
      ...params.metadataAtual,
      ...params.patch,
    },
    updated_at: new Date().toISOString(),
  };

  if (params.status) update.status = params.status;
  if (params.noAtualId !== undefined) update.no_atual_id = params.noAtualId;

  await supabaseAdmin
    .from("automacao_execucoes")
    .update(update)
    .eq("id", params.execucaoId)
    .eq("empresa_id", params.empresaId);
}

async function enviarOpcoesEscolhaHorarioAgenda(params: {
  empresaId: string;
  conversaId: string;
  execucao: any;
  no: any;
  numeroDestino: string;
  mensagemTexto: string;
  dataForcada?: string | null;
  mensagemInicial?: string | null;
}) {
  const {
    empresaId,
    conversaId,
    execucao,
    no,
    numeroDestino,
    mensagemTexto,
    dataForcada = null,
    mensagemInicial = null,
  } = params;

  const config = no.configuracao_json || {};
  const metadataAtual = execucao.metadata_json || {};
  const agendaIdContexto = String(
    metadataAtual.agenda_id ||
      metadataAtual.variaveis?.agenda_id ||
      ""
  ).trim();
  const agendaId = String(
    config.usar_agenda_contexto === true
      ? agendaIdContexto || config.agenda_id || ""
      : config.agenda_id || ""
  ).trim();
  const grupoDistribuicaoId = String(
    config.usar_agenda_contexto === true
      ? ""
      : config.grupo_distribuicao_id || ""
  ).trim();
  const agendaEstado = metadataAtual.agenda_estado || {};

  if (!agendaId && !grupoDistribuicaoId) {
    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "agenda_erro_configuracao",
      descricao: "Bloco de escolha de horario sem calendário configurado ou resolvido.",
      entrada: config,
      saida: {},
    });

    return { ok: false, aguardando: false, error: "Bloco sem calendário configurado ou resolvido." };
  }

  const grupoDistribuicao = grupoDistribuicaoId
    ? await obterGrupoDistribuicao({
        supabase: supabaseAdmin,
        empresaId,
        grupoId: grupoDistribuicaoId,
      })
    : null;
  const agenda = agendaId
    ? await obterAgendaAutomacao(empresaId, agendaId)
    : grupoDistribuicao?.calendarios?.[0] || null;
  const agendaContextoId = agendaId || String(agenda?.id || "");
  const interpretacao = interpretarDataHorarioAgenda(
    mensagemTexto,
    agenda?.timezone || "America/Sao_Paulo"
  );
  const dataEscolhida = dataForcada || interpretacao.data;

  if (!dataForcada && interpretacao.data_invalida_motivo) {
    const mensagemDataInvalida = substituirVariaveisAgenda(
      String(config.mensagem_data_invalida || "").trim() ||
        "Essa data não é válida ou já passou. Informe uma data futura.\n\nQuando necessário, inclua também o ano.",
      {
        agenda_data_informada: interpretacao.data_informada || "",
        agenda_data_sugestao_ano: interpretacao.data_sugestao_ano || "",
        calendario_nome_novo: agenda?.nome || "",
      }
    );

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemDataInvalida,
      execucaoId: execucao.id,
      noId: no.id,
    });

    await salvarEstadoExecucaoAgenda({
      empresaId,
      execucaoId: execucao.id,
      metadataAtual,
      status: "aguardando",
      noAtualId: no.id,
      patch: {
        agenda_estado: {
          ...agendaEstado,
          [no.id]: {
            etapa: "aguardando_data",
            agenda_id: agendaContextoId,
            grupo_distribuicao_id: grupoDistribuicaoId || null,
            data_invalida_motivo: interpretacao.data_invalida_motivo,
            data_informada: interpretacao.data_informada,
          },
        },
      },
    });

    await agendarTimeoutSemRespostaSeExistir({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });
    
    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });

    return { ok: true, aguardando: true };
  }

  if (!dataEscolhida) {
    const mensagemPedirData =
      String(config.mensagem || "").trim() ||
      "Qual dia voce quer marcar? Pode responder: hoje, amanha, dia 22, 22/05 ou sexta-feira.";

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemPedirData,
      execucaoId: execucao.id,
      noId: no.id,
    });

    await salvarEstadoExecucaoAgenda({
      empresaId,
      execucaoId: execucao.id,
      metadataAtual,
      status: "aguardando",
      noAtualId: no.id,
      patch: {
        agenda_estado: {
          ...agendaEstado,
          [no.id]: {
            etapa: "aguardando_data",
            agenda_id: agendaContextoId,
            grupo_distribuicao_id: grupoDistribuicaoId || null,
          },
        },
      },
    });

    await agendarTimeoutSemRespostaSeExistir({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });


    return { ok: true, aguardando: true };
  }

  const resultadoSlots = grupoDistribuicaoId
    ? await listarSlotsGrupoDistribuicao({
        supabase: supabaseAdmin,
        empresaId,
        grupoId: grupoDistribuicaoId,
        data: dataEscolhida,
        janelaDias: 1,
        limite: 50,
      })
    : await listarSlotsDisponiveis({
        supabase: supabaseAdmin,
        empresaId,
        agendaId,
        data: dataEscolhida,
        janelaDias: 1,
        limite: 50,
      });

  const limite = Math.max(1, Math.min(10, Number(config.quantidade_opcoes || 6)));
  const timezone =
    resultadoSlots.agenda?.timezone || agenda?.timezone || "America/Sao_Paulo";
  const slotsFiltrados = filtrarSlotsPorPreferencia(
    resultadoSlots.slots,
    interpretacao.preferencia,
    timezone
  );
  const preferenciaNaoAtendida =
    Boolean(interpretacao.preferencia) &&
    resultadoSlots.slots.length > 0 &&
    slotsFiltrados.length === 0;
  const slotsParaEnviar = preferenciaNaoAtendida
    ? ordenarSlotsAlternativosAgenda(
        resultadoSlots.slots,
        interpretacao.preferencia,
        timezone
      )
    : slotsFiltrados;
  const slots = normalizarSlotsAgenda(slotsParaEnviar.slice(0, limite));
  const dataLabel =
    slots[0]?.data_label || formatarDataAgenda(dataEscolhida, timezone);
  const horaSolicitada = formatarMinutosAgenda(
    interpretacao.preferencia?.hora_minutos
  );
  const preferenciaSolicitada = descreverPreferenciaAgenda(
    interpretacao.preferencia
  );

  if (!slots.length) {
    const semExpedienteNoDia =
      dataEscolhida &&
      resultadoSlots.dias_sem_disponibilidade?.includes(dataEscolhida);
    const mensagemPadrao =
      semExpedienteNoDia
        ? "Não há atendimento disponível em {{agenda_data_nova}}.\n\nInforme outra data para continuarmos."
        : interpretacao.preferencia?.hora_minutos != null
        ? "O horario das {{agenda_hora_solicitada}} nao esta livre em {{agenda_data_nova}} e nao encontrei outros horarios nesse dia. Me diga outro dia ou horario."
        : "Não encontrei horários disponíveis em {{agenda_data_nova}}.\n\nInforme outra data para continuarmos.";
    const mensagemBaseSemHorarios =
      semExpedienteNoDia
        ? String(config.mensagem_sem_expediente || "").trim() || mensagemPadrao
        : interpretacao.preferencia?.hora_minutos != null
        ? mensagemPadrao
        : String(config.mensagem_sem_horarios || "").trim() || mensagemPadrao;
    const mensagemSemHorarios = substituirVariaveisAgenda(
      mensagemBaseSemHorarios,
      {
        agenda_data_nova: dataLabel,
        calendario_nome_novo: agenda?.nome || "",
        agenda_hora_solicitada: horaSolicitada,
        agenda_preferencia_solicitada: preferenciaSolicitada,
      }
    );

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemSemHorarios,
      execucaoId: execucao.id,
      noId: no.id,
    });

    const { data: conexoesSemHorarios, error: conexoesSemHorariosError } =
      await supabaseAdmin
        .from("automacao_conexoes")
        .select("id, condicao_json")
        .eq("empresa_id", empresaId)
        .eq("fluxo_id", execucao.fluxo_id)
        .eq("no_origem_id", no.id)
        .eq("ativo", true);

    if (conexoesSemHorariosError) {
      console.error(
        "[AUTOMATION_ENGINE] Erro ao verificar saída sem horários:",
        conexoesSemHorariosError
      );
    }

    const possuiSaidaSemHorarios = (conexoesSemHorarios || []).some(
      (conexao: any) =>
        String(conexao.condicao_json?.tipo || "").trim() === "resposta_igual" &&
        String(conexao.condicao_json?.valor || "").trim() === "sem_horarios"
    );

    if (possuiSaidaSemHorarios) {
      await registrarLog({
        empresaId,
        execucaoId: execucao.id,
        fluxoId: execucao.fluxo_id,
        noId: no.id,
        tipoEvento: "agenda_sem_horarios",
        descricao:
          "Nenhum horário disponível; fluxo encaminhado pela saída Sem horários.",
        entrada: {
          mensagemTexto,
          data_escolhida: dataEscolhida,
          preferencia_horario: interpretacao.preferencia,
        },
        saida: {
          agenda_id: agendaContextoId,
            grupo_distribuicao_id: grupoDistribuicaoId || null,
          data_escolhida: dataEscolhida,
          sem_expediente: Boolean(semExpedienteNoDia),
        },
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId: execucao.id,
        fluxoId: execucao.fluxo_id,
        noAtualId: no.id,
        mensagemTexto: "sem_horarios",
        numeroDestino,
      });

      return {
        ok: true,
        aguardando: false,
        saidaProcessada: "sem_horarios" as const,
      };
    }

    await salvarEstadoExecucaoAgenda({
      empresaId,
      execucaoId: execucao.id,
      metadataAtual,
      status: "aguardando",
      noAtualId: no.id,
      patch: {
        agenda_estado: {
          ...agendaEstado,
          [no.id]: {
            etapa: "aguardando_data",
            agenda_id: agendaContextoId,
            grupo_distribuicao_id: grupoDistribuicaoId || null,
            data_escolhida: dataEscolhida,
            preferencia_horario: interpretacao.preferencia,
          },
        },
      },
    });

    await agendarTimeoutSemRespostaSeExistir({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });

    return { ok: true, aguardando: true };
  }

  const mensagemPreferenciaIndisponivel =
    preferenciaNaoAtendida
      ? substituirVariaveisAgenda(
          String(config.mensagem_preferencia_indisponivel || "").trim() ||
            "O horário {{agenda_preferencia_solicitada}} não está disponível em {{agenda_data_nova}}.\n\nEstas são as opções mais próximas:",
          {
            agenda_data_nova: dataLabel,
            calendario_nome_novo: agenda?.nome || "",
            agenda_hora_solicitada: horaSolicitada,
            agenda_preferencia_solicitada: preferenciaSolicitada,
          }
        )
      : "";
  const mensagemListar = substituirVariaveisAgenda(
    mensagemPreferenciaIndisponivel ||
      String(mensagemInicial || config.mensagem_listar_horarios || "").trim() ||
      "Para {{agenda_data_nova}}, estes horários estão disponíveis.\n\nResponda com o número da opção desejada ou informe outra data:",
    {
      agenda_data_nova: dataLabel,
      calendario_nome_novo: agenda?.nome || "",
      agenda_hora_solicitada: horaSolicitada,
      agenda_preferencia_solicitada: preferenciaSolicitada,
    }
  );

  const mensagemOpcoes = [
    mensagemListar,
    "",
    ...slots.map((slot) => `${slot.indice}  -  ${slot.hora_label}`),
  ].join("\n");

  await enviarMensagemAutomacao({
    empresaId,
    conversaId,
    numeroDestino,
    conteudo: mensagemOpcoes,
    execucaoId: execucao.id,
    noId: no.id,
  });

  const agendaOpcoes = metadataAtual.agenda_opcoes || {};

  await salvarEstadoExecucaoAgenda({
    empresaId,
    execucaoId: execucao.id,
    metadataAtual,
    status: "aguardando",
    noAtualId: no.id,
    patch: {
      agenda_opcoes: {
        ...agendaOpcoes,
        [no.id]: slots.map((slot) => ({
          indice: slot.indice,
          inicio_at: slot.inicio_at,
          fim_at: slot.fim_at,
          label: slot.label,
          data_label: slot.data_label,
          hora_label: slot.hora_label,
          agenda_id: String((slot as any).agenda_id || agendaContextoId),
          grupo_distribuicao_id:
            String((slot as any).grupo_distribuicao_id || grupoDistribuicaoId || "") ||
            null,
          agenda_nome: String((slot as any).agenda_nome || agenda?.nome || ""),
        })),
      },
      agenda_estado: {
        ...agendaEstado,
        [no.id]: {
          etapa: "aguardando_horario",
          agenda_id: agendaContextoId,
            grupo_distribuicao_id: grupoDistribuicaoId || null,
          data_escolhida: dataEscolhida,
          preferencia_horario: interpretacao.preferencia,
        },
      },
    },
  });

  await agendarTimeoutSemRespostaSeExistir({
    empresaId,
    conversaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    numeroDestino,
  });

  await agendarEncerramentoInatividadeFluxoSeAtivo({
    empresaId,
    conversaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    numeroDestino,
  });

  await registrarLog({
    empresaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    tipoEvento: "agenda_horarios_oferecidos",
    descricao: "Horarios filtrados por data enviados ao cliente.",
    entrada: {
      mensagemTexto,
      data_escolhida: dataEscolhida,
      preferencia_horario: interpretacao.preferencia,
    },
    saida: {
      agenda_id: agendaContextoId,
      grupo_distribuicao_id: grupoDistribuicaoId || null,
      total_opcoes: slots.length,
      opcoes: slots,
    },
  });

  return { ok: true, aguardando: true };
}

async function registrarEscolhaSlotAgendaAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucao: any;
  no: any;
  mensagemTexto: string;
  numeroDestino: string;
}) {
  const { empresaId, conversaId, execucao, no, mensagemTexto, numeroDestino } =
    params;

  const config = no.configuracao_json || {};
  const metadataAtual = execucao.metadata_json || {};
  const agendaOpcoes = metadataAtual.agenda_opcoes || {};
  const opcoes = Array.isArray(agendaOpcoes[no.id]) ? agendaOpcoes[no.id] : [];
  const indiceEscolhido = extrairIndiceOpcaoAgenda(mensagemTexto);
  const opcaoEscolhida = opcoes.find(
    (opcao: any) => Number(opcao.indice) === indiceEscolhido
  );

  if (opcaoEscolhida) {
    const agendaId = String(opcaoEscolhida.agenda_id || config.agenda_id || "");
    const agenda = await obterAgendaAutomacao(empresaId, agendaId);
    const inicioAt = String(opcaoEscolhida.inicio_at || "");
    const fimAt = String(opcaoEscolhida.fim_at || "");

    const conflito = await existeConflitoAgenda({
      supabase: supabaseAdmin,
      empresaId,
      agendaId,
      inicioAt,
      fimAt,
    });

    if (conflito) {
      const resultadoNovasOpcoes = await enviarOpcoesEscolhaHorarioAgenda({
        empresaId,
        conversaId,
        execucao,
        no,
        numeroDestino,
        mensagemTexto,
        dataForcada:
          metadataAtual.agenda_estado?.[no.id]?.data_escolhida ||
          opcaoEscolhida.inicio_at?.slice(0, 10),
        mensagemInicial:
          "Esse horario acabou de ficar indisponivel. Escolha uma das novas opcoes:",
      });

      if (
        resultadoNovasOpcoes &&
        "saidaProcessada" in resultadoNovasOpcoes &&
        resultadoNovasOpcoes.saidaProcessada === "sem_horarios"
      ) {
        return {
          ok: true,
          valido: false,
          aguardando: false,
          excedeuTentativas: false,
          saidaProcessada: "sem_horarios" as const,
        };
      }

      return {
        ok: true,
        valido: false,
        aguardando: true,
        excedeuTentativas: false,
      };
    }

    const valoresSlot = valoresSlotAgenda(opcaoEscolhida, agenda, "_nova");

    await salvarVariaveisAutomacao({
      empresaId,
      execucao,
      valores: valoresSlot,
      origem: "agenda_escolher_horario",
      metadata: {
        agenda_id: agendaId,
      },
    });

    const proximasOpcoes = {
      ...(metadataAtual.agenda_opcoes || {}),
      [no.id]: [],
    };

    await salvarEstadoExecucaoAgenda({
      empresaId,
      execucaoId: execucao.id,
      metadataAtual,
      patch: {
        agenda_opcoes: proximasOpcoes,
        agenda_slot_escolhido: {
          ...opcaoEscolhida,
          agenda_id: agendaId,
        },
        variaveis: {
          ...(metadataAtual.variaveis || {}),
          ...valoresSlot,
        },
      },
    });

    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "agenda_slot_escolhido",
      descricao: "Cliente escolheu um horario disponivel.",
      entrada: {
        mensagemTexto,
      },
      saida: {
        agenda_id: agendaId,
        slot: opcaoEscolhida,
      },
    });

    return {
      ok: true,
      valido: true,
      aguardando: false,
      excedeuTentativas: false,
    };
  }

  const agendaIdConfigurada = String(
    config.agenda_id || metadataAtual.agenda_estado?.[no.id]?.agenda_id || ""
  ).trim();
  const agendaConfigurada = await obterAgendaAutomacao(
    empresaId,
    agendaIdConfigurada
  );
  const interpretacao = interpretarDataHorarioAgenda(
    mensagemTexto,
    agendaConfigurada?.timezone || "America/Sao_Paulo"
  );

  if (interpretacao.data_invalida_motivo) {
    const agendaEstado = metadataAtual.agenda_estado || {};
    const mensagemDataInvalida = substituirVariaveisAgenda(
      String(config.mensagem_data_invalida || "").trim() ||
        "Essa data não é válida ou já passou. Informe uma data futura.\n\nQuando necessário, inclua também o ano.",
      {
        agenda_data_informada: interpretacao.data_informada || "",
        agenda_data_sugestao_ano: interpretacao.data_sugestao_ano || "",
        calendario_nome_novo: agendaConfigurada?.nome || "",
      }
    );

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemDataInvalida,
      execucaoId: execucao.id,
      noId: no.id,
    });

    await salvarEstadoExecucaoAgenda({
      empresaId,
      execucaoId: execucao.id,
      metadataAtual,
      status: "aguardando",
      noAtualId: no.id,
      patch: {
        agenda_estado: {
          ...agendaEstado,
          [no.id]: {
            etapa: "aguardando_data",
            agenda_id: agendaIdConfigurada,
            data_invalida_motivo: interpretacao.data_invalida_motivo,
            data_informada: interpretacao.data_informada,
          },
        },
      },
    });

    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "agenda_data_invalida",
      descricao: "Cliente informou uma data passada durante a escolha de horario.",
      entrada: {
        mensagemTexto,
      },
      saida: {
        motivo: interpretacao.data_invalida_motivo,
        data_informada: interpretacao.data_informada,
      },
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });

    return {
      ok: true,
      valido: false,
      aguardando: true,
      excedeuTentativas: false,
    };
  }

  if (interpretacao.data) {
    const resultadoOpcoes = await enviarOpcoesEscolhaHorarioAgenda({
      empresaId,
      conversaId,
      execucao,
      no,
      numeroDestino,
      mensagemTexto,
      dataForcada: interpretacao.data,
    });

    if (
      resultadoOpcoes &&
      "saidaProcessada" in resultadoOpcoes &&
      resultadoOpcoes.saidaProcessada === "sem_horarios"
    ) {
      return {
        ok: true,
        valido: false,
        aguardando: false,
        excedeuTentativas: false,
        saidaProcessada: "sem_horarios" as const,
      };
    }

    return {
      ok: true,
      valido: false,
      aguardando: true,
      excedeuTentativas: false,
    };
  }

  const tentativa = await registrarTentativaBloco({
    empresaId,
    execucao,
    no,
    tipo: "resposta_invalida",
  });

  if (tentativa.excedeu) {
    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "agenda_tentativas_excedidas",
      descricao: "Cliente excedeu tentativas ao escolher horário da agenda.",
      entrada: {
        mensagemTexto,
      },
      saida: {},
    });

    return {
      ok: true,
      valido: false,
      aguardando: false,
      excedeuTentativas: true,
    };
  }

  const etapaAgendaAtual = String(
    metadataAtual.agenda_estado?.[no.id]?.etapa || ""
  );
  const mensagemOpcaoInvalida =
    etapaAgendaAtual === "aguardando_data"
      ? String(config.mensagem_data_nao_identificada || "").trim() ||
        "Não consegui identificar o dia. Responda com uma data, como hoje, amanhã, dia 22, 22/05 ou sexta-feira."
      : String(config.mensagem_opcao_invalida || "").trim() ||
        "Não encontrei essa opção. Responda com o número do horário ou me diga outro dia.";

  await enviarMensagemAutomacao({
    empresaId,
    conversaId,
    numeroDestino,
    conteudo: mensagemOpcaoInvalida,
    execucaoId: execucao.id,
    noId: no.id,
  });

  await agendarEncerramentoInatividadeFluxoSeAtivo({
    empresaId,
    conversaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    numeroDestino,
  });

  return {
    ok: true,
    valido: false,
    aguardando: true,
    excedeuTentativas: false,
  };
}

async function registrarEscolhaAgendamentoAgendaAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucao: any;
  no: any;
  mensagemTexto: string;
  numeroDestino: string;
}) {
  const { empresaId, conversaId, execucao, no, mensagemTexto, numeroDestino } =
    params;

  const config = no.configuracao_json || {};
  const metadataAtual = execucao.metadata_json || {};
  const opcoesPorNo = metadataAtual.agenda_agendamentos_opcoes || {};
  const opcoes = Array.isArray(opcoesPorNo[no.id]) ? opcoesPorNo[no.id] : [];
  const indiceEscolhido = extrairIndiceOpcaoAgenda(mensagemTexto);
  const opcaoEscolhida = opcoes.find(
    (opcao: any) => Number(opcao.indice) === indiceEscolhido
  );

  if (opcaoEscolhida) {
    const agenda = await obterAgendaAutomacao(
      empresaId,
      String(opcaoEscolhida.agenda_id || "")
    );
    const valores = valoresAgendamentoAgenda(opcaoEscolhida, agenda);
    const proximasOpcoes = {
      ...opcoesPorNo,
      [no.id]: [],
    };

    await salvarVariaveisAutomacao({
      empresaId,
      execucao,
      valores: {
        ...valores,
        agenda_encontrado: "true",
      },
      origem: "agenda_buscar_agendamento",
      metadata: {
        agendamento_id: opcaoEscolhida.id,
      },
    });

    await salvarEstadoExecucaoAgenda({
      empresaId,
      execucaoId: execucao.id,
      metadataAtual,
      patch: {
        agenda_agendamentos_opcoes: proximasOpcoes,
        agenda_agendamento_id: opcaoEscolhida.id,
        agenda_id: opcaoEscolhida.agenda_id || null,
        agenda_status: opcaoEscolhida.status || "",
        variaveis: {
          ...(metadataAtual.variaveis || {}),
          ...valores,
          agenda_encontrado: "true",
        },
      },
    });

    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "agenda_agendamento_selecionado",
      descricao: "Cliente escolheu qual agendamento deseja seguir no fluxo.",
      entrada: {
        mensagemTexto,
      },
      saida: {
        agendamento_id: opcaoEscolhida.id,
        agenda_id: opcaoEscolhida.agenda_id,
      },
    });

    return {
      ok: true,
      valido: true,
      aguardando: false,
      excedeuTentativas: false,
    };
  }

  const tentativa = await registrarTentativaBloco({
    empresaId,
    execucao,
    no,
    tipo: "resposta_invalida",
  });

  if (tentativa.excedeu) {
    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "agenda_agendamento_escolha_tentativas_excedidas",
      descricao: "Cliente excedeu tentativas ao escolher agendamento.",
      entrada: {
        mensagemTexto,
      },
      saida: {},
    });

    return {
      ok: true,
      valido: false,
      aguardando: false,
      excedeuTentativas: true,
    };
  }

  await enviarMensagemAutomacao({
    empresaId,
    conversaId,
    numeroDestino,
    conteudo:
      String(config.mensagem_opcao_invalida || "").trim() ||
      "Não encontrei essa opção. Responda com o número do agendamento.",
    execucaoId: execucao.id,
    noId: no.id,
  });

  await agendarEncerramentoInatividadeFluxoSeAtivo({
    empresaId,
    conversaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    numeroDestino,
  });

  return {
    ok: true,
    valido: false,
    aguardando: true,
    excedeuTentativas: false,
  };
}

async function buscarAgendamentoAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: any;
  numeroDestino: string;
  runtimeCache?: FluxoRuntimeCache;
}) {
  const { empresaId, conversaId, execucaoId, fluxoId, no, numeroDestino, runtimeCache,} =
    params;
  const config = no.configuracao_json || {};
  const agendaId = String(config.agenda_id || "").trim();
  const statusBusca = Array.isArray(config.status_busca)
    ? config.status_busca
    : ["agendado", "confirmado"];
  const listarParaEscolha = config.listar_para_escolha === true;
  const quantidadeOpcoes = Math.max(
    1,
    Math.min(10, Number(config.quantidade_opcoes || 6))
  );

  const { data: execucao } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("*")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  const metadataContexto = execucao?.metadata_json || {};
  const agendamentoContextoId = String(
    metadataContexto.agenda_agendamento_id ||
      metadataContexto.variaveis?.agenda_agendamento_id ||
      ""
  ).trim();

  if (config.usar_agendamento_contexto === true && agendamentoContextoId) {
    let queryContexto = supabaseAdmin
      .from("agenda_agendamentos")
      .select("*")
      .eq("empresa_id", empresaId)
      .eq("id", agendamentoContextoId)
      .in("status", statusBusca)
      .gte("inicio_at", new Date().toISOString());

    if (execucao?.contato_id) {
      queryContexto = queryContexto.eq("contato_id", execucao.contato_id);
    } else {
      queryContexto = queryContexto.eq("telefone_cliente", numeroDestino);
    }

    const { data: agendamentoContexto, error: erroContexto } =
      await queryContexto.maybeSingle();

    if (erroContexto) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: no.id,
        tipoEvento: "agenda_contexto_erro",
        descricao: "Erro ao validar o agendamento recebido pela automação.",
        entrada: {
          agendamento_id: agendamentoContextoId,
        },
        saida: {
          erro: erroContexto.message,
        },
      });

      await seguirParaProximoNo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId: no.id,
        mensagemTexto: "erro",
        numeroDestino,
        runtimeCache,
      });

      return;
    }

    const agendaContexto = agendamentoContexto
      ? await obterAgendaAutomacao(
          empresaId,
          String(agendamentoContexto.agenda_id || "")
        )
      : null;
    const valoresContexto = agendamentoContexto
      ? valoresAgendamentoAgenda(agendamentoContexto, agendaContexto)
      : { agenda_encontrado: "false" };

    await salvarVariaveisAutomacao({
      empresaId,
      execucao: {
        id: execucaoId,
        contato_id: execucao?.contato_id || null,
      },
      valores: {
        ...valoresContexto,
        agenda_encontrado: agendamentoContexto ? "true" : "false",
      },
      origem: "agenda_buscar_agendamento_contexto",
      metadata: {
        agendamento_id: agendamentoContexto?.id || agendamentoContextoId,
      },
    });

    await salvarEstadoExecucaoAgenda({
      empresaId,
      execucaoId,
      metadataAtual: metadataContexto,
      patch: {
        agenda_agendamento_id:
          agendamentoContexto?.id || agendamentoContextoId,
        agenda_id: agendamentoContexto?.agenda_id || null,
        agenda_status: agendamentoContexto?.status || "nao_encontrado",
        variaveis: {
          ...(metadataContexto.variaveis || {}),
          ...valoresContexto,
          agenda_encontrado: agendamentoContexto ? "true" : "false",
        },
      },
    });

    const mensagemContexto = agendamentoContexto
      ? String(config.mensagem_encontrado || "").trim()
      : String(config.mensagem_nao_encontrado || "").trim();

    if (mensagemContexto) {
      await enviarMensagemAutomacao({
        empresaId,
        conversaId,
        numeroDestino,
        conteudo: substituirVariaveisAgenda(mensagemContexto, {
          ...valoresContexto,
          agenda_encontrado: agendamentoContexto ? "true" : "false",
        }),
        execucaoId,
        noId: no.id,
      });
    }

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: agendamentoContexto
        ? "agenda_contexto_utilizado"
        : "agenda_contexto_nao_encontrado",
      descricao: agendamentoContexto
        ? "Agendamento recebido pelo botão utilizado sem listar outros compromissos."
        : "O agendamento recebido pelo botão não está mais disponível.",
      entrada: {
        agendamento_id: agendamentoContextoId,
      },
      saida: {
        agendamento_id: agendamentoContexto?.id || null,
        agenda_id: agendamentoContexto?.agenda_id || null,
      },
    });

    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto: agendamentoContexto ? "encontrado" : "nao_encontrado",
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  let query = supabaseAdmin
    .from("agenda_agendamentos")
    .select("*")
    .eq("empresa_id", empresaId)
    .in("status", statusBusca)
    .gte("inicio_at", new Date().toISOString())
    .order("inicio_at", { ascending: true })
    .limit(listarParaEscolha ? quantidadeOpcoes : 1);

  if (agendaId) {
    query = query.eq("agenda_id", agendaId);
  }

  if (execucao?.contato_id) {
    query = query.eq("contato_id", execucao.contato_id);
  } else {
    query = query.eq("telefone_cliente", numeroDestino);
  }

  const { data, error } = await query;

  if (error) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "agenda_busca_erro",
      descricao: "Erro ao buscar agendamento do contato.",
      entrada: config,
      saida: {
        erro: error.message,
      },
    });

    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto: "erro",
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  const agendamentos = data || [];
  const agendamento = agendamentos[0] || null;
  const { data: execucaoAtual } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("metadata_json, contato_id")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();
  const metadataAtual = execucaoAtual?.metadata_json || {};

  // CRM_SINGLE_APPOINTMENT_AUTO_SELECTION_V1
  if (listarParaEscolha && agendamentos.length > 1) {
    const opcoes = await montarOpcoesAgendamentosAgenda(empresaId, agendamentos);
    const mensagemBase =
      String(config.mensagem_listar_agendamentos || "").trim() ||
      "Encontrei estes agendamentos. Responda com o numero do agendamento que deseja cancelar ou remarcar:";
    const mensagemOpcoes = [
      mensagemBase,
      "",
      ...opcoes.map((opcao) => `${opcao.indice}. ${opcao.label}`),
    ].join("\n");
    const opcoesPorNo = metadataAtual.agenda_agendamentos_opcoes || {};

    await salvarVariaveisAutomacao({
      empresaId,
      execucao: {
        id: execucaoId,
        contato_id: execucaoAtual?.contato_id || null,
      },
      valores: {
        agenda_encontrado: "true",
      },
      origem: "agenda_buscar_agendamento",
      metadata: {
        total_agendamentos: String(opcoes.length),
      },
    });

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemOpcoes,
      execucaoId,
      noId: no.id,
    });

    await salvarEstadoExecucaoAgenda({
      empresaId,
      execucaoId,
      metadataAtual,
      status: "aguardando",
      noAtualId: no.id,
      patch: {
        agenda_agendamentos_opcoes: {
          ...opcoesPorNo,
          [no.id]: opcoes,
        },
        variaveis: {
          ...(metadataAtual.variaveis || {}),
          agenda_encontrado: "true",
        },
      },
    });

    await agendarTimeoutSemRespostaSeExistir({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      numeroDestino,
    });

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId: no.id,
      tipoEvento: "agenda_agendamentos_oferecidos",
      descricao: "Agendamentos futuros enviados para o cliente escolher.",
      entrada: config,
      saida: {
        total_opcoes: opcoes.length,
        opcoes,
      },
    });

    return;
  }

  const agenda = agendamento
    ? await obterAgendaAutomacao(empresaId, agendamento.agenda_id)
    : null;
  const valores = agendamento
    ? valoresAgendamentoAgenda(agendamento, agenda)
    : {
        agenda_encontrado: "false",
      };
  await salvarVariaveisAutomacao({
    empresaId,
    execucao: {
      id: execucaoId,
      contato_id: execucaoAtual?.contato_id || null,
    },
    valores: {
      ...valores,
      agenda_encontrado: agendamento ? "true" : "false",
    },
    origem: "agenda_buscar_agendamento",
    metadata: {
      agendamento_id: agendamento?.id || null,
    },
  });

  await salvarEstadoExecucaoAgenda({
    empresaId,
    execucaoId,
    metadataAtual,
    patch: {
      agenda_agendamento_id: agendamento?.id || null,
      agenda_id: agendamento?.agenda_id || null,
      agenda_status: agendamento?.status || "nao_encontrado",
      variaveis: {
        ...(metadataAtual.variaveis || {}),
        ...valores,
        agenda_encontrado: agendamento ? "true" : "false",
      },
    },
  });

  const mensagem = agendamento
    ? String(config.mensagem_encontrado || "").trim()
    : String(config.mensagem_nao_encontrado || "").trim();

  if (mensagem) {
    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: substituirVariaveisAgenda(mensagem, {
        ...valores,
        agenda_encontrado: agendamento ? "true" : "false",
      }),
      execucaoId,
      noId: no.id,
    });
  }

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    tipoEvento: "agenda_busca_agendamento",
    descricao: agendamento
      ? "Agendamento do contato encontrado."
      : "Nenhum agendamento futuro encontrado para o contato.",
    entrada: config,
    saida: {
      agendamento_id: agendamento?.id || null,
    },
  });

  await seguirParaProximoNo({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noAtualId: no.id,
    mensagemTexto: agendamento ? "encontrado" : "nao_encontrado",
    numeroDestino,
    runtimeCache,
  });
}

async function criarAgendamentoAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: any;
  numeroDestino: string;
  runtimeCache?: FluxoRuntimeCache;
}) {
  const { empresaId, conversaId, execucaoId, fluxoId, no, numeroDestino, runtimeCache, } =
    params;
  const config = no.configuracao_json || {};
  const { data: execucao } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("*")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  const metadataAtual = execucao?.metadata_json || {};
  const slot = metadataAtual.agenda_slot_escolhido || {};
  const agendaId = String(slot.agenda_id || config.agenda_id || "").trim();
  const inicioAt = String(slot.inicio_at || "");
  const fimAt = String(slot.fim_at || "");

  if (!execucao || !agendaId || !inicioAt || !fimAt) {
    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto: "sem_slot",
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  const conflito = await existeConflitoAgenda({
    supabase: supabaseAdmin,
    empresaId,
    agendaId,
    inicioAt,
    fimAt,
  });

  if (conflito) {
    const mensagemConflito =
      String(config.mensagem_conflito || "").trim() ||
      "Esse horario acabou de ficar indisponivel. Vamos escolher outro horario.";

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemConflito,
      execucaoId,
      noId: no.id,
    });

    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto: "conflito",
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  const [contato, agenda, nomeFluxo, responsavelId] = await Promise.all([
    obterContatoAutomacao(empresaId, execucao),
    obterAgendaAutomacao(empresaId, agendaId),
    obterNomeFluxoAutomacao(empresaId, fluxoId),
    resolverResponsavelAgendamentoAutomacao(
      empresaId,
      config.responsavel_id,
    ),
  ]);
  const tituloAgendamento =
    String(config.titulo_agendamento || "").trim().slice(0, 120) ||
    nomeFluxo.slice(0, 120) ||
    "Agendamento";
  const emailAgendamento = resolverEmailAgendamentoAutomacao({
    contato,
    metadata: metadataAtual,
    config,
  });
  const deveEnviarEmailAgendamento = config.enviar_email_agendamento !== false;
  const statusInicial =
    config.status_inicial === "confirmado" ? "confirmado" : "agendado";
  const configLembreteAgendamento = normalizarConfigLembreteAgendamento(config);

  const { data: agendamento, error } = await supabaseAdmin
    .from("agenda_agendamentos")
    .insert({
      empresa_id: empresaId,
      agenda_id: agendaId,
      contato_id: execucao.contato_id || null,
      conversa_id: conversaId,
      conversa_protocolo_id: execucao.conversa_protocolo_id || null,
      automacao_execucao_id: execucao.id,
      automacao_fluxo_id: execucao.fluxo_id,
      automacao_no_id: no.id,
      titulo: tituloAgendamento,
      nome_cliente: contato?.nome || null,
      telefone_cliente: contato?.telefone || numeroDestino || null,
      email_cliente: emailAgendamento.email || null,
      responsavel_id: responsavelId,
      inicio_at: inicioAt,
      fim_at: fimAt,
      status: statusInicial,
      origem: "automacao",
      metadata_json: {
        slot_escolhido: slot,
        agenda_nome: agenda?.nome || null,
        email_agendamento_origem: emailAgendamento.origem,
        email_agendamento_variavel: emailAgendamento.variavel,
        enviar_email_agendamento: deveEnviarEmailAgendamento,
        lembrete_agendamento_config: configLembreteAgendamento.ativo
          ? configLembreteAgendamento
          : null,
      },
    })
    .select("*")
    .single();

  if (error || !agendamento) {
    console.error("[AUTOMATION_ENGINE] Erro ao criar agendamento:", error);
    return;
  }

  await registrarUsoGrupoDistribuicao({
    supabase: supabaseAdmin,
    empresaId,
    grupoId: String(slot.grupo_distribuicao_id || "").trim() || null,
    agendaId,
  });

  await sincronizarAgendamentoGoogleCalendar({
    empresaId,
    agendamentoId: agendamento.id,
  }).catch((syncError) =>
    console.error("[GOOGLE_CALENDAR] Erro ao criar evento da automacao:", syncError)
  );

  const valores = valoresAgendamentoAgenda(agendamento, agenda);

  if (deveEnviarEmailAgendamento && emailAgendamento.email) {
    await sendAppointmentCreatedEmail({
      empresaId,
      to: emailAgendamento.email,
      agendamentoId: agendamento.id,
      contatoNome: contato?.nome || agendamento.nome_cliente || null,
      dataLabel: valores.agenda_data,
      horaLabel: valores.agenda_hora,
      inicioAt: agendamento.inicio_at,
      fimAt: agendamento.fim_at,
    }).catch((emailError) =>
      console.error(
        "[APPOINTMENT_EMAIL] Erro ao enviar confirmacao de agendamento:",
        emailError
      )
    );
  }

  await salvarVariaveisAutomacao({
    empresaId,
    execucao,
    valores,
    origem: "agenda_criar_agendamento",
    metadata: {
      agendamento_id: agendamento.id,
    },
  });

  await agendarLembretesAgendamento({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    noTitulo: no.titulo,
    numeroDestino,
    agendamento,
    agenda,
    contato,
    valores,
    config,
    emailCliente: emailAgendamento.email || null,
  });

  await salvarEstadoExecucaoAgenda({
    empresaId,
    execucaoId,
    metadataAtual,
    patch: {
      agenda_agendamento_id: agendamento.id,
      agenda_status: statusInicial,
      agenda_slot_escolhido: null,
      variaveis: {
        ...(metadataAtual.variaveis || {}),
        ...valores,
      },
    },
  });

  const mensagemSucesso = String(config.mensagem_sucesso || config.mensagem || "").trim();

  if (mensagemSucesso) {
    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: substituirVariaveisAgenda(mensagemSucesso, valores),
      execucaoId,
      noId: no.id,
    });
  }

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    tipoEvento: "agenda_agendamento_criado",
    descricao: "Agendamento criado por bloco dedicado.",
    entrada: config,
    saida: {
      agendamento_id: agendamento.id,
      agenda_id: agendaId,
      inicio_at: inicioAt,
      fim_at: fimAt,
      email_cliente: emailAgendamento.email || null,
      email_agendamento_origem: emailAgendamento.origem,
      email_agendamento_variavel: emailAgendamento.variavel,
      enviar_email_agendamento: deveEnviarEmailAgendamento,
    },
  });

  await seguirParaProximoNo({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noAtualId: no.id,
    mensagemTexto: "agendado",
    numeroDestino,
    runtimeCache,
  });
}

async function remarcarAgendamentoAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: any;
  numeroDestino: string;
  runtimeCache?: FluxoRuntimeCache;
}) {
  const { empresaId, conversaId, execucaoId, fluxoId, no, numeroDestino, runtimeCache, } =
    params;
  const config = no.configuracao_json || {};
  const { data: execucao } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("*")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();
  const metadataAtual = execucao?.metadata_json || {};
  const slot = metadataAtual.agenda_slot_escolhido || {};
  const agendamentoId = String(
    config.agendamento_id || metadataAtual.agenda_agendamento_id || ""
  ).trim();
  const agendaId = String(slot.agenda_id || config.agenda_id || "").trim();
  const inicioAt = String(slot.inicio_at || "");
  const fimAt = String(slot.fim_at || "");

  if (!execucao || !agendamentoId || !agendaId || !inicioAt || !fimAt) {
    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto: "sem_dados",
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  const conflito = await existeConflitoAgenda({
    supabase: supabaseAdmin,
    empresaId,
    agendaId,
    inicioAt,
    fimAt,
    ignorarAgendamentoId: agendamentoId,
  });

  if (conflito) {
    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo:
        String(config.mensagem_conflito || "").trim() ||
        "Esse horário acabou de ficar indisponível.\n\nEscolha outra opção para continuarmos.",
      execucaoId,
      noId: no.id,
    });

    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto: "conflito",
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  const { data: agendamentoAtual } = await supabaseAdmin
    .from("agenda_agendamentos")
    .select("metadata_json, email_cliente")
    .eq("id", agendamentoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();
  const metadataAgendamentoAtual = agendamentoAtual?.metadata_json || {};
  const contato = await obterContatoAutomacao(empresaId, execucao);
  const emailAgendamento = resolverEmailAgendamentoAutomacao({
    contato,
    metadata: metadataAtual,
    config,
  });
  const emailDestinoRemarcacao =
    emailAgendamento.email ||
    normalizarEmailFluxo(agendamentoAtual?.email_cliente);
  const deveEnviarEmailAgendamento = config.enviar_email_agendamento !== false;
  const configLembreteAgendamento =
    config.lembrete_agendamento_ativo === true
      ? normalizarConfigLembreteAgendamento(config)
      : normalizarConfigLembreteAgendamento(
          metadataAgendamentoAtual.lembrete_agendamento_config || {}
        );

  const { data: agendamento, error } = await supabaseAdmin
    .from("agenda_agendamentos")
    .update({
      agenda_id: agendaId,
      inicio_at: inicioAt,
      fim_at: fimAt,
      status:
        config.status_final === "confirmado" ? "confirmado" : "agendado",
      email_cliente:
        emailDestinoRemarcacao || agendamentoAtual?.email_cliente || null,
      metadata_json: {
        ...metadataAgendamentoAtual,
        remarcado_por: "automacao",
        slot_anterior_id: agendamentoId,
        slot_novo: slot,
        email_agendamento_origem: emailAgendamento.origem,
        email_agendamento_variavel: emailAgendamento.variavel,
        enviar_email_agendamento: deveEnviarEmailAgendamento,
        lembrete_agendamento_config: configLembreteAgendamento.ativo
          ? configLembreteAgendamento
          : null,
      },
      updated_at: new Date().toISOString(),
    })
    .eq("id", agendamentoId)
    .eq("empresa_id", empresaId)
    .select("*")
    .single();

  if (error || !agendamento) {
    console.error("[AUTOMATION_ENGINE] Erro ao remarcar agendamento:", error);
    return;
  }

  await registrarUsoGrupoDistribuicao({
    supabase: supabaseAdmin,
    empresaId,
    grupoId: String(slot.grupo_distribuicao_id || "").trim() || null,
    agendaId,
  });

  await sincronizarAgendamentoGoogleCalendar({
    empresaId,
    agendamentoId: agendamento.id,
  }).catch((syncError) =>
    console.error("[GOOGLE_CALENDAR] Erro ao remarcar evento da automacao:", syncError)
  );

  const agenda = await obterAgendaAutomacao(empresaId, agendaId);
  const valores = valoresAgendamentoAgenda(agendamento, agenda);

  if (deveEnviarEmailAgendamento && emailDestinoRemarcacao) {
    await sendAppointmentCreatedEmail({
      empresaId,
      to: emailDestinoRemarcacao,
      agendamentoId: agendamento.id,
      contatoNome: contato?.nome || agendamento.nome_cliente || null,
      dataLabel: valores.agenda_data,
      horaLabel: valores.agenda_hora,
      inicioAt: agendamento.inicio_at,
      fimAt: agendamento.fim_at,
      tipo: "remarcacao",
    }).catch((emailError) =>
      console.error(
        "[APPOINTMENT_EMAIL] Erro ao enviar confirmacao de remarcacao:",
        emailError
      )
    );
  }

  await salvarVariaveisAutomacao({
    empresaId,
    execucao,
    valores,
    origem: "agenda_remarcar_agendamento",
    metadata: {
      agendamento_id: agendamento.id,
    },
  });

  await cancelarLembretesAgendamentoPendentes({
    empresaId,
    agendamentoId: agendamento.id,
  });

  await agendarLembretesAgendamento({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noId: no.id,
    noTitulo: no.titulo,
    numeroDestino,
    agendamento,
    agenda,
    contato,
    valores,
    config: configLembreteAgendamento,
    emailCliente: agendamento.email_cliente || agendamentoAtual?.email_cliente || null,
  });

  await salvarEstadoExecucaoAgenda({
    empresaId,
    execucaoId,
    metadataAtual,
    patch: {
      agenda_agendamento_id: agendamento.id,
      agenda_status: agendamento.status,
      agenda_slot_escolhido: null,
      variaveis: {
        ...(metadataAtual.variaveis || {}),
        ...valores,
      },
    },
  });

  const mensagemSucesso = String(config.mensagem_sucesso || config.mensagem || "").trim();

  if (mensagemSucesso) {
    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: substituirVariaveisAgenda(mensagemSucesso, valores),
      execucaoId,
      noId: no.id,
    });
  }

  await seguirParaProximoNo({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noAtualId: no.id,
    mensagemTexto: "remarcado",
    numeroDestino,
    runtimeCache,
  });
}

async function cancelarAgendamentoAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  no: any;
  numeroDestino: string;
  runtimeCache?: FluxoRuntimeCache;
}) {
  const { empresaId, conversaId, execucaoId, fluxoId, no, numeroDestino, runtimeCache, } =
    params;
  const config = no.configuracao_json || {};
  const { data: execucao } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("id, contato_id, metadata_json")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();
  const metadataAtual = execucao?.metadata_json || {};
  const agendamentoId = String(
    config.agendamento_id || metadataAtual.agenda_agendamento_id || ""
  ).trim();

  if (!execucao || !agendamentoId) {
    await seguirParaProximoNo({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId: no.id,
      mensagemTexto: "nao_encontrado",
      numeroDestino,
      runtimeCache,
    });

    return;
  }

  const statusFinal = config.status_final === "faltou" ? "faltou" : "cancelado";
  const { data: agendamentoAtual } = await supabaseAdmin
    .from("agenda_agendamentos")
    .select("metadata_json, email_cliente")
    .eq("id", agendamentoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();
  const metadataAgendamentoAtual = agendamentoAtual?.metadata_json || {};
  const contato = await obterContatoAutomacao(empresaId, execucao);
  const emailAgendamento = resolverEmailAgendamentoAutomacao({
    contato,
    metadata: metadataAtual,
    config,
  });
  const emailDestinoCancelamento =
    emailAgendamento.email ||
    normalizarEmailFluxo(agendamentoAtual?.email_cliente);
  const deveEnviarEmailAgendamento = config.enviar_email_agendamento !== false;

  const { data: agendamento, error } = await supabaseAdmin
    .from("agenda_agendamentos")
    .update({
      status: statusFinal,
      email_cliente:
        emailDestinoCancelamento || agendamentoAtual?.email_cliente || null,
      metadata_json: {
        ...metadataAgendamentoAtual,
        cancelado_por: "automacao",
        motivo: String(config.motivo || "").trim() || null,
        email_agendamento_origem: emailAgendamento.origem,
        email_agendamento_variavel: emailAgendamento.variavel,
        enviar_email_agendamento: deveEnviarEmailAgendamento,
      },
      updated_at: new Date().toISOString(),
    })
    .eq("id", agendamentoId)
    .eq("empresa_id", empresaId)
    .select("*")
    .single();

  if (error || !agendamento) {
    console.error("[AUTOMATION_ENGINE] Erro ao cancelar agendamento:", error);
    return;
  }

  await cancelarLembretesAgendamentoPendentes({
    empresaId,
    agendamentoId: agendamento.id,
  });

  await sincronizarAgendamentoGoogleCalendar({
    empresaId,
    agendamentoId: agendamento.id,
  }).catch((syncError) =>
    console.error("[GOOGLE_CALENDAR] Erro ao cancelar evento da automacao:", syncError)
  );

  const agenda = await obterAgendaAutomacao(empresaId, agendamento.agenda_id);
  const valores = {
    ...valoresAgendamentoAgenda(agendamento, agenda),
    agenda_cancelado_em: new Date().toISOString(),
    agenda_cancelamento_motivo: String(config.motivo || "").trim(),
  };
  const emailDestinoFinal =
    emailDestinoCancelamento || normalizarEmailFluxo(agendamento.email_cliente);

  if (deveEnviarEmailAgendamento && emailDestinoFinal) {
    await sendAppointmentCreatedEmail({
      empresaId,
      to: emailDestinoFinal,
      agendamentoId: agendamento.id,
      contatoNome: contato?.nome || agendamento.nome_cliente || null,
      dataLabel: valores.agenda_data,
      horaLabel: valores.agenda_hora,
      inicioAt: agendamento.inicio_at,
      fimAt: agendamento.fim_at,
      tipo: "cancelamento",
    }).catch((emailError) =>
      console.error(
        "[APPOINTMENT_EMAIL] Erro ao enviar confirmacao de cancelamento:",
        emailError
      )
    );
  }

  await salvarVariaveisAutomacao({
    empresaId,
    execucao,
    valores,
    origem: "agenda_cancelar_agendamento",
    metadata: {
      agendamento_id: agendamento.id,
    },
  });

  await salvarEstadoExecucaoAgenda({
    empresaId,
    execucaoId,
    metadataAtual,
    patch: {
      agenda_agendamento_id: agendamento.id,
      agenda_status: statusFinal,
      variaveis: {
        ...(metadataAtual.variaveis || {}),
        ...valores,
      },
    },
  });

  const mensagemSucesso = String(config.mensagem_sucesso || config.mensagem || "").trim();

  if (mensagemSucesso) {
    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: substituirVariaveisAgenda(mensagemSucesso, valores),
      execucaoId,
      noId: no.id,
    });
  }

  await seguirParaProximoNo({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noAtualId: no.id,
    mensagemTexto: statusFinal,
    numeroDestino,
    runtimeCache,
  });
}


async function registrarInterpretacaoArquivoAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucao: any;
  no: any;
  input: AutomationEngineInput;
  numeroDestino: string;
}) {
  const { empresaId, conversaId, execucao, no, input, numeroDestino } = params;

  const config = no.configuracao_json || {};
  const instrucaoIa = String(config.instrucao_ia || "").trim();
  const chave = String(config.salvar_variavel || "analise_arquivo").trim().toLowerCase();
  const maxTentativas = Math.max(1, Number(config.max_tentativas_invalidas || 3));

  const mensagemErro =
    String(config.mensagem_erro || "").trim() ||
    "Não consegui interpretar o arquivo. Envie uma imagem ou PDF legível.";

  const tipoMensagem = input.mensagemTipo;
  const mediaId = String(input.mediaId || "").trim();

  if (!["imagem", "documento"].includes(String(tipoMensagem)) || !mediaId) {
    const tentativa = await registrarTentativaBloco({
      empresaId,
      execucao,
      no,
      tipo: "resposta_invalida",
    });

    if (tentativa.excedeu) {
      return { ok: true, valido: false, excedeuTentativas: true };
    }

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemErro,
      execucaoId: execucao.id,
      noId: no.id,
    });

    return { ok: true, valido: false, excedeuTentativas: false };
  }

  try {
    const { data: conversationIntegration } = await supabaseAdmin
      .from("conversas")
      .select(
        `
        id,
        integracoes_whatsapp (
          id,
          token_ref,
          config_json
        )
      `
      )
      .eq("id", conversaId)
      .eq("empresa_id", empresaId)
      .maybeSingle();
    const mediaIntegration = Array.isArray(
      conversationIntegration?.integracoes_whatsapp
    )
      ? conversationIntegration.integracoes_whatsapp[0]
      : conversationIntegration?.integracoes_whatsapp;
    const accessToken = getWhatsAppAccessToken(
      mediaIntegration || {}
    );

    if (!accessToken) {
      throw new Error("WHATSAPP_ACCESS_TOKEN não configurado.");
    }

    const arquivo = await baixarMidiaWhatsapp({
      mediaId,
      accessToken,
    });

    const arquivoSalvo = await salvarArquivoAnaliseStorage({
      empresaId,
      execucaoId: execucao.id,
      noId: no.id,
      mediaId,
      buffer: arquivo.buffer,
      mimeType: arquivo.mimeType || input.mimeType || null,
    });

    const arquivoUrl = arquivoSalvo.signedUrl;

    const camposExtracao = Array.isArray(config.campos_extracao)
      ? config.campos_extracao
          .map((campo: any) => String(campo || "").trim())
          .filter(Boolean)
      : [];

    const resultado = await interpretarArquivoComIA({
      instrucao: instrucaoIa,
      arquivoUrl,
      mimeType: arquivo.mimeType || input.mimeType,
      camposExtracao,
      empresaId,
      metadata: {
        execucao_id: execucao.id,
        fluxo_id: execucao.fluxo_id,
        no_id: no.id,
        conversa_id: conversaId,
        contato_id: execucao.contato_id || null,
        media_id: mediaId,
      },
    });

    await supabaseAdmin.from("automacao_arquivo_analises").insert({
      empresa_id: empresaId,
      execucao_id: execucao.id,
      fluxo_id: execucao.fluxo_id,
      no_id: no.id,
      conversa_id: conversaId,
      contato_id: execucao.contato_id || null,
      tipo_arquivo: tipoMensagem,
      mime_type: arquivo.mimeType || input.mimeType || null,
      media_id: mediaId,
      arquivo_url: arquivoSalvo.storagePath,
      instrucao_ia: instrucaoIa,
      sucesso: resultado.sucesso === true,
      status: resultado.status || "erro",
      motivo: resultado.motivo || null,
      dados_extraidos: resultado.dados_extraidos || {},
      resultado_json: resultado,
    });

    await supabaseAdmin.from("automacao_variaveis").upsert(
      {
        empresa_id: empresaId,
        execucao_id: execucao.id,
        contato_id: execucao.contato_id,
        chave,
        valor: String(resultado.status || ""),
        metadata_json: {
          resultado,
          arquivo: {
            media_id: mediaId,
            mime_type: arquivo.mimeType || input.mimeType || null,
            arquivo_url: arquivoSalvo.storagePath,
          },
        },
        updated_at: new Date().toISOString(),
      },
      {
        onConflict: "empresa_id,execucao_id,chave",
      }
    );

    const motivoAnalise = String(resultado.motivo || "");
    const confiancaAnalise = String(resultado.confianca || "");
    const dadosExtraidos = resultado.dados_extraidos || {};

    const variaveisDaAnalise = [
      {
        empresa_id: empresaId,
        execucao_id: execucao.id,
        contato_id: execucao.contato_id,
        chave: `${chave}_motivo`,
        valor: motivoAnalise,
        metadata_json: {
          origem: "interpretar_arquivo_ia",
          variavel_pai: chave,
        },
        updated_at: new Date().toISOString(),
      },
      {
        empresa_id: empresaId,
        execucao_id: execucao.id,
        contato_id: execucao.contato_id,
        chave: `${chave}_confianca`,
        valor: confiancaAnalise,
        metadata_json: {
          origem: "interpretar_arquivo_ia",
          variavel_pai: chave,
        },
        updated_at: new Date().toISOString(),
      },
      ...Object.entries(dadosExtraidos).map(([campo, valor]) => ({
        empresa_id: empresaId,
        execucao_id: execucao.id,
        contato_id: execucao.contato_id,
        chave: `${chave}_${campo}`.toLowerCase(),
        valor: String(valor ?? ""),
        metadata_json: {
          origem: "interpretar_arquivo_ia",
          variavel_pai: chave,
          campo_extraido: campo,
        },
        updated_at: new Date().toISOString(),
      })),
    ];

    await supabaseAdmin.from("automacao_variaveis").upsert(variaveisDaAnalise, {
      onConflict: "empresa_id,execucao_id,chave",
    });

    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "arquivo_ia_interpretado",
      descricao: "Arquivo interpretado pela IA.",
      entrada: {
        instrucao_ia: instrucaoIa,
        media_id: mediaId,
        tipo_mensagem: tipoMensagem,
      },
      saida: resultado,
    });

    return {
      ok: true,
      valido: true,
      excedeuTentativas: false,
      status: resultado.status || (resultado.sucesso ? "aprovado" : "reprovado"),
      resultado,
    };
  } catch (error: any) {
    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "erro_interpretar_arquivo_ia",
      descricao: "Erro ao interpretar arquivo com IA.",
      entrada: {
        media_id: mediaId,
        instrucao_ia: instrucaoIa,
      },
      saida: {
        erro: error?.message || String(error),
      },
    });

    return {
      ok: true,
      valido: true,
      excedeuTentativas: false,
      status: "erro",
    };
  }
}

async function transferirArquivoIaSemConexaoErro(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  noAtualId: string;
  mensagemTexto?: string;
  numeroDestino: string;
  runtimeCache?: FluxoRuntimeCache;
  noAtual?: AutomacaoNo | null;
}) {
  const {
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noAtualId,
    mensagemTexto,
    numeroDestino,
    runtimeCache,
  } = params;

  if (normalizarTexto(String(mensagemTexto || "")) !== "erro") {
    return false;
  }

  let noAtual = params.noAtual || null;

  if (!noAtual && runtimeCache) {
    noAtual = runtimeCache.nosPorId.get(noAtualId) || null;
  }

  if (!noAtual) {
    const { data } = await supabaseAdmin
      .from("automacao_nos")
      .select("*")
      .eq("id", noAtualId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    noAtual = data || null;
  }

  if (noAtual?.tipo_no !== "interpretar_arquivo_ia") {
    return false;
  }

  const protocoloAtivo = await buscarOuCriarProtocoloAutomacao({
    empresaId,
    conversaId,
  });

  await enviarMensagemAutomacao({
    empresaId,
    conversaId,
    numeroDestino,
    conteudo: MENSAGEM_PADRAO_FALHA_ARQUIVO_IA,
    execucaoId,
    noId: noAtualId,
  });

  await supabaseAdmin
    .from("automacao_execucoes")
    .update({
      status: "finalizado",
      finished_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId);

  await supabaseAdmin
    .from("conversas")
    .update({
      status: "fila",
      setor_id: null,
      escopo_fila: "geral",
      responsavel_id: null,
      bot_ativo: false,
      aguardando_atendente: true,
      updated_at: new Date().toISOString(),
    })
    .eq("id", conversaId)
    .eq("empresa_id", empresaId);

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: noAtualId,
    tipoEvento: "arquivo_ia_erro_sem_conexao_transferido",
    descricao:
      "Bloco Interpretar arquivo IA retornou erro sem conexao configurada; conversa transferida para atendimento humano.",
    entrada: {
      mensagemTexto,
      bloco_tipo: noAtual.tipo_no,
    },
    saida: {
      mensagem: MENSAGEM_PADRAO_FALHA_ARQUIVO_IA,
      conversa_protocolo_id: protocoloAtivo.id,
    },
  });

  await registrarEventoRastreamentoFluxo({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noId: noAtualId,
    tipo: "fluxo_transferido_atendimento",
    metadata: {
      tipo_encerramento: "arquivo_ia_erro_sem_conexao",
      conversa_protocolo_id: protocoloAtivo.id,
    },
  });

  return true;
}

export async function executarAcaoExcessoTentativas(params: {
  empresaId: string;
  conversaId: string;
  execucao: any;
  no: any;
  numeroDestino: string;
  tipo: "resposta_invalida" | "sem_resposta";
}) {
  const { empresaId, conversaId, execucao, no, numeroDestino, tipo } = params;

  const config = no.configuracao_json || {};
  const mensagem =
    String(config.mensagem_excesso_tentativas || "").trim() ||
    "Não consegui continuar o atendimento automático. Vou te encaminhar para um atendente.";
  const escopoFilaExcessoTentativas =
    String(config.escopo_fila_excesso_tentativas || "").trim() === "geral"
      ? "geral"
      : "setor";
  const setorExcessoTentativas =
    escopoFilaExcessoTentativas === "geral"
      ? null
      : String(config.setor_excesso_tentativas || "").trim() || null;
  const acao = String(
    config.acao_excesso_tentativas || "transferir_atendimento"
  );

  if (mensagem) {
    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagem,
      execucaoId: execucao.id,
      noId: no.id,
    });
  }

  await registrarLog({
    empresaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    tipoEvento: "excesso_tentativas",
    descricao: `Cliente excedeu o limite de tentativas: ${tipo}.`,
    entrada: {
      tipo,
      acao,
      configuracao_json: config,
    },
    saida: {},
  });

  if (config.notificar_excesso_tentativas !== false) {
    const tituloNotificacao = "Excesso de tentativas no fluxo";
    const mensagemNotificacao =
      tipo === "sem_resposta"
        ? `O contato excedeu o limite de tentativas sem resposta no bloco "${no.titulo}".`
        : `O contato excedeu o limite de respostas inválidas no bloco "${no.titulo}".`;

    const { data: contato } = execucao?.contato_id
      ? await supabaseAdmin
          .from("contatos")
          .select("nome, telefone")
          .eq("id", execucao.contato_id)
          .eq("empresa_id", empresaId)
          .maybeSingle()
      : { data: null };

    const { data: fluxo } = await supabaseAdmin
      .from("automacao_fluxos")
      .select("nome")
      .eq("id", execucao.fluxo_id)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    const { data: setorDestino } = setorExcessoTentativas
      ? await supabaseAdmin
          .from("setores")
          .select("nome")
          .eq("id", setorExcessoTentativas)
          .eq("empresa_id", empresaId)
          .maybeSingle()
      : { data: null };

    await supabaseAdmin.from("notificacoes").insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      contato_id: execucao?.contato_id || null,
      automacao_execucao_id: execucao.id,
      automacao_fluxo_id: execucao.fluxo_id,
      automacao_no_id: no.id,
      tipo: "automacao",
      titulo: tituloNotificacao,
      mensagem: mensagemNotificacao,
      lida: false,
      metadata_json: {
        origem: "excesso_tentativas",
        tipo_tentativa: tipo,
        acao_executada: acao,
        bloco_titulo: no.titulo,
        bloco_tipo: no.tipo_no,
        setor_id: setorExcessoTentativas,
        estrategia_transferencia:
          config.estrategia_excesso_tentativas || "fila_setor",
        atendente_id: config.atendente_excesso_tentativas || null,
        notificar_email: config.notificar_email_excesso_tentativas !== false,
      },
    });

    if (config.notificar_email_excesso_tentativas !== false) {
      await sendAutomationNotificationEmail({
        empresaId,
        conversaId,
        titulo: tituloNotificacao,
        mensagem: mensagemNotificacao,
        fluxoNome: fluxo?.nome || null,
        blocoTitulo: no.titulo || null,
        blocoTipo: no.tipo_no || null,
        contatoNome: contato?.nome || null,
        contatoTelefone: contato?.telefone || numeroDestino || null,
        setorDestino: setorDestino?.nome || null,
        tipoNotificacao: "excesso_tentativas",
      });
    }
  }

  if (acao === "encerrar_fluxo") {
    const agora = new Date().toISOString();

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "finalizado",
        finished_at: agora,
        updated_at: agora,
      })
      .eq("id", execucao.id)
      .eq("empresa_id", empresaId);

    await supabaseAdmin
      .from("conversas")
      .update({
        status: "encerrado_aut",
        bot_ativo: false,
        aguardando_atendente: false,
        closed_at: agora,
        updated_at: agora,
      })
      .eq("id", conversaId)
      .eq("empresa_id", empresaId);

    const tipoEventoRastreamento: TipoEventoFluxoRastreamento =
      tipo === "sem_resposta"
        ? "fluxo_incompleto_timeout"
        : "fluxo_finalizado";

    await registrarEventoRastreamentoFluxo({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipo: tipoEventoRastreamento,
      resultado: tipo === "sem_resposta" ? null : "negativo",
      metadata: {
        tipo_encerramento: "excesso_tentativas",
        tipo_tentativa: tipo,
        acao_executada: acao,
      },
    });

    return;
  }

  if (acao === "reiniciar_fluxo") {
    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        no_atual_id: null,
        status: "finalizado",
        finished_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucao.id)
      .eq("empresa_id", empresaId);

    return;
  }

  const atribuicao = await resolverAtribuicaoTransferencia({
    empresaId,
    setorId: setorExcessoTentativas,
    escopoFila: escopoFilaExcessoTentativas,
    estrategia: config.estrategia_excesso_tentativas,
    atendenteId: config.atendente_excesso_tentativas,
    incluirAdministradores:
      config.incluir_administradores_excesso_tentativas,
  });
  const agora = new Date().toISOString();

  await supabaseAdmin
    .from("automacao_execucoes")
    .update({
      status: "finalizado",
      finished_at: agora,
      updated_at: agora,
    })
    .eq("id", execucao.id)
    .eq("empresa_id", empresaId);

  await supabaseAdmin
    .from("conversas")
    .update({
      status: atribuicao.responsavelId ? "em_atendimento" : "fila",
      setor_id: atribuicao.setorId,
      escopo_fila: atribuicao.escopoFila,
      responsavel_id: atribuicao.responsavelId,
      bot_ativo: false,
      aguardando_atendente: !atribuicao.responsavelId,
      updated_at: agora,
    })
    .eq("id", conversaId)
    .eq("empresa_id", empresaId);

  await registrarEventoRastreamentoFluxo({
    empresaId,
    conversaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    tipo: "fluxo_transferido_atendimento",
    metadata: {
      tipo_encerramento: "excesso_tentativas_transferencia",
      tipo_tentativa: tipo,
      acao_executada: acao,
      setor_id: setorExcessoTentativas,
      responsavel_id: atribuicao.responsavelId,
      estrategia_solicitada: atribuicao.estrategiaSolicitada,
      estrategia_aplicada: atribuicao.estrategiaAplicada,
      fallback_motivo: atribuicao.fallbackMotivo,
    },
  });
}

export async function registrarTentativaBloco(params: {
  empresaId: string;
  execucao: any;
  no: any;
  tipo: "resposta_invalida" | "sem_resposta";
}) {
  const { empresaId, execucao, no, tipo } = params;

  const metadataAtual = execucao.metadata_json || {};
  const tentativasBlocos = metadataAtual.tentativas_blocos || {};
  const tentativasDoNo = tentativasBlocos[no.id] || {};

  const quantidadeAtual = Number(tentativasDoNo[tipo] || 0);
  const novaQuantidade = quantidadeAtual + 1;

  const config = no.configuracao_json || {};

  const limite =
    tipo === "sem_resposta"
      ? Math.max(1, Number(config.max_tentativas_sem_resposta || 3))
      : Math.max(1, Number(config.max_tentativas_invalidas || 3));

  await supabaseAdmin
    .from("automacao_execucoes")
    .update({
      status: "aguardando",
      metadata_json: {
        ...metadataAtual,
        tentativas_blocos: {
          ...tentativasBlocos,
          [no.id]: {
            ...tentativasDoNo,
            [tipo]: novaQuantidade,
          },
        },
      },
      updated_at: new Date().toISOString(),
    })
    .eq("id", execucao.id)
    .eq("empresa_id", empresaId);

  return {
    quantidade: novaQuantidade,
    limite,
    excedeu: novaQuantidade >= limite,
  };
}

async function seguirParaProximoNo(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  noAtualId: string;
  mensagemTexto?: string;
  numeroDestino: string;
  runtimeCache?: FluxoRuntimeCache;
  permitirFallbackSempreAposValidacao?: boolean;
  intencaoFallbackInput?: AutomationEngineInput | null;
}) {
  const {
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noAtualId,
    mensagemTexto,
    numeroDestino,
    runtimeCache,
    permitirFallbackSempreAposValidacao = false,
    intencaoFallbackInput = null,
  } = params;

  let conexoes: any[] = [];

  if (runtimeCache) {
    conexoes = runtimeCache.conexoesPorOrigem.get(noAtualId) || [];
  } else {
    const { data, error } = await supabaseAdmin
      .from("automacao_conexoes")
      .select("*")
      .eq("empresa_id", empresaId)
      .eq("fluxo_id", fluxoId)
      .eq("no_origem_id", noAtualId)
      .eq("ativo", true)
      .order("ordem", { ascending: true });

    if (error) {
      console.error("[AUTOMATION] erro conexões", error);
      return;
    }

    conexoes = data || [];
  }

  if (!conexoes || conexoes.length === 0) {
    const transferiuArquivoIa = await transferirArquivoIaSemConexaoErro({
      empresaId,
      conversaId,
      execucaoId,
      fluxoId,
      noAtualId,
      mensagemTexto,
      numeroDestino,
      runtimeCache,
    });

    if (transferiuArquivoIa) return;

    await finalizarExecucao(execucaoId, empresaId);
    return;
  }

  let conexaoEscolhida = null;

  const conexoesComCondicaoDeResposta = conexoes.filter((conexao) =>
    condicaoPrecisaDeResposta(conexao.condicao_json)
  );

  const conexoesComIA = conexoes.filter(
    (conexao) => conexao.usar_ia === true
  );

  const conexoesSempre = conexoes.filter(
    (conexao) => conexao.condicao_json?.tipo === "sempre"
  );

  const conexoesSemCondicao = conexoes.filter(
    (conexao) => !conexao.condicao_json?.tipo
  );

  let noAtualParaResposta: AutomacaoNo | null =
    runtimeCache?.nosPorId.get(noAtualId) || null;

  if (
    mensagemTexto &&
    !noAtualParaResposta &&
    (conexoesComCondicaoDeResposta.length > 0 || conexoesComIA.length > 0)
  ) {
    const { data } = await supabaseAdmin
      .from("automacao_nos")
      .select("*")
      .eq("id", noAtualId)
      .eq("empresa_id", empresaId)
      .eq("fluxo_id", fluxoId)
      .maybeSingle();

    noAtualParaResposta = data || null;
  }

  const respostaInterativa = resolverRespostaInterativa(
    noAtualParaResposta,
    mensagemTexto
  );
  const candidatosResposta = respostaInterativa.candidatos;
  const mensagemParaInterpretacao =
    respostaInterativa.textoSemantico || String(mensagemTexto || "");

  if (
    mensagemTexto &&
    (conexoesComCondicaoDeResposta.length > 0 || conexoesComIA.length > 0)
  ) {
    conexaoEscolhida =
      conexoesComCondicaoDeResposta.find((conexao) =>
        condicaoCombinaComCandidatos(
          conexao.condicao_json,
          candidatosResposta
        )
      ) || null;

    if (!conexaoEscolhida) {
      if (conexoesComIA.length > 0) {
        try {
          const resultadoIA = await interpretarConexaoComIA({
            mensagemCliente: mensagemParaInterpretacao,
            conexoesDisponiveis: conexoesComIA.map((conexao) => ({
              id: conexao.id,
              nome:
                conexao.nome_conexao ||
                conexao.nome ||
                conexao.titulo ||
                "Conexão sem nome",
              descricao_ia: conexao.descricao_ia,
            })),
            empresaId,
            metadata: {
              execucao_id: execucaoId,
              fluxo_id: fluxoId,
              no_id: noAtualId,
            },
          });

          logOperacional("[IA CONEXÃO]", resultadoIA);

          const conexaoIA = conexoesComIA.find(
            (conexao) => conexao.id === resultadoIA.conexao_id
          );

          const CONFIANCA_MINIMA_IA = 0.7;

          if (conexaoIA && resultadoIA.confianca >= CONFIANCA_MINIMA_IA) {
            conexaoEscolhida = conexaoIA;

            await registrarLog({
              empresaId,
              execucaoId,
              fluxoId,
              noId: noAtualId,
              conexaoId: conexaoIA.id,
              tipoEvento: "ia_conexao_escolhida",
              descricao: "IA interpretou a resposta do cliente e escolheu uma conexão.",
              entrada: {
                mensagemTexto,
                mensagemInterpretada: mensagemParaInterpretacao,
                resposta_interativa: respostaInterativa,
                conexoes_avaliadas: conexoesComIA.map((c) => ({
                  id: c.id,
                  nome: c.nome_conexao || c.nome || c.titulo || null,
                  descricao_ia: c.descricao_ia,
                })),
              },
              saida: resultadoIA,
            });
          } else {
            await registrarLog({
              empresaId,
              execucaoId,
              fluxoId,
              noId: noAtualId,
              tipoEvento: "ia_conexao_baixa_confianca",
              descricao: "IA não escolheu uma conexão com confiança suficiente.",
              entrada: {
                mensagemTexto,
                mensagemInterpretada: mensagemParaInterpretacao,
                resposta_interativa: respostaInterativa,
              },
              saida: resultadoIA,
            });
          }
        } catch (iaError) {
          console.error("[AUTOMATION_ENGINE] Erro ao interpretar conexão com IA:", iaError);

          await registrarLog({
            empresaId,
            execucaoId,
            fluxoId,
            noId: noAtualId,
            tipoEvento: "erro_ia_conexao",
            descricao: "Erro ao chamar IA para interpretar conexão.",
            entrada: {
              mensagemTexto,
            },
            saida: {
              erro: iaError instanceof Error ? iaError.message : String(iaError),
            },
          });
        }
      }
    }

    if (
      !conexaoEscolhida &&
      permitirFallbackSempreAposValidacao &&
      conexoesSempre.length > 0
    ) {
      conexaoEscolhida = conexoesSempre[0];
    }

    if (!conexaoEscolhida) {
      const resultadoIntencaoFallback = intencaoFallbackInput
        ? await tentarIntencaoComoFallbackDeRespostaInvalida(
            intencaoFallbackInput
          )
        : null;

      if (resultadoIntencaoFallback?.correspondeu) {
        await registrarLog({
          empresaId,
          execucaoId,
          fluxoId,
          noId: noAtualId,
          tipoEvento: "resposta_invalida_interceptada_por_intencao",
          descricao:
            "A resposta seria inválida no nó atual, mas foi tratada por uma intenção antes da mensagem de erro.",
          entrada: {
            mensagemTexto,
            intencoes_executadas:
              resultadoIntencaoFallback.intencoesExecutadas || [],
          },
          saida: {
            tratada_por_intencao: true,
          },
        });

        return;
      }

      const { data: execucaoAtual } = await supabaseAdmin
        .from("automacao_execucoes")
        .select("*")
        .eq("id", execucaoId)
        .eq("empresa_id", empresaId)
        .maybeSingle();

      let noAtual = noAtualParaResposta;

      if (!noAtual) {
        const { data } = await supabaseAdmin
          .from("automacao_nos")
          .select("*")
          .eq("id", noAtualId)
          .eq("empresa_id", empresaId)
          .maybeSingle();

        noAtual = data || null;
      }

      if (execucaoAtual && noAtual) {
        const transferiuArquivoIa = await transferirArquivoIaSemConexaoErro({
          empresaId,
          conversaId,
          execucaoId,
          fluxoId,
          noAtualId,
          mensagemTexto,
          numeroDestino,
          runtimeCache,
          noAtual,
        });

        if (transferiuArquivoIa) return;

        const tentativa = await registrarTentativaBloco({
          empresaId,
          execucao: execucaoAtual,
          no: noAtual,
          tipo: "resposta_invalida",
        });

        if (tentativa.excedeu) {
          await executarAcaoExcessoTentativas({
            empresaId,
            conversaId,
            execucao: execucaoAtual,
            no: noAtual,
            numeroDestino,
            tipo: "resposta_invalida",
          });

          return;
        }
      }

      const mensagemRespostaInvalida =
        String(noAtual?.configuracao_json?.mensagem_erro || "").trim() ||
        (noAtual?.tipo_no === "pergunta_livre_ia"
          ? "Não consegui identificar a melhor opção. Pode responder de outro jeito?"
          : "Opção inválida. Por favor, escolha uma das opções disponíveis.");

      await enviarMensagemAutomacao({
        empresaId,
        conversaId,
        numeroDestino,
        conteudo: mensagemRespostaInvalida,
        execucaoId,
        noId: noAtualId,
      });

      await agendarTimeoutSemRespostaSeExistir({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: noAtualId,
        numeroDestino,
      });

      await agendarEncerramentoInatividadeFluxoSeAtivo({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noId: noAtualId,
        numeroDestino,
      });

      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId: noAtualId,
        tipoEvento: "resposta_invalida",
        descricao:
          "Cliente enviou uma resposta que não corresponde a nenhuma conexão.",
        entrada: {
          mensagemTexto,
          resposta_interativa: respostaInterativa,
          conexoes_avaliadas: [
            ...conexoesComCondicaoDeResposta,
            ...conexoesComIA.filter(
              (conexaoIA) =>
                !conexoesComCondicaoDeResposta.some(
                  (conexaoCondicao) => conexaoCondicao.id === conexaoIA.id
                )
            ),
          ].map((c) => ({
            id: c.id,
            condicao_json: c.condicao_json,
            usar_ia: c.usar_ia === true,
            descricao_ia: c.descricao_ia || null,
          })),
        },
        saida: {
          mensagem: mensagemRespostaInvalida,
        },
      });

      return;
    }
  }

  if (
    !conexaoEscolhida &&
    normalizarTexto(String(mensagemTexto || "")) === "erro"
  ) {
    const temConexaoErro = conexoes.some(
      (conexao) =>
        condicaoPrecisaDeResposta(conexao.condicao_json) &&
        condicaoCombinaComMensagem(conexao.condicao_json, "erro")
    );

    if (!temConexaoErro) {
      const transferiuArquivoIa = await transferirArquivoIaSemConexaoErro({
        empresaId,
        conversaId,
        execucaoId,
        fluxoId,
        noAtualId,
        mensagemTexto,
        numeroDestino,
        runtimeCache,
      });

      if (transferiuArquivoIa) return;
    }
  }

  if (!conexaoEscolhida && conexoesSempre.length > 0) {
    conexaoEscolhida = conexoesSempre[0];
  }

  if (!conexaoEscolhida && conexoesSemCondicao.length > 0) {
    conexaoEscolhida = conexoesSemCondicao[0];
  }

  if (!conexaoEscolhida) {
    await finalizarExecucao(execucaoId, empresaId);
    return;
  }

  let proximoNo: AutomacaoNo | null = null;

  if (runtimeCache) {
    proximoNo = runtimeCache.nosPorId.get(conexaoEscolhida.no_destino_id) || null;
  } else {
    const { data } = await supabaseAdmin
      .from("automacao_nos")
      .select("*")
      .eq("id", conexaoEscolhida.no_destino_id)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    proximoNo = data || null;
  }

  if (!proximoNo) return;

  const { data: execucaoAtualParaTransicao, error: buscarExecucaoError } =
    await supabaseAdmin
      .from("automacao_execucoes")
      .select("metadata_json")
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

  if (buscarExecucaoError || !execucaoAtualParaTransicao) {
    console.error("[AUTOMATION_ENGINE] Erro ao preparar transicao do fluxo:", {
      execucaoId,
      noAtualId,
      proximoNoId: proximoNo.id,
      error: buscarExecucaoError,
    });

    return;
  }

  const metadataAtual = execucaoAtualParaTransicao.metadata_json || {};
  const visitasNos = normalizarVisitasNos(metadataAtual);
  const tentativasBlocos = {
    ...(metadataAtual.tentativas_blocos || {}),
  };

  delete tentativasBlocos[noAtualId];

  const visitasNosAtualizadas = {
    ...visitasNos,
    [proximoNo.id]: (visitasNos[proximoNo.id] || 0) + 1,
  };

  const { data: transicaoAtualizada, error: atualizarTransicaoError } =
    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        no_atual_id: proximoNo.id,
        status: "rodando",
        metadata_json: {
          ...metadataAtual,
          tentativas_blocos: tentativasBlocos,
          visitas_nos: visitasNosAtualizadas,
        },
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId)
      .eq("no_atual_id", noAtualId)
      .select("id")
      .maybeSingle();

  if (atualizarTransicaoError) {
    console.error("[AUTOMATION_ENGINE] Erro ao atualizar transicao do fluxo:", {
      execucaoId,
      noAtualId,
      proximoNoId: proximoNo.id,
      error: atualizarTransicaoError,
    });

    return;
  }

  if (!transicaoAtualizada) {
    console.warn("[AUTOMATION_ENGINE] Transicao ja aplicada. Ignorando duplicado.", {
      execucaoId,
      noAtualId,
      proximoNoId: proximoNo.id,
    });

    return;
  }

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: noAtualId,
    conexaoId: conexaoEscolhida.id,
    tipoEvento: "conexao_seguida",
    descricao: "Motor seguiu para o próximo bloco.",
    entrada: {
      mensagemTexto,
      resposta_interativa: respostaInterativa,
      condicao_json: conexaoEscolhida.condicao_json,
    },
    saida: {
      proximo_no_id: proximoNo.id,
      proximo_tipo_no: proximoNo.tipo_no,
    },
  });

  await executarNo({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    no: proximoNo,
    mensagemTexto,
    numeroDestino,
    runtimeCache,
  });
}

async function registrarAvaliacaoAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucao: any;
  no: AutomacaoNo;
  mensagemTexto?: string;
  numeroDestino: string;
}) {
  const { empresaId, conversaId, execucao, no, mensagemTexto, numeroDestino } =
    params;

  const resposta = String(mensagemTexto || "").trim();
  const nota = Number(resposta);

  const notaMinima = Number(no.configuracao_json?.nota_minima || 1);
  const notaMaxima = Number(no.configuracao_json?.nota_maxima || 5);

  if (
    !Number.isInteger(nota) ||
    nota < notaMinima ||
    nota > notaMaxima
  ) {
    const mensagemErro =
      String(no.configuracao_json?.mensagem_erro || "").trim() ||
      `Por favor, responda com uma nota de ${notaMinima} a ${notaMaxima}.`;

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemErro,
      execucaoId: execucao.id,
      noId: no.id,
    });

    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "avaliacao_invalida",
      descricao: "Cliente enviou uma avaliação inválida.",
      entrada: { mensagemTexto },
      saida: { mensagemErro },
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });

    return {
      ok: true,
      status: "avaliacao_invalida",
      aguardando: true,
    };
  }

  const metadataExecucao = execucao.metadata_json || {};
  const agendaAgendamentoId =
    String(
      metadataExecucao.agenda_agendamento_id ||
        metadataExecucao?.variaveis?.agenda_agendamento_id ||
        ""
    ).trim() || null;

  const protocoloAtivo = await buscarOuCriarProtocoloAutomacao({
    empresaId,
    conversaId,
  });

  const { data: avaliacaoCriada, error } = await supabaseAdmin
    .from("atendimento_avaliacoes")
    .insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      contato_id: execucao.contato_id || null,
      conversa_protocolo_id: protocoloAtivo.id,
      automacao_execucao_id: execucao.id,
      automacao_fluxo_id: execucao.fluxo_id,
      automacao_no_id: no.id,
      agenda_agendamento_id: agendaAgendamentoId,
      numero_cliente: numeroDestino,
      protocolo: protocoloAtivo.protocolo,
      nota,
      origem: "automacao",
      metadata_json: {
        resposta_original: resposta,
        configuracao_no: no.configuracao_json || {},
        ...(agendaAgendamentoId
          ? {
              agenda_agendamento_id: agendaAgendamentoId,
              agenda_id: metadataExecucao.agenda_id || null,
              agenda_automacao_execucao_id:
                metadataExecucao.agenda_automacao_execucao_id || null,
            }
          : {}),
      },
    })
    .select("id")
    .single();

  if (error) {
    console.error("[AUTOMATION_ENGINE] Erro ao registrar avaliação:", error);

    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "erro_registrar_avaliacao",
      descricao: "Erro ao salvar avaliação no banco.",
      entrada: { mensagemTexto },
      saida: { error: error.message },
    });

    await agendarEncerramentoInatividadeFluxoSeAtivo({
      empresaId,
      conversaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      numeroDestino,
    });

    return {
      ok: false,
      error: "Erro ao registrar avaliação.",
    };
  }

  await registrarLog({
    empresaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    tipoEvento: "avaliacao_registrada",
    descricao: "Avaliação registrada com sucesso.",
    entrada: { mensagemTexto },
    saida: { nota, protocolo: protocoloAtivo.protocolo },
  });

  const solicitarComentario =
    no.configuracao_json?.solicitar_comentario === true;

  if (solicitarComentario && avaliacaoCriada?.id) {
    const mensagemComentario =
      String(no.configuracao_json?.mensagem_comentario || "").trim() ||
      "Obrigado! Agora escreva um comentário sobre seu atendimento.";

    await enviarMensagemAutomacao({
      empresaId,
      conversaId,
      numeroDestino,
      conteudo: mensagemComentario,
      execucaoId: execucao.id,
      noId: no.id,
    });

    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        status: "aguardando",
        no_atual_id: no.id,
        metadata_json: {
          ...(execucao.metadata_json || {}),
          avaliacao_pendente_comentario: true,
          avaliacao_id: avaliacaoCriada.id,
        },
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucao.id)
      .eq("empresa_id", empresaId);

    await registrarLog({
      empresaId,
      execucaoId: execucao.id,
      fluxoId: execucao.fluxo_id,
      noId: no.id,
      tipoEvento: "avaliacao_comentario_solicitado",
      descricao: "Mensagem solicitando comentário da avaliação enviada ao cliente.",
      entrada: no.configuracao_json,
      saida: {
        avaliacao_id: avaliacaoCriada.id,
        mensagemComentario,
      },
    });

    return {
      ok: true,
      status: "aguardando_comentario_avaliacao",
      aguardandoComentario: true,
    };
  }

  return {
    ok: true,
    status: "avaliacao_registrada",
  };
}

async function registrarComentarioAvaliacaoAutomacao(params: {
  empresaId: string;
  conversaId: string;
  execucao: any;
  no: AutomacaoNo;
  mensagemTexto?: string;
  numeroDestino: string;
}) {
  const { empresaId, execucao, no, mensagemTexto } = params;

  const comentario = String(mensagemTexto || "").trim();
  const metadataExecucao = execucao.metadata_json || {};
  const avaliacaoId = metadataExecucao.avaliacao_id;

  if (!avaliacaoId) {
    return {
      ok: false,
      error: "Avaliação pendente não encontrada.",
    };
  }

  const { data: avaliacaoAtual, error: avaliacaoAtualError } =
    await supabaseAdmin
      .from("atendimento_avaliacoes")
      .select("metadata_json")
      .eq("id", avaliacaoId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

  if (avaliacaoAtualError) {
    console.warn(
      "[AUTOMATION_ENGINE] Não foi possível carregar metadata anterior da avaliação:",
      avaliacaoAtualError
    );
  }

  const { error } = await supabaseAdmin
    .from("atendimento_avaliacoes")
    .update({
      comentario,
      metadata_json: {
        ...(avaliacaoAtual?.metadata_json || {}),
        comentario_original: comentario,
        comentario_registrado_em: new Date().toISOString(),
      },
    })
    .eq("id", avaliacaoId)
    .eq("empresa_id", empresaId);

  if (error) {
    console.error("[AUTOMATION_ENGINE] Erro ao registrar comentário da avaliação:", error);

    return {
      ok: false,
      error: "Erro ao registrar comentário da avaliação.",
    };
  }

  await supabaseAdmin
    .from("automacao_execucoes")
    .update({
      metadata_json: {
        ...(metadataExecucao || {}),
        avaliacao_pendente_comentario: false,
        avaliacao_comentario_registrado: true,
      },
      updated_at: new Date().toISOString(),
    })
    .eq("id", execucao.id)
    .eq("empresa_id", empresaId);

  await registrarLog({
    empresaId,
    execucaoId: execucao.id,
    fluxoId: execucao.fluxo_id,
    noId: no.id,
    tipoEvento: "avaliacao_comentario_registrado",
    descricao: "Comentário da avaliação registrado com sucesso.",
    entrada: {
      mensagemTexto,
      avaliacaoId,
    },
    saida: {
      comentario,
    },
  });

  return {
    ok: true,
    status: "comentario_avaliacao_registrado",
  };
}

async function agendarTimeoutSemRespostaSeExistir(params: {
  empresaId: string;
  conversaId: string;
  execucaoId: string;
  fluxoId: string;
  noId: string;
  numeroDestino: string;
}) {
  const { empresaId, conversaId, execucaoId, fluxoId, noId, numeroDestino } =
    params;

  logOperacional("[AUTOMATION_TIMEOUT] Verificando timeout", {
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    noId,
  });

  const { data: conexoesTimeout, error } = await supabaseAdmin
    .from("automacao_conexoes")
    .select("*")
    .eq("empresa_id", empresaId)
    .eq("fluxo_id", fluxoId)
    .eq("no_origem_id", noId)
    .eq("ativo", true)
    .eq("condicao_json->>tipo", "timeout_sem_resposta");

  if (error) {
    console.error("[AUTOMATION_ENGINE] Erro ao buscar conexão timeout:", error);
    return false;
  }

  logOperacional("[AUTOMATION_TIMEOUT] Conexões encontradas", {
    quantidade: conexoesTimeout?.length || 0,
    conexoesTimeout,
  });

  if (!conexoesTimeout || conexoesTimeout.length === 0) {
    return false;
  }

  await cancelarAgendamentosTimeoutPendentes({
    empresaId,
    execucaoId,
    noId,
  });

  let timeoutAgendado = false;

  for (const conexaoTimeout of conexoesTimeout) {
    const timeoutSegundos = Number(
      conexaoTimeout.condicao_json?.timeout_segundos || 0
    );

    if (!Number.isFinite(timeoutSegundos) || timeoutSegundos <= 0) {
      continue;
    }

    if (timeoutSegundos < 300) {
      continue;
    }

    if (timeoutSegundos > 79200) {
      await registrarLog({
        empresaId,
        execucaoId,
        fluxoId,
        noId,
        conexaoId: conexaoTimeout.id,
        tipoEvento: "timeout_nao_agendado_janela_22h",
        descricao:
          "Timeout não agendado porque ultrapassa a janela segura de 22 horas do WhatsApp.",
        entrada: conexaoTimeout.condicao_json,
        saida: {},
      });

      continue;
    }

    const executarEm = new Date(
      Date.now() + timeoutSegundos * 1000
    ).toISOString();

    const { error: insertError } = await supabaseAdmin
      .from("automacao_agendamentos")
      .insert({
        empresa_id: empresaId,
        execucao_id: execucaoId,
        fluxo_id: fluxoId,
        no_id: noId,
        tipo_agendamento: "timeout_sem_resposta",
        executar_em: executarEm,
        status: "pendente",
        payload_json: {
          conversa_id: conversaId,
          numero_destino: numeroDestino,
          conexao_id: conexaoTimeout.id,
          no_origem_id: noId,
          no_destino_id: conexaoTimeout.no_destino_id,
          timeout_segundos: timeoutSegundos,
          condicao_json: conexaoTimeout.condicao_json,
        },
      });

    if (insertError) {
      console.error(
        "[AUTOMATION_ENGINE] Erro ao criar agendamento timeout:",
        insertError
      );

      continue;
    }

    timeoutAgendado = true;

    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId,
      noId,
      conexaoId: conexaoTimeout.id,
      tipoEvento: "timeout_sem_resposta_agendado",
      descricao: "Timeout sem resposta agendado com sucesso.",
      entrada: conexaoTimeout.condicao_json,
      saida: {
        executar_em: executarEm,
        no_destino_id: conexaoTimeout.no_destino_id,
      },
    });
  }

  return timeoutAgendado;
}


async function cancelarAgendamentosTimeoutPendentes(params: {
  empresaId: string;
  execucaoId: string;
  noId: string;
}) {
  const { empresaId, execucaoId, noId } = params;

  const { error } = await supabaseAdmin
    .from("automacao_agendamentos")
    .update({
      status: "cancelado",
    })
    .eq("empresa_id", empresaId)
    .eq("execucao_id", execucaoId)
    .eq("no_id", noId)
    .eq("tipo_agendamento", "timeout_sem_resposta")
    .eq("status", "pendente");

  if (error) {
    console.error("[AUTOMATION_ENGINE] Erro ao cancelar timeout pendente:", error);
  }
}


export async function processarTimeoutSemRespostaAgendado(params: {
  empresaId: string;
  agendamentoId: string;
}) {
  const { empresaId, agendamentoId } = params;

  const { data: agendamento, error: agendamentoError } = await supabaseAdmin
    .from("automacao_agendamentos")
    .select("*")
    .eq("id", agendamentoId)
    .eq("empresa_id", empresaId)
    .eq("tipo_agendamento", "timeout_sem_resposta")
    .eq("status", "pendente")
    .maybeSingle();

  if (agendamentoError) {
    console.error("[AUTOMATION_TIMEOUT] Erro ao buscar agendamento:", agendamentoError);
    return { ok: false, error: "Erro ao buscar agendamento de timeout." };
  }

  if (!agendamento) {
    return { ok: true, status: "agendamento_nao_encontrado_ou_ja_processado" };
  }

  const payload = agendamento.payload_json || {};
  const execucaoId = agendamento.execucao_id;
  const fluxoId = agendamento.fluxo_id;
  const noOrigemId = String(payload.no_origem_id || agendamento.no_id || "");
  const noDestinoId = String(payload.no_destino_id || "");
  const conversaId = String(payload.conversa_id || "");
  const numeroDestino = String(payload.numero_destino || "");

  if (!execucaoId || !fluxoId || !noOrigemId || !noDestinoId || !conversaId) {
    await supabaseAdmin
      .from("automacao_agendamentos")
      .update({
        status: "erro",
        updated_at: new Date().toISOString(),
        payload_json: {
          ...payload,
          erro: "Payload incompleto para timeout sem resposta.",
        },
      })
      .eq("id", agendamentoId)
      .eq("empresa_id", empresaId);

    return { ok: false, error: "Payload incompleto para timeout sem resposta." };
  }

  const { data: execucaoAtual, error: execucaoError } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("*")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (execucaoError || !execucaoAtual) {
    await supabaseAdmin
      .from("automacao_agendamentos")
      .update({
        status: "cancelado",
        updated_at: new Date().toISOString(),
      })
      .eq("id", agendamentoId)
      .eq("empresa_id", empresaId);

    return { ok: true, status: "execucao_nao_encontrada" };
  }

  const execucaoAindaEstaAguardandoMesmoNo =
    execucaoAtual.status === "aguardando" &&
    execucaoAtual.no_atual_id === noOrigemId;

  if (!execucaoAindaEstaAguardandoMesmoNo) {
    await supabaseAdmin
      .from("automacao_agendamentos")
      .update({
        status: "cancelado",
        updated_at: new Date().toISOString(),
      })
      .eq("id", agendamentoId)
      .eq("empresa_id", empresaId);

    return { ok: true, status: "timeout_ignorado_execucao_avancou" };
  }

  const { data: proximoNo, error: proximoNoError } = await supabaseAdmin
    .from("automacao_nos")
    .select("*")
    .eq("id", noDestinoId)
    .eq("empresa_id", empresaId)
    .eq("ativo", true)
    .maybeSingle();

  if (proximoNoError || !proximoNo) {
    await supabaseAdmin
      .from("automacao_agendamentos")
      .update({
        status: "erro",
        updated_at: new Date().toISOString(),
        payload_json: {
          ...payload,
          erro: "Bloco de destino do timeout não encontrado.",
        },
      })
      .eq("id", agendamentoId)
      .eq("empresa_id", empresaId);

    return { ok: false, error: "Bloco de destino do timeout não encontrado." };
  }

  const metadataAtual = execucaoAtual.metadata_json || {};
  const visitasNos = normalizarVisitasNos(metadataAtual);

  const visitasNosAtualizadas = {
    ...visitasNos,
    [proximoNo.id]: (visitasNos[proximoNo.id] || 0) + 1,
  };

  const { data: transicaoAtualizada, error: transicaoError } =
    await supabaseAdmin
      .from("automacao_execucoes")
      .update({
        no_atual_id: proximoNo.id,
        status: "rodando",
        metadata_json: {
          ...metadataAtual,
          visitas_nos: visitasNosAtualizadas,
          timeout_sem_resposta: {
            no_origem_id: noOrigemId,
            no_destino_id: noDestinoId,
            agendamento_id: agendamentoId,
            executado_em: new Date().toISOString(),
          },
        },
        updated_at: new Date().toISOString(),
      })
      .eq("id", execucaoId)
      .eq("empresa_id", empresaId)
      .eq("status", "aguardando")
      .eq("no_atual_id", noOrigemId)
      .select("id")
      .maybeSingle();

  if (transicaoError || !transicaoAtualizada) {
    await supabaseAdmin
      .from("automacao_agendamentos")
      .update({
        status: "cancelado",
        updated_at: new Date().toISOString(),
      })
      .eq("id", agendamentoId)
      .eq("empresa_id", empresaId);

    return { ok: true, status: "timeout_ignorado_transicao_ja_aplicada" };
  }

  await supabaseAdmin
    .from("automacao_agendamentos")
    .update({
      status: "executado",
      updated_at: new Date().toISOString(),
    })
    .eq("id", agendamentoId)
    .eq("empresa_id", empresaId);

  await registrarLog({
    empresaId,
    execucaoId,
    fluxoId,
    noId: noOrigemId,
    conexaoId: payload.conexao_id || null,
    tipoEvento: "timeout_sem_resposta_executado",
    descricao: "Contato não respondeu no tempo configurado; motor seguiu pela conexão de timeout.",
    entrada: payload,
    saida: {
      proximo_no_id: proximoNo.id,
      proximo_tipo_no: proximoNo.tipo_no,
    },
  });

  const runtimeCache = await carregarFluxoRuntimeCache({
    empresaId,
    fluxoId,
  });

  await executarNo({
    empresaId,
    conversaId,
    execucaoId,
    fluxoId,
    no: proximoNo,
    mensagemTexto: "",
    numeroDestino,
    runtimeCache,
  });

  return { ok: true, status: "timeout_processado" };
}

async function finalizarExecucao(execucaoId: string, empresaId: string) {
  const agora = new Date().toISOString();

  const { data: execucao } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("conversa_id")
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  await supabaseAdmin
    .from("automacao_execucoes")
    .update({
      status: "finalizado",
      finished_at: agora,
      updated_at: agora,
    })
    .eq("id", execucaoId)
    .eq("empresa_id", empresaId);

  if (execucao?.conversa_id) {
    await supabaseAdmin
      .from("conversas")
      .update({
        status: "encerrado_aut",
        bot_ativo: false,
        aguardando_atendente: false,
        closed_at: agora,
        updated_at: agora,
      })
      .eq("id", execucao.conversa_id)
      .eq("empresa_id", empresaId)
      .eq("status", "bot");
  }
}

async function registrarLog(params: {
  empresaId: string;
  execucaoId: string;
  fluxoId?: string | null;
  noId?: string;
  conexaoId?: string;
  tipoEvento: string;
  descricao: string;
  entrada: Record<string, any>;
  saida: Record<string, any>;
}) {
  await supabaseAdmin.from("automacao_execucao_logs").insert({
    empresa_id: params.empresaId,
    execucao_id: params.execucaoId,
    fluxo_id: params.fluxoId || null,
    no_id: params.noId || null,
    conexao_id: params.conexaoId || null,
    tipo_evento: params.tipoEvento,
    descricao: params.descricao,
    entrada_json: params.entrada,
    saida_json: params.saida,
  });
}

export async function enviarMensagemAutomacao(params: {
  empresaId: string;
  conversaId: string;
  numeroDestino: string;
  conteudo: string;
  execucaoId: string;
  noId: string;
}) {
  const { empresaId, conversaId, numeroDestino, execucaoId, noId } =
    params;

  const inicioEnvioAutomacao = Date.now();

  let conteudo = params.conteudo;

  const conteudoComVariaveis = await substituirVariaveisMensagem({
    empresaId,
    execucaoId,
    texto: conteudo,
  });

  const validacaoExecucao = await validarExecucaoAutomacaoAtiva({
    empresaId,
    conversaId,
    execucaoId,
  });

  if (!validacaoExecucao.ok) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId: "",
      noId,
      tipoEvento: "envio_texto_bloqueado_execucao_inativa",
      descricao:
        "Mensagem automática não enviada porque a execução foi cancelada ou a conversa foi assumida.",
      entrada: {
        motivo: validacaoExecucao.motivo,
        conteudo,
      },
      saida: {},
    });

    return {
      ok: false,
      status: null,
      status_envio: "cancelado",
      messageId: null,
      erro: validacaoExecucao.motivo,
    };
  }

  perf("SEND / substituir variáveis", inicioEnvioAutomacao, {
    conversaId,
    noId,
  });

  const inicioBuscarConversaEnvio = Date.now();

  const { data: conversa, error: conversaError } = await supabaseAdmin
    .from("conversas")
    .select(
      `
      id,
      empresa_id,
      integracao_whatsapp_id,
      integracoes_whatsapp (
        id,
        phone_number_id,
        token_ref,
        config_json,
        status
      )
    `
    )
    .eq("id", conversaId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (conversaError || !conversa) {
    throw new Error("Conversa não encontrada para envio da automação.");
  }

  perf("SEND / buscar conversa e integração", inicioBuscarConversaEnvio, {
    conversaId,
  });

  const integracao = Array.isArray(conversa.integracoes_whatsapp)
    ? conversa.integracoes_whatsapp[0]
    : conversa.integracoes_whatsapp;

  // Conversas historicas podem ficar sem integracao apos a desconexao.
  // Nunca acessar phone_number_id de uma relacao nula ou usar outro numero.
  const phoneNumberId = String(integracao?.phone_number_id || "").trim();
  const integracaoAtiva = integracao?.status === "ativa";
  if (!integracaoAtiva || !phoneNumberId) {
    const motivo = !integracao
      ? "Conversa sem integração WhatsApp ativa. Envio automático não realizado."
      : integracao.status !== "ativa"
        ? "Integração WhatsApp inativa. Envio automático não realizado."
        : "Integração WhatsApp sem identificação do número. Envio não realizado.";

    await registrarLog({
      empresaId,
      execucaoId,
      noId,
      tipoEvento: "envio_texto_bloqueado_integracao_indisponivel",
      descricao: motivo,
      entrada: {
        conversa_id: conversaId,
        integracao_whatsapp_id: conversa.integracao_whatsapp_id,
        status_integracao: integracao?.status || null,
      },
      saida: { enviado: false },
    });

    return {
      ok: false,
      status: null,
      status_envio: "cancelado",
      messageId: null,
      erro: motivo,
    };
  }

  const accessToken = getWhatsAppAccessToken(integracao);
  if (!accessToken) {
    throw new Error("Token da integração WhatsApp indisponível para o envio automático.");
  }

  const inicioJanela24h = Date.now();

  const permissaoEnvio = await canSendFreeformWhatsAppMessage({
    conversaId,
  });

  perf("SEND / verificar janela 24h", inicioJanela24h, {
    podeEnviar: permissaoEnvio.podeEnviarMensagemLivre,
  });

  if (!permissaoEnvio.podeEnviarMensagemLivre) {
    await supabaseAdmin.from("mensagens").insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      remetente_tipo: "sistema",
      conteudo:
        permissaoEnvio.motivoBloqueio ||
        "Mensagem automática não enviada: janela de 24 horas encerrada.",
      tipo_mensagem: "texto",
      origem: "automatica",
      status_envio: "falha",
      automacao_execucao_id: execucaoId,
      automacao_no_id: noId,
      metadata_json: {
        motivo: "janela_24h_encerrada",
      },
    });

    return {
      ok: false,
      status: null,
      status_envio: "falha",
      messageId: null,
      metaResponse: null,
      erro:
        permissaoEnvio.motivoBloqueio ||
        "Janela de 24 horas encerrada para mensagem livre.",
    };
  }

  const gatePagamentoMeta = await reservarEnvioAposCooldownPagamentoMeta({
    empresaId,
    integracaoId: integracao?.id || conversa.integracao_whatsapp_id,
  });

  if (!gatePagamentoMeta.permitido) {
    return resultadoCooldownPagamentoMeta(gatePagamentoMeta);
  }

  const inicioMeta = Date.now();

  if (await envioAutomaticoEstaBloqueado({ empresaId, conversaId })) {
    return { ok: false, status: null, status_envio: "cancelado",
      messageId: null, erro: MOTIVO_ENVIO_AUTOMATICO_BLOQUEADO_130403 };
  }

  const envio = await sendWhatsAppTextMessage({
    phoneNumberId,
    accessToken,
    to: numeroDestino,
    body: conteudoComVariaveis,
  });

  const resultadoPagamentoMeta =
    await finalizarTentativaCooldownPagamentoMeta({
      empresaId,
      integracaoId: integracao?.id || conversa.integracao_whatsapp_id,
      gate: gatePagamentoMeta,
      ok: envio.ok,
      metaResponse: envio.raw,
      erro: envio.error,
      messageId: envio.messageId,
    });

  perf("SEND / Meta WhatsApp API", inicioMeta, {
    ok: envio.ok,
    status: envio.status,
    messageId: envio.messageId,
  });

  const protocoloAtivo = await buscarOuCriarProtocoloAutomacao({
    empresaId,
    conversaId,
  });

  const inicioSalvarMensagemBot = Date.now();

  const { data: mensagemSalva, error: mensagemError } = await supabaseAdmin
    .from("mensagens")
    .insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      conversa_protocolo_id: protocoloAtivo.id,
      remetente_tipo: "bot",
      conteudo: conteudoComVariaveis,
      tipo_mensagem: "texto",
      origem: "automatica",
      status_envio: envio.ok ? "enviada" : "falha",
      mensagem_externa_id: envio.messageId,
      automacao_execucao_id: execucaoId,
      automacao_no_id: noId,
      metadata_json: {
        meta_response: envio.raw,
        erro: envio.error,
      },
    })
    .select("*")
    .single();

  if (mensagemError) {
    throw new Error(`Erro ao salvar mensagem da automação: ${mensagemError.message}`);
  }

  perf("SEND / salvar mensagem bot no banco", inicioSalvarMensagemBot, {
    mensagemId: mensagemSalva?.id,
  });

  perf("SEND / total enviar mensagem automação", inicioEnvioAutomacao, {
    ok: envio.ok,
    mensagemId: mensagemSalva?.id,
  });

  if (mensagemSalva?.id) {
    await publicarMensagemEnviadaRegistrada({
      empresaId,
      conversaId,
      mensagemId: mensagemSalva.id,
    });
  }

  return {
    ok: envio.ok,
    status: envio.status,
    status_envio: envio.ok ? "enviada" : "falha",
    messageId: envio.messageId,
    metaResponse: envio.raw,
    erro: envio.error,
    mensagemId: mensagemSalva?.id,
    ...resultadoPagamentoMeta,
  };
}

async function enviarBotoesAutomacao({
  empresaId,
  conversaId,
  numeroDestino,
  mensagem,
  botoes,
  execucaoId,
  noId,
}: {
  empresaId: string;
  conversaId: string;
  numeroDestino: string;
  mensagem: string;
  botoes: { id: string; titulo: string }[];
  execucaoId: string;
  noId: string;
}) {
  const mensagemComVariaveis = await substituirVariaveisMensagem({
    empresaId,
    execucaoId,
    texto: mensagem,
  });

  const validacaoExecucao = await validarExecucaoAutomacaoAtiva({
    empresaId,
    conversaId,
    execucaoId,
  });

  if (!validacaoExecucao.ok) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId: "",
      noId,
      tipoEvento: "envio_botoes_bloqueado_execucao_inativa",
      descricao:
        "Botões não enviados porque a execução foi cancelada ou a conversa foi assumida.",
      entrada: {
        motivo: validacaoExecucao.motivo,
        mensagem,
        botoes,
      },
      saida: {},
    });

    return {
      ok: false,
      status: null,
      status_envio: "cancelado",
      messageId: null,
      erro: validacaoExecucao.motivo,
    };
  }

    const { data: conversa, error: conversaError } = await supabaseAdmin
      .from("conversas")
      .select(
        `
        id,
        empresa_id,
        integracao_whatsapp_id,
        integracoes_whatsapp (
          id,
          phone_number_id,
          token_ref,
          config_json,
          status
        )
      `
      )
      .eq("id", conversaId)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    if (conversaError || !conversa) {
      throw new Error("Conversa não encontrada para envio dos botões da automação.");
    }

    const integracao = Array.isArray(conversa.integracoes_whatsapp)
      ? conversa.integracoes_whatsapp[0]
      : conversa.integracoes_whatsapp;

    const phoneNumberId =
      integracao?.phone_number_id || process.env.WHATSAPP_PHONE_NUMBER_ID || "";

    const accessToken = getWhatsAppAccessToken(integracao || {});

    if (!phoneNumberId) {
      throw new Error("WHATSAPP_PHONE_NUMBER_ID não configurado.");
    }

    if (!accessToken) {
      throw new Error("WHATSAPP_ACCESS_TOKEN não configurado.");
    }

  const gatePagamentoMeta = await reservarEnvioAposCooldownPagamentoMeta({
    empresaId,
    integracaoId: integracao?.id || conversa.integracao_whatsapp_id,
  });

  if (!gatePagamentoMeta.permitido) {
    return resultadoCooldownPagamentoMeta(gatePagamentoMeta);
  }

  const body = {
    messaging_product: "whatsapp",
    to: numeroDestino,
    type: "interactive",
    interactive: {
      type: "button",
      body: {
        text: mensagemComVariaveis,
      },
      action: {
        buttons: botoes.slice(0, 3).map((botao) => ({
          type: "reply",
          reply: {
            id: botao.id,
            title: botao.titulo,
          },
        })),
      },
    },
  };

  const response = await fetch(
    `https://graph.facebook.com/v20.0/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  const json = await response.json();

  const mensagemExternaId = json?.messages?.[0]?.id || null;
  const resultadoPagamentoMeta =
    await finalizarTentativaCooldownPagamentoMeta({
      empresaId,
      integracaoId: integracao?.id || conversa.integracao_whatsapp_id,
      gate: gatePagamentoMeta,
      ok: response.ok,
      metaResponse: json,
      erro: response.ok ? null : json,
      messageId: mensagemExternaId,
    });

  const protocoloAtivo = await buscarOuCriarProtocoloAutomacao({
    empresaId,
    conversaId,
  });

  const { data: mensagemSalva, error: insertMensagemError } = await supabaseAdmin
    .from("mensagens")
    .insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      conversa_protocolo_id: protocoloAtivo.id,
      remetente_tipo: "bot",
      remetente_id: null,
      conteudo: mensagemComVariaveis,
      tipo_mensagem: "botao",
      origem: "automatica",
      status_envio: response.ok ? "enviada" : "falha",
      mensagem_externa_id: mensagemExternaId,
      automacao_execucao_id: execucaoId,
      automacao_no_id: noId,
      metadata_json: {
        botoes,
        meta_response: json,
        erro: response.ok ? null : json,
      },
    })
    .select("*")
    .single();

  if (insertMensagemError) {
    const insertMensagemErrorTexto = (
      `Erro ao salvar mensagem de botao da automacao: ${insertMensagemError.message}`
    );
    console.error(
      "[AUTOMATION_ENGINE] Erro ao salvar mensagem de botão:",
      insertMensagemError
    );
    throw new Error(insertMensagemErrorTexto);
  }

  if (mensagemSalva?.id) {
    await publicarMensagemEnviadaRegistrada({
      empresaId,
      conversaId,
      mensagemId: mensagemSalva.id,
    });
  }

  return {
    ok: response.ok,
    status: response.status,
    status_envio: response.ok ? "enviada" : "falha",
    messageId: mensagemExternaId,
    metaResponse: json,
    erro: response.ok ? null : json,
    mensagemId: mensagemSalva?.id,
    ...resultadoPagamentoMeta,
  };
}

async function enviarBotaoRedirectAutomacao({
  empresaId,
  conversaId,
  numeroDestino,
  mensagem,
  botaoTexto,
  url,
  execucaoId,
  noId,
}: {
  empresaId: string;
  conversaId: string;
  numeroDestino: string;
  mensagem: string;
  botaoTexto: string;
  url: string;
  execucaoId: string;
  noId: string;
}) {
  const [mensagemComVariaveis, botaoTextoComVariaveis, urlComVariaveis] =
    await Promise.all([
      substituirVariaveisMensagem({
        empresaId,
        execucaoId,
        texto: mensagem,
      }),
      substituirVariaveisMensagem({
        empresaId,
        execucaoId,
        texto: botaoTexto,
      }),
      substituirVariaveisMensagem({
        empresaId,
        execucaoId,
        texto: url,
      }),
    ]);

  const validacaoExecucao = await validarExecucaoAutomacaoAtiva({
    empresaId,
    conversaId,
    execucaoId,
  });

  if (!validacaoExecucao.ok) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId: "",
      noId,
      tipoEvento: "envio_botao_redirect_bloqueado_execucao_inativa",
      descricao:
        "Botão redirect não enviado porque a execução foi cancelada ou a conversa foi assumida.",
      entrada: {
        motivo: validacaoExecucao.motivo,
        mensagem,
        botaoTexto,
        url,
      },
      saida: {},
    });

    return {
      ok: false,
      status: null,
      status_envio: "cancelado",
      messageId: null,
      erro: validacaoExecucao.motivo,
    };
  }

  const { data: conversa, error: conversaError } = await supabaseAdmin
    .from("conversas")
    .select(
      `
      id,
      empresa_id,
      integracao_whatsapp_id,
      integracoes_whatsapp (
        id,
        phone_number_id,
        token_ref,
        config_json,
        status
      )
    `
    )
    .eq("id", conversaId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (conversaError || !conversa) {
    throw new Error(
      "Conversa nao encontrada para envio do Botao redirect da automacao."
    );
  }

  const integracao = Array.isArray(conversa.integracoes_whatsapp)
    ? conversa.integracoes_whatsapp[0]
    : conversa.integracoes_whatsapp;

  const phoneNumberId =
    integracao?.phone_number_id || process.env.WHATSAPP_PHONE_NUMBER_ID || "";

  const accessToken = getWhatsAppAccessToken(integracao || {});

  if (!phoneNumberId) {
    throw new Error("WHATSAPP_PHONE_NUMBER_ID nao configurado.");
  }

  if (!accessToken) {
    throw new Error("WHATSAPP_ACCESS_TOKEN nao configurado.");
  }

  const permissaoEnvio = await canSendFreeformWhatsAppMessage({
    conversaId,
  });

  if (!permissaoEnvio.podeEnviarMensagemLivre) {
    await supabaseAdmin.from("mensagens").insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      remetente_tipo: "sistema",
      conteudo:
        permissaoEnvio.motivoBloqueio ||
        "Botao redirect automatico nao enviado: janela de 24 horas encerrada.",
      tipo_mensagem: "texto",
      origem: "automatica",
      status_envio: "falha",
      automacao_execucao_id: execucaoId,
      automacao_no_id: noId,
      metadata_json: {
        motivo: "janela_24h_encerrada",
        botao_texto: botaoTextoComVariaveis,
        url: urlComVariaveis,
      },
    });

    return {
      ok: false,
      status: null,
      status_envio: "falha",
      messageId: null,
      metaResponse: null,
      erro:
        permissaoEnvio.motivoBloqueio ||
        "Janela de 24 horas encerrada para mensagem livre.",
      mensagemId: null,
    };
  }

  const gatePagamentoMeta = await reservarEnvioAposCooldownPagamentoMeta({
    empresaId,
    integracaoId: integracao?.id || conversa.integracao_whatsapp_id,
  });

  if (!gatePagamentoMeta.permitido) {
    return resultadoCooldownPagamentoMeta(gatePagamentoMeta);
  }

  if (await envioAutomaticoEstaBloqueado({ empresaId, conversaId })) {
    return { ok: false, status: null, status_envio: "cancelado",
      messageId: null, erro: MOTIVO_ENVIO_AUTOMATICO_BLOQUEADO_130403 };
  }

  const envio = await sendWhatsAppInteractiveCtaUrlMessage({
    phoneNumberId,
    accessToken,
    to: numeroDestino,
    body: mensagemComVariaveis,
    buttonText: botaoTextoComVariaveis,
    url: urlComVariaveis,
  });

  const resultadoPagamentoMeta =
    await finalizarTentativaCooldownPagamentoMeta({
      empresaId,
      integracaoId: integracao?.id || conversa.integracao_whatsapp_id,
      gate: gatePagamentoMeta,
      ok: envio.ok,
      metaResponse: envio.raw,
      erro: envio.error,
      messageId: envio.messageId,
    });

  const protocoloAtivo = await buscarOuCriarProtocoloAutomacao({
    empresaId,
    conversaId,
  });

  const { data: mensagemSalva, error: mensagemError } = await supabaseAdmin
    .from("mensagens")
    .insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      conversa_protocolo_id: protocoloAtivo.id,
      remetente_tipo: "bot",
      remetente_id: null,
      conteudo: mensagemComVariaveis,
      tipo_mensagem: "botao",
      origem: "automatica",
      status_envio: envio.ok ? "enviada" : "falha",
      mensagem_externa_id: envio.messageId,
      automacao_execucao_id: execucaoId,
      automacao_no_id: noId,
      metadata_json: {
        botao_texto: botaoTextoComVariaveis,
        url: urlComVariaveis,
        botoes: [
          {
            id: "cta_url",
            titulo: botaoTextoComVariaveis,
            url: urlComVariaveis,
            tipo: "cta_url",
          },
        ],
        meta_response: envio.raw,
        erro: envio.error,
      },
    })
    .select("*")
    .single();

  if (mensagemError) {
    throw new Error(
      `Erro ao salvar Botao redirect da automacao: ${mensagemError.message}`
    );
  }

  if (mensagemSalva?.id) {
    await publicarMensagemEnviadaRegistrada({
      empresaId,
      conversaId,
      mensagemId: mensagemSalva.id,
    });
  }

  return {
    ok: envio.ok,
    status: envio.status,
    status_envio: envio.ok ? "enviada" : "falha",
    messageId: envio.messageId,
    metaResponse: envio.raw,
    erro: envio.error,
    mensagemId: mensagemSalva?.id,
    ...resultadoPagamentoMeta,
  };
}

async function enviarMidiaAutomacao(params: {
  empresaId: string;
  conversaId: string;
  numeroDestino: string;
  tipo: "image" | "video" | "audio" | "document";
  midiaUrl: string;
  legenda?: string;
  nomeArquivo?: string;
  execucaoId: string;
  noId: string;
}) {
  const {
    empresaId,
    conversaId,
    numeroDestino,
    tipo,
    midiaUrl,
    legenda,
    nomeArquivo,
    execucaoId,
    noId,
  } = params;

  const validacaoExecucao = await validarExecucaoAutomacaoAtiva({
    empresaId,
    conversaId,
    execucaoId,
  });

  if (!validacaoExecucao.ok) {
    await registrarLog({
      empresaId,
      execucaoId,
      fluxoId: "",
      noId,
      tipoEvento: "envio_midia_bloqueado_execucao_inativa",
      descricao:
        "Mídia não enviada porque a execução foi cancelada ou a conversa foi assumida.",
      entrada: {
        motivo: validacaoExecucao.motivo,
        tipo,
        midiaUrl,
      },
      saida: {},
    });

    return {
      ok: false,
      status: null,
      status_envio: "cancelado",
      messageId: null,
      erro: validacaoExecucao.motivo,
    };
  }

  const { data: conversa, error: conversaError } = await supabaseAdmin
    .from("conversas")
    .select(
      `
      id,
      empresa_id,
      integracao_whatsapp_id,
      integracoes_whatsapp (
        id,
        phone_number_id,
        token_ref,
        config_json,
        status
      )
    `
    )
    .eq("id", conversaId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (conversaError || !conversa) {
    throw new Error("Conversa não encontrada para envio da mídia da automação.");
  }

  const integracao = Array.isArray(conversa.integracoes_whatsapp)
    ? conversa.integracoes_whatsapp[0]
    : conversa.integracoes_whatsapp;

  const phoneNumberId =
    integracao?.phone_number_id || process.env.WHATSAPP_PHONE_NUMBER_ID || "";

  const accessToken = getWhatsAppAccessToken(integracao || {});

  if (!phoneNumberId) {
    throw new Error("WHATSAPP_PHONE_NUMBER_ID não configurado.");
  }

  if (!accessToken) {
    throw new Error("WHATSAPP_ACCESS_TOKEN não configurado.");
  }

  const permissaoEnvio = await canSendFreeformWhatsAppMessage({
    conversaId,
  });

  if (!permissaoEnvio.podeEnviarMensagemLivre) {
    await supabaseAdmin.from("mensagens").insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      remetente_tipo: "sistema",
      conteudo:
        permissaoEnvio.motivoBloqueio ||
        "Mídia automática não enviada: janela de 24 horas encerrada.",
      tipo_mensagem: "texto",
      origem: "automatica",
      status_envio: "falha",
      automacao_execucao_id: execucaoId,
      automacao_no_id: noId,
      metadata_json: {
        motivo: "janela_24h_encerrada",
        tipo_midia: tipo,
        midia_url: midiaUrl,
      },
    });

    return {
      ok: false,
      status: null,
      status_envio: "falha",
      messageId: null,
      metaResponse: null,
      erro:
        permissaoEnvio.motivoBloqueio ||
        "Janela de 24 horas encerrada para mensagem livre.",
    };
  }

  const gatePagamentoMeta = await reservarEnvioAposCooldownPagamentoMeta({
    empresaId,
    integracaoId: integracao?.id || conversa.integracao_whatsapp_id,
  });

  if (!gatePagamentoMeta.permitido) {
    return resultadoCooldownPagamentoMeta(gatePagamentoMeta);
  }

  const body = {
    messaging_product: "whatsapp",
    to: numeroDestino,
    type: tipo,
    [tipo]:
      tipo === "audio"
        ? {
            link: midiaUrl,
          }
        : {
            link: midiaUrl,
            ...(legenda ? { caption: legenda } : {}),
            ...(tipo === "document" && nomeArquivo
              ? { filename: nomeArquivo }
              : {}),
          },
  };

  const response = await fetch(
    `https://graph.facebook.com/v22.0/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  const raw = await response.json().catch(() => null);

  const messageId = raw?.messages?.[0]?.id || null;
  const resultadoPagamentoMeta =
    await finalizarTentativaCooldownPagamentoMeta({
      empresaId,
      integracaoId: integracao?.id || conversa.integracao_whatsapp_id,
      gate: gatePagamentoMeta,
      ok: response.ok,
      metaResponse: raw,
      erro: response.ok ? null : raw,
      messageId,
    });

  const protocoloAtivo = await buscarOuCriarProtocoloAutomacao({
    empresaId,
    conversaId,
  });

  const { data: mensagemSalva, error: mensagemError } = await supabaseAdmin
    .from("mensagens")
    .insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      conversa_protocolo_id: protocoloAtivo.id,
      remetente_tipo: "bot",
      conteudo: legenda || nomeArquivo || midiaUrl,
      tipo_mensagem:
        tipo === "image"
          ? "imagem"
          : tipo === "video"
          ? "video"
          : tipo === "document"
          ? "documento"
          : "audio",
      origem: "automatica",
      status_envio: response.ok ? "enviada" : "falha",
      mensagem_externa_id: messageId,
      automacao_execucao_id: execucaoId,
      automacao_no_id: noId,
      metadata_json: {
        tipo_midia: tipo,
        midia_url: midiaUrl,
        legenda: legenda || "",
        arquivo_nome: nomeArquivo || null,
        meta_response: raw,
        erro: response.ok ? null : raw,
      },
    })
    .select("*")
    .single();

  if (mensagemError) {
    throw new Error(`Erro ao salvar mídia da automação: ${mensagemError.message}`);
  }

  if (mensagemSalva?.id) {
    await publicarMensagemEnviadaRegistrada({
      empresaId,
      conversaId,
      mensagemId: mensagemSalva.id,
    });
  }

  return {
    ok: response.ok,
    status: response.status,
    status_envio: response.ok ? "enviada" : "falha",
    messageId,
    metaResponse: raw,
    erro: response.ok ? null : raw,
    mensagemId: mensagemSalva?.id,
    ...resultadoPagamentoMeta,
  };
}

async function buscarOuCriarProtocoloAutomacao(params: {
  empresaId: string;
  conversaId: string;
}) {
  const { empresaId, conversaId } = params;

  async function buscarProtocoloAtivo() {
    const { data, error } = await supabaseAdmin
      .from("conversa_protocolos")
      .select("id, protocolo, ativo, created_at")
      .eq("empresa_id", empresaId)
      .eq("conversa_id", conversaId)
      .eq("ativo", true)
      .order("created_at", { ascending: false })
      .limit(5);

    if (error) {
      throw new Error(
        `Erro ao buscar protocolo ativo da conversa: ${error.message}`
      );
    }

    const protocoloAtivo = data?.[0] || null;

    if (protocoloAtivo && (data || []).length > 1) {
      const idsParaDesativar = data.slice(1).map((p) => p.id);

      await supabaseAdmin
        .from("conversa_protocolos")
        .update({
          ativo: false,
          closed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("empresa_id", empresaId)
        .in("id", idsParaDesativar);
    }

    return protocoloAtivo;
  }

  const protocoloExistente = await buscarProtocoloAtivo();

  if (protocoloExistente) {
    return protocoloExistente;
  }

  const now = new Date().toISOString();
  const protocoloTexto = `AUTO-${crypto.randomUUID()}`;

  const { data: novoProtocolo, error: novoProtocoloError } =
    await supabaseAdmin
      .from("conversa_protocolos")
      .insert({
        empresa_id: empresaId,
        conversa_id: conversaId,
        protocolo: protocoloTexto,
        tipo: "automacao",
        ativo: true,
        started_at: now,
      })
      .select("id, protocolo, ativo")
      .single();

  if (novoProtocoloError) {
    if (novoProtocoloError.code === "23505") {
      const protocoloCriadoPorOutroProcesso = await buscarProtocoloAtivo();

      if (protocoloCriadoPorOutroProcesso) {
        return protocoloCriadoPorOutroProcesso;
      }
    }

    throw new Error(
      `Erro ao criar protocolo da automação: ${novoProtocoloError.message}`
    );
  }

  return novoProtocolo;
}
