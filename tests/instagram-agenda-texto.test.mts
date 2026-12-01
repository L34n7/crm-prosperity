import assert from "node:assert/strict";
import test from "node:test";
import { listaHorariosInstagram, variaveisHorarioInstagram } from "../src/lib/instagram/agenda-texto.ts";

test("Instagram lista somente as horas, sem dia e duração do compromisso", () => {
  assert.equal(listaHorariosInstagram([
    { hora_label: "08:00" }, { hora_label: "09:30" },
  ]), "1 - 08:00\n2 - 09:30");
});

test("Aliases de data e hora nova são equivalentes aos do WhatsApp", () => {
  assert.deepEqual(variaveisHorarioInstagram({
    inicio_at: "2026-12-02T11:00:00.000Z",
  }), {
    agenda_data: "02/12/2026",
    agenda_data_nova: "02/12/2026",
    agenda_hora: "08:00",
    agenda_hora_nova: "08:00",
  });
});
