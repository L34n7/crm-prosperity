import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { buscarIntegracaoInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION,
  EMPRESA_PILOTO_INSTAGRAM_ID,
} from "@/lib/instagram/config";
import { idsStoryGraphInstagram, idsStoryMensagemInstagram } from "./story-origem";

type Resultado = {
  ids:string[];
  id:string|null;
  origem:"webhook"|"graph"|"nao_identificado"|"consulta_falhou"|"sem_gatilhos";
  consultaGraph:boolean;
};
function normalizarIds(...colecoes:string[][]){
  return [...new Set(colecoes.flat().map(v=>String(v||"").trim()).filter(Boolean))];
}
async function consultarStoryMensagemGraph(
  integracaoId:string,mid:string,
):Promise<string[]> {
  const integracao=await buscarIntegracaoInstagram(integracaoId);
  if(!integracao||integracao.status!=="ativa")throw Error("Instagram desconectado");
  const token=await tokenInstagramAtivo(integracao);
  // GET /{message-id} é o recurso de mensagens da Meta. Não usar token na URL.
  // story é o ID da mídia respondida, independentemente do texto enviado.
  const variantes=["story,reply_to","story"];
  for(const fields of variantes) {
    const url=new URL(INSTAGRAM_GRAPH_URL+"/"+INSTAGRAM_GRAPH_VERSION+"/"+
      encodeURIComponent(mid));
    url.searchParams.set("fields",fields);
    const response=await fetch(url,{
      cache:"no-store",
      headers:{"Authorization":"Bearer "+token},
      signal:AbortSignal.timeout(3500),
    });
    const json=await response.json().catch(()=>({})) as Record<string,unknown>;
    if(response.ok)return idsStoryGraphInstagram(json);
    // A referência de mensagens pode rejeitar um campo de determinadas
    // versões. Uma nova tentativa com somente story é suficiente.
    if(response.status===401||response.status===403||fields==="story"){
      throw Error("Graph não disponibilizou a origem do Story (HTTP "+response.status+")");
    }
  }
  return [];
}

export async function resolverStoryMensagemInstagram(input:{
  integracaoId:string; mid:string; mensagem:unknown;
}):Promise<Resultado>{
  const webhookIds=idsStoryMensagemInstagram(input.mensagem);
  const db=getSupabaseAdmin();
  // Checar escopo antes de consultar Graph: não elevar custo para contas
  // sem automação por Story configurada.
  const {data,error}=await db.from("automacao_gatilhos")
    .select("instagram_story_id")
    .eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("instagram_integracao_id",input.integracaoId)
    .eq("ativo",true).not("instagram_story_id","is",null).limit(150);
  if(error)throw Error("Falha ao consultar gatilhos Story.");
  const storiesAtivos=new Set((data||[]).map(item=>String(item.instagram_story_id||"")));
  if(!storiesAtivos.size) {
    return {ids:webhookIds,id:webhookIds[0]||null,
      origem:webhookIds.length?"webhook":"sem_gatilhos",consultaGraph:false};
  }
  // Se o webhook já trouxe um Story configurado, não consultar Graph.
  if(webhookIds.some(v=>storiesAtivos.has(v))||
     (webhookIds.length>0&&storiesAtivos.has("*"))){
    return {ids:webhookIds,id:webhookIds[0]||null,origem:"webhook",consultaGraph:false};
  }
  try{
    const graphIds=await consultarStoryMensagemGraph(input.integracaoId,input.mid);
    const ids=normalizarIds(webhookIds,graphIds);
    const idPreferido=ids.find(v=>storiesAtivos.has(v))||ids[0]||null;
    return {ids,id:idPreferido,
      origem:graphIds.length?"graph":webhookIds.length?"webhook":"nao_identificado",
      consultaGraph:true};
  }catch(error){
    console.warn("[INSTAGRAM STORY] Detalhe da mensagem indisponível",{
      integracaoId:input.integracaoId,
      motivo:error instanceof Error?error.message.slice(0,130):"inesperado",
    });
    return {ids:webhookIds,id:webhookIds[0]||null,
      origem:webhookIds.length?"webhook":"consulta_falhou",consultaGraph:true};
  }
}
