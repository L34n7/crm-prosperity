-- O estado interno 'reserva' representa um item ainda não ativado.
alter table public.whatsapp_disparo_itens
  drop constraint if exists whatsapp_disparo_itens_status_check;
alter table public.whatsapp_disparo_itens
  add constraint whatsapp_disparo_itens_status_check
  check (status = any(array[
    'pendente','processando','enviado','falha','cancelado','reserva'
  ]::text[])) not valid;
alter table public.whatsapp_disparo_itens
  validate constraint whatsapp_disparo_itens_status_check;
