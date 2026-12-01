import assert from "node:assert/strict";
import test from "node:test";
import { escolherGatilhoInstagram, type GatilhoComStory } from "../src/lib/instagram/story-gatilhos.ts";

const integracaoId = "instagram-a";
const storyId = "18098156984168833";
const gatilhos: GatilhoComStory[] = [
  { fluxo_id:"proeduc",tipo_gatilho:"palavra_chave",valor:"teste",
    condicao:"contem",instagram_story_id:null },
  { fluxo_id:"tyeste",tipo_gatilho:"palavra_chave",valor:"rifa",
    condicao:"contem",instagram_story_id:storyId,instagram_integracao_id:integracaoId },
  { fluxo_id:"todos",tipo_gatilho:"palavra_chave",valor:"",
    condicao:"contem",instagram_story_id:"*",instagram_integracao_id:integracaoId },
];

test("resposta ao Story específico sobrepõe palavra-chave de outro fluxo", () => {
  const match = escolherGatilhoInstagram(gatilhos,{
    texto:"Teste",integracaoId,storyId,
  });
  assert.equal(match?.gatilho.fluxo_id,"tyeste");
  assert.equal(match?.prioridade,"story");
});

test("gatilho de Story ignora a palavra-chave e aceita mensagem vazia", () => {
  for (const texto of ["Qualquer coisa","Rifa",""]) {
    assert.equal(escolherGatilhoInstagram(gatilhos,{
      texto,integracaoId,storyId,
    })?.gatilho.fluxo_id,"tyeste");
  }
});

test("Story específico tem prioridade sobre a regra de qualquer Story", () => {
  assert.equal(escolherGatilhoInstagram([...gatilhos].reverse(),{
    texto:"Teste",integracaoId,storyIds:[storyId],
  })?.gatilho.fluxo_id,"tyeste");
});

test("Story sem regra específica executa apenas o gatilho geral de Stories", () => {
  const match = escolherGatilhoInstagram(gatilhos,{
    texto:"Teste",integracaoId,storyId:"story-sem-regra",
  });
  assert.equal(match?.gatilho.fluxo_id,"todos");
  assert.equal(match?.prioridade,"story_geral");
});

test("mensagem pelo Direct não aciona gatilho de Story", () => {
  const match = escolherGatilhoInstagram(gatilhos,{
    texto:"Teste",integracaoId,
  });
  assert.equal(match?.gatilho.fluxo_id,"proeduc");
  assert.equal(match?.prioridade,"palavra");
});

test("Story de outra integração não aciona fluxo de conta diferente", () => {
  const match = escolherGatilhoInstagram(gatilhos,{
    texto:"Teste",integracaoId:"instagram-b",storyId,
  });
  assert.equal(match?.gatilho.fluxo_id,"proeduc");
});
