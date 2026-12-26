import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_GOAL, DEMO_STRATEGIES } from '../demo/playbooks.js';
import { commitAll, git } from './git.js';
import { STANCES } from './intelligence/strategies.js';

const source = fileURLToPath(new URL('../demo/fairshare', import.meta.url));

/** Copy the example project into a fresh repository of its own. */
export async function createDemoProject(dataDir) {
  const parent = path.join(dataDir, 'demo');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'fairshare-'));
  fs.cpSync(source, dir, { recursive: true });
  await git(dir, ['init', '--quiet', '--initial-branch=main']);
  await commitAll(dir, 'Fairshare, before anyone has solved it');
  return dir;
}

export async function demoMission(dataDir, overrides = {}) {
  return {
    project: await createDemoProject(dataDir), goal: DEMO_GOAL, name: 'Settle the trip', demo: true, worker: 'simulated',
    strategies: DEMO_STRATEGIES.map((s) => ({ ...s, brief: STANCES.find((x) => x.id === s.stance).brief })),
    concurrency: 4, maxTurns: 5, budget: { turns: 24, tokens: 400000 }, earlyStop: 'suggest', ...overrides,
  };
}
