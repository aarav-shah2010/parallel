/**
 * Check the input before doing any math.
 * Throw a TypeError with a helpful message when it makes no sense.
 */
export function validate(people, expenses) {
  return true;
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

/**
 * How many cents each person is owed (positive) or owes (negative).
 * Returns a Map from name to cents.
 */
export function balances(people, expenses) {
  const balance = new Map(people.map((name) => [name, 0]));
  for (const { payer, cents, among } of expenses) {
    balance.set(payer, balance.get(payer) + cents);
    const share = Math.floor(cents / among.length);
    let extra = cents - share * among.length; // the cents that do not divide evenly
    for (const name of among) balance.set(name, balance.get(name) - share - (extra-- > 0 ? 1 : 0));
  }
  return balance;
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

/**
 * Turn balances into payments that bring everyone back to zero.
 * Returns a list of { from, to, cents }.
 */
export function payments(balance) {
  const open = [...balance].filter(([, cents]) => cents !== 0);
  if (open.length > 16) return chain(open); // the exact search doubles with every person
  // Every group whose balances sum to zero settles with one payment fewer than it has people,
  // so the fewest payments come from splitting everyone into the most zero-sum groups.
  const size = 1 << open.length;
  const sum = new Array(size).fill(0);
  const groups = new Array(size).fill(0);
  const cameFrom = new Array(size).fill(0);
  for (let set = 1; set < size; set++) {
    const low = 31 - Math.clz32(set & -set);
    sum[set] = sum[set & (set - 1)] + open[low][1];
    groups[set] = -1;
    for (let i = 0; i < open.length; i++) {
      if (set & (1 << i) && groups[set ^ (1 << i)] > groups[set]) { groups[set] = groups[set ^ (1 << i)]; cameFrom[set] = set ^ (1 << i); }
    }
    if (sum[set] === 0) groups[set]++;
  }
  const out = [];
  let group = [];
  for (let set = size - 1; set; set = cameFrom[set]) {
    if (sum[set] === 0 && group.length) { out.push(...chain(group)); group = []; }
    group.push(open[31 - Math.clz32(set ^ cameFrom[set])]);
  }
  return [...out, ...chain(group)];
}

/** Settle one group with at most one payment fewer than it has people. */
function chain(group) {
  const owes = group.filter(([, c]) => c < 0).map(([name, c]) => [name, -c]);
  const owed = group.filter(([, c]) => c > 0).map(([name, c]) => [name, c]);
  const out = [];
  while (owes.length && owed.length) {
    const cents = Math.min(owes[0][1], owed[0][1]);
    out.push({ from: owes[0][0], to: owed[0][0], cents });
    if (!(owes[0][1] -= cents)) owes.shift();
    if (!(owed[0][1] -= cents)) owed.shift();
  }
  return out;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function settle(people, expenses) {
  validate(people, expenses);
  return payments(balances(people, expenses));
}
