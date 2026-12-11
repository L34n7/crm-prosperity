import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { respostaManutencaoAdiada, verificarManutencaoDuranteDisparos } from "@/lib/whatsapp/manutencao-load-aware";
import { validarChamadaCron } from "@/lib/cron/auth";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { MODO_CONTINGENCIA_SUPABASE_ATIVO, respostaContingenciaSupabase } from "@/lib/operacional/contingencia-supabase";
import { carregarConexaoClientes, importarClientes, listarPaginaClientes } from "@/lib/integracoes/clientes-externos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = getSupabaseAdmin();

type Gatilho = {
  id: string;
  empresa_id: string;
  automacao_id: string;
  configuracao_json: Record<string, unknown> | null;
};
type Execucao = {
  id: string; empresa_id: string; integracao_id: string;
  automacao_id: string | null; automacao_execucao_id: string | null;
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
function minutos(hora: string) {
  const [h, m] = hora.split(":").map(Number);
  return h * 60 + m;
}

async function enfileirarRotinas(agora: Date) {
  const { data, error } = await supabase.from("rotina_automacao_gatilhos")
    .select("id,empresa_id,automacao_id,configuracao_json")
    .eq("evento", "integracao.agendamento").eq("tipo", "agendamento")
    .eq("ativo", true).limit(1000);
  if (error) throw error;
  const gatilhos = (data || []) as Gatilho[];
  if (!gatilhos.length) return 0;
  const automacaoIds = [...new Set(gatilhos.map((r) => r.automacao_id))];
  const empresaIds = [...new Set(gatilhos.map((r) => r.empresa_id))];
  const [automacoes, acoes, empresas] = await Promise.all([
    supabase.from("rotina_automacoes")
      .select("id,empresa_id,status,updated_at").in("id", automacaoIds).eq("status", "ativa"),
    supabase.from("rotina_automacao_acoes")
      .select("automacao_id,tipo_acao,configuracao_json,ativo")
      .in("automacao_id", automacaoIds).eq("ativo", true),
    supabase.from("empresas").select("id,timezone").in("id", empresaIds),
  ]);
  if (automacoes.error || acoes.error || empresas.error) {
    throw new Error("Não foi possível carregar os agendamentos de clientes.");
  }
  const automacoesAtivas = new Map((automacoes.data || []).map((a) => [a.id, a]));
  const acoesPorAutomacao = new Map<string, Array<{
    tipo_acao: string; configuracao_json: Record<string, unknown>;
  }>>();
  for (const acao of acoes.data || []) {
    const atual = acoesPorAutomacao.get(acao.automacao_id) || [];
    atual.push({ tipo_acao: acao.tipo_acao, configuracao_json: acao.configuracao_json || {} });
    acoesPorAutomacao.set(acao.automacao_id, atual);
  }
  const timezones = new Map((empresas.data || []).map((e) => [e.id, e.timezone || "America/Sao_Paulo"]));
  let agendadas = 0;
  for (const gatilho of gatilhos) {
    const automacao = automacoesAtivas.get(gatilho.automacao_id);
    const acoesAutomacao = acoesPorAutomacao.get(gatilho.automacao_id) || [];
    if (!automacao || acoesAutomacao.length !== 1 ||
        acoesAutomacao[0].tipo_acao !== "integracao.sincronizar_clientes") continue;

    const config = gatilho.configuracao_json || {};
    const horario = String(config.horario_local || "07:00");
    const frequencia = String(config.frequencia || "diaria");
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(horario)) continue;
    const fuso = timezones.get(gatilho.empresa_id) || "America/Sao_Paulo";
    let local;
    try { local = dataLocal(fuso, agora); } catch { continue; }
    const atraso = minutos(local.hora) - minutos(horario);
    // Evita executar retroativamente rotinas criadas depois do horário.
    if (atraso < 0 || atraso >= 15 ||
        (frequencia === "semanal" && local.diaSemana !== Number(config.dia_semana ?? 1))) continue;
    if (automacao.updated_at) {
      try {
        const ativacao = dataLocal(fuso, new Date(automacao.updated_at));
        if (ativacao.dia === local.dia && minutos(ativacao.hora) > minutos(horario)) continue;
      } catch { continue; }
    }

    const integracaoId = String(acoesAutomacao[0].configuracao_json.integracao_id || "").trim();
    if (!integracaoId) continue;
    let conexao;
    try { conexao = await carregarConexaoClientes(gatilho.empresa_id, integracaoId); }
    catch { continue; }
    if (!conexao.clientes_listagem_validada_em ||
      conexao.clientes_mapeamento_json?.paginacao_confirmada !== true) continue;

    // Índice único automacao_id+dia_programado impede a duplicação por cron.
    const { data: pendente, error: erroFila } = await supabase
      .from("integracao_clientes_execucoes")
      .insert({
        empresa_id: gatilho.empresa_id,
        integracao_id: integracaoId,
        automacao_id: gatilho.automacao_id,
        dia_programado: local.dia,
        origem: "rotina",
        status: "pendente",
      }).select("id").single();
    if (erroFila || !pendente) continue;
    const { data: execucao, error: erroExecucao } = await supabase
      .from("rotina_automacao_execucoes").insert({
        empresa_id: gatilho.empresa_id,
        automacao_id: gatilho.automacao_id,
        gatilho_id: gatilho.id,
        status: "iniciada",
        evento_chave: "sincronizar_clientes:" + integracaoId + ":" + local.dia,
        contexto_json: { integracao_id: integracaoId, acao: "integracao.sincronizar_clientes" },
      }).select("id").single();
    if (erroExecucao || !execucao) {
      await supabase.from("integracao_clientes_execucoes")
        .delete().eq("id", pendente.id).eq("status", "pendente");
      continue;
    }
    await supabase.from("integracao_clientes_execucoes")
      .update({ automacao_execucao_id: execucao.id })
      .eq("id", pendente.id);
    agendadas += 1;
  }
  return agendadas;
}

