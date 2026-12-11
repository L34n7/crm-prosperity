import crypto from "node:crypto";
import { statusConfiguracaoCotacao, listarPlanosEmpresa } from "@/lib/cotacoes-veiculares/configuracao";
import {
  codigosPlanosFerramentaCotacao,
  planosPermitidosFerramentaCotacao,
} from "@/lib/cotacoes-veiculares/planos-ferramenta";
import { USOS_VEICULO, motorizacaoDaFipe, type UsoVeiculo } from "@/lib/cotacoes-veiculares/comercial";
import { encontrarVeiculoFipe, listarMarcasFipe, ErroIdentificacaoVersaoFipe, ErroConsultaFipe, type TipoFipe } from "@/lib/cotacoes-veiculares/fipe";
import {ErroIdentificacaoModeloFipe} from "@/lib/cotacoes-veiculares/erros-identificacao";
import {registrarConsultaFipe} from "@/lib/cotacoes-veiculares/classificacao";
import {usoComercialInferivelFipe} from "@/lib/cotacoes-veiculares/uso-automatico";
import {identificarMarcaFipe} from "@/lib/cotacoes-veiculares/identificacao";
import {marcaDeclaradaNoPedido,grafiaProximaMarcaNoPedido,marcaCorrigidaConfereComCatalogoFipe,ErroMarcaNaoEncontradaFipe} from "@/lib/cotacoes-veiculares/resolver-marca";
import {descricaoLegivelFipe} from "@/lib/cotacoes-veiculares/orientacao-versoes";
import { salvarCotacaoPlanos } from "@/lib/cotacoes-veiculares/servico";
import {formatarPropostaVeicular,dividirPropostaWhatsApp} from "@/lib/cotacoes-veiculares/formatar-proposta";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { ferramentaPermitidaParaNicho } from "./ferramentas-por-nicho";
import { carregarNichoEmpresa } from "./nicho-empresa";
import { resolverConexaoClientes,buscarClientesIntegracao,importarClientes,solicitarSegundaViaSgp,prepararSelecaoContratoSgp,solicitarLiberacaoConfiancaSgp,type ClienteExterno } from "@/lib/integracoes/clientes-externos";

const supabaseAdmin = getSupabaseAdmin();

export const TIPOS_FERRAMENTAS_NEGOCIO = [
  "consultar_produtos_estoque",
  "informar_valor_produto",
  "consultar_servicos",
  "consultar_imoveis",
  "gerar_cotacao_veicular",
  "registrar_interesse_preferencia",
  "realizar_venda",
  "consultar_cliente_integracao",
  "solicitar_cobranca_integracao",
  "desbloqueio_confianca_integracao",
] as const;

export type TipoFerramentaNegocio = (typeof TIPOS_FERRAMENTAS_NEGOCIO)[number];
export type HistoricoNegocio = { role: "user" | "assistant"; content: string };
export type ItemVendaAgente = { estoque_item_id: string; quantidade: number };

type ProdutoEstoque = {
  id: string;
  nome: string;
  sku: string | null;
  codigo: string | null;
  codigo_barras: string | null;
  descricao: string | null;
  unidade: string;
  saldo_disponivel: number;
  rank: number;
};

type ProdutoValor = {
  id: string;
  nome: string;
  sku: string | null;
  codigo: string | null;
  unidade: string;
  preco_venda: number | null;
  rank: number;
};

type Servico = {
  id: string;
  nome: string;
  codigo: string | null;
  categoria: string | null;
  descricao: string | null;
  unidade: string | null;
  preco: number | null;
  duracao_minutos: number | null;
  rank: number;
};

type Imovel = {
  id: string;
  titulo: string;
  codigo: string | null;
  tipo: string | null;
  finalidade: string | null;
  valor: number | null;
  valor_condominio: number | null;
  valor_iptu: number | null;
  bairro: string | null;
  cidade: string | null;
  estado: string | null;
  quartos: number | null;
  suites: number | null;
  banheiros: number | null;
  vagas: number | null;
  area_m2: number | null;
  descricao: string | null;
  caracteristicas: string | null;
  fotos: unknown[];
  rank: number;
};

export type PreconsultaNegocio = {
  relevante: boolean;
  consulta: string;
  blocos: string[];
  resultados: Array<{ ferramenta: TipoFerramentaNegocio; dados: unknown[] }>;
  produtosAutorizados: Set<string>;
  confirmacaoVenda: boolean;
};

function textoCurto(valor: unknown, limite: number) {
  return String(valor ?? "").trim().replace(/\s+/g, " ").slice(0, limite);
}

