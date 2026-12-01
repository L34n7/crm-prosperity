"use client";

import styles from "../../fluxos.module.css";

type OpcaoPergunta = {
  valor: string;
  titulo: string;
};

type PerguntaOpcoesConfigProps = {
  opcoes: OpcaoPergunta[];
  instagramSelecionado?: boolean;
  onAdicionar: () => void;
  onAtualizar: (
    index: number,
    campo: "valor" | "titulo",
    valor: string
  ) => void;
  onRemover: (index: number) => void;
};

export default function PerguntaOpcoesConfig({
  opcoes,
  instagramSelecionado = false,
  onAdicionar,
  onAtualizar,
  onRemover,
}: PerguntaOpcoesConfigProps) {
  return (
    <div className={styles.optionsBox}>
      <div className={styles.optionsHeader}>
        <span className={styles.label}>Opções da pergunta</span>
        <button
          type="button"
          className={styles.smallButton}
          onClick={onAdicionar}
          disabled={instagramSelecionado && opcoes.length >= 13}
        >
          + Opção
        </button>
      </div>

      {instagramSelecionado && (
        <p className={styles.help}>Instagram: até 13 respostas rápidas, com títulos de até 20 caracteres.</p>
      )}
      {opcoes.length === 0 ? (
        <p className={styles.help}>Nenhuma opção cadastrada.</p>
      ) : (
        opcoes.map((opcao, index) => (
          <div key={index} className={styles.optionRow}>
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
              <span className={styles.botaoRespostaLabel}>Texto do botão</span>
              <input
                className={styles.input}
                value={opcao.titulo}
                onChange={(e) => onAtualizar(index, "titulo", e.target.value)}
                placeholder="Comercial"
                maxLength={instagramSelecionado ? 20 : undefined}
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
    </div>
  );
}
