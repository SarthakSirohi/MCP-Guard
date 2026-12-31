// MCP Guard: did this tool change after we trusted it?
//
// The first time we see a tool, we save its fingerprint (a "pin"). If it is
// different later, the server changed the tool behind our back ("rug pull").
// A tool that the server adds later is not trusted either.
//
// The change was OK? Run "mcp-guard approve <tool>" (see approve.ts).

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { homeFile, writeWhole } from "../home.js";

export const pinsFile = () => homeFile("pins.json");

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
export function withLock<T>(file: string, work: () => T): T {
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

export function readPins(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  return pinsSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

// Read the saved pins. Throws an error if the file is broken.
export function loadPins(file = pinsFile()): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  return withLock(file, () => readPins(file));
}

export const pinKey = (server: string, tool: any) => `${server} -> ${tool?.name}`;

// Step 3: Compare all the tools of one list with their pins.
// Returns for each tool the reason for blocking, or undefined if it is fine.
//
// "trustNew" says what to do with a tool that has no pin: pin it, or block it?
// Leave it out, and the answer is yes only if this server has no pins at all,
// so if we see it for the first time.
//
// The whole list is done under one lock. Otherwise a second Guard for the same
// server could see half of our pins, and think that the other half is new.
export function checkPins(server: string, tools: any[], trustNew?: boolean, file = pinsFile()) {
  return withLock(file, () => {
    const pins = readPins(file);
    const trust = trustNew ?? !Object.keys(pins).some((key) => key.startsWith(`${server} -> `));
    let added = false;

    const problems = tools.map((tool): string | undefined => {
      if (typeof tool !== "object" || tool === null) return "the tool is not valid";
      const key = pinKey(server, tool);
      const hash = hashTool(tool);
      if (Object.hasOwn(pins, key)) {
        return pins[key] === hash ? undefined : "the tool changed since it was pinned";
      }
      if (!trust) return "the server added this tool later";
      pins[key] = hash;
      added = true;
      return undefined;
    });

    if (added) writeWhole(file, JSON.stringify(pins, null, 2) + "\n");
    return { problems, trustNew: trust };
  });
}
