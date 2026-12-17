// =============================================================
// My own MCP client, built with the SDK
// =============================================================
//
// This file plays the role Claude Desktop normally plays:
//   1. start the server as a child process
//   2. do the handshake
//   3. ask for the tools
//   4. call the echo tool
//
// Run it:   npm run client
// Try the other server:   npm run client -- examples/raw-echo-server.ts
// =============================================================

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Which server to talk to. You can pass another file on the command line.
const serverFile = process.argv[2] ?? "examples/echo-server.ts";

// -------------------------------------------------------------
// Step 1: Say how to start the server.
// This is the same "command + args" idea as the Claude Desktop config.
// process.execPath is the full path to node.exe.
// -------------------------------------------------------------
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["node_modules/tsx/dist/cli.mjs", serverFile],
});

// -------------------------------------------------------------
// Step 2: Create the client and connect.
// connect() starts the server AND does the initialize handshake for us.
// -------------------------------------------------------------
const client = new Client({ name: "my-client", version: "1.0.0" });
await client.connect(transport);

const info = client.getServerVersion();
console.log("Connected to server:", info?.name, info?.version);

// -------------------------------------------------------------
// Step 3: Ask what tools the server has (tools/list).
// -------------------------------------------------------------
const toolList = await client.listTools();
console.log("\nTools on the menu:");
for (const tool of toolList.tools) {
  console.log(" -", tool.name, ":", tool.description);
}

// -------------------------------------------------------------
// Step 4: Call the echo tool (tools/call).
// Change the text and run it again!
// -------------------------------------------------------------
const result = await client.callTool({
  name: "echo",
  arguments: { text: "Hello from my own client!" },
});
console.log("\nServer replied:", JSON.stringify(result, null, 2));

// -------------------------------------------------------------
// Step 5: Hang up. This also stops the server process.
// -------------------------------------------------------------
await client.close();
