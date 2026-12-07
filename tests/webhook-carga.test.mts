import assert from "node:assert/strict";
import test from "node:test";
import { classificarCargaWebhookWhatsapp } from "../src/lib/whatsapp/webhook-queue.ts";

test("isola status puros de disparo na carga bulk", () => {
  assert.equal(classificarCargaWebhookWhatsapp({ incomingStatuses: 8 }), "bulk");
});

test("mensagem recebida sempre prevalece como realtime mesmo em webhook misto", () => {
  assert.equal(classificarCargaWebhookWhatsapp({ incomingMessages: 1, incomingStatuses: 20 }), "realtime");
});

test("coexistencia e eventos administrativos ficam na carga normal", () => {
  assert.equal(classificarCargaWebhookWhatsapp({ coexistenceTotal: 5 }), "normal");
  assert.equal(classificarCargaWebhookWhatsapp({}), "normal");
});
