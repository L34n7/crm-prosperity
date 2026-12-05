"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Clock3,
  Database,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import styles from "./automacoes-api.module.css";
import ResourceTester, { type Recurso } from "./ResourceTester";
import type { IntegracaoApi } from "./automation-catalog";

type Props = {
  podeGerenciar: boolean;
  onFeedback: (mensagem: string) => void;
  onError: (mensagem: string) => void;
};

type TipoConector = "api_rest" | "sgp";

function ehServidorSgp(valor: string) {
  try {
    const host = new URL(valor).hostname.toLowerCase();
    return host === "sgp.tsmx.com.br" || host.endsWith(".sgp.tsmx.com.br");
  } catch {
    return false;
  }
}

function tipoDaIntegracao(integracao: IntegracaoApi): TipoConector {
  return integracao.tipo === "sgp" || ehServidorSgp(integracao.base_url || "")
    ? "sgp" : "api_rest";
}

function textoStatus(status: string) {
  if (status === "ativa") return "Conexão testada";
  if (status === "erro") return "Teste com falha";
  if (status === "inativa") return "Arquivada";
  return "Aguardando teste";
}

function estiloStatus(status: string) {
  if (status === "ativa") return styles.externalStatusSuccess;
  if (status === "erro") return styles.externalStatusError;
  if (status === "inativa") return styles.externalStatusMuted;
  return styles.externalStatusPending;
}

function dataTeste(valor: string | null | undefined) {
  if (!valor) return "Ainda não testada";
  const parsed = new Date(valor);
  return Number.isNaN(parsed.valueOf())
    ? "Teste registrado" : "Último teste: " + parsed.toLocaleString("pt-BR");
}

