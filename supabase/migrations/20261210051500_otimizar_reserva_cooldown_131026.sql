-- Otimiza falhas Meta em rajada sem alterar regras de reserva/cooldown.
create index if not exists whatsapp_meta_conversas_reserva_lookup_idx
on public.whatsapp_meta_conversas_iniciadas(empresa_id,integracao_whatsapp_id,telefone_normalizado,created_at desc)
where status in ('reservado','processando','enviado');

CREATE OR REPLACE FUNCTION public.estender_cooldown_numero_invalido_131026()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_telefone text;v_referencia timestamptz;v_categoria text;
begin
 if new.status<>'falha' or new.erro_codigo_meta is distinct from 131026 then return new;end if;
 if tg_op='UPDATE' and old.status='falha' and old.erro_codigo_meta=131026 then return new;end if;
 v_telefone:=regexp_replace(coalesce(new.telefone_normalizado,new.numero,''),'[^0-9]','','g');if char_length(v_telefone)<10 then return new;end if;
 v_referencia:=coalesce(new.processed_at,new.updated_at,now());
 select case when lower(coalesce(t.categoria,'marketing'))='utility' then 'utility' else 'marketing' end into v_categoria from public.whatsapp_templates t where t.id=new.template_id;
 v_categoria:=coalesce(v_categoria,'marketing');
 insert into public.whatsapp_disparo_cooldowns(empresa_id,contato_id,telefone_normalizado,integracao_whatsapp_id,categoria,motivo,ativo,bloqueado_em,expira_em,ocorrencias_janela,janela_inicio_em,ultima_ocorrencia_em,campanha_id,item_id,mensagem_externa_id,erro_codigo_meta,metadata_json,updated_at)
 values(new.empresa_id,new.contato_id,v_telefone,new.integracao_whatsapp_id,v_categoria,'meta_131026',true,v_referencia,v_referencia+interval '24 hours',1,v_referencia,v_referencia,new.campanha_id,new.id,new.message_id,131026,
 jsonb_build_object('origem','falha_disparo_meta','cooldown_escopo','contato','cooldown_horas',24,'politica','numero_invalido_131026_24h_revisao','erro',new.erro,'ultima_campanha_id',new.campanha_id,'ultimo_item_id',new.id),now())
 on conflict(empresa_id,telefone_normalizado,categoria,motivo) where ativo=true do update set contato_id=coalesce(excluded.contato_id,public.whatsapp_disparo_cooldowns.contato_id),integracao_whatsapp_id=excluded.integracao_whatsapp_id,
 bloqueado_em=excluded.bloqueado_em,expira_em=greatest(public.whatsapp_disparo_cooldowns.expira_em,excluded.expira_em),ocorrencias_janela=public.whatsapp_disparo_cooldowns.ocorrencias_janela+1,
 ultima_ocorrencia_em=excluded.ultima_ocorrencia_em,campanha_id=excluded.campanha_id,item_id=excluded.item_id,mensagem_externa_id=coalesce(excluded.mensagem_externa_id,public.whatsapp_disparo_cooldowns.mensagem_externa_id),
 erro_codigo_meta=131026,metadata_json=coalesce(public.whatsapp_disparo_cooldowns.metadata_json,'{}'::jsonb)||excluded.metadata_json,updated_at=now();
 if new.contato_id is not null then update public.contatos set telefone_revisar=true,updated_at=now() where empresa_id=new.empresa_id and id=new.contato_id and telefone_revisar is distinct from true;
 else update public.contatos set telefone_revisar=true,updated_at=now() where empresa_id=new.empresa_id and regexp_replace(coalesce(telefone,''),'[^0-9]','','g')=v_telefone and telefone_revisar is distinct from true;end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.sincronizar_whatsapp_meta_reserva_por_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_telefone text;v_reserva_id uuid;v_status_meta text;v_meta_timestamp timestamptz;v_erro_codigo integer;v_categoria text;v_nova_falha boolean:=false;v_cooldown_horas integer:=24;
