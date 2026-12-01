-- Story específico é um escopo adicional do gatilho palavra-chave.
-- Gatilhos existentes (sem story) não mudam e continuam válidos no WhatsApp/Direct.
ALTER TABLE public.automacao_gatilhos
  ADD COLUMN IF NOT EXISTS instagram_story_id text,
  ADD COLUMN IF NOT EXISTS instagram_integracao_id uuid,
  ADD COLUMN IF NOT EXISTS instagram_story_rotulo text;

ALTER TABLE public.automacao_gatilhos
  ADD CONSTRAINT automacao_gatilhos_story_integracao_par
  CHECK (
    (instagram_story_id IS NULL AND instagram_integracao_id IS NULL)
    OR (instagram_story_id IS NOT NULL AND instagram_integracao_id IS NOT NULL
      AND tipo_gatilho = 'palavra_chave'
      AND length(instagram_story_id) BETWEEN 1 AND 120)
  );

-- Evita dois fluxos competindo pelo mesmo Story + palavra na mesma integração.
-- Permite repetir "quero" no gatilho geral e em Stories diferentes.
CREATE UNIQUE INDEX IF NOT EXISTS automacao_gatilhos_story_palavra_unica
  ON public.automacao_gatilhos
    (empresa_id, instagram_integracao_id, instagram_story_id, lower(coalesce(valor,'')))
  WHERE instagram_story_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS automacao_gatilhos_story_busca_idx
  ON public.automacao_gatilhos(empresa_id, instagram_integracao_id, instagram_story_id)
  WHERE instagram_story_id IS NOT NULL;

COMMENT ON COLUMN public.automacao_gatilhos.instagram_story_id IS
  'ID do Story do Instagram ou * para qualquer Story; NULL equivale ao gatilho geral de palavra-chave.';
COMMENT ON COLUMN public.automacao_gatilhos.instagram_integracao_id IS
  'Integração Instagram cujo Story gerou o gatilho.';
