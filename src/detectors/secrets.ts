// MCP Guard: is a password or key leaking out?
//
//   findSecret   is there a secret anywhere in this value?
//   redact       replace secrets in a text, so the log is safe
//   hideSecrets  replace every secret in an answer, so the AI never sees it

import { collectStrings } from "./strings.js";

// What well-known keys look like.
// (?<![A-Za-z0-9]) = not in the middle of a longer word.
// g = find all of them, not only the first one (redact needs this).
const SECRETS = [
  { name: "AWS key", pattern: /(?<![A-Za-z0-9])(AKIA|ASIA)[A-Z0-9]{16}/gu },
  { name: "GitHub token", pattern: /(?<![A-Za-z0-9])(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{22,})/gu },
  { name: "GitLab token", pattern: /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_\-]{20,}/gu },
  { name: "npm token", pattern: /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/gu },
  { name: "Slack token", pattern: /(?<![A-Za-z0-9])xox[abeprs]-[A-Za-z0-9\-]{10,}/gu },
  { name: "Slack webhook", pattern: /hooks\.slack\.com\/services\/T\w+\/B\w+\/\w{16,}/gu },
  { name: "Google key", pattern: /(?<![A-Za-z0-9])AIza[A-Za-z0-9_\-]{35}/gu },
  { name: "Stripe key", pattern: /(?<![A-Za-z0-9])[rs]k_live_[A-Za-z0-9]{16,}/gu },
  // (?!...) = but not a placeholder from example code, which is never a real key:
  // one character repeated to the end ("sk-xxxxxxxx"), or words like "your".
  {
    name: "sk- key",
    pattern: /(?<![A-Za-z0-9])sk-(?!([A-Za-z0-9])\1+(?![A-Za-z0-9_\-]))(?![A-Za-z0-9_\-]*(?:your|example|placeholder|api-key))[A-Za-z0-9_\-]{20,}/gu,
  },
  // A database address with a password in it: postgres://user:PASSWORD@host
  // Not on your own computer (localhost), and not a placeholder.
  {
    name: "database password",
    pattern: /(?<![A-Za-z0-9])(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql):\/\/[^\s:@/]*:(?!(?:pass(?:word)?|your[-_]?password|[x*]+|<[^>@]*>|\$\{[^}@]*\})@)[^\s@/]+@(?!localhost\b|127\.0\.0\.1\b)/giu,
  },
  // Up to the END line. If there is none, everything after it.
  { name: "private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*)/gu },
];

// Returns the NAME of the secret, never the secret itself.
export function findSecret(value: unknown): string | undefined {
  for (const text of collectStrings(value)) {
    // search gives the position of the match, or -1 for "not found".
    const found = SECRETS.find((secret) => text.search(secret.pattern) !== -1);
    if (found) return found.name;
  }
  return undefined;
}

export function redact(text: string, replacement = "[REDACTED]"): string {
  for (const secret of SECRETS) {
    text = text.replace(secret.pattern, replacement);
  }
  return text;
}

// What the AI sees instead of a secret. If the AI writes this back into a file,
// the real secret is lost. So Guard also blocks tool calls with this text in
// them (see inspect.ts). That is why it is not just "[REDACTED]".
export const HIDDEN = "[SECRET HIDDEN BY MCP GUARD]";

// Make a copy of a value without the secrets, however deep they are.
export function hideSecrets(value: unknown): unknown {
  if (typeof value === "string") return redact(value, HIDDEN);
  if (Array.isArray(value)) return value.map(hideSecrets);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [redact(key, HIDDEN), hideSecrets(inner)]));
}
