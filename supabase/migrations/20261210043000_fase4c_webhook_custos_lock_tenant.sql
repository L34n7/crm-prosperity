-- Fase 4C: remove retries de webhook antecipado, recálculo O(n) de custos e lock global.
create index if not exists whatsapp_disparo_protocolos_outbox_message_pending_idx on public.whatsapp_disparo_protocolos_outbox(message_id) where processado_em is null;
create table if not exists public.whatsapp_disparo_custos_contadores(
 campanha_id uuid not null references public.whatsapp_disparo_campanhas(id) on delete cascade,bucket smallint not null check(bucket between 0 and 15),
 custo_usd numeric not null default 0,custo_brl numeric not null default 0,pendente_usd integer not null default 0,pendente_brl integer not null default 0,
 service_gratis integer not null default 0,service_cobrado integer not null default 0,utility_cobrado integer not null default 0,marketing_cobrado integer not null default 0,
 authentication_cobrado integer not null default 0,free_entry_point integer not null default 0,primary key(campanha_id,bucket));
alter table public.whatsapp_disparo_custos_contadores enable row level security;
revoke all on table public.whatsapp_disparo_custos_contadores from public,anon,authenticated;
grant select,insert,update,delete on table public.whatsapp_disparo_custos_contadores to service_role;
CREATE OR REPLACE FUNCTION public.registrar_confirmacoes_disparo_protocolo(p_eventos jsonb)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$
with eventos as (
 select distinct on(e.phone_number_id,e.message_id) e.phone_number_id,e.message_id,e.status_meta,e.empresa_id,e.integracao_whatsapp_id,e.campanha_id,e.item_id,e.log_id,e.contato_id
 from jsonb_to_recordset(p_eventos) e(phone_number_id text,message_id text,status_meta text,empresa_id uuid,integracao_whatsapp_id uuid,campanha_id uuid,item_id uuid,log_id uuid,contato_id uuid)
 where nullif(e.phone_number_id,'') is not null and nullif(e.message_id,'') is not null and e.status_meta in('entregue','lida','resposta')
 and (e.status_meta<>'resposta' or not exists(select 1 from public.mensagens m where m.mensagem_externa_id=e.message_id))
 order by e.phone_number_id,e.message_id,case e.status_meta when 'lida' then 0 when 'resposta' then 1 else 2 end
), ctx as (
 select e.*,coalesce(e.item_id,i.id,l.item_disparo_id) item_final,
 coalesce(e.log_id,l.id) log_final,
 coalesce(e.empresa_id,l.empresa_id,i.empresa_id) empresa_final,
 coalesce(e.integracao_whatsapp_id,l.integracao_whatsapp_id,i.integracao_whatsapp_id) integracao_final,
 coalesce(e.campanha_id,l.campanha_disparo_id,i.campanha_id) campanha_final,
 coalesce(e.contato_id,l.contato_id,i.contato_id) contato_final
 from eventos e
 left join lateral(select x.* from public.whatsapp_disparo_itens x where e.item_id is not null and x.id=e.item_id limit 1)i on true
 left join lateral(select x.* from public.whatsapp_disparos_logs x where x.message_id=e.message_id and (e.item_id is null or x.item_disparo_id=e.item_id) order by x.created_at desc limit 1)l on true
)
insert into public.whatsapp_disparo_protocolos_outbox(phone_number_id,message_id,status_meta,empresa_id,integracao_whatsapp_id,campanha_id,item_id,log_id,contato_id)
select phone_number_id,message_id,status_meta,empresa_final,integracao_final,campanha_final,item_final,log_final,contato_final from ctx
on conflict(phone_number_id,message_id) do update set
 status_meta=case when public.whatsapp_disparo_protocolos_outbox.status_meta='entregue' and excluded.status_meta='lida' then 'lida' else public.whatsapp_disparo_protocolos_outbox.status_meta end,
 empresa_id=coalesce(public.whatsapp_disparo_protocolos_outbox.empresa_id,excluded.empresa_id),
 integracao_whatsapp_id=coalesce(public.whatsapp_disparo_protocolos_outbox.integracao_whatsapp_id,excluded.integracao_whatsapp_id),
 campanha_id=coalesce(public.whatsapp_disparo_protocolos_outbox.campanha_id,excluded.campanha_id),
 item_id=coalesce(public.whatsapp_disparo_protocolos_outbox.item_id,excluded.item_id),
 log_id=coalesce(public.whatsapp_disparo_protocolos_outbox.log_id,excluded.log_id),
 contato_id=coalesce(public.whatsapp_disparo_protocolos_outbox.contato_id,excluded.contato_id)
