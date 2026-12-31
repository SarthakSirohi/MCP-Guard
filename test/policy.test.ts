// Tests for the policy engine: does Guard block the right things?
//
// Run with:   npm test

import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspectToServer } from "../src/inspect.js";
import { checkCall, checkPath, checkTool, loadPolicy, policySchema } from "../src/policy.js";

// A temporary playground:
//   demo/        the allowed folder
//   demo-evil/   NOT allowed, but the name starts the same
let base: string;
let root: string;
let evil: string;

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "guard-")));
  root = path.join(base, "demo");
  evil = path.join(base, "demo-evil");
  fs.mkdirSync(root);
  fs.mkdirSync(evil);
  fs.writeFileSync(path.join(root, "ok.txt"), "ok");
  fs.writeFileSync(path.join(evil, "secret.txt"), "secret");
  // "junction" is a folder link that needs no admin rights on Windows.
  fs.symlinkSync(evil, path.join(root, "link"), "junction");
  fs.symlinkSync(path.join(base, "missing"), path.join(root, "broken"), "junction");
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("tool rules", () => {
  it("deny wins over allow", () => {
    const policy = { tools: { allow: ["a", "b"], deny: ["b"] } };
    expect(checkTool("a", policy)).toBeUndefined();
    expect(checkTool("b", policy)).toContain("deny list");
    expect(checkTool("c", policy)).toContain("not on the allow list");
  });

  it("allows other tools when there is no allow list", () => {
    expect(checkTool("a", { tools: { deny: ["b"] } })).toBeUndefined();
  });

  it("blocks everything when the allow list is empty", () => {
    expect(checkTool("a", { tools: { allow: [] } })).toBeDefined();
  });
});

describe("path rules", () => {
  it("allows the root, files inside it, and new files", () => {
    expect(checkPath(root, [root])).toBeUndefined();
    expect(checkPath(path.join(root, "ok.txt"), [root])).toBeUndefined();
    expect(checkPath(path.join(root, "new", "file.txt"), [root])).toBeUndefined();
  });

  it("blocks ../../etc", () => {
    expect(checkPath(root + "/../../etc", [root])).toContain("outside");
  });

  it("blocks a symlink pointing outside", () => {
    expect(checkPath(path.join(root, "link", "secret.txt"), [root])).toContain("outside");
    expect(checkPath(path.join(root, "link", "new.txt"), [root])).toContain("outside");
  });

  it("blocks a broken symlink", () => {
    expect(checkPath(path.join(root, "broken"), [root])).toBeDefined();
  });

  it("blocks the prefix trap: demo-evil is not demo", () => {
    expect(checkPath(path.join(evil, "secret.txt"), [root])).toContain("outside");
  });

  it("blocks ~", () => {
    expect(checkPath("~/secret.txt", [root])).toBeDefined();
  });

  it("checks every path in a list", () => {
    const policy = policySchema.parse({ paths: { roots: [root] } });
    const good = path.join(root, "ok.txt");
    const bad = path.join(evil, "secret.txt");
    expect(checkCall({ name: "t", arguments: { paths: [good] } }, policy)).toBeUndefined();
    expect(checkCall({ name: "t", arguments: { paths: [good, bad] } }, policy)).toContain("outside");
    expect(checkCall({ name: "t", arguments: { path: { a: bad } } }, policy)).toBeDefined();
  });
});

