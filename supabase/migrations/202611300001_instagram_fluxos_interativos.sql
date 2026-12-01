-- Estado persistente das interações do fluxo Instagram (somente empresa piloto).
alter table public.instagram_fluxo_execucoes
  add column if not exists no_atual_id uuid references public.automacao_nos(id) on delete set null,
  add column if not exists estado_json jsonb not null default '{}'::jsonb,
  add column if not exists ultimo_evento_mid text;

alter table public.instagram_fluxo_execucoes
  drop constraint if exists instagram_fluxo_execucoes_status_check;
alter table public.instagram_fluxo_execucoes
  add constraint instagram_fluxo_execucoes_status_check
  check (status in ('executando','aguardando','concluida','parcial','falha'));

create unique index if not exists instagram_fluxo_aguardando_conversa_unique
  on public.instagram_fluxo_execucoes(conversa_id)
  where status = 'aguardando';

create index if not exists instagram_fluxo_pendentes_idx
  on public.instagram_fluxo_execucoes(empresa_id,conversa_id,updated_at desc)
  where status = 'aguardando';

-- Idempotência para respostas e cliques; não processar novamente o mesmo MID
-- mesmo se a execução avançar para outro nó aguardando.
create table if not exists public.instagram_fluxo_eventos_consumidos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  integracao_instagram_id uuid not null references public.integracoes_instagram(id) on delete cascade,
  conversa_id uuid not null references public.conversas(id) on delete cascade,
  execucao_id uuid not null references public.instagram_fluxo_execucoes(id) on delete cascade,
  mensagem_externa_id text not null check(length(mensagem_externa_id) between 3 and 255),
  created_at timestamptz not null default now(),
  unique(integracao_instagram_id,mensagem_externa_id),
  constraint instagram_fluxo_eventos_piloto_check
    check(empresa_id='4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid)
);
create index if not exists instagram_fluxo_eventos_execucao_idx
  on public.instagram_fluxo_eventos_consumidos(execucao_id,created_at desc);
alter table public.instagram_fluxo_eventos_consumidos enable row level security;
revoke all on public.instagram_fluxo_eventos_consumidos from anon,authenticated;
grant all on public.instagram_fluxo_eventos_consumidos to service_role;

create table if not exists public.instagram_fluxo_variaveis (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  contato_id uuid not null references public.contatos(id) on delete cascade,
  execucao_id uuid not null references public.instagram_fluxo_execucoes(id) on delete cascade,
  chave text not null check(length(chave) between 1 and 100),
  valor text not null,
  updated_at timestamptz not null default now(),
  unique(empresa_id,contato_id,chave),
  constraint instagram_fluxo_variaveis_piloto_check
    check(empresa_id='4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid)
);
create index if not exists instagram_fluxo_variaveis_contato_idx
  on public.instagram_fluxo_variaveis(empresa_id,contato_id);
alter table public.instagram_fluxo_variaveis enable row level security;
revoke all on public.instagram_fluxo_variaveis from anon,authenticated;
grant all on public.instagram_fluxo_variaveis to service_role;
