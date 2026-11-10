#!/usr/bin/env node
/**
 * panther-eval — replay five required situations through the Panther core and
 * report whether each produced the expected explanation shape.
 *
 * Two providers are reported separately, never merged into one score:
 *   - Rule engine (LocalReasoner): deterministic, no network. Hard gate.
 *   - Model (OllamaReasoner, recorded fixtures): schema conformance + latency.
 *
 * The model section replays responses recorded by `npm run record-ollama-eval`
 * (requires a running Ollama). When no fixture is present it is skipped rather
 * than failed, so the rule-engine gate stays runnable in CI without a model.
 *
 *   1. Unfamiliar command failure        -> topic command-failure, nextCheck set
 *   2. Doc mismatch                      -> topic doc-mismatch, decisionNeeded
 *   3. Multiple agents, same failure     -> topic shared-agent-failure
 *   4. Return to interrupted task        -> topic interrupted-task
 *   5. Routine successful work           -> raised === false (zero surface)
 *
 * Usage:  node dist/eval/run.js   (after `npm run build`)
 */
import { LocalReasoner } from "../src/core/reasoner.js";
import { OllamaReasoner } from "../src/reasoning/ollama.js";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { runScenario, makePanther } from "./scenarios.js";
import { SITUATIONS } from "./situations.js";

const LATENCY_BOUND_MS = 45_000;

function assertOk(name: string, cond: boolean, detail = "") {
  if (!cond) {
    console.error(`FAIL ${name}: ${detail}`);
    process.exitCode = 1;
  } else {
    console.log(`PASS ${name}`);
  }
}

async function runRuleEngine() {
  console.log("=== Rule engine (LocalReasoner) ===");
  for (const sit of SITUATIONS) {
    const p = makePanther(new LocalReasoner());
    const r = await runScenario(sit.id, p);
    const e = r.live?.explanation;
    const topic = r.raised ? (e?.topic ?? "(none)") : "zero-surface";
    const expectedTopicLabel = sit.expectedZeroSurface ? "zero-surface" : sit.expectedTopic;
    assertOk(`${sit.id} ${expectedTopicLabel} topic`, topic === expectedTopicLabel, JSON.stringify(topic));
    if (sit.expectedZeroSurface) {
      assertOk(`${sit.id} no live card`, r.live === null);
      assertOk(`${sit.id} decision suppresses`, r.decision?.suppressInterrupt === true || String(r.decision?.reason ?? "").includes("routine"));
    } else {
      assertOk(`${sit.id} live card present`, r.live !== null);
    }
    if (sit.id === "s1") {
      assertOk("s1 nextCheck present", typeof e?.nextCheck === "string" && e.nextCheck.length > 0, JSON.stringify(e?.nextCheck));
      assertOk("s1 observed cites stderr", (e?.observed ?? []).some((t: string) => t.includes("database is locked")), JSON.stringify(e?.observed));
      assertOk("s1 confidence > 0", (e?.confidence ?? 0) > 0, String(e?.confidence));
      assertOk("s1 evidence source terminal", (e?.evidence ?? []).some((x: { providerId: string }) => x.providerId === "terminal"));
    }
    if (sit.id === "s2") {
      assertOk("s2 both sources cited", (e?.evidence ?? []).length === 2, JSON.stringify(e?.evidence));
      assertOk("s2 unknown names the conflict", (e?.unknown ?? []).some((t: string) => t.includes("port")), JSON.stringify(e?.unknown));
    }
    if (sit.id === "s3") {
      assertOk("s3 two agents cited", (e?.evidence ?? []).length === 2, JSON.stringify(e?.evidence));
    }
    if (sit.id === "s4") {
      assertOk("s4 references the open question", (e?.observed ?? []).some((t: string) => t.includes("Which migration strategy")), JSON.stringify(e?.observed));
    }
    p.store.close();
  }
}

