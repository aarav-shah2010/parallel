import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from '../util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const version = (bin, args = ['--version']) => new Promise((resolve) => {
  execFile(bin, args, { timeout: 8000 }, (err, out) => resolve(err ? null : out.trim().split('\n')[0]));
});
/** How this machine reaches the internet. Proxies and certificates apply to every tool alike. */
const NETWORK_ENV = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
const json = (line) => { try { return JSON.parse(line); } catch { return null; } };

/**
 * A worker adapter turns one "turn" of work into one process, and turns its output into events:
 *   {type:'say', text} {type:'tool', text} {type:'usage', tokens, costUsd?} {type:'session', id}
 *   {type:'discovery', text} {type:'done'} {type:'error', text}
 * Adapters only launch the official tool the user already installed and signed in to. They never
 * read, copy or forward its credentials, and never disable its safety prompts.
 * See docs/WORKERS.md.
 */
const simulated = {
  id: 'simulated', label: 'Simulated worker', simulated: true, sandbox: 'parallel',
  async detect() { return { available: true, version: 'built in', note: 'Scripted and deterministic. Uses no AI and costs nothing.' }; },
  command({ strategy, turn, attempt, message, pace }) {
    if (!strategy.playbook) throw new UserError('Simulated workers only know the bundled demo project.', { hint: 'Choose a real worker for your own project, or run "parallel demo".' });
    return { argv: [process.execPath, path.join(here, 'sim-agent.js')], stdin: JSON.stringify({ playbook: strategy.playbook, turn, attempt, message, pace }) };
  },
  parse(line) { const e = json(line); return e?.type ? [e] : [{ type: 'say', text: line }]; },
};

const codex = {
  id: 'codex', label: 'Codex CLI', simulated: false, sandbox: 'native', configEnv: ['CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', ...NETWORK_ENV], billing: 'Uses your own Codex sign-in or OPENAI_API_KEY and its limits.',
  async detect() {
    const v = await version('codex');
    return { available: !!v, version: v, note: v ? 'Runs "codex exec" with its workspace-write sandbox.' : 'Install Codex CLI and sign in to use it.' };
  },
  command({ cwd, session, model }) {
    const flags = ['--json', '--sandbox', 'workspace-write', '--skip-git-repo-check', '--color', 'never', '-C', cwd, ...(model ? ['-m', model] : [])];
    return { argv: session ? ['codex', 'exec', ...flags, 'resume', session, '-'] : ['codex', 'exec', ...flags, '-'], usePrompt: true };
  },
  parse(line) {
    const e = json(line);
    if (!e) return line.trim() ? [{ type: 'tool', text: line }] : [];
    if (e.type === 'thread.started') return [{ type: 'session', id: e.thread_id }];
    if (e.type === 'turn.completed') return [{ type: 'usage', tokens: (e.usage?.input_tokens ?? 0) + (e.usage?.output_tokens ?? 0) }];
    if (e.type === 'turn.failed' || e.type === 'error') return [{ type: 'error', text: e.error?.message ?? e.message ?? 'Turn failed' }];
    const i = e.item;
    if (e.type === 'item.started' && i?.type === 'command_execution') return [{ type: 'tool', text: `$ ${i.command}` }];
    if (e.type === 'item.completed') {
      if (i?.type === 'agent_message') return textEvents(i.text);
      if (i?.type === 'file_change') return [{ type: 'tool', text: `edited ${(i.changes ?? []).map((c) => c.path).join(', ')}` }];
    }
    return [];
  },
};

const claude = {
  id: 'claude', label: 'Claude Code', simulated: false, sandbox: 'native', configEnv: ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', ...NETWORK_ENV], billing: 'Uses your own Claude Code sign-in or ANTHROPIC_API_KEY and its limits.',
  async detect() {
    const v = await version('claude');
    return { available: !!v, version: v, note: v ? 'Runs "claude -p" and accepts file edits only; other tools follow your own permission settings.' : 'Install Claude Code and sign in to use it.' };
  },
  command({ session, model }) {
    return {
      argv: ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
        ...(session ? ['--resume', session] : []), ...(model ? ['--model', model] : [])],
      usePrompt: true,
    };
  },
  parse(line) {
    const e = json(line);
    if (!e) return line.trim() ? [{ type: 'tool', text: line }] : [];
    if (e.type === 'system' && e.session_id) return [{ type: 'session', id: e.session_id }];
    if (e.type === 'assistant') {
      return (e.message?.content ?? []).flatMap((c) => c.type === 'text' ? textEvents(c.text)
        : c.type === 'tool_use' ? [{ type: 'tool', text: `${c.name} ${c.input?.command ?? c.input?.file_path ?? c.input?.pattern ?? ''}`.trim() }] : []);
    }
    if (e.type === 'result') {
      const u = e.usage ?? {};
      const out = [{ type: 'usage', tokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), costUsd: e.total_cost_usd }];
      if (e.is_error) out.push({ type: 'error', text: e.result ?? e.subtype ?? 'Turn failed' });
      return out;
    }
    return [];
  },
};

