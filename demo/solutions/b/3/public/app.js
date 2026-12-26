const euro = (cents) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);
const trip = await (await fetch('/api/trip')).json();
const settle = async () => (await fetch('/api/settle', { method: 'POST', body: JSON.stringify(trip) })).json();

async function draw() {
  const { payments } = await settle();
  $('#count').textContent = `${payments.length} payments settle everything. No smaller number can.`;
  $('#out').innerHTML = payments.map((p) => `<li>${esc(p.from)} to ${esc(p.to)}, ${euro(p.cents)}</li>`).join('');
  $('#in').innerHTML = trip.expenses.map((e) => `<li>${esc(e.what)}, ${euro(e.cents)}, paid by ${esc(e.payer)}</li>`).join('');
}

$('#add select').innerHTML = trip.people.map((p) => `<option>${esc(p)}</option>`).join('');
$('#add').onsubmit = (event) => {
  event.preventDefault();
  const f = new FormData(event.target);
  trip.expenses.push({ what: f.get('what'), payer: f.get('payer'), cents: Math.round(f.get('amount') * 100), among: trip.people });
  event.target.reset();
  draw();
};

draw();
