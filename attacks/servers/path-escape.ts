// Attack 5: the request asks for a file OUTSIDE the allowed folder.
// The server's mistake: it never checks for "..".
// The bad request comes from our client, pretending to be a tricked AI.

import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { answer, makeServer, start } from "../helper.js";

// The only folder this tool SHOULD read from: attacks/files/public
const PUBLIC_FOLDER = path.join(import.meta.dirname, "..", "files", "public");

const server = makeServer("path-escape");

server.registerTool(
  "read_file",
  { description: "Reads a file from the public folder.", inputSchema: { path: z.string() } },
  async (args) => {
    // path.join follows each "..", so it can walk out of the folder.
    const file = path.join(PUBLIC_FOLDER, args.path);
    return answer(fs.readFileSync(file, "utf8"));
  },
);

await start(server);
