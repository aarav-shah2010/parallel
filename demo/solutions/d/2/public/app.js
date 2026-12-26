const euro = (cents) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);
const trip = await (await fetch('/api/trip')).json();
const settle = async () => (await fetch('/api/settle', { method: 'POST', body: JSON.stringify(trip) })).json();

const line = (left, right) => esc(left) + '.'.repeat(Math.max(2, 34 - left.length - right.length)) + right;
const { payments } = await settle();
$('h1').textContent = trip.name;
$('#in').innerHTML = trip.expenses.map((e) => line(e.what, euro(e.cents))).join('\n');
$('#out').innerHTML = payments.map((p) => line(`${p.from} > ${p.to}`, euro(p.cents))).join('\n');
