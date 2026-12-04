-- Nicho comercial de provedores de internet.
-- Aproveita o cadastro de pessoas sem introduzir campos de contrato
-- antes da aprovação do modelo de sincronização SGP.
insert into public.nichos (
  codigo, nome, grupo, rotulo_cadastro_singular, rotulo_cadastro_plural, ordem, ativo
) values (
  'provedor_internet', 'Provedor de internet', 'comercial', 'Cliente', 'Clientes', 25, true
)
on conflict (codigo) do update set
  nome = excluded.nome,
  grupo = excluded.grupo,
  rotulo_cadastro_singular = excluded.rotulo_cadastro_singular,
  rotulo_cadastro_plural = excluded.rotulo_cadastro_plural,
  ordem = excluded.ordem,
  ativo = true,
  updated_at = now();

insert into public.nicho_modulos (nicho_id, modulo_codigo, obrigatorio)
select id, 'cadastros.pessoas', true
from public.nichos
where codigo = 'provedor_internet'
on conflict (nicho_id, modulo_codigo) do update set
  obrigatorio = excluded.obrigatorio;
