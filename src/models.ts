import type { ChatModel, ChatResult, Message, ToolCall, ToolSpec } from "./types.ts";

/** Estimativa simples de tokens: um token a cada 4 caracteres. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase();
}

/** Intenções que o modelo simulado reconhece na mensagem do usuário. */
export function plan(userText: string): Omit<ToolCall, "id">[] {
  const t = normalize(userText);
  const calls: Omit<ToolCall, "id">[] = [];
  for (const m of t.matchAll(/chamado (\d{3,})/g)) calls.push({ name: "consultar_chamado", args: { numero: m[1] } });
  const servico = /eletric/.test(t) ? "eletrica" : /hidraul|encanador/.test(t) ? "hidraulica" : /mudanca/.test(t) ? "mudanca" : "";
  if (servico && /horario|agendar|marcar/.test(t)) calls.push({ name: "listar_horarios", args: { servico } });
  if (/vazamento|quebr|nao funciona|abrir um chamado/.test(t)) {
    const descricao = userText.split(/[.?!]/)[0].trim();
    calls.push({ name: "abrir_chamado", args: { descricao } });
  }
  const tema = /obra|reforma|barulho/.test(t) ? "obra" : /mudanca/.test(t) && /regra|pode|precis/.test(t) ? "mudanca" : /cachorro|gato|animal/.test(t) ? "animais" : "";
  if (tema) calls.push({ name: "buscar_regra", args: { tema } });
  return calls;
}

/**
 * Modelo simulado e determinístico com uso de ferramentas.
 *
 * A cada chamada ele vê quais ferramentas o pedido do usuário exige e quais já
 * têm resultado. Pede a próxima que falta; quando todas responderam, escreve a
 * resposta final com os resultados. Tokens são estimados pelo tamanho do texto.
 */
export class SimulatedModel implements ChatModel {
  provider = "simulado";
  private counter = 0;

  constructor(
    public model: string,
    private readonly latencyMs = 0,
  ) {}

  async chat(messages: Message[], tools: ToolSpec[]): Promise<ChatResult> {
    const lastUser = messages.map((m, i) => [m, i] as const).filter(([m]) => m.role === "user").pop();
    const sinceUser = lastUser ? messages.slice(lastUser[1] + 1) : [];
    const done = sinceUser.filter((m) => m.role === "tool");
    const wanted = lastUser ? plan(lastUser[0].content) : [];
    const pending = wanted.slice(done.length);

    const inputTokens = estimateTokens(JSON.stringify(messages) + JSON.stringify(tools));
    let result: ChatResult;
    if (pending.length) {
      const call = { ...pending[0], id: `call_${++this.counter}` };
      result = { content: "", toolCalls: [call], inputTokens, outputTokens: estimateTokens(JSON.stringify(call)), finishReason: "tool_calls" };
    } else {
      const content = done.length
        ? done.map((m) => m.content).join(" ")
        : "Posso consultar chamados, horários de serviço, abrir chamados e buscar regras do condomínio. Como posso ajudar?";
      result = { content, toolCalls: [], inputTokens, outputTokens: estimateTokens(content), finishReason: "stop" };
    }
    if (this.latencyMs) {
      await new Promise((r) => setTimeout(r, this.latencyMs + result.outputTokens));
    }
    return result;
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Cliente de API compatível com OpenAI, com chamada de ferramentas. */
export class OpenAICompatModel implements ChatModel {
  provider = "openai_compatible";

  constructor(
    private readonly baseUrl: string,
    public model: string,
    private readonly apiKey = "",
    private readonly fetchFn: Fetch = fetch,
  ) {}

  static fromEnv(env: Record<string, string | undefined> = process.env, fetchFn?: Fetch): OpenAICompatModel {
    if (!env.LLM_BASE_URL || !env.LLM_MODEL) throw new Error("defina LLM_BASE_URL e LLM_MODEL para usar --model llm");
    return new OpenAICompatModel(env.LLM_BASE_URL, env.LLM_MODEL, env.LLM_API_KEY ?? "", fetchFn);
  }

  async chat(messages: Message[], tools: ToolSpec[]): Promise<ChatResult> {
    const body = {
      model: this.model,
      temperature: 0,
      messages: messages.map((m) => {
        if (m.role === "tool") return { role: "tool", content: m.content, tool_call_id: m.toolCallId };
        if (m.role === "assistant" && m.toolCalls?.length) {
          return {
            role: "assistant",
            content: m.content || null,
            tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })),
          };
        }
        return { role: m.role, content: m.content };
      }),
      tools: tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: {
            type: "object",
            properties: Object.fromEntries(Object.entries(t.params).map(([k, d]) => [k, { type: "string", description: d }])),
            required: Object.keys(t.params),
          },
        },
      })),
    };
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    const res = await this.fetchFn(this.baseUrl.replace(/\/+$/, "") + "/chat/completions", { method: "POST", headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`provedor respondeu ${res.status}`);
    const data = (await res.json()) as {
      choices: { message: { content: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] }; finish_reason: string }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    const msg = data.choices[0].message;
    const toolCalls = (msg.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, args: JSON.parse(c.function.arguments || "{}") }));
    return {
      content: msg.content ?? "",
      toolCalls,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      finishReason: toolCalls.length ? "tool_calls" : "stop",
    };
  }
}
