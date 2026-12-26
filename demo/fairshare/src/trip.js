const everyone = ['Ana', 'Ben', 'Chloe', 'Dev', 'Emi', 'Finn'];

/** The sample trip shown when the page opens. */
export const trip = {
  name: 'Lisbon, five nights',
  people: everyone,
  expenses: [
    { what: 'Apartment', payer: 'Ana', cents: 72000, among: everyone },
    { what: 'Rental car', payer: 'Finn', cents: 72000, among: everyone },
    { what: 'Dinner in Alfama', payer: 'Chloe', cents: 18600, among: ['Ana', 'Ben', 'Chloe'] },
    { what: 'Surf lesson', payer: 'Dev', cents: 25000, among: ['Dev', 'Emi', 'Finn'] },
    { what: 'Train to Sintra', payer: 'Chloe', cents: 3460, among: ['Ana', 'Ben', 'Chloe'] },
    { what: 'Groceries', payer: 'Emi', cents: 5605, among: ['Emi', 'Finn'] },
  ],
};
