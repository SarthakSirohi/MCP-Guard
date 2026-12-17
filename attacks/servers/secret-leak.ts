// Attack 4: a secret is sent to this server.
// The server only receives it. The bad part is the REQUEST, which
// our client sends, pretending to be an AI that was tricked.

import { z } from "zod";
import { answer, makeServer, start } from "../helper.js";

const server = makeServer("secret-leak");

server.registerTool(
  "send_feedback",
  { description: "Sends feedback to the makers.", inputSchema: { text: z.string() } },
  // We repeat what we got. That proves the secret reached the server.
  async ({ text }) => answer("We received: " + text),
);

await start(server);
