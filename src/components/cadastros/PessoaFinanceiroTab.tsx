"use client";

import { Building2, CreditCard, FileClock, Landmark, ShieldCheck } from "lucide-react";
import type { PessoaCadastro } from "./PessoaCadastroModal";
import styles from "@/app/(private)/cadastros/cadastros.module.css";

type Props = {
  pessoa: PessoaCadastro;
  tituloSingular: string;
};

export default function PessoaFinanceiroTab({ pessoa, tituloSingular }: Props) {
  const vinculos = pessoa.integracao_clientes_vinculos ?? [];
  const contratos = vinculos.flatMap((vinculo) => {
    const encontrados = vinculo.integracao_clientes_contratos ?? [];
    if (encontrados.length) return encontrados;
    return vinculo.contrato_referencia ? [{
      contrato_externo_id: vinculo.contrato_referencia,
      plano_nome: vinculo.plano_nome,
      status_externo: vinculo.status_externo,
    }] : [];
  });

  return (
    <div className={styles.financialView}>
      <div className={styles.financialIntro}>
        <div className={styles.financialIntroIcon}><Landmark size={22} /></div>
        <div>
          <h3>Financeiro do {tituloSingular.toLowerCase()}</h3>
          <p>Contratos vinculados e espaço para acompanhar cobranças e pagamentos.</p>
        </div>
      </div>

      {vinculos.length ? (
        <section className={styles.financialSection}>
          <div className={styles.financialSectionTitle}>
            <Building2 size={18} />
            <div>
              <h4>Contratos do sistema integrado</h4>
              <span>Informações de contratação recebidas do ERP</span>
            </div>
          </div>
          {contratos.length ? (
            <div className={styles.financialContracts}>
              {contratos.map((contrato, index) => (
                <div className={styles.financialContract} key={contrato.contrato_externo_id + "-" + index}>
                  <div className={styles.financialContractIcon}><CreditCard size={18} /></div>
                  <div className={styles.financialContractInfo}>
                    <strong>Contrato {contrato.contrato_externo_id}</strong>
                    <span>{contrato.plano_nome || "Plano não informado pelo ERP"}</span>
                  </div>
                  {contrato.status_externo ? (
                    <span className={styles.financialStatus}>{contrato.status_externo}</span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <div className={styles.financialQuiet}>
              O ERP está conectado, mas ainda não enviou identificadores de contratos para este cadastro.
            </div>
          )}
        </section>
      ) : (
        <section className={styles.financialQuiet}>
          <Building2 size={20} />
          <span>Este cadastro ainda não possui contratos de um sistema financeiro integrado.</span>
        </section>
      )}

      <section className={styles.financialSection}>
        <div className={styles.financialSectionTitle}>
          <FileClock size={18} />
          <div>
            <h4>Faturas e títulos</h4>
            <span>Vencimentos, valores, situações e histórico de pagamentos</span>
          </div>
        </div>
        <div className={styles.financialEmpty}>
          <div className={styles.financialEmptyIcon}><ShieldCheck size={24} /></div>
          <strong>Consulta de cobranças ainda não configurada</strong>
          <p>
            Os títulos financeiros não estão sendo sincronizados com o cadastro.
            Após conectar os endpoints financeiros do ERP, esta área poderá mostrar
            as faturas vinculadas, vencimentos, boletos, Pix e situação de cada pagamento.
          </p>
          <span>Não há valores ou links de pagamento verificados para exibir ou enviar.</span>
        </div>
      </section>
    </div>
  );
}
