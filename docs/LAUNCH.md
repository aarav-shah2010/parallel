# Parallel: look only where solutions disagree

*Draft launch post for version 0.2. Not published.*

Ask six coding agents for the same thing and you get six working answers. All of them pass their tests.
Now you have to read six diffs to find out which one is right.

Parallel reads them another way. It invents thousands of inputs, gives each one to every solution, and
looks for different answers. Where all six agree, you can move on. Where they split, it shows you the
smallest example it can find and asks what should happen.

![Six lines become one, and open where the solutions disagree](images/demo.gif)

## Why it matters

Agents write code faster than anyone can review it, and agreement between them is not proof. When several
attempts misread a request the same way, a majority vote picks the misreading. Tests do not help either
if the same agent wrote them with the same misunderstanding. What is missing is a cheap way to find the few
moments that need a person.

## What it can do

- **Run several agents apart.** Each gets its own copy of the project, its own strategy and a budget.
- **Find the disagreements.** In the demo it tries about 3,000 inputs on six solutions and shrinks what it finds
  in a few seconds, without a language model. Five questions remain.
- **Show them.** Each solution is a line of ink. Together they print black. Where answers differ, the line
  opens into color.
- **Combine the best parts.** Choose who supplies each piece. The mix is built in a clean copy and tested,
  and your answers are saved in it as ordinary tests.
- **Stay out of your way.** Your project is untouched until you approve, and then it gets a branch.

## The evidence

In a controlled benchmark, six attempts each wrote one test. We counted how often the final choice was right:

| | Independent mistakes | A popular misreading |
| --- | --- | --- |
| Majority vote | 54.2% | 14.3% |
| Three answers from a person, tests only | 73.9% | 60.2% |
| Three answers from a person, with the search | 92.8% | 83.1% |
| Best possible with these attempts | 94.8% | 84.3% |

That is 1,000 cases per column on seven small problems. When every attempt wrote four tests, the search
added less: 8 to 9 points.

We also pointed it at libraries it had never seen. In one second it found that `minimatch`, `picomatch` and
Node's own `matchesGlob` do not agree on the pattern `!`, and that `qs` and Node read the query string `=`
differently. These are differences, not necessarily bugs. Between `fast-deep-equal` and Node's own comparison it
found none in 3,012 inputs.

[Every result, including the losses](BENCHMARKS.md).

## Honest limits

- **It has not been measured with real agents.** The demo's six workers are scripts, and the benchmark varies how
  often attempts are right. The adapters for Codex and Claude Code have only run against stand-ins.
- **The benchmark's person is never wrong.** Real people are.
- **The search covers JavaScript functions that your tests call.** It cannot judge how a page looks, and it does
  not reach functions that need a callback, a file or a server.
- **No difference found is not proof of correctness.** Six solutions can share one mistake.
- **Tested on macOS only.** The Linux sandbox is written but has not been run there.
- Differential testing is an old idea, and asking people about differences has been studied before.
  [What we built on](RESEARCH.md).

## Try it

You need Node.js 22.13 or newer and Git. Nothing else is installed, and the demo is free.

```bash
node bin/parallel.js demo
```
