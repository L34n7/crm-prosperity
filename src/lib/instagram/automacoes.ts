import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { carregarFluxoInstagram } from "@/lib/instagram/fluxos";
import { executarFluxoPorIdInstagram } from "@/lib/instagram/fluxos-multicanal";
import { escolherRegraComentarioInstagram } from "@/lib/instagram/comentarios-selecao";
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
  mediaId?: string | null;
}) {
  if (!input.texto.trim() || !input.chaveEvento) return false;
  const db = getSupabaseAdmin();
  const { data: regras, error } = await db.from("instagram_regras_automacao")
    .select("id,condicao,termo,resposta,fluxo_id,instagram_media_id")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("integracao_instagram_id", input.integracaoId)
    .eq("evento", input.evento)
    .eq("ativo", true)
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) throw error;
  const regra = input.evento === "comment"
    ? escolherRegraComentarioInstagram(regras || [], input.texto, input.mediaId)
    : (regras || []).find((r) => corresponde(r, input.texto));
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
  let destinatarioInstagramId: string | null = null;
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
      const result = await response.json().catch(() => ({})) as { message_id?: string; recipient_id?: string; error?: { message?: string } };
      if (!response.ok || !result.message_id) throw new Error(result.error?.message || "Falha na resposta privada ao comentário");
      mensagemExternaId = result.message_id;
      destinatarioInstagramId = result.recipient_id || null;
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
      .update({ status: "enviada", mensagem_externa_id: mensagemExternaId,
        instagram_destinatario_id: destinatarioInstagramId,
        updated_at: new Date().toISOString() })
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

// A resposta privada ocorre antes da primeira conversa existir no CRM.
// Quando o destinatário responde, incorporamos o envio ao histórico da caixa
// de entrada, sem criar um contato artificial a partir do ID do comentário.
async function registrarMensagemComentarioNoHistorico(input: {
  integracaoId: string; senderId: string; midEnvio: string;
  textoEnvio: string; regraId: string; criadoEm: string;
}) {
  if (!input.midEnvio || !input.textoEnvio) return;
  const db = getSupabaseAdmin();
  const { data: vinculo } = await db.from("instagram_contatos").select("contato_id")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("integracao_instagram_id", input.integracaoId)
    .eq("instagram_sender_id", input.senderId).maybeSingle();
  if (!vinculo) return;
  const { data: conversa } = await db.from("conversas")
    .select("id")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("integracao_instagram_id", input.integracaoId)
    .eq("contato_id", vinculo.contato_id)
    .in("status", ["fila","em_atendimento"])
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!conversa) return;
  const { data: anterior } = await db.from("mensagens").select("id")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("conversa_id", conversa.id)
    .eq("mensagem_externa_id", input.midEnvio).maybeSingle();
  if (anterior) return;
  const { data: protocolo } = await db.from("conversa_protocolos")
    .select("id").eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("conversa_id", conversa.id).eq("ativo", true)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  const { error } = await db.from("mensagens").insert({
    empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID, conversa_id: conversa.id,
    conversa_protocolo_id: protocolo?.id || null, remetente_tipo: "bot",
    conteudo: input.textoEnvio, tipo_mensagem: "texto", origem: "automatica",
    status_envio: "enviada", mensagem_externa_id: input.midEnvio,
    created_at: input.criadoEm,
    metadata_json: { instagram: {
      integracao_id: input.integracaoId, evento: "comment", regra_id: input.regraId,
      resposta_privada_comentario: true,
    } },
  });
  if (error && error.code !== "23505") {
    console.warn("[INSTAGRAM COMENTARIOS] Não foi possível registrar o envio no histórico", error.code);
  }
}

/**
 * O Direct privado permite um único envio por comentário. Somente após a
 * resposta do destinatário iniciamos o fluxo visual, pela mensagem já
 * registrada no inbox convencional. Nunca executa nós antes desta resposta.
 */
export async function continuarAutomacaoComentarioInstagram(input: {
  integracaoId: string;
  senderId: string;
  mid: string;
  mensagem: string;
  replyToMid?: string | null;
}): Promise<boolean> {
  if (!input.mid || !input.mensagem.trim()) return false;
  const db = getSupabaseAdmin();
  const limite = new Date(Date.now() - 30 * 86400_000).toISOString();
  let consulta = db.from("instagram_automacao_eventos")
    .select("id,regra_id,instagram_destinatario_id,mensagem_externa_id,created_at")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("integracao_instagram_id", input.integracaoId)
    .eq("evento", "comment").eq("status", "enviada")
    .is("resposta_recebida_em", null)
    .gte("created_at", limite);
  // Se a Meta informou qual mensagem está sendo respondida, nunca
  // confundir com outra resposta privada mais recente do mesmo contato.
  consulta = input.replyToMid
    ? consulta.eq("mensagem_externa_id", input.replyToMid)
    : consulta.eq("instagram_destinatario_id", input.senderId);
  const { data: pendente, error: erroPendente } = await consulta
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (erroPendente) throw erroPendente;
  if (!pendente || (pendente.instagram_destinatario_id &&
    pendente.instagram_destinatario_id !== input.senderId)) return false;
  const { data: regra, error: erroRegra } = await db.from("instagram_regras_automacao")
    .select("fluxo_id,ativo,resposta")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("id", pendente.regra_id).maybeSingle();
  if (erroRegra) throw erroRegra;
  if (!regra) return false;

  const agora = new Date().toISOString();
  const { data: claimed, error: erroClaim } = await db.from("instagram_automacao_eventos")
    .update({ resposta_recebida_em: agora, updated_at: agora })
    .eq("id", pendente.id).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .is("resposta_recebida_em", null).select("id").maybeSingle();
  if (erroClaim) throw erroClaim;
  if (!claimed) return true;

  await registrarMensagemComentarioNoHistorico({
    integracaoId: input.integracaoId, senderId: input.senderId,
    midEnvio: pendente.mensagem_externa_id || "",
    textoEnvio: regra.resposta, regraId: pendente.regra_id,
    criadoEm: pendente.created_at,
  });
  if (!regra.ativo || !regra.fluxo_id) return false;

  let iniciou = false;
  try {
    iniciou = await executarFluxoPorIdInstagram({
      integracaoId: input.integracaoId, senderId: input.senderId,
      mid: input.mid, mensagem: input.mensagem,
    }, regra.fluxo_id);
    return iniciou;
  } finally {
    if (!iniciou) {
      // Não consumir a oportunidade caso o fluxo esteja pausado, fora do
      // horário ou haja uma execução aguardando o mesmo contato.
      const { error } = await db.from("instagram_automacao_eventos")
        .update({ resposta_recebida_em: null })
        .eq("id", pendente.id).eq("resposta_recebida_em", agora);
      if (error) console.warn("[INSTAGRAM COMENTARIOS] Falha ao liberar pendência", error.code);
    }
  }
}
