"use client";

import { useEffect, useState } from "react";
import styles from "../../fluxos.module.css";
import estoqueStyles from "@/components/automacoes/ConsultarEstoqueConfig.module.css";
import helpStyles from "@/components/automacoes/ConsultarEstoqueVariaveisHelp.module.css";

export type ConexaoClienteOpcao = { id:string; nome:string; padrao?:boolean; status?:string };

type VariavelAjuda={chave:string;descricao:string};

const VARIAVEIS_CLIENTE:VariavelAjuda[]=[
  {chave:"contratos_opcoes",descricao:"Lista formatada dos contratos ativos quando é necessário o cliente escolher."},
  {chave:"contrato_selecionado",descricao:"Contrato identificado automaticamente quando existe somente um contrato ativo."},
  {chave:"cliente_nome",descricao:"Nome do cliente retornado pela consulta."},
  {chave:"cliente_documento",descricao:"CPF ou CNPJ do cliente consultado."},
  {chave:"cliente_status",descricao:"Situação atual do cliente na integração."},
  {chave:"cliente_plano",descricao:"Plano principal do cliente."},
  {chave:"cliente_contrato",descricao:"Contrato principal retornado pela integração."},
  {chave:"cliente_titulo_id",descricao:"ID da cobrança em aberto mais antiga encontrada na consulta."},
  {chave:"cliente_titulo_valor",descricao:"Valor da primeira fatura em aberto."},
  {chave:"cliente_titulo_vencimento",descricao:"Vencimento da primeira fatura em aberto."},
  {chave:"cliente_titulos_json",descricao:"Lista técnica completa dos títulos em JSON para usos avançados."},
  {chave:"cliente_consulta_resultado",descricao:"Resultado da operação: sucesso ou falha."},
  {chave:"cliente_consulta_erro",descricao:"Mensagem de erro quando a consulta falhar."},
];

const VARIAVEIS_DESBLOQUEIO:VariavelAjuda[]=[
  {chave:"desbloqueio_liberado",descricao:"true quando o SGP autorizou a liberação."},{chave:"desbloqueio_cliente",descricao:"Nome do cliente localizado no SGP."},{chave:"desbloqueio_contrato",descricao:"Contrato que recebeu a promessa de pagamento."},{chave:"desbloqueio_protocolo",descricao:"Protocolo retornado pelo SGP."},{chave:"desbloqueio_dias",descricao:"Quantidade de dias de liberação definida pelo SGP."},{chave:"desbloqueio_mensagem",descricao:"Mensagem operacional retornada pelo SGP."},{chave:"desbloqueio_resultado",descricao:"Resultado: sucesso ou falha."},{chave:"desbloqueio_erro",descricao:"Motivo da recusa ou erro técnico."},
];
const VARIAVEIS_COBRANCA:VariavelAjuda[]=[
  {chave:"cobranca_pix",descricao:"Código PIX copia e cola retornado pela integração."},
  {chave:"cobranca_boleto",descricao:"Link do boleto ou da fatura."},
  {chave:"cobranca_linha_digitavel",descricao:"Linha digitável do boleto."},
  {chave:"cobranca_codigo_barras",descricao:"Código de barras, quando disponibilizado."},
  {chave:"cobranca_valor",descricao:"Valor atualizado da cobrança."},
  {chave:"cobranca_vencimento",descricao:"Vencimento retornado para a cobrança."},
  {chave:"cobranca_protocolo",descricao:"Protocolo da solicitação, quando retornado."},
  {chave:"cobranca_titulo_id",descricao:"ID da cobrança vencida mais antiga selecionada automaticamente."},
  {chave:"cobranca_quantidade_vencidas",descricao:"Quantidade de cobranças vencidas encontradas."},
  {chave:"cobranca_resultado",descricao:"Resultado da operação: sucesso ou falha."},
  {chave:"cobranca_erro",descricao:"Mensagem de erro quando a cobrança falhar."},
];

function token(chave:string){return `{{${chave}}}`;}

