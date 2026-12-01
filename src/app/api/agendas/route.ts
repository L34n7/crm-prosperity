/* eslint-disable @typescript-eslint/no-explicit-any */

import { NextRequest, NextResponse } from "next/server";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { bloquearSemPermissao } from "@/lib/permissoes/servidor";
import {
  normalizeIntegrationIds, withCalendarIntegrationIds,
  withCalendarInstagramIntegrationIds,
} from "@/lib/agendas/integration-scope";
import { validarIntegracoesInstagramCalendario } from "@/lib/agendas/validar-integracoes-instagram";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { sincronizarOcupacaoCompartilhada } from "@/lib/agendas/capacidade";

const DIAS_UTEIS_PADRAO = [1, 2, 3, 4, 5];
const TIMEZONE_PADRAO = "America/Sao_Paulo";

function normalizarInteiro(valor: unknown, padrao: number, minimo: number, maximo: number) {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return padrao;
  return Math.max(minimo, Math.min(maximo, Math.round(numero)));
}

async function validarIntegracoes(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  empresaId: string,
  value: unknown
) {
  const ids = normalizeIntegrationIds(value);
  if (ids.length === 0) return {ids, error:""};
  const { data, error } = await supabase
    .from("integracoes_whatsapp")
    .select("id, status, coex_status, phone_number_id")
    .eq("empresa_id", empresaId)
    .in("id", ids);
  if (error) return { ids: [], error: `Erro ao validar integrações: ${error.message}` };
  const active = new Set(
    (data || [])
      .filter((item: any) =>
        Boolean(item.phone_number_id) &&
        (item.status === "ativa" || item.coex_status === "ativo")
      )
      .map((item: any) => String(item.id))
  );
  if (ids.some((id) => !active.has(id))) {
    return { ids: [], error: "Uma integração selecionada não está ativa ou não pertence à empresa." };
  }
  return { ids, error: "" };
}

async function validarResponsavel(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  empresaId: string,
  value: unknown,
) {
  const responsavelId = String(value || "").trim();
  if (!responsavelId) return { id: null as string | null, error: "" };

  const { data, error } = await supabase
    .from("usuarios")
    .select("id")
    .eq("empresa_id", empresaId)
    .eq("id", responsavelId)
    .eq("status", "ativo")
    .maybeSingle();

  if (error || !data) {
    return {
      id: null as string | null,
      error: "O responsável precisa ser um usuário ativo da empresa.",
    };
  }

  return { id: responsavelId, error: "" };
}

