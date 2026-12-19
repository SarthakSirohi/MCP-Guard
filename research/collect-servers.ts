// =============================================================
// Step 3: make the list of servers to scan
// =============================================================
//
// Two places list MCP servers, and both answer with data (JSON):
//   1. the official MCP registry  (registry.modelcontextprotocol.io)
//   2. npm, the store for Node packages  (registry.npmjs.org)
//
// We pick about 200 servers:
//   - 100 POPULAR ones: the most weekly downloads on npm
//   - 100 from the REGISTRY: an even spread, big and small
// and write them to research/servers.csv.
//
// We keep ONLY npm packages: code we download and run in our own test
// room. "Remote" servers are someone else's live website: we never
// test those.
//
// Run it:   npm run collect
// =============================================================

import { writeFileSync } from "node:fs";

const OUTPUT_FILE = "research/servers.csv";
const POPULAR_COUNT = 100;
const REGISTRY_COUNT = 100;
const MAX_PAGES = 5000; // safety stop for the registry, so it can't loop forever

// One row of the CSV file
type Server = {
  name: string; // the npm package name
  source: "npm" | "registry";
  weeklyDownloads: number;
  notes: string; // things to check by hand, like "needs a key"
};

// Helper: get a web address and read the answer as JSON.
async function getJson(url: string): Promise<any> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

// -------------------------------------------------------------
// Part 1: the official registry.
// It gives 100 servers per page. "nextCursor" says where the next
// page starts. No nextCursor = that was the last page.
// -------------------------------------------------------------
async function getRegistryServers(): Promise<Server[]> {
  const found = new Map<string, Server>(); // name -> server (no doubles)
  let cursor: string | undefined;
  let page = 0;

  do {
    page++;
    // version=latest: only the newest version of each server
    let url = "https://registry.modelcontextprotocol.io/v0/servers?limit=100&version=latest";
    if (cursor) url += "&cursor=" + encodeURIComponent(cursor);
    const data = await getJson(url);

    for (const entry of data.servers) {
      for (const pkg of entry.server.packages ?? []) {
        // Only npm packages that talk over stdio (like our scanner does)
        if (pkg.registryType !== "npm" || pkg.transport?.type !== "stdio") continue;

        // Write down what will need help to start
        const notes: string[] = [];
        if ((pkg.environmentVariables ?? []).some((v: any) => v.isRequired)) notes.push("needs a key");
        if ((pkg.packageArguments ?? []).some((a: any) => a.isRequired)) notes.push("needs arguments");

        found.set(pkg.identifier, {
          name: pkg.identifier,
          source: "registry",
          weeklyDownloads: 0, // filled in later
          notes: notes.join("; "),
        });
      }
    }

    cursor = data.metadata?.nextCursor;
    if (page % 50 === 0) console.log(`registry page ${page}: ${found.size} npm servers so far`);
  } while (cursor && page < MAX_PAGES);

  // Stopped early = the list is cut off, and the spread would be wrong.
  if (cursor) throw new Error(`the registry has more than ${MAX_PAGES} pages: raise MAX_PAGES`);

  return [...found.values()];
}

// -------------------------------------------------------------
// Part 2: npm search. Packages tagged "mcp-server".
// npm gives at most 250 per page; we read 4 pages (1000 packages),
// then keep the ones with the most weekly downloads.
// -------------------------------------------------------------
async function getPopularNpmServers(): Promise<Server[]> {
  const found = new Map<string, Server>();

  for (let from = 0; from < 1000; from += 250) {
    const url = `https://registry.npmjs.org/-/v1/search?text=keywords:mcp-server&size=250&from=${from}`;
    const data = await getJson(url);
    for (const item of data.objects) {
      found.set(item.package.name, {
        name: item.package.name,
        source: "npm",
        weeklyDownloads: item.downloads?.weekly ?? 0,
        notes: "",
      });
    }
    console.log(`npm search: ${found.size} packages so far`);
    if (data.objects.length < 250) break; // last page
  }

  // Most downloads first, then keep the top ones
  const sorted = [...found.values()].sort((a, b) => b.weeklyDownloads - a.weeklyDownloads);
  return sorted.slice(0, POPULAR_COUNT);
}

// -------------------------------------------------------------
// Part 3: pick an EVEN SPREAD from the registry.
// Sort by name, then take every Nth one. Same input = same list,
// so anyone can repeat your choice (important for research!).
// -------------------------------------------------------------
function pickEvenly(servers: Server[], count: number): Server[] {
  const sorted = [...servers].sort((a, b) => a.name.localeCompare(b.name));
  if (sorted.length <= count) return sorted;

  const step = sorted.length / count;
  const picked: Server[] = [];
  for (let i = 0; i < count; i++) {
    picked.push(sorted[Math.floor(i * step)]);
  }
  return picked;
}

// Weekly downloads of one package, from npm's download counter.
async function getWeeklyDownloads(name: string): Promise<number> {
  try {
    const data = await getJson(`https://api.npmjs.org/downloads/point/last-week/${name}`);
    return data.downloads ?? 0;
  } catch {
    return 0; // not on npm (any more), or too new to have numbers
  }
}

// Helper: one CSV cell. A cell with a comma or a quote needs "quotes".
function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// -------------------------------------------------------------
// Part 4: put it all together and write the file.
// -------------------------------------------------------------
const popular = await getPopularNpmServers();
const registry = await getRegistryServers();

// Remove registry servers that are already in the popular list
const popularNames = new Set(popular.map((s) => s.name));
const registryPick = pickEvenly(
  registry.filter((s) => !popularNames.has(s.name)),
  REGISTRY_COUNT,
);

// The registry doesn't say how popular a server is, so ask npm
console.log("getting download counts for the registry servers...");
for (const server of registryPick) {
  server.weeklyDownloads = await getWeeklyDownloads(server.name);
}

const all = [...popular, ...registryPick];
const lines = ["name,command,source,weekly_downloads,notes"];
for (const s of all) {
  const command = `npx -y ${s.name}`;
  lines.push([s.name, command, s.source, s.weeklyDownloads, s.notes].map(csvCell).join(","));
}
writeFileSync(OUTPUT_FILE, lines.join("\n") + "\n");

console.log(`\nDone: ${all.length} servers written to ${OUTPUT_FILE}`);
console.log(`  ${popular.length} popular (npm), ${registryPick.length} from the registry`);
console.log(`  (the registry has ${registry.length} npm servers in total)`);
