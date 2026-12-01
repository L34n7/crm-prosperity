import "server-only";
import { createHash } from "node:crypto";
import { after } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { EMPRESA_PILOTO_INSTAGRAM_ID } from "@/lib/instagram/config";
import { executarAutomacaoInstagram, continuarAutomacaoComentarioInstagram } from "@/lib/instagram/automacoes";
import { executarFluxoCompartilhadoInstagram, retomarFluxoInstagram } from "@/lib/instagram/fluxos-multicanal";
import { transcreverMensagemAudioInstagram } from "@/lib/instagram/audio";
import { sincronizarPerfilContatoInstagram } from "@/lib/instagram/perfil-contato";
import { rotearMensagemAgenteInstagram } from "@/lib/agentes-ia/roteamento-instagram";
import { idsStoryMensagemInstagram } from "@/lib/instagram/story-origem";
import { resolverStoryMensagemInstagram } from "@/lib/instagram/story-resolver";

type InstagramWebhookEvent = {
  sender?: { id?: string; username?: string; name?: string };
  recipient?: { id?: string };
  timestamp?: number;
  postback?: { mid?: string; title?: string; payload?: string };
  message?: {
    mid?: string; text?: string; is_echo?: boolean; is_unsupported?: boolean;
    quick_reply?: { payload?: string };
    reply_to?: { mid?: string; story?: { id?: string; url?: string }; story_id?: string };
    story?: { id?: string } | Array<{ id?: string }>;
    story_id?: string;
    attachments?: Array<{ type?: string; payload?: { url?: string; story_id?: string; story?: { id?: string } } }>;
  };
};
type InstagramWebhookChange = {
  field?: string;
  value?: {
    id?: string; text?: string;
    from?: { id?: string; username?: string };
    media?: { id?: string; media_product_type?: string };
    media_id?: string;
  };
};
type InstagramWebhookEntry = {
  id?: string;
  messaging?: InstagramWebhookEvent[];
  changes?: InstagramWebhookChange[];
};
export type InstagramWebhookPayload = {
  object?: string;
  entry?: InstagramWebhookEntry[];
};

