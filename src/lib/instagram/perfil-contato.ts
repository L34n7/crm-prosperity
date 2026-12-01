import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  buscarIntegracaoInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION, EMPRESA_PILOTO_INSTAGRAM_ID,
} from "@/lib/instagram/config";

const INTERVALO_CONSULTA_MS = 24 * 60 * 60 * 1000;
const NOME_PROVISORIO = /^Instagram [0-9]{6}$/i;

type PerfilMetaInstagram = {
  username?: string;
  name?: string;
};

function limparUsername(valor: unknown) {
  const texto = typeof valor === "string" ? valor.trim().replace(/^@/, "") : "";
  return /^[a-z0-9._]{1,30}$/i.test(texto) ? texto : "";
}

// Usa apenas o IGSID entregue no webhook e o token da integração proprietária.
// O nome cadastrado manualmente no CRM não é sobrescrito por uma atualização externa.
export async function sincronizarPerfilContatoInstagram(
  integracaoId: string, senderId: string,
) {
  const db = getSupabaseAdmin();
  const {data: vinculo, error: erroVinculo} = await db.from("instagram_contatos")
    .select("id,contato_id,username,nome_perfil,perfil_consultado_em")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("integracao_instagram_id", integracaoId)
    .eq("instagram_sender_id", senderId).maybeSingle();
  if (erroVinculo) throw erroVinculo;
  if (!vinculo) return;
  const anterior = vinculo.perfil_consultado_em
    ? new Date(vinculo.perfil_consultado_em).getTime() : 0;
  if (anterior && Date.now() - anterior < INTERVALO_CONSULTA_MS) return;
  const integracao = await buscarIntegracaoInstagram(integracaoId, EMPRESA_PILOTO_INSTAGRAM_ID);
  if (!integracao || integracao.status !== "ativa") return;
  const token = await tokenInstagramAtivo(integracao);
  const endereco = new URL(
    INSTAGRAM_GRAPH_URL + "/" + INSTAGRAM_GRAPH_VERSION + "/" + encodeURIComponent(senderId)
  );
  endereco.searchParams.set("fields", "name,username");
  let nome = "";
  let username = "";
  try {
    const response = await fetch(endereco, {
      headers:{Authorization:"Bearer " + token},
      cache:"no-store", signal:AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      // Algumas contas não têm acesso ao nome público; reconsultar no dia
      // seguinte, sem criar falha no atendimento.
      console.warn("[INSTAGRAM PERFIL] Dados indisponíveis pela Meta", {
        integracaoId, status:response.status,
      });
      return;
    }
    const perfil = await response.json().catch(() => ({})) as PerfilMetaInstagram;
    username = limparUsername(perfil.username);
    nome = typeof perfil.name === "string" ? perfil.name.trim().slice(0,120) : "";
    if (!username && !nome) return;
    const {error: erroSalvar} = await db.from("instagram_contatos").update({
      username: username || vinculo.username || null,
      nome_perfil: nome || vinculo.nome_perfil || null,
    }).eq("id",vinculo.id).eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID);
    if (erroSalvar) throw erroSalvar;
    const {data:contato, error:erroContato} = await db.from("contatos")
      .select("id,nome").eq("id",vinculo.contato_id)
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID).maybeSingle();
    if (erroContato) throw erroContato;
    if (!contato) return;
    const atual = String(contato.nome || "").trim();
    if (!atual || NOME_PROVISORIO.test(atual) ||
        (vinculo.username && atual.toLowerCase() === "@" + vinculo.username.toLowerCase())) {
      const preferido = nome || (username ? "@" + username : atual);
      if (preferido && preferido !== atual) {
        const consulta = db.from("contatos").update({nome: preferido})
          .eq("id", contato.id).eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID);
        // Não sobrescrever edição manual concorrente.
        if (atual) consulta.eq("nome",atual);
        const {error:erroAtualizar} = await consulta;
        if (erroAtualizar) throw erroAtualizar;
      }
    }
  } finally {
    await db.from("instagram_contatos").update({
      perfil_consultado_em:new Date().toISOString(),
    }).eq("id",vinculo.id).eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID);
  }
}


// O cron já existente de saúde da integração revisa perfis pendentes,
// inclusive contatos anteriores à implantação da User Profile API.
export async function sincronizarPerfisPendentesInstagram(limite = 4) {
  const db = getSupabaseAdmin();
  const limiteIso = new Date(Date.now() - INTERVALO_CONSULTA_MS).toISOString();
  const {data, error} = await db.from("instagram_contatos")
    .select("integracao_instagram_id,instagram_sender_id")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .or("username.is.null,nome_perfil.is.null")
    .or("perfil_consultado_em.is.null,perfil_consultado_em.lt." + limiteIso)
    .order("perfil_consultado_em", {ascending:true,nullsFirst:true})
    .limit(Math.max(1,Math.min(limite,10)));
  if (error) throw error;
  let tentativas = 0;
  for (const item of data || []) {
    try {
      await sincronizarPerfilContatoInstagram(
        item.integracao_instagram_id,item.instagram_sender_id,
      );
    } catch (erro) {
      console.warn("[INSTAGRAM PERFIL] Revisão não concluiu", {
        integracaoId:item.integracao_instagram_id,
        erro: erro instanceof Error ? erro.name : "inesperado",
      });
    }
    tentativas++;
  }
  return tentativas;
}
