"use client";

import { useEffect, useState } from "react";
import styles from "../../fluxos.module.css";
import estoqueStyles from "@/components/automacoes/ConsultarEstoqueConfig.module.css";
import helpStyles from "@/components/automacoes/ConsultarEstoqueVariaveisHelp.module.css";

export type ConexaoClienteOpcao = { id:string; nome:string; padrao?:boolean; status?:string };

type VariavelAjuda={chave:string;descricao:string};

const VARIAVEIS_CLIENTE:VariavelAjuda[]=[
  {chave:"cliente_nome",descricao:"Nome do cliente retornado pela consulta."},
  {chave:"cliente_documento",descricao:"CPF ou CNPJ do cliente consultado."},
  {chave:"cliente_status",descricao:"Situação atual do cliente na integração."},
  {chave:"cliente_plano",descricao:"Plano principal do cliente."},
  {chave:"cliente_contrato",descricao:"Contrato principal retornado pela integração."},
  {chave:"cliente_titulo_id",descricao:"ID da primeira fatura em aberto. Use esta variável no nó Solicitar cobrança."},
  {chave:"cliente_titulo_valor",descricao:"Valor da primeira fatura em aberto."},
  {chave:"cliente_titulo_vencimento",descricao:"Vencimento da primeira fatura em aberto."},
  {chave:"cliente_titulos_json",descricao:"Lista técnica completa dos títulos em JSON para usos avançados."},
  {chave:"cliente_consulta_resultado",descricao:"Resultado da operação: sucesso ou falha."},
  {chave:"cliente_consulta_erro",descricao:"Mensagem de erro quando a consulta falhar."},
];

const VARIAVEIS_COBRANCA:VariavelAjuda[]=[
  {chave:"cobranca_pix",descricao:"Código PIX copia e cola retornado pela integração."},
  {chave:"cobranca_boleto",descricao:"Link do boleto ou da fatura."},
  {chave:"cobranca_linha_digitavel",descricao:"Linha digitável do boleto."},
  {chave:"cobranca_codigo_barras",descricao:"Código de barras, quando disponibilizado."},
  {chave:"cobranca_valor",descricao:"Valor atualizado da cobrança."},
  {chave:"cobranca_vencimento",descricao:"Vencimento retornado para a cobrança."},
  {chave:"cobranca_protocolo",descricao:"Protocolo da solicitação, quando retornado."},
  {chave:"cobranca_titulo_id",descricao:"ID do título usado na cobrança."},
  {chave:"cobranca_resultado",descricao:"Resultado da operação: sucesso ou falha."},
  {chave:"cobranca_erro",descricao:"Mensagem de erro quando a cobrança falhar."},
];

function token(chave:string){return `{{${chave}}}`;}

function VariaveisDisponiveis({cobranca}:{cobranca:boolean}){
  const variaveis=cobranca?VARIAVEIS_COBRANCA:VARIAVEIS_CLIENTE;
  return <details className={helpStyles.variablesHelp}>
    <summary>Variáveis disponíveis para os próximos blocos</summary>
    <div className={helpStyles.variablesHelpBody}>
      <p>Depois que este bloco terminar, estas variáveis ficam disponíveis nos próximos blocos do fluxo. Você pode selecioná-las no campo de variáveis ou digitar o token diretamente no texto.</p>
      <div className={helpStyles.variableExample}>
        <strong>{cobranca?"Exemplo de mensagem após a saída Sucesso":"Exemplo de mensagem após a saída Sucesso"}</strong>
        <code>{cobranca
          ?"Sua cobrança de {{cobranca_valor}} foi gerada. PIX: {{cobranca_pix}}\nBoleto: {{cobranca_boleto}}"
          :"Olá {{cliente_nome}}. Seu plano é {{cliente_plano}} e seu contrato é {{cliente_contrato}}."}</code>
      </div>
      {!cobranca&&<div className={helpStyles.variableNotice}>Para solicitar uma segunda via, conecte a saída <strong>Sucesso</strong> ao nó Solicitar cobrança e use <strong>{"{{cliente_titulo_id}}"}</strong> no campo ID do título.</div>}
      {cobranca&&<div className={helpStyles.variableNotice}>Na saída <strong>Falha</strong>, os dados da cobrança podem ficar vazios. Use <strong>{"{{cobranca_erro}}"}</strong> para tratamento ou encaminhamento.</div>}
      <div className={helpStyles.variableGroups}>
        <section className={helpStyles.variableGroup}>
          <div className={helpStyles.variableGroupHeader}>
            <strong>{cobranca?"Dados da cobrança":"Dados do cliente"}</strong>
            <span>{cobranca?"Use somente os meios de pagamento realmente preenchidos pela integração.":"Dados retornados pela consulta e disponíveis durante o restante da execução."}</span>
          </div>
          <div className={helpStyles.variableList}>
            {variaveis.map(v=><div key={v.chave} className={helpStyles.variableItem}><code>{token(v.chave)}</code><span>{v.descricao}</span></div>)}
          </div>
        </section>
      </div>
    </div>
  </details>;
}

