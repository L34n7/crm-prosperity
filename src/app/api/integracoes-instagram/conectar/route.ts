import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { isAdministrador } from "@/lib/auth/authorization";
import { INSTAGRAM_GRAPH_VERSION, INSTAGRAM_OAUTH_COOKIE, instagramOAuthConfig, podeAcessarInstagram } from "@/lib/instagram/config";

export async function GET(request: NextRequest) {
  const auth = await getUsuarioContexto();
  if (!auth.ok) return NextResponse.redirect(new URL("/login", request.url));
  if (!podeAcessarInstagram(auth.usuario.empresa_id) || !isAdministrador(auth.usuario)) {
    return NextResponse.redirect(new URL(`/instagram?erro=permissao${request.nextUrl.searchParams.get("popup") === "1" ? "&popup=1" : ""}`, request.url));
  }
  let config: ReturnType<typeof instagramOAuthConfig>;
  try {
    config = instagramOAuthConfig();
  } catch {
    return NextResponse.redirect(new URL(`/instagram?erro=configuracao${request.nextUrl.searchParams.get("popup") === "1" ? "&popup=1" : ""}`, request.url));
  }
  // O prefixo p_ preserva o retorno para a janela menor sem alterar a redirect_uri da Meta.
  const popup = request.nextUrl.searchParams.get("popup") === "1";
  const renovar = request.nextUrl.searchParams.get("renovar") === "1";
  const state = `${popup ? "p_" : ""}${randomBytes(24).toString("base64url")}`;
  // Facebook Login for Business: config_id substitui scope no Unified Login.
  const authorize = new URL(`https://www.facebook.com/${INSTAGRAM_GRAPH_VERSION}/dialog/oauth`);
  authorize.searchParams.set("client_id", config.id);
  authorize.searchParams.set("config_id", config.configId);
  authorize.searchParams.set("redirect_uri", config.redirect);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("override_default_response_type", "true");
  authorize.searchParams.set("state", state);
  // Conforme a Meta recomenda para Unified Login, mostrar as opções de login
  // e reabrir o consentimento das permissões quando a conta precisa renovar.
  authorize.searchParams.set("prompt", "login");
  authorize.searchParams.set("display", popup ? "popup" : "page");
  if (renovar) authorize.searchParams.set("auth_type", "rerequest");
  const res = NextResponse.redirect(authorize);
  res.cookies.set(INSTAGRAM_OAUTH_COOKIE, `${auth.usuario.id}:${state}`, {
    httpOnly: true, secure: true, sameSite: "lax", path: "/api/integracoes-instagram", maxAge: 600
  });
  return res;
}
