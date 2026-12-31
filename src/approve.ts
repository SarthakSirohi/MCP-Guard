// MCP Guard: "I looked at this tool, and it is fine"
//
// Guard can be wrong, and an honest server can change a tool in an update.
// So every tool that Guard blocks or warns about goes on a waiting list.
// "mcp-guard approve <tool>" takes it off the list, and Guard lets it through.
//
// An approval is for ONE exact text (its fingerprint). If the server changes
// the tool again, Guard blocks it again.

import * as fs from "node:fs";
import { z } from "zod";
import { hashTool, pinKey, pinsFile, readPins, withLock } from "./detectors/pins.js";
import { homeFile, writeWhole } from "./home.js";

const approvedFile = () => homeFile("approved.json"); // "server -> tool": "fingerprint"
const waitingFile = () => homeFile("waiting.json");

const waitingSchema = z.record(
  z.string(),
  // "blocked: false" = the tool works, Guard only warned about it.
  // MCP-guard Production uses the same file. Its older lists do not have this field.
  z.object({ tool: z.string(), hash: z.string(), reason: z.string(), description: z.string(), blocked: z.boolean().optional() }),
);
export type WaitingList = z.infer<typeof waitingSchema>;

const save = (file: string, value: object) => writeWhole(file, JSON.stringify(value, null, 2) + "\n");

export function isApproved(server: string, tool: any): boolean {
  if (!fs.existsSync(approvedFile())) return false;
  const approved = withLock(pinsFile(), () => readPins(approvedFile()));
  const key = pinKey(server, tool);
  return Object.hasOwn(approved, key) && approved[key] === hashTool(tool);
}

export function readWaiting(): WaitingList {
  try {
    return waitingSchema.parse(JSON.parse(fs.readFileSync(waitingFile(), "utf8")));
  } catch {
    return {}; // no list yet, or a broken one. It only helps you to approve.
  }
}

// Put a tool on the waiting list.
export function addWaiting(server: string, tool: any, reason: string, blocked: boolean) {
  try {
    withLock(pinsFile(), () => {
      // A bad server could send endless tools, so keep only the last 500.
      const others = Object.entries(readWaiting()).filter(([key]) => key !== pinKey(server, tool)).slice(-499);
      const description = String(tool?.description ?? "").slice(0, 2000);
      const entry = { tool: String(tool?.name), hash: hashTool(tool), reason, description, blocked };
      save(waitingFile(), Object.fromEntries([...others, [pinKey(server, tool), entry]]));
    });
  } catch {
    // The tool is blocked anyway. Only "approve" won't know about it.
  }
}

// These tools are fine now (the server or Guard was updated), so they do not
// have to wait anymore.
export function removeWaiting(keys: string[]) {
  if (keys.length === 0) return;
  try {
    withLock(pinsFile(), () => {
      const waiting = readWaiting();
      for (const key of keys) delete waiting[key];
      save(waitingFile(), waiting);
    });
  } catch {
    // Then they stay on the list. That does no harm.
  }
}

// Approve every waiting tool with this name. Returns their keys.
export function approve(name: string): string[] {
  return withLock(pinsFile(), () => {
    const waiting = readWaiting();
    const keys = Object.keys(waiting).filter((key) => key === name || waiting[key].tool === name);
    if (keys.length === 0) return [];

    const approved = fs.existsSync(approvedFile()) ? readPins(approvedFile()) : {};
    const pins = readPins(pinsFile());
    for (const key of keys) {
      approved[key] = pins[key] = waiting[key].hash;
      delete waiting[key];
    }
    save(approvedFile(), approved);
    save(pinsFile(), pins);
    save(waitingFile(), waiting);
    return keys;
  });
}

// Text from a server can contain codes that change your screen, or characters
// that you can't see. Show them instead: "\u{200b}".
export function printable(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, (char) => (char === "\n" ? char : `\\u{${char.codePointAt(0)!.toString(16)}}`));
}
