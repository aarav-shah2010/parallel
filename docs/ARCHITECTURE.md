# Architecture

One Node.js process, no dependencies, no build step. It serves a page made of plain ES modules and
keeps its state in SQLite.

```
 your repository ──read──▶ hub (private bare clone, one per mission)
        ▲                    ├── worktree A ── turn ▸ checkpoint ▸ checks ▸ score
        │                    ├── worktree B ── turn ▸ …
        │                    └── worktree F1 (fusion) ── build ▸ tests ▸ claims
        └──── fetch one branch, only when you approve ────┘

 browser ◀── event stream ── server ── engine ── supervisor ── sandboxed processes
                                          │
                                        store (SQLite)
```

| Module | Job |
| --- | --- |
| `src/engine.js` | The life of missions and universes. Everything else is a tool it uses. |
| `src/supervisor.js` | Starts, limits, pauses and ends processes, including ones that try to detach. |
| `src/sandbox.js` | Wraps a command in Seatbelt or bubblewrap, and reports what it can really enforce. |
| `src/git.js` | Git with hooks, prompts and user configuration switched off. |
| `src/store.js` | Missions, universes, the event log, and which processes are running. |
| `src/workers/` | Adapters that turn one turn of work into one process. |
| `src/intelligence/` | Pure functions with no input or output, so they can be tested and benchmarked alone. |
| `src/probe/` | Records how tests call functions, and runs functions on invented inputs in sandboxed processes. |
| `web/js/ink.js` | The lines, drawn on one canvas behind every screen. |
| `web/js/explore.js` | The zoomable map. |

## Decisions that shape the rest

**A turn is one process.** Agents are not kept alive between turns. That makes a checkpoint, a
crash, a pause and a restart the same simple thing: there is a commit to go back to.

**Events are the history.** The interface folds an append-only log into what you see. Replay is the
same fold, stopped earlier, so it needs no recording of its own.

**Every run is written down before it exists.** Each process gets a random marker in its
environment, saved to the database first. After a hard crash the next start ends everything that
carries a known marker.

**Strategies differ on purpose.** Each stance has a position on a few axes, such as small change or
rebuild, and tests first or interface first. The suggested set is the one whose members are far
apart, tilted by which stances ended up in approved results before.

**Facts are shared, designs are not.** Universes pass on one-sentence discoveries. Anything that
looks like code is held back, and two universes whose added code overlaps by 80% are flagged as
duplicates.

## From many solutions to one

1. **Cross-examination.** New test files from each universe run against every other solution. A test
   its own author fails is thrown out. Trust in tests and solutions is computed from each other until
   it settles, in the spirit of CodeT, and a universe's own tests never raise its own score.
2. **The search for differences.** See below.
3. **Your answers.** Everything that splits the field the same way becomes one question. An answer
   outranks every vote. Votes only decide between solutions that match your answers equally well.
4. **Ranking.** Checks, agreement, small size and low cost, weighted by your sliders.
5. **Composition.** Solutions are split into hunks. Chosen hunks are combined with a three-way merge.
   Overlaps are shown as conflicts and never resolved silently.
6. **Grafting.** For each required claim the base fails, PARALLEL tries small sets of hunks from
   universes that pass it, up to three at a time, and keeps the smallest that adds the behavior without
   breaking another.
7. **Verification.** The result is built in a clean worktree. The project's checks and every required
   claim run against it, and the inputs all solutions agreed on are replayed to see that nothing changed.
   Your answers are written into the project as tests. Only that exact commit can be approved without a warning.

## The search for differences

This is differential testing, applied to several solutions of one problem.

1. **Watch.** The tests run once with a module loader that records which functions they import from
   changed files, and with what arguments.
2. **Invent.** New inputs are made by changing recorded ones: remove, repeat, swap, nudge, empty. After a dry
   spell it tries stranger ones.
3. **Compare.** Every solution gets the same input. Outcomes are compared at the coarsest level that
   differs: whether it refuses, how many items it returns, which values, and only then their order.
4. **Shrink.** Each kept difference is reduced while the same solutions still split the same way.
5. **Repeat.** The small example must give the same split twice in fresh processes. Answers that change
   between runs are dropped as luck.

Each solution runs in its own sandboxed process with a deadline per call, so one that hangs or exits
costs a moment, not the search.

## Scheduling

Before each turn the scheduler asks how many universes the remaining turns could carry to the end,
keeps up to twice that many in play, and draws one by Thompson sampling. The benchmark is the
reason for that first step: without it, small budgets were spread so thin that nothing finished.
"One by one" and "Evenly" are there for when progress says little about the outcome.

## Limits

- The search sees JavaScript functions that tests call directly through `node --test`, with inputs that can
  be copied. Functions that take callbacks, open files or draw a page are out of its reach.
- When the same solutions split the same way for two different reasons, only one question is shown.
- Finding no difference is not proof that there is none.
- Cross-examination needs a test runner that prints TAP for chosen files. Pytest is not wired up.
- A mission's whole event log is loaded at once. Very long missions will open slowly.
- One user, one computer. The server is not meant to be exposed to a network.
