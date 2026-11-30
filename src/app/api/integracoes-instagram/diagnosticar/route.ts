import { NextResponse } from "next/server";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { isAdministrador } from "@/lib/auth/authorization";
import { podeAcessarInstagram } from "@/lib/instagram/config";
import { verificarAssinaturaInstagram } from "@/lib/instagram/webhook-health";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await getUsuarioContexto();
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  if (!podeAcessarInstagram(auth.usuario.empresa_id) || !isAdministrador(auth.usuario)) {
    return NextResponse.json({ ok: false, error: "Sem permissão para verificar o Instagram." }, { status: 403 });
  }
  const body = await request.json().catch(() => ({}));
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id)) {
    return NextResponse.json({ ok: false, error: "Conta Instagram inválida." }, { status: 400 });
  }
  const diagnostico = await verificarAssinaturaInstagram(id, { reparar: body.reparar === true });
  return NextResponse.json({ ok: true, diagnostico }, { headers: { "Cache-Control": "no-store" } });
}
