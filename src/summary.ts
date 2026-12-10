import { SpanStatusCode } from "@opentelemetry/api";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { ATTR } from "./agent.ts";

export interface ConversationSummary {
  conversation: string;
  traceId: string;
  model: string;
  turns: number;
  llmCalls: number;
  tools: Record<string, number>;
  toolErrors: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  durationMs: number;
}

/** Monta o resumo por conversa lendo só os spans, como faria um painel. */
export function summarize(spans: ReadableSpan[]): ConversationSummary[] {
  const roots = spans.filter((s) => s.name.startsWith("conversa "));
  return roots.map((root) => {
    const traceId = root.spanContext().traceId;
    const inTrace = spans.filter((s) => s.spanContext().traceId === traceId);
    const llm = inTrace.filter((s) => s.attributes[ATTR.operation] === "chat");
    const tools = inTrace.filter((s) => s.attributes[ATTR.operation] === "execute_tool");
    const sum = (list: ReadableSpan[], key: string) => list.reduce((acc, s) => acc + Number(s.attributes[key] ?? 0), 0);
    const toolCount: Record<string, number> = {};
    for (const t of tools) {
      const name = String(t.attributes[ATTR.toolName]);
      toolCount[name] = (toolCount[name] ?? 0) + 1;
    }
    const [sec, nano] = root.duration;
    return {
      conversation: String(root.attributes[ATTR.conversationId]),
      traceId,
      model: String(root.attributes[ATTR.requestModel]),
      turns: Number(root.attributes[ATTR.turns]),
      llmCalls: llm.length,
      tools: toolCount,
      toolErrors: tools.filter((t) => t.status.code === SpanStatusCode.ERROR).length,
      inputTokens: sum(llm, ATTR.inputTokens),
      outputTokens: sum(llm, ATTR.outputTokens),
      cost: sum(llm, ATTR.cost),
      durationMs: sec * 1000 + nano / 1e6,
    };
  });
}

export function table(rows: ConversationSummary[]): string {
  const fmt = (x: number, d: number) => x.toFixed(d).replace(".", ",");
  const lines = [
    "| Conversa | Modelo | Turnos | Chamadas ao modelo | Ferramentas | Erros de ferramenta | Tokens entrada | Tokens saída | Custo fictício (US$) |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    const tools = Object.entries(r.tools).map(([n, c]) => `${n} x${c}`).join(", ") || "nenhuma";
    lines.push(`| ${r.conversation} | ${r.model} | ${r.turns} | ${r.llmCalls} | ${tools} | ${r.toolErrors} | ${r.inputTokens} | ${r.outputTokens} | ${fmt(r.cost, 6)} |`);
  }
  const total = rows.reduce((a, r) => ({ i: a.i + r.inputTokens, o: a.o + r.outputTokens, c: a.c + r.cost }), { i: 0, o: 0, c: 0 });
  lines.push(`| **Total** | | | | | | ${total.i} | ${total.o} | ${fmt(total.c, 6)} |`);
  return lines.join("\n") + "\n";
}
