import assert from "node:assert/strict";
import test from "node:test";
import { idsStoryMensagemInstagram, idsStoryGraphInstagram }
  from "../src/lib/instagram/story-origem.ts";
import { escolherGatilhoInstagram, type GatilhoComStory }
  from "../src/lib/instagram/story-gatilhos.ts";

const story="18121976554966237";
const integracao="4b7c6ebb-10c0-408e-abe8-c5aa44b46d82";
const geral:GatilhoComStory={
  fluxo_id:"ProEduc",tipo_gatilho:"palavra_chave",valor:"teste",
  condicao:"contem",
};
const especifico:GatilhoComStory={
  fluxo_id:"tyeste",tipo_gatilho:"palavra_chave",valor:"",
  condicao:"contem",instagram_integracao_id:integracao,
  instagram_story_id:story,
};

test("Meta webhook: reply_to.story.id é reconhecido como Story",()=>{
  assert.deepEqual(idsStoryMensagemInstagram({
    text:"Teste",reply_to:{story:{id:story,url:"https://example.com/cdn"}},
  }),[story]);
});

test("Meta webhook: story em objeto ou array também é reconhecido",()=>{
  assert.deepEqual(idsStoryMensagemInstagram({
    text:"Teste",story:[{id:story}],
  }),[story]);
  assert.deepEqual(idsStoryMensagemInstagram({
    text:"Teste",story_id:story,
  }),[story]);
});

test("Meta Graph: campos story e reply_to são normalizados",()=>{
  assert.deepEqual(idsStoryGraphInstagram({
    id:"mid",story:[{id:story,link:"https://instagram.com/stories/"}],
  }),[story]);
  assert.deepEqual(idsStoryGraphInstagram({
    reply_to:{story:{id:story}},
  }),[story]);
});

test("Mensagem de resposta normal no Direct não é confundida com Story",()=>{
  assert.deepEqual(idsStoryMensagemInstagram({
    text:"Teste",reply_to:{id:"mid-outra-msg"},
  }),[]);
  assert.deepEqual(idsStoryGraphInstagram({
    id:"mid",message:"Teste",
  }),[]);
});

test("Regressão real: mensagem Teste respondendo Story do tyeste ganha do ProEduc",()=>{
  const resposta=escolherGatilhoInstagram([geral,especifico],{
    texto:"Teste",integracaoId:integracao,storyId:story,
  });
  assert.equal(resposta?.gatilho.fluxo_id,"tyeste");
  assert.equal(resposta?.prioridade,"story");
});

test("Regressão: alias Graph encontra Story mesmo se webhook não tiver origem",()=>{
  const resposta=escolherGatilhoInstagram([geral,especifico],{
    texto:"Teste",integracaoId:integracao,
    storyIds:["id-outro-formato",story],
  });
  assert.equal(resposta?.gatilho.fluxo_id,"tyeste");
});

test("Teste enviado no Direct continua ativando ProEduc, não tyeste",()=>{
  const resposta=escolherGatilhoInstagram([especifico,geral],{
    texto:"Teste",integracaoId:integracao,
  });
  assert.equal(resposta?.gatilho.fluxo_id,"ProEduc");
  assert.equal(resposta?.prioridade,"palavra");
});

test("Story da outra conta não ativa gatilho exclusivo",()=>{
  const resposta=escolherGatilhoInstagram([especifico,geral],{
    texto:"Teste",integracaoId:"outra-conta",storyIds:[story],
  });
  assert.equal(resposta?.gatilho.fluxo_id,"ProEduc");
});
