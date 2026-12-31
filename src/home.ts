// MCP Guard: where Guard keeps its own files
//
// Everything goes into ONE folder for each user (~/.mcp-guard), and not into
// the folder Guard was started from. Some apps start it in a folder where it
// may not write, and then it could not save anything.
//
//   pins.json      the fingerprint of every tool (see detectors/pins.ts)
//   audit.jsonl    the log
//   policy.yaml    your rules, used when there is no --policy
//   approved.json  the tools that you approved (see approve.ts)
//   waiting.json   the tools that wait for your approval
//   backups/       copies of the settings that "mcp-guard init" changed

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isInside, realLocation } from "./policy.js";

export function homeFolder(): string {
  return process.env.MCP_GUARD_HOME ?? path.join(os.homedir(), ".mcp-guard");
}

export function homeFile(...names: string[]): string {
  return path.join(homeFolder(), ...names);
}

// Throws an error if the folder can't be made or can't be written to.
export function makeHomeFolder() {
  // 0o700 = only you may look inside (on Windows, your user folder does this)
  fs.mkdirSync(homeFolder(), { recursive: true, mode: 0o700 });
  fs.accessSync(homeFolder(), fs.constants.W_OK);
}

// Write a file in one go: first a copy next to it, then swap. If the computer
// stops halfway, the old file is still complete.
export function writeWhole(file: string, text: string, mode = 0o600) {
  const copy = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(copy, text, { mode });
    fs.renameSync(copy, file);
  } catch (error) {
    fs.rmSync(copy, { force: true });
    throw error;
  }
}

// Guard's own files. If a tool could change them, it could turn Guard off:
// delete a pin, approve itself, or take a rule out of the policy.
const otherFiles: string[] = []; // a policy file can be anywhere
export function protectFile(file: string) {
  otherFiles.push(path.resolve(file));
}

// "C:\\Users\\Me" and "c:/users/me" are the same place on Windows.
function simplify(text: string): string {
  return text.replace(/[\\/]+/g, "/").toLowerCase();
}

// Does this text lead to one of Guard's own files?
export function touchesOwnFiles(text: string): boolean {
  const ownFiles = [path.resolve(homeFolder()), ...otherFiles];
  let plain = text;
  try {
    plain = decodeURIComponent(text); // "%2Emcp-guard" is ".mcp-guard"
  } catch {
    // Not an encoded text, so use it as it is.
  }

  // Step 1: Is the name in the text? Also inside a longer text, like a command.
  const simple = simplify(plain);
  if ([".mcp-guard", ...ownFiles.map(simplify)].some((name) => simple.includes(name))) return true;

  // Step 2: Is it a path that gets there another way, like a symlink or "../policy.yaml"?
  if (plain.length > 32_767 || plain.includes("\n")) return false; // a whole text, not a path
  try {
    if (/^file:/i.test(plain)) plain = fileURLToPath(plain);
    const fullPath = path.resolve(plain.replace(/^~(?=[\\/])/, os.homedir()));
    if (fullPath.startsWith("\\\\")) return false; // another computer: don't connect to it
    const real = realLocation(fullPath);
    return ownFiles.some((file) => isInside(realLocation(file), real));
  } catch {
    return false; // not a path at all
  }
}
