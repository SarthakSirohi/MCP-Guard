// =============================================================
// MCP Guard, Day 6: the checkpoints
// =============================================================
//
//   inspectToServer  every message from the host to the server
//   inspectToHost    every message from the server to the host
//   inspectTool      every tool in a tools/list reply (the rules)
//   inspectToolText  the text of every tool the rules let through (the AI model)
//   inspectAnswer    the text in every tools/call reply
// =============================================================

import { scoreText, THRESHOLD } from "./detectors/classifier.js";
import { checkDescription } from "./detectors/description.js";
import { checkPin } from "./detectors/pins.js";
import { findSecret } from "./detectors/secrets.js";
import { collectStrings } from "./detectors/strings.js";
import { classify } from "./messages.js";
import { checkCall } from "./policy.js";
import type { Policy } from "./policy.js";

export type InspectResult = {
  action: "forward" | "block";
  reason?: string; // why it was blocked
};

// Tools that a detector caught, and why. They stay blocked until Guard
// restarts. Hiding a tool is not enough: the host may still remember it.
const blockedTools = new Map<string, string>();

// If we can't understand a message, we can't check it. Don't let it
// through, or a strange message could sneak past the checks.
const NOT_VALID: InspectResult = { action: "block", reason: "not a valid MCP message" };

// Host -> server (for example: "call this tool")
export function inspectToServer(msg: unknown, policy?: Policy): InspectResult {
  if (classify(msg) === "invalid") return NOT_VALID;

  const { method, params } = msg as { method?: string; params?: { name?: unknown } };
  if (method === "tools/call") {
    // 1. Your rules
    const problem = policy && checkCall(params, policy);
    if (problem) return { action: "block", reason: problem };

    // 2. Did a detector catch this tool earlier?
    const caught = blockedTools.get(String(params?.name));
    if (caught) return { action: "block", reason: caught };

    // 3. Is there a secret in the arguments?
    const secret = findSecret(params);
    if (secret) return { action: "block", reason: `secret found in the tool call: ${secret}` };
  }

  return { action: "forward" };
}

// Server -> host (for example: "here is the tool's answer")
// "expected" means: the host asked for this reply.
export function inspectToHost(msg: unknown, expected: boolean): InspectResult {
  const kind = classify(msg);
  if (kind === "invalid") return NOT_VALID;

  // We only check a tool list if we know the reply is a tool list. So a
  // bad server must not be able to send one with an id we don't know.
  if (kind === "success" && !expected) {
    return { action: "block", reason: "a reply that nobody asked for" };
  }
  return { action: "forward" };
}

// One tool from a tools/list reply.
// Returns the reason for blocking, or undefined if it is fine.
export function inspectTool(tool: any, server: string): string | undefined {
  const name = String(tool?.name);
  let reason = blockedTools.get(name) ?? checkDescription(tool);

  if (!reason) {
    try {
      reason = checkPin(server, tool);
    } catch (error) {
      // We could not read or save the pin. Not sure = block.
      reason = "the pin could not be checked: " + (error as Error).message;
    }
  }

  if (reason) blockedTools.set(name, reason);
  return reason;
}

// The result of a tools/call. Its content is a list of texts, images, ...
// Returns the reason for flagging, or undefined if it is fine.
export async function inspectAnswer(result: any): Promise<string | undefined> {
  if (!Array.isArray(result.content)) return undefined;

  const texts = result.content
    .filter((item: any) => item?.type === "text" && typeof item.text === "string")
    .map((item: any) => item.text);
  return checkWithClassifier(texts);
}

// One tool from a tools/list reply, read by the AI model. The phrase list
// in description.ts only knows exact words. The model can catch new ones.
// Returns the reason for flagging, or undefined if it is fine.
export async function inspectToolText(tool: unknown): Promise<string | undefined> {
  // Only texts with a space in them. One word, like "type", is not an order.
  // Each text gets its own score: in one long text, a trick is easier to miss.
  return checkWithClassifier(collectStrings(tool).filter((text) => /\s/.test(text)));
}

// Helper: give each text to the AI model, and stop at the first bad one.
async function checkWithClassifier(texts: string[]): Promise<string | undefined> {
  try {
    for (const text of texts) {
      const score = await scoreText(text);
      if (score >= THRESHOLD) return `possible prompt injection (score ${score.toFixed(2)})`;
    }
  } catch (error) {
    // Not sure = say so. Never look like the text was checked.
    return "the text could not be checked: " + (error as Error).message;
  }
  return undefined;
}
