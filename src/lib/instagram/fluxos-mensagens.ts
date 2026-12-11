import "server-only";
import { prepararAudioFluxoInstagram } from "@/lib/instagram/audio";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  EMPRESA_PILOTO_INSTAGRAM_ID,
  INSTAGRAM_GRAPH_URL,
  INSTAGRAM_GRAPH_VERSION,
  buscarIntegracaoInstagram,
  tokenInstagramAtivo,
  type IntegracaoInstagram,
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

export function formatarOpcoesTexto(texto: string, opcoes: OpcaoInstagram[], rodape = "") {
  if (!opcoes.length) return texto;
  const linhas = opcoes.map((opcao) => opcao.valor + " - " + opcao.titulo);
  return [texto, "", ...linhas, ...(rodape.trim()?["",rodape.trim()]:[]), "", "Responda com o número ou o texto da opção."].join("\n");
}

export function opcaoDaRespostaInstagram(
  opcoes: OpcaoInstagram[],
  resposta: string,
  payload?: string | null,
) {
  const normalizadoPayload = normalizarRespostaInstagram(payload || "");
  if (normalizadoPayload) {
    return opcoes.find((opcao) =>
      normalizarRespostaInstagram(opcao.valor) === normalizadoPayload
    ) || null;
  }
  const normalizado = normalizarRespostaInstagram(resposta);
  return opcoes.find((opcao) =>
    normalizarRespostaInstagram(opcao.valor) === normalizado ||
    normalizarRespostaInstagram(opcao.titulo) === normalizado
  ) || null;
}

function limparUrl(urlOriginal: unknown) {
  const url = String(urlOriginal ?? "").trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return "";
    return url;
  } catch { return ""; }
}

const inscricoesPostbacks = new Map<string, Promise<void>>();

// Uma inscrição por instância; também autoriza contas conectadas antes da
// evolução dos botões, sem exigir que o cliente desconecte a integração.
async function garantirPostbacksInstagram(integracao: IntegracaoInstagram, token: string) {
  let inscricao = inscricoesPostbacks.get(integracao.id);
  if (!inscricao) {
    inscricao = (async () => {
      const response = await fetch(
        INSTAGRAM_GRAPH_URL + "/" + INSTAGRAM_GRAPH_VERSION + "/" +
          encodeURIComponent(integracao.instagram_user_id) + "/subscribed_apps",
        {
          method: "POST", cache: "no-store",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ subscribed_fields: "messages,messaging_postbacks" }),
          signal: AbortSignal.timeout(18_000),
        },
      );
      const resultado = await response.json().catch(() => ({})) as {
        success?: boolean; error?: { message?: string };
      };
      if (!response.ok || resultado.success === false) {
        throw new Error(resultado.error?.message ||
          "A Meta não autorizou o webhook messaging_postbacks do Instagram.");
      }
    })();
    inscricoesPostbacks.set(integracao.id, inscricao);
    void inscricao.catch(() => {
      if (inscricoesPostbacks.get(integracao.id) === inscricao) {
        inscricoesPostbacks.delete(integracao.id);
      }
    });
  }
  await inscricao;
}

function validarInterativoInstagram(
  texto: string, opcoes: OpcaoInstagram[], limite: number, maxTexto: number,
  maxTitulo = 20,
) {
  if (!texto.trim() || texto.trim().length > maxTexto) {
    throw new Error("Mensagem interativa do Instagram deve ter até " + maxTexto + " caracteres.");
  }
  if (opcoes.length < 1 || opcoes.length > limite) {
    throw new Error("Este nó do Instagram exige de 1 a " + limite + " opções.");
  }
  const ids = new Set<string>();
  for (const opcao of opcoes) {
    const id = normalizarRespostaInstagram(opcao.valor);
    if (!id || opcao.valor.length > 1000 ||
        !opcao.titulo.trim() || opcao.titulo.trim().length > maxTitulo || ids.has(id)) {
      throw new Error("As opções do Instagram precisam de ID único e texto de até " + maxTitulo + " caracteres.");
    }
    ids.add(id);
  }
}

