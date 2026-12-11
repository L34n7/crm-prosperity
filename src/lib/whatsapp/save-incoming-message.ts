import { getSupabaseAdmin } from "@/lib/supabase/admin";

type SaveIncomingMessageParams = {
  empresaId: string;
  conversaId: string;
  conversaProtocoloId?: string | null;
  conteudo?: string | null;
  tipoMensagem?: string;
  statusEnvio?: "pendente" | "enviada" | "entregue" | "lida" | "falha";
  mensagemExternaId?: string | null;
  timestamp?: string | null;
  metadataJson?: Record<string, unknown> | null;
};

const JANELA_DEDUPLICACAO_LOGICA_SEGUNDOS = 4;

function getConteudoPadraoPorTipo(tipoMensagem: string) {
  switch (tipoMensagem) {
    case "imagem":
      return "📷 Imagem";
    case "audio":
      return "🎵 Áudio";
    case "video":
      return "🎥 Vídeo";
    case "documento":
      return "📄 Documento";
    case "contato":
      return "👤 Contato compartilhado";
    case "localizacao":
      return "📍 Localização compartilhada";
    case "botao":
      return "🔘 Botão";
    case "lista":
      return "📋 Interação de lista";
    case "unsupported":
      return "⚠️ Mensagem não suportada pela API do WhatsApp";
    default:
      return "Mensagem recebida";
  }
}

function normalizarConteudoParaDeduplicacao(conteudo: string) {
  return conteudo
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("pt-BR");
}

function agendaActionPayload(metadataJson: Record<string, unknown> | null) {
  const metadata = (metadataJson || {}) as {
    interactive?: {
      button_reply?: { id?: unknown };
      list_reply?: { id?: unknown };
    };
    button?: { payload?: unknown };
    button_reply?: { id?: unknown };
  };
  const payload = String(
    metadata.interactive?.button_reply?.id ||
      metadata.interactive?.list_reply?.id ||
      metadata.button?.payload ||
      metadata.button_reply?.id ||
      ""
  ).trim();
  return /^agenda_(confirmar|cancelar|reagendar):[0-9a-f-]{36}$/i.test(
    payload
  );
}

