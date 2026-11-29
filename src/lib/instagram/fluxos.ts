import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { EMPRESA_PILOTO_INSTAGRAM_ID } from "@/lib/instagram/config";

export type PassoInstagram = {
  id: string;
  tipo: "enviar_texto" | "encerrar";
  mensagem: string;
};
type NoFluxo = {
  id: string;
  tipo_no: string;
  titulo: string | null;
  configuracao_json: Record<string, unknown> | null;
  ativo: boolean;
};
type ConexaoFluxo = {
  no_origem_id: string;
  no_destino_id: string;
  ativo: boolean;
};

export async function carregarFluxoInstagram(fluxoId: string): Promise<{
  passos: PassoInstagram[];
  nome: string;
}> {
  const db = getSupabaseAdmin();
  const { data: fluxo, error: erroFluxo } = await db.from("automacao_fluxos")
    .select("id,nome,canal,status")
    .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("id", fluxoId).maybeSingle();
  if (erroFluxo) throw erroFluxo;
  if (!fluxo || fluxo.canal !== "instagram" || fluxo.status !== "ativo") {
    throw new Error("O fluxo selecionado precisa estar ativo e pertencer ao canal Instagram.");
  }
  const [nosResult, edgesResult] = await Promise.all([
    db.from("automacao_nos").select("id,tipo_no,titulo,configuracao_json,ativo")
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("fluxo_id", fluxoId).eq("ativo", true).limit(30),
    db.from("automacao_conexoes").select("no_origem_id,no_destino_id,ativo")
      .eq("empresa_id", EMPRESA_PILOTO_INSTAGRAM_ID)
      .eq("fluxo_id", fluxoId).eq("ativo", true).limit(40),
  ]);
  if (nosResult.error) throw nosResult.error;
  if (edgesResult.error) throw edgesResult.error;
  const nos = (nosResult.data || []) as NoFluxo[];
  const arestas = (edgesResult.data || []) as ConexaoFluxo[];
  if (nos.length < 3 || nos.length > 12) {
    throw new Error("Fluxos Instagram devem conter entre 3 e 12 blocos.");
  }
  const porId = new Map(nos.map((n) => [n.id, n]));
  const inicios = nos.filter((n) => n.tipo_no === "inicio");
  if (inicios.length !== 1) throw new Error("O fluxo Instagram deve ter exatamente um bloco Início.");
  const saidas = new Map<string, string[]>();
  for (const edge of arestas) {
    if (!porId.has(edge.no_origem_id) || !porId.has(edge.no_destino_id)) {
      throw new Error("O fluxo possui uma conexão inválida.");
    }
    const destinos = saidas.get(edge.no_origem_id) || [];
    destinos.push(edge.no_destino_id);
    saidas.set(edge.no_origem_id, destinos);
  }
  const visitados = new Set<string>();
  const passos: PassoInstagram[] = [];
  let atual = inicios[0].id;
  for (let i = 0; i < 12; i++) {
    if (visitados.has(atual)) throw new Error("Fluxos Instagram não podem ter ciclos nesta fase.");
    visitados.add(atual);
    const no = porId.get(atual)!;
    if (!["inicio", "enviar_texto", "encerrar"].includes(no.tipo_no)) {
      throw new Error(`O bloco "${no.titulo || no.tipo_no}" ainda não funciona no Instagram. Use Início, Texto e Encerrar.`);
    }
    const destinos = saidas.get(atual) || [];
    if (no.tipo_no === "encerrar") {
      if (destinos.length) throw new Error("O bloco Encerrar não pode ter saídas.");
      if (visitados.size !== nos.length) throw new Error("Há blocos fora do caminho do fluxo Instagram.");
      const final = String(no.configuracao_json?.mensagem || "").trim();
      if (final) {
        if (final.length > 1000) throw new Error("Mensagens do Instagram devem ter até 1.000 caracteres.");
        passos.push({ id: no.id, tipo: "encerrar", mensagem: final });
      } else {
        passos.push({ id: no.id, tipo: "encerrar", mensagem: "" });
      }
      if (passos.filter((p) => p.mensagem).length > 5) {
        throw new Error("Use no máximo 5 mensagens por execução no Instagram.");
      }
      return { passos, nome: fluxo.nome };
    }
    if (destinos.length !== 1) {
      throw new Error("Cada bloco do Instagram deve se conectar a um único bloco seguinte.");
    }
    if (no.tipo_no === "enviar_texto") {
      const mensagem = String(no.configuracao_json?.mensagem || "").trim();
      if (!mensagem || mensagem.length > 1000) {
        throw new Error("Preencha a mensagem de cada bloco Texto (máximo de 1.000 caracteres).");
      }
      passos.push({ id: no.id, tipo: "enviar_texto", mensagem });
    }
    atual = destinos[0];
  }
  throw new Error("O fluxo Instagram precisa terminar com o bloco Encerrar.");
}
