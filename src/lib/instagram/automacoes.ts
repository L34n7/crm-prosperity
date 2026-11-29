import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { carregarFluxoInstagram } from "@/lib/instagram/fluxos";
import {
  buscarIntegracaoInstagram, enviarMensagemInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION, EMPRESA_PILOTO_INSTAGRAM_ID,
} from "@/lib/instagram/config";

export type EventoAutomacaoInstagram = "direct" | "story_reply" | "comment";

function normalizar(texto: string) {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
}

function corresponde(regra: { condicao: string; termo: string }, texto: string) {
  if (regra.condicao === "qualquer") return true;
  const termo = normalizar(regra.termo);
  const recebido = normalizar(texto);
  if (!termo || !recebido) return false;
  if (regra.condicao === "exata") return termo === recebido;
  return recebido.includes(termo);
}

// Idempotência persistente: um único envio automático por evento da Meta.
export async function executarAutomacaoInstagram(input: {
  integracaoId: string;
  evento: EventoAutomacaoInstagram;
  chaveEvento: string;
  texto: string;
  senderId?: string;
  commentId?: string;
}) {
  if (!input.texto.trim() || !input.chaveEvento) return false;
  const db = getSupabaseAdmin();
  const { data: regras, error } = await db.from("instagram_regras_automacao")
    .select("id,condicao,termo,resposta,fluxo_id")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("integracao_instagram_id", input.integracaoId)
    .eq("evento", input.evento)
    .eq("ativo", true)
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) throw error;
  const regra = (regras || []).find((r) => corresponde(r, input.texto));
  if (!regra) return false;

  let conversaId: string | null = null;
  let protocoloId: string | null = null;
  if (input.evento !== "comment") {
    if (!input.senderId) return;
    const { data: vinculo } = await db.from("instagram_contatos")
      .select("contato_id")
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("integracao_instagram_id", input.integracaoId)
      .eq("instagram_sender_id", input.senderId).maybeSingle();
    if (!vinculo?.contato_id) return;
    const { data: contato } = await db.from("contatos")
      .select("automacoes_desabilitadas").eq("id", vinculo.contato_id)
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID).maybeSingle();
    if (!contato || contato.automacoes_desabilitadas) return;
    const { data: conversa } = await db.from("conversas")
      .select("id,status,responsavel_id")
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("integracao_instagram_id", input.integracaoId)
      .eq("contato_id", vinculo.contato_id)
      .in("status", ["fila","em_atendimento"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    // Não interromper um atendimento humano assumido.
    if (!conversa || (conversa.status === "em_atendimento" && conversa.responsavel_id)) return;
    conversaId = conversa.id;
    const { data: protocolo } = await db.from("conversa_protocolos")
      .select("id").eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("conversa_id", conversaId).eq("ativo", true)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    protocoloId = protocolo?.id || null;
  } else if (!input.commentId) {
    return;
  }

  const { data: claim, error: claimError } = await db.from("instagram_automacao_eventos").insert({
    empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID,
    integracao_instagram_id: input.integracaoId,
    regra_id: regra.id,
    chave_evento: input.chaveEvento,
    evento: input.evento,
    status: "processando",
  }).select("id").single();
  if (claimError?.code === "23505") return true;
  if (claimError || !claim) throw claimError || new Error("Falha ao reservar evento Instagram.");

  let mensagemExternaId = "";
  try {
    const integracao = await buscarIntegracaoInstagram(input.integracaoId);
    if (!integracao || integracao.status !== "ativa") throw new Error("Integração inativa");
    if (input.evento === "comment") {
      const token = await tokenInstagramAtivo(integracao);
      const response = await fetch(
        INSTAGRAM_GRAPH_URL + "/" + INSTAGRAM_GRAPH_VERSION + "/" +
        encodeURIComponent(integracao.instagram_user_id) + "/messages",
        { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ recipient: { comment_id: input.commentId }, message: { text: regra.resposta } }),
          cache: "no-store" }
      );
      const result = await response.json().catch(() => ({})) as { message_id?: string; error?: { message?: string } };
      if (!response.ok || !result.message_id) throw new Error(result.error?.message || "Falha na resposta privada ao comentário");
      mensagemExternaId = result.message_id;
    } else {
      // Executa nós do editor visual em um runtime isolado do WhatsApp.
      const passos = regra.fluxo_id
        ? (await carregarFluxoInstagram(regra.fluxo_id)).passos
        : [{ id: null, tipo: "enviar_texto" as const, mensagem: regra.resposta }];
      for (const passo of passos) {
        if (!passo.mensagem) continue;
        mensagemExternaId = await enviarMensagemInstagram({
          integracao, destinatario: input.senderId!, texto: passo.mensagem,
        });
        const { error: mensagemError } = await db.from("mensagens").insert({
          empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID, conversa_id: conversaId,
          conversa_protocolo_id: protocoloId, remetente_tipo: "bot",
          conteudo: passo.mensagem, tipo_mensagem: "texto", origem: "automatica",
          status_envio: "enviada", mensagem_externa_id: mensagemExternaId,
          metadata_json: { instagram: {
            integracao_id: input.integracaoId, evento: input.evento,
            regra_id: regra.id, fluxo_id: regra.fluxo_id || null, no_id: passo.id,
          } },
        });
        if (mensagemError) throw mensagemError;
      }
      if (mensagemExternaId) await db.from("conversas")
        .update({ last_message_at: new Date().toISOString() })
        .eq("id", conversaId).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID);
    }
    await db.from("instagram_automacao_eventos")
      .update({ status: "enviada", mensagem_externa_id: mensagemExternaId, updated_at: new Date().toISOString() })
      .eq("id", claim.id);
  } catch (err) {
    await db.from("instagram_automacao_eventos").update({
      status: "falha", erro: err instanceof Error ? err.message.slice(0, 400) : "Erro desconhecido",
      mensagem_externa_id: mensagemExternaId || null,
      updated_at: new Date().toISOString(),
    }).eq("id", claim.id);
    console.error("[INSTAGRAM AUTOMACAO] Falha:", err instanceof Error ? err.message : err);
    // A mensagem original deve permanecer processada mesmo se a automação falhar.
  }
  return true;
}