export async function processarWebhookInstagram(payload: InstagramWebhookPayload) {
  const db = getSupabaseAdmin();
  let recebidas = 0;
  let ignoradas = 0;
  let comentarios = 0;
  const entries = Array.isArray(payload.entry) ? payload.entry : [];

  for (const entry of entries) {
    // A Meta pode apresentar o ID da Página como entry.id quando o evento
    // chega pela camada de Messenger. O destinatário identifica a conta IG.
    const idsCandidatos = [...new Set([
      entry.id,
      ...(entry.messaging || []).map((item) => item.recipient?.id),
    ].filter((id): id is string => typeof id === "string" && id.length > 0))];
    if (!idsCandidatos.length) continue;
    const { data: integracao, error } = await db.from("integracoes_instagram")
      .select("id,empresa_id,status")
      .in("instagram_user_id", idsCandidatos)
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("status", "ativa")
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!integracao) {
      console.warn("[INSTAGRAM WEBHOOK] Evento sem conta Instagram piloto associada.", {
        quantidadeIds: idsCandidatos.length,
        mensagens: entry.messaging?.length || 0,
      });
      continue;
    }
    const recebidasNoInicio = recebidas;

    for (const item of entry.messaging || []) {
      const postback = item.postback;
      // O mid do postback pode identificar o cartão, não o clique recebido.
      // Gerar chave por evento para distinguir opções e deduplicar retransmissões.
      const postbackMid = postback ? "pb:" + createHash("sha256")
        .update([item.sender?.id, item.recipient?.id, item.timestamp,
          postback.mid, postback.payload, postback.title].join(":"))
        .digest("hex") : undefined;
      const message: InstagramWebhookEvent["message"] = postback ? {
        mid: postbackMid,
        text: postback.title || postback.payload || "",
        is_echo: false,
        quick_reply: { payload: postback.payload },
      } : item.message;
      if (message?.is_echo || !item.sender?.id || !message?.mid) {
        ignoradas++;
        continue;
      }
      const anexo = message.attachments?.[0];
      const tipoAnexo = anexo?.type || "";
      const ephemeral = tipoAnexo === "ephemeral" || message.is_unsupported === true;
      const tipos: Record<string,string> = {
        image: "imagem", video: "video", audio: "audio", file: "documento",
      };
      const tipo = ephemeral ? "unsupported" :
        tipos[tipoAnexo] || (message.text ? "texto" : "unsupported");
      const conteudo = ephemeral
        ? "[Mídia temporária indisponível pela API do Instagram]"
        : message.text || anexo?.payload?.url || "[Mensagem não compatível com a API do Instagram]";
      const valorTimestamp = Number(item.timestamp);
      const timestampMs = Number.isFinite(valorTimestamp) && valorTimestamp > 0
        ? (valorTimestamp < 100_000_000_000 ? valorTimestamp * 1000 : valorTimestamp)
        : Date.now();

      const { error: registrarError } = await db.rpc("instagram_registrar_mensagem", {
        p_integracao_id: integracao.id,
        p_sender_id: item.sender.id,
        p_mid: message.mid,
        p_conteudo: conteudo,
        p_tipo: tipo,
        p_username: item.sender.username || null,
        p_ocorrido_em: new Date(timestampMs).toISOString(),
      });
      if (registrarError) throw registrarError;
      recebidas++;

      // A resposta a um nó aguardando tem prioridade sobre novos gatilhos.
      // O evento sempre é gravado ANTES; o fluxo roda em after() sem atrasar o 200.
      const integracaoId = integracao.id;
      const idsStoryWebhook = idsStoryMensagemInstagram(message);
      const evento = idsStoryWebhook.length ? "story_reply" as const : "direct" as const;
      const chaveEvento = "dm:" + message.mid;
      const texto = message.text || "";
      const senderId = item.sender.id;
      const mid = message.mid;
      // Perfil não faz parte do webhook de todas as contas: consultar o IGSID
      // com o token oficial da integração, sem atrasar a resposta à Meta.
      after(async () => {
        try {
          await sincronizarPerfilContatoInstagram(integracaoId, senderId);
        } catch (err) {
          console.warn("[INSTAGRAM PERFIL] Consulta não concluiu", {
            integracaoId, erro: err instanceof Error ? err.name : "inesperado",
          });
        }
      });
      const payloadResposta = message.quick_reply?.payload || postback?.payload || null;
      const anexoRecebido = anexo?.payload?.url && ["imagem","documento"].includes(tipo)
        ? { tipo, url: anexo.payload.url } : null;
      const urlAudio = tipo === "audio" ? anexo?.payload?.url : null;
      if (!ephemeral && (texto.trim() || anexoRecebido || urlAudio || idsStoryWebhook.length)) {
        after(async () => {
          try {
            // A mesma transcrição do WhatsApp alimenta o texto interpretado
            // pela IA e as respostas aguardadas pelos fluxos do Instagram.
            const textoRecebido = urlAudio
              ? await transcreverMensagemAudioInstagram({
                  mid, url: urlAudio, integracaoId,
                })
              : texto;
            if (!textoRecebido.trim() && !anexoRecebido && !idsStoryWebhook.length) return;
            const eventoFluxo = {
              integracaoId, senderId, mid, mensagem: textoRecebido,
              payload: payloadResposta, anexo: anexoRecebido,
              storyId: idsStoryWebhook[0] || null,
              storyIds:idsStoryWebhook,
            };
            // Arbitragem compartilhada: afinidade/agente Geral por gatilho,
            // ou Econômico quando a resposta saiu do nó aguardando.
            // Mídias sem legenda também são solicitações válidas para a IA:
            // o processamento de imagem/arquivo continua usando o anexo real
            // registrado na mensagem, e não uma descrição inventada.
            const entradaAgente = textoRecebido.trim() ||
              (anexoRecebido?.tipo==="imagem" ? "O contato enviou uma imagem para analisar." :
               anexoRecebido?.tipo==="documento" ? "O contato enviou um documento para analisar." : "");
            // Verificar a origem antes de retomar nós pendentes: respostas
            // a Stories configurados devem iniciar seu fluxo prioritário.
            // O webhook não preenche reply_to.story em todos os formatos
            // recebidos pelo Instagram. Quando há gatilhos de Story ativos,
            // verificar também a referência na própria mensagem da API Graph.
            // Somente um Story identificado pode superar uma palavra geral.
            const origemStory=await resolverStoryMensagemInstagram({
              integracaoId,mid,mensagem:message,
            });
            eventoFluxo.storyId=origemStory.id;
            eventoFluxo.storyIds=origemStory.ids;
            const {error:erroContextoStory}=await db.rpc(
              "instagram_registrar_contexto_story",{
                p_integracao_id:integracaoId,p_mid:mid,
                p_story_id:origemStory.id,p_origem:origemStory.origem,
              });
            if(erroContextoStory)console.warn("[INSTAGRAM STORY] Contexto não registrado",{
              codigo:erroContextoStory.code,
            });
            if(origemStory.consultaGraph||origemStory.ids.length)console.info(
              "[INSTAGRAM STORY] Diagnóstico de origem",{
                origem:origemStory.origem,comStory:origemStory.ids.length>0,
                idsCapturados:origemStory.ids.length,consultouGraph:origemStory.consultaGraph,
              });
            if (origemStory.ids.length) {
              const fluxoStory = await executarFluxoCompartilhadoInstagram(
                eventoFluxo,{apenasStoryEspecifico:true});
              if (fluxoStory) return;
            }
            // Sem gatilho de Story correspondente, retomar a pergunta
            // pendente antes das palavras-chave e do agente de IA.
            const respondeuFluxo = await retomarFluxoInstagram(eventoFluxo);
            if (respondeuFluxo) return;
            // A resposta ao Direct privado do comentário abre a janela de
            // conversa; somente agora iniciar o fluxo visual associado.
            const respondeuComentario = await continuarAutomacaoComentarioInstagram({
              integracaoId, senderId, mid, mensagem: textoRecebido,
              replyToMid: message.reply_to?.mid || null,
            });
            if (respondeuComentario) return;
            const agenteTratou = entradaAgente ? await rotearMensagemAgenteInstagram({
              integracaoId,senderId,mid,mensagem:entradaAgente,payload:payloadResposta,
              tipoMensagem:tipo==="imagem"?"imagem":tipo==="audio"?"audio":
                tipo==="documento"?"documento":tipo==="video"?"video":"texto",
            }) : false;
            if (agenteTratou) return;
            if (!textoRecebido.trim()) return;
            const tratadaPorRegra = await executarAutomacaoInstagram({
              integracaoId,
              evento:origemStory.ids.length?"story_reply":evento,
              chaveEvento, texto: textoRecebido, senderId,
            });
            if (!tratadaPorRegra) {
              await executarFluxoCompartilhadoInstagram(eventoFluxo);
            }
          } catch (error) {
            console.error("[INSTAGRAM WEBHOOK] Mensagem salva; falha isolada no fluxo:", {
              causa: error instanceof Error ? error.message : "inesperada",
            });
          }
        });
      }
    }

    for (const change of entry.changes || []) {
      if (change.field !== "comments" || !change.value?.id || !change.value.text?.trim()) continue;
      if (change.value.from?.id === entry.id) continue;
      // Somente posts e Reels; Stories, anúncios e Lives têm regras próprias.
      if (["STORY","LIVE","AD"].includes(
        String(change.value.media?.media_product_type || "").toUpperCase())) continue;
      comentarios++;
      const integracaoId = integracao.id;
      const commentId = change.value.id;
      const texto = change.value.text;
      const mediaId = change.value.media?.id || change.value.media_id || null;
      after(async () => {
        try {
          await executarAutomacaoInstagram({
            integracaoId, evento: "comment",
            chaveEvento: "comment:" + commentId,
            texto, commentId,
            mediaId,
          });
        } catch (error) {
          console.error("[INSTAGRAM WEBHOOK] Falha isolada na automação por comentário:", {
            causa: error instanceof Error ? error.message : "inesperada",
          });
        }
      });
    }

    if (recebidas > recebidasNoInicio) {
      const { error: updateError } = await db.from("integracoes_instagram")
        .update({ webhook_verificado: true, ultimo_webhook_em: new Date().toISOString(), ultimo_erro: null })
        .eq("id", integracao.id).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID).eq("status", "ativa");
      if (updateError) throw updateError;
    }
  }
  return { recebidas, ignoradas, comentarios };
}
