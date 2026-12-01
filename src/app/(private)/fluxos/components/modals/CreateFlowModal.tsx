"use client";

import { useState } from "react";
import {
  HORARIO_ATENDIMENTO_FLUXO_PADRAO,
  type HorarioAtendimentoFluxo,
} from "@/lib/automacoes/normalizar-configuracao-fluxo";
import type {
  EscopoIntegracoesModo,
  GatilhoFluxo,
  IntegracaoWhatsappOpcao,
} from "../../types";
import InactivityFields from "../flow-settings/InactivityFields";
import IntegrationScopeFields from "../flow-settings/IntegrationScopeFields";
import StoryTriggerPicker from "../StoryTriggerPicker";
import ServiceHoursFields from "../flow-settings/ServiceHoursFields";
import styles from "../../fluxos.module.css";

type GatilhoNovoFluxo = {
  valor: string;
  condicao: GatilhoFluxo["condicao"];
  ativo?: boolean;
  instagram_story_id?: string | null;
  instagram_integracao_id?: string | null;
};

type CreateFlowModalProps = {
  nome: string;
  descricao: string;
  fluxoPadrao: boolean;
  executarApenasUmaVezPorConversa: boolean;
  jaExisteFluxoPadrao: boolean;
  mostrarEscopoIntegracoes: boolean;
  escopoModo: EscopoIntegracoesModo;
  integracoesIds: string[];
  integracoes: IntegracaoWhatsappOpcao[];
  carregandoIntegracoes: boolean;
  quantidadeInatividade: string;
  unidadeInatividade: "minutos" | "horas";
  mensagemInatividade: string;
  gatilhos: GatilhoNovoFluxo[];
  novoGatilhoValor: string;
  novoGatilhoCondicao: GatilhoFluxo["condicao"];
  novoGatilhoStory: string;
  erro: string;
  rotuloIntegracao: (integracao: IntegracaoWhatsappOpcao) => string;
  onNomeChange: (value: string) => void;
  onDescricaoChange: (value: string) => void;
  onFluxoPadraoChange: (value: boolean) => void;
  onExecutarApenasUmaVezPorConversaChange: (value: boolean) => void;
  onEscopoModoChange: (value: EscopoIntegracoesModo) => void;
  onAlternarIntegracao: (integracaoId: string) => void;
  onQuantidadeInatividadeChange: (value: string) => void;
  onQuantidadeInatividadeBlur: () => void;
  onUnidadeInatividadeChange: (value: "minutos" | "horas") => void;
  onMensagemInatividadeChange: (value: string) => void;
  onNovoGatilhoValorChange: (value: string) => void;
  onNovoGatilhoCondicaoChange: (value: GatilhoFluxo["condicao"]) => void;
  onNovoGatilhoStoryChange: (value: string) => void;
  onAdicionarGatilho: () => void;
  onAlternarGatilho: (index: number) => void;
  onRemoverGatilho: (index: number) => void;
  onCancelar: () => void;
  onCriar: (horario: HorarioAtendimentoFluxo) => void;
};

