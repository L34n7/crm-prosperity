import { parametrosRecurso, testarRecurso, urlRecurso } from "@/lib/integracoes/testar-recurso";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import {
  bloquearSemPermissao,
  usuarioTemPermissao,
} from "@/lib/permissoes/servidor";

const supabase = getSupabaseAdmin();

async function contexto() {
  const resultado = await getUsuarioContexto();
  if (!resultado.ok) return resultado;

  if (!resultado.usuario.empresa_id) {
    return {
      ok: false as const,
      status: 403 as const,
      error: "Usuário sem empresa vinculada.",
    };
  }

  return {
    ok: true as const,
    usuario: resultado.usuario,
    empresaId: resultado.usuario.empresa_id,
  };
}

function respostaErro(error: unknown, status = 500) {
  return NextResponse.json(
    {
      ok: false,
      error: error instanceof Error ? error.message : "Erro interno.",
    },
    { status },
  );
}

function normalizarBaseUrl(valor: unknown) {
  return String(valor || "").trim();
}

function validarUrlHttps(valor: string) {
  try {
    const url = new URL(valor);
    if (url.protocol !== "https:") throw new Error();
    return url;
  } catch {
    throw new Error("Use uma URL HTTPS válida.");
  }
}

function enderecoIpv4Privado(endereco: string) {
  const partes = endereco.split(".").map(Number);
  if (partes.length !== 4 || partes.some((parte) => Number.isNaN(parte))) {
    return true;
  }

  const [a, b] = partes;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function enderecoPrivado(endereco: string) {
  const versao = isIP(endereco);
  if (versao === 4) return enderecoIpv4Privado(endereco);

  if (versao === 6) {
    const valor = endereco.toLowerCase();
    return (
      valor === "::" ||
      valor === "::1" ||
      valor.startsWith("fc") ||
      valor.startsWith("fd") ||
      valor.startsWith("fe8") ||
      valor.startsWith("fe9") ||
      valor.startsWith("fea") ||
      valor.startsWith("feb") ||
      valor.startsWith("2001:db8") ||
      valor.startsWith("::ffff:127.") ||
      valor.startsWith("::ffff:10.") ||
      valor.startsWith("::ffff:192.168.")
    );
  }

  return true;
}

async function validarDestinoExterno(url: URL) {
  const hostname = url.hostname.toLowerCase();

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    !hostname.includes(".")
  ) {
    throw new Error("A URL deve apontar para um servidor público.");
  }

  if (isIP(hostname) && enderecoPrivado(hostname)) {
    throw new Error("Endereços privados ou locais não são permitidos.");
  }

  const enderecos = await lookup(hostname, { all: true, verbatim: true });
  if (!enderecos.length || enderecos.some((item) => enderecoPrivado(item.address))) {
    throw new Error("A URL não pode resolver para uma rede privada ou local.");
  }
}

