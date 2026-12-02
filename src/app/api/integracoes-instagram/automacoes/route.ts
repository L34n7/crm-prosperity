import { NextRequest, NextResponse } from "next/server";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { isAdministrador } from "@/lib/auth/authorization";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { carregarFluxoInstagram } from "@/lib/instagram/fluxos";
import { escopoInstagramDoFluxo } from "@/lib/instagram/compatibilidade-fluxo";
import { listarPublicacoesInstagram } from "@/lib/instagram/publicacoes";
import {
  EMPRESA_PILOTO_INSTAGRAM_ID, buscarIntegracaoInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION,
} from "@/lib/instagram/config";

const EVENTOS = new Set(["direct","story_reply","comment"]);
const CONDICOES = new Set(["contem","exata","qualquer"]);

// A assinatura do app no painel da Meta não substitui a inscrição da conta.
// Conferimos isso também ao reativar uma regra, após reconexões do Instagram.
async function garantirWebhookComentarios(integracao: NonNullable<Awaited<ReturnType<typeof buscarIntegracaoInstagram>>>) {
  const token = await tokenInstagramAtivo(integracao);
  const url = INSTAGRAM_GRAPH_URL + "/" + INSTAGRAM_GRAPH_VERSION + "/" +
    encodeURIComponent(integracao.instagram_user_id) + "/subscribed_apps";
  const res = await fetch(url, {
    method: "POST", headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ subscribed_fields: "messages,comments" }),
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({})) as {
    success?: boolean; error?: { message?: string };
  };
  if (!res.ok || json.success === false) {
    throw new Error(json.error?.message ||
      "A Meta não autorizou comentários. Confirme instagram_manage_comments e renove a autorização.");
  }
}
async function validarFluxoDaRegra(fluxoId: string, evento: string, integracaoId: string) {
  if (!fluxoId) return;
  if (evento !== "comment") {
    await carregarFluxoInstagram(fluxoId);
    return;
  }
  const { data, error } = await getSupabaseAdmin().from("automacao_fluxos")
    .select("id,status,configuracao_json")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("id", fluxoId).maybeSingle();
  if (error || data?.status !== "ativo" ||
    !escopoInstagramDoFluxo(data?.configuracao_json).includes(integracaoId)) {
    throw new Error("Selecione um fluxo ativo e habilitado para esta integração Instagram.");
  }
}

async function autorizar(administrador = false) {
  const auth = await getUsuarioContexto();
  if (!auth.ok) return { error: NextResponse.json({ error: auth.error }, { status: auth.status }) };
  if (auth.usuario.empresa_id !== EMPRESA_PILOTO_INSTAGRAM_ID ||
    (administrador && !isAdministrador(auth.usuario))) {
    return { error: NextResponse.json({ error: "Sem permissão." }, { status: 403 }) };
  }
  return { usuario: auth.usuario };
}

export async function GET() {
  const auth = await autorizar();
  if ("error" in auth) return auth.error;
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("instagram_regras_automacao")
    .select("id,nome,integracao_instagram_id,evento,condicao,termo,resposta,fluxo_id,instagram_media_id,ativo,created_at")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .order("created_at", { ascending: false }).limit(100);
  if (error) return NextResponse.json({ error: "Não foi possível carregar as automações." }, { status: 500 });
  const { data: fluxos, error: erroFluxos } = await db.from("automacao_fluxos")
    .select("id,nome,status,canal,configuracao_json")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .in("canal", ["instagram","whatsapp"])
    .neq("status", "arquivado")
    .order("updated_at", { ascending: false }).limit(100);
  if (erroFluxos) return NextResponse.json({ error: "Não foi possível carregar os fluxos do Instagram." }, { status: 500 });
  return NextResponse.json({
    ok: true, regras: data || [],
    fluxos: (fluxos || []).map(fluxo => ({
      id: fluxo.id, nome: fluxo.nome, canal: fluxo.canal, status: fluxo.status,
      integracoes_instagram_ids: escopoInstagramDoFluxo(fluxo.configuracao_json),
    })).filter(fluxo => fluxo.integracoes_instagram_ids.length > 0),
  });
}

