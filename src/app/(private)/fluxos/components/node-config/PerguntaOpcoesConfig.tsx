"use client";

import styles from "../../fluxos.module.css";

type OpcaoPergunta = {
  valor: string;
  titulo: string;
};

type PerguntaOpcoesConfigProps = {
  opcoes: OpcaoPergunta[];
  onAdicionar: () => void;
  onAtualizar: (
    index: number,
    campo: "valor" | "titulo",
    valor: string
  ) => void;
  onRemover: (index: number) => void;
  rodape: string;
  onRodapeChange: (valor: string) => void;
};

export default function PerguntaOpcoesConfig({
  opcoes,
  onAdicionar,
  onAtualizar,
  onRemover,
  rodape,
  onRodapeChange,
}: PerguntaOpcoesConfigProps) {
  return (
    <div className={styles.optionsBox}>
      <div className={styles.optionsHeader}>
        <span className={styles.label}>Opções da pergunta</span>
        <button
          type="button"
          className={styles.smallButton}
          onClick={onAdicionar}
        >
          + Opção
        </button>
      </div>

      {opcoes.length === 0 ? (
        <p className={styles.help}>Nenhuma opção cadastrada.</p>
      ) : (
        opcoes.map((opcao, index) => (
          <div key={index} className={styles.botaoRespostaRow}>
            <label className={styles.botaoRespostaCampo}>
              <span className={styles.botaoRespostaLabel}>ID da resposta</span>
              <input
                className={styles.optionValueInput}
                value={opcao.valor}
                onChange={(e) => onAtualizar(index, "valor", e.target.value)}
                placeholder="1"
              />
            </label>

            <label className={styles.botaoRespostaCampo}>
              <span className={styles.botaoRespostaLabelLinha}>
                <span>Texto do botão</span>
                <span className={styles.botaoRespostaCounter}>{opcao.titulo.length}/30</span>
              </span>
              <input
                className={styles.input}
                value={opcao.titulo}
                onChange={(e) => onAtualizar(index, "titulo", e.target.value)}
                placeholder="Comercial"
                maxLength={30}
              />
            </label>

            <button
              type="button"
              className={styles.dangerSmallButton}
              onClick={() => onRemover(index)}
            >
              ×
            </button>
          </div>
        ))
      )}

      <label className={styles.field}>
        <span className={styles.label}>Rodapé após as opções (opcional)</span>
        <textarea className={styles.textarea} value={rodape} onChange={(e)=>onRodapeChange(e.target.value)} placeholder="Ex.: Digite *#menu* a qualquer tempo para retornar ao *menu*." />
        <span className={styles.help}>Este texto será exibido abaixo das opções da pergunta.</span>
      </label>
    </div>
  );
}
