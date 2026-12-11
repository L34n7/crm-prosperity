import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { EMPRESA_PILOTO_INSTAGRAM_ID } from "@/lib/instagram/config";
import { automacoesContatoEstaoDesabilitadas } from "@/lib/contatos/automacoes";
import { gatilhoCombinaComMensagem } from "@/lib/automacoes/match-trigger";
import { validarCaptura } from "@/lib/automacoes/captura-normalizacao";
import { interpretarDataHorarioAgenda } from "@/lib/agendas/agenda-service";
import { opcoesInstagramDoNo, opcaoDaRespostaInstagram } from "@/lib/instagram/fluxos-mensagens";
import { despacharMensagemParaAgente } from "@/lib/agentes-ia/dispatch";
import { cancelarFollowupsPendentesAgenteIa } from "@/lib/agentes-ia/followup-inatividade";
import { executarFluxoPorIdInstagram } from "@/lib/instagram/fluxos-multicanal";

type Evento = {
  integracaoId:string;senderId:string;mid:string;
  mensagem:string;payload?:string|null;
  tipoMensagem?:"texto"|"imagem"|"video"|"audio"|"documento";
};
type Agente = {
  id:string;modo_atendimento:string;integracoes_instagram_ids:string[]|null;
  fluxos_ids:string[]|null;fallback_exclusivo:boolean;debounce_ms:number|null;
  created_at:string;
};
type Gatilho = {
  id:string;agente_id:string;tipo_gatilho:string;valor:string;
  condicao:string;ativo:boolean;
};

const EMPRESA=EMPRESA_PILOTO_INSTAGRAM_ID;
const db=getSupabaseAdmin();

function agentePermiteInstagram(agente:Agente,id:string) {
  return Array.isArray(agente.integracoes_instagram_ids) &&
    agente.integracoes_instagram_ids.includes(id);
}
function fluxoPermitido(agente:Agente,id:string) {
  return !Array.isArray(agente.fluxos_ids) || !agente.fluxos_ids.length ||
    agente.fluxos_ids.includes(id);
}

async function avaliarEsperaInstagram(exe:{
  id:string;fluxo_id:string;no_atual_id:string|null;
  estado_json:Record<string,unknown>|null;
},evento:Evento) {
  const espera=String(exe.estado_json?.espera||"");
  const texto=evento.mensagem.trim();
  if(!exe.no_atual_id)return {continua:true};
  const {data:no,error}=await db.from("automacao_nos")
    .select("id,tipo_no,configuracao_json").eq("empresa_id",EMPRESA)
    .eq("fluxo_id",exe.fluxo_id).eq("id",exe.no_atual_id).maybeSingle();
  if(error||!no)return {continua:true};
  const config=no.configuracao_json||{};
  if(espera==="opcao") {
    const opcoes=opcoesInstagramDoNo(no.tipo_no,config);
    return {continua:Boolean(opcaoDaRespostaInstagram(opcoes,texto,evento.payload))};
  }
  if(espera==="captura") {
    const tipo=String(config.tipo_captura||"texto");
    return {continua:validarCaptura(tipo,texto).valido};
  }
  if(espera==="avaliacao") return {continua:/^[1-5]$/.test(texto)};
  if(espera==="agenda_horario") {
    return {continua:/^\d{1,2}$/.test(texto) ||
      Boolean(interpretarDataHorarioAgenda(texto,"America/Sao_Paulo").data)};
  }
  // Perguntas interpretadas por IA e roteamentos semânticos precisam
  // continuar com o executor original. Jamais sequestrar uma resposta aberta.
  if(["ia","ramo","agenda_data","agenda_selecionar","arquivo","estoque_termo",
    "estoque_escolha","avaliacao_comentario"].includes(espera))return {continua:true};
  return {continua:true};
}

