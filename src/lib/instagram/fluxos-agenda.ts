import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  interpretarDataHorarioAgenda, listarSlotsDisponiveis,
  existeConflitoAgenda,
} from "@/lib/agendas/agenda-service";
import {
  formatarSlotAgenda,
  type AgendaSlot,
} from "@/lib/agendas/agenda-service-core";
import { EMPRESA_PILOTO_INSTAGRAM_ID } from "@/lib/instagram/config";
import { calendarSupportsInstagram } from "@/lib/agendas/integration-scope";
import type { ContextoOperacoesInstagram } from "@/lib/instagram/fluxos-operacoes";

export type AgendaContextoInstagram = {
  agendaId: string;
  agendaNome?: string;
  data?: string;
  slots?: AgendaSlot[];
  slot?: AgendaSlot;
  agendamentoId?: string;
};

function montarSlotsTexto(slots: AgendaSlot[]) {
  return slots.slice(0,10).map((slot,i) =>
    (i+1) + " - " + slot.label
  ).join("\n");
}

export async function listarAgendamentosContatoInstagram(ctx: ContextoOperacoesInstagram) {
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("agenda_agendamentos")
    .select("id,agenda_id,inicio_at,fim_at,status")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("contato_id", ctx.contatoId)
    .in("status",["agendado","confirmado"])
    .gte("inicio_at",new Date().toISOString())
    .order("inicio_at",{ascending:true}).limit(10);
  if (error) throw error;
  return data || [];
}

export async function solicitarHorariosInstagram(
  ctx: ContextoOperacoesInstagram,
  config: Record<string,unknown>,
  dataInformada: string,
  agendaIdContexto?: string,
) {
  const db=getSupabaseAdmin();
  const agendaId = String(config.agenda_id || agendaIdContexto || "").trim();
  if (!agendaId) return { ok:false as const, mensagem:"Nenhuma agenda foi selecionada para este fluxo." };
  const { data: agenda } = await db.from("calendarios").select("id,timezone,nome,status,metadata_json")
    .eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("id",agendaId).eq("status","ativo").maybeSingle();
  if (!agenda) return {ok:false as const,mensagem:"A agenda configurada não está disponível."};
  if (!calendarSupportsInstagram(agenda.metadata_json, ctx.integracaoId)) {
    return {ok:false as const,mensagem:"Esta conta Instagram não está selecionada nas Integrações do calendário."};
  }
  const interpretacao = interpretarDataHorarioAgenda(
    dataInformada,agenda.timezone||"America/Sao_Paulo"
  );
  const inserirData = (mensagem:string, data:string) => {
    const [ano,mes,dia] = data.split("-");
    return mensagem.replace(/\{\{\s*agenda_data_nova\s*\}\}/gi, dia+"/"+mes+"/"+ano);
  };
  if (!interpretacao.data) {
    return {ok:false as const, mensagem:String(config.mensagem_data_invalida ||
      "Informe um dia válido, por exemplo 12/12 ou amanhã.")};
  }
  const dataNova = interpretacao.data;
  const resultados = await listarSlotsDisponiveis({
    supabase:db, empresaId:EMPRESA_PILOTO_INSTAGRAM_ID,
    agendaId, data:interpretacao.data,
    janelaDias:1, limite:10,
  });
  if (!resultados.slots.length) {
    return {ok:false as const,mensagem:inserirData(String(config.mensagem_sem_horarios ||
      "Não encontrei horários para essa data. Informe outro dia."), dataNova)};
  }
  const slots=resultados.slots.slice(0,10);
  const msg=String(config.mensagem_listar_horarios ||
    "Estes são os horários disponíveis. Responda com o número da opção:");
  return {
    ok:true as const,
    mensagem:inserirData(msg, dataNova)+"\n\n"+montarSlotsTexto(slots),
    agenda:{agendaId,agendaNome:agenda.nome||"",data:interpretacao.data,slots} as AgendaContextoInstagram,
  };
}

