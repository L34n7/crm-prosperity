import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  EMPRESA_PILOTO_INSTAGRAM_ID,
  INSTAGRAM_GRAPH_URL,
  INSTAGRAM_GRAPH_VERSION,
  buscarIntegracaoInstagram,
  tokenInstagramAtivo,
} from "@/lib/instagram/config";

type AssinaturaMeta = {
  id?: string;
  subscribed_fields?: string[];
};
type RespostaMeta = {
  data?: AssinaturaMeta[];
  success?: boolean;
  error?: { code?: number; error_subcode?: number; message?: string; type?: string };
};

type ResultadoAssinatura = {
  estado: "ativa" | "restaurada" | "ausente" | "erro_meta" | "indeterminado";
  mensagem: string;
  campos: string[];
  reparada: boolean;
  // Metadados seguros: nunca retornar ou registrar o token ou o segredo do app.
  permissoes?: {
    verificadas: boolean;
    tokenValido?: boolean;
    contaAutorizada?: boolean | null;
    ausentes?: string[];
  };
};

function mensagemMetaSegura(resposta: RespostaMeta, status: number) {
  const code = Number(resposta.error?.code || 0);
  const subcode = Number(resposta.error?.error_subcode || 0);
  const diagnostico = ` (HTTP ${status}${code ? ", Meta " + code : ""}${subcode ? "." + subcode : ""})`;
  if (status === 401 || code === 190) {
    return "A autorização da conta expirou ou foi revogada. Reconecte o Instagram." + diagnostico;
  }
  if (status === 403 || code === 10 || code === 200) {
    return "A Meta não autorizou a consulta. Confira as permissões Instagram da aplicação." + diagnostico;
  }
  if (code === 100 || status === 400) {
    return "A Meta recusou consultar as assinaturas do Instagram. Verifique as permissões da integração." + diagnostico;
  }
  return "A Meta não respondeu à verificação da assinatura." + diagnostico;
}

function codigoErroMeta(resposta: RespostaMeta, status: number) {
  return {
    statusHttp: status,
    codigoMeta: resposta.error?.code || null,
    subcodigoMeta: resposta.error?.error_subcode || null,
    tipoMeta: String(resposta.error?.type || "").slice(0, 70),
    detalhe: String(resposta.error?.message || "").slice(0, 180),
  };
}

type MetaDebugToken = {
  data?: {
    is_valid?: boolean;
    app_id?: string;
    scopes?: string[];
    granular_scopes?: Array<{ scope?: string; target_ids?: string[] }>;
  };
  error?: { code?: number; message?: string };
};

