import "server-only";
import { variaveisHorarioInstagram } from "@/lib/instagram/agenda-texto";
import { despacharMensagemParaAgente } from "@/lib/agentes-ia/dispatch";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { EMPRESA_PILOTO_INSTAGRAM_ID } from "@/lib/instagram/config";
import { escolherGatilhoInstagram, type GatilhoComStory } from "@/lib/instagram/story-gatilhos";
import {
  escopoInstagramDoFluxo, motivoNoInstagramIncompativel,
} from "@/lib/instagram/compatibilidade-fluxo";
import { fluxoEstaDentroHorarioAtendimento } from "@/lib/automacoes/normalizar-configuracao-fluxo";
import { interpretarConexaoComIA } from "@/lib/ia/interpretar-conexao";
import {
  normalizarRespostaInstagram, opcoesInstagramDoNo, opcaoDaRespostaInstagram,
  enviarTextoFluxoInstagram, enviarPerguntaFluxoInstagram,
  enviarBotoesFluxoInstagram, enviarRedirectFluxoInstagram, enviarMidiaFluxoInstagram,
  type ContextoEnvioInstagram, type OpcaoInstagram,
} from "@/lib/instagram/fluxos-mensagens";
import {
  capturarRespostaInstagram, salvarVariavelInstagram, transferirConversaInstagram,
  registrarAvaliacaoInstagram, analisarArquivoInstagram, consultarEstoqueInstagram,
  executarClienteIntegracaoInstagram,
  type ContextoOperacoesInstagram,
} from "@/lib/instagram/fluxos-operacoes";
import {
  solicitarHorariosInstagram, escolherSlotInstagram,
  criarAgendamentoInstagram, remarcarAgendamentoInstagram,
  cancelarAgendamentoInstagram, listarAgendamentosContatoInstagram,
  type AgendaContextoInstagram,
} from "@/lib/instagram/fluxos-agenda";

type No = {
  id: string; tipo_no: string; titulo: string | null;
  configuracao_json: Record<string, unknown> | null;
  delay_segundos: number | null;
};
type Conexao = {
  id: string; no_origem_id: string; no_destino_id: string;
  condicao_json: Record<string, unknown> | null;
  rotulo: string | null; ordem: number | null;
  usar_ia: boolean | null; descricao_ia: string | null;
};
type Fluxo = {
  id: string; nome: string; canal: string; fluxo_padrao: boolean;
  configuracao_json: Record<string, unknown> | null; status: string;
};
type Gatilho = GatilhoComStory;
type Execucao = {
  id: string; conversa_id: string; fluxo_id: string; no_atual_id: string | null;
  status: string; estado_json: Estado | null; quantidade_mensagens: number;
};
type Espera = "opcao"|"ia"|"captura"|"avaliacao"|"avaliacao_comentario"|"arquivo"|
  "ramo"|"estoque_termo"|"estoque_escolha"|"agenda_data"|"agenda_horario"|
  "agenda_selecionar";
type Estado = {
  espera?: Espera;
  variaveis?: Record<string, string>;
  tentativas?: number;
  visitas?: Record<string, number>;
  agenda?: AgendaContextoInstagram;
  estoque_candidatos?: Array<{id:string;nome:string}>;
  avaliacao_id?: string;
};
type EventoInstagram = {
  integracaoId: string; senderId: string; mid: string;
  mensagem: string; payload?: string | null;
  storyId?: string | null;
  storyIds?: string[];
  anexo?: { tipo: string; url: string } | null;
};
type Contexto = {
  idIntegracao: string; senderId: string; conversaId: string;
  contatoId: string; nomeContato: string; protocoloId: string | null;
};
type Grafo = { nos:Map<string,No>; conexoes:Map<string,Conexao[]>; inicio:string };

const EMPRESA = EMPRESA_PILOTO_INSTAGRAM_ID;
const LIMITE_PASSOS_EVENTO = 35;
const LIMITE_MENSAGENS_EVENTO = 12;

