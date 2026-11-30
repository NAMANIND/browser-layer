# browser-layer

Agents that drive a browser pay for it on every step: a screenshot, or a whole-page dump, read again after each click.
browser-layer gives the agent a short text map of the page and answers each action with only what changed, so the same
task takes fewer tokens and fewer steps.

- **A numbered text map of every page.** Regions, fields, actions, lists and links, each with a number. The agent
  reads text and acts by number or by name: no screenshots, no DOM dumps.
- **Every action answers with what changed.** That answer is the new state; the agent reads nothing after it.
- **Lists and tables as records.** `get --all` follows a list to its end and says how it ended; `query` builds one
  table from a list and each record's own page, and says how complete it is.
- **Many pages in one call.** `tab`, `each` and `open` take several addresses and fetch them in parallel.
- **Your own Chrome, if you want it.** You sign in yourself (`login`), or the agent works in tabs of its own inside
  the Chrome you already use (`attach`, `adopt`).
- **Any agent.** A command-line tool for anything with a shell, one MCP tool for the rest, and one manual:
  `browser-layer help` and the agent skill are the same text.

It drives the Chrome, Edge or Chromium you already have, on macOS, Linux or Windows. It is open source (Apache-2.0), says it
is automated, and reports `blocked:` when a site refuses it; it does not evade bot detection.

```bash
npm install -g browser-layer     # Node.js 22 or newer
npx skills add NAMANIND/browser-layer    # teach Claude Code, Codex, Cursor
browser-layer tab news.ycombinator.com
```

## Benchmarks

Same agent, same prompts, same checks; only the browser tool changes. One agent family, small fixture and local sites:
these show a pattern, not a general result. Method, tasks, raw rows and every rerun: [bench/RESULTS.md](bench/RESULTS.md).

**Against Browser Use 1.0 CLI** (current `browser-harness` 0.1.15), Claude Code with Haiku, 14 tasks, 5 runs each,
140 runs, 30 Nov 2026:

| | browser-layer | Browser Use 1.0 |
|---|---|---|
| Runs passed | 69/70 | 70/70 |
| Tokens | **4.06M** | 7.78M |
| Steps | **328** | 521 |
| Time | **21.3 min** | 29.0 min |
| Cost | **$0.19** | $0.32 |

Browser Use writes Python against the browser; browser-layer takes commands only. The guard that holds both to driving the
page refused 92 of Browser Use's calls and 21 of ours, and a refused call counts as a step, so part of the step gap is the guard.

**Where Browser Use is ahead.** On two long open-web tasks (browser-layer 0.1.5, run on Codex, 2 runs each) Browser Use won
one outright: on bu2-178 it took 50 to 64 steps and 3.2M to 3.7M input tokens against our 195 to 202 steps and 18M to 20M,
and scored higher. Its agent fetched many pages in one script; ours opened them one at a time. That run was not repeated on
the current build, and `query` was built for this case but has not been measured against Browser Use.
It also sells a cloud with stealth and CAPTCHA handling; browser-layer has neither.

**Against agent-browser and Playwright CLI.** With Claude Code (Sonnet) on ten small scenarios, 3 runs each
(browser-layer 0.1.4, 12 Nov): browser-layer 30/30 with 5.80M tokens and 127 steps; Browser Use 1.0.0 30/30 with 5.92M
and 121; agent-browser 0.41.0 30/30 with 8.80M and 196. Level with Browser Use, a third fewer tokens than agent-browser.
On eight end-to-end tasks with cursor-agent (one run each; three tasks rerun after two fixes, first run in RESULTS.md):

| | browser-layer | agent-browser 0.41.0 | playwright-cli 0.1.22 |
|---|---|---|---|
| Tasks passed | 8/8 | 8/8 | 8/8 |
| Tokens | **1.03M** | 1.97M | 1.91M |
| Steps | **47** | 64 | 83 |
| Time | **3.2 min** | 5.8 min | 4.9 min |


## Install

Needs Node.js 22 or newer, on macOS, Linux or Windows.

```bash
npm install -g browser-layer
browser-layer browser        # which browser it will drive
```

If the shell says `browser-layer: command not found`, npm's global folder is not on your `PATH`. Add it
(to `~/.zshrc` or `~/.bashrc`; on Windows, add the folder `npm prefix -g` prints to the user `Path`):

```bash
export PATH="$(npm prefix -g)/bin:$PATH"
```

