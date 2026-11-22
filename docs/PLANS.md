# browser-layer — Query Mode (proposal)

Status: 22 Nov 2026 · first version of `query` built on branch `query-mode`, measured once (§7, probe 3) · goes with [DESIGN.md](DESIGN.md) and [PLAN.md](PLAN.md)

## 1. The question

Two ways to give an agent a browser today:

| | Verbs (browser-layer) | Code (Browser Use 1.0, Cloudflare Code Mode) |
|---|---|---|
| The agent says | one command | a script |
| Wins | small checkable answers, safe, nothing to learn | one turn for fetch + filter + print; data stays out of the context |
| Loses | many turns, each re-reading the whole context | the model writes and debugs the mechanics; not checkable before it runs; a raw scripting surface |

Goal: beat code on score, cost and time **without** a scripting surface (the stay-declarative rule).

## 2. What both get wrong

Both keep the **expensive model inside the mechanical loop**. It paginates, opens each page, pulls each field. Verbs make it do
that one turn at a time; code makes it write the mechanics as a script. The cost is turns times context carried: in long9
(bu2-178) each request carried about 100k tokens, and 176 to 202 requests came to 18M to 20M input tokens; the CLI, which
batched pages in a script, took 50 to 64 steps.

Code Mode's insight was to change the medium the model speaks in (code instead of tool-call JSON). The same kind of move here:
change what the model *asks for*. Not commands, not a program: **the result it wants.**

## 3. Query Mode

The agent describes a table; the engine builds it, and says whether it is complete. As SQL replaced hand-written walks over
files: the agent states **what**, the engine owns **how**.

```
from:   <list page>  (all pages)
follow: each row's link
want:   title, price, stars, stock
where:  price > 30 and stars >= 4
```

The answer is a table with a coverage line (`14 rows · complete: 26 pages, 0 failed`), each row traceable to its page.

### Principles

1. **The model is the scarce resource.** Spend it on judgment (is this the right list, what does the table mean), not on
   mechanics (the next page, the next record, a retry).
2. **Say what, not how.** Paging, settling, tabs, retries, parallelism, resuming and early stop belong to the engine. They are
   where agents lose steps today (tab juggling, `use` and `status` loops, one page per request).
3. **Every answer can be checked.** Rows name their source; the answer says `complete` or `not shown to be complete`, as
   `get --all` already does. A silent partial answer is the worst failure of a long task.
4. **Bounded and priced first.** A query terminates and `explain` says what it would open (`248 pages, about 90 s`) before
   anything runs. A script cannot be priced before it runs.
5. **Two modes.** Query mode reads at scale; verbs act (forms, menus, pop-ups). Not everything is a table, and the design does
   not pretend it is.

### Where it sits

```
agent → query (text) ─→ planner: choose static or live, order, fan-out, limits ─→ explain
                        executor: the existing operators
                          get --all   (scan a list to its end)
                          each --from (follow each record's link, bounded concurrency)
                          get --where/--group/--count (select, aggregate)
                          .unfinished (resume), settle, 429 retry
                        result: table + coverage + provenance, saved as a file, head in the answer
```

Most of the physical operators exist. What does not: a way to say the whole thing in one request, a planner that picks the
operators, and an answer that carries coverage and provenance together.

## 4. Why it could beat code

- No selectors, loops or debugging written by the model; record detection reads page structure (§4.5 of DESIGN), not markup.
- Read-only by construction: no sandbox, nothing to approve per call.
- Priced and checkable before and after, which a script is not.
- One short request and one table back: two turns instead of fifty.

## 5. Limits

- It only covers tasks that are tables: lists, details behind links, aggregates. Interactive flows stay verbs.
- It is only as good as record detection and link following. Pages the reader cannot turn into records give no table.
- A model that does not write the query gains nothing. Probe 1 (§7) showed an agent will not use a feature that is only in
  the manual. So the offer belongs in the answer, at the moment of need: the answer to opening a list page says what a query
  could fetch (`50 pages of records: title, price, link`), instead of the manual having a line the agent skims.

## 6. Order of work

Each step starts with a failing test and reports numbers before and after (CLAUDE.md 7); stop at the first one that does not pay.

