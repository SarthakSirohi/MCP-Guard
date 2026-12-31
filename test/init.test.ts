// Tests for "init" and "undo".
//
// Run with:   npm test

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const CLI = path.resolve("bin.js");
const makeFolder = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "guard-")));
const removeFolder = (folder: string) => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

let home: string;
let file: string;
beforeEach(() => {
  home = makeFolder();
  file = path.join(home, "settings.json");
}, 60_000);
afterEach(() => removeFolder(home));

const run = (...args: string[]) =>
  spawnSync(process.execPath, [CLI, ...args, "--file", file], {
    env: { ...process.env, MCP_GUARD_HOME: path.join(home, "guard") },
    encoding: "utf8",
  });

const settings = {
  theme: "dark",
  mcpServers: {
    files: { type: "stdio", command: "npx", args: ["-y", "some-server", "--", "x"], env: { KEY: "abc" } },
    web: { type: "http", url: "https://example.com/mcp" },
  },
  projects: { "C:/work": { mcpServers: { db: { command: "node" } } }, "C:/empty": {} },
};

it("puts Guard in front of every local server, and undo puts it back", () => {
  const before = JSON.stringify(settings, null, 4) + "\n";
  fs.writeFileSync(file, before);
  expect(run("init", "--yes", "--no-classifier").status).toBe(0);

  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  expect(after.mcpServers.files).toEqual({
    ...settings.mcpServers.files,
    command: process.execPath,
    args: [CLI, "--no-classifier", "--env=KEY", "--added-by-init", "--", "npx", "-y", "some-server", "--", "x"],
  });
  expect(after.mcpServers.web).toEqual(settings.mcpServers.web); // Guard can't protect this one
  expect(after.projects["C:/work"].mcpServers.db.args.slice(-2)).toEqual(["--", "node"]);
  expect(fs.existsSync(path.join(home, "guard", "policy.yaml"))).toBe(true);
  const [backup] = fs.readdirSync(path.join(home, "guard", "backups"));
  expect(fs.readFileSync(path.join(home, "guard", "backups", backup), "utf8")).toBe(before);

  const again = run("init", "--yes", "--no-classifier").stdout; // not twice
  expect(again).toContain("nothing to change");
  expect(again).toContain("already in front of all your local servers");

  expect(run("undo", "--yes").status).toBe(0);
  const back = JSON.parse(fs.readFileSync(file, "utf8"));
  expect(back.mcpServers).toEqual(settings.mcpServers);
  expect(back.projects["C:/work"].mcpServers.db).toEqual({ command: "node", args: [] });
}, 60_000);

it("says what to do when there is nothing to protect", () => {
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { web: settings.mcpServers.web } }));
  const { status, stdout } = run("init", "--yes", "--no-classifier");
  expect(status).toBe(0);
  expect(stdout).toContain("Not protected: 1 server with a web address");
  expect(stdout).toContain("claude mcp add");
  expect(stdout).toContain("Run this again: node bin.js init");
}, 60_000);

it("says that a server you add later needs init again", () => {
  fs.writeFileSync(file, JSON.stringify(settings));
  expect(run("init", "--yes", "--no-classifier").stdout).toContain("run node bin.js init again");
}, 60_000);

it("changes nothing without a yes, or if the file is broken", () => {
  fs.writeFileSync(file, JSON.stringify(settings));
  expect(run("init").stdout).toContain("Nothing was changed");
  expect(fs.readFileSync(file, "utf8")).toBe(JSON.stringify(settings));

  fs.writeFileSync(file, "{ oops");
  expect(run("init", "--yes").stdout).toContain("skipped");
  expect(fs.readFileSync(file, "utf8")).toBe("{ oops");
}, 60_000);

it("adds the names of the variables when you run it again", () => {
  const guard = [CLI, "--policy", "my.yaml", "--added-by-init", "--", "npx", "x"];
  const server = { command: process.execPath, args: guard, env: { KEY: "abc" } };
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { files: server } }));
  const args = () => JSON.parse(fs.readFileSync(file, "utf8")).mcpServers.files.args;

  run("init", "--yes", "--no-classifier");
  expect(args()).toEqual([CLI, "--policy", "my.yaml", "--env=KEY", "--added-by-init", "--", "npx", "x"]);
  expect(run("init", "--yes", "--no-classifier").stdout).toContain("nothing to change");

  const settings = JSON.parse(fs.readFileSync(file, "utf8"));
  settings.mcpServers.files.env.OTHER = "def";
  fs.writeFileSync(file, JSON.stringify(settings));
  run("init", "--yes", "--no-classifier");
  expect(args()).toContain("--env=KEY,OTHER");
  run("undo", "--yes");
  expect(args()).toEqual(["x"]);
}, 60_000);
