import { NextRequest, NextResponse } from "next/server";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { bloquearSemPermissao } from "@/lib/permissoes/servidor";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { podeAcessarInstagram } from "@/lib/instagram/config";
import { listarStoriesIntegracaoInstagram } from "@/lib/instagram/stories";

export const runtime="nodejs";
export const dynamic="force-dynamic";

// Lista SOMENTE Stories atuais das contas oficiais já autorizadas nesta empresa.
export async function GET(request:NextRequest) {
  const contexto=await getUsuarioContexto();
  if(!contexto.ok)return NextResponse.json({ok:false,error:contexto.error},{status:contexto.status});
  const {usuario}=contexto;
  const bloqueio=bloquearSemPermissao(usuario,"fluxos.visualizar");
  if(bloqueio)return bloqueio;
  if(!usuario.empresa_id||!podeAcessarInstagram(usuario.empresa_id)){
    return NextResponse.json({ok:false,error:"Instagram indisponível para esta empresa."},{status:403});
  }
  const integracaoId=request.nextUrl.searchParams.get("integracao_id");
  let consulta=getSupabaseAdmin().from("integracoes_instagram")
    .select("id,empresa_id,instagram_user_id,username,status,access_token_encrypted,token_expires_at")
    .eq("empresa_id",usuario.empresa_id).eq("status","ativa").limit(12);
  if(integracaoId)consulta=consulta.eq("id",integracaoId);
  const {data,error}=await consulta;
  if(error)return NextResponse.json({ok:false,error:"Não foi possível consultar as contas Instagram."},{status:500});
  const resultados=await Promise.all((data||[]).map(async integracao=>{
    try {return {id:integracao.id,stories:await listarStoriesIntegracaoInstagram(integracao),erro:null}}
    catch(e) {return {id:integracao.id,stories:[],erro:e instanceof Error?e.message:"Falha ao consultar Story"}}
  }));
  const erros=resultados.filter(item=>item.erro).map(item=>({integracao_id:item.id,mensagem:item.erro}));
  return NextResponse.json({
    ok:true,stories:resultados.flatMap(item=>item.stories),erros,
  },{headers:{"Cache-Control":"no-store"}});
}