begin
 v_telefone:=regexp_replace(coalesce(new.telefone_normalizado,new.numero,''),'[^0-9]','','g');
 if char_length(v_telefone)<10 then return new;end if;
 v_status_meta:=lower(btrim(coalesce(new.metadata_json->>'ultimo_status_meta','')));
 v_meta_timestamp:=public.whatsapp_meta_timestamp_item(coalesce(new.metadata_json,'{}'::jsonb),coalesce(new.processed_at,new.updated_at,now()));
 v_erro_codigo:=new.erro_codigo_meta;v_cooldown_horas:=case when v_erro_codigo=131048 then 12 else 24 end;
 -- Categoria só é necessária para criar cooldown. 131026 é tratado exclusivamente
 -- pelo trigger especializado abaixo, evitando duas escritas no mesmo cooldown.
 if new.status='falha' and v_erro_codigo is not null and v_erro_codigo not in(131026,131042,131044) then
  select case when lower(coalesce(t.categoria,'marketing'))='utility' then 'utility' else 'marketing' end into v_categoria
  from public.whatsapp_templates t where t.id=new.template_id;
  v_categoria:=coalesce(v_categoria,'marketing');
 end if;
 select r.id into v_reserva_id from public.whatsapp_meta_conversas_iniciadas r
 where r.empresa_id=new.empresa_id and r.integracao_whatsapp_id=new.integracao_whatsapp_id and r.telefone_normalizado=v_telefone
 and r.status in('reservado','processando','enviado') order by r.created_at desc limit 1 for update;
 if new.status in('falha','cancelado') then
  if v_reserva_id is not null then update public.whatsapp_meta_conversas_iniciadas r set status=case when new.status='cancelado' then 'cancelado' else 'falha' end,
   status_meta=nullif(v_status_meta,''),meta_timestamp=v_meta_timestamp,erro_codigo_meta=v_erro_codigo,liberado_em=now(),updated_at=now(),
   metadata_json=coalesce(r.metadata_json,'{}'::jsonb)||jsonb_build_object('item_disparo_id',new.id,'campanha_disparo_id',new.campanha_id,'status_item',new.status,'erro_codigo_meta',v_erro_codigo,'reserva_liberada_em',now())
   where r.id=v_reserva_id; end if;
  v_nova_falha:=new.status='falha' and v_erro_codigo is not null and (tg_op='INSERT' or old.status is distinct from 'falha' or old.erro_codigo_meta is distinct from v_erro_codigo);
  if v_nova_falha and v_erro_codigo not in(131026,131042,131044) then
   insert into public.whatsapp_disparo_cooldowns(empresa_id,contato_id,telefone_normalizado,integracao_whatsapp_id,categoria,motivo,ativo,bloqueado_em,expira_em,ocorrencias_janela,janela_inicio_em,ultima_ocorrencia_em,campanha_id,item_id,mensagem_externa_id,erro_codigo_meta,metadata_json,updated_at)
   values(new.empresa_id,new.contato_id,v_telefone,new.integracao_whatsapp_id,v_categoria,'meta_'||v_erro_codigo,true,v_meta_timestamp,v_meta_timestamp+make_interval(hours=>v_cooldown_horas),1,v_meta_timestamp,v_meta_timestamp,new.campanha_id,new.id,new.message_id,v_erro_codigo,
   jsonb_build_object('origem','falha_disparo_meta','cooldown_escopo','contato','cooldown_horas',v_cooldown_horas,'politica',case when v_erro_codigo=131048 then 'rate_limit_131048_12h_contato' else 'falha_meta_24h_contato' end,'erro',new.erro),now())
   on conflict(empresa_id,telefone_normalizado,categoria,motivo) where ativo=true do update set contato_id=excluded.contato_id,integracao_whatsapp_id=excluded.integracao_whatsapp_id,ativo=true,bloqueado_em=excluded.bloqueado_em,
   expira_em=case when excluded.erro_codigo_meta=131048 then excluded.expira_em else greatest(public.whatsapp_disparo_cooldowns.expira_em,excluded.expira_em) end,
   ocorrencias_janela=public.whatsapp_disparo_cooldowns.ocorrencias_janela+1,ultima_ocorrencia_em=excluded.ultima_ocorrencia_em,campanha_id=excluded.campanha_id,item_id=excluded.item_id,mensagem_externa_id=excluded.mensagem_externa_id,
   erro_codigo_meta=excluded.erro_codigo_meta,metadata_json=coalesce(public.whatsapp_disparo_cooldowns.metadata_json,'{}'::jsonb)||excluded.metadata_json,updated_at=now();
  end if; return new;
 end if;
 if new.status='enviado' and v_reserva_id is not null then
  update public.whatsapp_meta_conversas_iniciadas r set status='enviado',status_meta=coalesce(nullif(v_status_meta,''),r.status_meta,'accepted'),
  meta_timestamp=case when nullif(v_status_meta,'') is not null then v_meta_timestamp else coalesce(r.meta_timestamp,v_meta_timestamp) end,
  enviado_em=coalesce(r.enviado_em,new.processed_at,v_meta_timestamp,now()),janela_expira_em=coalesce(r.enviado_em,new.processed_at,v_meta_timestamp,now())+interval '24 hours',
  erro_codigo_meta=null,liberado_em=null,updated_at=now(),metadata_json=coalesce(r.metadata_json,'{}'::jsonb)||jsonb_build_object('item_disparo_id',new.id,'campanha_disparo_id',new.campanha_id,'status_item',new.status,'ultimo_status_meta',nullif(v_status_meta,''),'meta_timestamp',v_meta_timestamp,'limite_escopo','integracao_whatsapp','janela_base','envio_template','janela_recalculada_por_leitura',false)
  where r.id=v_reserva_id;
 end if; return new;
end $function$;

revoke all on function public.sincronizar_whatsapp_meta_reserva_por_item() from public,anon,authenticated;
revoke all on function public.estender_cooldown_numero_invalido_131026() from public,anon,authenticated;