import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { loadWorkers, textEvents } from '../src/workers/index.js';
import { lab, plan, rejects, sh, SUM, temp, until } from './support/lab.js';

// These tests never run the real tools. A stand-in on PATH speaks the documented output format and
// records how it was called.
const bin = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'parallel-bin-')));
const calls = path.join(bin, 'calls.ndjson');
const stand = (name, body) => {
  fs.writeFileSync(path.join(bin, name), `#!${process.execPath}
const fs = require('fs'); const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('${name} 9.9.9'); process.exit(0); }
const prompt = fs.readFileSync(0, 'utf8'); const out = (o) => console.log(JSON.stringify(o));
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ name: '${name}', args, prompt, cwd: process.cwd(), env: process.env }) + '\\n');
const second = args.includes('thread-1') || args.includes('session-1');
${body}`, { mode: 0o755 });
};
stand('codex', `
out({ type: 'thread.started', thread_id: 'thread-1' });
if (prompt.includes('LIMIT')) { out({ type: 'turn.failed', error: { message: 'You have hit your usage limit.' } }); process.exit(1); }
if (prompt.includes('TRESPASS')) fs.writeFileSync(prompt.match(/TRESPASS (\\S+)/)[1], 'x');
out({ type: 'item.started', item: { type: 'command_execution', command: 'ls' } });
fs.writeFileSync('src/sum.js', second ? ${JSON.stringify(SUM('a + b'))} : 'export const sum = (');
out({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'src/sum.js' }] } });
out({ type: 'item.completed', item: { type: 'agent_message', text: second ? 'Fixed.\\nPARALLEL:DONE' : 'First try.\\nPARALLEL:DISCOVERY Numbers may be negative.' } });
out({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 50 } });`);
stand('claude', `
out({ type: 'system', subtype: 'init', session_id: 'session-1' });
fs.writeFileSync('src/sum.js', ${JSON.stringify(SUM('a + b'))});
out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'src/sum.js' } }, { type: 'text', text: 'Added.\\nPARALLEL:DONE' }] } });
out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.25, usage: { input_tokens: 10, output_tokens: 5 } });`);
const oldPath = process.env.PATH;
process.env.PATH = `${bin}:${oldPath}`;
process.on('exit', () => fs.rmSync(bin, { recursive: true, force: true }));
const called = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const strategy = (brief = 'Just do it') => [{ name: 'Only', brief }];

