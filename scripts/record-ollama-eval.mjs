#!/usr/bin/env node
// Record real Ollama responses for the five eval situations so the eval can
// report model quality and latency without a network dependency on every run.
// Requires a running Ollama with the configured model (see config/gating.json).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePanther, runScenario } from "../dist/eval/scenarios.js";
import { OllamaReasoner } from "../dist/src/reasoning/ollama.js";
import { loadConfig } from "../dist/src/config.js";

const config = loadConfig(null);
const reasoner = new OllamaReasoner(config.reasoning.ollamaUrl, config.reasoning.model, {
  fallbackToLocal: config.reasoning.fallbackToLocal,
});

const results = [];
for (const id of ["s1", "s2", "s3", "s4", "s5"]) {
  const panther = makePanther(reasoner);
  const started = Date.now();
  const scenario = await runScenario(id, panther);
  const latencyMs = Date.now() - started;
  const raw = reasoner.lastRawResponse;
  const topic = scenario.live?.explanation?.topic ?? (scenario.raised ? "no-card" : "zero-surface");
  console.log(`${id}: topic=${topic} raised=${scenario.raised} latency=${latencyMs}ms raw=${raw ? raw.length + " chars" : "none"}`);
  results.push({
    id,
    model: config.reasoning.model,
    recordedAt: new Date().toISOString(),
    latencyMs,
    rawResponse: raw,
    // What the model actually produced, for quick inspection without re-parsing.
    producedTopic: topic,
    producedRaised: scenario.raised,
    fallback: (scenario.live?.explanation?.whyItMattersHere ?? "").includes("Local fallback"),
  });
  // reset lastRawResponse between situations
  reasoner.lastRawResponse = null;
}

const out = join(process.cwd(), "test", "fixtures", "ollama-eval-responses.json");
writeFileSync(out, JSON.stringify(results, null, 2) + "\n");
console.log(`\nWrote ${out}`);
