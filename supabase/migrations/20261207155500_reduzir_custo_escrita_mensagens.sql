-- Reduz o custo de escrita em mensagens removendo indices simples redundantes
-- e evitando invocar triggers especializados para mensagens que nao se aplicam.

drop index if exists public.idx_mensagens_empresa_id;
drop index if exists public.idx_mensagens_tipo_msg_btree;
drop index if exists public.idx_mensagens_origem_btree;

drop trigger if exists crm_renderizar_template_agenda_no_chat_trigger on public.mensagens;
create trigger crm_renderizar_template_agenda_no_chat_trigger
before insert on public.mensagens
for each row
when (
  new.origem = 'automatica'
  and coalesce(new.metadata_json ->> 'agenda_automacao', 'false') = 'true'
)
execute function public.crm_renderizar_template_agenda_no_chat();

drop trigger if exists trg_mensagens_sanitizar_saida_estruturada_agente_ia on public.mensagens;
create trigger trg_mensagens_sanitizar_saida_estruturada_agente_ia
before insert or update of conteudo, metadata_json on public.mensagens
for each row
when (
  new.remetente_tipo = 'bot'
  and coalesce(new.metadata_json ->> 'origem', '') in ('agente_ia', 'agente_ia_negocio')
)
execute function public.mensagens_sanitizar_saida_estruturada_agente_ia();
