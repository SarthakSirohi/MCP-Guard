// MCP Guard: put Guard in front of your servers, and take it away again
//
//   mcp-guard init   finds the MCP servers in the settings of Claude Code,
//                    Claude Desktop and Cursor, and puts Guard in front of them
//   mcp-guard undo   puts everything back
//
// A server in such a settings file looks like this:
//   "files": { "command": "npx", "args": ["-y", "some-server"] }
// and with Guard in front of it, like this:
//   "files": { "command": "node", "args": ["bin.js", "--env=", "--added-by-init", "--", "npx", "-y", "some-server"] }
//
// After "--env=" come the names (not the values) of the variables in the "env"
// of the server. Guard only passes those on, and a few harmless ones like PATH.
//
// So undo needs no memory: the old command is everything after "--". Changes
// that you made to the file in the meantime are kept.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { printable } from "./approve.js";
import { redact } from "./detectors/secrets.js";
import { homeFile, makeHomeFolder, writeWhole } from "./home.js";
import { loadPolicy } from "./policy.js";

const MARK = "--added-by-init";

type Server = { command?: unknown; args?: unknown; [key: string]: unknown };
type Start = { command: string; args: string[] }; // how to start Guard itself

export function isWrapped(server: Server): boolean {
  return Array.isArray(server.args) && server.args.includes(MARK) && server.args.includes("--");
}

const envNames = (server: Server) => Object.keys(server.env ?? {});

// Guard is already there. But maybe you added a variable since then. Returns undefined if it is up to date.
function update(server: Server): Server | undefined {
  const args = server.args as unknown[];
  const isOption = (arg: unknown) => typeof arg === "string" && arg.startsWith("--env=");
  const guardArgs = args.slice(0, args.indexOf("--"));
  const old = guardArgs.find(isOption) as string | undefined;
  const oldNames = old?.slice("--env=".length).split(",").filter(Boolean) ?? [];
  const option = "--env=" + [...new Set([...oldNames, ...envNames(server)])].join(",");
  if (option === old) return undefined;

  const others = guardArgs.filter((arg) => !isOption(arg) && arg !== MARK);
  return { ...server, args: [...others, option, MARK, ...args.slice(args.indexOf("--"))] };
}

// Returns the changed server, or undefined if there is nothing to do.
export function wrap(server: Server, guard: Start): Server | undefined {
  // No command = a server with a web address. Guard can't protect those yet.
  if (typeof server?.command !== "string") return undefined;
  if (isWrapped(server)) return update(server);
  const args = Array.isArray(server.args) ? server.args : [];
  return { ...server, command: guard.command, args: [...guard.args, "--env=" + envNames(server).join(","), MARK, "--", server.command, ...args] };
}

export function unwrap(server: Server): Server | undefined {
  if (!server || !isWrapped(server)) return undefined;
  const [command, ...args] = (server.args as unknown[]).slice((server.args as unknown[]).indexOf("--") + 1);
  return { ...server, command, args };
}

// Every list of servers in one settings file. Claude Code also keeps a list
// for each of your projects.
function serverLists(settings: any): Record<string, Server>[] {
  const projects = Object.values(settings?.projects ?? {}) as any[];
  return [settings, ...projects]
    .map((place) => place?.mcpServers)
    .filter((list) => typeof list === "object" && list !== null && !Array.isArray(list));
}

// Change every server in the settings. Returns the names of the changed ones.
export function changeServers(settings: any, change: (server: Server) => Server | undefined): string[] {
  const changed: string[] = [];
  for (const list of serverLists(settings)) {
    for (const [name, server] of Object.entries(list)) {
      const result = change(server);
      if (!result) continue;
      list[name] = result;
      changed.push(name);
    }
  }
  return changed;
}

