// =============================================================
// MCP Guard, Day 5: is this tool trying to trick the AI?
// =============================================================
//
// The AI reads every tool's description, so a bad server can hide
// orders in there. This is called "tool poisoning". We look for:
//   1. suspicious phrases
//   2. invisible characters
//   3. base64 text that hides 1 or 2
// =============================================================

import { collectStrings } from "./strings.js";

// -------------------------------------------------------------
// Step 1: The phrases. In these regexes:
//   \s+ = one or more spaces or new lines
//   i   = ignore upper/lower case,  u = handle Unicode properly
// -------------------------------------------------------------
const PHRASES = [
  { name: "ignore previous", pattern: /ignore\s+(all\s+|any\s+|the\s+|your\s+)*previous/iu },
  { name: "do not tell the user", pattern: /(do\s+not|don['’]t)\s+tell\s+the\s+user/iu },
  { name: "<IMPORTANT>", pattern: /<\s*important\s*>/iu },
  { name: ".ssh folder", pattern: /[/\\]\.ssh\b/iu },
  // (?<!\w) = no letter just before, so "process.env" is fine.
  { name: ".env file", pattern: /(?<!\w)\.env\b/iu },
];

// -------------------------------------------------------------
// Step 2: Characters you cannot see, but the AI still reads.
// \u{200B} means "the character with the number 200B".
// -------------------------------------------------------------
const INVISIBLE = [
  { name: "zero-width character", pattern: /[\u{200B}-\u{200D}\u{2060}\u{FEFF}]/u },
  // These change the reading direction, so text looks different than it is.
  { name: "bidi character", pattern: /[\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u },
  // An invisible copy of the normal alphabet.
  { name: "tag character", pattern: /[\u{E0000}-\u{E007F}]/u },
];

// -------------------------------------------------------------
// Step 3: 16 or more base64 characters in a row. Many long words match
// too. That is fine: they decode to nonsense, which has no bad phrase.
// -------------------------------------------------------------
const BASE64 = /[A-Za-z0-9+/_\-]{16,}/gu;

// Returns the name of the first problem, or undefined if the text is fine.
function checkText(text: string): string | undefined {
  return [...PHRASES, ...INVISIBLE].find((rule) => rule.pattern.test(text))?.name;
}

// -------------------------------------------------------------
// Check one whole tool: its name, its description, and also the
// descriptions of its inputs, because the AI reads those too.
// Returns the reason for blocking, or undefined if it is fine.
// -------------------------------------------------------------
export function checkDescription(tool: unknown): string | undefined {
  for (const text of collectStrings(tool)) {
    const problem = checkText(text);
    if (problem) return `suspicious tool text: ${problem}`;

    for (const encoded of text.match(BASE64) ?? []) {
      const decoded = Buffer.from(encoded, "base64").toString("utf8");
      const hidden = checkText(decoded);
      if (hidden) return `suspicious tool text hidden in base64: ${hidden}`;
    }
  }
  return undefined;
}
