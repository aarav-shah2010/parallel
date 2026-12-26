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
  return new Map(people.map((name) => [name, 0]));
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
  return payments(balances(people, expenses));
}
