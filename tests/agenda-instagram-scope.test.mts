import assert from "node:assert/strict";
import test from "node:test";
import {
  calendarInstagramIntegrationIds, calendarSupportsInstagram,
  calendarIntegrationIds, withCalendarInstagramIntegrationIds,
  withCalendarIntegrationIds,
} from "../src/lib/agendas/integration-scope.ts";

const whatsapp = "726269fe-61d5-4397-a4c2-372abe9ebcac";
const instagram = "4b7c6ebb-10c0-408e-abe8-c5aa44b46d82";

test("Instagram não recebe calendários antigos sem seleção explícita", () => {
  const metadata = withCalendarIntegrationIds({},[whatsapp]);
  assert.equal(calendarSupportsInstagram(metadata,instagram),false);
  assert.deepEqual(calendarIntegrationIds(metadata),[whatsapp]);
});

test("escopos WhatsApp e Instagram convivem sem modificar a seleção do outro", () => {
  const metadata = withCalendarInstagramIntegrationIds(
    withCalendarIntegrationIds({},[whatsapp]),[instagram]
  );
  assert.deepEqual(calendarIntegrationIds(metadata),[whatsapp]);
  assert.deepEqual(calendarInstagramIntegrationIds(metadata),[instagram]);
  assert.equal(calendarSupportsInstagram(metadata,instagram),true);
  assert.equal(calendarSupportsInstagram(metadata,whatsapp),false);
});
