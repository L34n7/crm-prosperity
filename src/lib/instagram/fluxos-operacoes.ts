import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { resolverAtribuicaoTransferencia } from "@/lib/conversas/resolver-atribuicao-transferencia";
import { validarCaptura } from "@/lib/automacoes/captura-normalizacao";
import { interpretarArquivoComIA } from "@/lib/ia/interpretar-arquivo";
import { consultarEstoqueProduto } from "@/lib/estoque/consultar-estoque-produto";
import { EMPRESA_PILOTO_INSTAGRAM_ID } from "@/lib/instagram/config";
import {
  consultarClienteIntegracaoAgente,
  solicitarCobrancaVencidaMaisAntigaAgente,
} from "@/lib/agentes-ia/ferramentas-negocio";
import { resolverConexaoClientes, prepararSelecaoContratoSgp, solicitarLiberacaoConfiancaSgp } from "@/lib/integracoes/clientes-externos";

export type ContextoOperacoesInstagram = {
  integracaoId: string;
  conversaId: string;
  contatoId: string;
  fluxoId: string;
  noId: string;
  execucaoId: string;
  protocoloId: string | null;
  remetente: string;
};

export async function salvarVariavelInstagram(
  ctx: ContextoOperacoesInstagram, chaveOriginal: string, valor: string,
) {
  const chave = chaveOriginal.trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "")
    .replace(/^variaveis\./i, "").trim().toLowerCase();
  if (!/^[a-z0-9_]{1,100}$/.test(chave)) {
    throw new Error("A variável do nó deve conter somente letras, números ou sublinhado.");
  }
  const db = getSupabaseAdmin();
  const { error } = await db.from("instagram_fluxo_variaveis").upsert({
    empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID,
    contato_id: ctx.contatoId,
    execucao_id: ctx.execucaoId,
    chave,
    valor: valor.slice(0,5000),
    updated_at: new Date().toISOString(),
  }, { onConflict: "empresa_id,contato_id,chave" });
  if (error) throw error;
  if (chave === "nome" || chave === "nome_contato") {
    await db.from("contatos").update({ nome: valor.slice(0,120) })
      .eq("id", ctx.contatoId).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID);
  } else if (chave === "email" || chave === "email_contato") {
    await db.from("contatos").update({ email: valor.slice(0,254) })
      .eq("id", ctx.contatoId).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID);
  }
  return chave;
}

export async function capturarRespostaInstagram(
  ctx: ContextoOperacoesInstagram, configuracao: Record<string, unknown>, resposta: string,
) {
  const tipoConfigurado = String(configuracao.tipo_captura || "texto");
  const result = validarCaptura(tipoConfigurado, resposta);
  if (!result.valido) return { valido: false, valor: "", chave: "" };
  // O editor usa "cpf_cnpj" como captura híbrida, mas a persistência
  // compartilhada do CRM armazena CPF e CNPJ como tipos distintos.
  const tipo = tipoConfigurado === "cpf_cnpj"
    ? (String(result.valorNormalizado || result.valorLimpo).replace(/\D/g, "").length <= 11 ? "cpf" : "cnpj")
    : tipoConfigurado;
  const valor = result.valorFormatado || result.valorLimpo;
  const variavel = String(configuracao.variavel || "").trim()
    .replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "").replace(/^variaveis\./i, "").toLowerCase();
  if (!/^[a-z0-9_]{1,100}$/.test(variavel)) {
    throw new Error("A variável da captura do Instagram não é válida.");
  }
  const db = getSupabaseAdmin();
  const {data: existente, error: consultaError} = await db.from("contato_informacoes_captura")
    .select("id").eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("contato_id", ctx.contatoId).eq("tipo", tipo)
    .eq("valor_normalizado", result.valorNormalizado).eq("ativo", true).maybeSingle();
  if (consultaError) throw consultaError;
  if (!existente) {
    // Mesma tabela consultada em Contatos e em Detalhes da conversa.
    const {error: salvarError} = await db.from("contato_informacoes_captura").insert({
      empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID,
      contato_id: ctx.contatoId,
      tipo,
      nome_campo: "pendente", sequencia: null,
      valor: result.valorLimpo, valor_normalizado: result.valorNormalizado,
      precisao_data: result.precisaoData,
      fluxo_id: ctx.fluxoId, no_id: ctx.noId,
      execucao_id: null, variavel_origem: variavel, ativo: true,
      metadata_json: {
        origem: "fluxo_instagram", canal: "instagram",
        conversa_id: ctx.conversaId, execucao_instagram_id: ctx.execucaoId,
        valor_formatado: result.valorFormatado, formato_data: result.formatoData,
      },
    });
    if (salvarError && salvarError.code !== "23505") throw salvarError;
  }
  await salvarVariavelInstagram(ctx, variavel, valor);
  return { valido: true, valor, chave: variavel };
}

