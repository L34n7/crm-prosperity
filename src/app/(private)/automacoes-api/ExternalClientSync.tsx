"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock3, Database, FileSearch, Loader2, Plus, RefreshCw, Settings2 } from "lucide-react";
import styles from "./automacoes-api.module.css";
import ui from "./ExternalClientSync.module.css";

type Conexao = {
  id: string; nome: string; tipo: string;
  clientes_listagem_validada_em?: string | null;
  clientes_mapeamento_json?: {
    campos?: string[]; campos_contato?: string[];
    total_informado?: number | null; amostra?: number;
    paginacao_confirmada?: boolean; formato?: string;
  } | null;
};
type Rotina = {
  id: string; integracao_id: string; nome: string; frequencia: "diaria" | "semanal";
  horario_local: string; dia_semana: number | null; ativo: boolean;
  ultima_execucao_em: string | null;
};
type Execucao = {
  id: string; integracao_id: string; status: string; origem: string;
  total_previsto?: number | null; total_recebidos: number; total_criados: number;
  total_atualizados: number; total_ignorados: number; erro?: string | null;
};
type Diagnostico = {
  validado: boolean; mensagem: string; amostra: number;
  clientes_mapeados: number; total_informado?: number | null;
  paginacao_confirmada: boolean; campos: string[]; campos_contato: string[];
};

