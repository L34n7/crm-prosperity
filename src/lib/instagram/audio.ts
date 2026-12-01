import "server-only";

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizarCaminhoBinarioFfmpeg } from "@/lib/instagram/ffmpeg-path";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { buscarIntegracaoInstagram, tokenInstagramAtivo, EMPRESA_PILOTO_INSTAGRAM_ID } from "@/lib/instagram/config";
import { transcreverAudioComIA } from "@/lib/ia/transcrever-audio";

const LIMITE_AUDIO_ORIGEM = 25_000_000;
const LIMITE_AUDIO_ENVIO = 4_200_000;

function enderecoPermitido(url: URL) {
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  const supabaseHost = (() => {
    try { return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "").hostname.toLowerCase(); }
    catch { return ""; }
  })();
  return host === supabaseHost && !!supabaseHost ||
    host === "lookaside.fbsbx.com" || host === "lookaside.facebook.com" ||
    host === "graph.facebook.com" || host.endsWith(".fbcdn.net");
}

async function baixarMidiaAudio(urlOriginal: string, token?: string) {
  let url: URL;
  try { url = new URL(urlOriginal); }
  catch { throw new Error("URL de áudio inválida."); }
  for (let salto = 0; salto <= 3; salto++) {
    if (!enderecoPermitido(url)) throw new Error("O servidor do áudio não é autorizado.");
    const response = await fetch(url, {
      headers: token ? { Authorization: "Bearer " + token } : undefined,
      redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(18_000),
    });
    if (response.status >= 300 && response.status < 400) {
      const destino = response.headers.get("location");
      if (!destino) throw new Error("Redirecionamento de áudio inválido.");
      url = new URL(destino, url);
      continue;
    }
    if (!response.ok) throw new Error("Não foi possível obter o áudio da Meta (" + response.status + ").");
    const tamanhoInformado = Number(response.headers.get("content-length") || "0");
    if (tamanhoInformado > LIMITE_AUDIO_ORIGEM) throw new Error("O áudio excede 25 MB.");
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > LIMITE_AUDIO_ORIGEM) {
      throw new Error("Áudio vazio ou acima de 25 MB.");
    }
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const extensao = contentType.includes("ogg") ? "ogg" :
      contentType.includes("webm") ? "webm" :
      contentType.includes("mpeg") || contentType.includes("mp3") ? "mp3" :
      contentType.includes("wav") ? "wav" : "m4a";
    return {buffer, fileName:"instagram-audio." + extensao};
  }
  throw new Error("O áudio excedeu o número de redirecionamentos permitido.");
}

export async function baixarAudioInstagram(url: string, integracaoId: string) {
  const integracao = await buscarIntegracaoInstagram(integracaoId, EMPRESA_PILOTO_INSTAGRAM_ID);
  if (!integracao || integracao.status !== "ativa") throw new Error("Integração Instagram não está ativa.");
  const token = await tokenInstagramAtivo(integracao);
  return baixarMidiaAudio(url, token);
}

export async function transcreverMensagemAudioInstagram(params: {
  mid: string; url: string; integracaoId: string;
}) {
  const db = getSupabaseAdmin();
  const {data: mensagem, error} = await db.from("mensagens")
    .select("id,metadata_json").eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID)
    .eq("mensagem_externa_id", params.mid).maybeSingle();
  if (error || !mensagem) throw new Error("Mensagem de áudio Instagram não localizada.");
  const metadata = mensagem.metadata_json && typeof mensagem.metadata_json === "object"
    ? mensagem.metadata_json as Record<string, unknown> : {};
  const anterior = String(metadata.transcricao_audio || "").trim();
  if (anterior) return anterior;
  const {buffer, fileName} = await baixarAudioInstagram(params.url, params.integracaoId);
  const transcricao = (await transcreverAudioComIA({
    audioBuffer: buffer, fileName,
    empresaId: EMPRESA_PILOTO_INSTAGRAM_ID,
    metadata:{canal:"instagram",origem_evento:"webhook_instagram",mensagem_id:mensagem.id},
  })).trim();
  const {error: salvarErro} = await db.from("mensagens").update({
    metadata_json:{
      ...metadata, url:params.url, transcricao_audio:transcricao,
      transcricao_modelo:"gpt-4o-mini-transcribe", transcricao_automatica:true,
      transcricao_automatica_em:new Date().toISOString(),
    },
    updated_at:new Date().toISOString(),
  }).eq("id",mensagem.id).eq("empresa_id",EMPRESA_PILOTO_INSTAGRAM_ID);
  if (salvarErro) throw salvarErro;
  return transcricao;
}