// Where the apps keep their settings.
function settingsFiles(): { app: string; file: string }[] {
  const home = os.homedir();
  const files = [
    { app: "Claude Code", file: path.join(home, ".claude.json") },
    { app: "Cursor", file: path.join(home, ".cursor", "mcp.json") },
  ];
  const desktop = (folder: string) =>
    files.push({ app: "Claude Desktop", file: path.join(folder, "Claude", "claude_desktop_config.json") });

  if (process.platform === "darwin") {
    desktop(path.join(home, "Library", "Application Support"));
  } else if (process.platform === "win32") {
    desktop(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"));
    // The version from the Microsoft Store keeps its files somewhere else.
    const packages = path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Packages");
    if (fs.existsSync(packages)) {
      for (const name of fs.readdirSync(packages)) {
        if (/^(Anthropic)?Claude_/i.test(name)) desktop(path.join(packages, name, "LocalCache", "Roaming"));
      }
    }
  } else {
    desktop(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"));
  }
  return files.filter(({ file }) => fs.existsSync(file));
}

const DEFAULT_POLICY = `# Your MCP Guard rules. They count for every server behind Guard.
# After a change, restart your AI app.

# Tools that may never be called:
# tools:
#   deny: [write_file, delete_file]

# Tools that may only be called after you say yes:
#   ask: [move_file]

# The only folders that tools may touch:
# paths:
#   roots: ["C:/Users/you/projects"]

# Servers don't get your environment variables, because those can hold keys.
# Does a server need one? Add it to its "env" in your AI app, and run init again.
# Is there one that all your servers need? Then allow it here:
# env: [HTTPS_PROXY]

# What to do with suspicious answers and tools?
#   warn:  pass them along, with a warning (the default)
#   block: do not pass them along. Safer, but Guard is sometimes wrong.
onFlag: warn
`;

function readSettings(file: string) {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""); // some editors add an invisible mark
  return { text, settings: JSON.parse(text) };
}

function save(file: string, oldText: string, settings: object) {
  // A copy first. It is in your own folder, because settings can hold keys.
  const time = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = homeFile("backups", `${time}-${path.basename(file)}`);
  fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
  fs.writeFileSync(backup, oldText, { mode: 0o600 });

  // Keep the look of the file: the same spaces at the start of the lines.
  const indent = oldText.match(/^[ \t]+(?=")/m)?.[0] ?? 2;
  const real = fs.realpathSync(file); // the file can be a link to another place
  writeWhole(real, JSON.stringify(settings, null, indent) + (oldText.endsWith("\n") ? "\n" : ""), fs.statSync(real).mode);
}

async function sayYes(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    console.log("Nothing was changed. To say yes without a question, add --yes");
    return false;
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question(question + " [y/N] ");
  terminal.close();
  return /^y(es)?$/i.test(answer.trim());
}

// "init" found nothing to do. Say why, and what you can do now.
function nothingToProtect(guarded: number) {
  if (guarded > 0) {
    return "Guard is already in front of all your local servers. Did you add a new one? Then run this again: node bin.js init";
  }
  const folder = path.join(os.homedir(), "Documents");
  return `No local MCP servers were found, so there is nothing to protect yet.

What now?
  1. Add a server to Claude Code, Claude Desktop or Cursor. For example, one that
     lets Claude Code read the files in one folder (choose your own folder):
       claude mcp add --scope user files -- npx -y @modelcontextprotocol/server-filesystem "${folder}"
  2. Run this again: node bin.js init`;
}

const OPTIONS = ["--yes", "--no-classifier"];

export async function runInit(action: "init" | "undo", args: string[]): Promise<number> {
  const files: { app: string; file: string }[] = [];
  let policy: string | undefined;
  const rest = [...args];
  while (rest.length > 0) {
    const arg = rest.shift()!;
    if (arg === "--file" && rest[0]) files.push({ app: "Settings", file: path.resolve(rest.shift()!) });
    else if (arg === "--policy" && rest[0]) policy = path.resolve(rest.shift()!);
    else if (!OPTIONS.includes(arg)) {
      console.error(`Unknown option "${arg}". Usage: node bin.js ${action} [--yes] [--file settings.json]` + (action === "init" ? " [--policy file] [--no-classifier]" : ""));
      return 1;
    }
  }
  if (policy) loadPolicy(policy); // throws if something is wrong with it

  const bin = fileURLToPath(new URL("../bin.js", import.meta.url));
  // npx puts Guard in a temporary folder. Your settings would point to
  // nothing as soon as that folder is cleaned.
  if (action === "init" && /[\\/]_npx[\\/]/.test(bin)) {
    console.error("Download Guard first (see Install in the README), then run: node bin.js init");
    return 1;
  }
  makeHomeFolder();

  const noClassifier = args.includes("--no-classifier");
  const guard: Start = {
    command: process.execPath,
    args: [bin, ...(policy ? ["--policy", policy] : []), ...(noClassifier ? ["--no-classifier"] : [])],
  };
  const change = action === "init" ? (server: Server) => wrap(server, guard) : unwrap;

  // First only look, and show what would change.
  const todo: string[] = [];
  let guarded = 0; // already behind Guard
  let web = 0; // with a web address
  for (const { app, file } of files.length ? files : settingsFiles()) {
    try {
      const { settings } = readSettings(file);
      for (const server of serverLists(settings).flatMap((list) => Object.values(list))) {
        if (server && isWrapped(server)) guarded++;
        if (typeof server?.url === "string") web++;
      }
      const names = changeServers(settings, change);
      console.log(`${app} (${file}): ${names.length ? printable(redact(names.join(", "))) : "nothing to change"}`);
      if (names.length) todo.push(file);
    } catch (error) {
      console.log(`${app} (${file}): skipped, it could not be read: ${(error as Error).message}`);
    }
  }
  if (action === "init" && web > 0) {
    console.log(`Not protected: ${web} server${web > 1 ? "s" : ""} with a web address. Guard only works with local servers.`);
  }
  if (todo.length === 0) {
    console.log(action === "init" ? "\n" + nothingToProtect(guarded) : "Guard is not in front of any server.");
    return 0;
  }

  console.log("\nClose these apps first. Otherwise they can write their old settings back.");
  const question = action === "init" ? "Put Guard in front of these servers (or update it, if it is already there)?" : "Take Guard away from these servers?";
  if (!args.includes("--yes") && !(await sayYes(question))) return 0;

  for (const file of todo) {
    // Read again: the app may have changed the file since we looked.
    const { text, settings } = readSettings(file);
    changeServers(settings, change);
    save(file, text, settings);
    console.log("Changed: " + file);
  }
  console.log(`The old settings are saved in ${homeFile("backups")}`);

  if (action === "init") {
    if (!fs.existsSync(homeFile("policy.yaml"))) fs.writeFileSync(homeFile("policy.yaml"), DEFAULT_POLICY, { mode: 0o600 });
    console.log(`Your rules are in ${policy ?? homeFile("policy.yaml")}`);
    if (!noClassifier) {
      console.log("Getting the AI model ready (the first time, this downloads about 300 MB and takes a few minutes)...");
      try {
        const { loadClassifier } = await import("./detectors/classifier.js");
        await loadClassifier();
      } catch (error) {
        console.log(`That did not work: ${(error as Error).message}. Guard tries again when it starts.`);
      }
    }
    console.log("Done. Start your AI app again. To go back: node bin.js undo");
    console.log("A server now only gets the environment variables in its own settings. Does it need another one? Add it there, and run this again.");
    console.log("Will you add another server later? Then run node bin.js init again, or Guard does not protect it.");
  } else {
    console.log("Done. Start your AI app again.");
  }
  return 0;
}