async function diagnosticarPermissoesToken(token: string, instagramId: string) {
  const appId = (process.env.INSTAGRAM_APP_ID || process.env.META_APP_ID || "").trim();
  const secret = (process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET || "").trim();
  const indeterminado = { verificadas: false as const };
  if (!appId || !secret) return indeterminado;
  try {
    // A Meta fornece as permissões EFETIVAMENTE concedidas ao token, que podem
    // divergir das opções selecionadas na configuração do Unified Login.
    const u = new URL(`${INSTAGRAM_GRAPH_URL}/${INSTAGRAM_GRAPH_VERSION}/debug_token`);
    u.searchParams.set("input_token", token);
    const response = await fetch(u, {
      headers: { Authorization: "Bearer " + appId + "|" + secret },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    const json = (await response.json().catch(() => ({}))) as MetaDebugToken;
    if (!response.ok || !json.data || typeof json.data.is_valid !== "boolean") {
      console.warn("[INSTAGRAM TOKEN] Debug indisponível", {
        http: response.status,
        codigoMeta: json.error?.code || null,
      });
      return indeterminado;
    }
    const concedidas = new Set([
      ...(json.data.scopes || []),
      ...(json.data.granular_scopes || []).map((scope) => scope.scope || ""),
    ]);
    const exigidas = ["instagram_basic", "instagram_manage_messages"];
    const ausentes = exigidas.filter((scope) => !concedidas.has(scope));
    const granularBasic = (json.data.granular_scopes || [])
      .find((scope) => scope.scope === "instagram_basic");
    const targets = granularBasic?.target_ids;
    const contaAutorizada = Array.isArray(targets) && targets.length
      ? targets.includes(instagramId) : null;
    const valido = json.data.is_valid === true &&
      String(json.data.app_id || "") === appId;
    console.info("[INSTAGRAM TOKEN] Permissões verificadas sem expor credenciais", {
      valido, ausentes, contaAutorizada,
    });
    return {
      verificadas: true as const,
      tokenValido: valido,
      contaAutorizada,
      ausentes,
    };
  } catch (error) {
    console.warn("[INSTAGRAM TOKEN] Diagnóstico de permissões falhou", {
      causa: error instanceof Error ? error.name : "erro",
    });
    return indeterminado;
  }
}

function orientacaoPermissoes(permissoes: Awaited<ReturnType<typeof diagnosticarPermissoesToken>>) {
  if (!permissoes.verificadas) {
    return "Não foi possível consultar as permissões do token. Confira a configuração do login unificado.";
  }
  if (!permissoes.tokenValido) {
    return "O token não está válido para este aplicativo. Use Renovar autorização, sem desconectar a conta.";
  }
  if (permissoes.ausentes?.length) {
    return "O token atual não recebeu " + permissoes.ausentes.join(" e ") +
      ". Use Renovar autorização e conceda acesso à conta Instagram.";
  }
  if (permissoes.contaAutorizada === false) {
    return "A conta Instagram não está entre os ativos autorizados no token. Renove a autorização e selecione @crmprosperity.";
  }
  return "O token informa as permissões necessárias, mas a Meta recusou o acesso. Confira os ativos autorizados, o acesso do app e a assinatura no painel Meta.";
}

async function consultaMeta(url: string, token: string, method: "GET" | "POST") {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(method === "POST" ? { body: new URLSearchParams({ subscribed_fields: "messages" }) } : {}),
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });
  const json = await response.json().catch(() => ({})) as RespostaMeta;
  return { status: response.status, ok: response.ok, body: json };
}

/**
 * Verifica a assinatura por conta profissional. O status histórico
 * webhook_verificado indica que já houve eventos, não que a assinatura
 * continua vigente. O Graph API é a fonte para a assinatura atual.
 *
 * Só reinscreve quando a Meta confirma ausência de "messages".
 */
