import { resolverPricingRealizado } from "@/lib/whatsapp/pricing-realized";
import { registrarConfirmacoesProtocolosDisparo, agendarProtocolosDisparo } from "@/lib/whatsapp/disparo-protocolos-outbox";
import {
  extractIncomingMessages,
  extractMessageStatuses,
  extractTemplateCategoryUpdates,
  extractTemplateStatusUpdates,
  countCoexistenceWebhookItems,
  type WhatsAppWebhookBody,
} from "@/lib/whatsapp/meta";
import { findWhatsAppIntegrationByPhoneNumberId } from "@/lib/whatsapp/find-integration";
import { findOrCreateWhatsAppContact } from "@/lib/whatsapp/find-or-create-contact";
import { findOrCreateWhatsAppConversation } from "@/lib/whatsapp/find-or-create-conversation";
import { saveIncomingWhatsAppMessage } from "@/lib/whatsapp/save-incoming-message";
import { processAutomationEngine } from "@/lib/automacoes/process-automation-engine";
import { updateWhatsAppMessageStatus } from "@/lib/whatsapp/update-message-status";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  baixarAudioWhatsApp,
  WhatsAppMediaAuthenticationError,
} from "@/lib/whatsapp/baixar-audio-whatsapp";
import { getWhatsAppMediaAccessToken } from "@/lib/whatsapp/access-token";
import {
  transcreverAudioComIA,
  OpenAITranscriptionAuthenticationError,
} from "@/lib/ia/transcrever-audio";
import { sendWhatsAppTextMessage } from "@/lib/whatsapp/send-text-message";
import { atribuirCampanhaPorMensagemWhatsApp } from "@/lib/rastreamento/atribuir-campanha-whatsapp";
import { salvarAtribuicaoMetaAnuncio } from "@/lib/whatsapp/meta-attribution";
import {
  agendarReconciliacaoCampanhaDisparo,
  atualizarItemDisparoPeloWebhook,
} from "@/lib/whatsapp/disparo-fila";
import { processarMensagemRecebidaParaOptOut } from "@/lib/whatsapp/opt-out";
import { obterFeedbackOptOut } from "@/lib/whatsapp/opt-out-policy";
import { getWhatsAppAccessToken } from "@/lib/whatsapp/access-token";
import { processCoexistenceWebhookBody } from "@/lib/whatsapp/process-coexistence-webhook";
import { processTemplateWebhookUpdates } from "@/lib/whatsapp/process-template-webhook";
import { empresaComRecebimentoWhatsappSuspenso } from "@/lib/whatsapp/inadimplencia";
import { recuperarInteresseMensagemIndisponivel } from "@/lib/whatsapp/recuperar-mensagem-indisponivel-anuncio";
import { automacoesEmpresaEstaoBloqueadas } from "@/lib/assinaturas/bloqueio-operacional";
import { processarAlertaFranquiaService } from "@/lib/whatsapp/service-quota";
import { registrarPricingStatusEventoMeta } from "@/lib/whatsapp/pricing-status-events";

const supabaseAdmin = getSupabaseAdmin();

function logOperacional(...args: unknown[]) {
  if (String(process.env.LOG_OPERACIONAL_DEBUG || "").toLowerCase() !== "true") {
    return;
  }

  console.log(...args);
}

class OptOutCriticalError extends Error {}

function perf(label: string, inicio: number, extra?: Record<string, any>) {
  logOperacional(`[PERF] ${label}`, {
    tempo_ms: Date.now() - inicio,
    ...(extra || {}),
  });
}

function tipoMensagemParaAutomacao(tipoMensagem: string) {
  if (tipoMensagem === "imagem") return "imagem";
  if (tipoMensagem === "documento") return "documento";
  if (tipoMensagem === "audio") return "audio";
  if (tipoMensagem === "video") return "video";
  return "texto";
}

function extrairMediaId(message: any, metadataJson: any) {
  return (
    metadataJson?.media_id ||
    metadataJson?.image?.id ||
    metadataJson?.document?.id ||
    metadataJson?.audio?.id ||
    metadataJson?.video?.id ||
    message.rawMessage?.image?.id ||
    message.rawMessage?.document?.id ||
    message.rawMessage?.audio?.id ||
    message.rawMessage?.video?.id ||
    null
  );
}

function extrairMimeType(message: any, metadataJson: any) {
  return (
    metadataJson?.mime_type ||
    metadataJson?.image?.mime_type ||
    metadataJson?.document?.mime_type ||
    metadataJson?.audio?.mime_type ||
    metadataJson?.video?.mime_type ||
    message.rawMessage?.image?.mime_type ||
    message.rawMessage?.document?.mime_type ||
    message.rawMessage?.audio?.mime_type ||
    message.rawMessage?.video?.mime_type ||
    null
  );
}

function extrairArquivoNome(message: any, metadataJson: any) {
  return (
    metadataJson?.filename ||
    metadataJson?.document?.filename ||
    message.rawMessage?.document?.filename ||
    null
  );
}

function timestampWhatsappParaIso(timestamp?: string | number | null) {
  if (!timestamp) {
    return new Date().toISOString();
  }

  const numero = Number(timestamp);

  if (Number.isFinite(numero)) {
    const milissegundos =
      numero < 100000000000 ? numero * 1000 : numero;

    const data = new Date(milissegundos);

    if (!Number.isNaN(data.getTime())) {
      return data.toISOString();
    }
  }

  const dataTexto = new Date(String(timestamp));

  if (!Number.isNaN(dataTexto.getTime())) {
    return dataTexto.toISOString();
  }

  return new Date().toISOString();
}

async function atualizarUltimaMensagemRecebidaConversa(params: {
  empresaId: string;
  conversaId: string;
  timestamp?: string | number | null;
}) {
  const dataMensagemRecebida = timestampWhatsappParaIso(params.timestamp);
  const agora = new Date().toISOString();

  const { data: conversaAtualizada, error } = await supabaseAdmin
    .from("conversas")
    .update({
      last_message_at: dataMensagemRecebida,
      last_inbound_message_at: dataMensagemRecebida,
      updated_at: agora,
    })
    .eq("empresa_id", params.empresaId)
    .eq("id", params.conversaId)
    .select("status")
    .single();

  if (error) {
    throw new Error(
      `Erro ao atualizar last_inbound_message_at da conversa: ${error.message}`
    );
  }

  return conversaAtualizada?.status || null;
}

