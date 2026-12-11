import "server-only";
import { createDecipheriv, createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

const supabase = getSupabaseAdmin();

type Json = Record<string, unknown>;
export type ConexaoClientes = {
  id: string;
  empresa_id: string;
  nome: string;
  tipo: string;
  base_url: string;
  codigo_empresa: string | null;
  token_criptografado: string | null;
  status: string;
  clientes_listagem_validada_em?: string | null;
  clientes_mapeamento_json?: Record<string, unknown> | null;
};
export type ContratoExterno = {
  id: string;
  plano: string;
  status: string;
  endereco: string;
  valor: number | null;
};
type TituloExterno = {
  id:string; contrato:string; documento:string; status:string;
  vencimento:string|null; pagamento:string|null; cancelamento:string|null; emissao:string|null;
  valor:number|null; corrigido:number|null; pago:number|null; juros:number|null; multa:number|null;
  desconto:number|null; portador:string; pix:string; boleto:string; barras:string; link:string;
};
export type ClienteExterno = {
  id: string;
  nome: string;
  documento: string;
  email: string;
  nascimento: string;
  nomeSocial?: string;
  dadosAdicionais?: Record<string,string>;
  telefones: string[];
  tipoPessoa: "fisica" | "juridica";
  status: string;
  plano: string;
  contrato: string;
  contratosDetalhes: ContratoExterno[];
  titulos?: TituloExterno[];
  endereco: {
    cep: string; logradouro: string; numero: string;
    bairro: string; cidade: string; estado: string; complemento: string;
  };
};
export type PaginaClientes = {
  clientes: ClienteExterno[];
  total: number | null;
  recebidos: number;
  chaves: string[];
  chavesContatos: string[];
  offset: number;
  limite: number;
  origem: string;
};

function objeto(valor: unknown): Json {
  return valor && typeof valor === "object" && !Array.isArray(valor) ? valor as Json : {};
}
function texto(valor: unknown): string {
  if (valor === null || valor === undefined || typeof valor === "object") return "";
  return String(valor).trim();
}
function primeiro(row: Json, keys: string[]): string {
  for (const key of keys) {
    const v = texto(row[key]);
    if (v) return v;
  }
  return "";
}
function apenasDigitos(value: unknown): string {
  return texto(value).replace(/\D/g, "");
}
function listaObjetos(value: unknown): Json[] {
  if (Array.isArray(value)) return value.map(objeto).filter((v) => Object.keys(v).length);
  return Object.keys(objeto(value)).length ? [objeto(value)] : [];
}
function listaValores(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
}
function contatoValor(raw: unknown, keys: string[]): string {
  return typeof raw === "object" && raw !== null ? primeiro(objeto(raw), keys) : texto(raw);
}
function normalizarTelefoneSgp(value: string): string {
  const n = apenasDigitos(value).replace(/^00/, "");
  if (n.length === 10 || n.length === 11) return "55" + n;
  if ((n.length === 12 || n.length === 13) && n.startsWith("55")) return n;
  // Sem DDD não podemos inventar um telefone. Evita associar a outra pessoa.
  return "";
}
function telefonesCliente(row: Json, contratos: Json[]): string[] {
  const contatosAgrupados = objeto(row.contatos);
  const fontes: unknown[] = [
    ...listaValores(contatosAgrupados.telefones),
    ...listaValores(contatosAgrupados.celulares),
    ...listaValores(contatosAgrupados.telefone),
    ...listaValores(row.contatos),
    ...listaValores(row.telefones),
    ...listaValores(row.celulares),
    ...listaValores(row.fones),
    ...contratos.flatMap((c) => [
      ...listaValores(c.telefones),
      ...listaValores(c.contatos),
    ]),
    row.telefone, row.telefone1, row.telefone2, row.celular, row.celular1,
    row.fone, row.fone1, row.fone2, row.telefone_principal,
  ];
  const keys = [
    "telefone", "telefone1", "telefone2", "celular", "numero",
    "numeroTelefone", "numero_telefone", "valor", "contato", "descricao", "fone",
    "telefoneFixo", "telefoneCelular", "numero_contato",
  ];
  const todos = fontes.flatMap((item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const v = objeto(item);
      return keys.map((key) => texto(v[key])).filter(Boolean);
    }
    return [contatoValor(item, keys)];
  });
  return [...new Set(todos.map(normalizarTelefoneSgp).filter(Boolean))].slice(0, 3);
}
function emailsCliente(row: Json, contratos: Json[]): string {
  const contatosAgrupados = objeto(row.contatos);
  const candidatos: unknown[] = [
    contatosAgrupados.email,
    ...listaValores(contatosAgrupados.emails),
    row.email, row.email1, row.email_1,
    ...listaValores(row.emails),
    ...listaValores(row.contatos),
    ...contratos.flatMap((c) => [
      ...listaValores(c.emails),
      ...listaValores(c.contatos),
      c.email,
    ]),
  ];
  for (const contato of candidatos) {
    const data = objeto(contato);
    const valores = typeof contato === "object" && contato !== null
      ? ["email", "email1", "valor", "contato", "descricao", "endereco"].map((key) => texto(data[key]))
      : [texto(contato)];
    for (const v of valores) {
      const email = v.match(/[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}/)?.[0];
      if (email) return email.toLowerCase();
    }
  }
  return "";
}
function dataNascimento(valor: unknown): string {
  const v = texto(valor).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(v);
  const date = iso ? iso[1] + "-" + iso[2] + "-" + iso[3]
    : br ? br[3] + "-" + br[2] + "-" + br[1] : "";
  if (!date) return "";
  const parsed = new Date(date + "T12:00:00Z");
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ||
      Number(date.slice(0, 4)) < 1900 ||
      Number(date.slice(0, 4)) > new Date().getUTCFullYear()) return "";
  return date;
}
function statusContrato(row: Json): string {
  const descricao = primeiro(row, [
    "contratoStatusDisplay", "statusDisplay", "status_nome", "situacao", "status_descricao",
  ]);
  if (descricao) return descricao.trim().replace(/\s+/g, " ");
  const codigo = primeiro(row, ["contratoStatus", "contrato_status", "status"]);
  if (codigo === "1") return "Ativo";
  if (codigo === "3") return "Cancelado";
  if (codigo === "4") return "Suspenso";
  if (codigo && !/^\d+$/.test(codigo)) return codigo;
  if (codigo) return "Status " + codigo;
  const textoStatus = primeiro(row, ["status"]);
  return /^[A-Za-zÀ-ÿ ]+$/.test(textoStatus) ? textoStatus : "";
}
function planoContrato(row: Json): string {
  const servico = objeto(row.servico);
  const plano = objeto(row.plano);
  const planosServicos = listaObjetos(row.servicos).map(s=>primeiro(objeto(s.plano),["nome","descricao"]) || primeiro(s,["plano","plano_nome"])).filter(Boolean);
  return primeiro(row, ["servico_plano", "planointernet", "plano_nome", "nomePlano", "nome_plano"])
    || primeiro(plano, ["nome", "descricao"])
    || primeiro(servico, ["plano", "plano_nome"])
    || (typeof row.plano === "string" ? texto(row.plano) : "")
    || [...new Set(planosServicos)].join(" / ");
}
function dataTitulo(raw:unknown): string|null {
  const val=texto(raw);
  const iso=/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(val);
  const br=/^(\d{2})\/(\d{2})\/(\d{4})(?:$|\s)/.exec(val);
  const date=iso ? iso[1]+"-"+iso[2]+"-"+iso[3] : br ? br[3]+"-"+br[2]+"-"+br[1] : "";
  if(!date || Number(date.slice(0,4))<1900) return null;
  const parsed=new Date(date+"T12:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10)===date ? date:null;
}
function dinheiro(raw:unknown):number|null {
  if(raw===null || raw===undefined || typeof raw==="boolean" || typeof raw==="object" || texto(raw)==="") return null;
  const v=Number(typeof raw==="string" && raw.includes(",") ? raw.replace(/\./g,"").replace(",",".") : raw);
  return Number.isFinite(v) && Math.abs(v)<1e12 ? Math.round(v*100)/100:null;
}
function titulosCliente(row:Json,id:string):TituloExterno[]|undefined {
  if(!Array.isArray(row.titulos))return undefined;
  const titulos=new Map<string,TituloExterno>();
  for(const raw of row.titulos){
    const t=objeto(raw);
    const tid=primeiro(t,["id"]);
    const dono=primeiro(t,["cliente_id"]);
    if(!tid || (dono && dono!==id))throw new Error("O ERP retornou título sem identificação válida ou de outro cliente.");
    const link=primeiro(t,["link","link_cobranca"]);
    let linkSeguro="";
    try { const u=new URL(link); if(u.protocol==="https:" && !u.username && !u.password) linkSeguro=u.href; } catch {}
    titulos.set(tid,{
      id:tid,contrato:primeiro(t,["clientecontrato_id","clienteContrato","contrato_id"]),
      documento:primeiro(t,["numeroDocumento"]),status:primeiro(t,["status"]),
      vencimento:dataTitulo(t.dataVencimento),pagamento:dataTitulo(t.dataPagamento),
      cancelamento:dataTitulo(t.dataCancelamento),emissao:dataTitulo(t.dataEmissao),
      valor:dinheiro(t.valor),corrigido:dinheiro(t.valorCorrigido),pago:dinheiro(t.valorPago),
      juros:dinheiro(t.valorJuros),multa:dinheiro(t.valorMulta),desconto:dinheiro(t.valorDesconto),
      portador:primeiro(t,["portador"]),pix:primeiro(t,["codigoPix"]),
      boleto:primeiro(t,["linhaDigitavel"]),barras:primeiro(t,["codigoBarras"]),link:linkSeguro,
    });
  }
  return [...titulos.values()];
}
function detalhesContratos(row: Json): ContratoExterno[] {
  const itens = listaObjetos(row.contratos);
  if (!itens.length && (row.contratoId || row.contrato_id)) itens.push(row);
  return itens.map((contrato) => {
    const endereco=objeto(contrato.endereco || contrato.endereco_instalacao || contrato.enderecoInstalacao);
    const partes=[
      primeiro(endereco,["logradouro","endereco","rua"])||primeiro(contrato,["logradouro","endereco_logradouro"]),
      primeiro(endereco,["numero"])||primeiro(contrato,["numero","endereco_numero"]),
      primeiro(endereco,["bairro"])||primeiro(contrato,["bairro","endereco_bairro"]),
      primeiro(endereco,["cidade"])||primeiro(contrato,["cidade","endereco_cidade"]),
    ].filter(Boolean);
    const valorBruto=contrato.valor ?? contrato.mensalidade ?? contrato.valorMensalidade ?? contrato.valor_plano ?? objeto(contrato.servico).valor;
    return {
      id: primeiro(contrato, ["contratoId", "contrato_id", "id", "numero", "codigo"]),
      plano: planoContrato(contrato),
      status: statusContrato(contrato),
      endereco: partes.join(", "),
      valor: dinheiro(valorBruto),
    };
  }).filter((x) => x.id);
}
function statusPrincipal(contratos: ContratoExterno[], row: Json): string {
  if (!contratos.length) {
    const val = primeiro(row, ["status_nome", "situacao", "status_cliente", "status"]);
    return val && !/^\d+$/.test(val) ? val : "";
  }
  const ativo = contratos.find((c) => /^ativ[oa]$/i.test(c.status.trim()));
  if (ativo) return ativo.status;
  const suspenso = contratos.find((c) => /suspens/i.test(c.status));
  if (suspenso) return suspenso.status;
  const cancelado = contratos.find((c) => /cancelad/i.test(c.status));
  if (cancelado) return cancelado.status;
  return contratos.find((c) => c.status)?.status || "";
}
// Mapeamento explícito: não armazenar o JSON bruto, senhas ou dados técnicos de acesso.
function dadosCadastraisSgp(row: Json, endereco: Json): Record<string,string> {
  const aliases: Record<string,string[]> = {
    rg:["rg","identidade","numeroRg"], rg_emissor:["rgEmissor","rg_emissor","rgOrgaoEmissor","orgaoEmissor"],
    rg_data_expedicao:["rgDataExp","rgDataExpedicao","rg_data_expedicao","dataExpedicaoRg"],
    nome_pai:["nomePai","nome_pai"], nome_mae:["nomeMae","nome_mae"],
    nacionalidade:["nacionalidade"], naturalidade:["naturalidade"], estado_civil:["estadoCivil","estado_civil"],
    sexo:["sexo"], profissao:["profissao"], inscricao_estadual:["inscricaoEstadual","inscricao_estadual","ie"],
    contribuinte_icms:["contribuinteICMS","contribuinteIcms","contribuinte_icms"],
  };
  const enderecoAliases: Record<string,string[]> = {
    pais:["pais","endereco_pais"], ponto_referencia:["pontoReferencia","ponto_referencia","pontoreferencia","endereco_pontoreferencia"],
    condominio:["condominio","endereco_condominio"], codigo_municipio_ibge:["codigoMunicipio","codigo_municipio","codigoIbge","codigo_ibge","codMunicipio","endereco_codigo_municipio"],
    latitude_longitude:["latitudeLongitude","latitude_longitude","endereco_latitude_longitude","coordenadas"],
  };
  const dados: Record<string,string> = {};
  for (const [chave,nomes] of Object.entries(aliases)) {
    let valor = primeiro(row,nomes);
    if (chave === "rg_data_expedicao") valor = dataNascimento(valor);
    if (valor && !/^(null|undefined|[-]+)$/i.test(valor)) dados[chave]=valor.slice(0,250);
  }
  for (const [chave,nomes] of Object.entries(enderecoAliases)) {
    const valor = primeiro(endereco,nomes) || primeiro(row,nomes);
    if (valor && !/^(null|undefined|[-]+)$/i.test(valor)) dados[chave]=valor.slice(0,250);
  }
  if (!dados.latitude_longitude) {
    const lat=primeiro(endereco,["latitude"]) || primeiro(row,["endereco_latitude","latitude"]);
    const lng=primeiro(endereco,["longitude"]) || primeiro(row,["endereco_longitude","longitude"]);
    if (lat && lng && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) &&
      Math.abs(Number(lat))<=90 && Math.abs(Number(lng))<=180) dados.latitude_longitude=lat+", "+lng;
  }
  return dados;
}