export async function verificarAssinaturaInstagram(
  integracaoId: string,
  { reparar = false }: { reparar?: boolean } = {},
): Promise<ResultadoAssinatura> {
  const integracao = await buscarIntegracaoInstagram(
    integracaoId, EMPRESA_PILOTO_INSTAGRAM_ID,
  );
  if (!integracao || integracao.status !== "ativa") {
    return {
      estado: "erro_meta", mensagem: "Conta desconectada no CRM.",
      campos: [], reparada: false,
    };
  }

  try {
    const token = await tokenInstagramAtivo(integracao);
    const url = `${INSTAGRAM_GRAPH_URL}/${INSTAGRAM_GRAPH_VERSION}/${encodeURIComponent(integracao.instagram_user_id)}/subscribed_apps`;
    const resultado = await consultaMeta(url, token, "GET");
    if (!resultado.ok) {
      const permissoes = (resultado.status === 403 || resultado.body.error?.code === 200)
        ? await diagnosticarPermissoesToken(token, integracao.instagram_user_id)
        : undefined;
      console.warn("[INSTAGRAM WEBHOOK SAUDE] Falha ao consultar /subscribed_apps", {
        integracaoId,
        ...codigoErroMeta(resultado.body, resultado.status),
        permissoes: permissoes ? {
          verificadas: permissoes.verificadas,
          ausentes: "ausentes" in permissoes ? permissoes.ausentes : [],
          tokenValido: "tokenValido" in permissoes ? permissoes.tokenValido : null,
        } : null,
      });
      return {
        estado: "erro_meta",
        mensagem: mensagemMetaSegura(resultado.body, resultado.status) +
          (permissoes ? " " + orientacaoPermissoes(permissoes) : ""),
        campos: [], reparada: false,
        permissoes,
      };
    }

    // O endpoint utiliza data[]; respostas com formato inesperado não são
    // tratadas como desassinatura para evitar reparos espúrios.
    if (!Array.isArray(resultado.body.data)) {
      return {
        estado: "indeterminado",
        mensagem: "A Meta respondeu, mas não informou a lista de assinaturas.",
        campos: [], reparada: false,
      };
    }

    const appId = String(process.env.INSTAGRAM_APP_ID || process.env.META_APP_ID || "").trim();
    const assinaturas = resultado.body.data;
    const propria = assinaturas.find((a) => String(a.id || "") === appId);
    const campos = Array.isArray(propria?.subscribed_fields)
      ? propria!.subscribed_fields!.filter((x): x is string => typeof x === "string")
      : [];

    if (campos.includes("messages")) {
      return {
        estado: "ativa", mensagem: "Assinatura de Directs confirmada pela Meta.",
        campos, reparada: false,
      };
    }
    if (!reparar) {
      return {
        estado: "ausente",
        mensagem: "A Meta não informou a assinatura do campo messages para esta conta.",
        campos, reparada: false,
      };
    }

    // Reinscrição limitada à conta autenticada; não altera o app, outras
    // integrações nem as configurações de automação.
    const reparo = await consultaMeta(url, token, "POST");
    if (!reparo.ok || reparo.body.success === false) {
      console.warn("[INSTAGRAM WEBHOOK SAUDE] Falha ao reinscrever messages", {
        integracaoId, ...codigoErroMeta(reparo.body, reparo.status),
      });
      return {
        estado: "erro_meta",
        mensagem: mensagemMetaSegura(reparo.body, reparo.status),
        campos, reparada: false,
      };
    }

    console.warn("[INSTAGRAM WEBHOOK SAUDE] Assinatura messages reinscrita na Meta", {
      integracaoId,
    });
    return {
      estado: "restaurada",
      mensagem: "Assinatura do Instagram renovada na Meta. Envie um Direct para testar.",
      campos: [...new Set([...campos, "messages"])],
      reparada: true,
    };
  } catch (error) {
    console.warn("[INSTAGRAM WEBHOOK SAUDE] Falha ao verificar Meta", {
      integracaoId, causa: error instanceof Error ? error.name : "desconhecida",
    });
    const expirado = error instanceof Error && /expirad|revogad/i.test(error.message);
    return {
      estado: "erro_meta",
      mensagem: expirado
        ? "A autorização da conta expirou. É necessário reconectar o Instagram."
        : "Não foi possível confirmar a assinatura do Instagram na Meta.",
      campos: [], reparada: false,
    };
  }
}

export async function revisarAssinaturasInstagramPiloto() {
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("integracoes_instagram")
    .select("id").eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("status", "ativa").limit(10);
  if (error) throw error;

  const resultados: Array<{ id: string; estado: ResultadoAssinatura["estado"]; reparada: boolean }> = [];
  for (const item of data || []) {
    const status = await verificarAssinaturaInstagram(item.id, { reparar: true });
    resultados.push({ id: item.id, estado: status.estado, reparada: status.reparada });
    if (status.estado === "erro_meta" || status.estado === "ausente") {
      console.warn("[INSTAGRAM WEBHOOK SAUDE] Conta requer atenção", {
        integracaoId: item.id, estado: status.estado,
      });
    }
  }
  return {
    verificadas: resultados.length,
    reparadas: resultados.filter(x => x.reparada).length,
    erros: resultados.filter(x => x.estado === "erro_meta").length,
    resultados,
  };
}