where public.whatsapp_disparo_protocolos_outbox.processado_em is null;
$function$;

CREATE OR REPLACE FUNCTION public.enriquecer_outbox_protocolo_por_log()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if new.message_id is null or new.item_disparo_id is null or coalesce(new.metadata_json->>'materializacao_protocolo_pendente','false')<>'true' then return new; end if;
 update public.whatsapp_disparo_protocolos_outbox o set empresa_id=coalesce(o.empresa_id,new.empresa_id),integracao_whatsapp_id=coalesce(o.integracao_whatsapp_id,new.integracao_whatsapp_id),campanha_id=coalesce(o.campanha_id,new.campanha_disparo_id),item_id=coalesce(o.item_id,new.item_disparo_id),log_id=coalesce(o.log_id,new.id),contato_id=coalesce(o.contato_id,new.contato_id),proxima_tentativa_em=least(o.proxima_tentativa_em,now())
 where o.message_id=new.message_id and o.processado_em is null and o.log_id is null;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.aplicar_delta_custo_disparo_log(p_log whatsapp_disparos_logs, p_sinal integer)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare b smallint;
begin
 if p_log.campanha_disparo_id is null or p_log.status<>'sucesso' then return; end if;
 b:=mod(abs(hashtextextended(p_log.id::text,73191)),16)::smallint;
 insert into public.whatsapp_disparo_custos_contadores(campanha_id,bucket,custo_usd,custo_brl,pendente_usd,pendente_brl,service_gratis,service_cobrado,utility_cobrado,marketing_cobrado,authentication_cobrado,free_entry_point)
 values(p_log.campanha_disparo_id,b,
   p_sinal*coalesce(p_log.pricing_custo_usd,0),p_sinal*coalesce(p_log.pricing_custo_brl,0),
   p_sinal*(case when p_log.pricing_billable=true and p_log.pricing_custo_usd is null then 1 else 0 end),
   p_sinal*(case when p_log.pricing_billable=true and p_log.pricing_custo_brl is null then 1 else 0 end),
   p_sinal*(case when p_log.pricing_category='service' and p_log.pricing_type='free_customer_service' then 1 else 0 end),
   p_sinal*(case when p_log.pricing_category='service' and p_log.pricing_billable=true then 1 else 0 end),
   p_sinal*(case when p_log.pricing_category='utility' and p_log.pricing_billable=true then 1 else 0 end),
   p_sinal*(case when p_log.pricing_category='marketing' and p_log.pricing_billable=true then 1 else 0 end),
   p_sinal*(case when p_log.pricing_category='authentication' and p_log.pricing_billable=true then 1 else 0 end),
   p_sinal*(case when p_log.pricing_type='free_entry_point' then 1 else 0 end))
 on conflict(campanha_id,bucket) do update set
 custo_usd=public.whatsapp_disparo_custos_contadores.custo_usd+excluded.custo_usd,
 custo_brl=public.whatsapp_disparo_custos_contadores.custo_brl+excluded.custo_brl,
 pendente_usd=public.whatsapp_disparo_custos_contadores.pendente_usd+excluded.pendente_usd,
 pendente_brl=public.whatsapp_disparo_custos_contadores.pendente_brl+excluded.pendente_brl,
 service_gratis=public.whatsapp_disparo_custos_contadores.service_gratis+excluded.service_gratis,
 service_cobrado=public.whatsapp_disparo_custos_contadores.service_cobrado+excluded.service_cobrado,
 utility_cobrado=public.whatsapp_disparo_custos_contadores.utility_cobrado+excluded.utility_cobrado,
 marketing_cobrado=public.whatsapp_disparo_custos_contadores.marketing_cobrado+excluded.marketing_cobrado,
 authentication_cobrado=public.whatsapp_disparo_custos_contadores.authentication_cobrado+excluded.authentication_cobrado,
 free_entry_point=public.whatsapp_disparo_custos_contadores.free_entry_point+excluded.free_entry_point;
