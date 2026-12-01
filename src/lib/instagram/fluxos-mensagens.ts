import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  EMPRESA_PILOTO_INSTAGRAM_ID,
  INSTAGRAM_GRAPH_URL,
  INSTAGRAM_GRAPH_VERSION,
  buscarIntegracaoInstagram,
  tokenInstagramAtivo,
} from "@/lib/instagram/config";

export type OpcaoInstagram = {
  valor: string;
  titulo: string;
};

export type ConteudoInstagram = {
  tipo: "texto" | "imagem" | "video" | "audio" | "documento";
  conteudo: string;
  mediaUrl?: string;
};

export type ContextoEnvioInstagram = {
  integracaoId: string;
  destinatario: string;
  conversaId: string;
  protocoloId: string | null;
  fluxoId: string;
  noId: string;
  execucaoId: string;
};

export function normalizarRespostaInstagram(valor: unknown) {
  return String(valor ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function opcoesInstagramDoNo(
  tipo: string,
  configuracao: Record<string, unknown>,
): OpcaoInstagram[] {
  const raw = tipo === "pergunta_opcoes"
    ? configuracao.opcoes : configuracao.botoes;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry) => entry && typeof entry === "object")
    .map((entry) => {
      const v = entry as Record<string, unknown>;
      return {
        valor: String(v.valor || v.id || "").trim(),
        titulo: String(v.titulo || "").trim(),
      };
    })
    .filter((opcao) => opcao.valor && opcao.titulo)
    .slice(0, 50);
}

export function formatarOpcoesTexto(texto: string, opcoes: OpcaoInstagram[]) {
  if (!opcoes.length) return texto;
  const linhas = opcoes.map((opcao) => opcao.valor + " - " + opcao.titulo);
  return [texto, "", ...linhas, "", "Responda com o número ou o texto da opção."].filter(Boolean).join("\n");
}

export function opcaoDaRespostaInstagram(
  opcoes: OpcaoInstagram[],
  resposta: string,
  payload?: string | null,
) {
  const normalizado = normalizarRespostaInstagram(resposta);
  const normalizadoPayload = normalizarRespostaInstagram(payload || "");
  return opcoes.find((opcao) => {
    const valor = normalizarRespostaInstagram(opcao.valor);
    const titulo = normalizarRespostaInstagram(opcao.titulo);
    return [normalizado,normalizadoPayload].some((v) =>
      v.length > 0 && (v === valor || v === titulo)
    );
  }) || null;
}

function limparUrl(urlOriginal: unknown) {
  const url = String(urlOriginal ?? "").trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return "";
    return url;
  } catch { return ""; }
}

async function chamarSendApi(ctx: ContextoEnvioInstagram, message: Record<string, unknown>) {
  const integracao = await buscarIntegracaoInstagram(ctx.integracaoId, EMPRESA_PILOTO_INSTAGRAM_ID);
  if (!integracao || integracao.status !== "ativa") {
    throw new Error("A conta profissional Instagram está desconectada.");
  }
  const token = await tokenInstagramAtivo(integracao);
  const response = await fetch(
    INSTAGRAM_GRAPH_URL + "/" + INSTAGRAM_GRAPH_VERSION + "/" +
      encodeURIComponent(integracao.instagram_user_id) + "/messages",
    {
      method: "POST", cache: "no-store",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipient: { id: ctx.destinatario },
        message,
      }),
      signal: AbortSignal.timeout(18_000),
    }
  );
  const data = (await response.json().catch(() => ({}))) as {
    message_id?: string;
    error?: { message?: string; code?: number };
  };
  if (!response.ok || !data.message_id) {
    const message = String(data.error?.message || "Falha na API de mensagens Instagram.").slice(0,300);
    throw new Error(message);
  }
  return data.message_id;
}

async function registrarMensagem(ctx: ContextoEnvioInstagram, conteudo: ConteudoInstagram, mid: string) {
  const db = getSupabaseAdmin();
  const { error } = await db.from("mensagens").insert({
    empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID,
    conversa_id: ctx.conversaId,
    conversa_protocolo_id: ctx.protocoloId,
    remetente_tipo: "bot",
    conteudo: conteudo.conteudo,
    tipo_mensagem: conteudo.tipo,
    origem: "automatica",
    status_envio: "enviada",
    mensagem_externa_id: mid,
    metadata_json: {
      ...(conteudo.mediaUrl ? { url: conteudo.mediaUrl } : {}),
      instagram: {
        integracao_id: ctx.integracaoId,
        fluxo_id: ctx.fluxoId,
        execucao_id: ctx.execucaoId,
        no_id: ctx.noId,
      },
    },
  });
  if (error) throw new Error("A Meta enviou a mensagem, mas o CRM não conseguiu registrá-la.");
}

