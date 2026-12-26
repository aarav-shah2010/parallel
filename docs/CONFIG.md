# Configuration

PARALLEL works without configuration for common Node, Python, Rust and Go projects. To be exact, add
`parallel.json` to your repository and commit it. It is read from the commit a mission starts at.

```json
{
  "setup": "npm ci --offline",
  "link": ["node_modules"],
  "checks": [
    { "name": "build", "kind": "build", "cmd": "npm run build" },
    { "name": "tests", "kind": "test", "cmd": "npm test" }
  ],
  "crossTest": { "glob": "test/**/*.test.js", "cmd": "node --test --test-reporter=tap {files}" },
  "preview": { "cmd": "npm run dev", "ready": "/" },
  "zones": { "logic": ["src/**"], "interface": ["public/**"], "tests": ["test/**"] },
  "env": { "pass": ["DATABASE_URL"] },
  "network": "localhost",
  "limits": { "turnSeconds": 900, "memoryMb": 4096 }
}
```

| Key | Meaning |
| --- | --- |
| `setup` | Runs once in each new universe, before its first turn. |
| `link` | Ignored files and folders to copy into every universe, such as `node_modules` or a local settings file. A new worktree would not have them otherwise. The copy is instant and takes no extra space on file systems with copy-on-write, such as APFS. |
| `checks` | Run after every turn. Their results are the main part of a universe's score. |
| `crossTest` | How to run chosen test files, with `{files}` in the command. It must print TAP. Without it there is no cross-examination, and Decide has nothing to ask. Detected for `node --test` and Vitest. |
| `probe` | The search for differences. `inputs` (3000) and `seconds` (8) limit it. `seeds` maps a function to example argument lists, such as `{ "src/price.js#total": [[[1, 2]]] }`, for functions your tests do not call. `cmd` replaces the test command used for watching. `unsandboxed: true` lets it run without a sandbox, which is unwise. `false` turns the search off. |
| `preview` | Starts the app. It must listen on the port in the `PORT` variable. `ready` is the path to wait for. |
| `zones` | Names for parts of the project, so Combine can offer "interface from C, logic from B". |
| `env.pass` | Variables to pass to project commands. Nothing beyond basics such as `PATH` is passed otherwise. |
| `network` | `none`, `localhost` (default) or `full`, for project commands. |
| `limits` | `turnSeconds` 900, `checkSeconds` 300, `cpuSeconds` 1200, `memoryMb` 4096, `fileMb` 1024, `outputKb` 8192. |

## Command line

```
parallel                 open the app
parallel demo            open the app and start the free demo
parallel doctor          check what this machine supports

--port <n>     port for the app (default 4141, the next free one if taken)
--data <dir>   where missions are stored (default ~/.parallel, or PARALLEL_HOME)
--pace <n>     speed of simulated workers: 1 is normal, 0.2 is five times faster
--no-open      do not open a browser window
```

Missions live in the data folder until you delete them in the app. Deleting a mission removes its
clone and worktrees. It never touches your project or any branch you approved.
