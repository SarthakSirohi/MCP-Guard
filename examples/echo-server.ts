// =============================================================
// Echo server, built WITH the official MCP SDK
// =============================================================
//
// What this file does:
//   It starts an MCP server with ONE tool, called "echo".
//   When a client (Claude Desktop, MCP Inspector, ...) calls the
//   tool with some text, the server sends that same text back.
//
// How a client talks to it:
//   The client starts this file as a child process.
//   Client -> server messages arrive on our STDIN.
//   Server -> client messages leave through our STDOUT.
//   Each message is one line of JSON (JSON-RPC 2.0).
//
// The SDK handles all of that for us: reading lines, parsing JSON,
// the "initialize" handshake, answering "tools/list", and checking
// the arguments. We only write the tool itself.
//
// Run it:   npm run inspect
// =============================================================

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// -------------------------------------------------------------
// Step 1: Create the server.
// This name and version are sent to the client during "initialize".
// -------------------------------------------------------------
const server = new McpServer({
  name: "echo-server",
  version: "1.0.0",
});

// -------------------------------------------------------------
// Step 2: Describe what input the tool expects.
// We use zod to say: "the input has a field called text, and it
// must be a string". The SDK turns this into JSON Schema and puts
// it in the tools/list response, so Claude knows what to send.
// -------------------------------------------------------------
const echoInput = {
  text: z.string().describe("The text to send back"),
};

// -------------------------------------------------------------
// Step 3: Write the function that runs when the tool is called.
// It gets the (already checked) arguments, and must return an
// object with a "content" list. Each item in the list is one
// piece of output. Here it's a single piece of text.
// -------------------------------------------------------------
async function runEcho(args: { text: string }) {
  // Logs MUST go to stderr (console.error).
  // stdout is reserved for protocol messages. A console.log here
  // would corrupt the stream and break the connection.
  console.error("echo tool was called with:", args.text);

  return {
    content: [
      {
        type: "text" as const, // "as const" tells TypeScript this is exactly "text"
        text: args.text,
      },
    ],
  };
}

// -------------------------------------------------------------
// Step 4: Register the tool on the server.
// After this, "echo" will appear in tools/list, and a tools/call
// with name "echo" will run our function.
// -------------------------------------------------------------
server.registerTool(
  "echo", // the tool's name
  {
    title: "Echo",
    description: "Returns exactly the text you give it.",
    inputSchema: echoInput,
  },
  runEcho,
);

// -------------------------------------------------------------
// Step 5: Connect the server to stdin/stdout and start listening.
// From here on, the SDK reads incoming messages and replies.
// -------------------------------------------------------------
const transport = new StdioServerTransport();
await server.connect(transport);

console.error("echo-server is running (waiting for messages on stdin)");
