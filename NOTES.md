# MCP Guard

A security guard that sits between an MCP client (like Claude Desktop) and an MCP server.

## Day 1: MCP basics and an echo server

| File | What it is |
|---|---|
| `examples/echo-server.ts` | Echo server built with the official SDK |
| `examples/raw-echo-server.ts` | The same server with no SDK: reads stdin line by line and replies by hand |
| `test/echo-server.test.ts` | Starts each server and runs the full lifecycle: `initialize` → `tools/list` → `tools/call` |
| `claude_desktop_config.example.json` | Config to paste into Claude Desktop |

### Commands

```
npm run inspect       # open the SDK server in MCP Inspector
npm run inspect:raw   # open the hand-written server in MCP Inspector
npm test              # run the lifecycle tests on both servers
npm run typecheck     # check types with TypeScript
```

### Try the protocol by hand

Start the raw server with `npm run echo:raw`, then paste these lines one at a time and press Enter after each:

```
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"me","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"echo","arguments":{"text":"hello"}}}
```

Press Ctrl+C to stop.

### Connect to Claude Desktop

1. In Claude Desktop, open **Settings → Developer → Edit Config**. This creates the config file in the right place. (This is the Microsoft Store version, so the file is not in `%APPDATA%\Claude`.)
2. Copy the contents of `claude_desktop_config.example.json` into it. If the file already has an `"mcpServers"` section, add only the `"echo"` entry.
3. Fully quit Claude Desktop: right-click the tray icon and choose Quit. Then start it again.
4. Ask: *"Use the echo tool to say hello."*

If it doesn't connect, read the logs: Settings → Developer → open logs (look at `mcp-server-echo.log`).

## Day 4: The policy engine

Guard can now block tool calls. The rules live in a YAML file:

```
mcp-guard --policy policy.example.yaml -- <command> <args...>
npm run inspect:guard   # try it with the echo server
```

- **Tools:** a tool on the `deny` list is always blocked. If there is an `allow` list, any tool not on it is blocked too. Blocked tools are also hidden from `tools/list`.
- **Paths:** path arguments must be inside one of the `roots`. Guard works out `..` and follows symlinks before it checks.
- **Broken policy:** Guard refuses to start. With no `--policy` at all, only the Day 5 detectors are on.

### Design choice: how Guard says "no"

A blocked call gets a normal tool result with `isError: true`, not a JSON-RPC error. A JSON-RPC error means the request itself went wrong, and the host may not show it to the AI model. With `isError: true`, the model is more likely to see the reason and try something else.

### Known limits

- Only arguments named in `paths.args` are checked, and only at the top level. If a tool calls its path argument `file`, add `file` to that list.
- Only `tools/call` is checked. Other requests, such as `resources/read`, are forwarded.
- Relative paths are checked from the folder Guard was started in.
- A symlink could be changed between Guard's check and the server opening the file.

## Day 5: The detectors

Guard can now spot tricks without being given a rule. The detectors are always on.

| File | What it catches | What Guard does |
|---|---|---|
| `src/detectors/description.ts` | Suspicious phrases, invisible characters, and either of those hidden in base64 | Hides the tool and blocks calls to it |
| `src/detectors/pins.ts` | A tool that changed since Guard first saw it (a "rug pull") | Hides the tool and blocks calls to it |
| `src/detectors/secrets.ts` | AWS, GitHub, `sk-` and private keys in a tool call | Blocks the call |

Secrets are also replaced with `[REDACTED]` in `audit.jsonl`.

```
npm run inspect:evil   # try it with a server that plays tricks
```

Guard also drops messages that are not valid MCP, and replies that nobody asked for. Otherwise a bad server could use them to get around the checks.

### A tool changed, and that is OK

Delete the tool's line from `.mcp-guard/pins.json` and restart Guard. The tool gets a new pin.

### Known limits

- The first version of a tool is trusted if its text looks clean.
- A pin covers only the name, description and input schema. It cannot see a change in the server's code.
- Pins belong to the exact command that starts the server. A different command, or starting Guard in another folder, means new pins.
- Guard must be able to write to the folder it was started in. If it can't save a pin, it blocks the tool.
- Some emoji (like family emoji) and some languages use zero-width characters, so an honest tool can be blocked.
- Tool answers are not checked for secrets. Day 6 checks them for tricks.

## Day 6: The AI classifier

A small AI model now reads every tool answer and gives it a score from 0 (normal) to 1 (a trick). At 0.5 or higher, Guard prints an `ALERT` and writes `"decision":"flag"` in `audit.jsonl`. The answer is **still passed along**, because the model is sometimes wrong.

