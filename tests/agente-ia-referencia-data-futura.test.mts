import assert from "node:assert/strict";
import test from "node:test";
import {
  inferirPeriodoFuturo, hojeNaZona,
  orientacaoTemporalDoBackend, protegerAnoFuturoNaResposta,
} from "../src/lib/agentes-ia/referencia-data-futura.ts";
import { interpretarDataHorarioAgenda } from "../src/lib/agendas/agenda-service-core.ts";

const agora = new Date("2026-12-07T19:00:00.000Z");
const fuso = "America/Fortaleza";

test("mês passado sem ano avança para o próximo ano", () => {
  assert.equal(hojeNaZona(fuso, agora), "2026-12-07");
  assert.deepEqual(inferirPeriodoFuturo("quero reservar de 10/05 a 12/05 um casal", fuso, agora), {
    inicio: "2027-05-10", fim: "2027-05-12", mesReferencia: 5, anoReferencia: 2027,
  });
  assert.deepEqual(inferirPeriodoFuturo("20 a 24 de junho", fuso, agora), {
    inicio: "2027-06-20", fim: "2027-06-24", mesReferencia: 6, anoReferencia: 2027,
  });
});

test("meses sozinhos selecionam a próxima ocorrência futura", () => {
  for (const [mes, esperado] of [
    ["janeiro", "2027-01-01"], ["março", "2027-03-01"],
    ["abril", "2027-04-01"], ["junho", "2027-06-01"],
    ["julho", "2027-07-01"], ["dezembro", "2026-12-07"],
  ]) {
    assert.equal(inferirPeriodoFuturo("pretendo viajar em " + mes, fuso, agora)?.inicio, esperado);
  }
});

test("data futura neste ano e travessia de ano preservadas", () => {
  assert.equal(inferirPeriodoFuturo("10/12 a 12/12", fuso, agora)?.inicio, "2026-12-10");
  const virada = inferirPeriodoFuturo("30/12 a 02/01", fuso, agora);
  assert.equal(virada?.inicio, "2026-12-30");
  assert.equal(virada?.fim, "2027-01-02");
  assert.equal(inferirPeriodoFuturo("05/12", fuso, agora)?.inicio, "2027-12-05");
  assert.equal(inferirPeriodoFuturo("29/02", fuso, agora)?.inicio, "2028-02-29");
});

test("ano explicitamente informado nunca é reinterpretado", () => {
  assert.equal(inferirPeriodoFuturo("10/05/2026 a 12/05/2026", fuso, agora), null);
  assert.equal(inferirPeriodoFuturo("maio de 2026", fuso, agora), null);
  assert.equal(inferirPeriodoFuturo("maio de 2028", fuso, agora), null);
  assert.equal(inferirPeriodoFuturo("10/05/27", fuso, agora), null);
});

test("regra global informa data atual e período da solicitação", () => {
  const aviso = orientacaoTemporalDoBackend("10/05 a 12/05", fuso, agora);
  assert.match(aviso, /07\/12\/2026/);
  assert.match(aviso, /10\/05\/2027 até 12\/05\/2027/);
  assert.match(aviso, /Não pergunte nem sugira ano passado/);
});

test("última proteção evita ano anterior em resposta de reserva sem ano", () => {
  const resposta = protegerAnoFuturoNaResposta(
    ["Você se refere a maio de 2026?", "A entrada seria 10/05/2026."],
    "Quero 10/05 a 12/05", fuso, agora,
  );
  assert.deepEqual(resposta, [
    "Considerei o período de 10/05/2027 a 12/05/2027, a próxima ocorrência futura. Se desejar outro ano, é só me informar.",
    "A entrada seria 10/05/2027.",
  ]);
  assert.deepEqual(
    protegerAnoFuturoNaResposta(["maio de 2026"], "Quero maio de 2026", fuso, agora),
    ["maio de 2026"],
  );
});

test("agenda central interpreta datas sem ano como futuras", () => {
  const resultado = interpretarDataHorarioAgenda("10/05", "America/Fortaleza");
  assert.match(String(resultado.data), /^\d{4}-05-10$/);
  assert.equal(resultado.data_invalida_motivo, null);
});