export default function ClienteIntegracaoConfig({
  tipo,integracaoId,documento,tituloExternoId,onIntegracaoChange,onDocumentoChange,onTituloExternoIdChange,
}:{
  tipo:"consultar_cliente"|"solicitar_cobranca";
  integracaoId:string;documento:string;tituloExternoId:string;
  onIntegracaoChange:(v:string)=>void;onDocumentoChange:(v:string)=>void;onTituloExternoIdChange:(v:string)=>void;
}){
  const [conexoes,setConexoes]=useState<ConexaoClienteOpcao[]>([]);
  const [carregando,setCarregando]=useState(true);
  useEffect(()=>{let ativo=true;(async()=>{try{
    const res=await fetch("/api/integracoes/clientes",{cache:"no-store"});const json=await res.json();
    if(ativo&&res.ok&&json.ok)setConexoes((Array.isArray(json.conexoes)?json.conexoes:[]).filter((x:ConexaoClienteOpcao)=>x.status==="ativa"));
  }finally{if(ativo)setCarregando(false)}})();return()=>{ativo=false}},[]);

  const cobranca=tipo==="solicitar_cobranca";
  return <div className={helpStyles.wrapper}>
    <div className={styles.field}>
      <span className={styles.label}>{cobranca?"Integração externa":"Fonte da consulta"}</span>
      <select className={styles.input} value={integracaoId} onChange={e=>onIntegracaoChange(e.target.value)} disabled={carregando}>
        {!cobranca&&<option value="">Somente CRM</option>}
        {cobranca&&<option value="">Selecione uma integração</option>}
        {conexoes.map(c=><option key={c.id} value={c.id}>{c.nome}{c.padrao?" · Padrão":""}</option>)}
      </select>
      <span className={styles.help}>{cobranca?"Este bloco funciona somente com uma conexão externa.":"Sem integração selecionada, a consulta usa somente os cadastros do CRM."}</span>
      <label className={styles.field}>
        <span className={styles.label}>CPF/CNPJ do cliente</span>
        <input className={styles.input} value={documento} onChange={e=>onDocumentoChange(e.target.value)} placeholder="{{cpf_cnpj}}" />
        <span className={styles.help}>Aceita valor fixo ou variável do fluxo, como {"{{cpf_cnpj}}"}.</span>
      </label>
      {cobranca&&<label className={styles.field}>
        <span className={styles.label}>ID do título</span>
        <input className={styles.input} value={tituloExternoId} onChange={e=>onTituloExternoIdChange(e.target.value)} placeholder="{{cliente_titulo_id}}" />
        <span className={styles.help}>Use o ID retornado por Consultar cliente. Padrão recomendado: {"{{cliente_titulo_id}}"}.</span>
      </label>}
      <div className={estoqueStyles.outputs}>
        <strong>Conexões necessárias</strong>
        <small>Arraste cada saída do bloco até o próximo passo. O ID da resposta é configurado automaticamente pela própria saída e não precisa ser digitado.</small>
        <div className={estoqueStyles.outputGrid}>
          <span><strong>Sucesso</strong><br/><code>sucesso</code></span>
          <span><strong>Falha</strong><br/><code>falha</code></span>
        </div>
        <small>{cobranca
          ?"Recomendação: Sucesso → continuar com os dados da cobrança; Falha → informar a indisponibilidade, fazer nova tentativa ou encaminhar para atendimento."
          :"Recomendação: Sucesso → continuar usando os dados do cliente; Falha → solicitar ou corrigir o CPF/CNPJ, fazer nova tentativa ou encaminhar para atendimento."}</small>
      </div>
    </div>
    <VariaveisDisponiveis cobranca={cobranca}/>
  </div>;
}
