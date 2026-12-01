"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  HORARIO_ATENDIMENTO_FLUXO_PADRAO,
  normalizarHorarioAtendimentoFluxo,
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

type EditFlowModalProps = {
  nome: string;
  descricao: string;
  fluxoPadrao: boolean;
  executarApenasUmaVezPorConversa: boolean;
  outroFluxoPadraoExiste: boolean;
  mostrarEscopoIntegracoes: boolean;
  escopoModo: EscopoIntegracoesModo;
  integracoesIds: string[];
  integracoes: IntegracaoWhatsappOpcao[];
  carregandoIntegracoes: boolean;
  quantidadeInatividade: string;
  unidadeInatividade: "minutos" | "horas";
  mensagemInatividade: string;
  gatilhos: GatilhoFluxo[];
  novoGatilhoValor: string;
  novoGatilhoCondicao: GatilhoFluxo["condicao"];
  novoGatilhoStory: string;
  podeGerenciarGatilhos: boolean;
  podeEditar: boolean;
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
  onAlternarGatilho: (gatilho: GatilhoFluxo) => void;
  onStoryGatilhoChange: (gatilho: GatilhoFluxo, escolha: string) => void;
  onRemoverGatilho: (gatilhoId: string) => void;
  onCancelar: () => void;
  onSalvar: (horario: HorarioAtendimentoFluxo) => void;
};

