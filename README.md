# llm-otel-tracing

Traces de um agente com LLM em OpenTelemetry: tokens, custo e ferramentas por conversa, com painel local no Jaeger via Docker Compose.

Projeto de estudo pessoal, com dados sintéticos.

## Problema

Quando um agente responde mal ou fica caro, log solto não ajuda: a pergunta é qual conversa, qual chamada ao modelo, qual ferramenta e quanto custou cada passo. Esta PoC instrumenta um agente com uso de ferramentas e grava tudo como spans OpenTelemetry. Um trace por conversa mostra a sequência de turnos, chamadas ao modelo e ferramentas, com tokens, custo e erros em cada nó.

O agente é o assistente de manutenção de um condomínio fictício, com quatro ferramentas: consultar chamado, listar horários de serviço, abrir chamado (altera dados) e buscar regra do regulamento. Cinco conversas sintéticas ficam em `src/scenarios.ts`.

## Arquitetura

```mermaid
flowchart LR
    S["Cenários de conversa"] --> A["Agente"]
    A --> M["Modelo simulado ou API compatível com OpenAI"]
    A --> T["Ferramentas"]
    A --> O["SDK OpenTelemetry"]
    O --> MEM["Exportador em memória"]
    O -.-> OTLP["Exportador OTLP HTTP"]
    OTLP -.-> J["Jaeger (docker compose)"]
    MEM --> R["out/summary.md e out/spans.jsonl"]
```

Estrutura de um trace:

```mermaid
flowchart TD
    C["conversa conv-02: tokens, custo, chamadas, erros"] --> T1["turno 1"]
    T1 --> L1["chat modelo-b: tokens, custo, finish_reason"]
    T1 --> F1["execute_tool listar_horarios"]
    T1 --> L2["chat modelo-b"]
    T1 --> F2["execute_tool abrir_chamado: mutates = true"]
    T1 --> L3["chat modelo-b: resposta final"]
```

O código fica em `src/`: `agent.ts` (laço do agente e spans), `tracing.ts` (provedor e exportadores), `models.ts` (modelo simulado e cliente real), `tools.ts`, `pricing.ts`, `summary.ts` (resumo lido dos spans), `scenarios.ts` e `cli.ts`.

## Como rodar

Node.js 22. Sem chave, sem rede e sem Docker:

```bash
npm ci
npm start
```

Resumo desta execução, montado só a partir dos spans:

| Conversa | Modelo | Turnos | Chamadas ao modelo | Ferramentas | Erros de ferramenta | Tokens entrada | Tokens saída | Custo fictício (US$) |
|---|---|---|---|---|---|---|---|---|
| conv-01 | modelo-a | 2 | 4 | consultar_chamado x1, buscar_regra x1 | 0 | 1110 | 68 | 0,002764 |
| conv-02 | modelo-b | 1 | 3 | listar_horarios x1, abrir_chamado x1 | 0 | 823 | 77 | 0,000283 |
| conv-03 | modelo-b | 2 | 4 | consultar_chamado x2 | 1 | 1034 | 54 | 0,000313 |
| conv-04 | modelo-a | 3 | 6 | buscar_regra x2, listar_horarios x1 | 0 | 1999 | 103 | 0,004822 |
| conv-05 | modelo-b | 1 | 1 | nenhuma | 0 | 181 | 28 | 0,000073 |
| **Total** | | | | | | 5147 | 330 | 0,008254 |

Os preços são fictícios (`src/pricing.ts`) e os tokens do modelo simulado são estimados pelo tamanho do texto. A tabela mostra o padrão de agente: a entrada cresce a cada chamada porque o histórico inteiro volta ao modelo, e a entrada pesa muito mais que a saída. A conversa conv-03 tem um erro de ferramenta (chamado inexistente), marcado no span e respondido ao usuário sem derrubar a conversa.

Com o painel:

```bash
docker compose up -d
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 npm start
```

No PowerShell, defina antes `$env:OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:4318"`. Abra http://localhost:16686, escolha o serviço `assistente-condominio` e cada conversa aparece como um trace. Para filtrar, use as tags, por exemplo `gen_ai.tool.name=abrir_chamado` ou `error=true`.