export async function POST(request: NextRequest) {
  const auth = await autorizar(true);
  if ("error" in auth) return auth.error;
  const body = await request.json().catch(() => ({}));
  const idIntegracao = typeof body.integracao_instagram_id === "string" ? body.integracao_instagram_id : "";
  const nome = String(body.nome || "").trim();
  const evento = String(body.evento || "");
  const condicao = String(body.condicao || "contem");
  const termo = String(body.termo || "").trim();
  const resposta = String(body.resposta || "").trim();
  const fluxoId = typeof body.fluxo_id === "string" ? body.fluxo_id.trim() : "";
  const mediaId = evento === "comment" && typeof body.instagram_media_id === "string"
    ? body.instagram_media_id.trim() : "";
  if (!EVENTOS.has(evento) || !CONDICOES.has(condicao) || nome.length < 3 || nome.length > 100 ||
    ((!fluxoId || evento === "comment") && resposta.length < 1) ||
    resposta.length > 1000 || Buffer.byteLength(resposta, "utf8") > 1000 || termo.length > 180 ||
    (fluxoId && !/^[0-9a-f-]{36}$/i.test(fluxoId)) ||
    (evento === "comment" && mediaId !== "" && !/^\d{8,30}$/.test(mediaId)) ||
    (condicao !== "qualquer" && !termo)) {
    return NextResponse.json({ error: "Preencha o nome, gatilho e resposta (até 1000 caracteres)." }, { status: 400 });
  }
  const integracao = await buscarIntegracaoInstagram(idIntegracao);
  if (!integracao || integracao.status !== "ativa") {
    return NextResponse.json({ error: "Integração Instagram indisponível." }, { status: 400 });
  }
  if (fluxoId) {
    try {
      await validarFluxoDaRegra(fluxoId, evento, idIntegracao);
    } catch (err) {
      return NextResponse.json({
        error: err instanceof Error ? err.message : "Fluxo Instagram inválido.",
      }, { status: 400 });
    }
  }
  if (evento === "comment" && mediaId) {
    try {
      const publicacoes = await listarPublicacoesInstagram(integracao);
      if (!publicacoes.some(item => item.id === mediaId)) {
        return NextResponse.json({
          error: "A publicação não foi encontrada na conta Instagram selecionada. Atualize a lista.",
        }, { status: 400 });
      }
    } catch (err) {
      return NextResponse.json({
        error: err instanceof Error ? err.message : "Falha ao validar publicação.",
      }, { status: 502 });
    }
  }
  const db = getSupabaseAdmin();
  const { count } = await db.from("instagram_regras_automacao")
    .select("id", { count: "exact", head: true }).eq("integracao_instagram_id", idIntegracao);
  if ((count || 0) >= 100) {
    return NextResponse.json({ error: "Limite de 100 regras por conta alcançado." }, { status: 400 });
  }

  if (evento === "comment") {
    try {
      await garantirWebhookComentarios(integracao);
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message :
        "A Meta recusou a assinatura de comentários." }, { status: 502 });
    }
  }
  const { data, error } = await db.from("instagram_regras_automacao").insert({
    empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID, integracao_instagram_id: idIntegracao,
    nome, evento, condicao, termo: condicao === "qualquer" ? "" : termo,
    resposta: evento === "comment" ? resposta : (fluxoId ? "" : resposta),
    fluxo_id: fluxoId || null,
    instagram_media_id: evento === "comment" ? (mediaId || null) : null,
    ativo: false, criado_por: auth.usuario!.id,
  }).select("id").single();
  if (error) {
    console.error("[INSTAGRAM AUTOMACOES] Erro ao cadastrar regra", {
      codigo: error.code, evento, possuiFluxo: Boolean(fluxoId),
    });
    const mensagem = error.code === "23514"
      ? "O banco de dados rejeitou a combinação da mensagem inicial e do fluxo. Verifique a configuração da automação."
      : error.code === "23503"
        ? "O fluxo selecionado não está mais disponível. Atualize a lista e selecione outro."
        : "Não foi possível cadastrar a regra do Instagram. Tente novamente.";
    return NextResponse.json({ error: mensagem }, { status: 500 });
  }
  return NextResponse.json({ ok: true, id: data.id }, { status: 201 });
}


/**
 * Edição nativa da automação de comentários, inclusive regras já ativadas.
 * Preserva ID, eventos processados, escopo da integração e estado ativo.
 * O usuário pode vincular um fluxo à regra de mensagem inicial já criada.
 */
