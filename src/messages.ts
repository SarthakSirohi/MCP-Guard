// =============================================================
// MCP Guard, Day 3: what kind of message is this?
// =============================================================
//
// Every MCP message is one of 4 kinds:
//
//   request       has method + id       "do this and reply"
//   notification  has method, no id     "just telling you"
//   success       has id + result       "done, here is the answer"
//   error         has error             "that failed"
// =============================================================

import { z } from "zod";

// -------------------------------------------------------------
// Step 1: Describe the shape of each kind with zod.
// strictObject means "only these fields, nothing extra". So a strange
// message, like one with both a method and a result, matches nothing.
// -------------------------------------------------------------
const idSchema = z.union([z.string(), z.number()]);

export const requestSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: idSchema,
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const notificationSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const successSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: idSchema,
  result: z.record(z.string(), z.unknown()),
});

export const errorSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  // The id can be missing or null if the request could not be read at all.
  id: idSchema.nullable().optional(),
  error: z.object({
    code: z.number(),
    message: z.string(),
    data: z.unknown().optional(),
  }),
});

// -------------------------------------------------------------
// Step 2: Try each shape until one fits.
// safeParse does not crash on bad data. It returns success: true/false.
// "invalid" means the message is not one of the 4 kinds.
// -------------------------------------------------------------
export type MessageKind = "request" | "notification" | "success" | "error" | "invalid";

export function classify(msg: unknown): MessageKind {
  if (requestSchema.safeParse(msg).success) return "request";
  if (notificationSchema.safeParse(msg).success) return "notification";
  if (successSchema.safeParse(msg).success) return "success";
  if (errorSchema.safeParse(msg).success) return "error";
  return "invalid";
}
