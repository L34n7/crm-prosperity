import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { cancelarFollowupsPendentesAgenteIa } from "./followup-inatividade";
import { normalizarEncerramentoInatividadeAgente } from "./encerramento-inatividade-config";

const supabase = getSupabaseAdmin();

function timestamp(valor: unknown) {
  const ms = new Date(String(valor || "")).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function chaveEstado(agenteId: string, conversaId: string) {
  return agenteId + ":" + conversaId;
}

export async function encerrarConversasInativasAgenteIa(limite = 200) {
  const { data: conversas, error: conversasError } = await supabase
    .from("conversas")
    .select("id,empresa_id,status,bot_ativo,aguardando_atendente,responsavel_id,agente_ia_id,agente_ia_protocolo_id,updated_at")
    .eq("status", "bot")
    .eq("bot_ativo", true)
    .eq("aguardando_atendente", false)
    .is("responsavel_id", null)
    .not("agente_ia_id", "is", null)
    .order("updated_at", { ascending: true })
    .limit(Math.min(Math.max(limite, 1), 500));

  if (conversasError) throw new Error(conversasError.message);
  if (!conversas?.length) return { avaliadas: 0, encerradas: 0 };

  const agenteIds = [...new Set(conversas.map((item) => String(item.agente_ia_id || "")).filter(Boolean))];
  const conversaIds = conversas.map((item) => String(item.id));

  const [{ data: agentes, error: agentesError }, { data: estados, error: estadosError }] =
    await Promise.all([
      supabase
        .from("agentes_ia")
        .select("id,empresa_id,status,metadata_json")
        .in("id", agenteIds),
      supabase
        .from("agente_ia_conversa_estados")
        .select("agente_id,conversa_id,ultima_interacao_at,updated_at")
        .in("agente_id", agenteIds)
        .in("conversa_id", conversaIds),
    ]);

  if (agentesError) throw new Error(agentesError.message);
  if (estadosError) throw new Error(estadosError.message);

  const agentesPorId = new Map((agentes || []).map((item) => [String(item.id), item]));
  const estadosPorChave = new Map(
    (estados || []).map((item) => [
      chaveEstado(String(item.agente_id), String(item.conversa_id)),
      item,
    ]),
  );

  let encerradas = 0;
  const agora = Date.now();

  for (const conversa of conversas) {
    const agenteId = String(conversa.agente_ia_id || "");
    const agente = agentesPorId.get(agenteId);
    if (!agente || agente.empresa_id !== conversa.empresa_id) continue;

    const metadata =
      agente.metadata_json && typeof agente.metadata_json === "object" && !Array.isArray(agente.metadata_json)
        ? (agente.metadata_json as Record<string, unknown>)
        : {};
    const config = normalizarEncerramentoInatividadeAgente(metadata.encerramento_inatividade);
    if (!config.ativo) continue;

    const estado = estadosPorChave.get(chaveEstado(agenteId, String(conversa.id)));
    const referencia = Math.max(
      timestamp(conversa.updated_at),
      timestamp(estado?.ultima_interacao_at),
      timestamp(estado?.updated_at),
    );
    if (!referencia || agora < referencia + config.minutos * 60_000) continue;

    const [{ data: atual, error: atualError }, { data: estadoAtual, error: estadoAtualError }] =
      await Promise.all([
        supabase
          .from("conversas")
          .select("id,empresa_id,status,bot_ativo,aguardando_atendente,responsavel_id,agente_ia_id,agente_ia_protocolo_id,updated_at")
          .eq("empresa_id", conversa.empresa_id)
          .eq("id", conversa.id)
          .maybeSingle(),
        supabase
          .from("agente_ia_conversa_estados")
          .select("ultima_interacao_at,updated_at")
          .eq("empresa_id", conversa.empresa_id)
          .eq("agente_id", agenteId)
          .eq("conversa_id", conversa.id)
          .maybeSingle(),
      ]);
    if (atualError) throw new Error(atualError.message);
    if (estadoAtualError) throw new Error(estadoAtualError.message);
    if (
      !atual ||
      atual.status !== "bot" ||
      atual.bot_ativo !== true ||
      atual.aguardando_atendente === true ||
      atual.responsavel_id ||
      String(atual.agente_ia_id || "") !== agenteId
    ) {
      continue;
    }

    const referenciaAtual = Math.max(
      timestamp(atual.updated_at),
      timestamp(estadoAtual?.ultima_interacao_at),
      timestamp(estadoAtual?.updated_at),
    );
    if (!referenciaAtual || Date.now() < referenciaAtual + config.minutos * 60_000) continue;

    const agoraIso = new Date().toISOString();
    const { data: encerrada, error: updateError } = await supabase
      .from("conversas")
      .update({
        status: "encerrado_aut",
        bot_ativo: false,
        aguardando_atendente: false,
        responsavel_id: null,
        agente_ia_id: null,
        agente_ia_protocolo_id: null,
        agente_ia_fallback_ativo: false,
        closed_at: agoraIso,
        updated_at: agoraIso,
      })
      .eq("empresa_id", atual.empresa_id)
      .eq("id", atual.id)
      .eq("status", "bot")
      .eq("bot_ativo", true)
      .eq("agente_ia_id", agenteId)
      .eq("updated_at", atual.updated_at)
      .select("id")
      .maybeSingle();
    if (updateError) throw new Error(updateError.message);
    if (!encerrada) continue;

    let protocoloQuery = supabase
      .from("conversa_protocolos")
      .update({ ativo: false, closed_at: agoraIso, updated_at: agoraIso })
      .eq("empresa_id", atual.empresa_id)
      .eq("conversa_id", atual.id)
      .eq("ativo", true);
    if (atual.agente_ia_protocolo_id) {
      protocoloQuery = protocoloQuery.eq("id", atual.agente_ia_protocolo_id);
    }
    const { error: protocoloError } = await protocoloQuery;
    if (protocoloError) {
      console.error("[AGENTE_IA_INATIVIDADE] Falha ao fechar protocolo:", protocoloError);
    }

    const [followupResultado, pendenciasResultado, mensagemResultado] = await Promise.all([
      cancelarFollowupsPendentesAgenteIa({
        empresaId: atual.empresa_id,
        conversaId: atual.id,
        motivo: "conversa_encerrada_por_inatividade_agente",
      }).catch((error) => {
        console.error("[AGENTE_IA_INATIVIDADE] Falha ao cancelar follow-ups:", error);
        return 0;
      }),
      supabase
        .from("agente_ia_pendencias")
        .update({
          status: "cancelado",
          erro: "conversa_encerrada_por_inatividade",
          updated_at: agoraIso,
        })
        .eq("empresa_id", atual.empresa_id)
        .eq("conversa_id", atual.id)
        .in("status", ["pendente", "processando"]),
      supabase.from("mensagens").insert({
        empresa_id: atual.empresa_id,
        conversa_id: atual.id,
        remetente_tipo: "sistema",
        conteudo: `Atendimento do Agente IA encerrado automaticamente após ${config.minutos} minuto(s) de inatividade.`,
        tipo_mensagem: "texto",
        origem: "automatica",
        status_envio: "lida",
        created_at: agoraIso,
        updated_at: agoraIso,
      }),
    ]);

    if (pendenciasResultado.error) {
      console.error("[AGENTE_IA_INATIVIDADE] Falha ao cancelar pendências:", pendenciasResultado.error);
    }
    if (mensagemResultado.error) {
      console.error("[AGENTE_IA_INATIVIDADE] Falha ao registrar encerramento:", mensagemResultado.error);
    }
    void followupResultado;
    encerradas += 1;
  }

  return { avaliadas: conversas.length, encerradas };
}