async function ffmpegPath() {
  const resolved = require("ffmpeg-static") as string | null;
  if (!resolved) throw new Error("FFmpeg indisponível para converter áudio Instagram.");
  const caminho = normalizarCaminhoBinarioFfmpeg(resolved, process.cwd());
  try {
    await fs.access(caminho);
  } catch {
    throw new Error("Binário FFmpeg não incluído no ambiente de execução do Instagram.");
  }
  return caminho;
}

async function converterAudioM4a(buffer: Buffer, extensao: string) {
  const pasta = await fs.mkdtemp(path.join(os.tmpdir(),"crm-instagram-fluxo-"));
  const ext = /^\.[a-z0-9]{1,8}$/i.test(extensao) ? extensao : ".bin";
  const entrada = path.join(pasta,"entrada"+ext),saida = path.join(pasta,"saida.m4a");
  try {
    await fs.writeFile(entrada,buffer);
    const ffmpegBinario = await ffmpegPath();
    await new Promise<void>((resolve,reject) => {
      const processo = spawn(ffmpegBinario,[
        "-hide_banner","-loglevel","error","-i",entrada,"-vn","-map","0:a:0",
        "-ac","1","-ar","44100","-c:a","aac","-b:a","128k",
        "-movflags","+faststart","-f","mp4","-y",saida,
      ]);
      let erro = "";
      processo.stderr.on("data",chunk => {erro+=String(chunk).slice(-500);});
      processo.on("error",reject);
      processo.on("close",code => code===0 ? resolve() :
        reject(new Error("A conversão do áudio Instagram falhou: "+erro.slice(-300))));
    });
    const convertido = await fs.readFile(saida);
    if (!convertido.length || convertido.length > LIMITE_AUDIO_ENVIO) {
      throw new Error("O áudio convertido do Instagram deve ter até 4,2 MB.");
    }
    return convertido;
  } finally {
    await fs.rm(pasta,{recursive:true,force:true}).catch(()=>undefined);
  }
}

// Formato M4A/AAC exigido pela API: normaliza arquivos de nó já armazenados
// pelo CRM (MP3, OGG, WebM etc.) em mídia pública estável e reutilizável.
export async function prepararAudioFluxoInstagram(urlOriginal: string) {
  let url:URL;
  try { url = new URL(urlOriginal); }
  catch { throw new Error("O áudio do nó precisa de URL HTTPS válida."); }
  if (!enderecoPermitido(url)) throw new Error("O áudio não pertence a uma origem autorizada.");
  if (/\.(m4a|mp4)$/i.test(url.pathname)) return urlOriginal;
  const extensao = path.extname(url.pathname).toLowerCase();
  if (![".mp3",".ogg",".oga",".opus",".wav",".webm",".aac"].includes(extensao)) {
    throw new Error("Formato de áudio inválido. Use MP3, OGG, WebM, WAV, AAC ou M4A.");
  }
  const assinatura = createHash("sha256").update(urlOriginal).digest("hex");
  const nome = EMPRESA_PILOTO_INSTAGRAM_ID+"/instagram/fluxos/audio/"+assinatura+".m4a";
  const db = getSupabaseAdmin();
  const bucket = db.storage.from("midias");
  const {data:publica} = bucket.getPublicUrl(nome);
  // O arquivo é derivado do mesmo asset e pode ser reutilizado por todas as execuções.
  const {data:existe} = await bucket.info(nome);
  if (existe) return publica.publicUrl;
  const {buffer} = await baixarMidiaAudio(urlOriginal);
  const convertido = await converterAudioM4a(buffer,extensao);
  const {error} = await bucket.upload(nome,new Uint8Array(convertido),{
    contentType:"audio/mp4",upsert:false,cacheControl:"31536000",
  });
  if (error && !/already exists|duplicate|conflict/i.test(error.message)) throw error;
  return publica.publicUrl;
}
