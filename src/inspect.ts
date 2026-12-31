// MCP Guard: the checkpoints
//
//   inspectToServer  every message from the host to the server
//   inspectToHost    every message from the server to the host
//   inspectTool      every tool in a tools/list reply (the rules)
//   inspectToolText  the text of every tool the rules let through (the AI model)
//   inspectAnswer    the text in everything else the server sends (the AI model)

import { scoreText, THRESHOLD } from "./detectors/classifier.js";
import { isApproved } from "./approve.js";
import { checkDescription } from "./detectors/description.js";
import { findSecret, HIDDEN } from "./detectors/secrets.js";
import { collectStrings } from "./detectors/strings.js";
import { touchesOwnFiles } from "./home.js";
import { classify } from "./messages.js";
import { checkCall, checkResource } from "./policy.js";
import type { Policy } from "./policy.js";

export type InspectResult = {
  action: "forward" | "block" | "ask"; // ask = only after the user says yes
  reason?: string; // why it was blocked
};

// Tools that a detector caught, and why. They stay blocked until Guard
// restarts. Hiding a tool is not enough: the host may still remember it.
export const blockedTools = new Map<string, string>();

// Tools that the host got to see in a tool list. Only these may be called.
export const listedTools = new Set<string>();

// A message we can't understand can't be checked, so don't let it through.
const NOT_VALID: InspectResult = { action: "block", reason: "not a valid MCP message" };

// Host -> server (for example: "call this tool")
export function inspectToServer(msg: unknown, policy?: Policy): InspectResult {
  if (classify(msg) === "invalid") return NOT_VALID;

  const { method, params } = msg as { method?: string; params?: { name?: unknown } };
  if (policy && (method === "resources/read" || method === "resources/subscribe")) {
    const problem = checkResource(params, policy);
    if (problem) return { action: "block", reason: problem };
  }

  if (method === "tools/call") {
    // 1. Your rules
    const problem = policy && checkCall(params, policy);
    if (problem) return { action: "block", reason: problem };

    // 2. Did a detector catch this tool earlier?
    const caught = blockedTools.get(String(params?.name));
    if (caught) return { action: "block", reason: caught };

    // 3. Is the tool in the server's list? If not, we never checked it.
    if (!listedTools.has(String(params?.name))) {
      return { action: "block", reason: "this tool is not in the server's tool list (ask for the list first)" };
    }

    // 4. Is there a secret in the arguments?
    const secret = findSecret(params);
    if (secret) return { action: "block", reason: `secret found in the tool call: ${secret}` };

    // 5. Guard hid a secret in an answer, and the AI sends that text back.
    if (collectStrings(params).some((text) => text.includes(HIDDEN))) {
      return { action: "block", reason: "Guard hid a secret in this text. Writing it back would delete the real secret" };
    }
  }

  // Any request, not only a tool call: "resources/read" can read a file too.
  if (method !== undefined && collectStrings(params).some(touchesOwnFiles)) {
    return { action: "block", reason: "the request leads to Guard's own files" };
  }

  // Everything is fine, but you want to decide about this tool yourself.
  if (method === "tools/call" && policy?.tools?.ask?.includes(String(params?.name))) return { action: "ask" };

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

// One tool from a tools/list reply. "pinProblem" is what checkPins said about it.
// Returns the reason for blocking, or undefined if it is fine.
export function inspectTool(tool: any, server: string, pinProblem?: string): string | undefined {
  const name = String(tool?.name);
  let reason = blockedTools.get(name);

  try {
    // You looked at exactly this tool, and said that it is fine.
    if (!reason && isApproved(server, tool)) return undefined;
    reason ??= checkDescription(tool) ?? pinProblem;
  } catch (error) {
    // We could not read your approvals. Not sure = block.
    reason = "the tool could not be checked: " + (error as Error).message;
  }

  if (reason) blockedTools.set(name, reason);
  return reason;
}

// The inside of any message from the server: a result, an error or a request.
// Returns the reason for flagging, or undefined if it is fine.
export async function inspectAnswer(body: any): Promise<string | undefined> {
  // The normal answer of a tool: a list of texts, images, ...
  const items = [body.content].flat();
  const isText = (item: any) => item?.type === "text" && typeof item.text === "string";
  const texts = items.filter(isText).map((item: any) => item.text);

  // Text can hide in all the other fields too. Read them as one text, so a
  // big answer with 1,000 small fields does not start the model 1,000 times.
  const others = { ...body, content: items.filter((item: any) => !isText(item)) };
  return checkWithClassifier([...texts, collectStrings(others).filter(isSentence).join("\n")]);
}

// One word, like "type", is not an order, and neither is an image in base64.
// Some languages, like Chinese, have no spaces, so other alphabets always count.
function isSentence(text: string): boolean {
  return /\s|[^\x00-\x7F]/.test(text);
}

// One tool from a tools/list reply, read by the AI model. The phrase list
// in description.ts only knows exact words. The model can catch new ones.
export async function inspectToolText(tool: any): Promise<string | undefined> {
  // The description gets its own score: in one long text, a trick is easier to
  // miss. The other texts (mostly about the inputs) are short, and short texts
  // give many false alarms, so they are read as one.
  const { description, ...rest } = tool;
  return checkWithClassifier([String(description ?? ""), collectStrings(rest).filter(isSentence).join("\n")]);
}

// Give each text to the AI model, and stop at the first bad one.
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
