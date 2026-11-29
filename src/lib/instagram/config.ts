import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const EMPRESA_PILOTO_INSTAGRAM_ID = "4fc69d8c-52e3-4756-aaa1-d86db217c376";
export const INSTAGRAM_GRAPH_VERSION = "v27.0";
export const INSTAGRAM_GRAPH_URL = "https://graph.facebook.com";
export const INSTAGRAM_OAUTH_COOKIE = "crm_instagram_oauth_state";

export function podeAcessarInstagram(empresaId: string | null | undefined) {
  return empresaId === EMPRESA_PILOTO_INSTAGRAM_ID;
}

export function instagramOAuthConfig() {
  // Unified Login usa o App ID e Secret do mesmo aplicativo Meta do WhatsApp.
  // As variáveis INSTAGRAM_APP_* podem substituir esses valores sem mudar o WhatsApp.
  const id = (process.env.INSTAGRAM_APP_ID || process.env.META_APP_ID)?.trim();
  const secret = (process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET)?.trim();
  const redirect = process.env.INSTAGRAM_REDIRECT_URI?.trim();
  const configId = process.env.INSTAGRAM_CONFIG_ID?.trim();
  if (!id || !secret || !redirect?.startsWith("https://") || !/^\d+$/.test(configId || "")) {
    throw new Error("Configure Meta App ID/Secret, INSTAGRAM_REDIRECT_URI e INSTAGRAM_CONFIG_ID.");
  }
  return { id, secret, redirect, configId: configId! };
}

function encryptionKey() {
  const value = process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY?.trim() || "";
  const decoded = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
  if (decoded.length !== 32) throw new Error("INSTAGRAM_TOKEN_ENCRYPTION_KEY deve conter 32 bytes em base64 ou hex.");
  return decoded;
}

export function criptografarTokenInstagram(token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const dados = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), dados.toString("base64url")].join(".");
}

export function descriptografarTokenInstagram(value: string) {
  const [version, iv, tag, cipherText] = value.split(".");
  if (version !== "v1" || !iv || !tag || !cipherText) throw new Error("Formato de token Instagram inválido.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(cipherText, "base64url")), decipher.final()]).toString("utf8");
}

export type IntegracaoInstagram = {
  id: string;
  empresa_id: string;
  instagram_user_id: string;
  username: string;
  status: string;
  access_token_encrypted: string;
  token_expires_at: string | null;
};

export async function buscarIntegracaoInstagram(id: string, empresaId = EMPRESA_PILOTO_INSTAGRAM_ID) {
  const { data, error } = await getSupabaseAdmin().from("integracoes_instagram")
    .select("id,empresa_id,instagram_user_id,username,status,access_token_encrypted,token_expires_at")
    .eq("id", id).eq("empresa_id", empresaId).maybeSingle<IntegracaoInstagram>();
  if (error) throw new Error("Falha ao consultar integração Instagram.");
  return data;
}

export async function tokenInstagramAtivo(integracao: IntegracaoInstagram) {
  const tokenAtual = descriptografarTokenInstagram(integracao.access_token_encrypted);
  // Unified Login concede SUAT (System User Access Token), não um Instagram User Token.
  // Não chamar ig_refresh_token, que pertence exclusivamente ao Instagram Login.
  if (!integracao.token_expires_at) return tokenAtual;
  if (Date.now() >= new Date(integracao.token_expires_at).getTime()) {
    throw new Error("Token Instagram expirado ou revogado. Reconecte sua conta.");
  }
  return tokenAtual;
}

export async function enviarMensagemInstagram(params: {
  integracao: IntegracaoInstagram;
  destinatario: string;
  texto: string;
}) {
  if (params.integracao.status !== "ativa") throw new Error("Instagram desconectado.");
  const token = await tokenInstagramAtivo(params.integracao);
  const response = await fetch(
    `${INSTAGRAM_GRAPH_URL}/${INSTAGRAM_GRAPH_VERSION}/${encodeURIComponent(params.integracao.instagram_user_id)}/messages`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: { id: params.destinatario }, message: { text: params.texto } }),
      cache: "no-store",
    }
  );
  const raw = (await response.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string } };
  if (!response.ok || !raw.message_id) throw new Error(raw.error?.message || "Meta não confirmou o envio ao Instagram.");
  return raw.message_id;
}