function tratarCliente(row: Json): ClienteExterno | null {
  const id = primeiro(row, ["id", "clienteId", "cliente_id", "cliente", "codigo", "cod_cliente"]);
  const nome = primeiro(row, [
    "nome", "nome_razao", "razao_social", "razaoSocial", "nomeFantasia", "nome_fantasia",
  ]);
  if (!id || !nome) return null;
  const contratoRows = listaObjetos(row.contratos);
  const contratosDetalhes = detalhesContratos(row);
  const principal = contratosDetalhes.find((c) => /^ativ[oa]$/i.test(c.status))
    || contratosDetalhes.find((c) => /suspens/i.test(c.status))
    || contratosDetalhes[0];
  const endereco = objeto(row.endereco || row.endereco_cadastro);
  const documento = apenasDigitos(primeiro(row, [
    "cpfCnpj", "cpfcnpj", "cpf_cnpj", "documento", "cpf", "cnpj",
  ]));
  const nascimento = dataNascimento(
    row.dataNascimento ?? row.data_nascimento ?? row.nascimento
    ?? contratoRows.find((c) => c.dataNascimento)?.dataNascimento,
  );
  return {
    id, nome,
    nomeSocial: primeiro(row, ["nomeSocial","nome_social"]),
    dadosAdicionais: dadosCadastraisSgp(row,endereco),
    documento: [11, 14].includes(documento.length) ? documento : "",
    email: emailsCliente(row, contratoRows),
    nascimento,
    telefones: telefonesCliente(row, contratoRows),
    tipoPessoa: documento.length === 14 ||
      /jur[ií]dica/i.test(primeiro(row, ["tipo_pessoa", "tipo"]))
      ? "juridica" : "fisica",
    status: statusPrincipal(contratosDetalhes, row),
    plano: principal?.plano || planoContrato(row),
    contrato: principal?.id || "",
    contratosDetalhes,
    titulos: titulosCliente(row,id),
    endereco: {
      cep: primeiro(endereco, ["cep"]) || primeiro(row, ["cep", "endereco_cep"]),
      logradouro: primeiro(endereco, ["logradouro", "endereco", "rua"]) ||
        primeiro(row, ["logradouro", "endereco_logradouro"]),
      numero: primeiro(endereco, ["numero"]) || primeiro(row, ["numero", "endereco_numero"]),
      bairro: primeiro(endereco, ["bairro"]) || primeiro(row, ["bairro", "endereco_bairro"]),
      cidade: primeiro(endereco, ["cidade"]) || primeiro(row, ["cidade", "endereco_cidade"]),
      estado: primeiro(endereco, ["uf", "estado"]) || primeiro(row, ["estado", "uf", "endereco_uf"]),
      complemento: primeiro(endereco, ["complemento"]) || primeiro(row, ["complemento", "endereco_complemento"]),
    },
  };
}
function mesclarClientes(clientes: ClienteExterno[]): ClienteExterno[] {
  const porId = new Map<string, ClienteExterno>();
  for (const item of clientes) {
    const anterior = porId.get(item.id);
    if (!anterior) { porId.set(item.id, item); continue; }
    const contratos = [...anterior.contratosDetalhes];
    for (const contrato of item.contratosDetalhes) {
      if (!contratos.some((c) => c.id === contrato.id)) contratos.push(contrato);
    }
    const principal = contratos.find((c) => /^ativ[oa]$/i.test(c.status))
      || contratos.find((c) => /suspens/i.test(c.status)) || contratos[0];
    porId.set(item.id, {
      ...anterior,
      documento: anterior.documento || item.documento,
      email: anterior.email || item.email,
      nascimento: anterior.nascimento || item.nascimento,
      nomeSocial: anterior.nomeSocial || item.nomeSocial,
      dadosAdicionais: {...item.dadosAdicionais,...anterior.dadosAdicionais},
      telefones: [...new Set([...anterior.telefones, ...item.telefones])].slice(0, 3),
      contratosDetalhes: contratos,
      titulos: anterior.titulos === undefined && item.titulos === undefined ? undefined : [...new Map([...(anterior.titulos || []),...(item.titulos || [])].map(t=>[t.id,t])).values()],
      plano: principal?.plano || "",
      status: statusPrincipal(contratos, objeto({})),
      contrato: principal?.id || "",
      endereco: Object.fromEntries(
        Object.entries(anterior.endereco).map(([key, value]) => [
          key, value || item.endereco[key as keyof ClienteExterno["endereco"]],
        ]),
      ) as ClienteExterno["endereco"],
    });
  }
  return [...porId.values()];
}

