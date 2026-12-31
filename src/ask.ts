// MCP Guard: "ask me first"
//
// For the tools under "ask" in your policy, Guard asks you before every call.
// MCP has a message for that, "elicitation/create": the AI app shows a question,
// and sends back your answer. Normally a server asks. Here, Guard does.
//
// Not every app can do this. If yours can't, the call is blocked.

import { randomUUID } from "node:crypto";
import { printable } from "./approve.js";
import type { RequestId } from "./pending.js";

export type Answer = "yes" | "no" | "cancelled";

// Questions without an answer yet. The key is the id of the question. It is
// random, so a server can't guess it.
const questions = new Map<RequestId, { callId: RequestId; answer: (answer: Answer) => void }>();

// The app says what it can do in its first message ("initialize").
let appCanAsk = false;
export const canAsk = () => appCanAsk;
export function readAbilities(params: any) {
  const ability = params?.capabilities?.elicitation;
  // There are two kinds: "form" (the one we need) and "url". {} means form.
  appCanAsk = typeof ability === "object" && ability !== null && (ability.form !== undefined || ability.url === undefined);
}

const MAX_SHOWN = 2000; // characters
const MAX_WAIT = 5 * 60_000; // 5 minutes. No answer = no.

// Show the question. "send" passes a message to the app.
export function askUser(callId: RequestId, tool: string, args: unknown, server: string, send: (msg: object) => void): Promise<Answer> {
  const id = "mcp-guard-" + randomUUID();
  const all = printable(JSON.stringify(args ?? {}, null, 2));
  // Never hide a part without saying so.
  const more = all.length > MAX_SHOWN ? `\n... and ${all.length - MAX_SHOWN} more characters that are not shown here!` : "";
  const message = `MCP Guard: the AI wants to use the tool "${printable(tool)}" with:\n${all.slice(0, MAX_SHOWN)}${more}\n\nServer: ${printable(server)}\nAllow it, this one time?`;

  return new Promise((resolve) => {
    const timer = setTimeout(() => answer("no"), MAX_WAIT);
    const answer = (value: Answer) => {
      clearTimeout(timer);
      questions.delete(id);
      resolve(value);
    };
    questions.set(id, { callId, answer });
    // No fields to fill in: "accept" already means yes.
    send({ jsonrpc: "2.0", id, method: "elicitation/create", params: { message, requestedSchema: { type: "object", properties: {} } } });
  });
}

// Is this message from the app meant for Guard, and not for the server?
export function takeAnswer(msg: any): boolean {
  // The app gives up on a call that you did not answer yet. A late "yes" must
  // not start it anymore. The server never saw the call.
  if (msg?.method === "notifications/cancelled") {
    const question = [...questions.values()].find(({ callId }) => callId === msg.params?.requestId);
    question?.answer("cancelled");
    return question !== undefined;
  }
  const question = msg?.method === undefined ? questions.get(msg?.id) : undefined;
  question?.answer(msg.result?.action === "accept" ? "yes" : "no");
  return question !== undefined;
}
