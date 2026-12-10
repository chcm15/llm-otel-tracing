import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import { SCENARIOS } from "../src/scenarios.ts";

test("cli roda os cenários e grava resumo e spans", async () => {
  const out = mkdtempSync(join(tmpdir(), "otel-"));
  const report = await main(["--out", out], {});
  for (const s of SCENARIOS) assert.match(report, new RegExp(`\\| ${s.id} \\| ${s.model} \\|`));
  const spans = readFileSync(join(out, "spans.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(spans.filter((s) => s.name.startsWith("conversa ")).length, SCENARIOS.length);
  assert.ok(spans.every((s) => s.attributes["app.content"] === undefined));
});

test("saída é igual em duas execuções", async () => {
  const a = await main(["--out", mkdtempSync(join(tmpdir(), "otel-"))], {});
  const b = await main(["--out", mkdtempSync(join(tmpdir(), "otel-"))], {});
  assert.equal(a, b);
});
