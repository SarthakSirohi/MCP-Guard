// =============================================================
// Day 8: a small helper for writing tiny servers
// =============================================================
// Every attack server needs these same lines, so they live here.
// =============================================================

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

export function makeServer(name: string) {
  return new McpServer({ name, version: "1.0.0" });
}

// Turns a text into the shape every tool must return.
export function answer(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

// Start listening on stdin/stdout.
export async function start(server: McpServer) {
  await server.connect(new StdioServerTransport());
}
