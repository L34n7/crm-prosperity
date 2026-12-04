-- Recursos testados e rascunhos de conexões externas.
create table public.integracao_recursos_testes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  integracao_id uuid references public.integracoes_api_externas(id) on delete cascade,
  nome text not null,
  tipo text not null check (tipo in ('sgp','api_rest')),
  base_url text not null,
  codigo_empresa text,
  token_criptografado text,
  endpoint text not null,
  metodo text not null check (metodo in ('GET','POST')),
  formato text not null check (formato in ('query','form','json')),
  parametros jsonb not null default '[]',
  http_status integer not null check (http_status between 100 and 599),
  duracao_ms integer not null check (duracao_ms >= 0),
  resposta_json jsonb,
  criado_em timestamptz not null default now(),
  constraint recurso_sem_token_vinculado check (integracao_id is null or token_criptografado is null)
);
create index integracao_recursos_testes_empresa_idx
 on public.integracao_recursos_testes (empresa_id, criado_em desc);
alter table public.integracao_recursos_testes enable row level security;
revoke all on public.integracao_recursos_testes from anon, authenticated;
grant select, insert, update, delete on public.integracao_recursos_testes to service_role;

create or replace function public.criar_integracao_de_recurso(p_empresa uuid,p_recurso uuid)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare r public.integracao_recursos_testes%rowtype; v_id uuid;
begin
  select * into r from public.integracao_recursos_testes
    where id=p_recurso and empresa_id=p_empresa for update;
  if not found then raise exception 'Rascunho não encontrado.'; end if;
  if r.integracao_id is not null then return r.integracao_id; end if;
  if r.criado_em < now() - interval '7 days' then raise exception 'Rascunho expirado. Execute um novo teste.'; end if;
  if r.http_status < 200 or r.http_status >= 300 then raise exception 'Valide o recurso antes de criar a conexão.'; end if;
  insert into public.integracoes_api_externas (empresa_id,nome,tipo,base_url,codigo_empresa,token_criptografado,status)
    values (p_empresa,r.nome,r.tipo,r.base_url,r.codigo_empresa,r.token_criptografado,'nao_testada')
    returning id into v_id;
  update public.integracao_recursos_testes set integracao_id=v_id,token_criptografado=null where id=r.id;
  return v_id;
end; $$;
revoke all on function public.criar_integracao_de_recurso(uuid,uuid) from public,anon,authenticated;
grant execute on function public.criar_integracao_de_recurso(uuid,uuid) to service_role;
