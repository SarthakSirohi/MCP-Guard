// =============================================================
// MCP Guard, Day 5: did this tool change after we trusted it?
// =============================================================
//
// The first time we see a tool, we save its fingerprint (a "pin").
// If the fingerprint is different later, the server changed the
// tool behind our back. This is called a "rug pull".
//
// The change was OK? Delete the tool's line from .mcp-guard/pins.json
// and restart Guard. The tool then gets a new pin.
// =============================================================

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";

// Created in the folder Guard was started from.
const PINS_FILE = path.join(".mcp-guard", "pins.json");

// One line per tool:   "server -> tool": "fingerprint"
const pinsSchema = z.record(z.string(), z.string());

// -------------------------------------------------------------
// Step 1: Canonical JSON. Sort the keys of every object, so
// {a, b} and {b, a} become exactly the same text.
// JSON.stringify calls our function for every value it meets.
// -------------------------------------------------------------
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner) => {
    if (typeof inner !== "object" || inner === null || Array.isArray(inner)) return inner;
    const sortedKeys = Object.keys(inner).sort();
    return Object.fromEntries(sortedKeys.map((key) => [key, inner[key]]));
  });
}

// -------------------------------------------------------------
// Step 2: The fingerprint. Change one letter and it is different.
// -------------------------------------------------------------
export function hashTool(tool: any): string {
  const { name, description, inputSchema } = tool;
  const text = canonicalJson({ name, description, inputSchema });
  return createHash("sha256").update(text).digest("hex");
}

// Read the saved pins. Throws an error if the file is broken.
export function loadPins(file = PINS_FILE): Record<string, string> {
  if (!fs.existsSync(file)) return {}; // first time: no pins yet
  return pinsSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

// -------------------------------------------------------------
// Step 3: Compare a tool with its pin, or pin it if it is new.
// Returns the reason for blocking, or undefined if it is fine.
// -------------------------------------------------------------
export function checkPin(server: string, tool: any, file = PINS_FILE): string | undefined {
  const pins = loadPins(file);
  const key = `${server} -> ${tool.name}`;
  const hash = hashTool(tool);

  if (Object.hasOwn(pins, key)) {
    return pins[key] === hash ? undefined : "the tool changed since it was pinned";
  }

  pins[key] = hash;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(pins, null, 2) + "\n");
  return undefined;
}
