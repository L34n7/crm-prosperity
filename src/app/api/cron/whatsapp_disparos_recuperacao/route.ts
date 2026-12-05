import { NextResponse } from "next/server";
import { validarChamadaCron } from "@/lib/cron/auth";
import { MODO_CONTINGENCIA_SUPABASE_ATIVO, respostaContingenciaSupabase } from "@/lib/operacional/contingencia-supabase";
import { recuperarEncadeamentosDisparoQstash } from "@/lib/whatsapp/disparo-fila";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!validarChamadaCron(request, { exigirVercelCron: true }).ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (MODO_CONTINGENCIA_SUPABASE_ATIVO) {
    return respostaContingenciaSupabase("whatsapp_disparos_recuperacao");
  }
  try {
    const resultado = await recuperarEncadeamentosDisparoQstash();
    return NextResponse.json(resultado, { status: resultado.ok ? 200 : 500 });
  } catch (erro) {
    console.error("[CRON WHATSAPP DISPAROS RECUPERACAO]", erro);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
