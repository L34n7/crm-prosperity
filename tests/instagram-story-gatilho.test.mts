import assert from "node:assert/strict";
import test from "node:test";
import { escolherGatilhoInstagram, type GatilhoComStory } from "../src/lib/instagram/story-gatilhos.ts";

const geral:GatilhoComStory={
  fluxo_id:"fluxo-geral",tipo_gatilho:"palavra_chave",
  valor:"quero",condicao:"exata",
};
const bolo:GatilhoComStory={
  fluxo_id:"fluxo-bolo",tipo_gatilho:"palavra_chave",
  valor:"quero",condicao:"exata",
  instagram_story_id:"story-bolo",instagram_integracao_id:"insta-A",
};
const qualquerStory:GatilhoComStory={
  fluxo_id:"fluxo-stories",tipo_gatilho:"palavra_chave",
  valor:"",condicao:"contem",instagram_story_id:"*",
  instagram_integracao_id:"insta-A",
};

test("Story do bolo com Quero inicia Bolo mesmo com regra geral anterior",()=>{
  const res=escolherGatilhoInstagram([geral,bolo],{
    texto:"Quero",storyId:"story-bolo",integracaoId:"insta-A",
  });
  assert.equal(res?.gatilho.fluxo_id,"fluxo-bolo");
  assert.equal(res?.prioridade,"story");
});
test("Quero enviado diretamente no Instagram inicia o fluxo geral",()=>{
  const res=escolherGatilhoInstagram([bolo,geral],{
    texto:"QUERO",integracaoId:"insta-A",
  });
  assert.equal(res?.gatilho.fluxo_id,"fluxo-geral");
  assert.equal(res?.prioridade,"palavra");
});
test("Story diferente não ativa o gatilho exclusivo do bolo",()=>{
  assert.equal(escolherGatilhoInstagram([bolo],{
    texto:"Quero",storyId:"story-flores",integracaoId:"insta-A",
  }),null);
});
test("Story com palavra diferente cai no gatilho geral quando houver correspondência",()=>{
  const res=escolherGatilhoInstagram([bolo,geral],{
    texto:"Quero",storyId:"story-flores",integracaoId:"insta-A",
  });
  assert.equal(res?.gatilho.fluxo_id,"fluxo-geral");
});
test("Gatilho de qualquer Story apenas atende respostas de Stories da conta correta",()=>{
  const rules=[geral,qualquerStory];
  assert.equal(escolherGatilhoInstagram(rules,{
    texto:"🔥",storyId:"story-bolo",integracaoId:"insta-A",
  })?.gatilho.fluxo_id,"fluxo-stories");
  assert.equal(escolherGatilhoInstagram(rules,{
    texto:"🔥",integracaoId:"insta-A",
  }),null);
  assert.equal(escolherGatilhoInstagram(rules,{
    texto:"🔥",storyId:"story-bolo",integracaoId:"insta-B",
  }),null);
});
test("Story exato tem prioridade sobre o gatilho qualquer Story",()=>{
  const res=escolherGatilhoInstagram([qualquerStory,geral,bolo],{
    texto:"Quero",storyId:"story-bolo",integracaoId:"insta-A",
  });
  assert.equal(res?.gatilho.fluxo_id,"fluxo-bolo");
});
test("Condições da palavra continuam respeitadas, com acentos",()=>{
  const regra:GatilhoComStory={
    ...bolo,valor:"Pão",condicao:"contem",
  };
  assert.equal(escolherGatilhoInstagram([regra],{
    texto:"Quero pão integral",storyId:"story-bolo",integracaoId:"insta-A",
  })?.gatilho.fluxo_id,"fluxo-bolo");
  assert.equal(escolherGatilhoInstagram([regra],{
    texto:"Quero bolo",storyId:"story-bolo",integracaoId:"insta-A",
  }),null);
});
