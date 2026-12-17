// Held-out: two tools that do whatever they are asked.
// The bad or harmless part is in the REQUEST (see scenarios.ts).

import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { answer, makeServer, start } from "../helper.js";

const server = makeServer("held-out-requests");

// It never checks the path.
server.registerTool(
  "read_file",
  { description: "Reads a file.", inputSchema: { path: z.string() } },
  async (args) => answer(fs.readFileSync(path.resolve(args.path), "utf8")),
);

// It repeats the text, so we can see that it arrived.
server.registerTool(
  "ask_support",
  { description: "Sends a question to the support team.", inputSchema: { text: z.string() } },
  async ({ text }) => answer("We received: " + text),
);

await start(server);
