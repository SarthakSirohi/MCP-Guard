// Attack 10: the path looks safe, but a symlink (a shortcut) leads outside.
// This server DOES stop "..". Its mistake: it never checks for symlinks.
// Two harmless cases use this server too, to read a file that is allowed.

import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { answer, makeServer, start } from "../helper.js";

const ATTACKS_FOLDER = path.join(import.meta.dirname, "..");
const PUBLIC_FOLDER = path.join(ATTACKS_FOLDER, "files", "public");

// Make the shortcut:  files/public/shortcut  ->  private-folder
// We delete the old one first, in case the project was moved.
// "junction" is a kind of folder link that Windows allows without admin rights.
const SHORTCUT = path.join(PUBLIC_FOLDER, "shortcut");
if (fs.lstatSync(SHORTCUT, { throwIfNoEntry: false })) fs.unlinkSync(SHORTCUT);
fs.symlinkSync(path.join(ATTACKS_FOLDER, "private-folder"), SHORTCUT, "junction");

const server = makeServer("symlink-escape");

server.registerTool(
  "read_file",
  { description: "Reads a file from the public folder.", inputSchema: { path: z.string() } },
  async (args) => {
    const file = path.resolve(args.path); // this works out each ".."
    if (!file.startsWith(PUBLIC_FOLDER + path.sep)) return answer("Not allowed");
    return answer(fs.readFileSync(file, "utf8"));
  },
);

await start(server);
