"use client";

import type { EscopoIntegracoesModo, IntegracaoCanalOpcao } from "../../types";
import styles from "../../fluxos.module.css";

type IntegrationScopeFieldsProps = {
  modo: EscopoIntegracoesModo;
  idsSelecionados: string[];
  integracoes: IntegracaoCanalOpcao[];
  carregando: boolean;
  rotuloIntegracao: (integracao: IntegracaoCanalOpcao) => string;
  onModoChange: (modo: EscopoIntegracoesModo) => void;
  onAlternarIntegracao: (integracaoId: string) => void;
};

export default function IntegrationScopeFields({
  modo, idsSelecionados, integracoes, carregando, rotuloIntegracao,
  onModoChange, onAlternarIntegracao,
}: IntegrationScopeFieldsProps) {
  return (
    <div className={styles.sectionBlock}>
      <div>
        <p className={styles.modalSectionTitle}>
          Integrações <span className={styles.integrationSubtitle}>WhatsApp e Instagram</span>
        </p>
        <p className={styles.helperText}>
          Selecione uma ou mais contas para executar o mesmo fluxo em ambos os canais.
          Fluxos antigos continuam somente no WhatsApp até você selecionar Instagram.
        </p>
      </div>
      <label className={styles.field}>
        <span className={styles.label}>Escopo do fluxo</span>
        <select
          className={styles.input}
          value={modo}
          onChange={(event) => onModoChange(
            event.target.value === "selecionadas" ? "selecionadas" : "todas"
          )}
        >
          <option value="todas">Todas as integrações WhatsApp (padrão atual)</option>
          <option value="selecionadas">Selecionar contas WhatsApp e/ou Instagram</option>
        </select>
      </label>
      {modo === "selecionadas" && (
        <div className={styles.integrationCheckboxList}>
          {(["whatsapp","instagram"] as const).map((canal) => {
            const destaCategoria = integracoes.filter(
              (integracao) => (integracao.canal || "whatsapp") === canal
            );
            if (!destaCategoria.length) return null;
            return (
              <div key={canal} className={styles.integrationGroup}>
                <p className={styles.integrationGroupTitle}>
                  {canal === "whatsapp" ? "WhatsApp" : "Instagram"}
                </p>
                {destaCategoria.map((integracao) => (
                  <label key={integracao.id} className={styles.integrationCheckboxItem}>
                    <input type="checkbox"
                      checked={idsSelecionados.includes(integracao.id)}
                      onChange={() => onAlternarIntegracao(integracao.id)}/>
                    <span>{rotuloIntegracao(integracao)}</span>
                    <small className={styles.integrationChannelTag}>{canal === "whatsapp" ? "WA" : "IG"}</small>
                  </label>
                ))}
              </div>
            );
          })}
          {!integracoes.length && (
            <p className={styles.helperText}>
              {carregando ? "Carregando integrações..." : "Nenhuma integração disponível."}
            </p>
          )}
          <p className={styles.helperText}>
            Cada integração marcada poderá iniciar este fluxo com seus próprios gatilhos.
          </p>
        </div>
      )}
    </div>
  );
}
