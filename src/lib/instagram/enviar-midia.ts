import "server-only";
import { randomUUID } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  buscarIntegracaoInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION, EMPRESA_PILOTO_INSTAGRAM_ID,
} from "@/lib/instagram/config";
import { verificarJanelaInstagram } from "@/lib/instagram/janela-mensagens";
import { enviarAtendimentoInstagram } from "@/lib/instagram/enviar-atendimento";

const MIME_MAP: Record<string, { tipo: "imagem"|"video"|"audio"|"documento"; tipoMeta: string }> = {
  "image/jpeg": { tipo: "imagem", tipoMeta: "image" },
  "image/png": { tipo: "imagem", tipoMeta: "image" },
  "video/mp4": { tipo: "video", tipoMeta: "video" },
  // A API do Instagram não aceita MP3 nem OGG/Opus como anexos de áudio.
  // O endpoint de upload converte esses formatos e gravações WebM para AAC/M4A.
  "audio/mp4": { tipo: "audio", tipoMeta: "audio" },
  "application/pdf": { tipo: "documento", tipoMeta: "file" },
};

export async function enviarMidiaAtendimentoInstagram(params: {
  empresaId: string;
  conversaId: string;
  remetenteId: string;
  arquivo: File;
  legenda: string;
}) {
  const erro = (message: string, status = 400) => ({ ok: false as const, error: message, status });
  if (params.empresaId !== EMPRESA_PILOTO_INSTAGRAM_ID) return erro("Instagram indisponível.", 403);
  const mime = params.arquivo.type.split(";")[0].trim().toLowerCase();
  const tipo = MIME_MAP[mime];
  if (!tipo) return erro(mime.startsWith("audio/")
    ? "O áudio precisa estar no formato M4A/AAC para o Instagram."
    : "Instagram: envie JPG, PNG, MP4, áudio M4A/AAC ou PDF.");
  if (!params.arquivo.size || params.arquivo.size > 4_200_000) {
    return erro("Arquivo do Instagram deve ter até 4,2 MB.");
  }
  const db = getSupabaseAdmin();
  const { data: conversa } = await db.from("conversas")
    .select("id,empresa_id,contato_id,integracao_instagram_id,responsavel_id,status,canal")
    .eq("id",params.conversaId).eq("empresa_id",params.empresaId).maybeSingle();
  if (!conversa || conversa.canal !== "instagram" || !conversa.integracao_instagram_id || !conversa.contato_id) {
    return erro("Conversa Instagram não encontrada.", 404);
  }
  if (conversa.status === "fila" || conversa.responsavel_id !== params.remetenteId) {
    return erro("Assuma a conversa antes de enviar mídias.", 403);
  }
  const janela = await verificarJanelaInstagram(params.conversaId);
  if (!janela.podeEnviarMensagemLivre) return erro(janela.motivoBloqueio || "Janela Instagram encerrada.");
  const integracao = await buscarIntegracaoInstagram(conversa.integracao_instagram_id,params.empresaId);
  if (!integracao || integracao.status !== "ativa") return erro("Conta Instagram desconectada.");
  const { data: contato } = await db.from("instagram_contatos")
    .select("instagram_sender_id")
    .eq("empresa_id",params.empresaId).eq("integracao_instagram_id",integracao.id)
    .eq("contato_id",conversa.contato_id).maybeSingle();
  if (!contato?.instagram_sender_id) return erro("Identidade Instagram do contato indisponível.");
  const { data: protocolo } = await db.from("conversa_protocolos").select("id")
    .eq("empresa_id",params.empresaId).eq("conversa_id",params.conversaId)
    .eq("ativo",true).order("created_at",{ascending:false}).limit(1).maybeSingle();

  // O bucket midias do CRM já é público. Nome aleatório evita URLs previsíveis.
  // Nunca armazenar tokens da Meta no cliente.
  const safeName = params.arquivo.name.replace(/[^a-z0-9._-]/gi,"_").slice(-90) || "arquivo";
  const path = params.empresaId + "/instagram/conversas/" + params.conversaId + "/" + randomUUID() + "-" + safeName;
  const buffer = new Uint8Array(await params.arquivo.arrayBuffer());
  const { error: uploadError } = await db.storage.from("midias")
    .upload(path, buffer, { contentType: mime, upsert: false, cacheControl: "31536000" });
  if (uploadError) return erro("Não foi possível armazenar o anexo do Instagram.", 502);
  const { data: publicUrl } = db.storage.from("midias").getPublicUrl(path);
  const mediaUrl = publicUrl.publicUrl;
  let mid = "";
  try {
    const token = await tokenInstagramAtivo(integracao);
    const res = await fetch(
      INSTAGRAM_GRAPH_URL + "/" + INSTAGRAM_GRAPH_VERSION + "/" +
      encodeURIComponent(integracao.instagram_user_id) + "/messages",
      {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: { id: contato.instagram_sender_id },
          message: { attachment: { type: tipo.tipoMeta, payload: { url: mediaUrl, is_reusable: true } } }
        }),
        cache: "no-store",
      }
    );
    const result = await res.json().catch(() => ({})) as { message_id?: string; error?: { message?: string } };
    if (!res.ok || !result.message_id) throw new Error(result.error?.message || "Envio de mídia não confirmado pela Meta.");
    mid = result.message_id;
  } catch (e) {
    await db.storage.from("midias").remove([path]);
    return erro(e instanceof Error ? e.message : "Erro ao enviar mídia ao Instagram.", 502);
  }

  const { data: mensagem, error: saveError } = await db.from("mensagens").insert({
    empresa_id: params.empresaId, conversa_id: params.conversaId,
    conversa_protocolo_id: protocolo?.id || null,
    remetente_tipo: "usuario", remetente_id: params.remetenteId,
    conteudo: mediaUrl, tipo_mensagem: tipo.tipo,
    tipo_original_meta: tipo.tipoMeta, origem: "enviada", status_envio: "enviada",
    mensagem_externa_id: mid,
    metadata_json: { url: mediaUrl, mime_type: mime, filename: safeName,
      instagram: { integracao_id: integracao.id, storage_path: path, destinatario: contato.instagram_sender_id } },
  }).select("*").single();
  if (saveError) {
    console.error("[INSTAGRAM MIDIA] Enviada na Meta sem persistência:", { conversaId: params.conversaId, mid });
    return erro("Mídia enviada, mas não foi possível registrá-la no CRM. Atualize a conversa.", 500);
  }
  await db.from("conversas").update({last_message_at:new Date().toISOString()})
    .eq("id",params.conversaId).eq("empresa_id",params.empresaId);
  // A API envia a legenda como uma segunda mensagem de texto (não como caption da imagem).
  let aviso: string | null = null;
  const legenda = params.legenda.trim();
  if (legenda) {
    const texto = await enviarAtendimentoInstagram({
      empresaId: params.empresaId, conversaId: params.conversaId,
      contatoId: conversa.contato_id, integracaoId: integracao.id,
      remetenteId: params.remetenteId, conteudo: legenda,
    });
    if (!texto.ok) aviso = "Mídia enviada, mas a legenda não pôde ser entregue: " + texto.error;
  }
  return { ok: true as const, mensagem, message: aviso || "Mídia enviada pelo Instagram." };
}