export async function transferirConversaInstagram(
  ctx: ContextoOperacoesInstagram, configuracao: Record<string,unknown>,
) {
  const atribuicao = await resolverAtribuicaoTransferencia({
    empresaId: EMPRESA_PILOTO_INSTAGRAM_ID,
    setorId: String(configuracao.setor_id || "") || null,
    escopoFila: configuracao.escopo_fila,
    estrategia: configuracao.estrategia_transferencia,
    atendenteId: configuracao.atendente_id,
    incluirAdministradores: configuracao.incluir_administradores_distribuicao,
  });
  const db = getSupabaseAdmin();
  const status = atribuicao.responsavelId ? "em_atendimento" : "fila";
  const { data: conversaAtualizada, error } = await db.from("conversas").update({
    status,
    responsavel_id: atribuicao.responsavelId,
    setor_id: atribuicao.setorId,
    escopo_fila: atribuicao.escopoFila,
    aguardando_atendente: !atribuicao.responsavelId,
    bot_ativo: false,
    agente_ia_id: null,
    agente_ia_protocolo_id: null,
    agente_ia_fallback_ativo: false,
    updated_at: new Date().toISOString(),
  }).eq("id", ctx.conversaId).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("integracao_instagram_id", ctx.integracaoId)
    .in("status",["bot","fila","em_atendimento"])
    .select("id")
    .maybeSingle();
  if (error) throw new Error("Não foi possível transferir o atendimento do Instagram.");
  if (!conversaAtualizada) throw new Error("A conversa do Instagram não estava disponível para transferência.");
  return atribuicao;
}

export async function registrarAvaliacaoInstagram(
  ctx: ContextoOperacoesInstagram,
  configuracao: Record<string,unknown>,
  resposta: string,
) {
  const nota = Number(resposta.trim());
  const minimo = Number(configuracao.nota_minima ?? 1);
  const maximo = Number(configuracao.nota_maxima ?? 5);
  if (!Number.isInteger(nota) || nota < minimo || nota > maximo || nota < 0 || nota > 10) {
    return { valido: false, nota: null };
  }
  const db = getSupabaseAdmin();
  const { data: avaliacao, error } = await db.from("atendimento_avaliacoes").insert({
    empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID,
    conversa_id: ctx.conversaId,
    contato_id: ctx.contatoId,
    conversa_protocolo_id: ctx.protocoloId,
    automacao_fluxo_id: ctx.fluxoId,
    automacao_no_id: ctx.noId,
    nota,
    origem: "automacao_instagram",
    metadata_json: { canal: "instagram", execucao_instagram_id: ctx.execucaoId },
  }).select("id").single();
  if (error) throw error;
  return { valido: true, nota, avaliacaoId: avaliacao.id };
}