end $function$;

CREATE OR REPLACE FUNCTION public.trg_contabilizar_custo_disparo_log()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if tg_op<>'INSERT' then perform public.aplicar_delta_custo_disparo_log(old,-1); end if;
 if tg_op<>'DELETE' then perform public.aplicar_delta_custo_disparo_log(new,1); end if;
 return coalesce(new,old);
end $function$;

CREATE OR REPLACE FUNCTION public.recalcular_custos_campanha_whatsapp(p_campanha_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare x record;
begin
 select coalesce(sum(custo_usd),0)::numeric(14,6) custo_usd,coalesce(sum(custo_brl),0)::numeric(14,4) custo_brl,
 coalesce(sum(pendente_usd),0)::int pendente_usd,coalesce(sum(pendente_brl),0)::int pendente_brl,
 coalesce(sum(service_gratis),0)::int service_gratis,coalesce(sum(service_cobrado),0)::int service_cobrado,
 coalesce(sum(utility_cobrado),0)::int utility_cobrado,coalesce(sum(marketing_cobrado),0)::int marketing_cobrado,
 coalesce(sum(authentication_cobrado),0)::int authentication_cobrado,coalesce(sum(free_entry_point),0)::int free_entry_point
 into x from public.whatsapp_disparo_custos_contadores where campanha_id=p_campanha_id;
 update public.whatsapp_disparo_campanhas c set
 custo_realizado_usd=case when x.pendente_usd>0 then null else x.custo_usd end,
 custo_realizado_brl=case when x.pendente_brl>0 then null else x.custo_brl end,
 service_gratis=x.service_gratis,service_cobrado=x.service_cobrado,utility_cobrado=x.utility_cobrado,marketing_cobrado=x.marketing_cobrado,
 authentication_cobrado=x.authentication_cobrado,free_entry_point=x.free_entry_point,tarifas_pendentes=x.pendente_brl,updated_at=now()
 where c.id=p_campanha_id and
 (c.custo_realizado_usd,c.custo_realizado_brl,c.service_gratis,c.service_cobrado,c.utility_cobrado,c.marketing_cobrado,c.authentication_cobrado,c.free_entry_point,c.tarifas_pendentes)
 is distinct from
 (case when x.pendente_usd>0 then null else x.custo_usd end,case when x.pendente_brl>0 then null else x.custo_brl end,x.service_gratis,x.service_cobrado,x.utility_cobrado,x.marketing_cobrado,x.authentication_cobrado,x.free_entry_point,x.pendente_brl);
end $function$;

CREATE OR REPLACE FUNCTION public.estender_cooldown_numero_invalido_131026()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_telefone text;v_referencia timestamptz;
begin
 if new.status<>'falha' or new.erro_codigo_meta is distinct from 131026 then return new; end if;
 if tg_op='UPDATE' and old.status='falha' and old.erro_codigo_meta=131026 then return new; end if;
 v_telefone:=regexp_replace(coalesce(new.telefone_normalizado,new.numero,''),'[^0-9]','','g');
 if char_length(v_telefone)<10 then return new; end if;
 v_referencia:=coalesce(new.processed_at,new.updated_at,now());
 update public.whatsapp_disparo_cooldowns c set expira_em=v_referencia+interval '24 hours',ativo=true,contato_id=coalesce(new.contato_id,c.contato_id),
 integracao_whatsapp_id=new.integracao_whatsapp_id,campanha_id=new.campanha_id,item_id=new.id,mensagem_externa_id=coalesce(new.message_id,c.mensagem_externa_id),
 erro_codigo_meta=131026,ultima_ocorrencia_em=v_referencia,metadata_json=(coalesce(c.metadata_json,'{}'::jsonb)-'cooldown_dias')||jsonb_build_object('cooldown_horas',24,'politica','numero_invalido_131026_24h_revisao','erro',new.erro,'ultima_campanha_id',new.campanha_id,'ultimo_item_id',new.id),updated_at=now()
 where c.empresa_id=new.empresa_id and c.telefone_normalizado=v_telefone and c.motivo='meta_131026' and c.ativo=true
 and (c.expira_em,c.contato_id,c.integracao_whatsapp_id,c.campanha_id,c.item_id,c.mensagem_externa_id) is distinct from
 (v_referencia+interval '24 hours',coalesce(new.contato_id,c.contato_id),new.integracao_whatsapp_id,new.campanha_id,new.id,coalesce(new.message_id,c.mensagem_externa_id));
 if new.contato_id is not null then
   update public.contatos set telefone_revisar=true,updated_at=now() where empresa_id=new.empresa_id and id=new.contato_id and telefone_revisar is distinct from true;
 else
   update public.contatos set telefone_revisar=true,updated_at=now() where empresa_id=new.empresa_id and regexp_replace(coalesce(telefone,''),'[^0-9]','','g')=v_telefone and telefone_revisar is distinct from true;
 end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.recalcular_whatsapp_disparo_campanha(p_campanha_id uuid)
 RETURNS TABLE(campanha_id uuid, status text, total_itens integer, total_pendentes integer, total_processando integer, total_enviados integer, total_falhas integer, total_cancelados integer)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_campanha public.whatsapp_disparo_campanhas%rowtype;
  v_resumo public.whatsapp_disparo_contadores%rowtype;
  v_status text; v_finalizar boolean:=false; v_meta integer; v_tem_reserva boolean:=false;
begin
  select * into v_campanha from public.whatsapp_disparo_campanhas c where c.id=p_campanha_id for update;
  if not found then return; end if;
  if coalesce(v_campanha.metadata_json->>'preparacao_status','concluida') in('aguardando','processando','criando_itens','erro') then
    return query select v_campanha.id,v_campanha.status,v_campanha.total_itens,v_campanha.total_pendentes,
      v_campanha.total_processando,v_campanha.total_enviados,v_campanha.total_falhas,v_campanha.total_cancelados; return;
  end if;
  select * into strict v_resumo from public.whatsapp_disparo_contadores s where s.campanha_id=p_campanha_id;
  v_status:=v_campanha.status;
  v_meta:=greatest(0,coalesce((v_campanha.metadata_json->>'contingencia_meta_quantidade_desejada')::integer,0));

  if coalesce(v_campanha.metadata_json->>'contingencia_modelo','')='fila_unica' then
    select exists(select 1 from public.whatsapp_disparo_itens i where i.campanha_id=p_campanha_id and i.status='reserva')
      into v_tem_reserva;
    if v_status in('pendente','enviando') and (
      (v_meta>0 and v_resumo.enviados>=v_meta and v_resumo.processando=0)
      or (v_resumo.pendentes=0 and v_resumo.processando=0 and not v_tem_reserva)
    ) then
      if public.auditar_whatsapp_disparo_contadores(p_campanha_id) then
        select * into strict v_resumo from public.whatsapp_disparo_contadores s where s.campanha_id=p_campanha_id;
        if (v_meta>0 and v_resumo.enviados>=v_meta and v_resumo.processando=0)
          or (v_resumo.pendentes=0 and v_resumo.processando=0 and not v_tem_reserva) then
          v_status:='concluida'; v_finalizar:=true;
        end if;
      end if;
    end if;
  elsif v_status in('pendente','enviando') and v_resumo.pendentes=0 and v_resumo.processando=0 then
    if public.auditar_whatsapp_disparo_contadores(p_campanha_id) then
      select * into strict v_resumo from public.whatsapp_disparo_contadores s where s.campanha_id=p_campanha_id;
      if v_resumo.pendentes=0 and v_resumo.processando=0 then v_status:='concluida';v_finalizar:=true;end if;
    end if;
  end if;

  if (v_campanha.status,v_campanha.total_itens,v_campanha.total_pendentes,v_campanha.total_processando,
      v_campanha.total_enviados,v_campanha.total_falhas,v_campanha.total_cancelados)
    is distinct from (v_status,v_resumo.total,v_resumo.pendentes,v_resumo.processando,
      v_resumo.enviados,v_resumo.falhas,v_resumo.cancelados) then
    update public.whatsapp_disparo_campanhas c set status=v_status,total_itens=v_resumo.total,
      total_pendentes=v_resumo.pendentes,total_processando=v_resumo.processando,total_enviados=v_resumo.enviados,
      total_falhas=v_resumo.falhas,total_cancelados=v_resumo.cancelados,
      finished_at=case when v_finalizar then coalesce(c.finished_at,now()) else c.finished_at end,updated_at=now()
    where c.id=p_campanha_id;
  end if;
  perform public.recalcular_custos_campanha_whatsapp(p_campanha_id);
  return query select p_campanha_id,v_status,v_resumo.total,v_resumo.pendentes,v_resumo.processando,
    v_resumo.enviados,v_resumo.falhas,v_resumo.cancelados;
end;$function$;

CREATE OR REPLACE FUNCTION public.materializar_proximo_protocolo_disparo()
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare o public.whatsapp_disparo_protocolos_outbox%rowtype;l public.whatsapp_disparos_logs%rowtype;c public.conversas%rowtype;v_protocolo uuid;v_existente public.mensagens%rowtype;v_tipo text:='abertura';
begin
select x.* into o from public.whatsapp_disparo_protocolos_outbox x where x.processado_em is null and x.proxima_tentativa_em<=now()and x.log_id is not null and x.item_id is not null order by x.proxima_tentativa_em,x.confirmado_em limit 1 for update skip locked;if not found then return false;end if;
if o.empresa_id is null or not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(o.empresa_id::text,7126030919)) then return false; end if;
begin select * into strict l from public.whatsapp_disparos_logs where id=o.log_id and empresa_id=o.empresa_id;
if l.message_id<>o.message_id or l.item_disparo_id<>o.item_id or l.campanha_disparo_id<>o.campanha_id or l.integracao_whatsapp_id<>o.integracao_whatsapp_id or l.status<>'sucesso'then raise exception'Outbox de protocolo inconsistente';end if;
perform 1 from public.whatsapp_disparo_itens i where i.id=o.item_id and i.empresa_id=o.empresa_id and i.campanha_id=o.campanha_id and i.message_id=o.message_id and i.status='enviado'for update;if not found then raise exception'Item de disparo não elegível para materialização';end if;
if not exists(select 1 from public.contatos ct where ct.id=o.contato_id and ct.empresa_id=o.empresa_id)then raise exception'Contato inválido para materialização';end if;
select * into v_existente from public.mensagens where mensagem_externa_id=o.message_id;
if found then if v_existente.empresa_id<>o.empresa_id then raise exception'Mensagem de outra empresa';end if;select * into strict c from public.conversas where id=v_existente.conversa_id and empresa_id=o.empresa_id;v_protocolo:=v_existente.conversa_protocolo_id;
else select * into c from public.conversas where empresa_id=o.empresa_id and contato_id=o.contato_id and integracao_whatsapp_id=o.integracao_whatsapp_id and canal='whatsapp'and origem_atendimento is distinct from'historico_coexistence'order by(status in('aberta','bot','fila','em_atendimento','aguardando_cliente'))desc,created_at desc limit 1 for update;
if not found then insert into public.conversas(empresa_id,contato_id,integracao_whatsapp_id,status,canal,origem_atendimento,assunto,started_at,last_message_at)values(o.empresa_id,o.contato_id,o.integracao_whatsapp_id,'aberta','whatsapp','reativacao','Atendimento iniciado via WhatsApp',l.created_at,l.created_at)returning * into c;
elsif c.status in('encerrada','encerrado_manual','encerrado_24h','encerrado_aut')and(c.closed_at is null or c.closed_at<l.created_at)then v_tipo:='reabertura';update public.conversa_protocolos set ativo=false,closed_at=coalesce(closed_at,now())where empresa_id=o.empresa_id and conversa_id=c.id and ativo;update public.conversas set status='aberta',origem_atendimento='reativacao',closed_at=null,started_at=l.created_at,bot_ativo=false,aguardando_atendente=false,responsavel_id=null,setor_id=null,agente_ia_id=null,agente_ia_protocolo_id=null,agente_ia_fallback_ativo=false,atendimento_humano_ate=null where id=c.id returning * into c;end if;
select id into v_protocolo from public.conversa_protocolos where empresa_id=o.empresa_id and conversa_id=c.id and(ativo or(c.status in('encerrada','encerrado_manual','encerrado_24h','encerrado_aut')and started_at<=l.created_at and closed_at>=l.created_at))order by ativo desc,started_at desc limit 1;
if v_protocolo is null and c.status not in('encerrada','encerrado_manual','encerrado_24h','encerrado_aut')then insert into public.conversa_protocolos(empresa_id,conversa_id,protocolo,tipo,started_at)values(o.empresa_id,c.id,'ATD-'||pg_catalog.gen_random_uuid()::text,v_tipo,l.created_at)on conflict(empresa_id,conversa_id)where ativo=true do nothing returning id into v_protocolo;if v_protocolo is null then select id into strict v_protocolo from public.conversa_protocolos where empresa_id=o.empresa_id and conversa_id=c.id and ativo;end if;end if;
insert into public.mensagens(empresa_id,conversa_id,conversa_protocolo_id,remetente_tipo,remetente_id,conteudo,tipo_mensagem,origem,status_envio,mensagem_externa_id,metadata_json,created_at,pricing_type,pricing_category,pricing_model,pricing_billable,pricing_moeda,pricing_tarifa_unitaria,pricing_custo_usd,pricing_custo_brl,pricing_rate_card_id)values(o.empresa_id,c.id,v_protocolo,case when l.usuario_id is null then'bot'else'usuario'end,l.usuario_id,coalesce(l.mensagem,'Template enviado: '||l.template_nome),'template',case when l.usuario_id is null then'automatica'else'enviada'end,case when o.status_meta='lida'or l.metadata_json->>'ultimo_status_meta'='lida'then'lida'else'entregue'end,o.message_id,jsonb_build_object('tipo','disparo_template_fila','campanha_disparo_id',o.campanha_id,'item_disparo_id',o.item_id,'template_id',l.template_id,'template_nome',l.template_nome,'template_idioma',l.template_idioma,'numero_destino',l.numero,'nome_contato',l.nome_contato,'variaveis',l.variaveis,'conteudo_renderizado',l.mensagem,'meta_response',l.meta_response),l.created_at,l.pricing_type,l.pricing_category,l.pricing_model,l.pricing_billable,l.pricing_moeda,l.pricing_tarifa_unitaria,l.pricing_custo_usd,l.pricing_custo_brl,l.pricing_rate_card_id)on conflict(mensagem_externa_id)do nothing;
select * into strict v_existente from public.mensagens where mensagem_externa_id=o.message_id;if v_existente.empresa_id<>o.empresa_id then raise exception'Mensagem de outra empresa';end if;if v_existente.conversa_id<>c.id then select * into strict c from public.conversas where id=v_existente.conversa_id and empresa_id=o.empresa_id;v_protocolo:=v_existente.conversa_protocolo_id;end if;update public.conversas set last_message_at=greatest(last_message_at,l.created_at)where id=c.id and(last_message_at is null or last_message_at<l.created_at);end if;
update public.whatsapp_disparo_itens set conversa_id=c.id,conversa_protocolo_id=v_protocolo where id=o.item_id and empresa_id=o.empresa_id and(conversa_id is distinct from c.id or conversa_protocolo_id is distinct from v_protocolo);update public.whatsapp_disparos_logs set conversa_id=c.id,conversa_protocolo_id=v_protocolo where id=o.log_id and empresa_id=o.empresa_id and(conversa_id is distinct from c.id or conversa_protocolo_id is distinct from v_protocolo);update public.whatsapp_opt_out_contextos set conversa_id=c.id where empresa_id=o.empresa_id and mensagem_externa_id=o.message_id and conversa_id is null;update public.whatsapp_disparo_protocolos_outbox set processado_em=now(),ultimo_erro=null where phone_number_id=o.phone_number_id and message_id=o.message_id;return true;
exception when others then update public.whatsapp_disparo_protocolos_outbox set tentativas=tentativas+1,ultimo_erro=left(sqlstate||': '||sqlerrm,500),proxima_tentativa_em=now()+make_interval(secs=>least(900,30*(tentativas+1)))where phone_number_id=o.phone_number_id and message_id=o.message_id;return true;end;end;$function$;

