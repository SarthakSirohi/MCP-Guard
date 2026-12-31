// MCP Guard: the policy engine (the bouncer's rule list)
//
//   loadPolicy  reads the YAML file and checks it
//   checkTool   may this tool be used?
//   checkPath   is this path inside an allowed folder?
//   checkCall   checks one whole tool call, using the two above
//
// The check functions return the reason for blocking,
// or undefined if everything is fine.

import * as fs from "node:fs";
import * as path from "node:path";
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
    })
    .optional(),
  paths: z
    .strictObject({
      roots: z.array(z.string()).min(1),
      args: z.array(z.string()).min(1).default(["path", "paths", "source", "destination"]),
    })
    .optional(),
  // What to do when the AI model flags something: only warn (the default), or block it?
  onFlag: z.enum(["warn", "block"]).optional(),
  // Names of extra environment variables that the server needs, like an API key.
  env: z.array(z.string()).optional(),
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

// How do I walk from the root to this path?
//   "src/a.ts"      stays inside
//   "../demo-evil"  has to leave the root
//   "D:\\secret"    is absolute: another drive on Windows
export function isInside(root: string, realPath: string): boolean {
  const walk = path.relative(root, realPath);
  return !walk.startsWith("..") && !path.isAbsolute(walk);
}

// Step 4: Path rules. resolve -> realpath -> relative
export function checkPath(input: string, roots: string[]): string | undefined {
  // Some servers turn "~" into the home folder. Node does not, so we
  // would check the wrong place. Block it to be safe.
  if (input.startsWith("~")) {
    return `path "${input}" starts with "~", use a full path instead`;
  }

  let realPath: string;
  try {
    realPath = realLocation(path.resolve(input));
  } catch {
    return `path "${input}" could not be checked`; // not sure = block
  }

  if (roots.some((root) => isInside(root, realPath))) return undefined;
  return `path "${input}" is outside the allowed folders`;
}

// Step 5: Check one whole tool call: first the tool, then its paths.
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
  return undefined;
}