function descriptografarToken(criptografado: string): string {
  const segredo = process.env.CREDENTIALS_ENCRYPTION_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!segredo) throw new Error("A chave de criptografia das integrações não está configurada.");
  const partes = criptografado.split(":");
  if (partes.length !== 4 || partes[0] !== "v1") throw new Error("Credencial da integração inválida.");
  const decipher = createDecipheriv(
    "aes-256-gcm", createHash("sha256").update(segredo).digest(),
    Buffer.from(partes[1], "base64"),
  );
  decipher.setAuthTag(Buffer.from(partes[2], "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(partes[3], "base64")),
    decipher.final(),
  ]).toString("utf8").replace(/[\s\u200B-\u200D\uFEFF]/g, "");
}

export async function listarConexoesClientes(empresaId: string): Promise<Omit<ConexaoClientes, "token_criptografado">[]> {
  const { data, error } = await supabase
    .from("integracoes_api_externas")
    .select("id,empresa_id,nome,tipo,base_url,codigo_empresa,status,padrao,clientes_listagem_validada_em,clientes_mapeamento_json")
    .eq("empresa_id", empresaId)
    .eq("tipo", "sgp")
    .eq("status", "ativa")
    .order("padrao", { ascending: false })
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data || []) as Omit<ConexaoClientes, "token_criptografado">[];
}
export async function carregarConexaoClientes(empresaId: string, integracaoId: string): Promise<ConexaoClientes> {
  const { data, error } = await supabase
    .from("integracoes_api_externas")
    .select("id,empresa_id,nome,tipo,base_url,codigo_empresa,token_criptografado,status,padrao,clientes_listagem_validada_em,clientes_mapeamento_json")
    .eq("empresa_id", empresaId)
    .eq("id", integracaoId)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.status !== "ativa" || data.tipo !== "sgp") {
    throw new Error("A integração não está conectada ou ainda não possui conector de clientes mapeado.");
  }
  return data as ConexaoClientes;
}
export async function resolverConexaoClientes(empresaId: string, integracaoId?: string): Promise<ConexaoClientes> {
  const explicita = String(integracaoId || "").trim();
  if (explicita) return carregarConexaoClientes(empresaId, explicita);
  const { data, error } = await supabase
    .from("integracoes_api_externas")
    .select("id,empresa_id,nome,tipo,base_url,codigo_empresa,token_criptografado,status,padrao,clientes_listagem_validada_em,clientes_mapeamento_json")
    .eq("empresa_id", empresaId)
    .eq("tipo", "sgp")
    .eq("status", "ativa")
    .order("padrao", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Nenhuma conexão ativa está disponível para consultar clientes.");
  return data as ConexaoClientes;
}

function destinoSgp(conexao: ConexaoClientes): URL {
  const base = new URL(conexao.base_url);
  if (base.protocol !== "https:" || !base.hostname.includes(".")) {
    throw new Error("O SGP deve estar configurado em um endereço HTTPS público.");
  }
  if (base.username || base.password || base.search || base.hash || (base.port && base.port!=="443")) throw new Error("URL da integração inválida.");
  const caminho=base.pathname.replace(/\/+$/,"");
  // Compatibilidade com conexões antigas (domínio ou rota individual).
  // A rota de listagem configurada é usada diretamente.
  if (!caminho || caminho==="/br" || /^\/(?:br\/)?api\/ura\/consultacliente$/.test(caminho)) {
    const prefix=caminho.startsWith("/br")?"/br":"";
    return new URL(prefix+"/api/ura/clientes/",base.origin);
  }
  if (/\/api\/ura\/clientes$/.test(caminho)) base.pathname=caminho+"/";
  return base;
}
async function validarDestino(destino: URL) {
  if (isIP(destino.hostname) || /(^localhost$|\.local$|\.internal$)/i.test(destino.hostname)) {
    throw new Error("Endereço privado não permitido para integração.");
  }
  const addrs = await lookup(destino.hostname, { all: true, verbatim: true });
  if (!addrs.length || addrs.some(({ address }) => {
    if (isIP(address) === 4) {
      const [a, b] = address.split(".").map(Number);
      return a === 0 || a === 10 || a === 127 || a === 169 && b === 254
        || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168
        || a === 100 && b >= 64 && b <= 127 || a >= 224;
    }
    return !/^[23]/.test(address) || /^(fc|fd|fe8|fe9|fea|feb|::1|::ffff:)/i.test(address);
  })) {
    throw new Error("O SGP não possui um endereço público válido.");
  }
}

function interpretarPagina(dados: unknown, offset: number, limite: number): PaginaClientes {
  const root = objeto(dados);
  const blocos = [root, objeto(root.data), objeto(root.result), objeto(root.response)];
  let lista: unknown[] | null = Array.isArray(dados) ? dados : null;
  let origem = "array";
  for (const bloco of blocos) {
    for (const chave of ["clientes", "results", "data", "registros", "items"]) {
      if (Array.isArray(bloco[chave])) {
        lista = bloco[chave] as unknown[];
        origem = chave;
        break;
      }
    }
    if (lista) break;
  }
  if (!lista) throw new Error("O SGP respondeu, mas não apresentou uma lista de clientes reconhecível.");
  const referencia = blocos.find((x) => x.total !== undefined || x.count !== undefined || x.total_clientes !== undefined || objeto(x.paginacao).total !== undefined) || root;
  const totalBruto = referencia.total ?? referencia.count ?? referencia.total_clientes ?? objeto(referencia.paginacao).total;
  const total = Number.isFinite(Number(totalBruto)) && totalBruto !== null && totalBruto !== undefined
    ? Number(totalBruto) : null;
  const primeira = objeto(lista[0]);
  const contato = objeto(primeira.contatos);
  const clientes = lista.map((x) => tratarCliente(objeto(x))).filter((x): x is ClienteExterno => !!x);
  return {
    clientes, total, recebidos: lista.length,
    chaves: Object.keys(primeira).slice(0, 90).sort(),
    chavesContatos: Object.keys(contato).slice(0, 40).sort(),
    offset, limite, origem,
  };
}
export async function listarPaginaClientes(
  conexao: ConexaoClientes,
  params: { offset?: number; limite?: number; nome?: string; cpfcnpj?: string } = {},
): Promise<PaginaClientes> {
  const destino = destinoSgp(conexao);
  await validarDestino(destino);
  const token = descriptografarToken(conexao.token_criptografado || "");
  const app = String(conexao.codigo_empresa || "").trim();
  if (!app || !token) throw new Error("Token ou App não configurado na integração SGP.");
  const offset = Math.max(0, Math.floor(params.offset || 0));
  const limite = Math.min(100, Math.max(1, Math.floor(params.limite || 100)));
  const body = new URLSearchParams({
    token, app, offset: String(offset), limit: String(limite),
  });
  if (params.cpfcnpj) body.set("cpfcnpj", params.cpfcnpj.replace(/\D/g, ""));
  if (params.nome) body.set("nome", params.nome.trim());
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 18_000);
  try {
    const resposta = await fetch(destino, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
    });
    if (resposta.status === 401 || resposta.status === 403) {
      throw new Error("O SGP recusou Token + App ou a rota de listagem não está autorizada.");
    }
    if (!resposta.ok) throw new Error("A listagem de clientes SGP retornou HTTP " + resposta.status + ".");
    const dados: unknown = await resposta.json().catch(() => null);
    const envelope = objeto(dados);
    if (typeof envelope.detail === "string" && /credencia|autentic|token/i.test(envelope.detail)) {
      throw new Error("O SGP recusou a autenticação na consulta de clientes.");
    }
    return interpretarPagina(dados, offset, limite);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("O SGP não respondeu à consulta de clientes em 18 segundos.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function semAcentos(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
}
function correspondeBusca(cliente: ClienteExterno, query: string, porDocumento: boolean): boolean {
  return porDocumento
    ? cliente.documento === query.replace(/\D/g, "")
    : semAcentos(cliente.nome).includes(semAcentos(query));
}
export async function buscarClientesIntegracao(
  conexao: ConexaoClientes, consulta: string,
): Promise<ClienteExterno[]> {
  const doc = consulta.replace(/\D/g, "");
  const porDocumento = [11, 14].includes(doc.length);
  const limite = 100;
  let offset = 0;
  let total: number | null = null;
  let ultimoPrimeiroId = "";
  const lista: ClienteExterno[] = [];
  for (let pagina = 0; pagina < 20; pagina += 1) {
    const retorno = await listarPaginaClientes(conexao, {
      offset, limite, ...(porDocumento ? { cpfcnpj: doc } : { nome: consulta }),
    });
    if (retorno.total !== null) total = retorno.total;
    if (!retorno.recebidos) return mesclarClientes(lista);
    const primeiroId = retorno.clientes[0]?.id || "";
    if (ultimoPrimeiroId && primeiroId === ultimoPrimeiroId) {
      throw new Error("O ERP repetiu a mesma página durante a busca; confira a paginação.");
    }
    ultimoPrimeiroId = primeiroId;
    lista.push(...retorno.clientes.filter((x) => correspondeBusca(x, consulta, porDocumento)));
    offset += retorno.recebidos;
    if ((total === null && retorno.recebidos < limite) || (total !== null && offset >= total)) {
      return mesclarClientes(lista);
    }
  }
  throw new Error("A consulta por nome atingiu o limite de páginas. Configure a pesquisa filtrada do ERP.");
}

export async function atualizarClienteVinculado(
  conexao: ConexaoClientes, externoId: string, documento: string,
): Promise<ClienteExterno> {
  const doc=apenasDigitos(documento);
  if (![11,14].includes(doc.length)) throw new Error("O cadastro precisa de CPF/CNPJ válido para atualizar pelo ERP.");
  let offset=0;
  const vistos=new Set<string>();
  for(let pagina=0;pagina<20;pagina++){
    const resultado=await listarPaginaClientes(conexao,{cpfcnpj:doc,offset,limite:100});
    const cliente=resultado.clientes.find(c=>c.id===externoId && c.documento===doc);
    if(cliente)return cliente;
    if(!resultado.recebidos)break;
    const primeiroId=resultado.clientes[0]?.id;
    if(!primeiroId||vistos.has(primeiroId))break;
    vistos.add(primeiroId);
    offset+=resultado.recebidos;
    if(resultado.total!==null?offset>=resultado.total:resultado.recebidos<100)break;
  }
  throw new Error("O ERP não retornou o cliente vinculado com o mesmo documento. Verifique o vínculo.");
}

export type ResultadoImportacao = { criados: number; atualizados: number; ignorados: number; pessoaIds: string[] };

export async function importarClientes(
  empresaId: string, integracaoId: string, clientes: ClienteExterno[],
): Promise<ResultadoImportacao> {
  if (!clientes.length) return { criados: 0, atualizados: 0, ignorados: 0, pessoaIds: [] };
  if (clientes.length > 100) throw new Error("O lote excedeu o limite de 100 clientes.");
  // Uma transação no PostgreSQL preserva o vínculo com pessoas e contatos,
  // resolve duplicações por CPF/CNPJ normalizado e impede sobrescrever conversas.
  const { data, error } = await supabase.rpc("importar_clientes_integracao", {
    p_empresa_id: empresaId,
    p_integracao_id: integracaoId,
    p_clientes: clientes,
  });
  if (error) throw new Error("Falha ao atualizar a base local de clientes da integração.");
  const resultado = objeto(data);
  return {
    criados: Number(resultado.criados || 0),
    atualizados: Number(resultado.atualizados || 0),
    ignorados: Number(resultado.ignorados || 0),
    pessoaIds: Array.isArray(resultado.pessoa_ids)
      ? resultado.pessoa_ids.filter((x): x is string => typeof x === "string")
      : [],
  };
}


export type SelecaoContratoSgp = {
  cliente: ClienteExterno;
  contrato: ContratoExterno | null;
  requerSelecao: boolean;
  contratosOpcoes: string;
};
export function formatarContratosOpcoes(contratos:ContratoExterno[]):string {
  return contratos.map((contrato)=>{
    const detalhes=[
      contrato.plano ? "Plano: "+contrato.plano : "",
      contrato.endereco ? "Endereço: "+contrato.endereco : "",
      contrato.valor!==null ? "Valor: "+contrato.valor.toLocaleString("pt-BR",{style:"currency",currency:"BRL"}) : "",
      contrato.status ? "Status: "+contrato.status : "",
    ].filter(Boolean);
    return "Contrato "+contrato.id+(detalhes.length?"\n"+detalhes.join(" · "):"");
  }).join("\n\n");
}
export async function prepararSelecaoContratoSgp(
  conexao:ConexaoClientes,documento:string,contratoInformado:string="",
):Promise<SelecaoContratoSgp>{
  const doc=apenasDigitos(documento);
  if(![11,14].includes(doc.length))throw new Error("Informe um CPF ou CNPJ válido.");
  const clientes=await buscarClientesIntegracao(conexao,doc);
  if(!clientes.length)throw new Error("Cliente não encontrado no SGP.");
  if(clientes.length>1)throw new Error("O SGP retornou mais de um cliente para este documento.");
  const cliente=clientes[0];
  const contratos=cliente.contratosDetalhes.filter(c=>{
    if(!c.id)return false;
    const status=String(c.status||"").toLowerCase();
    return !/cancelad|inativ|encerrad|rescind|desativ/.test(status);
  });
  if(!contratos.length)throw new Error("Nenhum contrato ativo foi encontrado para este cliente.");
  const informado=String(contratoInformado||"").trim();
  if(informado){
    const contrato=contratos.find(c=>c.id===informado);
    if(!contrato)throw new Error("O contrato informado não pertence ao CPF/CNPJ consultado.");
    return {cliente,contrato,requerSelecao:false,contratosOpcoes:formatarContratosOpcoes(contratos)};
  }
  if(contratos.length===1)return {cliente,contrato:contratos[0],requerSelecao:false,contratosOpcoes:formatarContratosOpcoes(contratos)};
  return {cliente,contrato:null,requerSelecao:true,contratosOpcoes:formatarContratosOpcoes(contratos)};
}

export type LiberacaoConfiancaSgp = { integracao_id:string; cliente_id:string; cliente_nome:string; documento:string; contrato:string; protocolo:string; liberado:boolean; liberado_dias:number|null; mensagem:string };
export async function solicitarLiberacaoConfiancaSgp(conexao:ConexaoClientes,documento:string,contratoInformado:string=""):Promise<LiberacaoConfiancaSgp>{
  if(conexao.tipo!=="sgp")throw new Error("A conexão selecionada não suporta desbloqueio de confiança.");
  const doc=apenasDigitos(documento);if(![11,14].includes(doc.length))throw new Error("Informe um CPF ou CNPJ válido para solicitar o desbloqueio.");
  const selecao=await prepararSelecaoContratoSgp(conexao,doc,contratoInformado);
  if(selecao.requerSelecao||!selecao.contrato)throw new Error("Selecione o contrato antes de solicitar o desbloqueio de confiança.");
  const cliente=selecao.cliente,contrato=selecao.contrato;
  const destino=destinoOperacaoSgp(conexao,"liberacaopromessa");await validarDestino(destino);const token=descriptografarToken(conexao.token_criptografado||""),app=String(conexao.codigo_empresa||"").trim();if(!app||!token)throw new Error("Token ou App não configurado na integração SGP.");
  const body=new FormData();body.set("token",token);body.set("app",app);body.set("contrato",contrato.id);const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20_000);
  try{const resposta=await fetch(destino,{method:"POST",headers:{Accept:"application/json"},body,redirect:"manual",cache:"no-store",signal:controller.signal});if(resposta.status===401||resposta.status===403)throw new Error("O SGP recusou Token + App para o desbloqueio de confiança.");if(!resposta.ok)throw new Error("O desbloqueio de confiança SGP retornou HTTP "+resposta.status+".");const dados:unknown=await resposta.json().catch(()=>null),root=objeto(dados);const status=texto(root.status),liberado=root.liberado===true||texto(root.liberado)==="true"||status==="1";const dias=Number(root.liberado_dias??root.liberadoDias??root.dias),mensagem=primeiro(root,["msg","mensagem","message"]);return {integracao_id:conexao.id,cliente_id:cliente.id,cliente_nome:cliente.nome,documento:cliente.documento||doc,contrato:primeiro(root,["contratoId","contrato"])||contrato.id,protocolo:primeiro(root,["protocolo"]),liberado,liberado_dias:Number.isFinite(dias)&&dias>=0?dias:null,mensagem:mensagem||(liberado?"Desbloqueio de confiança realizado pelo SGP.":"O SGP não autorizou o desbloqueio de confiança.")};}catch(error){if(error instanceof Error&&error.name==="AbortError")throw new Error("O SGP não respondeu ao desbloqueio de confiança em 20 segundos.");throw error}finally{clearTimeout(timeout)}
}
export type SegundaViaCobranca = {
  integracao_id: string;
  contrato: string;
  titulo_externo_id: string;
  protocolo: string;
  valor: number | null;
  vencimento: string | null;
  valor_original: number | null;
  vencimento_original: string | null;
  pix_copia_cola: string;
  linha_digitavel: string;
  codigo_barras: string;
  link: string;
};

