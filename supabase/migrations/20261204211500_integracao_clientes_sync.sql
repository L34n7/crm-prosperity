-- Vínculos genéricos de clientes ERP com o cadastro central do Prosperity.
-- Não armazena o JSON bruto do ERP (pode conter segredos de acesso).
create table if not exists public.integracao_clientes_vinculos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  integracao_id uuid not null references public.integracoes_api_externas(id) on delete cascade,
  pessoa_id uuid not null references public.pessoas(id) on delete cascade,
  cliente_externo_id text not null,
  status_externo text null,
  plano_nome text null,
  contrato_referencia text null,
  atualizado_em timestamptz not null default now(),
  criado_em timestamptz not null default now(),
  constraint integracao_clientes_vinculos_unique unique (empresa_id, integracao_id, cliente_externo_id),
  constraint integracao_clientes_vinculos_identificador check (length(trim(cliente_externo_id)) > 0)
);
create index if not exists integracao_clientes_vinculos_pessoa_idx
  on public.integracao_clientes_vinculos (empresa_id, pessoa_id);
create index if not exists integracao_clientes_vinculos_filtros_idx
  on public.integracao_clientes_vinculos (empresa_id, integracao_id, status_externo, plano_nome);

-- Validação de capacidades da API conectada. Nenhuma importação fica automática antes da validação.
alter table public.integracoes_api_externas
  add column if not exists clientes_listagem_validada_em timestamptz null,
  add column if not exists clientes_mapeamento_json jsonb not null default '{}'::jsonb;

create table if not exists public.integracao_clientes_rotinas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  integracao_id uuid not null references public.integracoes_api_externas(id) on delete cascade,
  nome text not null default 'Atualização de clientes',
  frequencia text not null default 'diaria' check (frequencia in ('diaria','semanal')),
  horario_local time not null default '07:00',
  dia_semana smallint null check (dia_semana between 0 and 6),
  ativo boolean not null default false,
  ultimo_agendamento_local date null,
  ultima_execucao_em timestamptz null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists integracao_clientes_rotinas_ativas_idx
  on public.integracao_clientes_rotinas (ativo, integracao_id, empresa_id);

create table if not exists public.integracao_clientes_execucoes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  integracao_id uuid not null references public.integracoes_api_externas(id) on delete cascade,
  rotina_id uuid null references public.integracao_clientes_rotinas(id) on delete set null,
  status text not null default 'pendente' check (status in ('pendente','executando','concluida','erro')),
  origem text not null default 'manual' check (origem in ('manual','rotina')),
  offset_atual integer not null default 0,
  pagina_tamanho integer not null default 100,
  total_previsto integer null,
  total_recebidos integer not null default 0,
  total_criados integer not null default 0,
  total_atualizados integer not null default 0,
  total_ignorados integer not null default 0,
  cursor_assinatura text null,
  bloqueado_ate timestamptz null,
  erro text null,
  iniciado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  encerrado_em timestamptz null
);
create unique index if not exists integracao_clientes_execucoes_uma_ativa_idx
  on public.integracao_clientes_execucoes (empresa_id, integracao_id)
  where status in ('pendente','executando');
create index if not exists integracao_clientes_execucoes_fila_idx
  on public.integracao_clientes_execucoes (status, bloqueado_ate, iniciado_em);

-- Todas as leituras e alterações são realizadas pelo backend autenticado e filtradas por empresa.
-- Não se cria política pública para dados replicados de outros ERPs.
alter table public.integracao_clientes_vinculos enable row level security;
alter table public.integracao_clientes_rotinas enable row level security;
alter table public.integracao_clientes_execucoes enable row level security;


