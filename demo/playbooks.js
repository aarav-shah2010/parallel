/**
 * Scripts for the simulated workers. The words are scripted, but everything they do is real: files
 * are written to a real worktree, and real builds, tests and servers run on the result.
 * Each playbook is a list of turns. `files` copies demo/solutions/<dir> into the project.
 */
const say = (text, ms = 700) => ({ say: text, ms });
const files = (dir, ms = 3200) => ({ files: dir, ms });
const run = (cmd) => ({ run: cmd });
const cost = (tokens) => ({ tokens });
const fact = (text) => ({ discovery: text });
const DONE = { done: true };

export const PLAYBOOKS = {
  greedy: {
    turns: [
      [say('Reading src/settle.js and the contract tests. Three small functions are stubs.'), run('ls src test'), cost(5200), say('Smallest change: fill in balances() and payments(). Match the largest debt with the largest credit until nothing is left.'), files('a/1', 3800), cost(6400)],
      [say('My own test fails. Rounding each share on its own loses a cent on 10.00 split three ways.'), fact('Splitting a bill evenly can lose cents: 10.00 three ways is 3.33 each, which leaves 0.01 unassigned.'), files('a/2', 2600), cost(5100), say('The leftover cents now go to the first people in the list, one each.')],
      [say('Logic is settled. The page gets a plain ledger: expenses, a total, and who pays whom.'), files('a/3', 3600), cost(7800), DONE],
    ],
  },
  exact: {
    turns: [
      [say('Fewest payments is a partition problem. If everyone splits into k groups that each sum to zero, n - k payments are enough.'), run('ls src'), cost(8900), say('With at most 16 open balances, a search over subsets is exact and fast.'), files('b/1', 5200), cost(9400)],
      [say('The build failed on a missing bracket. Fixing that and running it again.'), files('b/2', 1500), cost(4200), fact('Matching the largest debt with the largest credit does not always give the fewest payments.')],
      [say('A page that states the result plainly.'), files('b/3', 1800), cost(3900), DONE],
    ],
  },
  flow: {
    turns: [
      [say('Starting from what people see: a map of money moving between friends.'), cost(6100), files('c/1', 5400), cost(9800), say('For the logic I keep every debt between the two people it belongs to. It is easy to explain on a map.')],
      [say('Adding tests for the map: nobody pays themself, and no empty payments.'), files('c/2', 1400), cost(3300)],
      [say('Polishing motion and type. Dots disappear when the system asks for reduced motion.'), files('c/3', 1800), cost(4700), DONE],
    ],
  },
  receipt: {
    turns: [
      [say('Going for something that works end to end right away.'), files('d/1', 2400), cost(3100), say('Nobody wants to send 40 cents, so I skip tiny payments.')],
      [say('A receipt is the most familiar way to show this. All checks are green, so I am done.'), files('d/2', 3000), cost(4400), DONE],
    ],
  },
  tidy: {
    turns: [
      [say('Looking for existing patterns to build on. The stubs suggest filling in balances() and payments().'), run('ls src test'), cost(5600), files('e/1', 3800), cost(6900)],
      [say('Shares lose a cent when they do not divide evenly. Handing the remainder out in order.'), files('e/2', 2400), cost(5200)],
      [say('A clean ledger page.'), files('e/3', 3000), cost(7100), DONE],
    ],
  },
  strict: {
    turns: [
      [say('What happens when the input is wrong? Someone who is not on the trip, a negative amount, nobody taking part.'), cost(5900), files('f/1', 3400), cost(6200), say('Validation first. payments() is next.')],
      [say('Filling in payments().'), files('f/2', 2400), { crashOnce: true }, cost(5300), fact('The page can send names and amounts that do not make sense, because the server passes input straight through.')],
      [say('The form should explain what is wrong instead of failing quietly.'), files('f/3', 3000), cost(6600), DONE],
    ],
  },
};

/** What simulated workers do when you redirect them. Anything else is acknowledged and declined. */
export const REACTIONS = [
  { match: /few|minim|optimal|exact|less payments/i, steps: [say('Switching payments() to the exact search.'), { remove: 'test/small.test.js', why: 'Removing my test that small payments are skipped: the new direction settles everyone.' }, files('b/2', 2200), cost(5200), DONE] },
  { match: /valid|reject|error|wrong input|strict/i, steps: [say('Adding input validation.'), files('f/2', 2200), cost(4800), DONE] },
  { match: /map|flow|graph|visual/i, steps: [say('Drawing the payments as a map.'), { files: 'c/3', only: 'public/', ms: 2600 }, cost(6200), DONE] },
  { match: /receipt/i, steps: [say('Turning the page into a receipt.'), { files: 'd/2', only: 'public/', ms: 2200 }, cost(3900), DONE] },
  { match: /ledger|table/i, steps: [say('Turning the page into a ledger.'), files('a/3', 2200), cost(4100), DONE] },
];

export const DEMO_GOAL = 'Work out who pays whom after a trip, with as few payments as possible and no lost cents. Make the result easy to read.';
export const DEMO_STRATEGIES = [
  { stance: 'smallest-change', name: 'Smallest change', playbook: 'greedy' },
  { stance: 'exact-algorithm', name: 'Exact algorithm', playbook: 'exact' },
  { stance: 'interface-first', name: 'Interface first', playbook: 'flow' },
  { stance: 'fast-prototype', name: 'Fast prototype', playbook: 'receipt' },
  { stance: 'lean-on-existing', name: 'Build on what exists', playbook: 'tidy' },
  { stance: 'defensive', name: 'Defensive', playbook: 'strict' },
];
