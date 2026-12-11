import type { Edge, Node } from "@xyflow/react";

export const TIPO_NO_CONSULTAR_CLIENTE="consultar_cliente";
export const TIPO_NO_SOLICITAR_COBRANCA="solicitar_cobranca";
export const TIPO_NO_DESBLOQUEIO_CONFIANCA="desbloqueio_confianca";
export const SAIDAS_CLIENTE_INTEGRACAO=[
  {valor:"sucesso",titulo:"Sucesso"},
  {valor:"selecionar_contrato",titulo:"Selecionar contrato"},
  {valor:"falha",titulo:"Falha"},
] as const;
export const SAIDAS_CONSULTAR_CLIENTE=[
  {valor:"sucesso",titulo:"Sucesso"},
  {valor:"falha",titulo:"Falha"},
] as const;

export function ehNoClienteIntegracao(tipo:unknown){
  return tipo===TIPO_NO_CONSULTAR_CLIENTE||tipo===TIPO_NO_SOLICITAR_COBRANCA||tipo===TIPO_NO_DESBLOQUEIO_CONFIANCA;
}
export function saidasClienteIntegracao(tipo:unknown){
  return tipo===TIPO_NO_CONSULTAR_CLIENTE?SAIDAS_CONSULTAR_CLIENTE:SAIDAS_CLIENTE_INTEGRACAO;
}
export function saidaClienteIntegracaoPorValor(valor:unknown,tipo?:unknown){
  return saidasClienteIntegracao(tipo).find(s=>s.valor===String(valor||"").trim())||null;
}
function valorSaida(edge:Edge){return String(((edge.data as any)?.condicao_json||{}).valor||"").trim();}
export function validarNosClienteIntegracaoAntesDeAtivar(nodes:Node[],edges:Edge[]){
  for(const node of nodes){
    const tipo=String(node.data?.tipo_no||"");
    if(!ehNoClienteIntegracao(tipo))continue;
    const titulo=String(node.data?.titulo||"Novo bloco");
    const config=(node.data?.configuracao_json||{}) as Record<string,unknown>;
    if(!String(config.documento||"").trim())return `O bloco "${titulo}" precisa informar o CPF/CNPJ ou uma variável.`;
    if((tipo===TIPO_NO_SOLICITAR_COBRANCA||tipo===TIPO_NO_DESBLOQUEIO_CONFIANCA)&&!String(config.integracao_id||"").trim())return `O bloco "${titulo}" precisa ter uma integração externa selecionada.`;
    const esperadas=saidasClienteIntegracao(tipo);
    const saidas=edges.filter(e=>e.source===node.id);
    if(saidas.length!==esperadas.length)return `O bloco "${titulo}" precisa ter exatamente ${esperadas.length} conexões de saída: ${esperadas.map(s=>s.titulo).join(", ")}.`;
    for(const saida of esperadas){
      const correspondentes=saidas.filter(e=>valorSaida(e)===saida.valor);
      if(correspondentes.length!==1)return `O bloco "${titulo}" precisa ter exatamente uma conexão na saída "${saida.titulo}".`;
      const edge=correspondentes[0];
      if(String((edge.data as any)?.condicao_json?.tipo||"")!=="resposta_igual")return `A saída "${saida.titulo}" do bloco "${titulo}" está inválida.`;
      if(edge.sourceHandle&&String(edge.sourceHandle)!==saida.valor)return `A conexão "${saida.titulo}" do bloco "${titulo}" está ligada ao conector incorreto.`;
    }
  }
  return "";
}
