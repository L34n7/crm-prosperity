import "server-only";
import { buscarIntegracaoInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION, type IntegracaoInstagram
} from "@/lib/instagram/config";

export type StoryInstagram = {
  id: string;
  integracao_id: string;
  username: string;
  media_type: string;
  media_url: string | null;
  timestamp: string | null;
  rotulo: string;
};

function nomeDoStory(story: {timestamp?:string;media_type?:string},username:string) {
  const data=story.timestamp && !Number.isNaN(Date.parse(story.timestamp))
    ? new Intl.DateTimeFormat("pt-BR",{
      day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",
      timeZone:"America/Sao_Paulo",
    }).format(new Date(story.timestamp)) : "data não informada";
  const tipo=story.media_type === "VIDEO" ? "Vídeo" : "Foto";
  return "@"+username.replace(/^@/,"")+" · "+tipo+" · "+data;
}

export async function listarStoriesIntegracaoInstagram(integracao:IntegracaoInstagram) {
  const token = await tokenInstagramAtivo(integracao);
  const campos=["id,media_type,media_url,thumbnail_url,timestamp",
    "id,media_type,media_url,timestamp", "id,media_type,timestamp"];
  let ultimoErro="Não foi possível consultar os Stories na Meta.";
  for(const fields of campos) {
    const url=new URL(INSTAGRAM_GRAPH_URL+"/"+INSTAGRAM_GRAPH_VERSION+"/"+
      encodeURIComponent(integracao.instagram_user_id)+"/stories");
    url.searchParams.set("fields",fields);
    url.searchParams.set("limit","50");
    const response=await fetch(url,{
      cache:"no-store",
      headers:{Authorization:"Bearer "+token},
      signal:AbortSignal.timeout(18000),
    });
    const resultado=await response.json().catch(()=>({})) as {
      data?:Array<{id?:string;media_type?:string;timestamp?:string;
        media_url?:string;thumbnail_url?:string}>;
      error?:{message?:string};
    };
    if(response.ok) {
      return (resultado.data||[]).filter((story)=>Boolean(story.id)).map((story)=>({
        id:String(story.id),
        integracao_id:integracao.id,
        username:integracao.username,
        media_type:story.media_type||"IMAGE",
        media_url:story.thumbnail_url||story.media_url||null,
        timestamp:story.timestamp||null,
        rotulo:nomeDoStory(story,integracao.username),
      })) satisfies StoryInstagram[];
    }
    ultimoErro=String(resultado.error?.message||"Erro HTTP "+response.status).slice(0,240);
    // Escopos inválidos, conexão expirada e outras falhas de autorização
    // não devem causar tentativas de URL aleatórias fora do Graph.
    if(response.status===401||response.status===403)break;
  }
  throw new Error(ultimoErro);
}

export async function validarStoryGatilhoInstagram(
  empresaId:string,integracaoId:string,storyId:string,
):Promise<{rotulo:string} | null> {
  const integracao=await buscarIntegracaoInstagram(integracaoId,empresaId);
  if(!integracao||integracao.status!=="ativa")return null;
  if(storyId==="*")return {rotulo:"Qualquer Story de @"+integracao.username};
  const stories=await listarStoriesIntegracaoInstagram(integracao);
  const story=stories.find((item)=>item.id===storyId);
  return story ? {rotulo:story.rotulo} : null;
}
