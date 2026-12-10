import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Agent } from "./agent.ts";
import { OpenAICompatModel, SimulatedModel } from "./models.ts";
import { SCENARIOS } from "./scenarios.ts";
import { summarize, table } from "./summary.ts";
import { setupTracing } from "./tracing.ts";

export async function main(argv: string[], env: Record<string, string | undefined> = process.env): Promise<string> {
  const { values } = parseArgs({
    args: argv,
    options: {
      model: { type: "string", default: "simulado" },
      out: { type: "string", default: "out" },
      latency: { type: "string", default: "0" },
    },
  });
  const otlp = env.OTEL_EXPORTER_OTLP_ENDPOINT || undefined;
  const tracing = setupTracing(env.OTEL_SERVICE_NAME || "assistente-condominio", otlp);
  const captureContent = env.APP_CAPTURE_CONTENT === "true";

  for (const s of SCENARIOS) {
    const model = values.model === "llm" ? OpenAICompatModel.fromEnv(env) : new SimulatedModel(s.model, Number(values.latency));
    await new Agent(model, tracing.tracer, { captureContent }).converse(s.id, s.turns);
  }

  const spans = tracing.memory.getFinishedSpans();
  const rows = summarize(spans);
  const report = table(rows);
  mkdirSync(values.out!, { recursive: true });
  writeFileSync(resolve(values.out!, "summary.md"), report);
  writeFileSync(
    resolve(values.out!, "spans.jsonl"),
    spans
      .map((s) =>
        JSON.stringify({
          traceId: s.spanContext().traceId,
          spanId: s.spanContext().spanId,
          parentSpanId: s.parentSpanContext?.spanId,
          name: s.name,
          status: s.status.code,
          attributes: s.attributes,
        }),
      )
      .join("\n") + "\n",
  );
  await tracing.shutdown();
  return report + (otlp ? `\nTraces enviados para ${otlp}. Abra o Jaeger em http://localhost:16686.\n` : "");
}

const isEntry = process.argv[1] && resolve(process.argv[1]).endsWith("cli.ts");
if (isEntry) {
  main(process.argv.slice(2)).then(
    (out) => process.stdout.write(out),
    (err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}
