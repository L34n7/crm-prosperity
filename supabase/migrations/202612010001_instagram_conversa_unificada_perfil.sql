-- Instagram Direct: uma conversa por contato e conta, protocolos históricos.
-- Escopo estrito da empresa piloto; preserva mensagens, referências e atendimentos.
ALTER TABLE public.instagram_contatos
  ADD COLUMN IF NOT EXISTS nome_perfil text,
  ADD COLUMN IF NOT EXISTS perfil_consultado_em timestamptz;

COMMENT ON COLUMN public.instagram_contatos.perfil_consultado_em
  IS 'Última consulta ao perfil do IGSID pela API Meta; controla a frequência.';
COMMENT ON COLUMN public.instagram_contatos.nome_perfil
  IS 'Nome público disponibilizado pela User Profile API da Meta.';

-- A migração é atômica. Impede que um webhook abra uma conversa durante
-- a consolidação e a criação do índice de unicidade permanente.
LOCK TABLE public.conversas IN SHARE ROW EXCLUSIVE MODE;

DO $instagram_unificar$
DECLARE
  grupo record;
  origem uuid;
  tabela record;
BEGIN
  FOR grupo IN
    SELECT empresa_id, contato_id, integracao_instagram_id,
      (array_agg(id ORDER BY
        CASE WHEN status IN ('aberta','bot','fila','em_atendimento','aguardando_cliente')
          THEN 0 ELSE 1 END,
        last_message_at DESC NULLS LAST, created_at DESC, id DESC))[1] AS principal,
      array_agg(id) AS ids
    FROM public.conversas
    WHERE canal = 'instagram'
      AND integracao_instagram_id IS NOT NULL
      AND empresa_id = '4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid
    GROUP BY empresa_id, contato_id, integracao_instagram_id
    HAVING count(*) > 1
  LOOP
    FOREACH origem IN ARRAY grupo.ids LOOP
      IF origem = grupo.principal THEN CONTINUE; END IF;

      -- Fluxos antigos aguardando em conversas já encerradas não podem
      -- concorrer com o fluxo da conversa atual (um único aguardando por conversa).
      UPDATE public.instagram_fluxo_execucoes
      SET status = 'parcial',
          observacao = 'Atendimento anterior encerrado; histórico unificado no Instagram'
      WHERE conversa_id = origem AND status = 'aguardando';

      -- Um usuário pode ter leituras nas duas conversas. Usar a leitura
      -- mais recente e preservar o único vínculo de leitura por usuário.
      INSERT INTO public.conversa_leituras
        (empresa_id,conversa_id,usuario_id,ultima_mensagem_lida_at,created_at,updated_at)
      SELECT empresa_id,grupo.principal,usuario_id,ultima_mensagem_lida_at,created_at,now()
      FROM public.conversa_leituras
      WHERE conversa_id = origem
      ON CONFLICT (conversa_id, usuario_id)
      DO UPDATE SET
        ultima_mensagem_lida_at = GREATEST(
          public.conversa_leituras.ultima_mensagem_lida_at,
          EXCLUDED.ultima_mensagem_lida_at
        ),
        updated_at = now();
      DELETE FROM public.conversa_leituras WHERE conversa_id = origem;

      DELETE FROM public.conversas_favoritas f
      WHERE f.conversa_id = origem AND EXISTS (
        SELECT 1 FROM public.conversas_favoritas atual
        WHERE atual.conversa_id = grupo.principal
          AND atual.usuario_id = f.usuario_id
      );
      UPDATE public.conversas_favoritas SET conversa_id = grupo.principal
      WHERE conversa_id = origem;

      DELETE FROM public.conversas_listas_itens item
      WHERE item.conversa_id = origem AND EXISTS (
        SELECT 1 FROM public.conversas_listas_itens atual
        WHERE atual.conversa_id = grupo.principal
          AND atual.lista_id = item.lista_id
      );
      UPDATE public.conversas_listas_itens SET conversa_id = grupo.principal
      WHERE conversa_id = origem;

      -- A chave dos protocolos não muda: mensagens antigas permanecem
      -- ligadas ao protocolo exato daquele atendimento.
      UPDATE public.conversa_protocolos SET conversa_id = grupo.principal
      WHERE conversa_id = origem;

      -- Reassociar referências nativas à conversa sem reconstruir dados,
      -- usando exclusivamente FKs declaradas para public.conversas.id.
      FOR tabela IN
        SELECT DISTINCT tc.table_schema, tc.table_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON kcu.constraint_name = tc.constraint_name
         AND kcu.table_schema = tc.table_schema
        JOIN information_schema.constraint_column_usage ccu
          ON ccu.constraint_name = tc.constraint_name
         AND ccu.table_schema = tc.table_schema
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND ccu.table_schema = 'public'
          AND ccu.table_name = 'conversas'
          AND ccu.column_name = 'id'
          AND kcu.column_name = 'conversa_id'
          AND tc.table_schema = 'public'
          AND tc.table_name NOT IN (
            'conversa_protocolos','conversa_leituras',
            'conversas_favoritas','conversas_listas_itens'
          )
      LOOP
        EXECUTE format('UPDATE %I.%I SET conversa_id = $1 WHERE conversa_id = $2',
          tabela.table_schema, tabela.table_name)
        USING grupo.principal, origem;
      END LOOP;

      -- Capturas antigas guardam o ID original apenas no JSON de origem;
      -- corrigir esse apontamento sem modificar os valores extraídos.
      UPDATE public.contato_informacoes_captura
      SET metadata_json = jsonb_set(metadata_json, '{conversa_id}',
        to_jsonb(grupo.principal::text), true)
      WHERE empresa_id = grupo.empresa_id AND contato_id = grupo.contato_id
        AND metadata_json->>'conversa_id' = origem::text;

      UPDATE public.conversas principal
      SET last_message_at = GREATEST(principal.last_message_at, anterior.last_message_at),
          last_inbound_message_at = GREATEST(
            principal.last_inbound_message_at, anterior.last_inbound_message_at
          ),
          created_at = LEAST(principal.created_at, anterior.created_at)
      FROM public.conversas anterior
      WHERE principal.id = grupo.principal AND anterior.id = origem;

      DELETE FROM public.conversas
      WHERE id = origem AND empresa_id = grupo.empresa_id
        AND contato_id = grupo.contato_id AND canal = 'instagram';
    END LOOP;
  END LOOP;
