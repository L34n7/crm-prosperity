-- Reduz amplificacao de triggers para mensagens de disparos em massa.
-- A logica das funcoes permanece intacta; os WHEN evitam invocacoes que
-- seriam descartadas imediatamente dentro das proprias funcoes.

drop trigger if exists agenda_automacoes_processar_resposta_trigger on public.mensagens;
create trigger agenda_automacoes_processar_resposta_trigger
after insert on public.mensagens
for each row
when (new.origem = 'recebida' and new.remetente_tipo = 'contato')
execute function public.agenda_automacoes_processar_resposta_whatsapp();

drop trigger if exists trg_lead_enfileirar_mensagem on public.mensagens;
create trigger trg_lead_enfileirar_mensagem
after insert on public.mensagens
for each row
when (new.remetente_tipo = 'contato')
execute function public.crmar_lead_enfileirar_mensagem();

drop trigger if exists rastreamento_evento_primeira_mensagem on public.mensagens;
create trigger rastreamento_evento_primeira_mensagem
after insert on public.mensagens
for each row
when (new.remetente_tipo = 'contato' or new.origem = 'recebida')
execute function public.rastreamento_evento_primeira_mensagem();

drop trigger if exists trg_registrar_prazo_atendimento_humano on public.mensagens;
create trigger trg_registrar_prazo_atendimento_humano
after insert on public.mensagens
for each row
when (new.remetente_tipo = 'usuario' and new.origem = 'enviada')
execute function public.registrar_prazo_atendimento_humano_por_mensagem();

drop trigger if exists mensagens_rotina_saida_outbox on public.mensagens;
create trigger mensagens_rotina_saida_outbox
after insert on public.mensagens
for each row
when (
  new.remetente_tipo is distinct from 'contato'
  and new.status_envio is distinct from 'falha'
  and not coalesce(new.metadata_json ? 'campanha_disparo_id', false)
  and not coalesce(new.metadata_json ? 'item_disparo_id', false)
  and lower(coalesce(new.metadata_json ->> 'tipo', '')) not like 'disparo_%'
)
execute function public.rotina_registrar_mensagem_saida_outbox();
