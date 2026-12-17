// =============================================================
// MCP Guard, Day 4: messages that Guard writes or changes itself
// =============================================================

import { checkTool } from "./policy.js";
import type { Policy } from "./policy.js";
import type { RequestId } from "./pending.js";

// -------------------------------------------------------------
// The "no" that Guard sends to the host for a blocked tool call.
// It has the same id as the request, so the host can match them.
// isError: true means "the tool failed, and here is why", so the
// AI model can read the reason.
// -------------------------------------------------------------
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

// -------------------------------------------------------------
// Take the tools that are not allowed out of a tools/list reply,
// so the AI model never sees them.
// -------------------------------------------------------------
export function hideDeniedTools(reply: any, policy: Policy) {
  if (!Array.isArray(reply.result.tools)) return reply; // not a normal list

  const tools = reply.result.tools.filter(
    (tool: any) => checkTool(String(tool?.name), policy) === undefined,
  );
  return { ...reply, result: { ...reply.result, tools } };
}
