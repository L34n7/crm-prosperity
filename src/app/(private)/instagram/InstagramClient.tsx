"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Camera as Instagram, CheckCircle2, AlertCircle, RefreshCw, MessagesSquare, PlugZap, ExternalLink, ShieldCheck } from "lucide-react";
import styles from "./page.module.css";
import InstagramAutomacoes from "./InstagramAutomacoes";

const INSTAGRAM_OAUTH_CHANNEL = "crm-prosperity-instagram-oauth";

type InstagramOAuthResult = {
  source: typeof INSTAGRAM_OAUTH_CHANNEL;
  ok: boolean;
  erro?: string;
};

function isInstagramOAuthResult(value: unknown): value is InstagramOAuthResult {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<InstagramOAuthResult>;
  return data.source === INSTAGRAM_OAUTH_CHANNEL && typeof data.ok === "boolean";
}

type Integracao = {
  id: string;
  nome_conexao: string;
  username: string;
  foto_perfil_url: string | null;
  status: string;
  webhook_verificado: boolean;
  ultimo_webhook_em: string | null;
  token_expires_at: string | null;
  ultimo_erro: string | null;
};

export default function InstagramClient({ podeGerenciar }: { podeGerenciar: boolean }) {
  const [integracoes, setIntegracoes] = useState<Integracao[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [confirmar, setConfirmar] = useState<string | null>(null);
  const [removendo, setRemovendo] = useState(false);
  const [conectando, setConectando] = useState(false);
  const [verificandoWebhook, setVerificandoWebhook] = useState<string | null>(null);
  const [diagnosticos, setDiagnosticos] = useState<Record<string, {
    estado: string; mensagem: string; verificadas?: boolean; ausentes?: string[];
  }>>({});
  const popupRef = useRef<Window | null>(null);
  const [feedback, setFeedback] = useState("");

  async function carregar() {
    setCarregando(true);
    try {
      const response = await fetch("/api/integracoes-instagram", { cache: "no-store" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "Falha ao consultar contas Instagram.");
      setIntegracoes(json.integracoes || []);
      // Não apagar o erro de verificação ao atualizar o cadastro da conta.
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao buscar Instagram.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const sucesso = query.get("conexao") === "sucesso";
    const erroOAuth = query.get("erro");

    // Retorno da autenticação quando foi iniciada na janela menor.
    // BroadcastChannel também funciona caso a Meta isole o window.opener (COOP).
    if (query.get("popup") === "1" && (sucesso || erroOAuth)) {
      const resultado: InstagramOAuthResult = {
        source: INSTAGRAM_OAUTH_CHANNEL,
        ok: sucesso,
        erro: erroOAuth || undefined,
      };
      try {
        window.opener?.postMessage(resultado, window.location.origin);
      } catch {
        // Meta pode restringir a referência ao opener na volta do OAuth.
      }
      if ("BroadcastChannel" in window) {
        const channel = new BroadcastChannel(INSTAGRAM_OAUTH_CHANNEL);
        channel.postMessage(resultado);
        channel.close();
      }
      window.setTimeout(() => window.close(), 350);
      return;
    }

    void carregar();
    if (sucesso) {
      setFeedback("Conta conectada com sucesso. Faça um teste enviando Direct para confirmar o webhook.");
    }
    if (erroOAuth) {
      setErro(erroOAuth === "cancelada"
        ? "A autorização do Instagram foi cancelada."
        : "Não foi possível concluir a conexão. Revise as configurações da Meta e tente novamente.");
    }
    if (sucesso || erroOAuth) window.history.replaceState(null, "", "/instagram");
  }, []);

  useEffect(() => {
    function concluirOAuth(resultado: InstagramOAuthResult) {
      setConectando(false);
      popupRef.current = null;
      if (resultado.ok) {
        setErro("");
        setFeedback("Conta conectada com sucesso. Faça um teste enviando Direct para confirmar o webhook.");
      } else {
        setErro(resultado.erro === "cancelada"
          ? "A autorização do Instagram foi cancelada."
          : "A conexão não foi concluída. Verifique as permissões e tente novamente.");
      }
      void carregar();
    }

    function onWindowMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin ||
          !popupRef.current || event.source !== popupRef.current ||
          !isInstagramOAuthResult(event.data)) return;
      concluirOAuth(event.data);
    }

    let channel: BroadcastChannel | null = null;
    if ("BroadcastChannel" in window) {
      channel = new BroadcastChannel(INSTAGRAM_OAUTH_CHANNEL);
      channel.onmessage = (event: MessageEvent) => {
        if (popupRef.current && isInstagramOAuthResult(event.data)) {
          concluirOAuth(event.data);
        }
      };
    }
    window.addEventListener("message", onWindowMessage);
    return () => {
      window.removeEventListener("message", onWindowMessage);
      channel?.close();
    };
  }, []);

  function iniciarConexao(renovar = false) {
    setErro("");
    setFeedback("");
    const urlPopup = "/api/integracoes-instagram/conectar?popup=1" +
      (renovar ? "&renovar=1" : "");
    const urlPagina = "/api/integracoes-instagram/conectar" +
      (renovar ? "?renovar=1" : "");

    // Browsers mobile normalmente ignoram as dimensões de uma janela popup.
    if (window.innerWidth < 700) {
      window.location.assign(urlPagina);
      return;
    }

    const width = Math.min(680, window.screen.availWidth - 40);
    const height = Math.min(780, window.screen.availHeight - 60);
    const left = Math.max(0, window.screenX + Math.round((window.outerWidth - width) / 2));
    const top = Math.max(0, window.screenY + Math.round((window.outerHeight - height) / 2));
    const popup = window.open(
      urlPopup,
      "crm_prosperity_instagram_oauth",
      `popup=yes,width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`
    );

    if (!popup) {
      // Bloqueador de popups: manter a autorização funcional na própria aba.
      window.location.assign(urlPagina);
      return;
    }

    popupRef.current = popup;
    setConectando(true);
    popup.focus();
  }

  async function verificarRecebimento(integracaoId: string) {
    if (verificandoWebhook) return;
    setVerificandoWebhook(integracaoId);
    setErro("");
    setFeedback("");
    try {
      const response = await fetch("/api/integracoes-instagram/diagnosticar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: integracaoId, reparar: true }),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) {
        throw new Error(json.error || "Falha ao verificar o recebimento.");
      }
      const estado = String(json.diagnostico?.estado || "");
      const mensagem = String(json.diagnostico?.mensagem || "");
      const p = json.diagnostico?.permissoes;
      setDiagnosticos((anteriores) => ({
        ...anteriores,
        [integracaoId]: {
          estado, mensagem,
          verificadas: p?.verificadas === true,
          ausentes: Array.isArray(p?.ausentes) ? p.ausentes : undefined,
        },
      }));
      if (estado === "ativa" || estado === "restaurada") {
        setFeedback(mensagem);
      } else {
        setErro(mensagem || "Não foi possível confirmar o webhook do Instagram.");
      }
      await carregar();
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Falha ao consultar a Meta.");
    } finally {
      setVerificandoWebhook(null);
    }
  }

  async function desconectar() {
    if (!confirmar || removendo) return;
    setRemovendo(true);
    try {
      const response = await fetch("/api/integracoes-instagram", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: confirmar, confirmar: true })
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "Falha ao desconectar.");
      setConfirmar(null);
      setFeedback(json.aviso || "Conta Instagram desconectada.");
      await carregar();
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Erro ao desconectar.");
    } finally {
      setRemovendo(false);
    }
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div className={styles.heading}>
          <div className={styles.brandIcon}><Instagram size={24} strokeWidth={1.8}/></div>
          <div>
            <span className={styles.kicker}>Canais de atendimento</span>
            <h1>Instagram</h1>
            <p>Conecte sua conta profissional à caixa de entrada do CRM Prosperity.</p>
          </div>
        </div>
        <div className={styles.actions}>
          <button className={styles.outlineButton} disabled={carregando} onClick={() => void carregar()}><RefreshCw size={16}/> Atualizar</button>
          {podeGerenciar && <button type="button" className={styles.primaryButton} onClick={() => iniciarConexao()}>
            <PlugZap size={17}/>{conectando ? "Abrir autorização" : "Conectar Instagram"}
          </button>}
        </div>
      </header>

      {erro && <div className={styles.error} role="alert"><AlertCircle size={18}/>{erro}</div>}
      {feedback && <div className={styles.success} role="status"><CheckCircle2 size={18}/>{feedback}</div>}

      <div className={styles.contentGrid}>
        <section className={styles.panel}>
          <div className={styles.sectionHeader}>
            <div><h2>Contas do Instagram</h2><p>Gerencie os perfis profissionais autorizados pela Meta.</p></div>
            <span className={styles.counter}>{integracoes.filter((item) => item.status === "ativa").length} ativa(s)</span>
          </div>
          {carregando ? <div className={styles.empty}>Consultando suas conexões...</div> :
            integracoes.length === 0 ?
              <div className={styles.emptyState}>
                <div className={styles.emptyIcon}><Instagram size={30}/></div>
                <h3>Nenhum Instagram conectado</h3>
                <p>Conecte uma conta comercial ou de criador para receber mensagens pelo Direct dentro do CRM.</p>
                {podeGerenciar && <button type="button" className={styles.primaryButton} onClick={() => iniciarConexao()}>Conectar conta</button>}
              </div> :
              <div className={styles.accounts}>
                {integracoes.map((item) => (
                  <article className={styles.account} key={item.id}>
                    {item.foto_perfil_url ? <img className={styles.avatar} src={item.foto_perfil_url} alt="" /> : <div className={styles.avatarFallback}><Instagram size={24}/></div>}
                    <div className={styles.accountContent}>
                      <strong>@{item.username}</strong>
                      <span>{item.nome_conexao}</span>
                      <div className={styles.statusRow}>
                        <span className={item.status === "ativa" ? styles.activeStatus : styles.inactiveStatus}>
                          {item.status === "ativa" ? "Conta vinculada" : "Indisponível"}
                        </span>
                        <span className={styles.muted}>Último Direct recebido: {item.ultimo_webhook_em
                          ? `último Direct em ${new Date(item.ultimo_webhook_em).toLocaleString("pt-BR")}`
                          : "aguardando primeiro evento"}</span>
                      </div>
                      {diagnosticos[item.id]?.estado === "erro_meta" && (
                        <span className={styles.accountWarning}>
                          <AlertCircle size={14}/> Recebimento de Directs não confirmado pela Meta.
                        </span>
                      )}
                      {item.token_expires_at && <span className={styles.muted}>Token válido até {new Date(item.token_expires_at).toLocaleDateString("pt-BR")}</span>}
                      {item.ultimo_erro && <span className={styles.accountWarning}>{item.ultimo_erro}</span>}
                    </div>
                    <div className={styles.accountActions}>
                      <Link href="/conversas?canal=instagram" className={styles.outlineButton}><MessagesSquare size={15}/> Conversas</Link>
                      {podeGerenciar && (
                        <button type="button" className={styles.outlineButton}
                          disabled={Boolean(verificandoWebhook)}
                          onClick={() => void verificarRecebimento(item.id)}>
                          <RefreshCw size={15} className={verificandoWebhook === item.id ? styles.spin : ""}/>
                          {verificandoWebhook === item.id ? "Verificando..." : "Verificar recebimento"}
                        </button>
                      )}
                      {podeGerenciar && diagnosticos[item.id]?.estado === "erro_meta" && (
                        <button type="button" className={styles.primaryButton}
                          onClick={() => iniciarConexao(true)} disabled={conectando}>
                          <PlugZap size={15}/> Renovar autorização
                        </button>
                      )}
                      {podeGerenciar && <button className={styles.dangerButton} onClick={() => setConfirmar(item.id)}>Desconectar</button>}
                    </div>
                  </article>
                ))}
              </div>
          }
        </section>
        <aside className={styles.panel}>
          <div className={styles.asideTitle}><ShieldCheck size={20}/><h2>Como funciona</h2></div>
          <div className={styles.steps}>
            <div><span className={styles.stepNumber}>1</span><p><strong>Autorize a conta</strong><span>A Meta pode solicitar login pelo Facebook ou Instagram para autorizar a conta profissional.</span></p></div>
            <div><span className={styles.stepNumber}>2</span><p><strong>Receba mensagens</strong><span>Novos Directs aparecem no módulo Conversas, identificados como Instagram.</span></p></div>
            <div><span className={styles.stepNumber}>3</span><p><strong>Atenda no CRM</strong><span>Assuma o atendimento e responda pela mesma caixa de entrada do WhatsApp.</span></p></div>
          </div>
          <Link href="/conversas?canal=instagram" className={styles.inlineLink}>Abrir conversas do Instagram <ExternalLink size={15}/></Link>
          <p className={styles.footnote}>
            Fluxos do editor também podem atender contas Instagram selecionadas. 
            Se um Direct deixar de chegar, use <strong>Verificar recebimento</strong>.
            Uma conta vinculada pode estar sem permissão para receber webhooks; o botão
            <strong> Renovar autorização</strong> refaz o login sem remover conversas.
          </p>
        </aside>
      </div>
      <InstagramAutomacoes integracoes={integracoes} podeGerenciar={podeGerenciar}/>
      {confirmar && <div className={styles.modalOverlay} role="presentation" onClick={() => !removendo && setConfirmar(null)}>
        <div className={styles.modal} role="dialog" aria-modal="true" aria-label="Confirmar desconexão" onClick={(event) => event.stopPropagation()}>
          <h2>Desconectar Instagram?</h2>
          <p>O recebimento de novos Directs será interrompido. As conversas já registradas permanecerão no CRM.</p>
          <div className={styles.modalActions}>
            <button className={styles.outlineButton} disabled={removendo} onClick={() => setConfirmar(null)}>Cancelar</button>
            <button className={styles.dangerSolid} disabled={removendo} onClick={() => void desconectar()}>{removendo ? "Desconectando..." : "Confirmar desconexão"}</button>
          </div>
        </div>
      </div>}
    </main>
  );
}
