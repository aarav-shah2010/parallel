import net from 'node:net';

const canBind = (port, host) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', (e) => resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'));
  s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(true)));
});

/** Leases ports to universes and never hands out one that something else is using. */
export class PortPool {
  constructor(from = 43100, to = 43999) {
    this.from = from; this.to = to;
    this.next = from + ((process.pid * 7) % (to - from + 1)); // two servers rarely start on the same port
    this.leases = new Map();
  }
  async lease(owner) {
    const span = this.to - this.from + 1;
    for (let i = 0; i < span; i++) {
      const port = this.next;
      this.next = this.next >= this.to ? this.from : this.next + 1;
      if (this.leases.has(port)) continue;
      this.leases.set(port, owner); // reserve before awaiting so concurrent callers cannot collide
      if (await canBind(port, '127.0.0.1') && await canBind(port, '::')) return port;
      this.leases.delete(port);
    }
    throw new Error(`No free port between ${this.from} and ${this.to}.`);
  }
  release(port) { this.leases.delete(port); }
}
