// =============================================================
// Tests for both echo servers.
//
// Each test does what a real client (like Claude Desktop) does:
//   1. start the server as a child process
//   2. send: initialize -> notifications/initialized -> tools/list -> tools/call
//   3. check every reply
//
// Run with:   npm test
// =============================================================

import { spawn, type ChildProcess } from "node:child_process";
import * as readline from "node:readline";
import { describe, it, expect, afterEach } from "vitest";

// -------------------------------------------------------------
// A tiny test client: starts a server and lets us send a request
// and wait for the reply with the matching id.
// -------------------------------------------------------------
function startServer(file: string) {
  // shell: true lets "npx" work on Windows too.
  const child: ChildProcess = spawn("npx", ["tsx", file], { shell: true });

  // Replies we're still waiting for, by id.
  const waiting = new Map<number, (reply: any) => void>();

  // Read the server's stdout one line (= one message) at a time.
  const lines = readline.createInterface({ input: child.stdout! });
  lines.on("line", (line) => {
    const reply = JSON.parse(line);
    const resolve = waiting.get(reply.id);
    if (resolve) {
      waiting.delete(reply.id);
      resolve(reply);
    }
  });

  let nextId = 1;

  // Send a request and wait for its reply.
  function request(method: string, params: object = {}): Promise<any> {
    const id = nextId;
    nextId = nextId + 1;
    return new Promise((resolve) => {
      waiting.set(id, resolve);
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  // Send a notification (no id, no reply expected).
  function notify(method: string) {
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }

  return { child, request, notify };
}

// Run the same checks on both servers.
const servers = ["examples/echo-server.ts", "examples/raw-echo-server.ts"];

for (const file of servers) {
  describe(file, () => {
    let server: ReturnType<typeof startServer>;

    afterEach(() => {
      server.child.kill();
    });

    it("goes through the full MCP lifecycle", async () => {
      server = startServer(file);

      // 1. Handshake
      const init = await server.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      });
      expect(init.result.protocolVersion).toBe("2025-06-18");
      expect(init.result.capabilities.tools).toBeDefined();

      // 2. Tell the server the handshake is done
      server.notify("notifications/initialized");

      // 3. Ask for the list of tools
      const list = await server.request("tools/list");
      const names = list.result.tools.map((tool: any) => tool.name);
      expect(names).toContain("echo");

      // 4. Call the echo tool
      const call = await server.request("tools/call", {
        name: "echo",
        arguments: { text: "hello MCP" },
      });
      expect(call.result.content).toEqual([{ type: "text", text: "hello MCP" }]);

      // 5. An unknown method should return error -32601
      const bad = await server.request("does/not/exist");
      expect(bad.error.code).toBe(-32601);
    }, 30_000); // allow 30s: starting tsx via npx can be slow the first time
  });
}
