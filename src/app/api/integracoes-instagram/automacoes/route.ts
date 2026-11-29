import { NextRequest, NextResponse } from "next/server";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { isAdministrador } from "@/lib/auth/authorization";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { carregarFluxoInstagram } from "@/lib/instagram/fluxos";
import {
  EMPRESA_PILOTO_INSTAGRAM_ID, buscarIntegracaoInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION,
} from "@/lib/instagram/config";

const EVENTOS = new Set(["direct","story_reply","comment"]);
const CONDICOES = new Set(["contem","exata","qualquer"]);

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
    .select("id,nome,integracao_instagram_id,evento,condicao,termo,resposta,fluxo_id,ativo,created_at")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .order("created_at", { ascending: false }).limit(100);
  if (error) return NextResponse.json({ error: "Não foi possível carregar as automações." }, { status: 500 });
  const { data: fluxos, error: erroFluxos } = await db.from("automacao_fluxos")
    .select("id,nome,status,canal")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("canal", "instagram")
    .neq("status", "arquivado")
    .order("updated_at", { ascending: false }).limit(100);
  if (erroFluxos) return NextResponse.json({ error: "Não foi possível carregar os fluxos do Instagram." }, { status: 500 });
  return NextResponse.json({ ok: true, regras: data || [], fluxos: fluxos || [] });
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
  if (!EVENTOS.has(evento) || !CONDICOES.has(condicao) || nome.length < 3 || nome.length > 100 ||
    (!fluxoId && resposta.length < 1) || resposta.length > 1000 || termo.length > 180 ||
    (fluxoId && (evento === "comment" || !/^[0-9a-f-]{36}$/i.test(fluxoId))) ||
    (condicao !== "qualquer" && !termo)) {
    return NextResponse.json({ error: "Preencha o nome, gatilho e resposta (até 1000 caracteres)." }, { status: 400 });
  }
  const integracao = await buscarIntegracaoInstagram(idIntegracao);
  if (!integracao || integracao.status !== "ativa") {
    return NextResponse.json({ error: "Integração Instagram indisponível." }, { status: 400 });
  }
  if (fluxoId) {
    try {
      await carregarFluxoInstagram(fluxoId);
    } catch (err) {
      return NextResponse.json({
        error: err instanceof Error ? err.message : "Fluxo Instagram inválido.",
      }, { status: 400 });
    }
  }
  const db = getSupabaseAdmin();
  const { count } = await db.from("instagram_regras_automacao")
    .select("id", { count: "exact", head: true }).eq("integracao_instagram_id", idIntegracao);
  if ((count || 0) >= 100) {
    return NextResponse.json({ error: "Limite de 100 regras por conta alcançado." }, { status: 400 });
  }

  // A assinatura do app no painel da Meta não substitui a assinatura por conta.
  if (evento === "comment") {
    const token = await tokenInstagramAtivo(integracao);
    const res = await fetch(
      INSTAGRAM_GRAPH_URL + "/" + INSTAGRAM_GRAPH_VERSION + "/" +
      encodeURIComponent(integracao.instagram_user_id) + "/subscribed_apps",
      { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ subscribed_fields: "messages,comments" }), cache: "no-store" }
    );
    if (!res.ok) {
      const result = await res.json().catch(() => ({})) as { error?: { message?: string } };
      return NextResponse.json({ error: "A Meta recusou a assinatura de comentários: " + (result.error?.message || res.status) }, { status: 502 });
    }
  }
  const { data, error } = await db.from("instagram_regras_automacao").insert({
    empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID, integracao_instagram_id: idIntegracao,
    nome, evento, condicao, termo: condicao === "qualquer" ? "" : termo,
    resposta: fluxoId ? "" : resposta, fluxo_id: fluxoId || null,
    ativo: false, criado_por: auth.usuario!.id,
  }).select("id").single();
  if (error) return NextResponse.json({ error: "Falha ao cadastrar regra Instagram." }, { status: 500 });
  return NextResponse.json({ ok: true, id: data.id }, { status: 201 });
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
      .select("fluxo_id").eq("id", body.id)
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID).maybeSingle();
    if (erroRegra || !regra) {
      return NextResponse.json({ error: "Regra não encontrada." }, { status: 404 });
    }
    if (regra.fluxo_id) {
      try {
        await carregarFluxoInstagram(regra.fluxo_id);
      } catch (err) {
        return NextResponse.json({
          error: err instanceof Error ? err.message : "Fluxo Instagram inválido.",
        }, { status: 400 });
      }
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
