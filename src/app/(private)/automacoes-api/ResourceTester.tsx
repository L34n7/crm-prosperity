"use client";
import { useEffect, useState } from "react";
import { FlaskConical, Plus, Trash2, X, Loader2, Database } from "lucide-react";
import type { IntegracaoApi } from "./automation-catalog";
import styles from "./automacoes-api.module.css";

type Recurso = {
  id:string; integracao_id:string|null; nome:string; tipo:string; base_url:string;
  codigo_empresa:string|null; endpoint:string; metodo:"GET"|"POST";
  formato:"query"|"form"|"json"; parametros:string[]; http_status:number;
  duracao_ms:number; resposta_json:unknown; criado_em:string;
};
type Parametro = {key:string;value:string};
async function api(body:Record<string,unknown>) {
  const res = await fetch("/api/automacoes-api",{method:"POST",
    headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || "Não foi possível concluir a operação.");
  return data;
}
export default function ResourceTester({integracoes,onClose,onCreated}:{
  integracoes:IntegracaoApi[];onClose:()=>void;onCreated:()=>void;
}) {
  const [recursos,setRecursos]=useState<Recurso[]>([]);
  const [origem,setOrigem]=useState("");
  const [nome,setNome]=useState("");
  const [tipo,setTipo]=useState("sgp");
  const [base,setBase]=useState("");
  const [app,setApp]=useState("crmprosperity");
  const [token,setToken]=useState("");
  const [endpoint,setEndpoint]=useState("/api/ura/fatura2via/");
  const [metodo,setMetodo]=useState<"GET"|"POST">("POST");
  const [formato,setFormato]=useState<"query"|"form"|"json">("form");
  const [params,setParams]=useState<Parametro[]>([{key:"contrato",value:""}]);
  const [resultado,setResultado]=useState<Recurso|null>(null);
  const [busy,setBusy]=useState(false);
  const [erro,setErro]=useState("");
  const [mostrarToken,setMostrarToken]=useState(false);
  const [consent,setConsent]=useState(false);
  const drafts=recursos.filter(r=>!r.integracao_id);
  const selected=integracoes.find(i=>i.id===origem);
  const draft=drafts.find(r=>r.id===origem);
  const saved=Boolean(selected||draft);
  const sgp=selected ? selected.tipo==="sgp" : draft ? draft.tipo==="sgp" : tipo==="sgp";
  async function carregar() {
    try { const data=await api({acao:"listar_recursos"});setRecursos(data.recursos||[]); }
    catch(e) { setErro(e instanceof Error?e.message:"Erro ao carregar testes."); }
  }
  useEffect(()=>{void carregar();},[]);
  function invalidate(){setResultado(null);setErro("");setConsent(false);}
  function escolher(id:string) {
    setOrigem(id);invalidate();setToken("");
    const item=integracoes.find(i=>i.id===id);
    const r=recursos.find(r=>r.id===id && !r.integracao_id);
    if(r){
      setNome(r.nome);setBase(r.base_url);setTipo(r.tipo);setApp(r.codigo_empresa||"");
      setEndpoint(r.endpoint);setMetodo(r.metodo);setFormato(r.formato);
      setParams(r.parametros.map(key=>({key,value:""})));setResultado(r);
    } else if(item) {
      setNome(item.nome);setBase(item.base_url||"");setTipo(item.tipo==="sgp"?"sgp":"api_rest");
      setApp(item.codigo_empresa||"");
      const isSgp=item.tipo==="sgp";
      let path="/";
      try {path=new URL(item.base_url||"").pathname;}catch{}
      setEndpoint(isSgp? (path.startsWith("/br")?"/br":"")+"/api/ura/fatura2via/":path);
      setMetodo(isSgp?"POST":"GET");setFormato(isSgp?"form":"query");
      setParams(isSgp?[{key:"contrato",value:""}]:[]);
    } else {
      setNome("");setBase("");setApp("crmprosperity");setTipo("sgp");
      setEndpoint("/api/ura/fatura2via/");setMetodo("POST");setFormato("form");
      setParams([{key:"contrato",value:""}]);
    }
  }
  async function executar(){
    setBusy(true);setErro("");setResultado(null);
    try {
      const data=await api({acao:"testar_recurso",integracao_id:selected?.id,
        rascunho_id:draft?.id,nome,tipo,base_url:base,codigo_empresa:app,token,
        endpoint,metodo,formato:metodo==="GET"?"query":formato,parametros:params.filter(p=>p.key.trim())});
      const r=data.recurso as Recurso;
      setResultado(r);setToken("");setConsent(false);
      setRecursos(old=>[r,...old.filter(x=>x.id!==r.id)]);
      if(!r.integracao_id) {setOrigem(r.id);setBase(r.base_url);}
    }catch(e){setErro(e instanceof Error?e.message:"Falha no teste.");}
    finally{setBusy(false);}
  }
  async function criar(){
    if(!resultado||resultado.integracao_id)return;
    setBusy(true);setErro("");
    try{await api({acao:"criar_integracao_recurso",id:resultado.id});onCreated();}
    catch(e){setErro(e instanceof Error?e.message:"Falha ao criar conexão.");}
    finally{setBusy(false);}
  }
  async function excluir(){
    if(!draft||!window.confirm("Excluir este rascunho de teste?"))return;
    setBusy(true);
    try{await api({acao:"excluir_rascunho_recurso",id:draft.id});setRecursos(old=>old.filter(r=>r.id!==draft.id));escolher("");}
    catch(e){setErro(e instanceof Error?e.message:"Falha ao excluir.");}
    finally{setBusy(false);}
  }
  const historico=selected?recursos.filter(r=>r.integracao_id===selected.id):[];
  const canTest=Boolean(!busy&&endpoint.trim()&& (saved||(nome.trim()&&base.trim()&&(!sgp||(app.trim()&&token.trim())))) && consent);
  return (
    <div className={styles.modalBackdrop} role="presentation">
      <section className={styles.modal+" "+styles.integrationModal} role="dialog" aria-modal="true" aria-label="Testar recurso da integração">
        <header className={styles.modalHeader}>
          <div><span className={styles.modalBadge}><FlaskConical size={14}/> Laboratório de integração</span>
            <h2>Testar recurso da integração</h2><p>Use uma conexão existente ou valide uma nova antes de cadastrá-la.</p></div>
          <button className={styles.closeButton} onClick={onClose} disabled={busy} aria-label="Fechar"><X size={20}/></button>
        </header>
        <div className={styles.modalBody}>
          <fieldset disabled={busy} className={styles.resourceFieldset}>
          <label className={styles.formField}><span>Conexão ou rascunho</span>
            <select value={origem} onChange={e=>escolher(e.target.value)}>
              <option value="">Nova conexão (teste avulso)</option>
              {integracoes.filter(i=>i.status!=="inativa").map(i=><option key={i.id} value={i.id}>{i.nome}</option>)}
              {drafts.map(r=><option key={r.id} value={r.id}>Rascunho · {r.nome} · {r.http_status}</option>)}
            </select></label>
          {!saved?<div className={styles.integrationFormGrid}>
            <label className={styles.formField}><span>Nome da conexão</span><input value={nome} onChange={e=>{setNome(e.target.value);invalidate();}} placeholder="Ex.: SGP Prosperity"/></label>
            <label className={styles.formField}><span>Tipo</span><select value={tipo} onChange={e=>{setTipo(e.target.value);invalidate();}}><option value="sgp">ERP SGP / TSMX</option><option value="api_rest">API REST genérica</option></select></label>
            <label className={styles.formField+" "+styles.externalFieldFull}><span>URL HTTPS do servidor</span><input value={base} onChange={e=>{setBase(e.target.value);invalidate();}} placeholder="https://empresa.sgp.tsmx.com.br" spellCheck={false}/></label>
            <label className={styles.formField+" "+styles.externalFieldFull}><span>Token de acesso</span><div className={styles.externalSecretInput}><input type={mostrarToken?"text":"password"} value={token} onChange={e=>{setToken(e.target.value);invalidate();}} autoComplete="off"/><button type="button" onClick={()=>setMostrarToken(v=>!v)}>{mostrarToken?"Ocultar":"Exibir"}</button></div></label>
            {sgp?<label className={styles.formField+" "+styles.externalFieldFull}><span>App do SGP</span><input value={app} onChange={e=>{setApp(e.target.value);invalidate();}}/></label>:null}
          </div>:<div className={styles.resourceNotice}><Database size={17}/><div><strong>{selected?.nome||draft?.nome}</strong><p>{selected?.base_url||draft?.base_url} · credenciais salvas utilizadas pelo servidor.</p></div>
            {draft?<button type="button" className={styles.secondaryButton} onClick={()=>void excluir()} title="Excluir rascunho"><Trash2 size={15}/></button>:null}</div>}
          <div className={styles.resourceRoute}>
            <label className={styles.formField}><span>Método</span><select value={metodo} onChange={e=>{setMetodo(e.target.value as "GET"|"POST");invalidate();}}><option>POST</option><option>GET</option></select></label>
            <label className={styles.formField}><span>Endpoint (caminho)</span><input value={endpoint} onChange={e=>{setEndpoint(e.target.value);invalidate();}} placeholder="/api/ura/fatura2via/" spellCheck={false}/></label>
          </div>
          <label className={styles.formField}><span>Formato da requisição</span><select disabled={metodo==="GET"} value={metodo==="GET"?"query":formato} onChange={e=>{setFormato(e.target.value as "query"|"form"|"json");invalidate();}}><option value="form">x-www-form-urlencoded</option><option value="json">JSON</option><option value="query">Query parameters</option></select></label>
          <div className={styles.resourceParamHeader}><strong>Parâmetros</strong><button type="button" className={styles.secondaryButton} disabled={params.length>=30} onClick={()=>{setParams(p=>[...p,{key:"",value:""}]);invalidate();}}><Plus size={15}/> Adicionar</button></div>
          {sgp?<small className={styles.externalFieldHint}>Token e App são incluídos automaticamente. Informe somente os demais parâmetros.</small>:<small className={styles.externalFieldHint}>O token, quando informado, é enviado como Bearer.</small>}
          {params.map((p,i)=><div className={styles.resourceParam} key={i}>
            <input aria-label={"Chave "+(i+1)} placeholder="Ex.: contrato" value={p.key} onChange={e=>{setParams(old=>old.map((x,j)=>j===i?{...x,key:e.target.value}:x));invalidate();}}/>
            <input aria-label={"Valor "+(i+1)} placeholder="Valor de teste" value={p.value} onChange={e=>{setParams(old=>old.map((x,j)=>j===i?{...x,value:e.target.value}:x));invalidate();}}/>
            <button type="button" className={styles.secondaryButton} aria-label="Remover parâmetro" onClick={()=>{setParams(old=>old.filter((_,j)=>j!==i));invalidate();}}><Trash2 size={16}/></button>
          </div>)}
          <label className={styles.resourceConsent}><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> Confirmo que a rota e os parâmetros podem ser executados no sistema externo. Uma requisição POST pode alterar dados.</label>
          {resultado?<div className={styles.resourceResult}><div className={styles.resourceParamHeader}><strong>HTTP {resultado.http_status} · {resultado.duracao_ms} ms</strong><span>Teste salvo</span></div><small>Estrutura JSON com valores protegidos. O HTTP 2xx não comprova a regra de negócio.</small><pre>{JSON.stringify(resultado.resposta_json,null,2)}</pre>{!resultado.integracao_id?<small>Rascunho disponível por 7 dias; valores de teste não são guardados.</small>:null}</div>:null}
          {historico.length?<div className={styles.resourceHistory}><strong>Testes registrados nesta conexão</strong>{historico.slice(0,12).map(r=><button key={r.id} type="button" className={styles.secondaryButton} onClick={()=>{setEndpoint(r.endpoint);setMetodo(r.metodo);setFormato(r.formato);setParams(r.parametros.map(key=>({key,value:""})));setResultado(r);setConsent(false);}}>{r.metodo} {r.endpoint} · HTTP {r.http_status}</button>)}</div>:null}
          {erro?<p role="alert" className={styles.externalCardError}>{erro}</p>:null}
          </fieldset>
        </div>
        <footer className={styles.resourceFooter}>
          <button className={styles.secondaryButton} type="button" onClick={onClose} disabled={busy}>Fechar</button>
          <button className={styles.secondaryButton} type="button" onClick={()=>void executar()} disabled={!canTest}>{busy?<Loader2 size={15} className={styles.spinning}/>:<FlaskConical size={15}/>} Executar teste</button>
          {!selected?<button className={styles.primaryButton} type="button" disabled={busy||!resultado||!!resultado.integracao_id||resultado.http_status<200||resultado.http_status>=300} onClick={()=>void criar()}><Plus size={15}/> Criar conexão</button>:null}
        </footer>
      </section>
    </div>
  );
}
