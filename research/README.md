# Research: auditing public MCP servers

How the list of servers in `servers.csv` was made. Your write-up should
explain this, because readers will ask "why these servers?"

## Step 3: picking the servers (December 2026)

**Where from.** Two public lists, read by `npm run collect`:

1. **npm**: the 1,000 packages found with the search `keywords:mcp-server`.
   The **100 with the most weekly downloads** were kept ("popular").
2. **The official MCP registry** (registry.modelcontextprotocol.io): every
   server, newest version only. 22,519 of them can be installed from npm.
   They were sorted by name and **every 225th** was kept, which gives 100
   ("registry"). Servers already in the popular list were left out first.

**Only npm packages.** Servers that are someone else's live website
("remote" servers) were left out. We only test code we run ourselves, in
our own test room. We never attack other people's services.

**Checking each server.** For each package:

1. Packages with no start command were **removed**: they are libraries
   for building servers, not servers.
2. The start command was taken from the package's README when it had one.
   Otherwise the commands tried were: a start command with "mcp" in its
   name, then `<package> mcp`, then the plain package.
3. Each command was started in the Docker test room (see `Dockerfile`),
   with no API keys, up to 4 commands per server. The first one that
   answered with a tool list was kept.
4. Each try had **3 minutes**. The test room starts empty every time, so
   `npx` downloads the whole server first: big ones needed over a minute
   just for that. (A first round with 60 seconds wrongly failed them.)

## The columns in servers.csv

| Column | Meaning |
|---|---|
| `name` | the npm package |
| `command` | how to start it (the one that worked, or the first one tried) |
| `source` | `npm` (popular) or `registry` (even spread) |
| `weekly_downloads` | from npm, at the time of collecting |
| `status` | `ready`, `failed`, `no tools` or `removed` |
| `tool_count` | how many tools it has (ready servers only) |
| `notes` | why it failed or was removed, and "needs a key" / "needs arguments" |

## Known limits (say these in the write-up)

- **No API keys were given.** Servers that need a key often crash at start,
  so they could not be scanned. Paid or private services are missing.
- **One moment in time.** Packages change. Run `npm run collect` again to
  get today's list; it will not be the exact same one.
- **"Popular" = npm downloads.** Downloads can come from bots and CI, so
  they are only a rough sign of how widely a server is used.
