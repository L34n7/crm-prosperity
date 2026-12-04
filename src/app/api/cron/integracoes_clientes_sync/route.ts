import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { validarChamadaCron } from "@/lib/cron/auth";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { MODO_CONTINGENCIA_SUPABASE_ATIVO, respostaContingenciaSupabase } from "@/lib/operacional/contingencia-supabase";
import { carregarConexaoClientes, importarClientes, listarPaginaClientes } from "@/lib/integracoes/clientes-externos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = getSupabaseAdmin();

type Rotina = {
  id: string; empresa_id: string; integracao_id: string; frequencia: string;
  horario_local: string; dia_semana: number | null;
  ultimo_agendamento_local: string | null;
};
type Execucao = {
  id: string; empresa_id: string; integracao_id: string; rotina_id: string | null;
  offset_atual: number; pagina_tamanho: number;
  total_previsto: number | null; total_recebidos: number; total_criados: number;
  total_atualizados: number; total_ignorados: number; cursor_assinatura: string | null;
};

function dataLocal(timezone: string, agora: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
  }).formatToParts(agora);
  const valor = (tipo: string) => parts.find((parte) => parte.type === tipo)?.value || "";
  const dia = valor("year") + "-" + valor("month") + "-" + valor("day");
  const hora = valor("hour") + ":" + valor("minute");
  const diaSemana = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(valor("weekday"));
  return { dia, hora, diaSemana };
}

async function enfileirarRotinas(agora: Date) {
  const { data, error } = await supabase.from("integracao_clientes_rotinas")
    .select("id,empresa_id,integracao_id,frequencia,horario_local,dia_semana,ultimo_agendamento_local")
    .eq("ativo", true).limit(500);
  if (error) throw error;
  const rotinas = (data || []) as Rotina[];
  if (!rotinas.length) return 0;
  const empresasIds = [...new Set(rotinas.map((x) => x.empresa_id))];
  const { data: empresas, error: errEmpresas } = await supabase.from("empresas")
    .select("id,timezone").in("id", empresasIds);
  if (errEmpresas) throw errEmpresas;
  const timezones = new Map((empresas || []).map((e) => [e.id, e.timezone || "America/Sao_Paulo"]));
  let agendadas = 0;
  for (const rotina of rotinas) {
    let local;
    try { local = dataLocal(timezones.get(rotina.empresa_id) || "America/Sao_Paulo", agora); }
    catch { continue; }
    if (local.hora < String(rotina.horario_local || "07:00").slice(0, 5) ||
      rotina.ultimo_agendamento_local === local.dia ||
      (rotina.frequencia === "semanal" && rotina.dia_semana !== local.diaSemana)) {
      continue;
    }
    // Evita duplicar a mesma rotina se duas instâncias do cron competirem.
    let claim = supabase.from("integracao_clientes_rotinas")
      .update({ ultimo_agendamento_local: local.dia, atualizado_em: agora.toISOString() })
      .eq("id", rotina.id).eq("empresa_id", rotina.empresa_id).eq("ativo", true);
    claim = rotina.ultimo_agendamento_local
      ? claim.eq("ultimo_agendamento_local", rotina.ultimo_agendamento_local)
      : claim.is("ultimo_agendamento_local", null);
    const { data: travada, error: erroClaim } = await claim.select("id").maybeSingle();
    if (erroClaim || !travada) continue;
    const { error: erroFila } = await supabase.from("integracao_clientes_execucoes")
      .insert({
        empresa_id: rotina.empresa_id, integracao_id: rotina.integracao_id,
        rotina_id: rotina.id, origem: "rotina", status: "pendente",
      });
    if (!erroFila) agendadas += 1;
    // Se uma execução ainda está ativa, não cria uma segunda.
  }
  return agendadas;
}

