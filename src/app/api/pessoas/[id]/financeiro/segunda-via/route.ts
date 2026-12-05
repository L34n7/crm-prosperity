import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { can } from "@/lib/permissoes/frontend";
import {
  carregarConexaoClientes,
  atualizarClienteVinculado,
  importarClientes,
  solicitarSegundaViaSgp,
} from "@/lib/integracoes/clientes-externos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const supabase = getSupabaseAdmin();

function situacaoAberta(dados:Record<string,unknown>,presente:boolean){
  if(!presente)return false;
  if(dados.cancelamento)return false;
  const s=String(dados.status||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
  return !/^(pago|paga|quitad[oa]|liquidad[oa]|baixad[oa]|cancelad[oa]|cancelamento)$/.test(s);
}

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  const ctx=await getUsuarioContexto();
  if(!ctx.ok)return NextResponse.json({ok:false,error:ctx.error},{status:ctx.status});
  const empresaId=ctx.usuario.empresa_id;
  if(!empresaId || !can(ctx.usuario.permissoes,"pessoas.visualizar") ||
    (!can(ctx.usuario.permissoes,"pessoas.editar") && !can(ctx.usuario.permissoes,"pessoas.criar"))){
    return NextResponse.json({ok:false,error:"Sem permissão para atualizar o cliente e solicitar cobrança."},{status:403});
  }
  try{
    const {id:pessoaId}=await params;
    const body=await request.json().catch(()=>({}));
    const tituloId=String(body?.titulo_id||"").trim();
    if(!tituloId)throw new Error("Informe o título para solicitar a cobrança.");

    const {data:pessoa,error:ep}=await supabase.from("pessoas").select("id,cpf_cnpj,status")
      .eq("empresa_id",empresaId).eq("id",pessoaId).maybeSingle();
    if(ep||!pessoa||pessoa.status==="arquivado")return NextResponse.json({ok:false,error:"Cadastro não encontrado."},{status:404});

    const {data:titulo,error:et}=await supabase.from("integracao_clientes_titulos")
      .select("id,integracao_id,cliente_vinculo_id,titulo_externo_id,dados,presente_na_consulta")
      .eq("empresa_id",empresaId).eq("id",tituloId).maybeSingle();
    if(et||!titulo)return NextResponse.json({ok:false,error:"Título não encontrado."},{status:404});

    const {data:vinculo,error:ev}=await supabase.from("integracao_clientes_vinculos")
      .select("id,pessoa_id,cliente_externo_id").eq("empresa_id",empresaId)
      .eq("id",titulo.cliente_vinculo_id).eq("pessoa_id",pessoaId).eq("integracao_id",titulo.integracao_id).maybeSingle();
    if(ev||!vinculo)throw new Error("O título não pertence ao vínculo externo deste cliente.");

    const conexao=await carregarConexaoClientes(empresaId,titulo.integracao_id);
    // Regra central: toda operação financeira sob demanda revalida /clientes antes da cobrança.
    const cliente=await atualizarClienteVinculado(conexao,vinculo.cliente_externo_id,pessoa.cpf_cnpj||"");
    const importacao=await importarClientes(empresaId,conexao.id,[cliente]);
    if(!importacao.pessoaIds.includes(pessoaId))throw new Error("O cliente foi localizado no ERP, mas não pôde ser sincronizado antes da cobrança.");

    const {data:tituloAtual,error:eta}=await supabase.from("integracao_clientes_titulos")
      .select("id,titulo_externo_id,dados,presente_na_consulta").eq("empresa_id",empresaId).eq("id",tituloId).maybeSingle();
    if(eta||!tituloAtual)throw new Error("O título deixou de estar disponível após a atualização do cliente.");
    const dados=(tituloAtual.dados||{}) as Record<string,unknown>;
    if(!situacaoAberta(dados,Boolean(tituloAtual.presente_na_consulta))){
      throw new Error("Após atualizar o cliente no SGP, esta fatura não está mais disponível para segunda via.");
    }
    const contrato=String(dados.contrato||"").trim();
    const cobranca=await solicitarSegundaViaSgp(conexao,{contrato,tituloExternoId:tituloAtual.titulo_externo_id});
    const solicitadaEm=new Date().toISOString();
    const {error:erroRegistro}=await supabase.from("integracao_clientes_titulos").update({
      dados:{...dados,cobranca_solicitada_em:solicitadaEm,cobranca:{
        titulo_externo_id:cobranca.titulo_externo_id,protocolo:cobranca.protocolo,valor:cobranca.valor,
        vencimento:cobranca.vencimento,pix_copia_cola:cobranca.pix_copia_cola,linha_digitavel:cobranca.linha_digitavel,
        codigo_barras:cobranca.codigo_barras,link:cobranca.link,
      }},
    }).eq("empresa_id",empresaId).eq("id",tituloAtual.id);
    if(erroRegistro)throw new Error("A cobrança foi obtida, mas não foi possível registrar a data da solicitação.");
    return NextResponse.json({ok:true,cobranca:{...cobranca,solicitada_em:solicitadaEm}},{headers:{"Cache-Control":"private, no-store"}});
  }catch(error){
    const mensagem=error instanceof Error?error.message:"Não foi possível solicitar a cobrança.";
    return NextResponse.json({ok:false,error:mensagem},{status:400});
  }
}