async function atualizarExecucaoAutomacao(
  job: Execucao,
  status: "concluida" | "erro",
  resultado?: Record<string, unknown>,
  erro?: string,
) {
  if (!job.automacao_execucao_id) return;
  const { error } = await supabase.from("rotina_automacao_execucoes")
    .update({
      status,
      resultado_json: resultado || {},
      erro: erro || null,
      finalizada_em: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", job.automacao_execucao_id)
    .eq("empresa_id", job.empresa_id);
  if (error) throw error;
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
    if (job.automacao_id) {
      const { data: automacao } = await supabase.from("rotina_automacoes")
        .select("status").eq("id", job.automacao_id)
        .eq("empresa_id", job.empresa_id).maybeSingle();
      if (automacao?.status !== "ativa") {
        throw new Error("A automação foi pausada ou arquivada durante a sincronização.");
      }
    }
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
      const processadosComSucesso = resultado.criados + resultado.atualizados;
      const taxaIgnorados = pagina.clientes.length
        ? resultado.ignorados / pagina.clientes.length
        : 0;
      if (pagina.clientes.length >= 10 && taxaIgnorados >= 0.5 && processadosComSucesso < pagina.clientes.length / 2) {
        throw new Error(
          `A importação ignorou ${resultado.ignorados} de ${pagina.clientes.length} clientes nesta página. O cursor não avançou para evitar perda silenciosa de dados.`
        );
      }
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
  if (finalizada) {
    await atualizarExecucaoAutomacao(job, "concluida", {
      total_previsto: total, recebidos, criados, atualizados, ignorados,
    });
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
    const estado = await verificarManutencaoDuranteDisparos();
    if (!estado.permitido) return NextResponse.json(respostaManutencaoAdiada(estado));

    agendadas = await enfileirarRotinas(agora);
    const { data: jobs, error } = await supabase.from("integracao_clientes_execucoes")
      .select("id,empresa_id,integracao_id,automacao_id,automacao_execucao_id,offset_atual,pagina_tamanho,total_previsto,total_recebidos,total_criados,total_atualizados,total_ignorados,cursor_assinatura")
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
        await atualizarExecucaoAutomacao(job, "erro", {
          recebidos: job.total_recebidos, criados: job.total_criados,
          atualizados: job.total_atualizados, ignorados: job.total_ignorados,
        }, mensagem.slice(0, 280));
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