/** Plain messages may carry two markers that the turn prompt asks for. */
export function textEvents(text = '') {
  const out = [];
  const say = [];
  for (const line of String(text).split('\n')) {
    const d = line.match(/^\s*(?:[-*]\s*)?PARALLEL:DISCOVERY\s+(.+)/);
    if (d) out.push({ type: 'discovery', text: d[1].trim() });
    else if (/^\s*PARALLEL:DONE\b/.test(line)) out.push({ type: 'done' });
    else if (line.trim()) say.push(line);
  }
  if (say.length) out.unshift({ type: 'say', text: say.join('\n') });
  return out;
}

/** User-defined CLIs from <data>/workers.json. Never read from a project, which could be hostile. */
function custom(def) {
  if (!/^[a-z][a-z0-9-]*$/.test(def.id ?? '') || !Array.isArray(def.argv) || !def.argv.every((a) => typeof a === 'string')) {
    throw new UserError('workers.json: each worker needs a lowercase "id" and an "argv" list of strings.');
  }
  return {
    id: def.id, label: def.label ?? def.id, simulated: false, sandbox: 'parallel', network: def.network ?? 'full', passEnv: def.passEnv ?? [],
    writable: def.writable ?? [], billing: def.billing ?? 'You configured this worker. Check its own costs and limits.',
    async detect() { const v = await version(def.argv[0]); return { available: !!v, version: v, note: `Custom: ${def.argv.join(' ')}` }; },
    command({ promptFile, model }) {
      return { argv: def.argv.map((a) => a.replaceAll('{promptFile}', promptFile).replaceAll('{model}', model ?? '')), usePrompt: true };
    },
    parse(line) { return textEvents(line); },
  };
}

export function loadWorkers(dataDir) {
  const all = [simulated, { ...codex }, { ...claude }];
  const file = path.join(dataDir, 'workers.json');
  if (fs.existsSync(file)) {
    let defs;
    try { defs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new UserError(`workers.json is not valid JSON: ${e.message}`); }
    if (!Array.isArray(defs)) throw new UserError('workers.json must be a list of workers.');
    for (const d of defs) {
      const known = all.find((w) => w.id === d.id);
      // For a built-in worker, the file can only name extra variables to pass, such as an API key.
      if (known && !known.simulated) known.passEnv = d.passEnv ?? [];
      else if (known) throw new UserError(`workers.json: "${d.id}" is already the name of a built-in worker.`);
      else all.push(custom(d));
    }
  }
  return new Map(all.map((w) => [w.id, w]));
}

export function buildPrompt({ goal, strategy, turn, maxTurns, checks, failures, message, discoveries }) {
  const parts = [];
  if (turn === 0) {
    parts.push(`Goal:\n${goal}`, `Your approach (${strategy.name}):\n${strategy.brief}`,
      'Several other engineers are solving the same goal with different approaches in separate copies. Commit to your approach. If it cannot work, say so instead of quietly switching.',
      `Rules:
- Work only inside the current directory. Do not run git commit, push, reset or checkout. Snapshots are taken for you.
- Do not weaken or delete existing tests. Add tests for the behavior you claim, through public entry points, so they can also be run against other solutions.
- If you learn a fact about the problem or environment that any engineer would need, print a line: PARALLEL:DISCOVERY <one sentence>. Share facts, not your design.
- When the goal is met and checks pass, print a line: PARALLEL:DONE`);
    if (checks.length) parts.push(`Checks that will be run after each turn:\n${checks.map((c) => `- ${c.name}: ${c.cmd}`).join('\n')}`);
  } else parts.push(`Continue with your approach (${strategy.name}). This is turn ${turn + 1} of at most ${maxTurns}.`);
  if (failures) parts.push(`The last checks failed:\n${failures}`);
  if (discoveries.length) parts.push(`Facts found by others (verify before relying on them):\n${discoveries.map((d) => `- ${d}`).join('\n')}`);
  if (message) parts.push(`New direction from the user, which takes priority:\n${message}`);
  return parts.join('\n\n');
}
