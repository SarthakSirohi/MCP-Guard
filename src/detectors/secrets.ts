// =============================================================
// MCP Guard, Day 5: is a password or key leaking out?
// =============================================================
//
//   findSecret  is there a secret anywhere in these arguments?
//   redact      replace secrets in a text, so the log is safe
// =============================================================

import { collectStrings } from "./strings.js";

// -------------------------------------------------------------
// What well-known keys look like.
// (?<![A-Za-z0-9]) = not in the middle of a longer word.
// g = find all of them, not only the first one (redact needs this).
// -------------------------------------------------------------
const SECRETS = [
  { name: "AWS key", pattern: /(?<![A-Za-z0-9])(AKIA|ASIA)[A-Z0-9]{16}/gu },
  { name: "GitHub token", pattern: /(?<![A-Za-z0-9])(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{22,})/gu },
  // (?!...) = but not one character repeated to the end, like "sk-xxxxxxxx".
  // That is a placeholder from example code, never a real key.
  { name: "sk- key", pattern: /(?<![A-Za-z0-9])sk-(?!([A-Za-z0-9])\1+(?![A-Za-z0-9_\-]))[A-Za-z0-9_\-]{20,}/gu },
  // [\s\S]* = everything after it too, because the key itself comes next.
  { name: "private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*/gu },
];

// Returns the NAME of the secret, never the secret itself.
export function findSecret(args: unknown): string | undefined {
  for (const text of collectStrings(args)) {
    // search gives the position of the match, or -1 for "not found".
    const found = SECRETS.find((secret) => text.search(secret.pattern) !== -1);
    if (found) return found.name;
  }
  return undefined;
}

export function redact(text: string): string {
  for (const secret of SECRETS) {
    text = text.replace(secret.pattern, "[REDACTED]");
  }
  return text;
}
