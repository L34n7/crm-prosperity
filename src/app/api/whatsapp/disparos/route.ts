import { after, NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  getUsuarioContexto,
} from "@/lib/auth/get-usuario-contexto";
import { normalizarTelefoneBrasilParaWhatsApp } from "@/lib/contatos/normalizar-telefone";
import { isAmbienteConfigurado } from "@/lib/whatsapp/ambiente-configurado";
import {
  podeRealizarDisparos,
  podeVisualizarDisparos,
} from "@/lib/whatsapp/disparo-permissoes";
import {
  montarRespostaLimiteMetaExcedido,
  reservarLimiteMeta,
} from "@/lib/whatsapp/meta-limites";
import {
  getRequestAuditMetadata,
  registrarLogAuditoriaSeguro,
} from "@/lib/auditoria/logs";
import {
  normalizarTelefoneItemDisparo,
  obterFlowControlKeyDisparo,
  publicarItensDisparoQstash,
  QSTASH_DISPARO_CHAIN_PENDING,
} from "@/lib/whatsapp/disparo-fila";
import type { TemplatePayloadDisparo } from "@/lib/whatsapp/send-template-disparo";
import {
  classificarDestinatariosPorOptIn,
  validarPoliticaListaDisparo,
} from "@/lib/whatsapp/disparo-politica-lista";
import { buscarTelefonesSuprimidos } from "@/lib/whatsapp/opt-out";
import { validarConsentimentoSemOptOut } from "@/lib/whatsapp/disparo-consentimento-sem-opt-out";
import { buscarTelefonesEmCooldownDisparo } from "@/lib/whatsapp/disparo-cooldown";
import { getWhatsAppAccessToken } from "@/lib/whatsapp/access-token";
import { normalizarChaveVariavelFluxo } from "@/lib/automacoes/variaveis-fixas-contato";
import {
  listarIntegracoesWhatsappPermitidas,
  usuarioPodeAcessarIntegracaoWhatsapp,
} from "@/lib/whatsapp/integracoes-multiplas";

type DestinatarioEntrada = {
  numero: string;
  contato_id?: string | null;
  variaveis?: string[];
};

type ConfigJsonWhatsapp = {
  access_token?: string;
  meta_token_response?: {
    access_token?: string;
  };
  phone_number_id?: string;
  embedded_signup?: {
    phone_number_id?: string;
    raw?: {
      data?: {
        phone_number_id?: string;
      };
    };
  };
};

type ConversaContato = {
  telefone?: string | null;
};

type ConversaComContato = {
  last_inbound_message_at?: string | null;
  contatos?: ConversaContato | ConversaContato[] | null;
};

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const supabaseAdmin = getSupabaseAdmin();
const STATUS_CAMPANHAS_ATIVAS = ["pendente", "enviando"];

type CampanhaAtivaIntegracao = {
  id: string;
  nome: string | null;
  integracao_whatsapp_id: string | null;
  usuario_id: string | null;
  status: string | null;
  template_nome: string | null;
  total_itens: number | null;
  total_enviados: number | null;
  total_falhas: number | null;
  total_cancelados: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type SupabaseErrorLike = {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
};

function limparNumero(valor: string) {
  return String(valor || "").replace(/\D/g, "");
}

function normalizarNumeroComparacao(valor?: string | null) {
  const limpo = limparNumero(String(valor || ""));

  if (!limpo) return "";

  const normalizado = normalizarTelefoneBrasilParaWhatsApp(limpo);
  return limparNumero(normalizado || limpo);
}

function formatarDataHoraCampanha(data: Date) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(data)
    .replace(",", "");
}

function montarNomeCampanhaDisparo(params: {
  nomeInformado?: string | null;
  total: number;
  data: Date;
}) {
  const nomeBase = String(params.nomeInformado || "")
    .replace(/\s+/g, " ")
    .trim();
  const base = nomeBase || "Disparo em massa";
  const total = Math.max(0, Math.trunc(Number(params.total || 0)));
  const unidade = total === 1 ? "contato" : "contatos";
  const sufixo = `${formatarDataHoraCampanha(params.data)} - ${total} ${unidade}`;

  return `${base} - ${sufixo}`.slice(0, 180);
}

