// Helpers puros compartilhados pelos blocos nativos de agendamento no Direct.
export type HorarioListaInstagram = { hora_label: string; inicio_at: string };

export function listaHorariosInstagram(slots: Array<Pick<HorarioListaInstagram, "hora_label">>) {
  return slots.slice(0, 10).map((slot, i) =>
    (i + 1) + " - " + slot.hora_label
  ).join("\n");
}

export function variaveisHorarioInstagram(
  slot: Pick<HorarioListaInstagram, "inicio_at">,
  timezone = "America/Sao_Paulo",
) {
  const inicio = new Date(slot.inicio_at);
  if (Number.isNaN(inicio.getTime())) throw new Error("Horário de agenda inválido.");
  const data = inicio.toLocaleDateString("pt-BR", { timeZone: timezone });
  const hora = inicio.toLocaleTimeString("pt-BR", {
    timeZone: timezone, hour: "2-digit", minute: "2-digit",
  });
  return {
    agenda_data: data,
    agenda_data_nova: data,
    agenda_hora: hora,
    agenda_hora_nova: hora,
  };
}
