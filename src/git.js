import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './util.js';

const SAFE = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false',
  '-c', 'user.name=PARALLEL', '-c', 'user.email=parallel@localhost', '-c', 'gc.auto=0', '-c', 'core.quotePath=false',
  '-c', 'advice.detachedHead=false',
];

/** Run git without a shell, without the user's hooks, and without ever prompting. */
export function git(cwd, args, { input, allowFail = false, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
    const child = execFile('git', [...SAFE, ...args], { cwd, env, maxBuffer: 256 * 1024 * 1024, encoding: raw ? 'buffer' : 'utf8' }, (err, stdout, stderr) => {
      if (err && !allowFail) {
        const e = new Error(`git ${args[0]} failed: ${String(stderr).trim() || err.message}`);
        e.code = err.code;
        reject(e);
      } else resolve(allowFail ? { code: err ? err.code : 0, stdout, stderr: String(stderr) } : stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

export async function inspectRepo(dir) {
  if (!path.isAbsolute(dir)) throw new UserError('Enter the full path to the project folder.');
  if (!fs.existsSync(dir)) throw new UserError(`There is no folder at ${dir}.`);
  const top = await git(dir, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (top.code !== 0) throw new UserError('That folder is not a Git repository.', { hint: 'Run "git init" and make a first commit, then open it again.' });
  const root = top.stdout.trim();
  const head = await git(root, ['rev-parse', 'HEAD'], { allowFail: true });
  if (head.code !== 0) throw new UserError('That repository has no commits yet.', { hint: 'Make a first commit so every universe has a common starting point.' });
  const branch = (await git(root, ['branch', '--show-current'])).trim() || '(detached)';
  const changed = (await git(root, ['ls-files', '-z', '--modified', '--deleted', '--others', '--exclude-standard'])).split('\0').filter(Boolean);
  const staged = (await git(root, ['diff', '--cached', '--name-only', '-z'])).split('\0').filter(Boolean);
  return { root, head: head.stdout.trim(), branch, dirty: [...new Set([...changed, ...staged])] };
}

/** A cheap summary of everything that could change in the user's repository: refs, and every dirty file's size and time. */
export async function repoState(root) {
  const refs = await git(root, ['for-each-ref', '--format=%(refname) %(objectname)'], { allowFail: true });
  const { head, dirty } = await inspectRepo(root);
  const state = new Map([['HEAD', head], ...refs.stdout.trim().split('\n').filter(Boolean).map((l) => l.split(' '))]);
  for (const f of dirty) { const s = fs.lstatSync(path.join(root, f), { throwIfNoEntry: false }); state.set(f, s ? `${s.size}:${s.mtimeMs}` : 'deleted'); }
  return state;
}
export const stateChanges = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));

/**
 * The hub is a private bare clone. Every universe is a worktree of the hub, so the user's
 * repository, including its .git directory, is only ever read until a result is approved.
 */
export async function createHub(repo, hubDir, seedTree, { includeDirty }) {
  fs.mkdirSync(path.dirname(hubDir), { recursive: true });
  await git(path.dirname(hubDir), ['clone', '--quiet', '--bare', '--no-hardlinks', '--no-tags', repo.root, hubDir]);
  await git(hubDir, ['remote', 'remove', 'origin'], { allowFail: true });
  let base = repo.head;
  if (includeDirty && repo.dirty.length) {
    await git(hubDir, ['worktree', 'add', '--quiet', '--detach', seedTree, base]);
    for (const rel of repo.dirty) {
      const from = path.join(repo.root, rel);
      const to = path.join(seedTree, rel);
      const stat = fs.lstatSync(from, { throwIfNoEntry: false });
      if (!stat) fs.rmSync(to, { force: true });
      else if (!stat.isDirectory()) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.rmSync(to, { force: true });
        fs.cpSync(from, to, { verbatimSymlinks: true });
      }
    }
    base = await commitAll(seedTree, 'Snapshot of uncommitted work') ?? base;
    await git(hubDir, ['worktree', 'remove', '--force', seedTree]);
  }
  await git(hubDir, ['update-ref', 'refs/parallel/base', base]);
  return base;
}

/** Commit everything in a worktree. Returns the new sha, or null when nothing changed. */
export async function commitAll(tree, message) {
  await git(tree, ['add', '--all']);
  const { code } = await git(tree, ['diff', '--cached', '--quiet'], { allowFail: true });
  if (code === 0) return null;
  await git(tree, ['commit', '--quiet', '--no-verify', '-F', '-'], { input: message });
  return (await git(tree, ['rev-parse', 'HEAD'])).trim();
}

/** Per-file line counts for the working tree (untracked files included) against `base`. */
export async function workingStats(tree, base) {
  await git(tree, ['add', '--all', '--intent-to-add'], { allowFail: true });
  return parseNumstat(await git(tree, ['diff', '--numstat', '--no-renames', '-z', base]));
}
export async function commitStats(repoDir, from, to) {
  return parseNumstat(await git(repoDir, ['diff', '--numstat', '--no-renames', '-z', from, to]));
}
function parseNumstat(out) {
  return out.split('\0').filter(Boolean).map((line) => {
    const [add, del, ...rest] = line.split('\t');
    return { path: rest.join('\t'), add: add === '-' ? 0 : +add, del: del === '-' ? 0 : +del, binary: add === '-' };
  });
}

/** File content at a commit, or null when the file does not exist there. */
export async function showFile(repoDir, sha, file) {
  const r = await git(repoDir, ['show', `${sha}:${file}`], { allowFail: true, raw: true });
  return r.code === 0 ? r.stdout : null;
}
