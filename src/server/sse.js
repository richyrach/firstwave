// Server-sent events: one long-lived HTTP response per listener.
//
// SSE needs no WebSocket library, works through most proxies, reconnects
// by itself, and is supported by every browser. Perfect for alerts, which
// only ever flow from the server to the phone.

export class SseHub {
  constructor({ keepaliveMs = 15000 } = {}) {
    this.clients = new Set();
    this.timer = setInterval(() => this.comment('keepalive'), keepaliveMs);
    this.timer.unref?.();
  }

  add(req, res, onOpen) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    this.clients.add(res);
    req.on('close', () => this.clients.delete(res));
    if (onOpen) onOpen((event, data) => res.write(format(event, data)));
  }

  send(event, data) {
    const s = format(event, data);
    for (const c of this.clients) c.write(s);
  }

  comment(text) {
    for (const c of this.clients) c.write(`: ${text}\n\n`);
  }

  get size() {
    return this.clients.size;
  }

  close() {
    clearInterval(this.timer);
    for (const c of this.clients) c.end();
    this.clients.clear();
  }
}

function format(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
