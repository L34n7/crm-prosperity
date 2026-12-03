import test from "node:test";
import assert from "node:assert/strict";
import { extrairTextoClassificavel } from "../src/lib/leads/conteudo-classificavel.ts";

test("não classifica marcadores genéricos de mídia", () => {
  for (const [tipo_mensagem, conteudo] of [
    ["imagem", "📷 Imagem"], ["audio", "🎤 Áudio"], ["audio", "🎵 Áudio recebido"],
    ["video", "🎥 Vídeo"], ["unsupported", "⚠️ Mensagem não suportada pela API do WhatsApp"],
    ["imagem", "[Imagem]"], ["documento", "[documento]"], ["audio", ""],
  ]) assert.equal(extrairTextoClassificavel({ tipo_mensagem, conteudo }), "", String(conteudo));
});

test("descarta nomes de arquivos e URLs de armazenamento de mídia", () => {
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "documento", conteudo: "📄 Documento: Comprovante.pdf" }), "");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "audio", conteudo: "https://cdn.exemplo.com/audios/123.ogg" }), "");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "texto", conteudo: "https://loja.exemplo.com/oferta" }), "https://loja.exemplo.com/oferta");
});

test("preserva legendas comerciais e transcrições de áudio", () => {
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "imagem", conteudo: "Quanto custa esse tênis?" }), "Quanto custa esse tênis?");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "imagem", conteudo: "📷 Imagem", metadata_json: { caption: "Gostei daquele. Tem no 37?" } }), "Gostei daquele. Tem no 37?");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "imagem", conteudo: "📷 Imagem: Quero comprar" }), "Quero comprar");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "audio", conteudo: "🎤 Áudio", metadata_json: { transcricao_audio: "Quero dois pares" } }), "Quero dois pares");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "audio", conteudo: "Preciso do número 37", metadata_json: { transcricao_audio: null } }), "Preciso do número 37");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "documento", conteudo: "📄 Documento: Nota.pdf", metadata_json: { caption: "Segue o documento solicitado" } }), "Segue o documento solicitado");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "video", conteudo: "🎥 Vídeo", metadata_json: { legenda: "Qual o preço do modelo?" } }), "Qual o preço do modelo?");
});

test("não cria texto comercial a partir de metadados de arquivo", () => {
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "imagem", conteudo: "📷 Imagem", metadata_json: { filename: "pedido-pago.jpg", media_id: "999" } }), "");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "audio", conteudo: "🎤 Áudio", metadata_json: { transcricao_audio: "" } }), "");
  assert.equal(extrairTextoClassificavel({ tipo_mensagem: "texto", conteudo: "Oi, tudo bem?" }), "Oi, tudo bem?");
});