function VariaveisDisponiveis({tipo}:{tipo:"consultar_cliente"|"solicitar_cobranca"|"desbloqueio_confianca"}){
  const cobranca=tipo==="solicitar_cobranca",desbloqueio=tipo==="desbloqueio_confianca";
  const variaveis=desbloqueio?VARIAVEIS_DESBLOQUEIO:cobranca?VARIAVEIS_COBRANCA:VARIAVEIS_CLIENTE;
  return <details className={helpStyles.variablesHelp}>
    <summary>Variáveis disponíveis para os próximos blocos</summary>
    <div className={helpStyles.variablesHelpBody}>
      <p>Depois que este bloco terminar, estas variáveis ficam disponíveis nos próximos blocos do fluxo. Você pode selecioná-las no campo de variáveis ou digitar o token diretamente no texto.</p>
      <div className={helpStyles.variableExample}>
        <strong>{cobranca?"Exemplo de mensagem após a saída Sucesso":"Exemplo de mensagem após a saída Sucesso"}</strong>
        <code>{desbloqueio?"Desbloqueio realizado. Protocolo: {{desbloqueio_protocolo}}.":cobranca?"Sua cobrança de {{cobranca_valor}} foi gerada. PIX: {{cobranca_pix}}\nBoleto: {{cobranca_boleto}}":"Olá {{cliente_nome}}. Seu plano é {{cliente_plano}} e seu contrato é {{cliente_contrato}}."}</code>
      </div>
      {!cobranca&&!desbloqueio&&<div className={helpStyles.variableNotice}>Se houver mais de um contrato ativo, o bloco segue pela saída <strong>Selecionar contrato</strong> e preenche <strong>{"{{contratos_opcoes}}"}</strong>. Capture o número escolhido em uma variável antes de seguir para a operação.</div>}
      {cobranca&&<div className={helpStyles.variableNotice}>Na saída <strong>Falha</strong>, os dados da cobrança podem ficar vazios. Use <strong>{"{{cobranca_erro}}"}</strong> para tratamento ou encaminhamento.</div>}
      <div className={helpStyles.variableGroups}>
        <section className={helpStyles.variableGroup}>
          <div className={helpStyles.variableGroupHeader}>
            <strong>{desbloqueio?"Dados do desbloqueio":cobranca?"Dados da cobrança":"Dados do cliente"}</strong>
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
  tipo,integracaoId,documento,contrato,mensagemSemResultado,tituloExternoId,onIntegracaoChange,onDocumentoChange,onContratoChange,onMensagemSemResultadoChange,onTituloExternoIdChange,
}:{
  tipo:"consultar_cliente"|"solicitar_cobranca"|"desbloqueio_confianca";
  integracaoId:string;documento:string;contrato:string;mensagemSemResultado:string;tituloExternoId:string;
  onIntegracaoChange:(v:string)=>void;onDocumentoChange:(v:string)=>void;onContratoChange:(v:string)=>void;onMensagemSemResultadoChange:(v:string)=>void;onTituloExternoIdChange:(v:string)=>void;
}){
  const [conexoes,setConexoes]=useState<ConexaoClienteOpcao[]>([]);
  const [carregando,setCarregando]=useState(true);
  useEffect(()=>{let ativo=true;(async()=>{try{
    const res=await fetch("/api/integracoes/clientes",{cache:"no-store"});const json=await res.json();
    if(ativo&&res.ok&&json.ok)setConexoes((Array.isArray(json.conexoes)?json.conexoes:[]).filter((x:ConexaoClienteOpcao)=>x.status==="ativa"));
  }finally{if(ativo)setCarregando(false)}})();return()=>{ativo=false}},[]);

  const cobranca=tipo==="solicitar_cobranca",desbloqueio=tipo==="desbloqueio_confianca";
  return <div className={helpStyles.wrapper}>
    <div className={styles.field}>
      <span className={styles.label}>{cobranca||desbloqueio?"Integração externa":"Fonte da consulta"}</span>
      <select className={styles.input} value={integracaoId} onChange={e=>onIntegracaoChange(e.target.value)} disabled={carregando}>
        {!cobranca&&!desbloqueio&&<option value="">Somente CRM</option>}
        {(cobranca||desbloqueio)&&<option value="">Selecione uma integração</option>}
        {conexoes.map(c=><option key={c.id} value={c.id}>{c.nome}{c.padrao?" · Padrão":""}</option>)}
      </select>
      <span className={styles.help}>{cobranca||desbloqueio?"Este bloco funciona somente com uma conexão externa SGP.":"Sem integração selecionada, a consulta usa somente os cadastros do CRM."}</span>
      <label className={styles.field}>
        <span className={styles.label}>CPF/CNPJ do cliente</span>
        <input className={styles.input} value={documento} onChange={e=>onDocumentoChange(e.target.value)} placeholder="{{cpf_cnpj}}" />
        <span className={styles.help}>Aceita valor fixo ou variável do fluxo, como {"{{cpf_cnpj}}"}.</span>
      </label>
      {(cobranca||desbloqueio)&&<label className={styles.field}>
        <span className={styles.label}>{desbloqueio?"Mensagem quando não houver bloqueio ativo":"Mensagem quando não houver conta vencida"}</span>
        <textarea className={styles.input} value={mensagemSemResultado} onChange={e=>onMensagemSemResultadoChange(e.target.value)} rows={3} />
        <span className={styles.help}>Neste resultado esperado, o próprio bloco envia esta mensagem e encerra o fluxo sem seguir pela saída Falha.</span>
      </label>}
      {(cobranca||desbloqueio)&&<label className={styles.field}>
        <span className={styles.label}>Contrato (opcional)</span>
        <input className={styles.input} value={contrato} onChange={e=>onContratoChange(e.target.value)} placeholder="{{contrato}}" />
        <span className={styles.help}>Deixe vazio quando houver apenas um contrato. Se houver vários, use a saída Selecionar contrato, capture o número informado pelo cliente e retorne a este bloco com a variável.</span>
      </label>}
      {cobranca&&<div className={helpStyles.variableNotice}>A cobrança vencida mais antiga do contrato informado é usada automaticamente. Em clientes com vários contratos, faça a seleção previamente no bloco Consultar cliente.</div>}
      {desbloqueio&&<div className={helpStyles.variableNotice}>Solicita a Promessa de Pagamento oficial do SGP para o contrato informado. Em clientes com vários contratos, faça a seleção previamente no bloco Consultar cliente.</div>}
      <div className={estoqueStyles.outputs}>
        <strong>Conexões necessárias</strong>
        <small>Arraste cada saída do bloco até o próximo passo. O ID da resposta é configurado automaticamente pela própria saída e não precisa ser digitado.</small>
        <div className={estoqueStyles.outputGrid}>
          <span><strong>Sucesso</strong><br/><code>sucesso</code></span>
          {!cobranca&&!desbloqueio&&<span><strong>Selecionar contrato</strong><br/><code>selecionar_contrato</code></span>}
          <span><strong>Falha</strong><br/><code>falha</code></span>
        </div>
        <small>{cobranca
          ?"Recomendação: Sucesso → continuar com os dados da cobrança; Falha → informar a indisponibilidade, fazer nova tentativa ou encaminhar para atendimento."
          :"Recomendação: Sucesso → continuar usando os dados do cliente; Falha → solicitar ou corrigir o CPF/CNPJ, fazer nova tentativa ou encaminhar para atendimento."}</small>
      </div>
    </div>
    <VariaveisDisponiveis tipo={tipo}/>
  </div>;
}
