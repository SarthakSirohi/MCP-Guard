// MCP Guard: the proxy with an AI classifier
//
// Guard sits in the middle, between the host and the real server:
//
//   Host (Claude Desktop)  <-->  Guard (this file)  <-->  Real server
//
// Guard checks each message (policy + detectors), records it, and passes
// it along, blocks it, or flags it (a warning, but still passed along).
//
// How to start it:
//   mcp-guard [--policy file] [--no-classifier] -- <command> <args...>
//
// Run it:   npm run inspect:guard

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as readline from "node:readline";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { setAuditServer, writeAudit } from "./audit.js";
import { loadClassifier } from "./detectors/classifier.js";
import { isKnownServer, loadPins, PINS_FILE } from "./detectors/pins.js";
import { redact } from "./detectors/secrets.js";
import { homeFile, homeFolder, makeHomeFolder, protectFile } from "./home.js";
import { blockedTools, listedTools, inspectAnswer, inspectToHost, inspectToolText, inspectToServer, inspectTool } from "./inspect.js";
import { classify } from "./messages.js";
import { addRequest, hostRequests, serverRequests, takeRequest } from "./pending.js";
import type { PendingRequest, RequestId, RequestMessage } from "./pending.js";
import { checkTool, loadPolicy } from "./policy.js";
import type { Policy } from "./policy.js";
import { blockedError, blockedReply } from "./reply.js";

// console.error writes to STDERR, so it never mixes with the
// protocol messages on STDOUT. Never use console.log in this file!
function log(message: string) {
  console.error("[guard] " + redact(message));
}

// Step 1: Read the command line.
// Everything BEFORE "--" is for Guard.
// Everything AFTER "--" is how to start the real server.
const allArgs = process.argv.slice(2); // skip "node" and "guard.ts"
const dashIndex = allArgs.indexOf("--"); // -1 means "not found"

if (dashIndex === -1 || dashIndex === allArgs.length - 1) {
  log("Usage: mcp-guard [--policy file] [--no-classifier] -- <command> <args...>");
  process.exit(1);
}

const guardArgs = allArgs.slice(0, dashIndex);
let command = allArgs[dashIndex + 1];
let commandArgs = allArgs.slice(dashIndex + 2);

// The name we use for this server in the pins file: how it is started, and in
// which folder, because "node server.js" is a different server in each project.
// redact, because a command can contain an API key.
const serverName = redact(`${[command, ...commandArgs].join(" ")} (in ${fs.realpathSync.native(".")})`);
setAuditServer(serverName);

// Guard's own folder, for the pins and the log.
try {
  makeHomeFolder();
} catch (error) {
  log(`could not make the folder ${homeFolder()}: ${(error as Error).message}`);
  process.exit(1);
}

// Load the rules: the file after --policy, or else policy.yaml in Guard's own
// folder. If the policy is broken, stop: running without rules while the user
// thinks they are protected would be worse.
let policy: Policy | undefined;
const policyIndex = guardArgs.indexOf("--policy");
const policyFile = policyIndex === -1 ? homeFile("policy.yaml") : guardArgs[policyIndex + 1];
if (!policyFile) {
  log("--policy needs a file name");
  process.exit(1);
}
if (policyIndex === -1 && !fs.existsSync(policyFile)) {
  log(`no policy (no --policy, and no ${policyFile}), so only the detectors are on`);
} else {
  protectFile(policyFile);
  try {
    policy = loadPolicy(policyFile);
    log("policy loaded: " + policyFile);
  } catch (error) {
    log("could not load the policy: " + (error as Error).message);
    process.exit(1);
  }
}

const blockFlagged = policy?.onFlag === "block";

// Same for the pins: a broken file means we can't see changes, so stop.
try {
  loadPins();
} catch (error) {
  log(`could not read ${PINS_FILE}: ${(error as Error).message}`);
  process.exit(1);
}

// Start loading the AI model now, but don't wait for it here. The first
// tool answer waits for it. If it can't load, stop, like with the policy.
const useClassifier = !guardArgs.includes("--no-classifier");
if (useClassifier) {
  log("loading the classifier (the first time, this downloads about 300 MB)");
  loadClassifier().then(
    () => log("classifier ready"),
    (error) => {
      log("could not load the classifier: " + error.message);
      log("to run without it, add --no-classifier");
      process.exit(1);
    },
  );
} else {
  log("the classifier is off");
}

