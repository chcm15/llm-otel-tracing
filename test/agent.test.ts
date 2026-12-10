import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import { SpanStatusCode } from "@opentelemetry/api";
import { Agent, ATTR } from "../src/agent.ts";
import { OpenAICompatModel, plan, SimulatedModel } from "../src/models.ts";
import { costUsd } from "../src/pricing.ts";
import { summarize } from "../src/summary.ts";
import { setupTracing, type Tracing } from "../src/tracing.ts";
import type { ChatModel } from "../src/types.ts";

let tracing: Tracing | undefined;
afterEach(async () => {
  await tracing?.shutdown();
  tracing = undefined;
});

function spansOf(t: Tracing) {
  const spans = t.memory.getFinishedSpans();
  const byName = (prefix: string) => spans.filter((s) => s.name.startsWith(prefix));
  return { spans, byName };
}

test("custo usa a tabela fictícia por milhão de tokens", () => {
  assert.equal(costUsd("modelo-a", 1_000_000, 0), 2.0);
  assert.equal(costUsd("modelo-b", 0, 1_000_000), 1.0);
  assert.equal(costUsd("desconhecido", 100, 100), 0);
});

test("planejador reconhece intenções e argumentos", () => {
  assert.deepEqual(plan("qual o chamado 1042?"), [{ name: "consultar_chamado", args: { numero: "1042" } }]);
  assert.deepEqual(plan("Bom dia"), []);
  assert.equal(plan("Posso fazer reforma?")[0].args.tema, "obra");
});

test("hierarquia: conversa > turno > chamada ao modelo e ferramenta", async () => {
  tracing = setupTracing("teste");
  const answers = await new Agent(new SimulatedModel("modelo-a"), tracing.tracer).converse("c1", ["Status do chamado 1042?"]);
  assert.match(answers[0], /em andamento/);

  const { byName } = spansOf(tracing);
  const [root] = byName("conversa ");
  const [turn] = byName("turno ");
  const chats = byName("chat ");
  const [tool] = byName("execute_tool ");
  assert.equal(turn.parentSpanContext?.spanId, root.spanContext().spanId);
  assert.equal(chats.length, 2);
  for (const s of [...chats, tool]) assert.equal(s.parentSpanContext?.spanId, turn.spanContext().spanId);
  assert.equal(tool.attributes[ATTR.toolName], "consultar_chamado");
  assert.equal(tool.attributes[ATTR.toolMutates], false);
  assert.deepEqual(chats[0].attributes[ATTR.finishReasons], ["tool_calls"]);
});

test("totais da conversa batem com a soma dos spans de chamada", async () => {
  tracing = setupTracing("teste");
  await new Agent(new SimulatedModel("modelo-b"), tracing.tracer).converse("c2", ["Tem um vazamento na pia.", "Bom dia"]);
  const { byName } = spansOf(tracing);
  const [root] = byName("conversa ");
  const chats = byName("chat ");
  const input = chats.reduce((a, s) => a + Number(s.attributes[ATTR.inputTokens]), 0);
  const output = chats.reduce((a, s) => a + Number(s.attributes[ATTR.outputTokens]), 0);
  assert.equal(root.attributes[ATTR.inputTokens], input);
  assert.equal(root.attributes[ATTR.outputTokens], output);
  assert.ok(Math.abs(Number(root.attributes[ATTR.cost]) - costUsd("modelo-b", input, output)) < 1e-7);
  assert.equal(root.attributes[ATTR.toolCalls], 1);
  assert.equal(byName("execute_tool ")[0].attributes[ATTR.toolMutates], true);
});

test("erro de ferramenta marca o span e não derruba a conversa", async () => {
  tracing = setupTracing("teste");
  const [answer] = await new Agent(new SimulatedModel("modelo-b"), tracing.tracer).converse("c3", ["E o chamado 9999?"]);
  assert.match(answer, /não encontrado/);
  const [tool] = spansOf(tracing).byName("execute_tool ");
  assert.equal(tool.status.code, SpanStatusCode.ERROR);
  assert.equal(tool.events[0].name, "exception");
  assert.equal(summarize(tracing.memory.getFinishedSpans())[0].toolErrors, 1);
});

test("conteúdo das mensagens só vai para o span se pedido", async () => {
  tracing = setupTracing("teste");
  await new Agent(new SimulatedModel("modelo-a"), tracing.tracer).converse("c4", ["Bom dia"]);
  await new Agent(new SimulatedModel("modelo-a"), tracing.tracer, { captureContent: true }).converse("c5", ["Bom dia"]);
  const chats = spansOf(tracing).byName("chat ");
  assert.equal(chats[0].attributes[ATTR.content], undefined);
  assert.match(String(chats[1].attributes[ATTR.content]), /Como posso ajudar/);
});

test("teto de passos encerra o turno com erro", async () => {
  tracing = setupTracing("teste");
  const looping: ChatModel = {
    provider: "teste",
    model: "modelo-a",
    async chat() {
      return { content: "", toolCalls: [{ id: "x", name: "buscar_regra", args: { tema: "obra" } }], inputTokens: 1, outputTokens: 1, finishReason: "tool_calls" };
    },
  };
  const [answer] = await new Agent(looping, tracing.tracer, { maxSteps: 3 }).converse("c6", ["oi"]);
  assert.match(answer, /limite de passos/);
  const { byName } = spansOf(tracing);
  assert.equal(byName("chat ").length, 3);
  assert.equal(byName("turno ")[0].status.code, SpanStatusCode.ERROR);
});

test("exportador OTLP envia os spans por HTTP", async () => {
  const received: string[] = [];
  const server = createServer((req, res) => {
    received.push(req.url ?? "");
    req.resume();
    req.on("end", () => res.writeHead(200, { "Content-Type": "application/json" }).end("{}"));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  tracing = setupTracing("teste", `http://127.0.0.1:${port}`);
  await new Agent(new SimulatedModel("modelo-a"), tracing.tracer).converse("c7", ["Bom dia"]);
  await tracing.shutdown();
  tracing = undefined;
  server.close();
  assert.ok(received.includes("/v1/traces"));
});

test("cliente compatível com OpenAI converte tool_calls e usage", async () => {
  let body: { tools: unknown[] } | undefined;
  const fakeFetch = async (_url: string, init: RequestInit) => {
    body = JSON.parse(init.body as string);
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: null, tool_calls: [{ id: "t1", function: { name: "buscar_regra", arguments: '{"tema":"obra"}' } }] }, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 50, completion_tokens: 7 },
      }),
    );
  };
  const model = OpenAICompatModel.fromEnv({ LLM_BASE_URL: "https://llm.example.com/v1", LLM_MODEL: "modelo-a" }, fakeFetch);
  const r = await model.chat([{ role: "user", content: "oi" }], [{ name: "buscar_regra", description: "d", params: { tema: "t" }, mutates: false }]);
  assert.deepEqual(r.toolCalls, [{ id: "t1", name: "buscar_regra", args: { tema: "obra" } }]);
  assert.equal(r.inputTokens, 50);
  assert.equal(body!.tools.length, 1);
  assert.throws(() => OpenAICompatModel.fromEnv({}));
});
