import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { normalizarChaveVariavelFluxo } from "@/lib/automacoes/variaveis-fixas-contato";
import {
  aplicarBloqueioOperacionalWhatsappMeta,
  WHATSAPP_META_BLOCK_DESCRIPTION,
} from "@/lib/whatsapp/meta-block";
import {
  enviarTemplateDisparo,
  limparNumeroDisparo,
  type IntegracaoDisparo,
  type TemplateDisparo,
  type TemplatePayloadDisparo,
} from "@/lib/whatsapp/send-template-disparo";
import { notificarCampanhaDisparoPausada } from "@/lib/whatsapp/disparo-alertas";
import { qstash } from "@/lib/qstash/client";
import {
  deveRecuperarEncadeamentoDisparo,
  tentativaPublicacaoRecuperacaoDisparo,
  INTERVALO_RECUPERACAO_DISPARO_MS,
  TOLERANCIA_MONITORAMENTO_DISPARO_MS,
  monitoramentoDisparoAtivo,
  monitoramentoDisparoVencido,
  proximoMonitoramentoDisparo,
  mesmoMonitoramentoDisparo,
} from "@/lib/whatsapp/disparo-recuperacao";
import { resolverDisparoAgendadoParaFila } from "@/lib/whatsapp/disparo-agendado-variaveis";
import { atualizarReservaLimiteMeta } from "@/lib/whatsapp/meta-limites";
import { telefoneEstaSuprimido } from "@/lib/whatsapp/opt-out";
import { validarConsentimentoSemOptOut } from "@/lib/whatsapp/disparo-consentimento-sem-opt-out";
import {
  classificarDestinatariosPorOptIn,
  validarPoliticaListaDisparo,
} from "@/lib/whatsapp/disparo-politica-lista";
import {
  ERRO_META_LIMITE_QUALIDADE_MARKETING,
  registrarCooldownDisparoMeta131049,
  telefoneEstaEmCooldownDisparo,
} from "@/lib/whatsapp/disparo-cooldown";

const supabaseAdmin = getSupabaseAdmin();

// Fail closed: sem confirmação de saúde, nenhuma nova tentativa de disparo.
export async function filaDisparosDisponivel() {
  const { data, error } = await supabaseAdmin.rpc("whatsapp_disparo_autorizar_fila", { p_tipo: "item" });
  if (error) throw new Error(`Fila de disparos indisponível: ${error.message}`);
  return data === true;
}

type ControleAdaptativoDisparo = {
  nivel: "normal" | "moderado" | "reduzido" | "protecao";
  nivel_numero: number;
  atraso_segundos: number;
  backlog_status: number;
  idade_mais_antigo_segundos: number;
  medido_em: string | null;
};

async function obterControleAdaptativoDisparo(): Promise<ControleAdaptativoDisparo> {
  const fallback: ControleAdaptativoDisparo = {
    nivel: "normal",
    nivel_numero: 0,
    atraso_segundos: 0,
    backlog_status: 0,
    idade_mais_antigo_segundos: 0,
    medido_em: null,
  };

  try {
    const { data, error } = await supabaseAdmin.rpc(
      "whatsapp_disparo_controle_adaptativo"
    );

    if (error) {
      console.warn("[WHATSAPP DISPARO] Telemetria adaptativa indisponivel:", error.message);
      return fallback;
    }

    const resultado =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {};

    return {
      nivel: ["normal", "moderado", "reduzido", "protecao"].includes(
        String(resultado.nivel || "")
      )
        ? (String(resultado.nivel) as ControleAdaptativoDisparo["nivel"])
        : "normal",
      nivel_numero: Number(resultado.nivel_numero || 0),
      atraso_segundos: Math.max(0, Number(resultado.atraso_segundos || 0)),
      backlog_status: Math.max(0, Number(resultado.backlog_status || 0)),
      idade_mais_antigo_segundos: Math.max(
        0,
        Number(resultado.idade_mais_antigo_segundos || 0)
      ),
      medido_em: resultado.medido_em ? String(resultado.medido_em) : null,
    };
  } catch (error) {
    console.warn(
      "[WHATSAPP DISPARO] Falha ao consultar controle adaptativo; mantendo velocidade base:",
      error
    );
    return fallback;
  }
}

function erroBancoDisparo(erro: string) {
  return /statement timeout|connection timeout|connection terminated|current transaction is aborted|deadlock detected|too many connections|57014|53300|08006|fetch failed/i.test(erro);
}

async function suspenderFilaPorInstabilidade(erro: string) {
  console.error("[WHATSAPP DISPARO] Circuit breaker de banco:", erro);
  try {
    const { error } = await supabaseAdmin.from("whatsapp_disparo_controle_fila")
      .update({ suspenso_ate: new Date(Date.now() + 5 * 60_000).toISOString() })
      .eq("id", true);
    if (error) console.error("[WHATSAPP DISPARO] Falha ao persistir suspensão:", error.message);
  } catch (falha) {
    console.error("[WHATSAPP DISPARO] Falha ao persistir suspensão:", falha);
  }
}
export const QSTASH_DISPARO_CHAIN_PENDING = "chain_pending";

const ERRO_META_SPAM_RATE_LIMIT = 131048;
const LIMITE_CONSECUTIVO_SPAM_RATE_LIMIT = 5;
const COOLDOWN_SPAM_RATE_LIMIT_SEGUNDOS = 2 * 60;
const LIMITE_FALHAS_ESTRUTURAIS_CAMPANHA = 3;

type DisparoCampanhaRow = {
  id: string;
  empresa_id: string;
  integracao_whatsapp_id: string;
  template_id: string;
  usuario_id: string | null;
  status: string;
  pausa_motivo?: string | null;
  erro?: string | null;
  limite_meta_reserva_ids?: string[] | null;
  qstash_flow_control_key?: string | null;
  metadata_json?: Record<string, unknown> | null;
};

type DisparoItemRow = {
  id: string;
  campanha_id: string;
  automacao_agendamento_id?: string | null;
  empresa_id: string;
  integracao_whatsapp_id: string;
  template_id: string;
  usuario_id: string | null;
  contato_id?: string | null;
  numero: string;
  telefone_normalizado: string;
  nome_contato: string | null;
  variaveis: unknown;
  status: string;
  tentativas: number;
  max_tentativas: number;
  qstash_message_id?: string | null;
  qstash_publicado_at?: string | null;
  qstash_flow_control_key?: string | null;
  qstash_deduplication_id?: string | null;
  metadata_json?: Record<string, unknown> | null;
};

type ItemPublicacaoQstash = {
  id: string;
  campanha_id: string;
  integracao_whatsapp_id: string;
  ordem?: number;
};

type WebhookStatusUpdateParams = {
  messageId: string;
  statusNormalizado: string;
  erro?: string | null;
  erroCodigoMeta?: number | null;
  rawStatus?: unknown;
  reconciliarCampanha?: boolean;
  itemPrecarregado?: Record<string, any> | null;
};

function normalizarInteiro(
  valor: number | string | undefined,
  fallback: number,
  min: number,
  max: number
) {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(numero)));
}

function objeto(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : {};
}

export function classificarErroEstruturalCampanhaDisparo(
  erro?: string | null
) {
  const original = String(erro || "").trim();
  const normalizado = original
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  const regras: Array<{ chave: string; trechos: string[] }> = [
    {
      chave: "template_header_midia_ausente",
      trechos: ["template com cabecalho", "sem midia sincronizada da meta"],
    },
    {
      chave: "template_header_url_temporaria_meta",
      trechos: ["url temporaria da meta", "sincronize o template novamente"],
    },
    {
      chave: "template_integracao_incompativel",
      trechos: ["template selecionado nao pertence", "integracao whatsapp atual"],
    },
    {
      chave: "template_configuracao_whatsapp_antiga",
      trechos: ["template pertence a uma configuracao anterior do whatsapp"],
    },
    {
      chave: "template_integracao_nao_encontrado",
      trechos: ["template ou integracao whatsapp nao encontrado"],
    },
    {
      chave: "integracao_whatsapp_incompleta",
      trechos: ["integracao do whatsapp incompleta"],
    },
    {
      chave: "template_nao_aprovado",
      trechos: ["template nao esta aprovado"],
    },
    {
      chave: "template_variaveis_obrigatorias_sem_valor",
      trechos: ["template agendado com variaveis obrigatorias sem valor:"],
    },
  ];

  const regra = regras.find((item) =>
    item.trechos.every((trecho) => normalizado.includes(trecho))
  );

  if (!regra) return null;

  return {
    chave: regra.chave,
    erro: original || "Falha estrutural da campanha.",
  };
}

function normalizarVariaveis(valor: unknown) {
  if (!Array.isArray(valor)) return [];
  return valor.map((item) => String(item || ""));
}

function obterVariaveisConfigCampanha(campanha: DisparoCampanhaRow) {
  const metadata = objeto(campanha.metadata_json);
  if (!Array.isArray(metadata.variaveis_config)) return [];

  return metadata.variaveis_config
    .map((item) => normalizarChaveVariavelFluxo(item))
    .filter(Boolean);
}

async function resolverVariaveisContatoNoEnvio(params: {
  campanha: DisparoCampanhaRow;
  item: DisparoItemRow;
  variaveis: string[];
}) {
  const config = obterVariaveisConfigCampanha(params.campanha);
  const precisaCampoContato =
    config.includes("campo_contato") || config.includes("variavel_contato");
  const precisaInteresse = config.includes("interesse");

  if (!precisaCampoContato && !precisaInteresse) {
    return params.variaveis;
  }

  let valorContato = "";
  let interesse = "";

  if (params.item.contato_id) {
    const { data, error } = await supabaseAdmin
      .from("contatos")
      .select("campo_contato, interesse")
      .eq("id", params.item.contato_id)
      .eq("empresa_id", params.item.empresa_id)
      .maybeSingle();

    if (error) {
      throw new Error(
        `Erro ao resolver variáveis do contato no disparo: ${error.message}`
      );
    }

    valorContato = String(data?.campo_contato ?? "").trim();
    interesse = String(data?.interesse ?? "").trim();
  }

  return params.variaveis.map((valorAtual, index) => {
    if (
      config[index] === "campo_contato" ||
      config[index] === "variavel_contato"
    ) {
      return valorContato;
    }
    if (config[index] === "interesse") return interesse;
    return valorAtual;
  });
}

function backoffSegundos(tentativas: number) {
  return Math.min(15 * Math.max(tentativas, 1), 5 * 60);
}

function obterBaseUrlAplicacao() {
  const host =
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    process.env.VERCEL_URL ||
    process.env.NEXT_PUBLIC_APP_URL;

  if (!host) {
    return "";
  }

  const base = host.startsWith("http") ? host : `https://${host}`;
  return base.replace(/\/$/, "");
}

export function obterUrlWorkerDisparoQstash() {
  const urlConfigurada =
    process.env.QSTASH_WHATSAPP_DISPARO_WORKER_URL ||
    process.env.WHATSAPP_DISPARO_QSTASH_WORKER_URL;

  if (urlConfigurada) {
    return urlConfigurada;
  }

  const base = obterBaseUrlAplicacao();
  return base ? `${base}/api/worker/whatsapp-disparo-item` : "";
}

function obterUrlWorkerReconciliacaoDisparoQstash() {
  const urlConfigurada =
    process.env.QSTASH_WHATSAPP_DISPARO_RECONCILE_WORKER_URL ||
    process.env.WHATSAPP_DISPARO_RECONCILE_QSTASH_WORKER_URL;

  if (urlConfigurada) {
    return urlConfigurada;
  }

  const base = obterBaseUrlAplicacao();
  return base ? `${base}/api/worker/reconciliar-disparo-campanha` : "";
}

