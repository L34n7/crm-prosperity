import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  getUsuarioContexto,
} from "@/lib/auth/get-usuario-contexto";
import {
  podeEnviarMidia,
  podeEnviarMensagens,
} from "@/lib/auth/authorization";
import { usuarioPodeVisualizarConversa as usuarioPodeAcessarConversa } from "@/lib/conversas/visibilidade";
import { canSendFreeformWhatsAppMessage } from "@/lib/whatsapp/can-send-message";
import { uploadWhatsAppMedia } from "@/lib/whatsapp/upload-media";
import { getWhatsAppAccessToken } from "@/lib/whatsapp/access-token";
import { sendWhatsAppMediaMessage } from "@/lib/whatsapp/send-media-message";
import { enviarMidiaAtendimentoInstagram } from "@/lib/instagram/enviar-midia";
import {
  aplicarAssinaturaWhatsapp,
  normalizarAssinaturaWhatsapp,
} from "@/lib/whatsapp/message-signature";
import {
  CONVERSA_HISTORICO_IMPORTADO_MENSAGEM,
  isConversaHistoricoImportado,
} from "@/lib/conversas/historico-importado";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

export const runtime = "nodejs";

const supabaseAdmin = getSupabaseAdmin();
const require = createRequire(import.meta.url);

type ConversaAcesso = {
  id: string;
  empresa_id: string;
  setor_id: string | null;
  escopo_fila?: string | null;
  responsavel_id: string | null;
  bot_ativo?: boolean | null;
  status?: string | null;
  origem_atendimento?: string | null;
  historico_importado?: boolean | null;
  contato_id?: string | null;
  integracao_whatsapp_id?: string | null;
};

function detectarTipoMensagemPorMime(mimeType: string) {
  if (mimeType.startsWith("image/")) return "imagem";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "documento";
}

function getConteudoPadrao(tipoMensagem: string, fileName?: string | null) {
  switch (tipoMensagem) {
    case "imagem":
      return "📷 Imagem";
    case "audio":
      return "🎵 Áudio";
    case "video":
      return "🎥 Vídeo";
    case "documento":
      return fileName ? `📄 Documento: ${fileName}` : "📄 Documento";
    default:
      return "Mídia enviada";
  }
}

function midiaSuportaLegenda(tipoMensagem: string) {
  return ["imagem", "video", "documento"].includes(tipoMensagem);
}

