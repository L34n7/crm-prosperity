CREATE OR REPLACE FUNCTION public.registrar_inicio_protocolo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_contexto record;
BEGIN
  -- Caminho normal: o protocolo acabou de ser criado e seu ID já é conhecido.
  -- Resolve a atribuição com a mesma precedência (conversa antes de contato)
  -- em uma única consulta, validando o tenant e mantendo o trigger de vínculo.
  SELECT
    COALESCE(c.rastreamento_origem_id, ct.rastreamento_origem_id) AS origem_id,
    COALESCE(c.rastreamento_campanha_id, ct.rastreamento_campanha_id) AS campanha_id,
    COALESCE(c.rastreamento_link_id, ct.rastreamento_link_id) AS link_id,
    COALESCE(c.rastreamento_clique_id, ct.rastreamento_clique_id) AS clique_id
  INTO v_contexto
  FROM public.conversas c
  JOIN public.contatos ct ON ct.id = NEW.contato_id AND ct.empresa_id = NEW.empresa_id
  WHERE c.id = NEW.conversa_id
    AND c.empresa_id = NEW.empresa_id
    AND c.contato_id = NEW.contato_id;

  IF FOUND THEN
    INSERT INTO public.rastreamento_eventos (
      empresa_id, tipo, contato_id, conversa_id, conversa_protocolo_id,
      origem_id, campanha_id, link_id, clique_id, origem_registro,
      idempotency_key, metadata_json
    ) VALUES (
      NEW.empresa_id, 'protocolo_iniciado', NEW.contato_id, NEW.conversa_id, NEW.id,
      v_contexto.origem_id, v_contexto.campanha_id, v_contexto.link_id, v_contexto.clique_id,
      'protocolo', 'protocolo:' || NEW.id::text || ':iniciado',
      jsonb_build_object(
        'conversa_protocolo_id', NEW.id,
        'protocolo', NEW.protocolo,
        'tipo_protocolo', NEW.tipo,
        'contato_novo_no_inicio', NEW.contato_novo_no_inicio,
        'iniciado_com_bot', NEW.iniciado_com_bot
      )
    )
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
    RETURN NEW;
  END IF;

  -- Preserva o comportamento legado para contextos incompletos.
  PERFORM public.rastreamento_criar_evento(
    NEW.empresa_id,
    'protocolo_iniciado',
    NEW.contato_id,
    NEW.conversa_id,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    'protocolo',
    'protocolo:' || NEW.id::text || ':iniciado',
    jsonb_build_object(
      'conversa_protocolo_id', NEW.id,
      'protocolo', NEW.protocolo,
      'tipo_protocolo', NEW.tipo,
      'contato_novo_no_inicio', NEW.contato_novo_no_inicio,
      'iniciado_com_bot', NEW.iniciado_com_bot
    ),
    NULL
  );

  RETURN NEW;
END;
$function$

