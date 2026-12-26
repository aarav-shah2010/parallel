# Contributing

```bash
npm test
```

There is nothing to install. The tests start real processes, repositories and servers in temporary
folders, use no AI and no network, and take up to a minute.

| Command | Use |
| --- | --- |
| `npm run demo` | Try a change by hand. Use `--pace 0.2` to go faster and `--data /tmp/p` to keep it apart. |
| `node --test test/fusion.test.js` | One area at a time. |
| `npm run bench` | After changing anything in `src/intelligence/`. |
| `npm run capture` | Drives the whole demo in Chrome, fails on any page error, and refreshes the pictures. |

## Ground rules

- **No dependencies** without a discussion first. Being able to read everything that runs agents on
  your computer is a feature.
- **Say what is true.** If a sandbox is missing, a worker is simulated or a check did not run, the
  interface must say so. Never let a result look more certain than it is.
- **Safety changes need a test that fails without them.** Remove your protection, watch the test fail, put
  it back.
- **Mechanisms need evidence.** A change to scheduling, selection or diversity should come with a
  benchmark, including a case built to make it lose.
- Never add a flag that switches off a worker's own safety checks, and never handle its credentials.
- Interface text uses plain words and sentence case. Errors say what happened and what to do next.

Tests use `test/support/puppet.js`, a scripted worker that can write, crash, hang, detach, flood the
log or fill memory on request. Real adapters are tested with stand-in programs, so please do not add
tests that need an account.

By contributing you agree that your work is licensed under Apache 2.0.
