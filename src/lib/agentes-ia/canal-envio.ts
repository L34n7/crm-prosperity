import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getWhatsAppAccessToken } from "@/lib/whatsapp/access-token";
import { sendWhatsAppTextMessage } from "@/lib/whatsapp/send-text-message";
import { sendWhatsAppMediaMessage } from "@/lib/whatsapp/send-media-message";
import {
  buscarIntegracaoInstagram, enviarMensagemInstagram, tokenInstagramAtivo,
  INSTAGRAM_GRAPH_URL, INSTAGRAM_GRAPH_VERSION, podeAcessarInstagram,
} from "@/lib/instagram/config";
import { verificarJanelaInstagram } from "@/lib/instagram/janela-mensagens";
import { prepararAudioFluxoInstagram } from "@/lib/instagram/audio";

type TipoMidia = "imagem"|"video"|"audio"|"documento";
type SaidaCanal = {ok:boolean; status:number; messageId:string|null; error:string|null; canal:"whatsapp"|"instagram"};

async function contextoDeEnvio(empresaId:string,conversaId:string) {
  const db=getSupabaseAdmin();
  const {data:conversa,error}=await db.from("conversas")
    .select("id,empresa_id,canal,contato_id,integracao_whatsapp_id,integracao_instagram_id,status,bot_ativo,aguardando_atendente,responsavel_id")
    .eq("empresa_id",empresaId).eq("id",conversaId).maybeSingle();
  if(error||!conversa)throw new Error(error?.message||"Conversa não encontrada para envio da IA.");
  if(conversa.responsavel_id||conversa.aguardando_atendente||
    ["encerrado_manual","encerrado_24h","encerrado_aut","em_atendimento"].includes(conversa.status)){
    throw new Error("O atendimento não pertence mais ao agente de IA.");
  }
  if(conversa.canal!=="instagram"&&conversa.canal!=="whatsapp")throw new Error("Canal não suportado pelo agente.");
  return conversa;
}

async function destinoInstagram(empresaId:string,conversa:{
  id:string;contato_id:string;integracao_instagram_id:string;
}) {
  if(!podeAcessarInstagram(empresaId))throw new Error("Instagram não habilitado para a empresa.");
  const janela=await verificarJanelaInstagram(conversa.id);
  if(!janela.podeEnviarMensagemLivre)throw new Error(janela.motivoBloqueio||"Janela Instagram encerrada.");
  const integracao=await buscarIntegracaoInstagram(conversa.integracao_instagram_id,empresaId);
  if(!integracao||integracao.status!=="ativa")throw new Error("Integração Instagram desconectada.");
  const {data:destino,error}=await getSupabaseAdmin().from("instagram_contatos")
    .select("instagram_sender_id").eq("empresa_id",empresaId)
    .eq("contato_id",conversa.contato_id)
    .eq("integracao_instagram_id",integracao.id).maybeSingle();
  if(error||!destino?.instagram_sender_id)throw new Error("Perfil Instagram da conversa não encontrado.");
  return {integracao,destinatario:destino.instagram_sender_id};
}

export async function enviarTextoCanalAgente(params:{
  empresaId:string;conversaId:string;numeroDestino:string;texto:string;
}):Promise<SaidaCanal> {
  const conversa=await contextoDeEnvio(params.empresaId,params.conversaId);
  if(conversa.canal==="instagram"){
    if(!conversa.integracao_instagram_id||!conversa.contato_id)throw new Error("Conversa Instagram sem integração.");
    const {integracao,destinatario}=await destinoInstagram(params.empresaId,{
      id:conversa.id,contato_id:conversa.contato_id,
      integracao_instagram_id:conversa.integracao_instagram_id,
    });
    const mid=await enviarMensagemInstagram({integracao,destinatario,texto:params.texto});
    return {ok:true,status:200,messageId:mid,error:null,canal:"instagram"};
  }
  if(!conversa.integracao_whatsapp_id)throw new Error("Conversa sem integração WhatsApp.");
  const {data:integracao}=await getSupabaseAdmin().from("integracoes_whatsapp")
    .select("id,phone_number_id,token_ref,config_json")
    .eq("empresa_id",params.empresaId).eq("id",conversa.integracao_whatsapp_id).maybeSingle();
  if(!integracao?.phone_number_id)throw new Error("Integração WhatsApp indisponível.");
  const accessToken=getWhatsAppAccessToken(integracao);
  if(!accessToken)throw new Error("Token WhatsApp indisponível.");
  const envio=await sendWhatsAppTextMessage({
    phoneNumberId:integracao.phone_number_id,accessToken,
    to:params.numeroDestino,body:params.texto,
  });
  return {ok:envio.ok,status:envio.status,messageId:envio.messageId,error:envio.error,canal:"whatsapp"};
}

export async function enviarMidiaCanalAgente(params:{
  empresaId:string;conversaId:string;numeroDestino:string;
  tipo:TipoMidia;url:string;nome?:string|null;
}):Promise<SaidaCanal> {
  const conversa=await contextoDeEnvio(params.empresaId,params.conversaId);
  if(conversa.canal==="instagram"){
    if(!conversa.integracao_instagram_id||!conversa.contato_id)throw new Error("Conversa Instagram sem integração.");
    const {integracao,destinatario}=await destinoInstagram(params.empresaId,{
      id:conversa.id,contato_id:conversa.contato_id,
      integracao_instagram_id:conversa.integracao_instagram_id,
    });
    const mediaUrl=params.tipo==="audio"?await prepararAudioFluxoInstagram(params.url):params.url;
    const tipoMeta:Record<TipoMidia,string>={
      imagem:"image",video:"video",audio:"audio",documento:"file",
    };
    const token=await tokenInstagramAtivo(integracao);
    const resposta=await fetch(
      INSTAGRAM_GRAPH_URL+"/"+INSTAGRAM_GRAPH_VERSION+"/"+
      encodeURIComponent(integracao.instagram_user_id)+"/messages",{
        method:"POST",cache:"no-store",
        headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
        body:JSON.stringify({
          recipient:{id:destinatario},
          message:{attachment:{
            type:tipoMeta[params.tipo],
            payload:{url:mediaUrl,is_reusable:true},
          }},
        }),
        signal:AbortSignal.timeout(20000),
      }
    );
    const resultado=await resposta.json().catch(()=>({})) as {
      message_id?:string;error?:{message?:string};
    };
    if(!resposta.ok||!resultado.message_id) {
      throw new Error(resultado.error?.message||"Instagram não confirmou o envio do material.");
    }
    return {ok:true,status:resposta.status,messageId:resultado.message_id,error:null,canal:"instagram"};
  }
  if(!conversa.integracao_whatsapp_id)throw new Error("Conversa sem integração WhatsApp.");
  const {data:integracao}=await getSupabaseAdmin().from("integracoes_whatsapp")
    .select("id,phone_number_id,token_ref,config_json")
    .eq("empresa_id",params.empresaId).eq("id",conversa.integracao_whatsapp_id).maybeSingle();
  if(!integracao?.phone_number_id)throw new Error("Integração WhatsApp indisponível.");
  const accessToken=getWhatsAppAccessToken(integracao);
  if(!accessToken)throw new Error("Token WhatsApp indisponível.");
  const envio=await sendWhatsAppMediaMessage({
    phoneNumberId:integracao.phone_number_id,accessToken,
    to:params.numeroDestino,tipoMensagem:params.tipo,mediaUrl:params.url,
    fileName:params.tipo==="documento"?params.nome||null:null,
  });
  return {ok:envio.ok,status:envio.status,messageId:envio.messageId,error:envio.error,canal:"whatsapp"};
}