export async function saveIncomingWhatsAppMessage({
  empresaId,
  conversaId,
  conversaProtocoloId = null,
  conteudo = null,
  tipoMensagem = "texto",
  statusEnvio = "entregue",
  mensagemExternaId = null,
  timestamp = null,
  metadataJson = null,
}: SaveIncomingMessageParams) {
  const supabaseAdmin = getSupabaseAdmin();

  if (!empresaId) {
    throw new Error("empresaId é obrigatório para salvar mensagem");
  }

  if (!conversaId) {
    throw new Error("conversaId é obrigatório para salvar mensagem");
  }

  const textoNormalizado = (conteudo ?? "").trim();
  const conteudoFinal =
    textoNormalizado || getConteudoPadraoPorTipo(tipoMensagem);

  if (mensagemExternaId) {
    const { data: existingMessage, error: existingError } = await supabaseAdmin
      .from("mensagens")
      .select("id")
      .eq("mensagem_externa_id", mensagemExternaId)
      .limit(1)
      .maybeSingle();

    if (existingError) {
      throw new Error(
        `Erro ao verificar duplicidade de mensagem: ${existingError.message}`
      );
    }

    if (existingMessage) {
      return {
        duplicated: true,
        messageId: existingMessage.id,
      };
    }
  }

  const agora = new Date();

  const timestampDate =
    timestamp && !Number.isNaN(Number(timestamp))
      ? new Date(Number(timestamp) * 1000)
      : null;

  const timestampValido =
    timestampDate &&
    timestampDate.getTime() <= agora.getTime() + 10_000 &&
    timestampDate.getTime() >= agora.getTime() - 24 * 60 * 60 * 1000;

  const createdAt = timestampValido
    ? timestampDate.toISOString()
    : agora.toISOString();

  const { data: insertedMessage, error: insertError } = await supabaseAdmin
    .from("mensagens")
    .insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      conversa_protocolo_id: conversaProtocoloId,
      remetente_tipo: "contato",
      remetente_id: null,
      conteudo: conteudoFinal,
      tipo_mensagem: tipoMensagem,
      tipo_original_meta:
        typeof metadataJson?.tipo_original_whatsapp === "string"
          ? metadataJson.tipo_original_whatsapp
          : null,
      origem: "recebida",
      status_envio: statusEnvio,
      mensagem_externa_id: mensagemExternaId,
      metadata_json: {
        ...(metadataJson || {}),
        timestamp_original_whatsapp: timestamp || null,
        timestamp_usado_created_at: timestampValido ? "whatsapp" : "servidor",
      },
      created_at: createdAt,
    })
    .select("id")
    .single();

  if (insertError) {
    if (insertError.code === "23505" && mensagemExternaId) {
      const { data: existingMessage } = await supabaseAdmin
        .from("mensagens")
        .select("id")
        .eq("mensagem_externa_id", mensagemExternaId)
        .maybeSingle();

      if (existingMessage) {
        return {
          duplicated: true,
          messageId: existingMessage.id,
        };
      }
    }

    throw new Error(`Erro ao inserir mensagem: ${insertError.message}`);
  }

  if (!insertedMessage) {
    throw new Error("Erro ao inserir mensagem: sem retorno do banco");
  }

  let repeticaoLogicaRapida = false;
  const deveAplicarDeduplicacaoLogica =
    !!mensagemExternaId &&
    ["texto", "botao", "audio"].includes(tipoMensagem) &&
    textoNormalizado.length > 0 &&
    !agendaActionPayload(metadataJson);

  if (deveAplicarDeduplicacaoLogica) {
    const conteudoDeduplicacao = `${tipoMensagem}:${normalizarConteudoParaDeduplicacao(
      textoNormalizado
    )}`;

    const { data: claimData, error: claimError } = await supabaseAdmin.rpc(
      "claim_automacao_entrada_logica",
      {
        p_empresa_id: empresaId,
        p_conversa_id: conversaId,
        p_mensagem_id: insertedMessage.id,
        p_conteudo_normalizado: conteudoDeduplicacao,
        p_mensagem_em: createdAt,
        p_janela_segundos: JANELA_DEDUPLICACAO_LOGICA_SEGUNDOS,
      }
    );

    if (claimError) {
      // Fail-open: uma indisponibilidade da trava nunca deve parar o atendimento.
      console.error(
        "[WHATSAPP] Falha ao aplicar deduplicação lógica; seguindo com o motor:",
        {
          conversaId,
          mensagemId: insertedMessage.id,
          erro: claimError.message,
        }
      );
    } else {
      const claim = (claimData || {}) as {
        claimed?: boolean;
        reason?: string;
        execucao_id?: string | null;
        no_id?: string | null;
      };

      repeticaoLogicaRapida = claim.claimed === false;

      if (repeticaoLogicaRapida) {
        console.warn(
          "[WHATSAPP] Entrada lógica repetida rapidamente. Motor ignorado.",
          {
            conversaId,
            mensagemId: insertedMessage.id,
            execucaoId: claim.execucao_id || null,
            noId: claim.no_id || null,
            motivo: claim.reason || "repeticao_rapida_sem_resposta_intermediaria",
          }
        );
      }
    }
  }

  const { error: updateConversationError } = await supabaseAdmin.rpc(
    "atualizar_atividade_conversa_whatsapp",
    {
      p_empresa_id: empresaId,
      p_conversa_id: conversaId,
      p_last_message_at: createdAt,
      p_last_inbound_message_at: null,
    }
  );

  if (updateConversationError) {
    throw new Error(
      `Mensagem salva, mas houve erro ao atualizar a conversa: ${updateConversationError.message}`
    );
  }

  /*
   * O webhook consulta novamente mensagens marcadas como duplicadas antes de
   * chamar o motor de fluxos. Para respostas rápidas da agenda, a trigger do
   * banco já processou a ação e marcou automacao_processada durante o INSERT.
   * A deduplicação lógica usa o mesmo caminho: a segunda mensagem continua no
   * histórico, mas já retorna marcada como processada para não executar o motor.
   */
  return {
    duplicated:
      agendaActionPayload(metadataJson) || repeticaoLogicaRapida,
    logicalDuplicate: repeticaoLogicaRapida,
    messageId: insertedMessage.id,
  };
}