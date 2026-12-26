# Security

PARALLEL runs code written by agents. This page says what it protects, how, and where that ends.

## What is enforced

| Risk | Protection |
| --- | --- |
| Agents damage your project | Each mission gets a private bare clone and every universe is a worktree of that clone. The only write to your repository is the `git fetch` that creates `parallel/<name>` when you approve, plus an optional fast-forward that you must tick. |
| Agents overwrite each other | Separate directories, `HOME`, temporary folders and ports. In the sandbox, other universes are unreadable. |
| Code reads your credentials | Children receive an allowlisted environment. The sandbox blocks common credential folders such as `~/.ssh`, `~/.aws` and `~/.codex`. Known key formats are masked in logs. |
| Runaway processes | Limits on time, CPU, memory, file size and output. Every run carries a marker, and every process with that marker is ended when the run ends or after a crash. |
| Runaway spending | Turn, token and dollar caps. With a real worker, exceeding one always needs your approval. Rate limit and sign-in errors pause the mission instead of retrying. |
| A web page drives the app | It binds to 127.0.0.1, checks `Host` and `Origin`, needs a random token kept in the URL fragment, and sends a strict content security policy. |
| A project loosens its own rules | `parallel.json` is read once from the base commit, before any agent runs. Workers are only ever defined in your data folder, never by a project. |

## What is not

- **Codex and Claude Code use their own protections.** macOS does not allow a sandbox inside a
  sandbox, so PARALLEL cannot add one. It compares your project's branches and files before and after
  each turn and tells you if something changed. That is an alarm, not a wall.
- **The Linux sandbox is untested** and does not limit outgoing connections to localhost. Only
  `"network": "none"` cuts the network there.
- **Without a sandbox**, project commands run with your permissions. `parallel doctor` and the start
  screen both say so.
- The credential list is a list. Secrets stored elsewhere under your home folder can be read by project code. So can secrets
  committed to the project. Network access is limited to localhost by default on macOS, which makes
  sending them away harder.
- A process that clears its own environment and detaches itself can escape the final sweep.
- Previews run agent-written web pages in your browser, each in a sandboxed frame on its own port.
  Treat them like any untrusted local page.
- **The search calls your functions with invented inputs.** It runs in the same sandbox as the tests, and
  not at all without one unless you set `"probe": { "unsandboxed": true }`. The sandbox's general limits are tested, but we did not test the specific case of a
  function that deletes files being called this way. If a function talks to a service on localhost, such as a database,
  the search can reach it too: set `"probe": false`, or `"network": "none"`.
- Opening a project means running its build and test commands. Only open projects you would build
  yourself.

## Report a problem

Please do not open a public issue for a vulnerability. Use GitHub's private vulnerability reporting
on this repository, with steps to reproduce.
