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
//   mcp-guard [--policy file] [--no-classifier] [--env=NAME,NAME] -- <command> <args...>
//
// Run it:   npm run inspect:guard

import * as fs from "node:fs";
import * as readline from "node:readline";
import { addWaiting, isApproved, readWaiting, removeWaiting } from "./approve.js";
import { askUser, canAsk, readAbilities, takeAnswer } from "./ask.js";
import { setAuditServer, writeAudit } from "./audit.js";
import { loadClassifier } from "./detectors/classifier.js";
import { checkPins, loadPins, pinKey, pinsFile } from "./detectors/pins.js";
import { findSecret, hideSecrets, redact } from "./detectors/secrets.js";
import { homeFile, homeFolder, makeHomeFolder, protectFile } from "./home.js";
import { blockedTools, listedTools, inspectAnswer, inspectToHost, inspectToolText, inspectToServer, inspectTool } from "./inspect.js";
import { classify } from "./messages.js";
import { addRequest, hostRequests, serverRequests, takeRequest } from "./pending.js";
import type { PendingRequest, RequestId, RequestMessage } from "./pending.js";
import { checkTool, loadPolicy } from "./policy.js";
import type { Policy } from "./policy.js";
import { blockedError, blockedReply } from "./reply.js";
import { killServer, serverEnvironment, startServer } from "./server-process.js";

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
  log("Usage: mcp-guard [--policy file] [--no-classifier] [--env=NAME,NAME] -- <command> <args...>");
  process.exit(1);
}

const guardArgs = allArgs.slice(0, dashIndex);
const command = allArgs[dashIndex + 1];
const commandArgs = allArgs.slice(dashIndex + 2);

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
  log(`could not read ${pinsFile()}: ${(error as Error).message}`);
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

// Step 2: Start the real server as our child process.
// It does not get all your environment variables, because there can be keys in
// them. It gets the few that every program needs (like PATH), the ones in its
// own settings ("init" writes their names after --env=), and the ones in your policy.
const envOption = guardArgs.find((arg) => arg.startsWith("--env="));
const envNames = [...(envOption?.slice("--env=".length).split(",").filter(Boolean) ?? []), ...(policy?.env ?? [])];
const serverEnv = serverEnvironment(envNames);
for (const name of envNames) {
  if (process.env[name] === undefined) log(`the server may have ${name}, but it is not set`);
}
log("the server gets these environment variables: " + Object.keys(serverEnv).join(", "));

log("starting: " + command + " " + commandArgs.join(" "));
const child = startServer(command, commandArgs, serverEnv);
const sendToHost = (msg: object) => process.stdout.write(JSON.stringify(msg) + "\n");
const sendToServer = (line: string) => child.stdin!.write(line + "\n");

// Turn a line of text into an object, or undefined if it is not valid JSON.
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

// Compare a list of tools with the pins. A long list comes in pages, and they
// belong together. So only the first page decides if new tools are trusted.
// (After it, the server has pins, and the next page would look "added later".)
let trustNewTools = false;

function comparePins(tools: any[], isNextPage: boolean): (string | undefined)[] {
  try {
    const { problems, trustNew } = checkPins(serverName, tools, isNextPage ? trustNewTools : undefined);
    trustNewTools = trustNew;
    return problems;
  } catch (error) {
    // We could not read or save the pins. Not sure = block.
    trustNewTools = false;
    return tools.map(() => "the pin could not be checked: " + (error as Error).message);
  }
}

// Take the bad tools out of a tools/list reply: the ones your policy denies,
// and the ones a detector catches. The AI model is sometimes wrong, so it
// only gives a warning, unless your policy says "onFlag: block".
async function checkToolList(reply: any, isNextPage: boolean) {
  if (!Array.isArray(reply.result.tools)) return reply; // not a normal list

  const pinProblems = comparePins(reply.result.tools, isNextPage);
  const waiting = readWaiting();
  const fineNow: string[] = []; // on the waiting list, but nothing is wrong anymore
  const tools = [];
  for (const [index, tool] of reply.result.tools.entries()) {
    const name = String(tool?.name);
    const report = (decision: "block" | "flag", reason: string) => {
      log(`ALERT: ${decision === "block" ? `tool "${name}" is blocked` : `the text of tool "${name}" is flagged`}: ${reason}. If you trust it, run this in the MCP-guard folder: node bin.js approve ${name}`);
      writeAudit({ dir: "toHost", method: "tools/list", tool: name, decision, reason });
      addWaiting(serverName, tool, reason, decision === "block");
    };

    // Your policy denies it: hide it. It has a pin now, so it does not look
    // "added later" when you change your policy.
    if (policy && checkTool(name, policy)) continue;

    const reason = inspectTool(tool, serverName, pinProblems[index]);
    if (reason) {
      report("block", reason);
      continue;
    }

    const flag = useClassifier && !isApproved(serverName, tool) ? await inspectToolText(tool) : undefined;
    if (flag) report(blockFlagged ? "block" : "flag", flag);
    else if (useClassifier && Object.hasOwn(waiting, pinKey(serverName, tool))) fineNow.push(pinKey(serverName, tool));
    if (flag && blockFlagged) {
      blockedTools.set(name, flag); // so calling it is blocked too
      continue;
    }
    tools.push(tool);
  }
  removeWaiting(fineNow);
  // Only now: before this, they were not checked. (The bad ones are in blockedTools.)
  for (const tool of reply.result.tools) listedTools.add(String(tool?.name));
  return { ...reply, result: { ...reply.result, tools } };
}