function normalizar(v:unknown) {return normalizarRespostaInstagram(v);}
function cfg(v:unknown):Record<string,unknown> {
  return v && typeof v==="object" && !Array.isArray(v) ? v as Record<string,unknown> : {};
}
function texto(v:unknown) {return String(v??"").trim();}
function condicaoExigeResposta(c:Conexao) {
  const tipo=texto(c.condicao_json?.tipo);
  return c.usar_ia===true || (tipo.startsWith("resposta_") && tipo!=="resposta_sem_resposta");
}
function opcoesResposta(no:No) {
  return opcoesInstagramDoNo(no.tipo_no,cfg(no.configuracao_json));
}
function variaveisTexto(base:string,variaveis:Record<string,string>,nome:string) {
  return base.replace(/\{\{\s*([\w.]+)\s*\}\}/gi,(_,key:string) =>
    ["nome_contato","nome","nome_whatsapp","nome_instagram","nome_cliente"].includes(key.toLowerCase()) ? nome :
    key==="nome_empresa" ? "CRM Prosperity" : (variaveis[key.toLowerCase()]??"{{"+key+"}}")
  );
}
function condicaoConfere(conexao:Conexao,resposta:string) {
  const cond=cfg(conexao.condicao_json);
  const tipo=texto(cond.tipo);
  const esperado=normalizar(cond.valor||conexao.rotulo);
  const real=normalizar(resposta);
  if(!real||!esperado)return false;
  if(tipo==="resposta_igual")return real===esperado;
  if(tipo==="resposta_contem")return real===esperado || real.includes(esperado);
  if(tipo==="resposta_inicia_com")return real.startsWith(esperado);
  if(tipo==="resposta_diferente")return real!==esperado;
  return false;
}
function arestaResultado(conexoes:Conexao[],valor:string) {
  return conexoes.find((c) => condicaoConfere(c,valor))
    || conexoes.find((c) => texto(c.condicao_json?.tipo)==="sempre")
    || null;
}
async function conexaoPelaIA(ctx:Contexto,exec:Execucao,no:No,
  conexoes:Conexao[],entrada:string) {
  const elegiveis=conexoes.filter((c)=>c.usar_ia===true &&
    texto(c.descricao_ia).length>0);
  if(!elegiveis.length)return null;
  const resposta=await interpretarConexaoComIA({
    mensagemCliente:entrada,
    conexoesDisponiveis:elegiveis.map((c)=>({
      id:c.id,nome:c.rotulo,descricao_ia:c.descricao_ia,
    })),
    empresaId:EMPRESA,
    metadata:{canal:"instagram",fluxo_id:exec.fluxo_id,
      no_id:no.id,execucao_id:exec.id},
  });
  return conexoes.find((c)=>c.id===resposta.conexao_id)||null;
}
async function carregarContexto(evento:EventoInstagram):Promise<Contexto|null> {
  const db=getSupabaseAdmin();
  const {data:vinculo,error}=await db.from("instagram_contatos")
    .select("contato_id")
    .eq("empresa_id",EMPRESA)
    .eq("integracao_instagram_id",evento.integracaoId)
    .eq("instagram_sender_id",evento.senderId).maybeSingle();
  if(error)throw error;
  if(!vinculo?.contato_id)return null;
  const [{data:contato},{data:conversa}]=await Promise.all([
    db.from("contatos").select("id,nome,automacoes_desabilitadas")
      .eq("empresa_id",EMPRESA).eq("id",vinculo.contato_id).maybeSingle(),
    db.from("conversas").select("id,status,responsavel_id,aguardando_atendente")
      .eq("empresa_id",EMPRESA).eq("contato_id",vinculo.contato_id)
      .eq("integracao_instagram_id",evento.integracaoId)
      .in("status",["fila","bot","em_atendimento"])
      .order("created_at",{ascending:false}).limit(1).maybeSingle(),
  ]);
  if(!contato||!conversa||contato.automacoes_desabilitadas||
    (conversa.status==="em_atendimento"&&conversa.responsavel_id)||
    conversa.aguardando_atendente===true)return null;
  const {data:protocolo}=await db.from("conversa_protocolos").select("id")
    .eq("empresa_id",EMPRESA).eq("conversa_id",conversa.id)
    .eq("ativo",true).order("created_at",{ascending:false}).limit(1).maybeSingle();
  return {
    idIntegracao:evento.integracaoId,senderId:evento.senderId,
    conversaId:conversa.id,contatoId:contato.id,
    nomeContato:contato.nome||"",protocoloId:protocolo?.id||null,
  };
}
function opCtx(ctx:Contexto,exec:Execucao,noId:string):ContextoOperacoesInstagram {
  return {
    integracaoId:ctx.idIntegracao,remetente:ctx.senderId,
    conversaId:ctx.conversaId,contatoId:ctx.contatoId,fluxoId:exec.fluxo_id,
    execucaoId:exec.id,noId,protocoloId:ctx.protocoloId,
  };
}
function msgCtx(ctx:Contexto,exec:Execucao,noId:string):ContextoEnvioInstagram {
  return {
    integracaoId:ctx.idIntegracao,destinatario:ctx.senderId,
    conversaId:ctx.conversaId,protocoloId:ctx.protocoloId,
    fluxoId:exec.fluxo_id,execucaoId:exec.id,noId,
  };
}
async function obterGrafo(fluxoId:string):Promise<Grafo> {
  const db=getSupabaseAdmin();
  const [nosResult,edgesResult]=await Promise.all([
    db.from("automacao_nos").select("id,tipo_no,titulo,configuracao_json,delay_segundos")
      .eq("empresa_id",EMPRESA).eq("fluxo_id",fluxoId).eq("ativo",true).limit(150),
    db.from("automacao_conexoes")
      .select("id,no_origem_id,no_destino_id,condicao_json,rotulo,ordem,usar_ia,descricao_ia")
      .eq("empresa_id",EMPRESA).eq("fluxo_id",fluxoId).eq("ativo",true)
      .order("ordem",{ascending:true}).limit(300),
  ]);
  if(nosResult.error||edgesResult.error)throw nosResult.error||edgesResult.error;
  const ns=(nosResult.data||[]) as No[],es=(edgesResult.data||[]) as Conexao[];
  const inicio=ns.find((n)=>n.tipo_no==="inicio");
  if(!inicio)throw new Error("O fluxo não possui o bloco Início.");
  const conexoes=new Map<string,Conexao[]>();
  for(const edge of es) {
    const existentes=conexoes.get(edge.no_origem_id)||[];
    existentes.push(edge);
    conexoes.set(edge.no_origem_id,existentes);
  }
  return {nos:new Map(ns.map((n)=>[n.id,n])),conexoes,inicio:inicio.id};
}
async function carregarVars(ctx:Contexto,execucaoId:string) {
  const db=getSupabaseAdmin();
  const {data,error}=await db.from("instagram_fluxo_variaveis")
    .select("chave,valor").eq("empresa_id",EMPRESA)
    .eq("contato_id",ctx.contatoId).eq("execucao_id",execucaoId).limit(150);
  if(error)throw error;
  return Object.fromEntries((data||[]).map((v)=>[v.chave,v.valor])) as Record<string,string>;
}
async function salvarEstado(exec:Execucao,status:string,
  noId:string|null,estado:Estado,enviadas=0,observacao:string|null=null) {
  const db=getSupabaseAdmin();
  // Execuções interrompidas por um novo Story não podem voltar ao estado
  // "aguardando" por conta de uma operação antiga ainda em andamento.
  const {data:atualizada,error}=await db.from("instagram_fluxo_execucoes").update({
    status,no_atual_id:noId,estado_json:estado,
    quantidade_mensagens:exec.quantidade_mensagens+enviadas,
    observacao,updated_at:new Date().toISOString(),
  }).eq("id",exec.id).eq("empresa_id",EMPRESA)
    .in("status",["aguardando","executando"]).select("id").maybeSingle();
  if(error)throw error;
  if(!atualizada)return;
  exec.status=status;exec.no_atual_id=noId;
  exec.estado_json=estado;exec.quantidade_mensagens+=enviadas;
}
async function finalizar(ctx:Contexto,exec:Execucao,estado:Estado,
  enviadas:number,observacao:string|null=null) {
  await salvarEstado(exec,observacao?"parcial":"concluida",
    exec.no_atual_id,estado,enviadas,observacao);
  if(enviadas) {
    await getSupabaseAdmin().from("conversas")
      .update({last_message_at:new Date().toISOString()})
      .eq("id",ctx.conversaId).eq("empresa_id",EMPRESA);
  }
}
async function aguardar(ctx:Contexto,exec:Execucao,estado:Estado,
  noId:string,espera:Espera,enviadas:number) {
  await salvarEstado(exec,"aguardando",noId,{...estado,espera},enviadas);
  if(enviadas)await getSupabaseAdmin().from("conversas")
    .update({last_message_at:new Date().toISOString()})
    .eq("id",ctx.conversaId).eq("empresa_id",EMPRESA);
}
async function executarCaminho(ctx:Contexto,exec:Execucao,
  grafo:Grafo,inicio:string,estadoOriginal:Estado) {
  const estado:Estado={...estadoOriginal,variaveis:{...(estadoOriginal.variaveis||{})},
    visitas:{...(estadoOriginal.visitas||{})}};
  const vars=estado.variaveis!;
  let atual:string|null=inicio,enviadas=0,parcial:string|null=null;
  try {
    for(let passo=0;atual&&passo<LIMITE_PASSOS_EVENTO;passo++) {
      const no=grafo.nos.get(atual);
      if(!no){parcial="Fluxo contém uma conexão sem nó de destino.";break}
      const visitas=(estado.visitas![no.id]||0)+1;
      estado.visitas![no.id]=visitas;
      if(visitas>5){parcial="O fluxo atingiu o limite seguro de retornos a um bloco.";break}
      const config=cfg(no.configuracao_json);
      const erro=motivoNoInstagramIncompativel(no.tipo_no,config,no.delay_segundos);
      if(erro){parcial=(no.titulo||no.tipo_no)+": "+erro;break}
      const delay=Number(no.delay_segundos||0);
      if(delay>0)await new Promise((resolve)=>setTimeout(resolve,delay*1000));
      const textoNo=variaveisTexto(texto(config.mensagem),vars,ctx.nomeContato);
      const enviador=msgCtx(ctx,exec,no.id);
      const operador=opCtx(ctx,exec,no.id);
      const edges=grafo.conexoes.get(no.id)||[];
      let proxima:Conexao|null=null;
      if(no.tipo_no==="inicio") {
        // Somente navegação.
      } else if(no.tipo_no==="enviar_texto") {
        if(textoNo){await enviarTextoFluxoInstagram(enviador,textoNo);enviadas++}
      } else if(["enviar_imagem","enviar_video","enviar_audio","enviar_arquivo"].includes(no.tipo_no)) {
        const tipo=no.tipo_no==="enviar_imagem"?"image":
          no.tipo_no==="enviar_video"?"video":no.tipo_no==="enviar_audio"?"audio":"file";
        await enviarMidiaFluxoInstagram(enviador,tipo,
          config.midia_url||config.arquivo_url);enviadas++;
        if(textoNo){await enviarTextoFluxoInstagram(enviador,textoNo);enviadas++}
      } else if(no.tipo_no==="botao_redirect") {
        await enviarRedirectFluxoInstagram(
          enviador, textoNo, texto(config.botao_texto) || "Acessar", texto(config.url),
        );
        enviadas++;
       } else if(no.tipo_no==="pergunta_opcoes"||no.tipo_no==="enviar_botoes") {
        const opcoes=opcoesResposta(no);
        if(no.tipo_no==="enviar_botoes") {
          await enviarBotoesFluxoInstagram(enviador,textoNo,opcoes);
        } else if(opcoes.length) {
          const rodape=variaveisTexto(texto(config.mensagem_rodape),vars,ctx.nomeContato);
          await enviarPerguntaFluxoInstagram(enviador,textoNo,opcoes,rodape);
        } else {
          await enviarTextoFluxoInstagram(enviador,textoNo);
        }
        enviadas++;
        await aguardar(ctx,exec,estado,no.id,opcoes.length?"opcao":"ramo",enviadas);
        return;
      } else if(no.tipo_no==="pergunta_livre_ia") {
        await enviarTextoFluxoInstagram(enviador,textoNo||"Qual é sua dúvida?");
        enviadas++;
        await aguardar(ctx,exec,estado,no.id,"ia",enviadas);return;
      } else if(no.tipo_no==="capturar_resposta") {
        await enviarTextoFluxoInstagram(enviador,textoNo||"Por favor, envie sua resposta.");
        enviadas++;
        await aguardar(ctx,exec,estado,no.id,"captura",enviadas);return;
      } else if(no.tipo_no==="avaliacao") {
        await enviarTextoFluxoInstagram(enviador,
          textoNo||"De 1 a 5, como você avalia este atendimento?");
        enviadas++;
        await aguardar(ctx,exec,estado,no.id,"avaliacao",enviadas);return;
      } else if(no.tipo_no==="interpretar_arquivo_ia") {
        await enviarTextoFluxoInstagram(enviador,
          textoNo||"Envie uma imagem ou PDF para análise.");
        enviadas++;
        await aguardar(ctx,exec,estado,no.id,"arquivo",enviadas);return;
      } else if(no.tipo_no==="transferir_setor") {
        if(textoNo){await enviarTextoFluxoInstagram(enviador,textoNo);enviadas++}
        if(texto(config.destino_tipo)==="agente_ia"&&texto(config.agente_ia_id)){
          const agenteId=texto(config.agente_ia_id);
          const {data:agente,error:agenteError}=await getSupabaseAdmin().from("agentes_ia")
            .select("id,status,modo_atendimento,debounce_ms").eq("empresa_id",EMPRESA)
            .eq("id",agenteId).eq("status","ativo").maybeSingle();
          if(agenteError)throw agenteError;
          if(!agente)throw new Error("O agente de IA selecionado no fluxo não está ativo.");
          await finalizar(ctx,exec,estado,enviadas);
          const db=getSupabaseAdmin();
          const agora=new Date().toISOString();
          const {error:conversaUpdateError}=await db.from("conversas").update({
            setor_id:null,escopo_fila:"geral",status:"bot",responsavel_id:null,
            bot_ativo:true,aguardando_atendente:false,origem_atendimento:"bot",
            agente_ia_id:agente.id,agente_ia_fallback_ativo:false,closed_at:null,updated_at:agora,
          }).eq("id",ctx.conversaId).eq("empresa_id",EMPRESA);
          if(conversaUpdateError)throw conversaUpdateError;

          const {data:mensagemEntrada,error:mensagemEntradaError}=await db.from("mensagens")
            .select("id,conteudo,tipo_mensagem").eq("empresa_id",EMPRESA)
            .eq("conversa_id",ctx.conversaId).eq("remetente_tipo","contato")
            .order("created_at",{ascending:false}).limit(1).maybeSingle();
          if(mensagemEntradaError)throw mensagemEntradaError;
          if(!mensagemEntrada?.id||!texto(mensagemEntrada.conteudo))
            throw new Error("A mensagem que originou a transferência para o Agente de IA não foi encontrada.");

          const tipoMensagem=["texto","imagem","documento","audio","video"].includes(texto(mensagemEntrada.tipo_mensagem))
            ? texto(mensagemEntrada.tipo_mensagem) as "texto"|"imagem"|"documento"|"audio"|"video"
            : "texto";
          const resultado=await despacharMensagemParaAgente({
            agente:{id:agente.id,debounce_ms:agente.debounce_ms},
            contatoId:ctx.contatoId,
            ignorarHorario:true,
            input:{empresaId:EMPRESA,conversaId:ctx.conversaId,contatoId:ctx.contatoId,
              numeroDestino:ctx.senderId,mensagemTexto:texto(mensagemEntrada.conteudo),
              mensagemId:texto(mensagemEntrada.id),mensagemTipo:tipoMensagem},
          });
          if(!resultado?.ok)throw new Error("Não foi possível transferir o atendimento para o agente de IA.");
          return;
        }
        await transferirConversaInstagram(operador,config);
        await finalizar(ctx,exec,estado,enviadas);return;
      } else if(no.tipo_no==="encerrar") {
        if(textoNo){await enviarTextoFluxoInstagram(enviador,textoNo);enviadas++}
        await finalizar(ctx,exec,estado,enviadas);
        const encerradoEm=new Date().toISOString();
        const db=getSupabaseAdmin();
        const {error:conversaError}=await db.from("conversas").update({
          status:"encerrado_aut",bot_ativo:false,aguardando_atendente:false,
          closed_at:encerradoEm,updated_at:encerradoEm,
        }).eq("id",ctx.conversaId).eq("empresa_id",EMPRESA).eq("status","bot");
        if(conversaError)throw conversaError;
        const {error:protocoloError}=await db.from("conversa_protocolos").update({
          ativo:false,closed_at:encerradoEm,updated_at:encerradoEm,
        }).eq("empresa_id",EMPRESA).eq("conversa_id",ctx.conversaId).eq("ativo",true);
        if(protocoloError)throw protocoloError;
        return;
      } else if(no.tipo_no==="consultar_estoque") {
        const termo=texto(vars.estoque_termo||vars[String(config.variavel_produto||"")]||"");
        if(!termo&&!texto(config.produto_id)){
          await enviarTextoFluxoInstagram(enviador,
            texto(config.mensagem)||"Qual produto você gostaria de consultar?");
          enviadas++;
          await aguardar(ctx,exec,estado,no.id,"estoque_termo",enviadas);return;
        }
        const consulta=await consultarEstoqueInstagram(operador,config,termo,vars);
        const r=consulta.resultado;
        if(r==="multiplos_resultados"&&consulta.candidatos.length){
          estado.estoque_candidatos=consulta.candidatos.map((v)=>({id:v.id,nome:v.nome}));
          await enviarTextoFluxoInstagram(enviador,
            texto(config.mensagem_multiplos_produtos) ||
            "Encontrei estes produtos. Responda com o número desejado:",
            consulta.candidatos.map((v,i)=>({valor:String(i+1),titulo:v.nome})));
          enviadas++;
          await aguardar(ctx,exec,estado,no.id,"estoque_escolha",enviadas);return;
        }
        await enviarTextoFluxoInstagram(enviador,consulta.produto
          ? consulta.produto.nome+": "+(consulta.produto.preco_formatado||"Preço sob consulta")+
            ". Disponível: "+consulta.quantidade_disponivel
          : "Não encontrei o produto solicitado.");
        enviadas++;
        proxima=arestaResultado(edges,r);
      } else if(no.tipo_no==="consultar_cliente"||no.tipo_no==="solicitar_cobranca"||no.tipo_no==="desbloqueio_confianca") {
        const documento=variaveisTexto(texto(config.documento)||"{{cpf_cnpj}}",vars,ctx.nomeContato);
        const contratoResolvido=variaveisTexto(texto(config.contrato)||"",vars,ctx.nomeContato).trim();
        const configOperacao={...config,contrato:/^{{[^{}]+}}$/.test(contratoResolvido)?"":contratoResolvido};
        const operacao=await executarClienteIntegracaoInstagram(
          operador,no.tipo_no,configOperacao,documento,
        );
        Object.assign(vars,await carregarVars(ctx,exec.id));
        proxima=arestaResultado(edges,operacao.resultado);
      } else if(no.tipo_no==="agenda_buscar_agendamento") {
        const agendamentos=await listarAgendamentosContatoInstagram(operador);
        if(!agendamentos.length) {
          await enviarTextoFluxoInstagram(enviador,
            texto(config.mensagem_nao_encontrado)||"Não há agendamentos futuros para este contato.");
          enviadas++;
          proxima=arestaResultado(edges,"nao_encontrado");
        }else if(config.listar_para_escolha===true&&agendamentos.length>1){
          estado.variaveis!.agendamentos_pendentes=JSON.stringify(agendamentos);
          await enviarTextoFluxoInstagram(enviador,
            (texto(config.mensagem_listar_agendamentos)||"Escolha o agendamento:")+
            "\n\n"+agendamentos.map((ag,i)=>
              (i+1)+" - "+new Date(ag.inicio_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})
            ).join("\n"));
          enviadas++;
          await aguardar(ctx,exec,estado,no.id,"agenda_selecionar",enviadas);return;
        }else{
          const ag=agendamentos[0];
          estado.agenda={...estado.agenda,agendaId:ag.agenda_id,agendamentoId:ag.id};
          await enviarTextoFluxoInstagram(enviador,texto(config.mensagem_encontrado)||
            "Agendamento encontrado: "+new Date(ag.inicio_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}));
          enviadas++;
          proxima=arestaResultado(edges,"encontrado");
        }
      } else if(no.tipo_no==="agenda_escolher_horario") {
        await enviarTextoFluxoInstagram(enviador,
          textoNo||"Para qual data você gostaria de agendar?");
        enviadas++;
        await aguardar(ctx,exec,estado,no.id,"agenda_data",enviadas);return;
      } else if(no.tipo_no==="agenda_criar_agendamento") {
        if(!estado.agenda?.slot) {
          parcial="A agenda exige escolher um horário antes de criar a reserva.";break;
        }
        const ag=await criarAgendamentoInstagram(operador,estado.agenda,ctx.nomeContato);
        estado.agenda.agendamentoId=ag.agendamentoId;
        Object.assign(vars, variaveisHorarioInstagram(estado.agenda.slot));
        await enviarTextoFluxoInstagram(enviador,
          variaveisTexto(textoNo||"Agendamento confirmado para "+ag.label,vars,ctx.nomeContato));
        enviadas++;
      } else if(no.tipo_no==="agenda_remarcar_agendamento") {
        if(!estado.agenda?.slot||!estado.agenda.agendamentoId) {
          parcial="Para remarcar, selecione um agendamento e um novo horário.";break;
        }
        const label=await remarcarAgendamentoInstagram(operador,estado.agenda);
        Object.assign(vars, variaveisHorarioInstagram(estado.agenda.slot));
        await enviarTextoFluxoInstagram(enviador,
          variaveisTexto(textoNo||"Agendamento remarcado para "+label, vars, ctx.nomeContato));
        enviadas++;
      } else if(no.tipo_no==="agenda_cancelar_agendamento") {
        if(!estado.agenda?.agendamentoId) {
          parcial="Selecione o agendamento a cancelar.";break;
        }
        await cancelarAgendamentoInstagram(operador,estado.agenda);
        await enviarTextoFluxoInstagram(enviador,textoNo||"Seu agendamento foi cancelado.");
        enviadas++;
      } else {
        parcial="O bloco "+no.tipo_no+" ainda não possui executor seguro no Instagram.";break;
      }
      if(enviadas>=LIMITE_MENSAGENS_EVENTO) {
        parcial="Limite de mensagens da execução atingido.";break;
      }
      if(!proxima) {
        const respostas=edges.filter(condicaoExigeResposta);
        if(respostas.length){
          await aguardar(ctx,exec,estado,no.id,"ramo",enviadas);return;
        }
        proxima=edges.length===1 ? edges[0] :
          edges.find((e)=>texto(e.condicao_json?.tipo)==="sempre")||null;
      }
      if(!proxima){if(edges.length)parcial="Não foi possível determinar a próxima conexão.";break}
      if(!grafo.nos.has(proxima.no_destino_id)){parcial="Conexão de destino não encontrada.";break}
      atual=proxima.no_destino_id;
    }
    await finalizar(ctx,exec,estado,enviadas,parcial);
    if(parcial)console.warn("[INSTAGRAM FLUXO] Interrompido com segurança",{
      fluxoId:exec.fluxo_id,motivo:parcial,
    });
  }catch(err){
    const motivo=err instanceof Error?err.message.slice(0,500):"Erro inesperado.";
    await salvarEstado(exec,"falha",exec.no_atual_id,estado,enviadas,motivo);
    console.error("[INSTAGRAM FLUXO] Erro no nó",{fluxoId:exec.fluxo_id,motivo});
  }
}
async function invalidarResposta(ctx:Contexto,exec:Execucao,
  no:No,estado:Estado,textoErro:string) {
  const tentativas=(estado.tentativas||0)+1;
  const config=cfg(no.configuracao_json);
  const limite=Math.max(1,Math.min(6,Number(config.max_tentativas_invalidas||3)));
  const messageCtx=msgCtx(ctx,exec,no.id);
  if(tentativas>=limite) {
    await enviarTextoFluxoInstagram(messageCtx,
      texto(config.mensagem_excesso_tentativas) ||
      "Não consegui compreender sua resposta. Um atendente poderá ajudar.");
    const atribuicao=await transferirConversaInstagram(opCtx(ctx,exec,no.id),config);
    await salvarEstado(exec,"parcial",no.id,estado,1,
      "Tentativas excedidas; direcionado para "+(atribuicao.setorId||"fila geral"));
    return;
  }
  await enviarTextoFluxoInstagram(messageCtx,textoErro);
  await salvarEstado(exec,"aguardando",no.id,{...estado,tentativas},1);
}
export async function retomarFluxoInstagram(evento:EventoInstagram):Promise<boolean> {
  if(!evento.mid)return false;
  const ctx=await carregarContexto(evento);
  if(!ctx)return false;
  const db=getSupabaseAdmin();
  const {data:pendente,error}=await db.from("instagram_fluxo_execucoes")
    .select("id,conversa_id,fluxo_id,no_atual_id,status,estado_json,quantidade_mensagens")
    .eq("empresa_id",EMPRESA).eq("conversa_id",ctx.conversaId)
    .eq("status","aguardando").order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(error)throw error;
  if(!pendente)return false;
  const exec=pendente as Execucao;
  if(!exec.no_atual_id)return false;
  const {data:fluxo}=await db.from("automacao_fluxos")
    .select("id,status,configuracao_json").eq("id",exec.fluxo_id)
    .eq("empresa_id",EMPRESA).maybeSingle();
  if(!fluxo||fluxo.status!=="ativo"||
    !escopoInstagramDoFluxo(fluxo.configuracao_json).includes(evento.integracaoId)) {
    await salvarEstado(exec,"parcial",exec.no_atual_id,cfg(exec.estado_json) as Estado,0,
      "Fluxo desativado ou Instagram removido do escopo.");
    return true;
  }
  // Requisições duplicadas da Meta não podem consumir duas vezes a mesma resposta.
  const {error:claimError}=await db.from("instagram_fluxo_eventos_consumidos").insert({
    empresa_id:EMPRESA,integracao_instagram_id:evento.integracaoId,
    conversa_id:ctx.conversaId,execucao_id:exec.id,mensagem_externa_id:evento.mid,
  });
  if(claimError?.code==="23505")return true;
  if(claimError)throw claimError;
  const {data:claimed,error:lockError}=await db.from("instagram_fluxo_execucoes")
    .update({status:"executando",ultimo_evento_mid:evento.mid,updated_at:new Date().toISOString()})
    .eq("id",exec.id).eq("status","aguardando").select("id").maybeSingle();
  if(lockError)throw lockError;
  if(!claimed)return true;
  const grafo=await obterGrafo(exec.fluxo_id);
  const no=grafo.nos.get(exec.no_atual_id);
  const estado:Estado={...cfg(exec.estado_json) as Estado,
    variaveis:{...(cfg(exec.estado_json).variaveis as Record<string,string>||{})}};
  if(!no){
    await salvarEstado(exec,"parcial",exec.no_atual_id,estado,0,"Nó pendente foi removido.");
    return true;
  }
  const config=cfg(no.configuracao_json);
  const edges=grafo.conexoes.get(no.id)||[];
  const atual=texto(evento.mensagem);
  const tipo=estado.espera;
  const operador=opCtx(ctx,exec,no.id);
  const enviador=msgCtx(ctx,exec,no.id);
  let escolhido:Conexao|null=null;
  try{
    if(tipo==="opcao"){
      const op=opcaoDaRespostaInstagram(opcoesResposta(no),atual,evento.payload);
      if(op) {
        escolhido=arestaResultado(edges,op.valor) ||
          arestaResultado(edges,op.titulo);
        estado.variaveis!.ultima_opcao=op.valor;
      } else {
        // Mesmo mecanismo do fluxo WhatsApp: quando as conexões da pergunta
        // possuem interpretação por IA, texto livre também pode selecionar
        // uma saída sem exigir que o contato digite o número da opção.
        escolhido=await conexaoPelaIA(ctx,exec,no,edges,atual);
        if(!escolhido) {
          await invalidarResposta(ctx,exec,no,estado,
            "Não identifiquei essa opção. Responda com o número, o nome ou descreva o que precisa.");
          return true;
        }
      }
    }else if(tipo==="ia"||tipo==="ramo"){
      escolhido=arestaResultado(edges,evento.payload||atual);
      // Priorizar decisão IA quando as conexões estiverem configuradas para ela.
      const decisao=await conexaoPelaIA(ctx,exec,no,edges,atual);
      if(decisao)escolhido=decisao;
      if(!escolhido){
        await invalidarResposta(ctx,exec,no,estado,
          "Pode explicar de outra forma para eu identificar o próximo atendimento?");
        return true;
      }
    }else if(tipo==="captura"){
      const capturado=await capturarRespostaInstagram(operador,config,atual);
      if(!capturado.valido){
        await invalidarResposta(ctx,exec,no,estado,
          texto(config.mensagem_erro)||"Não reconheci essa informação. Envie novamente.");
        return true;
      }
      estado.variaveis![capturado.chave]=capturado.valor;
      escolhido=arestaResultado(edges,"sempre");
    }else if(tipo==="avaliacao"){
      const avaliacao=await registrarAvaliacaoInstagram(operador,config,atual);
      if(!avaliacao.valido){
        await invalidarResposta(ctx,exec,no,estado,
          texto(config.mensagem_erro)||"Envie uma nota dentro da escala indicada.");
        return true;
      }
      estado.variaveis!.avaliacao_nota=String(avaliacao.nota);
      if(config.solicitar_comentario===true) {
        await enviarTextoFluxoInstagram(enviador,
          texto(config.mensagem_comentario)||"Pode deixar um comentário sobre seu atendimento?");
        await aguardar(ctx,exec,{...estado,avaliacao_id:avaliacao.avaliacaoId},
          no.id,"avaliacao_comentario",1);
        return true;
      }
      escolhido=arestaResultado(edges,"sempre");
    }else if(tipo==="avaliacao_comentario"){
      if(estado.avaliacao_id){
        await db.from("atendimento_avaliacoes").update({comentario:atual.slice(0,3000)})
          .eq("id",estado.avaliacao_id).eq("empresa_id",EMPRESA)
          .eq("contato_id",ctx.contatoId);
      }
      escolhido=arestaResultado(edges,"sempre");
    }else if(tipo==="arquivo"){
      const resultado=await analisarArquivoInstagram(operador,config,evento.anexo||null);
      if(resultado.status==="erro"){
        await invalidarResposta(ctx,exec,no,estado,
          texto(config.mensagem_erro)||resultado.motivo);
        return true;
      }
      estado.variaveis!.analise_arquivo=JSON.stringify(resultado.dados_extraidos);
      escolhido=arestaResultado(edges,resultado.status);
    }else if(tipo==="estoque_termo"){
      if(!atual) {
        await invalidarResposta(ctx,exec,no,estado,"Informe o produto que deseja consultar.");
        return true;
      }
      estado.variaveis!.estoque_termo=atual;
      // Reexecuta o mesmo nó com a busca recém-preenchida.
      const next=await obterGrafo(exec.fluxo_id);
      await executarCaminho(ctx,exec,next,no.id,{...estado,espera:undefined,tentativas:0});
      return true;
    }else if(tipo==="estoque_escolha"){
      const candidatos=estado.estoque_candidatos||[];
      const indice=Number(evento.payload||atual);
      const escolhidoProduto=Number.isInteger(indice) ? candidatos[indice-1] :
        candidatos.find((v)=>normalizar(v.nome)===normalizar(atual));
      if(!escolhidoProduto){
        await invalidarResposta(ctx,exec,no,estado,
          "Informe o número correspondente ao produto escolhido.");
        return true;
      }
      const consulta=await consultarEstoqueInstagram(operador,
        {...config,produto_id:escolhidoProduto.id},"",estado.variaveis!);
      estado.variaveis!.estoque_produto_id=escolhidoProduto.id;
      estado.variaveis!.estoque_produto_nome=escolhidoProduto.nome;
      if(consulta.produto) {
        await enviarTextoFluxoInstagram(enviador,
          consulta.produto.nome+": "+(consulta.produto.preco_formatado||"Preço sob consulta")+
          ". Disponível: "+consulta.quantidade_disponivel);
      }
      escolhido=arestaResultado(edges,consulta.resultado);
    }else if(tipo==="agenda_data"){
      const resultado=await solicitarHorariosInstagram(operador,config,atual,
        estado.agenda?.agendaId);
      if(!resultado.ok){
        await invalidarResposta(ctx,exec,no,estado,resultado.mensagem);
        return true;
      }
      estado.agenda={...(estado.agenda||{}),...resultado.agenda};
      if(resultado.agenda?.data) {
        const [ano,mes,dia]=resultado.agenda.data.split("-");
        estado.variaveis!.agenda_data_nova=dia+"/"+mes+"/"+ano;
        estado.variaveis!.agenda_data=estado.variaveis!.agenda_data_nova;
      }
      await enviarTextoFluxoInstagram(enviador,resultado.mensagem);
      await aguardar(ctx,exec,{...estado,tentativas:0},no.id,"agenda_horario",1);
      return true;
    }else if(tipo==="agenda_horario"){
      const slot=estado.agenda?escolherSlotInstagram(estado.agenda,evento.payload||atual):null;
      if(!slot && !/^\d+$/.test(atual)) {
        const novaData=await solicitarHorariosInstagram(operador,config,atual,estado.agenda?.agendaId);
        if(novaData.ok) {
          estado.agenda={...estado.agenda,...novaData.agenda};
          if(novaData.agenda?.data) {
            const [ano,mes,dia]=novaData.agenda.data.split("-");
            estado.variaveis!.agenda_data_nova=dia+"/"+mes+"/"+ano;
            estado.variaveis!.agenda_data=estado.variaveis!.agenda_data_nova;
          }
          await enviarTextoFluxoInstagram(enviador,novaData.mensagem);
          await aguardar(ctx,exec,{...estado,tentativas:0},no.id,"agenda_horario",1);
          return true;
        }
      }
      if(!slot){
        await invalidarResposta(ctx,exec,no,estado,
          "Selecione o número do horário informado.");
        return true;
      }
      estado.agenda={...estado.agenda!,slot};
      Object.assign(estado.variaveis!, variaveisHorarioInstagram(slot));
      escolhido=arestaResultado(edges,"sempre");
    }else if(tipo==="agenda_selecionar"){
      const agendamentos=JSON.parse(estado.variaveis?.agendamentos_pendentes||"[]") as Array<{
        id:string;agenda_id:string;inicio_at:string;
      }>;
      const indice=Number(atual);
      const ag=Number.isInteger(indice)?agendamentos[indice-1]:null;
      if(!ag){
        await invalidarResposta(ctx,exec,no,estado,"Selecione um número da lista de agendamentos.");
        return true;
      }
      estado.agenda={...estado.agenda,agendaId:ag.agenda_id,agendamentoId:ag.id};
      escolhido=arestaResultado(edges,"encontrado");
    }else{
      await salvarEstado(exec,"parcial",no.id,estado,0,"Tipo de resposta não reconhecido.");
      return true;
    }
    if(!escolhido){
      await finalizar(ctx,exec,estado,0,"O fluxo não possui conexão para essa resposta.");return true;
    }
    await executarCaminho(ctx,exec,grafo,escolhido.no_destino_id,
      {...estado,espera:undefined,tentativas:0});
  }catch(error){
    const motivo=error instanceof Error?error.message.slice(0,500):"Falha inesperada.";
    await salvarEstado(exec,"falha",no.id,estado,0,motivo);
    console.error("[INSTAGRAM FLUXO] Erro ao retomar",{fluxoId:exec.fluxo_id,motivo});
  }
  return true;
}