export async function GET(request: NextRequest) {
  try {
    const resultado = await getUsuarioContexto();
    if (!resultado.ok) {
      return NextResponse.json({ ok: false, error: resultado.error }, { status: resultado.status });
    }
    const { usuario } = resultado;
    const bloqueio = bloquearSemPermissao(usuario, "agendas.visualizar");
    if (bloqueio) return bloqueio;
    if (!usuario.empresa_id) {
      return NextResponse.json({ ok: false, error: "Usuario sem empresa vinculada." }, { status: 400 });
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") || "todos";
    const busca = String(searchParams.get("busca") || "").trim();
    const supabase = getSupabaseAdmin();

    let query = supabase
      .from("calendarios")
      .select("id, empresa_id, nome, descricao, timezone, duracao_minutos, intervalo_minutos, antecedencia_minutos, janela_dias, status, responsavel_id, metadata_json, created_at, updated_at")
      .eq("empresa_id", usuario.empresa_id)
      .order("created_at", { ascending: false });

    if (["ativo", "inativo", "arquivado"].includes(status)) query = query.eq("status", status);
    if (busca) query = query.ilike("nome", `%${busca}%`);

    const { data: agendas, error } = await query;
    if (error) {
      return NextResponse.json({ ok: false, error: `Erro ao buscar agendas: ${error.message}` }, { status: 500 });
    }

    const agendaIds = (agendas || []).map((agenda: any) => agenda.id);
    const proximosPorAgenda = new Map<string, any>();
    const mescladosPorAgenda = new Map<string, string[]>();

    if (agendaIds.length > 0) {
      const { data: vinculosOcupacao } = await supabase
        .from("agenda_grupos_ocupacao_calendarios")
        .select("grupo_id, agenda_id")
        .eq("empresa_id", usuario.empresa_id)
        .in("agenda_id", agendaIds);

      const grupoIds = Array.from(
        new Set((vinculosOcupacao || []).map((item: any) => String(item.grupo_id))),
      );

      if (grupoIds.length > 0) {
        const { data: membrosOcupacao } = await supabase
          .from("agenda_grupos_ocupacao_calendarios")
          .select("grupo_id, agenda_id")
          .eq("empresa_id", usuario.empresa_id)
          .in("grupo_id", grupoIds);

        const membrosPorGrupo = new Map<string, string[]>();
        for (const membro of membrosOcupacao || []) {
          const grupoId = String(membro.grupo_id);
          membrosPorGrupo.set(grupoId, [
            ...(membrosPorGrupo.get(grupoId) || []),
            String(membro.agenda_id),
          ]);
        }

        for (const vinculo of vinculosOcupacao || []) {
          const agendaId = String(vinculo.agenda_id);
          mescladosPorAgenda.set(
            agendaId,
            (membrosPorGrupo.get(String(vinculo.grupo_id)) || []).filter(
              (id) => id !== agendaId,
            ),
          );
        }
      }
    }
    if (agendaIds.length > 0) {
      const { data: proximos } = await supabase
        .from("agenda_agendamentos")
        .select("id, agenda_id, inicio_at, status, nome_cliente, telefone_cliente")
        .eq("empresa_id", usuario.empresa_id)
        .in("agenda_id", agendaIds)
        .in("status", ["agendado", "confirmado"])
        .gte("inicio_at", new Date().toISOString())
        .order("inicio_at", { ascending: true });
      for (const agendamento of proximos || []) {
        if (!proximosPorAgenda.has(agendamento.agenda_id)) {
          proximosPorAgenda.set(agendamento.agenda_id, agendamento);
        }
      }
    }

    const prioridadeStatus: Record<string, number> = { ativo: 0, inativo: 1, arquivado: 2 };
    const agendasOrdenadas = [...(agendas || [])].sort((a: any, b: any) => {
      const prioridade = (prioridadeStatus[a.status] ?? 99) - (prioridadeStatus[b.status] ?? 99);
      return prioridade || String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });

    return NextResponse.json({
      ok: true,
      agendas: agendasOrdenadas.map((agenda: any) => ({
        ...agenda,
        proximo_agendamento: proximosPorAgenda.get(agenda.id) || null,
        calendarios_mesclados_ids: mescladosPorAgenda.get(agenda.id) || [],
      })),
    });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error?.message || "Erro interno ao buscar agendas." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const resultado = await getUsuarioContexto();
    if (!resultado.ok) {
      return NextResponse.json({ ok: false, error: resultado.error }, { status: resultado.status });
    }
    const { usuario } = resultado;
    const bloqueio = bloquearSemPermissao(
      usuario,
      "agendas.criar",
      "Você não tem permissão para criar agendas.",
    );
    if (bloqueio) return bloqueio;
    if (!usuario.empresa_id) {
      return NextResponse.json({ ok: false, error: "Usuario sem empresa vinculada." }, { status: 400 });
    }

    const body = await request.json();
    const nome = String(body?.nome || "").trim();
    const descricao = String(body?.descricao || "").trim();
    const supabase = getSupabaseAdmin();
    if (!nome) {
      return NextResponse.json({ ok: false, error: "Nome da agenda e obrigatorio." }, { status: 400 });
    }

    const responsavel = await validarResponsavel(
      supabase,
      usuario.empresa_id,
      body?.responsavel_id,
    );
    if (responsavel.error) {
      return NextResponse.json(
        { ok: false, error: responsavel.error },
        { status: 400 },
      );
    }

    let integrationIds = normalizeIntegrationIds(body?.integracao_whatsapp_ids);
    const selecionadasInstagram = normalizeIntegrationIds(body?.integracao_instagram_ids);
    if (integrationIds.length === 0 && selecionadasInstagram.length === 0) {
      const { data: active } = await supabase
        .from("integracoes_whatsapp")
        .select("id, status, coex_status, phone_number_id")
        .eq("empresa_id", usuario.empresa_id)
        .or("status.eq.ativa,coex_status.eq.ativo");
      integrationIds = (active || [])
        .filter((item: any) => Boolean(item.phone_number_id))
        .map((item: any) => String(item.id));
    }
    const [validation, validacaoInstagram] = await Promise.all([
      validarIntegracoes(supabase, usuario.empresa_id, integrationIds),
      validarIntegracoesInstagramCalendario(usuario.empresa_id, selecionadasInstagram),
    ]);
    const erroIntegracoes = validation.error || validacaoInstagram.error ||
      (validation.ids.length + validacaoInstagram.ids.length === 0
        ? "Selecione ao menos uma integração WhatsApp ou Instagram." : "");
    if (erroIntegracoes) {
      return NextResponse.json({ ok: false, error: erroIntegracoes }, { status: 400 });
    }

    const { data: agenda, error } = await supabase
      .from("calendarios")
      .insert({
        empresa_id: usuario.empresa_id,
        nome,
        descricao: descricao || null,
        timezone: TIMEZONE_PADRAO,
        duracao_minutos: normalizarInteiro(body?.duracao_minutos, 60, 5, 1440),
        intervalo_minutos: normalizarInteiro(body?.intervalo_minutos, 30, 5, 1440),
        antecedencia_minutos: normalizarInteiro(body?.antecedencia_minutos, 120, 0, 525600),
        janela_dias: normalizarInteiro(body?.janela_dias, 14, 1, 180),
        status: body?.status === "inativo" ? "inativo" : "ativo",
        responsavel_id: responsavel.id,
        metadata_json: withCalendarInstagramIntegrationIds(
          withCalendarIntegrationIds(body?.metadata_json, validation.ids),
          validacaoInstagram.ids,
        ),
        created_by: usuario.id,
        updated_by: usuario.id,
      })
      .select("*")
      .single();

    if (error || !agenda) {
      return NextResponse.json({ ok: false, error: `Erro ao criar agenda: ${error?.message}` }, { status: 500 });
    }

    const disponibilidades = DIAS_UTEIS_PADRAO.map((dia) => ({
      empresa_id: usuario.empresa_id,
      agenda_id: agenda.id,
      dia_semana: dia,
      hora_inicio: "09:00",
      hora_fim: "18:00",
      ativo: true,
    }));
    const { error: disponibilidadeError } = await supabase
      .from("agenda_disponibilidades")
      .insert(disponibilidades);
    if (disponibilidadeError) {
      return NextResponse.json({
        ok: false,
        error: `Agenda criada, mas houve erro ao criar horarios: ${disponibilidadeError.message}`,
      }, { status: 500 });
    }

    const calendariosMescladosIds = await sincronizarOcupacaoCompartilhada({
      supabase,
      empresaId: usuario.empresa_id,
      agendaId: agenda.id,
      agendaIds: body?.calendarios_mesclados_ids,
      usuarioId: usuario.id,
    });

    return NextResponse.json({
      ok: true,
      agenda: {
        ...agenda,
        calendarios_mesclados_ids: calendariosMescladosIds,
      },
    });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error?.message || "Erro interno ao criar agenda." }, { status: 500 });
  }
}
