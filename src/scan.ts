// =============================================================
// MCP Guard scanner: check someone else's server, once
// =============================================================
//
// guard.ts is a MIDDLEMAN: it stays between the host and a server.
// This file is a VISITOR: it starts a server, asks for its tools,
// checks each tool with our detectors, writes a report, and quits.
//
//   1. start the server
//   2. ask for its tools (tools/list)
//   3. check each tool with the detectors
//   4. add one line to scan-results.jsonl
//
// How to start it:
//   npm run scan -- [--no-classifier] -- <command> <args...>
//
// Try it:   npm run scan -- -- npx tsx examples/evil-server.ts
//
// WARNING: this RUNS the server's code. Only scan strangers' servers
// in a throwaway computer (Codespaces or Docker), never on your laptop.
// =============================================================

import { appendFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { checkDescription } from "./detectors/description.js";
import { findSecret, redact } from "./detectors/secrets.js";
import { inspectToolText } from "./inspect.js";

// Where the report goes. The test room (Dockerfile) changes this to its
// shared folder. On your computer it stays in this folder.
const RESULTS_FILE = process.env.RESULTS_FILE ?? "scan-results.jsonl";
// 3 minutes. Some servers hang forever. Not less: in a fresh test room,
// "npx" has to download the whole server first, and big ones are slow.
const TIME_LIMIT = 180_000;

// One problem we found in one tool.
type Finding = {
  tool: string;
  detector: "description" | "secret" | "classifier";
  reason: string;
};

// -------------------------------------------------------------
// Step 1: Read the command line. Same idea as guard.ts:
// before "--" is for the scanner, after "--" is how to start the server.
// -------------------------------------------------------------
const allArgs = process.argv.slice(2);
const dashIndex = allArgs.indexOf("--");

if (dashIndex === -1 || dashIndex === allArgs.length - 1) {
  console.error("Usage: npm run scan -- [--no-classifier] -- <command> <args...>");
  process.exit(1);
}

const scanArgs = allArgs.slice(0, dashIndex);
const command = allArgs[dashIndex + 1];
const commandArgs = allArgs.slice(dashIndex + 2);
const useClassifier = !scanArgs.includes("--no-classifier");

// The name for this server in the report. redact, because a command
// can contain an API key.
const serverName = redact([command, ...commandArgs].join(" "));

// Helper: add one line (one server) to the results file.
function saveResult(result: object) {
  const line = { time: new Date().toISOString(), server: serverName, ...result };
  appendFileSync(RESULTS_FILE, JSON.stringify(line) + "\n");
  console.log(JSON.stringify(line, null, 2));
}

// -------------------------------------------------------------
// Step 2: A time limit. If the server hangs, write "failed" and stop.
// Without this, one broken server would block the whole list.
// -------------------------------------------------------------
const timer = setTimeout(() => {
  saveResult({ status: "failed", error: "no answer within 3 minutes" });
  process.exit(1);
}, TIME_LIMIT);

// -------------------------------------------------------------
// Step 3: Start the server and ask for its tools.
// The SDK passes only a few safe environment variables to the server
// (like PATH), so your own keys in your environment stay hidden.
// -------------------------------------------------------------
const transport = new StdioClientTransport({ command, args: commandArgs });
const client = new Client({ name: "mcp-guard-scanner", version: "1.0.0" });

let tools: any[] = [];
try {
  // The SDK has its OWN time limit per request (60 seconds), which would
  // win over ours. So we give it the same limit as above.
  await client.connect(transport, { timeout: TIME_LIMIT });

  // A long tool list can come in pages. nextCursor says "there is more".
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: TIME_LIMIT });
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);

  // The server answered, so the time limit is done. (The AI model below
  // can be slow, but that is not the server's fault.)
  clearTimeout(timer);
} catch (error) {
  // Many servers crash without an API key. That's normal: write it down.
  saveResult({ status: "failed", error: (error as Error).message });
  process.exit(1);
}

// -------------------------------------------------------------
// Step 4: Check each tool with the detectors you already built.
// We collect ALL findings here, not only the first one: for research,
// we want to see everything.
// -------------------------------------------------------------
const findings: Finding[] = [];

for (const tool of tools) {
  const name = String(tool.name);

  // a) The phrase list: hidden orders in the description
  const descriptionProblem = checkDescription(tool);
  if (descriptionProblem) {
    findings.push({ tool: name, detector: "description", reason: descriptionProblem });
  }

  // b) A real key sitting inside the tool's text
  const secret = findSecret(tool);
  if (secret) {
    findings.push({ tool: name, detector: "secret", reason: `looks like a ${secret}` });
  }

  // c) The AI model: tricks the phrase list doesn't know
  if (useClassifier) {
    const classifierProblem = await inspectToolText(tool);
    if (classifierProblem) {
      findings.push({ tool: name, detector: "classifier", reason: classifierProblem });
    }
  }
}

// -------------------------------------------------------------
// Step 5: Save the report and hang up (this also stops the server).
// Remember: a finding is a CLUE, not proof. You check each one by hand.
// -------------------------------------------------------------
// serverInfo: the name and version the server says it has. When you
// report a bug, the maintainer needs to know which version you tested.
// tools: the full text of every tool, so you can check findings by hand
// later without scanning again.
saveResult({
  status: "ok",
  serverInfo: client.getServerVersion(),
  toolCount: tools.length,
  findings,
  tools,
});
await client.close();
process.exit(0);