export async function analisarArquivoInstagram(
  ctx: ContextoOperacoesInstagram,
  configuracao: Record<string,unknown>,
  arquivo: { url: string; tipo: string } | null,
) {
  if (!arquivo?.url || !/^https:\/\//i.test(arquivo.url)) {
    return { sucesso: false, status: "erro" as const, motivo: "Nenhum arquivo válido foi recebido.", dados_extraidos: {} };
  }
  // A Meta entrega arquivos PDF com URL temporária que não necessariamente
  // termina em .pdf (CDN /lookaside). O webhook informa o tipo de anexo.
  const isPdf = arquivo.tipo === "documento";
  const isImage = arquivo.tipo === "imagem";
  // O leitor compartilhado aceita imagens e PDF; arquivos Office passam pelo
  // extrator de documentos do CRM em outra ferramenta, não por input_image.
  if (!isPdf && !isImage) {
    return { sucesso: false, status: "erro" as const, motivo: "Para análise automática, envie uma imagem ou PDF.", dados_extraidos: {} };
  }
  const resultado = await interpretarArquivoComIA({
    instrucao: String(configuracao.instrucao_ia || "Analise o arquivo e informe os dados solicitados."),
    arquivoUrl: arquivo.url,
    mimeType: isPdf ? "application/pdf" : "image/jpeg",
    camposExtracao: Array.isArray(configuracao.campos_extracao)
      ? configuracao.campos_extracao.filter((v): v is string => typeof v === "string")
      : [],
    empresaId: EMPRESA_PILOTO_INSTAGRAM_ID,
    metadata: { canal: "instagram", fluxo_id: ctx.fluxoId, no_id: ctx.noId, execucao_instagram_id: ctx.execucaoId },
  });
  const variavel = String(configuracao.salvar_variavel || "").trim();
  if (variavel && resultado.status !== "erro") {
    await salvarVariavelInstagram(ctx, variavel, JSON.stringify(resultado.dados_extraidos));
  }
  return resultado;
}

export async function consultarEstoqueInstagram(
  ctx: ContextoOperacoesInstagram,
  config: Record<string, unknown>,
  termoRecebido: string,
  vars: Record<string, string>,
) {
  const origem = String(config.origem_produto || "resposta_cliente");
  const termo = origem === "resposta_cliente" ? termoRecebido :
    origem === "variavel" ? String(vars[String(config.variavel_produto || "")] || "") : "";
  const produtoId = String(config.produto_id || vars.estoque_produto_id || "").trim();
  const modo = String(config.pesquisar_por || "automatico");
  const modoPesquisa = (["automatico","nome","codigo_sku","codigo_barras"].includes(modo)
    ? modo : "automatico") as "automatico"|"nome"|"codigo_sku"|"codigo_barras";
  const depositoIds = Array.isArray(config.deposito_ids) ?
    config.deposito_ids.filter((v): v is string => typeof v === "string") : [];
  const resultado = await consultarEstoqueProduto({
    empresaId: EMPRESA_PILOTO_INSTAGRAM_ID,
    termo,
    produtoId: produtoId || undefined,
    modoPesquisa,
    depositoIds,
    usarEmbalagemVenda: config.usar_embalagem_venda !== false,
    limiteCandidatos: Number(config.limite_candidatos || 15),
  });
  const escolhido = resultado.produto;
  if (escolhido) {
    await salvarVariavelInstagram(ctx, "estoque_produto_id", escolhido.id);
    await salvarVariavelInstagram(ctx, "estoque_produto_nome", escolhido.nome);
    await salvarVariavelInstagram(ctx, "estoque_produto_preco", String(escolhido.preco || 0));
    await salvarVariavelInstagram(ctx, "estoque_quantidade_disponivel", String(resultado.quantidade_disponivel));
  }
  return resultado;
}


