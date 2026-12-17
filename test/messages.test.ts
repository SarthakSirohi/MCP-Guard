// =============================================================
// Tests for messages.ts: does classify() name each kind correctly?
//
// Run with:   npm test
// =============================================================

import { describe, it, expect } from "vitest";
import { classify } from "../src/messages.js";

describe("classify", () => {
  it("knows a request", () => {
    const msg = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "echo" } };
    expect(classify(msg)).toBe("request");
  });

  it("knows a notification", () => {
    const msg = { jsonrpc: "2.0", method: "notifications/initialized" };
    expect(classify(msg)).toBe("notification");
  });

  it("knows a success response", () => {
    const msg = { jsonrpc: "2.0", id: 1, result: {} };
    expect(classify(msg)).toBe("success");
  });

  it("knows an error response", () => {
    const msg = { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } };
    expect(classify(msg)).toBe("error");
  });

  it("says invalid for anything else", () => {
    expect(classify("hi")).toBe("invalid");
    expect(classify(undefined)).toBe("invalid");
    expect(classify({ id: 1, method: "tools/list" })).toBe("invalid"); // no jsonrpc
    expect(classify({ jsonrpc: "2.0", id: 1, method: "a", result: {} })).toBe("invalid"); // two kinds at once
  });
});
