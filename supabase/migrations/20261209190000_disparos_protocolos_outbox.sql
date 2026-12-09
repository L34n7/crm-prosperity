-- Confirmation inbox/outbox: independent of whether the HTTP result is already stored.
create table public.whatsapp_disparo_protocolos_outbox (
  phone_number_id text not null,
  message_id text not null,
  status_meta text not null check (status_meta in ('entregue','lida','resposta')),
  confirmado_em timestamptz not null default now(),
  processado_em timestamptz,
  tentativas integer not null default 0,
  proxima_tentativa_em timestamptz not null default now(),
  ultimo_erro text,
  primary key (phone_number_id,message_id)
);
alter table public.whatsapp_disparo_protocolos_outbox enable row level security;
revoke all on public.whatsapp_disparo_protocolos_outbox from anon,authenticated;
grant select,insert,update,delete on public.whatsapp_disparo_protocolos_outbox to service_role;
create index whatsapp_disparo_protocolos_outbox_pendentes
  on public.whatsapp_disparo_protocolos_outbox(confirmado_em)
  where processado_em is null;

create function public.registrar_confirmacoes_disparo_protocolo(p_eventos jsonb)
returns void language sql set search_path = '' as $$
  insert into public.whatsapp_disparo_protocolos_outbox(phone_number_id,message_id,status_meta)
  select distinct on (e.phone_number_id,e.message_id) e.phone_number_id,e.message_id,e.status_meta
  from jsonb_to_recordset(p_eventos) e(phone_number_id text,message_id text,status_meta text)
  where nullif(e.phone_number_id,'') is not null and nullif(e.message_id,'') is not null
    and e.status_meta in ('entregue','lida','resposta')
    and (e.status_meta <> 'resposta' or not exists (select 1 from public.mensagens m where m.mensagem_externa_id=e.message_id))
  order by e.phone_number_id,e.message_id,case e.status_meta when 'lida' then 0 when 'resposta' then 1 else 2 end
  on conflict (phone_number_id,message_id) do update set status_meta=excluded.status_meta
  where whatsapp_disparo_protocolos_outbox.status_meta='entregue' and excluded.status_meta='lida';
$$;

-- Process one item per transaction; QStash and cron can safely overlap.
create function public.materializar_proximo_protocolo_disparo()
returns boolean language plpgsql set search_path = '' as $$
declare
  o public.whatsapp_disparo_protocolos_outbox%rowtype;
  l public.whatsapp_disparos_logs%rowtype;
  c public.conversas%rowtype;
  v_protocolo uuid;
  v_existente public.mensagens%rowtype;
  v_tipo text := 'abertura';
