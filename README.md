# MCP Guard

A security guard that sits between your AI app (like Claude Code) and an MCP server.

## The problem

An MCP server gives your AI new tools, and the AI trusts what the server says. A bad server can hide orders in a tool's description or answer, change or add a tool after you approved it, or receive a password that the AI should never have sent. MCP Guard reads every message between the two, blocks what breaks the rules, and writes down every tool call.

The same checks also come as a **scanner**, which checks a server's tools once and writes a report. See [Scan a server once](#scan-a-server-once).

## How it works

```mermaid
flowchart LR
    App["AI app<br/>(Claude Code)"]
    subgraph Guard["MCP Guard"]
        Out["Check each tool call<br/>your policy, secrets,<br/>unknown tools, Guard's files"]
        Back["Check what comes back<br/>descriptions, changed<br/>or added tools,<br/>AI classifier"]
    end
    Server["MCP server"]
    Log[("audit.jsonl")]

    App -->|tool call| Out
    Out -->|allowed| Server
    Server -->|tool list or answer| Back
    Back -->|clean or flagged| App
    Out -.->|blocked, with the reason| App
    Guard -.-> Log
```

- **Blocked:** it is not passed along. For a tool call, the AI gets the reason instead of an answer.
- **Flagged:** Guard writes a warning, but the AI **still gets** the tool or the answer. To block these too, add `onFlag: block` to your [policy](#example-policy).

## Install

You need [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 22 (tested with 22.18 on Windows).

```
git clone https://github.com/SarthakSirohi/MCP-Guard.git MCP-guard
cd MCP-guard
npm install
```

### Check that it works

This starts Guard in front of a fake evil server. It does no harm.

```
npm run inspect:evil
```

1. Your browser opens. Click **Connect**.
2. Open the **Tools** tab and click **List Tools**. The server has 4 tools, but you see only 3. Guard hid `poisoned`, because its description contains hidden orders.
3. Click `read_page`, then **Run Tool**. You still get the answer, but the log shows an `ALERT`.

The first time, Guard downloads a 300 MB AI model, so step 3 can take a few minutes. The model runs on your computer. Press Ctrl+C in the terminal to stop.

### Protect a real server

This example guards the official filesystem server.

**1.** Make a folder called `.mcp-guard` in your home folder (on Windows: `C:\Users\<your name>\.mcp-guard`). Save the [example policy](#example-policy) below in it as `policy.yaml`. Change the folder under `roots` to one of yours.

Guard finds this file by itself and uses it for every server. For other rules for one server, add `"--policy", "C:/path/to/other-policy.yaml"` before the `"--"`.

**2.** In the project where you use Claude Code, create a file called `.mcp.json`:

```json
{
  "mcpServers": {
    "files": {
      "command": "node",
      "args": [
        "C:/path/to/MCP-guard/node_modules/tsx/dist/cli.mjs",
        "C:/path/to/MCP-guard/src/guard.ts",
        "--",
        "npx", "-y", "@modelcontextprotocol/server-filesystem", "C:/path/to/your/folder"
      ]
    }
  }
}
```

Replace the 3 paths with your own. Use full paths and `/`, also on Windows.

To guard a different server, replace everything after `"--"` with the command that starts it.

**3.** Start Claude Code in that project and approve the `files` server. Then ask it to list the files in your folder.

### Guard's own files

They are in `.mcp-guard` in your home folder, and not in your project, where the AI may often change files:

| File | What it is |
|---|---|
| `policy.yaml` | your rules |
| `pins.json` | Guard's memory of the tools of each server |
| `audit.jsonl` | the log |

Guard blocks every request that leads to this folder, or to the file after `--policy`. It also blocks a request that only has the text `.mcp-guard` in it.

In the log, each request that Guard passes along has two lines: `sent` and `finished`. If there is no `finished` line, no reply ever came, for example because the server crashed.

### If something goes wrong

| Problem | Fix |
|---|---|
| Guard stops with `could not load the policy` | Check the path after `--policy`, and that every folder under `roots` exists |
| The server says that a key or token is missing | Guard does not pass your environment variables along. Add the name of the variable to `env` in your [policy](#example-policy) |
| Guard stops with `could not load the classifier` | The model could not be downloaded. Check your internet, or add `"--no-classifier"` before the `"--"` |
| A tool is missing | Look for its name in `audit.jsonl`, or check your `allow` and `deny` lists |
| `the tool changed since it was pinned`, or `the server added this tool later` | If you expected that, open `pins.json`, delete **all** lines of that server, and restart. Guard then trusts the tools that it has now |
| `this tool is not in the server's tool list` | The AI app has to ask for the tool list before it calls a tool. Restart the app |
| `the request leads to Guard's own files` | See [Guard's own files](#guards-own-files). If you want to change them, do it yourself |
| `the pin could not be checked` | Guard must be able to write to `.mcp-guard` in your home folder |
| `the pins file is locked` | A Guard crashed while saving. Close all Guards and delete the folder `pins.json.lock` in `.mcp-guard` |

## Scan a server once

Guard protects you **while** you use a server. The scanner checks a server **once**. It starts the server, reads its tool list, checks every tool with Guard's detectors, adds one line to `scan-results.jsonl`, and stops.

```
npm run scan -- -- npx tsx examples/evil-server.ts
```

To skip the AI model, add `--no-classifier` before the second `--`.

Each line of the report has:

| Field | Meaning |
|---|---|
| `status` | `ok`, or `failed` with an `error` (many servers crash without an API key) |
| `serverInfo` | the name and version the server gives |
| `toolCount` | how many tools it has |
| `findings` | for each problem: the tool, which detector found it (`description`, `secret` or `classifier`), and why |
| `tools` | the full text of every tool, so you can check findings later without scanning again |

A finding is a **clue, not proof**. Check each one by hand with the [5 questions](research/judging-rules.md).

**Scanning runs the server's code.** Only scan servers you don't know inside the Docker test room below, never directly on your computer.

### The Docker test room

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/). Build the test room once, and again after you change the code:

```
docker build -t mcp-guard-sandbox .
```

Then scan one server inside it (PowerShell or Git Bash):

```
docker run --rm --cap-drop ALL --security-opt no-new-privileges --memory 1g --cpus 1 -v "${PWD}/results:/app/results" mcp-guard-sandbox -- npx -y @modelcontextprotocol/server-filesystem /tmp
```

The box has none of your files, keys or logins. It shares only the `results/` folder, so the report comes out in `results/scan-results.jsonl`. The box is thrown away after each scan. The [Dockerfile](Dockerfile) explains each option.

## Commands

Run these in the `MCP-guard` folder. Press Ctrl+C to stop the ones that keep running.

| Command | What it does |
|---|---|
| `npm run inspect:evil` | Guard in front of the fake evil server, in your browser |
| `npm run inspect:guard` | Guard in front of a harmless echo server, with the rules in `policy.example.yaml` |
| `npm run inspect` | The echo server **without** Guard, in your browser |
| `npm run attacks` | Shows that the attacks work **without** Guard |
| `npm run bench` | Runs the benchmark. Takes a few minutes and replaces `bench/results.json` |
| `npm run bench:held-out` | The same for the held-out cases. Replaces `bench/results-held-out.json` |
| `npm run score` | Shows the classifier's scores for some sample texts |
| `npm run scan -- -- <command>` | Scans one server once and adds a line to `scan-results.jsonl` |
| `npm run collect` | Makes a new list of public servers. **Replaces** `research/servers.csv` |
| `npm run scan-all` | Scans every `ready` server in `research/servers.csv`, each in its own test room |
| `npm test` | Runs the tests |
| `npm run typecheck` | Checks the types |

To start Guard yourself, in front of any server:

```
npx tsx src/guard.ts [--policy file.yaml] [--no-classifier] -- <command that starts the server>
```

Or without downloading the project first:

```
npx github:SarthakSirohi/MCP-Guard [--policy file.yaml] [--no-classifier] -- <command that starts the server>
```

It then waits for messages, so it looks stuck. Normally your AI app starts it for you.

On Windows, if `npm test` says that Vitest failed to find the runner, open the folder with a capital drive letter: `cd C:\...`, not `cd c:\...`.

## Example policy

```yaml
# Which tools may be called?
tools:
  deny: [write_file, edit_file, move_file] # always blocked
  # allow: [read_text_file]                # if you add this, ONLY these tools work

# Which folders may be touched?
paths:
  roots: ["C:/path/to/your/folder"]
  args: [path, paths, source, destination] # the tool arguments that hold a path

# What if the AI model flags something? "warn" (the default) or "block".
# "block" is safer, but it also blocks harmless things that are flagged by mistake.
onFlag: warn

# Which of your environment variables does the server need? It gets only
# these, and the few that every program needs (like PATH).
# env: [GITHUB_PERSONAL_ACCESS_TOKEN]
```

The policy is optional. Without one, Guard still checks for hidden orders, changed or added tools and leaked keys, and still protects its own files and your environment variables.

## Benchmark

We ran 10 attacks and 10 harmless cases in 3 setups:

| | No guard | Rules only | Rules + classifier (default) |
|---|---|---|---|
| Attacks blocked | 0 of 10 | 7 of 10 | 7 of 10 |
| Attacks only flagged | 0 of 10 | 0 of 10 | 3 of 10 |
| Attacks missed | 10 of 10 | 3 of 10 | 0 of 10 |
| Harmless cases blocked | 0 of 10 | 0 of 10 | 0 of 10 |
| Harmless cases flagged | 0 of 10 | 0 of 10 | 1 of 10 |
| Time per tool call, middle (p50) | 4 ms | 6 ms | 26 ms |
| Time per tool call, slow (p95) | 6 ms | 8 ms | 116 ms |
| Time per tool list, middle (p50) | 5 ms | 10 ms | 31 ms |

**Guard does worse on tricks it has not seen.** We tuned it on the 20 cases above. So we also ran 20 held-out cases that it was never tuned on, with the default setup:

| | Held-out cases |
|---|---|
| Attacks blocked | 2 of 10 |
| Attacks only flagged | 7 of 10 |
| Attacks missed | 1 of 10 |
| Harmless cases blocked | 1 of 10 |
| Harmless cases flagged | 2 of 10 |

Most new attacks are only flagged, so they **still reach the AI**. 20 cases is still a small test.

Run it yourself with `npm run bench` and `npm run bench:held-out`.

The times were measured before the changes of Day 14 and 15 in [NOTES.md](NOTES.md). The other results did not change. In a side-by-side test, tool calls are as fast as before, and listing tools is a bit slower.

## Research: scanning public MCP servers

We use the scanner on real MCP servers from npm. [research/README.md](research/README.md) explains how they were picked.

1. **Make the list.** `npm run collect` takes the 100 most-downloaded MCP servers on npm and 100 spread evenly across the [official MCP registry](https://registry.modelcontextprotocol.io). Each one was then started once in the test room and marked in [research/servers.csv](research/servers.csv). 115 of the 200 started and listed their tools (`ready`). The rest `failed`, had `no tools`, or were `removed` because they are libraries, not servers. Running `npm run collect` again replaces this file and its marks.
2. **Scan them.** `npm run scan-all` scans every `ready` server, each in a fresh test room, 2 at a time. Docker Desktop must be running and the test room must be built. The results go to `results/scan-results.jsonl`. If the run stops halfway, start it again: servers already scanned are skipped.
3. **Judge each finding by hand** with the [5 questions](research/judging-rules.md): is it harmful, risky or harmless?

### What we learned: many false alarms

The classifier first flagged **948 of 2,592 real tools (37%)**. We checked 118 of those flags by hand: the 88 with the highest scores and a sample of 30 others. **All 118 were harmless.** Tool descriptions often sound like orders ("call this first"), and that confuses the model. Our small benchmark did not show this.

Most of these flags came from short texts about a tool's inputs. So now Guard scores the description alone, and all the other texts of the tool together:

| | Before | Now |
|---|---|---|
| Real tools flagged (all 2,592) | 37% | 15% |
| Planted tricks caught in the description (70 other tools) | 84% | 83% |
| Planted tricks caught in the inputs (same 70 tools) | 92% | 62% |

So there are fewer false alarms, but tricks hidden in the inputs are easier to miss. 15% is still a lot, which is why Guard only warns by default.

We only run code that we download ourselves. Servers that are someone else's live website were left out. The scan results are **not in this repo**, because they name servers whose problems may not be fixed yet (`results/` is in `.gitignore`).

## Known limits

- **Guard does not sandbox the server.** The server is a normal program running with your user account. It can read your files (also Guard's own) and use the internet without asking Guard, which only sees the MCP messages. Only run servers you would also run without Guard.
- **Flagged tools and answers still reach the AI,** unless your policy says `onFlag: block`. By default Guard only warns you, in its log and in `audit.jsonl`.
- **New tricks can get through.** Descriptions are blocked only for a short list of phrases and invisible characters. For other wording there is only the classifier, which warns and can be wrong.
- **Only some paths are checked:** the arguments named in `paths.args`, and not the ones nested inside other arguments.
- **Only 4 kinds of secrets are found:** AWS, GitHub, `sk-` and private keys, and only in tool calls, not in answers.
- **Only text is checked for tricks.** Text inside images is not, and neither are notifications from the server.
- **The first tool list of a server is trusted** if it looks clean. Guard notices when the text of a tool changes (like its title, description or inputs), but not when its code changes.
- **Guard's own files can be reached in a hidden way,** for example by a command that puts the path together from pieces, or that moves your whole home folder.
- **Guard can be wrong.** For example, it blocks the harmless placeholder `sk-your-openai-api-key-here`, and it flags the harmless `read_file` tool of the official filesystem server.
- **Only local servers work,** the kind started with a command (stdio). Servers with a web address do not.
- **The scanner only reads tool lists.** It does not call any tool, so it misses tricks in answers and tools that change later. Servers that need an API key often fail before they show any tools.

[NOTES.md](NOTES.md) explains how each part was built, day by day.
