// MCP Guard: messages that Guard writes or changes itself

import type { RequestId } from "./pending.js";

// The "no" that Guard sends to the host for a blocked tool call.
// It has the same id as the request, so the host can match them.
// isError: true means "the tool failed", so the AI model reads the reason.
export function blockedReply(id: RequestId, reason: string) {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text: "Blocked by MCP Guard: " + reason }],
      isError: true,
    },
  };
}

// The "no" for every other request. Only a tool call has "content" to put a
// reason in, so the rest get a normal error.
export function blockedError(id: RequestId, reason: string) {
  return { jsonrpc: "2.0", id, error: { code: -32000, message: "Blocked by MCP Guard: " + reason } };
}