async function buscarMensagemExistentePorExternaId(
  mensagemExternaId: string
) {
  if (!mensagemExternaId) return null;

  const { data, error } = await supabaseAdmin
    .from("mensagens")
    .select("id, conversa_id, metadata_json")
    .eq("mensagem_externa_id", mensagemExternaId)
    .maybeSingle();

  if (error) {
    console.error(
      "[WEBHOOK WHATSAPP] Erro ao buscar mensagem existente:",
      error
    );

    return null;
  }

  return data || null;
}

async function marcarMensagemAutomacaoProcessada(params: {
  mensagemId: string | null | undefined;
  automationResult: any;
}) {
  const { mensagemId, automationResult } = params;

  if (!mensagemId) return;

  const { data: mensagemAtual } = await supabaseAdmin
    .from("mensagens")
    .select("metadata_json")
    .eq("id", mensagemId)
    .maybeSingle();

  const metadataAtual = mensagemAtual?.metadata_json || {};

  await supabaseAdmin
    .from("mensagens")
    .update({
      metadata_json: {
        ...metadataAtual,
        automacao_processada: true,
        automacao_processada_em: new Date().toISOString(),
        automacao_resultado: automationResult || null,
      },
    })
    .eq("id", mensagemId);
}

function extrairErroStatusMeta(statusItem: any) {
  const rawStatus = statusItem?.rawStatus || {};

  const primeiroErro =
    Array.isArray(rawStatus?.errors) && rawStatus.errors.length > 0
      ? rawStatus.errors[0]
      : null;

  const codigo = primeiroErro?.code
    ? Number(primeiroErro.code)
    : null;

  const detalhe =
    primeiroErro?.error_data?.details ||
    primeiroErro?.message ||
    primeiroErro?.title ||
    statusItem?.errorMessage ||
    null;

  let mensagemTraduzida: string | null = detalhe;

  if (codigo === 131026) {
    mensagemTraduzida =
      "Não foi possível entregar a mensagem ao destinatário. Verifique se o número possui WhatsApp ativo e está informado corretamente.";
  } else if (codigo === 131042 || codigo === 131044) {
    mensagemTraduzida =
      "Não foi possível enviar a mensagem devido a uma pendência de pagamento na conta do WhatsApp Business.";
  } else if (codigo === 131047) {
    mensagemTraduzida =
      "Não foi possível enviar a mensagem porque a janela de atendimento de 24 horas foi encerrada.";
  } else if (codigo === 131049) {
    mensagemTraduzida =
      "A mensagem não foi entregue devido aos limites de qualidade ou frequência definidos pela Meta.";
  } else if (!mensagemTraduzida) {
    mensagemTraduzida =
      "A Meta informou uma falha ao entregar a mensagem.";
  }

  return {
    codigo,
    detalhe,
    mensagemTraduzida,
    erroOriginal: primeiroErro,
  };
}

type PricingRealizadoWebhook = {
  type?: string | null;
  category?: string | null;
  model?: string | null;
  billable?: boolean | null;
  moeda?: string | null;
  tarifaUnitaria?: number | null;
  custoUsd?: number | null;
  custoBrl?: number | null;
  rateCardId?: string | null;
};

async function atualizarLogDisparoPeloWebhook(
  statusItem: any,
  pricing?: PricingRealizadoWebhook | null,
  preloaded?: { log?: any | null; item?: any | null }
) {
  const mensagemExternaId = String(
    statusItem?.mensagemExternaId || ""
  ).trim();

  const statusRecebido = String(
    statusItem?.status ||
    statusItem?.rawStatus?.status ||
    ""
  ).toLowerCase();

  const statusNormalizado =
    statusRecebido === "failed" || statusRecebido === "falha"
      ? "falha"
      : statusRecebido === "delivered" || statusRecebido === "entregue"
        ? "entregue"
        : statusRecebido === "read" || statusRecebido === "lida"
          ? "lida"
          : statusRecebido === "sent" || statusRecebido === "enviada"
            ? "enviada"
            : statusRecebido === "accepted" ||
                statusRecebido === "processando"
              ? "processando"
              : statusRecebido;

  if (!mensagemExternaId) {
    return {
      found: false,
      updated: false,
      reason: "mensagem_externa_id_ausente",
    };
  }

  /*
   * O status "sent" ainda não confirma que a mensagem foi entregue.
   * Nesse caso, mantemos o log como "processando".
   *
   * Somente "delivered", "read" e "failed" alteram o resultado final.
   */
  if (
    statusNormalizado !== "falha" &&
    statusNormalizado !== "enviada" &&
    statusNormalizado !== "entregue" &&
    statusNormalizado !== "lida"
  ) {
    return {
      found: false,
      updated: false,
      reason: "status_sem_atualizacao_definitiva",
      statusRecebido,
      statusNormalizado,
    };
  }

  let logDisparo: any = preloaded?.log ?? null;
  if (preloaded?.log === undefined) {
    const { data, error: erroBusca } = await supabaseAdmin.from("whatsapp_disparos_logs")
      .select("id, status, erro, metadata_json").eq("message_id", mensagemExternaId).maybeSingle();
    if (erroBusca) throw new Error(`Erro ao buscar log do disparo pelo message_id: ${erroBusca.message}`);
    logDisparo = data;
  }

  if (!logDisparo) {
    return {
      found: false,
      updated: false,
      reason: "log_disparo_nao_encontrado",
    };
  }

  const agora = new Date().toISOString();
  if (!pricing && logDisparo.metadata_json?.materializacao_protocolo_pendente === true) {
    const item = preloaded?.item;
    if (item?.empresa_id && typeof statusItem.pricingBillable === "boolean") {
      const realizado = statusItem.pricingBillable && statusItem.pricingCategory
        ? await resolverPricingRealizado({
            empresaId: item.empresa_id,
            recipientId: statusItem.recipientId,
            categoria: statusItem.pricingCategory,
            mensagemCriadaEm: timestampWhatsappParaIso(statusItem.timestamp),
          }) : null;
      pricing = { type: statusItem.pricingType, category: statusItem.pricingCategory,
        model: statusItem.pricingModel, billable: statusItem.pricingBillable, ...realizado };
    }
  }

  const metadataAnterior =
    logDisparo.metadata_json &&
    typeof logDisparo.metadata_json === "object" &&
    !Array.isArray(logDisparo.metadata_json)
      ? logDisparo.metadata_json
      : {};

  if (metadataAnterior.materializacao_protocolo_pendente === true) {
    const anterior = String(metadataAnterior.ultimo_status_meta || "");
    if ((anterior === "falha" && statusNormalizado !== "falha") ||
        (["entregue", "lida"].includes(anterior) && statusNormalizado === "enviada") ||
        (anterior === "lida" && statusNormalizado === "entregue")) {
      return { found: true, updated: false, reason: "status_anterior", status: logDisparo.status };
    }
  }

  let novoStatus: "sucesso" | "falha";
  let erroDisparo: string | null = null;
  let erroMeta: ReturnType<typeof extrairErroStatusMeta> | null = null;

  if (statusNormalizado === "falha") {
    novoStatus = "falha";
    erroMeta = extrairErroStatusMeta(statusItem);
    erroDisparo = erroMeta.mensagemTraduzida;
  } else {
    novoStatus = "sucesso";
    erroDisparo = null;
  }

  const metadataAtualizada = {
    ...metadataAnterior,
    aguardando_webhook: statusNormalizado === "enviada",
    confirmacao_entrega_pendente: statusNormalizado === "enviada",
    ultimo_status_meta: statusNormalizado,
    status_original_recebido: statusRecebido,
    status_meta_recebido_em: agora,

    erro_meta:
      statusNormalizado === "falha"
        ? {
            codigo: erroMeta?.codigo ?? null,
            detalhe: erroMeta?.detalhe ?? null,
            original: erroMeta?.erroOriginal ?? null,
          }
        : null,

    webhook_status_raw: statusItem?.rawStatus || null,
  };

  const updateLogPayload: Record<string, unknown> = {
    status: novoStatus,
    erro: erroDisparo,
    metadata_json: metadataAtualizada,
    updated_at: agora,
  };

  if (pricing) {
    updateLogPayload.pricing_type = pricing.type ?? null;
    updateLogPayload.pricing_category = pricing.category ?? null;
    updateLogPayload.pricing_model = pricing.model ?? null;
    updateLogPayload.pricing_billable = pricing.billable ?? null;
    updateLogPayload.pricing_moeda = pricing.moeda ?? null;
    updateLogPayload.pricing_tarifa_unitaria = pricing.tarifaUnitaria ?? null;
    updateLogPayload.pricing_custo_usd = pricing.custoUsd ?? null;
    updateLogPayload.pricing_custo_brl = pricing.custoBrl ?? null;
    updateLogPayload.pricing_rate_card_id = pricing.rateCardId ?? null;
  }

  const { error: erroAtualizacao } = await supabaseAdmin
    .from("whatsapp_disparos_logs")
    .update(updateLogPayload)
    .eq("id", logDisparo.id);

  if (erroAtualizacao) {
    throw new Error(
      `Erro ao atualizar log do disparo: ${erroAtualizacao.message}`
    );
  }

  let campanhaId: string | null = null;

  try {
    const itemAtualizado = await atualizarItemDisparoPeloWebhook({
      messageId: mensagemExternaId,
      statusNormalizado,
      erro: erroDisparo,
      erroCodigoMeta: erroMeta?.codigo ?? null,
      rawStatus: statusItem?.rawStatus || null,
      reconciliarCampanha: false,
      itemPrecarregado: preloaded?.item,
    });

    campanhaId =
      "campanhaId" in itemAtualizado
        ? String(itemAtualizado.campanhaId || "").trim() || null
        : null;
  } catch (itemDisparoError) {
    console.error(
      "[WEBHOOK WHATSAPP] Erro ao atualizar item da campanha pelo webhook:",
      itemDisparoError
    );
  }

  return {
    found: true,
    updated: true,
    campanhaId,
    status: novoStatus,
    erro: erroDisparo,
  };
}

