import {NextRequest,NextResponse} from "next/server";
import {getSupabaseAdmin} from "@/lib/supabase/admin";
import {getUsuarioContexto} from "@/lib/auth/get-usuario-contexto";
import {can} from "@/lib/permissoes/frontend";
import {carregarConexaoClientes,prepararSelecaoContratoSgp,solicitarLiberacaoConfiancaSgp} from "@/lib/integracoes/clientes-externos";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const supabase=getSupabaseAdmin();

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){
 const ctx=await getUsuarioContexto();
 if(!ctx.ok)return NextResponse.json({ok:false,error:ctx.error},{status:ctx.status});
 const empresaId=ctx.usuario.empresa_id;
 if(!empresaId||!can(ctx.usuario.permissoes,"pessoas.visualizar")||
   (!can(ctx.usuario.permissoes,"pessoas.editar")&&!can(ctx.usuario.permissoes,"pessoas.criar"))){
   return NextResponse.json({ok:false,error:"Sem permissão para solicitar desbloqueio de confiança."},{status:403});
 }
 try{
  const {id:pessoaId}=await params;
  const body=await request.json().catch(()=>({}));
  const integracaoId=String(body?.integracao_id||"").trim();
  const contrato=String(body?.contrato||"").trim();
  if(!integracaoId)throw new Error("Integração não informada.");
  const {data:pessoa,error}=await supabase.from("pessoas").select("id,cpf_cnpj,status")
    .eq("empresa_id",empresaId).eq("id",pessoaId).maybeSingle();
  if(error||!pessoa||pessoa.status==="arquivado")return NextResponse.json({ok:false,error:"Cadastro não encontrado."},{status:404});
  const documento=String(pessoa.cpf_cnpj||"").replace(/\D/g,"");
  if(![11,14].includes(documento.length))throw new Error("O cadastro não possui CPF/CNPJ válido para o desbloqueio.");
  const conexao=await carregarConexaoClientes(empresaId,integracaoId);
  const selecao=await prepararSelecaoContratoSgp(conexao,documento,contrato);
  if(selecao.requerSelecao){
    return NextResponse.json({ok:true,requer_selecao:true,contratos:selecao.cliente.contratosDetalhes
      .filter(c=>c.id&&!/cancelad|inativ|encerrad|rescind|desativ/i.test(String(c.status||"")))
      .map(c=>({id:c.id,plano:c.plano||"",endereco:c.endereco||""}))});
  }
  const resultado=await solicitarLiberacaoConfiancaSgp(conexao,documento,selecao.contrato?.id||contrato);
  return NextResponse.json({ok:true,requer_selecao:false,liberacao:{
    liberado:resultado.liberado,contrato:resultado.contrato,protocolo:resultado.protocolo,
    liberado_dias:resultado.liberado_dias,mensagem:resultado.mensagem,
  }},{headers:{"Cache-Control":"private, no-store"}});
 }catch(error){
  const mensagem=error instanceof Error?error.message:"Não foi possível realizar o desbloqueio de confiança.";
  return NextResponse.json({ok:false,error:mensagem},{status:400});
 }
}
