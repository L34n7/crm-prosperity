import "server-only";
import { createDecipheriv, createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { normalizarTelefoneBrasilParaWhatsApp } from "@/lib/contatos/normalizar-telefone";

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
export type ClienteExterno = {
  id: string;
  nome: string;
  documento: string;
  email: string;
  telefones: string[];
  tipoPessoa: "fisica" | "juridica";
  status: string;
  plano: string;
  contrato: string;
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
function numeros(valor: unknown) {
  return texto(valor).replace(/\D/g, "");
}
function tratarCliente(row: Json): ClienteExterno | null {
  const id = primeiro(row, ["id", "clienteId", "cliente_id", "cliente", "codigo", "cod_cliente"]);
  const nome = primeiro(row, ["nome", "nome_razao", "razao_social", "razaoSocial", "nomeFantasia", "nome_fantasia"]);
  if (!id || !nome) return null;
  const documento = numeros(primeiro(row, ["cpfCnpj", "cpfcnpj", "cpf_cnpj", "documento", "cpf", "cnpj"]));
  const contato = objeto(row.contatos);
  const endereco = objeto(row.endereco || row.endereco_cadastro);
  const telefonesRaw = Array.isArray(contato.telefones) ? contato.telefones : Array.isArray(row.telefones) ? row.telefones : [];
  const candidatos = [
    ...telefonesRaw.map((item) => typeof item === "object" && item !== null
      ? primeiro(objeto(item), ["numero", "telefone", "celular"]) : texto(item)),
    primeiro(row, ["telefone", "telefone1", "telefone_1", "celular", "fone"]),
    primeiro(row, ["telefone2", "telefone_2", "fone2"]),
    primeiro(contato, ["celular", "telefone", "telefone1", "telefone_1"]),
  ];
  const telefones = [...new Set(candidatos.map((item) =>
    normalizarTelefoneBrasilParaWhatsApp(item),
  ).filter((item) => item.length >= 12 && item.length <= 15))].slice(0, 3);

  return {
    id, nome,
    documento: [11, 14].includes(documento.length) ? documento : "",
    email: primeiro(row, ["email", "email1", "email_1"]) || primeiro(contato, ["email"]),
    telefones,
    tipoPessoa: documento.length === 14 || /jur[ií]dica/i.test(primeiro(row, ["tipo_pessoa", "tipo"]))
      ? "juridica" : "fisica",
    status: primeiro(row, ["status", "status_nome", "situacao", "status_cliente"]),
    plano: primeiro(row, ["plano", "plano_nome", "nome_plano"]),
    contrato: primeiro(row, ["contrato", "contratoId", "contrato_id"]),
    endereco: {
      cep: primeiro(endereco, ["cep"]) || primeiro(row, ["cep"]),
      logradouro: primeiro(endereco, ["logradouro", "endereco", "rua"]) || primeiro(row, ["logradouro"]),
      numero: primeiro(endereco, ["numero"]) || primeiro(row, ["numero"]),
      bairro: primeiro(endereco, ["bairro"]) || primeiro(row, ["bairro"]),
      cidade: primeiro(endereco, ["cidade"]) || primeiro(row, ["cidade"]),
      estado: primeiro(endereco, ["uf", "estado"]) || primeiro(row, ["estado", "uf"]),
      complemento: primeiro(endereco, ["complemento"]) || primeiro(row, ["complemento"]),
    },
  };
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
    .select("id,empresa_id,nome,tipo,base_url,codigo_empresa,status,clientes_listagem_validada_em,clientes_mapeamento_json")
    .eq("empresa_id", empresaId)
    .eq("tipo", "sgp")
    .eq("status", "ativa");
  if (error) throw error;
  return (data || []) as Omit<ConexaoClientes, "token_criptografado">[];
}
export async function carregarConexaoClientes(empresaId: string, integracaoId: string): Promise<ConexaoClientes> {
  const { data, error } = await supabase
    .from("integracoes_api_externas")
    .select("id,empresa_id,nome,tipo,base_url,codigo_empresa,token_criptografado,status,clientes_listagem_validada_em,clientes_mapeamento_json")
    .eq("empresa_id", empresaId)
    .eq("id", integracaoId)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.status !== "ativa" || data.tipo !== "sgp") {
    throw new Error("A integração não está conectada ou ainda não possui conector de clientes mapeado.");
  }
  return data as ConexaoClientes;
}
function destinoSgp(conexao: ConexaoClientes): URL {
  const base = new URL(conexao.base_url);
  if (base.protocol !== "https:" || !base.hostname.includes(".")) {
    throw new Error("O SGP deve estar configurado em um endereço HTTPS público.");
  }
  const prefix = /\/br(?:\/|$)/.test(base.pathname) ? "/br" : "";
  return new URL(prefix + "/api/ura/clientes/", base.origin);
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
  const referencia = blocos.find((x) => x.total !== undefined || x.count !== undefined || x.total_clientes !== undefined) || root;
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
