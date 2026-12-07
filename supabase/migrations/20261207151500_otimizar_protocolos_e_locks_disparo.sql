-- Remove indices redundantes de protocolos e alinha a recuperacao de locks
-- com a regra atual, que permite recuperar tentativas > 0 sem message_id.

drop index if exists public.idx_conversa_protocolos_ativo;
drop index if exists public.idx_conversa_protocolos_busca;

drop index if exists public.whatsapp_disparo_itens_lock_expirado_idx;
create index whatsapp_disparo_itens_lock_expirado_idx
  on public.whatsapp_disparo_itens (campanha_id, locked_at)
  where status = 'processando' and message_id is null;
