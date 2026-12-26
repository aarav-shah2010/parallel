# Workers

A worker is a command line program that does one turn of work and exits. PARALLEL only starts
programs you already installed and signed in to. It never reads or copies their credentials, never
passes a flag that disables their safety checks, and stops the mission on a rate limit or sign-in error.

| Worker | Started as | Protection |
| --- | --- | --- |
| Simulated | A bundled script. Only knows the demo project. | PARALLEL's sandbox |
| Codex CLI | `codex exec --json --sandbox workspace-write` | Codex's own sandbox |
| Claude Code | `claude -p --output-format stream-json --permission-mode acceptEdits` | Your Claude Code permission settings |
| Your own | Anything in `workers.json` | PARALLEL's sandbox |

Codex and Claude Code keep their session between turns. If you sign in to them with an API key in an
environment variable, name the variable so it is passed on:

```json
[{ "id": "codex", "passEnv": ["OPENAI_API_KEY"] }]
```

## Add your own

Create `workers.json` in the data folder (`~/.parallel`). It is never read from a project, because a
hostile project could use it to run commands.

```json
[
  {
    "id": "local-agent",
    "label": "My local agent",
    "argv": ["my-agent", "--message-file", "{promptFile}", "--model", "{model}"],
    "network": "localhost",
    "passEnv": [],
    "writable": ["/Users/me/.my-agent"],
    "billing": "Runs on this computer."
  }
]
```

`network` is `none`, `localhost` or `full`. **The default is `full`**, because most agents need to
reach a provider. Set `localhost` for a local model server.

### The contract

1. The program starts in the universe's folder. The prompt arrives on standard input, and also in
   the file that `{promptFile}` names.
2. It edits files there. It must not commit. PARALLEL takes the snapshots.
3. Lines it prints appear in the terminal view. Two have a meaning:
   - `PARALLEL:DISCOVERY <one sentence>` shares a fact with the other universes. Facts that look
     like code are not passed on, so that solutions stay independent.
   - `PARALLEL:DONE` says the goal is met. The checks decide whether that is true.
4. It exits with 0 when the turn is over. Any other code counts as a crash: the partial work is set
   aside, the universe returns to its last checkpoint, and the turn is retried up to three times.

### Adapters in code

A built-in adapter in `src/workers/index.js` has three functions: `detect()`, `command(turn)` and
`parse(line)`. `parse` turns one line of output into events of type `say`, `tool`, `usage`, `session`,
`discovery`, `done` or `error`. `test/adapters.test.js` shows how to test one with a stand-in program,
so nobody needs an account to work on it.
