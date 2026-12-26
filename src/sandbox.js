import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
const which = (bin) => (process.env.PATH ?? '').split(':').map((d) => path.join(d, bin)).find((p) => fs.existsSync(p));

/** Places credentials usually live. Sandboxed processes cannot read their contents. */
export const PRIVATE_PATHS = [
  '.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', '.netrc', '.npmrc', '.pypirc', '.git-credentials',
  '.config/gh', '.config/gcloud', '.codex', '.claude', '.claude.json', '.password-store',
  'Library/Keychains', 'Library/Cookies', 'Library/Messages', 'Library/Mail',
  'Library/Application Support/Google', 'Library/Application Support/Firefox', 'Library/Application Support/Claude/claude-code-sessions',
];

let cached;
/** What isolation this machine can actually enforce. Never report more than we can do. */
export function detectSandbox() {
  if (cached) return cached;
  try {
    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) {
      execFileSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true'], { stdio: 'ignore' });
      return (cached = { kind: 'seatbelt', enforced: true, label: 'macOS Seatbelt', files: true, network: true });
    }
    if (process.platform === 'linux') {
      const bwrap = which('bwrap');
      if (bwrap) {
        execFileSync(bwrap, ['--ro-bind', '/', '/', '--dev', '/dev', 'true'], { stdio: 'ignore' });
        return (cached = { kind: 'bwrap', bin: bwrap, enforced: true, label: 'bubblewrap', files: true, network: false });
      }
    }
  } catch { /* fall through: the tool exists but this machine refuses to run it */ }
  return (cached = { kind: 'none', enforced: false, label: 'No OS sandbox', files: false, network: false });
}

/**
 * Wrap a command so it can write only to `writable`, cannot read other universes (`hidden`) or
 * credential folders, and can reach only localhost unless `network` is "full".
 */
export function wrapCommand(argv, { sandbox = detectSandbox(), writable = [], hidden = [], network = 'localhost' }) {
  const rw = writable.map(real);
  const home = os.homedir();
  const secrets = PRIVATE_PATHS.map((p) => path.join(home, p));
  if (sandbox.kind === 'seatbelt') {
    const q = (p) => JSON.stringify(p);
    const rules = [
      '(version 1)', '(allow default)',
      '(deny file-write*)',
      `(allow file-write* ${rw.map((p) => `(subpath ${q(p)})`).join(' ')} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
      `(deny file-read-data ${[...secrets, ...hidden.map(real)].map((p) => `(subpath ${q(p)})`).join(' ')})`,
      `(allow file-read-data file-read-metadata ${rw.map((p) => `(subpath ${q(p)})`).join(' ')})`,
      '(deny process-exec (literal "/usr/bin/osascript") (literal "/usr/bin/open") (literal "/usr/bin/security"))',
      '(deny signal)', '(allow signal (target same-sandbox))',
    ];
    if (network !== 'full') {
      rules.push('(deny network-outbound)', '(allow network-outbound (literal "/private/var/run/mDNSResponder"))');
      if (network === 'localhost') rules.push('(allow network-outbound (remote ip "localhost:*"))');
      else rules.push('(deny network-bind)');
    }
    return ['/usr/bin/sandbox-exec', '-p', rules.join('\n'), ...argv];
  }
  if (sandbox.kind === 'bwrap') {
    const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--die-with-parent', '--unshare-pid'];
    for (const p of [...hidden.map(real), ...secrets]) {
      const s = fs.statSync(p, { throwIfNoEntry: false });
      if (s?.isDirectory()) args.push('--tmpfs', p);
      else if (s) args.push('--ro-bind', '/dev/null', p);
    }
    for (const p of rw) args.push('--bind', p, p);
    if (network === 'none') args.push('--unshare-net');
    return [sandbox.bin, ...args, ...argv];
  }
  return argv;
}