## Configuração

Tudo opcional. Sem variáveis, roda offline e sem painel. Para usar um arquivo, copie `.env.example` para `.env` e rode `npx tsx --env-file=.env src/cli.ts`.

| Variável | Padrão | Uso |
|---|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | vazio | Coletor OTLP HTTP, como o Jaeger do compose. |
| `OTEL_SERVICE_NAME` | `assistente-condominio` | Nome do serviço nos traces. |
| `APP_CAPTURE_CONTENT` | vazio | `true` grava o texto das mensagens e das ferramentas nos spans. |
| `LLM_BASE_URL` | vazio | Endpoint de uma API compatível com OpenAI, para `npm start -- --model llm`. |
| `LLM_API_KEY` | vazio | Chave do endpoint, se ele exigir. |
| `LLM_MODEL` | vazio | Nome do modelo no provedor. |

`npm start -- --latency 30` adiciona latência artificial ao modelo simulado, para a linha do tempo do Jaeger ficar legível.

## Decisões

- **Convenções semânticas de GenAI.** Os spans usam `gen_ai.operation.name`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.tool.name` e `gen_ai.conversation.id`. Qualquer ferramenta que entende essas convenções lê os dados sem mapeamento. O que não tem convenção leva prefixo `app.`, como `app.cost.fictitious_usd` e `app.tool.mutates`.
- **Um trace por conversa.** O span raiz guarda os totais da conversa (tokens, custo, chamadas, erros). Assim dá para ordenar conversas por custo no painel sem somar filhos.
- **Custo calculado na hora da chamada.** Fica no span de cada chamada e somado na raiz. Preço muda com o tempo; gravar o custo no momento evita recalcular o passado com a tabela nova.
- **Conteúdo fora dos spans por padrão.** Mensagens podem ter dados pessoais, e backend de traces costuma ter acesso amplo e retenção longa. O texto só entra com `APP_CAPTURE_CONTENT=true`.
- **Erro de ferramenta não derruba a conversa.** O span da ferramenta fica com status de erro e evento de exceção, e o modelo recebe a mensagem de erro para responder ao usuário.
- **Teto de passos por turno.** Um agente em laço gasta tokens sem parar. Ao atingir o teto, o turno termina com status de erro no span.
- **Exportador em memória sempre ligado.** O resumo é montado a partir dos spans, não de contadores à parte. Se o resumo está certo, o trace também está.
- **Jaeger em vez de Grafana.** Um contêiner só, com OTLP e interface de traces. Grafana com Tempo exigiria três serviços para o mesmo resultado nesta escala.

## Testes

```bash
npm test
npm run typecheck
```

São 11 testes, todos offline: custo, planejador do modelo simulado, hierarquia de spans (conversa, turno, chamada, ferramenta), totais da raiz iguais à soma das chamadas, erro de ferramenta, conteúdo só com opção ligada, teto de passos, exportação OTLP para um servidor HTTP local, cliente compatível com OpenAI com `fetch` falso e o fluxo da linha de comando com saída idêntica em duas execuções. `test/setup.ts` bloqueia `fetch` e apaga as variáveis de provedor.

A CI (`.github/workflows/ci.yml`) tem três jobs: testes com checagem de tipos; `jaeger-export`, que sobe o mesmo Jaeger do compose como serviço, roda os cenários com exportação OTLP e consulta a API do Jaeger até achar os 5 traces; e varredura de segredos com gitleaks.

## Limitações e próximos passos

- Tokens do modelo simulado são estimativa de 4 caracteres por token. Com `--model llm`, vêm do campo `usage` do provedor.
- Só traces. Métricas (tokens por minuto, custo por hora) e alertas de gasto ficam para depois.
- Jaeger guarda em memória: reiniciar o contêiner apaga os traces.
- Próximos passos: métricas OpenTelemetry com Prometheus e Grafana, amostragem por cauda para guardar sempre as conversas com erro ou caras, e propagação de contexto entre serviços quando a ferramenta for uma API remota.

## Licença

MIT. Veja [LICENSE](LICENSE).
