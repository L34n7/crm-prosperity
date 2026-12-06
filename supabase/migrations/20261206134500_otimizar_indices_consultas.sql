-- Auditoria de consultas/indices 2026-12-06.
-- Remove estruturas comprovadamente redundantes e adiciona indice seletivo
-- para a recuperacao de locks expirados da fila de disparos.

-- A constraint UNIQUE (empresa_id, telefone) ja cobre integralmente este indice.
drop index if exists public.idx_contatos_empresa_telefone;

-- mensagem_externa_id ja possui indice UNIQUE, que e mais seletivo.
-- O indice composto abaixo nao registrou uso e replica a mesma busca por ID externo.
drop index if exists public.mensagens_empresa_externa_idx;

-- B-tree pode ser percorrido nos dois sentidos. Mantemos a variante DESC,
-- que possui uso real, e removemos a variante ASC sem uso.
drop index if exists public.idx_mensagens_conversa_id_created_at;

-- A rotina de recuperacao de locks roda continuamente. O indice parcial evita
-- percorrer itens finais para localizar somente processamentos sem message_id.
create index if not exists whatsapp_disparo_itens_lock_expirado_idx
on public.whatsapp_disparo_itens (locked_at, campanha_id)
where status = 'processando'
  and tentativas = 0
  and message_id is null;
