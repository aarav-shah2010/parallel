const euro = (cents) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);
const trip = await (await fetch('/api/trip')).json();
const settle = async () => (await fetch('/api/settle', { method: 'POST', body: JSON.stringify(trip) })).json();

const hue = (name) => ['#ff6b57', '#ffb400', '#12b886', '#3b82f6', '#a855f7', '#ec4899'][trip.people.indexOf(name) % 6];
const place = (name) => {
  const angle = (trip.people.indexOf(name) / trip.people.length) * 2 * Math.PI - Math.PI / 2;
  return [320 + 200 * Math.cos(angle), 260 + 200 * Math.sin(angle)];
};

async function draw() {
  const { payments } = await settle();
  const most = Math.max(...payments.map((p) => p.cents), 1);
  $('h1').textContent = trip.name;
  $('#count').textContent = `${payments.length} payments and everyone is even`;
  $('#map').innerHTML = payments.map((p, i) => {
    const [x1, y1] = place(p.from);
    const [x2, y2] = place(p.to);
    const [mx, my] = [(x1 + x2) / 2 * 0.72 + 320 * 0.28, (y1 + y2) / 2 * 0.72 + 260 * 0.28];
    const width = 3 + 15 * (p.cents / most);
    return `<path id="p${i}" d="M${x1} ${y1} Q${mx} ${my} ${x2} ${y2}" fill="none" stroke="${hue(p.from)}" stroke-width="${width}" stroke-linecap="round" opacity=".55"/>
      <circle r="${width / 2 + 2}" fill="#fff" stroke="${hue(p.from)}" stroke-width="2"><animateMotion dur="2.6s" begin="${i * 0.23}s" repeatCount="indefinite"><mpath href="#p${i}"/></animateMotion></circle>`;
  }).join('') + trip.people.map((name) => {
    const [x, y] = place(name);
    return `<circle cx="${x}" cy="${y}" r="38" fill="${hue(name)}"/><text x="${x}" y="${y + 6}">${esc(name)}</text>`;
  }).join('');
  $('#out').innerHTML = payments.map((p) => `<li style="--c:${hue(p.from)}"><b>${esc(p.from)}</b> pays ${esc(p.to)} <span>${euro(p.cents)}</span></li>`).join('');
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
