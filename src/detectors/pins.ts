// MCP Guard: did this tool change after we trusted it?
//
// The first time we see a SERVER, we save the fingerprint (a "pin") of each of
// its tools. If one is different later, the server changed the tool behind our
// back ("rug pull"). If there is a tool without a pin later, the server added it.
//
// The change was OK? Delete ALL lines of that server from
// ~/.mcp-guard/pins.json and restart Guard. Its tools then get new pins.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { homeFile } from "../home.js";

export const PINS_FILE = homeFile("pins.json");

// One line per tool:   "server -> tool": "fingerprint"
const pinsSchema = z.record(z.string(), z.string());

// Step 1: Canonical JSON. Sort the keys of every object, so
// {a, b} and {b, a} become exactly the same text.
// JSON.stringify calls our function for every value it meets.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner) => {
    if (typeof inner !== "object" || inner === null || Array.isArray(inner)) return inner;
    const sortedKeys = Object.keys(inner).sort();
    return Object.fromEntries(sortedKeys.map((key) => [key, inner[key]]));
  });
}

// Step 2: The fingerprint. Change one letter and it is different.
export function hashTool(tool: any): string {
  const { name, title, description, inputSchema, outputSchema, annotations } = tool;
  const text = canonicalJson({ name, title, description, inputSchema, outputSchema, annotations });
  return createHash("sha256").update(text).digest("hex");
}

// Several Guards can share one pins file. If two change it at the same moment,
// one of them loses its pin. So each Guard first makes a "lock" folder: only
// one can succeed, and the others wait until it is gone.
function withLock<T>(file: string, work: () => T): T {
  const lock = file + ".lock";
  fs.mkdirSync(path.dirname(file), { recursive: true });

  const giveUpAt = Date.now() + 30_000;
  while (true) {
    try {
      fs.mkdirSync(lock);
      break; // it is our turn
    } catch (error) {
      // EEXIST = another Guard has it. Windows can also say EPERM for a moment.
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "EEXIST" && code !== "EPERM") throw error;

      // Saving takes a moment. A lock of 5 seconds old = that Guard crashed.
      const madeAt = fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
      if (Date.now() - madeAt > 5000 || Date.now() > giveUpAt) throw new Error(`the pins file is locked. If no other Guard is running, delete ${lock}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); // sleep 10 ms
    }
  }

  try {
    return work();
  } finally {
    fs.rmdirSync(lock);
  }
}

function readPins(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  return pinsSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

// Read the saved pins. Throws an error if the file is broken.
export function loadPins(file = PINS_FILE): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  return withLock(file, () => readPins(file));
}

// Did we see this server before? Then at least one of its tools has a pin.
export function isKnownServer(server: string, file = PINS_FILE): boolean {
  return Object.keys(loadPins(file)).some((key) => key.startsWith(`${server} -> `));
}

// Step 3: Compare a tool with its pin.
// trustNew: is it OK that this tool has no pin yet? Only the first time we see
// the server. Returns the reason for blocking, or undefined if it is fine.
export function checkPin(server: string, tool: any, trustNew: boolean, file = PINS_FILE): string | undefined {
  const key = `${server} -> ${tool.name}`;
  const hash = hashTool(tool);

  return withLock(file, () => {
    const pins = readPins(file);
    if (Object.hasOwn(pins, key)) {
      return pins[key] === hash ? undefined : "the tool changed since it was pinned";
    }

    if (!trustNew) return "the server added this tool later";

    pins[key] = hash;
    fs.writeFileSync(file, JSON.stringify(pins, null, 2) + "\n");
    return undefined;
  });
}
