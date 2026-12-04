import test from "node:test";
import assert from "node:assert/strict";
import {normalizarJanelaEnvioFollowup,envioFollowupDentroDoHorario,selecionarProximaTentativaFollowup} from "../src/lib/agentes-ia/followup-ciclo.ts";
const janela={ativo:true,modo:"bloquear" as const,inicio:"22:00",fim:"07:00",timezone:"America/Sao_Paulo"};
test("período noturno e fronteiras: 22h bloqueia, 07h libera",()=>{
  for(const s of ["2026-12-05T01:00:00Z","2026-12-05T06:00:00Z","2026-12-05T09:59:00Z"])
    assert.equal(envioFollowupDentroDoHorario(Date.parse(s),janela),false);
  for(const s of ["2026-12-04T22:00:00Z","2026-12-05T10:00:00Z"])
    assert.equal(envioFollowupDentroDoHorario(Date.parse(s),janela),true);
});
test("legado de 09h-20h permitidas passa a 20h-09h bloqueadas",()=>{
 const antigo={ativo:true,inicio:"09:00",fim:"20:00",timezone:"America/Sao_Paulo"};
 assert.deepEqual(normalizarJanelaEnvioFollowup(antigo),{ativo:true,modo:"bloquear",inicio:"20:00",fim:"09:00",timezone:"America/Sao_Paulo"});
 assert.equal(envioFollowupDentroDoHorario(Date.parse("2026-12-05T00:00:00Z"),antigo),false);
});
test("restrição desativada permite qualquer horário",()=>{
 assert.equal(envioFollowupDentroDoHorario(Date.parse("2026-12-05T01:00:00Z"),{...janela,ativo:false}),true);
});
test("ignora 4ª 23h e 5ª 03h, mantém 6ª às 09h sem acúmulo",()=>{
 const origem=Date.parse("2026-12-04T18:00:00Z");
 const escolha=selecionarProximaTentativaFollowup({
   referenciaInatividadeMs:origem,intervalosMinutos:[60,180,300,480,720,1080],
   tentativaInicial:4,limiteJanelaMs:origem+24*60*60_000-60_000,janela,
   intervaloAnteriorEnviadoMinutos:300,
   ultimaTentativaEnviadaMs:Date.parse("2026-12-04T23:00:00Z"),agoraMs:origem,
 });
 assert.equal(escolha?.tentativa,6);assert.deepEqual(escolha?.ignoradas,[4,5]);
 assert.equal(new Date(escolha!.executarEmMs).toISOString(),"2026-12-05T12:00:00.000Z");
});
test("sem horário livre, nenhuma tentativa é enfileirada",()=>{
 const origem=Date.parse("2026-12-04T21:00:00Z");
 assert.equal(selecionarProximaTentativaFollowup({
   referenciaInatividadeMs:origem,intervalosMinutos:[240,300,360],tentativaInicial:1,
   limiteJanelaMs:origem+23*60*60_000,janela,agoraMs:origem,
 }),null);
});
