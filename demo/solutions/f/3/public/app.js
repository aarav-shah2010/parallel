const euro = (cents) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);
const trip = await (await fetch('/api/trip')).json();
const settle = async () => (await fetch('/api/settle', { method: 'POST', body: JSON.stringify(trip) })).json();

async function draw() {
  const { payments, error } = await settle();
  $('#error').textContent = error ?? '';
  if (error) { trip.expenses.pop(); return; }
  $('h1').textContent = trip.name;
  $('#in').innerHTML = trip.expenses.map((e) => `<li>${esc(e.what)} <small>${esc(e.payer)} paid</small><b>${euro(e.cents)}</b></li>`).join('');
  $('#out').innerHTML = payments.map((p) => `<li>${esc(p.from)} pays ${esc(p.to)}<b>${euro(p.cents)}</b></li>`).join('');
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
