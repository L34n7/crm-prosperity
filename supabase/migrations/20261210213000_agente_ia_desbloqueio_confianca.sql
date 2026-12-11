alter table public.agente_ia_ferramentas
  drop constraint if exists agente_ia_ferramentas_tipo_check;

alter table public.agente_ia_ferramentas
  add constraint agente_ia_ferramentas_tipo_check
  check (tipo = any(array[
    'consultar_conhecimento','consultar_agenda','criar_agendamento',
    'remarcar_agendamento','cancelar_agendamento','consultar_contato',
    'transferir_humano','consultar_produtos_estoque','informar_valor_produto',
    'consultar_servicos','consultar_imoveis','registrar_interesse_preferencia',
    'realizar_venda','gerar_cotacao_veicular','enviar_material',
    'interpretar_arquivo','consultar_cliente_integracao',
    'solicitar_cobranca_integracao','desbloqueio_confianca_integracao'
  ]::text[]));
