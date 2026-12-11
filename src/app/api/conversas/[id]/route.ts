import { NextResponse, after } from "next/server";
import { sincronizarPerfilContatoInstagram } from "@/lib/instagram/perfil-contato";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { usuarioPertenceAoSetor } from "@/lib/usuarios/setores";
import { getUsuarioContexto, type UsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import {
  isAdministrador,
  podeAtribuirConversas,
  podeEncerrarConversas,
  podeReabrirConversas,
  podeTransferirConversas,
} from "@/lib/auth/authorization";
import {
  getRequestAuditMetadata,
  registrarLogAuditoriaSeguro,
} from "@/lib/auditoria/logs";
import { verificarEEncerrarConversaSe24hExpirada } from "@/lib/whatsapp/verificar-expiracao-conversas";
import {
  CONVERSA_HISTORICO_IMPORTADO_MENSAGEM,
  isConversaHistoricoImportado,
} from "@/lib/conversas/historico-importado";
import { usuarioPodeAcessarIntegracaoWhatsapp } from "@/lib/whatsapp/integracoes-multiplas";
import { cancelarFollowupsPendentesAgenteIa } from "@/lib/agentes-ia/followup-inatividade";
import { podeAcessarInstagram } from "@/lib/instagram/config";

const supabaseAdmin = getSupabaseAdmin();

type ClassificacaoEncerramento =
  | "qualificado"
  | "convertido"
  | "perdido";

const CLASSIFICACOES_ENCERRAMENTO = new Set<ClassificacaoEncerramento>([
  "qualificado",
  "convertido",
  "perdido",
]);

const CLASSIFICACAO_ENCERRAMENTO_LEGADA: Record<
  string,
  ClassificacaoEncerramento
> = {
  novo: "qualificado",
  lead_qualificado: "qualificado",
  venda_realizada: "convertido",
  agendamento_criado: "convertido",
  agendamento_confirmado: "convertido",
  entrada_grupo_confirmada: "convertido",
  pagamento_confirmado: "convertido",
  objetivo_concluido: "convertido",
  venda_perdida: "perdido",
  objetivo_nao_concluido: "perdido",
  sem_interesse: "perdido",
};

function normalizarClassificacaoEncerramento(
  valor: unknown
): ClassificacaoEncerramento | null {
  const normalizado = String(valor || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_|_$/g, "");

  if (CLASSIFICACOES_ENCERRAMENTO.has(normalizado as ClassificacaoEncerramento)) {
    return normalizado as ClassificacaoEncerramento;
  }

  return CLASSIFICACAO_ENCERRAMENTO_LEGADA[normalizado] || null;
}

function resultadoFluxoPorClassificacaoEncerramento(
  classificacao: ClassificacaoEncerramento
) {
  if (classificacao === "convertido") return "positivo";
  if (classificacao === "perdido") return "negativo";
  return "neutro";
}

function statusLeadPorClassificacaoEncerramento(
  classificacao: ClassificacaoEncerramento
) {
  return classificacao === "convertido" ? "cliente" : classificacao;
}

function normalizarValorResultado(valor: unknown) {
  if (valor === "" || valor === null || valor === undefined) {
    return null;
  }

  if (typeof valor === "number") {
    return valor;
  }

  const texto = String(valor)
    .trim()
    .replace(/[R$\s]/g, "")
    .replace(/\.(?=\d{3}(\D|$))/g, "")
    .replace(",", ".");

  return Number(texto);
}

type ConversaAtual = {
  id: string;
  empresa_id: string;
  contato_id: string;
  setor_id: string | null;
  escopo_fila?: "setor" | "geral" | null;
  responsavel_id: string | null;
  integracao_whatsapp_id: string | null;
  integracao_instagram_id?: string | null;
  status: string;
  bot_ativo: boolean | null;
  aguardando_atendente?: boolean | null;
  canal: string;
  origem_atendimento: string;
  historico_importado?: boolean | null;
  prioridade: string | null;
  assunto: string | null;
  started_at?: string | null;
  created_at?: string | null;
  closed_at?: string | null;
  last_inbound_message_at?: string | null;
};

function isStatusValido(status: string | null) {
  if (!status) return false;

  return [
    "aberta",
    "bot",
    "fila",
    "em_atendimento",
    "aguardando_cliente",
    "encerrado_manual",
    "encerrado_24h",
    "encerrado_aut",
  ].includes(status);
}

function isCanalValido(canal: string) {
  return ["whatsapp", "instagram"].includes(canal);
}

function isOrigemAtendimentoValida(origem: string) {
  return [
    "entrada_cliente",
    "bot",
    "manual",
    "reativacao",
    "historico_coexistence",
    "whatsapp_business_app",
  ].includes(origem);
}

function isPrioridadeValida(prioridade: string) {
  return ["baixa", "media", "alta", "urgente"].includes(prioridade);
}

function formatarDataProtocolo(data: Date) {
  const ano = data.getFullYear();
  const mes = String(data.getMonth() + 1).padStart(2, "0");
  const dia = String(data.getDate()).padStart(2, "0");

  return `${ano}${mes}${dia}`;
}

async function gerarProtocolo(empresaId: string) {
  const hoje = new Date();
  const dataBase = formatarDataProtocolo(hoje);
  const prefixo = `ATD-${dataBase}-`;

  const { data, error } = await supabaseAdmin
    .from("conversa_protocolos")
    .select("protocolo")
    .eq("empresa_id", empresaId)
    .like("protocolo", `${prefixo}%`)
    .order("created_at", { ascending: false })
    .limit(1);

  if (error) {
    throw new Error(`Erro ao gerar protocolo: ${error.message}`);
  }

  const ultimoProtocolo = data?.[0]?.protocolo || null;

  let sequencial = 1;

  if (ultimoProtocolo) {
    const ultimaParte = ultimoProtocolo.split("-").pop() || "0";
    const ultimoNumero = Number(ultimaParte);

    if (!Number.isNaN(ultimoNumero)) {
      sequencial = ultimoNumero + 1;
    }
  }

  return `${prefixo}${String(sequencial).padStart(6, "0")}`;
}

async function fecharProtocoloAtivo(conversaId: string, dataFechamento: string) {
  const { error } = await supabaseAdmin
    .from("conversa_protocolos")
    .update({
      ativo: false,
      closed_at: dataFechamento,
      updated_at: dataFechamento,
    })
    .eq("conversa_id", conversaId)
    .eq("ativo", true);

  if (error) {
    throw new Error(`Erro ao encerrar protocolo ativo: ${error.message}`);
  }
}

async function criarNovoProtocolo(
  empresaId: string,
  conversaId: string,
  tipo: "abertura" | "reabertura",
  startedAt?: string | null
) {
  const protocoloGerado = await gerarProtocolo(empresaId);
  const inicio = startedAt || new Date().toISOString();

  const { error } = await supabaseAdmin
    .from("conversa_protocolos")
    .insert({
      empresa_id: empresaId,
      conversa_id: conversaId,
      protocolo: protocoloGerado,
      tipo,
      ativo: true,
      started_at: inicio,
      created_at: inicio,
      updated_at: inicio,
    });

  if (error) {
    throw new Error(`Erro ao criar novo protocolo: ${error.message}`);
  }
}

async function cancelarAutomacoesAtivasDaConversa(params: {
  empresaId: string;
  conversaId: string;
  usuarioId: string;
  canceladoEm: string;
}) {
  const { empresaId, conversaId, usuarioId, canceladoEm } = params;

  const { data: execucoesAtivas, error: execucoesError } = await supabaseAdmin
    .from("automacao_execucoes")
    .select("id, metadata_json")
    .eq("empresa_id", empresaId)
    .eq("conversa_id", conversaId)
    .in("status", ["rodando", "aguardando"]);

  if (execucoesError) {
    throw new Error(
      `Erro ao buscar automacoes ativas da conversa: ${execucoesError.message}`
    );
  }

  const execucoes = execucoesAtivas || [];
  const execucaoIds = execucoes.map((execucao) => execucao.id);

  if (execucaoIds.length === 0) {
    return {
      execucoesCanceladas: 0,
    };
  }

  const resultadosCancelamento = await Promise.all(
    execucoes.map((execucao) =>
      supabaseAdmin
        .from("automacao_execucoes")
        .update({
          status: "cancelado",
          finished_at: canceladoEm,
          updated_at: canceladoEm,
          metadata_json: {
            ...(execucao.metadata_json || {}),
            motivo_cancelamento: "usuario_parou_automacao",
            cancelado_em: canceladoEm,
            usuario_responsavel_id: usuarioId,
          },
        })
        .eq("empresa_id", empresaId)
        .eq("id", execucao.id)
        .in("status", ["rodando", "aguardando"])
    )
  );

  const erroCancelamento = resultadosCancelamento.find(
    (resultado) => resultado.error
  )?.error;

  if (erroCancelamento) {
    throw new Error(
      `Erro ao cancelar automacao ativa: ${erroCancelamento.message}`
    );
  }

  const { error: agendamentosError } = await supabaseAdmin
    .from("automacao_agendamentos")
    .update({
      status: "cancelado",
    })
    .eq("empresa_id", empresaId)
    .in("execucao_id", execucaoIds)
    .eq("status", "pendente");

  if (agendamentosError) {
    throw new Error(
      `Erro ao cancelar agendamentos da automacao: ${agendamentosError.message}`
    );
  }

  return {
    execucoesCanceladas: execucaoIds.length,
  };
}

async function cancelarFluxosInstagramAtivosDaConversa(params: {
  empresaId: string;
  conversaId: string;
  canceladoEm: string;
}) {
  const { empresaId, conversaId, canceladoEm } = params;
  const { data, error } = await supabaseAdmin
    .from("instagram_fluxo_execucoes")
    .update({
      status: "parcial",
      observacao: "Conversa encerrada manualmente no CRM.",
      updated_at: canceladoEm,
    })
    .eq("empresa_id", empresaId)
    .eq("conversa_id", conversaId)
    .in("status", ["aguardando", "executando"])
    .select("id");

  if (error) {
    throw new Error(`Erro ao cancelar fluxo ativo do Instagram: ${error.message}`);
  }

  return data?.length || 0;
}

async function existeProtocoloAtivo(conversaId: string) {
  const { data, error } = await supabaseAdmin
    .from("conversa_protocolos")
    .select("id")
    .eq("conversa_id", conversaId)
    .eq("ativo", true)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Erro ao verificar protocolo ativo: ${error.message}`);
  }

  return !!data;
}

async function usuarioPodeEditarConversa(
  usuario: UsuarioContexto,
  conversa: ConversaAtual
) {
  if (!usuario.empresa_id || conversa.empresa_id !== usuario.empresa_id) {
    return false;
  }

  if (conversa.canal === "instagram") {
    // A integração do Instagram é independente das permissões por número do WhatsApp.
    // O piloto continua limitado à empresa autorizada.
    if (!podeAcessarInstagram(conversa.empresa_id) || !conversa.integracao_instagram_id) {
      return false;
    }
    const { data: instagram } = await supabaseAdmin.from("integracoes_instagram")
      .select("id").eq("id", conversa.integracao_instagram_id)
      .eq("empresa_id", conversa.empresa_id).maybeSingle();
    if (!instagram) return false;
  } else if (
    !(await usuarioPodeAcessarIntegracaoWhatsapp({
      usuario,
      empresaId: conversa.empresa_id,
      integracaoId: conversa.integracao_whatsapp_id,
    }))
  ) {
    return false;
  }

  if (isAdministrador(usuario)) return true;

  const podeTransferir = await podeTransferirConversas(usuario);

  // CRM_QUEUE_SCOPE_ROUTE_V1
  if (
    conversa.escopo_fila === "geral" &&
    conversa.status === "fila" &&
    !conversa.responsavel_id
  ) {
    return podeTransferir || (await podeAtribuirConversas(usuario));
  }

  if (podeTransferir) {
    return await usuarioPertenceAoSetor(usuario.id, conversa.setor_id);
  }

  return conversa.responsavel_id === usuario.id;
}

async function usuarioPodeTransferir(
  usuario: UsuarioContexto,
  conversa: ConversaAtual
) {
  if (!(await podeTransferirConversas(usuario))) {
    return false;
  }

  if (!usuario.empresa_id || conversa.empresa_id !== usuario.empresa_id) {
    return false;
  }

  if (conversa.canal === "instagram") {
    // A integração do Instagram é independente das permissões por número do WhatsApp.
    // O piloto continua limitado à empresa autorizada.
    if (!podeAcessarInstagram(conversa.empresa_id) || !conversa.integracao_instagram_id) {
      return false;
    }
    const { data: instagram } = await supabaseAdmin.from("integracoes_instagram")
      .select("id").eq("id", conversa.integracao_instagram_id)
      .eq("empresa_id", conversa.empresa_id).maybeSingle();
    if (!instagram) return false;
  } else if (
    !(await usuarioPodeAcessarIntegracaoWhatsapp({
      usuario,
      empresaId: conversa.empresa_id,
      integracaoId: conversa.integracao_whatsapp_id,
    }))
  ) {
    return false;
  }

  if (isAdministrador(usuario)) return true;

  const podeAtribuir = await podeAtribuirConversas(usuario);

  if (podeAtribuir) {
    if (
      conversa.escopo_fila === "geral" &&
      conversa.status === "fila" &&
      !conversa.responsavel_id
    ) {
      return true;
    }

    return await usuarioPertenceAoSetor(usuario.id, conversa.setor_id);
  }

  return conversa.responsavel_id === usuario.id;
}

async function usuarioPodeAtribuir(
  usuario: UsuarioContexto,
  conversa: ConversaAtual
) {
  if (!(await podeAtribuirConversas(usuario))) {
    return false;
  }

  if (!usuario.empresa_id || conversa.empresa_id !== usuario.empresa_id) {
    return false;
  }

  if (conversa.canal === "instagram") {
    // A integração do Instagram é independente das permissões por número do WhatsApp.
    // O piloto continua limitado à empresa autorizada.
    if (!podeAcessarInstagram(conversa.empresa_id) || !conversa.integracao_instagram_id) {
      return false;
    }
    const { data: instagram } = await supabaseAdmin.from("integracoes_instagram")
      .select("id").eq("id", conversa.integracao_instagram_id)
      .eq("empresa_id", conversa.empresa_id).maybeSingle();
    if (!instagram) return false;
  } else if (
    !(await usuarioPodeAcessarIntegracaoWhatsapp({
      usuario,
      empresaId: conversa.empresa_id,
      integracaoId: conversa.integracao_whatsapp_id,
    }))
  ) {
    return false;
  }

  if (isAdministrador(usuario)) return true;

  if (
    conversa.escopo_fila === "geral" &&
    conversa.status === "fila" &&
    !conversa.responsavel_id
  ) {
    return true;
  }

  return await usuarioPertenceAoSetor(usuario.id, conversa.setor_id);
}

async function usuarioPodeEncerrar(
  usuario: UsuarioContexto,
  conversa: ConversaAtual
) {
  if (!(await podeEncerrarConversas(usuario))) {
    return false;
  }

  if (!usuario.empresa_id || conversa.empresa_id !== usuario.empresa_id) {
    return false;
  }

  if (conversa.canal === "instagram") {
    // A integração do Instagram é independente das permissões por número do WhatsApp.
    // O piloto continua limitado à empresa autorizada.
    if (!podeAcessarInstagram(conversa.empresa_id) || !conversa.integracao_instagram_id) {
      return false;
    }
    const { data: instagram } = await supabaseAdmin.from("integracoes_instagram")
      .select("id").eq("id", conversa.integracao_instagram_id)
      .eq("empresa_id", conversa.empresa_id).maybeSingle();
    if (!instagram) return false;
  } else if (
    !(await usuarioPodeAcessarIntegracaoWhatsapp({
      usuario,
      empresaId: conversa.empresa_id,
      integracaoId: conversa.integracao_whatsapp_id,
    }))
  ) {
    return false;
  }

  if (isAdministrador(usuario)) return true;

  const podeAtribuir = await podeAtribuirConversas(usuario);

  if (podeAtribuir) {
    if (
      conversa.escopo_fila === "geral" &&
      conversa.status === "fila" &&
      !conversa.responsavel_id
    ) {
      return true;
    }

    return await usuarioPertenceAoSetor(usuario.id, conversa.setor_id);
  }

  return conversa.responsavel_id === usuario.id;
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const resultado = await getUsuarioContexto();
  const auditMeta = getRequestAuditMetadata(request);

  if (!resultado.ok) {
    return NextResponse.json(
      { ok: false, error: resultado.error },
      { status: resultado.status }
    );
  }

  const { usuario } = resultado;

  const { data: conversaAtual, error: conversaAtualError } = await supabaseAdmin
    .from("conversas")
    .select("*")
    .eq("id", id)
    .maybeSingle<ConversaAtual>();

  if (conversaAtualError) {
    return NextResponse.json(
      { ok: false, error: conversaAtualError.message },
      { status: 500 }
    );
  }

  if (!conversaAtual) {
    return NextResponse.json(
      { ok: false, error: "Conversa não encontrada" },
      { status: 404 }
    );
  }

  const body = await request.json();

  const parandoAutomacaoEEncerrando =
    body?.acao === "parar_automacao_encerrar";

  if (parandoAutomacaoEEncerrando) {
    if (!(await usuarioPodeEncerrar(usuario, conversaAtual))) {
      return NextResponse.json(
        {
          ok: false,
          error: "Você não pode parar a automação e encerrar esta conversa",
        },
        { status: 403 }
      );
    }
  } else if (!(await usuarioPodeEditarConversa(usuario, conversaAtual))) {
    return NextResponse.json(
      { ok: false, error: "Você não pode editar esta conversa" },
      { status: 403 }
    );
  }

  if (isConversaHistoricoImportado(conversaAtual)) {
    return NextResponse.json(
      { ok: false, error: CONVERSA_HISTORICO_IMPORTADO_MENSAGEM },
      { status: 400 }
    );
  }

  const empresa_id = conversaAtual.empresa_id;
  const contato_id = body?.contato_id ?? conversaAtual.contato_id;
  const setor_id = "setor_id" in body ? body.setor_id : conversaAtual.setor_id;
  const escopo_fila =
    String(
      "escopo_fila" in body
        ? body.escopo_fila
        : conversaAtual.escopo_fila || "setor"
    ).trim() === "geral"
      ? "geral"
      : "setor";
  const responsavelIdEntrada =
    "responsavel_id" in body
      ? body.responsavel_id
      : conversaAtual.responsavel_id;
  const integracao_whatsapp_id = conversaAtual.canal === "instagram"
    ? null
    : body?.integracao_whatsapp_id ?? conversaAtual.integracao_whatsapp_id;
  const status = body?.status ?? conversaAtual.status;
  const classificacaoResultadoEntrada =
    body?.classificacao_resultado ??
    body?.tipo_evento_resultado ??
    "qualificado";
  const classificacaoResultado = normalizarClassificacaoEncerramento(
    classificacaoResultadoEntrada
  );
  const valorResultadoNormalizado = normalizarValorResultado(
    body?.valor_resultado
  );
  const valorEventoResultado =
    classificacaoResultado === "convertido"
      ? valorResultadoNormalizado
      : null;
  const observacaoResultado =
    String(body?.observacao_resultado || "").trim() || null;
  const bot_ativo =
    "bot_ativo" in body
      ? Boolean(body.bot_ativo)
      : conversaAtual.bot_ativo;
  // O canal é imutável; não converter uma conversa Instagram em WhatsApp pelo PUT.
  if ("canal" in body && body.canal !== conversaAtual.canal) {
    return NextResponse.json(
      { ok: false, error: "O canal da conversa não pode ser alterado." },
      { status: 400 }
    );
  }
  const canal = conversaAtual.canal;
  const origem_atendimento =
    body?.origem_atendimento ?? conversaAtual.origem_atendimento;
  const prioridade = body?.prioridade ?? conversaAtual.prioridade;
  const assunto =
    body?.assunto !== undefined
      ? body.assunto?.trim() || null
      : conversaAtual.assunto;

  if (!contato_id) {
    return NextResponse.json(
      { ok: false, error: "Contato é obrigatório" },
      { status: 400 }
    );
  }

  if (!isStatusValido(status)) {
    return NextResponse.json(
      { ok: false, error: "Status inválido" },
      { status: 400 }
    );
  }

  if (!isCanalValido(canal)) {
    return NextResponse.json(
      { ok: false, error: "Canal inválido" },
      { status: 400 }
    );
  }

  if (!isOrigemAtendimentoValida(origem_atendimento)) {
    return NextResponse.json(
      { ok: false, error: "Origem de atendimento inválida" },
      { status: 400 }
    );
  }

  if (prioridade && !isPrioridadeValida(prioridade)) {
    return NextResponse.json(
      { ok: false, error: "Prioridade inválida" },
      { status: 400 }
    );
  }

  const STATUS_ENCERRADOS = [
    "encerrado_manual",
    "encerrado_24h",
    "encerrado_aut",
  ];

  const conversaAtualEstaEncerrada = STATUS_ENCERRADOS.includes(conversaAtual.status);
  const novoStatusEhEncerrado =
    STATUS_ENCERRADOS.includes(status) || parandoAutomacaoEEncerrando;
  const responsavel_id = novoStatusEhEncerrado ? null : responsavelIdEntrada;
  const mudouSetor = setor_id !== conversaAtual.setor_id;
  const mudouResponsavel = responsavel_id !== conversaAtual.responsavel_id;

  const estaEncerrando =
    novoStatusEhEncerrado && !conversaAtualEstaEncerrada;

  if (estaEncerrando && !classificacaoResultado) {
    return NextResponse.json(
      { ok: false, error: "Classificação do encerramento inválida" },
      { status: 400 }
    );
  }

  if (
    estaEncerrando &&
    classificacaoResultado === "convertido" &&
    valorEventoResultado === null
  ) {
    return NextResponse.json(
      { ok: false, error: "Informe o valor da venda" },
      { status: 400 }
    );
  }

  if (
    estaEncerrando &&
    valorEventoResultado !== null &&
    (!Number.isFinite(valorEventoResultado) || valorEventoResultado < 0)
  ) {
    return NextResponse.json(
      { ok: false, error: "Informe um valor de venda válido" },
      { status: 400 }
    );
  }

  const estaReabrindo =
    !novoStatusEhEncerrado && conversaAtualEstaEncerrada;

  if (estaReabrindo) {
    if (!(await podeReabrirConversas(usuario))) {
      return NextResponse.json(
        { ok: false, error: "Sem permissão para reabrir conversa" },
        { status: 403 }
      );
    }

    if (canal === "whatsapp" && conversaAtual.status === "encerrado_24h") {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Esta conversa foi encerrada por 24h. Para voltar a falar com o contato, envie um template aprovado.",
        },
        { status: 400 }
      );
    }

    // A verificação e o texto de templates aprovados são exclusivos do WhatsApp.
    // A reabertura do Instagram não deve acionar lógica da janela de template WA.
    if (canal === "whatsapp") {
      const expiracao = await verificarEEncerrarConversaSe24hExpirada({
        empresaId: conversaAtual.empresa_id,
        conversaId: conversaAtual.id,
        lastInboundMessageAt: conversaAtual.last_inbound_message_at ?? null,
      });

      if (expiracao.expirada) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Esta conversa ultrapassou a janela de 24 horas desde a ultima mensagem do contato. Ela foi encerrada automaticamente; para voltar a falar com o contato, envie um template aprovado.",
          },
          { status: 400 }
        );
      }
    }
  }

  if (mudouSetor && !(await usuarioPodeTransferir(usuario, conversaAtual))) {
    return NextResponse.json(
      { ok: false, error: "Você não pode transferir esta conversa" },
      { status: 403 }
    );
  }

  const estaAtribuindoResponsavel =
    mudouResponsavel && responsavel_id !== null;

  if (
    estaAtribuindoResponsavel &&
    !(await usuarioPodeAtribuir(usuario, conversaAtual))
  ) {
    return NextResponse.json(
      { ok: false, error: "Você não pode atribuir responsável nesta conversa" },
      { status: 403 }
    );
  }

  if (estaEncerrando && !(await usuarioPodeEncerrar(usuario, conversaAtual))) {
    return NextResponse.json(
      { ok: false, error: "Você não pode encerrar esta conversa" },
      { status: 403 }
    );
  }

  const usuarioPodeAtribuirResponsavel = await podeAtribuirConversas(usuario);

  if (!usuarioPodeAtribuirResponsavel) {
    const estaReatribuindoParaOutroUsuario =
      mudouResponsavel &&
      responsavel_id !== null &&
      responsavel_id !== usuario.id;

    if (estaReatribuindoParaOutroUsuario) {
      return NextResponse.json(
        { ok: false, error: "Você não pode reatribuir conversa para outro usuário" },
        { status: 403 }
      );
    }

    if (mudouSetor && conversaAtual.responsavel_id !== usuario.id) {
      return NextResponse.json(
        {
          ok: false,
          error: "Você só pode transferir conversa sob sua responsabilidade",
        },
        { status: 403 }
      );
    }
  }

  const { data: contato } = await supabaseAdmin
    .from("contatos")
    .select("id, empresa_id")
    .eq("id", contato_id)
    .maybeSingle();

  if (!contato) {
    return NextResponse.json(
      { ok: false, error: "Contato não encontrado" },
      { status: 404 }
    );
  }

  if (contato.empresa_id !== empresa_id) {
    return NextResponse.json(
      { ok: false, error: "O contato não pertence à empresa selecionada" },
      { status: 400 }
    );
  }

  if (setor_id) {
    const { data: setor } = await supabaseAdmin
      .from("setores")
      .select("id, empresa_id")
      .eq("id", setor_id)
      .maybeSingle();

    if (!setor) {
      return NextResponse.json(
        { ok: false, error: "Setor não encontrado" },
        { status: 404 }
      );
    }

    if (setor.empresa_id !== empresa_id) {
      return NextResponse.json(
        { ok: false, error: "O setor não pertence à empresa selecionada" },
        { status: 400 }
      );
    }
  }

  if (responsavel_id !== null && responsavel_id !== undefined) {
    const { data: responsavel } = await supabaseAdmin
      .from("usuarios")
      .select("id, empresa_id, status")
      .eq("id", responsavel_id)
      .maybeSingle();

    if (!responsavel) {
      return NextResponse.json(
        { ok: false, error: "Responsável não encontrado" },
        { status: 404 }
      );
    }

    if (responsavel.empresa_id !== empresa_id) {
      return NextResponse.json(
        { ok: false, error: "O responsável não pertence à empresa selecionada" },
        { status: 400 }
      );
    }

    if (responsavel.status !== "ativo") {
      return NextResponse.json(
        { ok: false, error: "O responsável precisa estar ativo" },
        { status: 400 }
      );
    }

    if (setor_id) {
      const responsavelPertenceAoSetor = await usuarioPertenceAoSetor(
        responsavel.id,
        setor_id
      );

      if (!responsavelPertenceAoSetor) {
        return NextResponse.json(
          {
            ok: false,
            error: "O responsável não pertence ao setor selecionado",
          },
          { status: 400 }
        );
      }
    }
  }

  if (mudouSetor && setor_id) {
    const usuarioPodeTransferirParaNovoSetor =
      isAdministrador(usuario) || usuario.setores_ids.includes(setor_id);

    if (!usuarioPodeTransferirParaNovoSetor) {
      return NextResponse.json(
        {
          ok: false,
          error: "Você só pode transferir para setores aos quais pertence",
        },
        { status: 403 }
      );
    }
  }

  if (integracao_whatsapp_id) {
    const { data: integracao } = await supabaseAdmin
      .from("integracoes_whatsapp")
      .select("id, empresa_id")
      .eq("id", integracao_whatsapp_id)
      .maybeSingle();

    if (!integracao) {
      return NextResponse.json(
        { ok: false, error: "Integração WhatsApp não encontrada" },
        { status: 404 }
      );
    }

    if (integracao.empresa_id !== empresa_id) {
      return NextResponse.json(
        { ok: false, error: "A integração não pertence à empresa selecionada" },
        { status: 400 }
      );
    }

    const podeAcessarNovaIntegracao =
      await usuarioPodeAcessarIntegracaoWhatsapp({
        usuario,
        empresaId: empresa_id,
        integracaoId: integracao_whatsapp_id,
      });

    if (!podeAcessarNovaIntegracao) {
      return NextResponse.json(
        { ok: false, error: "Voce nao pode acessar esta integracao" },
        { status: 403 }
      );
    }
  }

  const updateData: Record<string, unknown> = {
    contato_id,
    setor_id,
    escopo_fila,
    responsavel_id,
    integracao_whatsapp_id,
    status,
    bot_ativo,
    aguardando_atendente: conversaAtual.aguardando_atendente ?? false,
    canal,
    origem_atendimento,
    prioridade,
    assunto,
  };

  if (mudouSetor) {
    updateData.setor_id = setor_id;
    updateData.escopo_fila = setor_id ? "setor" : escopo_fila;

    const limparResponsavel = true;

    if (limparResponsavel) {
      updateData.responsavel_id = null;
      if (!novoStatusEhEncerrado) {
        updateData.status = "fila";
      }
    } else {
      if (conversaAtual.responsavel_id) {
        updateData.status = "em_atendimento";
      }
    }
  }

  if (mudouResponsavel) {
    updateData.responsavel_id = responsavel_id;

    if (responsavel_id) {
      updateData.status = "em_atendimento";
    } else {
      if (!novoStatusEhEncerrado) {
        updateData.status = "fila";
      }
    }
  }

  const statusFinal = String(updateData.status || "");
  const transicaoParaAtendimentoHumano =
    !novoStatusEhEncerrado &&
    (mudouSetor ||
      mudouResponsavel ||
      statusFinal === "em_atendimento" ||
      statusFinal === "aguardando_cliente" ||
      (statusFinal === "fila" && conversaAtual.status !== "fila"));

  if (transicaoParaAtendimentoHumano) {
    updateData.bot_ativo = false;
    updateData.aguardando_atendente = true;
  }

  if (
    novoStatusEhEncerrado ||
    statusFinal === "bot" ||
    updateData.bot_ativo === true
  ) {
    updateData.aguardando_atendente = false;
  }

  if (parandoAutomacaoEEncerrando) {
    updateData.status = "encerrado_manual";
    updateData.bot_ativo = false;
    updateData.responsavel_id = null;
    updateData.origem_atendimento = "manual";
    updateData.aguardando_atendente = false;
  }

  let dataFechamento: string | null = null;

  if (novoStatusEhEncerrado && !conversaAtual.closed_at) {
    dataFechamento = new Date().toISOString();
    updateData.closed_at = dataFechamento;
  }

  if (!novoStatusEhEncerrado && !mudouSetor) {
    updateData.closed_at = null;
  }

  let automacoesCanceladas = 0;

  if (parandoAutomacaoEEncerrando || estaEncerrando) {
    const canceladoEm = dataFechamento || new Date().toISOString();
    if (parandoAutomacaoEEncerrando) {
      const resultadoCancelamento = await cancelarAutomacoesAtivasDaConversa({
        empresaId: empresa_id,
        conversaId: id,
        usuarioId: usuario.id,
        canceladoEm,
      });
      automacoesCanceladas = resultadoCancelamento.execucoesCanceladas;
    }
    if (conversaAtual.canal === "instagram") {
      automacoesCanceladas += await cancelarFluxosInstagramAtivosDaConversa({
        empresaId: empresa_id,
        conversaId: id,
        canceladoEm,
      });
    }
  }

  const { data, error } = await supabaseAdmin
    .from("conversas")
    .update(updateData)
    .eq("id", id)
    .select(`
      *,
      contatos (
        id,
        nome,
        whatsapp_profile_name,
        telefone,
        email,
        empresa,
        observacoes,
        campanha,
        rastreamento_campanha_id,
        rastreamento_campanhas (
          id,
          nome,
          status,
          rastreamento_origens (
            id,
            nome
          )
        )
      ),
      setores (
        id,
        nome
      ),
      responsavel:usuarios (
        id,
        nome,
        email
      )
    `)
    .single();

  if (error) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: 500 }
    );
  }

  // Encerrar manualmente ou encaminhar ao humano elimina follow-ups ainda pendentes.
  // Esta limpeza não deve desfazer um encerramento já persistido.
  if (estaEncerrando || parandoAutomacaoEEncerrando || transicaoParaAtendimentoHumano) {
    try {
      await cancelarFollowupsPendentesAgenteIa({
        empresaId: empresa_id,
        conversaId: id,
        motivo: estaEncerrando || parandoAutomacaoEEncerrando
          ? "conversa_encerrada_manualmente"
          : "atendimento_humano_assumiu",
      });
    } catch (errorCancelamento) {
      console.error("[CONVERSAS] Falha ao cancelar follow-ups após mudança de estado:", errorCancelamento);
    }
  }

  try {
    if (estaEncerrando) {
      await fecharProtocoloAtivo(id, dataFechamento || new Date().toISOString());
    }

    if (estaReabrindo) {
      const jaExisteProtocoloAtivo = await existeProtocoloAtivo(id);

      if (!jaExisteProtocoloAtivo) {
        await criarNovoProtocolo(
          empresa_id,
          id,
          "reabertura",
          new Date().toISOString()
        );
      }
    }
  } catch (protocoloError) {
    return NextResponse.json(
      {
        ok: false,
        error:
          protocoloError instanceof Error
            ? protocoloError.message
            : "Erro ao atualizar protocolo da conversa",
      },
      { status: 500 }
    );
  }

  if (estaEncerrando) {
    const encerradoEm = dataFechamento || new Date().toISOString();
    const { data: protocoloEncerrado, error: protocoloBuscaError } =
      await supabaseAdmin
        .from("conversa_protocolos")
        .select("id, protocolo")
        .eq("empresa_id", empresa_id)
        .eq("conversa_id", id)
        .order("started_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

    if (protocoloBuscaError || !protocoloEncerrado) {
      return NextResponse.json(
        {
          ok: false,
          error:
            protocoloBuscaError?.message ||
            "Protocolo encerrado não encontrado para registrar o resultado",
        },
        { status: 500 }
      );
    }

    const { error: finalizadorError } = await supabaseAdmin
      .from("conversa_protocolos")
      .update({
        finalizado_com_bot: false,
        finalizado_por_tipo: "atendente",
        finalizado_por_usuario_id: usuario.id,
        motivo_encerramento: parandoAutomacaoEEncerrando
          ? "automacao_interrompida_pelo_atendente"
          : "encerrado_manual",
        updated_at: encerradoEm,
      })
      .eq("id", protocoloEncerrado.id)
      .eq("empresa_id", empresa_id);

    if (finalizadorError) {
      return NextResponse.json(
        { ok: false, error: finalizadorError.message },
        { status: 500 }
      );
    }

    if (!classificacaoResultado) {
      return NextResponse.json(
        { ok: false, error: "Classificação do encerramento inválida" },
        { status: 400 }
      );
    }

    const idempotencyKeyEncerramento =
      `protocolo:${protocoloEncerrado.id}:encerramento:encerrado_manual`;
    const metadataResultado = {
      origem_interface: "conversas",
      conversa_protocolo_id: protocoloEncerrado.id,
      protocolo: protocoloEncerrado.protocolo,
      observacao: observacaoResultado,
      resultado: classificacaoResultado,
      resultado_fluxo:
        resultadoFluxoPorClassificacaoEncerramento(classificacaoResultado),
      finalizado_por_tipo: "atendente",
      finalizado_por_usuario_id: usuario.id,
      automacao_interrompida: parandoAutomacaoEEncerrando,
    };

    const { data: eventoEncerramento, error: eventoBuscaError } =
      await supabaseAdmin
        .from("rastreamento_eventos")
        .select("id, metadata_json")
        .eq("empresa_id", empresa_id)
        .eq("idempotency_key", idempotencyKeyEncerramento)
        .maybeSingle();

    if (eventoBuscaError) {
      return NextResponse.json(
        { ok: false, error: eventoBuscaError.message },
        { status: 500 }
      );
    }

    let eventoResultadoId = eventoEncerramento?.id || null;

    if (eventoEncerramento) {
      const { data: eventoAtualizado, error: eventoAtualizacaoError } =
        await supabaseAdmin
          .from("rastreamento_eventos")
          .update({
            valor: valorEventoResultado,
            origem_registro: "manual",
            metadata_json: {
              ...(eventoEncerramento.metadata_json || {}),
              ...metadataResultado,
            },
            created_by: usuario.id,
          })
          .eq("empresa_id", empresa_id)
          .eq("id", eventoEncerramento.id)
          .select("id")
          .single();

      if (eventoAtualizacaoError) {
        return NextResponse.json(
          { ok: false, error: eventoAtualizacaoError.message },
          { status: 500 }
        );
      }

      eventoResultadoId = eventoAtualizado.id;
    } else {
      const { error: eventoCriacaoError } = await supabaseAdmin.rpc(
        "rastreamento_criar_evento",
        {
          p_empresa_id: empresa_id,
          p_tipo: "conversa_encerrada_manual",
          p_contato_id: contato_id,
          p_conversa_id: id,
          p_valor: valorEventoResultado,
          p_origem_registro: "manual",
          p_idempotency_key: idempotencyKeyEncerramento,
          p_metadata_json: metadataResultado,
          p_created_by: usuario.id,
        }
      );

      if (eventoCriacaoError) {
        return NextResponse.json(
          { ok: false, error: eventoCriacaoError.message },
          { status: 500 }
        );
      }

      const { data: eventoCriado, error: eventoCriadoBuscaError } =
        await supabaseAdmin
          .from("rastreamento_eventos")
          .select("id")
          .eq("empresa_id", empresa_id)
          .eq("idempotency_key", idempotencyKeyEncerramento)
          .maybeSingle();

      if (eventoCriadoBuscaError) {
        return NextResponse.json(
          { ok: false, error: eventoCriadoBuscaError.message },
          { status: 500 }
        );
      }

      eventoResultadoId = eventoCriado?.id || null;
    }

    const { error: classificacaoContatoError } = await supabaseAdmin
      .from("contatos")
      .update({
        classificacao: classificacaoResultado,
        status_lead:
          statusLeadPorClassificacaoEncerramento(classificacaoResultado),
        classificacao_atualizada_em: encerradoEm,
        classificacao_evento_id: eventoResultadoId,
        classificacao_protocolo_id: protocoloEncerrado.id,
        updated_at: encerradoEm,
      })
      .eq("empresa_id", empresa_id)
      .eq("id", contato_id);

    if (classificacaoContatoError) {
      return NextResponse.json(
        { ok: false, error: classificacaoContatoError.message },
        { status: 500 }
      );
    }
  }

  const acao = parandoAutomacaoEEncerrando
    ? "automacao_parada_conversa_encerrada"
    : estaEncerrando
    ? "conversa_encerrada"
    : estaReabrindo
    ? "conversa_reaberta"
    : mudouSetor
    ? "conversa_transferida"
    : mudouResponsavel
    ? "conversa_atribuida"
    : "conversa_atualizada";

  // A Meta é consultada apenas após uma alteração de status Instagram.
  // Execução pós-resposta, sem prolongar a operação de atendimento.
  if (conversaAtual.canal === "instagram" &&
      data.status !== conversaAtual.status &&
      conversaAtual.integracao_instagram_id) {
    const integracaoId = conversaAtual.integracao_instagram_id;
    const {data: perfil, error: erroPerfil} = await supabaseAdmin
      .from("instagram_contatos")
      .select("instagram_sender_id")
      .eq("empresa_id",empresa_id)
      .eq("integracao_instagram_id",integracaoId)
      .eq("contato_id",contato_id)
      .maybeSingle();
    if (erroPerfil) {
      console.warn("[INSTAGRAM PERFIL] Vínculo indisponível", {codigo:erroPerfil.code});
    }
    if (perfil?.instagram_sender_id) {
      const senderId = perfil.instagram_sender_id;
      after(async () => {
        try {
          await sincronizarPerfilContatoInstagram(integracaoId,senderId,{forcar:true});
        } catch (erro) {
          console.warn("[INSTAGRAM PERFIL] Falha isolada na mudança de status", {
            causa:erro instanceof Error ? erro.name : "inesperada",
          });
        }
      });
    }
  }

  await registrarLogAuditoriaSeguro({
    empresa_id,
    categoria: "conversas",
    entidade: "conversa",
    entidade_id: id,
    acao,
    descricao: parandoAutomacaoEEncerrando
      ? "Automação parada e conversa encerrada manualmente"
      : "Conversa atualizada",
    usuario_id: usuario.id,
    usuario_nome: usuario.nome,
    usuario_email: usuario.email,
    antes: {
      contato_id: conversaAtual.contato_id,
      setor_id: conversaAtual.setor_id,
      responsavel_id: conversaAtual.responsavel_id,
      status: conversaAtual.status,
      bot_ativo: conversaAtual.bot_ativo,
      prioridade: conversaAtual.prioridade,
      assunto: conversaAtual.assunto,
      closed_at: conversaAtual.closed_at ?? null,
    },
    depois: {
      contato_id: data.contato_id,
      setor_id: data.setor_id,
      responsavel_id: data.responsavel_id,
      status: data.status,
      bot_ativo: data.bot_ativo,
      prioridade: data.prioridade,
      assunto: data.assunto,
      closed_at: data.closed_at ?? null,
      automacoes_canceladas: automacoesCanceladas,
      classificacao_resultado: estaEncerrando ? classificacaoResultado : null,
      valor_resultado: estaEncerrando ? valorEventoResultado : null,
      observacao_resultado: estaEncerrando ? observacaoResultado : null,
    },
    ip: auditMeta.ip,
    user_agent: auditMeta.user_agent,
  });

  // Manter o @ no objeto retornado após salvar o status, sem depender
  // de nova atualização da lista na interface.
  let usernameInstagram: string | null = null;
  if (data.canal === "instagram" && data.integracao_instagram_id) {
    const {data: vinculo, error: erroVinculo} = await supabaseAdmin
      .from("instagram_contatos")
      .select("username")
      .eq("empresa_id",empresa_id)
      .eq("contato_id",data.contato_id)
      .eq("integracao_instagram_id",data.integracao_instagram_id)
      .maybeSingle();
    if (erroVinculo) console.warn("[INSTAGRAM PERFIL] Falha ao obter @ no retorno", {codigo:erroVinculo.code});
    usernameInstagram = vinculo?.username || null;
  }

  return NextResponse.json({
    ok: true,
    message: parandoAutomacaoEEncerrando
      ? "Automação parada e conversa encerrada com sucesso."
      : "Conversa atualizada com sucesso",
    conversa: data.canal === "instagram" && data.contatos
      ? { ...data, contatos: { ...data.contatos, instagram_username: usernameInstagram } }
      : data,
  });
}
