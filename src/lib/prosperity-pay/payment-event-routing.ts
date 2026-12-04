/** Compras avulsas precisam passar pela aplicação de crédito antes do ACK do webhook. */
export function deveAplicarPagamentoAprovadoProsperityPay(
  billingReason: string | null | undefined,
): boolean {
  const motivo = String(billingReason || "").trim().toLowerCase();

  return (
    !motivo ||
    motivo === "one_time" ||
    motivo === "purchase" ||
    motivo === "subscription_initial"
  );
}