// Step 2: The Windows problem.
// On Windows, "npx" is really a script called "npx.cmd". Node can
// only start .cmd files through a shell, so we turn the shell on.
// A shell splits text at spaces, so we put quotes around each argument.
// (Plain "npx" must stay unquoted, or Windows looks in the wrong folder.)
const isWindows = process.platform === "win32";
const isScript = command === "npx" || command === "npm" || command.endsWith(".cmd");
const useShell = isWindows && isScript;

if (useShell) {
  if (command.includes(" ")) {
    command = '"' + command + '"';
  }
  commandArgs = commandArgs.map((arg) => '"' + arg + '"');
}

// The server does not get all your environment variables, because there can be
// keys in them. It gets the few that every program needs (like PATH), and the
// ones that your policy names.
const serverEnv = getDefaultEnvironment();
for (const name of policy?.env ?? []) {
  const value = process.env[name];
  if (value === undefined) log(`your policy passes ${name} to the server, but it is not set`);
  else serverEnv[name] = value;
}
log("the server gets these environment variables: " + Object.keys(serverEnv).join(", "));

// Step 3: Start the real server as our child process.
// stdio is a list of three: [stdin, stdout, stderr]
//   "pipe"    = give Guard a pipe, so we can write to it / read from it
//   "inherit" = share Guard's own stderr, so the server's logs still show
log("starting: " + command + " " + commandArgs.join(" "));

const child = spawn(command, commandArgs, {
  stdio: ["pipe", "pipe", "inherit"],
  env: serverEnv,
  shell: useShell,
});

// Turn a line of text into an object, or undefined if it is not valid JSON.
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

// May a tool without a pin get one? Only in the first list of a server that
// we never saw before. After that, a new tool is a tool that was added later.
let trustNewTools = false;

function decideTrust() {
  try {
    trustNewTools = !isKnownServer(serverName);
  } catch {
    trustNewTools = false; // not sure = don't trust
  }
}

// Take the bad tools out of a tools/list reply: the ones a detector catches,
// and the ones your policy denies. The AI model is sometimes wrong, so it
// only gives a warning, unless your policy says "onFlag: block".
async function checkToolList(reply: any, isNextPage: boolean) {
  if (!Array.isArray(reply.result.tools)) return reply; // not a normal list

  // A long list comes in pages, and they belong together. So only the first
  // page decides. (After it, the server has pins and looks known.)
  if (!isNextPage) decideTrust();

  const tools = [];
  for (const tool of reply.result.tools) {
    const name = String(tool?.name);

    const reason = inspectTool(tool, serverName, trustNewTools);
    if (policy && checkTool(name, policy)) continue; // your policy denies it: hide it

    if (reason) {
      log(`ALERT: tool "${name}" is blocked: ${reason}`);
      writeAudit({ dir: "toHost", method: "tools/list", tool: name, decision: "block", reason });
      continue;
    }

    const flag = useClassifier ? await inspectToolText(tool) : undefined;
    if (flag) {
      log(`ALERT: the text of tool "${name}" is flagged: ${flag}`);
      writeAudit({ dir: "toHost", method: "tools/list", tool: name, decision: blockFlagged ? "block" : "flag", reason: flag });
      if (blockFlagged) {
        blockedTools.set(name, flag); // so calling it is blocked too
        continue;
      }
    }
    listedTools.add(name);
    tools.push(tool);
  }
  return { ...reply, result: { ...reply.result, tools } };
}

