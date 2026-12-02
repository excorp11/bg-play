// clock.js: BG Play's clock (the tile; 2026-12-01). A worker that posts a tick every 15 s ({ms} sets the time between
// ticks). A worker's timer keeps going when the tile's window is hidden, where the page's own timers are slowed down;
// the page drives its beat, its kick, its watchdogs and its status record from these ticks (progress.js).
// (2026-12-01, evening) a second kind of message, for timers that keep time in a hidden window (app.js hiddenTimers):
// {t: id, ms, every} starts a one-shot (every: repeating) timer that posts {t: id}; {c: id} clears it. The tick is as before.
let t = 0;
const T = new Map();
self.onmessage = (ev) => {
  const m = ev.data;
  if (m && m.t != null) { clearTimeout(T.get(m.t)); clearInterval(T.get(m.t)); const ms = Math.max(0, +m.ms || 0); T.set(m.t, m.every ? setInterval(() => self.postMessage({ t: m.t }), Math.max(1, ms)) : setTimeout(() => { T.delete(m.t); self.postMessage({ t: m.t }); }, ms)); return; }
  if (m && m.c != null) { clearTimeout(T.get(m.c)); clearInterval(T.get(m.c)); T.delete(m.c); return; }
  const ms = Math.max(200, +((ev.data && ev.data.ms) || 15000));
  clearInterval(t); t = setInterval(() => self.postMessage(Date.now()), ms);
};