1. **Ceiling** (§7): an oracle that returns the table a perfect engine would, to see what an agent costs when the engine is free.
2. ✅ (first version, §7) `query` for one list with all pages and a detail follow, using `get --all` and `each --from`.
3. Coverage and provenance in the answer; `explain`.
4. ✅ The offer in the answer of a list page (built; its effect is not measurable on these tasks, §7).
5. Live pages; the planner's choices.

## 7. Evidence so far

### Probe 1: `steps --row` (21 Nov, branch `plans-probe`; not Query Mode)

`steps '<template>' --row 'a|b'` runs one list of steps per row. Local A/B, haiku, long set, 3 repeats. The first arm's help
example was the task's own pairs, so agents copied it (a site case, removed). With a generic example no agent used `--row`:
long-quotes-pairs steps 7.3 (main) against 5.7, inside main's own spread (11, 7, 4); scores identical. It shows that a manual
line does not make an agent change what it does, and nothing about a gain.

### Probe 2: the ceiling (22 Nov, branch `query-oracle`, throwaway)

Haiku, `bench/local` long set, 4 read-heavy tasks, 3 repeats per arm, $0.5 in all. Arm B has a `query` command whose engine is a script
(`oracle.mjs`, outside the repo) that returns, by keywords in the query text, the table a perfect free engine would build; the
manual has a `query` line near the top. It measures the ceiling of what an agent costs when the engine is perfect, not an engine.

| task | steps main | steps oracle | $ main | $ oracle | agents that used `query` |
|---|---|---|---|---|---|
| quotes-century (10 pages + 50 author pages) | 10, 15, 7 | 3, 5, 1 | 0.009 | 0.004 | 3 of 3 |
| mystery-stock (20 detail pages) | 5, 4, 4 | 1, 2, 1 | 0.005 | 0.002 | 3 of 3 |
| books-stock (3 categories, filter, detail pages) | 12, 10, 31 (timed out, 0) | 19, 16, 12 | 0.012 | 0.017 | 3 of 3 |
| books-categories (50 category pages) | 10, 24, 21 | 28, 14, 20 | 0.016 | 0.019 | 0 of 3 |

Where the query path worked (two tasks) steps fell about 70% and cost about 58%. On the other two the oracle arm was no better:
- **books-stock:** all three agents asked, but the first query named only the Mystery category, my keyword routing returned the
  Mystery table, the agent saw it was not what it asked for and went back to browsing. That is a flaw of the oracle, not a verdict.
- **books-categories:** no agent tried `query`; they wrote `browser-layer eval` loops with `fetch`, which is the code path the
  tool already has.
- **quotes-century run 1** scored 0.5: the oracle ignores `where`, so the table held every author and the agent mis-filtered.

