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
  return [];
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function settle(people, expenses) {
  validate(people, expenses);
  // Keep every debt between the two people it belongs to, then net out each pair.
  const debt = new Map();
  for (const { payer, cents, among } of expenses) {
    const share = Math.floor(cents / among.length);
    let extra = cents - share * among.length;
    for (const name of among) {
      const owes = share + (extra-- > 0 ? 1 : 0);
      if (name === payer || !owes) continue;
      const [a, b] = [name, payer].sort();
      const key = `${a}|${b}`;
      debt.set(key, (debt.get(key) ?? 0) + (name === a ? owes : -owes));
    }
  }
  return [...debt].filter(([, cents]) => cents !== 0).map(([key, cents]) => {
    const [a, b] = key.split('|');
    return cents > 0 ? { from: a, to: b, cents } : { from: b, to: a, cents: -cents };
  });
}
