import type { ToolSpec } from "./types.ts";

/** Ferramentas de um assistente de manutenção de um condomínio fictício. */
export const TOOL_SPECS: ToolSpec[] = [
  { name: "consultar_chamado", description: "Consulta o status de um chamado pelo número.", params: { numero: "número do chamado" }, mutates: false },
  { name: "listar_horarios", description: "Lista horários livres para um serviço.", params: { servico: "nome do serviço" }, mutates: false },
  { name: "abrir_chamado", description: "Abre um chamado de manutenção.", params: { descricao: "descrição do problema" }, mutates: true },
  { name: "buscar_regra", description: "Busca uma regra no regulamento interno.", params: { tema: "tema da regra" }, mutates: false },
];

const TICKETS: Record<string, string> = {
  "1042": "em andamento, técnico agendado para quinta pela manhã",
  "1043": "concluído na segunda-feira",
};

const SLOTS: Record<string, string[]> = {
  eletrica: ["terça 9h", "quarta 14h"],
  hidraulica: ["segunda 10h", "quinta 15h", "sexta 8h"],
  mudanca: ["sábado 8h", "sábado 13h"],
};

const RULES: Record<string, string> = {
  obra: "obras com barulho só de segunda a sexta, das 9h às 17h",
  mudanca: "mudanças precisam de agendamento com 3 dias de antecedência",
  animais: "animais circulam pelas áreas comuns sempre na coleira",
};

export class ToolError extends Error {}

export class ToolRunner {
  private nextTicket = 2001;

  run(name: string, args: Record<string, string>): string {
    switch (name) {
      case "consultar_chamado": {
        const status = TICKETS[args.numero ?? ""];
        if (!status) throw new ToolError(`chamado ${args.numero} não encontrado`);
        return `Chamado ${args.numero}: ${status}.`;
      }
      case "listar_horarios": {
        const slots = SLOTS[args.servico ?? ""];
        if (!slots) throw new ToolError(`serviço ${args.servico} desconhecido`);
        return `Horários livres para ${args.servico}: ${slots.join(", ")}.`;
      }
      case "abrir_chamado":
        return `Chamado ${this.nextTicket++} aberto: ${args.descricao}.`;
      case "buscar_regra": {
        const rule = RULES[args.tema ?? ""];
        return rule ? `Regra sobre ${args.tema}: ${rule}.` : `Nenhuma regra sobre ${args.tema}.`;
      }
      default:
        throw new ToolError(`ferramenta ${name} não existe`);
    }
  }
}