browser-layer drives a browser you already have: Google Chrome, then Microsoft Edge, then Chromium,
whichever it finds first (every Windows machine has Edge). To pick one, set `BROWSER_LAYER_BROWSER` to
its executable. On a machine with none, such as a server or a container, download Chromium once:

```bash
browser-layer install              # macOS, Windows, or Linux with the system libraries present
browser-layer install --with-deps  # Linux: also installs the libraries Chromium needs (uses sudo)
```

### As an MCP tool

For agents without a shell (the Claude app, the API), one tool, `browser`, takes the same command line:

```bash
claude mcp add browser-layer -- browser-layer mcp
```

Claude desktop: add to `claude_desktop_config.json`

```json
{ "mcpServers": { "browser-layer": { "command": "browser-layer", "args": ["mcp"] } } }
```

The tool's description is the manual; `--session <name>` in the command gives the agent its own tabs.

## Use

```bash
browser-layer tab google.com/travel/flights   # opens a live tab; answers with the page map
browser-layer type 15 Mumbai                  # answers with what changed
browser-layer click "Search"                  # a control by ref or by name
browser-layer steps 'type 15 Pune --enter; click "Search"'   # several steps in one call
browser-layer read 231                        # one region in full
browser-layer get 233 --sort c11 --limit 3    # a list or table as records (TSV)
browser-layer query 'from https://shop.example/tools all pages; follow; want Availability'   # one table from a list and its records' pages
browser-layer net                             # the API calls the page made
browser-layer stop
```

**Many pages, many agents**: `browser-layer open --out pages.txt <url…>` (plain HTTP) and
`browser-layer each --out pages.txt 'read' <url…>` (live tabs) fetch in parallel and write each page under a
`== address` header line, so `rg -n` and `sed -n` work on the file. Agents share one browser with
`--session <name>` (or `BROWSER_LAYER_SESSION`): each has its own tabs, and `stop` in a named session closes
only those.

**Long answers**: an answer over 20,000 characters is saved whole to `<home>/results/` and the reply gives its first
4,000 characters and how to take the rest with `rg -n`, `sed -n`, `tail -c` or `jq`, so one big page or `eval` result
never fills the agent's context.
With `--out <file>` on `open`, `read`, `find` or `get` the whole result goes to a file and the reply shows its first
1,500 characters.

`browser-layer help` lists every command. A background daemon keeps the browser and its tabs alive
between commands and exits after 30 idle minutes. Its state (profile, cookies, last page) lives in
`~/.browser-layer`, or `BROWSER_LAYER_HOME`.

**Fast path** (`open`): plain HTTP, no browser at all. It works when the content is in the HTML the server
sends; pages built by JavaScript, and every form, need a live tab.

**Signing in**: `browser-layer login <url>` opens a normal browser window on the agent's profile. You
sign in yourself (passwords, 2FA and passkeys stay with you), close it, and the agent stays signed in.

**Your own Chrome**: to use the browser you are already signed in with, run `browser-layer attach`. It opens
Chrome's `chrome://inspect/#remote-debugging` page, where you tick the box, and connects once; Chrome asks you to
click Allow. Then run commands with `--attach auto` (or `BROWSER_LAYER_ATTACH=auto`; `--attach <port>` for a Chrome
started with `--remote-debugging-port`). The agent works only in tabs of its own, never touches yours, keeps the one
connection (one Allow) until you `stop` it, and leaves Chrome running. It acts as you on every site you are signed
in to, so use it only when you want that.

**Watching**: `browser-layer show` turns the agent's browser into a visible window; `browser-layer hide`
makes it headless again. `browser-layer screenshot [ref]` saves a picture of the tab or one region
when a person wants one.

## Agent skill

Teach Claude Code, Codex, Cursor and other agents the workflow with one command:

```bash
npx skills add NAMANIND/browser-layer
```

## Develop

```bash
npm install
npm run build
npm test          # unit and live tests; the live tests drive the browser browser-layer finds
```

CI runs the build and every test on Linux, macOS and Windows with Node 22 and 24.

The reader's speed benchmark replays recorded pages of real sites. Those recordings stay on your
machine: make them once with `node bench/record-corpus.mjs`, then run `npm run measure`.

## License

Copyright 2026 Naman Rai. Licensed under Apache-2.0; see [LICENSE](LICENSE).