export default function EditFlowModal({
  nome,
  descricao,
  fluxoPadrao,
  executarApenasUmaVezPorConversa,
  outroFluxoPadraoExiste,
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
  podeGerenciarGatilhos,
  podeEditar,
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
  onStoryGatilhoChange,
  onRemoverGatilho,
  onCancelar,
  onSalvar,
}: EditFlowModalProps) {
  const searchParams = useSearchParams();
  const fluxoId = searchParams.get("fluxo") || "";
  const [horario, setHorario] = useState<HorarioAtendimentoFluxo>(() => ({
    ...HORARIO_ATENDIMENTO_FLUXO_PADRAO,
    dias: [...HORARIO_ATENDIMENTO_FLUXO_PADRAO.dias],
  }));
  const [carregandoHorario, setCarregandoHorario] = useState(true);
  const [erroHorario, setErroHorario] = useState("");
  const [gatilhoStoryEditando, setGatilhoStoryEditando] = useState<string|null>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function carregarHorario() {
      if (!fluxoId) {
        setErroHorario("Não foi possível identificar o fluxo para carregar o horário.");
        setCarregandoHorario(false);
        return;
      }

      setCarregandoHorario(true);
      setErroHorario("");

      try {
        const response = await fetch(`/api/automacoes/${fluxoId}`, {
          signal: controller.signal,
        });
        const json = await response.json();

        if (!response.ok || !json.ok) {
          throw new Error(json.error || "Erro ao carregar horário do fluxo.");
        }

        setHorario(
          normalizarHorarioAtendimentoFluxo(
            json.fluxo?.configuracao_json?.horario_atendimento
          )
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        setErroHorario(
          error instanceof Error
            ? error.message
            : "Erro ao carregar horário do fluxo."
        );
      } finally {
        if (!controller.signal.aborted) {
          setCarregandoHorario(false);
        }
      }
    }

    void carregarHorario();
    return () => controller.abort();
  }, [fluxoId]);

  return (
    <div className={styles.modalOverlay}>
      <div className={styles.modalCard}>
        <div className={styles.modalHeader}>
          <div>
            <p className={styles.eyebrow}>Editar fluxo</p>
            <h3 className={styles.modalTitle}>Nome e descrição</h3>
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
          {erro && <div className={styles.errorAlert}>{erro}</div>}
          {erroHorario && <div className={styles.errorAlert}>{erroHorario}</div>}

          <label className={styles.field}>
            <span className={styles.label}>Nome</span>
            <input
              className={styles.input}
              value={nome}
              onChange={(event) => onNomeChange(event.target.value)}
            />
          </label>

          <label className={styles.field}>
            <span className={styles.label}>Descrição</span>
            <textarea
              className={styles.textareadesc}
              value={descricao}
              onChange={(event) => onDescricaoChange(event.target.value)}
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

          <label className={styles.switchField}>
            <input
              type="checkbox"
              checked={fluxoPadrao}
              disabled={!fluxoPadrao && outroFluxoPadraoExiste}
              onChange={(event) =>
                onFluxoPadraoChange(event.target.checked)
              }
            />

            <div>
              <strong>Tornar padrão neste escopo</strong>
              <p>
                O fluxo padrão é iniciado automaticamente quando nenhuma
                palavra-chave de outro fluxo for encontrada nas integrações
                selecionadas.
              </p>
              <p>
                Cada integração pode ter apenas 1 fluxo padrão, mas um mesmo
                fluxo pode atender várias integrações.
              </p>

              {!fluxoPadrao && outroFluxoPadraoExiste && (
                <p className={styles.defaultFlowConflictText}>
                  Uma ou mais integrações deste escopo já possuem outro fluxo
                  padrão. Ajuste o escopo para remover o conflito.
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

          {fluxoPadrao ? (
            <div className={styles.defaultFlowNotice}>
              <div className={styles.defaultFlowIcon}>↪</div>
              <div className={styles.defaultFlowContent}>
                <div className={styles.defaultFlowTop}>
                  <strong>Fluxo padrão do escopo</strong>
                  <span className={styles.defaultFlowBadge}>Padrão</span>
                </div>
                <p>
                  Este fluxo é iniciado automaticamente quando nenhuma
                  palavra-chave de outro fluxo for encontrada nas integrações
                  deste escopo.
                </p>
                <p>Por isso, ele não usa gatilhos próprios.</p>
              </div>
            </div>
          ) : (
            <div className={styles.gatilhosBox}>
              <div>
                <p className={styles.modalSectionTitle}>Gatilhos do fluxo</p>
                <p className={styles.help}>
                  Configure palavras-chave gerais ou respostas a Stories.
                  Um Story específico tem prioridade no Instagram.
                </p>
              </div>

              {podeGerenciarGatilhos && (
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
                      <option value="contem">Contém a palavra</option>
                      <option value="exata">Igual exatamente</option>
                      <option value="inicia_com">Começa com</option>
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
              )}

              {gatilhos.length === 0 ? (
                <div className={styles.emptyMini}>
                  Nenhum gatilho cadastrado para este fluxo.
                </div>
              ) : (
                <div className={styles.gatilhosList}>
                  {gatilhos.map((gatilho) => (
                    <div key={gatilho.id} className={styles.gatilhoItem}>
                      <div>
                        <strong className={styles.gatilhoValor}>
                          {gatilho.valor || "Qualquer resposta ao Story"}
                        </strong>
                        <p className={styles.gatilhoMeta}>
                          Condição: {gatilho.condicao} ·{" "}
                          {gatilho.ativo ? "Ativo" : "Inativo"}
                          {gatilho.instagram_story_id
                            ? " · "+(gatilho.instagram_story_rotulo || "Story específico")
                            : " · WhatsApp / Direct"}
                        </p>
                        {podeGerenciarGatilhos && (
                          <button type="button" className={styles.secondaryButton}
                            onClick={()=>setGatilhoStoryEditando(
                              gatilhoStoryEditando===gatilho.id?null:gatilho.id)}>
                            {gatilhoStoryEditando===gatilho.id?"Fechar seleção":"Alterar Story"}
                          </button>
                        )}
                        {podeGerenciarGatilhos && gatilhoStoryEditando===gatilho.id && (
                          <StoryTriggerPicker
                            compacto
                            integracoes={integracoes}
                            modoEscopo={escopoModo}
                            integracoesSelecionadas={integracoesIds}
                            value={gatilho.instagram_story_id && gatilho.instagram_integracao_id
                              ? gatilho.instagram_integracao_id+"|"+gatilho.instagram_story_id
                              : ""}
                            rotuloSalvo={gatilho.instagram_story_rotulo}
                            onChange={(escolha)=>{
                              onStoryGatilhoChange(gatilho,escolha);
                              setGatilhoStoryEditando(null);
                            }}
                          />
                        )}
                      </div>

                      {podeGerenciarGatilhos && (
                        <div className={styles.gatilhoActions}>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            onClick={() => onAlternarGatilho(gatilho)}
                          >
                            {gatilho.ativo ? "Desativar" : "Ativar"}
                          </button>

                          <button
                            type="button"
                            className={styles.dangerSmallButton}
                            onClick={() => onRemoverGatilho(gatilho.id)}
                          >
                            ×
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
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

          <ServiceHoursFields
            value={horario}
            onChange={setHorario}
            disabled={carregandoHorario}
          />
        </div>

        <div className={styles.modalFooter}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={onCancelar}
          >
            Cancelar
          </button>

          {podeEditar && (
            <button
              type="button"
              className={styles.primaryButton}
              disabled={carregandoHorario || Boolean(erroHorario)}
              onClick={() => onSalvar(horario)}
            >
              Salvar alterações
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
