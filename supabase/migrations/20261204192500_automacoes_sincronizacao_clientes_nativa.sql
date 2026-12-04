-- Sincronização de clientes integrada ao mecanismo central Criar automação.
-- A execução operacional permanece paginada, enquanto a origem do agendamento,
-- histórico e o status pertencem ao cadastro nativo de automações.
alter table public.integracao_clientes_execucoes
  add column if not exists automacao_id uuid
  references public.rotina_automacoes(id) on delete set null,
  add column if not exists automacao_execucao_id uuid
  references public.rotina_automacao_execucoes(id) on delete set null,
  add column if not exists dia_programado date;

create unique index if not exists integracao_clientes_execucoes_automacao_dia_unique
  on public.integracao_clientes_execucoes (automacao_id, dia_programado)
  where automacao_id is not null and dia_programado is not null;

create index if not exists integracao_clientes_execucoes_automacao_idx
  on public.integracao_clientes_execucoes (empresa_id, automacao_id, iniciado_em desc);

-- A tabela integracao_clientes_rotinas da versão anterior não é mais usada.
-- Mantida por compatibilidade, sem permitir novos cadastros por essa via.