// The folder rule must not depend on what a server calls its inputs.
describe("finding paths", () => {
  const check = (args: object, extra: object = {}) =>
    checkCall({ name: "t", arguments: args }, policySchema.parse({ paths: { roots: [root], ...extra } }));

  it("finds a path under any name, however deep", () => {
    const bad = path.join(evil, "secret.txt");
    const good = path.join(root, "ok.txt");
    for (const wrap of [
      (p: string) => ({ file_path: p }),
      (p: string) => ({ projectPath: p }),
      (p: string) => ({ anything: p }),
      (p: string) => ({ edits: [{ target: { where: p } }] }),
      (p: string) => ({ list: ["hello", p] }),
      (p: string) => ({ files: { [p]: "the new text" } }), // the name is the path
    ]) {
      expect(check(wrap(bad)), JSON.stringify(wrap(bad))).toContain("outside");
      expect(check(wrap(good)), JSON.stringify(wrap(good))).toBeUndefined();
    }
  });

  it("finds paths written in another way", () => {
    for (const value of ["../demo-evil/secret.txt", "a/../../../x", "~/x", "$HOME/x", "%APPDATA%\\x", pathToFileURL(evil).href, "/etc/passwd"]) {
      expect(check({ q: value }), value).toBeDefined();
    }
    expect(check({ file_name: "secret.txt" })).toContain("use a full path"); // it is relative to another folder
  });

  it("leaves normal text alone", () => {
    for (const value of ["hello", "a/b", "1/2 cup", "and/or", "// a comment", "~5 minutes", "$5/month", "wait...", "https://example.com/a", "/usr/bin\nis a folder"]) {
      expect(check({ text: value }), value).toBeUndefined();
    }
    expect(check({ file: "https://example.com/a.png" })).toBeUndefined();
    expect(check({ max_files: 5 })).toBeUndefined();
  });

  it("can be told to ignore an input", () => {
    expect(check({ route: "/users" })).toContain("outside");
    expect(check({ route: "/users" }, { ignore: ["route"] })).toBeUndefined();
  });

  it("checks files that are asked for as a resource", () => {
    const policy = policySchema.parse({ paths: { roots: [root] } });
    const read = (uri: unknown) => inspectToServer({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } }, policy).action;
    expect(read(pathToFileURL(path.join(root, "ok.txt")).href)).toBe("forward");
    expect(read(pathToFileURL(path.join(evil, "secret.txt")).href)).toBe("block");
    expect(read(pathToFileURL(root).href + "/%2e%2e/demo-evil/secret.txt")).toBe("block");
    expect(read("notes://today")).toBe("forward");
    expect(read(5)).toBe("block");
  });
});

describe("the policy file", () => {
  it("accepts the example", () => {
    expect(loadPolicy("policy.example.yaml").tools?.deny).toEqual(["write_file"]);
  });

  it("rejects a typo", () => {
    expect(policySchema.safeParse({ tools: { alow: ["echo"] } }).success).toBe(false);
  });
});

it("blocks messages it does not understand", () => {
  const strange = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "b" }, extra: 1 };
  expect(inspectToServer(strange, { tools: { deny: ["b"] } }).action).toBe("block");
});

// The policy, using the real Guard and the real echo server.
// Guard runs inside the temporary folder, and MCP_GUARD_HOME puts its audit.jsonl there too.
describe("the whole Guard", () => {
  let child: ChildProcess | undefined;

  afterAll(async () => {
    if (!child || child.exitCode !== null) return;
    const closed = new Promise((resolve) => child!.once("close", resolve));
    child.stdin!.end(); // hang up, and Guard stops the server too
    await closed;
  });

  it("refuses a denied tool, hides it, and records it", async () => {
    fs.writeFileSync(path.join(base, "policy.yaml"), "tools:\n  deny: [echo]\n");

    const tsx = path.resolve("node_modules/tsx/dist/cli.mjs");
    const guard = path.resolve("src/guard.ts");
    const server = path.resolve("examples/raw-echo-server.ts");
    child = spawn(
      process.execPath,
      [tsx, guard, "--policy", "policy.yaml", "--no-classifier", "--", process.execPath, tsx, server],
      { cwd: base, env: { ...process.env, MCP_GUARD_HOME: path.join(base, "home") }, stdio: ["pipe", "pipe", "ignore"] },
    );
    const replies = readline.createInterface({ input: child.stdout! })[Symbol.asyncIterator]();

    async function ask(id: number, method: string, params: object) {
      child!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      return JSON.parse((await replies.next()).value!);
    }

    await ask(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });

    const list = await ask(2, "tools/list", {});
    expect(list.result.tools).toEqual([]);

    const call = await ask(3, "tools/call", { name: "echo", arguments: { text: "hi" } });
    expect(call.id).toBe(3);
    expect(call.result.isError).toBe(true);
    expect(call.result.content[0].text).toBe('Blocked by MCP Guard: tool "echo" is on the deny list');

    const audit = fs.readFileSync(path.join(base, "home", "audit.jsonl"), "utf8").trim().split("\n");
    expect(JSON.parse(audit.at(-1)!)).toMatchObject({
      method: "tools/call",
      tool: "echo",
      decision: "block",
      reason: 'tool "echo" is on the deny list',
    });
  }, 30_000);
});
