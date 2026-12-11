import { NextResponse } from "next/server";
import { respostaManutencaoAdiada, verificarManutencaoDuranteDisparos } from "@/lib/whatsapp/manutencao-load-aware";
import { validarChamadaCron } from "@/lib/cron/auth";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  encerrarBotPorClassificacao,
  processarClassificacaoPendente,
} from "@/lib/leads/processar-classificacao";
import {
  MODO_CONTINGENCIA_SUPABASE_ATIVO,
  respostaContingenciaSupabase,
} from "@/lib/operacional/contingencia-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const db = getSupabaseAdmin();

type Pendencia = {
  id: string; empresa_id: string; conversa_id: string; mensagem_id: string; criado_em: string;
};

// Agrupa mensagens próximas do mesmo atendimento, com limites para evitar contextos extensos.
const INTERVALO_ENTRE_MENSAGENS_MS = 75_000;
const JANELA_MAXIMA_MS = 120_000;
const MAX_MENSAGENS_POR_BLOCO = 12;
const ESPERA_MINIMA_ULTIMA_MENSAGEM_MS = 30_000;

function agruparPendencias(pendencias: Pendencia[]) {
  const lotes: Pendencia[][] = [];
  const gruposAtivos = new Map<string, { lote: Pendencia[]; inicio: number; ultimo: number }>();
  const ordenadas = [...pendencias].sort((a, b) =>
    Date.parse(a.criado_em) - Date.parse(b.criado_em));
  for (const item of ordenadas) {
    const chave = `${item.empresa_id}:${item.conversa_id}`;
    const instante = Date.parse(item.criado_em);
    const grupo = gruposAtivos.get(chave);
    if (grupo && Number.isFinite(instante) &&
        instante - grupo.ultimo <= INTERVALO_ENTRE_MENSAGENS_MS &&
        instante - grupo.inicio <= JANELA_MAXIMA_MS &&
        grupo.lote.length < MAX_MENSAGENS_POR_BLOCO) {
      grupo.lote.push(item);
      grupo.ultimo = instante;
    } else {
      const lote = [item];
      lotes.push(lote);
      gruposAtivos.set(chave, { lote, inicio: instante, ultimo: instante });
    }
  }
  return lotes;
}


export async function GET(request: Request) {
  if (!validarChamadaCron(request).ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (MODO_CONTINGENCIA_SUPABASE_ATIVO) {
    return respostaContingenciaSupabase("classificacao_leads");
  }

  try {
    const estado = await verificarManutencaoDuranteDisparos();
    if (!estado.permitido) return NextResponse.json(respostaManutencaoAdiada(estado));

    const { data, error } = await db.rpc("crmar_lead_reivindicar_pendencias", { p_limite: 30 });
    if (error) throw error;
    const pendencias = (data || []) as Pendencia[];
    const grupos = agruparPendencias(pendencias);
    let processados = 0;
    let falhas = 0;
    let adiados = 0;
    let gruposProcessados = 0;
    for (const grupo of grupos) {
      const ultima = grupo[grupo.length - 1];
      const idadeMs = Date.now() - Date.parse(ultima.criado_em);
      if (Number.isFinite(idadeMs) && idadeMs < ESPERA_MINIMA_ULTIMA_MENSAGEM_MS) {
        // Recoloca mensagens muito recentes na fila para aguardar outros fragmentos.
        const { error: erroRetorno } = await db.from("lead_classificacao_pendencias")
          .update({ status: "pendente", bloqueado_em: null })
          .in("id", grupo.map((item) => item.id)).eq("status", "processando");
        if (erroRetorno) throw erroRetorno;
        adiados += grupo.length;
        continue;
      }
      const resultado = await processarClassificacaoPendente(ultima, grupo.slice(0, -1));
      gruposProcessados += 1;
      if (resultado.ok) processados += grupo.length;
      else falhas += grupo.length;
    }

    // A expiração não usa IA e preserva os atendimentos humanos.
    const { data: inativos, error: erroInativos } = await db.rpc(
      "crmar_lead_classificar_inativos", { p_limite: 100 }
    );
    if (erroInativos) throw erroInativos;
    let encerradosBot = 0;
    for (const item of inativos || []) {
      const encerrado = await encerrarBotPorClassificacao({
        empresaId: item.empresa_id,
        conversaId: item.conversa_id,
        contatoId: item.contato_id,
        despedir: false,
      });
      if (encerrado) encerradosBot += 1;
    }

    return NextResponse.json({
      ok: true, processados, falhas, adiados, grupos_processados: gruposProcessados,
      classificados_inatividade: (inativos || []).length,
      bots_encerrados: encerradosBot,
    });
  } catch (error) {
    console.error("[CRON CLASSIFICACAO LEADS]", error);
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Falha no processamento" },
      { status: 500 }
    );
  }
}
