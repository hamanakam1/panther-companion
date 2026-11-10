import { Panther } from "../src/ingest.js";
import { Store } from "../src/state/store.js";
import type { Observation } from "../src/domain.js";
import type { Reasoner } from "../src/core/reasoner.js";
import { SITUATIONS } from "./situations.js";

const FAILURE = {
  command: "migrate --prod",
  cwd: "/app",
  gitBranch: "main",
  exitCode: 1,
  stderr: "database is locked",
  stdout: "",
  truncated: false,
  timestamp: "2026-10-22T12:00:00Z",
};

export const observations = {
  terminalFailure: (over: Partial<typeof FAILURE> = {}): Observation => ({
    id: "obs-1",
    providerId: "terminal",
    capturedAt: "2026-10-22T12:00:00Z",
    label: over.command ?? FAILURE.command,
    locator: over.cwd ?? FAILURE.cwd,
    summary: `${over.command ?? FAILURE.command} exited ${over.exitCode ?? FAILURE.exitCode}`,
    payload: { ...FAILURE, ...over },
    signature: "term-fail:migrate",
  }),
  terminalSuccess: (): Observation => ({
    id: "obs-2",
    providerId: "terminal",
    capturedAt: "2026-10-22T12:01:00Z",
    label: "git status",
    locator: "/app",
    summary: "git status exited 0",
    payload: { command: "git status", cwd: "/app", gitBranch: "main", exitCode: 0, stderr: "", stdout: "On branch main", truncated: false, timestamp: "2026-10-22T12:01:00Z" },
    signature: "term-ok:git-status",
  }),
  agentError: (name: string, message: string): Observation => ({
    id: `obs-agent-${name}`,
    providerId: "agent",
    capturedAt: "2026-10-22T12:02:00Z",
    label: `${name} error`,
    locator: name,
    summary: message,
    payload: { agent: name, level: "error", message, timestamp: "2026-10-22T12:02:00Z" },
    signature: `agent-fail:${name}`,
  }),
  browserDoc: (url: string, claim: string): Observation => ({
    id: "obs-doc",
    providerId: "browser",
    capturedAt: "2026-10-22T12:03:00Z",
    label: url,
    locator: url,
    summary: claim,
    payload: { url, title: "Docs", docClaim: { key: "port", value: "3000" }, accessibilityText: "", selection: "", focusedAt: "2026-10-22T12:03:00Z" },
    signature: `browser-doc:${url}`,
  }),
};

export interface ScenarioResult {
  id: string;
  raised: boolean;
  live: any;
  decision: any;
}

/**
 * Run one of the five eval situations against the given Panther. Returns the
 * ingest result so callers can assert on topic, raised flag and evidence.
 */
export async function runScenario(id: string, panther: any): Promise<ScenarioResult> {
  switch (id) {
    case "s1": {
      const obs = observations.terminalFailure();
      const result = await panther.ingestObservations([obs], { onRequest: true, now: "2026-10-22T12:00:00Z" });
      return { id, raised: result.raised, live: result.live, decision: result.decision };
    }
    case "s2": {
      const a = observations.browserDoc("https://example.com/docs", "port 3000");
      const b = { ...observations.browserDoc("https://example.com/config", "port 8080"), signature: "browser-doc:cfg", id: "obs-doc-2", locator: "https://example.com/config", payload: { url: "https://example.com/config", title: "Config", docClaim: { key: "port", value: "8080" }, accessibilityText: "", selection: "", focusedAt: "2026-10-22T12:03:00Z" } };
      const result = await panther.ingestObservations([a, b], { onRequest: true, now: "2026-10-22T12:03:00Z" });
      return { id, raised: result.raised, live: result.live, decision: result.decision };
    }
    case "s3": {
      const a1 = { ...observations.agentError("review-agent", "database is locked"), signature: "agent-fail:db-locked" };
      const a2 = { ...observations.agentError("build-agent", "database is locked"), id: "obs-agent-build-agent-2", signature: "agent-fail:db-locked" };
      const result = await panther.ingestObservations([a1, a2], { onRequest: true, now: "2026-10-22T12:02:00Z" });
      return { id, raised: result.raised, live: result.live, decision: result.decision };
    }
    case "s4": {
      panther.store.insertQuestion({ id: "q-1", text: "Which migration strategy should we use?", observationIds: ["obs-1"], status: "open", createdAt: "2026-10-22T11:00:00Z", updatedAt: "2026-10-22T11:00:00Z" });
      const result = await panther.ingestObservations([], { onRequest: true, now: "2026-10-22T14:00:00Z", sessionMode: "follow", returnToTask: true });
      return { id, raised: result.raised, live: result.live, decision: result.decision };
    }
    case "s5": {
      const obs = observations.terminalSuccess();
      const result = await panther.ingestObservations([obs], { onRequest: true, now: "2026-10-22T12:01:00Z" });
      return { id, raised: result.raised, live: result.live, decision: result.decision };
    }
    default:
      throw new Error(`unknown scenario ${id}`);
  }
}

export function makePanther(reasoner: Reasoner) {
  const store = Store.memory();
  return new Panther({ store, adapters: [], reasoner, threshold: 0.25, followMinutes: 25, insightTtlMinutes: 45 });
}

export { SITUATIONS };