Across all 12 runs per arm the differences are inside the noise (steps 12.8 to 10.2, standard error 2.1). No Browser Use CLI arm
was run here, so "beats code" is not tested: only "a perfect engine beats main on two of four tasks". Real engine cost is not
measured either (the oracle's tables took about two minutes of plain HTTP to build once).

What it supports: the idea has a large upside when the query lands. What it does not: that an agent writes a good query unprompted
(it did in 9 of 12 runs here, with the manual line at the top and a task that names its pages), or that an engine can match one
table in general. Next is a real `query` on one static list (§6, step 2), judged against the same tasks.

### Probe 3: the real `query` (22 Nov, branch `query-mode`)

`query 'from <url> [all pages]; follow [<column>]; want <label>, …; where …'` (`src/query.ts`, handlers in `daemon.ts`). It reads the page's
main list (the one with most records outside the navigation, aside, banner and footer landmarks) with `get --all`, follows each
record's first address with `each`, reads each page's labelled facts (a table row headed by a header cell, a description list, a
`Label: value` line), joins them, and says how complete each part was. Test failed first; the suite is 184 of 184 and `measure`
reports every fact. `src/` 4,324 → 4,457 lines (`query.ts` 69, the handlers and the list pick in `daemon.ts`, a flag on header cells in
`reader.ts`); it replaces the `steps --row` probe, which no agent chose.

Local A/B on the same four tasks as probe 2 (haiku, 3 repeats; main's runs reused; $0.1 more):

| | main | real `query` | oracle (probe 2) |
|---|---|---|---|
| steps | 12.75 | 9.83 (all 4 tasks lower; floor 16%) | 10.17 |
| score | 0.92 | 0.92 | 0.96 |
| input tokens | 259k | 204k (-21%, inside noise) | 291k |
| cost | $0.0098 | $0.0084 (-14%, inside noise) | $0.0106 |
| wall time | 129 s | 152 s (inside noise) | 71 s |
| time-limit hits | 1 | 1 | 0 |

Per task, steps: mystery-stock 4.3 → 1.3; quotes-century 10.7 → 9.7; books-stock 17.7 (one timeout) → 12.0; books-categories 18.3 → 16.3 (that
list is the page's sidebar, which `query` leaves out as page frame, so it cannot answer it).

Reading it:
- A modest, consistent step saving, close to the oracle's overall. Cost, tokens and time do not clearly move.
- **Not compared with Browser Use 1.0**: its CLI was not run here, so "beats code" is still untested.
- The first query of a run usually missed: the agent put a list column (`Author`, `Price`, `Rating`) in `want`, which only names
  page facts. The miss message lists the facts and the agent recovered in one call, but a call is what this is meant to save.
  Next: let `want` name list columns too and list both in the miss message.
- Small test: 12 runs per arm, four tasks, one model; one run per task cannot show effects of a few percent.

**Second run, with `want` naming list columns and reporting unknown names instead of failing** (`48f9d28`, same four tasks, 3 repeats, $0.1):

| | main | `query` | `query`, `want` fix |
|---|---|---|---|
| steps | 12.75 | 9.83 | 10.42 |
| input tokens | 259k | 204k | 183k |
| cost | $0.0098 | $0.0084 | $0.0081 |
| score | 0.92 | 0.92 | 0.92 |

- The fix fired (a `not found` note on 4 of 12 runs) but moved nothing measurable: against the first version steps are +0.6 (standard error
  1.6), tokens and cost inside the floor. It stays, since it removes a refusal, not because it was shown to pay.
- Against main, steps are -18% over the four tasks (floor 29%): three of four tasks lower, not significant. On the three tasks `query` can answer,
  chosen after the fact so only suggestive: 10.9 → 6.8 steps (-38%). books-categories, which it cannot answer (its list is the sidebar),
  carries both arms' time-limit runs and most of the noise.
- Still no Browser Use 1.0 arm. The claim this proposal exists for, beating code, is untested.

**Third run, with the offer in the answer of a list that goes on** (`fee1c67`, same four tasks, 3 repeats, $0.1):

| | main | `query` | + `want` fix | + offer in the answer |
|---|---|---|---|---|
| steps | 12.75 | 9.83 | 10.42 | 10.58 |
| input tokens | 259k | 204k | 183k | 201k |
| cost | $0.0098 | $0.0084 | $0.0081 | $0.0079 |
| score | 0.92 | 0.92 | 0.92 | 0.92 |

- Against main, steps are -17% with all four tasks lower (standard error 0.48, floor 8%): the one comparison here that clears its floor. Tokens
  (-22%) and cost (-19%) point the same way but do not clear theirs.
- **The offer moved nothing**: steps +0.2 against the run without it. These tasks name their pages and the manual line already sat near the top, so
  agents used `query` on three of the four tasks in every run, with or without it. The test of the offer is a task that does not name its pages, which
  this set does not have. It stays because it costs a line only on a list that goes on, and it is the exception to DESIGN §1a (no command hints in
  answers).
- Reader time: `npm run measure` on main and on this branch, alternated three times, is equal within noise (flights 250-275 ms on both, amazon 133-176 against
  137-169). Both are well above the 166 and 84 ms of the first run of the day.
- **Wall times in every arm of these runs are not trustworthy**: bench browsers and four bench daemons that spun at about 90% CPU each
  were left running (load average 7), so time and the time-limit hits (one per arm) are partly the machine. Steps, tokens, cost and score do not depend on it.
- Still no Browser Use 1.0 arm: beating code is untested.

## 8. Sources

Hybrid Computer Use (arXiv 2610.41432); From Imperative to Declarative (arXiv 2510.04607); EPISTEME, tool-call intent (arXiv
2611.06563); WebXSkill (Microsoft Research); Anthropic, advanced tool use; Cloudflare, Code Mode. Read from search snippets, not
the full papers.
