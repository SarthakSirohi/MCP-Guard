// =============================================================
// Echo server, built WITHOUT the SDK (the "bonus" exercise)
// =============================================================
//
// This does the same job as echo-server.ts, but by hand, so you
// can see the full protocol with nothing hidden:
//
//   1. Read stdin one line at a time.
//   2. Each line is one JSON-RPC message. Parse it.
//   3. Look at "method" and decide what to reply.
//   4. Write the reply as ONE line of JSON to stdout.
//
// The three kinds of JSON-RPC message:
//   Request      -> has "id" and "method". We MUST reply, using the same id.
//   Notification -> has "method" but NO "id". We must NOT reply.
//   Response     -> has "id" and "result" (or "error"). This is what we send.
//
// Run it:   npm run inspect:raw
// =============================================================

import * as readline from "node:readline";

// Protocol versions this server understands (newest first).
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

// -------------------------------------------------------------
// Helper: send one message to the client.
// JSON.stringify puts it all on one line, then we add "\n" so the
// client knows where the message ends.
// -------------------------------------------------------------
function send(message: object) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

// Helper: reply to a request with a success result.
function sendResult(id: number | string, result: object) {
  send({ jsonrpc: "2.0", id: id, result: result });
}

// Helper: reply to a request with an error.
function sendError(id: number | string | null, code: number, message: string) {
  send({ jsonrpc: "2.0", id: id, error: { code: code, message: message } });
}

// -------------------------------------------------------------
// Handle one parsed message.
// -------------------------------------------------------------
function handleMessage(msg: any) {
  // No id means it's a notification (for example
  // "notifications/initialized"). Never reply to those.
  if (msg.id === undefined) {
    console.error("got notification:", msg.method);
    return;
  }

  console.error("got request:", msg.method, "(id " + msg.id + ")");

  // --- 1. The handshake. Always the first request. ---------------
  if (msg.method === "initialize") {
    // The client says which version it wants. If we support it, we
    // agree. If not, we answer with our newest one and the client
    // decides whether it can work with that.
    const asked = msg.params?.protocolVersion;
    let version = SUPPORTED_VERSIONS[0];
    if (SUPPORTED_VERSIONS.includes(asked)) {
      version = asked;
    }

    sendResult(msg.id, {
      protocolVersion: version,
      // "tools: {}" means: "I have tools, you can ask me for them".
      capabilities: { tools: {} },
      serverInfo: { name: "raw-echo-server", version: "1.0.0" },
    });
    return;
  }

  // --- 2. Health check. Clients may send this at any time. -------
  if (msg.method === "ping") {
    sendResult(msg.id, {});
    return;
  }

  // --- 3. The client asks what tools we have. --------------------
  if (msg.method === "tools/list") {
    sendResult(msg.id, {
      tools: [
        {
          name: "echo",
          description: "Returns exactly the text you give it.",
          // This is plain JSON Schema. (The SDK version builds this from zod.)
          inputSchema: {
            type: "object",
            properties: {
              text: { type: "string", description: "The text to send back" },
            },
            required: ["text"],
          },
        },
      ],
    });
    return;
  }

  // --- 4. The client calls a tool. -------------------------------
  if (msg.method === "tools/call") {
    const toolName = msg.params?.name;
    const args = msg.params?.arguments ?? {};

    if (toolName !== "echo") {
      sendError(msg.id, -32602, "Unknown tool: " + toolName);
      return;
    }

    if (typeof args.text !== "string") {
      sendError(msg.id, -32602, "Argument 'text' must be a string");
      return;
    }

    sendResult(msg.id, {
      content: [{ type: "text", text: args.text }],
    });
    return;
  }

  // --- 5. Anything else: we don't know this method. --------------
  sendError(msg.id, -32601, "Method not found: " + msg.method);
}

// -------------------------------------------------------------
// Main loop: read stdin line by line.
// -------------------------------------------------------------
const lines = readline.createInterface({ input: process.stdin });

lines.on("line", (line) => {
  if (line.trim() === "") return; // skip empty lines

  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    // -32700 = "Parse error" in JSON-RPC. We don't know the id, so it's null.
    sendError(null, -32700, "Parse error: not valid JSON");
    return;
  }

  handleMessage(msg);
});

console.error("raw-echo-server is running (waiting for messages on stdin)");
