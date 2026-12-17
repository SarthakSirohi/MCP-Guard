// =============================================================
// Tests for pending.ts: is each reply matched to the right request?
//
// Run with:   npm test
// =============================================================

import { describe, it, expect, beforeEach } from "vitest";
import { addRequest, hostRequests, serverRequests, takeRequest } from "../src/pending.js";

describe("pending requests", () => {
  // Start every test with empty maps.
  beforeEach(() => {
    hostRequests.clear();
    serverRequests.clear();
  });

  it("finds the request with the same id", () => {
    addRequest(hostRequests, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    addRequest(hostRequests, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo" } });

    // Replies can come back in a different order.
    const second = takeRequest(hostRequests, 2);
    expect(second?.method).toBe("tools/call");
    expect(second?.toolName).toBe("echo");

    const first = takeRequest(hostRequests, 1);
    expect(first?.method).toBe("tools/list");
    expect(first?.toolName).toBeUndefined();
  });

  it("gives each request back only once", () => {
    addRequest(hostRequests, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(takeRequest(hostRequests, 1)).toBeDefined();
    expect(takeRequest(hostRequests, 1)).toBeUndefined();
  });

  it("returns undefined for an id nobody asked about", () => {
    expect(takeRequest(hostRequests, 99)).toBeUndefined();
  });

  it("does not mix up the two directions", () => {
    addRequest(hostRequests, { jsonrpc: "2.0", id: 5, method: "tools/list" });
    addRequest(serverRequests, { jsonrpc: "2.0", id: 5, method: "roots/list" });

    expect(takeRequest(hostRequests, 5)?.method).toBe("tools/list");
    expect(takeRequest(serverRequests, 5)?.method).toBe("roots/list");
  });
});