function destinoOperacaoSgp(conexao: ConexaoClientes, operacao: "fatura2via" | "liberacaopromessa" | `pagamento/pix/${string}`): URL {
  const base = new URL(conexao.base_url);
  if (base.protocol !== "https:" || !base.hostname.includes(".") || base.username || base.password ||
      base.search || base.hash || (base.port && base.port !== "443")) {
    throw new Error("URL da integração SGP inválida.");
  }
  const prefixo = base.pathname.replace(/\/+$/, "").startsWith("/br") ? "/br" : "";
  const caminhoOperacao = operacao.startsWith("/") ? operacao.slice(1) : operacao;
  return new URL(prefixo + "/api/ura/" + caminhoOperacao + (caminhoOperacao.endsWith("/") ? "" : "/"), base.origin);
}

function linkHttpsSeguro(raw: unknown): string {
  const valor = texto(raw);
  if (!valor) return "";
  try {
    const url = new URL(valor);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

function localizarSegundaVia(dados: unknown, tituloExternoId: string): Json {
  const root = objeto(dados);
  const links = Array.isArray(root.links) ? root.links.map(objeto) : [];
  if (!links.length) return root;
  const procurado = String(tituloExternoId || "").trim();
  return links.find((item) => primeiro(item, ["fatura", "id", "titulo_id", "titulo"]) === procurado)
    || links[0];
}

async function solicitarPixSgp(conexao:ConexaoClientes,fatura:string,token:string,app:string):Promise<{pix:string;link:string}> {
  const id=String(fatura||"").trim();
  if(!/^\d+$/.test(id))return {pix:"",link:""};
  const destino=destinoOperacaoSgp(conexao,`pagamento/pix/${id}`);
  await validarDestino(destino);
  const body=new FormData();
  body.set("token",token);body.set("app",app);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),20_000);
  try{
    const resposta=await fetch(destino,{method:"POST",headers:{Accept:"application/json"},body,redirect:"manual",cache:"no-store",signal:controller.signal});
    if(resposta.status===401||resposta.status===403)throw new Error("O SGP recusou Token + App para gerar o PIX.");
    if(!resposta.ok)throw new Error("A geração de PIX SGP retornou HTTP "+resposta.status+".");
    const dados:unknown=await resposta.json().catch(()=>null);
    const root=objeto(dados);
    const pix=primeiro(root,["codigoPix","codigopix","codigo_pix","pix","pixCopiaCola","pix_copia_cola","qrcode","qrCode","payload"])
      || primeiro(objeto(root.data),["codigoPix","codigopix","codigo_pix","pix","pixCopiaCola","pix_copia_cola","qrcode","qrCode","payload"]);
    const link=linkHttpsSeguro(root.link_pix)||linkHttpsSeguro(root.linkPix)||linkHttpsSeguro(root.link)
      ||linkHttpsSeguro(objeto(root.data).link_pix)||linkHttpsSeguro(objeto(root.data).linkPix)||linkHttpsSeguro(objeto(root.data).link);
    return {pix,link};
  }catch(error){
    if(error instanceof Error&&error.name==="AbortError")throw new Error("O SGP não respondeu à geração de PIX em 20 segundos.");
    throw error;
  }finally{clearTimeout(timeout);}
}

