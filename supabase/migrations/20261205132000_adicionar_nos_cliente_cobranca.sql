alter table public.automacao_nos drop constraint if exists automacao_nos_tipo_no_check;
alter table public.automacao_nos add constraint automacao_nos_tipo_no_check
check (tipo_no = any (array['inicio','enviar_texto','pergunta_opcoes','pergunta_livre_ia','transferir_setor','encerrar','enviar_imagem','enviar_video','enviar_audio','enviar_arquivo','enviar_botoes','botao_redirect','avaliacao','capturar_resposta','agendar_disparo','agenda_buscar_agendamento','agenda_escolher_horario','agenda_criar_agendamento','agenda_remarcar_agendamento','agenda_cancelar_agendamento','interpretar_arquivo_ia','consultar_estoque','checkout_pagamento','consultar_cliente','solicitar_cobranca']::text[])) not valid;
alter table public.automacao_nos validate constraint automacao_nos_tipo_no_check;
