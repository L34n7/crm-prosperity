-- Integração SGP: o status da pessoa reflete a situação principal
-- do ERP. Arquivado continua reservado à ação manual no CRM.
alter table public.pessoas drop constraint if exists pessoas_status_check;
alter table public.pessoas add constraint pessoas_status_check
  check (status in ('ativo','inativo','cancelado','suspenso','bloqueado','pendente','arquivado'));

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
$$;
revoke all on function public.importar_clientes_integracao(uuid,uuid,jsonb)
  from public, anon, authenticated;
grant execute on function public.importar_clientes_integracao(uuid,uuid,jsonb) to service_role;


-- Preserva o cadastro manual e permite contato exclusivamente por e-mail.
CREATE OR REPLACE FUNCTION public.salvar_cadastro_pessoa(p_empresa_id uuid, p_usuario_id uuid, p_pessoa_id uuid, p_dados jsonb, p_paciente jsonb DEFAULT NULL::jsonb, p_contatos jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_pessoa_id uuid;
  v_paciente_id uuid;
  v_contato jsonb;
  v_contato_id uuid;
  v_telefone text;
  v_email_contato text;
  v_contato_pessoa_id uuid;
  v_contato_ids uuid[] := array[]::uuid[];
begin
  if p_empresa_id is null or p_usuario_id is null then
    raise exception 'Empresa e usuario sao obrigatorios.';
  end if;

  if jsonb_typeof(coalesce(p_contatos, '[]'::jsonb)) <> 'array' then
    raise exception 'Contatos devem ser enviados como lista.';
  end if;

  if jsonb_array_length(coalesce(p_contatos, '[]'::jsonb)) > 3 then
    raise exception 'Uma pessoa pode ter no maximo tres contatos vinculados.';
  end if;

  if nullif(trim(p_dados->>'nome'), '') is null then
    raise exception 'Nome e obrigatorio.';
  end if;

  if p_pessoa_id is null then
    insert into public.pessoas (
      empresa_id,
      tipo_pessoa,
      nome,
      nome_social,
      razao_social,
      cpf_cnpj,
      data_nascimento,
      email,
      cep,
      logradouro,
      numero,
      complemento,
      bairro,
      cidade,
      estado,
      observacoes,
      dados_personalizados,
      status,
      created_by,
      updated_by
    )
    values (
      p_empresa_id,
      coalesce(nullif(p_dados->>'tipo_pessoa', ''), 'fisica'),
      trim(p_dados->>'nome'),
      nullif(trim(p_dados->>'nome_social'), ''),
      nullif(trim(p_dados->>'razao_social'), ''),
      nullif(trim(p_dados->>'cpf_cnpj'), ''),
      nullif(p_dados->>'data_nascimento', '')::date,
      nullif(lower(trim(p_dados->>'email')), ''),
      nullif(trim(p_dados->>'cep'), ''),
      nullif(trim(p_dados->>'logradouro'), ''),
      nullif(trim(p_dados->>'numero'), ''),
      nullif(trim(p_dados->>'complemento'), ''),
      nullif(trim(p_dados->>'bairro'), ''),
      nullif(trim(p_dados->>'cidade'), ''),
      nullif(upper(trim(p_dados->>'estado')), ''),
      nullif(trim(p_dados->>'observacoes'), ''),
      coalesce(p_dados->'dados_personalizados', '{}'::jsonb),
      coalesce(nullif(p_dados->>'status', ''), 'ativo'),
      p_usuario_id,
      p_usuario_id
    )
    returning id into v_pessoa_id;
  else
    update public.pessoas
    set
      tipo_pessoa = coalesce(nullif(p_dados->>'tipo_pessoa', ''), tipo_pessoa),
      nome = trim(p_dados->>'nome'),
      nome_social = nullif(trim(p_dados->>'nome_social'), ''),
      razao_social = nullif(trim(p_dados->>'razao_social'), ''),
      cpf_cnpj = nullif(trim(p_dados->>'cpf_cnpj'), ''),
      data_nascimento = nullif(p_dados->>'data_nascimento', '')::date,
      email = nullif(lower(trim(p_dados->>'email')), ''),
      cep = nullif(trim(p_dados->>'cep'), ''),
      logradouro = nullif(trim(p_dados->>'logradouro'), ''),
      numero = nullif(trim(p_dados->>'numero'), ''),
      complemento = nullif(trim(p_dados->>'complemento'), ''),
      bairro = nullif(trim(p_dados->>'bairro'), ''),
      cidade = nullif(trim(p_dados->>'cidade'), ''),
      estado = nullif(upper(trim(p_dados->>'estado')), ''),
      observacoes = nullif(trim(p_dados->>'observacoes'), ''),
      dados_personalizados =
        coalesce(p_dados->'dados_personalizados', '{}'::jsonb),
      status = coalesce(nullif(p_dados->>'status', ''), status),
      updated_by = p_usuario_id
    where id = p_pessoa_id
      and empresa_id = p_empresa_id
    returning id into v_pessoa_id;

    if v_pessoa_id is null then
      raise exception 'Pessoa nao encontrada nesta empresa.';
    end if;
  end if;

  if p_paciente is not null then
    insert into public.pacientes (
      empresa_id,
      pessoa_id,
      numero_prontuario,
      convenio,
      numero_carteirinha,
      responsavel_nome,
      dados_personalizados
    )
    values (
      p_empresa_id,
      v_pessoa_id,
      nullif(trim(p_paciente->>'numero_prontuario'), ''),
      nullif(trim(p_paciente->>'convenio'), ''),
      nullif(trim(p_paciente->>'numero_carteirinha'), ''),
      nullif(trim(p_paciente->>'responsavel_nome'), ''),
      coalesce(p_paciente->'dados_personalizados', '{}'::jsonb)
    )
    on conflict (empresa_id, pessoa_id) do update
    set
      numero_prontuario =
        case
          when nullif(trim(p_paciente->>'numero_prontuario'), '') is null
            then public.pacientes.numero_prontuario
          else excluded.numero_prontuario
        end,
      convenio = excluded.convenio,
      numero_carteirinha = excluded.numero_carteirinha,
      responsavel_nome = excluded.responsavel_nome,
      dados_personalizados = excluded.dados_personalizados
    returning id into v_paciente_id;
  end if;

  -- O desvinculo ocorre antes para permitir substituir um conjunto completo
  -- de tres numeros sem ultrapassar temporariamente o limite do trigger.
  update public.contatos
  set pessoa_id = null
  where empresa_id = p_empresa_id
    and pessoa_id = v_pessoa_id;

  for v_contato in
    select value
    from jsonb_array_elements(coalesce(p_contatos, '[]'::jsonb))
  loop
    v_telefone := regexp_replace(coalesce(v_contato->>'telefone', ''), '\D', '', 'g');
    v_email_contato := nullif(lower(btrim(coalesce(v_contato->>'email',
      p_dados->>'email', ''))), '');

    if v_telefone = '' then
      if v_email_contato is null then continue; end if;
      v_contato_id := null;
      v_contato_pessoa_id := null;
      select id, pessoa_id into v_contato_id, v_contato_pessoa_id
      from public.contatos
      where empresa_id = p_empresa_id and telefone is null
        and lower(btrim(email)) = v_email_contato
        and (pessoa_id is null or pessoa_id = v_pessoa_id)
      limit 1 for update;

      if v_contato_id is null then
        insert into public.contatos (
          empresa_id, pessoa_id, nome, telefone, email, origem, status_lead
        ) values (
          p_empresa_id, v_pessoa_id, btrim(p_dados->>'nome'),
          null, v_email_contato, 'Cadastro manual', 'cliente'
        ) returning id into v_contato_id;
      else
        update public.contatos
          set pessoa_id = v_pessoa_id,
            nome = coalesce(nome, btrim(p_dados->>'nome'))
          where id = v_contato_id and empresa_id = p_empresa_id;
      end if;
      if not (v_contato_id = any(v_contato_ids)) then
        v_contato_ids := array_append(v_contato_ids, v_contato_id);
      end if;
      continue;
    end if;

    select contato.id, contato.pessoa_id
    into v_contato_id, v_contato_pessoa_id
    from public.contatos contato
    where contato.empresa_id = p_empresa_id
      and contato.telefone = v_telefone
    order by contato.created_at asc
    limit 1
    for update;

    if v_contato_id is null then
      insert into public.contatos (
        empresa_id,
        pessoa_id,
        nome,
        telefone,
        email,
        origem,
        status_lead,
        telefone_revisar
      )
      values (
        p_empresa_id,
        v_pessoa_id,
        trim(p_dados->>'nome'),
        v_telefone,
        nullif(lower(trim(p_dados->>'email')), ''),
        'Cadastro manual',
        'cliente',
        false
      )
      returning id into v_contato_id;
    else
      if v_contato_pessoa_id is not null
        and v_contato_pessoa_id <> v_pessoa_id then
        raise exception 'O telefone % ja esta vinculado a outra pessoa.', v_telefone;
      end if;

      update public.contatos
      set pessoa_id = v_pessoa_id,
          email = coalesce(v_email_contato, email)
      where id = v_contato_id
        and empresa_id = p_empresa_id;
    end if;

    if not (v_contato_id = any(v_contato_ids)) then
      v_contato_ids := array_append(v_contato_ids, v_contato_id);
    end if;
  end loop;

  if cardinality(v_contato_ids) > 3 then
    raise exception 'Uma pessoa pode ter no maximo tres contatos vinculados.';
  end if;

  update public.contatos
  set pessoa_id = null
  where empresa_id = p_empresa_id
    and pessoa_id = v_pessoa_id
    and not (id = any(v_contato_ids));

  return jsonb_build_object(
    'pessoa_id', v_pessoa_id,
    'paciente_id', v_paciente_id,
    'contatos_ids', to_jsonb(v_contato_ids)
  );
end;
$function$
;