export async function rotearMensagemAgenteInstagram(evento:Evento):Promise<boolean> {
  if(!evento.mensagem.trim()||!evento.mid)return false;
  const {data:vinculo,error:erroVinculo}=await db.from("instagram_contatos")
    .select("contato_id,instagram_sender_id")
    .eq("empresa_id",EMPRESA).eq("integracao_instagram_id",evento.integracaoId)
    .eq("instagram_sender_id",evento.senderId).maybeSingle();
  if(erroVinculo||!vinculo)return false;
  const {data:conversa,error:erroConversa}=await db.from("conversas")
    .select("id,contato_id,status,bot_ativo,aguardando_atendente,responsavel_id,agente_ia_id,agente_ia_protocolo_id")
    .eq("empresa_id",EMPRESA).eq("canal","instagram")
    .eq("integracao_instagram_id",evento.integracaoId)
    .eq("contato_id",vinculo.contato_id).maybeSingle();
  if(erroConversa||!conversa||conversa.responsavel_id||
    conversa.aguardando_atendente===true ||
    ["em_atendimento","encerrado_manual","encerrado_24h","encerrado_aut"].includes(conversa.status))return false;
  if(await automacoesContatoEstaoDesabilitadas({
    empresaId:EMPRESA,contatoId:conversa.contato_id,conversaId:conversa.id,
  }))return false;
  await cancelarFollowupsPendentesAgenteIa({
    empresaId:EMPRESA,conversaId:conversa.id,motivo:"cliente_respondeu",
  }).catch(()=>undefined);
  const {data:mensagem,error:erroMensagem}=await db.from("mensagens")
    .select("id").eq("empresa_id",EMPRESA).eq("conversa_id",conversa.id)
    .eq("mensagem_externa_id",evento.mid).maybeSingle();
  if(erroMensagem||!mensagem)return false;
  const {data:protocolo}=await db.from("conversa_protocolos")
    .select("id").eq("empresa_id",EMPRESA).eq("conversa_id",conversa.id)
    .eq("ativo",true).order("created_at",{ascending:false}).limit(1).maybeSingle();
  const {data:agentes,error:erroAgentes}=await db.from("agentes_ia")
    .select("id,modo_atendimento,integracoes_instagram_ids,fluxos_ids,fallback_exclusivo,debounce_ms,created_at")
    .eq("empresa_id",EMPRESA).eq("status","ativo")
    .contains("integracoes_instagram_ids",[evento.integracaoId])
    .order("created_at",{ascending:true});
  if(erroAgentes)throw new Error(erroAgentes.message);
  const candidatos=(agentes||[]) as Agente[];
  if(!candidatos.length)return false;

  const disponivel=candidatos.filter(a=>agentePermiteInstagram(a,evento.integracaoId));
  if(conversa.agente_ia_id){
    const {data:comandos}=await db.from("agente_ia_ferramentas").select("config_json")
      .eq("empresa_id",EMPRESA).eq("agente_id",conversa.agente_ia_id)
      .eq("tipo","palavra_comando").eq("ativo",true);
    const normalizar=(v:unknown)=>String(v||"").trim().toLocaleLowerCase("pt-BR");
    const comando=(comandos||[]).find((item:any)=>
      normalizar(item?.config_json?.palavra_chave)===normalizar(evento.mensagem) &&
      Boolean(item?.config_json?.fluxo_id)
    ) as any;
    if(comando){
      await db.from("conversas").update({agente_ia_id:null,agente_ia_protocolo_id:null,
        agente_ia_fallback_ativo:false,bot_ativo:true,status:"bot",
        aguardando_atendente:false,responsavel_id:null})
        .eq("empresa_id",EMPRESA).eq("id",conversa.id);
      return executarFluxoPorIdInstagram(evento,String(comando.config_json.fluxo_id));
    }
  }

  const agenteAfinidade=conversa.agente_ia_id &&
    (!conversa.agente_ia_protocolo_id ||
      conversa.agente_ia_protocolo_id===protocolo?.id)
      ? disponivel.find(a=>a.id===conversa.agente_ia_id)||null : null;

  let agente=agenteAfinidade;
  let fluxoAInterromper:string|null=null;
  if(!agente) {
    const {data:exec,error:erroExec}=await db.from("instagram_fluxo_execucoes")
      .select("id,fluxo_id,no_atual_id,estado_json")
      .eq("empresa_id",EMPRESA).eq("conversa_id",conversa.id)
      .eq("status","aguardando")
      .order("created_at",{ascending:false}).limit(1).maybeSingle();
    if(erroExec)throw new Error(erroExec.message);
    if(exec) {
      const situacao=await avaliarEsperaInstagram(exec,evento);
      if(situacao.continua)return false;
      agente=disponivel.find(a=>a.modo_atendimento==="economico" &&
        fluxoPermitido(a,exec.fluxo_id))||null;
      if(!agente)return false;
      fluxoAInterromper=exec.id;
    } else {
      const gerais=disponivel.filter(a=>a.modo_atendimento==="geral");
      const {data:gatilhos,error:erroGatilhos}=gerais.length
        ? await db.from("agente_ia_gatilhos")
          .select("id,agente_id,tipo_gatilho,valor,condicao,ativo")
          .eq("empresa_id",EMPRESA).eq("ativo",true)
          .in("agente_id",gerais.map(a=>a.id))
        : {data:[],error:null};
      if(erroGatilhos)throw new Error(erroGatilhos.message);
      const matches=(gatilhos||[]) as Gatilho[];
      agente=gerais.find(a=>matches.some(g=>g.agente_id===a.id &&
        gatilhoCombinaComMensagem({
          id:g.id,empresa_id:EMPRESA,fluxo_id:"",tipo_gatilho:g.tipo_gatilho,
          valor:g.valor,condicao:g.condicao,ativo:g.ativo,
        },evento.mensagem))) || gerais.find(a=>a.fallback_exclusivo===true) || null;
    }
  }
  if(!agente)return false;
  if(fluxoAInterromper) {
    const {data:interrompida,error:erroInterromper}=await db.from("instagram_fluxo_execucoes")
      .update({status:"parcial",observacao:"Resposta fora do caminho: agente Econômico assumiu",
        updated_at:new Date().toISOString()})
      .eq("empresa_id",EMPRESA).eq("id",fluxoAInterromper)
      .eq("status","aguardando").select("id").maybeSingle();
    if(erroInterromper)throw new Error(erroInterromper.message);
    if(!interrompida)return false;
  }
  const resultado=await despacharMensagemParaAgente({
    agente:{id:agente.id,debounce_ms:agente.debounce_ms},
    contatoId:conversa.contato_id,
    input:{
      empresaId:EMPRESA,conversaId:conversa.id,contatoId:conversa.contato_id,
      numeroDestino:evento.senderId,mensagemTexto:evento.mensagem,
      mensagemId:mensagem.id,mensagemTipo:evento.tipoMensagem||"texto",
    },
  });
  return Boolean(resultado?.ok);
}
