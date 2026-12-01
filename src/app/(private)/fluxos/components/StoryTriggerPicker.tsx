"use client";

import { useEffect, useMemo, useState } from "react";
import type { IntegracaoCanalOpcao } from "../types";
import styles from "../fluxos.module.css";

type StoryOpcao={
  id:string;integracao_id:string;username:string;
  media_type:string;media_url:string|null;timestamp:string|null;rotulo:string;
};
type Props={
  integracoes:IntegracaoCanalOpcao[];
  modoEscopo:"todas"|"selecionadas";
  integracoesSelecionadas:string[];
  value:string;
  onChange:(value:string)=>void;
  rotuloSalvo?:string|null;
  disabled?:boolean;
  compacto?:boolean;
};

export function separarSelecaoStory(value:string) {
  const i=String(value||"").indexOf("|");
  return i>0
    ? {integracaoId:value.slice(0,i),storyId:value.slice(i+1)}
    : {integracaoId:"",storyId:""};
}

export default function StoryTriggerPicker({
  integracoes,modoEscopo,integracoesSelecionadas,value,onChange,
  rotuloSalvo,disabled,compacto,
}:Props) {
  const [stories,setStories]=useState<StoryOpcao[]>([]);
  const [carregando,setCarregando]=useState(false);
  const [erro,setErro]=useState("");
  const contas=useMemo(()=>integracoes.filter(item=>item.canal==="instagram" &&
    modoEscopo==="selecionadas" && integracoesSelecionadas.includes(item.id)),
    [integracoes,modoEscopo,integracoesSelecionadas]);
  const ids=contas.map(item=>item.id).join(",");
  useEffect(()=>{
    if(!ids){setStories([]);setErro("");return;}
    const controller=new AbortController();
    setCarregando(true);setErro("");
    void (async()=>{
      try{
        const resposta=await fetch("/api/instagram/stories",{cache:"no-store",signal:controller.signal});
        const json=await resposta.json() as {
          ok?:boolean;stories?:StoryOpcao[];error?:string;
          erros?:Array<{integracao_id:string;mensagem:string}>;
        };
        if(!resposta.ok||!json.ok)throw new Error(json.error||"Não foi possível listar Stories.");
        if(!controller.signal.aborted){
          setStories((json.stories||[]).filter(item=>ids.split(",").includes(item.integracao_id)));
          setErro((json.erros||[]).filter(item=>ids.split(",").includes(item.integracao_id))
            .map(item=>item.mensagem).join(" · "));
        }
      }catch(error){
        if(!controller.signal.aborted){
          setErro(error instanceof Error?error.message:"Falha na consulta dos Stories.");
        }
      }finally{if(!controller.signal.aborted)setCarregando(false);}
    })();
    return ()=>controller.abort();
  },[ids]);

  const opcoes=useMemo(()=>{
    const gerais=contas.map(conta=>({
      value:conta.id+"|*",
      text:"Qualquer Story · "+String(conta.nome_conexao||conta.username||"Instagram"),
    }));
    const especificos=stories.map(story=>({
      value:story.integracao_id+"|"+story.id,text:story.rotulo,
    }));
    return [...gerais,...especificos];
  },[contas,stories]);
  const selecionado=separarSelecaoStory(value);
  const media=stories.find(item=>item.id===selecionado.storyId&&
    item.integracao_id===selecionado.integracaoId);
  const salvoForaDaLista=Boolean(value && !opcoes.some(item=>item.value===value));
  const label=compacto?"Contexto do gatilho":"Onde esta palavra-chave será utilizada?";
  return (
    <div className={styles.field}>
      <label className={styles.label}>
        {label}
        <select className={styles.input} value={value} disabled={disabled||carregando}
          onChange={event=>onChange(event.target.value)}>
          <option value="">Palavra-chave geral (WhatsApp + Direct)</option>
          {salvoForaDaLista&&(
            <option value={value}>{rotuloSalvo||"Story salvo (fora do ar)"}</option>
          )}
          {opcoes.map(opcao=>(
            <option key={opcao.value} value={opcao.value}>{opcao.text}</option>
          ))}
        </select>
      </label>
      {!compacto&&(
        <p className={styles.help}>
          Um Story selecionado tem prioridade sobre a palavra-chave geral.
          Deixe a palavra-chave vazia para iniciar com qualquer resposta ao Story.
        </p>
      )}
      {!contas.length&&!compacto&&(
        <p className={styles.help}>Para escolher um Story, marque primeiro a conta Instagram
          em Integrações do fluxo (modo Selecionadas).</p>
      )}
      {carregando&&!compacto&&<p className={styles.help}>Carregando Stories publicados...</p>}
      {erro&&<p className={styles.help}>{erro}</p>}
      {media?.media_url&&!compacto&&(
        <div style={{display:"flex",alignItems:"center",gap:10}}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={media.media_url} alt="Prévia do Story selecionado" loading="lazy"
            style={{width:52,height:76,objectFit:"cover",borderRadius:8}} />
          <span className={styles.help}>{media.rotulo}</span>
        </div>
      )}
    </div>
  );
}
