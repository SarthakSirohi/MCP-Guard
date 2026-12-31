// MCP Guard: where Guard keeps its own files
//
// Everything is in ONE folder in your home folder (~/.mcp-guard), and not in
// your project. The AI often may change files in your project, and then it
// could also change Guard's rules.
//
//   pins.json     the fingerprint of every tool (see detectors/pins.ts)
//   audit.jsonl   the log
//   policy.yaml   your rules, used when there is no --policy

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isInside, realLocation } from "./policy.js";

// The tests set MCP_GUARD_HOME, so they never touch your real folder.
export function homeFolder(): string {
  return path.resolve(process.env.MCP_GUARD_HOME ?? path.join(os.homedir(), ".mcp-guard"));
}

export function homeFile(name: string): string {
  return path.join(homeFolder(), name);
}

// Throws an error if the folder can't be made.
export function makeHomeFolder() {
  // 0o700 = only you may look inside (on Windows, your user folder does this)
  fs.mkdirSync(homeFolder(), { recursive: true, mode: 0o700 });
}

// Guard's own files: the AI may not touch these.
const ownFiles = [homeFolder()];

// Your policy can be somewhere else, if you use --policy.
export function protectFile(file: string) {
  ownFiles.push(path.resolve(file));
}

// "C:\\Users\\me" and "c:/users/me" become the same text.
function simplify(text: string): string {
  return text.replace(/[\\/]+/g, "/").toLowerCase();
}

// Does this text from a request lead to one of Guard's own files?
export function touchesOwnFiles(text: string): boolean {
  let plain = text;
  try {
    plain = decodeURIComponent(text); // "%2Emcp-guard" is ".mcp-guard"
  } catch {
    // Not that kind of text. Use it as it is.
  }

  // Step 1: Is the name in the text? This also finds it inside a longer text,
  // like the command "rm ~/.mcp-guard/pins.json".
  const names = [".mcp-guard", ...ownFiles].map(simplify);
  if (names.some((name) => simplify(plain).includes(name))) return true;

  // Step 2: Is the text a path that leads there in another way, like a
  // symlink or "../policy.yaml"? A very long text or many lines is not a path.
  if (plain.length > 32_767 || plain.includes("\n")) return false;
  try {
    if (plain.startsWith("file:")) plain = fileURLToPath(plain);
    const fullPath = path.resolve(plain.replace(/^~(?=[\\/])/, os.homedir()));
    // Another computer (\\server\folder). Don't connect to it just to check.
    if (fullPath.startsWith("\\\\")) return false;

    const real = realLocation(fullPath);
    return ownFiles.some((file) => isInside(realLocation(file), real));
  } catch {
    return false; // most texts are not a path at all
  }
}
