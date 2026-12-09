-- Corrige o trigger financeiro para não acessar OLD durante INSERT.
-- A primeira carga financeira estabelece apenas o baseline; eventos de transição
-- passam a ser emitidos somente quando já existe um snapshot anterior.
create or replace function public.integracao_clientes_titulo_eventos()
returns trigger
language plpgsql
security definer
set search_path=public
as $$
declare
  v_status text := lower(coalesce(new.dados->>'status',''));
  v_status_ant text := '';
  v_vencimento date;
  v_pagamento text := nullif(btrim(coalesce(new.dados->>'pagamento','')), '');
  v_pagamento_ant text := null;
  v_evento text;
  v_chave text;
  v_payload jsonb;
  v_tem_snapshot_anterior boolean := false;
begin
  if tg_op='UPDATE' then
    v_status_ant := lower(coalesce(old.dados->>'status',''));
    v_pagamento_ant := nullif(btrim(coalesce(old.dados->>'pagamento','')), '');
    v_tem_snapshot_anterior := true;
  else
    select financeiro_atualizado_em is not null into v_tem_snapshot_anterior
    from public.integracao_clientes_vinculos
    where id=new.cliente_vinculo_id
      and empresa_id=new.empresa_id
      and integracao_id=new.integracao_id;
    v_tem_snapshot_anterior := coalesce(v_tem_snapshot_anterior,false);
  end if;

  begin
    v_vencimento := nullif(new.dados->>'vencimento','')::date;
  exception when others then
    v_vencimento := null;
  end;

  v_payload := jsonb_build_object('titulo_externo_id',new.titulo_externo_id,'gerado_em',now());

  if tg_op='INSERT' and v_tem_snapshot_anterior then
    v_evento := 'sgp.fatura.criada';
    v_chave := 'sgp:fatura:criada:'||new.integracao_id||':'||new.titulo_externo_id;
    insert into public.integracao_eventos_outbox(
      empresa_id,integracao_id,sistema,recurso,evento,entidade_tipo,entidade_id,
      evento_chave,payload_json,status,tentativas,max_tentativas,processar_em
    ) values (
      new.empresa_id,new.integracao_id,'sgp','titulos',v_evento,'fatura',
      new.titulo_externo_id,v_chave,v_payload,'pendente',0,5,now()
    )
    on conflict(empresa_id,integracao_id,evento_chave) do nothing;
  end if;

  if v_tem_snapshot_anterior then
    if (v_pagamento is not null and (v_pagamento_ant is null or v_pagamento_ant<>v_pagamento))
       or (v_status ~ 'pag|quit|baix' and v_status_ant !~ 'pag|quit|baix') then
      v_evento := 'sgp.pagamento.confirmado';
      v_chave := 'sgp:pagamento:'||new.integracao_id||':'||new.titulo_externo_id||':'||coalesce(v_pagamento,v_status);
      insert into public.integracao_eventos_outbox(
        empresa_id,integracao_id,sistema,recurso,evento,entidade_tipo,entidade_id,
        evento_chave,payload_json,status,tentativas,max_tentativas,processar_em
      ) values (
        new.empresa_id,new.integracao_id,'sgp','titulos',v_evento,'fatura',
        new.titulo_externo_id,v_chave,v_payload,'pendente',0,5,now()
      )
      on conflict(empresa_id,integracao_id,evento_chave) do nothing;
    elsif v_status ~ 'cancel' and v_status_ant !~ 'cancel' then
      v_evento := 'sgp.fatura.cancelada';
      v_chave := 'sgp:fatura:cancelada:'||new.integracao_id||':'||new.titulo_externo_id;
      insert into public.integracao_eventos_outbox(
        empresa_id,integracao_id,sistema,recurso,evento,entidade_tipo,entidade_id,
        evento_chave,payload_json,status,tentativas,max_tentativas,processar_em
      ) values (
        new.empresa_id,new.integracao_id,'sgp','titulos',v_evento,'fatura',
        new.titulo_externo_id,v_chave,v_payload,'pendente',0,5,now()
      )
      on conflict(empresa_id,integracao_id,evento_chave) do nothing;
    end if;

    if v_pagamento is null and v_status !~ 'pag|quit|baix|cancel' and v_vencimento is not null then
      if v_vencimento=current_date then
        v_evento := 'sgp.fatura.vence_hoje';
      elsif v_vencimento<current_date then
        v_evento := 'sgp.fatura.vencida';
      elsif v_vencimento between current_date+1 and current_date+7 then
        v_evento := 'sgp.fatura.vencimento_proximo';
        v_payload := v_payload || jsonb_build_object('dias_para_vencimento',v_vencimento-current_date);
      else
        v_evento := null;
      end if;
      if v_evento is not null then
        v_chave := v_evento||':'||new.integracao_id||':'||new.titulo_externo_id||':'||current_date;
        insert into public.integracao_eventos_outbox(
          empresa_id,integracao_id,sistema,recurso,evento,entidade_tipo,entidade_id,
          evento_chave,payload_json,status,tentativas,max_tentativas,processar_em
        ) values (
          new.empresa_id,new.integracao_id,'sgp','titulos',v_evento,'fatura',
          new.titulo_externo_id,v_chave,v_payload,'pendente',0,5,now()
        )
        on conflict(empresa_id,integracao_id,evento_chave) do nothing;
      end if;
    end if;
  end if;

  return new;
end;
$$;