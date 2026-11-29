-- Execução idempotente de fluxos compartilhados WhatsApp/Instagram no piloto.
create table if not exists public.instagram_fluxo_execucoes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  integracao_instagram_id uuid not null references public.integracoes_instagram(id) on delete cascade,
  conversa_id uuid not null references public.conversas(id) on delete cascade,
  fluxo_id uuid not null references public.automacao_fluxos(id) on delete restrict,
  mensagem_externa_id text not null check (length(mensagem_externa_id) between 3 and 255),
  status text not null default 'executando'
    check(status in ('executando','concluida','parcial','falha')),
  quantidade_mensagens integer not null default 0 check(quantidade_mensagens>=0),
  observacao text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(integracao_instagram_id,mensagem_externa_id),
  constraint instagram_fluxo_execucoes_piloto_check
    check(empresa_id = '4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid)
);
create index if not exists instagram_fluxo_execucoes_conversa_idx
 on public.instagram_fluxo_execucoes(empresa_id,conversa_id,fluxo_id,created_at desc);
alter table public.instagram_fluxo_execucoes enable row level security;
revoke all on public.instagram_fluxo_execucoes from anon, authenticated;
grant all on public.instagram_fluxo_execucoes to service_role;
