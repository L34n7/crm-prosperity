import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  EMPRESA_PILOTO_INSTAGRAM_ID, enviarMensagemInstagram,
  buscarIntegracaoInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION,
} from "@/lib/instagram/config";
import { escopoInstagramDoFluxo, motivoNoInstagramIncompativel } from "@/lib/instagram/compatibilidade-fluxo";
import { fluxoEstaDentroHorarioAtendimento } from "@/lib/automacoes/normalizar-configuracao-fluxo";

type NoFluxo = {
  id: string; tipo_no: string; titulo: string | null;
  configuracao_json: Record<string, unknown> | null;
  delay_segundos: number | null;
};
type Aresta = { no_origem_id: string; no_destino_id: string; condicao_json: Record<string, unknown> | null };
type Fluxo = { id: string; nome: string; fluxo_padrao: boolean; canal: string; configuracao_json: Record<string, unknown> | null };
type Gatilho = { fluxo_id: string; valor: string; condicao: string; tipo_gatilho: string };

function normalizar(v: string) {
  return v.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("pt-BR").trim();
}
function aciona(g: Gatilho, mensagem: string) {
  if (g.tipo_gatilho !== "palavra_chave") return false;
  const valor = normalizar(g.valor);
  const recebido = normalizar(mensagem);
  if (!valor || !recebido) return false;
  if (g.condicao === "exata") return recebido === valor;
  if (g.condicao === "inicia_com") return recebido.startsWith(valor);
  // Regex depende de regras específicas no WhatsApp. Não avaliar expressões
  // definidas por usuários dentro de um webhook do Instagram.
  if (g.condicao === "regex") return false;
  return recebido.includes(valor);
}
function urlMidia(v: unknown) {
  const url = String(v || "").trim();
  try { const parse = new URL(url); return parse.protocol === "https:" ? url : ""; }
  catch { return ""; }
}

async function enviarAnexo(input: {
  integracaoId: string; destinatario: string; tipo: "image"|"video"|"audio"; url: string;
}) {
  const integracao = await buscarIntegracaoInstagram(input.integracaoId);
  if (!integracao) throw new Error("A conta Instagram foi desconectada.");
  const token = await tokenInstagramAtivo(integracao);
  const response = await fetch(
    `${INSTAGRAM_GRAPH_URL}/${INSTAGRAM_GRAPH_VERSION}/${encodeURIComponent(integracao.instagram_user_id)}/messages`,
    { method: "POST", headers: {
      Authorization: `Bearer ${token}`, "Content-Type": "application/json",
    }, body: JSON.stringify({
      recipient: { id: input.destinatario },
      message: { attachment: { type: input.tipo, payload: { url: input.url, is_reusable: true } } },
    }), cache: "no-store" }
  );
  const json = await response.json().catch(() => ({})) as {
    message_id?: string; error?: { message?: string };
  };
  if (!response.ok || !json.message_id) {
    throw new Error(json.error?.message || "Falha no anexo do Instagram.");
  }
  return json.message_id;
}