export default function ExternalIntegrations({ podeGerenciar, onFeedback, onError }: Props) {
  const [integracoes, setIntegracoes] = useState<IntegracaoApi[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [testando, setTestando] = useState(false);
  const [modalAberto, setModalAberto] = useState(false);
  const [testerAberto,setTesterAberto] = useState(false);
  const [testesSalvos,setTestesSalvos] = useState<Recurso[]>([]);
  const [testeEscolhido,setTesteEscolhido] = useState<Recurso|null>(null);
  const [carregandoTestes,setCarregandoTestes] = useState(false);
  const [editando, setEditando] = useState<IntegracaoApi | null>(null);
  const [nome, setNome] = useState("");
  const [tipo, setTipo] = useState<TipoConector>("api_rest");
  const [baseUrl, setBaseUrl] = useState("");
  const [codigoEmpresa, setCodigoEmpresa] = useState("");
  const [token, setToken] = useState("");
  const [mostrarToken, setMostrarToken] = useState(false);
  const [parametrosTeste,setParametrosTeste] = useState<{key:string;value:string}[]>([]);
  const [mostrarParametrosTeste,setMostrarParametrosTeste] = useState(false);
  const [metodoTeste,setMetodoTeste] = useState<"GET"|"POST">("GET");
  const [formatoTeste,setFormatoTeste] = useState<"query"|"form"|"json">("query");
  const [conexaoTestada, setConexaoTestada] = useState(false);
  const [erroModal, setErroModal] = useState("");
  const [mensagemTeste, setMensagemTeste] = useState("");
  const [conexaoPadrao, setConexaoPadrao] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const response = await fetch("/api/automacoes-api", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Não foi possível carregar as conexões.");
      }
      setIntegracoes(data.integracoes || []);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Erro ao carregar conexões.");
    } finally {
      setCarregando(false);
    }
  }, [onError]);

  useEffect(() => { void carregar(); }, [carregar]);

  function fecharModal() {
    if (salvando || testando) return;
    setModalAberto(false);
    setParametrosTeste([]);
    setMostrarParametrosTeste(false);
    setToken("");
    setErroModal("");
  }

  async function carregarTestes(preferido?: Recurso) {
    setCarregandoTestes(true);
    try {
      const res = await fetch("/api/automacoes-api", {
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({acao:"listar_recursos"}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Não foi possível carregar os testes.");
      const lista = (data.recursos || []) as Recurso[];
      const elegiveis = lista.filter(r=>r.http_status>=200 && r.http_status<300);
      setTestesSalvos(elegiveis);
      if (preferido) setTesteEscolhido(elegiveis.find(r=>r.id===preferido.id) || null);
    } catch(error) {
      setErroModal(error instanceof Error ? error.message : "Erro ao recuperar os testes.");
    } finally { setCarregandoTestes(false); }
  }

  function abrirNova(preferido?: Recurso) {
    setEditando(null);
    setTesteEscolhido(preferido || null);
    setTestesSalvos([]);
    setNome("");
    setTipo("api_rest");
    setBaseUrl("");
    setCodigoEmpresa("");
    setToken("");
    setMostrarToken(false);
    setParametrosTeste([]);
    setMostrarParametrosTeste(false);
    setConexaoTestada(false);
    setErroModal("");
    setMensagemTeste("");
    setConexaoPadrao(!integracoes.some((item) => item.padrao && item.status !== "inativa"));
    onError("");
    setModalAberto(true);
    void carregarTestes(preferido);
  }

  function abrirEdicao(integracao: IntegracaoApi, testar = false) {
    setTesteEscolhido(null);
    setEditando(integracao);
    setNome(integracao.nome);
    setTipo(tipoDaIntegracao(integracao));
    setBaseUrl(integracao.base_url || "");
    setCodigoEmpresa(integracao.codigo_empresa || "");
    setToken("");
    setMostrarToken(false);
    setParametrosTeste([]);
    const sgp = tipoDaIntegracao(integracao) === "sgp";
    setMostrarParametrosTeste(testar);
    setMetodoTeste(sgp?"POST":"GET");
    setFormatoTeste(sgp?"form":"query");
    setParametrosTeste(testar ? [{key:sgp?"cpfcnpj":"",value:""}] : []);
    setConexaoTestada(integracao.status === "ativa");
    setConexaoPadrao(Boolean(integracao.padrao));
    setMensagemTeste(testar
      ? "Informe os dados de teste abaixo e clique em Executar teste. O token salvo será usado sem precisar digitá-lo novamente."
      : "");
    setErroModal("");
    onError("");
    setModalAberto(true);
  }

  function configuracaoAlterada() {
    setConexaoTestada(false);
    setMensagemTeste("");
    setErroModal("");
  }

  function iniciarTeste() {
    if (!mostrarParametrosTeste) {
      setMostrarParametrosTeste(true);
      setMetodoTeste(tipo==="sgp"?"POST":"GET");
      setFormatoTeste(tipo==="sgp"?"form":"query");
      setParametrosTeste([{key:tipo==="sgp"?"cpfcnpj":"",value:""}]);
      setErroModal("");
      setConexaoTestada(false);
      setMensagemTeste("Informe os parâmetros exigidos pela rota e clique em Executar teste. Os valores não serão salvos.");
      return;
    }
    void testarConexao();
  }

  async function testarConexao() {
    setTestando(true);
    setConexaoTestada(false);
    setErroModal("");
    setMensagemTeste("");
    try {
      const response = await fetch("/api/automacoes-api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          acao: "testar_conexao",
          id: editando?.id || null,
          tipo,
          base_url: baseUrl.trim(),
          codigo_empresa: codigoEmpresa.trim(),
          token,
          metodo: tipo === "sgp" ? "POST" : metodoTeste,
          formato: tipo !== "sgp" && metodoTeste==="GET" ? "query" : formatoTeste,
          parametros: parametrosTeste.filter(p=>p.key.trim()||p.value),
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Falha ao testar conexão.");
      }
      setConexaoTestada(true);
      setMensagemTeste(data.message || "Conexão validada com sucesso.");
      setParametrosTeste([]);
      setMostrarParametrosTeste(false);
      if (editando && data.status_atualizado) await carregar();
    } catch (error) {
      setErroModal(error instanceof Error ? error.message : "Falha ao testar conexão.");
      if (editando) await carregar();
    } finally {
      setTestando(false);
    }
  }

  async function aproveitarTeste() {
    if (!testeEscolhido || salvando || carregandoTestes) return;
    setSalvando(true);
    setErroModal("");
    try {
      const res = await fetch("/api/automacoes-api",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({acao:"criar_integracao_recurso",id:testeEscolhido.id}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Não foi possível aproveitar o teste.");
      const existente = Boolean(testeEscolhido.integracao_id);
      setModalAberto(false);
      setTesteEscolhido(null);
      await carregar();
      onFeedback(existente
        ? "Recurso registrado na conexão existente. Nenhuma conexão duplicada foi criada."
        : "Conexão criada com os dados do teste. Valide a conexão principal antes de ativar rotinas.");
    } catch(error) {
      setErroModal(error instanceof Error ? error.message : "Erro ao salvar a conexão.");
    } finally { setSalvando(false); }
  }

  async function salvar() {
    setSalvando(true);
    setErroModal("");
    try {
      const response = await fetch("/api/automacoes-api", {
        method: editando ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          acao: editando ? "editar_integracao" : "criar_integracao",
          ...(editando ? { entidade: "integracao", id: editando.id } : {}),
          nome: nome.trim(),
          tipo,
          base_url: baseUrl.trim(),
          codigo_empresa: codigoEmpresa.trim(),
          token,
          conexao_testada: conexaoTestada,
          padrao: conexaoPadrao,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Não foi possível salvar a conexão.");
      }
      setModalAberto(false);
      setParametrosTeste([]);
      setMostrarParametrosTeste(false);
      setToken("");
      setErroModal("");
      await carregar();
      onFeedback(editando ? "Integração atualizada com sucesso." : "Conexão cadastrada com sucesso.");
    } catch (error) {
      setErroModal(error instanceof Error ? error.message : "Erro ao salvar conexão.");
    } finally {
      setSalvando(false);
    }
  }

  async function alterarStatus(integracao: IntegracaoApi, status: "inativa" | "nao_testada") {
    setSalvando(true);
    onError("");
    try {
      const response = await fetch("/api/automacoes-api", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entidade: "integracao", id: integracao.id, status }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Não foi possível atualizar a conexão.");
      }
      await carregar();
      onFeedback(status === "inativa" ? "Conexão arquivada." : "Conexão reaberta para novo teste.");
    } catch (error) {
      onError(error instanceof Error ? error.message : "Erro ao atualizar conexão.");
    } finally {
      setSalvando(false);
    }
  }

  async function excluir(integracao: IntegracaoApi) {
    if (!window.confirm("Excluir permanentemente a conexão “" + integracao.nome + "”?")) return;
    setSalvando(true);
    onError("");
    try {
      const response = await fetch("/api/automacoes-api", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: integracao.id }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Não foi possível excluir a conexão.");
      }
      await carregar();
      onFeedback("Conexão excluída permanentemente.");
    } catch (error) {
      onError(error instanceof Error ? error.message : "Erro ao excluir conexão.");
    } finally {
      setSalvando(false);
    }
  }

  const precisaCpf = tipo === "sgp";
  const parametrosValidos = parametrosTeste.every(p=>!p.value || p.key.trim());
  const permiteTestar = Boolean(
    podeGerenciar && !testando && !salvando && baseUrl.trim() &&
    (!precisaCpf || (codigoEmpresa.trim() && (token.trim() || editando))) &&
    (!mostrarParametrosTeste || parametrosValidos),
  );
  const permiteSalvar = Boolean(
    podeGerenciar && !salvando && !testando && nome.trim() && baseUrl.trim() &&
    (!precisaCpf || codigoEmpresa.trim()) &&
    (editando || !precisaCpf || token.trim()),
  );

  return (
    <>
      <div className={styles.sectionHeader} style={{ marginTop: 20 }}>
        <div>
          <span className={styles.sectionLabel}>CONEXÕES</span>
          <h2>Integrações externas</h2>
          <p>Conecte serviços e ERPs com segurança para utilizar nas automações.</p>
        </div>
        <div className={styles.resourceHeaderActions}>
          <button className={styles.secondaryButton} onClick={()=>setTesterAberto(true)} disabled={!podeGerenciar}>
            <Database size={16}/> Testar recurso
          </button>
          <button className={styles.primaryButton} onClick={()=>abrirNova()} disabled={!podeGerenciar}>
            <Plus size={17} /> Nova conexão
          </button>
        </div>
      </div>

      {carregando ? <div className={styles.externalLoading}><Loader2 size={19} className={styles.spinning} /> Carregando conexões...</div> : null}

      <div className={styles.externalCards}>
        {integracoes.map((integracao) => {
          const sgp = tipoDaIntegracao(integracao) === "sgp";
          return (
            <article className={styles.externalCard} key={integracao.id}>
              <div className={styles.externalCardHeader}>
                <span className={styles.externalCardIcon}><Database size={22} /></span>
                <div className={styles.externalCardKind}>
                  <span>{sgp ? "ERP SGP / TSMX" : (integracao.tipo || "API REST").replace(/_/g, " ")}</span>
                  <strong>{integracao.nome}</strong>
                </div>
                <span className={styles.externalCardStatusIcon}>
                  {integracao.status === "ativa" ? <CheckCircle2 size={19} /> : <Clock3 size={19} />}
                </span>
              </div>
              <div className={styles.externalCardUrl} title={integracao.base_url || ""}>
                {integracao.base_url || "Conexão externa cadastrada"}
              </div>
              <div className={styles.externalMetaRow}>
                <span className={styles.externalStatus + " " + estiloStatus(integracao.status)}>
                  {integracao.status === "ativa" ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
                  {textoStatus(integracao.status)}
                </span>
                {integracao.padrao ? (
                  <span className={styles.externalStatus + " " + styles.externalStatusSuccess}>
                    <CheckCircle2 size={15} /> Padrão
                  </span>
                ) : null}
                {integracao.codigo_empresa ? (
                  <span className={styles.externalMeta}>
                    {sgp ? "App" : "Empresa"}: <strong>{integracao.codigo_empresa}</strong>
                  </span>
                ) : null}
              </div>
              {integracao.ultimo_erro && integracao.status === "erro" ? (
                <div className={styles.externalCardError}><AlertCircle size={16} />{integracao.ultimo_erro}</div>
              ) : null}
              <div className={styles.externalCardFooter}>
                <span><Clock3 size={14} /> {dataTeste(integracao.ultimo_teste_em)}</span>
              </div>
              <div className={styles.externalCardActions}>
                <button onClick={() => abrirEdicao(integracao, true)} disabled={!podeGerenciar || salvando || integracao.status === "inativa"} title="Testar conexão salva">
                  <RotateCcw size={16} /> Testar
                </button>
                <button onClick={() => abrirEdicao(integracao)} disabled={!podeGerenciar || salvando} title="Editar integração">
                  <Pencil size={16} /> Editar
                </button>
                <div className={styles.externalCardSecondaryActions}>
                  {integracao.status === "inativa"
                    ? <button aria-label="Reabrir integração" title="Reabrir" onClick={() => void alterarStatus(integracao, "nao_testada")} disabled={!podeGerenciar || salvando}><RotateCcw size={16} /></button>
                    : <button aria-label="Arquivar integração" title="Arquivar" onClick={() => void alterarStatus(integracao, "inativa")} disabled={!podeGerenciar || salvando}><Archive size={16} /></button>}
                  <button aria-label="Excluir integração" title="Excluir permanentemente" onClick={() => void excluir(integracao)} disabled={!podeGerenciar || salvando}><Trash2 size={16} /></button>
                </div>
              </div>
            </article>
          );
        })}
        {!carregando && !integracoes.length ? (
          <div className={styles.externalEmpty}><Database size={33} /><h3>Nenhuma conexão cadastrada</h3><p>Cadastre uma API ou ERP para integrá-lo às automações.</p></div>
        ) : null}
      </div>

      {testerAberto && podeGerenciar ? <ResourceTester integracoes={integracoes} onClose={()=>setTesterAberto(false)} onUseTest={(recurso)=>{setTesterAberto(false);abrirNova(recurso);}}/> : null}

      {modalAberto ? (
        <div className={styles.modalBackdrop} role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) fecharModal();
        }}>
          <section className={styles.modal + " " + styles.integrationModal} role="dialog" aria-modal="true" aria-label={editando ? "Editar integração externa" : "Nova integração externa"}>
            <header className={styles.modalHeader}>
              <div>
                <span className={styles.modalBadge}><Database size={14} /> {editando ? "Configurar integração" : "Nova conexão"}</span>
                <h2>{editando ? "Editar sistema externo" : "Conectar sistema externo"}</h2>
                <p>Configure o acesso e valide a comunicação antes de utilizar a conexão.</p>
              </div>
              <button className={styles.closeButton} onClick={fecharModal} aria-label="Fechar"><X size={20} /></button>
            </header>
            <div className={styles.modalBody}>
              <div className={styles.integrationContent}>
                {!editando ? (
                  <div className={styles.savedTestPicker}>
                    <label className={styles.formField}>
                      <span>Origem da conexão</span>
                      <select value={testeEscolhido?.id || ""} disabled={salvando || testando || carregandoTestes}
                        onChange={event=>{
                          setTesteEscolhido(testesSalvos.find(r=>r.id===event.target.value)||null);
                          setErroModal("");setMensagemTeste("");
                        }}>
                        <option value="">Configurar manualmente</option>
                        {testesSalvos.map(r=><option key={r.id} value={r.id}
                          disabled={Boolean(r.integracao_id && !integracoes.some(i=>i.id===r.integracao_id && i.status!=="inativa"))}>
                          {r.nome} · {r.metodo} {r.endpoint} · {r.integracao_id?"Já vinculada":"Rascunho"}
                        </option>)}
                      </select>
                    </label>
                    <small className={styles.externalFieldHint}>{carregandoTestes?"Carregando testes registrados...":testesSalvos.length?"Selecione um teste salvo para aproveitar os dados e as credenciais.":"Nenhum teste HTTP bem-sucedido disponível. Configure manualmente ou use Testar recurso."}</small>
                  </div>
                ) : null}
                {testeEscolhido && !editando ? (
                  <>
                    <div className={styles.savedTestSummary}>
                      <div><small>Conexão</small><strong>{testeEscolhido.nome}</strong></div>
                      <div><small>Servidor</small><strong>{testeEscolhido.base_url}</strong></div>
                      <div><small>Recurso testado</small><strong>{testeEscolhido.metodo} {testeEscolhido.endpoint}</strong></div>
                      <div><small>Resultado</small><strong>HTTP {testeEscolhido.http_status} · {testeEscolhido.duracao_ms} ms</strong></div>
                      {testeEscolhido.codigo_empresa ? <div><small>App</small><strong>{testeEscolhido.codigo_empresa}</strong></div>:null}
                      <div><small>Credenciais</small><strong>Reutilizadas com segurança pelo servidor</strong></div>
                    </div>
                    <div className={styles.resourceNotice}><Database size={17}/><div>
                      <strong>{testeEscolhido.integracao_id?"Recurso já vinculado a uma conexão":"Criar conexão a partir do teste"}</strong>
                      <p>{testeEscolhido.integracao_id?"Aproveite a conexão existente; o recurso já está registrado nela. Não será criado outro acesso ao mesmo ERP.":"Os dados testados serão aproveitados sem digitar novamente o token. A conexão principal ainda precisará de validação."}</p>
                    </div></div>
                    {erroModal?<div role="alert" className={styles.externalModalError}>{erroModal}</div>:null}
                    <div className={styles.connectorFormActions}>
                      <button className={styles.ghostButton} onClick={fecharModal} disabled={salvando}>Cancelar</button>
                      <button className={styles.primaryButton} onClick={()=>void aproveitarTeste()}
                        disabled={salvando||carregandoTestes||Boolean(testeEscolhido.integracao_id&&!integracoes.some(i=>i.id===testeEscolhido.integracao_id&&i.status!=="inativa"))}>
                        <CheckCircle2 size={16}/>{salvando?"Salvando...":testeEscolhido.integracao_id?"Usar conexão existente":"Criar conexão"}
                      </button>
                    </div>
                  </>
                ) : (
                <>
                <fieldset className={styles.integrationFormGrid + " " + styles.connectionTestFieldset} disabled={salvando || testando}>
                  <label className={styles.formField}>
                    <span>Nome da conexão *</span>
                    <input value={nome} onChange={(event) => setNome(event.target.value)} placeholder="Ex.: SGP Prosperity" autoComplete="off" />
                  </label>
                  <label className={styles.formField}>
                    <span>Tipo de integração *</span>
                    <select value={tipo} onChange={(event) => {
                      setTipo(event.target.value as TipoConector);
                      setMostrarParametrosTeste(false);
                      setParametrosTeste([]);
                      configuracaoAlterada();
                    }}>
                      <option value="api_rest">API REST genérica</option>
                      <option value="sgp">ERP SGP / TSMX</option>
                    </select>
                  </label>
                  <label className={styles.formField + " " + styles.externalFieldFull}>
                    <span>{precisaCpf ? "URL do SGP (HTTPS) *" : "URL base HTTPS *"}</span>
                    <input value={baseUrl} onChange={(event) => {
                      const valor = event.target.value;
                      setBaseUrl(valor);
                      if (ehServidorSgp(valor)) setTipo("sgp");
                      configuracaoAlterada();
                    }} placeholder={precisaCpf ? "https://provedor.sgp.tsmx.com.br/api/ura/clientes/" : "https://api.sistema.com.br/v1"} spellCheck={false} />
                    {precisaCpf ? <small className={styles.externalFieldHint}>Informe a URL completa do recurso SGP (incluindo /br, se houver), ou o domínio. O Token e o App são enviados automaticamente.</small> : null}
                  </label>
                  <label className={styles.formField + " " + styles.externalFieldFull}>
                    <span>Token de acesso {editando ? "(deixe em branco para manter o atual)" : (precisaCpf ? "*" : "")}</span>
                    <div className={styles.externalSecretInput}>
                      <input
                        type={mostrarToken ? "text" : "password"}
                        value={token}
                        onChange={(event) => {
                          const valor = event.target.value;
                          setToken(precisaCpf ? valor.replace(/[\s\u200B-\u200D\uFEFF]/g, "") : valor);
                          configuracaoAlterada();
                        }}
                        placeholder={editando ? "Token salvo — informe somente se desejar alterar" : "Cole o token do sistema"}
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <button type="button" onClick={() => setMostrarToken(!mostrarToken)} title={mostrarToken ? "Ocultar token" : "Exibir token digitado"} aria-label={mostrarToken ? "Ocultar token" : "Exibir token digitado"} aria-pressed={mostrarToken}>
                        {mostrarToken ? <EyeOff size={19} /> : <Eye size={19} />}
                      </button>
                    </div>
                    <small className={styles.externalFieldHint}>
                      <ShieldCheck size={13} /> O token é armazenado criptografado. Nunca é exibido após salvar.
                      {precisaCpf ? " Espaços invisíveis são removidos automaticamente." : ""}
                    </small>
                  </label>
                  <label className={styles.formField + " " + styles.externalFieldFull}>
                    <span>{precisaCpf ? "Nome da aplicação no SGP (App) *" : "Código da empresa (opcional)"}</span>
                    <input value={codigoEmpresa} onChange={(event) => {
                      setCodigoEmpresa(event.target.value);
                      configuracaoAlterada();
                    }} placeholder={precisaCpf ? "crmprosperity" : "Ex.: 001"} autoComplete="off" />
                    {precisaCpf ? <small className={styles.externalFieldHint}>Informe o nome técnico da aplicação vinculada ao token, não a descrição do token.</small> : null}
                  </label>
                  {mostrarParametrosTeste ? (
                    <div className={styles.externalFieldFull + " " + styles.connectionTestParams}>
                      <div className={styles.resourceRoute}>
                        <label className={styles.formField}><span>Método</span>
                          <select value={precisaCpf?"POST":metodoTeste} disabled={precisaCpf}
                            onChange={e=>{const metodo=e.target.value as "GET"|"POST";setMetodoTeste(metodo);setFormatoTeste(metodo==="GET"?"query":"json");configuracaoAlterada();}}>
                            <option>POST</option><option>GET</option>
                          </select>
                        </label>
                        <label className={styles.formField}><span>Formato da requisição</span>
                          <select value={!precisaCpf&&metodoTeste==="GET"?"query":formatoTeste}
                            disabled={!precisaCpf&&metodoTeste==="GET"}
                            onChange={e=>{setFormatoTeste(e.target.value as "query"|"form"|"json");configuracaoAlterada();}}>
                            <option value="form">x-www-form-urlencoded</option>
                            <option value="json">JSON</option>
                            {!precisaCpf?<option value="query">Query parameters</option>:null}
                          </select>
                        </label>
                      </div>
                      <div className={styles.resourceParamHeader}>
                        <strong>Parâmetros de teste</strong>
                        <button type="button" className={styles.secondaryButton} disabled={parametrosTeste.length>=30}
                          onClick={()=>{setParametrosTeste(p=>[...p,{key:"",value:""}]);configuracaoAlterada();}}>
                          <Plus size={14}/> Adicionar
                        </button>
                      </div>
                      {parametrosTeste.map((p,i)=>(
                        <div className={styles.resourceParam} key={i}>
                          <input aria-label={"Parâmetro "+(i+1)} placeholder="Ex.: cpfcnpj ou contrato" value={p.key}
                            autoComplete="off" spellCheck={false}
                            onChange={e=>{setParametrosTeste(old=>old.map((x,j)=>j===i?{...x,key:e.target.value}:x));configuracaoAlterada();}}/>
                          <input aria-label={"Valor do parâmetro "+(i+1)} placeholder="Valor de teste" value={p.value}
                            autoComplete="off" spellCheck={false}
                            onChange={e=>{setParametrosTeste(old=>old.map((x,j)=>j===i?{...x,value:e.target.value}:x));configuracaoAlterada();}}/>
                          <button type="button" className={styles.secondaryButton} aria-label="Remover parâmetro"
                            onClick={()=>{setParametrosTeste(old=>old.filter((_,j)=>j!==i));configuracaoAlterada();}}><Trash2 size={15}/></button>
                        </div>
                      ))}
                      <small className={styles.externalFieldHint}>
                        {precisaCpf?"Token e App são incluídos automaticamente. ":"O token, quando informado, é enviado como Bearer. "}
                        Use os parâmetros exigidos pela rota. Os valores não são salvos. Uma requisição POST pode alterar dados no sistema externo.
                      </small>
                    </div>
                  ) : null}
                  <label className={styles.checkboxOption + " " + styles.externalFieldFull}>
                    <input type="checkbox" checked={conexaoPadrao}
                      onChange={(event) => setConexaoPadrao(event.target.checked)} />
                    <span>Usar como conexão padrão</span>
                  </label>
                  <small className={styles.externalFieldHint + " " + styles.externalFieldFull}>
                    A conexão padrão será pré-selecionada em Clientes e reutilizada pelos recursos que não escolherem uma conexão específica. Somente uma conexão pode ser padrão por empresa.
                  </small>
                </fieldset>

                {erroModal ? <div className={styles.externalModalError} role="alert"><AlertCircle size={19} /><div><strong>Não foi possível concluir</strong><p>{erroModal}</p></div></div> : null}
                {mensagemTeste ? <div className={conexaoTestada ? styles.connectionSuccess : styles.externalTestHint} role="status">{conexaoTestada ? <CheckCircle2 size={19} /> : <Clock3 size={19} />}<div><strong>{conexaoTestada ? "Conexão validada" : "Pronta para testar"}</strong><small>{mensagemTeste}</small></div></div> : null}

                <div className={styles.connectorFormActions}>
                  <button className={styles.ghostButton} onClick={iniciarTeste} disabled={!permiteTestar}>
                    {testando ? <Loader2 size={17} className={styles.spinning} /> : <RotateCcw size={17} />}
                    {testando ? "Testando..." : mostrarParametrosTeste ? "Executar teste" : "Testar conexão"}
                  </button>
                  <button className={styles.primaryButton} onClick={() => void salvar()} disabled={!permiteSalvar}>
                    {salvando ? <Loader2 size={17} className={styles.spinning} /> : <CheckCircle2 size={17} />}
                    {salvando ? "Salvando..." : editando ? "Salvar alterações" : "Salvar conexão"}
                  </button>
                </div>
                </>
                )}
              </div>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
