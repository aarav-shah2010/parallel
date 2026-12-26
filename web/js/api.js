const KEY = 'parallel-token';
const [token, mission] = location.hash.slice(1).split('/');
if (token) { sessionStorage.setItem(KEY, token); history.replaceState(null, '', location.pathname); }
export const openAtStart = mission ?? sessionStorage.getItem('parallel-mission');
addEventListener('hashchange', () => location.reload());

const headers = () => ({ authorization: `Bearer ${sessionStorage.getItem(KEY) ?? ''}` });

export async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  let res;
  try { res = await fetch(`/api${path}`, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body) }); } catch { throw new Error('PARALLEL is not answering. Check the terminal it runs in.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error([data.error, data.hint].filter(Boolean).join(' ')), { ...data, status: res.status });
  return data;
}

/** Live updates as newline-delimited JSON. fetch is used so the token stays out of the address. */
export async function stream(onMessage, onState) {
  for (let wait = 500; ; wait = Math.min(wait * 1.7, 8000)) {
    try {
      const res = await fetch('/api/stream', { headers: headers() });
      if (res.status === 401) return onState('denied');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const l of lines) { const m = JSON.parse(l); if (m.kind === 'hello') { wait = 500; onState('open'); } else if (m.kind !== 'beat') onMessage(m); }
      }
    } catch { /* fall through and reconnect */ }
    onState('lost');
    await new Promise((r) => setTimeout(r, wait));
  }
}
