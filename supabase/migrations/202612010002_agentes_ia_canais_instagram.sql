-- Multi-canal nativo: escopo do agente de IA por integração e canal.
-- Mantém os agentes legados no WhatsApp; Instagram exige seleção explícita.
ALTER TABLE public.agentes_ia
  ADD COLUMN IF NOT EXISTS integracoes_instagram_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS atende_whatsapp boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.agentes_ia.integracoes_instagram_ids
  IS 'Integrações Instagram autorizadas explicitamente para o agente; vazio significa Instagram desativado.';
COMMENT ON COLUMN public.agentes_ia.atende_whatsapp
  IS 'Compatibilidade: true para agentes pré-existentes; false permite agente exclusivo Instagram.';
CREATE INDEX IF NOT EXISTS agentes_ia_instagram_ativos_idx
  ON public.agentes_ia USING gin(integracoes_instagram_ids)
  WHERE status = 'ativo';
