import assert from "node:assert/strict";
import test from "node:test";
import { deveAplicarPagamentoAprovadoProsperityPay } from "../src/lib/prosperity-pay/payment-event-routing.ts";

test("compra avulsa no Prosperity Pay aciona crédito de tokens", () => {
  for (const motivo of ["purchase", "one_time", "subscription_initial", null, undefined, ""]) {
    assert.equal(deveAplicarPagamentoAprovadoProsperityPay(motivo), true);
  }
});

test("renovação recorrente é tratada pelo pipeline de assinaturas, sem duplicar crédito", () => {
  for (const motivo of ["subscription_renewal", "subscription_change", "addon_purchase"]) {
    assert.equal(deveAplicarPagamentoAprovadoProsperityPay(motivo), false);
  }
});
