alter table public.integracoes_api_externas
  add column if not exists padrao boolean not null default false;

with escolhida as (
  select distinct on (empresa_id) id
  from public.integracoes_api_externas
  where status <> 'inativa'
  order by empresa_id, (tipo = 'sgp') desc, created_at asc
)
update public.integracoes_api_externas i
set padrao = true
from escolhida e
where i.id = e.id
  and not exists (
    select 1 from public.integracoes_api_externas p
    where p.empresa_id = i.empresa_id and p.padrao
  );

create unique index if not exists integracoes_api_externas_um_padrao_empresa
  on public.integracoes_api_externas (empresa_id)
  where padrao;

create or replace function public.integracoes_api_externas_garantir_padrao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'inativa' then
    new.padrao := false;
    return new;
  end if;

  if new.padrao then
    update public.integracoes_api_externas
       set padrao = false, updated_at = now()
     where empresa_id = new.empresa_id
       and id is distinct from new.id
       and padrao;
  elsif tg_op = 'INSERT' and not exists (
    select 1 from public.integracoes_api_externas
     where empresa_id = new.empresa_id and padrao and status <> 'inativa'
  ) then
    new.padrao := true;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_integracoes_api_externas_garantir_padrao
  on public.integracoes_api_externas;
create trigger trg_integracoes_api_externas_garantir_padrao
before insert or update of padrao, status
on public.integracoes_api_externas
for each row execute function public.integracoes_api_externas_garantir_padrao();
