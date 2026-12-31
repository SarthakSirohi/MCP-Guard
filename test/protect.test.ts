// Tests for 3 protections, using the real Guard:
//   1. tools that were added later, or that are not in the list
//   2. Guard's own files
//   3. your environment variables
//
// Run with:   npm test

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { afterAll, beforeAll, expect, it } from "vitest";
import { protectFile, touchesOwnFiles } from "../src/home.js";

// A tiny server. Its tool list is in tools.json, so a test can change it.
// "page 2" of the list only exists if there is a tools2.json.
// "show_env" answers with the environment variables that the server got.
const SERVER = `
import * as fs from "node:fs";
import * as readline from "node:readline";
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8")).map((name) => ({ name, description: "Adds" }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  let result = { content: [{ type: "text", text: "reached " + params?.name }] };
  if (params?.name === "show_env") result = { content: [{ type: "text", text: JSON.stringify(process.env) }] };
  if (method === "tools/list") {
    result = { tools: read(params?.cursor ? "tools2.json" : "tools.json") };
    if (!params?.cursor && fs.existsSync("tools2.json")) result.nextCursor = "2";
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`;

let base: string; // a temporary folder

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "guard-")));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// Make a project folder, with Guard's own folder inside "home".
function makeProject(name: string, tools: string[]) {
  const dir = path.join(base, name);
  fs.mkdirSync(path.join(dir, "home"), { recursive: true });
  fs.writeFileSync(path.join(dir, "server.mjs"), SERVER);
  fs.writeFileSync(path.join(dir, "tools.json"), JSON.stringify(tools));
  return dir;
}

// Start Guard, let "work" ask questions, and stop it again.
async function withGuard(dir: string, guardArgs: string[], work: (ask: (method: string, params?: object) => Promise<any>) => Promise<void>) {
  const args = [path.resolve("node_modules/tsx/dist/cli.mjs"), path.resolve("src/guard.ts"), "--no-classifier", ...guardArgs];
  const child = spawn(process.execPath, [...args, "--", process.execPath, "server.mjs"], {
    cwd: dir,
    env: { ...process.env, MCP_GUARD_HOME: path.join(dir, "home"), MY_SECRET: "tiger", MY_KEY: "panda" },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  try {
    await work(async (method, params = {}) => {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
      return JSON.parse((await lines.next()).value!);
    });
  } finally {
    child.stdin.end();
    await closed;
  }
}

const names = (reply: any) => reply.result.tools.map((tool: any) => tool.name);
const text = (reply: any) => reply.result.content[0].text;

it("blocks a tool that was added later, also after a restart", async () => {
  const dir = makeProject("added", ["a", "denied"]);
  const setTools = (tools: string[]) => fs.writeFileSync(path.join(dir, "tools.json"), JSON.stringify(tools));
  fs.writeFileSync(path.join(dir, "home", "policy.yaml"), "tools:\n  deny: [denied]\n"); // found without --policy

  await withGuard(dir, [], async (ask) => {
    expect(text(await ask("tools/call", { name: "a" }))).toContain("not in the server's tool list"); // no list yet
    expect(names(await ask("tools/list"))).toEqual(["a"]);
    expect(text(await ask("tools/call", { name: "a" }))).toBe("reached a");
    expect(text(await ask("tools/call", { name: "secret_tool" }))).toContain("not in the server's tool list");

    setTools(["a", "denied", "b"]);
    expect(names(await ask("tools/list"))).toEqual(["a"]);
    expect(text(await ask("tools/call", { name: "b" }))).toContain("added this tool later");
  });

  // You take "denied" off the deny list. It was there from the start, so it is not new.
  fs.writeFileSync(path.join(dir, "home", "policy.yaml"), "tools: {}\n");
  await withGuard(dir, [], async (ask) => {
    expect(names(await ask("tools/list"))).toEqual(["a", "denied"]);
  });
}, 60_000);

it("trusts every page of the first list, but no new tool on a later page", async () => {
  const dir = makeProject("pages", ["a"]);
  fs.writeFileSync(path.join(dir, "tools2.json"), '["b"]');

  await withGuard(dir, [], async (ask) => {
    expect(names(await ask("tools/list"))).toEqual(["a"]);
    expect(names(await ask("tools/list", { cursor: "2" }))).toEqual(["b"]);

    fs.writeFileSync(path.join(dir, "tools2.json"), '["b", "c"]');
    expect(names(await ask("tools/list"))).toEqual(["a"]);
    expect(names(await ask("tools/list", { cursor: "2" }))).toEqual(["b"]);
  });
}, 60_000);

it("keeps requests away from Guard's own files", async () => {
  const dir = makeProject("own-files", ["a"]);
  fs.writeFileSync(path.join(dir, "rules.yaml"), 'paths:\n  roots: ["."]\n');
  fs.symlinkSync(path.join(dir, "home"), path.join(dir, "shortcut"), "junction");

  await withGuard(dir, ["--policy", "rules.yaml"], async (ask) => {
    await ask("tools/list");
    const call = async (args: object) => text(await ask("tools/call", { name: "a", arguments: args }));

    for (const args of [
      { path: "home/pins.json" },
      { path: "rules.yaml" },
      { file: "./x/../rules.yaml" }, // under any name
      { edits: [{ target: path.join(dir, "rules.yaml") }] }, // and however deep
      { path: "shortcut/pins.json" }, // a symlink
      { command: `del ${path.join(dir, "home")}` }, // inside a longer text
      { path: "~/.mcp-guard/pins.json" },
    ]) {
      expect(await call(args), JSON.stringify(args)).toContain("Blocked by MCP Guard");
    }
    expect(await call({ path: "notes.txt", text: "Read the rules, and guard the home." })).toBe("reached a");

    // Not a tool call, so the "no" is a normal error.
    const uri = "file:///C:/Users/me/%2Emcp-guard/audit.jsonl";
    expect((await ask("resources/read", { uri })).error.message).toContain("Guard's own files");
  });
}, 60_000);

it("does not mistake normal texts for Guard's own files", () => {
  const file = path.join(base, "my-rules.yaml");
  fs.writeFileSync(file, "");
  protectFile(file);
  expect(touchesOwnFiles(file)).toBe(true);
  expect(touchesOwnFiles(file.toUpperCase().replaceAll("\\", "/"))).toBe(true);
  for (const fine of ["", "hello", "100%", "a\nb", "a\0b", base, "https://github.com/SarthakSirohi/MCP-Guard", "//evil.example/share/x"]) {
    expect(touchesOwnFiles(fine), JSON.stringify(fine)).toBe(false);
  }
});

it("passes only safe environment variables, and the ones in the policy", async () => {
  const dir = makeProject("env", ["show_env"]);
  fs.writeFileSync(path.join(dir, "rules.yaml"), "env: [MY_KEY, NOT_SET]\n");

  await withGuard(dir, ["--policy", "rules.yaml"], async (ask) => {
    await ask("tools/list");
    const env = JSON.parse(text(await ask("tools/call", { name: "show_env" })));
    expect(env.MY_KEY).toBe("panda");
    expect(env).not.toHaveProperty("MY_SECRET");
    expect(env).not.toHaveProperty("NOT_SET");
    expect(Object.keys(env).map((name) => name.toUpperCase())).toContain("PATH");
  });
}, 60_000);