type WebhookStatusBatchContext = { mensagens: Map<string, any>; logs: Map<string, any>; itens: Map<string, any> };
function chaveStatusWebhook(item: any) { return [String(item?.mensagemExternaId || "").trim(), String(item?.status || item?.rawStatus?.status || "").toLowerCase(), String(item?.timestamp || item?.rawStatus?.timestamp || "")].join("|"); }
function deduplicarStatusesWebhook(statuses: any[]) { const vistos=new Set<string>(); return statuses.filter((item)=>{const chave=chaveStatusWebhook(item);if(!chave||vistos.has(chave))return false;vistos.add(chave);return true;}); }
async function carregarContextoStatusesWebhook(statuses: any[]): Promise<WebhookStatusBatchContext | null> {
  const ids=[...new Set(statuses.map((item)=>String(item?.mensagemExternaId||"").trim()).filter(Boolean))]; if(ids.length===0)return {mensagens:new Map(),logs:new Map(),itens:new Map()};
  const {data,error}=await supabaseAdmin.rpc("carregar_contexto_whatsapp_status_webhook",{p_message_ids:ids});
  if(error){console.warn("[WEBHOOK WHATSAPP] Pré-carga em lote indisponível; usando fallback individual:",error.message);return null;}
  const payload=data&&typeof data==="object"&&!Array.isArray(data)?data as Record<string,any>:{};
  const mapear=(rows:any[],key:string)=>new Map(rows.map((row)=>[String(row?.[key]||""),row]));
  return {mensagens:mapear(Array.isArray(payload.mensagens)?payload.mensagens:[],"mensagem_externa_id"),logs:mapear(Array.isArray(payload.logs)?payload.logs:[],"message_id"),itens:mapear(Array.isArray(payload.itens)?payload.itens:[],"message_id")};
}

