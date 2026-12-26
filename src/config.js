import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './util.js';

export const DEFAULT_LIMITS = { turnSeconds: 900, checkSeconds: 300, cpuSeconds: 1200, memoryMb: 4096, fileMb: 1024, outputKb: 8192 };

/**
 * Project settings come from `parallel.json` at the mission's base commit, or are detected.
 * They are read once, before any agent runs, so an agent cannot loosen its own rules.
 */
export function loadConfig(root) {
  const file = path.join(root, 'parallel.json');
  let user = {};
  let source = 'detected';
  if (fs.existsSync(file)) {
    try { user = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new UserError(`parallel.json is not valid JSON: ${e.message}`); }
    source = 'parallel.json';
  }
  const detected = detect(root);
  const cfg = {
    setup: user.setup ?? detected.setup ?? null,
    link: user.link ?? detected.link ?? [],
    checks: user.checks ?? detected.checks ?? [],
    crossTest: user.crossTest === undefined ? detected.crossTest ?? null : user.crossTest,
    probe: user.probe === false ? null : { inputs: 3000, seconds: 8, cmd: null, seeds: {}, ...(user.probe ?? {}) },
    preview: user.preview === undefined ? detected.preview ?? null : user.preview,
    zones: user.zones ?? null,
    env: { pass: [], ...(user.env ?? {}) },
    network: user.network ?? 'localhost',
    limits: { ...DEFAULT_LIMITS, ...(user.limits ?? {}) },
    source,
  };
  validate(cfg);
  return cfg;
}

function validate(c) {
  const bad = (m) => { throw new UserError(`parallel.json: ${m}`); };
  if (!Array.isArray(c.checks)) bad('"checks" must be a list.');
  for (const k of c.checks) {
    if (typeof k?.cmd !== 'string' || typeof k?.name !== 'string') bad('every check needs a "name" and a "cmd".');
    k.kind ??= /test/i.test(k.name) ? 'test' : 'build';
  }
  if (c.crossTest && (typeof c.crossTest.glob !== 'string' || !c.crossTest.cmd?.includes('{files}'))) bad('"crossTest" needs a "glob" and a "cmd" containing {files}.');
  if (c.preview && typeof c.preview.cmd !== 'string') bad('"preview" needs a "cmd".');
  if (c.probe) {
    if (typeof c.probe !== 'object' || (c.probe.cmd != null && typeof c.probe.cmd !== 'string')) bad('"probe" must be false or an object, and its "cmd" must be text.');
    if (typeof c.probe.seeds !== 'object' || Object.values(c.probe.seeds).some((s) => !Array.isArray(s) || s.some((a) => !Array.isArray(a)))) bad('"probe.seeds" maps a function to a list of argument lists.');
    for (const k of ['inputs', 'seconds']) if (!(Number(c.probe[k]) > 0)) bad(`"probe.${k}" must be a positive number.`);
  }
  if (!['none', 'localhost', 'full'].includes(c.network)) bad('"network" must be "none", "localhost" or "full".');
  for (const l of c.link) if (path.isAbsolute(l) || l.split('/').includes('..')) bad(`"link" entry ${l} must stay inside the project.`);
  for (const [k, v] of Object.entries(c.limits)) if (!(Number(v) > 0)) bad(`limit "${k}" must be a positive number.`);
}

function detect(root) {
  const has = (f) => fs.existsSync(path.join(root, f));
  if (has('package.json')) {
    let pkg = {};
    try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* reported by their own tools */ }
    const s = pkg.scripts ?? {};
    const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
    const checks = [];
    if (s.typecheck) checks.push({ name: 'typecheck', kind: 'build', cmd: `${pm} run typecheck` });
    if (s.lint) checks.push({ name: 'lint', kind: 'lint', cmd: `${pm} run lint` });
    if (s.build) checks.push({ name: 'build', kind: 'build', cmd: `${pm} run build` });
    if (s.test && !/no test specified/.test(s.test)) checks.push({ name: 'tests', kind: 'test', cmd: `${pm} test` });
    const nodeTest = /node\s+--test/.test(s.test ?? '');
    const dev = s.dev ? 'dev' : s.start ? 'start' : null;
    return {
      link: ['node_modules'], checks,
      crossTest: nodeTest ? { glob: '**/*.test.{js,mjs,cjs,ts}', cmd: 'node --test --test-reporter=tap {files}' }
        : pkg.devDependencies?.vitest ? { glob: '**/*.{test,spec}.{js,ts,jsx,tsx}', cmd: 'npx --no-install vitest run --reporter=tap-flat {files}' } : null,
      preview: dev ? { cmd: `${pm} run ${dev}` } : null,
    };
  }
  if (has('pyproject.toml') || has('pytest.ini') || has('setup.py')) {
    return { link: ['.venv'], checks: [{ name: 'tests', kind: 'test', cmd: 'python3 -m pytest -q' }] };
  }
  if (has('Cargo.toml')) return { checks: [{ name: 'build', kind: 'build', cmd: 'cargo build --offline' }, { name: 'tests', kind: 'test', cmd: 'cargo test --offline' }] };
  if (has('go.mod')) return { checks: [{ name: 'build', kind: 'build', cmd: 'go build ./...' }, { name: 'tests', kind: 'test', cmd: 'go test ./...' }] };
  return {};
}

const BASE_ENV = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'SHELL', 'USER', 'LOGNAME', 'TZ'];
/** Children get an allowlisted environment, never the full parent environment. */
export function childEnv({ pass = [], extra = {} } = {}) {
  const env = {};
  for (const k of [...BASE_ENV, ...pass]) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, CI: '1', NO_COLOR: '1', ...extra };
}
