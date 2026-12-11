import { NextResponse } from "next/server";
import { respostaManutencaoAdiada, verificarManutencaoDuranteDisparos } from "@/lib/whatsapp/manutencao-load-aware";
import { validarChamadaCron } from "@/lib/cron/auth";
import { encerrarConversasInativasAgenteIa } from "@/lib/agentes-ia/encerramento-inatividade-runtime";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function GET(request: Request) {
  const auth = validarChamadaCron(request, { exigirVercelCron: true });
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const estado = await verificarManutencaoDuranteDisparos();
    if (!estado.permitido) return NextResponse.json(respostaManutencaoAdiada(estado));

    const resultado = await encerrarConversasInativasAgenteIa(250);
    return NextResponse.json({ ok: true, ...resultado });
  } catch (error) {
    console.error("[CRON AGENTE IA INATIVIDADE] Erro:", error);
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Erro ao processar inatividade dos agentes.",
      },
      { status: 500 },
    );
  }
}
