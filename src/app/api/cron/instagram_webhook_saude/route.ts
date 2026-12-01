import { NextResponse } from "next/server";
import { validarChamadaCron } from "@/lib/cron/auth";
import {
  MODO_CONTINGENCIA_SUPABASE_ATIVO,
  respostaContingenciaSupabase,
} from "@/lib/operacional/contingencia-supabase";
import { revisarAssinaturasInstagramPiloto } from "@/lib/instagram/webhook-health";
import { sincronizarPerfisPendentesInstagram } from "@/lib/instagram/perfil-contato";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = validarChamadaCron(request, { exigirVercelCron: true });
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (MODO_CONTINGENCIA_SUPABASE_ATIVO) {
    return respostaContingenciaSupabase("instagram_webhook_saude");
  }
  try {
    const resultado = await revisarAssinaturasInstagramPiloto();
    const perfisConsultados = await sincronizarPerfisPendentesInstagram().catch((error) => {
      console.warn("[CRON INSTAGRAM PERFIL] Falha isolada", {
        causa: error instanceof Error ? error.name : "inesperada",
      });
      return 0;
    });
    return NextResponse.json({ ok: true, ...resultado, perfis_consultados: perfisConsultados }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("[CRON INSTAGRAM WEBHOOK] Erro na revisão de assinatura", {
      causa: error instanceof Error ? error.name : "desconhecida",
    });
    return NextResponse.json({ ok: false, error: "Falha na verificação de assinatura." }, { status: 500 });
  }
}
