"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { MessageCircle, MessageSquareText, Image as ImageIcon, Plus, Trash2, Power, Loader2, Pencil } from "lucide-react";
import styles from "./page.module.css";

type Integracao = { id: string; username: string; status: string };
type Regra = {
  id: string; nome: string; integracao_instagram_id: string;
  evento: "direct" | "story_reply" | "comment";
  condicao: "contem" | "exata" | "qualquer";
  termo: string; resposta: string; fluxo_id?: string | null; instagram_media_id?: string | null;
  ativo: boolean; created_at: string;
};
type Evento = Regra["evento"];
type FluxoInstagram = {
  id: string; nome: string; status: string; canal: string;
  integracoes_instagram_ids: string[];
};
type PublicacaoInstagram = {
  id: string; tipo: "POST" | "REEL"; legenda: string;
  imagem_url: string | null; link: string | null; publicado_em: string | null;
};
const EVENTOS: Record<Evento, string> = {
  direct: "Mensagem no Direct", story_reply: "Resposta a Story",
  comment: "Comentário em post ou Reel",
};

export default function InstagramAutomacoes({ integracoes, podeGerenciar }: {
  integracoes: Integracao[]; podeGerenciar: boolean;
}) {
  const ativas = integracoes.filter((item) => item.status === "ativa");
  const [integracaoId, setIntegracaoId] = useState("");
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const formularioRef = useRef<HTMLFormElement>(null);
  const [regras, setRegras] = useState<Regra[]>([]);
  const [fluxos, setFluxos] = useState<FluxoInstagram[]>([]);
  const [modoResposta, setModoResposta] = useState<"texto" | "fluxo">("texto");
  const [fluxoId, setFluxoId] = useState("");
  const [criandoFluxo, setCriandoFluxo] = useState(false);
  const [nome, setNome] = useState("");
  const [evento, setEvento] = useState<Evento>("direct");
  const [condicao, setCondicao] = useState<Regra["condicao"]>("contem");
  const [termo, setTermo] = useState("");
  const [resposta, setResposta] = useState("");
  const [mediaId, setMediaId] = useState("");
  const [publicacoes, setPublicacoes] = useState<PublicacaoInstagram[]>([]);
  const [carregandoPublicacoes, setCarregandoPublicacoes] = useState(false);
  const [erroPublicacoes, setErroPublicacoes] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [alterandoId, setAlterandoId] = useState("");
  const [excluirId, setExcluirId] = useState("");
  const [feedback, setFeedback] = useState("");
  const [erro, setErro] = useState("");

  useEffect(() => {
    if (!ativas.some((item) => item.id === integracaoId)) {
      setIntegracaoId(ativas[0]?.id || "");
    }
  }, [integracoes, integracaoId]);

  useEffect(() => {
    if (evento !== "comment" || !integracaoId) {
      setPublicacoes([]);
      setErroPublicacoes("");
      return;
    }
    let cancelado = false;
    setCarregandoPublicacoes(true);
    setErroPublicacoes("");
    fetch("/api/integracoes-instagram/publicacoes?integracao_id=" +
      encodeURIComponent(integracaoId), { cache: "no-store" })
      .then(async res => {
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error || "Falha ao carregar publicações.");
        return json.publicacoes as PublicacaoInstagram[];
      })
      .then(lista => { if (!cancelado) setPublicacoes(lista); })
      .catch(error => {
        if (!cancelado) {
          setPublicacoes([]);
          setErroPublicacoes(error instanceof Error ? error.message : "Erro ao consultar a Meta.");
        }
      })
      .finally(() => { if (!cancelado) setCarregandoPublicacoes(false); });
    return () => { cancelado = true; };
  }, [evento, integracaoId]);

  async function carregar() {
    setCarregando(true);
    try {
      const res = await fetch("/api/integracoes-instagram/automacoes", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Erro ao carregar regras.");
      setRegras(json.regras || []);
      setFluxos(json.fluxos || []);
      setErro("");
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha de comunicação.");
    } finally {
      setCarregando(false);
    }
  }
  useEffect(() => { void carregar(); }, []);

  async function criarFluxo() {
    if (!podeGerenciar || criandoFluxo) return;
    setCriandoFluxo(true); setErro("");
    try {
      const res = await fetch("/api/automacoes", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nome: "Instagram - Novo fluxo", descricao: "Fluxo visual para mensagens do Instagram",
          canal: "instagram", status: "rascunho", fluxo_padrao: false,
          configuracao_json: { integracoes_instagram: { ids: [integracaoId] } }, gatilhos: [],
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok || !json.fluxo?.id) {
        throw new Error(json.error || "Não foi possível criar o fluxo Instagram.");
      }
      window.location.assign("/fluxos?fluxo=" + encodeURIComponent(json.fluxo.id));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao criar fluxo.");
      setCriandoFluxo(false);
    }
  }

  function editarRegra(regra: Regra) {
    if (!podeGerenciar || regra.evento !== "comment") return;
    setEditandoId(regra.id);
    setIntegracaoId(regra.integracao_instagram_id);
    setNome(regra.nome);
    setEvento("comment");
    setCondicao(regra.condicao);
    setTermo(regra.termo);
    setResposta(regra.resposta);
    setMediaId(regra.instagram_media_id || "");
    setModoResposta(regra.fluxo_id ? "fluxo" : "texto");
    setFluxoId(regra.fluxo_id || "");
    setErro("");
    setFeedback("");
    formularioRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function cancelarEdicao() {
    setEditandoId(null);
    setNome(""); setTermo(""); setResposta("");
    setMediaId(""); setFluxoId(""); setModoResposta("texto");
    setErro("");
  }

  async function criar(event: React.FormEvent) {
    event.preventDefault();
    if (!integracaoId || salvando || !podeGerenciar) return;
    if (modoResposta === "fluxo" && !fluxoId) {
      setErro("Escolha um fluxo ativo para continuar o atendimento."); return;
    }
    setSalvando(true); setErro(""); setFeedback("");
    try {
      const res = await fetch("/api/integracoes-instagram/automacoes", {
        method: editandoId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editandoId,
          integracao_instagram_id: integracaoId, nome, evento, condicao, termo,
          instagram_media_id: evento === "comment" ? mediaId || null : null,
          resposta: evento === "comment" ? resposta : (modoResposta === "fluxo" ? "" : resposta),
          fluxo_id: modoResposta === "fluxo" ? fluxoId : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Falha ao salvar automação.");
      const foiEdicao = Boolean(editandoId);
      setNome(""); setTermo(""); setResposta(""); setMediaId("");
      setFluxoId(""); setModoResposta("texto");
      setEditandoId(null);
      setFeedback(foiEdicao
        ? "Automação atualizada. O fluxo será iniciado quando o contato responder ao Direct privado."
        : "Regra cadastrada em modo pausado. Ative-a quando quiser iniciar os testes.");
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao criar.");
    } finally { setSalvando(false); }
  }

  async function alternar(regra: Regra) {
    if (!podeGerenciar) return;
    setAlterandoId(regra.id); setErro(""); setFeedback("");
    try {
      const res = await fetch("/api/integracoes-instagram/automacoes", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: regra.id, ativo: !regra.ativo }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Não foi possível alterar a regra.");
      setRegras((lista) => lista.map((item) =>
        item.id === regra.id ? { ...item, ativo: !item.ativo } : item
      ));
      setFeedback(!regra.ativo ? "Regra ativada." : "Regra pausada.");
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao salvar.");
    } finally { setAlterandoId(""); }
  }

  async function excluir() {
    if (!podeGerenciar || !excluirId) return;
    const id = excluirId;
    setAlterandoId(id); setErro("");
    try {
      const res = await fetch("/api/integracoes-instagram/automacoes?id=" + encodeURIComponent(id), {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Não foi possível excluir a regra.");
      setExcluirId("");
      setFeedback("Regra excluída.");
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao excluir.");
    } finally { setAlterandoId(""); }
  }

  return (
    <section className={styles.automationPanel}>
      <header className={styles.automationHeader}>
        <div>
          <span className={styles.kicker}>Instagram · Fase 2</span>
          <h2>Automações do Instagram</h2>
          <p>Crie respostas automáticas por palavras-chave, comentários e interações com Stories, sem interferir nos fluxos do WhatsApp.</p>
        </div>
        <span className={styles.counter}>{regras.filter((item) => item.ativo).length} ativa(s)</span>
      </header>
      {erro && <div className={styles.error} role="alert">{erro}</div>}
      {feedback && <div className={styles.success} role="status">{feedback}</div>}
      <div className={styles.automationGrid}>
        <div className={styles.panel}>
          <h3>{editandoId ? "Editar automação de comentário" : "Nova regra"}</h3>
          <form ref={formularioRef} onSubmit={criar} className={styles.automationForm}>
            <label>Conta Instagram
              <select value={integracaoId} onChange={(e) => { setIntegracaoId(e.target.value); setMediaId(""); }}
                disabled={!podeGerenciar || Boolean(editandoId)}>
                {!ativas.length && <option value="">Conecte uma conta para começar</option>}
                {ativas.map((item) => <option key={item.id} value={item.id}>@{item.username}</option>)}
              </select>
            </label>
            <label>Nome da automação
              <input value={nome} onChange={(e) => setNome(e.target.value)} maxLength={100}
                placeholder="Ex.: Enviar catálogo pelo Direct" required minLength={3} disabled={!podeGerenciar}/>
            </label>
            <label>Quando executar
              <select value={evento} onChange={(e) => { setEvento(e.target.value as Evento); setMediaId(""); setModoResposta("texto"); }}
                disabled={!podeGerenciar || Boolean(editandoId)}>
                <option value="direct">Nova mensagem no Direct</option>
                <option value="story_reply">Resposta a um Story</option>
                <option value="comment">Comentário em post ou Reel</option>
              </select>
            </label>
            {evento === "comment" && (
              <div className={styles.mediaField}>
                <label>Em qual publicação?
                  <select value={mediaId} onChange={(e) => setMediaId(e.target.value)}
                    disabled={!podeGerenciar || carregandoPublicacoes}>
                    <option value="">Qualquer post ou Reel da conta</option>
                    {publicacoes.map(pub => (
                      <option key={pub.id} value={pub.id}>
                        {pub.tipo === "REEL" ? "Reel" : "Post"} · {pub.legenda.slice(0, 52) || pub.id}
                      </option>
                    ))}
                  </select>
                </label>
                {carregandoPublicacoes && <p className={styles.automationHelp}>Buscando posts e Reels na Meta...</p>}
                {erroPublicacoes && <p className={styles.accountWarning}>{erroPublicacoes}</p>}
                {mediaId && publicacoes.filter(pub => pub.id === mediaId).map(pub => (
                  <div key={pub.id} className={styles.mediaPreview}>
                    {pub.imagem_url ? <img src={pub.imagem_url} alt="" /> :
                      <div className={styles.mediaPreviewFallback}><ImageIcon size={22}/></div>}
                    <div>
                      <strong>{pub.tipo === "REEL" ? "Reel selecionado" : "Post selecionado"}</strong>
                      <span>{pub.legenda || "Publicação sem legenda"}</span>
                      {pub.link && <a href={pub.link} target="_blank" rel="noopener noreferrer">
                        Ver publicação
                      </a>}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <label>Condição
              <select value={condicao} onChange={(e) => setCondicao(e.target.value as Regra["condicao"])} disabled={!podeGerenciar}>
                <option value="contem">Contém a palavra ou frase</option>
                <option value="exata">É exatamente a palavra ou frase</option>
                <option value="qualquer">Qualquer mensagem ou comentário</option>
              </select>
            </label>
            {condicao !== "qualquer" && <label>Palavra-chave ou frase
              <input value={termo} onChange={(e) => setTermo(e.target.value)} maxLength={180}
                placeholder="Ex.: catálogo" required disabled={!podeGerenciar}/>
            </label>}
            {evento === "comment" && (
              <label>Mensagem inicial enviada no Direct
                <textarea value={resposta} onChange={(e) => setResposta(e.target.value)}
                  maxLength={1000} rows={4}
                  placeholder="Oi! Vi seu comentário 😊. Quer que eu te envie as informações?"
                  required disabled={!podeGerenciar}/>
                <small>{resposta.length}/1000 caracteres</small>
              </label>
            )}
            <label>{evento === "comment" ? "Depois que a pessoa responder ao Direct" : "Tipo de automação"}
              <select value={modoResposta} onChange={(e) => setModoResposta(e.target.value as "texto" | "fluxo")}
                disabled={!podeGerenciar}>
                <option value="texto">{evento === "comment" ? "Somente a mensagem inicial" : "Resposta direta em texto"}</option>
                <option value="fluxo">{evento === "comment" ? "Iniciar fluxo visual após a resposta" : "Fluxo visual do CRM Prosperity"}</option>
              </select>
            </label>
            {modoResposta === "fluxo" ? (
              <div className={styles.automationFlowSelect}>
                <label>Fluxo visual ativo
                  <select value={fluxoId} onChange={(e) => setFluxoId(e.target.value)}
                    required disabled={!podeGerenciar}>
                    <option value="">Selecione um fluxo Instagram</option>
                    {fluxos.filter(fluxo =>
                      fluxo.integracoes_instagram_ids.includes(integracaoId) &&
                      (evento === "comment" || fluxo.canal === "instagram")
                    ).map((fluxo) => <option key={fluxo.id} value={fluxo.id}
                      disabled={fluxo.status !== "ativo"}>
                      {fluxo.nome} · {fluxo.status === "ativo" ? "Ativo" : fluxo.status}
                    </option>)}
                  </select>
                </label>
                <p className={styles.automationHelp}>
                  {evento === "comment"
                    ? "A Meta autoriza somente uma mensagem privada inicial por comentário. O fluxo visual será executado quando a pessoa responder ao Direct, respeitando os atendimentos em andamento."
                    : "Monte o fluxo no editor visual e ative-o antes de vinculá-lo. O bloco Encerrar não encerra a conversa do cliente."}
                </p>
                <button type="button" className={styles.outlineButton}
                  onClick={() => void criarFluxo()} disabled={!podeGerenciar || criandoFluxo}>
                  <Plus size={15}/>{criandoFluxo ? "Criando fluxo..." : "Criar fluxo Instagram no editor"}
                </button>
                {fluxoId && <Link href={"/fluxos?fluxo=" + encodeURIComponent(fluxoId)}
                  className={styles.outlineButton}>Abrir fluxo selecionado</Link>}
              </div>
            ) : evento !== "comment" ? (
              <label>Mensagem de resposta
                <textarea value={resposta} onChange={(e) => setResposta(e.target.value)}
                  maxLength={1000} rows={4} placeholder="Digite a resposta que o Instagram enviará..." required
                  disabled={!podeGerenciar}/>
                <small>{resposta.length}/1000 caracteres</small>
              </label>
            ) : null}
            <p className={styles.automationHelp}>
              {evento === "comment"
                ? "Uma resposta privada por comentário (em até 7 dias). O fluxo adicional só começa após a resposta da pessoa. Essa função precisa das permissões de comentários da Meta."
                : "Direct e Stories respeitam a janela de atendimento. Contatos com automações desabilitadas e conversas assumidas por atendentes são preservados."}
            </p>
            {podeGerenciar && <button className={styles.primaryButton}
              disabled={salvando || !integracaoId} type="submit">
              {salvando ? <Loader2 size={16}/> : <Plus size={16}/>}
              {salvando ? "Salvando..." : editandoId ? "Salvar alterações" : "Criar automação pausada"}
            </button>}
            {editandoId && podeGerenciar && (
              <button type="button" className={styles.outlineButton}
                disabled={salvando} onClick={cancelarEdicao}>Cancelar edição</button>
            )}
          </form>
        </div>
        <div className={styles.panel}>
          <div className={styles.sectionHeader}>
            <div><h3>Regras cadastradas</h3><p>Ative somente após conferir gatilho e resposta.</p></div>
            <button type="button" className={styles.outlineButton} onClick={() => void carregar()}>Atualizar</button>
          </div>
          {carregando ? <div className={styles.empty}>Carregando automações...</div>
          : !regras.length ? <div className={styles.emptyState}>
            <MessageSquareText size={28}/>
            <h3>Nenhuma regra configurada</h3>
            <p>Cadastre a primeira automação para responder interações do Instagram.</p>
          </div> : (
            <div className={styles.automationList}>
              {regras.map((regra) => (
                <article className={styles.automationItem} key={regra.id}>
                  <div className={styles.automationTitle}>
                    {regra.evento === "direct" ? <MessageCircle size={18}/> :
                     regra.evento === "story_reply" ? <ImageIcon size={18}/> : <MessageSquareText size={18}/>}
                    <div>
                      <strong>{regra.nome}</strong>
                      <small>{EVENTOS[regra.evento]} · {regra.condicao === "qualquer" ? "Qualquer mensagem" :
                        (regra.condicao === "exata" ? "Exatamente: " : "Contém: ") + regra.termo}
                        {regra.evento === "comment" ? (regra.instagram_media_id
                          ? " · Post/Reel " + (publicacoes.find(pub => pub.id === regra.instagram_media_id)?.legenda.slice(0, 25) || regra.instagram_media_id)
                          : " · Todas as publicações") : ""}
                      </small>
                    </div>
                    <span className={regra.ativo ? styles.activeStatus : styles.inactiveStatus}>
                      {regra.ativo ? "Ativa" : "Pausada"}
                    </span>
                  </div>
                  {regra.evento === "comment" && <p>Direct inicial: {regra.resposta}</p>}
                  {regra.fluxo_id ? (
                    <p className={styles.automationFlowInfo}>
                      Fluxo visual: {fluxos.find((flow) => flow.id === regra.fluxo_id)?.nome || "Fluxo vinculado"}
                      {" · "}<Link href={"/fluxos?fluxo=" + encodeURIComponent(regra.fluxo_id)}>Abrir editor</Link>
                    </p>
                  ) : regra.evento !== "comment" ? <p>{regra.resposta}</p> : null}
                  {podeGerenciar && <div className={styles.automationActions}>
                    {regra.evento === "comment" && (
                      <button type="button" className={styles.outlineButton}
                        disabled={alterandoId === regra.id} onClick={() => editarRegra(regra)}>
                        <Pencil size={15}/> Editar
                      </button>
                    )}
                    <button type="button" className={styles.outlineButton}
                      disabled={alterandoId === regra.id} onClick={() => void alternar(regra)}>
                      <Power size={15}/>{regra.ativo ? "Pausar" : "Ativar"}
                    </button>
                    <button type="button" className={styles.dangerButton}
                      disabled={alterandoId === regra.id} onClick={() => setExcluirId(regra.id)}>
                      <Trash2 size={15}/> Excluir
                    </button>
                  </div>}
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
      {excluirId && <div className={styles.modalOverlay} onClick={() => setExcluirId("")}>
        <div className={styles.modal} role="dialog" aria-modal="true" aria-label="Excluir automação"
          onClick={(e) => e.stopPropagation()}>
          <h2>Excluir automação?</h2>
          <p>Essa regra deixará de executar. O histórico de conversas será preservado.</p>
          <div className={styles.modalActions}>
            <button type="button" className={styles.outlineButton} onClick={() => setExcluirId("")}>Cancelar</button>
            <button type="button" className={styles.dangerSolid} disabled={!!alterandoId} onClick={() => void excluir()}>Excluir regra</button>
          </div>
        </div>
      </div>}
    </section>
  );
}