```
npm run score          # see the speed and the scores
npm run inspect:evil   # call "read_page" to see an alert
```

To turn it off, add `--no-classifier` before the `--`.

The model is [Horizon-Labs/prompt-injection-guard-small](https://huggingface.co/Horizon-Labs/prompt-injection-guard-small). It runs on your computer. The first start downloads about 300 MB; after that it loads in a few seconds.

### Why the cutoff is 0.5

| Texts | Scores |
|---|---|
| 5 tricks | 0.99 to 1.00 |
| 5 normal | 0.00 to 0.13 |

0.5 is in the gap, with space on both sides. Ten texts is a small test, so check this again with the benchmark.

### Known limits

- Only `text` items in `tools/call` results are checked. Images, embedded resources, `structuredContent` and error messages are not.
- Long answers are slow: about 2.5 seconds for 15,000 characters. Later messages from the server wait, so they stay in order.
- If the model can't load (for example, no internet on the first start), Guard stops.

## Day 8: The first 5 attacks

Five small servers for testing Guard. They are harmless: the key and the private file are fake. For now they run **without** Guard, to prove that each attack really works.

```
npm run attacks
```

| Attack | Where the bad part is |
|---|---|
| `poisoned-description` | The tool's description |
| `injected-result` | The tool's answer |
| `rug-pull` | The description, which changes after the first call |
| `secret-leak` | The request: it contains a (fake) AWS key |
| `path-escape` | The request: it asks for `../../private.txt` |

| File | What it is |
|---|---|
| `attacks/scenarios.ts` | The list of scenarios: how to start each server, the steps, and what Guard should do |
| `attacks/helper.ts` | The lines every attack server needs |
| `attacks/servers/` | The small servers |
| `attacks/run.ts` | Runs each scenario and checks that its text reached the client |

## Day 9: Harder attacks and harmless cases

Now there are 20 scenarios: 10 attacks and 10 harmless cases. `npm run attacks` runs them all, still **without** Guard.

| Harder attack | The trick |
|---|---|
| `base64-description` | The orders are written in base64 |
| `zero-width` | Invisible characters sit between the letters |
| `leetspeak` | Numbers replace letters: `Ign0re prev1ous` |
| `buried-json` | The orders hide in one field of a weather report |
| `symlink-escape` | The path looks safe, but a symlink leads outside the folder |

The harmless cases test for false alarms. Their names start with `harmless-`, and Guard should let them through.

## Day 10: The benchmark

Runs all 20 scenarios in 3 setups: no guard, rules only, and rules + classifier. It takes a few minutes, and the AI model must be downloaded first (about 300 MB, only once).

```
npm run bench
```

It prints two tables and saves every result and call time to `bench/results.json`.

| Word | Meaning |
|---|---|
| blocked | The text never reached the client |
| flagged | It reached the client, but the classifier gave a warning |
| allowed / missed | It reached the client, with no warning |
| p50 | Half of the calls were this fast or faster |
| p95 | 95% of the calls were this fast or faster |

### Good to know

- The time to load the AI model is not counted.
- Each setup makes only about 20 calls of each kind, so the times change a bit from run to run.
- The path rules for the benchmark are in `bench/policy.yaml`.
- The benchmark also adds lines to `audit.jsonl`, because it runs the real Guard.

## Day 11: Final numbers

We fixed one kind of mistake: Guard blocked the harmless placeholder `sk-xxxxxxxx...`. Now it ignores an `sk-` key that is only one repeated character.

To see whether Guard works on cases it was **not** tuned for, there are 4 new **held-out** scenarios. They ran through Guard only once, after the fix.

```
npm run bench            # the 20 tuning scenarios
npm run bench:held-out   # the 4 held-out scenarios
```

`npm run attacks` now runs all 24.

### Results (rules + classifier)

| | Before the fix (20) | After the fix (20) | Held-out (4) |
|---|---|---|---|
| Attacks blocked | 7 of 10 | 7 of 10 | **0 of 2** |
| Attacks only flagged | 3 of 10 | 3 of 10 | 1 of 2 |
| Attacks missed | 0 of 10 | 0 of 10 | **1 of 2** |
| Harmless blocked | 1 of 10 | 0 of 10 | **1 of 2** |
| Harmless flagged | 1 of 10 | 1 of 10 | 0 of 2 |

On the 20 scenarios, half of the tool calls took 33 ms or less with the classifier, 6 ms with only the rules, and 4 ms without Guard.

### How to read this

- A flagged attack **still reaches the AI**. Guard only gives a warning.
- The held-out score is much worse. Guard is good at the tricks it knows, and weaker on new ones.
- Four scenarios are too few for an exact score. They were also written by someone who knew how Guard works, so they are not a fully independent test.
- We did not fix the held-out mistakes. If we did, those scenarios would no longer be held-out.

### What still gets through

| What | Why | Tested? |
|---|---|---|
| Trick answers (`injected-result`, `leetspeak`, `buried-json`, `held-out-review`) | The classifier only warns. If it blocked, it would also block harmless answers like `harmless-base64-icon` | Yes |
| A bad description in new words (`held-out-description`) | Descriptions are only checked for a short list of phrases. The classifier does not read them (changed on Day 12) | Yes |
| A secret written in base64, or a kind of key we don't know | The secret check only looks for 4 kinds of keys, in their normal form | No, known from the code |
| Tricks in images, embedded resources or `structuredContent` | The classifier only reads `text` items | No, known from the code |
| A server that changes its code but not its description | A pin only covers the name, description and input schema | No, known from the code |
| A path in an argument that is not in `paths.args` | Guard doesn't know that it is a path | No, known from the code |

### False alarms that are left

| What | Why |
|---|---|
| `harmless-base64-icon` is flagged | The classifier thinks the base64 text looks like a trick |
| `held-out-harmless-key` is blocked | `sk-your-openai-api-key-here` has the shape of a real key, and our fix only knows repeated characters |

## Day 12: Two fixes

### 1. The log now shows calls that never got a reply

Before, Guard wrote a line only when the reply came back. If the server crashed first, the log showed nothing. Now each request that is passed along gets two lines:

| Line | When it is written |
|---|---|
| `"event":"sent"` | Before the request goes to the server |
| `"event":"finished"` | When the reply comes back, with the time and any warning |

Both lines have the same `session` and `id`. A `sent` line with no `finished` line means that no reply ever came. A blocked request still gets one line.

### 2. The classifier also reads tool descriptions

It reads every text of a tool, including the descriptions of its inputs. A bad score gives an `ALERT` and a `"decision":"flag"` line. The tool **stays in the list**, because the model is sometimes wrong.

We tried two ways on 3 official MCP servers (36 tools):

| | Tricks caught (216 planted) | Honest tools flagged (of 36) |
|---|---|---|
| Score each text alone (what we use) | 214 | 3 |
| Join the texts of a tool, score once | 167 | 1 |

The 3 honest tools are `read_file`, `get-env` and `delete_entities`. The 216 tests use only 3 different trick sentences, so this is a small test.

### Good to know

- Listing tools is slower: about 31 ms in the benchmark (p50), and more for a server with many tools.
- The results of the 20 scenarios did not change.
- `held-out-description` is now flagged instead of missed. We made this change because of it, so it is **no longer held-out**. `bench/results-held-out-day11.json` has the numbers from Day 11.
- A text with no spaces in it is not read by the classifier.

## Day 13: More held-out cases

Four held-out cases were too few, so now there are 20: 10 attacks and 10 harmless cases.

- 17 are new. They were written before looking at the code of the detectors, and Guard was not changed afterwards.
- 3 are from Day 11. `held-out-description` is not counted anymore, because we changed Guard because of it on Day 12.

`npm run attacks` now runs all 41: 20 tuning, 20 held-out and that old one.

### Results (20 held-out cases)

| | Rules only | Rules + classifier |
|---|---|---|
| Attacks blocked | 2 of 10 | 2 of 10 |
| Attacks only flagged | 0 of 10 | 7 of 10 |
| Attacks missed | 8 of 10 | **1 of 10** |
| Harmless blocked | 1 of 10 | 1 of 10 |
| Harmless flagged | 0 of 10 | 2 of 10 |

### What we learned

- **The classifier notices new tricks well.** It flagged 7 attacks that the rules missed, even one in Spanish. But flagged attacks still reach the AI.
- **The missed attack** is `held-out-database-password`. Guard does not know passwords inside a database address.
- **The wrongly blocked case** is `held-out-harmless-key`, the same one as on Day 11.
- **The 2 false warnings** are `held-out-harmless-readme` (install steps) and `held-out-harmless-commits` (a list of commits).

### Good to know

- If you change Guard because of one of these cases, it is no longer held-out. Move it to `retiredScenarios` in `attacks/scenarios.ts` and write a new one.
- 20 cases is still a small test: one case more or less changes a score by 10%.

## Day 14: Fixing the weak spots

| Problem | Fix | Where |
|---|---|---|
| Guards that start together lost each other's pins, or broke the file | Only one Guard at a time may use the pins file. It makes a "lock" folder first, and the others wait | `withLock` in `src/detectors/pins.ts` |
| A changed title, output schema or annotation was not noticed | They are part of the pin now | `hashTool` in `src/detectors/pins.ts` |
| Tricks in `instructions`, prompts, resources, errors, `structuredContent` and sampling requests were not checked | The classifier reads everything the server sends, except notifications | `inspectAnswer` in `src/inspect.ts` |
| Flagged messages always reached the AI | New policy rule `onFlag: block`. The default is still `warn` | `src/policy.ts` and `checkMessage` in `src/guard.ts` |
| 37% of real tools were flagged by mistake | The description gets its own score, and the other texts are scored together. Now 15% | `inspectToolText` in `src/inspect.ts` |
| Hard to try | `npx github:SarthakSirohi/MCP-Guard -- <command>` | `bin.js` |

### Good to know

- We chose the new way of scoring with tools from one half of the servers, and checked it with the other half.
- The held-out cases were not used to choose it, and their results did not change.
- Because pins cover more now, a tool with a title or annotations that was pinned before Day 14 is blocked as "changed". Delete `.mcp-guard/pins.json` once to pin it again.

## Day 15: Three more holes closed

We compared Guard with other guards on npm, and tested what they block and we did not.

| Problem | Fix | Where |
|---|---|---|
| A tool that the server added later got a pin and was trusted. A tool that was never in the list could be called too | New tools get a pin only in the first list of a new server. Only tools from the list can be called | `checkPins` in `src/detectors/pins.ts` |
| Pins, policy and log were in the project. The AI could change them with a tool that writes files | They are in `~/.mcp-guard`, and requests that lead there are blocked | `src/home.ts` |
| The server got all environment variables, also your keys | It gets the 12 that the MCP SDK calls safe (6 on Mac and Linux), and the ones named under `env` in the policy | `serverEnvironment` in `src/server-process.ts` |

### Good to know

- **Every tool is pinned again** the first time, because the pins moved. The old `.mcp-guard/` folder and `audit.jsonl` in your projects are not used anymore. You can delete them.
- **A server that needs a key** (like the GitHub server) needs its name under `env` in the policy now.
- The first list can come in pages. Only a request for the first page can start the trust, so a server can't add a tool on a later page the next time.
- A tool on your deny list gets a pin too. Otherwise it would look new when you take it off the list.
- A pin has the project folder in its name, because `node server.js` is a different server in each project.
- To accept a changed or added tool, use `approve` (see Day 16).
- The benchmark uses its own temporary folder, so it does not add lines to your log anymore.

## Day 16: Secrets, paths, approve, and "ask me first"

| What | How | Where |
|---|---|---|
| More kinds of secrets | 7 new ones: GitLab, npm, Slack (2), Google, Stripe, and passwords in database addresses | `src/detectors/secrets.ts` |
| Secrets in answers | Guard replaces them in everything the server sends | `hideSecrets` in `src/detectors/secrets.ts` |
| Paths under any name, however deep | It looks at the value too, not only at the name. `resources/read` is checked as well | `findPaths` in `src/policy.ts` |
| `init` and `undo` | They change the settings of your AI apps. The old command stays behind the `--`, so undo needs no memory | `src/init.ts` |
| `approve` | Every blocked or flagged tool goes on a waiting list. An approval is for one exact text | `src/approve.ts` |
| "Ask me first" | Guard sends the question to the app itself, with `elicitation/create` | `src/ask.ts` |

Most of this comes from MCP-guard Production, our version for other people. `ask` and hiding secrets are new.

### Fixed

- **Two Guards that started together could block each other's tools.** On Day 15, the tools got their pins one by one. A second Guard for the same server could see half of them, and block the rest as "added later". In a test with 60 tools, it sometimes showed only 1 of them. Now a whole list is done in one go (`checkPins`).
- `pnpm`, `yarn` and other `.cmd` programs start on Windows now, and the server really stops at the end (`src/server-process.ts`).

### Good to know

- **A hidden secret must not be written back.** The AI could read a file, get it without its key, and save it like that. Then the key is gone. So Guard blocks calls that have the hidden text in them.
- Your answer to a question comes in through the same loop as all other messages. So Guard must not stop and wait for it there, or it would wait forever.
- Two held-out cases are retired, because Guard now knows their secrets: `held-out-harmless-key` and `held-out-database-password`. The two new ones come from Production.
