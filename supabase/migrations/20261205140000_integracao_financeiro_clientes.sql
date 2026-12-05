-- Títulos financeiros do ERP, isolados por empresa e vínculo.
alter table public.integracao_clientes_vinculos add column financeiro_atualizado_em timestamptz;
create table public.integracao_clientes_titulos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  integracao_id uuid not null references public.integracoes_api_externas(id) on delete cascade,
  cliente_vinculo_id uuid not null references public.integracao_clientes_vinculos(id) on delete cascade,
  titulo_externo_id text not null,
  dados jsonb not null check(jsonb_typeof(dados)='object'),
  atualizado_em timestamptz not null default now(),
  presente_na_consulta boolean not null default true,
  unique(empresa_id,integracao_id,cliente_vinculo_id,titulo_externo_id)
);
alter table public.integracao_clientes_titulos enable row level security;
revoke all on public.integracao_clientes_titulos from anon, authenticated;
grant select,insert,update,delete on public.integracao_clientes_titulos to service_role;

-- Ampliação do cadastro SGP, reutilizando os campos dinâmicos por nicho.
CREATE OR REPLACE FUNCTION public.importar_clientes_integracao(p_empresa_id uuid, p_integracao_id uuid, p_clientes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
  v_vinculo_id uuid;
  v_contrato jsonb;
  v_contrato_id text;
  v_status_crm text;
  v_email_contato_id uuid;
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
      -- Contratos do ERP podem representar vários serviços. O adaptador
      -- escolhe a situação principal; nunca transforma cancelamento em arquivamento.
      v_status_crm := case
        when lower(btrim(r->>'status')) ~ '^ativ[oa]' then 'ativo'
        when lower(btrim(r->>'status')) ~ '^inativ' then 'inativo'
        when lower(btrim(r->>'status')) ~ '^cancelad' then 'cancelado'
        when lower(btrim(r->>'status')) ~ '^suspens' then 'suspenso'
        when lower(btrim(r->>'status')) ~ '^bloquead' then 'bloqueado'
        when lower(btrim(r->>'status')) ~ '^penden' then 'pendente'
        else null end;
      v_pessoa_id := null;
      v_criado_linha := false;
      v_vinculo_id := null;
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
            cep, logradouro, numero, bairro, cidade, estado, complemento,
            data_nascimento
          )
          values (
            p_empresa_id, v_tipo, v_nome, v_doc, v_email, coalesce(v_status_crm, 'ativo'),
            nullif(r->'endereco'->>'cep', ''), nullif(r->'endereco'->>'logradouro', ''),
            nullif(r->'endereco'->>'numero', ''), nullif(r->'endereco'->>'bairro', ''),
            nullif(r->'endereco'->>'cidade', ''), nullif(r->'endereco'->>'estado', ''),
            nullif(r->'endereco'->>'complemento', ''),
            nullif(r->>'nascimento', '')::date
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
          status = coalesce(v_status_crm, status),
          data_nascimento = coalesce(nullif(r->>'nascimento', '')::date, data_nascimento),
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

      -- Somente campos cadastrais explicitamente permitidos; não apaga
      -- informações manuais quando um endpoint não retorna determinado campo.
      update public.pessoas p set
        nome_social = coalesce(nullif(btrim(r->>'nomeSocial'), ''), p.nome_social),
        dados_personalizados = coalesce(p.dados_personalizados, '{}'::jsonb) ||
          coalesce((select jsonb_object_agg(e.key,e.value)
            from jsonb_each(case when jsonb_typeof(r->'dadosAdicionais') = 'object'
              then r->'dadosAdicionais' else '{}'::jsonb end) e
            where e.key in ('rg','rg_emissor','rg_data_expedicao','nome_pai','nome_mae','nacionalidade','naturalidade','estado_civil','sexo','profissao','inscricao_estadual','contribuinte_icms','pais','ponto_referencia','condominio','latitude_longitude','codigo_municipio_ibge')
              and jsonb_typeof(e.value) = 'string'
              and length(btrim(e.value #>> '{}')) between 1 and 250), '{}'::jsonb)
      where p.id = v_pessoa_id and p.empresa_id = p_empresa_id and p.status <> 'arquivado';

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
        status_externo = coalesce(excluded.status_externo, public.integracao_clientes_vinculos.status_externo),
        plano_nome = coalesce(excluded.plano_nome, public.integracao_clientes_vinculos.plano_nome),
        contrato_referencia = coalesce(excluded.contrato_referencia, public.integracao_clientes_vinculos.contrato_referencia),
        atualizado_em = now()
      returning id into v_vinculo_id;

      -- Ausência da chave não significa ausência de cobranças. Preservar
      -- histórico não retornado; não inferir pagamento ou cancelamento.
      if jsonb_typeof(r->'titulos') = 'array' then
        update public.integracao_clientes_titulos
          set presente_na_consulta=false
          where empresa_id=p_empresa_id and integracao_id=p_integracao_id
            and cliente_vinculo_id=v_vinculo_id;
        insert into public.integracao_clientes_titulos
          (empresa_id,integracao_id,cliente_vinculo_id,titulo_externo_id,dados,atualizado_em,presente_na_consulta)
        select p_empresa_id,p_integracao_id,v_vinculo_id,t->>'id',
          (select coalesce(jsonb_object_agg(e.key,e.value),'{}'::jsonb) from jsonb_each(t) e
            where e.key in ('id','contrato','documento','status','vencimento','pagamento','cancelamento','emissao','valor','corrigido','pago','juros','multa','desconto','portador','pix','boleto','barras','link')),
          now(),true
        from jsonb_array_elements(r->'titulos') as t
        where nullif(btrim(t->>'id'),'') is not null
        on conflict(empresa_id,integracao_id,cliente_vinculo_id,titulo_externo_id)
          do update set dados=excluded.dados,atualizado_em=excluded.atualizado_em,presente_na_consulta=true;
        update public.integracao_clientes_vinculos set financeiro_atualizado_em=now()
          where id=v_vinculo_id and empresa_id=p_empresa_id and integracao_id=p_integracao_id;
      end if;

      if jsonb_typeof(r->'contratosDetalhes') = 'array' then
        for v_contrato in select value from jsonb_array_elements(r->'contratosDetalhes')
        loop
          v_contrato_id := nullif(btrim(v_contrato->>'id'), '');
          if v_contrato_id is not null then
            insert into public.integracao_clientes_contratos (
              empresa_id, integracao_id, cliente_vinculo_id,
              contrato_externo_id, plano_nome, status_externo, atualizado_em
            ) values (
              p_empresa_id, p_integracao_id, v_vinculo_id, v_contrato_id,
              nullif(v_contrato->>'plano', ''),
              nullif(v_contrato->>'status', ''), now()
            )
            on conflict (empresa_id,integracao_id,cliente_vinculo_id,contrato_externo_id)
            do update set
              plano_nome = coalesce(excluded.plano_nome, public.integracao_clientes_contratos.plano_nome),
              status_externo = coalesce(excluded.status_externo, public.integracao_clientes_contratos.status_externo),
              atualizado_em = now();
          end if;
        end loop;
      end if;

      if jsonb_typeof(r->'telefones') = 'array' then
        for v_telefone in select value from jsonb_array_elements_text(r->'telefones')
        loop
          if length(v_telefone) between 12 and 15 then
            insert into public.contatos (empresa_id, pessoa_id, nome, telefone, email)
            values (p_empresa_id, v_pessoa_id, v_nome, v_telefone, v_email)
            on conflict (empresa_id, telefone)
            do update set
              pessoa_id = case when public.contatos.pessoa_id is null
                then excluded.pessoa_id else public.contatos.pessoa_id end,
              email = case when public.contatos.pessoa_id is null
                or public.contatos.pessoa_id = excluded.pessoa_id
                then coalesce(excluded.email, public.contatos.email)
                else public.contatos.email end;
          end if;
        end loop;
      end if;

      if v_email is not null then
        -- Atualiza e-mail em contatos da mesma pessoa; não reatribui
        -- um telefone pertencente a outra pessoa.
        update public.contatos set email = v_email
        where empresa_id = p_empresa_id
          and pessoa_id = v_pessoa_id
          and (email is null or btrim(email) = '');

        -- Sem número, garante um contato que possa receber e-mail.
        -- Reutiliza somente um contato já pertencente a esta pessoa ou livre.
        if not exists (
          select 1 from public.contatos
          where empresa_id = p_empresa_id and pessoa_id = v_pessoa_id
        ) then
          v_email_contato_id := null;
          select id into v_email_contato_id
            from public.contatos
            where empresa_id = p_empresa_id and telefone is null
              and lower(btrim(email)) = lower(v_email)
              and (pessoa_id is null or pessoa_id = v_pessoa_id)
            limit 1 for update;

          if v_email_contato_id is not null then
            update public.contatos
              set pessoa_id = v_pessoa_id, nome = coalesce(nome, v_nome)
              where id = v_email_contato_id and empresa_id = p_empresa_id;
          else
            begin
              insert into public.contatos (empresa_id, pessoa_id, nome, telefone, email)
              values (p_empresa_id, v_pessoa_id, v_nome, null, v_email);
            exception when unique_violation then
              -- Um e-mail exclusivo em outro cadastro não deve ser roubado.
              null;
            end;
          end if;
        end if;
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
$function$;
revoke all on function public.importar_clientes_integracao(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.importar_clientes_integracao(uuid,uuid,jsonb) to service_role;
