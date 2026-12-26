/**
 * The print. Every solution is one ink, and all inks are printed on the same sheet by
 * multiplying, like plates in color printing. Where solutions do the same thing their lines lie
 * on top of each other and read as one black line. Where they differ, the line opens into its
 * colors. Every screen moves the same lines to new places, so nothing appears from nowhere.
 */
export const INKS = ['#12a5e8', '#ff7a1f', '#9b72f7', '#e3b800', '#ff5497', '#0bb07b', '#e8452c', '#3764ea', '#8aa800', '#b04fd0'];
export const BLACK = '#17161f';
const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
/** The text color that reads best on an ink. */
export const textOn = (hex) => ((light(hex) + 0.05) / 0.058 > 1.05 / (light(hex) + 0.05) ? BLACK : '#ffffff');
export const inkAt = (i) => INKS[i % INKS.length];
export const N = 240;
const TAU = Math.PI * 2;

/** A smooth route through waypoints, as N evenly spaced points. `a` is the direction in radians. */
export function route(points, soft = 0.5) {
  const raw = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const p = points[i]; const q = points[i + 1];
    const a = p.a ?? 0; const b = q.a ?? 0; const far = Math.hypot(q.x - p.x, q.y - p.y);
    // Handles follow the distance along their own direction, so tall curves stay slim.
    const reach = (t) => Math.max(Math.abs((q.x - p.x) * Math.cos(t) + (q.y - p.y) * Math.sin(t)), far * 0.12) * soft;
    const [d, e] = [reach(a), reach(b)];
    const [x1, y1, x2, y2] = [p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, q.x - Math.cos(b) * e, q.y - Math.sin(b) * e];
    for (let k = i ? 1 : 0; k <= 40; k++) { const t = k / 40; const u = 1 - t; raw.push([u * u * u * p.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * q.x, u * u * u * p.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * q.y]); }
  }
  return even(raw);
}
export function even(raw) {
  const at = [0]; for (let i = 1; i < raw.length; i++) at.push(at[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  const out = new Float32Array(N * 2); const total = at.at(-1) || 1;
  for (let i = 0, j = 0; i < N; i++) {
    const want = (total * i) / (N - 1);
    while (j < raw.length - 2 && at[j + 1] < want) j++;
    const f = Math.min(1, Math.max(0, (want - at[j]) / ((at[j + 1] - at[j]) || 1)));
    out[2 * i] = raw[j][0] + (raw[j + 1][0] - raw[j][0]) * f; out[2 * i + 1] = raw[j][1] + (raw[j + 1][1] - raw[j][1]) * f;
  }
  return out;
}
export const wide = (f) => Float32Array.from({ length: N }, (_, i) => f(i / (N - 1)));

/**
 * A view is `{ lines(size) => Line[], over(ctx)?, live()? }`, and a Line is
 * `{ id, ink, path, width, alpha?, slip? }`. When the view or its data changes, each line starts
 * from where it is drawn now and settles into its new place like a string that was let go.
 */
export function createPrint() {
  const canvas = document.createElement('canvas'); canvas.className = 'print'; canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const held = new Map(); // id -> { shown, off, wOff, since, born }
  let size = { w: 1, h: 1, dpr: 1 }; let view = null; let frame = 0; let moved = false; let speed = 11; let leaving = [];
  const stats = { frames: 0, slow: 0, worst: 0 };

  function resize() {
    size = { w: innerWidth, h: innerHeight, dpr: Math.min(2, devicePixelRatio || 1) };
    canvas.width = Math.round(size.w * size.dpr); canvas.height = Math.round(size.h * size.dpr);
    wake();
  }
  addEventListener('resize', resize);

  /** Draw a line as a filled ribbon, so that its width can follow the data. */
  function ribbon(p, w, dx, dy) {
    ctx.beginPath();
    const side = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const a = Math.max(0, i - 1); const b = Math.min(N - 1, i + 1);
      const tx = p[2 * b] - p[2 * a]; const ty = p[2 * b + 1] - p[2 * a + 1]; const l = Math.hypot(tx, ty) || 1; const half = w[i] / 2;
      side[2 * i] = (-ty / l) * half; side[2 * i + 1] = (tx / l) * half;
    }
    ctx.moveTo(p[0] + side[0] + dx, p[1] + side[1] + dy);
    for (let i = 1; i < N; i++) ctx.lineTo(p[2 * i] + side[2 * i] + dx, p[2 * i + 1] + side[2 * i + 1] + dy);
    for (let i = N - 1; i >= 0; i--) ctx.lineTo(p[2 * i] - side[2 * i] + dx, p[2 * i + 1] - side[2 * i + 1] + dy);
    ctx.closePath(); ctx.fill();
    for (const i of [0, N - 1]) if (w[i] > 1.5) { ctx.beginPath(); ctx.arc(p[2 * i] + dx, p[2 * i + 1] + dy, w[i] / 2, 0, TAU); ctx.fill(); }
  }

  function draw(now) {
    frame = 0;
    const started = performance.now();
    if (!view) return;
    const lines = view.lines(size);
    let busy = false;
    const seen = new Set();
    ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0); ctx.clearRect(0, 0, size.w, size.h);
    const todo = [];
    for (const line of lines) {
      seen.add(line.id);
      const width = typeof line.width === 'number' ? new Float32Array(N).fill(line.width) : line.width;
      let h = held.get(line.id);
      if (!h) { h = { shown: null, off: null, since: now, born: now }; held.set(line.id, h); }
      if (moved && h.shown && !calm.matches) {
        h.off = h.shown.map((v, i) => v - line.path[i]); h.wOff = h.shownW.map((v, i) => v - width[i]); h.since = now;
      }
      const path = new Float32Array(line.path); const w = new Float32Array(width);
      if (h.off) {
        let left = 0;
        for (let i = 0; i < N; i++) {
          // The far end follows a moment later, the way a whip or a cable moves.
          const t = Math.max(0, (now - h.since) / 1000 - (i / N) * 0.09); const g = (1 + speed * t) * Math.exp(-speed * t);
          path[2 * i] += h.off[2 * i] * g; path[2 * i + 1] += h.off[2 * i + 1] * g; w[i] = Math.max(0, w[i] + h.wOff[i] * g); left = Math.max(left, g);
        }
        if (left < 0.0015) h.off = null; else busy = true;
      }
      h.shown = path; h.shownW = w; h.line = line;
      const grow = calm.matches || line.instant ? 1 : Math.min(1, (now - h.born) / 420);
      if (grow < 1) { busy = true; const end = grow * (2 - grow) * N; for (let i = 0; i < N; i++) if (i > end) w[i] = 0; }
      todo.push({ line, path, w });
    }
    if (moved) for (const [id, h] of held) if (!seen.has(id)) { held.delete(id); if (h.shown && !calm.matches) leaving.push({ ...h, at: now }); }
    moved = false;
    ctx.globalCompositeOperation = 'multiply';
    leaving = leaving.filter((l) => now - l.at < 220);
    for (const l of leaving) { busy = true; ctx.globalAlpha = (l.line.alpha ?? 1) * (1 - (now - l.at) / 220); ctx.fillStyle = l.line.ink; ribbon(l.shown, l.shownW, 0, 0); }
    for (const { line, path, w } of todo) {
      if (line.top) continue;
      ctx.globalAlpha = line.alpha ?? 1; ctx.fillStyle = line.ink;
      ribbon(path, w, line.slip?.x ?? 0, line.slip?.y ?? 0);
    }
    ctx.globalCompositeOperation = 'source-over';
    for (const { line, path, w } of todo) { if (!line.top) continue; ctx.globalAlpha = line.alpha ?? 1; ctx.fillStyle = line.ink; ribbon(path, w, 0, 0); }
    ctx.globalAlpha = 1;
    view.over?.(ctx, now, (id) => held.get(id)?.shown);
    const took = performance.now() - started; stats.frames++; if (took > 12) stats.slow++; stats.worst = Math.max(stats.worst, took); stats.last = took;
    if (busy || (view.live?.() && !calm.matches)) wake();
  }
  function wake() { if (!frame) frame = requestAnimationFrame(draw); }

  resize();
  return {
    canvas, wake, stats, calm,
    get size() { return size; },
    /** Change what is shown. Lines that exist in both views travel; `pace` sets how quickly. */
    show(next, pace = 11) { view = next; moved = true; speed = pace; wake(); },
    /** The current view has new data: let the lines settle into it. */
    settle(pace = 11) { moved = true; speed = pace; wake(); },
    /** Start the next movement from these places instead of from what is on screen. */
    from(paths) { for (const [id, { path, width }] of Object.entries(paths)) held.set(id, { shown: path, shownW: new Float32Array(N).fill(width), off: null, since: 0, born: -1e9 }); },
  };
}

/** Registration: each plate is off by a little, in its own direction. */
export const slip = (i, n, amount) => { const a = (i / Math.max(1, n)) * TAU + 0.6; return { x: Math.cos(a) * amount, y: Math.sin(a) * amount }; };
