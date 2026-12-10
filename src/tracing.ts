import { diag, DiagConsoleLogger, DiagLogLevel, trace, type Tracer } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

export interface Tracing {
  tracer: Tracer;
  memory: InMemorySpanExporter;
  shutdown(): Promise<void>;
}

/**
 * Configura o provedor de traces. Os spans sempre vão para a memória (usada
 * no resumo e nos testes) e, se `otlpUrl` vier, também para um coletor OTLP
 * por HTTP, como o Jaeger do docker-compose.
 */
export function setupTracing(serviceName: string, otlpUrl?: string): Tracing {
  const memory = new InMemorySpanExporter();
  const processors: SpanProcessor[] = [new SimpleSpanProcessor(memory)];
  if (otlpUrl) {
    // Falha de exportação aparece no console em vez de sumir em silêncio.
    diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.WARN);
    processors.push(new BatchSpanProcessor(new OTLPTraceExporter({ url: otlpUrl.replace(/\/+$/, "") + "/v1/traces" })));
  }
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": serviceName, "deployment.environment.name": "local" }),
    spanProcessors: processors,
  });
  provider.register();
  return {
    tracer: trace.getTracer("llm-otel-tracing", "0.1.0"),
    memory,
    async shutdown() {
      await provider.shutdown();
      trace.disable();
    },
  };
}
