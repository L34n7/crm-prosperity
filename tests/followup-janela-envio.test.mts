import test from "node:test";
import assert from "node:assert/strict";
import { ajustarEnvioFollowupParaHorario, envioFollowupDentroDoHorario } from "../src/lib/agentes-ia/followup-ciclo.ts";
const janela = { ativo:true, inicio:"09:00", fim:"20:00", timezone:"America/Sao_Paulo" };

test("permite envio durante 09h até 19h59 no fuso configurado",()=>{
  const ms=Date.parse("2026-12-04T12:30:00Z");
  assert.equal(envioFollowupDentroDoHorario(ms,janela),true);
  assert.equal(ajustarEnvioFollowupParaHorario(ms,janela),ms);
});
test("antecipação para 09h após mensagem 08h59",()=>{
  const ms=Date.parse("2026-12-04T11:59:00Z");
  assert.equal(envioFollowupDentroDoHorario(ms,janela),false);
  assert.equal(new Date(ajustarEnvioFollowupParaHorario(ms,janela)).toISOString(),"2026-12-04T12:00:00.000Z");
});
test("após 20h só pode enviar às 09h do dia seguinte",()=>{
  for(const s of ["2026-12-04T23:00:00Z","2026-12-04T23:30:00Z"]){
    const ms=Date.parse(s);
    assert.equal(envioFollowupDentroDoHorario(ms,janela),false);
    assert.equal(new Date(ajustarEnvioFollowupParaHorario(ms,janela)).toISOString(),"2026-12-05T12:00:00.000Z");
  }
});
test("configuração desativada não muda instante",()=>{
  const ms=Date.parse("2026-12-04T23:30:00Z");
  assert.equal(ajustarEnvioFollowupParaHorario(ms,{...janela,ativo:false}),ms);
  assert.equal(envioFollowupDentroDoHorario(ms,{...janela,ativo:false}),true);
});