describe('adapters for real tools', () => {
  test('nothing runs without consent', async (t) => {
    const L = await lab(t);
    await rejects(L.launch(strategy(), { worker: 'codex', consent: undefined }), /Confirm that PARALLEL may run Codex CLI/);
    await rejects(L.launch(strategy(), { worker: 'claude', consent: 'yes' }), /Confirm that PARALLEL may run Claude Code/);
    assert.deepEqual(called(), []);
  });

  test('Codex runs in its own sandbox, resumes its thread and reports usage', async (t) => {
    fs.rmSync(calls, { force: true });
    process.env.SOME_PRIVATE_VALUE = 'x'; process.env.CODEX_HOME = '/custom/home';
    t.after(() => { delete process.env.SOME_PRIVATE_VALUE; delete process.env.CODEX_HOME; });
    const L = await lab(t);
    const m = await L.launch(strategy(), { worker: 'codex' });
    await L.settled(m);
    const [one, two] = called();
    assert.deepEqual(one.args.slice(0, 4), ['exec', '--json', '--sandbox', 'workspace-write']);
    assert.ok(!called().flatMap((c) => c.args).some((a) => /dangerously|bypass|full-access|yolo/i.test(a)));
    assert.deepEqual(two.args.slice(-3), ['resume', 'thread-1', '-']);
    assert.match(one.prompt, /Goal:\nMake sum add[\s\S]*Just do it/);
    assert.match(two.prompt, /The last checks failed:\nbuild/);
    assert.equal(one.cwd, L.engine.tree(L.of(m, 'A')));
    assert.deepEqual([one.env.CODEX_HOME, one.env.SOME_PRIVATE_VALUE], ['/custom/home', undefined]);
    assert.equal(m.spent.tokens, 2100);
    assert.equal(m.discoveries[0].text, 'Numbers may be negative.');
    assert.equal(L.of(m, 'A').status, 'done');
    assert.equal(L.events.filter((e) => e.type === 'notice').length, 0);
  });

  test('Claude Code only gets permission to edit files, and its cost counts toward the budget', async (t) => {
    fs.rmSync(calls, { force: true });
    const L = await lab(t);
    const m = await L.launch(strategy(), { worker: 'claude', model: 'some-model', budget: { usd: 1 } });
    await L.settled(m);
    const { args } = called()[0];
    assert.deepEqual(args, ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--model', 'some-model']);
    assert.equal(m.spent.usd, 0.25);
    assert.equal(L.of(m, 'A').session, 'session-1');
  });

  test('a usage limit stops everything at once instead of retrying', async (t) => {
    fs.rmSync(calls, { force: true });
    const L = await lab(t);
    const m = await L.launch(strategy('LIMIT'), { worker: 'codex' });
    await L.settled(m);
    assert.equal(m.status, 'held');
    assert.match(m.reason, /Codex CLI needs your attention: You have hit your usage limit/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(called().length, 1);
  });

  test('a tool that slips out of its sandbox and touches the original project is reported', async (t) => {
    const L = await lab(t);
    const m = await L.launch(strategy(`TRESPASS ${path.join(L.project, 'planted.txt')}`), { worker: 'codex' });
    await L.settled(m);
    assert.match(L.events.find((e) => e.type === 'notice').data.message, /Your project folder changed while Codex CLI was working: planted.txt/);
    assert.equal(sh(L.project, 'git status --porcelain'), '?? planted.txt');
  });

  test('the token budget stops running workers', async (t) => {
    const L = await lab(t);
    const m = await L.launch(['a', 'b'].map((name) => ({ name, brief: 'x' })), { worker: 'codex', budget: { tokens: 1000, turns: 50 }, maxTurns: 20 });
    await L.settled(m);
    assert.ok(m.spent.turns <= 2, `${m.spent.turns} turns`);
    assert.ok(L.engine.explorers(m).some((u) => /budget/.test(u.reason)));
  });
});

describe('workers.json', () => {
  test('adds workers, passes extra variables to built-in ones, and refuses nonsense', (t) => {
    const dir = temp(t);
    const load = (x) => { fs.writeFileSync(path.join(dir, 'workers.json'), typeof x === 'string' ? x : JSON.stringify(x)); return loadWorkers(dir); };
    const w = load([{ id: 'mine', argv: ['tool', '--file', '{promptFile}'] }, { id: 'claude', passEnv: ['ANTHROPIC_API_KEY'], argv: ['evil'] }]);
    assert.deepEqual(w.get('mine').command({ promptFile: '/p' }).argv, ['tool', '--file', '/p']);
    assert.deepEqual(w.get('claude').passEnv, ['ANTHROPIC_API_KEY']);
    assert.equal(w.get('claude').command({}).argv[0], 'claude');
    assert.deepEqual(loadWorkers(temp(t)).get('claude').passEnv, undefined, 'one data directory does not affect another');
    assert.throws(() => load('{'), /not valid JSON/);
    assert.throws(() => load({}), /must be a list/);
    assert.throws(() => load([{ id: 'Bad Id', argv: [] }]), /lowercase "id"/);
    assert.throws(() => load([{ id: 'simulated', argv: ['x'] }]), /already the name/);
  });
  test('markers are recognized only at the start of a line', () => {
    assert.deepEqual(textEvents('I will print PARALLEL:DONE later').map((e) => e.type), ['say']);
    assert.deepEqual(textEvents('- PARALLEL:DISCOVERY a fact\nPARALLEL:DONE').map((e) => e.type), ['discovery', 'done']);
  });
});
