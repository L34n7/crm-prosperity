create table if not exists public.instagram_regras_automacao (
 id uuid primary key default gen_random_uuid(),
 empresa_id uuid not null references public.empresas(id) on delete cascade,
 integracao_instagram_id uuid not null references public.integracoes_instagram(id) on delete cascade,
 nome text not null check (char_length(btrim(nome)) between 3 and 100),
 evento text not null check (evento in ('direct','story_reply','comment')),
 condicao text not null default 'contem' check (condicao in ('contem','exata','qualquer')),
 termo text not null default '' check (char_length(termo) <= 180),
 resposta text not null check (char_length(btrim(resposta)) between 1 and 1000),
 ativo boolean not null default false,
 criado_por uuid references public.usuarios(id) on delete set null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 constraint instagram_regras_piloto_empresa check (empresa_id = '4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid),
 constraint instagram_regras_condicao_termo check (condicao='qualquer' or length(btrim(termo)) > 0)
);
create index if not exists instagram_regras_ativas_idx on public.instagram_regras_automacao(integracao_instagram_id,evento,created_at) where ativo=true;
alter table public.instagram_regras_automacao enable row level security;
revoke all on public.instagram_regras_automacao from anon, authenticated;
grant all on public.instagram_regras_automacao to service_role;
create table if not exists public.instagram_automacao_eventos (
 id uuid primary key default gen_random_uuid(),
 empresa_id uuid not null references public.empresas(id) on delete cascade,
 integracao_instagram_id uuid not null references public.integracoes_instagram(id) on delete cascade,
 regra_id uuid not null references public.instagram_regras_automacao(id) on delete cascade,
 chave_evento text not null check(char_length(chave_evento) between 3 and 255),
 evento text not null,
 status text not null default 'processando' check(status in ('processando','enviada','falha')),
 mensagem_externa_id text,
 erro text,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(integracao_instagram_id,chave_evento),
 constraint instagram_automacao_eventos_piloto_empresa check (empresa_id='4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid)
);
create index if not exists instagram_automacao_eventos_regra_idx on public.instagram_automacao_eventos(regra_id,created_at desc);
alter table public.instagram_automacao_eventos enable row level security;
revoke all on public.instagram_automacao_eventos from anon, authenticated;
grant all on public.instagram_automacao_eventos to service_role;
update public.mensagens m set metadata_json=jsonb_set(coalesce(m.metadata_json,'{}'::jsonb),'{url}',to_jsonb(m.conteudo),true)
where m.empresa_id='4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid
and m.tipo_mensagem in ('imagem','video','audio','documento')
and m.metadata_json ? 'instagram'
and m.conteudo ~ '^https://lookaside[.]fbsbx[.]com/'
and coalesce(m.metadata_json->>'url','')='';
