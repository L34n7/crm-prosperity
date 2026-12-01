import test from "node:test";
import assert from "node:assert/strict";
import { normalizarCaminhoBinarioFfmpeg } from "../src/lib/instagram/ffmpeg-path.ts";
import { conteudoAudioInstagramParaIa } from "../src/lib/agentes-ia/conteudo-audio-instagram.ts";

test("FFmpeg: normaliza o placeholder absoluto /ROOT usado no bundle Vercel", () => {
  assert.equal(
    normalizarCaminhoBinarioFfmpeg("/ROOT/node_modules/ffmpeg-static/ffmpeg", "/var/task"),
    "/var/task/node_modules/ffmpeg-static/ffmpeg"
  );
  assert.equal(
    normalizarCaminhoBinarioFfmpeg("ROOT/node_modules/ffmpeg-static/ffmpeg", "/var/task"),
    "/var/task/node_modules/ffmpeg-static/ffmpeg"
  );
  assert.equal(
    normalizarCaminhoBinarioFfmpeg("/usr/bin/ffmpeg", "/var/task"),
    "/usr/bin/ffmpeg"
  );
});

test("Instagram: histórico da IA contém a fala transcrita, sem URL de mídia", () => {
  const resultado = conteudoAudioInstagramParaIa({
    conteudo: "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=xyz",
    tipoMensagem: "audio",
    metadataJson: { instagram:{sender_id:"123"},transcricao_audio:"Vocês usam um número próprio?" }
  });
  assert.equal(resultado,"[Transcrição do áudio recebido no Instagram: Vocês usam um número próprio?]");
  assert.ok(!resultado?.includes("lookaside."));
});

test("Instagram: áudio ainda sem transcrição não é exposto como link à IA", () => {
  const resultado = conteudoAudioInstagramParaIa({
    conteudo:"https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=xyz",
    tipoMensagem:"audio",
    metadataJson:{instagram:{sender_id:"123"}},
  });
  assert.ok(resultado?.includes("não há transcrição"));
  assert.ok(!resultado?.includes("https://"));
});

test("WhatsApp: mantém interpretação existente, sem interferir no histórico", () => {
  assert.equal(conteudoAudioInstagramParaIa({
    conteudo:"🎤 Áudio",tipoMensagem:"audio",metadataJson:{transcricao_audio:"Oi"}
  }),null);
});
