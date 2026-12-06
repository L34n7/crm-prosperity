do $test$
declare
  v_c uuid; v_empresa uuid; v_integracao uuid; v_template uuid; v_usuario uuid;
  v_cont public.whatsapp_disparo_contadores%rowtype;
begin
  select empresa_id,integracao_whatsapp_id,template_id,usuario_id
    into v_empresa,v_integracao,v_template,v_usuario
  from public.whatsapp_disparo_campanhas
  where integracao_whatsapp_id is not null and template_id is not null limit 1;
  if v_empresa is null then raise exception 'Sem campanha base para teste'; end if;
  begin
    insert into public.whatsapp_disparo_campanhas(empresa_id,integracao_whatsapp_id,template_id,usuario_id,
      status,total_itens,total_pendentes,total_processando,total_enviados,total_falhas,total_cancelados,
      limite_meta,metadata_json)
    values(v_empresa,v_integracao,v_template,v_usuario,'pendente',2,2,0,0,0,0,2000,
      jsonb_build_object('preparacao_status','concluida','contingencia_reserva_ativa',true,
        'contingencia_modelo','fila_unica','contingencia_meta_quantidade_desejada',2,
        'contingencia_expira_em',now()+interval '72 hours')) returning id into v_c;
    insert into public.whatsapp_disparo_itens(campanha_id,empresa_id,integracao_whatsapp_id,template_id,usuario_id,
      numero,telefone_normalizado,status,metadata_json,created_at,next_attempt_at)
    values
      (v_c,v_empresa,v_integracao,v_template,v_usuario,'5511999999001','5511999999001','pendente','{"ordem":1}',now(),now()),
      (v_c,v_empresa,v_integracao,v_template,v_usuario,'5511999999002','5511999999002','pendente','{"ordem":2}',now()+interval '1 ms',now()),
      (v_c,v_empresa,v_integracao,v_template,v_usuario,'5511999999003','5511999999003','reserva','{"ordem":3,"contato_reserva":true}',now()+interval '2 ms',now()),
      (v_c,v_empresa,v_integracao,v_template,v_usuario,'5511999999004','5511999999004','reserva','{"ordem":4,"contato_reserva":true}',now()+interval '3 ms',now());
    select * into v_cont from public.whatsapp_disparo_contadores where campanha_id=v_c;
    if (v_cont.total,v_cont.pendentes)<>(2,2) then raise exception 'Reserva apareceu no contador'; end if;
    update public.whatsapp_disparo_itens set status='enviado' where campanha_id=v_c and telefone_normalizado='5511999999001';
    update public.whatsapp_disparo_itens set status='falha' where campanha_id=v_c and telefone_normalizado='5511999999002';
    -- Simula a promoção sem consumir capacidade Meta externa.
    update public.whatsapp_disparo_itens set status='pendente' where campanha_id=v_c and telefone_normalizado='5511999999003';
    select * into v_cont from public.whatsapp_disparo_contadores where campanha_id=v_c;
    if (v_cont.total,v_cont.enviados,v_cont.falhas,v_cont.pendentes)<>(3,1,1,1) then raise exception 'Promoção incorreta'; end if;
    update public.whatsapp_disparo_itens set status='enviado' where campanha_id=v_c and telefone_normalizado='5511999999003';
    perform public.recalcular_whatsapp_disparo_campanha(v_c);
    if (select status from public.whatsapp_disparo_campanhas where id=v_c)<>'concluida' then raise exception 'Meta não concluiu'; end if;
    if (select total_itens from public.whatsapp_disparo_campanhas where id=v_c)<>3 then raise exception 'Reserva não usada entrou no total'; end if;
    raise exception using errcode='P9001',message='rollback teste fila unica';
  exception when sqlstate 'P9001' then
    raise notice 'Fila única: reserva invisível, promoção, contadores e conclusão por meta OK';
  end;
end;$test$;