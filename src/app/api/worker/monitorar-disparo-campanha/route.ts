import { NextResponse } from "next/server";
import { Receiver } from "@upstash/qstash";
import { MODO_CONTINGENCIA_SUPABASE_ATIVO, respostaContingenciaSupabase } from "@/lib/operacional/contingencia-supabase";
import { monitorarCampanhaDisparoQstash } from "@/lib/whatsapp/disparo-fila";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const receiver = new Receiver({
  currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY!,
  nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY!,
});

export async function POST(request: Request) {
  try {
    const bodyText = await request.text();
    const isValid = await receiver.verify({
      signature: request.headers.get("upstash-signature") || "",
      body: bodyText,
    }).catch(() => false);
    if (!isValid) return NextResponse.json({ ok: false, error: "Assinatura inválida" }, { status: 401 });

    if (MODO_CONTINGENCIA_SUPABASE_ATIVO) {
      return respostaContingenciaSupabase("monitorar-disparo-campanha");
    }

    const body = JSON.parse(bodyText) as { campanhaId?: string; devido?: string };
    if (typeof body.campanhaId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.campanhaId) ||
        typeof body.devido !== "string" || !Number.isFinite(Date.parse(body.devido))) {
      return NextResponse.json({ ok: false, error: "Dados do monitoramento inválidos" }, { status: 400 });
    }

    const resultado = await monitorarCampanhaDisparoQstash(body.campanhaId, body.devido);
    return NextResponse.json(resultado);
  } catch (erro) {
    console.error("[WHATSAPP DISPARO WATCHDOG] Erro no worker:", erro);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
