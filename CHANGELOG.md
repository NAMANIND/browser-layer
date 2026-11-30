# Changelog

## Unreleased (on main, after 0.1.5)

- **`query`.** `query 'from <url> [all pages]; follow; want <label>, …; where …'` reads a page's main list to its end,
  follows each record's own page, and answers with one table and how complete it is.
- **`wait` is quicker.** When the text is already on the page, `wait` answers from the read it just took instead of
  settling and reading again: about 80 to 120 ms where it took 500 to 850 ms.

## 0.1.5


- **A list to its end.** `get --all` follows a list's next link, its "Load more" control or its scroll until the list
  ends, and says how it ended. Saved with `--out`, `get <file>` reads it back with `--where`, `--count`, `--group`
  and `--sort`; columns are named by what the page calls them, and `--where` compares dates as dates.
- **Read a saved answer back with the tool.** `find <text> --in <file>` and `read <file> --lines a-b`.
- **Long jobs carry on.** `each --out` and `open --out` write as pages finish and pick up where they stopped when run
  again; `each` can run `steps` on every page. `status` says where a session stands, and a session's tabs come back
  after the browser dies.
- **`browser-layer mcp`.** One MCP tool for agents without a shell.
- **`adopt`.** Attached to your own Chrome, `adopt` lists your tabs and `adopt <n>` takes one: it keeps its pictures
  and animations, and `close` and `stop` leave it open.
- **`viewport`.** Set a tab's layout size or a phone profile.
- **More controls found.** A box the page marks clickable, and an element in the tab order, get a ref.
- **Steadier reads.** A page an action opens is settled from its own arrival, pictures and fonts no longer hold a
  page, a page still being made is waited for, and a failed action answers with what changed.
- **Removed:** `do`, `verbs` and the plain-HTTP form commands. A form is filled in a live tab (`type`, `pick`,
  `submit`). `open` stays for static pages.

## 0.1.4


- **Many pages in one call.** `tab <url…>` opens several pages at once and answers with each map.
  `each '<read>' <url…>` runs one read (`find`, `read`, `get`, `eval`…) on every page and answers once per page.
  `open <url…>` fetches plain pages in parallel. With `--out <file>` each page is written under a `== address`
  line, so one `rg -n` or `sed -n` works across all of them.
- **Sitemaps and feeds as data.** An XML sitemap or feed is read one record per line, not as one long run of text.
  No line of a saved `--out` file is longer than 2,000 characters.
- **One ceiling for every answer.** An answer over 20,000 characters is saved whole to `<home>/results/` and the
  reply gives its first 4,000 with how to read the rest. A result saved with `--out` shows its first 1,500
  characters. `read --full` folds regions already shown in the tab.
- **Shorter answers.** The tab line (address and title) appears only when it changed, command hints and the
  footer's link lists are gone, and a repeated call that gets the same answer says so.
- **Agents side by side.** Each `--session` has its own command queue, so agents do not wait on each other.
  `stop` in a named session closes only that session's tabs, `close --all` closes all of them in one call,
  and a session idle for 15 minutes loses its tabs when another session runs. A session keeps at most 8 tabs (the
  least recently used closes), and its tabs come back when the browser dies; `status` says where a session stands.
- **More controls found.** Date, time and colour inputs, contenteditable editors, hover targets and scrollers
  now get a ref.
- **Steadier daemon.** The client waits for a daemon that is still starting Chrome, a command is not sent
  again when the daemon died while running it (a click or submit could have run twice), and a request it cannot
  parse no longer crashes it.
- **One manual.** `browser-layer help` and the agent skill (`SKILL.md`) are the same text, so an agent reads it once.
