import { context, SpanKind, SpanStatusCode, trace, type Span, type Tracer } from "@opentelemetry/api";
import { costUsd } from "./pricing.ts";
import { ToolError, ToolRunner, TOOL_SPECS } from "./tools.ts";
import type { ChatModel, Message } from "./types.ts";

export const SYSTEM_PROMPT = "Você é o assistente de manutenção de um condomínio fictício. Use as ferramentas quando precisar de dados.";

export interface AgentOptions {
  /** Teto de chamadas ao modelo por turno. */
  maxSteps?: number;
  /** Grava o texto das mensagens nos spans. Desligado por padrão. */
  captureContent?: boolean;
}

interface Totals {
  inputTokens: number;
  outputTokens: number;
  cost: number;
  llmCalls: number;
  toolCalls: number;
  toolErrors: number;
}

/** Atributos no padrão das convenções semânticas de GenAI do OpenTelemetry. */
export const ATTR = {
  operation: "gen_ai.operation.name",
  provider: "gen_ai.provider.name",
  requestModel: "gen_ai.request.model",
  inputTokens: "gen_ai.usage.input_tokens",
  outputTokens: "gen_ai.usage.output_tokens",
  finishReasons: "gen_ai.response.finish_reasons",
  conversationId: "gen_ai.conversation.id",
  toolName: "gen_ai.tool.name",
  toolCallId: "gen_ai.tool.call.id",
  // Atributos próprios da aplicação.
  cost: "app.cost.fictitious_usd",
  toolMutates: "app.tool.mutates",
  llmCalls: "app.llm.calls",
  toolCalls: "app.tool.calls",
  toolErrors: "app.tool.errors",
  turns: "app.conversation.turns",
  content: "app.content",
} as const;

export class Agent {
  private readonly tools = new ToolRunner();
  private readonly maxSteps: number;
  private readonly captureContent: boolean;

  constructor(
    private readonly model: ChatModel,
    private readonly tracer: Tracer,
    options: AgentOptions = {},
  ) {
    this.maxSteps = options.maxSteps ?? 6;
    this.captureContent = options.captureContent ?? false;
  }

  /** Roda uma conversa inteira num span raiz, com um span por turno, chamada ao modelo e ferramenta. */
  async converse(conversationId: string, userTurns: string[]): Promise<string[]> {
    return this.tracer.startActiveSpan(`conversa ${conversationId}`, { kind: SpanKind.SERVER }, async (root) => {
      const totals: Totals = { inputTokens: 0, outputTokens: 0, cost: 0, llmCalls: 0, toolCalls: 0, toolErrors: 0 };
      const messages: Message[] = [{ role: "system", content: SYSTEM_PROMPT }];
      const answers: string[] = [];
      root.setAttributes({ [ATTR.conversationId]: conversationId, [ATTR.requestModel]: this.model.model, [ATTR.turns]: userTurns.length });
      try {
        for (const [i, text] of userTurns.entries()) {
          messages.push({ role: "user", content: text });
          answers.push(await this.turn(conversationId, i + 1, messages, totals));
        }
        return answers;
      } catch (err) {
        root.recordException(err as Error);
        root.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
        throw err;
      } finally {
        root.setAttributes({
          [ATTR.inputTokens]: totals.inputTokens,
          [ATTR.outputTokens]: totals.outputTokens,
          [ATTR.cost]: round(totals.cost),
          [ATTR.llmCalls]: totals.llmCalls,
          [ATTR.toolCalls]: totals.toolCalls,
          [ATTR.toolErrors]: totals.toolErrors,
        });
        root.end();
      }
    });
  }

  private async turn(conversationId: string, n: number, messages: Message[], totals: Totals): Promise<string> {
    return this.tracer.startActiveSpan(`turno ${n}`, async (span) => {
      span.setAttribute(ATTR.conversationId, conversationId);
      try {
        for (let step = 1; step <= this.maxSteps; step++) {
          const result = await this.callModel(messages, totals);
          messages.push({ role: "assistant", content: result.content, toolCalls: result.toolCalls });
          if (!result.toolCalls.length) return result.content;
          for (const call of result.toolCalls) {
            const output = await this.callTool(call.id, call.name, call.args, totals);
            messages.push({ role: "tool", content: output, toolCallId: call.id, name: call.name });
          }
        }
        span.setStatus({ code: SpanStatusCode.ERROR, message: "teto de passos atingido" });
        return "Não consegui concluir dentro do limite de passos.";
      } finally {
        span.end();
      }
    });
  }

  private async callModel(messages: Message[], totals: Totals) {
    return this.tracer.startActiveSpan(`chat ${this.model.model}`, { kind: SpanKind.CLIENT }, async (span) => {
      span.setAttributes({ [ATTR.operation]: "chat", [ATTR.provider]: this.model.provider, [ATTR.requestModel]: this.model.model });
      try {
        const r = await this.model.chat(messages, TOOL_SPECS);
        const cost = costUsd(this.model.model, r.inputTokens, r.outputTokens);
        totals.inputTokens += r.inputTokens;
        totals.outputTokens += r.outputTokens;
        totals.cost += cost;
        totals.llmCalls++;
        span.setAttributes({
          [ATTR.inputTokens]: r.inputTokens,
          [ATTR.outputTokens]: r.outputTokens,
          [ATTR.finishReasons]: [r.finishReason],
          [ATTR.cost]: round(cost),
        });
        if (this.captureContent) span.setAttribute(ATTR.content, r.content || JSON.stringify(r.toolCalls));
        return r;
      } catch (err) {
        fail(span, err);
        throw err;
      } finally {
        span.end();
      }
    });
  }

  private async callTool(id: string, name: string, args: Record<string, string>, totals: Totals): Promise<string> {
    const spec = TOOL_SPECS.find((t) => t.name === name);
    const span = this.tracer.startSpan(`execute_tool ${name}`, { kind: SpanKind.INTERNAL }, context.active());
    span.setAttributes({ [ATTR.operation]: "execute_tool", [ATTR.toolName]: name, [ATTR.toolCallId]: id, [ATTR.toolMutates]: spec?.mutates ?? false });
    totals.toolCalls++;
    try {
      const out = this.tools.run(name, args);
      if (this.captureContent) span.setAttribute(ATTR.content, out);
      return out;
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      totals.toolErrors++;
      fail(span, err);
      return `erro: ${err.message}`;
    } finally {
      span.end();
    }
  }
}

function fail(span: Span, err: unknown): void {
  span.recordException(err as Error);
  span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
}

function round(x: number): number {
  return Math.round(x * 1e8) / 1e8;
}

export function activeTraceId(): string | undefined {
  return trace.getActiveSpan()?.spanContext().traceId;
}