interface Fixture {
  id: string;
  model: string;
  recordedAt: string;
  latencyMs: number;
  rawResponse: string | null;
  producedTopic: string;
  producedRaised: boolean;
  fallback: boolean;
}

async function runModel() {
  console.log("\n=== Model (OllamaReasoner, recorded fixtures) ===");
  const fixturePath = join(process.cwd(), "test", "fixtures", "ollama-eval-responses.json");
  if (!existsSync(fixturePath)) {
    console.log("SKIP model section: no recorded fixture at test/fixtures/ollama-eval-responses.json");
    console.log("     Run `npm run record-ollama-eval` with Ollama running to populate it.");
    return;
  }
  const fixtures = JSON.parse(readFileSync(fixturePath, "utf8")) as Fixture[];
  const byId = new Map(fixtures.map(f => [f.id, f]));
  const config = (await import("../src/config.js")).loadConfig(null);
  const model = config.reasoning.model;

  for (const sit of SITUATIONS) {
    const fixture = byId.get(sit.id);
    if (!fixture || !fixture.rawResponse) {
      console.log(`SKIP ${sit.id}: no recorded response`);
      continue;
    }
    // Replay the recorded response through the real parse/coerce/grounding path.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ model, done: true, response: fixture.rawResponse })) as any) as any;
    const panther = makePanther(new OllamaReasoner(config.reasoning.ollamaUrl, model, { fallbackToLocal: config.reasoning.fallbackToLocal }));
    let r: any;
    let crashed = false;
    try {
      r = await runScenario(sit.id, panther);
    } catch (err) {
      crashed = true;
      console.error(`FAIL ${sit.id} model crashed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    } finally {
      globalThis.fetch = originalFetch;
      panther.store.close();
    }
    if (crashed) continue;

    const e = r.live?.explanation;
    const topic = r.raised ? (e?.topic ?? "(none)") : "zero-surface";
    const expectedTopicLabel = sit.expectedZeroSurface ? "zero-surface" : sit.expectedTopic;
    const topicValid = typeof topic === "string" && topic.length > 0 && topic.length <= 120;
    const raisedAgrees = r.raised === !sit.expectedZeroSurface;
    const fallback = (e?.whyItMattersHere ?? "").includes("Local fallback");
    const latencyOk = fixture.latencyMs < LATENCY_BOUND_MS;

    console.log(`\n  ${sit.id} ${sit.name}`);
    console.log(`    produced topic : ${topic}  (rule engine canonical: ${expectedTopicLabel})`);
    console.log(`    raised         : ${r.raised}  (expected zero-surface: ${sit.expectedZeroSurface})${raisedAgrees ? "" : "  DISAGREES"}`);
    console.log(`    fallback used  : ${fallback}`);
    console.log(`    recorded latency: ${fixture.latencyMs} ms (bound ${LATENCY_BOUND_MS} ms)${latencyOk ? "" : "  EXCEEDED"}`);
    console.log(`    model          : ${fixture.model}, recorded ${fixture.recordedAt}`);

    // Hard assertions: no crash (already), schema conformance, latency within bound.
    assertOk(`${sit.id} model schema conformance (valid topic)`, topicValid, JSON.stringify(topic));
    assertOk(`${sit.id} model latency within bound`, latencyOk, `${fixture.latencyMs} ms >= ${LATENCY_BOUND_MS} ms`);
    if (!raisedAgrees) {
      console.log(`  WARN ${sit.id}: model disagreed with the rule engine on whether to surface (raised=${r.raised})`);
    }
    if (fallback) {
      console.log(`  WARN ${sit.id}: model fell back to local reasoning (recorded response did not parse)`);
    }
  }
}

async function run() {
  await runRuleEngine();
  await runModel();

  if (process.exitCode) console.log("\nOne or more checks failed.");
  else console.log("\nAll checks passed.");
}

run().catch((err) => {
  console.error("eval harness error:", err);
  process.exitCode = 1;
});
