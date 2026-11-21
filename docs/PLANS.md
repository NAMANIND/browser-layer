# browser-layer — plans (proposal)

Status: proposal, 21 Nov 2026 · not built beyond the probe in §5 · goes with [DESIGN.md](DESIGN.md) and [PLAN.md](PLAN.md)

## 1. The question

Two ways to give an agent a browser:

| | Verbs (browser-layer today) | Code (Browser Use 1.0, Cloudflare Code Mode) |
|---|---|---|
| One call is | one decision | a script of many |
| Strength | small answers, checkable, safe, nothing to learn but a manual | one turn for fetch + filter + print; data never passes through the model |
| Cost | many turns; each turn re-reads the whole context | a raw scripting surface: not checkable before it runs, opaque failures, the model must know the API |

Our own numbers say where verbs lose (PLAN.md, "Why the long tasks take twice the commands"): about 96 commands per long
task against 48 for Browser Use's CLI, a third of ours the agent's own shell reading files we saved. In long9 (bu2-178) the
CLI took 50 to 64 steps and 3.2M to 3.7M input tokens; we took 195 and 202 steps and 18M to 20M, because each request carries
about 100k tokens of context and we spend one request per page.

Goal: get past code on score, cost and time **without** a scripting surface (the agent's stay-declarative rule).

## 2. The third option: plans

A **plan** is a small declarative program the agent sends as data: a list of our existing verbs, bound to names, repeated over
rows, ended by what must be true. It is to code what SQL is to a Python script: the agent says what, the tool does the how, and
the tool can look at the plan before running it.

One rule: **the agent owns decisions, the tool owns data flow.** Anything that needs judgment (is this the right page, what do I
do now) ends the plan and returns to the agent. Anything that is only moving, filtering and counting data stays inside it.

### Principles

1. **Plans are data, not code.** Not Turing-complete: the only repetition is over a finite list of rows or records, the only
   condition is `expect`, no functions, no free variables. Every plan terminates, and its size is known before it runs.
2. **Data stays out of the model.** A step's records bind to a handle; the agent gets a schema, a sample and a count, the
   same as `--out` does. What the agent decides on is in its context; what it only counts is not.
3. **Effects are declared.** A plan says whether it reads, navigates, mutates or does something irreversible, and the tool
   enforces it. Permission attaches to the class of effect, not to each call.
4. **A turn on surprise, not on every step.** A plan ends with what must hold. If it does, the answer is the result. If not,
   the answer is the first step that diverged and the page's changed lines (§4.4 of DESIGN), and the agent decides.
5. **Plans can be kept.** A plan that worked is a parameterized text the agent can store and run again. The tool only has
   to give it a format; remembering and optimizing stay with the agent (DESIGN §1).

### Where it sits

```
agent → plan (text) → check: verbs known, effects allowed, size bounded
                    → run:   the existing verbs are the instruction set
                    → bind:  records to handles, kept out of context
                    → end:   result, or the first divergence and its delta
```

No new engine and no new reader: a plan is read by the code that reads `steps` today.

## 3. What exists already

`steps` (a list of commands in one call), `each` (one read on many pages, `--from` records), `get --all` (a whole list),
`get <file> --where/--count/--group` (query saved records), `--out` with `.unfinished` resume, the answer ceiling. That is a
plan language without repetition over rows, without bindings and without an end condition. The proposal is those three, not a
second system.

What the transcripts show against it: in long9 the agent used `each` 0 and 3 times in the two bu2-178 runs, and `each 'read'`
returned a map per page. So part of the gap is that the batch shape is not the agent's first move. A plan layer only helps if
the batch shape is also the cheapest thing to write.

## 4. Order of work

Each step starts with a failing test and reports numbers before and after (CLAUDE.md 7).

1. **Rows** (probe, §5): `steps '<template>' --rows …` runs one list of steps per row, a row's values filling `{1}`, `{2}`.
2. **Bindings**: `as $name` on a step that produces records, `each` over `$name`.
3. **End condition**: `expect` as the first divergence report.
4. **Declared effects** and the check before running.

Stop at the first step that does not move the local gate; do not build the next on faith.

## 5. Probe: rows

The part of the idea the long tasks can test cheapest: separate interactive lookups, one per call, that differ only by a value
(`long-quotes-pairs`: nine author and tag pairs in a form; `long-internet-a`: click 15 times). A model writing code does these
in one turn; with verbs it is one call per pair.

`steps '<template>' --rows 'a|b' 'c|d'` runs the template once per row, with `{1}`, `{2}` replaced in the words after they are
read (so a value with spaces or quotes cannot change the commands), and answers with one block per row. Finite by construction.

How it is judged: `node bench/local/run.mjs --set long` on the tasks it touches, against `main`, steps, input tokens, cost
and score, with the A/A floor from `bench/README.md` beside it. It covers one tenth of this proposal (principles 1 and 4 in part)
and cannot show principles 2, 3 or 5.

### Result

21 Nov 2026, branch `plans-probe`, Claude haiku, `bench/local` long set, `--repeats 3`, against `bfbf83a` (main), $0.2 in all.
Tests: `steps --row` passes (failed first); `onboarding` passes with the new help line; the rest of the suite was not rerun.

| | A: main | B: `--row`, help example was the task's own pairs | B2: same code, generic help example |
|---|---|---|---|
| long-quotes-pairs steps (3 runs) | 11, 7, 4 | 6, 4, 4 | 6, 5, 6 |
| agents that used `--row` | n/a | 3 of 3 | 0 of 3 |
| long-internet-a steps (3 runs) | 29, 34, 30 | 32, 27, 29 | not run |
| score | 1.00 / 0.92 | 1.00 / 0.92 | 1.00 |

Reading it:
- **B is not evidence.** Its help example was the nine pairs of the task, so the agents copied it. That is a site case in the
  manual (CLAUDE.md rule 4) and it was removed.
- **With a generic example (B2) no agent used `--row`**, and steps went 7.3 to 5.7, inside A's own run-to-run spread (11, 7, 4).
  Nothing here separates the arms.
- **long-internet-a**: 31.0 against 29.3 steps, no agent used `--row` there either; its ten items are different tasks, not one
  template over values.
- Scores are identical. `compare.mjs`' standard errors are meaningless at 1 or 2 tasks.

So the probe shows only that an agent copies a manual's example when it matches. It does not show that agents choose rows
unprompted, and it does not show a gain. The plan layer is not supported or refuted yet.

## 6. Risks

- It becomes a bad programming language. The test is whether a plan ever needs an `if`; if it does, that is a turn for the
  agent, not a feature.
- It cannot be shown to win on the local set: the long set cannot see step changes under about 20 to 25%, and the real benchmark
  ties within noise (PLAN.md).
- PLAN.md's own reading is that the loop around the browser mattered more than the tool. A plan layer helps only through
  fewer turns; if the agent does not write plans, it changes nothing.

## 7. Sources

Hybrid Computer Use (arXiv 2610.41432); From Imperative to Declarative (arXiv 2510.04607); EPISTEME, tool-call intent (arXiv
2611.06563); WebXSkill (Microsoft Research); Anthropic, advanced tool use (programmatic tool calling); Cloudflare, Code Mode.
Read from search snippets, not the full papers.
