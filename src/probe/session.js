import { fileURLToPath } from 'node:url';
import { sleep } from '../util.js';

export const RUNNER = fileURLToPath(new URL('runner.js', import.meta.url));
export const RECORDER = new URL('recorder.js', import.meta.url).href;

/**
 * A conversation with one universe. Code under test can loop forever or quit, so every reply has
 * a deadline: when it passes, that input is marked as hanging and a new process takes the rest.
 */
export class Session {
  /** @param start (onLine) => a supervised process whose stdin is open */
  constructor(start, stop, { firstMs = 10000, nextMs = 1500, restarts = 10 } = {}) {
    Object.assign(this, { start, stop, firstMs, nextMs, restarts, proc: null, waiting: null, id: 0, dead: false });
  }

  #open() {
    this.warm = false;
    const proc = this.start((line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (proc === this.proc && m && m.id != null) this.waiting?.reply(m);
    });
    this.proc = proc;
    proc.done.then(() => { if (proc === this.proc) { this.proc = null; this.waiting?.lost(); } });
  }

  /** @returns one outcome per question, in order */
  async ask(questions) {
    const out = new Array(questions.length).fill(null);
    const from = this.id; this.id += questions.length;
    let next = 0;
    while (next < questions.length) {
      if (this.dead) { for (; next < questions.length; next++) out[next] = { missing: true }; break; }
      if (!this.proc) this.#open();
      const proc = this.proc;
      const ended = await new Promise((resolve) => {
        let timer;
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => resolve('late'), this.warm ? this.nextMs : this.firstMs); };
        this.waiting = {
          reply: (m) => {
            if (m.id !== from + next) return;
            this.warm = true;
            if (m.loaded) { arm(); return; }
            out[next++] = m.missing ? { missing: true } : m.hung ? { hung: true } : m.threw ? { threw: m.threw } : { value: m.value ?? null };
            if (next === questions.length) { clearTimeout(timer); resolve('done'); } else arm();
          },
          lost: () => { clearTimeout(timer); resolve('lost'); },
        };
        arm();
        proc.child.stdin.write(questions.slice(next).map((q, i) => `${JSON.stringify({ id: from + next + i, ...q })}\n`).join(''));
      });
      this.waiting = null;
      if (ended === 'done') break;
      this.proc = null;
      this.stop(proc);
      out[next++] = this.warm || ended === 'late' ? { hung: true } : { missing: true };
      if (--this.restarts < 0) this.dead = true;
    }
    return out;
  }

  async close() {
    const { proc } = this;
    this.proc = null; this.dead = true;
    if (!proc) return;
    proc.child.stdin.end();
    await Promise.race([proc.done, sleep(400)]);
    if (!proc.exited) await this.stop(proc);
  }
}

/** Ask several universes the same questions at once. */
export const askAll = (sessions) => async (call, inputs) => {
  const ids = Object.keys(sessions);
  const answers = await Promise.all(ids.map((u) => sessions[u].ask(inputs.map((args) => ({ call, args })))));
  return inputs.map((_, i) => Object.fromEntries(ids.map((u, k) => [u, answers[k][i]])));
};
