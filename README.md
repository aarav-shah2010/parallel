# PARALLEL

> **Live Demo:** [aarav-parallel.vercel.app](https://aarav-parallel.vercel.app) — Interactive demo + OpenAI/Claude BYOK playground


**Explore every promising possibility before choosing one.**

PARALLEL gives one goal to several coding agents, each in its own copy of your project. Then it invents
thousands of inputs, feeds them to every solution, and looks for the places where the answers differ.
Where they all agree, you can move on. Where they do not, it shows you the smallest example it can find
and asks which answer you want.

![Six solutions to one problem become a single line, which opens where they disagree](docs/images/demo.gif)

Every solution is a colored line. The colors multiply like printing inks, so agreement prints black and
disagreement opens into color.

## Try it in one minute

You need [Node.js](https://nodejs.org) 22.13 or newer and Git. There are no dependencies to install.

```bash
cd parallel
node bin/parallel.js demo
```

The demo is free. Its six workers are **simulated**: they follow scripts, use no AI and make no
network requests, and the app labels them that way. Everything else is real: the processes, the
worktrees, the builds and tests, one crash, one failed build, the live previews and the final merge.

## Why

Running several agents side by side is easy now. Many good tools do it, and most of them hand you
N branches and wish you luck. [Published work](docs/RESEARCH.md) suggests that is the wrong place to
stop. In the CodeMonkeys study, some attempt solved 69.8% of the problems, but the system managed to
*pick* a correct one for only 57.4%. Finding a right answer was easier than recognizing it.

So PARALLEL spends its effort on choosing.

| Stage | What happens |
| --- | --- |
| **Explore** | Agents work in separate worktrees with their own ports and limits. Every turn ends in a checkpoint, and you can pause, stop, redirect or branch any of them, or scrub back through the whole run. |
| **Compare** | The running apps sit side by side. Sliders rank them by what matters to you. |
| **Decide** | PARALLEL watches how your tests call the changed functions, invents new inputs from what it saw, and runs every solution on them. Each real difference is shrunk to a small example, repeated in fresh processes, and shown as a question. No language model is involved. |
| **Combine** | Pick who supplies each part. PARALLEL looks for the smallest edits that add behavior you asked for, builds the mix in a clean copy, runs every check, and replays the inputs all solutions agreed on. |

Your answers are saved as ordinary tests in the result, so the decision outlives the tool.

Nothing touches your project until you approve. Approval creates a branch and leaves your working files
alone.

| | |
| --- | --- |
| ![The map: six lines merge, and open at five questions](docs/images/explore.png) | ![One question with the smallest example](docs/images/decide.png) |
| ![Each solution's line breaks where it goes against an answer](docs/images/answers.png) | ![The combined result, tested](docs/images/combine.png) |

## Use it on your own project

```bash
node bin/parallel.js
```

1. Enter the folder of a Git repository and say what should be true when the work is done.
2. Edit the suggested strategies, or write your own.
3. Choose a worker and a budget. PARALLEL starts [Codex CLI or Claude Code](docs/WORKERS.md) if you
   have already installed and signed in to one, or any command you configure.

A real worker uses your own account and its limits, and sends code to its provider as it normally
does. PARALLEL says so and asks before the first turn. Turns, tokens and (where the tool reports it)
dollars are capped, and going past a cap always needs your yes.

PARALLEL detects build, test and preview commands for Node, Python, Rust and Go projects. A
[`parallel.json`](docs/CONFIG.md) file makes them exact. Run `node bin/parallel.js doctor` to see what
your machine supports.

## Does it work?

How often six attempts ended in a correct choice, when each attempt wrote one test (1,000 cases per column):

| | Independent mistakes | A popular misreading |
| --- | --- | --- |
| Random pick | 42.1% | 27.0% |
| Majority vote | 54.2% | 14.3% |
| Your three answers, tests only | 73.9% | 60.2% |
| Your three answers, tests and search | 92.8% | 83.1% |
| Ceiling: any attempt was right | 94.8% | 84.3% |

Two things to take from it. When most attempts misread the goal the same way, a vote is worse than picking at
random. And a few answers from someone who knows what they want are worth more than any vote, if they are
asked the right questions.

These are controlled experiments on small real functions, and the person in them always answers
correctly. They are **not** evidence about any language model. PARALLEL has not yet been measured with
real agents. [All results, including where it loses](docs/BENCHMARKS.md).

## Safety

- Your repository is only read until you approve. Agents work in a private clone.
- Builds, tests, previews, simulated workers and custom workers run in an operating system sandbox
  on macOS and, with bubblewrap, on Linux. They cannot write outside their universe, read another
  one, or read common credential folders.
- Codex and Claude Code run under **their own** protections, because those tools cannot run inside
  another sandbox. PARALLEL never turns their protections off, and warns you if your original project
  changes during a turn.
- The app listens on this computer only and needs a private token.

Read [SECURITY.md](SECURITY.md) for the limits of each of these.

## Status

Version 0.2. Tested on macOS with Node 25. The search for differences covers JavaScript functions that
your tests call through `node --test`. Other languages get everything except that search. The Linux sandbox is written but has **not** been run on a
Linux machine yet, and the Codex and Claude Code adapters have been tested against stand-in programs
that reproduce their output format, not in live sessions. Windows is not supported.

## Learn more

- [Launch post](docs/LAUNCH.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Configuration](docs/CONFIG.md)
- [Workers](docs/WORKERS.md)
- [Benchmarks](docs/BENCHMARKS.md)
- [Research](docs/RESEARCH.md)
- [Roadmap](ROADMAP.md)
- [Contributing](CONTRIBUTING.md)

Licensed under [Apache 2.0](LICENSE). The typeface is Atkinson Hyperlegible Next, under the
[SIL Open Font License](web/fonts/OFL.txt).

---

Author: [Aarav Shah](https://github.com/aarav-shah2010) (`aarav-shah2010`)
