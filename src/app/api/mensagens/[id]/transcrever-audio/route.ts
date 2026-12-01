import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  transcreverAudioComIA,
  OpenAITranscriptionAuthenticationError,
} from "@/lib/ia/transcrever-audio";
import {
  baixarAudioWhatsApp,
  WhatsAppMediaAuthenticationError,
} from "@/lib/whatsapp/baixar-audio-whatsapp";
import { getUsuarioBasico } from "@/lib/auth/get-usuario-contexto";
import { getWhatsAppMediaAccessToken } from "@/lib/whatsapp/access-token";
import { podeTranscreverAudio } from "@/lib/auth/authorization";
import { baixarAudioInstagram } from "@/lib/instagram/audio";

const supabaseAdmin = getSupabaseAdmin();

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const contexto = await getUsuarioBasico();

    if (!contexto.ok) {
      return NextResponse.json(
        { error: contexto.error },
        { status: contexto.status }
      );
    }

    if (!contexto.usuario.empresa_id) {
      return NextResponse.json(
        { error: "Usuário sem empresa vinculada." },
        { status: 400 }
      );
    }

    const { id: mensagemId } = await context.params;

    const { data: mensagem, error } = await supabaseAdmin
      .from("mensagens")
      .select(
        "id, empresa_id, conversa_id, tipo_mensagem, conteudo, metadata_json"
      )
      .eq("id", mensagemId)
      .eq("empresa_id", contexto.usuario.empresa_id)
      .maybeSingle();

    if (error || !mensagem) {
      return NextResponse.json(
        { error: "Mensagem não encontrada." },
        { status: 404 }
      );
    }

    if (mensagem.tipo_mensagem !== "audio") {
      return NextResponse.json(
        { error: "Esta mensagem não é um áudio." },
        { status: 400 }
      );
    }

    const transcricaoExistente =
      mensagem.metadata_json?.transcricao_audio?.trim();

    if (transcricaoExistente) {
      return NextResponse.json({
        ok: true,
        transcricao: transcricaoExistente,
        jaExistia: true,
      });
    }

    if (!(await podeTranscreverAudio(contexto.usuario))) {
      return NextResponse.json(
        { error: "Sem permissão para gerar transcrição de áudio." },
        { status: 403 }
      );
    }

    const mediaId = mensagem.metadata_json?.media_id;

    const { data: conversa } = await supabaseAdmin
      .from("conversas")
      .select("canal,integracao_whatsapp_id,integracao_instagram_id")
      .eq("id", mensagem.conversa_id)
      .eq("empresa_id", contexto.usuario.empresa_id)
      .maybeSingle();

    let audioBuffer: Buffer;
    let fileName: string;
    if (conversa?.canal === "instagram") {
      if (!conversa.integracao_instagram_id) {
        return NextResponse.json({error:"Integração Instagram não encontrada."},{status:400});
      }
      const url = String(mensagem.metadata_json?.url || mensagem.conteudo || "");
      const audio = await baixarAudioInstagram(url,conversa.integracao_instagram_id);
      audioBuffer = audio.buffer;
      fileName = audio.fileName;
    } else {
      if (!mediaId) {
        return NextResponse.json({ error: "Áudio sem media_id para transcrição." }, { status: 400 });
      }
      const { data: integracao } = conversa?.integracao_whatsapp_id
        ? await supabaseAdmin
            .from("integracoes_whatsapp")
            .select("token_ref, config_json, phone_number_id, status")
            .eq("id", conversa.integracao_whatsapp_id)
            .eq("empresa_id", contexto.usuario.empresa_id)
            .maybeSingle()
        : { data: null };
      audioBuffer = await baixarAudioWhatsApp(
        mediaId, integracao ? getWhatsAppMediaAccessToken(integracao) : null
      );
      fileName = mensagem.metadata_json?.filename || "audio.ogg";
    }

    const transcricao = await transcreverAudioComIA({
      audioBuffer,
      fileName,
      empresaId: mensagem.empresa_id,
      metadata: {
        origem_evento: "transcricao_manual",
        canal: conversa?.canal === "instagram" ? "instagram" : "whatsapp",
        mensagem_id: mensagem.id, media_id: mediaId || null,
      },
    });

    const metadataAtual = mensagem.metadata_json || {};

    const { error: updateError } = await supabaseAdmin
      .from("mensagens")
      .update({
        conteudo: conversa?.canal === "instagram" ? mensagem.conteudo
          : (transcricao || mensagem.conteudo || "🎵 Áudio recebido"),
        metadata_json: {
          ...metadataAtual,
          transcricao_audio: transcricao || null,
          transcricao_modelo: "gpt-4o-mini-transcribe",
          transcricao_manual: true,
          transcricao_manual_em: new Date().toISOString(),
        },
        updated_at: new Date().toISOString(),
      })
      .eq("id", mensagemId);

    if (updateError) {
      return NextResponse.json(
        { error: "Erro ao salvar transcrição." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      transcricao,
      jaExistia: false,
    });
  } catch (error: unknown) {
    const erroCredencial =
      error instanceof WhatsAppMediaAuthenticationError ||
      error instanceof OpenAITranscriptionAuthenticationError;
    if (erroCredencial) {
      console.warn("[TRANSCRICAO AUDIO] Falha de autenticacao no provedor:", {
        origem: error instanceof WhatsAppMediaAuthenticationError ? "meta_midia" : "openai",
      });
    } else {
      console.error("[TRANSCRICAO AUDIO] Erro:", error);
    }

    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Erro ao transcrever áudio.",
        codigo: erroCredencial
          ? error instanceof WhatsAppMediaAuthenticationError
            ? error.code
            : "OPENAI_TRANSCRIPTION_AUTH"
          : undefined,
      },
      { status: erroCredencial ? 503 : 500 }
    );
  }
}
