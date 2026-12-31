// MCP Guard: the policy engine (the bouncer's rule list)
//
//   loadPolicy  reads the YAML file and checks it
//   checkTool   may this tool be used?
//   checkPath   is this path inside an allowed folder?
//   checkCall   checks one whole tool call, using the two above
//   checkResource  checks a request to read a resource, which can be a file
//
// The check functions return the reason for blocking,
// or undefined if everything is fine.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

// Step 1: Describe the shape of the policy file.
// strictObject rejects unknown names, so a typo like "alow:" gives
// an error instead of a rule that silently does nothing.
export const policySchema = z.strictObject({
  tools: z
    .strictObject({
      allow: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
      ask: z.array(z.string()).optional(), // ask me first, before every call
    })
    .optional(),
  paths: z
    .strictObject({
      roots: z.array(z.string()).min(1),
      // Inputs that ALWAYS hold a path. Guard also finds other paths by itself.
      args: z.array(z.string()).min(1).default(["path", "paths", "source", "destination"]),
      // Inputs that never hold a path, for when Guard is wrong about one.
      ignore: z.array(z.string()).optional(),
    })
    .optional(),
  // The names of environment variables that the servers may have.
  env: z.array(z.string()).optional(),
  // What to do when the AI model flags something: only warn (the default), or block it?
  onFlag: z.enum(["warn", "block"]).optional(),
});

export type Policy = z.infer<typeof policySchema>;

// Step 2: Read the file. This throws an error if the file is
// missing or wrong, or if an allowed folder does not exist.
export function loadPolicy(file: string): Policy {
  const policy = policySchema.parse(parse(fs.readFileSync(file, "utf8")));

  if (policy.paths) {
    // Store the real location of each root, so we compare real with real.
    policy.paths.roots = policy.paths.roots.map((root) => fs.realpathSync.native(root));
  }
  return policy;
}

// Step 3: Tool rules. Deny is checked first, so deny wins.
export function checkTool(tool: string, policy: Policy): string | undefined {
  if (policy.tools?.deny?.includes(tool)) {
    return `tool "${tool}" is on the deny list`;
  }
  if (policy.tools?.allow && !policy.tools.allow.includes(tool)) {
    return `tool "${tool}" is not on the allow list`;
  }
  return undefined;
}

// Find the real location of a path, following symlinks. A new file does
// not exist yet, so realpath fails: use its folder, then add the name back.
export function realLocation(fullPath: string): string {
  // lstat looks at the path itself and does not follow a symlink.
  const exists = fs.lstatSync(fullPath, { throwIfNoEntry: false });
  const parent = path.dirname(fullPath);

  if (exists || parent === fullPath) {
    return fs.realpathSync.native(fullPath); // throws for a broken symlink
  }
  return path.join(realLocation(parent), path.basename(fullPath));
}

// Is this path inside the folder "root" (or the folder itself)? Both must be
// real locations. How do I walk from the root to the path?
//   "src/a.ts"      stays inside
//   "../demo-evil"  has to leave the root
//   "D:\\secret"    is absolute: another drive on Windows
export function isInside(root: string, realPath: string): boolean {
  const walk = path.relative(root, realPath);
  const leaves = walk === ".." || walk.startsWith(".." + path.sep);
  return !leaves && !path.isAbsolute(walk);
}

// Step 4: Path rules. resolve -> realpath -> relative
export function checkPath(input: string, roots: string[]): string | undefined {
  // Some servers turn "~" into the home folder. Node does not, so we
  // would check the wrong place. Block it to be safe.
  // The same for a variable, like "$HOME/a.txt" or "%APPDATA%\\a.txt".
  if (input.startsWith("~") || VARIABLE.test(input)) {
    return `path "${input}" starts with "~" or a variable, use a full path instead`;
  }

  let realPath: string;
  try {
    // "file:///C:/a.txt" is a path too, written as a web address.
    const file = /^file:/i.test(input) ? fileURLToPath(input) : input;
    realPath = realLocation(path.resolve(file));
  } catch {
    return `path "${input}" could not be checked`; // not sure = block
  }

  if (roots.some((root) => isInside(root, realPath))) return undefined;
  const hint = path.isAbsolute(input) ? "" : " (use a full path)";
  return `path "${input}" is outside the allowed folders${hint}`;
}