export async function executarClienteIntegracaoInstagram(
  ctx: ContextoOperacoesInstagram,
  tipo: "consultar_cliente"|"solicitar_cobranca"|"desbloqueio_confianca",
  config: Record<string,unknown>,
  documento: string,
) {
  const integracaoId=String(config.integracao_id||"").trim();
  const doc=documento.replace(/\D/g,"");
  const contratoRaw=String(config.contrato||"").trim();
  const contrato=/^{{[^{}]+}}$/.test(contratoRaw)?"":contratoRaw;
  if(!doc)return {resultado:"falha" as const,error:"CPF/CNPJ não informado."};
  if(tipo==="consultar_cliente"){
    const retorno:any=await consultarClienteIntegracaoAgente(
      EMPRESA_PILOTO_INSTAGRAM_ID,integracaoId,doc,
    );
    if(!retorno?.ok||!retorno.cliente){
      await salvarVariavelInstagram(ctx,"cliente_consulta_resultado","falha");
      await salvarVariavelInstagram(ctx,"cliente_consulta_erro",String(retorno?.error||"Cliente não encontrado."));
      return {resultado:"falha" as const,error:retorno?.error||"Cliente não encontrado."};
    }
    const cliente=retorno.cliente;
    const contratos=(Array.isArray(cliente.contratos)?cliente.contratos:[]).filter((c:any)=>String(c?.id||"").trim()&&!/cancelad|inativ|encerrad|rescind|desativ/i.test(String(c?.status||"")));
    if(contratos.length>1){
      const contratosOpcoes=contratos.map((c:any)=>{
        const detalhes=[c.plano?"Plano: "+c.plano:"",c.endereco?"Endereço: "+c.endereco:"",c.valor!==null&&c.valor!==undefined&&Number.isFinite(Number(c.valor))?"Valor: "+Number(c.valor).toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):"",c.status?"Status: "+c.status:""].filter(Boolean);
        return "Contrato "+String(c.id)+(detalhes.length?"\n"+detalhes.join(" · "):"");
      }).join("\n\n");
      await salvarVariavelInstagram(ctx,"contratos_opcoes",contratosOpcoes);
      await salvarVariavelInstagram(ctx,"contrato_selecionado","");
      await salvarVariavelInstagram(ctx,"cliente_contrato","");
      await salvarVariavelInstagram(ctx,"cliente_consulta_resultado","selecionar_contrato");
      await salvarVariavelInstagram(ctx,"cliente_consulta_erro","");
      return {resultado:"selecionar_contrato" as const,cliente};
    }
    if(contratos.length===1){
      await salvarVariavelInstagram(ctx,"contrato_selecionado",String(contratos[0].id||""));
      await salvarVariavelInstagram(ctx,"cliente_contrato",String(contratos[0].id||""));
    }
    const titulos=Array.isArray(cliente.titulos)?cliente.titulos:[];
    const hoje=new Date().toISOString().slice(0,10);
    const vencidos=titulos.filter((t:any)=>{
      const status=String(t?.status||"").toLowerCase();
      const vencimento=String(t?.vencimento||"").slice(0,10);
      return vencimento&&vencimento<hoje&&!t?.pagamento&&!t?.cancelamento&&
        !/pago|quitad|cancelad|liquidad|baixad/.test(status);
    }).sort((a:any,b:any)=>String(a.vencimento||"").localeCompare(String(b.vencimento||"")));
    const titulo=vencidos[0]||null;
    const valores:Record<string,string>={
      cliente_encontrado:"true",cliente_nome:String(cliente.nome||""),
      cliente_documento:String(cliente.documento||doc),cliente_status:String(cliente.status||""),
      cliente_plano:String(cliente.plano||""),cliente_contrato:String(cliente.contrato||""),
      cliente_titulo_id:String(titulo?.id||""),
      cliente_titulo_valor:String(titulo?.valor_corrigido||titulo?.valor||""),
      cliente_titulo_vencimento:String(titulo?.vencimento||""),
      cliente_titulos_json:JSON.stringify(titulos),cliente_consulta_resultado:"sucesso",
      cliente_consulta_erro:"",
    };
    for(const [chave,valor] of Object.entries(valores))await salvarVariavelInstagram(ctx,chave,valor);
    return {resultado:"sucesso" as const,cliente};
  }
  if(tipo==="desbloqueio_confianca"){try{const conexao=await resolverConexaoClientes(EMPRESA_PILOTO_INSTAGRAM_ID,integracaoId);const selecao=await prepararSelecaoContratoSgp(conexao,doc,contrato);if(selecao.requerSelecao){await salvarVariavelInstagram(ctx,"contratos_opcoes",selecao.contratosOpcoes);await salvarVariavelInstagram(ctx,"contrato_selecionado","");return {resultado:"selecionar_contrato" as const,error:"Selecione o contrato para continuar."};}const l=await solicitarLiberacaoConfiancaSgp(conexao,doc,selecao.contrato?.id||contrato);const valores={desbloqueio_liberado:l.liberado?"true":"false",desbloqueio_cliente:l.cliente_nome,desbloqueio_contrato:l.contrato,desbloqueio_protocolo:l.protocolo,desbloqueio_dias:l.liberado_dias===null?"":String(l.liberado_dias),desbloqueio_mensagem:l.mensagem,desbloqueio_retorno_sgp_json:JSON.stringify(l.resposta_sgp_json??null),desbloqueio_resultado:l.liberado?"sucesso":"falha",desbloqueio_erro:l.liberado?"":l.mensagem};for(const [chave,valor] of Object.entries(valores))await salvarVariavelInstagram(ctx,chave,valor);return l.liberado?{resultado:"sucesso" as const,liberacao:l}:{resultado:"falha" as const,code:"LIBERACAO_RECUSADA",error:l.mensagem,liberacao:l};}catch(error){const m=error instanceof Error?error.message:"Falha ao solicitar desbloqueio.";await salvarVariavelInstagram(ctx,"desbloqueio_resultado","falha");await salvarVariavelInstagram(ctx,"desbloqueio_erro",m);return {resultado:"falha" as const,error:m};}}
  const retorno:any=await solicitarCobrancaVencidaMaisAntigaAgente(
    EMPRESA_PILOTO_INSTAGRAM_ID,integracaoId,doc,contrato,
  );
  if(retorno?.code==="CONTRATO_OBRIGATORIO"){
    const contratos=Array.isArray(retorno?.contratos)?retorno.contratos:[];
    const opcoes=contratos.map((c:any)=>{const detalhes=[c.plano?"Plano: "+c.plano:"",c.endereco?"Endereço: "+c.endereco:"",c.valor!==null&&c.valor!==undefined?Number(c.valor).toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):"",c.status?"Status: "+c.status:""].filter(Boolean);return "Contrato "+String(c.id)+(detalhes.length?"\n"+detalhes.join(" · "):"");}).join("\n\n");
    await salvarVariavelInstagram(ctx,"contratos_opcoes",opcoes);await salvarVariavelInstagram(ctx,"contrato_selecionado","");await salvarVariavelInstagram(ctx,"cobranca_resultado","selecionar_contrato");return {resultado:"selecionar_contrato" as const,error:retorno.error};
  }
  if(!retorno?.ok||!retorno.cobranca){
    await salvarVariavelInstagram(ctx,"cobranca_resultado","falha");
    await salvarVariavelInstagram(ctx,"cobranca_erro",String(retorno?.error||"Não foi possível gerar a cobrança."));
    return {resultado:"falha" as const,error:retorno?.error||"Não foi possível gerar a cobrança."};
  }
  const cobranca=retorno.cobranca,titulo=retorno.titulo_selecionado||{};
  await salvarVariavelInstagram(ctx,"cobranca_cliente",String(retorno.cliente_nome||""));
  const valorNumero=Number(titulo.valor_corrigido||cobranca.valor||titulo.valor||0);
  const valorComercial=Number.isFinite(valorNumero)&&valorNumero>0
    ?valorNumero.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2}):"";
  const vencimento=String(titulo.vencimento||cobranca.vencimento||"");
  const [ano,mes,dia]=vencimento.split("-");
  const vencimentoComercial=ano&&mes&&dia?`${dia}/${mes}/${ano}`:vencimento;
  const valores:Record<string,string>={
    cobranca_pix:String(cobranca.pix_copia_cola||""),
    cobranca_boleto:String(cobranca.link||""),
    cobranca_linha_digitavel:String(cobranca.linha_digitavel||""),
    cobranca_codigo_barras:String(cobranca.codigo_barras||""),
    cobranca_valor:valorComercial,
    cobranca_vencimento:vencimentoComercial,
    cobranca_protocolo:String(cobranca.protocolo||""),
    cobranca_titulo_id:String(titulo.id||cobranca.titulo_externo_id||""),
    cobranca_quantidade_vencidas:String(retorno.quantidade_vencidas||1),
    contrato_selecionado:String(retorno.contrato_selecionado||cobranca.contrato||contrato||""),
    cobranca_resultado:"sucesso",cobranca_erro:"",
  };
  for(const [chave,valor] of Object.entries(valores))await salvarVariavelInstagram(ctx,chave,valor);
  return {resultado:"sucesso" as const,cobranca,titulo};
}
