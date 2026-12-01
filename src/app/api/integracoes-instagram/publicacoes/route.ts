import { NextRequest, NextResponse } from "next/server";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { isAdministrador } from "@/lib/auth/authorization";
import { buscarIntegracaoInstagram, podeAcessarInstagram } from "@/lib/instagram/config";
import { listarPublicacoesInstagram } from "@/lib/instagram/publicacoes";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await getUsuarioContexto();
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  if (!podeAcessarInstagram(auth.usuario.empresa_id) || !isAdministrador(auth.usuario)) {
    return NextResponse.json({ ok: false, error: "Sem permissão." }, { status: 403 });
  }
  const integracaoId = request.nextUrl.searchParams.get("integracao_id") || "";
  if (!/^[a-f0-9-]{36}$/i.test(integracaoId)) {
    return NextResponse.json({ ok: false, error: "Selecione uma conta Instagram." }, { status: 400 });
  }
  const integracao = await buscarIntegracaoInstagram(integracaoId, auth.usuario.empresa_id!);
  if (!integracao || integracao.status !== "ativa") {
    return NextResponse.json({ ok: false, error: "Conta Instagram indisponível." }, { status: 404 });
  }
  try {
    const publicacoes = await listarPublicacoesInstagram(integracao);
    return NextResponse.json({ ok: true, publicacoes }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      error: err instanceof Error ? err.message : "Não foi possível consultar publicações.",
    }, { status: 502 });
  }
}