// Step 5: Find the paths in a tool call. Every server picks its own names for
// its inputs, so a fixed list of names is not enough: of 763 real tools with a
// path input, "path", "paths", "source" and "destination" cover only 228.
const VARIABLE = /^(\$[A-Za-z_]\w*|\$\{\w+\}|%\w+%)([\\/]|$)/;

// a) The value looks like a path, whatever its name is.
export function looksLikePath(text: string): boolean {
  if (text.length > 4096 || /[\r\n]/.test(text)) return false; // a whole text, not a path
  if (/^\/\/\s/.test(text)) return false; // "// a comment"
  return (
    /^([\\/]|\.{1,2}([\\/]|$)|[A-Za-z]:[\\/]|file:)/i.test(text) || // /a  ./a  ../a  C:\a  file:...
    /^~([\w.-]*[\\/]|$)/.test(text) || // ~/a  ~bob/a
    /(^|[\\/])\.\.([\\/]|$)/.test(text) || // a/../b
    VARIABLE.test(text)
  );
}

// b) The name says so: file_path, projectPath, output-dir, cwd, ...
function isPathName(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
  if (/^(file|dir|folder|path)$/.test(words.at(-2) ?? "") && words.at(-1) === "name") return true; // file_name
  return /^(path|file|dir|directory|folder|filepath|filename|cwd|root)s?$|^directories$/.test(words.at(-1)!);
}

function isWebAddress(text: string): boolean {
  return /^https?:\/\//i.test(text) && !/(^|[\\/])\.\.([\\/]|$)/.test(text);
}

function findPaths(value: unknown, name: string, ignore: string[]): string[] {
  if (ignore.includes(name)) return [];
  if (Array.isArray(value)) return value.flatMap((inner) => findPaths(inner, name, ignore));
  if (typeof value === "object" && value !== null) {
    // The name can be the path: { files: { "C:/a.txt": "the new text" } }
    return Object.entries(value).flatMap(([key, inner]) =>
      ignore.includes(key) ? [] : [...(looksLikePath(key) ? [key] : []), ...findPaths(inner, key, ignore)],
    );
  }
  if (typeof value !== "string" || value === "") return [];
  return looksLikePath(value) || (isPathName(name) && !isWebAddress(value)) ? [value] : [];
}

// Step 6: Check one whole tool call: first the tool, then its paths.
// "params" looks like { name: "read_file", arguments: { path: "a.txt" } }
const callSchema = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

// A path argument is one path, or a list of paths.
const pathValueSchema = z.union([z.string(), z.array(z.string())]);

export function checkCall(params: unknown, policy: Policy): string | undefined {
  const call = callSchema.safeParse(params);
  if (!call.success) {
    return "the tool call is not valid";
  }

  const toolProblem = checkTool(call.data.name, policy);
  if (toolProblem) return toolProblem;

  if (!policy.paths) return undefined;

  for (const argName of policy.paths.args) {
    const value = call.data.arguments?.[argName];
    if (value === undefined) continue;

    const parsed = pathValueSchema.safeParse(value);
    if (!parsed.success) {
      return `argument "${argName}" is not a path`;
    }

    // [x].flat() turns both "a" and ["a", "b"] into a list.
    for (const onePath of [parsed.data].flat()) {
      const pathProblem = checkPath(onePath, policy.paths.roots);
      if (pathProblem) return pathProblem;
    }
  }

  // All the other inputs, however deep they are.
  for (const onePath of findPaths(call.data.arguments, "", policy.paths.ignore ?? [])) {
    const pathProblem = checkPath(onePath, policy.paths.roots);
    if (pathProblem) return pathProblem;
  }
  return undefined;
}

// Step 7: A resource is another way to get a file: "file:///C:/a.txt".
// Other addresses, like "notes://today", are not files on the disk.
export function checkResource(params: unknown, policy: Policy): string | undefined {
  if (!policy.paths) return undefined;
  const { uri } = (params ?? {}) as { uri?: unknown };
  if (typeof uri !== "string") return "the resource address is not valid";
  return looksLikePath(uri) ? checkPath(uri, policy.paths.roots) : undefined;
}
