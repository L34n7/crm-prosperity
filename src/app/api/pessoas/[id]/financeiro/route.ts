import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getUsuarioContexto } from "@/lib/auth/get-usuario-contexto";
import { can } from "@/lib/permissoes/frontend";

export const dynamic = "force-dynamic";
const supabase=getSupabaseAdmin();

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
  const ctx=await getUsuarioContexto();
  if(!ctx.ok)return NextResponse.json({ok:false,error:ctx.error},{status:ctx.status});
  const empresa=ctx.usuario.empresa_id;
  if(!empresa || !can(ctx.usuario.permissoes,"pessoas.visualizar")){
    return NextResponse.json({ok:false,error:"Sem permissão para consultar o cadastro."},{status:403});
  }
  try {
    const {id}=await params;
    const {data:pessoa,error:ep}=await supabase.from("pessoas").select("id").eq("empresa_id",empresa).eq("id",id).maybeSingle();
    if(ep || !pessoa)return NextResponse.json({ok:false,error:"Cadastro não encontrado."},{status:404});
    const {data:vinculos,error:ev}=await supabase.from("integracao_clientes_vinculos")
      .select("id,integracao_id,financeiro_atualizado_em").eq("empresa_id",empresa).eq("pessoa_id",id);
    if(ev)throw ev;
    const ids=(vinculos||[]).map(v=>v.id);
    const titulos=[];
    // Paginar também a leitura local; não limitar silenciosamente o histórico.
    if(ids.length){
      for(let offset=0;;offset+=500){
        const {data,error}=await supabase.from("integracao_clientes_titulos")
          .select("id,integracao_id,titulo_externo_id,dados,atualizado_em,presente_na_consulta")
          .eq("empresa_id",empresa).in("cliente_vinculo_id",ids).order("id").range(offset,offset+499);
        if(error)throw error;
        for(const t of data||[]){
          const d=t.dados as Record<string,unknown>;
          titulos.push({
            id:t.id,integracao_id:t.integracao_id,externo_id:t.titulo_externo_id,
            contrato:d.contrato,documento:d.documento,status:d.status,vencimento:d.vencimento,
            pagamento:d.pagamento,cancelamento:d.cancelamento,emissao:d.emissao,
            valor:d.valor,corrigido:d.corrigido,pago:d.pago,juros:d.juros,multa:d.multa,
            desconto:d.desconto,portador:d.portador,atualizado_em:t.atualizado_em,
            presente:t.presente_na_consulta,
            tem_pix:Boolean(d.pix),tem_boleto:Boolean(d.boleto||d.barras),tem_link:Boolean(d.link),
            cobranca_solicitada_em:typeof d.cobranca_solicitada_em==="string"?d.cobranca_solicitada_em:null,
            cobranca:d.cobranca && typeof d.cobranca==="object"?d.cobranca:null,
          });
        }
        if(!data || data.length<500)break;
      }
    }
    return NextResponse.json({ok:true,vinculos:vinculos||[],titulos},{headers:{"Cache-Control":"private, no-store"}});
  }catch{
    return NextResponse.json({ok:false,error:"Não foi possível carregar o financeiro do cliente."},{status:500});
  }
}
