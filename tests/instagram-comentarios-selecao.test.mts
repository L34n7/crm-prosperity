import test from "node:test";
import assert from "node:assert/strict";
import {
  escolherRegraComentarioInstagram, correspondeComentarioInstagram,
} from "../src/lib/instagram/comentarios-selecao.ts";

const regras = [
  { id: "global", condicao: "qualquer", termo: "", instagram_media_id: null },
  { id: "post", condicao: "contem", termo: "preço", instagram_media_id: "post-1" },
  { id: "post-exato", condicao: "exata", termo: "PREÇO", instagram_media_id: "post-1" },
  { id: "reel", condicao: "qualquer", termo: "", instagram_media_id: "reel-2" },
];

test("comentário no post específico supera regra para qualquer publicação", () => {
  assert.equal(escolherRegraComentarioInstagram(regras, "preço do produto", "post-1")?.id, "post");
});
test("palavra exata tem prioridade dentro do mesmo post", () => {
  assert.equal(escolherRegraComentarioInstagram(regras, "Preço", "post-1")?.id, "post-exato");
});
test("comentário em outro post aciona somente regra geral", () => {
  assert.equal(escolherRegraComentarioInstagram(regras, "PREÇO", "outra-midia")?.id, "global");
});
test("reel selecionado usa regra de qualquer comentário", () => {
  assert.equal(escolherRegraComentarioInstagram(regras, "Quero saber", "reel-2")?.id, "reel");
});
test("sem identificação da mídia, nunca aciona regra específica", () => {
  assert.equal(escolherRegraComentarioInstagram(regras, "Preço", null)?.id, "global");
});
test("acentos e maiúsculas não afetam correspondência", () => {
  assert.equal(correspondeComentarioInstagram({condicao:"contem",termo:"promoção"}, "PROMOCAO hoje"), true);
});
test("palavra-chave inexistente não gera resposta", () => {
  assert.equal(escolherRegraComentarioInstagram(
    regras.filter(r => r.id !== "global"), "olá", "post-1"), null);
});