revoke all on function public.registrar_confirmacoes_disparo_protocolo(jsonb) from public,anon,authenticated;
grant execute on function public.registrar_confirmacoes_disparo_protocolo(jsonb) to service_role;
revoke all on function public.enriquecer_outbox_protocolo_por_log() from public,anon,authenticated;
revoke all on function public.aplicar_delta_custo_disparo_log(public.whatsapp_disparos_logs,integer) from public,anon,authenticated;
revoke all on function public.trg_contabilizar_custo_disparo_log() from public,anon,authenticated;
drop trigger if exists trg_enriquecer_outbox_protocolo_por_log on public.whatsapp_disparos_logs;
create trigger trg_enriquecer_outbox_protocolo_por_log after insert or update of message_id,item_disparo_id on public.whatsapp_disparos_logs for each row execute function public.enriquecer_outbox_protocolo_por_log();
drop trigger if exists whatsapp_disparos_logs_recalcular_custo_campanha on public.whatsapp_disparos_logs;
drop trigger if exists whatsapp_disparos_logs_contabilizar_custo on public.whatsapp_disparos_logs;
create trigger whatsapp_disparos_logs_contabilizar_custo after insert or delete or update of pricing_type,pricing_category,pricing_billable,pricing_custo_usd,pricing_custo_brl,status,campanha_disparo_id on public.whatsapp_disparos_logs for each row execute function public.trg_contabilizar_custo_disparo_log();
truncate public.whatsapp_disparo_custos_contadores;
insert into public.whatsapp_disparo_custos_contadores(campanha_id,bucket,custo_usd,custo_brl,pendente_usd,pendente_brl,service_gratis,service_cobrado,utility_cobrado,marketing_cobrado,authentication_cobrado,free_entry_point)
select campanha_disparo_id,mod(abs(hashtextextended(id::text,73191)),16)::smallint,coalesce(sum(pricing_custo_usd),0),coalesce(sum(pricing_custo_brl),0),
count(*) filter(where pricing_billable=true and pricing_custo_usd is null),count(*) filter(where pricing_billable=true and pricing_custo_brl is null),
count(*) filter(where pricing_category='service' and pricing_type='free_customer_service'),count(*) filter(where pricing_category='service' and pricing_billable=true),
count(*) filter(where pricing_category='utility' and pricing_billable=true),count(*) filter(where pricing_category='marketing' and pricing_billable=true),
count(*) filter(where pricing_category='authentication' and pricing_billable=true),count(*) filter(where pricing_type='free_entry_point')
from public.whatsapp_disparos_logs where campanha_disparo_id is not null and status='sucesso' group by 1,2;
