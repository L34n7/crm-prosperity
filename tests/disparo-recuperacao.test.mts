import assert from "node:assert/strict";
import test from "node:test";
import { deveRecuperarEncadeamentoDisparo, tentativaPublicacaoRecuperacaoDisparo, monitoramentoDisparoAtivo, monitoramentoDisparoVencido, proximoMonitoramentoDisparo, mesmoMonitoramentoDisparo } from "../src/lib/whatsapp/disparo-recuperacao.ts";

const agora = Date.parse("2026-12-05T20:35:00Z");
const antigo = "2026-12-05T20:24:00Z";
const item = {
  status: "pendente", tentativas: 0, max_tentativas: 3, message_id: null,
  qstash_message_id: "msg_exemplo", qstash_publicado_at: antigo,
  next_attempt_at: antigo, created_at: antigo,
};

test("recupera cabeça publicada e esquecida pelo QStash", () => {
  assert.equal(deveRecuperarEncadeamentoDisparo(item, agora), true);
});
test("recupera encadeamento sem publicação inicial", () => {
  assert.equal(deveRecuperarEncadeamentoDisparo({ ...item, qstash_message_id: "chain_pending", qstash_publicado_at: null }, agora), true);
});
test("não recupera item recém-publicado, futuro, ou sem QStash", () => {
  assert.equal(deveRecuperarEncadeamentoDisparo({ ...item, qstash_publicado_at: "2026-12-05T20:34:00Z" }, agora), false);
  assert.equal(deveRecuperarEncadeamentoDisparo({ ...item, next_attempt_at: "2026-12-05T20:40:00Z" }, agora), false);
  assert.equal(deveRecuperarEncadeamentoDisparo({ ...item, qstash_message_id: null }, agora), false);
});
test("recupera item pendente já tentado quando ainda há tentativas disponíveis", () => {
  assert.equal(deveRecuperarEncadeamentoDisparo({ ...item, tentativas: 1 }, agora), true);
  assert.equal(deveRecuperarEncadeamentoDisparo({ ...item, tentativas: 3 }, agora), false);
});
test("não recupera itens enviados, cancelados ou em processamento", () => {
  for (const status of ["enviado", "falha", "cancelado", "processando"]) {
    assert.equal(deveRecuperarEncadeamentoDisparo({ ...item, status }, agora), false);
  }
  assert.equal(deveRecuperarEncadeamentoDisparo({ ...item, message_id: "wamid.exemplo" }, agora), false);
});
test("deduplicação da recuperação é estável na janela e muda na seguinte", () => {
  assert.equal(tentativaPublicacaoRecuperacaoDisparo(agora), tentativaPublicacaoRecuperacaoDisparo(agora + 1000));
  assert.notEqual(tentativaPublicacaoRecuperacaoDisparo(agora), tentativaPublicacaoRecuperacaoDisparo(agora + 300000));
});

test("somente campanhas ativas no QStash mantêm o monitoramento", () => {
  for (const status of ["pendente", "enviando"]) assert.equal(monitoramentoDisparoAtivo(status, "qstash"), true);
  for (const status of ["concluida", "cancelada", "pausada_por_conta_bloqueada"]) assert.equal(monitoramentoDisparoAtivo(status, "qstash"), false);
  assert.equal(monitoramentoDisparoAtivo("enviando", "cron_fallback"), false);
});
test("cron só recupera monitoramento ausente ou vencido além da tolerância", () => {
  assert.equal(monitoramentoDisparoVencido(null, agora), true);
  assert.equal(monitoramentoDisparoVencido(new Date(agora - 120000).toISOString(), agora), true);
  assert.equal(monitoramentoDisparoVencido(new Date(agora - 119999).toISOString(), agora), false);
  assert.equal(monitoramentoDisparoVencido(proximoMonitoramentoDisparo(agora), agora), false);
});
test("próxima verificação é em cinco minutos e callbacks antigos não renovam a geração", () => {
  const devido = proximoMonitoramentoDisparo(agora);
  assert.equal(Date.parse(devido) - agora, 300000);
  assert.equal(mesmoMonitoramentoDisparo(devido.replace("Z", "+00:00"), devido), true);
  assert.equal(mesmoMonitoramentoDisparo(proximoMonitoramentoDisparo(agora + 300000), devido), false);
  assert.equal(mesmoMonitoramentoDisparo(null, devido), false);
  assert.equal(mesmoMonitoramentoDisparo(devido, "invalido"), false);
});