async function processarExecucao(job: Execucao) {
  const conexao = await carregarConexaoClientes(job.empresa_id, job.integracao_id);
  if (!conexao.clientes_listagem_validada_em ||
      conexao.clientes_mapeamento_json?.paginacao_confirmada !== true) {
    throw new Error("Listagem da integração não foi validada para sincronização completa.");
  }
  let offset = job.offset_atual;
  let criados = job.total_criados, atualizados = job.total_atualizados;
  let ignorados = job.total_ignorados, recebidos = job.total_recebidos;
  let total = job.total_previsto;
  let assinatura = job.cursor_assinatura;
  let finalizada = false;

  // Lotes pequenos evitam timeout de funções e mantêm progresso persistente.
  for (let p = 0; p < 3; p += 1) {
    const pagina = await listarPaginaClientes(conexao, { offset, limite: job.pagina_tamanho });
    if (pagina.total !== null) total = pagina.total;
    const assinaturaAtual = createHash("sha256")
      .update(pagina.clientes.map((c) => c.id).join("|")).digest("hex");
    if (pagina.recebidos && assinatura && assinatura === assinaturaAtual) {
      throw new Error("A API repetiu a mesma página; sincronização interrompida para evitar duplicações.");
    }
    assinatura = assinaturaAtual;
    if (pagina.clientes.length) {
      const resultado = await importarClientes(job.empresa_id, job.integracao_id, pagina.clientes);
      criados += resultado.criados;
      atualizados += resultado.atualizados;
      ignorados += resultado.ignorados;
    }
    ignorados += Math.max(0, pagina.recebidos - pagina.clientes.length);
    recebidos += pagina.recebidos;
    offset += pagina.recebidos;
    finalizada = pagina.recebidos < job.pagina_tamanho || (total !== null && offset >= total);
    const { error } = await supabase.from("integracao_clientes_execucoes")
      .update({
        offset_atual: offset, total_previsto: total,
        total_recebidos: recebidos, total_criados: criados,
        total_atualizados: atualizados, total_ignorados: ignorados,
        cursor_assinatura: assinatura,
        status: finalizada ? "concluida" : "executando",
        bloqueado_ate: finalizada ? null : new Date(Date.now() + 120_000).toISOString(),
        atualizado_em: new Date().toISOString(),
        ...(finalizada ? { encerrado_em: new Date().toISOString() } : {}),
      }).eq("id", job.id).eq("empresa_id", job.empresa_id);
    if (error) throw new Error("Não foi possível persistir o progresso da sincronização.");
    if (finalizada) break;
  }
  if (!finalizada) {
    await supabase.from("integracao_clientes_execucoes")
      .update({ bloqueado_ate: null }).eq("id", job.id).eq("empresa_id", job.empresa_id);
  }
  if (finalizada && job.rotina_id) {
    await supabase.from("integracao_clientes_rotinas")
      .update({ ultima_execucao_em: new Date().toISOString() })
      .eq("id", job.rotina_id).eq("empresa_id", job.empresa_id);
  }
  return { finalizada, recebidos, criados, atualizados, ignorados };
}

export async function GET(request: Request) {
  const auth = validarChamadaCron(request);
  if (!auth.ok) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if (MODO_CONTINGENCIA_SUPABASE_ATIVO) return respostaContingenciaSupabase("integracoes_clientes_sync");
  const agora = new Date();
  let agendadas = 0, executadas = 0, concluidas = 0, erros = 0;
  try {
    agendadas = await enfileirarRotinas(agora);
    const { data: jobs, error } = await supabase.from("integracao_clientes_execucoes")
      .select("id,empresa_id,integracao_id,rotina_id,offset_atual,pagina_tamanho,total_previsto,total_recebidos,total_criados,total_atualizados,total_ignorados,cursor_assinatura")
      .in("status", ["pendente", "executando"])
      .or("bloqueado_ate.is.null,bloqueado_ate.lt." + agora.toISOString())
      .order("iniciado_em", { ascending: true }).limit(4);
    if (error) throw error;
    for (const job of (jobs || []) as Execucao[]) {
      const lock = await supabase.from("integracao_clientes_execucoes")
        .update({ status: "executando", bloqueado_ate: new Date(Date.now() + 180_000).toISOString() })
        .eq("id", job.id).eq("offset_atual", job.offset_atual)
        .or("bloqueado_ate.is.null,bloqueado_ate.lt." + agora.toISOString())
        .select("id").maybeSingle();
      if (lock.error || !lock.data) continue;
      try {
        const res = await processarExecucao(job);
        executadas += 1;
        if (res.finalizada) concluidas += 1;
      } catch (err) {
        erros += 1;
        const mensagem = err instanceof Error ? err.message : "Falha ao sincronizar.";
        await supabase.from("integracao_clientes_execucoes")
          .update({
            status: "erro", bloqueado_ate: null, encerrado_em: new Date().toISOString(),
            erro: mensagem.slice(0, 280),
          }).eq("id", job.id);
      }
    }
    return NextResponse.json({ ok: true, agendadas, executadas, concluidas, erros });
  } catch (error) {
    return NextResponse.json({
      ok: false, error: error instanceof Error ? error.message : "Falha no agendador.",
      agendadas, executadas, concluidas, erros,
    }, { status: 500 });
  }
}
