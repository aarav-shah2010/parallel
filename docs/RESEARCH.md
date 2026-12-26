# Research

What existed when PARALLEL was designed, and what that led to. Repository figures were read from the
public GitHub API on 25 December 2026 and will age. Items marked † come from blog posts or forum
threads and were not confirmed with the vendor.

## The tools

| Project | Stars | Open issues | Note |
| --- | --- | --- | --- |
| [Claude Code](https://github.com/anthropics/claude-code) | 160,450 | 12,616 | Terminal agent with worktree support |
| [Codex](https://github.com/openai/codex) | 140,053 | 30,976 | The [desktop app](https://openai.com/index/introducing-the-codex-app/) has worktrees built in |
| [OpenHands](https://github.com/OpenHands/OpenHands) | 96,380 | 1,498 | Agent platform |
| [Cline](https://github.com/cline/cline) | 72,356 | 1,921 | Editor agent |
| [Aider](https://github.com/Aider-AI/aider) | 50,603 | 2,082 | Last push 22 May 2026 |
| [cmux](https://github.com/manaflow-ai/cmux) | 29,325 | | Terminal for running agents |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | 29,080 | | Now run by its community † |
| [Roo Code](https://github.com/RooCodeInc/Roo-Code) | 24,216 | | Archived |
| [Superset](https://github.com/superset-sh/superset) | 17,712 | 1,491 | Many agents in worktrees |
| [Agent Orchestrator](https://github.com/ComposioHQ/agent-orchestrator) | 16,199 | | Fleet of agents |
| [Worktrunk](https://github.com/max-sixty/worktrunk) | 13,139 | | Worktree manager |
| [Claude Squad](https://github.com/smtg-ai/claude-squad) | 9,020 | | Terminal sessions in worktrees |
| [Emdash](https://github.com/generalaction/emdash) | 6,406 | | Desktop app for parallel agents |
| [Container Use](https://github.com/dagger/container-use) | 4,124 | | Archived |
| [Crystal](https://github.com/stravu/crystal) | 3,135 | | Deprecated, replaced by Nimbalyst |

Closed products matter too. Cursor offers best-of-N runs in worktrees, and users have
[reported](https://forum.cursor.com/t/best-of-n-does-not-run-parallel-model-worktrees-falls-back-to-single-agent/156550)
it falling back to one agent †. Windsurf's [Arena mode](https://docs.windsurf.com/windsurf/cascade/arena)
puts two hidden models side by side and lets you vote. Conductor runs parallel agents on a Mac.

**The pattern:** isolating agents in worktrees is now a commodity, and projects that offered little
more have been archived or handed over.

## What people complain about

- New worktrees lack `node_modules` and `.env` files, and ports collide. One of the most requested
  features in Claude Squad is a [setup hook](https://github.com/smtg-ai/claude-squad/issues/260).
- Conflicts are not avoided, only [moved to merge time](https://flaviocopes.com/parallel-agent-conflicts/) †.
- Two changes can merge cleanly and still break the program together.
- Tools ask people to switch off permission checks. Crystal users
  [asked for the opposite](https://github.com/stravu/crystal/issues/178).
- Review is the bottleneck. Several writers put the practical limit at three to five agents †.

## What the papers say

| Finding | Source | What PARALLEL does with it |
| --- | --- | --- |
| Some attempt was right for 69.8% of problems, but the chosen one for 57.4%. | [CodeMonkeys](https://arxiv.org/abs/2501.14723) | Puts its effort into choosing. |
| Diversity of ideas predicts how much search helps. | [PlanSearch](https://arxiv.org/abs/2409.03733) | Assigns different strategies on purpose. |
| Tests and solutions can vouch for each other. | [CodeT](https://arxiv.org/abs/2207.10397) | Cross-examination with mutual trust. |
| Deciding between going wider and going deeper can be adaptive. | [AB-MCTS](https://arxiv.org/abs/2503.04412) | Thompson sampling between universes, and branching. |
| Early termination cut cost by 31.8% on average with little loss. | [EET](https://arxiv.org/abs/2601.05777) | Suggests stopping weak universes and asks first. It does not act alone by default, because our own benchmark shows no gain from it. |
| Most savings come from stopping runs that already succeeded. Recognizing failures is harder. | [Done, But Still Working](https://arxiv.org/pdf/2611.22901) | A universe ends when it says it is done and its checks pass. |

## Closest relatives of the search

Comparing programs on generated inputs is an old and good idea, and so is asking a person about the result.
We did not invent either. What we have not seen elsewhere is the whole path in one tool: independent
agents, an automatic search, the smallest example, a question, a merged result, and the answer kept as a test.
We may have missed something.

| Work | What it does | What differs here |
| --- | --- | --- |
| [S*](https://arxiv.org/abs/2502.14382) | Has a model write inputs that tell two candidate solutions apart, runs them, and lets the model pick. | No model writes inputs, and a person picks. |
| [TiCoder](https://arxiv.org/abs/2208.05950), and its [user study](https://arxiv.org/abs/2404.10100) | Clarifies intent by asking the user to approve or reject tests. | Questions come from differences between whole solutions in a repository. |
| [ClarifyGPT](https://arxiv.org/pdf/2310.10996.pdf) | Compares outputs of several solutions to detect an unclear request, then asks questions. | Shows the example and each outcome, and merges code afterwards. |
| [DiffCodeGen](https://arxiv.org/pdf/2605.20473v1) | Differential testing to choose among generated programs. We have not checked its results. | Asks a person when solutions split. |

## What that led to

1. Do not build another grid of terminals.
2. Spend compute on telling solutions apart, and spend the person's attention only where solutions
   disagree.
3. Merge behavior rather than files, and test the result, because a clean merge proves nothing.
4. Assume the majority can be wrong.

## A note on the name

"Parallel" is crowded: there is Parallel Code, Parallel Web Systems, and an unrelated `parallel`
package on npm. The package here is called `parallel-multiverse`. Anyone planning a public launch
should settle the name first.