export function normalizarTextoNegocio(valor: unknown) {
  return String(valor ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function ehConfirmacaoCurtaVenda(valor: unknown) {
  const texto = normalizarTextoNegocio(valor).replace(/[.!?]+$/g, "");
  return /^(sim|sim quero|quero|quero sim|pode|pode sim|pode fechar|fecha|fechado|confirmo|confirmado|vou levar|eu quero|compro|pode fazer|pode gerar|pode reservar|separa pra mim|separe pra mim)$/.test(texto);
}

function possuiIntencaoDiretaVenda(valor: unknown) {
  const texto = normalizarTextoNegocio(valor);
  return /\b(quero comprar|vou levar|eu levo|compro|fechar (?:a )?compra|fechar (?:o )?pedido|pode fechar|pode gerar (?:o )?pedido|pode reservar|separa pra mim|separe pra mim|me ve|me vê)\b/.test(texto) || /\bquero\s+\d+(?:[,.]\d+)?\b/.test(texto);
}

function historicoTemContextoVenda(historico: HistoricoNegocio[]) {
  return historico.slice(-5).some((item) => {
    const texto = normalizarTextoNegocio(item.content);
    return item.role === "assistant"
      ? /\b(r\$|preco|valor|produto|unidade|comprar|pedido|fechar|levar|reservar)\b/.test(texto)
      : /\b(produto|comprar|compra|levar|pedido|quantidade|unidade|preco|valor|r\$)\b/.test(texto);
  });
}

export function confirmacaoVendaPeloHistorico(mensagem: string, historico: HistoricoNegocio[]) {
  if (possuiIntencaoDiretaVenda(mensagem)) return true;
  return ehConfirmacaoCurtaVenda(mensagem) && historicoTemContextoVenda(historico);
}

function consultaParaNegocio(mensagem: string, historico: HistoricoNegocio[]) {
  if (!ehConfirmacaoCurtaVenda(mensagem)) return textoCurto(mensagem, 180);
  const anterior = [...historico].reverse().find(
    (item) => item.role === "user" && !ehConfirmacaoCurtaVenda(item.content) && textoCurto(item.content, 180).length >= 3
  );
  return textoCurto(anterior?.content || mensagem, 180);
}

export async function carregarFerramentasNegocioAtivas(empresaId: string, agenteId: string) {
  const [consultaFerramentas, nicho] = await Promise.all([
    supabaseAdmin
      .from("agente_ia_ferramentas")
      .select("tipo, config_json")
      .eq("empresa_id", empresaId)
      .eq("agente_id", agenteId)
      .eq("ativo", true)
      .in("tipo", [...TIPOS_FERRAMENTAS_NEGOCIO]),
    carregarNichoEmpresa(empresaId),
  ]);
  const { data, error } = consultaFerramentas;
  if (error) throw new Error(error.message);

  const mapa = new Map<TipoFerramentaNegocio, Record<string, unknown>>();
  for (const item of data || []) {
    const tipo = String(item.tipo || "") as TipoFerramentaNegocio;
    if (
      (TIPOS_FERRAMENTAS_NEGOCIO as readonly string[]).includes(tipo) &&
      ferramentaPermitidaParaNicho(tipo, nicho)
    ) {
      mapa.set(tipo, (item.config_json || {}) as Record<string, unknown>);
    }
  }
  if (mapa.has("gerar_cotacao_veicular")) {
    const config=mapa.get("gerar_cotacao_veicular")||{};
    const selecionados=codigosPlanosFerramentaCotacao(config);
    const status=await statusConfiguracaoCotacao(empresaId,selecionados);
    if(!status.pronta)mapa.delete("gerar_cotacao_veicular");
  }
  return mapa;
}

export async function consultarProdutosEstoque(empresaId: string, consulta: string): Promise<ProdutoEstoque[]> {
  const { data, error } = await supabaseAdmin.rpc("agente_ia_consultar_produtos_estoque", {
    p_empresa_id: empresaId,
    p_consulta: textoCurto(consulta, 180),
    p_limite: 5,
  });
  if (error) throw new Error(error.message);
  return (data || []).slice(0, 5).map((item: any): ProdutoEstoque => ({
    id: String(item.id),
    nome: textoCurto(item.nome, 160),
    sku: textoCurto(item.sku, 80) || null,
    codigo: textoCurto(item.codigo, 80) || null,
    codigo_barras: textoCurto(item.codigo_barras, 80) || null,
    descricao: textoCurto(item.descricao, 400) || null,
    unidade: textoCurto(item.unidade, 30) || "un",
    saldo_disponivel: Number(item.saldo_disponivel || 0),
    rank: Number(item.rank || 0),
  }));
}

export async function informarValorProduto(empresaId: string, consulta: string): Promise<ProdutoValor[]> {
  const { data, error } = await supabaseAdmin.rpc("agente_ia_informar_valor_produto", {
    p_empresa_id: empresaId,
    p_consulta: textoCurto(consulta, 180),
    p_limite: 5,
  });
  if (error) throw new Error(error.message);
  return (data || []).slice(0, 5).map((item: any): ProdutoValor => ({
    id: String(item.id),
    nome: textoCurto(item.nome, 160),
    sku: textoCurto(item.sku, 80) || null,
    codigo: textoCurto(item.codigo, 80) || null,
    unidade: textoCurto(item.unidade, 30) || "un",
    preco_venda: item.preco_venda === null || item.preco_venda === undefined ? null : Number(item.preco_venda),
    rank: Number(item.rank || 0),
  }));
}

export async function consultarServicos(empresaId: string, consulta: string): Promise<Servico[]> {
  const { data, error } = await supabaseAdmin.rpc("agente_ia_consultar_servicos", {
    p_empresa_id: empresaId,
    p_consulta: textoCurto(consulta, 180),
    p_limite: 5,
  });
  if (error) throw new Error(error.message);
  return (data || []).slice(0, 5).map((item: any): Servico => ({
    id: String(item.id),
    nome: textoCurto(item.nome, 160),
    codigo: textoCurto(item.codigo, 80) || null,
    categoria: textoCurto(item.categoria, 100) || null,
    descricao: textoCurto(item.descricao, 450) || null,
    unidade: textoCurto(item.unidade, 30) || null,
    preco: item.preco === null || item.preco === undefined ? null : Number(item.preco),
    duracao_minutos: item.duracao_minutos === null || item.duracao_minutos === undefined ? null : Number(item.duracao_minutos),
    rank: Number(item.rank || 0),
  }));
}

export async function consultarImoveis(
  empresaId: string,
  filtros: {
    consulta?: string | null;
    finalidade?: string | null;
    cidade?: string | null;
    bairro?: string | null;
    valor_maximo?: number | null;
    quartos_minimos?: number | null;
    vagas_minimas?: number | null;
  }
): Promise<Imovel[]> {
  const { data, error } = await supabaseAdmin.rpc("agente_ia_consultar_imoveis", {
    p_empresa_id: empresaId,
    p_consulta: textoCurto(filtros.consulta, 180) || null,
    p_finalidade: textoCurto(filtros.finalidade, 40) || null,
    p_cidade: textoCurto(filtros.cidade, 100) || null,
    p_bairro: textoCurto(filtros.bairro, 100) || null,
    p_valor_maximo: Number.isFinite(Number(filtros.valor_maximo)) && Number(filtros.valor_maximo) > 0 ? Number(filtros.valor_maximo) : null,
    p_quartos_minimos: Number.isFinite(Number(filtros.quartos_minimos)) && Number(filtros.quartos_minimos) > 0 ? Math.floor(Number(filtros.quartos_minimos)) : null,
    p_vagas_minimas: Number.isFinite(Number(filtros.vagas_minimas)) && Number(filtros.vagas_minimas) > 0 ? Math.floor(Number(filtros.vagas_minimas)) : null,
    p_limite: 5,
  });
  if (error) throw new Error(error.message);

  return (data || []).slice(0, 5).map((item: any): Imovel => ({
    id: String(item.id),
    titulo: textoCurto(item.titulo, 180),
    codigo: textoCurto(item.codigo, 80) || null,
    tipo: textoCurto(item.tipo, 80) || null,
    finalidade: textoCurto(item.finalidade, 50) || null,
    valor: item.valor === null || item.valor === undefined ? null : Number(item.valor),
    valor_condominio: item.valor_condominio === null || item.valor_condominio === undefined ? null : Number(item.valor_condominio),
    valor_iptu: item.valor_iptu === null || item.valor_iptu === undefined ? null : Number(item.valor_iptu),
    bairro: textoCurto(item.bairro, 100) || null,
    cidade: textoCurto(item.cidade, 100) || null,
    estado: textoCurto(item.estado, 40) || null,
    quartos: item.quartos === null || item.quartos === undefined ? null : Number(item.quartos),
    suites: item.suites === null || item.suites === undefined ? null : Number(item.suites),
    banheiros: item.banheiros === null || item.banheiros === undefined ? null : Number(item.banheiros),
    vagas: item.vagas === null || item.vagas === undefined ? null : Number(item.vagas),
    area_m2: item.area_m2 === null || item.area_m2 === undefined ? null : Number(item.area_m2),
    descricao: textoCurto(item.descricao, 500) || null,
    caracteristicas: item.caracteristicas && typeof item.caracteristicas === "object" ? JSON.stringify(item.caracteristicas).slice(0, 600) : null,
    fotos: Array.isArray(item.fotos) ? item.fotos.slice(0, 4) : [],
    rank: Number(item.rank || 0),
  }));
}

function formatarDinheiro(valor: unknown) {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return "não informado";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(numero);
}

function blocoProdutos(produtos: ProdutoEstoque[]) {
  if (!produtos.length) return "PRODUTOS/ESTOQUE: nenhum produto compatível encontrado.";
  return `PRODUTOS/ESTOQUE ATUAIS:\n${produtos.map((item: ProdutoEstoque) => `- id=${item.id}; ${item.nome}; saldo disponível=${item.saldo_disponivel} ${item.unidade}${item.sku ? `; SKU=${item.sku}` : ""}${item.descricao ? `; ${item.descricao}` : ""}`).join("\n")}`;
}

function blocoValores(produtos: ProdutoValor[]) {
  if (!produtos.length) return "VALORES DE PRODUTOS: nenhum produto compatível encontrado.";
  return `PREÇOS DE VENDA ATUAIS:\n${produtos.map((item: ProdutoValor) => `- id=${item.id}; ${item.nome}; preço=${item.preco_venda === null ? "não cadastrado" : formatarDinheiro(item.preco_venda)}; unidade=${item.unidade}`).join("\n")}`;
}

function blocoServicos(servicos: Servico[]) {
  if (!servicos.length) return "SERVIÇOS: nenhum serviço compatível encontrado.";
  return `SERVIÇOS ATUAIS:\n${servicos.map((item: Servico) => `- ${item.nome}${item.preco === null ? "" : `; preço=${formatarDinheiro(item.preco)}`}${item.duracao_minutos ? `; duração=${item.duracao_minutos} min` : ""}${item.descricao ? `; ${item.descricao}` : ""}`).join("\n")}`;
}

function blocoImoveis(imoveis: Imovel[]) {
  if (!imoveis.length) return "IMÓVEIS: nenhum imóvel disponível compatível encontrado.";
  return `IMÓVEIS DISPONÍVEIS:\n${imoveis.map((item: Imovel) => `- id=${item.id}; ${item.titulo}${item.codigo ? `; código=${item.codigo}` : ""}${item.finalidade ? `; finalidade=${item.finalidade}` : ""}${item.valor === null ? "" : `; valor=${formatarDinheiro(item.valor)}`}${item.bairro ? `; bairro=${item.bairro}` : ""}${item.cidade ? `; cidade=${item.cidade}` : ""}${item.quartos !== null ? `; quartos=${item.quartos}` : ""}${item.vagas !== null ? `; vagas=${item.vagas}` : ""}${item.descricao ? `; ${item.descricao}` : ""}`).join("\n")}`;
}

function resumoClienteIntegrado(cliente:ClienteExterno){
  return {id_externo:cliente.id,nome:cliente.nome,documento:cliente.documento,status:cliente.status,plano:cliente.plano,contrato:cliente.contrato,
    contratos:cliente.contratosDetalhes,titulos:(cliente.titulos||[]).map(t=>({id:t.id,contrato:t.contrato,documento:t.documento,status:t.status,vencimento:t.vencimento,pagamento:t.pagamento,valor:t.valor,valor_corrigido:t.corrigido,juros:t.juros,multa:t.multa,portador:t.portador}))};
}
export async function consultarClienteIntegracaoAgente(empresaId:string,integracaoId:string,documento:string){
  const doc=String(documento||"").replace(/\D/g,"");
  if(![11,14].includes(doc.length))return {ok:false,code:"DOCUMENTO_OBRIGATORIO",error:"Informe o CPF ou CNPJ do cliente."};
  if(!integracaoId){
    const {data,error}=await supabaseAdmin.from("pessoas")
      .select("id,nome,nome_social,razao_social,cpf_cnpj,email,status,interesse,telefone:pessoas_telefones(numero)")
      .eq("empresa_id",empresaId).eq("cpf_cnpj",doc).limit(2);
    if(error)throw new Error(error.message);
    if(!data?.length)return {ok:false,code:"CLIENTE_NAO_ENCONTRADO",error:"Cliente não encontrado no CRM."};
    if(data.length>1)return {ok:false,code:"CLIENTE_AMBIGUO",error:"Existe mais de um cadastro no CRM para o documento informado."};
    const pessoa=data[0];
    return {ok:true,origem:"crm",integracao_id:null,integracao_nome:null,cliente:{id:pessoa.id,nome:pessoa.nome_social||pessoa.nome||pessoa.razao_social||"Cliente",documento:pessoa.cpf_cnpj,email:pessoa.email,status:pessoa.status,interesse:pessoa.interesse,telefones:pessoa.telefone||[]}};
  }
  const conexao=await resolverConexaoClientes(empresaId,integracaoId);
  const encontrados=await buscarClientesIntegracao(conexao,doc);
  if(!encontrados.length)return {ok:false,code:"CLIENTE_NAO_ENCONTRADO",error:"Cliente não encontrado no sistema integrado."};
  if(encontrados.length>1)return {ok:false,code:"CLIENTE_AMBIGUO",error:"O sistema integrado retornou mais de um cliente para o documento informado."};
  const cliente=encontrados[0];const importacao=await importarClientes(empresaId,conexao.id,[cliente]);
  return {ok:true,origem:"integracao_externa",integracao_id:conexao.id,integracao_nome:conexao.nome,cliente:resumoClienteIntegrado(cliente),sincronizacao:importacao};
}
export async function solicitarCobrancaIntegracaoAgente(empresaId:string,integracaoId:string,documento:string,tituloExternoId:string){
  if(!integracaoId)return {ok:false,code:"INTEGRACAO_OBRIGATORIA",error:"Selecione uma integração externa na configuração da ferramenta Solicitar cobrança."};
  const consulta=await consultarClienteIntegracaoAgente(empresaId,integracaoId,documento);
  if(!consulta.ok||!("cliente" in consulta))return consulta;
  const conexao=await resolverConexaoClientes(empresaId,integracaoId);
  const encontrados=await buscarClientesIntegracao(conexao,String(documento).replace(/\D/g,""));
  const cliente=encontrados[0];
  const referenciaTitulo=String(tituloExternoId||"").trim();
  const referenciaData=referenciaTitulo.match(/^(\\d{1,2})[\\/.](\\d{1,2})[\\/.](\\d{4})$/);
  const vencimentoReferencia=referenciaData
    ? `${referenciaData[3]}-${referenciaData[2].padStart(2,"0")}-${referenciaData[1].padStart(2,"0")}`
    : "";
  const titulo=(cliente?.titulos||[]).find(t=>
    t.id===referenciaTitulo ||
    (Boolean(vencimentoReferencia) && String(t.vencimento||"").slice(0,10)===vencimentoReferencia)
  );
  if(!titulo)return {ok:false,code:"TITULO_NAO_ENCONTRADO",error:"A fatura informada não está disponível após atualizar o cliente. Consulte o cliente novamente."};
  const status=normalizarTextoNegocio(titulo.status);
  if(titulo.cancelamento||titulo.pagamento||/pago|paga|quitad|liquidad|baixad|cancelad/.test(status))return {ok:false,code:"TITULO_NAO_ABERTO",error:"A fatura selecionada não está mais em aberto."};
  const cobranca=await solicitarSegundaViaSgp(conexao,{contrato:titulo.contrato,tituloExternoId:titulo.id});const solicitadaEm=new Date().toISOString();
  const {data:registro}=await supabaseAdmin.from("integracao_clientes_titulos").select("id,dados").eq("empresa_id",empresaId).eq("integracao_id",conexao.id).eq("titulo_externo_id",titulo.id).maybeSingle();
  if(registro)await supabaseAdmin.from("integracao_clientes_titulos").update({dados:{...(registro.dados||{}),cobranca_solicitada_em:solicitadaEm,cobranca:{titulo_externo_id:cobranca.titulo_externo_id,protocolo:cobranca.protocolo,valor:cobranca.valor,vencimento:cobranca.vencimento,pix_copia_cola:cobranca.pix_copia_cola,linha_digitavel:cobranca.linha_digitavel,codigo_barras:cobranca.codigo_barras,link:cobranca.link}}}).eq("empresa_id",empresaId).eq("id",registro.id);
  return {ok:true,integracao_id:conexao.id,integracao_nome:conexao.nome,cliente:consulta.cliente,cobranca:{...cobranca,solicitada_em:solicitadaEm}};
}

export async function solicitarCobrancaVencidaMaisAntigaAgente(
  empresaId:string,integracaoId:string,documento:string,contratoInformado:string="",
){
  if(!integracaoId)return {ok:false,code:"INTEGRACAO_OBRIGATORIA",error:"Selecione uma integração externa na configuração da ferramenta Solicitar cobrança."};
  const consulta=await consultarClienteIntegracaoAgente(empresaId,integracaoId,documento);
  if(!consulta.ok||!("cliente" in consulta))return consulta;
  const clienteConsulta = consulta.cliente as { titulos?: any[]; contratos?: Array<{id?:string;plano?:string;status?:string;endereco?:string;valor?:number|null}> };
  const contratos=Array.isArray(clienteConsulta.contratos)?clienteConsulta.contratos.filter(c=>String(c?.id||"").trim()):[];
  const contratoSolicitado=String(contratoInformado||"").trim();
  if(!contratoSolicitado&&contratos.length>1)return {ok:false,code:"CONTRATO_OBRIGATORIO",error:"O cliente possui mais de um contrato. Consulte o cliente e selecione o contrato antes de solicitar a cobrança.",contratos};
  const contratoEfetivo=contratoSolicitado||(contratos.length===1?String(contratos[0].id||""):"");
  if(contratoSolicitado&&!contratos.some(c=>String(c.id||"")===contratoSolicitado))return {ok:false,code:"CONTRATO_INVALIDO",error:"O contrato informado não pertence ao CPF/CNPJ consultado.",contratos};
  const titulos=Array.isArray(clienteConsulta.titulos)?clienteConsulta.titulos:[];
  const hoje=new Date().toISOString().slice(0,10);
  const vencidos=titulos
    .filter((titulo:any)=>{
      const status=normalizarTextoNegocio(titulo?.status);
      const vencimento=String(titulo?.vencimento||"").slice(0,10);
      return Boolean(vencimento) && vencimento<hoje &&
        (!contratoEfetivo || String(titulo?.contrato||"")===contratoEfetivo) &&
        !titulo?.pagamento &&
        !/pago|paga|quitad|liquidad|baixad|cancelad/.test(status);
    })
    .sort((a:any,b:any)=>String(a.vencimento||"").localeCompare(String(b.vencimento||"")));
  const abertos=titulos.filter((titulo:any)=>{const status=normalizarTextoNegocio(titulo?.status);return (!contratoEfetivo||String(titulo?.contrato||"")===contratoEfetivo)&&!titulo?.pagamento&&!titulo?.cancelamento&&!/pago|paga|quitad|liquidad|baixad|cancelad/.test(status);}).sort((a:any,b:any)=>String(a.vencimento||"").localeCompare(String(b.vencimento||"")));
  const futuros=abertos.filter((titulo:any)=>String(titulo?.vencimento||"").slice(0,10)>=hoje);
  const titulo=vencidos[0]||futuros[0];
  if(!titulo)return {ok:false,code:"SEM_COBRANCA_ABERTA",error:"Não há cobrança em aberto para emitir segunda via.",cliente:consulta.cliente};
  const resultado=await solicitarCobrancaIntegracaoAgente(
    empresaId,integracaoId,documento,String(titulo.id),
  );
  return {
    ...resultado,
    cliente_nome:String((consulta.cliente as any)?.nome||""),
    titulo_selecionado:{
      id:String(titulo.id),vencimento:titulo.vencimento,
      valor:titulo.valor,valor_corrigido:titulo.valor_corrigido,
    },
    quantidade_vencidas:vencidos.length,
    tipo_selecao:vencidos.length?"vencida_mais_antiga":"futura_mais_proxima",
    contrato_selecionado:contratoEfetivo||String(titulo.contrato||""),
  };
}

export async function preconsultarNegocio(params: {
  empresaId: string;
  agenteId: string;
  ferramentas: Map<TipoFerramentaNegocio, Record<string, unknown>>;
  mensagem: string;
  historico?: HistoricoNegocio[];
}): Promise<PreconsultaNegocio> {
  const historico = params.historico || [];
  const texto = normalizarTextoNegocio(params.mensagem);
  const consulta = consultaParaNegocio(params.mensagem, historico);
  const confirmacaoVenda = confirmacaoVendaPeloHistorico(params.mensagem, historico);
  const sinalProduto = /\b(produto|produtos|estoque|disponivel|disponibilidade|tem|vende|vender|comprar|compra|levar|quantidade|unidade)\b/.test(texto);
  const sinalValor = /\b(preco|precos|valor|valores|quanto custa|custa|custam|r\$|reais)\b/.test(texto);
  const sinalServico = /\b(servico|servicos|procedimento|atendimento|orcamento de servico|banho|tosa|consulta|instalacao|manutencao)\b/.test(texto);
  const sinalImovel = /\b(imovel|imoveis|casa|apartamento|apto|terreno|sobrado|aluguel|alugar|locacao|quartos|suite|suites|vagas|bairro)\b/.test(texto);
  const sinalOfertaGenerica = /\b(voces tem|voce tem|tem algum|tem alguma|voces fazem|voce faz|oferece|oferecem)\b/.test(texto);
  const sinalCobrancaExplicita=/\b(segunda via|2.? via|boleto|pix|fatura|mensalidade|cobranca|linha digitavel|codigo de barras|pagar|pagamento|acertar)\b/.test(texto);
  const sinalDesbloqueio=/\b(desbloqueio|desbloquear|liberacao de confianca|liberar confianca|promessa de pagamento)\b/.test(texto);
  const contextoCobrancaPendente=historico.slice(-8).some((item)=>item.role==="assistant"&&/\b(pix|boleto|segunda via|fatura|cobranca|pagar|pagamento)\b/.test(normalizarTextoNegocio(item.content))&&/\b(qual|confirme|confirmar|deseja|posso|vencimento|valor)\b/.test(normalizarTextoNegocio(item.content)));
  const respostaContinuidadeCobranca=/^(?:sim|confirmo|confirmado|ok|pode|pode sim|isso|essa|esse|do |da |a de |o de |quero essa|quero esse)/.test(texto)||/\b\d{1,2}[\/.]\d{1,2}(?:[\/.]\d{2,4})?\b/.test(texto);
  const sinalCobranca=sinalCobrancaExplicita||(contextoCobrancaPendente&&respostaContinuidadeCobranca);
  const sinalDocumento=/\b\d{3}[.\s-]?\d{3}[.\s-]?\d{3}[-.\s]?\d{2}\b|\b\d{2}[.\s-]?\d{3}[.\s-]?\d{3}[\/.\s-]?\d{4}[-.\s]?\d{2}\b/.test(String(params.mensagem||""));
  const aguardandoDocumentoCliente=historico.slice(-4).some((item)=>item.role==="assistant"&&/\b(cpf|cnpj|documento)\b/.test(normalizarTextoNegocio(item.content))&&/\b(consult|informe|envie|preciso)\b/.test(normalizarTextoNegocio(item.content)));
  const contextoClienteRecente=historico.slice(-6).some((item)=>item.role==="user"&&/\b(fatura|boleto|pix|segunda via|2.? via|mensalidade|cobranca|meu cadastro|meu plano|meu contrato|vencimento)\b/.test(normalizarTextoNegocio(item.content)));
  const sinalCliente=sinalCobranca||sinalDesbloqueio||/\b(meu cadastro|meu plano|meu contrato|situacao do cliente|status do cliente|cliente cadastrado|dados cadastrais|vencimento)\b/.test(texto)||(sinalDocumento&&(aguardandoDocumentoCliente||contextoClienteRecente));
  const mencionaCotacao = (conteudo: string) =>
    /\b(cotacao|cotar|cote|simulacao|seguro|protecao veicular|plano premium|plano completo|fipe|veiculo)\b/.test(normalizarTextoNegocio(conteudo));
  const ultimoAgente=[...historico].reverse().find(item=>item.role==="assistant");
  const respostaModelo=/\b(?:diesel|disel|gasolina|flex|hibrido|eletrico|limited|xl|xls|xlt|4x4|4x2|cd|200[0-9]|confirmo|confirmado|isso|sim)\b/.test(texto)
    && /\b(?:fipe|ano.modelo|versao|modelo|motorizacao|combustivel|tracao|cabine)\b/
      .test(normalizarTextoNegocio(ultimoAgente?.content||""));
  const sinalCotacao = params.ferramentas.has("gerar_cotacao_veicular") &&
    (mencionaCotacao(params.mensagem) ||
      historico.slice(-16).some((item) => mencionaCotacao(item.content)) ||
      respostaModelo);

  const blocos: string[] = [];
  const resultados: PreconsultaNegocio["resultados"] = [];
  const produtosAutorizados = new Set<string>();

  if (params.ferramentas.has("consultar_produtos_estoque") && (sinalProduto || sinalValor || confirmacaoVenda || sinalOfertaGenerica)) {
    const dados = await consultarProdutosEstoque(params.empresaId, consulta);
    dados.forEach((item) => produtosAutorizados.add(item.id));
    resultados.push({ ferramenta: "consultar_produtos_estoque", dados });
    if (dados.length || sinalProduto || confirmacaoVenda) blocos.push(blocoProdutos(dados));
  }

  if (params.ferramentas.has("informar_valor_produto") && (sinalValor || confirmacaoVenda || possuiIntencaoDiretaVenda(params.mensagem))) {
    const dados = await informarValorProduto(params.empresaId, consulta);
    dados.forEach((item) => produtosAutorizados.add(item.id));
    resultados.push({ ferramenta: "informar_valor_produto", dados });
    if (dados.length || sinalValor) blocos.push(blocoValores(dados));
  }

  if (params.ferramentas.has("consultar_servicos") && (sinalServico || sinalValor || sinalOfertaGenerica)) {
    const dados = await consultarServicos(params.empresaId, consulta);
    resultados.push({ ferramenta: "consultar_servicos", dados });
    if (dados.length || sinalServico) blocos.push(blocoServicos(dados));
  }

  if (params.ferramentas.has("consultar_imoveis") && sinalImovel) {
    const dados = await consultarImoveis(params.empresaId, { consulta });
    resultados.push({ ferramenta: "consultar_imoveis", dados });
    blocos.push(blocoImoveis(dados));
  }

  if (sinalCotacao) {
    resultados.push({ ferramenta: "gerar_cotacao_veicular", dados: [] });
    blocos.push("COTAÇÃO VEICULAR: use o ano-MODELO na FIPE (2004/2005 = ano-modelo 2005). Se o cliente já informou motorização/versão (ex.: 2.5 ou Limited), preserve essa informação na busca e NÃO troque 2.5 por 3.0 sem confirmar. Identifique o modelo e o ano a partir do histórico da conversa. Não solicite ao cliente foto, documento ou tabela FIPE: a ferramenta consulta automaticamente a fonte. Não pergunte marca se puder ser inferida pelo modelo, nem motorização/combustível: a ferramenta identifica na FIPE. Quando o cliente disser modelo e ano, use a ferramenta mesmo sem finalidade: envie uso=null. O backend verifica a categoria FIPE e infere comercial em caminhões e vans de carga; pergunta somente nos casos ambíguos. Preserve uso particular explicitamente informado. A versão exata só se a FIPE apontar ambiguidade. Opcionais podem ficar vazios. Nunca invente valores.");
  }

  if(params.ferramentas.has("consultar_cliente_integracao")&&sinalCliente){resultados.push({ferramenta:"consultar_cliente_integracao",dados:[]});blocos.push("CLIENTE INTEGRADO: use Consultar cliente. Cada nova solicitação de segunda via ou desbloqueio inicia uma operação independente: peça novamente o CPF/CNPJ e não reutilize documento nem contrato de uma operação anterior. Se houver vários contratos ativos, apresente contratos_opcoes e peça o número do contrato.");}
  if(params.ferramentas.has("solicitar_cobranca_integracao")&&sinalCobranca){resultados.push({ferramenta:"solicitar_cobranca_integracao",dados:[]});blocos.push("COBRANÇA: nesta solicitação, obtenha um CPF/CNPJ novo do cliente, consulte-o e, se houver vários contratos ativos, peça o contrato usando contratos_opcoes. Só então execute Solicitar cobrança. O backend prioriza a cobrança vencida mais antiga; se não houver vencida, usa a futura em aberto mais próxima. Não reutilize CPF/CNPJ ou contrato de uma operação anterior.");}
  if(params.ferramentas.has("desbloqueio_confianca_integracao")&&sinalDesbloqueio){resultados.push({ferramenta:"desbloqueio_confianca_integracao",dados:[]});blocos.push("DESBLOQUEIO DE CONFIANÇA: esta é uma nova operação. Solicite novamente o CPF/CNPJ, mesmo que exista outro documento no histórico. Consulte o cliente e, se houver vários contratos ativos, apresente contratos_opcoes e peça o número do contrato. Só depois execute Desbloqueio de confiança. Nunca reutilize CPF/CNPJ ou contrato de segunda via ou desbloqueio anterior.");}

  const vendaRelevante = params.ferramentas.has("realizar_venda") && (confirmacaoVenda || possuiIntencaoDiretaVenda(params.mensagem));
  const houveDado = resultados.some((item) => item.dados.length > 0);
  const sinalExplicitoComFerramenta =
    (sinalProduto && params.ferramentas.has("consultar_produtos_estoque")) ||
    (sinalValor && (params.ferramentas.has("informar_valor_produto") || params.ferramentas.has("consultar_servicos"))) ||
    (sinalServico && params.ferramentas.has("consultar_servicos")) ||
    (sinalImovel && params.ferramentas.has("consultar_imoveis")) ||
    (sinalCliente && params.ferramentas.has("consultar_cliente_integracao")) ||
    (sinalCobranca && params.ferramentas.has("solicitar_cobranca_integracao")) ||
    (sinalDesbloqueio && params.ferramentas.has("desbloqueio_confianca_integracao")) ||
    sinalCotacao;

  return { relevante: vendaRelevante || houveDado || sinalExplicitoComFerramenta, consulta, blocos, resultados, produtosAutorizados, confirmacaoVenda };
}

export async function executarFerramentaNegocio(params: {
  tipo: TipoFerramentaNegocio;
  empresaId: string;
  agenteId: string;
  conversaId: string;
  argumentos: any;
  produtosAutorizados: Set<string>;
  confirmacaoVenda: boolean;
  mensagemIds: string[];
}) {
  if(params.tipo==="consultar_cliente_integracao"){const config=(await carregarFerramentasNegocioAtivas(params.empresaId,params.agenteId)).get(params.tipo)||{};return consultarClienteIntegracaoAgente(params.empresaId,String(config.integracao_id||""),String(params.argumentos?.documento||""));}
  if(params.tipo==="solicitar_cobranca_integracao"){const config=(await carregarFerramentasNegocioAtivas(params.empresaId,params.agenteId)).get(params.tipo)||{};return solicitarCobrancaVencidaMaisAntigaAgente(params.empresaId,String(config.integracao_id||""),String(params.argumentos?.documento||""),String(params.argumentos?.contrato||""));}
  if(params.tipo==="desbloqueio_confianca_integracao"){const config=(await carregarFerramentasNegocioAtivas(params.empresaId,params.agenteId)).get(params.tipo)||{};const conexao=await resolverConexaoClientes(params.empresaId,String(config.integracao_id||""));const selecao=await prepararSelecaoContratoSgp(conexao,String(params.argumentos?.documento||""),String(params.argumentos?.contrato||""));if(selecao.requerSelecao)return {ok:false,code:"CONTRATO_OBRIGATORIO",error:"O cliente possui mais de um contrato. Peça o número do contrato desejado.",contratos_opcoes:selecao.contratosOpcoes,contratos:selecao.cliente.contratosDetalhes};const liberacao=await solicitarLiberacaoConfiancaSgp(conexao,String(params.argumentos?.documento||""),selecao.contrato?.id||String(params.argumentos?.contrato||""));return liberacao.liberado?{ok:true,liberacao}:{ok:false,code:"LIBERACAO_RECUSADA",error:liberacao.mensagem,liberacao};}
  if (params.tipo === "gerar_cotacao_veicular") {
    // Esta autorização é lida do BD no momento da execução, e NÃO dos
    // argumentos enviados pelo modelo. Não permitir que a IA escolha
    // planos omitidos da configuração do agente.
    const {data:registroFerramenta,error:erroFerramenta}=await supabaseAdmin
      .from("agente_ia_ferramentas")
      .select("ativo,config_json")
      .eq("empresa_id",params.empresaId)
      .eq("agente_id",params.agenteId)
      .eq("tipo","gerar_cotacao_veicular")
      .maybeSingle();
    if(erroFerramenta)throw new Error(erroFerramenta.message);
    if(!registroFerramenta?.ativo)return {
      ok:false,code:"COTACAO_FERRAMENTA_DESATIVADA",
      error:"A ferramenta de cotação não está habilitada para este agente.",
    };
    const selecao=codigosPlanosFerramentaCotacao(
      (registroFerramenta.config_json||{}) as Record<string,unknown>,
    );
    const planosEmpresa=await listarPlanosEmpresa(params.empresaId,true);
    const planosAutorizados=planosPermitidosFerramentaCotacao(planosEmpresa,selecao);
    if(!planosAutorizados.length)return {
      ok:false,code:"COTACAO_PLANOS_NAO_CONFIGURADOS",
      error:"Selecione pelo menos um plano ativo na ferramenta de cotação do agente.",
    };
    const codigosPlanosAutorizados=planosAutorizados.map(p=>p.codigo);
    const args = params.argumentos || {};
    const ano = textoCurto(args.ano,30);
    const modeloBruto=textoCurto(args.modelo,150);
    const anoNumero=ano.match(/\b(?:19|20)\d{2}\b/)?.[0];
    const modelo=anoNumero
      ?modeloBruto.replace(new RegExp("\\s+"+anoNumero+"\\s*$"),"").trim()
      :modeloBruto;
    if(!modelo||!ano)return {ok:false,error:
      "Para consultar a FIPE preciso somente do modelo e ano ainda não informados."};
    // A finalidade pode estar ausente até consultar a FIPE. A API retorna
    // o tipo real; jamais aceitar finalidade inventada pela IA como fato.
    const usoBruto=String(args.uso||"");
    const usoDeclarado=Object.hasOwn(USOS_VEICULO,usoBruto)
      ?usoBruto as UsoVeiculo:null;

    // O cliente pode dizer "BMW 320i 2007" ou apenas "320i 2007".
    // Identifica a marca no próprio nome, no catálogo da empresa ou pela pista
    // de modelos conhecidos, mas SEM assumir preço ou motorização pela pista.
    const mensagensDoPedido=Array.isArray(args._mensagens_pedido)
      ?args._mensagens_pedido.filter((v:unknown):v is string=>typeof v==="string").slice(-20):[];
    const marcaArgumento=textoCurto(args.marca,100);
    const codigoVerificado=/^\d{1,12}$/.test(String(args._codigo_modelo_fipe||""));
    // Marca fornecida pelo modelo NÃO é confirmação do cliente. Ela só
    // passa adiante quando aparece neste pedido, ou quando a versão FIPE
    // já foi escolhida pelo código oficial persistido no backend.
    // Impede que "JAC" da cotação anterior seja usado para "XJ6".
    const marcaExataDeclarada=marcaArgumento&&
      marcaDeclaradaNoPedido(marcaArgumento,mensagensDoPedido);
    let marcaDaSolicitacao=marcaArgumento&&(
      !mensagensDoPedido.length||marcaExataDeclarada||codigoVerificado)
      ?marcaArgumento:null;
    if(!marcaDaSolicitacao&&marcaArgumento&&!codigoVerificado){
      // Se a IA reconheceu a fabricante, mas o cliente a escreveu com UMA
      // letra faltando/trocada, confira a grafia nas marcas REAIS da FIPE.
      // Não confie só na sugestão da IA ou numa marca de cotação anterior.
      const grafia=grafiaProximaMarcaNoPedido(marcaArgumento,mensagensDoPedido);
      if(grafia){
        const catalogos=await Promise.allSettled(
          (["cars","motorcycles","trucks"] as TipoFipe[]).map(listarMarcasFipe)
        );
        // Para garantir unicidade entre categorias, não aceitar resultado
        // parcial caso algum catálogo esteja temporariamente indisponível.
        if(catalogos.every(item=>item.status==="fulfilled")){
          const oficiais=catalogos.flatMap(item=>
            item.status==="fulfilled"?item.value:[]);
          if(marcaCorrigidaConfereComCatalogoFipe(
            marcaArgumento,grafia,oficiais
          ))marcaDaSolicitacao=marcaArgumento;
        }
      }
    }
    const identificacao=await identificarMarcaFipe({
      empresaId:params.empresaId,marca:marcaDaSolicitacao,modelo,
    });
    if(!identificacao)return {
      ok:false,
      code:"FIPE_MARCA_NAO_IDENTIFICADA",
      error:"Não consegui identificar com segurança a marca do modelo informado.",
      pergunta_cliente:"Qual é a marca do veículo?",
    };

    const tipoReferencia=["cars","motorcycles","trucks"].includes(String(args._tipo_fipe||""))
      ?String(args._tipo_fipe) as TipoFipe:null;
    const codigoReferencia=tipoReferencia&&/^\d{1,12}$/.test(String(args._codigo_modelo_fipe||""))
      ?String(args._codigo_modelo_fipe):null;
    const tipos:TipoFipe[]=tipoReferencia?[tipoReferencia]:
      identificacao.tipoPreferencial?[identificacao.tipoPreferencial]:
      ["cars","motorcycles","trucks"];
    const buscas=await Promise.allSettled(tipos.map(async tipo=>({
      tipo,fipe:await encontrarVeiculoFipe({
        tipo,marca:identificacao.marca,modelo:identificacao.modelo,ano,
        codigoModelo:codigoReferencia,
      }),
    })));
    const encontrados=buscas.filter((r):r is PromiseFulfilledResult<{
      tipo:TipoFipe;fipe:Awaited<ReturnType<typeof encontrarVeiculoFipe>>;
    }>=>r.status==="fulfilled").map(r=>r.value);
    if(!encontrados.length){
      const indiceDivergencia=buscas.findIndex(item=>
        item.status==="rejected" && item.reason instanceof ErroIdentificacaoVersaoFipe
      );
      const divergencia=indiceDivergencia>=0
        ?buscas[indiceDivergencia] as PromiseRejectedResult:null;
      if(divergencia){
        const falha=divergencia.reason as ErroIdentificacaoVersaoFipe;
        return {
          ok:false,code:falha.codigo,
          error:falha.message,
          pergunta_cliente:falha.perguntaCliente,
          opcoes_fipe:falha.opcoes.map(v=>v.name).slice(0,40),
          opcoes_fipe_referencias:falha.opcoes.slice(0,40).map(v=>({
            name:v.name,code:v.code,tipo:tipos[indiceDivergencia],
          })),
        };
      }
      const falhaTecnica=buscas.find((item):item is PromiseRejectedResult=>
        item.status==="rejected" && item.reason instanceof ErroConsultaFipe
      );
      if(falhaTecnica)return {ok:false,code:"FIPE_CONSULTA_INDISPONIVEL",
        error:(falhaTecnica.reason as ErroConsultaFipe).message};
      const errosIdentificacao=buscas
        .filter((item):item is PromiseRejectedResult=>
          item.status==="rejected" &&
          item.reason instanceof ErroIdentificacaoModeloFipe)
        .map(item=>item.reason as ErroIdentificacaoModeloFipe);
      // Modelo encontrado em alguma categoria, mas não no ano solicitado,
      // prevalece sobre "modelo ausente" de outras categorias.
      const diagnostico=errosIdentificacao.find(item=>
        item.codigo==="FIPE_ANO_MODELO_NAO_ENCONTRADO")||
        errosIdentificacao.find(item=>
          item.codigo==="FIPE_MODELO_NAO_ENCONTRADO");
      if(diagnostico)return {
        ok:false,code:diagnostico.codigo,
        error:diagnostico.message,
        pergunta_cliente:diagnostico.perguntaCliente,
      };
      // Outras categorias podem não conter a fabricante (ex.: BMW sem
      // categoria de caminhões). O erro de MODELO/ANO encontrado em uma
      // categoria válida sempre prevalece sobre marcas ausentes nas demais.
      const marcaInexistente=buscas.find((item):item is PromiseRejectedResult=>
        item.status==="rejected"&&item.reason instanceof ErroMarcaNaoEncontradaFipe
      );
      if(marcaInexistente)return {
        ok:false,code:"FIPE_MARCA_NAO_IDENTIFICADA",
        error:(marcaInexistente.reason as ErroMarcaNaoEncontradaFipe).message,
        pergunta_cliente:"Não encontrei essa fabricante no cadastro FIPE. "+
          "Qual é a marca oficial do veículo?",
      };
      const erros=buscas.filter((r):r is PromiseRejectedResult=>r.status==="rejected")
        .map(r=>r.reason instanceof Error?r.reason.message:String(r.reason));
      const ambiguidade=erros.find(e=>e.includes("Informe uma versão mais específica"));
      const variasOpcoesAno=erros.find(e=>e.includes("A FIPE tem mais de uma opção"));
      const anoInvalido=erros.find(e=>e.includes("Nenhuma versão localizada para o ano"));
      const indisponivel=erros.find(e=>e.includes("Consulta FIPE indisponível"));
      const naoEncontrado=erros.find(e=>e.includes("Não encontrei esta descrição"));
      const motorIncompativel=erros.find(e=>e.includes("A versão/motorização informada não consta")||e.includes("A motorização/versão informada não existe"));
      const alternativas=erros.find(e=>e.includes("versão localizada para o ano-modelo"));
      const revisarVersao=erros.find(e=>e.includes("versão ou a motorização"));
      if(anoInvalido&&!indisponivel){
        return {ok:false,code:"FIPE_ANO_MODELO_NAO_ENCONTRADO",
          error:anoInvalido,
          pergunta_cliente:"Não encontrei "+textoCurto(identificacao.modelo,90)+
            " para o ano-modelo "+textoCurto(ano,12)+
            " nas versões disponíveis na FIPE. Pode confirmar o ano-modelo?",
        };
      }
      return {ok:false,code:indisponivel?"FIPE_CONSULTA_INDISPONIVEL":undefined,
        error:ambiguidade
        ?"A FIPE encontrou mais de uma versão. Informe ao cliente as opções cadastradas e pergunte SOMENTE o detalhe que as distingue: "+
          ambiguidade.split(":").slice(1).join(":").trim()
        :motorIncompativel||variasOpcoesAno||anoInvalido||alternativas||revisarVersao||indisponivel||naoEncontrado||
          "Não localizei esta combinação no ano-modelo informado. Confirme somente a versão e a motorização correta, sem pedir documento."};
    }
    if(encontrados.length!==1)return {ok:false,error:
      "O modelo existe em mais de um tipo de veículo na FIPE. Ele é automóvel, motocicleta ou caminhão?"};
    const {tipo,fipe}=encontrados[0];
    const energia=motorizacaoDaFipe(fipe.fuel,fipe.model);
    if(!energia)return {ok:false,error:
      "A FIPE não identificou a motorização deste veículo. A equipe deve conferir o cadastro; não é necessário pedir que o cliente adivinhe."};
    const classificacao=await registrarConsultaFipe({
      empresaId:params.empresaId,tipo,anoCodigo:fipe.anoCodigo,veiculo:fipe,
      // Uso provisório SÓ para classificar (não gera cotação).
      // A finalidade final é resolvida abaixo e validada comercialmente.
      uso:usoDeclarado||"particular",
    });
    if(!classificacao.categoria)return {
      ok:false,code:"COTACAO_CLASSIFICACAO_CAMINHAO_PENDENTE",
      // Diagnóstico fica na execução, nunca no texto do WhatsApp.
      error:"Classificação comercial de caminhão pendente para este código FIPE.",
      pergunta_cliente:"Para concluir a cotação desse caminhão, nossa equipe precisa confirmar as condições disponíveis. Posso encaminhar você para atendimento?",
    };
    const categoria=classificacao.categoria;
    const uso=usoDeclarado||usoComercialInferivelFipe({
      tipo,categoria:classificacao.categoria_base,descricaoFipe:fipe.model,
      mensagensPedido:Array.isArray(args._mensagens_pedido)
        ?args._mensagens_pedido.filter((v:unknown)=>typeof v==="string").slice(-14):[],
    });
    if(!uso)return {
      ok:false,code:"COTACAO_USO_PENDENTE",
      error:"A finalidade de uso ainda não foi informada e não pode ser presumida pela FIPE.",
      pergunta_cliente:categoria==="van_utilitario"
        ?"Essa van será utilizada para uso particular ou comercial?"
        :"Qual será a finalidade de uso: particular, aplicativo, táxi ou comercial?",
    };
    // A classificação especial é feita dentro do cálculo, individualmente por plano.
    const opcionaisPorPlano:Record<string,string[]>={};
    const extras=Array.isArray(args.opcionais_por_plano)?args.opcionais_por_plano:[];
    for(const item of extras){
      if(!item||typeof item!=="object")continue;
      const codigo=String((item as {plano_codigo?:unknown}).plano_codigo||"");
      const codigos=(item as {opcionais?:unknown}).opcionais;
      if(/^[a-z0-9_]{2,50}$/.test(codigo)&&Array.isArray(codigos))
        opcionaisPorPlano[codigo]=codigos.filter((v:unknown)=>typeof v==="string").slice(0,60);
    }
    const assinatura=crypto.createHash("sha256")
      .update(JSON.stringify([params.empresaId,params.conversaId,params.mensagemIds,categoria,fipe.codeFipe,fipe.modelYear,uso,energia,opcionaisPorPlano,[...codigosPlanosAutorizados].sort()]))
      .digest("hex");
    const {cotacoes,calculos,grupo_id}=await salvarCotacaoPlanos({
      empresaId:params.empresaId,agenteId:params.agenteId,conversaId:params.conversaId,
      origem:"agente_ia",categoria,uso,energia,tipoFipe:tipo,
      veiculo:fipe.brand+" "+fipe.model,modeloFipe:fipe.model,codigoFipe:fipe.codeFipe,anoModelo:fipe.modelYear,
      valorFipeCentavos:fipe.valorCentavos,
      referenciaFipe:fipe.referenceMonth+" | "+fipe.codeFipe,
      opcionaisPorPlano,
      planosPermitidos:codigosPlanosAutorizados,
      idempotencyKey:"agente-ia:"+assinatura,
    });
    const textoCliente=formatarPropostaVeicular({
      veiculo:fipe.brand+" "+fipe.model,
      anoModelo:fipe.modelYear,
      uso:USOS_VEICULO[uso],
      planos:calculos.planos,
    });
    return {
      ok:true,grupo_id,cotacao_ids:cotacoes.map(i=>i.id),
      veiculo:fipe.brand+" "+descricaoLegivelFipe(fipe.model),ano:fipe.modelYear,
      categoria,uso,energia,
      // A FIPE continua sendo registrada para cálculo, mas não compõe a resposta ao cliente.
      mensagens_cliente:dividirPropostaWhatsApp(textoCliente),
      planos:calculos.planos.map(calculo=>({
        codigo:calculo.plano,nome:calculo.plano_nome,
        mensalidade:formatarDinheiro(calculo.mensalidade_base_centavos/100),
        cota_participacao:formatarDinheiro(calculo.cota_participacao_centavos/100),
        cobertura_terceiros:calculo.terceiros_limite_centavos
          ?formatarDinheiro(calculo.terceiros_limite_centavos/100):"Não disponível",
        assistencia_24h:calculo.assistencia_km_total+" km totais",
        opcionais_disponiveis:calculo.opcionais_disponiveis.map(item=>({
          nome:item.nome,valor_mensal:formatarDinheiro(item.centavos/100),
        })),
        coberturas:calculo.coberturas,
        taxas_contratacao:{
          adesao:calculo.adesao_ativa
            ?calculo.adesao_centavos===null?"A confirmar":
              formatarDinheiro(calculo.adesao_centavos/100)
            :"Não aplicada",
          rastreador_obrigatorio:calculo.rastreador_obrigatorio,
          instalacao_unica:calculo.rastreador_obrigatorio
            ?formatarDinheiro(calculo.rastreador_instalacao_centavos/100)
            :"Não se aplica",
          rastreador_mensalidade:calculo.rastreador_obrigatorio
            ?calculo.rastreador_mensalidade_inclusa
              ?"Já incluída na mensalidade"
              :formatarDinheiro(calculo.rastreador_mensalidade_adicional_centavos/100)+"/mês"
            :"Não se aplica",
        },
        condicoes:calculo.observacoes,
      })),
      observacao:"A proposta é apresentada com a mensalidade base, sem opcionais. Os opcionais são listados separadamente e a FIPE é usada apenas internamente.",
    };
  }
  if (params.tipo === "consultar_produtos_estoque") {
    const dados = await consultarProdutosEstoque(params.empresaId, textoCurto(params.argumentos?.consulta, 180));
    dados.forEach((item) => params.produtosAutorizados.add(item.id));
    return { ok: true, produtos: dados };
  }
  if (params.tipo === "informar_valor_produto") {
    const dados = await informarValorProduto(params.empresaId, textoCurto(params.argumentos?.consulta, 180));
    dados.forEach((item) => params.produtosAutorizados.add(item.id));
    return { ok: true, produtos: dados };
  }
  if (params.tipo === "consultar_servicos") {
    return { ok: true, servicos: await consultarServicos(params.empresaId, textoCurto(params.argumentos?.consulta, 180)) };
  }
  if (params.tipo === "consultar_imoveis") {
    return {
      ok: true,
      imoveis: await consultarImoveis(params.empresaId, {
        consulta: textoCurto(params.argumentos?.consulta, 180) || null,
        finalidade: textoCurto(params.argumentos?.finalidade, 40) || null,
        cidade: textoCurto(params.argumentos?.cidade, 100) || null,
        bairro: textoCurto(params.argumentos?.bairro, 100) || null,
        valor_maximo: params.argumentos?.valor_maximo ?? null,
        quartos_minimos: params.argumentos?.quartos_minimos ?? null,
        vagas_minimas: params.argumentos?.vagas_minimas ?? null,
      }),
    };
  }
  if (params.tipo === "realizar_venda") {
    if (!params.confirmacaoVenda) {
      return { ok: false, code: "CONFIRMACAO_CLIENTE_OBRIGATORIA", error: "A venda só pode ser criada depois de uma confirmação explícita do cliente na conversa atual." };
    }
    if (!Array.isArray(params.argumentos?.itens) || !params.argumentos.itens.length) {
      return { ok: false, error: "Informe os itens e quantidades confirmados pelo cliente." };
    }

    const agregados = new Map<string, number>();
    for (const item of params.argumentos.itens.slice(0, 10)) {
      const id = String(item?.estoque_item_id || "").trim();
      const quantidade = Number(item?.quantidade);
      if (!id || !params.produtosAutorizados.has(id)) {
        return { ok: false, code: "PRODUTO_NAO_VALIDADO", error: "O produto precisa ter sido consultado no backend nesta execução antes de entrar na venda." };
      }
      if (!Number.isFinite(quantidade) || quantidade <= 0 || quantidade > 9999) {
        return { ok: false, error: "Quantidade inválida para a venda." };
      }
      agregados.set(id, (agregados.get(id) || 0) + quantidade);
    }

    const itens: ItemVendaAgente[] = Array.from(agregados.entries()).map(([estoque_item_id, quantidade]) => ({ estoque_item_id, quantidade }));
    const assinatura = JSON.stringify([...itens].sort((a, b) => a.estoque_item_id.localeCompare(b.estoque_item_id)));
    const idempotencyKey = `agente-ia:${crypto.createHash("sha256").update(`${params.empresaId}:${params.conversaId}:${params.mensagemIds.join(",")}:${assinatura}`).digest("hex")}`;

    const { data, error } = await supabaseAdmin.rpc("agente_ia_realizar_venda", {
      p_empresa_id: params.empresaId,
      p_agente_id: params.agenteId,
      p_conversa_id: params.conversaId,
      p_itens: itens,
      p_idempotency_key: idempotencyKey,
    });
    if (error) throw new Error(error.message);
    return data || { ok: false, error: "Não foi possível criar o pedido de venda." };
  }
  return { ok: false, error: "Ferramenta de negócio não executável diretamente." };
}

export function definicoesFerramentasNegocio(
  ferramentas: Map<TipoFerramentaNegocio, Record<string, unknown>>,
  preconsulta: PreconsultaNegocio
) {
  const defs: any[] = [];
  if(ferramentas.has("consultar_cliente_integracao"))defs.push({type:"function",name:"consultar_cliente_integracao",description:"Consulta o cadastro do cliente. Sem integração configurada, consulta somente o CRM. Com integração externa selecionada, consulta e sincroniza cadastro, plano, contrato, situação e títulos. Não gera segunda via.",strict:true,parameters:{type:"object",properties:{documento:{type:"string"}},required:["documento"],additionalProperties:false}});
  if(ferramentas.has("solicitar_cobranca_integracao"))defs.push({type:"function",name:"solicitar_cobranca_integracao",description:"Gera boleto/PIX. Para CADA nova solicitação, use somente o CPF/CNPJ informado depois do pedido atual; nunca reutilize documento ou contrato de operação anterior. Consulte o cliente, peça o contrato se houver vários ativos e então gere. Prioriza a vencida mais antiga; sem vencidas, usa a próxima futura em aberto.",strict:true,parameters:{type:"object",properties:{documento:{type:"string"},contrato:{type:"string"}},required:["documento","contrato"],additionalProperties:false}});
  if(ferramentas.has("desbloqueio_confianca_integracao"))defs.push({type:"function",name:"desbloqueio_confianca_integracao",description:"Solicita desbloqueio de confiança no SGP. Para CADA nova solicitação, peça novamente CPF/CNPJ e nunca reutilize documento ou contrato de operação anterior. Consulte o cliente; em múltiplos contratos ativos, apresente contratos_opcoes e peça o número do contrato antes de executar.",strict:true,parameters:{type:"object",properties:{documento:{type:"string"},contrato:{type:"string"}},required:["documento","contrato"],additionalProperties:false}});
  if (ferramentas.has("consultar_produtos_estoque")) {
    defs.push({ type: "function", name: "consultar_produtos_estoque", description: "Consulta produtos e saldo disponível real. Não retorna preço. Use antes de afirmar disponibilidade ou vender.", strict: true, parameters: { type: "object", properties: { consulta: { type: "string", maxLength: 180 } }, required: ["consulta"], additionalProperties: false } });
  }
  if (ferramentas.has("informar_valor_produto")) {
    defs.push({ type: "function", name: "informar_valor_produto", description: "Consulta o preço de venda atual cadastrado. Nunca estime, altere ou invente preço.", strict: true, parameters: { type: "object", properties: { consulta: { type: "string", maxLength: 180 } }, required: ["consulta"], additionalProperties: false } });
  }
  if (ferramentas.has("consultar_servicos")) {
    defs.push({ type: "function", name: "consultar_servicos", description: "Consulta serviços ativos, preço, descrição e duração atuais.", strict: true, parameters: { type: "object", properties: { consulta: { type: "string", maxLength: 180 } }, required: ["consulta"], additionalProperties: false } });
  }
  if (ferramentas.has("gerar_cotacao_veicular")) {
    defs.push({
      type:"function",name:"gerar_cotacao_veicular",
      description:"Cota TODOS os planos ativos. Quando o cliente informou modelo e ano, CHAME A FERRAMENTA mesmo sem finalidade de uso: envie uso=null para o backend identificar pelo tipo FIPE. Se FIPE identificar caminhão ou van de CARGA, o backend presume comercial; vans de passageiros e utilitários de uso misto exigem confirmação. NUNCA invente uso particular nem comercial. Se o cliente declarou finalidade, preserve exatamente. MARCA é opcional: informe a marca se for inequívoca ou estiver no texto; caso contrário passe null, pois o servidor tenta identificá-la pelo modelo e catálogo FIPE. NÃO pergunte motorização ou combustível, pois o servidor identifica na FIPE. Não peça para escolher plano ou opcionais se não quiser; opcionais_por_plano pode ser []. Se o modelo for ambíguo, a ferramenta retornará somente versões compatíveis com o ano-modelo. Preserve o motor informado, mesmo se conflitar com o catálogo, e peça apenas confirmação do motor correto. Ano 2004/2005 significa ano-modelo 2005. Nunca invente valores.",
      strict:true,
      parameters:{
        type:"object",
        properties:{
          marca:{anyOf:[{type:"string",maxLength:90},{type:"null"}]},
          modelo:{type:"string",maxLength:150},
          ano:{type:"string",maxLength:30},
          uso:{anyOf:[{type:"string",enum:["particular","aplicativo","taxi","comercial"]},{type:"null"}]},
          opcionais_por_plano:{
            type:"array",
            items:{
              type:"object",
              properties:{
                plano_codigo:{type:"string",maxLength:50},
                opcionais:{type:"array",items:{type:"string",maxLength:50},maxItems:60},
              },
              required:["plano_codigo","opcionais"],
              additionalProperties:false,
            },maxItems:30,
          },
        },
        required:["marca","modelo","ano","uso","opcionais_por_plano"],
        additionalProperties:false,
      },
    });
  }
  if (ferramentas.has("consultar_imoveis")) {
    defs.push({
      type: "function",
      name: "consultar_imoveis",
      description: "Busca imóveis atualmente disponíveis usando os filtros informados pelo cliente.",
      strict: true,
      parameters: {
        type: "object",
        properties: {
          consulta: { anyOf: [{ type: "string", maxLength: 180 }, { type: "null" }] },
          finalidade: { anyOf: [{ type: "string", maxLength: 40 }, { type: "null" }] },
          cidade: { anyOf: [{ type: "string", maxLength: 100 }, { type: "null" }] },
          bairro: { anyOf: [{ type: "string", maxLength: 100 }, { type: "null" }] },
          valor_maximo: { anyOf: [{ type: "number" }, { type: "null" }] },
          quartos_minimos: { anyOf: [{ type: "integer" }, { type: "null" }] },
          vagas_minimas: { anyOf: [{ type: "integer" }, { type: "null" }] },
        },
        required: ["consulta", "finalidade", "cidade", "bairro", "valor_maximo", "quartos_minimos", "vagas_minimas"],
        additionalProperties: false,
      },
    });
  }
  if (ferramentas.has("realizar_venda") && preconsulta.confirmacaoVenda) {
    defs.push({
      type: "function",
      name: "realizar_venda",
      description: "Cria pedido de venda e reserva estoque usando preço real do backend. Use SOMENTE após confirmação explícita do cliente. Não confirma pagamento.",
      strict: true,
      parameters: {
        type: "object",
        properties: {
          itens: {
            type: "array",
            minItems: 1,
            maxItems: 10,
            items: {
              type: "object",
              properties: { estoque_item_id: { type: "string" }, quantidade: { type: "number", exclusiveMinimum: 0 } },
              required: ["estoque_item_id", "quantidade"],
              additionalProperties: false,
            },
          },
        },
        required: ["itens"],
        additionalProperties: false,
      },
    });
  }
  return defs;
}

export function contextoPreconsultadoNegocio(preconsulta: PreconsultaNegocio) {
  if (!preconsulta.blocos.length) return "";
  return [
    "DADOS OPERACIONAIS JÁ CONSULTADOS NO BACKEND:",
    ...preconsulta.blocos,
    "Use apenas estes dados ou execute uma ferramenta habilitada para refinar a consulta. Não invente preço, saldo, serviço, imóvel ou disponibilidade.",
  ].join("\n\n");
}
