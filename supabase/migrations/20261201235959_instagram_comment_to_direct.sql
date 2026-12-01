-- Aplicada no Supabase CRM Prosperity em 01/12/2026.
-- Apenas campos e índices aditivos; a integração permanece restrita ao piloto.
ALTER TABLE public.instagram_regras_automacao
  ADD COLUMN IF NOT EXISTS instagram_media_id text;
ALTER TABLE public.instagram_automacao_eventos
  ADD COLUMN IF NOT EXISTS instagram_destinatario_id text,
  ADD COLUMN IF NOT EXISTS resposta_recebida_em timestamptz;
CREATE INDEX IF NOT EXISTS instagram_regras_automacao_media_idx
  ON public.instagram_regras_automacao (integracao_instagram_id, instagram_media_id)
  WHERE evento = 'comment' AND ativo = true;
CREATE INDEX IF NOT EXISTS instagram_automacao_comentario_pendente_idx
  ON public.instagram_automacao_eventos
  (integracao_instagram_id, instagram_destinatario_id, created_at DESC)
  WHERE evento = 'comment' AND status = 'enviada' AND resposta_recebida_em IS NULL
    AND instagram_destinatario_id IS NOT NULL;