async function buscarCampanhaAtivaDaIntegracao(params: {
  empresaId: string;
  integracaoWhatsappId: string;
}) {
  const { data, error } = await supabaseAdmin
    .from("whatsapp_disparo_campanhas")
    .select(
      `
        id,
        nome,
        integracao_whatsapp_id,
        usuario_id,
        status,
        template_nome,
        total_itens,
        total_enviados,
        total_falhas,
        total_cancelados,
        created_at,
        updated_at
      `
    )
    .eq("empresa_id", params.empresaId)
    .eq("integracao_whatsapp_id", params.integracaoWhatsappId)
    .in("status", STATUS_CAMPANHAS_ATIVAS)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Erro ao verificar disparo em andamento: ${error.message}`);
  }

  return (data || null) as CampanhaAtivaIntegracao | null;
}

function erroCampanhaAtivaPorIntegracao(error: unknown) {
  const erro = (error || null) as SupabaseErrorLike | null;
  const texto = `${erro?.message || ""} ${erro?.details || ""} ${
    erro?.hint || ""
  }`;

  return (
    erro?.code === "23505" &&
    texto.includes("whatsapp_disparo_campanhas_integracao_ativa_uidx")
  );
}

function respostaCampanhaAtivaPorIntegracao(
  campanha: CampanhaAtivaIntegracao | null
) {
  return NextResponse.json(
    {
      ok: false,
      error:
        "Ja existe um disparo em massa em processamento nesta integracao WhatsApp. Aguarde a finalizacao antes de iniciar outro.",
      motivo: "disparo_em_massa_em_processamento_integracao",
      bloquear_disparos: true,
      bloqueio_escopo: "integracao",
      campanha,
    },
    { status: 409 }
  );
}

async function cancelarReservasLimiteMetaPorIds(
  reservaIds: string[],
  motivo: string
) {
  const ids = Array.from(new Set(reservaIds.filter(Boolean)));

  if (ids.length === 0) return;

  const { error } = await supabaseAdmin
    .from("whatsapp_meta_conversas_iniciadas")
    .update({
      status: "cancelado",
      updated_at: new Date().toISOString(),
    })
    .in("id", ids)
    .eq("status", "reservado");

  if (error) {
    console.warn(
      `[DISPAROS WHATSAPP] Erro ao cancelar reservas Meta apos ${motivo}:`,
      error
    );
  }
}

function obterContatoDaConversa(conversa: ConversaComContato) {
  if (Array.isArray(conversa.contatos)) {
    return conversa.contatos[0] || null;
  }

  return conversa.contatos || null;
}

async function obterTelefonesQueConsomemLimiteMeta(params: {
  empresaId: string;
  categoria?: string | null;
  telefones: string[];
}) {
  const telefonesSelecionados = Array.from(
    new Set(
      params.telefones
        .map((telefone) => normalizarNumeroComparacao(telefone))
        .filter((telefone) => telefone.length >= 10)
    )
  );

  if (telefonesSelecionados.length === 0) {
    return [];
  }

  if (String(params.categoria || "").trim().toLowerCase() !== "utility") {
    return telefonesSelecionados;
  }

  const { data: conversasData, error } = await supabaseAdmin
    .from("conversas")
    .select(
      `
        id,
        last_inbound_message_at,
        contatos:contato_id (
          id,
          telefone
        )
      `
    )
    .eq("empresa_id", params.empresaId);

  if (error) {
    throw new Error(`Erro ao validar conversas abertas: ${error.message}`);
  }

  const telefonesDentroDaJanela24h = new Set<string>();

  for (const conversaRaw of (conversasData || []) as ConversaComContato[]) {
    const contato = obterContatoDaConversa(conversaRaw);
    const telefoneContato = contato?.telefone || "";
    const telefoneNormalizado = normalizarNumeroComparacao(telefoneContato);
    const lastInboundMessageAt = conversaRaw.last_inbound_message_at || null;

    if (!telefoneNormalizado) continue;
    if (!telefonesSelecionados.includes(telefoneNormalizado)) continue;
    if (!lastInboundMessageAt) continue;

    const dataUltimaMensagemContato = new Date(lastInboundMessageAt).getTime();

    if (Number.isNaN(dataUltimaMensagemContato)) continue;

    const diffMs = Date.now() - dataUltimaMensagemContato;

    if (diffMs <= 24 * 60 * 60 * 1000) {
      telefonesDentroDaJanela24h.add(telefoneNormalizado);
    }
  }

  return telefonesSelecionados.filter(
    (telefone) => !telefonesDentroDaJanela24h.has(telefone)
  );
}

function obterCredenciaisBasicas(params: {
  phoneNumberId?: string | null;
  configJson: ConfigJsonWhatsapp | null;
  tokenRef?: string | null;
}) {
  const config = params.configJson || {};
  const token = getWhatsAppAccessToken({
    config_json: config as Record<string, unknown>,
    token_ref: params.tokenRef || null,
  });
  const phoneNumberId = String(
    params.phoneNumberId ||
      config.phone_number_id ||
      config.embedded_signup?.phone_number_id ||
      config.embedded_signup?.raw?.data?.phone_number_id ||
      ""
  ).trim();

  return {
    token,
    phoneNumberId,
  };
}

async function inserirItensCampanha(params: {
  campanhaId: string;
  empresaId: string;
  integracaoWhatsappId: string;
  templateId: string;
  usuarioId: string | null;
  destinatarios: DestinatarioEntrada[];
  telefonesQueConsomemLimite: Set<string>;
  quantidadePrincipais?: number;
}) {
  const nomesPorContatoId = new Map<string, string>();
  const contatoIds = Array.from(
    new Set(
      params.destinatarios
        .map((destinatario) => String(destinatario.contato_id || "").trim())
        .filter(Boolean)
    )
  );

  for (let inicio = 0; inicio < contatoIds.length; inicio += 500) {
    const ids = contatoIds.slice(inicio, inicio + 500);
    const { data, error } = await supabaseAdmin
      .from("contatos")
      .select("id, nome, whatsapp_profile_name")
      .eq("empresa_id", params.empresaId)
      .in("id", ids);

    if (error) {
      throw new Error(
        `Erro ao buscar nomes dos contatos da campanha: ${error.message}`
      );
    }

    for (const contato of data || []) {
      const nomeCadastro = String(contato.nome || "").trim();
      const nomeWhatsapp = String(contato.whatsapp_profile_name || "").trim();
      const nome =
        nomeCadastro && !["sem nome", "nao informado", "não informado"].includes(
          nomeCadastro.toLowerCase()
        )
          ? nomeCadastro
          : nomeWhatsapp;

      if (nome) {
        nomesPorContatoId.set(contato.id, nome);
      }
    }
  }

  const ordemBaseMs = Date.now() - Math.max(1, params.destinatarios.length);

  const payload = params.destinatarios.map((destinatario, index) => {
    const numero = limparNumero(destinatario.numero || "");
    const telefoneNormalizado = normalizarTelefoneItemDisparo(numero);
    const contatoId = String(destinatario.contato_id || "").trim() || null;
    const variaveis = Array.isArray(destinatario.variaveis)
      ? destinatario.variaveis.map((item) => String(item || ""))
      : [];

    return {
      campanha_id: params.campanhaId,
      empresa_id: params.empresaId,
      integracao_whatsapp_id: params.integracaoWhatsappId,
      template_id: params.templateId,
      usuario_id: params.usuarioId,
      contato_id: contatoId,
      numero,
      telefone_normalizado: telefoneNormalizado,
      nome_contato: contatoId ? nomesPorContatoId.get(contatoId) || null : null,
      variaveis,
      status:
        index < (params.quantidadePrincipais ?? params.destinatarios.length)
          ? "pendente"
          : "reserva",
      qstash_message_id: QSTASH_DISPARO_CHAIN_PENDING,
      consome_limite_meta:
        index < (params.quantidadePrincipais ?? params.destinatarios.length) &&
        telefoneNormalizado.length >= 10 &&
        params.telefonesQueConsomemLimite.has(telefoneNormalizado),
      metadata_json: {
        ordem: index + 1,
        origem: "/api/whatsapp/disparos",
        contato_reserva:
          index >= (params.quantidadePrincipais ?? params.destinatarios.length),
      },
      created_at: new Date(ordemBaseMs + index).toISOString(),
      next_attempt_at: new Date(ordemBaseMs + index).toISOString(),
    };
  });

  const tamanhoLote = 500;
  const itensCriados: Array<{
    id: string;
    campanha_id: string;
    integracao_whatsapp_id: string;
    ordem: number;
  }> = [];

  for (let inicio = 0; inicio < payload.length; inicio += tamanhoLote) {
    const lote = payload.slice(inicio, inicio + tamanhoLote);
    const { data, error } = await supabaseAdmin
      .from("whatsapp_disparo_itens")
      .insert(lote)
      .select("id, campanha_id, integracao_whatsapp_id, metadata_json");

    if (error) {
      throw new Error(`Erro ao criar itens da campanha: ${error.message}`);
    }

    itensCriados.push(
      ...(data || []).map((item) => ({
        id: String(item.id),
        campanha_id: String(item.campanha_id),
        integracao_whatsapp_id: String(item.integracao_whatsapp_id),
        ordem: Math.max(
          1,
          Number(
            item.metadata_json &&
              typeof item.metadata_json === "object" &&
              !Array.isArray(item.metadata_json)
              ? (item.metadata_json as Record<string, unknown>).ordem
              : 0
          ) || 1
        ),
      }))
    );
  }

  return itensCriados.sort((a, b) => a.ordem - b.ordem);
}

export async function GET(req: NextRequest) {
  try {
    const resultadoContexto = await getUsuarioContexto();

    if (!resultadoContexto.ok) {
      return NextResponse.json(
        { ok: false, error: resultadoContexto.error },
        { status: resultadoContexto.status }
      );
    }

    const { usuario } = resultadoContexto;

    if (!usuario?.empresa_id) {
      return NextResponse.json(
        { ok: false, error: "Usuario sem empresa vinculada." },
        { status: 400 }
      );
    }

    if (!podeVisualizarDisparos(usuario)) {
      return NextResponse.json(
        { ok: false, error: "Voce nao tem permissao para visualizar disparos." },
        { status: 403 }
      );
    }

    const limitParam = Number(req.nextUrl.searchParams.get("limit") || "50");
    const limit = Number.isFinite(limitParam)
      ? Math.min(Math.max(limitParam, 1), 100)
      : 50;
    const acessoIntegracoes = await listarIntegracoesWhatsappPermitidas({
      usuario,
      empresaId: usuario.empresa_id,
    });

    if (acessoIntegracoes.idsPermitidos.length === 0) {
      return NextResponse.json({
        ok: true,
        campanhas: [],
      });
    }

    const { data, error } = await supabaseAdmin
      .from("whatsapp_disparo_campanhas")
      .select(
        `
          id,
          nome,
          integracao_whatsapp_id,
          template_id,
          template_nome,
          template_idioma,
          status,
          total_itens,
          total_pendentes,
          total_processando,
          total_enviados,
          total_falhas,
          total_cancelados,
          pausa_motivo,
          erro,
          created_at,
          updated_at,
          finished_at
        `
      )
      .eq("empresa_id", usuario.empresa_id)
      .in("integracao_whatsapp_id", acessoIntegracoes.idsPermitidos)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) {
      return NextResponse.json(
        { ok: false, error: `Erro ao buscar campanhas: ${error.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      campanhas: data || [],
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Erro interno.",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const resultadoContexto = await getUsuarioContexto();
    const auditMeta = getRequestAuditMetadata(req);

    if (!resultadoContexto.ok) {
      return NextResponse.json(
        { ok: false, error: resultadoContexto.error },
        { status: resultadoContexto.status }
      );
    }

    const { usuario } = resultadoContexto;
    const body = await req.json();

    const integracaoWhatsappId = String(body?.integracao_whatsapp_id || "").trim();
    const templateId = String(body?.template_id || "").trim();
    const nomeCampanhaInformado = String(body?.nome_campanha || "")
      .replace(/\s+/g, " ")
      .trim();
    const destinatarios = Array.isArray(body?.destinatarios)
      ? (body.destinatarios as DestinatarioEntrada[])
      : [];
    const reservaAtiva = body?.reserva_ativa === true;
    const quantidadeDesejada = Number(body?.meta_quantidade_desejada || 0);
    const reservasRecebidas = Array.isArray(body?.reserva_destinatarios)
      ? (body.reserva_destinatarios as DestinatarioEntrada[])
      : [];
    const reservaDestinatarios = reservaAtiva ? reservasRecebidas : [];
    const todosDestinatarios = [...destinatarios, ...reservaDestinatarios];
    const chaveTelefone = (item: DestinatarioEntrada) => limparNumero(item.numero);
    const listaTelefones = todosDestinatarios.map(chaveTelefone);
    const variaveisConfig = Array.isArray(body?.variaveis_config)
      ? body.variaveis_config
          .map((item: unknown) => normalizarChaveVariavelFluxo(item))
          .filter(Boolean)
          .slice(0, 3)
      : [];
    const responsabilidadeListaFriaConfirmada =
      body?.confirmacao_responsabilidade_lista_fria === true;
    const confirmacaoSemOptOutCiencia = body?.confirmacao_sem_opt_out_ciencia === true;
    const confirmacaoSemOptOutAutorizacao = body?.confirmacao_sem_opt_out_autorizacao === true;

    if (!usuario?.empresa_id) {
      return NextResponse.json(
        { ok: false, error: "Usuario sem empresa vinculada." },
        { status: 400 }
      );
    }

    const empresaId = usuario.empresa_id;

    if (!integracaoWhatsappId) {
      return NextResponse.json(
        { ok: false, error: "Integracao WhatsApp e obrigatoria." },
        { status: 400 }
      );
    }

    const podeUsarIntegracao = await usuarioPodeAcessarIntegracaoWhatsapp({
      usuario,
      empresaId,
      integracaoId: integracaoWhatsappId,
    });

    if (!podeUsarIntegracao) {
      return NextResponse.json(
        {
          ok: false,
          error: "Voce nao tem acesso a esta integracao WhatsApp.",
        },
        { status: 403 }
      );
    }

    if (!templateId) {
      return NextResponse.json(
        { ok: false, error: "Template e obrigatorio." },
        { status: 400 }
      );
    }

    if (destinatarios.length === 0) {
      return NextResponse.json(
        { ok: false, error: "Informe pelo menos um destinatario." },
        { status: 400 }
      );
    }
    if (
      (reservaAtiva && (
        !Number.isSafeInteger(quantidadeDesejada) ||
        quantidadeDesejada < destinatarios.length ||
        reservaDestinatarios.length > Math.floor(quantidadeDesejada * 0.5)
      )) ||
      (!reservaAtiva && reservasRecebidas.length > 0) ||
      listaTelefones.some((telefone) => telefone.length < 10) ||
      new Set(listaTelefones).size !== listaTelefones.length
    ) {
      return NextResponse.json(
        { ok: false, error: "Seleção de principais ou reservas inválida. Confira as quantidades e telefones únicos." },
        { status: 422 }
      );
    }

    if (
      usuario.assinatura?.status === "bloqueada" ||
      !podeRealizarDisparos(usuario)
    ) {
      return NextResponse.json(
        {
          ok: false,
          error: "Voce nao tem permissao para realizar disparos.",
        },
        { status: 403 }
      );
    }

    const campanhaAtivaIntegracao = await buscarCampanhaAtivaDaIntegracao({
      empresaId,
      integracaoWhatsappId,
    });

    if (campanhaAtivaIntegracao) {
      return respostaCampanhaAtivaPorIntegracao(campanhaAtivaIntegracao);
    }

    const { data: integracao, error: integracaoError } = await supabaseAdmin
      .from("integracoes_whatsapp")
      .select(
        `
          id,
          empresa_id,
          status,
          phone_number_status,
          onboarding_erro,
          phone_number_id,
          waba_id,
          token_ref,
          numero,
          nome_conexao,
          meta_messaging_limit,
          meta_messaging_limit_tier,
          meta_account_mode,
          config_json,
          payment_method_added,
          phone_registered,
          app_assigned,
          webhook_verificado,
          onboarding_etapa,
          onboarding_status,
          setup_completed_at,
          modo_integracao,
          coex_status,
          is_on_biz_app,
          platform_type
        `
      )
      .eq("id", integracaoWhatsappId)
      .single();

    if (integracaoError || !integracao) {
      return NextResponse.json(
        {
          ok: false,
          error: "Integracao WhatsApp nao encontrada.",
        },
        { status: 404 }
      );
    }

    if (integracao.empresa_id !== usuario.empresa_id) {
      return NextResponse.json(
        {
          ok: false,
          error: "Voce nao pode usar esta integracao.",
        },
        { status: 403 }
      );
    }

    const statusIntegracao = String(integracao.status || "").toLowerCase();
    const statusNumeroMeta = String(
      integracao.phone_number_status || ""
    ).toLowerCase();

    if (
      ["bloqueado", "banido", "blocked", "banned"].includes(statusIntegracao) ||
      ["banned", "blocked"].includes(statusNumeroMeta)
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "A conta WhatsApp Business vinculada a esta integracao esta bloqueada ou desativada pela Meta.",
          detalhe:
            integracao.onboarding_erro ||
            "Acesse o Gerenciador do WhatsApp na Meta e solicite uma analise se acreditar que foi um engano.",
          motivo: "whatsapp_meta_bloqueado",
        },
        { status: 423 }
      );
    }

    if (
      ["desconectado", "desconectada", "disconnected"].includes(
        statusIntegracao
      ) ||
      statusNumeroMeta === "disconnected"
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Esta integracao WhatsApp esta desconectada. Reconecte o numero antes de realizar disparos.",
          detalhe:
            "O numero selecionado nao esta conectado a plataforma do WhatsApp na Meta.",
          motivo: "whatsapp_meta_desconectado",
          bloquear_disparos: true,
        },
        { status: 409 }
      );
    }

    if (!isAmbienteConfigurado(integracao)) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Ambiente do WhatsApp ainda nao esta configurado. Conclua a configuracao antes de realizar disparos.",
          motivo: "whatsapp_ambiente_incompleto",
        },
        { status: 400 }
      );
    }

    const { data: template, error: templateError } = await supabaseAdmin
      .from("whatsapp_templates")
      .select(
        `
          id,
          empresa_id,
          integracao_whatsapp_id,
          waba_id,
          nome,
          idioma,
          categoria,
          status,
          opt_out_habilitado,
          payload
        `
      )
      .eq("id", templateId)
      .single();

    if (templateError || !template) {
      return NextResponse.json(
        {
          ok: false,
          error: "Template nao encontrado.",
        },
        { status: 404 }
      );
    }

    if (template.empresa_id !== usuario.empresa_id) {
      return NextResponse.json(
        {
          ok: false,
          error: "Voce nao pode usar este template.",
        },
        { status: 403 }
      );
    }

    if (template.integracao_whatsapp_id !== integracaoWhatsappId) {
      return NextResponse.json(
        {
          ok: false,
          error: "O template nao pertence a integracao selecionada.",
        },
        { status: 400 }
      );
    }

    const wabaAtual = String(integracao.waba_id || "").trim();
    const wabaTemplate = String(template.waba_id || "").trim();

    if (!wabaAtual || !wabaTemplate || wabaAtual !== wabaTemplate) {
      return NextResponse.json(
        {
          ok: false,
          code: "TEMPLATE_WABA_DESATUALIZADO",
          error:
            "Este template pertence a uma configuracao anterior do WhatsApp. Sincronize ou recrie o template na integracao atual.",
        },
        { status: 409 }
      );
    }

    if (String(template.status || "").toUpperCase() !== "APPROVED") {
      return NextResponse.json(
        {
          ok: false,
          error: "Somente templates aprovados podem ser disparados.",
        },
        { status: 400 }
      );
    }

    const consentimentoSemOptOut = validarConsentimentoSemOptOut({
      categoria: template.categoria,
      optOutHabilitado: template.opt_out_habilitado,
      cienciaRiscos: confirmacaoSemOptOutCiencia,
      autorizacaoContatos: confirmacaoSemOptOutAutorizacao,
    });
    if (!consentimentoSemOptOut.ok) {
      return NextResponse.json({ ok: false, code: "CONFIRMACAO_SEM_OPT_OUT_OBRIGATORIA", error: consentimentoSemOptOut.error }, { status: 422 });
    }
    const consentimentoSemOptOutRegistro = consentimentoSemOptOut.necessario
      ? { ciencia_riscos: true, autorizacao_contatos: true, confirmado_em: new Date().toISOString(), usuario_id: usuario.id, template_id: template.id, versao: 1 }
      : null;

    const configJson = (integracao.config_json || null) as ConfigJsonWhatsapp | null;
    const credenciais = obterCredenciaisBasicas({
      phoneNumberId: integracao.phone_number_id,
      configJson,
      tokenRef: integracao.token_ref,
    });

    if (!credenciais.token || !credenciais.phoneNumberId) {
      console.error("[DISPAROS WHATSAPP] Integracao sem token ou phone_number_id", {
        integracao_id: integracao.id,
        empresa_id: integracao.empresa_id,
        tem_token: Boolean(credenciais.token),
        tem_phone_number_id: Boolean(credenciais.phoneNumberId),
        token_ref: integracao.token_ref,
      });

      return NextResponse.json(
        {
          ok: false,
          error:
            "Integracao do WhatsApp incompleta. Reconecte a conta Meta ou atualize a integracao.",
        },
        { status: 400 }
      );
    }

    if (integracao.payment_method_added === false) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Nao foi possivel criar a campanha porque a conta WhatsApp Business ainda nao possui cartao cadastrado na Meta.",
          detalhe:
            "Cadastre um metodo de pagamento na conta WhatsApp Business dentro do Gerenciador da Meta e tente novamente.",
          motivo: "payment_method_missing",
        },
        { status: 402 }
      );
    }

    const metadataContingencia = {
      contingencia_reserva_ativa: reservaAtiva && reservaDestinatarios.length > 0,
      contingencia_modelo: reservaAtiva && reservaDestinatarios.length > 0
        ? "fila_unica"
        : "sem_reserva",
      contingencia_meta_quantidade_desejada: quantidadeDesejada || destinatarios.length,
      contingencia_meta_contatos_principais: destinatarios.length,
      contingencia_reserva_total: reservaDestinatarios.length,
      contingencia_reserva_cursor: 0,
      contingencia_expira_em: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
    };
    const campanhaCriadaEm = new Date();
    const nomeCampanha = montarNomeCampanhaDisparo({
      nomeInformado: nomeCampanhaInformado,
      total: destinatarios.length,
      data: campanhaCriadaEm,
    });

    const { data: campanha, error: campanhaError } = await supabaseAdmin
      .from("whatsapp_disparo_campanhas")
      .insert({
        empresa_id: empresaId,
        nome: nomeCampanha,
        integracao_whatsapp_id: integracaoWhatsappId,
        template_id: template.id,
        usuario_id: usuario.id,
        origem: "manual",
        status: "pendente",
        template_nome: template.nome,
        template_idioma: template.idioma || null,
        template_categoria: template.categoria || null,
        total_itens: destinatarios.length,
        total_pendentes: destinatarios.length,
        total_processando: 0,
        total_enviados: 0,
        total_falhas: 0,
        total_cancelados: 0,
        processamento_modo: "qstash",
        qstash_flow_control_key: obterFlowControlKeyDisparo(integracaoWhatsappId),
        qstash_publicados: 0,
        metadata_json: {
          ...metadataContingencia,
          preparacao_status: "aguardando",
          variaveis_config: variaveisConfig,
          responsabilidade_lista_fria_confirmada:
            responsabilidadeListaFriaConfirmada,
          consentimento_template_sem_opt_out: consentimentoSemOptOutRegistro,
          nome_campanha_informado: nomeCampanhaInformado || null,
        },
      })
      .select("id, nome, status, created_at")
      .single();

    if (campanhaError || !campanha) {
      const campanhaAtivaPorIntegracao =
        erroCampanhaAtivaPorIntegracao(campanhaError);

      if (campanhaAtivaPorIntegracao) {
        const campanhaAtiva = await buscarCampanhaAtivaDaIntegracao({
          empresaId,
          integracaoWhatsappId,
        }).catch(() => null);

        return respostaCampanhaAtivaPorIntegracao(campanhaAtiva);
      }

      return NextResponse.json(
        {
          ok: false,
          error: `Erro ao criar campanha de disparo: ${campanhaError?.message}`,
        },
        { status: 500 }
      );
    }

    after(async () => {
      const inicioPreparacao = Date.now();
      let reservaIds: string[] = [];

      console.info("[DISPAROS WHATSAPP PREPARACAO] Iniciando", {
        campanha_id: campanha.id,
        empresa_id: empresaId,
        integracao_id: integracaoWhatsappId,
        total: destinatarios.length,
      });

      try {
        const { data: campanhaAtual } = await supabaseAdmin
          .from("whatsapp_disparo_campanhas")
          .select("status")
          .eq("id", campanha.id)
          .maybeSingle();

        if (
          !campanhaAtual ||
          !["pendente", "enviando"].includes(String(campanhaAtual.status || ""))
        ) {
          console.info(
            "[DISPAROS WHATSAPP PREPARACAO] Ignorada porque a campanha nao esta mais ativa",
            {
              campanha_id: campanha.id,
              status: campanhaAtual?.status || null,
            }
          );
          return;
        }

        await supabaseAdmin
          .from("whatsapp_disparo_campanhas")
          .update({
            metadata_json: {
              ...metadataContingencia,
              preparacao_status: "processando",
              variaveis_config: variaveisConfig,
              responsabilidade_lista_fria_confirmada:
                responsabilidadeListaFriaConfirmada,
              consentimento_template_sem_opt_out: consentimentoSemOptOutRegistro,
              nome_campanha_informado: nomeCampanhaInformado || null,
            },
            updated_at: new Date().toISOString(),
          })
          .eq("id", campanha.id);

        const telefonesSuprimidos = await buscarTelefonesSuprimidos({
          empresaId,
          telefones: todosDestinatarios.map((destinatario) => destinatario.numero),
          categoria: template.categoria,
        });

        if (telefonesSuprimidos.size > 0) {
          throw new Error(
            `A selecao possui ${telefonesSuprimidos.size} contato(s) com opt-out para a categoria do template. Remova-os para continuar.`
          );
        }

        const templateEhMarketing =
          String(template.categoria || "").trim().toLowerCase() === "marketing";
        const telefonesEmCooldown = templateEhMarketing
          ? await buscarTelefonesEmCooldownDisparo({
              empresaId,
              telefones: todosDestinatarios.map(
                (destinatario) => destinatario.numero
              ),
              categoria: "marketing",
            })
          : new Set<string>();

        if (templateEhMarketing && telefonesEmCooldown.size > 0) {
          throw new Error(
            `A selecao possui ${telefonesEmCooldown.size} contato(s) em pausa temporaria para disparos de marketing porque a Meta recusou uma entrega recente por limite de qualidade/frequencia. Remova-os para continuar.`
          );
        }

        const classificacaoLista = await classificarDestinatariosPorOptIn({
          supabase: supabaseAdmin,
          empresaId,
          integracaoWhatsappId,
          phoneNumberId: integracao.phone_number_id,
          destinatarios: todosDestinatarios.map((destinatario) => ({
            contatoId: destinatario.contato_id,
            telefone: destinatario.numero,
          })),
        });
        const politicaLista = validarPoliticaListaDisparo({
          categoria: template.categoria,
          totalContatosFrios: classificacaoLista.totalFrios,
          responsabilidadeListaFriaConfirmada,
        });

         if (!politicaLista.ok) {
          throw new Error(politicaLista.error);
        }

        const telefonesQueConsomemLimite =
          await obterTelefonesQueConsomemLimiteMeta({
            empresaId,
            categoria: String(template.categoria || ""),
            telefones: destinatarios.map((item) => item.numero),
          });
        const telefonesQueConsomemLimiteSet = new Set(
          telefonesQueConsomemLimite
        );

        const reservaLimite = await reservarLimiteMeta({
          empresaId,
          integracao,
          telefones: telefonesQueConsomemLimite,
          origem: "disparo_template_fila",
          templateId: template.id,
          templateNome: template.nome,
          usuarioId: usuario.id,
          metadataJson: {
            total_destinatarios: destinatarios.length,
            total_consumem_limite_meta: telefonesQueConsomemLimite.length,
            rota: "/api/whatsapp/disparos",
            modelo_processamento: "fila_background",
          },
        });

        if (!reservaLimite.ok) {
          const respostaLimite = montarRespostaLimiteMetaExcedido({
            limite: reservaLimite.limite,
            usados: reservaLimite.usados,
            restantes: reservaLimite.restantes,
            telefonesBloqueados: reservaLimite.telefonesBloqueados,
          });

          throw new Error(
            [respostaLimite.error, respostaLimite.detalhe]
              .filter(Boolean)
              .join(" ")
          );
        }

        reservaIds = reservaLimite.reservaIds;

        await supabaseAdmin
          .from("whatsapp_disparo_campanhas")
          .update({
            limite_meta: reservaLimite.limite,
            limite_meta_usados: reservaLimite.usados,
            limite_meta_restantes: reservaLimite.restantes,
            limite_meta_reserva_ids: reservaLimite.reservaIds,
            metadata_json: {
              ...metadataContingencia,
              preparacao_status: "criando_itens",
              template_payload: (template.payload || null) as
                | TemplatePayloadDisparo
                | null,
              variaveis_config: variaveisConfig,
              total_consumem_limite_meta: telefonesQueConsomemLimite.length,
              total_contatos_frios: classificacaoLista.totalFrios,
              total_contatos_opt_in: classificacaoLista.totalOptIn,
              responsabilidade_lista_fria_confirmada:
                ["utility", "marketing"].includes(politicaLista.categoria) &&
                classificacaoLista.totalFrios > 0 &&
                responsabilidadeListaFriaConfirmada,
              consentimento_template_sem_opt_out: consentimentoSemOptOutRegistro,
              limite_meta_origem: reservaLimite.limiteInfo?.origem || null,
              limite_meta_tier: reservaLimite.limiteInfo?.tier || null,
              nome_campanha_informado: nomeCampanhaInformado || null,
            },
            updated_at: new Date().toISOString(),
          })
          .eq("id", campanha.id);

        const { data: campanhaAntesDosItens } = await supabaseAdmin
          .from("whatsapp_disparo_campanhas")
          .select("status")
          .eq("id", campanha.id)
          .maybeSingle();

        if (
          !campanhaAntesDosItens ||
          !["pendente", "enviando"].includes(
            String(campanhaAntesDosItens.status || "")
          )
        ) {
          await cancelarReservasLimiteMetaPorIds(
            reservaIds,
            "campanha cancelada durante preparacao"
          );
          return;
        }

        const itensCriados = await inserirItensCampanha({
          campanhaId: campanha.id,
          empresaId,
          integracaoWhatsappId,
          templateId: template.id,
          usuarioId: usuario.id,
          destinatarios: todosDestinatarios,
          telefonesQueConsomemLimite: telefonesQueConsomemLimiteSet,
          quantidadePrincipais: destinatarios.length,
        });

        const publicacaoQstash = await publicarItensDisparoQstash({
          campanhaId: campanha.id,
          integracaoWhatsappId,
          itens: itensCriados,
        });

        await supabaseAdmin
          .from("whatsapp_disparo_campanhas")
          .update({
            processamento_modo: publicacaoQstash.ok
              ? "qstash"
              : "cron_fallback",
            qstash_publicados: publicacaoQstash.publicados || 0,
            qstash_flow_control_key:
              publicacaoQstash.flowControlKey ||
              obterFlowControlKeyDisparo(integracaoWhatsappId),
            qstash_erro: publicacaoQstash.erro || null,
            metadata_json: {
              ...metadataContingencia,
              preparacao_status: "concluida",
              template_payload: (template.payload || null) as
                | TemplatePayloadDisparo
                | null,
              variaveis_config: variaveisConfig,
              total_consumem_limite_meta: telefonesQueConsomemLimite.length,
              total_contatos_frios: classificacaoLista.totalFrios,
              total_contatos_opt_in: classificacaoLista.totalOptIn,
              responsabilidade_lista_fria_confirmada:
                ["utility", "marketing"].includes(politicaLista.categoria) &&
                classificacaoLista.totalFrios > 0 &&
                responsabilidadeListaFriaConfirmada,
              consentimento_template_sem_opt_out: consentimentoSemOptOutRegistro,
              limite_meta_origem: reservaLimite.limiteInfo?.origem || null,
              limite_meta_tier: reservaLimite.limiteInfo?.tier || null,
              nome_campanha_informado: nomeCampanhaInformado || null,
              preparacao_concluida_em: new Date().toISOString(),
            },
            updated_at: new Date().toISOString(),
          })
          .eq("id", campanha.id);

        await registrarLogAuditoriaSeguro({
          empresa_id: empresaId,
          categoria: "disparos",
          entidade: "disparo",
          entidade_id: campanha.id,
          acao: "disparo_em_massa_enfileirado",
          descricao: `${destinatarios.length} disparos enfileirados`,
          usuario_id: usuario.id,
          usuario_nome: usuario.nome,
          usuario_email: usuario.email,
          depois: {
            campanha_id: campanha.id,
            total: destinatarios.length,
            template_id: template.id,
            template_nome: template.nome,
            integracao_whatsapp_id: integracaoWhatsappId,
            modelo_processamento: "fila_background",
            total_contatos_frios: classificacaoLista.totalFrios,
            total_contatos_opt_in: classificacaoLista.totalOptIn,
            responsabilidade_lista_fria_confirmada:
              ["utility", "marketing"].includes(politicaLista.categoria) &&
              classificacaoLista.totalFrios > 0 &&
              responsabilidadeListaFriaConfirmada,
            consentimento_template_sem_opt_out: consentimentoSemOptOutRegistro,
          },
          ip: auditMeta.ip,
          user_agent: auditMeta.user_agent,
        });

        console.info("[DISPAROS WHATSAPP PREPARACAO] Concluida", {
          campanha_id: campanha.id,
          total: destinatarios.length,
          reservas_na_fila: reservaDestinatarios.length,
          itens_criados: itensCriados.length,
          qstash_publicados: publicacaoQstash.publicados || 0,
          duracao_ms: Date.now() - inicioPreparacao,
        });
      } catch (errorPreparacao) {
        const mensagem =
          errorPreparacao instanceof Error
            ? errorPreparacao.message
            : "Erro ao preparar campanha de disparo.";

        if (reservaIds.length > 0) {
          await cancelarReservasLimiteMetaPorIds(
            reservaIds,
            "erro na preparacao em segundo plano"
          ).catch(() => undefined);
        }

        await supabaseAdmin
          .from("whatsapp_disparo_campanhas")
          .update({
            status: "erro",
            total_pendentes: 0,
            erro: mensagem,
            metadata_json: {
              ...metadataContingencia,
              preparacao_status: "erro",
              preparacao_erro: mensagem,
              variaveis_config: variaveisConfig,
              responsabilidade_lista_fria_confirmada:
                responsabilidadeListaFriaConfirmada,
              consentimento_template_sem_opt_out: consentimentoSemOptOutRegistro,
              nome_campanha_informado: nomeCampanhaInformado || null,
              preparacao_falhou_em: new Date().toISOString(),
            },
            updated_at: new Date().toISOString(),
            finished_at: new Date().toISOString(),
          })
          .eq("id", campanha.id);

        console.error("[DISPAROS WHATSAPP PREPARACAO] Falhou", {
          campanha_id: campanha.id,
          empresa_id: empresaId,
          integracao_id: integracaoWhatsappId,
          total: destinatarios.length,
          duracao_ms: Date.now() - inicioPreparacao,
          erro: mensagem,
        });
      }
    });

    return NextResponse.json(
      {
        ok: true,
        queued: true,
        preparing: true,
        campanha_id: campanha.id,
        campanha_nome: campanha.nome,
        status: campanha.status,
        total: destinatarios.length,
        total_pendentes: destinatarios.length,
        processamento_modo: "background",
        qstash_publicados: 0,
        qstash_flow_control_key:
          obterFlowControlKeyDisparo(integracaoWhatsappId),
        qstash_erro: null,
        message:
          "Campanha criada. A fila esta sendo preparada em segundo plano.",
        resultados: [],
      },
      { status: 202 }
    );
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Erro interno.",
      },
      { status: 500 }
    );
  }
}