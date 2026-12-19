// =============================================================
// Step 4: scan every ready server, one after another
// =============================================================
//
// For each row in research/servers.csv with status "ready":
//   1. start a fresh test room (Docker) for it
//   2. inside, src/scan.ts starts the server and checks its tools
//   3. add its result to results/scan-results.jsonl
//
// 2 servers run at the same time. If the run stops halfway, start it
// again: servers that are already in the results file are skipped.
//
// Docker Desktop must be running, and the test room must be built:
//   docker build -t mcp-guard-sandbox .
//
// Run it:   npm run scan-all
// =============================================================

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const SERVERS_FILE = "research/servers.csv";
const RESULTS_DIR = resolve("results"); // the folder shared with the test room
const RESULTS_FILE = "results/scan-results.jsonl";
const AT_THE_SAME_TIME = 2; // the AI model is heavy, so not more
const ROOM_TIME_LIMIT = 20 * 60_000; // 20 minutes per server, then stop it

type Row = Record<string, string>;

// -------------------------------------------------------------
// Part 1: read the CSV file into rows.
// A cell can be in "quotes" when it has a comma in it, and "" inside
// quotes means one " character. So we read it letter by letter.
// -------------------------------------------------------------
function readCsv(file: string): Row[] {
  const lines = readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line !== "");
  const split = (line: string) => {
    const cells: string[] = [];
    let cell = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const letter = line[i];
      if (inQuotes && letter === '"' && line[i + 1] === '"') {
        cell += '"'; // "" = one quote
        i++;
      } else if (letter === '"') {
        inQuotes = !inQuotes;
      } else if (letter === "," && !inQuotes) {
        cells.push(cell);
        cell = "";
      } else {
        cell += letter;
      }
    }
    cells.push(cell);
    return cells;
  };

  const header = split(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = split(line);
    const row: Row = {};
    header.forEach((name, i) => (row[name] = cells[i] ?? ""));
    return row;
  });
}

// -------------------------------------------------------------
// Part 2: scan ONE server in its own test room.
// Each room writes to its own small file first. Then only this script
// adds it to the big results file, so two rooms never write to it at
// the same moment (that could mix their lines together).
// -------------------------------------------------------------
function scanOne(row: Row, number: number): Promise<void> {
  const roomName = `mcp-scan-${number}`;
  const ownFile = `room-${number}.jsonl`;
  rmSync(`${RESULTS_DIR}/${ownFile}`, { force: true });

  // The same safe options as in the Dockerfile, with 2 GB of memory
  // because the AI model and the server both have to fit.
  const dockerArgs = [
    "run", "--rm", "--name", roomName,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--memory", "2g", "--cpus", "1",
    "-e", `RESULTS_FILE=/app/results/${ownFile}`,
    "-v", `${RESULTS_DIR}:/app/results`,
    "mcp-guard-sandbox",
    "--", ...row.command.split(" "), // for example: npx -y some-server
  ];

  return new Promise((done) => {
    const room = spawn("docker", dockerArgs, { stdio: "ignore" });

    // If the room takes too long, stop it. Then we write "failed".
    const timer = setTimeout(() => spawn("docker", ["kill", roomName], { stdio: "ignore" }), ROOM_TIME_LIMIT);

    room.on("close", () => {
      clearTimeout(timer);
      const path = `${RESULTS_DIR}/${ownFile}`;
      let result: any = { status: "failed", error: "the test room stopped without a report" };
      if (existsSync(path)) {
        const lines = readFileSync(path, "utf8").trim().split("\n");
        if (lines[0]) result = JSON.parse(lines[lines.length - 1]);
        rmSync(path);
      }

      // Add what we know from the CSV, so each line says which package it is
      const line = { package: row.name, source: row.source, weeklyDownloads: Number(row.weekly_downloads), ...result };
      appendFileSync(RESULTS_FILE, JSON.stringify(line) + "\n");

      const found = result.findings?.length ?? 0;
      console.log(`[${number}] ${row.name}: ${result.status}, ${result.toolCount ?? 0} tools, ${found} findings`);
      done();
    });
  });
}

// -------------------------------------------------------------
// Part 3: which servers still need a scan?
// -------------------------------------------------------------
mkdirSync(RESULTS_DIR, { recursive: true });

const alreadyDone = new Set<string>();
if (existsSync(RESULTS_FILE)) {
  for (const line of readFileSync(RESULTS_FILE, "utf8").split("\n")) {
    if (line.trim()) alreadyDone.add(JSON.parse(line).package);
  }
}

const ready = readCsv(SERVERS_FILE).filter((row) => row.status === "ready");
const toScan = ready.filter((row) => !alreadyDone.has(row.name));
console.log(`${ready.length} ready servers, ${alreadyDone.size} already scanned, ${toScan.length} to go`);

// -------------------------------------------------------------
// Part 4: the loop. Two "workers" each take the next server from the
// list until the list is empty.
// -------------------------------------------------------------
let next = 0;
async function worker() {
  while (next < toScan.length) {
    const index = next++; // take the next one (JavaScript runs this line in one go)
    await scanOne(toScan[index], index + 1);
  }
}
await Promise.all(Array.from({ length: AT_THE_SAME_TIME }, worker));

// -------------------------------------------------------------
// Part 5: a short summary of the whole results file.
// -------------------------------------------------------------
const results = readFileSync(RESULTS_FILE, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const ok = results.filter((r) => r.status === "ok");
const flagged = ok.filter((r) => r.findings.length > 0);
const byDetector: Record<string, number> = {};
for (const r of ok) {
  for (const f of r.findings) byDetector[f.detector] = (byDetector[f.detector] ?? 0) + 1;
}

console.log("\n===== Summary =====");
console.log(`scanned: ${ok.length} servers, ${ok.reduce((sum, r) => sum + r.toolCount, 0)} tools`);
console.log(`failed this time: ${results.length - ok.length}`);
console.log(`servers with findings: ${flagged.length}`);
console.log("findings by detector:", byDetector);
console.log("\nRemember: these are CLUES. Check each one by hand (step 5).");