function normalizarCaminhoRootPlaceholder(caminho: string) {
  const cwd = process.cwd();

  if (caminho.startsWith("\\ROOT\\")) {
    return path.join(cwd, caminho.replace(/^\\ROOT\\/, ""));
  }

  if (caminho.startsWith("/ROOT/")) {
    return path.join(cwd, caminho.replace(/^\/ROOT\//, ""));
  }

  if (caminho.startsWith("ROOT\\")) {
    return path.join(cwd, caminho.replace(/^ROOT\\/, ""));
  }

  if (caminho.startsWith("ROOT/")) {
    return path.join(cwd, caminho.replace(/^ROOT\//, ""));
  }

  return caminho;
}

async function getFfmpegBinaryPath() {
  const resolved = require("ffmpeg-static");

  if (!resolved || typeof resolved !== "string") {
    throw new Error("Não foi possível localizar o binário do FFmpeg.");
  }

  const caminhoNormalizado = normalizarCaminhoRootPlaceholder(resolved);

  try {
    await fs.access(caminhoNormalizado);
    return caminhoNormalizado;
  } catch {
    throw new Error(
      `Binário do FFmpeg não encontrado no caminho: ${caminhoNormalizado}`
    );
  }
}

async function converterAudioParaM4a(file: File): Promise<File> {
  // Formato AAC dentro do container MP4 (extensão .m4a).
  // Reutilizado pelo Instagram para MP3, WebM gravado, OGG e demais áudios.
  const buffer = Buffer.from(await file.arrayBuffer());
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crm-audio-"));
  const extensao = path.extname(file.name || "").toLowerCase();
  const extensaoSegura = /^\.[a-z0-9]{1,8}$/.test(extensao) ? extensao : ".bin";
  const inputPath = path.join(tmpDir, "input" + extensaoSegura);
  const outputPath = path.join(tmpDir, "output.m4a");

  try {
    await fs.writeFile(inputPath, buffer);
    const ffmpegBinaryPath = await getFfmpegBinaryPath();

    await new Promise<void>((resolve, reject) => {
      const ffmpeg = spawn(ffmpegBinaryPath, [
        "-hide_banner",
        "-loglevel", "error",
        "-i", inputPath,
        "-vn",
        "-map", "0:a:0",
        "-ac", "1",
        "-ar", "44100",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        "-f", "mp4",
        "-y", outputPath,
      ]);

      let stderr = "";
      ffmpeg.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      ffmpeg.on("error", reject);
      ffmpeg.on("close", (code) => {
        if (code === 0) return resolve();
        reject(new Error(
          `Falha ao converter áudio para M4A. Código: ${code}. ${stderr.slice(-1000)}`
        ));
      });
    });

    const convertidoBuffer = await fs.readFile(outputPath);
    if (!convertidoBuffer.length) {
      throw new Error("O arquivo M4A convertido está vazio.");
    }
    return new File([convertidoBuffer], `audio-${Date.now()}.m4a`, {
      type: "audio/mp4",
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function validarAudioOggOpus(
  ffmpegBinaryPath: string,
  outputPath: string
) {
  const stderr = await new Promise<string>((resolve, reject) => {
    const ffmpeg = spawn(ffmpegBinaryPath, [
      "-hide_banner",
      "-i",
      outputPath,
      "-map",
      "0:a:0",
      "-f",
      "null",
      "-",
    ]);

    let output = "";

    ffmpeg.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });

    ffmpeg.on("error", (error) => {
      reject(error);
    });

    ffmpeg.on("close", (code) => {
      if (code === 0) {
        resolve(output);
        return;
      }

      reject(
        new Error(
          `Falha ao validar mensagem de voz OGG/Opus. Código: ${code}. Detalhes: ${output}`
        )
      );
    });
  });

  const codecValido = /Audio:\s+opus\b/i.test(stderr);
  const taxaValida = /48000\s+Hz/i.test(stderr);
  const canaisValidos = /\bmono\b/i.test(stderr);
  const inicioMatch = stderr.match(/start:\s*(-?\d+(?:\.\d+)?)/i);
  const inicioSegundos = inicioMatch ? Number(inicioMatch[1]) : null;

  if (!codecValido || !taxaValida || !canaisValidos) {
    throw new Error(
      "A mensagem de voz convertida não está no padrão OGG/Opus mono 48 kHz."
    );
  }

  if (
    inicioSegundos !== null &&
    Number.isFinite(inicioSegundos) &&
    inicioSegundos < -0.001
  ) {
    throw new Error(
      `A mensagem de voz convertida ficou com timestamp inicial negativo (${inicioSegundos}s).`
    );
  }

  const stats = await fs.stat(outputPath);

  if (!stats.size) {
    throw new Error("A mensagem de voz convertida ficou vazia.");
  }

  console.log("[MEDIA] mensagem de voz OGG/Opus validada:", {
    size: stats.size,
    codec: "opus",
    sample_rate: 48000,
    channels: 1,
    start_time: inicioSegundos,
  });
}

async function converterAudioParaOggOpus(file: File): Promise<File> {
  const buffer = Buffer.from(await file.arrayBuffer());
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crm-voice-"));
  const extensaoEntrada = path.extname(file.name || "").toLowerCase() || ".bin";
  const inputPath = path.join(tmpDir, `input${extensaoEntrada}`);
  const outputPath = path.join(tmpDir, "voice.ogg");

  try {
    await fs.writeFile(inputPath, buffer);

    const ffmpegBinaryPath = await getFfmpegBinaryPath();

    await new Promise<void>((resolve, reject) => {
      const ffmpeg = spawn(ffmpegBinaryPath, [
        "-hide_banner",
        "-fflags",
        "+genpts",
        "-i",
        inputPath,
        "-vn",
        "-map",
        "0:a:0",
        "-af",
        "aresample=async=1:first_pts=0,asetpts=N/SR/TB",
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "libopus",
        "-b:a",
        "48k",
        "-application",
        "voip",
        "-frame_duration",
        "20",
        "-mapping_family",
        "0",
        "-avoid_negative_ts",
        "make_zero",
        "-map_metadata",
        "-1",
        "-f",
        "ogg",
        "-y",
        outputPath,
      ]);

      let stderr = "";

      ffmpeg.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      ffmpeg.on("error", (error) => {
        reject(error);
      });

      ffmpeg.on("close", (code) => {
        if (code === 0) {
          resolve();
          return;
        }

        reject(
          new Error(
            `Falha ao converter mensagem de voz para OGG/Opus. Código: ${code}. Detalhes: ${stderr}`
          )
        );
      });
    });

    await validarAudioOggOpus(ffmpegBinaryPath, outputPath);

    const convertidoBuffer = await fs.readFile(outputPath);

    return new File([convertidoBuffer], `voice-${Date.now()}.ogg`, {
      type: "audio/ogg; codecs=opus",
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function prepararArquivoParaUpload(
  file: File,
  enviarComoMensagemVoz = false
): Promise<File> {
  if (enviarComoMensagemVoz) {
    return await converterAudioParaOggOpus(file);
  }

  if (file.type === "audio/webm" || file.name.toLowerCase().endsWith(".webm")) {
    return await converterAudioParaM4a(file);
  }

  return file;
}

export async function POST(request: Request) {
  const resultado = await getUsuarioContexto();

  if (!resultado.ok) {
    return NextResponse.json(
      { ok: false, error: resultado.error },
      { status: resultado.status }
    );
  }

  const { usuario } = resultado;

  if (!(await podeEnviarMensagens(usuario))) {
    return NextResponse.json(
      { ok: false, error: "Sem permissão para enviar mensagens" },
      { status: 403 }
    );
  }

  if (!(await podeEnviarMidia(usuario))) {
    return NextResponse.json(
      { ok: false, error: "Sem permissão para enviar mídias e arquivos" },
      { status: 403 }
    );
  }

  try {
    const formData = await request.formData();

    const conversaId = String(formData.get("conversa_id") || "");
    const legenda = String(formData.get("caption") || "").trim();
    const enviarComoMensagemVoz =
      String(formData.get("voice") || "").trim().toLowerCase() === "true";
    const file = formData.get("file");

    if (!conversaId) {
      return NextResponse.json(
        { ok: false, error: "conversa_id é obrigatório" },
        { status: 400 }
      );
    }

    if (!(file instanceof File)) {
      return NextResponse.json(
        { ok: false, error: "Arquivo é obrigatório" },
        { status: 400 }
      );
    }

    // Roteamento por canal antes do pipeline de upload do WhatsApp.
    // Permissões globais de mensagens e mídias já foram verificadas.
    const { data: canalConversa } = await supabaseAdmin.from("conversas")
      .select("canal").eq("id", conversaId).eq("empresa_id", usuario.empresa_id).maybeSingle();
    if (canalConversa?.canal === "instagram") {
      // MP3 e gravações do navegador (.webm/Opus) não são anexos de áudio
      // aceitos pelo Instagram; converter somente neste canal para M4A/AAC.
      const tipoOriginal = file.type.split(";")[0].trim().toLowerCase();
      const ehAudioInstagram = tipoOriginal.startsWith("audio/") ||
        (!tipoOriginal && /\.(mp3|webm|ogg|oga|opus|wav|aac|m4a)$/i.test(file.name));
      if (enviarComoMensagemVoz && !ehAudioInstagram) {
        return NextResponse.json(
          { ok: false, error: "A gravação deve conter um arquivo de áudio." },
          { status: 400 }
        );
      }

      let arquivoInstagram = file;
      if (ehAudioInstagram) {
        if (!file.size || file.size > 4_200_000) {
          return NextResponse.json(
            { ok: false, error: "Áudios do Instagram devem ter até 4,2 MB antes da conversão." },
            { status: 413 }
          );
        }
        try {
          arquivoInstagram = await converterAudioParaM4a(file);
        } catch (error) {
          console.error("[INSTAGRAM AUDIO] Conversão para M4A/AAC falhou:", error);
          return NextResponse.json(
            { ok: false, error: "Não foi possível converter este áudio para M4A/AAC. Verifique se o arquivo está íntegro." },
            { status: 422 }
          );
        }
      }

      const resultado = await enviarMidiaAtendimentoInstagram({
        empresaId: usuario.empresa_id!,
        conversaId, remetenteId: usuario.id, arquivo: arquivoInstagram, legenda,
      });
      return NextResponse.json(resultado, { status: resultado.ok ? 200 : resultado.status });
    }

    if (
      enviarComoMensagemVoz &&
      !file.type.toLowerCase().startsWith("audio/")
    ) {
      return NextResponse.json(
        { ok: false, error: "Mensagem de voz precisa ser um arquivo de áudio" },
        { status: 400 }
      );
    }

    const arquivoPreparado = await prepararArquivoParaUpload(
      file,
      enviarComoMensagemVoz
    );

    console.log("[MEDIA] arquivo original:", {
      nome: file.name,
      type: file.type,
      size: file.size,
    });

    console.log("[MEDIA] arquivo preparado:", {
      nome: arquivoPreparado.name,
      type: arquivoPreparado.type,
      size: arquivoPreparado.size,
    });

    const mimeType = arquivoPreparado.type || "application/octet-stream";
    const tipoMensagem = detectarTipoMensagemPorMime(mimeType);

    if (enviarComoMensagemVoz && tipoMensagem !== "audio") {
      return NextResponse.json(
        { ok: false, error: "Não foi possível preparar a mensagem de voz" },
        { status: 400 }
      );
    }

    const { data: conversa, error: conversaError } = await supabaseAdmin
      .from("conversas")
      .select(
        "id, empresa_id, setor_id, escopo_fila, responsavel_id, bot_ativo, status, origem_atendimento, historico_importado, contato_id, integracao_whatsapp_id"
      )
      .eq("id", conversaId)
      .maybeSingle<ConversaAcesso>();

    if (conversaError) {
      return NextResponse.json(
        { ok: false, error: conversaError.message },
        { status: 500 }
      );
    }

    if (!conversa) {
      return NextResponse.json(
        { ok: false, error: "Conversa não encontrada" },
        { status: 404 }
      );
    }

    if (!(await usuarioPodeAcessarConversa(usuario, conversa))) {
      return NextResponse.json(
        { ok: false, error: "Você não pode enviar mensagem nesta conversa" },
        { status: 403 }
      );
    }

    if (
      conversa.status === "fila" ||
      conversa.responsavel_id !== usuario.id
    ) {
      return NextResponse.json(
        { ok: false, error: "Assuma a conversa antes de enviar mensagens" },
        { status: 403 }
      );
    }

    if (isConversaHistoricoImportado(conversa)) {
      return NextResponse.json(
        { ok: false, error: CONVERSA_HISTORICO_IMPORTADO_MENSAGEM },
        { status: 400 }
      );
    }

    if (!conversa.contato_id) {
      return NextResponse.json(
        { ok: false, error: "A conversa não possui contato vinculado" },
        { status: 400 }
      );
    }

    if (!conversa.integracao_whatsapp_id) {
      return NextResponse.json(
        {
          ok: false,
          error: "A conversa não possui integração WhatsApp vinculada",
        },
        { status: 400 }
      );
    }

    const { data: contato, error: contatoError } = await supabaseAdmin
      .from("contatos")
      .select("id, telefone")
      .eq("id", conversa.contato_id)
      .maybeSingle();

    if (contatoError) {
      return NextResponse.json(
        { ok: false, error: contatoError.message },
        { status: 500 }
      );
    }

    if (!contato?.telefone) {
      return NextResponse.json(
        { ok: false, error: "Contato sem telefone válido" },
        { status: 400 }
      );
    }

    const { data: integracao, error: integracaoError } = await supabaseAdmin
      .from("integracoes_whatsapp")
      .select("id, status, phone_number_id, token_ref, config_json")
      .eq("id", conversa.integracao_whatsapp_id)
      .maybeSingle();

    if (integracaoError) {
      return NextResponse.json(
        { ok: false, error: integracaoError.message },
        { status: 500 }
      );
    }

    if (!integracao) {
      return NextResponse.json(
        { ok: false, error: "Integração WhatsApp não encontrada" },
        { status: 404 }
      );
    }

    if (integracao.status !== "ativa") {
      return NextResponse.json(
        { ok: false, error: "A integração WhatsApp está inativa" },
        { status: 400 }
      );
    }

    const janela24h = await canSendFreeformWhatsAppMessage({
      conversaId,
    });

    if (!janela24h.podeEnviarMensagemLivre) {
      return NextResponse.json(
        {
          ok: false,
          error: janela24h.motivoBloqueio,
          janela_24h: janela24h,
        },
        { status: 400 }
      );
    }

    const phoneNumberId =
      integracao.phone_number_id || process.env.WHATSAPP_PHONE_NUMBER_ID || "";

    const accessToken = getWhatsAppAccessToken(integracao);

    if (!phoneNumberId || !accessToken) {
      return NextResponse.json(
        { ok: false, error: "Configuração do WhatsApp incompleta" },
        { status: 500 }
      );
    }

    const uploadResult = await uploadWhatsAppMedia({
      phoneNumberId,
      accessToken,
      file: arquivoPreparado,
    });

    if (!uploadResult.ok || !uploadResult.mediaId) {
      return NextResponse.json(
        {
          ok: false,
          error: "Falha ao subir mídia para o WhatsApp",
          detalhes: uploadResult.error,
          retorno_meta: uploadResult.raw,
        },
        { status: 502 }
      );
    }

    const assinaturaWhatsapp = normalizarAssinaturaWhatsapp(
      usuario.assinatura_whatsapp
    );
    const suportaLegenda = midiaSuportaLegenda(tipoMensagem);
    const legendaFinal = suportaLegenda
      ? aplicarAssinaturaWhatsapp(legenda, assinaturaWhatsapp)
      : legenda;
    const assinaturaAplicada = Boolean(
      suportaLegenda && legendaFinal && assinaturaWhatsapp
    );

    const sendResult = await sendWhatsAppMediaMessage({
      phoneNumberId,
      accessToken,
      to: contato.telefone,
      tipoMensagem,
      mediaId: uploadResult.mediaId,
      caption: legendaFinal || null,
      fileName: arquivoPreparado.name || null,
    });

    if (!sendResult.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: "Falha ao enviar mídia ao WhatsApp",
          detalhes: sendResult.error,
          retorno_meta: sendResult.raw,
        },
        { status: 502 }
      );
    }

    const conteudoFinal = enviarComoMensagemVoz
      ? "🎙️ Mensagem de voz"
      : legendaFinal
        ? legendaFinal
        : getConteudoPadrao(tipoMensagem, arquivoPreparado.name);

    const metadataJson = {
      tipo_original_whatsapp:
        tipoMensagem === "imagem"
          ? "image"
          : tipoMensagem === "audio"
          ? "audio"
          : tipoMensagem === "video"
          ? "video"
          : "document",
      media_id: uploadResult.mediaId,
      mime_type: mimeType,
      sha256: null,
      caption: legendaFinal || null,
      caption_original: legenda || null,
      assinatura_whatsapp:
        assinaturaAplicada
          ? {
              texto: assinaturaWhatsapp,
              aplicada: true,
            }
          : null,
      filename: arquivoPreparado.name || null,
      url: null,
      voice: enviarComoMensagemVoz && tipoMensagem === "audio",
      contacts: null,
      location: null,
      unsupported: null,
      whatsapp: {
        upload_meta: uploadResult.raw,
        envio_meta: sendResult.raw,
      },
    };

    const { data: mensagem, error: insertError } = await supabaseAdmin
      .from("mensagens")
      .insert([
        {
          empresa_id: conversa.empresa_id,
          conversa_id: conversaId,
          remetente_tipo: "usuario",
          remetente_id: usuario.id,
          conteudo: conteudoFinal,
          tipo_mensagem: tipoMensagem,
          tipo_original_meta: metadataJson.tipo_original_whatsapp,
          origem: "enviada",
          status_envio: "enviada",
          mensagem_externa_id: sendResult.messageId,
          metadata_json: metadataJson,
        },
      ])
      .select("*")
      .single();

    if (insertError) {
      return NextResponse.json(
        { ok: false, error: insertError.message },
        { status: 500 }
      );
    }

    await supabaseAdmin
      .from("conversas")
      .update({
        last_message_at: new Date().toISOString(),
      })
      .eq("id", conversaId);

    return NextResponse.json({
      ok: true,
      message: "Mídia enviada com sucesso",
      mensagem,
    });
  } catch (error) {
    console.error("[MEDIA] erro ao enviar mídia:", error);

    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Erro ao enviar mídia",
      },
      { status: 500 }
    );
  }
}
