-- Identidade persistente da próxima verificação QStash por campanha.
alter table public.whatsapp_disparo_campanhas
  add column if not exists qstash_watchdog_due_at timestamptz;

create index if not exists whatsapp_disparo_campanhas_watchdog_idx
  on public.whatsapp_disparo_campanhas (qstash_watchdog_due_at nulls first)
  where processamento_modo = 'qstash' and status in ('pendente', 'enviando');

comment on column public.whatsapp_disparo_campanhas.qstash_watchdog_due_at is
  'Vencimento da geração do watchdog QStash, usado para CAS e recuperação de monitoramento perdido.';
