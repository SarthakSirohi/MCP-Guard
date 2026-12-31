// The "mcp-guard" command: which part of Guard do you want?

import { approve, printable, readWaiting } from "./approve.js";
import { runInit } from "./init.js";

const HELP = `MCP Guard: a guard between your AI app and its MCP servers

  node bin.js init             put Guard in front of your servers
                               (run it again after you add a server)
  node bin.js undo             take it away again
  node bin.js approve          show the tools that are blocked or have a warning
  node bin.js approve <tool>   allow this tool, exactly as it is now

  node bin.js [--policy file] [--no-classifier] [--env=NAME,NAME] -- <command> <args...>
                               start one server behind Guard. Your AI app does
                               this for you after "init".
`;

const [name, ...args] = process.argv.slice(2);

function runApprove(tool: string | undefined): number {
  if (tool) {
    const keys = approve(tool);
    for (const key of keys) console.log("Approved: " + printable(key));
    if (keys.length) console.log("Restart your AI app to use it.");
    else console.log(`No tool "${tool}" is waiting. To see the list: node bin.js approve`);
    return keys.length ? 0 : 1;
  }

  const waiting = Object.entries(readWaiting());
  for (const [key, { tool, reason, description, blocked }] of waiting) {
    const state = blocked ? "BLOCKED" : "WARNING ONLY, it works";
    console.log(printable(`${tool} (${state})\n  server and tool: ${key}\n  why: ${reason}\n  its description now: ${description}\n`));
  }
  console.log(waiting.length ? "Read each description. If you trust the tool: node bin.js approve <tool>" : "No tools are waiting.");
  return 0;
}

try {
  if (name === undefined || name === "help" || name === "--help") console.log(HELP);
  else if (name === "init" || name === "undo") process.exitCode = await runInit(name, args);
  else if (name === "approve") process.exitCode = runApprove(args[0]);
  else if (name.startsWith("--")) await import("./guard.js");
  else {
    console.error(`Unknown command "${name}".\n\n${HELP}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error("mcp-guard: " + (error as Error).message);
  process.exitCode = 1;
}
