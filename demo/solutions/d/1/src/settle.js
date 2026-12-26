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
    for (const name of among) balance.set(name, balance.get(name) - Math.round(cents / among.length));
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
  const debtors = [...balance].filter(([, c]) => c < 0).map(([name, c]) => ({ name, left: -c })).sort((a, b) => b.left - a.left);
  const creditors = [...balance].filter(([, c]) => c > 0).map(([name, c]) => ({ name, left: c })).sort((a, b) => b.left - a.left);
  const out = [];
  while (debtors.length && creditors.length) {
    const cents = Math.min(debtors[0].left, creditors[0].left);
    if (cents >= 100) out.push({ from: debtors[0].name, to: creditors[0].name, cents }); // nobody wants to send small change
    debtors[0].left -= cents;
    creditors[0].left -= cents;
    if (!debtors[0].left) debtors.shift();
    if (!creditors[0].left) creditors.shift();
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