export default function ExternalClientSync({ podeGerenciar, onFeedback, onError }: {
  podeGerenciar: boolean;
  onFeedback: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [conexoes, setConexoes] = useState<Conexao[]>([]);
  const [rotinas, setRotinas] = useState<Rotina[]>([]);
  const [execucoes, setExecucoes] = useState<Execucao[]>([]);
  const [selecionada, setSelecionada] = useState("");
  const [diagnostico, setDiagnostico] = useState<Diagnostico | null>(null);
  const [editando, setEditando] = useState("");
  const [nome, setNome] = useState("Atualização de clientes");
  const [horario, setHorario] = useState("07:00");
  const [frequencia, setFrequencia] = useState<"diaria" | "semanal">("diaria");
  const [diaSemana, setDiaSemana] = useState(1);
  const [ativo, setAtivo] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [processando, setProcessando] = useState(false);
  const [erroLocal, setErroLocal] = useState("");

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const response = await fetch("/api/integracoes/clientes", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Falha ao carregar sincronizações.");
      const items = (data.conexoes || []) as Conexao[];
      setConexoes(items);
      setRotinas(data.rotinas || []);
      setExecucoes(data.execucoes || []);
      setSelecionada((atual) => items.some((x) => x.id === atual) ? atual : (items[0]?.id || ""));
    } catch (error) {
      onError(error instanceof Error ? error.message : "Não foi possível consultar as integrações.");
    } finally { setCarregando(false); }
  }, [onError]);
  useEffect(() => { void carregar(); }, [carregar]);

  async function chamar(body: Record<string, unknown>) {
    setProcessando(true);
    setErroLocal("");
    try {
      const response = await fetch("/api/integracoes/clientes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, integracao_id: selecionada }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Operação indisponível.");
      await carregar();
      return data;
    } catch (error) {
      setErroLocal(error instanceof Error ? error.message : "Falha na operação.");
      return null;
    } finally { setProcessando(false); }
  }

  async function validarListagem() {
    const data = await chamar({ acao: "diagnostico" });
    if (!data) return;
    setDiagnostico(data as Diagnostico);
    if (data.validado) onFeedback("Listagem de clientes validada. Sincronização em lotes disponível.");
  }
  async function iniciar() {
    const data = await chamar({ acao: "iniciar_sincronizacao" });
    if (data) onFeedback("Sincronização da base iniciada na fila. O progresso aparecerá nesta seção.");
  }
  async function salvarRotina() {
    const data = await chamar({
      acao: "salvar_rotina", id: editando || null,
      nome, horario_local: horario, frequencia,
      ...(frequencia === "semanal" ? { dia_semana: diaSemana } : {}),
      ativo,
    });
    if (data) {
      onFeedback(editando ? "Rotina atualizada." : "Rotina criada.");
      novaRotina();
    }
  }
  function novaRotina() {
    setEditando(""); setNome("Atualização de clientes");
    setHorario("07:00"); setFrequencia("diaria"); setDiaSemana(1); setAtivo(false);
  }
  function editarRotina(rotina: Rotina) {
    setEditando(rotina.id); setNome(rotina.nome);
    setHorario(rotina.horario_local.slice(0, 5));
    setFrequencia(rotina.frequencia); setDiaSemana(rotina.dia_semana ?? 1); setAtivo(rotina.ativo);
  }
  const conexao = conexoes.find((x) => x.id === selecionada);
  const mapeamento = diagnostico || conexao?.clientes_mapeamento_json;
  const validado = Boolean(conexao?.clientes_listagem_validada_em && mapeamento?.paginacao_confirmada);
  const minhasRotinas = rotinas.filter((x) => x.integracao_id === selecionada);
  const minhasExecucoes = execucoes.filter((x) => x.integracao_id === selecionada).slice(0, 5);

  if (!conexoes.length && !carregando) return null;

  return (
    <section className={ui.container}>
      <div className={ui.heading}>
        <span className={ui.headingIcon}><Database size={21} /></span>
        <div>
          <h3>Sincronização de clientes do ERP</h3>
          <p>Consulte o catálogo de clientes, mantenha os cadastros atualizados e configure execuções periódicas.</p>
        </div>
      </div>
      {carregando && !conexao ? <div className={ui.notice}><Loader2 size={16} className={styles.spinning} /> Carregando integrações...</div> : null}
      {conexao ? <>
        <div className={ui.selector}>
          <label>Integração conectada
            <select value={selecionada} onChange={(e) => { setSelecionada(e.target.value); setDiagnostico(null); novaRotina(); }}>
              {conexoes.map((x) => <option key={x.id} value={x.id}>{x.nome} · SGP</option>)}
            </select>
          </label>
          <button type="button" onClick={() => void validarListagem()} disabled={!podeGerenciar || processando}>
            {processando ? <Loader2 size={16} className={styles.spinning} /> : <FileSearch size={16} />}
            Validar listagem
          </button>
        </div>
        <div className={ui.result}>
          <span className={validado ? ui.verified : ui.unverified}>
            {validado ? <CheckCircle2 size={16} /> : <Clock3 size={16} />}
            {validado ? "Listagem paginada validada" : "Aguardando validação de listagem"}
          </span>
          {mapeamento ? <>
            <span>Registros na amostra: <strong>{mapeamento.amostra ?? "—"}</strong></span>
            <span>Total informado pela API: <strong>{mapeamento.total_informado ?? "não informado"}</strong></span>
            <div className={ui.fields}>
              <strong>Campos encontrados na resposta</strong>
              <p>{(mapeamento.campos || []).length ? (mapeamento.campos || []).join(" · ") : "Nenhum campo identificado."}</p>
              {(mapeamento.campos_contato || []).length ? <small>Contatos: {(mapeamento.campos_contato || []).join(" · ")}</small> : null}
            </div>
          </> : <p>Execute a validação antes de importar clientes. O teste não grava dados pessoais nem dispara mensagens.</p>}
          {diagnostico?.mensagem ? <p>{diagnostico.mensagem}</p> : null}
        </div>

        <div className={ui.sectionHeading}>
          <div><h4>Importação da base</h4><p>Processada em páginas, com identificação por código do ERP e CPF/CNPJ.</p></div>
          <button type="button" onClick={() => void iniciar()} disabled={!podeGerenciar || processando || !validado}>
            <RefreshCw size={16} /> Sincronizar agora
          </button>
        </div>
        {minhasExecucoes.length ? <div className={ui.executionList}>
          {minhasExecucoes.map((x) => <div key={x.id}>
            <strong>{x.origem === "rotina" ? "Rotina automática" : "Atualização manual"}</strong>
            <span>{x.status === "concluida" ? "Concluída" : x.status === "erro" ? "Falha" : "Em processamento"}</span>
            <small>Recebidos: {x.total_recebidos} · Criados: {x.total_criados} · Atualizados: {x.total_atualizados} · Ignorados: {x.total_ignorados}</small>
            {x.erro ? <small className={ui.errorText}>{x.erro}</small> : null}
          </div>)}
        </div> : null}

        <div className={ui.sectionHeading}>
          <div><h4>Rotinas de atualização</h4><p>Crie quantas rotinas precisar, em horários diferentes. O padrão é diário, às 7h.</p></div>
          <button type="button" onClick={novaRotina} disabled={processando}><Plus size={16} /> Nova rotina</button>
        </div>
        <div className={ui.form}>
          <label>Nome da rotina<input value={nome} onChange={(e) => setNome(e.target.value)} /></label>
          <label>Frequência
            <select value={frequencia} onChange={(e) => setFrequencia(e.target.value as "diaria" | "semanal")}>
              <option value="diaria">Todos os dias</option>
              <option value="semanal">Semanal</option>
            </select>
          </label>
          <label>Horário local<input type="time" value={horario} onChange={(e) => setHorario(e.target.value)} /></label>
          {frequencia === "semanal" ? <label>Dia da semana
            <select value={diaSemana} onChange={(e) => setDiaSemana(Number(e.target.value))}>
              {["Domingo","Segunda","Terça","Quarta","Quinta","Sexta","Sábado"].map((day, idx) =>
                <option key={day} value={idx}>{day}</option>)}
            </select>
          </label> : null}
          <label className={ui.checkbox}><input type="checkbox" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} />
            Ativar execução automática
          </label>
          <button type="button" className={styles.primaryButton} onClick={() => void salvarRotina()}
            disabled={!podeGerenciar || processando || (ativo && !validado)}>
            <Settings2 size={16} /> {editando ? "Salvar alterações" : "Cadastrar rotina"}
          </button>
        </div>
        {minhasRotinas.length ? <div className={ui.routines}>
          {minhasRotinas.map((x) => <button type="button" key={x.id} onClick={() => editarRotina(x)}>
            <Clock3 size={16} /> <strong>{x.nome}</strong>
            <span>{x.frequencia === "diaria" ? "Diária" : "Semanal"} · {x.horario_local.slice(0,5)} · {x.ativo ? "Ativa" : "Pausada"}</span>
            <Settings2 size={15} />
          </button>)}
        </div> : null}
        {erroLocal ? <div className={ui.errorText} role="alert">{erroLocal}</div> : null}
        {processando ? <div className={ui.notice}><Loader2 size={16} className={styles.spinning} /> Processando...</div> : null}
      </> : null}
    </section>
  );
}
