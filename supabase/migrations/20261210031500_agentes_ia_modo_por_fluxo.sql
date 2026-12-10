-- Permite agentes acionados exclusivamente por nós de Fluxo.
-- O modo por_fluxo não participa do roteamento automático Geral/Econômico.
alter table public.agentes_ia
  drop constraint if exists agentes_ia_modo_atendimento_check;

alter table public.agentes_ia
  add constraint agentes_ia_modo_atendimento_check
  check (modo_atendimento = any (array['economico'::text, 'geral'::text, 'por_fluxo'::text]));