-- Upsert atômico dos dados cadastrais vindos de qualquer conector já mapeado.
-- Invocação exclusivamente pelo service_role do backend; não expõe cadastro ao navegador.
create or replace function public.importar_clientes_integracao(
  p_empresa_id uuid,
  p_integracao_id uuid,
  p_clientes jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  r jsonb;
  v_pessoa_id uuid;
  v_externo_id text;
  v_nome text;
  v_doc text;
  v_email text;
  v_tipo text;
  v_telefone text;
  v_criados int := 0;
  v_atualizados int := 0;
  v_ignorados int := 0;
  v_ids uuid[] := ARRAY[]::uuid[];
  v_criado_linha boolean;
begin
  if not exists (
    select 1 from public.integracoes_api_externas
    where id = p_integracao_id and empresa_id = p_empresa_id and status = 'ativa'
  ) then
    raise exception 'Integração inexistente ou inativa para esta empresa.';
  end if;
  if jsonb_typeof(p_clientes) <> 'array' or jsonb_array_length(p_clientes) > 100 then
    raise exception 'Envie até 100 clientes por lote.';
  end if;

  for r in select value from jsonb_array_elements(p_clientes)
  loop
    begin
      v_externo_id := nullif(btrim(r->>'id'), '');
      v_nome := nullif(btrim(r->>'nome'), '');
      v_doc := regexp_replace(coalesce(r->>'documento', ''), '[^0-9]', '', 'g');
      v_email := nullif(btrim(r->>'email'), '');
      v_tipo := case when r->>'tipoPessoa' = 'juridica' then 'juridica' else 'fisica' end;
      v_pessoa_id := null;
      v_criado_linha := false;
      if v_externo_id is null or v_nome is null then
        v_ignorados := v_ignorados + 1;
        continue;
      end if;
      if length(v_doc) not in (11, 14) then v_doc := null; end if;

      select pessoa_id into v_pessoa_id
      from public.integracao_clientes_vinculos
      where empresa_id = p_empresa_id
        and integracao_id = p_integracao_id
        and cliente_externo_id = v_externo_id
      for update;

      if v_pessoa_id is null and v_doc is not null then
        select id into v_pessoa_id
        from public.pessoas
        where empresa_id = p_empresa_id
          and status <> 'arquivado'
          and regexp_replace(coalesce(cpf_cnpj, ''), '[^0-9]', '', 'g') = v_doc
        limit 1
        for update;
      end if;

      if v_pessoa_id is null then
        begin
          insert into public.pessoas (
            empresa_id, tipo_pessoa, nome, cpf_cnpj, email, status,
            cep, logradouro, numero, bairro, cidade, estado, complemento
          )
          values (
            p_empresa_id, v_tipo, v_nome, v_doc, v_email, 'ativo',
            nullif(r->'endereco'->>'cep', ''), nullif(r->'endereco'->>'logradouro', ''),
            nullif(r->'endereco'->>'numero', ''), nullif(r->'endereco'->>'bairro', ''),
            nullif(r->'endereco'->>'cidade', ''), nullif(r->'endereco'->>'estado', ''),
            nullif(r->'endereco'->>'complemento', '')
          )
          returning id into v_pessoa_id;
          v_criado_linha := true;
        exception when unique_violation then
          select id into v_pessoa_id
          from public.pessoas
          where empresa_id = p_empresa_id and status <> 'arquivado'
            and regexp_replace(coalesce(cpf_cnpj, ''), '[^0-9]', '', 'g') = v_doc
          limit 1;
          if v_pessoa_id is null then
            v_ignorados := v_ignorados + 1;
            continue;
          end if;
        end;
      else
        update public.pessoas set
          nome = v_nome,
          email = coalesce(v_email, nullif(email, '')),
          tipo_pessoa = v_tipo,
          cpf_cnpj = coalesce(v_doc, cpf_cnpj),
          cep = coalesce(nullif(r->'endereco'->>'cep', ''), cep),
          logradouro = coalesce(nullif(r->'endereco'->>'logradouro', ''), logradouro),
          numero = coalesce(nullif(r->'endereco'->>'numero', ''), numero),
          bairro = coalesce(nullif(r->'endereco'->>'bairro', ''), bairro),
          cidade = coalesce(nullif(r->'endereco'->>'cidade', ''), cidade),
          estado = coalesce(nullif(r->'endereco'->>'estado', ''), estado),
          complemento = coalesce(nullif(r->'endereco'->>'complemento', ''), complemento),
          updated_at = now()
        where id = v_pessoa_id and empresa_id = p_empresa_id and status <> 'arquivado';
        if not found then
          v_ignorados := v_ignorados + 1;
          continue;
        end if;
      end if;

      insert into public.integracao_clientes_vinculos (
        empresa_id, integracao_id, pessoa_id, cliente_externo_id,
        status_externo, plano_nome, contrato_referencia, atualizado_em
      ) values (
        p_empresa_id, p_integracao_id, v_pessoa_id, v_externo_id,
        nullif(r->>'status', ''), nullif(r->>'plano', ''),
        nullif(r->>'contrato', ''), now()
      )
      on conflict (empresa_id,integracao_id,cliente_externo_id)
      do update set
        pessoa_id = excluded.pessoa_id,
        status_externo = excluded.status_externo,
        plano_nome = excluded.plano_nome,
        contrato_referencia = excluded.contrato_referencia,
        atualizado_em = now();

      if jsonb_typeof(r->'telefones') = 'array' then
        for v_telefone in select value from jsonb_array_elements_text(r->'telefones')
        loop
          if length(v_telefone) between 12 and 15 then
            insert into public.contatos (empresa_id, pessoa_id, nome, telefone)
            values (p_empresa_id, v_pessoa_id, v_nome, v_telefone)
            on conflict (empresa_id, telefone)
            do update set
              pessoa_id = case when public.contatos.pessoa_id is null
                then excluded.pessoa_id else public.contatos.pessoa_id end;
          end if;
        end loop;
      end if;
      v_ids := array_append(v_ids, v_pessoa_id);
      if v_criado_linha then v_criados := v_criados + 1;
      else v_atualizados := v_atualizados + 1; end if;
    exception when others then
      -- Uma linha inválida não interrompe a importação das outras.
      v_ignorados := v_ignorados + 1;
    end;
  end loop;

  return jsonb_build_object(
    'criados', v_criados,
    'atualizados', v_atualizados,
    'ignorados', v_ignorados,
    'pessoa_ids', to_jsonb(v_ids)
  );
end;
$$;
revoke all on function public.importar_clientes_integracao(uuid,uuid,jsonb)
  from public, anon, authenticated;
grant execute on function public.importar_clientes_integracao(uuid,uuid,jsonb) to service_role;
