import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { EMPRESA_PILOTO_INSTAGRAM_ID } from "@/lib/instagram/config";
import { executarAutomacaoInstagram } from "@/lib/instagram/automacoes";
import { executarFluxoCompartilhadoInstagram } from "@/lib/instagram/fluxos-multicanal";

type InstagramWebhookEvent = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string; text?: string; is_echo?: boolean; is_unsupported?: boolean;
    reply_to?: { story?: { id?: string; url?: string } };
    attachments?: Array<{ type?: string; payload?: { url?: string } }>;
  };
};
type InstagramWebhookChange = {
  field?: string;
  value?: {
    id?: string; text?: string;
    from?: { id?: string; username?: string };
    media?: { id?: string; media_product_type?: string };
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
    if (!entry.id) continue;
    const { data: integracao, error } = await db.from("integracoes_instagram")
      .select("id,empresa_id,status")
      .eq("instagram_user_id",entry.id)
      .eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("status","ativa")
      .maybeSingle();
    if (error) throw error;
    if (!integracao) continue;
    const recebidasNoInicio = recebidas;

    for (const item of entry.messaging || []) {
      const message = item.message;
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
        p_username: null,
        p_ocorrido_em: new Date(timestampMs).toISOString(),
      });
      if (registrarError) throw registrarError;
      recebidas++;

      // Regras não recebem mídias privadas nem eventos sem texto.
      if (!ephemeral && message.text?.trim()) {
        const tratadaPorRegra = await executarAutomacaoInstagram({
          integracaoId: integracao.id,
          evento: message.reply_to?.story ? "story_reply" : "direct",
          chaveEvento: "dm:" + message.mid,
          texto: message.text,
          senderId: item.sender.id,
        });
        // Fluxos do construtor visual só executam nas contas Instagram
        // explicitamente selecionadas no escopo, preservando regras antigas.
        if (!tratadaPorRegra) {
          await executarFluxoCompartilhadoInstagram({
            integracaoId: integracao.id,
            senderId: item.sender.id,
            mid: message.mid,
            mensagem: message.text,
          });
        }
      }
    }

    for (const change of entry.changes || []) {
      if (change.field !== "comments" || !change.value?.id || !change.value.text?.trim()) continue;
      if (change.value.from?.id === entry.id) continue;
      comentarios++;
      await executarAutomacaoInstagram({
        integracaoId: integracao.id,
        evento: "comment",
        chaveEvento: "comment:" + change.value.id,
        texto: change.value.text,
        commentId: change.value.id,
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
