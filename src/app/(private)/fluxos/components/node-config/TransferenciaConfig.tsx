"use client";

import type {
  AgenteIaOpcao,
  AtendenteOpcao,
  EscopoFilaNode,
  EstrategiaTransferenciaNode,
  SetorOpcao,
  TipoDestinoTransferenciaNode,
} from "../../types";
import styles from "../../fluxos.module.css";

type TransferenciaConfigProps = {
  tipoDestino: TipoDestinoTransferenciaNode;
  agenteIaDestino: string;
  agentesIa: AgenteIaOpcao[];
  carregandoAgentesIa: boolean;
  escopoFila: EscopoFilaNode;
  setorDestino: string;
  incluirAdministradores: boolean;
  estrategia: EstrategiaTransferenciaNode;
  atendenteDestino: string;
  carregandoSetores: boolean;
  possuiAdministradorAtivo: boolean;
  distribuicaoAutomaticaPermitida: boolean;
  setores: SetorOpcao[];
  atendentesElegiveis: AtendenteOpcao[];
  onTipoDestinoChange: (valor: TipoDestinoTransferenciaNode) => void;
  onAgenteIaDestinoChange: (valor: string) => void;
  onEscopoFilaChange: (valor: EscopoFilaNode) => void;
  onSetorDestinoChange: (valor: string) => void;
  onIncluirAdministradoresChange: (valor: boolean) => void;
  onEstrategiaChange: (valor: EstrategiaTransferenciaNode) => void;
  onAtendenteDestinoChange: (valor: string) => void;
};

export default function TransferenciaConfig({
  tipoDestino,
  agenteIaDestino,
  agentesIa,
  carregandoAgentesIa,
  escopoFila,
  setorDestino,
  incluirAdministradores,
  estrategia,
  atendenteDestino,
  carregandoSetores,
  possuiAdministradorAtivo,
  distribuicaoAutomaticaPermitida,
  setores,
  atendentesElegiveis,
  onTipoDestinoChange,
  onAgenteIaDestinoChange,
  onEscopoFilaChange,
  onSetorDestinoChange,
  onIncluirAdministradoresChange,
  onEstrategiaChange,
  onAtendenteDestinoChange,
}: TransferenciaConfigProps) {
  const possuiSetores = setores.length > 0;

  return (
    <div className={styles.optionsBox}>
      <label className={styles.field}>
        <span className={styles.label}>Tipo de destino</span>
        <select
          className={styles.input}
          value={tipoDestino}
          onChange={(event) =>
            onTipoDestinoChange(
              event.target.value === "agente_ia" ? "agente_ia" : "humano",
            )
          }
        >
          <option value="humano">Atendente humano / fila</option>
          <option value="agente_ia">Agente de IA</option>
        </select>
      </label>

      {tipoDestino === "agente_ia" ? (
        <>
          <label className={styles.field}>
            <span className={styles.label}>Agente de IA responsável</span>
            <select
              className={styles.input}
              value={agenteIaDestino}
              onChange={(event) => onAgenteIaDestinoChange(event.target.value)}
              disabled={carregandoAgentesIa}
            >
              <option value="">
                {carregandoAgentesIa ? "Carregando agentes..." : "Selecione um agente"}
              </option>
              {agentesIa.map((agente) => (
                <option key={agente.id} value={agente.id}>
                  {agente.nome}
                </option>
              ))}
            </select>
          </label>
          <p className={styles.help}>
            Ao chegar neste bloco, o fluxo é finalizado e o agente selecionado passa
            a ser o responsável pelo atendimento. A conversa só volta a uma automação
            após ser encerrada e receber uma nova entrada. O encerramento por
            inatividade é configurado no próprio Agente de IA.
          </p>
        </>
      ) : carregandoSetores ? (
        <p className={styles.help}>Carregando configuração da fila...</p>
      ) : !possuiSetores ? (
        <p className={styles.help}>
          Nenhum setor cadastrado. Este bloco usará a Fila geral.
        </p>
      ) : (
        <>
          <label className={styles.field}>
            <span className={styles.label}>Escopo da fila</span>
            <select
              className={styles.input}
              value={escopoFila}
              onChange={(e) =>
                onEscopoFilaChange(e.target.value === "geral" ? "geral" : "setor")
              }
            >
              <option value="geral">Fila geral — todos os setores</option>
              <option value="setor">Fila de um setor específico</option>
            </select>
            <span className={styles.help}>
              Na fila geral, qualquer equipe com acesso aos atendimentos pode assumir a conversa.
            </span>
          </label>

          <label className={styles.field}>
            <span className={styles.label}>Setor destino</span>
            <select
              className={styles.input}
              value={setorDestino}
              onChange={(e) => onSetorDestinoChange(e.target.value)}
              disabled={escopoFila === "geral" || carregandoSetores}
            >
              <option value="">
                {carregandoSetores ? "Carregando setores..." : "Selecione um setor"}
              </option>
              {setores.map((setor) => (
                <option key={setor.id} value={setor.id}>
                  {setor.nome}
                </option>
              ))}
            </select>
          </label>

          <label className={styles.switchField}>
            <input
              type="checkbox"
              checked={incluirAdministradores}
              disabled={!setorDestino || !possuiAdministradorAtivo}
              onChange={(e) => onIncluirAdministradoresChange(e.target.checked)}
            />
            <div>
              <strong>Incluir administradores na distribuição</strong>
              <p>
                Quando marcado, administradores participam do rodízio e da distribuição por menor carga mesmo sem vínculo com o setor.
              </p>
            </div>
          </label>

          <label className={styles.field}>
            <span className={styles.label}>Distribuição do atendimento</span>
            <select
              className={styles.input}
              value={estrategia}
              onChange={(e) =>
                onEstrategiaChange(e.target.value as EstrategiaTransferenciaNode)
              }
              disabled={escopoFila === "geral" || !setorDestino}
            >
              <option value="fila_setor">Somente fila do setor</option>
              <option value="atendente_especifico">Atendente específico</option>
              {distribuicaoAutomaticaPermitida && (
                <>
                  <option value="rodizio_aleatorio">Rodízio aleatório</option>
                  <option value="menos_conversas">Atendente com menos conversas</option>
                </>
              )}
            </select>
            {setorDestino && !distribuicaoAutomaticaPermitida && (
              <span className={styles.help}>
                O setor não possui usuário comum ativo para distribuição automática. Marque “Incluir administradores” para liberar rodízio e menor carga quando houver administrador ativo.
              </span>
            )}
          </label>

          {estrategia === "atendente_especifico" && (
            <label className={styles.field}>
              <span className={styles.label}>Atendente destino</span>
              <select
                className={styles.input}
                value={atendenteDestino}
                onChange={(e) => onAtendenteDestinoChange(e.target.value)}
                disabled={!setorDestino || carregandoSetores}
              >
                <option value="">Selecione um atendente</option>
                {atendentesElegiveis.map((atendente) => (
                  <option key={atendente.id} value={atendente.id}>
                    {atendente.nome}
                    {atendente.is_administrador ? " — Administrador" : ""}
                    {atendente.email ? ` — ${atendente.email}` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}

          <p className={styles.help}>
            No rodízio aleatório o sistema escolhe entre os usuários elegíveis. Em menos conversas, considera os atendimentos ainda abertos atribuídos a cada usuário. Administradores só entram na distribuição automática quando a opção acima estiver marcada.
          </p>
        </>
      )}
    </div>
  );
}