export async function executarFluxoCompartilhadoInstagram(
  evento:EventoInstagram,
  opcoes:{apenasStoryEspecifico?:boolean}={},
):Promise<boolean> {
  if(!evento.mid||(!evento.mensagem.trim()&&!opcoes.apenasStoryEspecifico))return false;
  if(opcoes.apenasStoryEspecifico&&!evento.storyId&&!evento.storyIds?.length)return false;
  const ctx=await carregarContexto(evento);
  if(!ctx)return false;
  const db=getSupabaseAdmin();
  // Um Story com gatilho explícito pode interromper a execução anterior.
  // Nos demais casos, manter a prioridade das respostas pendentes.
  const {count:pendentes,error:erroPendentes}=await db.from("instagram_fluxo_execucoes")
    .select("id",{count:"exact",head:true})
    .eq("empresa_id",EMPRESA).eq("conversa_id",ctx.conversaId)
    .in("status",["aguardando","executando"]);
  if(erroPendentes)throw erroPendentes;
  if((pendentes||0)>0&&!opcoes.apenasStoryEspecifico){
    // A resposta pode chegar enquanto a execução que enviou a pergunta ainda
    // está concluindo a transição "executando" -> "aguardando". Não descarte
    // esse evento: aguarde a transição curta e entregue a mesma mensagem ao
    // retomador, que mantém o claim por MID e garante consumo único.
    for(let tentativa=0;tentativa<30;tentativa++){
      const retomada=await retomarFluxoInstagram(evento);
      if(retomada)return true;
      const {data:ativa,error:erroAtiva}=await db.from("instagram_fluxo_execucoes")
        .select("status").eq("empresa_id",EMPRESA).eq("conversa_id",ctx.conversaId)
        .in("status",["aguardando","executando"])
        .order("created_at",{ascending:false}).limit(1).maybeSingle();
      if(erroAtiva)throw erroAtiva;
      if(!ativa||ativa.status!=="executando")break;
      await new Promise((resolve)=>setTimeout(resolve,100));
    }
    return true;
  }
  const {data:fluxos,error}=await db.from("automacao_fluxos")
    .select("id,nome,canal,status,fluxo_padrao,configuracao_json")
    .eq("empresa_id",EMPRESA).eq("status","ativo")
    .in("canal",["whatsapp","instagram"])
    .order("created_at",{ascending:true}).limit(250);
  if(error)throw error;
  const elegiveis=((fluxos||[]) as Fluxo[]).filter((f)=>
    escopoInstagramDoFluxo(f.configuracao_json).includes(evento.integracaoId) &&
    fluxoEstaDentroHorarioAtendimento(f.configuracao_json)
  );
  if(!elegiveis.length)return false;
  const {data:gatilhos,error:errog}=await db.from("automacao_gatilhos")
    .select("fluxo_id,tipo_gatilho,valor,condicao,instagram_story_id,instagram_integracao_id")
    .eq("empresa_id",EMPRESA).eq("ativo",true)
    .in("fluxo_id",elegiveis.map((f)=>f.id)).limit(500);
  if(errog)throw errog;
  const selecao=escolherGatilhoInstagram((gatilhos||[]) as Gatilho[],{
    texto:evento.mensagem,integracaoId:evento.integracaoId,storyId:evento.storyId,
    storyIds:evento.storyIds,
  });
  if(opcoes.apenasStoryEspecifico && (!selecao||selecao.prioridade==="palavra")) return false;
  const fluxo=selecao
    ? elegiveis.find((f)=>f.id===selecao.gatilho.fluxo_id)
    : opcoes.apenasStoryEspecifico ? null : elegiveis.find((f)=>f.fluxo_padrao);
  if(!fluxo)return false;
  if(fluxo.configuracao_json?.executar_apenas_uma_vez_por_conversa===true){
    const {count,error:erroRepeticao}=await db.from("instagram_fluxo_execucoes")
      .select("id",{count:"exact",head:true})
      .eq("empresa_id",EMPRESA).eq("conversa_id",ctx.conversaId)
      .eq("fluxo_id",fluxo.id);
    if(erroRepeticao)throw erroRepeticao;
    if((count||0)>0)return true;
  }
  if(opcoes.apenasStoryEspecifico) {
    // Não interromper um fluxo já iniciado por uma retransmissão do mesmo MID.
    const {data:jaIniciado,error:erroDuplicado}=await db
      .from("instagram_fluxo_execucoes").select("id")
      .eq("empresa_id",EMPRESA)
      .eq("integracao_instagram_id",evento.integracaoId)
      .eq("mensagem_externa_id",evento.mid).maybeSingle();
    if(erroDuplicado)throw erroDuplicado;
    if(jaIniciado)return true;

    // Story específico tem precedência inclusive sobre um nó Pergunta aguardando.
    // Finalizar a execução antiga antes de iniciar a nova evita duas esperas.
    const {error:erroInterrupcao}=await db.from("instagram_fluxo_execucoes")
      .update({
        status:"parcial",
        observacao:"Interrompido por gatilho de resposta a Story do Instagram.",
        updated_at:new Date().toISOString(),
      })
      .eq("empresa_id",EMPRESA).eq("conversa_id",ctx.conversaId)
      .eq("integracao_instagram_id",evento.integracaoId)
      .in("status",["aguardando","executando"]);
    if(erroInterrupcao)throw erroInterrupcao;
  }
  await db.from("conversas").update({status:"bot",bot_ativo:true,aguardando_atendente:false,origem_atendimento:"bot",responsavel_id:null,closed_at:null,updated_at:new Date().toISOString()}).eq("id",ctx.conversaId).eq("empresa_id",EMPRESA);
  const {data:registro,error:claimError}=await db.from("instagram_fluxo_execucoes")
    .insert({
      empresa_id:EMPRESA,integracao_instagram_id:evento.integracaoId,
      conversa_id:ctx.conversaId,fluxo_id:fluxo.id,
      mensagem_externa_id:evento.mid,status:"executando",
      estado_json:{variaveis:{},visitas:{}},
    }).select("id,conversa_id,fluxo_id,no_atual_id,status,estado_json,quantidade_mensagens").single();
  if(claimError?.code==="23505")return true;
  if(claimError||!registro)throw claimError||new Error("Falha ao iniciar fluxo Instagram.");
  const exec=registro as Execucao;
  const grafo=await obterGrafo(fluxo.id);
  await executarCaminho(ctx,exec,grafo,grafo.inicio,exec.estado_json||{});
  return true;
}