export async function PUT(request: NextRequest) {
  const auth = await autorizar(true);
  if ("error" in auth) return auth.error;
  const body = await request.json().catch(() => ({}));
  const id = typeof body.id === "string" ? body.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: "Regra inválida." }, { status: 400 });
  }
  const db = getSupabaseAdmin();
  const { data: anterior, error: erroAnterior } = await db.from("instagram_regras_automacao")
    .select("id,evento,integracao_instagram_id,ativo")
    .eq("id", id).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("evento", "comment").maybeSingle();
  if (erroAnterior || !anterior) {
    return NextResponse.json({ error: "Automação de comentário não encontrada." }, { status: 404 });
  }
  const nome = String(body.nome || "").trim();
  const condicao = String(body.condicao || "contem");
  const termo = String(body.termo || "").trim();
  const resposta = String(body.resposta || "").trim();
  const mediaId = typeof body.instagram_media_id === "string" ? body.instagram_media_id.trim() : "";
  const fluxoId = typeof body.fluxo_id === "string" ? body.fluxo_id.trim() : "";
  if (nome.length < 3 || nome.length > 100 || !CONDICOES.has(condicao) ||
    resposta.length < 1 || resposta.length > 1000 ||
    Buffer.byteLength(resposta, "utf8") > 1000 ||
    termo.length > 180 || (condicao !== "qualquer" && !termo) ||
    (mediaId !== "" && !/^\d{8,30}$/.test(mediaId)) ||
    (fluxoId && !/^[0-9a-f-]{36}$/i.test(fluxoId))) {
    return NextResponse.json({
      error: "Confira o nome, a publicação, a condição e a mensagem inicial (até 1000 caracteres).",
    }, { status: 400 });
  }
  const integracao = await buscarIntegracaoInstagram(anterior.integracao_instagram_id);
  if (!integracao || integracao.status !== "ativa") {
    return NextResponse.json({ error: "Integração Instagram indisponível." }, { status: 400 });
  }
  try {
    if (fluxoId) await validarFluxoDaRegra(fluxoId, "comment", anterior.integracao_instagram_id);
    if (mediaId) {
      const publicacoes = await listarPublicacoesInstagram(integracao);
      if (!publicacoes.some(item => item.id === mediaId)) {
        throw new Error("Esta publicação não está mais disponível na conta Instagram.");
      }
    }
    if (anterior.ativo) await garantirWebhookComentarios(integracao);
  } catch (err) {
    return NextResponse.json({
      error: err instanceof Error ? err.message : "Não foi possível validar o fluxo.",
    }, { status: 400 });
  }

  const { data, error } = await db.from("instagram_regras_automacao")
    .update({
      nome, condicao, termo: condicao === "qualquer" ? "" : termo,
      resposta, fluxo_id: fluxoId || null,
      instagram_media_id: mediaId || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("evento", "comment").select("id").maybeSingle();
  if (error || !data) {
    console.error("[INSTAGRAM AUTOMACOES] Erro ao atualizar comentário", {
      codigo: error?.code || "not_found", possuiFluxo: Boolean(fluxoId),
    });
    return NextResponse.json({
      error: error?.code === "23514"
        ? "O banco de dados rejeitou a combinação de mensagem inicial e fluxo."
        : "Não foi possível atualizar esta automação. Tente novamente.",
    }, { status: 500 });
  }
  return NextResponse.json({ ok: true, id: data.id });
}

export async function PATCH(request: NextRequest) {
  const auth = await autorizar(true);
  if ("error" in auth) return auth.error;
  const body = await request.json().catch(() => ({}));
  if (typeof body.id !== "string" || typeof body.ativo !== "boolean") {
    return NextResponse.json({ error: "Informe a regra e o estado desejado." }, { status: 400 });
  }
  if (body.ativo) {
    const { data: regra, error: erroRegra } = await getSupabaseAdmin()
      .from("instagram_regras_automacao")
      .select("fluxo_id,evento,integracao_instagram_id").eq("id", body.id)
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID).maybeSingle();
    if (erroRegra || !regra) {
      return NextResponse.json({ error: "Regra não encontrada." }, { status: 404 });
    }
    try {
      if (regra.fluxo_id) await validarFluxoDaRegra(
        regra.fluxo_id, regra.evento, regra.integracao_instagram_id);
      if (regra.evento === "comment") {
        const integracao = await buscarIntegracaoInstagram(regra.integracao_instagram_id);
        if (!integracao || integracao.status !== "ativa") throw new Error("Integração Instagram indisponível.");
        await garantirWebhookComentarios(integracao);
      }
    } catch (err) {
      return NextResponse.json({
        error: err instanceof Error ? err.message : "A Meta não autorizou a automação.",
      }, { status: 400 });
    }
  }
  const { data, error } = await getSupabaseAdmin().from("instagram_regras_automacao")
    .update({ ativo: body.ativo, updated_at: new Date().toISOString() })
    .eq("id", body.id).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .select("id").maybeSingle();
  if (error || !data) return NextResponse.json({ error: "Não foi possível alterar a regra." }, { status: 404 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest) {
  const auth = await autorizar(true);
  if ("error" in auth) return auth.error;
  const id = request.nextUrl.searchParams.get("id") || "";
  if (!/^[a-f0-9-]{36}$/i.test(id)) return NextResponse.json({ error: "ID inválido." }, { status: 400 });
  const { error } = await getSupabaseAdmin().from("instagram_regras_automacao")
    .delete().eq("id", id).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID);
  if (error) return NextResponse.json({ error: "Falha ao excluir." }, { status: 500 });
  return NextResponse.json({ ok: true });
}
