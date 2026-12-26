const trip = await (await fetch('/api/trip')).json();
const { payments } = await (await fetch('/api/settle', { method: 'POST', body: JSON.stringify(trip) })).json();
document.querySelector('#app').innerHTML = `<h1>${trip.name}</h1><p>${payments.length ? '' : 'No payments yet.'}</p>
  <ul>${payments.map((p) => `<li>${p.from} pays ${p.to} ${(p.cents / 100).toFixed(2)}</li>`).join('')}</ul>`;
