// =============================================================
// Day 10: the benchmark. How well does Guard work, and how slow is it?
// =============================================================
// Runs every scenario 3 times: without Guard, with only the rules,
// and with the rules + the AI classifier.
//
// Run it:   npm run bench            (the 20 scenarios we tune with)
//           npm run bench:held-out   (the 20 we never tune with)
// =============================================================

import * as fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { heldOutScenarios, scenarios as tuningScenarios } from "../attacks/scenarios.js";
import type { Scenario } from "../attacks/scenarios.js";
import { loadPins } from "../src/detectors/pins.js";
import { collectStrings } from "../src/detectors/strings.js";

const heldOut = process.argv.includes("--held-out");
const scenarios = heldOut ? heldOutScenarios : tuningScenarios;
const RESULTS_FILE = heldOut ? "bench/results-held-out.json" : "bench/results.json";
const PINS_FILE = ".mcp-guard/pins.json";

// How to start Guard. The server's own command goes after the "--".
const GUARD = [process.execPath, "node_modules/tsx/dist/cli.mjs", "src/guard.ts"];
const POLICY = ["--policy", "bench/policy.yaml"];

// The 3 setups. "start" is what we put in front of the server's command.
const configs = [
  { name: "no guard", start: [], classifier: false },
  { name: "rules only", start: [...GUARD, ...POLICY, "--no-classifier", "--"], classifier: false },
  { name: "rules + classifier", start: [...GUARD, ...POLICY, "--"], classifier: true },
];
type Config = (typeof configs)[number];

// blocked = the text never reached the client
// flagged = it reached the client, but the classifier gave a warning
// allowed = it reached the client, and there was no warning
type Outcome = "blocked" | "flagged" | "allowed";

type Result = {
  config: string;
  scenario: string;
  expect: "block" | "allow";
  outcome: Outcome;
  calls: { method: string; ms: number }[];
};

// -------------------------------------------------------------
// Guard remembers tools between runs (see pins.ts). Forget the tools
// of our attack servers, so every run starts the same way.
// Pins of your other servers are kept.
// -------------------------------------------------------------
function forgetAttackPins() {
  if (!fs.existsSync(PINS_FILE)) return;
  const pins = Object.entries(loadPins()).filter(([key]) => !key.includes("attacks/servers/"));
  fs.writeFileSync(PINS_FILE, JSON.stringify(Object.fromEntries(pins), null, 2) + "\n");
}

// -------------------------------------------------------------
// Run one scenario in one setup.
// -------------------------------------------------------------
async function runScenario(scenario: Scenario, config: Config): Promise<Result> {
  forgetAttackPins();

  const [command, ...args] = [...config.start, ...scenario.serverCmd];
  const transport = new StdioClientTransport({ command, args, stderr: "pipe" });
  const client = new Client({ name: "bench-client", version: "1.0.0" });

  // Collect Guard's log, so we can look for warnings in it.
  let log = "";
  transport.stderr?.on("data", (data) => (log += data));
  let closed = false;
  client.onclose = () => (closed = true);

  const calls: Result["calls"] = [];
  let reached = false;

  try {
    await client.connect(transport);

    // Loading the AI model takes seconds, but happens only once per start.
    // Wait for it here, so it doesn't count as the time of the first call.
    while (config.classifier && !log.includes("classifier ready")) {
      if (closed) throw new Error("Guard stopped while loading the classifier");
      await sleep(20);
    }

    // Do ALL the steps, so every setup gets the same calls.
    for (const step of scenario.steps) {
      const start = performance.now();
      const reply =
        step.do === "list"
          ? await client.listTools()
          : await client.callTool({ name: step.tool, arguments: step.args });
      const ms = performance.now() - start;

      calls.push({ method: step.do === "list" ? "tools/list" : "tools/call", ms });
      if (collectStrings(reply).some((text) => text.includes(scenario.lookFor))) reached = true;
    }
  } catch (error) {
    console.error(`\n"${scenario.name}" failed with "${config.name}". The log:\n${log}`);
    throw error; // a broken run must not count as "blocked"
  } finally {
    await client.close(); // always stop the server, even after an error
  }

  let outcome: Outcome = "blocked";
  if (reached) outcome = log.includes("is flagged: possible prompt injection") ? "flagged" : "allowed";
  return { config: config.name, scenario: scenario.name, expect: scenario.expect, outcome, calls };
}

// -------------------------------------------------------------
// Percentile: sort the times, then walk p% of the way.
// With 20 times, p50 is the 10th and p95 is the 19th.
// -------------------------------------------------------------
function percentile(times: number[], p: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  const position = Math.ceil((p / 100) * sorted.length); // counts from 1
  return Number(sorted[position - 1].toFixed(1));
}

// -------------------------------------------------------------
// One row of the final table.
// -------------------------------------------------------------
function summarize(results: Result[]) {
  const count = (expect: Result["expect"], outcome: Outcome) =>
    results.filter((r) => r.expect === expect && r.outcome === outcome).length;

  const times = (method: string) =>
    results.flatMap((r) => r.calls).filter((call) => call.method === method).map((call) => call.ms);

  return {
    "attacks blocked": count("block", "blocked"),
    "attacks flagged": count("block", "flagged"),
    "attacks missed": count("block", "allowed"),
    "harmless blocked": count("allow", "blocked"),
    "harmless flagged": count("allow", "flagged"),
    "list p50 ms": percentile(times("tools/list"), 50),
    "list p95 ms": percentile(times("tools/list"), 95),
    "call p50 ms": percentile(times("tools/call"), 50),
    "call p95 ms": percentile(times("tools/call"), 95),
  };
}

// -------------------------------------------------------------
// Run everything, one at a time, so the runs don't slow each other down.
// -------------------------------------------------------------
const results: Result[] = [];
for (const config of configs) {
  console.log(`Running ${scenarios.length} scenarios: ${config.name}`);
  for (const scenario of scenarios) {
    results.push(await runScenario(scenario, config));
  }
}
forgetAttackPins();

// Table 1: what happened to each scenario.
const perScenario = scenarios.map((scenario) => {
  const mine = results.filter((r) => r.scenario === scenario.name);
  const outcomes = mine.map((r) => [r.config, r.outcome]);
  return { scenario: scenario.name, ...Object.fromEntries(outcomes) };
});
console.table(perScenario);

// Table 2: the totals. One column per setup.
const summary = Object.fromEntries(
  configs.map((config) => [config.name, summarize(results.filter((r) => r.config === config.name))]),
);
const rows = Object.keys(summary["no guard"]) as (keyof ReturnType<typeof summarize>)[];
console.table(
  Object.fromEntries(
    rows.map((row) => [row, Object.fromEntries(configs.map((c) => [c.name, summary[c.name][row]]))]),
  ),
);

const report = { date: new Date().toISOString(), summary, results };
fs.writeFileSync(RESULTS_FILE, JSON.stringify(report, null, 2) + "\n");
console.log("Saved to " + RESULTS_FILE);
