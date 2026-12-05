import type { Edge, Node } from "@xyflow/react";

export const TIPO_NO_CONSULTAR_CLIENTE="consultar_cliente";
export const TIPO_NO_SOLICITAR_COBRANCA="solicitar_cobranca";
export const SAIDAS_CLIENTE_INTEGRACAO=[
  {valor:"sucesso",titulo:"Sucesso"},
  {valor:"falha",titulo:"Falha"},
] as const;

export function ehNoClienteIntegracao(tipo:unknown){
  return tipo===TIPO_NO_CONSULTAR_CLIENTE||tipo===TIPO_NO_SOLICITAR_COBRANCA;
}
export function saidaClienteIntegracaoPorValor(valor:unknown){
  return SAIDAS_CLIENTE_INTEGRACAO.find(s=>s.valor===String(valor||"").trim())||null;
}
function valorSaida(edge:Edge){return String(((edge.data as any)?.condicao_json||{}).valor||"").trim();}
export function validarNosClienteIntegracaoAntesDeAtivar(nodes:Node[],edges:Edge[]){
  for(const node of nodes){
    const tipo=String(node.data?.tipo_no||"");
    if(!ehNoClienteIntegracao(tipo))continue;
    const titulo=String(node.data?.titulo||"Novo bloco");
    const config=(node.data?.configuracao_json||{}) as Record<string,unknown>;
    if(!String(config.documento||"").trim())return `O bloco "${titulo}" precisa informar o CPF/CNPJ ou uma variável.`;
    if(tipo===TIPO_NO_SOLICITAR_COBRANCA&&!String(config.integracao_id||"").trim())return `O bloco "${titulo}" precisa ter uma integração externa selecionada.`;
    if(tipo===TIPO_NO_SOLICITAR_COBRANCA&&!String(config.titulo_externo_id||"").trim())return `O bloco "${titulo}" precisa informar o ID do título.`;
    const saidas=edges.filter(e=>e.source===node.id);
    if(saidas.length!==2)return `O bloco "${titulo}" precisa ter exatamente 2 conexões de saída: Sucesso e Falha.`;
    for(const saida of SAIDAS_CLIENTE_INTEGRACAO){
      const correspondentes=saidas.filter(e=>valorSaida(e)===saida.valor);
      if(correspondentes.length!==1)return `O bloco "${titulo}" precisa ter exatamente uma conexão na saída "${saida.titulo}".`;
      const edge=correspondentes[0];
      if(String((edge.data as any)?.condicao_json?.tipo||"")!=="resposta_igual")return `A saída "${saida.titulo}" do bloco "${titulo}" está inválida.`;
      if(edge.sourceHandle&&String(edge.sourceHandle)!==saida.valor)return `A conexão "${saida.titulo}" do bloco "${titulo}" está ligada ao conector incorreto.`;
    }
  }
  return "";
}
