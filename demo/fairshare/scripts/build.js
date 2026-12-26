// The "build": every script must parse, and the page must reference files that exist.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

let failed = false;
for (const dir of ['src', 'public', '.']) {
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const r = spawnSync(process.execPath, ['--check', `${dir}/${f}`], { encoding: 'utf8' });
    if (r.status !== 0) { failed = true; console.error(r.stderr.split('\n').slice(0, 5).join('\n')); }
  }
}
for (const [, ref] of readFileSync('public/index.html', 'utf8').matchAll(/(?:src|href)="\/?([\w./-]+)"/g)) {
  if (!existsSync(`public/${ref}`)) { failed = true; console.error(`index.html refers to missing file ${ref}`); }
}
console.log(failed ? 'build failed' : 'build ok');
process.exit(failed ? 1 : 0);