export async function executarFluxoCompartilhadoInstagram(input: {
  integracaoId: string; senderId: string; mid: string; mensagem: string;
}) {
  if (!input.mensagem.trim() || !input.mid) return false;
  const db = getSupabaseAdmin();
  const [{ data: vinculo }, { data: fluxos, error: erroFluxos }] = await Promise.all([
    db.from("instagram_contatos").select("contato_id")
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("integracao_instagram_id", input.integracaoId)
      .eq("instagram_sender_id", input.senderId).maybeSingle(),
    db.from("automacao_fluxos").select("id,nome,fluxo_padrao,canal,configuracao_json")
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("status", "ativo")
      .in("canal", ["whatsapp","instagram"])
      .order("created_at", { ascending: true }).limit(250),
  ]);
  if (erroFluxos) throw erroFluxos;
  if (!vinculo?.contato_id) return false;
  const { data: contato } = await db.from("contatos").select("nome,automacoes_desabilitadas")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("id", vinculo.contato_id).maybeSingle();
  if (!contato || contato.automacoes_desabilitadas) return false;
  const { data: conversa } = await db.from("conversas")
    .select("id,status,responsavel_id").eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("integracao_instagram_id", input.integracaoId)
    .eq("contato_id", vinculo.contato_id)
    .in("status", ["fila","em_atendimento"])
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!conversa || (conversa.status === "em_atendimento" && conversa.responsavel_id)) return false;

  const elegiveis = ((fluxos || []) as Fluxo[]).filter((f) =>
    escopoInstagramDoFluxo(f.configuracao_json).includes(input.integracaoId) &&
    fluxoEstaDentroHorarioAtendimento(f.configuracao_json)
  );
  if (!elegiveis.length) return false;
  const ids = elegiveis.map((f) => f.id);
  const { data: gatilhos, error: gatilhoError } = await db.from("automacao_gatilhos")
    .select("fluxo_id,valor,condicao,tipo_gatilho")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("ativo", true)
    .in("fluxo_id", ids).limit(500);
  if (gatilhoError) throw gatilhoError;
  const gatilho = ((gatilhos || []) as Gatilho[]).find((g) => aciona(g, input.mensagem));
  const fluxo = gatilho
    ? elegiveis.find((f) => f.id === gatilho.fluxo_id)
    : elegiveis.find((f) => f.fluxo_padrao);
  if (!fluxo) return false;

  if (fluxo.configuracao_json?.executar_apenas_uma_vez_por_conversa === true) {
    const { count } = await db.from("instagram_fluxo_execucoes")
      .select("id", { count: "exact", head: true })
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("conversa_id", conversa.id).eq("fluxo_id", fluxo.id);
    if ((count || 0) > 0) return true;
  }

  // Reserva ANTES de enviar: o webhook pode chegar várias vezes com o mesmo mid.
  const { data: execucao, error: claimError } = await db.from("instagram_fluxo_execucoes")
    .insert({
      empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID,
      integracao_instagram_id: input.integracaoId,
      conversa_id: conversa.id,
      fluxo_id: fluxo.id,
      mensagem_externa_id: input.mid,
      status: "executando",
    }).select("id").single();
  if (claimError?.code === "23505") return true;
  if (claimError || !execucao) throw claimError || new Error("Falha ao iniciar fluxo Instagram.");

  let enviadas = 0;
  let interrompido = "";
  try {
    const [{ data: nos, error: noError }, { data: arestas, error: arestaError }] = await Promise.all([
      db.from("automacao_nos").select("id,tipo_no,titulo,configuracao_json,delay_segundos")
        .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID).eq("fluxo_id", fluxo.id)
        .eq("ativo", true).limit(80),
      db.from("automacao_conexoes").select("no_origem_id,no_destino_id,condicao_json")
        .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID).eq("fluxo_id", fluxo.id)
        .eq("ativo", true).limit(100),
    ]);
    if (noError || arestaError) throw noError || arestaError;
    const todosNos = (nos || []) as NoFluxo[];
    const arestasAtivas = (arestas || []) as Aresta[];
    const porId = new Map(todosNos.map((n) => [n.id,n]));
    const inicio = todosNos.find((n) => n.tipo_no === "inicio");
    if (!inicio) throw new Error("Fluxo sem bloco Início.");

    const { data: protocolo } = await db.from("conversa_protocolos").select("id")
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("conversa_id", conversa.id)
      .eq("ativo", true).order("created_at", { ascending: false }).limit(1).maybeSingle();
    const integracao = await buscarIntegracaoInstagram(input.integracaoId);
    if (!integracao) throw new Error("Instagram desconectado.");

    let atual: string | null = inicio.id;
    const visitados = new Set<string>();
    let mensagens = 0;
    for (let step=0; atual && step<40; step++) {
      if (visitados.has(atual)) { interrompido = "O Instagram não executa ciclos no fluxo."; break; }
      visitados.add(atual);
      const no = porId.get(atual);
      if (!no) { interrompido = "Conexão do fluxo apontou para um nó inválido."; break; }
      const config = no.configuracao_json || {};
      const motivo = motivoNoInstagramIncompativel(no.tipo_no, config);
      if (motivo) { interrompido = `Bloco ${no.titulo || no.tipo_no}: ${motivo}`; break; }
      const delay = Number(no.delay_segundos || 0);
      if (delay > 3) { interrompido = "O Instagram suporta pausa de até 3 segundos por nó nesta fase."; break; }
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay * 1000));

      const texto = String(config.mensagem || "").trim()
        .replace(/\{\{nome_contato\}\}/gi, String(contato.nome || ""))
        .replace(/\{\{nome_empresa\}\}/gi, "CRM Prosperity");
      if (no.tipo_no !== "inicio") {
        const tipoMedia = no.tipo_no === "enviar_imagem" ? "image"
          : no.tipo_no === "enviar_video" ? "video"
          : no.tipo_no === "enviar_audio" ? "audio" : null;
        const url = tipoMedia ? urlMidia(config.midia_url) : "";
        if (tipoMedia && !url) { interrompido = "Bloco sem URL de mídia HTTPS."; break; }
        const partes: Array<{ conteudo: string; tipo: string; mid: string; url?: string }> = [];
        if (tipoMedia) {
          const mid = await enviarAnexo({ integracaoId: input.integracaoId, destinatario: input.senderId,
            tipo: tipoMedia, url });
          partes.push({ conteudo: url, tipo: tipoMedia === "image" ? "imagem" : tipoMedia === "video" ? "video" : "audio", mid, url });
        }
        if (texto) {
          const mid = await enviarMensagemInstagram({ integracao, destinatario: input.senderId, texto });
          partes.push({ conteudo: texto, tipo: "texto", mid });
        }
        for (const parte of partes) {
          const { error: salvarErro } = await db.from("mensagens").insert({
            empresa_id: EMPRESA_PILOTO_INSTAGRAM_ID,
            conversa_id: conversa.id,
            conversa_protocolo_id: protocolo?.id || null,
            remetente_tipo: "bot", conteudo: parte.conteudo,
            tipo_mensagem: parte.tipo, origem: "automatica", status_envio: "enviada",
            mensagem_externa_id: parte.mid,
            metadata_json: {
              ...(parte.url ? { url: parte.url } : {}),
              instagram: { integracao_id: input.integracaoId, fluxo_id: fluxo.id, no_id: no.id },
            },
          });
          if (salvarErro) throw salvarErro;
          enviadas++;
          mensagens++;
          if (mensagens >= 12) break;
        }
      }
      if (no.tipo_no === "encerrar" || mensagens >= 12) break;
      const saidas = arestasAtivas.filter((edge) => edge.no_origem_id === no.id);
      if (saidas.length !== 1 || !porId.has(saidas[0].no_destino_id)) {
        interrompido = saidas.length > 1
          ? "Ramificações por resposta não estão disponíveis no Instagram nesta fase."
          : "O bloco não tem uma conexão única com o próximo bloco.";
        break;
      }
      atual = saidas[0].no_destino_id;
    }
    await db.from("instagram_fluxo_execucoes").update({
      status: interrompido ? "parcial" : "concluida",
      quantidade_mensagens: enviadas,
      observacao: interrompido || null,
      updated_at: new Date().toISOString(),
    }).eq("id", execucao.id);
    if (enviadas) await db.from("conversas").update({ last_message_at: new Date().toISOString() })
      .eq("id", conversa.id).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID);
    if (interrompido) console.info("[INSTAGRAM FLUXO] Execução interrompida no bloco incompatível:", { fluxoId: fluxo.id, motivo: interrompido });
  } catch (error) {
    const motivo = error instanceof Error ? error.message.slice(0,500) : "Falha inesperada.";
    await db.from("instagram_fluxo_execucoes").update({
      status: "falha", observacao: motivo, quantidade_mensagens: enviadas,
      updated_at: new Date().toISOString(),
    }).eq("id", execucao.id);
    console.error("[INSTAGRAM FLUXO] Execução falhou:", { fluxoId: fluxo.id, motivo });
  }
  return true;
}