begin
  if not pg_catalog.pg_try_advisory_xact_lock(7126030919) then return false; end if;
  select x.* into o
  from public.whatsapp_disparo_protocolos_outbox x
  where x.processado_em is null and x.proxima_tentativa_em<=now() and exists (
    select 1 from public.whatsapp_disparos_logs lg
    join public.integracoes_whatsapp iw on iw.id=lg.integracao_whatsapp_id and iw.empresa_id=lg.empresa_id
    join public.whatsapp_disparo_itens i on i.id=lg.item_disparo_id and i.empresa_id=lg.empresa_id
      and i.campanha_id=lg.campanha_disparo_id and i.message_id=lg.message_id
    where lg.message_id=x.message_id and iw.phone_number_id=x.phone_number_id
      and lg.metadata_json->>'materializacao_protocolo_pendente'='true'
      and i.status='enviado' and lg.status='sucesso'
      and (x.status_meta='resposta' or lg.metadata_json->>'ultimo_status_meta' in ('entregue','lida'))
  )
  order by x.confirmado_em limit 1 for update of x skip locked;
  if not found then return false; end if;

  begin
  select lg.* into strict l from public.whatsapp_disparos_logs lg
    join public.integracoes_whatsapp iw on iw.id=lg.integracao_whatsapp_id and iw.empresa_id=lg.empresa_id
    where lg.message_id=o.message_id and iw.phone_number_id=o.phone_number_id
      and lg.metadata_json->>'materializacao_protocolo_pendente'='true'
    order by lg.created_at desc limit 1;
  perform 1 from public.whatsapp_disparo_itens i where i.id=l.item_disparo_id
    and i.empresa_id=l.empresa_id and i.message_id=l.message_id and i.status='enviado' for update;
  if not found then return false; end if;
  if not exists(select 1 from public.contatos ct where ct.id=l.contato_id and ct.empresa_id=l.empresa_id) then
    raise exception 'Contato inválido para materialização';
  end if;
  select * into v_existente from public.mensagens where mensagem_externa_id=l.message_id;
  if found then
    if v_existente.empresa_id<>l.empresa_id then raise exception 'Mensagem de outra empresa'; end if;
    select * into strict c from public.conversas where id=v_existente.conversa_id and empresa_id=l.empresa_id;
    v_protocolo:=v_existente.conversa_protocolo_id;
  else
    select * into c from public.conversas
      where empresa_id=l.empresa_id and contato_id=l.contato_id and integracao_whatsapp_id=l.integracao_whatsapp_id
        and canal='whatsapp' and origem_atendimento is distinct from 'historico_coexistence'
      order by (status in ('aberta','bot','fila','em_atendimento','aguardando_cliente')) desc,created_at desc
      limit 1 for update;
    if not found then
      insert into public.conversas(empresa_id,contato_id,integracao_whatsapp_id,status,canal,origem_atendimento,assunto,started_at,last_message_at)
      values(l.empresa_id,l.contato_id,l.integracao_whatsapp_id,'aberta','whatsapp','reativacao','Atendimento iniciado via WhatsApp',l.created_at,l.created_at)
      returning * into c;
    elsif c.status in ('encerrada','encerrado_manual','encerrado_24h','encerrado_aut') and (c.closed_at is null or c.closed_at < l.created_at) then
      v_tipo:='reabertura';
      update public.conversa_protocolos set ativo=false,closed_at=coalesce(closed_at,now())
        where empresa_id=l.empresa_id and conversa_id=c.id and ativo;
      update public.conversas set status='aberta',origem_atendimento='reativacao',closed_at=null,
        started_at=l.created_at,bot_ativo=false,aguardando_atendente=false,responsavel_id=null,setor_id=null,
        agente_ia_id=null,agente_ia_protocolo_id=null,agente_ia_fallback_ativo=false,atendimento_humano_ate=null
        where id=c.id returning * into c;
    end if;
    select id into v_protocolo from public.conversa_protocolos where empresa_id=l.empresa_id and conversa_id=c.id
      and (ativo or (c.status in ('encerrada','encerrado_manual','encerrado_24h','encerrado_aut') and started_at<=l.created_at and closed_at>=l.created_at))
      order by ativo desc,started_at desc limit 1;
    if v_protocolo is null and c.status not in ('encerrada','encerrado_manual','encerrado_24h','encerrado_aut') then
      insert into public.conversa_protocolos(empresa_id,conversa_id,protocolo,tipo,started_at)
      values(l.empresa_id,c.id,'ATD-'||pg_catalog.gen_random_uuid()::text,v_tipo,l.created_at)
      on conflict (empresa_id,conversa_id) where ativo=true do nothing returning id into v_protocolo;
      if v_protocolo is null then
        select id into strict v_protocolo from public.conversa_protocolos where empresa_id=l.empresa_id and conversa_id=c.id and ativo;
      end if;
    end if;
    insert into public.mensagens(empresa_id,conversa_id,conversa_protocolo_id,remetente_tipo,remetente_id,conteudo,tipo_mensagem,origem,status_envio,mensagem_externa_id,metadata_json,created_at,
      pricing_type,pricing_category,pricing_model,pricing_billable,pricing_moeda,pricing_tarifa_unitaria,pricing_custo_usd,pricing_custo_brl,pricing_rate_card_id)
    values(l.empresa_id,c.id,v_protocolo,case when l.usuario_id is null then 'bot' else 'usuario' end,l.usuario_id,coalesce(l.mensagem,'Template enviado: '||l.template_nome),'template',
      case when l.usuario_id is null then 'automatica' else 'enviada' end,case when o.status_meta='lida' or l.metadata_json->>'ultimo_status_meta'='lida' then 'lida' else 'entregue' end,l.message_id,
      jsonb_build_object('tipo','disparo_template_fila','campanha_disparo_id',l.campanha_disparo_id,'item_disparo_id',l.item_disparo_id,'template_id',l.template_id,'template_nome',l.template_nome,'template_idioma',l.template_idioma,'numero_destino',l.numero,'nome_contato',l.nome_contato,'variaveis',l.variaveis,'conteudo_renderizado',l.mensagem,'meta_response',l.meta_response),l.created_at,
      l.pricing_type,l.pricing_category,l.pricing_model,l.pricing_billable,l.pricing_moeda,l.pricing_tarifa_unitaria,l.pricing_custo_usd,l.pricing_custo_brl,l.pricing_rate_card_id);
    update public.conversas set last_message_at=greatest(last_message_at,l.created_at) where id=c.id and (last_message_at is null or last_message_at<l.created_at);
  end if;
  update public.whatsapp_disparo_itens set conversa_id=c.id,conversa_protocolo_id=v_protocolo where id=l.item_disparo_id and empresa_id=l.empresa_id;
  update public.whatsapp_disparos_logs set conversa_id=c.id,conversa_protocolo_id=v_protocolo where id=l.id and empresa_id=l.empresa_id;
  update public.whatsapp_opt_out_contextos set conversa_id=c.id where empresa_id=l.empresa_id and mensagem_externa_id=l.message_id and conversa_id is null;
  update public.whatsapp_disparo_protocolos_outbox set processado_em=now() where phone_number_id=o.phone_number_id and message_id=o.message_id;
  return true;
  exception when others then
    update public.whatsapp_disparo_protocolos_outbox
      set tentativas=tentativas+1, ultimo_erro=left(sqlstate||': '||sqlerrm,500),
          proxima_tentativa_em=now()+make_interval(secs=>least(900,30*(tentativas+1)))
      where phone_number_id=o.phone_number_id and message_id=o.message_id;
    return true;
  end;
end;
$$;
revoke all on function public.registrar_confirmacoes_disparo_protocolo(jsonb) from public,anon,authenticated;
revoke all on function public.materializar_proximo_protocolo_disparo() from public,anon,authenticated;
grant execute on function public.registrar_confirmacoes_disparo_protocolo(jsonb) to service_role;
grant execute on function public.materializar_proximo_protocolo_disparo() to service_role;
