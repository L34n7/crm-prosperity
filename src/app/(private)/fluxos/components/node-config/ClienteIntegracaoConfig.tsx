"use client";

import { useEffect, useState } from "react";
import styles from "../../fluxos.module.css";

export type ConexaoClienteOpcao = { id:string; nome:string; padrao?:boolean; status?:string };

export default function ClienteIntegracaoConfig({
  tipo, integracaoId, documento, tituloExternoId, onIntegracaoChange, onDocumentoChange, onTituloExternoIdChange,
}:{
  tipo:"consultar_cliente"|"solicitar_cobranca";
  integracaoId:string; documento:string; tituloExternoId:string;
  onIntegracaoChange:(v:string)=>void; onDocumentoChange:(v:string)=>void; onTituloExternoIdChange:(v:string)=>void;
}){
  const [conexoes,setConexoes]=useState<ConexaoClienteOpcao[]>([]);
  const [carregando,setCarregando]=useState(true);
  useEffect(()=>{let ativo=true;(async()=>{try{
    const res=await fetch("/api/integracoes/clientes",{cache:"no-store"});const json=await res.json();
    if(ativo&&res.ok&&json.ok)setConexoes((Array.isArray(json.conexoes)?json.conexoes:[]).filter((x:ConexaoClienteOpcao)=>x.status==="ativa"));
  }finally{if(ativo)setCarregando(false)}})();return()=>{ativo=false}},[]);

  const cobranca=tipo==="solicitar_cobranca";
  return <div className={styles.field}>
    <span className={styles.label}>{cobranca?"Integração externa":"Fonte da consulta"}</span>
    <select className={styles.input} value={integracaoId} onChange={e=>onIntegracaoChange(e.target.value)} disabled={carregando}>
      {!cobranca&&<option value="">Somente CRM</option>}
      {cobranca&&<option value="">Selecione uma integração</option>}
      {conexoes.map(c=><option key={c.id} value={c.id}>{c.nome}{c.padrao?" · Padrão":""}</option>)}
    </select>
    <span className={styles.help}>{cobranca?"Este bloco funciona somente com uma conexão externa.":"Sem integração selecionada, a consulta usa somente os cadastros do CRM."}</span>
    <label className={styles.field}>
      <span className={styles.label}>CPF/CNPJ do cliente</span>
      <input className={styles.input} value={documento} onChange={e=>onDocumentoChange(e.target.value)} placeholder="{{cpf}}" />
      <span className={styles.help}>Aceita valor fixo ou variável do fluxo, como {"{{cpf}}"} ou {"{{cnpj}}"}.</span>
    </label>
    {cobranca&&<label className={styles.field}>
      <span className={styles.label}>ID do título</span>
      <input className={styles.input} value={tituloExternoId} onChange={e=>onTituloExternoIdChange(e.target.value)} placeholder="{{cliente_titulo_id}}" />
      <span className={styles.help}>Use o ID retornado por Consultar cliente. Padrão recomendado: {"{{cliente_titulo_id}}"}.</span>
    </label>}
    <div style={{border:"1px dashed #86efac",borderRadius:14,padding:14,display:"grid",gap:10}}>
      <strong>Conexões necessárias</strong>
      <span className={styles.help}>Arraste cada saída do bloco até o próximo passo. O ID da resposta é configurado automaticamente.</span>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
        <span style={{padding:10,borderRadius:10,background:"rgba(148,163,184,.12)"}}><strong>Sucesso</strong><br/><code>sucesso</code></span>
        <span style={{padding:10,borderRadius:10,background:"rgba(148,163,184,.12)"}}><strong>Falha</strong><br/><code>falha</code></span>
      </div>
      <span className={styles.help}>{cobranca?"Sucesso → cobrança gerada; Falha → tratar indisponibilidade, tentar novamente ou transferir.":"Sucesso → usar as variáveis do cliente; Falha → solicitar/corrigir o documento, tentar novamente ou transferir."}</span>
    </div>
    <div className={styles.help}>
      {cobranca
        ?"Variáveis geradas: {{cobranca_pix}}, {{cobranca_boleto}}, {{cobranca_linha_digitavel}}, {{cobranca_valor}}, {{cobranca_vencimento}} e {{cobranca_protocolo}}."
        :"Variáveis geradas: {{cliente_nome}}, {{cliente_documento}}, {{cliente_status}}, {{cliente_plano}}, {{cliente_contrato}}, {{cliente_titulo_id}}, {{cliente_titulo_valor}}, {{cliente_titulo_vencimento}} e {{cliente_titulos_json}}."}
    </div>
  </div>;
}