/**
 * Solicita a cobrança no ERP. Esta operação não substitui a sincronização do cliente:
 * os consumidores devem atualizar /clientes antes de chamar a segunda via.
 */
export async function solicitarSegundaViaSgp(
  conexao: ConexaoClientes,
  params: { contrato: string; tituloExternoId: string },
): Promise<SegundaViaCobranca> {
  if (conexao.tipo !== "sgp") throw new Error("A conexão selecionada não suporta solicitação de cobrança.");
  const contrato = String(params.contrato || "").trim();
  if (!contrato) throw new Error("O título não possui contrato SGP para solicitar a segunda via.");
  const destino = destinoOperacaoSgp(conexao, "fatura2via");
  await validarDestino(destino);
  const token = descriptografarToken(conexao.token_criptografado || "");
  const app = String(conexao.codigo_empresa || "").trim();
  if (!app || !token) throw new Error("Token ou App não configurado na integração SGP.");

  const body = new FormData();
  body.set("token", token);
  body.set("app", app);
  body.set("contrato", contrato);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const resposta = await fetch(destino, {
      method: "POST",
      headers: { Accept: "application/json" },
      body,
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
    });
    if (resposta.status === 401 || resposta.status === 403) {
      throw new Error("O SGP recusou Token + App para solicitar a segunda via.");
    }
    if (!resposta.ok) throw new Error("A solicitação de segunda via SGP retornou HTTP " + resposta.status + ".");
    const dados: unknown = await resposta.json().catch(() => null);
    const root = objeto(dados);
    const status = texto(root.status);
    if (status && status !== "1" && !/sucesso|ok/i.test(status)) {
      throw new Error(texto(root.msg) || "O SGP não disponibilizou uma segunda via para este contrato.");
    }
    const item = localizarSegundaVia(dados, params.tituloExternoId);
    const linha = primeiro(item, ["linhadigitavel", "linhaDigitavel", "linha_digitavel"])
      || primeiro(root, ["linhadigitavel", "linhaDigitavel", "linha_digitavel"]);
    let pix = primeiro(item, ["codigoPix", "codigopix", "codigo_pix", "pix", "pixCopiaCola", "pix_copia_cola", "qrcode"])
      || primeiro(root, ["codigoPix", "codigopix", "codigo_pix", "pix", "pixCopiaCola", "pix_copia_cola", "qrcode"]);
    const barras = primeiro(item, ["codigoBarras", "codigo_barras", "codigobarras"])
      || primeiro(root, ["codigoBarras", "codigo_barras", "codigobarras"]);
    let link = linkHttpsSeguro(item.link) || linkHttpsSeguro(root.link);
    // /fatura2via pode retornar somente boleto. O SGP expõe PIX como operação própria por fatura.
    // A falha de PIX não invalida uma segunda via que já possua boleto/link.
    if (!pix) {
      try {
        const pixGerado=await solicitarPixSgp(conexao,primeiro(item,["fatura","id","titulo_id","titulo"])||params.tituloExternoId,token,app);
        pix=pixGerado.pix;
        if(!link&&pixGerado.link)link=pixGerado.link;
      } catch (error) {
        if (!linha && !barras && !link) throw error;
      }
    }
    if (!linha && !pix && !barras && !link) {
      throw new Error(texto(root.msg) || "O SGP respondeu, mas não retornou uma forma de pagamento utilizável.");
    }
    return {
      integracao_id: conexao.id,
      contrato,
      titulo_externo_id: primeiro(item, ["fatura", "id", "titulo_id", "titulo"]) || params.tituloExternoId,
      protocolo: primeiro(root, ["protocolo"]),
      valor: dinheiro(item.valor ?? root.valor),
      vencimento: dataTitulo(item.vencimento ?? root.vencimento),
      valor_original: dinheiro(item.valor_original ?? root.valor_original),
      vencimento_original: dataTitulo(item.vencimento_original ?? root.vencimento_original),
      pix_copia_cola: pix,
      linha_digitavel: linha,
      codigo_barras: barras,
      link,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("O SGP não respondeu à solicitação de segunda via em 20 segundos.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