export async function agendarReconciliacaoCampanhaDisparo(
  campanhaId: string
) {
  const id = String(campanhaId || "").trim();
  const url = obterUrlWorkerReconciliacaoDisparoQstash();

  if (!id || !process.env.QSTASH_TOKEN || !url) {
    return {
      ok: false,
      scheduled: false,
      reason: !id
        ? "campanha_id_ausente"
        : !process.env.QSTASH_TOKEN
          ? "qstash_token_ausente"
          : "worker_url_ausente",
    };
  }

  // Agrupa rajadas de callbacks em uma única reconciliação por campanha.
  // A janela curta mantém o progresso quase em tempo real sem executar duas
  // RPCs pesadas para cada status individual recebido da Meta.
  const bucket = Math.floor(Date.now() / 3_000);

  try {
    const result = await qstash.publishJSON({
      url,
      body: { campanhaId: id },
      delay: "3s",
      retries: 5,
      timeout: 60,
      deduplicationId: `whatsapp-disparo-reconcile-${id}-${bucket}`,
      flowControl: {
        key: `whatsapp-disparo-reconcile-${process.env.VERCEL_ENV || "production"}`,
        rate: 20,
        period: 1,
        parallelism: 5,
      },
      label: `whatsapp-disparo-reconcile-${id}`,
    });

    return {
      ok: true,
      scheduled: true,
      messageId: extrairMessageIdQstash(result),
      reason: null,
    };
  } catch (error) {
    console.warn(
      "[WHATSAPP DISPARO] Falha ao agendar reconciliação agregada:",
      {
        campanhaId: id,
        erro: error instanceof Error ? error.message : String(error),
      }
    );

    return {
      ok: false,
      scheduled: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export function obterFlowControlKeyDisparo(integracaoWhatsappId: string) {
  const prefixo =
    process.env.WHATSAPP_DISPARO_QSTASH_FLOW_PREFIX ||
    process.env.VERCEL_ENV ||
    "production";

  return (
    normalizarFlowControlKeyQstash(
      `whatsapp-disparo-${prefixo}-${integracaoWhatsappId}`
    ) || "whatsapp-disparo-production"
  );
}

function normalizarFlowControlKeyQstash(valor: string) {
  const normalizado = String(valor || "")
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");

  return normalizado || null;
}

function obterConfigFlowControlDisparo() {
  const periodoRaw = String(
    process.env.WHATSAPP_DISPARO_QSTASH_PERIOD || "2s"
  ).trim();
  const periodoMatch = periodoRaw.match(/^(\d+)(s|m|h|d)?$/i);
  const periodoValor = periodoMatch ? Number(periodoMatch[1]) : 60;
  const unidade = String(periodoMatch?.[2] || "s").toLowerCase();
  const multiplicador =
    unidade === "d" ? 86400 : unidade === "h" ? 3600 : unidade === "m" ? 60 : 1;

  return {
    rate: normalizarInteiro(
      process.env.WHATSAPP_DISPARO_QSTASH_RATE,
      1,
      1,
      100
    ),
    // Mantemos a fila serial, mas evitamos espaçamento ocioso excessivo.
    // O teto de 2s também neutraliza uma configuração legada de 10s em produção.
    period: Math.min(
      normalizarInteiro(
        process.env.WHATSAPP_DISPARO_QSTASH_MAX_PERIOD_SECONDS,
        2,
        1,
        10
      ),
      Math.max(1, periodoValor * multiplicador)
    ),
    // No máximo dois workers por integração. O rate limit continua sendo
    // aplicado pelo QStash, então o segundo worker reduz tempo ocioso sem
    // criar uma rajada sem controle na Vercel ou na API da Meta.
    parallelism: normalizarInteiro(
      process.env.WHATSAPP_DISPARO_QSTASH_PARALLELISM,
      2,
      1,
      2
    ),
  };
}

function obterRetryQstash() {
  return normalizarInteiro(
    process.env.WHATSAPP_DISPARO_QSTASH_RETRIES,
    5,
    0,
    10
  );
}

function extrairMessageIdQstash(resultado: unknown) {
  const registro = objeto(resultado);
  const messageId = registro.messageId || registro.message_id;
  return String(messageId || "").trim() || null;
}

function labelCampanhaQstash(campanhaId: string) {
  return `whatsapp-disparo-campanha-${campanhaId}`;
}

function dedupItemQstash(itemId: string, tentativaPublicacao = 0) {
  return `whatsapp-disparo-item-${itemId}-${tentativaPublicacao}`;
}

async function atualizarPublicacaoItemQstash(params: {
  itemId: string;
  messageId: string | null;
  flowControlKey: string;
  deduplicationId: string;
  erro?: string | null;
}) {
  const agora = new Date().toISOString();

  await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .update({
      qstash_message_id: params.messageId,
      qstash_publicado_at: params.messageId ? agora : null,
      qstash_flow_control_key: params.flowControlKey,
      qstash_deduplication_id: params.deduplicationId,
      qstash_erro: params.erro || null,
      updated_at: agora,
    })
    .eq("id", params.itemId);
}

async function atualizarResumoPublicacaoCampanha(params: {
  campanhaId: string;
  flowControlKey: string;
  publicados: number;
  erro?: string | null;
  modo?: "qstash" | "cron_fallback";
}) {
  const agora = new Date().toISOString();

  await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .update({
      processamento_modo: params.modo || "qstash",
      qstash_flow_control_key: params.flowControlKey,
      qstash_publicados: params.publicados,
      qstash_erro: params.erro || null,
      updated_at: agora,
    })
    .eq("id", params.campanhaId);
}

async function ativarFallbackCronCampanha(params: {
  campanhaId: string;
  flowControlKey: string;
  erro: string;
}) {
  const agora = new Date().toISOString();

  await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .update({
      qstash_message_id: null,
      qstash_publicado_at: null,
      qstash_erro: params.erro,
      updated_at: agora,
    })
    .eq("campanha_id", params.campanhaId)
    .eq("status", "pendente")
    .eq("qstash_message_id", QSTASH_DISPARO_CHAIN_PENDING);

  await atualizarResumoPublicacaoCampanha({
    campanhaId: params.campanhaId,
    flowControlKey: params.flowControlKey,
    publicados: 0,
    erro: params.erro,
    modo: "cron_fallback",
  });
}

async function publicarItemDisparoQstash(params: {
  item: ItemPublicacaoQstash;
  campanhaId: string;
  flowControlKey: string;
  delaySegundos?: number;
  tentativaPublicacao?: number;
}) {
  const url = obterUrlWorkerDisparoQstash();

  if (!process.env.QSTASH_TOKEN || !url) {
    return {
      ok: false,
      messageId: null as string | null,
      erro: !process.env.QSTASH_TOKEN
        ? "QSTASH_TOKEN ausente."
        : "URL do worker QStash ausente.",
    };
  }

  const flowControl = obterConfigFlowControlDisparo();
  const tentativaPublicacao = Math.max(
    0,
    Number(params.tentativaPublicacao || 0)
  );
  const deduplicationId = dedupItemQstash(
    params.item.id,
    tentativaPublicacao
  );

  try {
    const resultado = await qstash.publishJSON({
      url,
      body: {
        itemId: params.item.id,
      },
      ...(Number(params.delaySegundos || 0) > 0
        ? { delay: Number(params.delaySegundos) }
        : {}),
      retries: obterRetryQstash(),
      retryDelay: "30000 * (1 + retried)",
      timeout: 60,
      deduplicationId,
      flowControl: {
        key: params.flowControlKey,
        rate: flowControl.rate,
        period: flowControl.period,
        parallelism: flowControl.parallelism,
      },
      label: labelCampanhaQstash(params.campanhaId),
    });

    const messageId = extrairMessageIdQstash(resultado);

    await atualizarPublicacaoItemQstash({
      itemId: params.item.id,
      messageId,
      flowControlKey: params.flowControlKey,
      deduplicationId,
      erro: messageId ? null : "QStash nao retornou messageId.",
    });

    return {
      ok: Boolean(messageId),
      messageId,
      erro: messageId ? null : "QStash nao retornou messageId.",
    };
  } catch (error) {
    const erro =
      error instanceof Error ? error.message : "Erro ao publicar no QStash.";

    await atualizarPublicacaoItemQstash({
      itemId: params.item.id,
      messageId: null,
      flowControlKey: params.flowControlKey,
      deduplicationId,
      erro,
    });

    return {
      ok: false,
      messageId: null,
      erro,
    };
  }
}

export async function publicarItensDisparoQstash(params: {
  campanhaId: string;
  integracaoWhatsappId: string;
  itens: ItemPublicacaoQstash[];
}) {
  const flowControlKey = obterFlowControlKeyDisparo(params.integracaoWhatsappId);
  const itensOrdenados = [...params.itens].sort((a, b) => {
    const ordemA = Number(a.ordem || 0);
    const ordemB = Number(b.ordem || 0);

    if (ordemA !== ordemB) return ordemA - ordemB;

    return String(a.id).localeCompare(String(b.id));
  });

  if (!process.env.QSTASH_TOKEN || !obterUrlWorkerDisparoQstash()) {
    const erro = !process.env.QSTASH_TOKEN
      ? "QSTASH_TOKEN ausente. Cron fallback fara a retomada."
      : "URL do worker QStash ausente. Cron fallback fara a retomada.";

    await ativarFallbackCronCampanha({
      campanhaId: params.campanhaId,
      flowControlKey,
      erro,
    });

    return {
      ok: false,
      publicados: 0,
      total: itensOrdenados.length,
      flowControlKey,
      erro,
    };
  }

  const primeiroItem = itensOrdenados[0] || null;

  if (!primeiroItem) {
    await atualizarResumoPublicacaoCampanha({
      campanhaId: params.campanhaId,
      flowControlKey,
      publicados: 0,
      erro: null,
      modo: "qstash",
    });

    return {
      ok: true,
      publicados: 0,
      total: 0,
      flowControlKey,
      erro: null,
    };
  }

  const controleAdaptativo = await obterControleAdaptativoDisparo();
  const publicacao = await publicarItemDisparoQstash({
    item: primeiroItem,
    campanhaId: params.campanhaId,
    flowControlKey,
    delaySegundos: controleAdaptativo.atraso_segundos,
  });

  if (publicacao.ok) {
    await atualizarResumoPublicacaoCampanha({
      campanhaId: params.campanhaId,
      flowControlKey,
      publicados: 1,
      erro: null,
      modo: "qstash",
    });
    await garantirMonitoramentoCampanhaDisparo(params.campanhaId);
  } else {
    await ativarFallbackCronCampanha({
      campanhaId: params.campanhaId,
      flowControlKey,
      erro:
        publicacao.erro ||
        "Falha ao iniciar a fila QStash. Cron fallback fara a retomada.",
    });
  }

  return {
    ok: publicacao.ok,
    publicados: publicacao.ok ? 1 : 0,
    total: itensOrdenados.length,
    flowControlKey,
    erro: publicacao.erro,
  };
}

async function publicarProximoItemCampanhaQstash(params: {
  campanhaId: string;
  integracaoWhatsappId: string;
}) {
  if (!(await filaDisparosDisponivel())) return false;
  const flowControlKey = obterFlowControlKeyDisparo(
    params.integracaoWhatsappId
  );

  if (!process.env.QSTASH_TOKEN || !obterUrlWorkerDisparoQstash()) {
    await ativarFallbackCronCampanha({
      campanhaId: params.campanhaId,
      flowControlKey,
      erro: "QStash indisponivel durante o encadeamento. Cron fallback fara a retomada.",
    });
    return false;
  }

  const { data: campanha, error: campanhaError } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .select("id,status")
    .eq("id", params.campanhaId)
    .maybeSingle();

  if (campanhaError) {
    throw new Error(
      `Erro ao validar campanha antes de publicar o próximo item: ${campanhaError.message}`
    );
  }

  if (!campanha || !["pendente", "enviando"].includes(String(campanha.status))) {
    return false;
  }

  const { data: proximo, error: proximoError } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .select(
      "id,campanha_id,integracao_whatsapp_id,qstash_message_id,next_attempt_at,created_at"
    )
    .eq("campanha_id", params.campanhaId)
    .eq("status", "pendente")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (proximoError) {
    throw new Error(
      `Erro ao buscar próximo item da campanha: ${proximoError.message}`
    );
  }

  if (!proximo) return false;

  // Se o primeiro pendente já possui uma mensagem QStash, ele é uma
  // retentativa agendada. Não podemos ultrapassá-lo, pois isso quebraria a
  // ordem original dos contatos.
  if (
    proximo.qstash_message_id &&
    proximo.qstash_message_id !== QSTASH_DISPARO_CHAIN_PENDING
  ) {
    return true;
  }

  const proximaTentativaMs = proximo.next_attempt_at
    ? new Date(proximo.next_attempt_at).getTime()
    : 0;

  if (
    Number.isFinite(proximaTentativaMs) &&
    proximaTentativaMs > Date.now() + 500
  ) {
    return false;
  }

  const controleAdaptativo = await obterControleAdaptativoDisparo();
  const publicacao = await publicarItemDisparoQstash({
    item: {
      id: String(proximo.id),
      campanha_id: String(proximo.campanha_id),
      integracao_whatsapp_id: String(proximo.integracao_whatsapp_id),
    },
    campanhaId: params.campanhaId,
    flowControlKey,
    delaySegundos: controleAdaptativo.atraso_segundos,
  });

  if (!publicacao.ok) {
    await ativarFallbackCronCampanha({
      campanhaId: params.campanhaId,
      flowControlKey,
      erro:
        publicacao.erro ||
        "Falha ao publicar o próximo item. Cron fallback fara a retomada.",
    });
  }

  return publicacao.ok;
}

async function republicarItemDisparoQstash(params: {
  item: DisparoItemRow;
  delaySegundos: number;
}) {
  const url = obterUrlWorkerDisparoQstash();

  if (!process.env.QSTASH_TOKEN || !url) {
    const flowControlKey =
      normalizarFlowControlKeyQstash(params.item.qstash_flow_control_key || "") ||
      obterFlowControlKeyDisparo(params.item.integracao_whatsapp_id);

    await ativarFallbackCronCampanha({
      campanhaId: params.item.campanha_id,
      flowControlKey,
      erro: "QStash indisponível na retentativa. Cron fallback fará a retomada.",
    });

    return false;
  }

  const flowControlKey =
    normalizarFlowControlKeyQstash(params.item.qstash_flow_control_key || "") ||
    obterFlowControlKeyDisparo(params.item.integracao_whatsapp_id);
  const flowControl = obterConfigFlowControlDisparo();
  const proximaTentativa = Number(params.item.tentativas || 0) + 1;
  const deduplicationId = dedupItemQstash(params.item.id, proximaTentativa);

  try {
    const resultado = await qstash.publishJSON({
      url,
      body: {
        itemId: params.item.id,
      },
      delay: params.delaySegundos,
      retries: obterRetryQstash(),
      retryDelay: "30000 * (1 + retried)",
      timeout: 60,
      deduplicationId,
      flowControl: {
        key: flowControlKey,
        rate: flowControl.rate,
        period: flowControl.period,
        parallelism: flowControl.parallelism,
      },
      label: labelCampanhaQstash(params.item.campanha_id),
    });

    const messageId = extrairMessageIdQstash(resultado);

    await atualizarPublicacaoItemQstash({
      itemId: params.item.id,
      messageId,
      flowControlKey,
      deduplicationId,
    });

    if (!messageId) {
      await ativarFallbackCronCampanha({
        campanhaId: params.item.campanha_id,
        flowControlKey,
        erro: "QStash nao retornou messageId na retentativa. Cron fallback fara a retomada.",
      });
      return false;
    }

    return true;
  } catch (error) {
    const erro =
      error instanceof Error
        ? error.message
        : "Falha ao republicar item no QStash.";

    await ativarFallbackCronCampanha({
      campanhaId: params.item.campanha_id,
      flowControlKey,
      erro,
    });

    return false;
  }
}

async function cancelarMensagensCampanhaQstash(campanhaId: string) {
  if (!process.env.QSTASH_TOKEN) return;

  // A API do QStash limita cada lote a 500 mensagens. Uma chamada única
  // deixava milhares de entregas agendadas após o cancelamento da campanha.
  try {
    for (let rodada = 0; rodada < 40; rodada += 1) {
      const resultado = await qstash.messages.cancel({
        filter: { label: labelCampanhaQstash(campanhaId) },
        count: 500,
      });

      if (Number(resultado?.cancelled || 0) === 0) return;
    }

    console.warn("[WHATSAPP DISPARO QSTASH] Limite de lotes de cancelamento atingido:", {
      campanhaId,
    });
  } catch (error) {
    // O status cancelado no banco impede que o worker envie a mensagem,
    // mesmo que alguma publicacao remota nao seja removida.
    console.warn("[WHATSAPP DISPARO QSTASH] Erro ao cancelar campanha:", {
      campanhaId,
      erro: error,
    });
  }
}

export async function cancelarCampanhaDisparo(params: {
  campanhaId: string;
  empresaId: string;
  usuarioId: string | null;
  motivo?: string | null;
  automatico?: boolean;
  erroCodigoMeta?: number | null;
  ocorrenciasErroMeta?: number | null;
  criterioCancelamento?: string | null;
  erroEstruturalChave?: string | null;
}) {
  const agora = new Date().toISOString();
  const motivo =
    String(params.motivo || "").trim() ||
    "Disparo em massa cancelado pelo usuario.";
  const cancelamentoAutomatico = params.automatico === true;
  const metadadosCancelamento = cancelamentoAutomatico
    ? {
        cancelamento_automatico: true,
        cancelamento_manual: false,
        cancelado_em: agora,
        motivo_cancelamento: motivo,
        erro_codigo_meta: params.erroCodigoMeta || null,
        ocorrencias_erro_meta: params.ocorrenciasErroMeta || null,
        erro_estrutural_chave: params.erroEstruturalChave || null,
        criterio_cancelamento:
          params.criterioCancelamento ||
          (params.erroCodigoMeta
            ? "tres_falhas_meta_criticas"
            : "cancelamento_automatico"),
      }
    : {
        cancelamento_manual: true,
        cancelado_em: agora,
        cancelado_por_usuario_id: params.usuarioId,
        motivo_cancelamento: motivo,
      };
  const { data: campanhaAtual, error: campanhaError } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .select(
      "id, status, metadata_json, limite_meta_reserva_ids, total_enviados, total_falhas, total_cancelados"
    )
    .eq("id", params.campanhaId)
    .eq("empresa_id", params.empresaId)
    .maybeSingle();

  if (campanhaError) {
    throw new Error(`Erro ao buscar campanha: ${campanhaError.message}`);
  }

  if (!campanhaAtual) {
    return {
      ok: false as const,
      motivo: "campanha_nao_encontrada",
      status: null,
    };
  }

  const metadataCampanha = objeto(campanhaAtual.metadata_json);
  const campanhaAtiva = ["pendente", "enviando"].includes(
    String(campanhaAtual.status || "")
  );
  // Recuperacao idempotente, inclusive apos cancelamento automatico.
  const cancelamentoEmRecuperacao = campanhaAtual.status === "cancelada";

  if (!campanhaAtiva && !cancelamentoEmRecuperacao) {
    return {
      ok: false as const,
      motivo: "campanha_nao_esta_ativa",
      status: campanhaAtual.status,
    };
  }

  if (campanhaAtiva) {
    const { data: campanhaCancelada, error: cancelamentoError } =
      await supabaseAdmin
        .from("whatsapp_disparo_campanhas")
        .update({
          status: "cancelada",
          qstash_watchdog_due_at: null,
          pausa_motivo: motivo,
          erro: cancelamentoAutomatico ? motivo : null,
          finished_at: agora,
          updated_at: agora,
          metadata_json: {
            ...metadataCampanha,
            ...metadadosCancelamento,
          },
        })
        .eq("id", params.campanhaId)
        .eq("empresa_id", params.empresaId)
        .in("status", ["pendente", "enviando"])
        .select("id, status")
        .maybeSingle();

    if (cancelamentoError) {
      throw new Error(
        `Erro ao cancelar campanha: ${cancelamentoError.message}`
      );
    }

    if (!campanhaCancelada) {
      return {
        ok: false as const,
        motivo: "campanha_alterada_concorrente",
        status: campanhaAtual.status,
      };
    }
  }

  // Uma unica operacao no PostgreSQL evita URLs gigantes com .in("id", ids).
  // A RPC valida empresa + campanha cancelada e preserva metadata por item.
  const { data: cancelamentoLote, error: erroLote } = await supabaseAdmin.rpc(
    "cancelar_itens_whatsapp_campanha_seguro",
    {
      p_campanha_id: params.campanhaId,
      p_empresa_id: params.empresaId,
      p_motivo: motivo,
      p_metadata_json: metadadosCancelamento,
    }
  );

  if (erroLote) {
    throw new Error(
      `Campanha cancelada, mas houve erro ao reconciliar os itens: ${erroLote.message}`
    );
  }

  const resultadoLote = Array.isArray(cancelamentoLote)
    ? cancelamentoLote[0]
    : cancelamentoLote;
  if (Number(resultadoLote?.itens_cancelados || 0) > 0 ||
      Number(resultadoLote?.reservas_liberadas || 0) > 0) {
    console.info("[WHATSAPP DISPARO] Cancelamento reconciliado:", {
      campanhaId: params.campanhaId,
      itens: resultadoLote?.itens_cancelados || 0,
      reservas: resultadoLote?.reservas_liberadas || 0,
    });
  }

  // Primeiro bloqueamos os itens no banco; em seguida limpamos as filas remotas.
  await cancelarMensagensCampanhaQstash(params.campanhaId);

  const resumo = await recalcularCampanha(params.campanhaId);
  await sincronizarAgendamentosCampanha(params.campanhaId);

  return {
    ok: true as const,
    campanhaId: params.campanhaId,
    status: "cancelada",
    motivo,
    resumo,
  };
}

async function pausarFlowControlIntegracaoQstash(integracaoWhatsappId: string) {
  if (!process.env.QSTASH_TOKEN) {
    return;
  }

  const flowControlKey = obterFlowControlKeyDisparo(integracaoWhatsappId);

  try {
    await qstash.flowControl.pause(flowControlKey);
  } catch (error) {
    console.warn("[WHATSAPP DISPARO QSTASH] Erro ao pausar flow control:", {
      flowControlKey,
      erro: error,
    });
  }
}

// Projeta os contadores incrementais do Postgres; a RPC só reconta na conclusão.
async function recalcularCampanha(campanhaId: string) {
  const { data, error } = await supabaseAdmin.rpc(
    "recalcular_whatsapp_disparo_campanha",
    {
      p_campanha_id: campanhaId,
    }
  );

  if (error) {
    console.error("[WHATSAPP DISPARO FILA] Erro ao recalcular campanha:", error);
    return null;
  }

  return Array.isArray(data) ? data[0] || null : data || null;
}

async function sincronizarAgendamentosCampanha(campanhaId: string) {
  const { error } = await supabaseAdmin.rpc(
    "sincronizar_automacao_agendamentos_campanha",
    {
      p_campanha_id: campanhaId,
    }
  );

  if (error && error.code !== "PGRST202") {
    console.error(
      "[WHATSAPP DISPARO FILA] Erro ao sincronizar agendamentos:",
      {
        campanhaId,
        erro: error,
      }
    );
  }
}

async function ativarReservasCampanha(campanhaId: string) {
  try {
    // Campanhas novas já possuem as reservas no fim da própria fila. A RPC
    // apenas promove o necessário e reserva capacidade Meta de forma atômica.
    // Campanhas legadas continuam atendidas pela mesma função no PostgreSQL.
    const { data, error } = await supabaseAdmin.rpc(
      "ativar_contatos_reserva_disparo",
      { p_campanha_id: campanhaId }
    );
    if (error) {
      if (error.code !== "PGRST202") {
        console.error("[WHATSAPP CONTINGENCIA] Falha ao ativar reservas:", {
          campanhaId, erro: error.message,
        });
      }
      return 0;
    }
    const ativados = Number(data || 0);
    if (ativados > 0) {
      const campanha = await buscarCampanha(campanhaId);
      await publicarProximoItemCampanhaQstash({
        campanhaId,
        integracaoWhatsappId: campanha.integracao_whatsapp_id,
      });
      await garantirMonitoramentoCampanhaDisparo(campanhaId);
    }
    return ativados;
  } catch (error) {
    console.error("[WHATSAPP CONTINGENCIA] Falha inesperada:", {
      campanhaId, erro: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}

export async function reconciliarCampanhaDisparo(campanhaId: string) {
  const id = String(campanhaId || "").trim();

  if (!id) {
    return null;
  }

  let resumo = await recalcularCampanha(id);
  // Para fila única, a meta é de envios bem-sucedidos. Uma falha abre
  // espaço para promover o próximo contato reserva; callbacks tardios também
  // conseguem reabrir a campanha dentro da janela de contingência.
  if (resumo) {
    const { data: reserva, error } = await supabaseAdmin
      .from("whatsapp_disparo_campanhas")
      .select("ativa:metadata_json->>contingencia_reserva_ativa,modelo:metadata_json->>contingencia_modelo,meta:metadata_json->>contingencia_meta_quantidade_desejada,cursor:metadata_json->>contingencia_reserva_cursor")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const filaUnica = reserva?.modelo === "fila_unica";
    const precisaReserva = filaUnica
      ? reserva?.ativa === "true" && Number(resumo.total_enviados || 0) < Number(reserva.meta || 0)
      : reserva?.ativa === "true" && Number(resumo.total_falhas || 0) > Number(reserva.cursor || 0);
    if (precisaReserva) {
      const ativados = await ativarReservasCampanha(id);
      if (ativados > 0) resumo = await recalcularCampanha(id);
    }
  }
  await sincronizarAgendamentosCampanha(id);
  return resumo;
}

async function buscarCampanha(campanhaId: string) {
  const { data, error } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .select(
      "id, empresa_id, integracao_whatsapp_id, template_id, usuario_id, status, pausa_motivo, erro, limite_meta_reserva_ids, qstash_flow_control_key, metadata_json"
    )
    .eq("id", campanhaId)
    .maybeSingle();

  if (error || !data) {
    throw new Error(
      `Campanha de disparo nao encontrada: ${error?.message || campanhaId}`
    );
  }

  return data as DisparoCampanhaRow;
}

async function buscarTemplate(templateId: string, empresaId: string) {
  const { data, error } = await supabaseAdmin
    .from("whatsapp_templates")
    .select(
      "id, empresa_id, integracao_whatsapp_id, nome, idioma, categoria, status, opt_out_habilitado, payload"
    )
    .eq("id", templateId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (error || !data) {
    throw new Error(`Template nao encontrado: ${error?.message || templateId}`);
  }

  if (String(data.status || "").toUpperCase() !== "APPROVED") {
    throw new Error("Template nao esta aprovado.");
  }

  return {
    id: data.id,
    nome: data.nome,
    idioma: data.idioma || null,
    categoria: data.categoria || null,
    opt_out_habilitado: data.opt_out_habilitado === true,
    payload: (data.payload || null) as TemplatePayloadDisparo | null,
  } satisfies TemplateDisparo;
}

async function buscarIntegracao(integracaoId: string, empresaId: string) {
  const { data, error } = await supabaseAdmin
    .from("integracoes_whatsapp")
    .select(
      "id, empresa_id, status, phone_number_status, onboarding_erro, phone_number_id, token_ref, config_json"
    )
    .eq("id", integracaoId)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (error || !data) {
    throw new Error(
      `Integracao WhatsApp nao encontrada: ${error?.message || integracaoId}`
    );
  }

  const status = String(data.status || "").toLowerCase();
  const phoneStatus = String(data.phone_number_status || "").toLowerCase();

  if (
    ["bloqueado", "banido", "blocked", "banned"].includes(status) ||
    ["blocked", "banned"].includes(phoneStatus)
  ) {
    throw new Error(
      data.onboarding_erro || WHATSAPP_META_BLOCK_DESCRIPTION
    );
  }

  return {
    id: data.id,
    status: data.status || null,
    phone_number_status: data.phone_number_status || null,
    onboarding_erro: data.onboarding_erro || null,
    phone_number_id: data.phone_number_id || null,
    token_ref: data.token_ref || null,
    config_json: objeto(data.config_json),
  } satisfies IntegracaoDisparo;
}

async function pausarCampanha(params: {
  campanhaId: string;
  empresaId: string;
  integracaoWhatsappId: string;
  status: string;
  motivo: string;
  erroCodigoMeta?: number | null;
}) {
  const agora = new Date().toISOString();

  const { data: campanhaPausada, error: pausaError } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .update({
      status: params.status,
      qstash_watchdog_due_at: null,
      pausa_motivo: params.motivo,
      erro: params.motivo,
      paused_at: agora,
      updated_at: agora,
      metadata_json: {
        erro_codigo_meta: params.erroCodigoMeta || null,
        pausa_automatica: true,
      },
    })
    .eq("id", params.campanhaId)
    .eq("empresa_id", params.empresaId)
    .in("status", ["pendente", "enviando"])
    .select("id, usuario_id")
    .maybeSingle();

  if (pausaError) {
    console.error("[WHATSAPP DISPARO FILA] Erro ao pausar campanha:", {
      campanhaId: params.campanhaId,
      erro: pausaError,
    });
    return;
  }

  if (!campanhaPausada) {
    return;
  }

  await cancelarMensagensCampanhaQstash(params.campanhaId);

  await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .update({
      status: "cancelado",
      erro: params.motivo,
      locked_at: null,
      processed_at: agora,
      updated_at: agora,
      metadata_json: {
        motivo_cancelamento: "campanha_pausada",
      },
    })
    .eq("campanha_id", params.campanhaId)
    .in("status", ["pendente", "processando"]);

  if (params.status === "pausada_por_conta_bloqueada") {
    await pausarFlowControlIntegracaoQstash(params.integracaoWhatsappId);

    await supabaseAdmin
      .from("integracoes_whatsapp")
      .update({
        status: "erro",
        phone_number_status: "BANNED",
        onboarding_erro: params.motivo,
        updated_at: agora,
      })
      .eq("id", params.integracaoWhatsappId)
      .eq("empresa_id", params.empresaId);

    await aplicarBloqueioOperacionalWhatsappMeta({
      empresaId: params.empresaId,
      integracaoId: params.integracaoWhatsappId,
      motivo: params.motivo,
    });
  }

  await recalcularCampanha(params.campanhaId);
  await sincronizarAgendamentosCampanha(params.campanhaId);

  await notificarCampanhaDisparoPausada({
    empresaId: params.empresaId,
    campanhaId: params.campanhaId,
    integracaoWhatsappId: params.integracaoWhatsappId,
    usuarioId: campanhaPausada.usuario_id || null,
    statusPausa: params.status,
    motivo: params.motivo,
    erroCodigoMeta: params.erroCodigoMeta || null,
  });
}

async function contarFalhasMetaCampanha(
  campanhaId: string,
  erroCodigoMeta: number
) {
  const { count, error } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .select("id", { count: "exact", head: true })
    .eq("campanha_id", campanhaId)
    .eq("status", "falha")
    .eq("erro_codigo_meta", erroCodigoMeta);

  if (error) {
    console.error(
      "[WHATSAPP DISPARO FILA] Erro ao contar falhas Meta da campanha:",
      {
        campanhaId,
        erroCodigoMeta,
        erro: error,
      }
    );
    return null;
  }

  return Number(count || 0);
}

async function contarFalhasConsecutivasMetaCampanha(
  campanhaId: string,
  erroCodigoMeta: number,
  limite = 3
) {
  // Considera apenas resultados que já receberam status de webhook da Meta.
  // Itens recém-aceitos pela API ficam temporariamente como "enviado", mas
  // ainda podem virar "falha" segundos depois. Eles não devem quebrar a
  // sequência de falhas confirmadas pelo webhook.
  const janelaConsulta = Math.max(20, limite * 10);

  const { data, error } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .select("status, erro_codigo_meta, updated_at, metadata_json")
    .eq("campanha_id", campanhaId)
    .in("status", ["enviado", "falha"])
    .order("updated_at", { ascending: false, nullsFirst: false })
    .limit(janelaConsulta);

  if (error) {
    console.error(
      "[WHATSAPP DISPARO FILA] Erro ao contar falhas consecutivas Meta:",
      {
        campanhaId,
        erroCodigoMeta,
        erro: error,
      }
    );
    return null;
  }

  const resultadosConfirmados = (data || []).filter((item) => {
    const metadata = objeto(item.metadata_json);
    return Boolean(String(metadata.ultimo_status_meta || "").trim());
  });

  let consecutivas = 0;

  for (const item of resultadosConfirmados) {
    if (
      item.status === "falha" &&
      Number(item.erro_codigo_meta || 0) === erroCodigoMeta
    ) {
      consecutivas += 1;

      if (consecutivas >= limite) {
        break;
      }

      continue;
    }

    break;
  }

  return consecutivas;
}

async function contarFalhasEstruturaisCampanha(
  campanhaId: string,
  chaveErroEstrutural: string
) {
  const { data, error } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .select("erro")
    .eq("campanha_id", campanhaId)
    .eq("status", "falha")
    .order("updated_at", { ascending: false, nullsFirst: false })
    .limit(30);

  if (error) {
    console.error(
      "[WHATSAPP DISPARO FILA] Erro ao contar falhas estruturais:",
      { campanhaId, chaveErroEstrutural, erro: error }
    );
    return null;
  }

  return (data || []).filter(
    (item) =>
      classificarErroEstruturalCampanhaDisparo(item.erro)?.chave ===
      chaveErroEstrutural
  ).length;
}

function segundosRestantesCooldown131048(campanha: DisparoCampanhaRow) {
  const metadata = objeto(campanha.metadata_json);
  const ate = String(metadata.rate_limit_131048_ate || "").trim();

  if (!ate) return 0;

  const ateMs = new Date(ate).getTime();
  if (!Number.isFinite(ateMs)) return 0;

  return Math.max(0, Math.ceil((ateMs - Date.now()) / 1000));
}

async function aplicarCooldownTemporarioCampanha131048(params: {
  campanhaId: string;
  empresaId: string;
  consecutivas: number;
}) {
  const campanha = await buscarCampanha(params.campanhaId);
  const metadataAtual = objeto(campanha.metadata_json);
  const cooldownAtual = segundosRestantesCooldown131048(campanha);

  if (cooldownAtual > 0) {
    return cooldownAtual;
  }

  const agora = new Date();
  const ate = new Date(
    agora.getTime() + COOLDOWN_SPAM_RATE_LIMIT_SEGUNDOS * 1000
  ).toISOString();

  const { error } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .update({
      updated_at: agora.toISOString(),
      metadata_json: {
        ...metadataAtual,
        rate_limit_131048_ate: ate,
        rate_limit_131048_ultimo_em: agora.toISOString(),
        rate_limit_131048_consecutivas: params.consecutivas,
        rate_limit_131048_cooldown_segundos:
          COOLDOWN_SPAM_RATE_LIMIT_SEGUNDOS,
      },
    })
    .eq("id", params.campanhaId)
    .eq("empresa_id", params.empresaId)
    .in("status", ["pendente", "enviando"]);

  if (error) {
    console.warn(
      "[WHATSAPP DISPARO FILA] Erro ao aplicar cooldown temporario 131048:",
      {
        campanhaId: params.campanhaId,
        erro: error,
      }
    );
    return 0;
  }

  console.warn(
    "[WHATSAPP DISPARO FILA] Rate limit 131048 consecutivo; fila aguardara antes de retomar:",
    {
      campanhaId: params.campanhaId,
      consecutivas: params.consecutivas,
      cooldownSegundos: COOLDOWN_SPAM_RATE_LIMIT_SEGUNDOS,
      retomarEm: ate,
    }
  );

  return COOLDOWN_SPAM_RATE_LIMIT_SEGUNDOS;
}

async function adiarItemPorCooldownCampanha(
  item: DisparoItemRow,
  delaySegundos: number
) {
  const agora = new Date();
  const delay = Math.max(1, Math.ceil(delaySegundos));
  const nextAttemptAt = new Date(
    agora.getTime() + delay * 1000
  ).toISOString();
  const metadataAtual = objeto(item.metadata_json);

  const { error } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .update({
      status: "pendente",
      locked_at: null,
      next_attempt_at: nextAttemptAt,
      qstash_message_id: null,
      qstash_publicado_at: null,
      qstash_erro: null,
      updated_at: agora.toISOString(),
      metadata_json: {
        ...metadataAtual,
        aguardando_rate_limit_meta: true,
        rate_limit_codigo_meta: ERRO_META_SPAM_RATE_LIMIT,
        rate_limit_retomar_em: nextAttemptAt,
      },
    })
    .eq("id", item.id)
    .eq("status", "processando");

  if (error) {
    throw new Error(
      `Erro ao adiar item durante cooldown Meta: ${error.message}`
    );
  }

  return nextAttemptAt;
}

async function avaliarCircuitBreakerCampanha(params: {
  campanhaId: string;
  empresaId: string;
  integracaoWhatsappId: string;
  erroCodigoMeta?: number | null;
  erroMensagem?: string | null;
}) {
  const erroCodigo = params.erroCodigoMeta || null;
  const mensagem = params.erroMensagem || "Campanha pausada automaticamente.";
  const erroEstrutural =
    classificarErroEstruturalCampanhaDisparo(params.erroMensagem);

  if (erroEstrutural) {
    const ocorrencias = await contarFalhasEstruturaisCampanha(
      params.campanhaId,
      erroEstrutural.chave
    );

    if (
      ocorrencias === null ||
      ocorrencias < LIMITE_FALHAS_ESTRUTURAIS_CAMPANHA
    ) {
      return;
    }

    await cancelarCampanhaDisparo({
      campanhaId: params.campanhaId,
      empresaId: params.empresaId,
      usuarioId: null,
      motivo:
        `Campanha cancelada automaticamente após ${LIMITE_FALHAS_ESTRUTURAIS_CAMPANHA} falhas estruturais iguais. ` +
        `Falha identificada: ${erroEstrutural.erro}`,
      automatico: true,
      ocorrenciasErroMeta: ocorrencias,
      criterioCancelamento: "tres_falhas_estruturais_iguais",
      erroEstruturalChave: erroEstrutural.chave,
    });
    return;
  }

  if (erroCodigo === 133010) {
    const falhasConsecutivas = await contarFalhasConsecutivasMetaCampanha(
      params.campanhaId,
      133010,
      3
    );

    if (falhasConsecutivas === null || falhasConsecutivas < 3) {
      return;
    }

    await cancelarCampanhaDisparo({
      campanhaId: params.campanhaId,
      empresaId: params.empresaId,
      usuarioId: null,
      motivo:
        "Campanha cancelada automaticamente após 3 falhas consecutivas Meta 133010 (Account not registered). " +
        "A integração precisa ser reconectada ou regularizada antes de novos disparos.",
      automatico: true,
      erroCodigoMeta: 133010,
      ocorrenciasErroMeta: falhasConsecutivas,
    });
    return;
  }

  if (erroCodigo === 131031) {
    await pausarCampanha({
      campanhaId: params.campanhaId,
      empresaId: params.empresaId,
      integracaoWhatsappId: params.integracaoWhatsappId,
      status: "pausada_por_conta_bloqueada",
      motivo:
        "A Meta bloqueou/desativou a conta WhatsApp Business durante o disparo.",
      erroCodigoMeta: erroCodigo,
    });
    return;
  }

  if (erroCodigo === 131042 || erroCodigo === 368) {
    const falhasCriticas = await contarFalhasMetaCampanha(
      params.campanhaId,
      erroCodigo
    );

    if (falhasCriticas === null || falhasCriticas < 3) {
      return;
    }

    const descricaoErro =
      erroCodigo === 131042
        ? "pendencia de pagamento na conta WhatsApp Business"
        : "restricao ou bloqueio informado pela Meta";

    await cancelarCampanhaDisparo({
      campanhaId: params.campanhaId,
      empresaId: params.empresaId,
      usuarioId: null,
      motivo:
        `Campanha cancelada automaticamente ao atingir 3 falhas Meta ${erroCodigo} (${descricaoErro}). ` +
        `Ultima falha: ${mensagem}`,
      automatico: true,
      erroCodigoMeta: erroCodigo,
      ocorrenciasErroMeta: falhasCriticas,
    });
    return;
  }

  if (erroCodigo === ERRO_META_SPAM_RATE_LIMIT) {
    const falhasConsecutivas = await contarFalhasConsecutivasMetaCampanha(
      params.campanhaId,
      ERRO_META_SPAM_RATE_LIMIT,
      LIMITE_CONSECUTIVO_SPAM_RATE_LIMIT
    );

    if (
      falhasConsecutivas === null ||
      falhasConsecutivas < LIMITE_CONSECUTIVO_SPAM_RATE_LIMIT
    ) {
      return;
    }

    await aplicarCooldownTemporarioCampanha131048({
      campanhaId: params.campanhaId,
      empresaId: params.empresaId,
      consecutivas: falhasConsecutivas,
    });
    return;
  }

  // Erros de destinatario/qualidade individuais (ex.: 131026, 131049,
  // 130472) permanecem registrados no item/contato, mas nao interrompem
  // mais toda a campanha. Tambem removemos o breaker generico por volume
  // total de falhas: a decisao de parar passa a depender de erro critico
  // da conta ou de 131048 consecutivo.
  return;
}

async function atualizarItemComResultado(
  item: DisparoItemRow,
  resultado: Awaited<ReturnType<typeof enviarTemplateDisparo>>
) {
  const agora = new Date().toISOString();
  const metadataAtual = objeto(item.metadata_json);

  const { error } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .update({
      status: resultado.ok ? "enviado" : "falha",
      contato_id: resultado.contatoId,
      conversa_id: resultado.conversaId,
      conversa_protocolo_id: resultado.conversaProtocoloId,
      message_id: resultado.messageId,
      status_http: resultado.statusHttp,
      erro: resultado.erro,
      erro_codigo_meta: resultado.erroCodigoMeta,
      meta_response: resultado.metaResponse,
      locked_at: null,
      processed_at: agora,
      updated_at: agora,
      metadata_json: {
        ...metadataAtual,
        nome_contato_final: resultado.nomeContato,
        mensagem_template: resultado.mensagemTemplate,
      },
    })
    .eq("id", item.id).eq("empresa_id", item.empresa_id).eq("status", "processando").eq("tentativas", item.tentativas);

  if (error) {
    throw new Error(`Erro ao atualizar item de disparo: ${error.message}`);
  }
}

async function reagendarItemComErro(item: DisparoItemRow, erro: string) {
  const { data: atual, error: leitura } = await supabaseAdmin.from("whatsapp_disparo_itens")
    .select("status,meta_envio_iniciado_em,tentativas").eq("id", item.id).eq("empresa_id", item.empresa_id).single();
  if (leitura) throw new Error(leitura.message);
  if (atual.status !== "processando" || atual.meta_envio_iniciado_em || atual.tentativas !== item.tentativas) return "reconciliacao_pendente";
  const agora = new Date();
  const tentativas = Number(item.tentativas || 0);
  const maxTentativas = Number(item.max_tentativas || 3);
  const metadataAtual = objeto(item.metadata_json);
  const erroEstrutural = classificarErroEstruturalCampanhaDisparo(erro);

  if (erroEstrutural) {
    await supabaseAdmin
      .from("whatsapp_disparo_itens")
      .update({
        status: "falha",
        erro,
        locked_at: null,
        processed_at: agora.toISOString(),
        updated_at: agora.toISOString(),
        metadata_json: {
          ...metadataAtual,
          falha_interna: true,
          falha_estrutural: true,
          erro_estrutural_chave: erroEstrutural.chave,
        },
      })
      .eq("id", item.id).eq("status", "processando").eq("tentativas", item.tentativas).is("meta_envio_iniciado_em", null);

    return "falha";
  }

  if (tentativas >= maxTentativas) {
    await supabaseAdmin
      .from("whatsapp_disparo_itens")
      .update({
        status: "falha",
        erro,
        locked_at: null,
        processed_at: agora.toISOString(),
        updated_at: agora.toISOString(),
        metadata_json: {
          ...metadataAtual,
          falha_interna: true,
        },
      })
      .eq("id", item.id).eq("status", "processando").eq("tentativas", item.tentativas).is("meta_envio_iniciado_em", null);

    return "falha";
  }

  const nextAttemptAt = new Date(
    agora.getTime() + backoffSegundos(tentativas) * 1000
  ).toISOString();

  await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .update({
      status: "pendente",
      erro,
      locked_at: null,
      next_attempt_at: nextAttemptAt,
      qstash_message_id: null,
      qstash_publicado_at: null,
      qstash_erro: null,
      updated_at: agora.toISOString(),
      metadata_json: {
        ...metadataAtual,
        retry_agendado_em: nextAttemptAt,
      },
    })
    .eq("id", item.id).eq("status", "processando").eq("tentativas", item.tentativas).is("meta_envio_iniciado_em", null);

  return "reagendado";
}

async function processarItemDisparo(item: DisparoItemRow) {
  const campanha = await buscarCampanha(item.campanha_id);

  if (!["pendente", "enviando"].includes(campanha.status)) {
    const agora = new Date().toISOString();
    const motivoCancelamento =
      campanha.pausa_motivo ||
      campanha.erro ||
      "Campanha encerrada antes do processamento deste item.";

    await supabaseAdmin
      .from("whatsapp_disparo_itens")
      .update({
        status: "cancelado",
        erro: motivoCancelamento,
        locked_at: null,
        processed_at: agora,
        updated_at: agora,
      })
      .eq("id", item.id);

    await atualizarReservaLimiteMeta({
      reservaIds: campanha.limite_meta_reserva_ids || [],
      telefone: item.numero,
      status: "cancelado",
      metadataJson: {
        campanha_disparo_id: campanha.id,
        item_disparo_id: item.id,
        motivo_cancelamento: motivoCancelamento,
      },
    });

    await recalcularCampanha(campanha.id);
    await sincronizarAgendamentosCampanha(campanha.id);

    return { status: "cancelado" as const };
  }

  const [template, integracao] = await Promise.all([
    buscarTemplate(campanha.template_id, campanha.empresa_id),
    buscarIntegracao(campanha.integracao_whatsapp_id, campanha.empresa_id),
  ]);

  const integracaoDesconectada =
    String(integracao.status || "").toLowerCase() === "desconectada" ||
    String(integracao.status || "").toLowerCase() === "disconnected" ||
    String(integracao.phone_number_status || "").toUpperCase() ===
      "DISCONNECTED";

  if (integracaoDesconectada) {
    const motivo =
      "Campanha cancelada porque a integração WhatsApp está desconectada. Reconecte o número antes de realizar novos disparos.";

    await cancelarCampanhaDisparo({
      campanhaId: campanha.id,
      empresaId: campanha.empresa_id,
      usuarioId: null,
      motivo,
      automatico: true,
    });

    return { status: "cancelado" as const };
  }

  const classificacaoLista = await classificarDestinatariosPorOptIn({
    supabase: supabaseAdmin,
    empresaId: item.empresa_id,
    integracaoWhatsappId: item.integracao_whatsapp_id,
    phoneNumberId: integracao.phone_number_id,
    destinatarios: [
      {
        contatoId: item.contato_id,
        telefone: item.telefone_normalizado || item.numero,
      },
    ],
  });
  const politicaLista = validarPoliticaListaDisparo({
    categoria: template.categoria,
    totalContatosFrios: classificacaoLista.totalFrios,
    responsabilidadeListaFriaConfirmada:
      objeto(campanha.metadata_json)
        .responsabilidade_lista_fria_confirmada === true,
  });
  const consentimentoRegistrado = objeto(
    objeto(campanha.metadata_json).consentimento_template_sem_opt_out
  );
  const consentimentoSemOptOut = validarConsentimentoSemOptOut({
    categoria: template.categoria,
    optOutHabilitado: template.opt_out_habilitado,
    cienciaRiscos:
      consentimentoRegistrado.ciencia_riscos === true &&
      consentimentoRegistrado.template_id === template.id,
    autorizacaoContatos:
      consentimentoRegistrado.autorizacao_contatos === true &&
      consentimentoRegistrado.template_id === template.id,
  });
  const templateEhMarketing =
    String(template.categoria || "").trim().toLowerCase() === "marketing";

  if (!politicaLista.ok || !consentimentoSemOptOut.ok) {
    const agora = new Date().toISOString();
    const motivoCancelamento = !politicaLista.ok
      ? politicaLista.error
      : !consentimentoSemOptOut.ok
        ? consentimentoSemOptOut.error
        : "Confirmação de envio não encontrada.";
    const motivoCodigo = !politicaLista.ok
      ? String(politicaLista.code || "politica_lista_fria")
      : "confirmacao_sem_opt_out_ausente";

    await supabaseAdmin
      .from("whatsapp_disparo_itens")
      .update({
        status: "cancelado",
        erro: motivoCancelamento,
        locked_at: null,
        processed_at: agora,
        updated_at: agora,
        metadata_json: {
          ...objeto(item.metadata_json),
          motivo_cancelamento: motivoCodigo,
          opt_in_phone_number_id: classificacaoLista.phoneNumberId,
          opt_in_revalidado_em: agora,
        },
      })
      .eq("id", item.id);

    await atualizarReservaLimiteMeta({
      reservaIds: campanha.limite_meta_reserva_ids || [],
      telefone: item.numero,
      status: "cancelado",
      metadataJson: {
        campanha_disparo_id: campanha.id,
        item_disparo_id: item.id,
        motivo_cancelamento: motivoCodigo,
      },
    });

    await recalcularCampanha(campanha.id);
    await sincronizarAgendamentosCampanha(campanha.id);

    return { status: "cancelado" as const };
  }

  if (
    await telefoneEstaSuprimido({
      empresaId: item.empresa_id,
      telefone: item.telefone_normalizado || item.numero,
      categoria: template.categoria || "",
    })
  ) {
    const agora = new Date().toISOString();
    const motivoCancelamento =
      "Envio cancelado porque o contato solicitou opt-out para esta categoria de template.";

    await supabaseAdmin
      .from("whatsapp_disparo_itens")
      .update({
        status: "cancelado",
        erro: motivoCancelamento,
        locked_at: null,
        processed_at: agora,
        updated_at: agora,
        metadata_json: {
          ...objeto(item.metadata_json),
          motivo_cancelamento: "whatsapp_opt_out",
        },
      })
      .eq("id", item.id);

    await atualizarReservaLimiteMeta({
      reservaIds: campanha.limite_meta_reserva_ids || [],
      telefone: item.numero,
      status: "cancelado",
      metadataJson: {
        campanha_disparo_id: campanha.id,
        item_disparo_id: item.id,
        motivo_cancelamento: "whatsapp_opt_out",
      },
    });

    await recalcularCampanha(campanha.id);
    await sincronizarAgendamentosCampanha(campanha.id);

    return { status: "cancelado" as const };
  }

  if (
    templateEhMarketing &&
    await telefoneEstaEmCooldownDisparo({
      empresaId: item.empresa_id,
      telefone: item.telefone_normalizado || item.numero,
      categoria: "marketing",
    })
  ) {
    const agora = new Date().toISOString();
    const motivoCancelamento =
      "Envio cancelado porque a Meta recusou uma entrega recente para este contato por limite de qualidade ou frequencia.";

    await supabaseAdmin
      .from("whatsapp_disparo_itens")
      .update({
        status: "cancelado",
        erro: motivoCancelamento,
        locked_at: null,
        processed_at: agora,
        updated_at: agora,
        metadata_json: {
          ...objeto(item.metadata_json),
          motivo_cancelamento: "whatsapp_disparo_cooldown_meta_131049",
        },
      })
      .eq("id", item.id);

    await atualizarReservaLimiteMeta({
      reservaIds: campanha.limite_meta_reserva_ids || [],
      telefone: item.numero,
      status: "cancelado",
      metadataJson: {
        campanha_disparo_id: campanha.id,
        item_disparo_id: item.id,
        motivo_cancelamento: "whatsapp_disparo_cooldown_meta_131049",
      },
    });

    await recalcularCampanha(campanha.id);
    await sincronizarAgendamentosCampanha(campanha.id);

    return { status: "cancelado" as const };
  }

  let variaveis = normalizarVariaveis(item.variaveis);
  let nomeContato = item.nome_contato;
  let origem = "disparo_template_fila";

  if (item.automacao_agendamento_id) {
    const agendado = await resolverDisparoAgendadoParaFila({
      agendamentoId: item.automacao_agendamento_id,
      templatePayload: template.payload || null,
    });

    variaveis = agendado.variaveis;
    nomeContato = agendado.nomeContato || nomeContato;
    origem = "disparo_template_agendado_fila";
  } else {
    variaveis = await resolverVariaveisContatoNoEnvio({
      campanha,
      item,
      variaveis,
    });
  }

  const resultado = await enviarTemplateDisparo({
    antesEnvioMeta: async () => {
      const { data, error } = await supabaseAdmin.from("whatsapp_disparo_itens")
        .update({ meta_envio_iniciado_em: new Date().toISOString() })
        .eq("id", item.id).eq("empresa_id", item.empresa_id)
        .eq("status", "processando").eq("tentativas", item.tentativas)
        .is("meta_envio_iniciado_em", null).select("id").maybeSingle();
      if (error || !data) throw new Error(error?.message || "Tentativa de envio não pertence ao worker.");
    },
    empresaId: item.empresa_id,
    integracaoWhatsappId: item.integracao_whatsapp_id,
    usuarioId: item.usuario_id || campanha.usuario_id,
    numero: item.numero,
    nomeContato,
    variaveis,
    template,
    integracao,
    reservaIdsLimiteMeta: campanha.limite_meta_reserva_ids || [],
    campanhaId: campanha.id,
    itemId: item.id,
    origem,
  });

  await atualizarItemComResultado(item, resultado);
  await recalcularCampanha(campanha.id);
  await sincronizarAgendamentosCampanha(campanha.id);

  if (!resultado.ok) {
    if (
      templateEhMarketing &&
      resultado.erroCodigoMeta === ERRO_META_LIMITE_QUALIDADE_MARKETING
    ) {
      try {
        await registrarCooldownDisparoMeta131049({
          empresaId: item.empresa_id,
          telefone: item.telefone_normalizado || item.numero,
          categoria: template.categoria || "",
          contatoId: resultado.contatoId || item.contato_id || null,
          integracaoWhatsappId: item.integracao_whatsapp_id,
          campanhaId: campanha.id,
          itemId: item.id,
          mensagemExternaId: resultado.messageId,
          metadataJson: {
            origem: "resposta_envio_meta",
            erro: resultado.erro,
          },
        });
      } catch (cooldownError) {
        console.warn("[WHATSAPP DISPARO] Erro ao registrar cooldown 131049:", {
          itemId: item.id,
          campanhaId: campanha.id,
          erro:
            cooldownError instanceof Error
              ? cooldownError.message
              : "Erro desconhecido.",
        });
      }
    }

    await avaliarCircuitBreakerCampanha({
      campanhaId: campanha.id,
      empresaId: campanha.empresa_id,
      integracaoWhatsappId: campanha.integracao_whatsapp_id,
      erroCodigoMeta: resultado.erroCodigoMeta,
      erroMensagem: resultado.erro,
    });
    // Na fila única qualquer falha abre uma vaga para buscar outro contato,
    // desde que a campanha permaneça ativa e exista capacidade Meta.
    // A função SQL preserva o comportamento seletivo das campanhas legadas.
    const ativados = await ativarReservasCampanha(campanha.id);
    if (ativados > 0) await recalcularCampanha(campanha.id);
  }

  return { status: resultado.ok ? "enviado" as const : "falha" as const };
}

async function buscarItemDisparoStatus(itemId: string) {
  const { data, error } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .select(
      "id, campanha_id, integracao_whatsapp_id, automacao_agendamento_id, status, tentativas, max_tentativas"
    )
    .eq("id", itemId)
    .maybeSingle();

  if (error) {
    throw new Error(`Erro ao buscar item de disparo: ${error.message}`);
  }

  return data || null;
}

export async function processarItemDisparoPorId(itemId: string) {
  const itemIdNormalizado = String(itemId || "").trim();

  if (!itemIdNormalizado) {
    return {
      ok: false,
      processado: false,
      status: "item_id_ausente",
    };
  }

  if (!(await filaDisparosDisponivel())) {
    throw new Error("Fila de disparos temporariamente suspensa.");
  }

  const { data, error } = await supabaseAdmin.rpc(
    "reivindicar_whatsapp_disparo_item",
    {
      p_item_id: itemIdNormalizado,
    }
  );

  if (error) {
    if (erroBancoDisparo(error.message)) await suspenderFilaPorInstabilidade(error.message);
    throw new Error(`Erro ao reivindicar item de disparo: ${error.message}`);
  }

  const item = (Array.isArray(data) ? data[0] || null : data || null) as
    | DisparoItemRow
    | null;

  if (!item) {
    const atual = await buscarItemDisparoStatus(itemIdNormalizado);

    // O RPC pode cancelar o próprio item por cooldown antes de reivindicá-lo.
    // Um callback duplicado de item terminal também não deve parar a esteira.
    if (atual && ["enviado", "falha", "cancelado"].includes(atual.status)) {
      await publicarProximoItemCampanhaQstash({
        campanhaId: String(atual.campanha_id),
        integracaoWhatsappId: String(atual.integracao_whatsapp_id),
      });
    }

    return {
      ok: true,
      processado: false,
      status: "ignorado",
      motivo: atual ? `status_atual_${atual.status}` : "item_nao_encontrado",
      itemId: itemIdNormalizado,
    };
  }

  try {
    const campanhaCooldown = await buscarCampanha(item.campanha_id);
    const cooldownRestante =
      segundosRestantesCooldown131048(campanhaCooldown);

    if (cooldownRestante > 0) {
      const proximaTentativaEm = await adiarItemPorCooldownCampanha(
        item,
        cooldownRestante
      );
      const republicado = await republicarItemDisparoQstash({
        item,
        delaySegundos: cooldownRestante,
      });

      return {
        ok: true,
        processado: false,
        status: "aguardando_meta",
        itemId: item.id,
        campanhaId: item.campanha_id,
        republicado,
        proximaTentativaEm,
        proximaTentativaEmSegundos: cooldownRestante,
      };
    }

    // Mantém uma esteira curta: assim que um worker começa, publica somente
    // o próximo item. Com parallelism=2 haverá no máximo dois workers ativos
    // por integração, sem enfileirar a campanha inteira de uma vez.
    try {
      const publicado = await publicarProximoItemCampanhaQstash({
        campanhaId: item.campanha_id,
        integracaoWhatsappId: item.integracao_whatsapp_id,
      });
      if (!publicado) await garantirMonitoramentoCampanhaDisparo(item.campanha_id);
    } catch (publicacaoError) {
      const erroPublicacao =
        publicacaoError instanceof Error
          ? publicacaoError.message
          : "Erro desconhecido.";

      console.error(
        "[WHATSAPP DISPARO QSTASH] Item iniciado, mas o próximo não foi publicado:",
        {
          itemId: item.id,
          campanhaId: item.campanha_id,
          erro: erroPublicacao,
        }
      );

      if (erroBancoDisparo(erroPublicacao)) {
        // Falha do banco não significa indisponibilidade do QStash.
        // Este item ainda não iniciou o envio externo; deixa-o para revisão.
        await suspenderFilaPorInstabilidade(erroPublicacao);
        throw new Error(erroPublicacao);
      }
      await ativarFallbackCronCampanha({
        campanhaId: item.campanha_id,
        flowControlKey: obterFlowControlKeyDisparo(
          item.integracao_whatsapp_id
        ),
        erro: erroPublicacao,
      }).catch(() => undefined);
    }

    const resultado = await processarItemDisparo(item);

    return {
      ok: true,
      processado: true,
      status: resultado.status,
      itemId: item.id,
      campanhaId: item.campanha_id,
    };
  } catch (errorItem) {
    const erro =
      errorItem instanceof Error ? errorItem.message : "Erro desconhecido.";

    console.error("[WHATSAPP DISPARO QSTASH] Erro ao processar item:", {
      itemId: item.id,
      campanhaId: item.campanha_id,
      erro,
    });

    if (erroBancoDisparo(erro)) {
      await suspenderFilaPorInstabilidade(erro);
      // Não reenvia um item cujo resultado externo pode ser desconhecido.
      throw errorItem;
    }
    const status = await reagendarItemComErro(item, erro);
    await recalcularCampanha(item.campanha_id);
    await sincronizarAgendamentosCampanha(item.campanha_id);

    if (status === "reconciliacao_pendente") throw errorItem;
    if (status === "falha") {
      await avaliarCircuitBreakerCampanha({
        campanhaId: item.campanha_id,
        empresaId: item.empresa_id,
        integracaoWhatsappId: item.integracao_whatsapp_id,
        erroMensagem: erro,
      });
    }

    if (status === "reagendado") {
      const delaySegundos = backoffSegundos(Number(item.tentativas || 1));
      const republicado = await republicarItemDisparoQstash({
        item,
        delaySegundos,
      });

      return {
        ok: true,
        processado: false,
        status,
        itemId: item.id,
        campanhaId: item.campanha_id,
        republicado,
        proximaTentativaEmSegundos: delaySegundos,
      };
    }

    return {
      ok: true,
      processado: true,
      status,
      itemId: item.id,
      campanhaId: item.campanha_id,
    };
  }
}

type CampanhaMonitoramentoDisparo = {
  id: string;
  integracao_whatsapp_id: string;
  status: string;
  processamento_modo: string | null;
  qstash_watchdog_due_at: string | null;
};

const CAMPOS_MONITORAMENTO_DISPARO =
  "id,integracao_whatsapp_id,status,processamento_modo,qstash_watchdog_due_at";

async function buscarCampanhaMonitoramentoDisparo(campanhaId: string) {
  const { data, error } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .select(CAMPOS_MONITORAMENTO_DISPARO)
    .eq("id", campanhaId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as CampanhaMonitoramentoDisparo | null;
}

function obterUrlWorkerMonitoramentoDisparoQstash() {
  const configurada = process.env.QSTASH_WHATSAPP_DISPARO_WATCHDOG_WORKER_URL;
  if (configurada) return configurada;
  const base = obterBaseUrlAplicacao();
  return base ? `${base}/api/worker/monitorar-disparo-campanha` : "";
}

// O vencimento persistido é a identidade da geração. O CAS impede que
// cron, callbacks duplicados ou duas inicializações criem cadeias paralelas.
async function agendarMonitoramentoCampanhaDisparo(
  campanha: CampanhaMonitoramentoDisparo
) {
  if (!monitoramentoDisparoAtivo(campanha.status, campanha.processamento_modo)) {
    return false;
  }
  const url = obterUrlWorkerMonitoramentoDisparoQstash();
  if (!process.env.QSTASH_TOKEN || !url) {
    throw new Error("QStash ou URL de monitoramento indisponível.");
  }
  const devidoAnterior = campanha.qstash_watchdog_due_at;
  const devido = proximoMonitoramentoDisparo(Date.now());
  let reserva = supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .update({ qstash_watchdog_due_at: devido })
    .eq("id", campanha.id)
    .in("status", ["pendente", "enviando"])
    .eq("processamento_modo", "qstash");
  reserva = devidoAnterior
    ? reserva.eq("qstash_watchdog_due_at", devidoAnterior)
    : reserva.is("qstash_watchdog_due_at", null);
  const { data, error } = await reserva.select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return false;

  try {
    const resultado = await qstash.publishJSON({
      url,
      body: { campanhaId: campanha.id, devido },
      delay: INTERVALO_RECUPERACAO_DISPARO_MS / 1000,
      retries: obterRetryQstash(),
      timeout: 60,
      deduplicationId: `whatsapp-disparo-watchdog-${campanha.id}-${Date.parse(devido)}`,
      label: labelCampanhaQstash(campanha.id),
    });
    if (!extrairMessageIdQstash(resultado)) {
      throw new Error("QStash não confirmou o monitoramento.");
    }
    return true;
  } catch (erro) {
    // Se a publicação falhar, devolve a geração anterior para permitir
    // retry ou recuperação pelo cron. Nunca desfaz uma geração concorrente.
    const { error: erroReserva } = await supabaseAdmin
      .from("whatsapp_disparo_campanhas")
      .update({ qstash_watchdog_due_at: devidoAnterior })
      .eq("id", campanha.id)
      .eq("qstash_watchdog_due_at", devido);
    if (erroReserva) {
      console.error("[WHATSAPP DISPARO WATCHDOG] Falha ao devolver reserva:", erroReserva);
    }
    throw erro;
  }
}

async function garantirMonitoramentoCampanhaDisparo(campanhaId: string) {
  try {
    const campanha = await buscarCampanhaMonitoramentoDisparo(campanhaId);
    if (campanha && monitoramentoDisparoVencido(campanha.qstash_watchdog_due_at, Date.now())) {
      await agendarMonitoramentoCampanhaDisparo(campanha);
    }
  } catch (erro) {
    // O envio inicial não depende do watchdog. O cron de 15 minutos
    // repara a ausência de monitoramento sem interromper o disparo.
    console.error("[WHATSAPP DISPARO WATCHDOG] Falha ao iniciar:", { campanhaId, erro });
  }
}

async function liberarLocksOrfaosCampanhaDisparo(campanhaId: string) {
  const { data, error } = await supabaseAdmin.rpc("reconciliar_itens_orfaos_disparo", { p_campanha_id: campanhaId });
  if (error) throw new Error(error.message);
  return Number(data || 0);
}

// Recupera a cabeça que perdeu o worker/QStash sem resultado externo persistido.
// A reivindicação atômica e os controles de envio existentes continuam sendo a autoridade final.
async function recuperarEncadeamentoCampanhaDisparo(campanha: CampanhaMonitoramentoDisparo) {
  const { data: item, error: erroItem } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .select("id,campanha_id,integracao_whatsapp_id,status,tentativas,max_tentativas,message_id,qstash_message_id,qstash_publicado_at,next_attempt_at,created_at")
    .eq("campanha_id", campanha.id)
    .eq("status", "pendente")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (erroItem) throw new Error(erroItem.message);
  const agora = Date.now();
  if (!item || !deveRecuperarEncadeamentoDisparo(item, agora)) return false;

  const { data: ativos, error: erroAtivos } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .select("id")
    .eq("campanha_id", campanha.id)
    .eq("status", "processando")
    .gte("locked_at", new Date(agora - INTERVALO_RECUPERACAO_DISPARO_MS).toISOString())
    .limit(1);
  if (erroAtivos) throw new Error(erroAtivos.message);
  if (ativos?.length) return false;

  const { data: atual, error: erroAtual } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .select("id")
    .eq("id", item.id)
    .eq("status", "pendente")
    .eq("tentativas", item.tentativas)
    .lt("tentativas", item.max_tentativas)
    .is("message_id", null)
    .filter("qstash_message_id", item.qstash_message_id ? "eq" : "is", item.qstash_message_id ?? null)
    .maybeSingle();
  if (erroAtual) throw new Error(erroAtual.message);
  if (!atual) return false;
  const campanhaAtual = await buscarCampanhaMonitoramentoDisparo(campanha.id);
  if (!campanhaAtual || !monitoramentoDisparoAtivo(campanhaAtual.status, campanhaAtual.processamento_modo)) return false;

  const flowControlKey = obterFlowControlKeyDisparo(campanha.integracao_whatsapp_id);
  const publicacao = await publicarItemDisparoQstash({
    item,
    campanhaId: campanha.id,
    flowControlKey,
    tentativaPublicacao: tentativaPublicacaoRecuperacaoDisparo(agora),
  });
  if (!publicacao.ok) {
    // Se a publicação nem chegou a começar (token/URL ausente), a cabeça
    // ainda pode ter um ID remoto. Libera somente a identidade validada.
    const { error: erroLiberacao } = await supabaseAdmin
      .from("whatsapp_disparo_itens")
      .update({ qstash_message_id: null, qstash_publicado_at: null })
      .eq("id", item.id)
      .eq("status", "pendente")
      .eq("tentativas", item.tentativas)
      .is("message_id", null)
      .filter("qstash_message_id", item.qstash_message_id ? "eq" : "is", item.qstash_message_id ?? null);
    if (erroLiberacao) throw new Error(erroLiberacao.message);
    await ativarFallbackCronCampanha({
      campanhaId: campanha.id,
      flowControlKey,
      erro: publicacao.erro || "Falha na recuperação do encadeamento QStash.",
    });
    return false;
  }
  console.info("[WHATSAPP DISPARO QSTASH] Encadeamento recuperado:", {
    campanhaId: campanha.id, itemId: item.id,
  });
  return true;
}

export async function monitorarCampanhaDisparoQstash(campanhaId: string, devido: string) {
  const campanha = await buscarCampanhaMonitoramentoDisparo(campanhaId);
  if (!campanha || !monitoramentoDisparoAtivo(campanha.status, campanha.processamento_modo) ||
      !mesmoMonitoramentoDisparo(campanha.qstash_watchdog_due_at, devido)) {
    return { ok: true, ativo: false, recuperado: false };
  }

  // Reserva e publica a próxima geração antes de verificar a fila. Mesmo
  // um timeout durante a verificação não perde a próxima oportunidade.
  const agendado = await agendarMonitoramentoCampanhaDisparo(campanha);
  if (!agendado) return { ok: true, ativo: false, recuperado: false };
  // Antes de olhar a cabeça da fila, devolve locks órfãos sem qualquer
  // evidência de envio externo. Workers vivos nunca entram aqui (janela de 5 min).
  await liberarLocksOrfaosCampanhaDisparo(campanha.id);

  // Repara uma projeção que não foi publicada após a última alteração de item.
  const autorizado = await filaDisparosDisponivel();
  const resumo = autorizado ? await reconciliarCampanhaDisparo(campanha.id) : await recalcularCampanha(campanha.id);
  if (resumo?.status === "concluida") {
    await sincronizarAgendamentosCampanha(campanha.id);
    return { ok: true, ativo: false, recuperado: false };
  }
  const recuperado = autorizado && await recuperarEncadeamentoCampanhaDisparo(campanha);
  return { ok: true, ativo: true, recuperado };
}

// Última camada de segurança: chamada somente pelo cron de fila existente.
// Uma consulta indexada seleciona campanhas sem watchdog ou vencidas.
export async function recuperarEncadeamentosDisparoQstash() {
  const limite = new Date(Date.now() - TOLERANCIA_MONITORAMENTO_DISPARO_MS).toISOString();
  const { data: campanhas, error } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .select(CAMPOS_MONITORAMENTO_DISPARO)
    .in("status", ["pendente", "enviando"])
    .eq("processamento_modo", "qstash")
    .or(`qstash_watchdog_due_at.is.null,qstash_watchdog_due_at.lte.${limite}`)
    .order("qstash_watchdog_due_at", { ascending: true, nullsFirst: true })
    .limit(50);
  if (error) throw new Error(error.message);

  let recuperados = 0;
  let monitoresReativados = 0;
  let falhas = 0;
  for (const campanha of (campanhas || []) as CampanhaMonitoramentoDisparo[]) {
    try {
      let agendado = false;
      try {
        agendado = await agendarMonitoramentoCampanhaDisparo(campanha);
        if (!agendado) continue; // Outro worker já assumiu a geração.
        monitoresReativados++;
      } catch (erro) {
        // Se o próprio QStash estiver indisponível, ainda tenta recuperar
        // a cabeça pelo fallback existente, antes do processamento da fila.
        falhas++;
        console.error("[WHATSAPP DISPARO WATCHDOG] Falha ao reativar:", {
          campanhaId: campanha.id, erro,
        });
      }
      await liberarLocksOrfaosCampanhaDisparo(campanha.id);
      if (await filaDisparosDisponivel()) {
        await reconciliarCampanhaDisparo(campanha.id);
        if (await recuperarEncadeamentoCampanhaDisparo(campanha)) recuperados++;
      } else await recalcularCampanha(campanha.id);
    } catch (erro) {
      falhas++;
      console.error("[WHATSAPP DISPARO WATCHDOG] Falha na recuperação:", {
        campanhaId: campanha.id, erro,
      });
    }
  }
  return { ok: falhas === 0, recuperados, monitoresReativados, falhas };
}

export async function processarFilaDisparosWhatsapp(params: {
  limite?: number;
  lockTimeoutMinutos?: number;
  apenasSemQstash?: boolean;
} = {}) {
  // Fallback é contingência, não uma segunda esteira de alto volume.
  const limite = 1;
  const lockTimeoutMinutos = normalizarInteiro(
    params.lockTimeoutMinutos ??
      process.env.WHATSAPP_DISPARO_QUEUE_LOCK_TIMEOUT_MINUTES,
    5,
    1,
    60
  );

  if (!(await filaDisparosDisponivel())) {
    return { ok: true, buscados: 0, enviados: 0, falhas: 0, reagendados: 0, ignorados: 0, limite, lockTimeoutMinutos, apenasSemQstash: params.apenasSemQstash || false };
  }

  // Reavalia campanhas aguardando capacidade Meta liberada na janela
  // móvel de 24h. Nunca enfileira reservas antes da validação no banco.
  const { data: candidatas, error: erroCandidatas } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .select("id")
    .contains("metadata_json", { contingencia_reserva_ativa: true })
    .in("status", ["pendente", "enviando", "concluida"])
    .order("updated_at", { ascending: false })
    .limit(1);
  if (erroCandidatas) {
    await suspenderFilaPorInstabilidade(erroCandidatas.message);
    throw new Error(erroCandidatas.message);
  }
  for (const campanha of candidatas || []) {
    await ativarReservasCampanha(String(campanha.id));
  }

  const { data, error } = await supabaseAdmin.rpc(
    "reivindicar_whatsapp_disparo_itens",
    {
      p_limite: limite,
      p_lock_timeout_minutos: lockTimeoutMinutos,
      p_apenas_sem_qstash: params.apenasSemQstash || false,
    }
  );

  if (error) {
    if (erroBancoDisparo(error.message)) await suspenderFilaPorInstabilidade(error.message);
    throw new Error(`Erro ao buscar fila de disparos: ${error.message}`);
  }

  const itens = ((Array.isArray(data) ? data : []) || []) as DisparoItemRow[];
  let enviados = 0;
  let falhas = 0;
  let reagendados = 0;
  let ignorados = 0;

  for (const item of itens) {
    try {
      const resultado = await processarItemDisparo(item);

      if (resultado.status === "enviado") enviados += 1;
      if (resultado.status === "falha") falhas += 1;
      if (resultado.status === "cancelado") ignorados += 1;
    } catch (errorItem) {
      const erro =
        errorItem instanceof Error ? errorItem.message : "Erro desconhecido.";
      console.error("[WHATSAPP DISPARO FILA] Erro ao processar item:", {
        itemId: item.id,
        campanhaId: item.campanha_id,
        erro,
      });

      if (erroBancoDisparo(erro)) {
        // A Meta pode ter aceitado o envio antes da falha de persistência.
        // Mantém o item para reconciliação, sem dispará-lo novamente.
        await suspenderFilaPorInstabilidade(erro);
        break;
      }
      const status = await reagendarItemComErro(item, erro);
      if (status === "reconciliacao_pendente") { ignorados += 1; continue; }
      if (status === "reagendado") reagendados += 1;
      if (status === "falha") {
        falhas += 1;
        await avaliarCircuitBreakerCampanha({
          campanhaId: item.campanha_id,
          empresaId: item.empresa_id,
          integracaoWhatsappId: item.integracao_whatsapp_id,
          erroMensagem: erro,
        });
      }

      await recalcularCampanha(item.campanha_id);
      await sincronizarAgendamentosCampanha(item.campanha_id);
    }
  }

  return {
    ok: true,
    buscados: itens.length,
    enviados,
    falhas,
    reagendados,
    ignorados,
    limite,
    lockTimeoutMinutos,
    apenasSemQstash: params.apenasSemQstash || false,
  };
}

export async function atualizarItemDisparoPeloWebhook({
  messageId,
  statusNormalizado,
  erro,
  erroCodigoMeta,
  rawStatus,
  reconciliarCampanha = true,
  itemPrecarregado,
}: WebhookStatusUpdateParams) {
  const mensagemExternaId = String(messageId || "").trim();

  if (!mensagemExternaId) {
    return { found: false, updated: false, reason: "message_id_ausente" };
  }

  let item: any = itemPrecarregado ?? null;
  if (itemPrecarregado === undefined) {
    const { data, error } = await supabaseAdmin.from("whatsapp_disparo_itens")
      .select("id, campanha_id, empresa_id, integracao_whatsapp_id, template_id, contato_id, numero, telefone_normalizado, status, metadata_json")
      .eq("message_id", mensagemExternaId).maybeSingle();
    if (error) return { found: false, updated: false, reason: error.message };
    item = data;
  }
  if (!item) return { found: false, updated: false, reason: "item_nao_encontrado" };

  const metadataAtual = objeto(item.metadata_json);
  const agora = new Date().toISOString();
  const falhou = statusNormalizado === "falha";

  // O worker já marca o item como enviado quando a Meta aceita o envio.
  // delivered/read não mudam o resultado comercial do item e não precisam
  // reescrever a mesma linha (nem disparar novamente os triggers de contador).
  if (!falhou && item.status === "enviado") {
    return { found: true, updated: false, itemId: item.id, campanhaId: String(item.campanha_id), status: "enviado", reason: "item_ja_enviado" };
  }
  if (falhou && item.status === "falha" && Number(item.erro_codigo_meta || 0) === Number(erroCodigoMeta || 0)) {
    return { found: true, updated: false, itemId: item.id, campanhaId: String(item.campanha_id), status: "falha", reason: "falha_ja_registrada" };
  }

  const { error: updateError } = await supabaseAdmin
    .from("whatsapp_disparo_itens")
    .update({
      status: falhou ? "falha" : "enviado",
      erro: falhou ? erro || "Falha informada pela Meta." : null,
      erro_codigo_meta: falhou ? erroCodigoMeta || null : null,
      processed_at: agora,
      updated_at: agora,
      metadata_json: {
        ...metadataAtual,
        ultimo_status_meta: statusNormalizado,
        webhook_status_raw: rawStatus || null,
        status_meta_recebido_em: agora,
      },
    })
    .eq("id", item.id);

  if (updateError) {
    throw new Error(
      `Erro ao atualizar item de disparo pelo webhook: ${updateError.message}`
    );
  }

  if (reconciliarCampanha) {
    // Os webhooks da Meta chegam em rajadas. Uma reconciliação QStash
    // por janela/campanha evita repetir UPDATEs e disputar locks no Postgres.
    const campanhaId = String(item.campanha_id);
    const fila = await agendarReconciliacaoCampanhaDisparo(campanhaId);
    if (!fila.ok) {
      // Contingência: mantém o processamento mesmo sem QStash disponível.
      await reconciliarCampanhaDisparo(campanhaId);
    }
  }

  if (falhou) {
    if (erroCodigoMeta === ERRO_META_LIMITE_QUALIDADE_MARKETING) {
      try {
        const { data: templateCooldown } = await supabaseAdmin
          .from("whatsapp_templates")
          .select("categoria")
          .eq("id", item.template_id)
          .maybeSingle();

        if (
          String(templateCooldown?.categoria || "")
            .trim()
            .toLowerCase() === "marketing"
        ) {
          await registrarCooldownDisparoMeta131049({
            empresaId: String(item.empresa_id),
            telefone: String(item.telefone_normalizado || item.numero || ""),
            categoria: "marketing",
            contatoId: item.contato_id ? String(item.contato_id) : null,
            integracaoWhatsappId: String(item.integracao_whatsapp_id),
            campanhaId: String(item.campanha_id),
            itemId: String(item.id),
            mensagemExternaId,
            metadataJson: {
              origem: "webhook_status_meta",
              erro,
              raw_status: rawStatus || null,
            },
          });
        }
      } catch (cooldownError) {
        console.warn("[WHATSAPP DISPARO] Erro ao registrar cooldown 131049:", {
          itemId: item.id,
          campanhaId: item.campanha_id,
          erro:
            cooldownError instanceof Error
              ? cooldownError.message
              : "Erro desconhecido.",
        });
      }
    }

    await avaliarCircuitBreakerCampanha({
      campanhaId: String(item.campanha_id),
      empresaId: String(item.empresa_id),
      integracaoWhatsappId: String(item.integracao_whatsapp_id),
      erroCodigoMeta: erroCodigoMeta || null,
      erroMensagem: erro || null,
    });
  }

  return {
    found: true,
    updated: true,
    itemId: item.id,
    campanhaId: String(item.campanha_id),
    status: falhou ? "falha" : "enviado",
  };
}

export function normalizarTelefoneItemDisparo(valor: string) {
  return limparNumeroDisparo(valor);
}