// Check one message and record it. Returns the line to pass along, or
// undefined if it was blocked. Async, because the classifier takes time.
async function checkMessage(line: string, dir: "toServer" | "toHost"): Promise<string | undefined> {
  const msg = parseLine(line);
  const kind = classify(msg);
  const toServer = dir === "toServer";

  // A reply going to the host answers a request the host sent.
  let request: PendingRequest | undefined;
  const { id } = (msg ?? {}) as { id?: RequestId };
  if ((kind === "success" || kind === "error") && id != null) {
    request = takeRequest(toServer ? serverRequests : hostRequests, id);
  }

  const result = toServer
    ? inspectToServer(msg, policy)
    : inspectToHost(msg, request !== undefined);

  // Blocked: record it, say "no" to the host, and don't pass it along.
  if (result.action === "block") {
    const reason = result.reason ?? "not allowed";
    const { method, params } = (msg ?? {}) as { method?: unknown; params?: { name?: unknown } };
    writeAudit({
      id: kind === "request" ? id : undefined,
      dir,
      method: typeof method === "string" ? method : "unknown",
      tool: typeof params?.name === "string" ? params.name : undefined,
      decision: "block",
      reason,
    });

    // Only a request waits for a reply. A notification does not.
    if (toServer && kind === "request") {
      const no = method === "tools/call" ? blockedReply : blockedError;
      process.stdout.write(JSON.stringify(no((msg as RequestMessage).id, reason)) + "\n");
    }
    return undefined;
  }

  const ms = request && Date.now() - request.startedAt; // before the classifier adds its own time

  // Anything the server sends can reach the AI, so the model reads it.
  // Not here: a tool list (checkToolList reads it) and notifications.
  let flag: string | undefined;
  const isToolList = !toServer && kind === "success" && request?.method === "tools/list";
  if (useClassifier && !toServer && kind !== "notification" && !isToolList) {
    const { result, error, params, method } = msg as any;
    flag = await inspectAnswer(result ?? error ?? params ?? {});
    const what = request?.toolName ? `answer of tool "${request.toolName}"` : `"${request?.method ?? method ?? kind}" message`;
    if (flag) log(`ALERT: the ${what} is flagged: ${flag}`);
  }
  const blocked = flag !== undefined && blockFlagged;
  const decision = blocked ? "block" : flag ? "flag" : "forward";

  // Flagged, and not an answer: drop it. If it is a request from the server,
  // say "no" to the server.
  if (blocked && !request) {
    writeAudit({ id: id ?? undefined, dir, method: (msg as { method?: string }).method ?? "unknown", decision, reason: flag });
    if (kind === "request") child.stdin.write(JSON.stringify(blockedError(id!, flag!)) + "\n");
    return undefined;
  }

  if (kind === "request") {
    const sent = addRequest(toServer ? hostRequests : serverRequests, msg as RequestMessage);

    // Write it down BEFORE it is passed along. If the server crashes and
    // never replies, the log still shows that this request was made.
    writeAudit({ event: "sent", id, dir, method: sent.method, tool: sent.toolName, decision, reason: flag });
  }

  // The server says its tools changed. The host will ask for the list
  // again, and checkToolList compares the new tools with their pins.
  if (!toServer && kind === "notification") {
    const { method } = msg as { method: string };
    if (method === "notifications/tools/list_changed") {
      log("the server says its tools changed");
      writeAudit({ dir, method, decision: "forward" });
    }
  }

  if (request) {
    writeAudit({
      event: "finished",
      id,
      dir: toServer ? "toHost" : "toServer", // the way the REQUEST went
      method: request.method,
      tool: request.toolName,
      decision,
      reason: flag,
      ms,
    });

    // A flagged answer: say "no" to the host.
    if (blocked) {
      const no = request.method === "tools/call" ? blockedReply : blockedError;
      return JSON.stringify(no(id!, flag!));
    }
    if (isToolList) return JSON.stringify(await checkToolList(msg, request.isNextPage ?? false));
  }

  return line;
}

// Step 4: Loop A. Host -> Guard -> server
// readline removes the "\n" from each line, so we add it back.
// "for await" finishes one line before it takes the next one, so the
// messages stay in order.
const hostLines = readline.createInterface({ input: process.stdin });

async function readHost() {
  for await (const line of hostLines) {
    const checked = await checkMessage(line, "toServer");
    if (checked !== undefined) {
      child.stdin.write(checked + "\n");
    }
  }
}
readHost();

// Step 5: Loop B. Server -> Guard -> host
const serverLines = readline.createInterface({ input: child.stdout });

async function readServer() {
  for await (const line of serverLines) {
    const checked = await checkMessage(line, "toHost");
    if (checked !== undefined) {
      process.stdout.write(checked + "\n");
    }
  }
}
const serverDone = readServer();

// Step 6: Stop cleanly.

// The host hung up. Close the server's stdin so it can finish and
// stop by itself. If it is still running after 2 seconds, kill it.
hostLines.on("close", () => {
  log("host disconnected, stopping the server");
  child.stdin.end();
  setTimeout(() => child.kill(), 2000);
});

// The server stopped. Finish checking its last answers, then stop too,
// with the same exit code (null if the server was killed, so 1 instead).
child.on("close", async (code) => {
  await serverDone;
  log("server stopped with code " + code);
  process.exit(code ?? 1);
});

// The server could not be started at all (for example, a typo).
child.on("error", (error) => {
  log("could not start the server: " + error.message);
  process.exit(1);
});

// We tried to write to a server that has already stopped.
child.stdin.on("error", (error) => {
  log("could not write to the server: " + error.message);
});