async function chamarSendApi(
  ctx: ContextoEnvioInstagram,
  message: Record<string, unknown>,
  exigePostbacks = false,
) {
  const integracao = await buscarIntegracaoInstagram(ctx.integracaoId, EMPRESA_PILOTO_INSTAGRAM_ID);
  if (!integracao || integracao.status !== "ativa") {
    throw new Error("A conta profissional Instagram está desconectada.");
  }
  const token = await tokenInstagramAtivo(integracao);
  if (exigePostbacks) await garantirPostbacksInstagram(integracao, token);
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
  rodape = "",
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
    : { text: opcoes?.length ? formatarOpcoesTexto(textoEnviar,opcoes,rodape) : textoEnviar };

  let textoFinal = "text" in corpo ? corpo.text : textoEnviar;
  let mid: string;
  try {
    mid = await chamarSendApi(ctx, corpo);
  } catch (error) {
    if (!quickReplies) throw error;
    // Meta pode limitar quick replies por perfil ou dispositivo. O fallback
    // preserva todas as opções, com números e títulos para resposta digitada.
    textoFinal = formatarOpcoesTexto(textoEnviar, quickReplies,rodape);
    mid = await chamarSendApi(ctx, { text: textoFinal });
    console.info("[INSTAGRAM FLUXO] Quick replies indisponíveis; opções enviadas em texto.", {
      fluxoId: ctx.fluxoId, noId: ctx.noId,
    });
  }
  await registrarMensagem(ctx, { tipo: "texto", conteudo: textoFinal }, mid);
  return mid;
}

// Nó Pergunta: respostas rápidas nativas, com payload de cada saída.
export async function enviarPerguntaFluxoInstagram(
  ctx: ContextoEnvioInstagram, pergunta: string, opcoes: OpcaoInstagram[], rodape = "",
) {
  validarInterativoInstagram(pergunta, opcoes, 13, 1000, 30);
  // A API do Instagram só permite texto acima dos quick replies. Quando há
  // rodapé, usamos a representação textual para garantir a ordem visual:
  // pergunta -> opções -> rodapé -> instrução.
  const quickRepliesNativos = !rodape.trim() &&
    opcoes.every((opcao) => opcao.titulo.trim().length <= 20);
  if (!quickRepliesNativos) {
    return enviarTextoFluxoInstagram(ctx, pergunta, opcoes, rodape);
  }
  const corpo = {
    text: rodape.trim()?[pergunta.trim(),rodape.trim()].join("\n\n"):pergunta.trim(),
    quick_replies: opcoes.map((opcao) => ({
      content_type: "text", title: opcao.titulo.trim(), payload: opcao.valor.trim(),
    })),
  };
  const mid = await chamarSendApi(ctx, corpo);
  await registrarMensagem(ctx, { tipo: "texto", conteudo: pergunta.trim() }, mid);
  return mid;
}

// Nó Pergunta com Botões: cartão com até três botões postback do Direct.
export async function enviarBotoesFluxoInstagram(
  ctx: ContextoEnvioInstagram, pergunta: string, opcoes: OpcaoInstagram[],
) {
  validarInterativoInstagram(pergunta, opcoes, 3, 640);
  const mid = await chamarSendApi(ctx, {
    attachment: {
      type: "template",
      payload: {
        template_type: "button",
        text: pergunta.trim(),
        buttons: opcoes.map((opcao) => ({
          type: "postback", title: opcao.titulo.trim(), payload: opcao.valor.trim(),
        })),
      },
    },
  }, true);
  await registrarMensagem(ctx, { tipo: "texto", conteudo: pergunta.trim() }, mid);
  return mid;
}

// Nó Redirect: botão web_url nativo; a URL não é enviada em texto.
export async function enviarRedirectFluxoInstagram(
  ctx: ContextoEnvioInstagram, mensagem: string, botaoTexto: string, urlOriginal: string,
) {
  const titulo = botaoTexto.trim();
  const url = urlOriginal.trim();
  if (!mensagem.trim() || mensagem.trim().length > 640 || !titulo || titulo.length > 20) {
    throw new Error("Redirect Instagram exige mensagem de até 640 caracteres e botão de até 20.");
  }
  let parsed: URL;
  try { parsed = new URL(url); }
  catch { throw new Error("O Redirect do Instagram exige uma URL HTTPS válida."); }
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new Error("O Redirect do Instagram exige uma URL HTTPS válida.");
  }
  const mid = await chamarSendApi(ctx, {
    attachment: {
      type: "template",
      payload: {
        template_type: "button",
        text: mensagem.trim(),
        buttons: [{ type: "web_url", title: titulo, url }],
      },
    },
  });
  await registrarMensagem(ctx, { tipo: "texto", conteudo: mensagem.trim() }, mid);
  return mid;
}

export async function enviarMidiaFluxoInstagram(
  ctx: ContextoEnvioInstagram,
  tipo: "image" | "video" | "audio" | "file",
  urlOriginal: unknown,
) {
  let url = limparUrl(urlOriginal);
  if (!url) throw new Error("A mídia do nó precisa estar em uma URL HTTPS válida.");
  if (tipo === "audio") {
    url = await prepararAudioFluxoInstagram(url);
  }
  const extensao = new URL(url).pathname.toLowerCase();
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
