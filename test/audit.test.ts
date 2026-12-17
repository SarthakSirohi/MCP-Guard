// =============================================================
// Tests for the audit log: is every call written down, even when
// the server crashes before it replies?
//
// Run with:   npm test
// =============================================================

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

// A tiny server. It answers "good", and crashes when "crash" is called.
const SERVER = `
import * as readline from "node:readline";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, params } = JSON.parse(line);
  if (params.name === "crash") process.exit(3);
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { content: [] } }));
});
`;

let base: string; // a temporary folder, so audit.jsonl goes there

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "guard-")));
  fs.writeFileSync(path.join(base, "server.mjs"), SERVER);
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

it("logs a call before it is sent, so a crash still leaves a trace", async () => {
  const tsx = path.resolve("node_modules/tsx/dist/cli.mjs");
  const guard = path.resolve("src/guard.ts");
  const child = spawn(
    process.execPath,
    [tsx, guard, "--no-classifier", "--", process.execPath, "server.mjs"],
    { cwd: base, stdio: ["pipe", "ignore", "ignore"] },
  );
  const closed = new Promise((resolve) => child.once("close", resolve));

  for (const [id, name] of [[1, "good"], [2, "crash"]]) {
    const msg = { jsonrpc: "2.0", id, method: "tools/call", params: { name } };
    child.stdin.write(JSON.stringify(msg) + "\n");
  }
  expect(await closed).toBe(3); // Guard stops with the server's exit code

  const audit = fs.readFileSync(path.join(base, "audit.jsonl"), "utf8");
  const entries = audit.trim().split("\n").map((line) => JSON.parse(line));
  const events = (id: number) => entries.filter((e) => e.id === id).map((e) => e.event);

  expect(events(1)).toEqual(["sent", "finished"]);
  expect(events(2)).toEqual(["sent"]); // no reply ever came
  expect(new Set(entries.map((e) => e.session)).size).toBe(1); // one run, one session
}, 30_000);