function criptografarToken(valor: string) {
  const segredo =
    process.env.CREDENTIALS_ENCRYPTION_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY;

  if (!segredo) {
    throw new Error(
      "Configure CREDENTIALS_ENCRYPTION_KEY para armazenar credenciais externas.",
    );
  }

  const chave = createHash("sha256").update(segredo).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", chave, iv);
  const conteudo = Buffer.concat([
    cipher.update(valor, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    "v1",
    iv.toString("base64"),
    tag.toString("base64"),
    conteudo.toString("base64"),
  ].join(":");
}


function tipoConector(valor: unknown, baseUrl: string) {
  if (valor === "sgp") return "sgp";
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    if (hostname === "sgp.tsmx.com.br" || hostname.endsWith(".sgp.tsmx.com.br")) {
      return "sgp";
    }
  } catch {
    // A URL é validada antes da chamada externa.
  }
  return "api_rest";
}

function tokenNormalizado(valor: unknown, tipo: string) {
  const texto = String(valor || "");
  // Credenciais SGP são identificadores sem espaços; elimina TAB/zero-width copiados.
  return tipo === "sgp"
    ? texto.replace(/[\s\u200B-\u200D\uFEFF]/g, "")
    : texto.trim();
}

function descriptografarToken(valor: string) {
  const segredo =
    process.env.CREDENTIALS_ENCRYPTION_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY;
  if (!segredo) throw new Error("Chave de criptografia das integrações não configurada.");
  const partes = valor.split(":");
  if (partes.length !== 4 || partes[0] !== "v1") {
    throw new Error("Formato de credencial da integração não reconhecido.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    createHash("sha256").update(segredo).digest(),
    Buffer.from(partes[1], "base64"),
  );
  decipher.setAuthTag(Buffer.from(partes[2], "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(partes[3], "base64")),
    decipher.final(),
  ]).toString("utf8");
}

// A URL cadastrada determina a rota de teste. URLs antigas contendo
// apenas o domínio continuam funcionando como antes.
function endpointTesteConexao(url: URL, tipo: string) {
  const caminho = url.pathname.replace(/\/+$/, "");
  if (tipo === "sgp" && (!caminho || caminho === "/br")) {
    return caminho + "/api/ura/consultacliente/";
  }
  if (tipo === "sgp" && /^\/(?:br\/)?api\/ura\//.test(caminho)) {
    return caminho + "/";
  }
  return url.pathname;
}
function mesmaOrigemUrl(a: string, b: string) {
  return validarUrlHttps(a).origin === validarUrlHttps(b).origin;
}

type ParametrosTeste = {
  baseUrl: string;
  token: string;
  tipo: string;
  app: string;
  metodo: "GET" | "POST";
  formato: "query" | "form" | "json";
  valores: Record<string,string>;
};

async function executarTesteExterno({ baseUrl, token, tipo, app, metodo, formato, valores }: ParametrosTeste) {
  const urlBase = validarUrlHttps(baseUrl);
  const endpoint = endpointTesteConexao(urlBase,tipo);
  if (tipo === "sgp" && (!token || !app)) {
    throw new Error("Informe o Token e o App da aplicação SGP.");
  }
  const resultado = await testarRecurso({
    base:baseUrl,endpoint,metodo,formato,tipo,token,app,valores,
    validarJson: tipo === "sgp" ? (dados) => {
      if (!dados || typeof dados !== "object") {
        throw new Error("O SGP não retornou uma estrutura JSON válida.");
      }
      const obj = dados as Record<string,unknown>;
      if (typeof obj.detail === "string" && /credencia|autentic|token|permission|permiss/i.test(obj.detail)) {
        throw new Error("O SGP recusou as credenciais ou a permissão para este recurso.");
      }
      // Validação de negócio nas rotas conhecidas. Outros recursos não
      // precisam retornar contratos ou CPF para validar a comunicação.
      if (/\/api\/ura\/clientes\/$/.test(endpoint) && !Array.isArray(obj.clientes) && !Array.isArray(obj.results) && !Array.isArray(obj.data) && !Array.isArray(dados)) {
        throw new Error("O SGP respondeu, mas não retornou uma listagem de clientes.");
      }
      if (/\/api\/ura\/consultacliente\/$/.test(endpoint) && !("contratos" in obj) && !("msg" in obj)) {
        throw new Error("O SGP respondeu, mas o formato não corresponde à consulta individual.");
      }
    } : undefined,
  });
  if (resultado.http_status === 401 || resultado.http_status === 403) {
    throw new Error("O sistema externo recusou a autenticação ou a permissão para este recurso.");
  }
  if (resultado.http_status < 200 || resultado.http_status >= 300) {
    throw new Error("O sistema externo respondeu com erro HTTP " + resultado.http_status + ".");
  }
  return {
    status: resultado.http_status,
    message: "Recurso alcançado com HTTP " + resultado.http_status + " em " + resultado.duracao_ms + " ms. Valide a regra de negócio separadamente.",
  };
}

async function buscarIntegracaoParaTeste(id: string, empresaId: string) {
  const { data, error } = await supabase
    .from("integracoes_api_externas")
    .select("id,nome,tipo,base_url,codigo_empresa,status,token_criptografado")
    .eq("id", id)
    .eq("empresa_id", empresaId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function buscarIntegracaoDaEmpresa(id: string, empresaId: string) {
  const { data, error } = await supabase
    .from("integracoes_api_externas")
    .select("id,nome,status")
    .eq("id", id)
    .eq("empresa_id", empresaId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data;
}

export async function GET() {
  const ctx = await contexto();
  if (!ctx.ok) {
    return NextResponse.json(
      { ok: false, error: ctx.error },
      { status: ctx.status },
    );
  }

  const bloqueio = bloquearSemPermissao(
    ctx.usuario,
    "automacoes_api.visualizar",
    "Sem permissão para visualizar automações por API.",
  );
  if (bloqueio) return bloqueio;

  const [integracoesResult, rotinasResult, execucoesResult, templatesResult] =
    await Promise.all([
      supabase
        .from("integracoes_api_externas")
        .select(
          "id,nome,tipo,base_url,codigo_empresa,status,ultimo_teste_em,ultimo_erro,padrao,created_at",
        )
        .eq("empresa_id", ctx.empresaId)
        .order("created_at", { ascending: false }),
      supabase
        .from("automacoes_api_rotinas")
        .select(
          "id,nome,consulta_chave,endpoint,metodo,template_id,frequencia,horario,status,proxima_execucao_em,ultima_execucao_em,ultimo_erro,total_processados,integracao_id,created_at",
        )
        .eq("empresa_id", ctx.empresaId)
        .order("created_at", { ascending: false }),
      supabase
        .from("automacoes_api_execucoes")
        .select("status,mensagens_enviadas,iniciada_em")
        .eq("empresa_id", ctx.empresaId)
        .gte(
          "iniciada_em",
          new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
        ),
      supabase
        .from("whatsapp_templates")
        .select("id,nome,status")
        .eq("empresa_id", ctx.empresaId)
        .eq("status", "APPROVED")
        .order("nome"),
    ]);

  const erro =
    integracoesResult.error ||
    rotinasResult.error ||
    execucoesResult.error ||
    templatesResult.error;

  if (erro) return respostaErro(new Error(erro.message));

  const execucoes = execucoesResult.data || [];
  const concluidas = execucoes.filter((item) => item.status !== "executando");
  const sucessos = concluidas.filter((item) => item.status === "sucesso").length;

  return NextResponse.json({
    ok: true,
    pode_gerenciar: usuarioTemPermissao(
      ctx.usuario,
      "automacoes_api.gerenciar",
    ),
    integracoes: integracoesResult.data || [],
    rotinas: rotinasResult.data || [],
    templates: templatesResult.data || [],
    metricas: {
      total_rotinas: rotinasResult.data?.length || 0,
      rotinas_ativas:
        rotinasResult.data?.filter((item) => item.status === "ativa").length || 0,
      com_erro:
        rotinasResult.data?.filter((item) => item.status === "erro").length || 0,
      enviados_30_dias: execucoes.reduce(
        (total, item) => total + Number(item.mensagens_enviadas || 0),
        0,
      ),
      taxa_execucao: concluidas.length
        ? Number(((sucessos / concluidas.length) * 100).toFixed(1))
        : null,
    },
  });
}

export async function POST(request: NextRequest) {
  const ctx = await contexto();
  if (!ctx.ok) {
    return NextResponse.json(
      { ok: false, error: ctx.error },
      { status: ctx.status },
    );
  }

  const bloqueio = bloquearSemPermissao(
    ctx.usuario,
    "automacoes_api.gerenciar",
    "Sem permissão para gerenciar automações por API.",
  );
  if (bloqueio) return bloqueio;

  const body = await request.json();
  const acao = String(body?.acao || "");

  // Testes de recursos não alteram a saúde da conexão principal.
  const recursoSelect = "id,integracao_id,nome,tipo,base_url,codigo_empresa,endpoint,metodo,formato,parametros,http_status,duracao_ms,resposta_json,criado_em";
  if (acao === "listar_recursos") {
    const {error: limpeza} = await supabase.from("integracao_recursos_testes").delete()
      .eq("empresa_id",ctx.empresaId).is("integracao_id",null)
      .lt("criado_em",new Date(Date.now()-7*86400000).toISOString());
    if (limpeza) return respostaErro(new Error("Não foi possível limpar rascunhos expirados."));
    const {data,error} = await supabase.from("integracao_recursos_testes")
      .select(recursoSelect).eq("empresa_id",ctx.empresaId)
      .order("criado_em",{ascending:false}).limit(60);
    if (error) return respostaErro(new Error("Não foi possível listar os testes."));
    return NextResponse.json({ok:true,recursos:data || []});
  }
  if (acao === "excluir_rascunho_recurso") {
    const {error} = await supabase.from("integracao_recursos_testes").delete()
      .eq("empresa_id",ctx.empresaId).eq("id",String(body.id || "")).is("integracao_id",null);
    if (error) return respostaErro(new Error("Não foi possível excluir o rascunho."));
    return NextResponse.json({ok:true});
  }
  if (acao === "criar_integracao_recurso") {
    const {data,error} = await supabase.rpc("criar_integracao_de_recurso",{
      p_empresa:ctx.empresaId,p_recurso:String(body.id || ""),
    });
    if (error) return respostaErro(new Error("Não foi possível criar a conexão. Verifique se o teste foi concluído e o rascunho ainda é válido."),400);
    return NextResponse.json({ok:true,id:data});
  }
  if (acao === "testar_recurso") {
    try {
      const id = String(body.integracao_id || "").trim();
      const draft = String(body.rascunho_id || "").trim();
      if (id && draft) throw new Error("Escolha apenas uma conexão ou um rascunho.");
      const existente = id ? await buscarIntegracaoParaTeste(id,ctx.empresaId) : null;
      if (id && (!existente || existente.status === "inativa")) throw new Error("Conexão indisponível.");
      let rascunho = null;
      if (draft) {
        const {data,error} = await supabase.from("integracao_recursos_testes")
          .select("id,nome,tipo,base_url,codigo_empresa,token_criptografado")
          .eq("empresa_id",ctx.empresaId).eq("id",draft).is("integracao_id",null)
          .gte("criado_em",new Date(Date.now()-7*86400000).toISOString()).maybeSingle();
        if (error || !data) throw new Error("Rascunho expirado ou não encontrado.");
        rascunho = data;
      }
      const salvo = existente || rascunho;
      const base = normalizarBaseUrl(salvo?.base_url || body.base_url);
      const tipo = tipoConector(salvo?.tipo || body.tipo,base);
      const endpoint = String(body.endpoint || "").trim();
      const destino = urlRecurso(base,endpoint);
      const metodo = body.metodo === "GET" ? "GET" : body.metodo === "POST" ? "POST" : null;
      const formato = metodo === "GET" ? "query" : body.formato === "json" ? "json" : body.formato === "form" ? "form" : body.formato === "query" ? "query" : null;
      if (!metodo || !formato) throw new Error("Método ou formato não suportado.");
      const app = String(salvo?.codigo_empresa || (salvo ? "" : body.codigo_empresa || "")).trim();
      const token = tokenNormalizado(salvo ? (salvo.token_criptografado ? descriptografarToken(salvo.token_criptografado) : "") : body.token,tipo);
      const nome = String(existente?.nome || body.nome || rascunho?.nome || "").trim();
      if (!nome || nome.length > 120) throw new Error("Informe o nome da conexão (até 120 caracteres).");
      if (tipo === "sgp" && (!token || !app)) throw new Error("Informe Token e App do SGP.");
      const valores = parametrosRecurso(body.parametros);
      const resultado = await testarRecurso({base,endpoint,metodo,formato,tipo,token,app,valores});
      const baseCadastro = tipo === "sgp"
        ? destino.origin + (/^\/br(?:\/|$)/.test(new URL(base).pathname) || /^\/br(?:\/|$)/.test(destino.pathname) ? "/br" : "")
        : base;
      const registro = {
        empresa_id:ctx.empresaId, integracao_id:existente?.id || null,
        nome,tipo,base_url:existente ? base : baseCadastro,codigo_empresa:app || null,
        token_criptografado:!existente && token ? criptografarToken(token) : null,
        endpoint,metodo,formato,parametros:Object.keys(valores),...resultado,
        criado_em:new Date().toISOString(),
      };
      const q = draft
        ? supabase.from("integracao_recursos_testes").update(registro).eq("empresa_id",ctx.empresaId).eq("id",draft).is("integracao_id",null)
        : supabase.from("integracao_recursos_testes").insert(registro);
      const {data,error} = await q.select(recursoSelect).single();
      if (error) throw new Error("O servidor respondeu, mas não foi possível registrar o teste.");
      return NextResponse.json({ok:true,recurso:data});
    } catch (error) {
      return respostaErro(error,400);
    }
  }

  if (acao === "testar_conexao") {
    const id = String(body?.id || "").trim();
    try {
      const existente = id ? await buscarIntegracaoParaTeste(id, ctx.empresaId) : null;
      if (id && !existente) {
        return NextResponse.json({ ok: false, error: "Conexão não encontrada." }, { status: 404 });
      }
      if (existente?.status === "inativa") {
        return NextResponse.json({ ok: false, error: "Reabra a conexão antes de testá-la." }, { status: 400 });
      }
      const baseUrl = normalizarBaseUrl(body?.base_url || existente?.base_url);
      const tipo = tipoConector(body?.tipo || existente?.tipo, baseUrl);
      const app = String(body?.codigo_empresa ?? existente?.codigo_empresa ?? "").trim();
      const tokenNovo = String(body?.token || "");
      if (existente && !tokenNovo && existente.token_criptografado &&
        (!mesmaOrigemUrl(baseUrl,existente.base_url) || tipo !== tipoConector(existente.tipo,existente.base_url))) {
        throw new Error("Para alterar o servidor ou o tipo da integração, informe novamente o token.");
      }
      const tokenSalvo = !tokenNovo && existente?.token_criptografado
        ? descriptografarToken(existente.token_criptografado)
        : "";
      const token = tokenNormalizado(tokenNovo || tokenSalvo, tipo);
      const metodo = body?.metodo === undefined ? (tipo === "sgp" ? "POST" : "GET") : body.metodo;
      if (metodo !== "GET" && metodo !== "POST") throw new Error("Método HTTP inválido.");
      const formato = metodo === "GET" ? "query" : (body?.formato ?? (tipo === "sgp" ? "form" : "json"));
      if (formato !== "form" && formato !== "json" && formato !== "query") throw new Error("Formato inválido.");
      const valores = parametrosRecurso(body?.parametros ?? (body?.cpfcnpj ? [{key:"cpfcnpj",value:String(body.cpfcnpj)}] : []));
      if (tipo === "sgp" && (metodo !== "POST" || formato === "query")) {
        throw new Error("No teste SGP, use POST com os parâmetros no corpo para proteger o Token e o App.");
      }

      const mesmoCadastro = Boolean(
        existente && !tokenNovo &&
        baseUrl === normalizarBaseUrl(existente.base_url) &&
        app === String(existente.codigo_empresa || "").trim() &&
        tipo === tipoConector(existente.tipo, existente.base_url),
      );

      try {
        const resultado = await executarTesteExterno({ baseUrl, token, tipo, app, metodo, formato, valores });
        if (existente && mesmoCadastro) {
          const { error: erroStatus } = await supabase
            .from("integracoes_api_externas")
            .update({ status: "ativa", ultimo_teste_em: new Date().toISOString(), ultimo_erro: null, updated_at: new Date().toISOString() })
            .eq("id", id)
            .eq("empresa_id", ctx.empresaId);
          if (erroStatus) throw new Error(erroStatus.message);
        }
        return NextResponse.json({ ok: true, ...resultado, status_atualizado: mesmoCadastro });
      } catch (error) {
        const mensagem = error instanceof Error && error.name === "AbortError"
          ? "O sistema externo não respondeu dentro de 12 segundos."
          : error instanceof Error ? error.message : "Falha ao testar conexão.";
        if (existente && mesmoCadastro) {
          await supabase.from("integracoes_api_externas").update({
            status: "erro",
            ultimo_teste_em: new Date().toISOString(),
            ultimo_erro: mensagem.slice(0, 500),
            updated_at: new Date().toISOString(),
          }).eq("id", id).eq("empresa_id", ctx.empresaId);
        }
        return NextResponse.json({ ok: false, error: mensagem }, { status: 400 });
      }
    } catch (error) {
      return NextResponse.json({
        ok: false,
        error: error instanceof Error ? error.message : "Não foi possível testar a conexão.",
      }, { status: 400 });
    }
  }

  if (acao === "criar_integracao") {
    const nome = String(body?.nome || "").trim();
    const baseUrl = normalizarBaseUrl(body?.base_url);
    const tipo = tipoConector(body?.tipo, baseUrl);
    const token = tokenNormalizado(body?.token, tipo);
    const app = String(body?.codigo_empresa || "").trim();
    const conexaoTestada = body?.conexao_testada === true;

    if (!nome || !baseUrl || (tipo === "sgp" && (!token || !app))) {
      return NextResponse.json(
        { ok: false, error: tipo === "sgp" ? "Informe nome, URL, Token e App do SGP." : "Informe nome e URL base." },
        { status: 400 },
      );
    }

    try {
      const url = validarUrlHttps(baseUrl);
      await validarDestinoExterno(url);
    } catch (error) {
      return NextResponse.json(
        {
          ok: false,
          error:
            error instanceof Error ? error.message : "Use uma URL HTTPS válida.",
        },
        { status: 400 },
      );
    }

    let tokenCriptografado: string | null = null;
    if (token) {
      try {
        tokenCriptografado = criptografarToken(token);
      } catch (error) {
        return respostaErro(error);
      }
    }

    const agora = new Date().toISOString();
    const { data, error } = await supabase
      .from("integracoes_api_externas")
      .insert({
        empresa_id: ctx.empresaId,
        nome,
        tipo,
        base_url: baseUrl,
        token_criptografado: tokenCriptografado,
        codigo_empresa: app || null,
        status: conexaoTestada ? "ativa" : "nao_testada",
        ultimo_teste_em: conexaoTestada ? agora : null,
        ultimo_erro: null,
        padrao: body?.padrao === true,
      })
      .select("id,nome,tipo,base_url,codigo_empresa,status,padrao,created_at")
      .single();

    if (error) return respostaErro(new Error(error.message));
    return NextResponse.json({ ok: true, integracao: data });
  }

  if (acao === "criar_rotina") {
    const integracaoId = String(body?.integracao_id || "");
    const nome = String(body?.nome || "").trim();
    const endpoint = String(body?.endpoint || "").trim();
    const consultaChave = String(
      body?.consulta_chave || "personalizada",
    ).trim();

    if (!integracaoId || !nome || !endpoint.startsWith("/")) {
      return NextResponse.json(
        {
          ok: false,
          error: "Informe integração, nome e endpoint iniciado por /.",
        },
        { status: 400 },
      );
    }

    const integracao = await buscarIntegracaoDaEmpresa(
      integracaoId,
      ctx.empresaId,
    );

    if (!integracao || integracao.status === "inativa") {
      return NextResponse.json(
        { ok: false, error: "Integração inválida ou arquivada." },
        { status: 404 },
      );
    }

    const { data, error } = await supabase
      .from("automacoes_api_rotinas")
      .insert({
        empresa_id: ctx.empresaId,
        integracao_id: integracaoId,
        nome,
        consulta_chave: consultaChave,
        endpoint,
        metodo: body?.metodo === "POST" ? "POST" : "GET",
        template_id: body?.template_id || null,
        frequencia: ["diaria", "semanal", "mensal"].includes(body?.frequencia)
          ? body.frequencia
          : "diaria",
        horario: String(body?.horario || "09:00"),
        status: "pausada",
      })
      .select("*")
      .single();

    if (error) return respostaErro(new Error(error.message));
    return NextResponse.json({ ok: true, rotina: data });
  }

  return NextResponse.json(
    { ok: false, error: "Ação inválida." },
    { status: 400 },
  );
}

export async function PATCH(request: NextRequest) {
  const ctx = await contexto();
  if (!ctx.ok) {
    return NextResponse.json(
      { ok: false, error: ctx.error },
      { status: ctx.status },
    );
  }

  const bloqueio = bloquearSemPermissao(
    ctx.usuario,
    "automacoes_api.gerenciar",
    "Sem permissão para gerenciar automações por API.",
  );
  if (bloqueio) return bloqueio;

  const body = await request.json();
  const entidade = String(body?.entidade || "rotina");
  const id = String(body?.id || "");
  const status = String(body?.status || "");

  if (!id) {
    return NextResponse.json(
      { ok: false, error: "Identificador inválido." },
      { status: 400 },
    );
  }

  if (entidade === "integracao" && body?.acao === "editar_integracao") {
    try {
      const existente = await buscarIntegracaoParaTeste(id, ctx.empresaId);
      if (!existente) return NextResponse.json({ ok: false, error: "Conexão não encontrada." }, { status: 404 });
      const nome = String(body?.nome || "").trim();
      const baseUrl = normalizarBaseUrl(body?.base_url);
      const tipo = tipoConector(body?.tipo, baseUrl);
      const app = String(body?.codigo_empresa || "").trim();
      const tokenNovo = tokenNormalizado(body?.token, tipo);
      if (!nome || !baseUrl || (tipo === "sgp" && !app)) {
        return NextResponse.json({ ok: false, error: "Informe nome, URL e, para SGP, o identificador App." }, { status: 400 });
      }
      const url = validarUrlHttps(baseUrl);
      await validarDestinoExterno(url);
      if (tipo === "sgp" && !tokenNovo && !existente.token_criptografado) {
        return NextResponse.json({ ok: false, error: "Informe o token da aplicação SGP." }, { status: 400 });
      }
      if (!tokenNovo && existente.token_criptografado &&
        (!mesmaOrigemUrl(baseUrl,existente.base_url) || tipo !== tipoConector(existente.tipo,existente.base_url))) {
        throw new Error("Para alterar o servidor ou o tipo da integração, informe novamente o token.");
      }
      const configuracaoAlterada =
        baseUrl !== normalizarBaseUrl(existente.base_url) ||
        tipo !== tipoConector(existente.tipo, existente.base_url) ||
        app !== String(existente.codigo_empresa || "").trim() ||
        Boolean(tokenNovo);
      const atualizado: Record<string, unknown> = {
        nome,
        tipo,
        base_url: baseUrl,
        codigo_empresa: app || null,
        updated_at: new Date().toISOString(),
        padrao: body?.padrao === true,
      };
      if (tokenNovo) atualizado.token_criptografado = criptografarToken(tokenNovo);
      if (body?.conexao_testada === true && (configuracaoAlterada || existente.status !== "ativa")) {
        atualizado.status = "ativa";
        atualizado.ultimo_teste_em = new Date().toISOString();
        atualizado.ultimo_erro = null;
      } else if (configuracaoAlterada) {
        atualizado.status = "nao_testada";
        atualizado.ultimo_teste_em = null;
        atualizado.ultimo_erro = null;
      }
      const { data, error } = await supabase
        .from("integracoes_api_externas")
        .update(atualizado)
        .eq("id", id)
        .eq("empresa_id", ctx.empresaId)
        .select("id,nome,tipo,base_url,codigo_empresa,status,ultimo_teste_em,ultimo_erro,padrao")
        .single();
      if (error) return respostaErro(new Error(error.message));
      return NextResponse.json({ ok: true, integracao: data });
    } catch (error) {
      return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "Não foi possível editar a conexão." }, { status: 400 });
    }
  }

  if (entidade === "integracao") {
    if (!["inativa", "nao_testada"].includes(status)) {
      return NextResponse.json(
        { ok: false, error: "Status de conexão inválido." },
        { status: 400 },
      );
    }

    const integracao = await buscarIntegracaoDaEmpresa(id, ctx.empresaId);
    if (!integracao) {
      return NextResponse.json(
        { ok: false, error: "Conexão não encontrada." },
        { status: 404 },
      );
    }

    if (status === "inativa") {
      const { error: rotinasError } = await supabase
        .from("automacoes_api_rotinas")
        .update({
          status: "pausada",
          updated_at: new Date().toISOString(),
        })
        .eq("empresa_id", ctx.empresaId)
        .eq("integracao_id", id)
        .neq("status", "pausada");

      if (rotinasError) return respostaErro(new Error(rotinasError.message));
    }

    const { error } = await supabase
      .from("integracoes_api_externas")
      .update({
        status,
        updated_at: new Date().toISOString(),
        ultimo_erro: null,
      })
      .eq("id", id)
      .eq("empresa_id", ctx.empresaId);

    if (error) return respostaErro(new Error(error.message));

    return NextResponse.json({
      ok: true,
      message:
        status === "inativa"
          ? "Conexão arquivada e rotinas vinculadas pausadas."
          : "Conexão reaberta e marcada para novo teste.",
    });
  }

  if (!["ativa", "pausada"].includes(status)) {
    return NextResponse.json(
      { ok: false, error: "Status da rotina inválido." },
      { status: 400 },
    );
  }

  const { error } = await supabase
    .from("automacoes_api_rotinas")
    .update({
      status,
      updated_at: new Date().toISOString(),
      ultimo_erro: null,
    })
    .eq("id", id)
    .eq("empresa_id", ctx.empresaId);

  if (error) return respostaErro(new Error(error.message));
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest) {
  const ctx = await contexto();
  if (!ctx.ok) {
    return NextResponse.json(
      { ok: false, error: ctx.error },
      { status: ctx.status },
    );
  }

  const bloqueio = bloquearSemPermissao(
    ctx.usuario,
    "automacoes_api.gerenciar",
    "Sem permissão para excluir conexões de automações por API.",
  );
  if (bloqueio) return bloqueio;

  const body = await request.json();
  const id = String(body?.id || "");

  if (!id) {
    return NextResponse.json(
      { ok: false, error: "Identificador inválido." },
      { status: 400 },
    );
  }

  const integracao = await buscarIntegracaoDaEmpresa(id, ctx.empresaId);
  if (!integracao) {
    return NextResponse.json(
      { ok: false, error: "Conexão não encontrada." },
      { status: 404 },
    );
  }

  const { count: rotinasVinculadas, error: countError } = await supabase
    .from("automacoes_api_rotinas")
    .select("id", { count: "exact", head: true })
    .eq("empresa_id", ctx.empresaId)
    .eq("integracao_id", id);

  if (countError) return respostaErro(new Error(countError.message));

  const { error } = await supabase
    .from("integracoes_api_externas")
    .delete()
    .eq("id", id)
    .eq("empresa_id", ctx.empresaId);

  if (error) return respostaErro(new Error(error.message));

  return NextResponse.json({
    ok: true,
    message: "Conexão excluída permanentemente.",
    rotinas_excluidas: rotinasVinculadas || 0,
  });
}
