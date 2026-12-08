import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const runtime = readFileSync(new URL("../src/lib/agentes-ia/runtime-v3.ts", import.meta.url), "utf8");
const emissor = readFileSync(new URL("../src/lib/agentes-ia/canal-envio.ts", import.meta.url), "utf8");

test("o runtime da IA envia pelo canal da conversa, e não direto pelo WhatsApp", () => {
  const inicio = runtime.indexOf("async function enviarMensagemAgente(");
  const fim = runtime.indexOf("async function enviarMensagensAgente(", inicio);
  assert.ok(inicio !== -1 && fim > inicio);
  const trecho = runtime.slice(inicio, fim);
  assert.match(trecho, /await enviarTextoCanalAgente\(/);
  assert.doesNotMatch(trecho, /sendWhatsAppTextMessage|Conversa sem integração WhatsApp/);
});

test("o adaptador de resposta distingue WhatsApp de Instagram Direct", () => {
  assert.match(emissor, /if\(conversa\.canal==="instagram"\)/);
  assert.match(emissor, /await enviarMensagemInstagram\(/);
  assert.match(emissor, /await sendWhatsAppTextMessage\(/);
});

test("o processamento da IA valida o escopo explicitamente habilitado do Instagram", () => {
  assert.match(runtime, /agente\.integracoes_instagram_ids\.includes\(conversa\.integracao_instagram_id\)/);
});


test("a mensagem de transferência é enviada antes de entregar a conversa ao humano", () => {
  const inicio = runtime.indexOf('if (nome === "transferir_humano")');
  const fim = runtime.indexOf("return { ok: false, error: \"Ferramenta não suportada.\" };", inicio);
  assert.ok(inicio !== -1 && fim > inicio);
  const trecho = runtime.slice(inicio, fim);
  const envio = trecho.indexOf("await enviarMensagemAgente({");
  const transferencia = trecho.indexOf('.from("conversas")', envio);
  const update = trecho.indexOf(".update({", transferencia);
  assert.ok(envio !== -1 && transferencia > envio && update > transferencia);
  assert.match(trecho, /mensagemClienteEnviada = true/);
  assert.doesNotMatch(
    trecho.slice(update),
    /await enviarMensagemAgente\(\{[\s\S]*?texto: mensagemCliente/,
  );
});
