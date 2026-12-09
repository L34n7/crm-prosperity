import { NextResponse } from "next/server";
import { Receiver } from "@upstash/qstash";
import { processarProtocolosDisparo } from "@/lib/whatsapp/disparo-protocolos-outbox";
import { MODO_CONTINGENCIA_SUPABASE_ATIVO, respostaContingenciaSupabase } from "@/lib/operacional/contingencia-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const receiver = new Receiver({
      currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY!,
      nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY!,
    });
    if (!await receiver.verify({ signature: request.headers.get("upstash-signature") || "", body: await request.text() })) {
      return NextResponse.json({ ok: false }, { status: 401 });
    }
    if (MODO_CONTINGENCIA_SUPABASE_ATIVO) return respostaContingenciaSupabase("disparo-protocolos");
    return NextResponse.json({ ok: true, processados: await processarProtocolosDisparo() });
  } catch (error) {
    console.error("[DISPARO PROTOCOLOS]", error);
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
