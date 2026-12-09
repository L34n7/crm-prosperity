SET LOCAL lock_timeout = '3s';
-- Protocolos: preservar eventos e auditoria, eliminar escritas sem mudança e ordenação redundante.
-- started_at é NOT NULL; usa índices existentes sem criar outros.
CREATE OR REPLACE FUNCTION public.rastreamento_evento_recalcular_resultados()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Ambos os lados enxergam a mesma versão final do evento.
    IF OLD.conversa_protocolo_id IS NOT DISTINCT FROM NEW.conversa_protocolo_id
      AND (NEW.conversa_protocolo_id IS NOT NULL OR OLD.contato_id IS NOT DISTINCT FROM NEW.contato_id) THEN
      PERFORM public.recalcular_resultado_protocolo(NEW.conversa_protocolo_id);
      IF NEW.conversa_protocolo_id IS NULL THEN
        PERFORM public.recalcular_classificacao_contato(NEW.contato_id);
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.recalcular_resultado_protocolo(
      OLD.conversa_protocolo_id
    );

    IF OLD.conversa_protocolo_id IS NULL THEN
      PERFORM public.recalcular_classificacao_contato(OLD.contato_id);
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM public.recalcular_resultado_protocolo(
      NEW.conversa_protocolo_id
    );

    IF NEW.conversa_protocolo_id IS NULL THEN
      PERFORM public.recalcular_classificacao_contato(NEW.contato_id);
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.recalcular_classificacao_contato(p_contato_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
declare
  v_protocolo record;
  v_evento record;
  v_classificacao text;
  v_status_lead text;
  v_empresa_id uuid;
begin
  if p_contato_id is null then
    return;
  end if;

  -- Eventos de rastreamento e recálculos de protocolos nunca rebaixam
  -- um contato convertido, inclusive quando o status foi definido manualmente.
  select classificacao, empresa_id into v_classificacao, v_empresa_id
    from public.contatos where id=p_contato_id for no key update;
  if not found then return; end if;
  if v_classificacao = 'convertido' then return; end if;

  select
    cp.id,
    cp.resultado,
    cp.resultado_em,
    cp.resultado_evento_id,
    cp.started_at as iniciado_em
  into v_protocolo
  from public.conversa_protocolos cp
  where cp.contato_id = p_contato_id and cp.empresa_id = v_empresa_id
  order by cp.started_at desc, cp.created_at desc
  limit 1;

  if v_protocolo.id is not null then
    v_classificacao := case
      when v_protocolo.resultado = 'convertido' then 'convertido'
      when v_protocolo.resultado = 'perdido' then 'perdido'
      else 'qualificado'
    end;

    v_status_lead := case
      when v_classificacao = 'convertido' then 'cliente'
      else v_classificacao
    end;

    update public.contatos
    set
      classificacao = v_classificacao,
      status_lead = v_status_lead,
      classificacao_atualizada_em =
        coalesce(v_protocolo.resultado_em, v_protocolo.iniciado_em, now()),
      classificacao_evento_id = v_protocolo.resultado_evento_id,
      classificacao_protocolo_id = v_protocolo.id,
      updated_at = now()
    where id = p_contato_id
      and (classificacao, status_lead, classificacao_atualizada_em, classificacao_evento_id, classificacao_protocolo_id)
        is distinct from (v_classificacao, v_status_lead, coalesce(v_protocolo.resultado_em, v_protocolo.iniciado_em, now()), v_protocolo.resultado_evento_id, v_protocolo.id);

    return;
  end if;

  select
    e.id,
    public.rastreamento_classificacao_evento(e.tipo, e.metadata_json)
      as classificacao,
    e.ocorrido_em
  into v_evento
  from public.rastreamento_eventos e
  where e.contato_id = p_contato_id
    and e.conversa_protocolo_id is null
    and public.rastreamento_classificacao_evento(
      e.tipo,
      e.metadata_json
    ) is not null
  order by e.ocorrido_em desc, e.created_at desc, e.id desc
  limit 1;

  v_classificacao := case
    when v_evento.classificacao in ('convertido', 'perdido')
      then v_evento.classificacao
    else 'qualificado'
  end;

  v_status_lead := case
    when v_classificacao = 'convertido' then 'cliente'
    else v_classificacao
  end;

  update public.contatos
  set
    classificacao = v_classificacao,
    status_lead = v_status_lead,
    classificacao_atualizada_em = coalesce(v_evento.ocorrido_em, now()),
    classificacao_evento_id = v_evento.id,
    classificacao_protocolo_id = null,
    updated_at = now()
  where id = p_contato_id
    and (classificacao, status_lead, classificacao_atualizada_em, classificacao_evento_id, classificacao_protocolo_id)
      is distinct from (v_classificacao, v_status_lead, coalesce(v_evento.ocorrido_em, now()), v_evento.id, null::uuid);
end;
$function$;

CREATE OR REPLACE FUNCTION public.recalcular_resultado_protocolo(p_protocolo_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_evento record;
  v_contato_id uuid;
  v_valor numeric(14, 2);
BEGIN
  IF p_protocolo_id IS NULL THEN
    RETURN;
  END IF;

  SELECT
    e.id,
    public.rastreamento_classificacao_evento(e.tipo, e.metadata_json)
      AS resultado,
    e.ocorrido_em
  INTO v_evento
  FROM public.rastreamento_eventos e
  WHERE e.conversa_protocolo_id = p_protocolo_id
    AND public.rastreamento_classificacao_evento(
      e.tipo,
      e.metadata_json
    ) IS NOT NULL
  ORDER BY e.ocorrido_em DESC, e.created_at DESC, e.id DESC
  LIMIT 1;

  SELECT COALESCE(SUM(COALESCE(e.valor, 0)), 0)
  INTO v_valor
  FROM public.rastreamento_eventos e
  WHERE e.conversa_protocolo_id = p_protocolo_id
    AND public.rastreamento_classificacao_evento(
      e.tipo,
      e.metadata_json
    ) = 'convertido';

  UPDATE public.conversa_protocolos
  SET
    resultado = COALESCE(v_evento.resultado, 'em_andamento'),
    resultado_em = v_evento.ocorrido_em,
    resultado_evento_id = v_evento.id,
    valor_convertido = COALESCE(v_valor, 0),
    updated_at = now()
  WHERE id = p_protocolo_id
    AND (resultado, resultado_em, resultado_evento_id, valor_convertido)
      IS DISTINCT FROM (COALESCE(v_evento.resultado, 'em_andamento'), v_evento.ocorrido_em, v_evento.id, COALESCE(v_valor, 0))
  RETURNING contato_id INTO v_contato_id;

  -- A classificação ainda precisa ser reconciliada quando o resultado não mudou.
  IF NOT FOUND THEN
    SELECT contato_id INTO v_contato_id FROM public.conversa_protocolos WHERE id = p_protocolo_id;
  END IF;

  PERFORM public.recalcular_classificacao_contato(v_contato_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.vincular_evento_ao_protocolo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_metadata_protocolo text;
  v_contato_novo boolean;
BEGIN
  IF NEW.conversa_protocolo_id IS NULL THEN
    v_metadata_protocolo :=
      NULLIF(BTRIM(NEW.metadata_json->>'conversa_protocolo_id'), '');

    IF v_metadata_protocolo ~*
      '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    THEN
      SELECT cp.id
      INTO NEW.conversa_protocolo_id
      FROM public.conversa_protocolos cp
      WHERE cp.id = v_metadata_protocolo::uuid
        AND cp.empresa_id = NEW.empresa_id
      LIMIT 1;
    END IF;
  END IF;

  IF NEW.conversa_protocolo_id IS NULL
    AND NEW.agendamento_id IS NOT NULL
  THEN
    SELECT aa.conversa_protocolo_id
    INTO NEW.conversa_protocolo_id
    FROM public.agenda_agendamentos aa
    WHERE aa.id = NEW.agendamento_id
      AND aa.empresa_id = NEW.empresa_id;
  END IF;

  IF NEW.conversa_protocolo_id IS NULL
    AND NEW.conversa_id IS NOT NULL
  THEN
    SELECT cp.id
    INTO NEW.conversa_protocolo_id
    FROM public.conversa_protocolos cp
    WHERE cp.empresa_id = NEW.empresa_id
      AND cp.conversa_id = NEW.conversa_id
      AND cp.started_at <= COALESCE(NEW.ocorrido_em, now())
      AND (
        cp.closed_at IS NULL
        OR cp.closed_at >= COALESCE(NEW.ocorrido_em, now())
      )
    ORDER BY cp.started_at DESC, cp.created_at DESC
    LIMIT 1;
  END IF;

  IF NEW.conversa_protocolo_id IS NOT NULL THEN
    SELECT
      COALESCE(NEW.contato_id, cp.contato_id),
      COALESCE(NEW.conversa_id, cp.conversa_id),
      cp.contato_novo_no_inicio
    INTO
      NEW.contato_id,
      NEW.conversa_id,
      v_contato_novo
    FROM public.conversa_protocolos cp
    WHERE cp.id = NEW.conversa_protocolo_id
      AND cp.empresa_id = NEW.empresa_id;

    NEW.metadata_json :=
      COALESCE(NEW.metadata_json, '{}'::jsonb)
      || jsonb_build_object(
        'conversa_protocolo_id',
        NEW.conversa_protocolo_id,
        'contato_novo_no_inicio',
        COALESCE(v_contato_novo, false)
      );
  END IF;

  RETURN NEW;
END;
$function$;
