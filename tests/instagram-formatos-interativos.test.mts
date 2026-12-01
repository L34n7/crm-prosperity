import assert from "node:assert/strict";
import test from "node:test";
import {
  motivoNoInstagramIncompativel, validarConfiguracaoInterativaInstagram,
} from "../src/lib/instagram/compatibilidade-fluxo.ts";

const opcoes = [
  { valor: "empresa", titulo: "Dono de empresa" },
  { valor: "vendedor", titulo: "Vendedor / Corretor" },
  { valor: "outro", titulo: "Nenhuma das opções" },
];

test("pergunta com botões aceita o modelo de 3 respostas", () => {
  assert.equal(validarConfiguracaoInterativaInstagram("enviar_botoes", {
    mensagem: "Qual opção te descreve?", botoes: opcoes.map((o) => ({id:o.valor,titulo:o.titulo})),
  }), null);
});

test("pergunta aceita 13 quick replies e bloqueia a décima quarta", () => {
  const config = { mensagem: "Selecione", opcoes: Array.from({ length: 13 }, (_, i) => ({
    valor: String(i), titulo: "Opção " + i,
  })) };
  assert.equal(validarConfiguracaoInterativaInstagram("pergunta_opcoes", config), null);
  assert.match(validarConfiguracaoInterativaInstagram("pergunta_opcoes", {
    ...config, opcoes: [...config.opcoes,{valor:"13",titulo:"Opção 13"}],
  }) || "", /1 a 13/);
});

test("redirect aceita somente HTTPS e respeita título de 20 caracteres", () => {
  const config = { mensagem: "Acesse nosso site", botao_texto: "Abrir site", url: "https://example.com/" };
  assert.equal(motivoNoInstagramIncompativel("botao_redirect", config), null);
  assert.match(motivoNoInstagramIncompativel("botao_redirect", {
    ...config, url: "http://example.com/",
  }) || "", /HTTPS/);
  assert.match(motivoNoInstagramIncompativel("botao_redirect", {
    ...config, botao_texto: "X".repeat(21),
  }) || "", /20/);
});

test("bloqueia os limites do template sem fallback para texto", () => {
  assert.match(validarConfiguracaoInterativaInstagram("enviar_botoes", {
    mensagem: "X".repeat(641), botoes: [{id:"1",titulo:"Sim"}],
  }) || "", /640/);
  assert.match(validarConfiguracaoInterativaInstagram("enviar_botoes", {
    mensagem: "Olá", botoes: [...opcoes.map((o)=>({id:o.valor,titulo:o.titulo})),
      {id:"novo",titulo:"Outra"}],
  }) || "", /1 a 3/);
});


test("pergunta convencional sem botões é compatível e admite resposta digitada", () => {
  assert.equal(motivoNoInstagramIncompativel("pergunta_opcoes", {mensagem:"Qual a sua dúvida?"}), null);
  assert.equal(validarConfiguracaoInterativaInstagram("pergunta_opcoes", {
    mensagem:"Qual a sua dúvida?", opcoes:[],
  }), null);
});
