const euro = (cents) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);
const trip = await (await fetch('/api/trip')).json();
const settle = async () => (await fetch('/api/settle', { method: 'POST', body: JSON.stringify(trip) })).json();

async function draw() {
  const { payments } = await settle();
  $('h1').textContent = trip.name;
  $('#in').innerHTML = trip.expenses.map((e) => `<tr><td>${esc(e.what)}<td>${esc(e.payer)}<td>${e.among.length === trip.people.length ? 'everyone' : esc(e.among.join(', '))}<td class="n">${euro(e.cents)}`).join('')
    + `<tr class="sum"><td>Total<td><td><td class="n">${euro(trip.expenses.reduce((s, e) => s + e.cents, 0))}`;
  $('#out').innerHTML = payments.map((p) => `<tr><td>${esc(p.from)}<td>pays ${esc(p.to)}<td class="n">${euro(p.cents)}`).join('');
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
