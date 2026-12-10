// Carregado antes dos testes: nada de rede externa e nenhuma variável de provedor.
for (const key of ["LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL", "OTEL_EXPORTER_OTLP_ENDPOINT", "APP_CAPTURE_CONTENT"]) {
  delete process.env[key];
}

globalThis.fetch = (() => {
  throw new Error("acesso à rede bloqueado nos testes");
}) as typeof fetch;