export default function CreateFlowModal({
  nome,
  descricao,
  fluxoPadrao,
  executarApenasUmaVezPorConversa,
  jaExisteFluxoPadrao,
  mostrarEscopoIntegracoes,
  escopoModo,
  integracoesIds,
  integracoes,
  carregandoIntegracoes,
  quantidadeInatividade,
  unidadeInatividade,
  mensagemInatividade,
  gatilhos,
  novoGatilhoValor,
  novoGatilhoCondicao,
  novoGatilhoStory,
  erro,
  rotuloIntegracao,
  onNomeChange,
  onDescricaoChange,
  onFluxoPadraoChange,
  onExecutarApenasUmaVezPorConversaChange,
  onEscopoModoChange,
  onAlternarIntegracao,
  onQuantidadeInatividadeChange,
  onQuantidadeInatividadeBlur,
  onUnidadeInatividadeChange,
  onMensagemInatividadeChange,
  onNovoGatilhoValorChange,
  onNovoGatilhoCondicaoChange,
  onNovoGatilhoStoryChange,
  onAdicionarGatilho,
  onAlternarGatilho,
  onRemoverGatilho,
  onCancelar,
  onCriar,
}: CreateFlowModalProps) {
  const [horario, setHorario] = useState<HorarioAtendimentoFluxo>(() => ({
    ...HORARIO_ATENDIMENTO_FLUXO_PADRAO,
    dias: [...HORARIO_ATENDIMENTO_FLUXO_PADRAO.dias],
  }));

  return (
    <div className={styles.modalOverlay}>
      <div className={styles.modalCard}>
        <div className={styles.modalHeader}>
          <div>
            <p className={styles.eyebrow}>Novo fluxo</p>
            <h3 className={styles.modalTitle}>Criar automação</h3>
          </div>
          <button
            type="button"
            className={styles.closePanelButton}
            onClick={onCancelar}
          >
            ×
          </button>
        </div>

        <div className={styles.modalBody}>
          <label className={styles.field}>
            <span className={styles.label}>Nome do fluxo</span>
            <input
              className={styles.input}
              value={nome}
              onChange={(event) => onNomeChange(event.target.value)}
              placeholder="Ex: Atendimento inicial"
            />
          </label>

          <label className={styles.field}>
            <span className={styles.label}>Descrição</span>
            <textarea
              className={styles.textarea}
              value={descricao}
              onChange={(event) => onDescricaoChange(event.target.value)}
              placeholder="Descrição opcional"
            />
          </label>

          {mostrarEscopoIntegracoes && (
            <IntegrationScopeFields
              modo={escopoModo}
              idsSelecionados={integracoesIds}
              integracoes={integracoes}
              carregando={carregandoIntegracoes}
              rotuloIntegracao={rotuloIntegracao}
              onModoChange={onEscopoModoChange}
              onAlternarIntegracao={onAlternarIntegracao}
            />
          )}

          <InactivityFields
            quantidade={quantidadeInatividade}
            unidade={unidadeInatividade}
            mensagem={mensagemInatividade}
            onQuantidadeChange={onQuantidadeInatividadeChange}
            onQuantidadeBlur={onQuantidadeInatividadeBlur}
            onUnidadeChange={onUnidadeInatividadeChange}
            onMensagemChange={onMensagemInatividadeChange}
          />

          <label className={styles.switchField}>
            <input
              type="checkbox"
              checked={fluxoPadrao}
              disabled={!fluxoPadrao && jaExisteFluxoPadrao}
              onChange={(event) =>
                onFluxoPadraoChange(event.target.checked)
              }
            />
            <div>
              <strong>Fluxo padrão deste escopo</strong>
              <p>
                Inicia automaticamente quando nenhuma palavra-chave de outro
                fluxo for encontrada nas integrações selecionadas.
              </p>
              <p>
                Cada integração pode ter apenas 1 fluxo padrão, mas o mesmo
                fluxo pode ser padrão para várias integrações.
              </p>

              {!fluxoPadrao && jaExisteFluxoPadrao && (
                <p className={styles.defaultFlowConflictText}>
                  Uma ou mais integrações deste escopo já possuem fluxo padrão.
                  Selecione apenas integrações sem padrão para criar outro.
                </p>
              )}
            </div>
          </label>

          <label className={styles.switchField}>
            <input
              type="checkbox"
              checked={executarApenasUmaVezPorConversa}
              onChange={(event) =>
                onExecutarApenasUmaVezPorConversaChange(event.target.checked)
              }
            />
            <div>
              <strong>Executar este fluxo apenas uma vez por conversa</strong>
              <p>
                Quando ativado, este fluxo não inicia novamente se já tiver
                sido executado nesta mesma conversa. Em uma nova conversa, ele
                poderá iniciar normalmente.
              </p>
            </div>
          </label>

          {!fluxoPadrao && (
            <div className={styles.gatilhosBox}>
              <div>
                <p className={styles.modalSectionTitle}>Gatilhos do fluxo</p>
                <p className={styles.help}>
                  Palavras-chave do WhatsApp/Direct ou respostas a Stories
                  específicos do Instagram. O Story tem prioridade.
                </p>
              </div>

              <div className={styles.gatilhoCreateRow}>
                <input
                  className={styles.input}
                  value={novoGatilhoValor}
                  onChange={(event) =>
                    onNovoGatilhoValorChange(event.target.value)
                  }
                  placeholder={novoGatilhoStory ? "Opcional: ex. Quero" : "Ex: suporte, login, senha"}
                />

                <StoryTriggerPicker
                  integracoes={integracoes}
                  modoEscopo={escopoModo}
                  integracoesSelecionadas={integracoesIds}
                  value={novoGatilhoStory}
                  onChange={onNovoGatilhoStoryChange}
                />

                <div className={styles.gatilhoBottomRow}>
                  <select
                    className={styles.input}
                    value={novoGatilhoCondicao}
                    onChange={(event) =>
                      onNovoGatilhoCondicaoChange(
                        event.target.value as GatilhoFluxo["condicao"]
                      )
                    }
                  >
                    <option value="contem">Contém</option>
                    <option value="exata">Exata</option>
                    <option value="inicia_com">Inicia com</option>
                    <option value="regex">Regex</option>
                  </select>

                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={onAdicionarGatilho}
                  >
                    Adicionar
                  </button>
                </div>
              </div>

              {gatilhos.length === 0 ? (
                <div className={styles.emptyMini}>
                  Nenhum gatilho adicionado para este novo fluxo.
                </div>
              ) : (
                <div className={styles.gatilhosList}>
                  {gatilhos.map((gatilho, index) => (
                    <div
                      key={`${gatilho.valor}-${gatilho.condicao}-${index}`}
                      className={styles.gatilhoItem}
                    >
                      <div>
                        <strong className={styles.gatilhoValor}>
                          {gatilho.valor || "Qualquer resposta ao Story"}
                        </strong>
                        <p className={styles.gatilhoMeta}>
                          Condição:{" "}
                          {gatilho.condicao === "contem"
                            ? "Contém a palavra"
                            : gatilho.condicao === "exata"
                            ? "Igual exatamente"
                            : gatilho.condicao === "inicia_com"
                            ? "Começa com"
                            : gatilho.condicao}{" "}
                          · {gatilho.instagram_story_id
                            ? gatilho.instagram_story_id === "*" ? "Qualquer Story" : "Story específico"
                            : "WhatsApp e Direct"}
                          · {gatilho.ativo === false ? "Inativo" : "Ativo"}
                        </p>
                      </div>

                      <div className={styles.gatilhoActions}>
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() => onAlternarGatilho(index)}
                        >
                          {gatilho.ativo === false ? "Ativar" : "Desativar"}
                        </button>
                        <button
                          type="button"
                          className={styles.dangerSmallButton}
                          onClick={() => onRemoverGatilho(index)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <ServiceHoursFields value={horario} onChange={setHorario} />
        </div>

        {erro && (
          <div className={styles.errorAlertBox}>
            <div className={styles.errorAlert}>{erro}</div>
          </div>
        )}

        <div className={styles.modalFooter}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={onCancelar}
          >
            Cancelar
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => onCriar(horario)}
          >
            Criar fluxo
          </button>
        </div>
      </div>
    </div>
  );
}
