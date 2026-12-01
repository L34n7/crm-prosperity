import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { isAdministrador } from "@/lib/auth/authorization";
import {
  criptografarTokenInstagram, INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION,
  INSTAGRAM_OAUTH_COOKIE, instagramOAuthConfig, podeAcessarInstagram
} from "@/lib/instagram/config";

type MetaToken = { access_token?: string; user_id?: number; expires_in?: number; error_message?: string };
type MetaProfile = { id?: string; username?: string; profile_picture_url?: string; error?: { message?: string } };

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
function redirectResult(request: NextRequest, status: string) {
  const emPopup = request.nextUrl.searchParams.get("state")?.startsWith("p_") === true;
  const response = NextResponse.redirect(new URL(`/instagram?${status}${emPopup ? "&popup=1" : ""}`, request.url));
  response.cookies.set(INSTAGRAM_OAUTH_COOKIE, "", { path: "/api/integracoes-instagram", maxAge: 0 });
  return response;
}

export async function GET(request: NextRequest) {
  const auth = await getUsuarioContexto();
  if (!auth.ok || !podeAcessarInstagram(auth.usuario.empresa_id) || !isAdministrador(auth.usuario)) {
    return redirectResult(request, "erro=permissao");
  }
  if (request.nextUrl.searchParams.get("error")) {
    return redirectResult(request, "erro=cancelada");
  }
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state") || "";
  const saved = request.cookies.get(INSTAGRAM_OAUTH_COOKIE)?.value || "";
  if (!code || !state || !safeEqual(saved, `${auth.usuario.id}:${state}`)) {
    return redirectResult(request, "erro=estado");
  }
  try {
    const config = instagramOAuthConfig();
    // Unified Login: trocar código no Facebook Graph; token é do usuário de sistema.
    const codeUrl = new URL(`${INSTAGRAM_GRAPH_URL}/${INSTAGRAM_GRAPH_VERSION}/oauth/access_token`);
    codeUrl.searchParams.set("client_id", config.id);
    codeUrl.searchParams.set("client_secret", config.secret);
    codeUrl.searchParams.set("redirect_uri", config.redirect);
    codeUrl.searchParams.set("code", code);
    const exchange = await fetch(codeUrl, { cache: "no-store" });
    const token = (await exchange.json().catch(() => ({}))) as MetaToken;
    if (!exchange.ok || !token.access_token) throw new Error("Meta não autorizou o código do Unified Login.");

    // /me identifica um system user; NÃO a conta Instagram. Consultar os ativos.
    const apiUrl = new URL(`${INSTAGRAM_GRAPH_URL}/${INSTAGRAM_GRAPH_VERSION}/me/assigned_instagram_accounts`);
    apiUrl.searchParams.set("fields", "id,username,profile_picture_url");
    apiUrl.searchParams.set("limit", "100");
    const accounts: Array<{id: string; username?: string; profile_picture_url?: string}> = [];
    let cursor: URL | null = apiUrl;
    const visited = new Set<string>();
    for (let page = 0; cursor && page < 10; page++) {
      if (cursor.protocol !== "https:" || cursor.hostname !== "graph.facebook.com" || visited.has(cursor.href)) {
        throw new Error("Paginação inválida de contas Instagram da Meta.");
      }
      visited.add(cursor.href);
      const listRes = await fetch(cursor, { headers: { Authorization: `Bearer ${token.access_token}` }, cache: "no-store" });
      const list = (await listRes.json().catch(() => ({}))) as {
        data?: Array<{id?: string;username?: string;profile_picture_url?: string}>;
        paging?: {next?: string}; error?: {message?: string}
      };
      if (!listRes.ok) throw new Error(list.error?.message || "Falha ao consultar as contas Instagram autorizadas.");
      accounts.push(...(list.data || []).filter((item): item is {id:string;username?:string;profile_picture_url?:string} => !!item.id));
      cursor = list.paging?.next ? new URL(list.paging.next) : null;
    }
    const unique = Array.from(new Map(accounts.map(item => [item.id, item])).values());
    const expectedId = process.env.INSTAGRAM_PILOT_ACCOUNT_ID?.trim();
    const selected = expectedId ? unique.find(item => item.id === expectedId) :
      unique.length === 1 ? unique[0] : undefined;
    if (!selected) {
      throw new Error(expectedId
        ? "O login não concedeu acesso ao Instagram piloto. Selecione esta conta entre os ativos."
        : "É necessário selecionar uma conta ou configurar INSTAGRAM_PILOT_ACCOUNT_ID.");
    }
    let profile: MetaProfile = selected;
    if (!profile.username) {
      const profileUrl = new URL(`${INSTAGRAM_GRAPH_URL}/${INSTAGRAM_GRAPH_VERSION}/${encodeURIComponent(selected.id)}`);
      profileUrl.searchParams.set("fields", "id,username,profile_picture_url");
      const profileRes = await fetch(profileUrl, {
        headers: { Authorization: `Bearer ${token.access_token}` }, cache: "no-store"
      });
      profile = (await profileRes.json().catch(() => ({}))) as MetaProfile;
      if (!profileRes.ok) throw new Error(profile.error?.message || "Falha ao identificar o perfil Instagram.");
    }
    if (!profile.username) throw new Error("A conta selecionada não retornou username.");
    // O ID fica vinculado ao ativo efetivamente autorizado, não ao usuário de sistema.
    profile.id = selected.id;

    const subscribed = await fetch(`${INSTAGRAM_GRAPH_URL}/${INSTAGRAM_GRAPH_VERSION}/${encodeURIComponent(profile.id)}/subscribed_apps`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ subscribed_fields: "messages,messaging_postbacks" }), cache: "no-store"
    });
    if (!subscribed.ok) throw new Error("Assinatura dos webhooks messages e messaging_postbacks não foi aceita pela Meta.");

    const supabase = getSupabaseAdmin();
    const { data: proprietario, error: ownerError } = await supabase.from("integracoes_instagram")
      .select("id,empresa_id").eq("instagram_user_id", profile.id).maybeSingle();
    if (ownerError) throw ownerError;
    if (proprietario && proprietario.empresa_id !== auth.usuario.empresa_id) {
      throw new Error("Conta Instagram já vinculada a outra empresa.");
    }
    const { error } = await supabase.from("integracoes_instagram").upsert({
      ...(proprietario ? { id: proprietario.id } : {}),
      empresa_id: auth.usuario.empresa_id,
      nome_conexao: `@${profile.username}`,
      instagram_user_id: profile.id,
      username: profile.username,
      foto_perfil_url: profile.profile_picture_url || null,
      status: "ativa",
      access_token_encrypted: criptografarTokenInstagram(token.access_token),
      token_expires_at: token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null,
      webhook_verificado: false,
      ultimo_erro: null,
      conectado_por: auth.usuario.id,
      updated_at: new Date().toISOString()
    }, { onConflict: "instagram_user_id" });
    if (error) throw error;
    return redirectResult(request, "conexao=sucesso");
  } catch (error) {
    console.error("[INSTAGRAM] Unified Login falhou:", error instanceof Error ? error.message : "erro desconhecido");
    return redirectResult(request, "erro=conexao");
  }
}
