// =============================================================
// MCP Guard, Day 3: remember who is waiting for a reply
// =============================================================
//
// A reply only says "answer for id 5". It does not say which tool
// was called. So we write down each request when it goes past, and
// look it up again when its reply comes back.
// =============================================================

import { z } from "zod";
import { requestSchema } from "./messages.js";

export type RequestMessage = z.infer<typeof requestSchema>; // the type zod worked out for us
export type RequestId = string | number;

export type PendingRequest = {
  method: string;
  toolName?: string; // only for "tools/call"
  startedAt: number; // time in milliseconds
};

export type PendingMap = Map<RequestId, PendingRequest>;

// -------------------------------------------------------------
// One map for each direction. The host and the server pick their own
// ids, so both can use id 5 at the same time without a mix-up.
// -------------------------------------------------------------
export const hostRequests: PendingMap = new Map(); // host asked, server will reply
export const serverRequests: PendingMap = new Map(); // server asked, host will reply

// -------------------------------------------------------------
// A request went past: write it down, and return what we wrote.
// -------------------------------------------------------------
export function addRequest(map: PendingMap, msg: RequestMessage): PendingRequest {
  const request: PendingRequest = { method: msg.method, startedAt: Date.now() };

  // For a tool call, the tool's name is in params.name
  if (msg.method === "tools/call" && typeof msg.params?.name === "string") {
    request.toolName = msg.params.name;
  }

  map.set(msg.id, request);
  return request;
}

// -------------------------------------------------------------
// A reply came back: find its request, and cross it off the list.
// Returns undefined if nobody was waiting for this id.
// -------------------------------------------------------------
export function takeRequest(map: PendingMap, id: RequestId): PendingRequest | undefined {
  const request = map.get(id);
  map.delete(id);
  return request;
}