export function escolherSlotInstagram(agenda:AgendaContextoInstagram,resposta:string) {
  const texto=resposta.trim();
  const indice=Number(texto);
  if (Number.isInteger(indice) && indice>=1 && indice<=(agenda.slots?.length||0)) {
    return agenda.slots![indice-1];
  }
  return agenda.slots?.find((s) =>
    s.hora_label===texto || s.label.toLowerCase()===texto.toLowerCase()
  )||null;
}

async function validarHorarioLivre(agenda:AgendaContextoInstagram) {
  if (!agenda.slot || !agenda.agendaId) throw new Error("Escolha um horário válido antes de continuar.");
  const db=getSupabaseAdmin();
  const conflito=await existeConflitoAgenda({
    supabase:db, empresaId:EMPRESA_PILOTO_INSTAGRAM_ID,
    agendaId:agenda.agendaId,
    inicioAt:agenda.slot.inicio_at, fimAt:agenda.slot.fim_at,
  });
  if (conflito) throw new Error("Este horário não está mais disponível. Escolha outro.");
}

export async function criarAgendamentoInstagram(
  ctx:ContextoOperacoesInstagram,
  agenda:AgendaContextoInstagram,
  nomeContato:string,
) {
  await validarHorarioLivre(agenda);
  const db=getSupabaseAdmin();
  const { data, error }=await db.rpc("instagram_agendar_confirmar_piloto",{
    p_conversa:ctx.conversaId,p_contato:ctx.contatoId,p_agenda:agenda.agendaId,
    p_inicio:agenda.slot!.inicio_at,p_fim:agenda.slot!.fim_at,
    p_fluxo:ctx.fluxoId,p_no:ctx.noId,p_nome:nomeContato,
  });
  if (error) throw new Error(error.message);
  return {agendamentoId:String(data),label:formatarSlotAgenda(
    agenda.slot!.inicio_at,agenda.slot!.fim_at).label};
}

export async function remarcarAgendamentoInstagram(
  ctx:ContextoOperacoesInstagram,
  agenda:AgendaContextoInstagram,
) {
  if (!agenda.agendamentoId) throw new Error("Selecione o agendamento a remarcar.");
  await validarHorarioLivre(agenda);
  const db=getSupabaseAdmin();
  const {data,error}=await db.rpc("instagram_agendar_remarcar_piloto",{
    p_conversa:ctx.conversaId,p_contato:ctx.contatoId,
    p_agendamento:agenda.agendamentoId,
    p_inicio:agenda.slot!.inicio_at,p_fim:agenda.slot!.fim_at,
  });
  if(error||data!==true)throw new Error(error?.message || "Não foi possível remarcar.");
  return formatarSlotAgenda(agenda.slot!.inicio_at,agenda.slot!.fim_at).label;
}

export async function cancelarAgendamentoInstagram(
  ctx:ContextoOperacoesInstagram,agenda:AgendaContextoInstagram,
) {
  if (!agenda.agendamentoId) throw new Error("Selecione o agendamento a cancelar.");
  const db=getSupabaseAdmin();
  // A conversa pode ser nova, mas o contato precisa estar autenticado no
  // vínculo Instagram e possuir este agendamento.
  const {data:conversa}=await db.from("conversas").select("id")
    .eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("id",ctx.conversaId).eq("contato_id",ctx.contatoId)
    .eq("canal","instagram").maybeSingle();
  if(!conversa)throw new Error("Conversa Instagram não autorizada para este contato.");
  const {data,error}=await db.from("agenda_agendamentos")
    .update({status:"cancelado",cancelado_em:new Date().toISOString(),updated_at:new Date().toISOString()})
    .eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("id",agenda.agendamentoId)
    .eq("contato_id",ctx.contatoId)
    .in("status",["agendado","confirmado"])
    .select("id").maybeSingle();
  if(error||!data)throw new Error("O agendamento já foi alterado ou não pertence a este contato.");
  return true;
}
