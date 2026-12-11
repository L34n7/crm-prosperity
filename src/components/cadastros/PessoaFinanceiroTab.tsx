"use client";

import { Building2, CreditCard, FileClock, ShieldCheck, Receipt, Loader2, Copy, Check, ExternalLink, RefreshCw, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import type { PessoaCadastro } from "./PessoaCadastroModal";
import styles from "@/app/(private)/cadastros/cadastros.module.css";

type Titulo = {
  id:string; integracao_id:string; externo_id:string; contrato:string; documento:string; status:string;
  vencimento:string|null; pagamento:string|null; cancelamento:string|null;
  valor:number|null; corrigido:number|null; pago:number|null; juros:number|null; multa:number|null;
  portador:string; presente:boolean; tem_pix:boolean; tem_boleto:boolean; tem_link:boolean; cobranca_solicitada_em:string|null; cobranca:Cobranca|null;
};
type Cobranca = { titulo_externo_id:string; protocolo:string; valor:number|null; vencimento:string|null; pix_copia_cola:string; linha_digitavel:string; codigo_barras:string; link:string; };
type Financeiro = {
  vinculos:{id:string; financeiro_atualizado_em:string|null}[];
  titulos:Titulo[];
};
type Situacao = "aberto"|"vencido"|"pago"|"cancelado"|"indefinido"|"historico";
const moeda=(v:number|null|undefined)=>typeof v==="number"?v.toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):"Não informado";
const data=(v:string|null)=>v ? v.split("-").reverse().join("/"):"Não informada";
function situacao(t:Titulo):Situacao{
  if(!t.presente)return "historico";
  const s=String(t.status||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
  if(t.cancelamento || /^(cancelad[oa]|cancelamento)$/.test(s))return "cancelado";
  if(/^(pago|paga|quitad[oa]|liquidad[oa]|baixad[oa])$/.test(s))return "pago";
  // Uma baixa parcial ou data de pagamento isolada não prova quitação.
  if(/^(aberto|em aberto|a vencer|vencid[oa]|pendente|nao pago|nao paga|atrasad[oa]|parcial|pago parcialmente)$/.test(s)){
    const hoje=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    return t.vencimento && t.vencimento<hoje ? "vencido":s==="vencido"||s==="vencida"?"vencido":"aberto";
  }
  return "indefinido";
}
const rotulos:Record<Situacao,string>={aberto:"Em aberto",vencido:"Vencido",pago:"Pago",cancelado:"Cancelado",indefinido:"Status a confirmar",historico:"Não retornado na última consulta"};

type Props = {
  pessoa: PessoaCadastro;
  tituloSingular: string;
};

export default function PessoaFinanceiroTab({ pessoa, tituloSingular }: Props) {
  const [financeiro,setFinanceiro]=useState<Financeiro|null>(null);
  const [carregando,setCarregando]=useState(true);
  const [erro,setErro]=useState("");
  const [filtro,setFiltro]=useState<"todos"|Situacao>("todos");
  const [cobrancas,setCobrancas]=useState<Record<string,Cobranca>>({});
  const [solicitando,setSolicitando]=useState<string>("");
  const [erroCobranca,setErroCobranca]=useState<string>("");
  const [copiado,setCopiado]=useState<string>("");
  const [desbloqueando,setDesbloqueando]=useState(false);
  const [contratoDesbloqueio,setContratoDesbloqueio]=useState("");
  const [feedbackDesbloqueio,setFeedbackDesbloqueio]=useState("");

  async function solicitarCobranca(titulo:Titulo){
    setSolicitando(titulo.id);setErroCobranca("");
    try{
      const res=await fetch("/api/pessoas/"+encodeURIComponent(pessoa.id)+"/financeiro/segunda-via",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({titulo_id:titulo.id}),
      });
      const d=await res.json();
      if(!res.ok||!d.ok)throw new Error(d.error||"Não foi possível solicitar a cobrança.");
      setCobrancas(atual=>({...atual,[titulo.id]:d.cobranca as Cobranca}));
      const atualizado=await fetch("/api/pessoas/"+encodeURIComponent(pessoa.id)+"/financeiro",{cache:"no-store"}).then(r=>r.json());
      if(atualizado.ok)setFinanceiro(atualizado as Financeiro);
    }catch(e){setErroCobranca(e instanceof Error?e.message:"Falha ao solicitar cobrança.");}
    finally{setSolicitando("");}
  }
  async function desbloquearConfianca(){
    if(desbloqueando||!contratoDesbloqueio)return;
    const vinculo=vinculos[0];
    if(!vinculo){setFeedbackDesbloqueio("Integração não encontrada para este cadastro.");return;}
    setDesbloqueando(true);setFeedbackDesbloqueio("");
    try{
      const res=await fetch("/api/pessoas/"+encodeURIComponent(pessoa.id)+"/desbloqueio-confianca",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({integracao_id:vinculo.integracao_id,contrato:contratoDesbloqueio}),
      });
      const d=await res.json();
      if(!res.ok||!d.ok)throw new Error(d.error||"Não foi possível realizar o desbloqueio.");
      setFeedbackDesbloqueio(d.liberacao?.mensagem||"Solicitação processada pelo ERP.");
    }catch(e){setFeedbackDesbloqueio(e instanceof Error?e.message:"Não foi possível realizar o desbloqueio.");}
    finally{setDesbloqueando(false);}
  }
  async function copiar(valor:string,chave:string){
    try{
      await navigator.clipboard.writeText(valor);
      setCopiado(chave);
      window.setTimeout(()=>setCopiado(atual=>atual===chave?"":atual),1800);
    }catch{setErroCobranca("Não foi possível copiar automaticamente. Selecione o código manualmente.");}
  }
  const vinculos = pessoa.integracao_clientes_vinculos ?? [];
  useEffect(()=>{
    const controller=new AbortController();
    setCarregando(true);setErro("");
    fetch("/api/pessoas/"+encodeURIComponent(pessoa.id)+"/financeiro",{cache:"no-store",signal:controller.signal})
      .then(async res=>{const d=await res.json();if(!res.ok||!d.ok)throw new Error("Não foi possível carregar os títulos.");return d as Financeiro;})
      .then(d=>{if(!controller.signal.aborted){setFinanceiro(d);setCobrancas(Object.fromEntries((d.titulos||[]).filter(t=>t.cobranca).map(t=>[t.id,t.cobranca as Cobranca])));}})
      .catch(e=>{if(!controller.signal.aborted)setErro(e instanceof Error?e.message:"Falha ao consultar financeiro.");})
      .finally(()=>{if(!controller.signal.aborted)setCarregando(false);});
    return ()=>controller.abort();
  },[pessoa]);
  const titulos=financeiro?.titulos||[];
  const ultimo=(financeiro?.vinculos||[]).map(v=>v.financeiro_atualizado_em).filter((x):x is string=>!!x).sort().at(-1);
  const grupos=titulos.map(t=>({t,s:situacao(t)}));
  const totais=[
    {nome:"Em aberto",lista:grupos.filter(x=>x.s==="aberto"||x.s==="vencido"),valor:(t:Titulo)=>t.valor},
    {nome:"Vencidos",lista:grupos.filter(x=>x.s==="vencido"),valor:(t:Titulo)=>t.corrigido??t.valor},
    {nome:"Pagos",lista:grupos.filter(x=>x.s==="pago"),valor:(t:Titulo)=>t.pago},
    {nome:"Cancelados",lista:grupos.filter(x=>x.s==="cancelado"),valor:(t:Titulo)=>t.valor},
  ];
  const visiveis=grupos.filter(x=>filtro==="todos"||x.s===filtro||(filtro==="aberto"&&x.s==="vencido"))
    .sort((a,b)=>(a.t.vencimento||"9999").localeCompare(b.t.vencimento||"9999"));
  const contratos = vinculos.flatMap((vinculo) => {
    const encontrados = vinculo.integracao_clientes_contratos ?? [];
    if (encontrados.length) return encontrados;
    return vinculo.contrato_referencia ? [{
      contrato_externo_id: vinculo.contrato_referencia,
      plano_nome: vinculo.plano_nome,
      status_externo: vinculo.status_externo,
    }] : [];
  });

  return (
    <div className={styles.financialView}>
      {vinculos.length ? (
        <section className={styles.financialSection}>
          <div className={styles.financialSectionTitle}>
            <Building2 size={18} />
            <div>
              <h4>Contratos do sistema integrado</h4>
              <span>Informações de contratação recebidas do ERP</span>
            </div>
          </div>
          {contratos.length ? (
            <div className={styles.financialContracts}>
              {contratos.map((contrato, index) => (
                <div className={`${styles.financialContract} ${styles.financialPlanCard}`} key={contrato.contrato_externo_id + "-" + index}>
                  <div className={styles.financialContractIcon}><CreditCard size={18} /></div>
                  <div className={styles.financialContractInfo}>
                    <strong>Contrato {contrato.contrato_externo_id}</strong>
                    <span>{contrato.plano_nome || "Plano não informado pelo ERP"}</span>
                  </div>
                  {contrato.status_externo ? (
                    <span className={`${styles.financialStatus} ${/^ativ[oa]$/i.test(contrato.status_externo) ? styles.financialStatusActive : ""}`}>{contrato.status_externo}</span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <div className={styles.financialQuiet}>
              O ERP está conectado, mas ainda não enviou identificadores de contratos para este cadastro.
            </div>
          )}
          {contratos.length ? (
            <div className={styles.trustUnlockRow}>
              <div className={styles.trustUnlockHeading}>
                <KeyRound size={17}/>
                <strong>Desbloqueio de confiança</strong>
              </div>
              <select className={styles.trustUnlockSelect} value={contratoDesbloqueio}
                onChange={e=>setContratoDesbloqueio(e.target.value)}>
                <option value="">Selecione o contrato</option>
                {contratos.map((contrato,index)=><option key={contrato.contrato_externo_id+"-unlock-"+index} value={contrato.contrato_externo_id}>
                  Contrato {contrato.contrato_externo_id}{contrato.plano_nome?" · "+contrato.plano_nome:""}
                </option>)}
              </select>
              <button type="button" className={styles.secondaryButton}
                disabled={desbloqueando||!contratoDesbloqueio} onClick={()=>void desbloquearConfianca()}>
                {desbloqueando?<Loader2 size={15}/>:<KeyRound size={15}/>}
                {desbloqueando?" Processando...":" Desbloquear"}
              </button>
              {feedbackDesbloqueio?<small className={styles.trustUnlockFeedback}>{feedbackDesbloqueio}</small>:null}
            </div>
          ) : null}
        </section>
      ) : (
        <section className={styles.financialQuiet}>
          <Building2 size={20} />
          <span>Este cadastro ainda não possui contratos de um sistema financeiro integrado.</span>
        </section>
      )}

      <section className={styles.financialSection}>
        <div className={styles.financialSectionTitle}>
          <FileClock size={18} />
          <div>
            <h4>Faturas e títulos</h4>
            <span>Vencimentos, valores, situações e histórico de pagamentos</span>
          </div>
        </div>
        {carregando?<div className={styles.financialQuiet} role="status"><Loader2 size={17}/> Carregando financeiro…</div>:null}
        {erro?<div className={styles.error} role="alert">{erro} {financeiro?"Exibindo o último resultado carregado.":""}</div>:null}
        {erroCobranca?<div className={styles.error} role="alert">{erroCobranca}</div>:null}
        {ultimo?<small className={styles.financialSync}>Última sincronização financeira: {new Date(ultimo).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})}</small>:null}
        {ultimo || titulos.length ? <>
          <div className={styles.financialTotals}>
            {totais.map(g=><div key={g.nome}><small>{g.nome}</small><strong>{moeda(g.lista.some(x=>g.valor(x.t)===null||g.valor(x.t)===undefined)?null:g.lista.reduce((v,x)=>v+(g.valor(x.t)??0),0))}</strong><span>{g.lista.length} título(s)</span></div>)}
          </div>
          <small className={styles.financialSync}>Em aberto inclui vencidos; valores em aberto são originais, vencidos usam o valor corrigido informado. Status não reconhecidos não entram nos totais.</small>
          <label className={styles.financialFilter}>Situação
            <select value={filtro} onChange={e=>setFiltro(e.target.value as "todos"|Situacao)}>
              <option value="todos">Todos os títulos</option>
              {Object.entries(rotulos).map(([k,v])=><option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {visiveis.map(({t,s})=><div key={t.id} className={`${styles.financialTitle} ${s==="pago"?styles.financialTitlePaid:s==="vencido"?styles.financialTitleOverdue:""}`}>
            <div className={styles.financialContract}>
              <div className={styles.financialContractIcon}><Receipt size={18}/></div>
              <div className={styles.financialContractInfo}>
                <strong>Fatura {t.documento||t.externo_id}</strong>
                <span>Vencimento: {data(t.vencimento)}{t.contrato?" · Contrato "+t.contrato:""}</span>
                <span>{t.portador||"Portador não informado"} · ERP: {t.status||"Não informado"}</span>
              </div>
              <div className={styles.financialAmount}><strong>{moeda(s==="pago"?t.pago:t.corrigido??t.valor)}</strong><span className={styles.financialStatus} data-situacao={s}>{rotulos[s]}</span></div>
            </div>
            <div className={styles.financialTitleDetails}>
              <span>Original: {moeda(t.valor)}</span>
              {t.juros? <span>Juros: {moeda(t.juros)}</span>:null}
              {t.multa? <span>Multa: {moeda(t.multa)}</span>:null}
              {t.pagamento?<span>Pagamento: {data(t.pagamento)}</span>:null}
              {t.cancelamento?<span>Cancelamento: {data(t.cancelamento)}</span>:null}
              {t.cobranca_solicitada_em?<span>Solicitação: {new Date(t.cobranca_solicitada_em).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})}</span>:null}
              {(s==="aberto"||s==="vencido")&&(t.tem_pix||t.tem_boleto||t.tem_link)?<span>Dados sincronizados: {[t.tem_pix?"Pix":"",t.tem_boleto?"Boleto":"",t.tem_link?"Link":""].filter(Boolean).join(" · ")}</span>:null}
            </div>
            {(s==="aberto"||s==="vencido")?<div className={styles.financialCharge}>
              <button type="button" className={styles.subtleButton} disabled={solicitando===t.id} onClick={()=>solicitarCobranca(t)}>
                {solicitando===t.id?<Loader2 size={15}/>:<RefreshCw size={15}/>} {cobrancas[t.id]?"Atualizar cobrança":"Solicitar cobrança"}
              </button>
              {cobrancas[t.id]?<div className={styles.financialChargeResult}>
                {cobrancas[t.id].pix_copia_cola?<button type="button" className={styles.subtleButton} onClick={()=>copiar(cobrancas[t.id].pix_copia_cola,"pix-"+t.id)}>{copiado==="pix-"+t.id?<Check size={14}/>:<Copy size={14}/>} {copiado==="pix-"+t.id?"PIX copiado":"Copiar PIX"}</button>:null}
                {cobrancas[t.id].linha_digitavel?<button type="button" className={styles.subtleButton} onClick={()=>copiar(cobrancas[t.id].linha_digitavel,"linha-"+t.id)}>{copiado==="linha-"+t.id?<Check size={14}/>:<Copy size={14}/>} {copiado==="linha-"+t.id?"Boleto copiado":"Copiar Boleto"}</button>:null}
                {!cobrancas[t.id].linha_digitavel&&cobrancas[t.id].codigo_barras?<button type="button" className={styles.subtleButton} onClick={()=>copiar(cobrancas[t.id].codigo_barras,"barras-"+t.id)}>{copiado==="barras-"+t.id?<Check size={14}/>:<Copy size={14}/>} {copiado==="barras-"+t.id?"Código copiado":"Copiar código de barras"}</button>:null}
                {cobrancas[t.id].link?<a className={styles.financialChargeLink} href={cobrancas[t.id].link} target="_blank" rel="noreferrer"><ExternalLink size={14}/> Abrir fatura</a>:null}
                {cobrancas[t.id].protocolo?<small>Protocolo SGP: {cobrancas[t.id].protocolo}</small>:null}
              </div>:null}
            </div>:null}
          </div>)}
          {!visiveis.length?<div className={styles.financialQuiet}>Nenhum título disponível neste filtro.</div>:null}
        </>:!carregando&&!erro?<div className={styles.financialEmpty}>
          <div className={styles.financialEmptyIcon}><ShieldCheck size={24}/></div>
          <strong>Financeiro ainda não sincronizado</strong>
          <p>Atualize o cadastro pela integração para receber os títulos. Se o ERP não disponibilizar essa informação, o CRM mantém o histórico existente.</p>
        </div>:null}

      </section>
    </div>
  );
}
