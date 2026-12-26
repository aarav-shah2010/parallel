#!/usr/bin/env node
// Drives the whole demo in a real browser, fails if anything goes wrong, and saves the pictures
// used in the README. Needs Chrome or Chromium; ffmpeg only for the animation. Nothing is
// downloaded, and a throwaway browser profile is used.
//   node scripts/capture.js [--out docs/images] [--no-video]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
const out = path.resolve(root, arg('--out', 'docs/images')); fs.mkdirSync(out, { recursive: true });
// Only the pictures the README shows are kept there. Any other folder gets all of them.
const wanted = process.argv.includes('--out') ? null : ['explore', 'decide', 'answers', 'combine'];
const video = !process.argv.includes('--no-video');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-capture-'));
const chrome = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && fs.existsSync(p));
if (!chrome) { console.error('Chrome or Chromium was not found. Set CHROME to its path.'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const match = (child, stream, re) => new Promise((ok, no) => { let s = ''; child[stream].on('data', (d) => { s += d; const m = s.match(re); if (m) ok(m); }); child.once('exit', () => no(new Error(`Stopped early:\n${s}`))); });

const app = spawn(process.execPath, [path.join(root, 'bin/parallel.js'), '--no-open', '--port', '0', '--data', path.join(work, 'data'), '--pace', arg('--pace', '0.7')], { stdio: ['ignore', 'pipe', 'inherit'] });
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(work, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--hide-scrollbars', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const problems = [];
let failed = null;
try {
  const [[, url], [, endpoint]] = await Promise.all([match(app, 'stdout', /running at (\S+)/), match(browser, 'stderr', /listening on (ws:\S+)/)]);
  const [page] = (await (await fetch(`http://${new URL(endpoint).host}/json`)).json()).filter((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0; const waiting = new Map(); const frames = [];
  const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.no(new Error(m.error.message)); else w.ok(m.result); }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Page.screencastFrame') { const f = path.join(work, `f${String(frames.length).padStart(5, '0')}.jpg`); fs.writeFileSync(f, Buffer.from(m.params.data, 'base64')); frames.push({ f, t: m.params.metadata.timestamp }); send('Page.screencastFrameAck', { sessionId: m.params.sessionId }).catch(() => {}); }
  };
  const js = async (expression) => { const r = await send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description}\nin: ${expression}`); return r.result.value; };
  const until = async (what, cond, ms = 60000) => { const end = Date.now() + ms; while (!await js(`return !!(${cond})`)) { if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`); await sleep(120); } };
  const button = (text, within = 'document') => `[...${within}.querySelectorAll('button')].find((b) => b.offsetParent && b.textContent.trim().startsWith(${JSON.stringify(text)}) && !b.disabled)`;
  const click = async (text, within) => { await until(`the "${text}" button`, button(text, within), 20000); await js(`${button(text, within)}.click()`); };
  const key = (k) => js(`document.activeElement?.blur?.(); dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)} }))`);
  const shot = async (name) => {
    if (wanted && !wanted.includes(name)) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(data, 'base64')); console.log(`saved ${name}.png`); };
  const size = (width, height, mobile = false) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1.5, mobile });

  await Promise.all([send('Page.enable'), send('Runtime.enable'), size(1440, 860)]);
  await send('Page.navigate', { url });
  await until('the start screen', button('Run the demo'));
  if (video) await send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: 1200, maxHeight: 720 });
  await sleep(1600); await shot('start');
  await click('Run the demo');
  await until('six universes', `document.querySelectorAll('.tag').length >= 6`);
  await until('the questions', `/need/.test(document.querySelector('.now')?.innerText ?? '')`, 90000);
  await sleep(2600); await shot('explore');
  await key('2'); await sleep(2600); await shot('compare');
  // The person in this film prefers how C looks, and answers each question by picking a card.
  await js(`const { api } = await import('/js/api.js'); const { state } = await import('/js/state.js'); const c = [...state.universes.values()].find((u) => u.letter === 'C'); if (state.mission.star !== c.id) await api('/missions/' + state.mission.id + '/star', { universe: c.id })`);
  await key('3'); await sleep(1600); await shot('decide');
  for (let i = 0; i < 12; i++) {
    const done = await js(`const { state } = await import('/js/state.js'); if (state.question === 'end') return true;
      const q = state.mission.exam.questions.find((x) => x.id === state.question); const has = (l) => q.options.findIndex((o) => o.universes.some((u) => state.universes.get(u).letter === l));
      const k = !q.options ? 1 : q.level === 'refuse' ? q.options.findIndex((o) => o.outcome.threw) : q.level === 'count' ? has('B') : has('A');
      document.querySelectorAll('.option')[k].querySelector('.btn.main').click(); return false`);
    if (done) break;
    await sleep(2300);
  }
  await until('every answer', `document.querySelector('.strands')`); await sleep(1500); await shot('answers');
  await click('Combine the best parts'); await sleep(1700);
  await click('Fill in'); await until('the missing part', `/tested\\./.test(document.querySelector('.combine').innerText)`, 40000); await sleep(1300);
  await click('Build and verify'); await until('verification', `/holds together/.test(document.querySelector('.combine').innerText)`, 60000);
  await sleep(2600); await shot('combine');
  await click('Add to my project'); await sleep(900);
  await click('Create branch', `document.querySelector('dialog[open]')`); await sleep(900);
  await key('1'); await until('approval', `/in your project/.test(document.querySelector('.now')?.innerText ?? '')`); await sleep(3000); await shot('approved');
  if (video) await send('Page.stopScreencast');
  await key('j'); await sleep(900); await shot('inspector');
  for (const t of ['Changes', 'Checks', 'Preview']) { await click(t, `document.querySelector('.inspector')`); await sleep(700); }
  await key('Escape'); await key('r'); await sleep(2500); await shot('replay'); await key('Escape');
  await size(390, 844, true); await sleep(1500);
  for (const [k, n] of [['1', 'phone'], ['2', 'phone-compare'], ['3', 'phone-decide'], ['4', 'phone-combine']]) {
    await key(k); await sleep(1100); await shot(n);
    if (await js('return document.documentElement.scrollWidth > innerWidth + 1')) problems.push(`The page scrolls sideways on a phone (${n}).`);
  }

  if (video && frames.length > 10) {
    // Real time where something happens, faster through the long stretch of work.
    const list = frames.map((x, i) => `file '${x.f}'\nduration ${Math.min(0.5, Math.max(0.02, ((frames[i + 1]?.t ?? x.t + 0.1) - x.t) / 2.2)).toFixed(3)}`).join('\n');
    fs.writeFileSync(path.join(work, 'list.txt'), `${list}\nfile '${frames.at(-1).f}'\n`);
    const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', path.join(work, 'list.txt'), ...a]);
    ff('-vf', 'fps=30,scale=1200:-2', '-pix_fmt', 'yuv420p', '-crf', '24', path.join(out, 'demo.mp4'));
    ff('-vf', 'fps=6,scale=760:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=48[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', path.join(out, 'demo.gif'));
    console.log(`saved demo.mp4 and demo.gif from ${frames.length} frames`);
  }
  if (problems.length) throw new Error(`The page reported problems:\n${problems.join('\n')}`);
  console.log('The whole demo works in the browser.');
} catch (e) { failed = e; console.error(e.message); } finally {
  browser.kill(); app.kill('SIGTERM');
  await Promise.race([new Promise((r) => app.once('exit', r)), sleep(9000)]);
  await sleep(300);
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(failed ? 1 : 0);
}
