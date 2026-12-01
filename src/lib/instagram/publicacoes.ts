import "server-only";
import {
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION, tokenInstagramAtivo,
  type IntegracaoInstagram,
} from "@/lib/instagram/config";

export type PublicacaoInstagram = {
  id: string;
  integracao_id: string;
  tipo: "POST" | "REEL";
  legenda: string;
  imagem_url: string | null;
  link: string | null;
  publicado_em: string | null;
};

type MidiaGraph = {
  id?: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
};

function urlPublica(valor: unknown) {
  if (typeof valor !== "string") return null;
  try {
    const url = new URL(valor);
    return url.protocol === "https:" ? valor : null;
  } catch {
    return null;
  }
}

export async function listarPublicacoesInstagram(integracao: IntegracaoInstagram) {
  if (integracao.status !== "ativa") throw new Error("Conta Instagram não está conectada.");
  const token = await tokenInstagramAtivo(integracao);
  const campos = [
    "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp",
    "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp",
    "id,media_type,media_url,thumbnail_url,permalink,timestamp",
    "id,media_type,permalink,timestamp",
  ];
  let ultimaFalha = "Não foi possível consultar publicações desta conta na Meta.";
  for (const fields of campos) {
    let cursor: URL | null = new URL(
      INSTAGRAM_GRAPH_URL + "/" + INSTAGRAM_GRAPH_VERSION + "/" +
      encodeURIComponent(integracao.instagram_user_id) + "/media",
    );
    cursor.searchParams.set("fields", fields);
    cursor.searchParams.set("limit", "50");
    const visitadas = new Set<string>();
    const publicacoes: PublicacaoInstagram[] = [];
    let falhou = false;
    for (let pagina = 0; cursor && pagina < 3; pagina++) {
      if (cursor.protocol !== "https:" || cursor.hostname !== "graph.facebook.com" ||
        visitadas.has(cursor.href)) break;
      visitadas.add(cursor.href);
      const res = await fetch(cursor, {
        headers: { Authorization: "Bearer " + token },
        cache: "no-store", signal: AbortSignal.timeout(12000),
      });
      const json = await res.json().catch(() => ({})) as {
        data?: MidiaGraph[]; paging?: { next?: string };
        error?: { code?: number; message?: string };
      };
      if (!res.ok || !Array.isArray(json.data)) {
        ultimaFalha = String(json.error?.message || "A Meta não disponibilizou as publicações.").slice(0,240);
        if (pagina === 0 && [10,200].includes(Number(json.error?.code))) {
          throw new Error("A conta não autorizou a leitura de publicações. Revise as permissões da Meta.");
        }
        falhou = true;
        break;
      }
      for (const item of json.data) {
        if (!item.id || item.media_product_type === "STORY" ||
          item.media_product_type === "LIVE" || item.media_product_type === "AD") continue;
        const isReel = item.media_product_type === "REELS" ||
          (item.permalink || "").includes("/reel/");
        publicacoes.push({
          id: item.id, integracao_id: integracao.id, tipo: isReel ? "REEL" : "POST",
          legenda: String(item.caption || "").slice(0,250),
          imagem_url: urlPublica(item.thumbnail_url || item.media_url),
          link: urlPublica(item.permalink),
          publicado_em: item.timestamp || null,
        });
      }
      cursor = json.paging?.next ? new URL(json.paging.next) : null;
    }
    if (!falhou) return publicacoes;
  }
  throw new Error(ultimaFalha);
}
