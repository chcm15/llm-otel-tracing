/** Conversas sintéticas com moradores de um condomínio fictício. */
export interface Scenario {
  id: string;
  model: "modelo-a" | "modelo-b";
  turns: string[];
}

export const SCENARIOS: Scenario[] = [
  {
    id: "conv-01",
    model: "modelo-a",
    turns: ["Oi, qual o andamento do chamado 1042?", "Obrigado. Posso fazer obra com barulho no sábado?"],
  },
  {
    id: "conv-02",
    model: "modelo-b",
    turns: ["Tem um vazamento embaixo da pia da cozinha. Preciso de horário com o encanador para hidráulica, quero agendar."],
  },
  {
    id: "conv-03",
    model: "modelo-b",
    turns: ["Quero ver o chamado 9999.", "E o chamado 1043?"],
  },
  {
    id: "conv-04",
    model: "modelo-a",
    turns: ["Vou fazer mudança mês que vem, qual a regra?", "Quero agendar horário para a mudança.", "Meu cachorro pode andar no jardim?"],
  },
  {
    id: "conv-05",
    model: "modelo-b",
    turns: ["Bom dia!"],
  },
];