export async function processWhatsAppWebhookBody(body: WhatsAppWebhookBody) {
  const inicioProcessamentoWebhook = Date.now();
  if (body.object !== "whatsapp_business_account") {
    throw new Error("Evento nao e do WhatsApp.");
  }

  const incomingMessages = extractIncomingMessages(body);
  const incomingStatusesExtraidos = extractMessageStatuses(body);
  const incomingStatuses = deduplicarStatusesWebhook(incomingStatusesExtraidos);
  const templateStatusUpdates = extractTemplateStatusUpdates(body);
  const templateCategoryUpdates = extractTemplateCategoryUpdates(body);
  const coexistenceItems = countCoexistenceWebhookItems(body);
  const totalTemplateUpdates =
    templateStatusUpdates.length + templateCategoryUpdates.length;

  if (
    incomingMessages.length === 0 &&
    incomingStatuses.length === 0 &&
    coexistenceItems.total === 0 &&
    totalTemplateUpdates === 0
  ) {
    return {
      success: true,
      message: "Evento recebido sem mensagens nem status processaveis",
      totals: {
        incomingMessages: 0,
        incomingStatuses: 0,
        processed: 0,
        successCount: 0,
        errorCount: 0,
      },
      results: [],
    };
  }

  const processedResults: Array<Record<string, unknown>> = [];
  const recebimentoSuspensoPorEmpresa = new Map<string, boolean>();
  const contextoStatus = await carregarContextoStatusesWebhook(incomingStatuses);
  // Preserve callbacks even when the campaign log has not been committed yet.
  const confirmacoes = incomingStatuses.flatMap((status) => {
    const raw = status.rawStatus as unknown as Record<string, unknown>;
    const callback = String(raw.biz_opaque_callback_data || "");
    const log = contextoStatus?.logs.get(status.mensagemExternaId);
    if (!callback.startsWith("prosperity-disparo:") &&
        log?.metadata_json?.materializacao_protocolo_pendente !== true) return [];
    const normalizado = String(status.status).toLowerCase();
    const tipo = ["read", "lida"].includes(normalizado) ? "lida"
      : ["delivered", "entregue"].includes(normalizado) ? "entregue" : null;
    return tipo ? [{
      phone_number_id: status.phoneNumberId,
      message_id: status.mensagemExternaId,
      status_meta: tipo,
      empresa_id: log?.empresa_id ?? null,
      integracao_whatsapp_id: log?.integracao_whatsapp_id ?? null,
      campanha_id: log?.campanha_disparo_id ?? null,
      item_id: log?.item_disparo_id ?? null,
      log_id: log?.id ?? null,
      contato_id: log?.contato_id ?? contextoStatus?.itens.get(status.mensagemExternaId)?.contato_id ?? null,
    }] : [];
  });
  if (confirmacoes.length) {
    await registrarConfirmacoesProtocolosDisparo(confirmacoes);
  }
  // The durable webhook queue retries rather than acknowledging an early
  // callback whose item has not yet received the Meta message identifier.
  for (const status of incomingStatuses) {
    const raw = status.rawStatus as unknown as Record<string, unknown>;
    if (String(raw.biz_opaque_callback_data || "").startsWith("prosperity-disparo:") &&
        (!contextoStatus?.logs.has(status.mensagemExternaId) ||
         !contextoStatus?.itens.has(status.mensagemExternaId))) {
      throw new Error("Resultado do disparo ainda não persistido; repetir webhook.");
    }
  }

  const integracoesStatus = new Map<string, Awaited<ReturnType<typeof findWhatsAppIntegrationByPhoneNumberId>>>();
  const campanhasParaReconciliar = new Set<string>();
  let optOutCriticalError: OptOutCriticalError | null = null;

  const templateUpdatesResult =
    totalTemplateUpdates > 0
      ? await processTemplateWebhookUpdates({
          statusUpdates: templateStatusUpdates,
          categoryUpdates: templateCategoryUpdates,
        })
      : {
          processed: 0,
          statusUpdates: 0,
          categoryUpdates: 0,
          emailsSent: 0,
          unmatched: 0,
        };

  for (const statusItem of incomingStatuses) {
    try {
      const updateResult = await updateWhatsAppMessageStatus({
        mensagemExternaId: statusItem.mensagemExternaId,
        status: statusItem.status,
        timestamp: statusItem.timestamp,
        metadata: {
          recipient_id: statusItem.recipientId,
          conversation_id: statusItem.conversationId,
          conversation_origin_type: statusItem.conversationOriginType,
          expiration_timestamp: statusItem.expirationTimestamp,
          pricing_category: statusItem.pricingCategory,
          pricing_type: statusItem.pricingType,
          pricing_model: statusItem.pricingModel,
          pricing_billable: statusItem.pricingBillable,
          error_message: statusItem.errorMessage,
          raw_status: statusItem.rawStatus,
        },
        mensagemAtualPrecarregada: contextoStatus
          ? (contextoStatus.mensagens.get(statusItem.mensagemExternaId) ?? null)
          : undefined,
      });

      let resultadoLogDisparo: {
        found: boolean;
        updated: boolean;
        reason?: string;
        status?: string;
        erro?: string | null;
      } = {
        found: false,
        updated: false,
        reason: "nao_processado",
      };

      try {
        resultadoLogDisparo =
          await atualizarLogDisparoPeloWebhook(
            statusItem,
            "pricing" in updateResult ? updateResult.pricing : null,
            contextoStatus ? {
              log: contextoStatus.logs.get(statusItem.mensagemExternaId) ?? null,
              item: contextoStatus.itens.get(statusItem.mensagemExternaId) ?? null,
            } : undefined
          );

        const campanhaId = String(
          (resultadoLogDisparo as { campanhaId?: string | null }).campanhaId ||
            ""
        ).trim();

        if (campanhaId) {
          campanhasParaReconciliar.add(campanhaId);
        }
      } catch (logDisparoError) {
        console.error(
          "[WEBHOOK WHATSAPP] Erro ao atualizar whatsapp_disparos_logs:",
          {
            mensagemExternaId: statusItem.mensagemExternaId,
            status: statusItem.status,
            erro:
              logDisparoError instanceof Error
                ? logDisparoError.message
                : String(logDisparoError),
          }
        );

        resultadoLogDisparo = {
          found: false,
          updated: false,
          reason:
            logDisparoError instanceof Error
              ? logDisparoError.message
              : "erro_desconhecido",
        };
      }

      try {
        const phoneNumberId = String(statusItem.phoneNumberId || "");
        let integration = integracoesStatus.get(phoneNumberId);
        if (integration === undefined) {
          integration = await findWhatsAppIntegrationByPhoneNumberId(phoneNumberId);
          integracoesStatus.set(phoneNumberId, integration);
        }

        if (integration) {
          const avaliacaoService = await registrarPricingStatusEventoMeta({
            empresaId: integration.empresa_id,
            integracaoWhatsappId: integration.id,
            phoneNumberId: statusItem.phoneNumberId,
            mensagemExternaId: statusItem.mensagemExternaId,
            recipientId: statusItem.recipientId,
            status: statusItem.status,
            timestamp: statusItem.timestamp,
            pricingCategory: statusItem.pricingCategory,
            pricingType: statusItem.pricingType,
            pricingModel: statusItem.pricingModel,
            pricingBillable: statusItem.pricingBillable,
          });

          await salvarAtribuicaoMetaAnuncio({
            empresaId: integration.empresa_id,
            integracaoWhatsappId: integration.id,
            mensagemId: updateResult.messageId ?? null,
            mensagemExternaId: statusItem.mensagemExternaId,
            conversationOriginType: statusItem.conversationOriginType,
            pricingType: statusItem.pricingType,
            pricingCategory: statusItem.pricingCategory,
            pricingModel: statusItem.pricingModel,
            pricingBillable: statusItem.pricingBillable,
            payloadTipo: "status",
            payloadJson: statusItem.rawStatus as Record<string, unknown>,
          });

          await processarAlertaFranquiaService({
            empresaId: integration.empresa_id,
            integracaoWhatsappId: integration.id,
            phoneNumberId: integration.phone_number_id,
            numero: integration.numero,
            nomeConexao: integration.nome_conexao,
            status: statusItem.status,
            pricingCategory: statusItem.pricingCategory,
            pricingType: statusItem.pricingType,
            avaliacaoStatus: avaliacaoService,
          });
        }
      } catch (attributionError) {
        console.error("[META REFERRAL] Erro ao salvar status de atribuicao", {
          messageId: statusItem.mensagemExternaId,
          erro:
            attributionError instanceof Error
              ? attributionError.message
              : String(attributionError),
        });
      }

      processedResults.push({
        type: "status",
        mensagemExternaId: statusItem.mensagemExternaId,
        status: statusItem.status,
        success: true,

        found: updateResult.found,
        updated: updateResult.updated,
        reason: updateResult.reason ?? null,
        messageIdInterno: updateResult.messageId ?? null,

        logDisparoFound: resultadoLogDisparo.found,
        logDisparoUpdated: resultadoLogDisparo.updated,
        logDisparoStatus: resultadoLogDisparo.status ?? null,
        logDisparoReason: resultadoLogDisparo.reason ?? null,
        logDisparoErro: resultadoLogDisparo.erro ?? null,
      });
    } catch (statusError) {
      console.error(
        "[WEBHOOK WHATSAPP] Erro ao processar status individual:",
        statusError
      );

      processedResults.push({
        type: "status",
        mensagemExternaId: statusItem.mensagemExternaId,
        status: statusItem.status,
        success: false,
        reason:
          statusError instanceof Error
            ? statusError.message
            : "Erro desconhecido ao processar status",
      });
    }
  }

  if (confirmacoes.length) await agendarProtocolosDisparo();

  if (campanhasParaReconciliar.size > 0) {
    await Promise.all(
      [...campanhasParaReconciliar].map(async (campanhaId) => {
        const agendamento =
          await agendarReconciliacaoCampanhaDisparo(campanhaId);

        if (!agendamento.ok) {
          console.warn(
            "[WHATSAPP DISPARO] Reconciliação agregada não foi agendada:",
            {
              campanhaId,
              motivo: agendamento.reason || null,
            }
          );
        }
      })
    );
  }

  for (const message of incomingMessages) {
    const inicioMensagem = Date.now();
    try {
      const inicioIntegracao = Date.now();

      const integration = await findWhatsAppIntegrationByPhoneNumberId(
        message.phoneNumberId
      );

      perf("PROCESS / buscar integração", inicioIntegracao, {
        phoneNumberId: message.phoneNumberId,
      });

      if (!integration) {
        console.warn(
          "[WEBHOOK WHATSAPP] Integracao nao encontrada para phoneNumberId:",
          message.phoneNumberId
        );

        processedResults.push({
          messageId: message.messageId,
          success: false,
          reason: "integracao nao encontrada",
          phoneNumberId: message.phoneNumberId,
        });

        continue;
      }

      let recebimentoSuspenso = recebimentoSuspensoPorEmpresa.get(
        integration.empresa_id
      );

      if (recebimentoSuspenso === undefined) {
        recebimentoSuspenso =
          await empresaComRecebimentoWhatsappSuspenso(integration.empresa_id);
        recebimentoSuspensoPorEmpresa.set(
          integration.empresa_id,
          recebimentoSuspenso
        );
      }

      if (
        recebimentoSuspenso ||
        integration.status === "suspensa_inadimplencia"
      ) {
        processedResults.push({
          messageId: message.messageId,
          success: true,
          ignored: true,
          reason: "inadimplencia_prolongada",
          integrationId: integration.id,
        });

        continue;
      }

      if (integration.status !== "ativa") {
        console.warn(
          "[WEBHOOK WHATSAPP] Integracao encontrada, mas inativa:",
          integration.id
        );

        processedResults.push({
          messageId: message.messageId,
          success: false,
          reason: "integracao inativa",
          integrationId: integration.id,
        });

        continue;
      }

      const inicioContato = Date.now();

      const contact = await findOrCreateWhatsAppContact({
        empresaId: integration.empresa_id,
        phone: message.from,
        profileName: message.profileName,
      });

      perf("PROCESS / buscar ou criar contato", inicioContato, {
        contatoId: contact.id,
      });

      if (message.rawMessage.context?.id) {
        await registrarConfirmacoesProtocolosDisparo([{
          phone_number_id: message.phoneNumberId,
          message_id: message.rawMessage.context.id,
          status_meta: "resposta",
        }]);
        await agendarProtocolosDisparo();
      }

      const inicioConversa = Date.now();

      let conversation = await findOrCreateWhatsAppConversation({
        empresaId: integration.empresa_id,
        contatoId: contact.id,
        integracaoWhatsappId: integration.id,
      });

      perf("PROCESS / buscar ou criar conversa", inicioConversa, {
        conversaId: conversation.id,
      });

      const atribuicaoCampanhaMensagem = await atribuirCampanhaPorMensagemWhatsApp({
        empresaId: integration.empresa_id,
        contatoId: contact.id,
        conversaId: conversation.id,
        conteudo: message.conteudo || message.text,
      });

      if (message.referral) {
        logOperacional("[META REFERRAL]", {
          messageId: message.messageId,
          sourceId: message.referral?.source_id ?? null,
          ctwaClid: message.referral?.ctwa_clid ?? null,
        });

        try {
          await salvarAtribuicaoMetaAnuncio({
            empresaId: integration.empresa_id,
            contatoId: contact.id,
            conversaId: conversation.id,
            integracaoWhatsappId: integration.id,
            mensagemExternaId: message.messageId,
            referral: message.referral,
            numeroWhatsapp: integration.numero,
            atribuirRastreamento: !atribuicaoCampanhaMensagem,
            payloadTipo: "message",
            payloadJson: message.rawMessage as Record<string, unknown>,
          });
        } catch (attributionError) {
          console.error("[META REFERRAL] Erro ao salvar atribuicao da mensagem", {
            messageId: message.messageId,
            erro:
              attributionError instanceof Error
                ? attributionError.message
                : String(attributionError),
          });
        }
      }

      const statusAposRegistrarMensagem =
        await atualizarUltimaMensagemRecebidaConversa({
          empresaId: integration.empresa_id,
          conversaId: conversation.id,
          timestamp: message.timestamp,
        });

      if (
        [
          "encerrada",
          "encerrado_manual",
          "encerrado_24h",
          "encerrado_aut",
        ].includes(statusAposRegistrarMensagem || "")
      ) {
        conversation = await findOrCreateWhatsAppConversation({
          empresaId: integration.empresa_id,
          contatoId: contact.id,
          integracaoWhatsappId: integration.id,
        });
      }

      // Transcrever automaticamente somente em conversa controlada pelo bot.
      // Fila sem bot e atendimento humano continuam recebendo o áudio, sem custo
      // de transcrição automática. A transcrição manual permanece disponível.
      const botAtivoNaConversa =
        conversation.status === "bot" &&
        conversation.bot_ativo === true &&
        !conversation.responsavel_id;
      const deveTranscreverAudioAutomaticamente =
        message.tipoMensagem === "audio" &&
        botAtivoNaConversa &&
        !(await automacoesEmpresaEstaoBloqueadas(integration.empresa_id));

      const { data: protocoloAtivo, error: protocoloAtivoError } =
        await supabaseAdmin
          .from("conversa_protocolos")
          .select("id")
          .eq("conversa_id", conversation.id)
          .eq("ativo", true)
          .maybeSingle();

      if (protocoloAtivoError) {
        throw new Error(
          `Erro ao buscar protocolo ativo da conversa: ${protocoloAtivoError.message}`
        );
      }

      const metadataJson = (message.metadataJson || {}) as any;

      // Recuperar apenas saudações automáticas indisponíveis com evidência
      // de anúncio ou de primeira mensagem; preservar o payload original.
      const candidataAnuncio =
        message.tipoMensagem === "unsupported" &&
        String(metadataJson?.unsupported?.type || "").toLowerCase() === "unknown" &&
        /^this message is currently unavailable[.!]?$/i.test(
          String(metadataJson?.unsupported?.details || "").trim()
        );
      let primeiraMensagemContato = false;
      if (candidataAnuncio && !message.referral) {
        const { data: mensagemAnterior, error: erroAnterior } = await supabaseAdmin
          .from("mensagens").select("id")
          .eq("empresa_id", integration.empresa_id)
          .eq("conversa_id", conversation.id)
          .eq("remetente_tipo", "contato").limit(1).maybeSingle();
        if (erroAnterior) {
          console.error("[WEBHOOK WHATSAPP] Falha ao consultar primeira entrada indisponível:", erroAnterior);
        } else {
          primeiraMensagemContato = !mensagemAnterior;
        }
      }
      const interesseAnuncioRecuperado = recuperarInteresseMensagemIndisponivel({
        tipoMensagem: message.tipoMensagem,
        tipoUnsupported: metadataJson?.unsupported?.type,
        detalheUnsupported: metadataJson?.unsupported?.details,
        possuiReferral: Boolean(message.referral),
        primeiraMensagemContato,
      });
      const tipoMensagemAtendimento = interesseAnuncioRecuperado ? "texto" : message.tipoMensagem;

      // CRM_AGENDA_BUTTON_SKIP_COMMON_TRIGGER_V1
      const payloadAcaoAgenda = String(
        message.rawMessage?.button?.payload ||
          metadataJson?.button?.payload ||
          metadataJson?.interactive?.button_reply?.id ||
          metadataJson?.interactive?.list_reply?.id ||
          ""
      ).trim();
      const ehAcaoAgendaCalendario =
        /^agenda_(confirmar|cancelar|reagendar):[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
          payloadAcaoAgenda
        );

      let textoAutomacao =
        interesseAnuncioRecuperado ||
        message.text?.trim() ||
        metadataJson?.interactive?.button_reply?.id ||
        metadataJson?.interactive?.button_reply?.title ||
        "";

      let transcricaoAudio: string | null = null;
      let audioSemTranscricao = false;
      let falhaAoTranscreverAudio = false;
      let codigoErroTranscricao: string | null = null;

      if (message.tipoMensagem === "audio") {
        if (deveTranscreverAudioAutomaticamente) {
          try {
            const mediaId =
              metadataJson?.media_id ||
              metadataJson?.audio?.id ||
              message.rawMessage?.audio?.id;

            if (mediaId) {
              const audioBuffer = await baixarAudioWhatsApp(
                mediaId,
                getWhatsAppMediaAccessToken(integration)
              );

              transcricaoAudio = await transcreverAudioComIA({
                audioBuffer,
                fileName: `${mediaId}.ogg`,
                empresaId: integration.empresa_id,
                metadata: {
                  origem_evento: "webhook_whatsapp",
                  conversa_id: conversation.id,
                  contato_id: contact.id,
                  media_id: mediaId,
                },
              });

              if (transcricaoAudio && transcricaoAudio.trim()) {
                textoAutomacao = transcricaoAudio.trim();
              } else {
                textoAutomacao = "";
                audioSemTranscricao = true;

                console.warn("[WEBHOOK WHATSAPP] Audio sem transcricao util:", {
                  mediaId,
                });
              }
            } else {
              textoAutomacao = "";
              audioSemTranscricao = true;

              console.warn("[WEBHOOK WHATSAPP] Audio recebido sem mediaId.");
            }
          } catch (audioError) {
            textoAutomacao = "";
            audioSemTranscricao = true;
            falhaAoTranscreverAudio = true;

            if (audioError instanceof WhatsAppMediaAuthenticationError) {
              codigoErroTranscricao = audioError.code;
              console.warn("[WEBHOOK WHATSAPP] Autenticacao de midia da Meta indisponivel:", {
                empresaId: integration.empresa_id,
                integracaoId: integration.id,
                etapa: audioError.etapa,
                statusHttp: audioError.statusHttp,
                codigoMeta: audioError.codigoMeta,
              });
            } else if (audioError instanceof OpenAITranscriptionAuthenticationError) {
              codigoErroTranscricao = audioError.code;
              console.warn("[WEBHOOK WHATSAPP] Autenticacao da OpenAI para transcricao indisponivel:", {
                empresaId: integration.empresa_id,
                integracaoId: integration.id,
              });
            } else {
              console.error("[WEBHOOK WHATSAPP] Erro ao transcrever audio:", audioError);
            }
          }
        } else {
          textoAutomacao = "";
          transcricaoAudio = null;
          audioSemTranscricao = false;
        }
      }

      const payloadSalvarMensagem: any = {
        empresaId: integration.empresa_id,
        conversaId: conversation.id,
        conteudo: interesseAnuncioRecuperado || transcricaoAudio || message.conteudo,
        tipoMensagem: tipoMensagemAtendimento,
        statusEnvio: "entregue",
        mensagemExternaId: message.messageId,
        timestamp: message.timestamp,
        metadataJson: {
          ...(message.metadataJson || {}),
          ...(interesseAnuncioRecuperado ? {
            mensagem_indisponivel_convertida_em_interesse: true,
            conteudo_original_indisponivel: message.conteudo || null,
            tipo_original_whatsapp: "unsupported",
            recuperacao_origem: message.referral ? "referral_anuncio" : "primeiro_contato_indisponivel",
          } : {}),
          whatsapp_profile_name: message.profileName || null,
          whatsapp_wa_id: message.waId || null,
          transcricao_audio: transcricaoAudio || null,
          transcricao_modelo: transcricaoAudio ? "gpt-4o-mini-transcribe" : null,
          transcricao_automatica: !!transcricaoAudio,
          transcricao_erro_codigo: codigoErroTranscricao,
        },
        conversaProtocoloId: protocoloAtivo?.id ?? null,
      };

      const savedMessage = await saveIncomingWhatsAppMessage(payloadSalvarMensagem);

      const mensagemExistente = savedMessage.duplicated
        ? await buscarMensagemExistentePorExternaId(message.messageId)
        : null;

      const mensagemInternaId =
        savedMessage.messageId || mensagemExistente?.id || null;

      if (message.referral) {
        try {
          await salvarAtribuicaoMetaAnuncio({
            empresaId: integration.empresa_id,
            contatoId: contact.id,
            conversaId: conversation.id,
            mensagemId: mensagemInternaId,
            integracaoWhatsappId: integration.id,
            mensagemExternaId: message.messageId,
            referral: message.referral,
            atribuirRastreamento: false,
            payloadTipo: "message",
            payloadJson: message.rawMessage as Record<string, unknown>,
          });
        } catch (attributionError) {
          console.error("[META REFERRAL] Erro ao salvar atribuicao da mensagem", {
            messageId: message.messageId,
            erro:
              attributionError instanceof Error
                ? attributionError.message
                : String(attributionError),
          });
        }
      }

      const conversaIdParaProcessar =
        mensagemExistente?.conversa_id || conversation.id;

      const automacaoJaProcessada =
        mensagemExistente?.metadata_json?.automacao_processada === true ||
        ehAcaoAgendaCalendario;

      let resultadoOptOut: Awaited<
        ReturnType<typeof processarMensagemRecebidaParaOptOut>
      >;

      try {
        resultadoOptOut = !automacaoJaProcessada
          ? await processarMensagemRecebidaParaOptOut({
              empresaId: integration.empresa_id,
              contatoId: contact.id,
              telefone: message.from,
              integracaoWhatsappId: integration.id,
              mensagemId: mensagemInternaId,
              mensagemExternaId: message.messageId,
              tipoMensagem: tipoMensagemAtendimento,
              texto: interesseAnuncioRecuperado || message.text || message.conteudo,
              contextoMensagemExternaId:
                message.rawMessage?.context?.id || null,
            })
          : {
              optOutRegistrado: false,
              contextoConsumido: false,
            };
      } catch (optOutError) {
        throw new OptOutCriticalError(
          optOutError instanceof Error
            ? optOutError.message
            : "Erro critico ao processar opt-out."
        );
      }

      if (resultadoOptOut.optOutRegistrado) {
        const mensagemFeedbackOptOut =
          obterFeedbackOptOut(resultadoOptOut.escopo) ||
          "Saída registrada para esta categoria de mensagens.";

        await marcarMensagemAutomacaoProcessada({
          mensagemId: mensagemInternaId,
          automationResult: {
            ok: true,
            status: "ignorado_opt_out",
          },
        });

        const accessToken = getWhatsAppAccessToken(integration);
        const phoneNumberId = String(integration.phone_number_id || "").trim();
        let confirmacaoOptOut:
          | Awaited<ReturnType<typeof sendWhatsAppTextMessage>>
          | null = null;
        let confirmacaoOptOutErro: string | null = null;

        if (accessToken && phoneNumberId) {
          try {
            confirmacaoOptOut = await sendWhatsAppTextMessage({
              phoneNumberId,
              accessToken,
              to: message.from,
              body: mensagemFeedbackOptOut,
            });
          } catch (confirmacaoError) {
            confirmacaoOptOutErro =
              confirmacaoError instanceof Error
                ? confirmacaoError.message
                : "Erro ao enviar confirmacao de opt-out.";
          }
        } else {
          confirmacaoOptOutErro =
            "Credenciais da integracao indisponiveis.";
        }

        await supabaseAdmin.from("mensagens").insert({
          empresa_id: integration.empresa_id,
          conversa_id: conversaIdParaProcessar,
          conversa_protocolo_id: protocoloAtivo?.id || null,
          remetente_tipo: "sistema",
          remetente_id: null,
          conteudo: mensagemFeedbackOptOut,
          tipo_mensagem: "texto",
          origem: "automatica",
          status_envio: confirmacaoOptOut?.ok ? "enviada" : "falha",
          mensagem_externa_id: confirmacaoOptOut?.messageId || null,
          metadata_json: {
            tipo: "confirmacao_opt_out_disparos",
            supressao_id: resultadoOptOut.supressaoId || null,
            escopo_opt_out: resultadoOptOut.escopo || null,
            opt_out_ja_existente: resultadoOptOut.jaBloqueado === true,
            meta_response: confirmacaoOptOut?.raw || null,
            erro:
              confirmacaoOptOut?.error ||
              confirmacaoOptOutErro,
          },
        });

        await supabaseAdmin
          .from("conversas")
          .update({
            last_message_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", conversaIdParaProcessar)
          .eq("empresa_id", integration.empresa_id);

        processedResults.push({
          messageId: message.messageId,
          success: true,
          duplicated: savedMessage.duplicated,
          integrationId: integration.id,
          contactId: contact.id,
          conversationId: conversaIdParaProcessar,
          savedMessageId: mensagemInternaId,
          tipoMensagem: message.tipoMensagem,
          optOutRegistrado: true,
          optOutJaExistente: resultadoOptOut.jaBloqueado === true,
          confirmacaoOptOutEnviada: confirmacaoOptOut?.ok === true,
          automationOk: true,
          automationStatus: "ignorado_opt_out",
        });

        continue;
      }


      if (
        deveTranscreverAudioAutomaticamente &&
        audioSemTranscricao &&
        !automacaoJaProcessada
      ) {
        const phoneNumberId =
          integration.phone_number_id ||
          process.env.WHATSAPP_PHONE_NUMBER_ID ||
          "";

        const accessToken = getWhatsAppAccessToken(integration);

        const mensagemAvisoAudio = falhaAoTranscreverAudio
          ? "No momento não consegui ouvir seu áudio por aqui. Pode me enviar uma mensagem de texto, por favor?"
          : "Nao consegui entender o áudio. Pode enviar novamente falando mais claro ou escrever uma mensagem";

        if (phoneNumberId && accessToken && !(await automacoesEmpresaEstaoBloqueadas(integration.empresa_id))) {
          const envioAviso = await sendWhatsAppTextMessage({
            phoneNumberId,
            accessToken,
            to: message.from,
            body: mensagemAvisoAudio,
          });

          const { data: protocoloMensagemAviso } = await supabaseAdmin
            .from("conversa_protocolos")
            .select("id")
            .eq("conversa_id", conversation.id)
            .eq("ativo", true)
            .maybeSingle();

          await supabaseAdmin.from("mensagens").insert({
            empresa_id: integration.empresa_id,
            conversa_id: conversation.id,
            conversa_protocolo_id:
              protocoloMensagemAviso?.id || protocoloAtivo?.id || null,
            remetente_tipo: "bot",
            conteudo: mensagemAvisoAudio,
            tipo_mensagem: "texto",
            origem: "automatica",
            status_envio: envioAviso.ok ? "enviada" : "falha",
            mensagem_externa_id: envioAviso.messageId,
            metadata_json: {
              tipo: falhaAoTranscreverAudio
                ? "aviso_falha_transcricao_audio"
                : "aviso_audio_sem_transcricao",
              meta_response: envioAviso.raw,
              erro: envioAviso.error,
            },
          });
        } else {
          console.error(
            "[WEBHOOK WHATSAPP] Nao foi possivel enviar aviso de audio invalido: phoneNumberId ou accessToken ausente."
          );
        }
      }

      let automationResult:
        | {
            ok: boolean;
            status?: string;
            execucaoId?: string;
            fluxoId?: string;
            error?: string;
          }
        | null = null;

      const mediaId = extrairMediaId(message, metadataJson);
      const mimeType = extrairMimeType(message, metadataJson);
      const arquivoNome = extrairArquivoNome(message, metadataJson);

      const ehArquivoParaAutomacao = ["imagem", "documento"].includes(
        tipoMensagemAtendimento
      );

      const podeRodarAutomacao =
        !automacaoJaProcessada &&
        ((["texto", "botao", "audio"].includes(tipoMensagemAtendimento) &&
          !!textoAutomacao.trim()) ||
          (ehArquivoParaAutomacao && !!mediaId));

        if (podeRodarAutomacao) {
          const inicioAutomacao = Date.now();
          automationResult = await processAutomationEngine({
            empresaId: integration.empresa_id,
            conversaId: conversaIdParaProcessar,
            integracaoWhatsappId: integration.id,
          contatoId: contact.id,
          mensagemTexto:
            textoAutomacao ||
            arquivoNome ||
            message.conteudo ||
            "arquivo_recebido",
          numeroDestino: message.from,
          mensagemTipo: tipoMensagemParaAutomacao(tipoMensagemAtendimento),
          mensagemEstruturada:
            message.tipoMensagem === "botao" ||
            Boolean(
              message.rawMessage?.button?.payload ||
                message.rawMessage?.interactive?.button_reply?.id ||
                message.rawMessage?.interactive?.list_reply?.id ||
                metadataJson?.button?.payload ||
                metadataJson?.interactive?.button_reply?.id ||
                metadataJson?.interactive?.list_reply?.id
            ),
          mediaId,
          mimeType,
          arquivoNome,
          mensagemId: mensagemInternaId,
        });

        perf("PROCESS / automação total", inicioAutomacao, {
          status: automationResult?.status ?? null,
          execucaoId: automationResult?.execucaoId ?? null,
        });
      }

      if (podeRodarAutomacao) {
        await marcarMensagemAutomacaoProcessada({
          mensagemId: mensagemInternaId,
          automationResult,
        });
      }

      processedResults.push({
        messageId: message.messageId,
        success: true,
        duplicated: savedMessage.duplicated,
        integrationId: integration.id,
        contactId: contact.id,
        conversationId: conversaIdParaProcessar,
        conversaProtocoloId: protocoloAtivo?.id ?? null,
        savedMessageId: mensagemInternaId,
        tipoMensagem: message.tipoMensagem,
        automationOk: automationResult?.ok ?? false,
        automationStatus: automationResult?.status ?? null,
        automationExecucaoId: automationResult?.execucaoId ?? null,
        automationFluxoId: automationResult?.fluxoId ?? null,
        automationError: automationResult?.error ?? null,
      });
    } catch (messageError) {
      if (messageError instanceof OptOutCriticalError) {
        optOutCriticalError = messageError;
      }

      console.error(
        "[WEBHOOK WHATSAPP] Erro ao processar mensagem individual:",
        messageError
      );

      perf("PROCESS / mensagem total", inicioMensagem, {
        messageId: message.messageId,
        tipoMensagem: message.tipoMensagem,
      });

      processedResults.push({
        messageId: message.messageId,
        success: false,
        tipoMensagem: message.tipoMensagem,
        reason:
          messageError instanceof Error
            ? messageError.message
            : "Erro desconhecido ao processar mensagem",
      });
    }
  }

  if (optOutCriticalError) {
    throw optOutCriticalError;
  }

  const coexistenceResult =
    coexistenceItems.total > 0
      ? await processCoexistenceWebhookBody(body)
      : {
          processed: 0,
          messageEchoes: 0,
          historyMessages: 0,
          contacts: 0,
          historyStates: 0,
          accountUpdates: 0,
        };

  return {
    success: true,
    message: "Webhook processado",
    totals: {
      incomingMessages: incomingMessages.length,
      incomingStatuses: incomingStatuses.length,
      coexistence: coexistenceResult,
      templateUpdates: templateUpdatesResult,
      processed:
        processedResults.length +
        coexistenceResult.processed +
        templateUpdatesResult.processed,
      successCount:
        processedResults.filter((item) => item.success).length +
        coexistenceResult.processed +
        templateUpdatesResult.processed,
      errorCount: processedResults.filter((item) => !item.success).length,
    },
    results: processedResults,
  };
}
