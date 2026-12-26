# Fairshare

The example project for the PARALLEL demo. A trip has people and shared expenses, and Fairshare
works out who pays whom.

`settle(people, expenses)` in `src/settle.js` is the entry point. An expense is
`{ what, payer, cents, among }`, and a payment is `{ from, to, cents }`.
The starting version returns no payments.