// "Ask me first". Nobody waits for this function: your answer comes in through
// the same loop as all the other messages, so the loop must go on.
async function askFirst(line: string, msg: RequestMessage) {
  const tool = String(msg.params?.name);
  const answer = canAsk() ? await askUser(msg.id, tool, msg.params?.arguments, serverName, sendToHost) : "can't ask";
  if (answer === "yes") {
    // Check it again: the tool can be blocked by now.
    const checked = await checkMessage(line, "toServer", true);
    if (checked !== undefined) sendToServer(checked);
    return;
  }

  const reason = {
    no: "the user did not allow this tool call",
    cancelled: "the app cancelled the call before the user answered",
    "can't ask": 'your policy says to ask you first, but this AI app can\'t show the question. To use this tool, take it out of "ask"',
  }[answer];
  log(`tool "${tool}" was not called: ${reason}`);
  writeAudit({ id: msg.id, dir: "toServer", method: msg.method, tool, decision: "block", reason });
  if (answer !== "cancelled") sendToHost(blockedReply(msg.id, reason)); // nobody waits for a cancelled call
}

// Check one message and record it. Returns the line to pass along, or
// undefined if it was blocked. Async, because the classifier takes time.
// "allowed" means: you said yes to this tool call.
async function checkMessage(line: string, dir: "toServer" | "toHost", allowed = false): Promise<string | undefined> {
  const msg = parseLine(line);
  const kind = classify(msg);
  const toServer = dir === "toServer";

  if (toServer) {
    if (takeAnswer(msg)) return undefined; // your answer to Guard's own question
    if ((msg as any)?.method === "initialize") readAbilities((msg as any).params);
  }

  // A reply going to the host answers a request the host sent.
  let request: PendingRequest | undefined;
  const { id } = (msg ?? {}) as { id?: RequestId };
  if ((kind === "success" || kind === "error") && id != null) {
    request = takeRequest(toServer ? serverRequests : hostRequests, id);
  }

  const result = toServer
    ? inspectToServer(msg, policy)
    : inspectToHost(msg, request !== undefined);

  if (result.action === "ask" && !allowed) {
    if (kind === "request") {
      askFirst(line, msg as RequestMessage).catch((error) => log("could not ask you: " + error.message));
      return undefined;
    }
    result.action = "block"; // a call without an id: nobody could get the answer
  }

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
      sendToHost(no((msg as RequestMessage).id, reason));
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

  // Take the secrets out of everything the server sends, so the AI can't
  // repeat them. (The id must stay the same, or the host can't match it.)
  const secret = toServer ? undefined : findSecret(msg);
  const hide = (reply: any) => JSON.stringify({ ...(hideSecrets(reply) as object), ...(id !== undefined && { id }) });
  if (secret) {
    flag = [flag, `it contained a secret (${secret}), which Guard hid`].filter(Boolean).join(", and ");
    log(`ALERT: a secret (${secret}) from the server was hidden`);
    if (!isToolList) line = hide(msg);
  }
  const decision = blocked ? "block" : flag ? "flag" : "forward";

  // Flagged, and not an answer: drop it. If it is a request from the server,
  // say "no" to the server.
  if (blocked && !request) {
    writeAudit({ id: id ?? undefined, dir, method: (msg as { method?: string }).method ?? "unknown", decision, reason: flag });
    if (kind === "request") sendToServer(JSON.stringify(blockedError(id!, flag!)));
    return undefined;
  }

  if (kind === "request") {
    const sent = addRequest(toServer ? hostRequests : serverRequests, msg as RequestMessage);

    // Write it down BEFORE it is passed along. If the server crashes and
    // never replies, the log still shows that this request was made.
    writeAudit({ event: "sent", id, dir, method: sent.method, tool: sent.toolName, decision, reason: allowed ? "the user said yes" : flag });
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
    if (isToolList) {
      const list = await checkToolList(msg, request.isNextPage ?? false);
      return secret ? hide(list) : JSON.stringify(list);
    }
  }

  return line;
}

// Step 3: Loop A. Host -> Guard -> server
// readline removes the "\n" from each line, so we add it back.
// "for await" finishes one line before it takes the next one, so the
// messages stay in order.
const hostLines = readline.createInterface({ input: process.stdin });

async function readHost() {
  for await (const line of hostLines) {
    const checked = await checkMessage(line, "toServer");
    if (checked !== undefined) sendToServer(checked);
  }
}
readHost();

// Step 4: Loop B. Server -> Guard -> host
const serverLines = readline.createInterface({ input: child.stdout! });

async function readServer() {
  for await (const line of serverLines) {
    const checked = await checkMessage(line, "toHost");
    if (checked !== undefined) {
      process.stdout.write(checked + "\n");
    }
  }
}
const serverDone = readServer();

// Step 5: Stop cleanly.

// The host hung up, or someone stops Guard. Close the server's stdin so it can
// finish and stop by itself. If it is still running after 1 second, stop it.
// (Not longer: most apps stop Guard itself after 2 seconds.)
let stopping = false;
function stopServer() {
  if (stopping) return;
  stopping = true;
  log("stopping the server");
  child.stdin!.end();
  setTimeout(() => killServer(child), 1000);
  setTimeout(() => killServer(child, true), 1700);
}
hostLines.on("close", stopServer);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stopServer);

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
child.stdin!.on("error", (error) => {
  log("could not write to the server: " + error.message);
});
