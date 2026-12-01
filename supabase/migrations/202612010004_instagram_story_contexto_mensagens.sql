-- Preserva o contexto de origem da mensagem sem regravar toda a metadata_json
-- (transcrições de áudio e leitura de arquivos podem ocorrer em paralelo).
CREATE OR REPLACE FUNCTION public.instagram_registrar_contexto_story(
  p_integracao_id uuid,
  p_mid text,
  p_story_id text,
  p_origem text
) RETURNS void
LANGUAGE plpgsql
SET search_path = public,pg_temp
AS $$
BEGIN
  IF p_mid IS NULL OR btrim(p_mid)='' THEN RETURN; END IF;
  UPDATE public.mensagens
  SET metadata_json = jsonb_set(
    coalesce(metadata_json,'{}'::jsonb),
    '{instagram}',
    coalesce(metadata_json->'instagram','{}'::jsonb) ||
      jsonb_build_object(
        'story_id', nullif(btrim(p_story_id),''),
        'story_resolucao', left(coalesce(p_origem,'nao_identificado'),30)
      ),
    true
  )
  WHERE mensagem_externa_id = p_mid
    AND empresa_id='4fc69d8c-52e3-4756-aaa1-d86db217c376'::uuid
    AND metadata_json->'instagram'->>'integracao_id' = p_integracao_id::text;
END;
$$;
COMMENT ON FUNCTION public.instagram_registrar_contexto_story(uuid,text,text,text)
  IS 'Salva ID do Story, quando disponibilizado pela Meta, sem sobrescrever transcrição de áudio.';

-- Somente o backend de serviço pode anexar contexto a mensagens.
REVOKE EXECUTE ON FUNCTION public.instagram_registrar_contexto_story(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instagram_registrar_contexto_story(uuid,text,text,text)
  TO service_role;
