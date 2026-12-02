-- Corrige a regra da primeira mensagem privada + continuação por fluxo visual.
-- No comentário, a mensagem inicial é obrigatória mesmo quando há fluxo_id.
-- Nas regras tradicionais Direct/Story, mantém-se resposta OU fluxo.
ALTER TABLE public.instagram_regras_automacao
  DROP CONSTRAINT IF EXISTS instagram_regras_resposta_ou_fluxo;

ALTER TABLE public.instagram_regras_automacao
  ADD CONSTRAINT instagram_regras_resposta_ou_fluxo
  CHECK (
    (
      evento = 'comment'
      AND char_length(btrim(resposta)) BETWEEN 1 AND 1000
    )
    OR
    (
      evento IN ('direct', 'story_reply')
      AND (
        (fluxo_id IS NULL AND char_length(btrim(resposta)) BETWEEN 1 AND 1000)
        OR (fluxo_id IS NOT NULL AND resposta = '')
      )
    )
  );