// Inicia um Fluxo explicitamente selecionado como contingência do agente.
// Diferente do gatilho genérico, respeita o ID e o escopo da configuração.
export async function executarFluxoPorIdInstagram(
  evento:EventoInstagram, fluxoId:string,
):Promise<boolean> {
  if(!evento.mid||!evento.mensagem.trim()||!fluxoId)return false;
  const ctx=await carregarContexto(evento);
  if(!ctx)return false;
  const db=getSupabaseAdmin();
  const {data:fluxo,error}=await db.from("automacao_fluxos")
    .select("id,status,configuracao_json").eq("empresa_id",EMPRESA)
    .eq("id",fluxoId).eq("status","ativo").maybeSingle();
  if(error||!fluxo||!escopoInstagramDoFluxo(fluxo.configuracao_json).includes(evento.integracaoId)||
      !fluxoEstaDentroHorarioAtendimento(fluxo.configuracao_json))return false;
  const {count,error:erroAtivos}=await db.from("instagram_fluxo_execucoes")
    .select("id",{count:"exact",head:true}).eq("empresa_id",EMPRESA)
    .eq("conversa_id",ctx.conversaId).in("status",["aguardando","executando"]);
  if(erroAtivos||(count||0)>0)return false;
  const {data:registro,error:claimError}=await db.from("instagram_fluxo_execucoes").insert({
    empresa_id:EMPRESA,integracao_instagram_id:evento.integracaoId,
    conversa_id:ctx.conversaId,fluxo_id:fluxo.id,
    mensagem_externa_id:evento.mid,status:"executando",
    estado_json:{variaveis:{},visitas:{}},
  }).select("id,conversa_id,fluxo_id,no_atual_id,status,estado_json,quantidade_mensagens").single();
  if(claimError?.code==="23505")return true;
  if(claimError||!registro)throw claimError||new Error("Falha ao iniciar contingência Instagram.");
  const exec=registro as Execucao;
  const grafo=await obterGrafo(fluxo.id);
  await executarCaminho(ctx,exec,grafo,grafo.inicio,exec.estado_json||{});
  return true;
}