END;
$instagram_unificar$;

-- A unicidade deve valer para todos os estados, inclusive encerrados.
CREATE UNIQUE INDEX IF NOT EXISTS conversas_instagram_unica_por_contato_integracao
  ON public.conversas(empresa_id, contato_id, integracao_instagram_id)
  WHERE canal = 'instagram' AND integracao_instagram_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.instagram_registrar_mensagem(
  p_integracao_id uuid,
  p_sender_id text,
  p_mid text,
  p_conteudo text,
  p_tipo text DEFAULT 'texto',
  p_username text DEFAULT NULL,
  p_ocorrido_em timestamptz DEFAULT now()
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public','pg_temp'
AS $instagram_registrar$
DECLARE
  v_empresa_id uuid;
  v_contato_id uuid;
  v_conversa_id uuid;
  v_status text;
  v_protocolo_id uuid;
  v_identificador text;
  v_nome text;
  v_nova_conversa boolean := false;
BEGIN
  SELECT empresa_id INTO v_empresa_id
  FROM public.integracoes_instagram
  WHERE id = p_integracao_id AND status = 'ativa';

  IF v_empresa_id IS NULL OR
     v_empresa_id <> '4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid THEN
    RAISE EXCEPTION 'Integração Instagram indisponível';
  END IF;
  IF NULLIF(btrim(p_sender_id),'') IS NULL OR NULLIF(btrim(p_mid),'') IS NULL THEN
    RAISE EXCEPTION 'Mensagem Instagram sem identificador';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_integracao_id::text || ':' || p_sender_id, 0)
  );
  -- Reenvios da Meta devem retornar a mesma conversa, sem reabrir
  -- protocolos nem registrar duas vezes o mesmo evento.
  SELECT conversa_id INTO v_conversa_id
  FROM public.mensagens
  WHERE mensagem_externa_id = p_mid LIMIT 1;
  IF v_conversa_id IS NOT NULL THEN RETURN v_conversa_id; END IF;

  v_identificador := 'ig:' || p_integracao_id::text || ':' || p_sender_id;
  v_nome := COALESCE(
    NULLIF('@' || ltrim(btrim(COALESCE(p_username,'')), '@'), '@'),
    'Instagram ' || right(p_sender_id, 6)
  );

  SELECT id INTO v_contato_id
  FROM public.contatos
  WHERE empresa_id = v_empresa_id AND instagram_user_id = v_identificador
  LIMIT 1;
  IF v_contato_id IS NULL THEN
    INSERT INTO public.contatos (empresa_id,nome,origem,instagram_user_id)
    VALUES (v_empresa_id,v_nome,'instagram',v_identificador)
    RETURNING id INTO v_contato_id;
  END IF;

  INSERT INTO public.instagram_contatos
    (empresa_id,integracao_instagram_id,contato_id,
      instagram_sender_id,username,ultima_interacao_em)
  VALUES (v_empresa_id,p_integracao_id,v_contato_id,
      p_sender_id,NULLIF(btrim(p_username),''),p_ocorrido_em)
  ON CONFLICT (integracao_instagram_id,instagram_sender_id)
  DO UPDATE SET
    ultima_interacao_em = GREATEST(
      public.instagram_contatos.ultima_interacao_em,
      EXCLUDED.ultima_interacao_em
    ),
    username = COALESCE(EXCLUDED.username,public.instagram_contatos.username),
    updated_at = now();

  SELECT id,status INTO v_conversa_id,v_status
  FROM public.conversas
  WHERE empresa_id = v_empresa_id AND contato_id = v_contato_id
    AND integracao_instagram_id = p_integracao_id
    AND canal = 'instagram'
  ORDER BY last_message_at DESC NULLS LAST, created_at DESC
  LIMIT 1 FOR UPDATE;

  IF v_conversa_id IS NULL THEN
    v_nova_conversa := true;
    INSERT INTO public.conversas
      (empresa_id,contato_id,integracao_instagram_id,canal,
       status,escopo_fila,origem_atendimento,bot_ativo,
       last_message_at,last_inbound_message_at)
    VALUES
      (v_empresa_id,v_contato_id,p_integracao_id,'instagram',
       'fila','geral','entrada_cliente',false,
       p_ocorrido_em,p_ocorrido_em)
    RETURNING id INTO v_conversa_id;
  ELSIF v_status IN ('encerrado_manual','encerrado_24h','encerrado_aut') THEN
    -- A nova entrada reabre a mesma conversa. Cada período de atendimento
    -- recebe um protocolo novo sem apagar mensagens ou protocolos antigos.
    UPDATE public.conversas
    SET status = 'fila',
        closed_at = NULL,
        bot_ativo = false,
        agente_ia_id = NULL,
        responsavel_id = NULL,
        setor_id = NULL,
        escopo_fila = 'geral',
        aguardando_atendente = false
    WHERE id = v_conversa_id;
  END IF;

  SELECT id INTO v_protocolo_id
  FROM public.conversa_protocolos
  WHERE empresa_id = v_empresa_id AND conversa_id = v_conversa_id
    AND ativo = true
  ORDER BY created_at DESC LIMIT 1;

  IF v_protocolo_id IS NULL THEN
    INSERT INTO public.conversa_protocolos
      (empresa_id,conversa_id,contato_id,protocolo,tipo,ativo)
    VALUES (v_empresa_id,v_conversa_id,v_contato_id,
      'IG-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
      CASE WHEN v_nova_conversa THEN 'abertura' ELSE 'reabertura' END,
      true)
    RETURNING id INTO v_protocolo_id;
  END IF;

  INSERT INTO public.mensagens
    (empresa_id,conversa_id,conversa_protocolo_id,remetente_tipo,
      conteudo,tipo_mensagem,origem,status_envio,mensagem_externa_id,
      metadata_json,created_at)
  VALUES
    (v_empresa_id,v_conversa_id,v_protocolo_id,'contato',
      COALESCE(p_conteudo,''),
      CASE WHEN p_tipo IN ('texto','imagem','video','audio','documento')
        THEN p_tipo ELSE 'unsupported' END,
      'recebida','entregue',p_mid,
      jsonb_build_object('instagram',jsonb_build_object(
        'integracao_id',p_integracao_id,'sender_id',p_sender_id)),
      p_ocorrido_em)
  ON CONFLICT (mensagem_externa_id) DO NOTHING;

  UPDATE public.conversas
  SET last_message_at = GREATEST(
      COALESCE(last_message_at,p_ocorrido_em),p_ocorrido_em
    ),
    last_inbound_message_at = GREATEST(
      COALESCE(last_inbound_message_at,p_ocorrido_em),p_ocorrido_em
    )
  WHERE id = v_conversa_id;

  UPDATE public.integracoes_instagram
  SET ultimo_webhook_em = now(), webhook_verificado = true,updated_at = now()
  WHERE id = p_integracao_id;

  RETURN v_conversa_id;
END;
$instagram_registrar$;

REVOKE ALL ON FUNCTION public.instagram_registrar_mensagem(
  uuid,text,text,text,text,text,timestamptz
) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.instagram_registrar_mensagem(
  uuid,text,text,text,text,text,timestamptz
) TO service_role;
