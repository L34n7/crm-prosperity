-- Vincular regras do Instagram aos fluxos visuais já mantidos no CRM.
alter table public.instagram_regras_automacao
  add column if not exists fluxo_id uuid references public.automacao_fluxos(id) on delete restrict;
alter table public.instagram_regras_automacao
  drop constraint if exists instagram_regras_automacao_resposta_check;
alter table public.instagram_regras_automacao
  add constraint instagram_regras_resposta_ou_fluxo check (
    (fluxo_id is null and char_length(btrim(resposta)) between 1 and 1000)
    or (fluxo_id is not null and resposta = '' and evento in ('direct','story_reply'))
  );
create index if not exists instagram_regras_fluxo_idx
  on public.instagram_regras_automacao(fluxo_id) where fluxo_id is not null;
