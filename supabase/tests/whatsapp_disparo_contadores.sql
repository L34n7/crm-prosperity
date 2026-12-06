-- Teste de integração transacional: usa uma tabela temporária para exercitar
-- os triggers reais, sem enviar mensagens ou alterar itens de clientes.
-- A subtransação é revertida inclusive em caso de sucesso.
do $test$
declare
  v_id uuid;
  v_antes public.whatsapp_disparo_contadores%rowtype;
  v_atual public.whatsapp_disparo_contadores%rowtype;
  v_xmin text;
begin
  select campanha_id into v_id from public.whatsapp_disparo_contadores
  order by campanha_id limit 1;
  if v_id is null then raise exception 'Teste requer uma campanha existente'; end if;
  begin
    select * into v_antes from public.whatsapp_disparo_contadores where campanha_id=v_id for update;
    create temporary table teste_disparo_contadores(id integer primary key,campanha_id uuid,status text,metadata text) on commit drop;
    create trigger teste_insert after insert on teste_disparo_contadores referencing new table as novos
      for each statement execute function public.aplicar_whatsapp_disparo_contadores();
    create trigger teste_update after update on teste_disparo_contadores referencing old table as antigos new table as novos
      for each statement execute function public.aplicar_whatsapp_disparo_contadores();
    create trigger teste_delete after delete on teste_disparo_contadores referencing old table as antigos
      for each statement execute function public.aplicar_whatsapp_disparo_contadores();

    insert into teste_disparo_contadores values(1,v_id,'pendente',null),(2,v_id,'pendente',null),(3,v_id,'pendente',null);
    select * into v_atual from public.whatsapp_disparo_contadores where campanha_id=v_id;
    if v_atual.pendentes<>v_antes.pendentes+3 or v_atual.total<>v_antes.total+3 then raise exception 'Inserção em lote'; end if;
    update teste_disparo_contadores set status='processando' where id in (1,2);
    select * into v_atual from public.whatsapp_disparo_contadores where campanha_id=v_id;
    if v_atual.pendentes<>v_antes.pendentes+1 or v_atual.processando<>v_antes.processando+2 then raise exception 'Reivindicação'; end if;
    update teste_disparo_contadores set status='enviado' where id=1;
    update teste_disparo_contadores set status='falha' where id=2;
    update teste_disparo_contadores set status='cancelado' where id=3;
    select * into v_atual from public.whatsapp_disparo_contadores where campanha_id=v_id;
    if (v_atual.pendentes,v_atual.processando,v_atual.enviados,v_atual.falhas,v_atual.cancelados)
      <> (v_antes.pendentes,v_antes.processando,v_antes.enviados+1,v_antes.falhas+1,v_antes.cancelados+1) then raise exception 'Resultados'; end if;
    select ctid::text into v_xmin from public.whatsapp_disparo_contadores where campanha_id=v_id;
    update teste_disparo_contadores set status='enviado',metadata='webhook repetido' where id=1;
    if v_xmin is distinct from (select ctid::text from public.whatsapp_disparo_contadores where campanha_id=v_id) then raise exception 'Webhook repetido gravou resumo'; end if;
    update teste_disparo_contadores set status='falha' where id=1;
    update teste_disparo_contadores set status='pendente' where id=2;
    select * into v_atual from public.whatsapp_disparo_contadores where campanha_id=v_id;
    if (v_atual.pendentes,v_atual.enviados,v_atual.falhas) <> (v_antes.pendentes+1,v_antes.enviados,v_antes.falhas+1) then raise exception 'Falha tardia e retentativa'; end if;
    delete from teste_disparo_contadores;
    select * into v_atual from public.whatsapp_disparo_contadores where campanha_id=v_id;
    if v_atual is distinct from v_antes then raise exception 'Exclusão'; end if;
    raise exception using errcode='P9001',message='rollback de teste bem-sucedido';
  exception when sqlstate 'P9001' then
    raise notice 'Contadores: inserção, reivindicação, resultados, no-op, falha tardia, retry e exclusão OK';
  end;
end;
$test$;
