import assert from "node:assert/strict";
import test from "node:test";
import { classificarCargaWebhookWhatsapp } from "../src/lib/whatsapp/webhook-queue.ts";

test("status puro usa carga bulk",()=>assert.equal(classificarCargaWebhookWhatsapp({incomingStatuses:20}),"bulk"));
test("mensagem recebida prevalece como realtime em evento misto",()=>assert.equal(classificarCargaWebhookWhatsapp({incomingMessages:1,incomingStatuses:20}),"realtime"));
test("coexistencia e administrativo usam carga normal",()=>assert.equal(classificarCargaWebhookWhatsapp({coexistenceTotal:4}),"normal"));