export async function enviarTextoFluxoInstagram(
  ctx: ContextoEnvioInstagram,
  texto: string,
  opcoes?: OpcaoInstagram[],
) {
  const textoEnviar = texto.trim();
  if (!textoEnviar) return "";
  // A API aceita até 13 quick replies. O título deve ter no máximo 20
  // caracteres para ser exibido por completo no app.
  const quickReplies = opcoes && opcoes.length > 0 && opcoes.length <= 13 &&
    opcoes.every((o) => o.titulo.length <= 20 && o.valor.length <= 1000)
    ? opcoes : null;
  const corpo = quickReplies
    ? {
      text: textoEnviar,
      quick_replies: quickReplies.map((opcao) => ({
        content_type: "text",
        title: opcao.titulo,
        payload: opcao.valor,
      })),
    }
    : { text: opcoes?.length ? formatarOpcoesTexto(textoEnviar,opcoes) : textoEnviar };

  let textoFinal = "text" in corpo ? corpo.text : textoEnviar;
  let mid: string;
  try {
    mid = await chamarSendApi(ctx, corpo);
  } catch (error) {
    if (!quickReplies) throw error;
    // Meta pode limitar quick replies por perfil ou dispositivo. O fallback
    // preserva todas as opções, com números e títulos para resposta digitada.
    textoFinal = formatarOpcoesTexto(textoEnviar, quickReplies);
    mid = await chamarSendApi(ctx, { text: textoFinal });
    console.info("[INSTAGRAM FLUXO] Quick replies indisponíveis; opções enviadas em texto.", {
      fluxoId: ctx.fluxoId, noId: ctx.noId,
    });
  }
  await registrarMensagem(ctx, { tipo: "texto", conteudo: textoFinal }, mid);
  return mid;
}

/**
 * Button Template: mantém os botões no cartão da mensagem do Instagram
 * (como no Direct nativo). O webhook messaging_postbacks devolve o payload.
 * Se a conta/versão da Meta não aceitar o template, reaproveita Quick Replies
 * e, por último, a lista numerada já suportada pelo executor.
 */
export async function enviarBotoesFluxoInstagram(
  ctx: ContextoEnvioInstagram,
  texto: string,
  opcoes: OpcaoInstagram[],
) {
  const pergunta = texto.trim() || "Selecione uma opção:";
  // O postback exige assinatura do campo messaging_postbacks. Só usar o
  // template após configurar o webhook e renovar autorização da conta.
  if (process.env.INSTAGRAM_BUTTON_TEMPLATE_ENABLED !== "true") {
    return enviarTextoFluxoInstagram(ctx, pergunta, opcoes);
  }
  const permiteTemplate = pergunta.length <= 640 &&
    opcoes.length >= 1 && opcoes.length <= 3 &&
    opcoes.every((opcao) =>
      opcao.titulo.length >= 1 && opcao.titulo.length <= 20 &&
      opcao.valor.length >= 1 && opcao.valor.length <= 1000
    );
  if (!permiteTemplate) {
    return enviarTextoFluxoInstagram(ctx, pergunta, opcoes);
  }

  let mid: string;
  try {
    mid = await chamarSendApi(ctx, {
      attachment: {
        type: "template",
        payload: {
          template_type: "button",
          text: pergunta,
          buttons: opcoes.map((opcao) => ({
            type: "postback",
            title: opcao.titulo,
            payload: opcao.valor,
          })),
        },
      },
    });
  } catch {
    console.info("[INSTAGRAM FLUXO] Button Template indisponível; tentando respostas rápidas.", {
      fluxoId: ctx.fluxoId, noId: ctx.noId,
    });
    return enviarTextoFluxoInstagram(ctx, pergunta, opcoes);
  }

  await registrarMensagem(ctx, { tipo: "texto", conteudo: pergunta }, mid);
  return mid;
}

export async function enviarMidiaFluxoInstagram(
  ctx: ContextoEnvioInstagram,
  tipo: "image" | "video" | "audio" | "file",
  urlOriginal: unknown,
) {
  const url = limparUrl(urlOriginal);
  if (!url) throw new Error("A mídia do nó precisa estar em uma URL HTTPS válida.");
  const extensao = new URL(url).pathname.toLowerCase();
  if (tipo === "audio" && !/\.(m4a|mp4)$/.test(extensao)) {
    throw new Error("O áudio do Instagram precisa estar em M4A/AAC.");
  }
  if (tipo === "file" && !extensao.endsWith(".pdf")) {
    throw new Error("O Instagram aceita arquivos PDF nesse bloco.");
  }
  const mid = await chamarSendApi(ctx, {
    attachment: { type: tipo, payload: { url, is_reusable: true } },
  });
  const tipoDb: ConteudoInstagram["tipo"] = tipo === "image" ? "imagem" :
    tipo === "file" ? "documento" : tipo === "video" ? "video" : "audio";
  await registrarMensagem(ctx, { tipo: tipoDb, conteudo: url, mediaUrl: url }, mid);
  return mid;
}
