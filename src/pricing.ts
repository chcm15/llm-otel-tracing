/**
 * Tabela de preços FICTÍCIA, em dólares por milhão de tokens.
 * Serve só para mostrar o cálculo de custo no trace. Não descreve nenhum provedor.
 */
export const FICTITIOUS_PRICES: Record<string, { input: number; output: number }> = {
  "modelo-a": { input: 2.0, output: 8.0 },
  "modelo-b": { input: 0.25, output: 1.0 },
};

export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const price = FICTITIOUS_PRICES[model];
  if (!price) return 0;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}
