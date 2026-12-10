export type EncerramentoInatividadeAgenteConfig = {
  ativo: boolean;
  minutos: number;
};

export const ENCERRAMENTO_INATIVIDADE_AGENTE_PADRAO: EncerramentoInatividadeAgenteConfig = {
  ativo: false,
  minutos: 30,
};

export const MIN_ENCERRAMENTO_INATIVIDADE_MINUTOS = 5;
export const MAX_ENCERRAMENTO_INATIVIDADE_MINUTOS = 24 * 60;

export function normalizarEncerramentoInatividadeAgente(
  valor: unknown,
): EncerramentoInatividadeAgenteConfig {
  const entrada =
    valor && typeof valor === "object" && !Array.isArray(valor)
      ? (valor as Record<string, unknown>)
      : {};
  const minutosBrutos = Number(entrada.minutos);
  const minutos = Number.isFinite(minutosBrutos)
    ? Math.min(
        MAX_ENCERRAMENTO_INATIVIDADE_MINUTOS,
        Math.max(MIN_ENCERRAMENTO_INATIVIDADE_MINUTOS, Math.floor(minutosBrutos)),
      )
    : ENCERRAMENTO_INATIVIDADE_AGENTE_PADRAO.minutos;
  return {
    ativo: entrada.ativo === true,
    minutos,
  };
}
