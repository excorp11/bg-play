// BG Play's review page: this script (parts/analyzer/ and parts/review-page/) runs in a frame inside BG Play. BG Play hands over the game's positions, the engine's weights, the
// opening book and, in the tile, Claude through window.parent.BGP_RV.
const RVX = (() => { try { return window.parent !== window ? window.parent.BGP_RV || null : null; } catch (e) { return null; } })();
// (positions, 24 December 2026) "Analyze a position" in BG Play is this same page with RVX.pos: the analyzer's own screens
// (setup, photo, check, results), the positions kept in BG Play's database and listed (POS, posBoot below). REVIEW is
// false there, so the review-only patches are off.
const REVIEW = !(RVX && RVX.pos);
const POS = REVIEW ? null : { h: RVX.pos, list: null, state: 'load', msg: '', doc: null, id: '', from: 'hand', game: null, hold: null, fin: null, got: null, ask: '', last: '', unkept: false, made: null, tick: 0, came: new Set(), look: '', want: '' };
const START = [0, -2, 0, 0, 0, 0, 5, 0, 3, 0, 0, 0, -5, 5, 0, 0, 0, -3, 0, -5, 0, 0, 0, 0, 2, 0];
const S = {
  mode: 'setup', board: START.slice(), placing: 1, dice: null, decision: 'checker', roPreset: 'standard',
  cube: { value: 1, owner: 0 }, game: { type: 'money', jacoby: true, beaver: true, len: 7, me: 0, opp: 0, crawford: false },
  workers: Math.max(2, Math.min(6, navigator.hardwareConcurrency || 6)), res: null, sel: 0, preview: null,
  flipView: false,   // display only (U4): the board drawn turned top to bottom, the side on roll at the top; read by no prompt
};
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------- position helpers
function counts(b) {
  let me = b[25], opp = b[0];
  for (let p = 1; p <= 24; p++) { if (b[p] > 0) me += b[p]; else opp -= b[p]; }
  return { me, opp };
}
function pips(b) {
  let me = 25 * b[25], op = 25 * b[0];
  for (let p = 1; p <= 24; p++) { if (b[p] > 0) me += p * b[p]; else if (b[p] < 0) op += (25 - p) * -b[p]; }
  return [me, op];
}
function flip(b) { const r = new Array(26).fill(0); r[0] = b[25]; r[25] = b[0]; for (let p = 1; p <= 24; p++) r[p] = -b[25 - p]; return r; }
function problems() {
  const c = counts(S.board), out = [];
  if (c.me > 15) out.push(`${meName()} has ${c.me} checkers (15 max)`);           // by colour (the user, 2026-12-10): the position may not be the user's game
  if (c.opp > 15) out.push(`${oppName()} has ${c.opp} checkers (15 max)`);
  if (c.me === 0) out.push(`Place ${meName()}'s checkers`);
  else if (c.opp === 0) out.push(`Place ${oppName()}'s checkers`);
  if (!out.length && S.decision === 'checker' && !S.dice) out.push('Set the dice');
  return out;
}
const enc = (n, up) => n ? String.fromCharCode((up ? 64 : 96) + n) : '-';
function toXgid(st) {
  st = st || S; const b = st.board; let s = enc(b[0], false);
  for (let p = 1; p <= 24; p++) s += b[p] > 0 ? enc(b[p], true) : enc(-b[p], false);
  s += enc(b[25], true);
  const owner = st.cube.owner === 0 ? 0 : st.cube.owner === 1 ? 1 : -1;
  const dice = st === S ? (S.decision === 'checker' ? S.dice : null) : st.dice;
  const d = dice ? `${Math.max(...dice)}${Math.min(...dice)}` : '00';
  const g = st.game, match = g.type === 'match';
  const flag = match ? (g.crawford ? 1 : 0) : (g.jacoby ? 1 : 0) | (g.beaver ? 2 : 0);
  return `XGID=${s}:${Math.log2(st.cube.value)}:${owner}:1:${d}:${match ? g.me : 0}:${match ? g.opp : 0}:${flag}:${match ? g.len : 0}:10`;
}
function parseXgid(text) {
  const m = /XGID=(\S+)/.exec(text); const s = m ? m[1] : text.trim(); const f = s.split(':');
  if (f.length < 9 || f[0].length < 26) throw new Error('Not an XGID');
  const pos = f[0].slice(-26); let b = new Array(26).fill(0);
  for (let i = 0; i < 26; i++) { const ch = pos[i]; if (ch === '-') continue;
    const up = ch >= 'A' && ch <= 'Z', n = up ? ch.charCodeAt(0) - 64 : -(ch.charCodeAt(0) - 96);
    if (i === 0 || i === 25) b[i] = Math.abs(n); else b[i] = n; }
  const turn = +f[3], cpos = +f[2]; if (turn === -1) b = flip(b);
  const out = { board: b, cube: { value: 2 ** +f[1], owner: cpos === 0 ? 0 : cpos === turn ? 1 : 2 }, dice: /^[1-6][1-6]$/.test(f[4]) ? [Math.max(+f[4][0], +f[4][1]), Math.min(+f[4][0], +f[4][1])] : null };
  const len = +f[8];
  if (len) { const [a, o] = turn === 1 ? [+f[5], +f[6]] : [+f[6], +f[5]]; out.game = { ...S.game, type: 'match', len, me: a, opp: o, crawford: !!(+f[7] & 1) }; }
  else out.game = { ...S.game, type: 'money', jacoby: !!(+f[7] & 1), beaver: !!(+f[7] & 2) };
  return out;
}
function fromXgid(text) {
  const x = parseXgid(text);
  S.board = x.board; S.cube = x.cube; S.dice = x.dice; S.decision = S.dice ? 'checker' : 'cube'; S.game = x.game; ownColours();
}

// ------------------------------------------------------------- board geometry & drawing
// ---- shared/board.js: the board's drawing, one for every tile that carries it. Change it in shared/board.js only, then: python3 tools/build.py --write
// Pure: sizes and SVG text from the arguments, nothing of a page is read; every colour is a name of shared/style.css. A tile keeps the sizes (G = BOARD.geo(...)) for its own
// taps, and hands over what to draw. Boards: +n the checkers of the side at the bottom ("mine"), -n the other side's, [25] and [0] their
// checkers on the bar. mirror: the home board on the left. flip: "mine" at the top (the review page on Open Sage's turns); the
// light and dark points stay where they are.
const BOARD = (() => {
  // Portrait (the user's request, 2026-11-27): the trays leave the side of the board and run along its bottom (mine) and its top,
  // so the points get the side tray's width and the tray is a bigger target. Landscape keeps the side tray.
  // lhMin: the least height of the number strips.
  function geo(W, H, { port, mirror, flip, lhMin = 14 }) {
    const m = 3, th = port ? Math.max(24, Math.min(34, H * 0.075)) : 0, lh = Math.max(lhMin, Math.min(20, (H - 2 * th) * 0.055));
    const pw = (W - 2 * m) / (12 + 0.85 + (port ? 0 : 0.95)), bw = pw * 0.85, tw = port ? 0 : pw * 0.95;
    const zt = (H - 2 * lh - 2 * m - 2 * th) / 10.6, r = Math.max(6, Math.min(pw * 0.47, zt * 0.5));      // zt: a fifth of a point's length
    const zh = Math.min(zt, 2 * r + 0.6), ph = zt * 5;                                                    // checkers stack touching; the tap zones follow them
    const x0 = mirror && !port ? m + tw : m, colX = (c) => x0 + (c < 6 ? c * pw : bw + c * pw);           // column 0..11, left to right
    const barX = x0 + 6 * pw, trayX = port ? null : mirror ? m - 2 : x0 + 12 * pw + bw, top = m + th + lh, bot = H - m - th - lh;
    // portrait trays: the strips' rows (trayT at the top, trayB at the bottom), the slabs (sw wide) from the home side
    const xL = x0, xR = x0 + 12 * pw + bw, sw = Math.min(13, (xR - xL - 60) / 15);
    return { W, H, m, x0, lh, pw, bw, tw, zh, ph, r, colX, barX, trayX, top, bot, mid: H / 2, port, th, xL, xR, sw, trayT: m, trayB: H - m - th, mirror: !!mirror, flip: !!flip,
      cs: Math.min(bw - 4, 24) };      // cs: the cube's side
  }
  // A point's column and half, and back
  const col = (p, mirror, flip) => { const r = p >= 13 ? { c: p - 13, top: true } : { c: 12 - p, top: false }; if (mirror) r.c = 11 - r.c; if (flip) r.top = !r.top; return r; };
  const point = (c, isTop, mirror, flip) => { if (mirror) c = 11 - c; if (flip) isTop = !isTop; return isTop ? 13 + c : 12 - c; };
  const at = (G, c, top, k) => [G.colX(c) + G.pw / 2, top ? G.top + G.zh * (k + 0.5) : G.bot - G.zh * (k + 0.5)];
  // The middle of the k-th checker of a point (the fifth stands for all above it)
  const spot = (G, p, k) => { const { c, top } = col(p, G.mirror, G.flip); return at(G, c, top, Math.max(0, Math.min(4, k))); };
  const slabX = (G, k) => (G.mirror ? G.xL + 4 + k * G.sw : G.xR - 4 - (k + 1) * G.sw);      // portrait: the k-th borne-off slab
  const slabH = (G) => Math.min(6, (G.ph - 4) / 15);                                         // landscape: a slab's height
  const chip = (G) => { const fs = Math.min(13, G.bw * 0.4); return [fs, fs * 1.45]; };      // a pip count: its text's size, its height
  const barOff = (G) => Math.max(G.zh * 1.9, G.cs / 2 + 3 + chip(G)[1] + G.r + 2);           // a bar checker's distance from the middle
  const fill = (mine) => (mine ? 'var(--me)' : 'var(--opp)'), edge = (mine) => (mine ? 'var(--me-edge)' : 'var(--opp-edge)'), ink = (mine) => (mine ? 'var(--me-ink)' : 'var(--opp-ink)');
  // The middle of the bar place of a side's checkers: below the cube for mine, above it for theirs (the other way round, turned over)
  const bar = (G, mine) => [G.barX + G.bw / 2, G.mid + (mine === G.flip ? -1 : 1) * barOff(G)];
  // onBar: a checker on the bar has a pale, wider rim (the owner's choice, 27 December 2026), so that it does not sink into the bar's
  // colour. The rim is drawn inwards: the checker's outer size stays.
  function checker(G, cx, cy, mine, label, extra = '', onBar = false) {
    let t = `<circle cx="${cx}" cy="${cy}" r="${onBar ? G.r - 1.35 : G.r - 0.8}" fill="${fill(mine)}" stroke="${onBar ? 'var(--bar-rim)' : edge(mine)}" stroke-width="${onBar ? 2.4 : 1.3}" ${extra}/>`;
    if (label) t += `<text x="${cx}" y="${cy + G.r * 0.36}" font-size="${G.r * 1.05}" font-weight="700" text-anchor="middle" fill="${ink(mine)}">${label}</text>`;
    return t;
  }
  // A die in the colours of the side that rolled it
  const PIPS = { 1: [[.5, .5]], 2: [[.27, .27], [.73, .73]], 3: [[.27, .27], [.5, .5], [.73, .73]], 4: [[.27, .27], [.73, .27], [.27, .73], [.73, .73]],
    5: [[.27, .27], [.73, .27], [.5, .5], [.27, .73], [.73, .73]], 6: [[.27, .25], [.73, .25], [.27, .5], [.73, .5], [.27, .75], [.73, .75]] };
  const die = (x, y, s, v, mine, dim) => `<g opacity="${dim ? 0.38 : 1}"><rect x="${x}" y="${y}" width="${s}" height="${s}" rx="${s * 0.18}" fill="${fill(mine)}" stroke="${edge(mine)}" stroke-width="1.4"/>` +
    PIPS[v].map(([a, c]) => `<circle cx="${x + a * s}" cy="${y + c * s}" r="${s * 0.085}" fill="${ink(mine)}"/>`).join('') + '</g>';
  // Where a roll lies: the middle of the right or the left half; s: a die's side, x1 and x2 the two dice
  const diceAt = (G, right) => { const s = Math.min(G.zh * 0.95, G.pw * 0.82, 40), gap = s * 0.25, cx = right ? G.colX(9) : G.colX(3); return { s, cx, y: G.mid - s / 2, x1: cx - s - gap / 2, x2: cx + gap / 2 }; };
  const cube = (G, x, y, size, v, pulse) => `<g${pulse ? ' class="pulse"' : ''}><rect x="${x - size / 2}" y="${y}" width="${size}" height="${size}" rx="4" fill="var(--cube)" stroke="var(--cube-edge)" stroke-width="${pulse ? 2.5 : 1}"/>` +
    `<text x="${x}" y="${y + size * 0.68}" font-size="${size * 0.48}" font-weight="700" text-anchor="middle" fill="var(--cube-ink)">${v}</text></g>`;
  // A step that is played more than once (the same from, the same to: a double's 13/11(2)) is one arrow with a badge, "×2", not several on top of each
  // other (the owner's word, 28 December 2026). ends: every step's [x1, y1, x2, y2]; steps: its [from, to], in the same order. The arrow is the first
  // one's: from the top checker to the place where the first of them lands. -> { ends, n: how often each is played }
  function join(ends, steps) {
    const at = new Map(), R = { ends: [], n: [] };
    ends.forEach((e, i) => { const k = `${steps[i][0]}/${steps[i][1]}`; if (at.has(k)) R.n[at.get(k)]++; else { at.set(k, R.ends.length); R.ends.push(e); R.n.push(1); } });
    return R;
  }
  // A step two plays share at the same spots (e.g. 5/2 from the same checker in both the best play and yours) would draw one arrow over the
  // other: each play's copy is moved sideways, in opposite directions, so both colours show (the user's report, 2026-12-01). Steps that only
  // share points but start or end on different checkers are already apart and stay. Gives each play its offs.
  function apart(G, sets) {
    const ends = sets.map((a) => a.ends), near = G.r * 0.5, same = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < near && Math.hypot(p[2] - q[2], p[3] - q[3]) < near;
    sets.forEach((a, i) => { a.offs = a.ends.map((e) => {
      const who = []; ends.forEach((F, j) => { if (j === i || F.some((f) => same(e, f))) who.push(j); });
      return who.length < 2 ? 0 : (who.indexOf(i) - (who.length - 1) / 2) * 0.62;
    }); });
  }
  // The i-th arrow of a play as drawn: from the edge of its checker, bent, to the edge of the place it goes to
  function curve(G, a, i) {
    const [x1, y1, x2, y2] = a.ends[i], dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1, o = a.offs && a.offs[i] ? a.offs[i] * G.r : 0, px = (-dy / len) * o, py = (dx / len) * o;
    const sx = x1 + (dx / len) * G.r * 0.6 + px, sy = y1 + (dy / len) * G.r * 0.6 + py, back = 0.95 - ((a.far && a.far[i]) || 0), ex = x2 - (dx / len) * G.r * back + px, ey = y2 - (dy / len) * G.r * back + py;
    const bend = Math.min(40, len * 0.18), mx = (sx + ex) / 2 - (dy / len) * bend, my = (sy + ey) / 2 + (dx / len) * bend;
    return { sx, sy, mx, my, ex, ey, ux: dx / len, uy: dy / len, at: (t) => [(1 - t) ** 2 * sx + 2 * t * (1 - t) * mx + t * t * ex, (1 - t) ** 2 * sy + 2 * t * (1 - t) * my + t * t * ey] };
  }
  // One play's arrows. a: { ends: [[x1, y1, x2, y2], ...], n (join's), colour, edge (the rim's colour), shade (the rim's opacity), id (its arrowhead's),
  // offs: per step a sideways shift in checker radii }
  function arrows(G, a) {
    let t = `<defs><marker id="${a.id}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${a.colour}" stroke="${a.edge}" stroke-width="1"/></marker></defs>`;
    a.ends.forEach((e, i) => {
      const { sx, sy, mx, my, ex, ey } = curve(G, a, i), d = `M${sx},${sy} Q${mx},${my} ${ex},${ey}`;
      t += `<path d="${d}" fill="none" stroke="${a.edge}" stroke-width="5" stroke-linecap="round" opacity="${a.shade}"/>`;
      t += `<path d="${d}" fill="none" stroke="${a.colour}" stroke-width="3" stroke-linecap="round" marker-end="url(#${a.id})"/>`;
    });
    return t;
  }
  // What stands on the bar to be read: the cube, in the middle or owned, and the two pip counts, [x, y, w, h] each
  function onBar(G, o) {
    const cx = G.barX + G.bw / 2, c = o.cube || { none: true }, L = [], half = c.at ? 4 : G.cs / 2 + 3;
    if (!c.none) L.push([cx - G.cs / 2, !c.at ? G.mid - G.cs / 2 : (c.at === 1) !== G.flip ? G.bot - G.cs - 4 : G.top + 4, G.cs, G.cs]);
    if (o.pips) { const [fs, ch] = chip(G), cw = Math.min(G.bw - 4, fs * 2.3); L.push([cx - cw / 2, G.mid - half - ch, cw, ch], [cx - cw / 2, G.mid + half, cw, ch]); }
    return L;
  }
  // An arrow whose head would lie on one of them (from 24 to 18, an owned cube at the top) goes that much further, onto the place it goes to: the
  // head is what tells the direction. -> the same plays, far: how many checker radii further each arrow goes
  function clearHeads(G, sets, boxes) {
    const on = (a, i, f) => { const c = curve(G, { ...a, far: { [i]: f } }, i), x = c.ex - c.ux * 3, y = c.ey - c.uy * 3; return boxes.some((b) => x > b[0] - 9 && x < b[0] + b[2] + 9 && y > b[1] - 9 && y < b[1] + b[3] + 9); };
    return sets.map((a) => { const far = a.ends.map((e, i) => (on(a, i, 0) ? [0.3, 0.6, 0.9, 1.2, 1.5].find((f) => !on(a, i, f)) || 0 : 0)); return far.some((f) => f) ? { ...a, far } : a; });
  }
  // An arrow never covers them (the owner's word, 28 December 2026): it breaks there, two pixels of the bar round each, and goes on beyond. t: the
  // arrows drawn, sets: their plays. A picture no arrow of which comes near one is as it was.
  function broken(G, sets, boxes, t) {
    const near = ([x, y, w, h]) => sets.some((a) => a.ends.some((e, i) => { const c = curve(G, a, i); for (let k = 0; k <= 64; k++) { const [p, q] = c.at(k / 64); if (p > x - 11 && p < x + w + 11 && q > y - 11 && q < y + h + 11) return true; } return false; }));
    for (const b of boxes.filter(near)) {
      const [x, y, w, h] = [b[0] - 2, b[1] - 2, b[2] + 4, b[3] + 4].map((v) => +v.toFixed(2)), d = `M-9,-9H${G.W + 9}V${G.H + 9}H-9z M${x},${y}h${w}v${h}h${-w}z`;
      const id = 'cut' + [...d].reduce((s, ch) => (s * 31 + ch.charCodeAt(0)) >>> 0, 7).toString(36);      // (the same name only for the same cut: several boards stand on one page)
      t = `<defs><clipPath id="${id}"><path d="${d}" clip-rule="evenodd"/></clipPath></defs><g class="cut" clip-path="url(#${id})">${t}</g>`;
    }
    return t;
  }
  // The badges of all the plays, drawn after all their arrows: on the middle of the arrow; on a short one beside it, never on an arrowhead, on
  // another badge or on what must be read (taken: [x, y, w, h] each: the dice, a cube and the pip counts,
  // the points' numbers; a fifth value: how much it matters, 20 without it)
  function badges(G, sets, taken) {
    const fs = Math.max(11, Math.min(17, G.r * 0.95)), h = fs * 1.45, w = fs * 2, no = taken.slice(), todo = []; let t = '';
    for (const a of sets) a.ends.forEach((e, i) => { const c = curve(G, a, i); no.push([c.ex - c.ux * 3 - 8, c.ey - c.uy * 3 - 8, 16, 16]); if (a.n && a.n[i] > 1) todo.push([a, i, c]); });
    const over = (x, y) => no.reduce((s, [a, b, c, d, k = 20]) => s + k * Math.max(0, Math.min(x + w / 2 + 1, a + c) - Math.max(x - w / 2 - 1, a)) * Math.max(0, Math.min(y + h / 2 + 1, b + d) - Math.max(y - h / 2 - 1, b)), 0)
      + (x < w / 2 + 2 || x > G.W - w / 2 - 2 || y < h / 2 + 2 || y > G.H - h / 2 - 2 ? 1e8 : 0);
    for (const [a, i, c] of todo) {
      const L = [], far = Math.hypot(c.ex - c.sx, c.ey - c.sy), side = Math.abs(c.uy) * w / 2 + Math.abs(c.ux) * h / 2 + 4;      // side: from the line to the middle of a badge that clears it
      if (far > Math.abs(c.ux) * w + Math.abs(c.uy) * h + 22) for (const k of [0.45, 0.36, 0.54, 0.28, 0.62, 0.7, 0.2, 0.76]) L.push(c.at(k));
      for (const d of [side, side + h * 0.7, side + h * 1.6, side + h * 2.6]) for (const k of [0.45, 0.25, 0.65, 0.05, 0.85]) for (const s of [1, -1]) { const [x, y] = c.at(k); L.push([x - c.uy * d * s, y + c.ux * d * s]); }
      const [x, y] = L.map((p) => [over(...p), p]).reduce((b, p) => (p[0] < b[0] ? p : b))[1]; no.push([x - w / 2, y - h / 2, w, h]);
      t += `<g class="times"><rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx="${h / 2}" fill="${a.colour}" stroke="${a.edge}" stroke-width="1.5"/>` +
        `<text x="${x}" y="${y + fs * 0.36}" font-size="${fs}" font-weight="800" text-anchor="middle" fill="var(--badge-ink)">×${a.n[i]}</text></g>`;
    }
    return t;
  }
  function trays(G, mine, n) {      // one side's borne-off checkers and their count
    const isTop = mine === G.flip; let t = '';
    if (G.port) {                   // a row of slabs from the home side, the count beyond the last one
      const y = (isTop ? G.trayT : G.trayB) + 5, hh = G.th - 10;
      for (let i = 0; i < n; i++) t += `<rect x="${slabX(G, i) + 0.5}" y="${y}" width="${G.sw - 1}" height="${hh}" rx="2" fill="${fill(mine)}" stroke="${edge(mine)}" stroke-width=".7"/>`;
      if (n) t += `<text x="${G.mirror ? slabX(G, n) + 4 : slabX(G, n - 1) - 4}" y="${y + hh / 2 + 4}" font-size="11" font-weight="700" text-anchor="${G.mirror ? 'start' : 'end'}" fill="var(--num)">${n}</text>`;
      return t;
    }
    const sl = slabH(G), tx = G.trayX + 2 + (G.tw - 2) / 2;
    for (let i = 0; i < n; i++) t += `<rect x="${tx - G.tw * 0.34}" y="${isTop ? G.top + 2 + i * sl : G.bot - 2 - (i + 1) * sl}" width="${G.tw * 0.68}" height="${sl - 1}" rx="1.5" fill="${fill(mine)}" stroke="${edge(mine)}" stroke-width=".6"/>`;
    if (n) t += `<text x="${tx}" y="${isTop ? G.top + 2 + n * sl + 11 : G.bot - 2 - n * sl - 4}" font-size="10" font-weight="700" text-anchor="middle" fill="var(--num)">${n}</text>`;
    return t;
  }
  // The whole board. o: { board, off: [mine, theirs] borne off, cube: { at: 0 in the middle, 1 mine, 2 theirs; v: the number on it } or null (no cube in play), pips: [mine, theirs] or null, tag: [lines],
  // dice: null, { open: [the left die, the right one] } (the opening roll) or { v: [a, b], mine, right (the half they lie on), dim: [a, b], note (under them) },
  // marks (SVG text drawn under the arrows), arrows: [as arrows() above], targets: [points a lifted checker may go to, 0 = off],
  // offer: { v, right } the cube being offered, lifted: [x, y] the checker in hand, by: 'opp' when it (and the targets) are the other side's,
  // numbers: 'opp' numbers the points from the other side (the Opening Trainer), tagMax: the largest text of the tag in a narrow side tray,
  // cubeLast: the dice lie under the arrows and an owned cube over them (the analyzer), not the other way round (BG Play) }
  function svg(G, o) {
    const b = o.board, mid = G.mid, bcx = G.barX + G.bw / 2, cb = o.cube || { at: 0, none: true };
    let s = `<rect x="0" y="0" width="${G.W}" height="${G.H}" rx="8" fill="var(--frame)"/>`;
    s += `<rect x="${G.x0}" y="${G.top - 2}" width="${12 * G.pw + G.bw}" height="${G.bot - G.top + 4}" fill="var(--felt)"/>`;
    s += `<rect x="${G.barX}" y="${G.top - 2}" width="${G.bw}" height="${G.bot - G.top + 4}" fill="var(--bar)" opacity=".85"/>`;
    if (G.port) for (const y of [G.trayT, G.trayB]) s += `<rect x="${G.xL}" y="${y + 2}" width="${G.xR - G.xL}" height="${G.th - 4}" rx="5" fill="var(--tray)" opacity=".18"/>`;
    else s += `<rect x="${G.trayX + 2}" y="${G.top - 2}" width="${G.tw - 2}" height="${G.bot - G.top + 4}" fill="var(--frame)" opacity=".6"/>`;
    let men = '';
    for (let p = 1; p <= 24; p++) {
      const { c, top } = col(p, G.mirror, G.flip), x = G.colX(c), n = b[p];
      s += `<polygon points="${x + 1},${top ? G.top : G.bot} ${x + G.pw - 1},${top ? G.top : G.bot} ${x + G.pw / 2},${top ? G.top + G.ph : G.bot - G.ph}" fill="${(G.flip ? 25 - p : p) % 2 ? 'var(--pt1)' : 'var(--pt2)'}"/>`;
      s += `<text x="${x + G.pw / 2}" y="${top ? G.m + G.th + G.lh * 0.72 : G.H - G.m - G.th - G.lh * 0.22}" font-size="${Math.min(12, G.lh * 0.7)}" font-weight="600" text-anchor="middle" fill="var(--num)">${o.numbers === 'opp' ? 25 - p : p}</text>`;
      if (n) for (let cnt = Math.abs(n), show = Math.min(cnt, 5), k = 0; k < show; k++) { const [cx, cy] = at(G, c, top, k); men += checker(G, cx, cy, n > 0, k === show - 1 && cnt > 5 ? cnt : ''); }
    }
    const theirs = o.by === 'opp', offTop = theirs !== G.flip;      // whose checker is in hand, and where its tray is
    for (const p of o.targets || []) {
      if (p === 0) { s += G.port ? `<rect x="${G.xL + 2}" y="${(offTop ? G.trayT : G.trayB) + 3}" width="${G.xR - G.xL - 4}" height="${G.th - 6}" rx="5" fill="none" stroke="var(--hint)" stroke-width="2.5" stroke-dasharray="5 4"/>`
        : `<rect x="${G.trayX + 3}" y="${offTop ? G.top + 2 : mid + 4}" width="${G.tw - 4}" height="${G.bot - mid - 6}" rx="4" fill="none" stroke="var(--hint)" stroke-width="2.5" stroke-dasharray="5 4"/>`; continue; }
      const { c, top } = col(p, G.mirror, G.flip), x = G.colX(c), y1 = top ? G.top : G.bot;
      s += `<polygon points="${x + 2},${y1} ${x + G.pw - 2},${y1} ${x + G.pw / 2},${top ? G.top + G.ph : G.bot - G.ph}" fill="var(--hint)" opacity=".38"/>`;
    }
    s += men;
    // the bar: the checkers on it, the cube in the middle, the pip counts above and below it (closed up when the cube is owned)
    if (b[0]) s += checker(G, ...bar(G, false), false, b[0] > 1 ? b[0] : '', '', true);
    if (b[25]) s += checker(G, ...bar(G, true), true, b[25] > 1 ? b[25] : '', '', true);
    if (!cb.at && !cb.none) s += cube(G, bcx, mid - G.cs / 2, G.cs, cb.v);
    if (o.pips) {
      const [fs, ch] = chip(G), cw = Math.min(G.bw - 4, fs * 2.3), half = cb.at ? 4 : G.cs / 2 + 3;
      for (const [mine, up] of [[G.flip, true], [!G.flip, false]]) {
        s += `<rect x="${bcx - cw / 2}" y="${up ? mid - half - ch : mid + half}" width="${cw}" height="${ch}" rx="4" fill="${fill(mine)}" stroke="${edge(mine)}"/>`;
        s += `<text x="${bcx}" y="${up ? mid - half - ch * 0.27 : mid + half + ch * 0.73}" font-size="${fs}" font-weight="700" text-anchor="middle" fill="${ink(mine)}">${o.pips[mine ? 0 : 1]}</text>`;
      }
    }
    s += trays(G, false, Math.max(0, o.off[1])) + trays(G, true, Math.max(0, o.off[0]));
    // what the board is being played for (the user's request, 2026-11-28): the middle of the side tray in landscape, the free end
    // of the upper strip in portrait
    const tag = o.tag;
    if (!G.port) s += tag.map((t, i) => `<text class="gtag" x="${G.trayX + 2 + (G.tw - 2) / 2}" y="${mid + 4 + (i - (tag.length - 1) / 2) * 13}" font-size="${Math.min(o.tagMax || 99, t.length <= 3 ? 12 : t.length === 4 ? 10.5 : t.length === 5 ? 9.5 : 8.5)}" font-weight="700" text-anchor="middle" fill="var(--num)" opacity=".92">${t}</text>`).join('');
    else s += `<text class="gtag" x="${G.mirror ? G.xR - 3 : G.xL + 3}" y="${G.trayT + G.th / 2 + 4}" font-size="10.5" font-weight="700" text-anchor="${G.mirror ? 'end' : 'start'}" fill="var(--num)" opacity=".92">${tag.join(' ')}</text>`;
    let own = '', dice = '';
    if (cb.at) own = cube(G, bcx, (cb.at === 1) !== G.flip ? G.bot - G.cs - 4 : G.top + 4, G.cs, cb.v);
    if (o.dice && o.dice.open) { const { s: ds, y } = diceAt(G); dice = `<g class="dice">${die(G.colX(3) - ds / 2, y, ds, o.dice.open[0], false)}${die(G.colX(9) - ds / 2, y, ds, o.dice.open[1], true)}</g>`; }
    else if (o.dice) {
      const D = o.dice, dim = D.dim || [], { s: ds, cx, y, x1, x2 } = diceAt(G, D.right);
      dice = `<g class="dice">${die(x1, y, ds, D.v[0], D.mine, dim[0])}${die(x2, y, ds, D.v[1], D.mine, dim[1])}</g>`;
      if (D.note) dice += `<text x="${cx}" y="${y + ds + 13}" font-size="11" font-weight="700" text-anchor="middle" fill="var(--note)" opacity=".75">${D.note}</text>`;
    }
    const bars = onBar(G, o), sets = clearHeads(G, o.arrows || [], bars), plays = (o.marks || '') + broken(G, sets, bars, sets.map((a) => arrows(G, a)).join(''));
    s += o.cubeLast ? dice + plays + own : own + plays + dice;
    if (sets.some((a) => a.n && a.n.some((n) => n > 1))) {
      const D = o.dice && diceAt(G, o.dice.right);
      s += badges(G, sets, [...(D && !o.dice.open ? [[D.x1, D.y, D.x2 + D.s - D.x1, D.s]] : []), ...bars.map(([x, y, w, h]) => [x - 1, y - 1, w + 2, h + 2]), [0, G.top - G.lh, G.W, G.lh, 1], [0, G.bot, G.W, G.lh, 1]]);
    }
    if (o.offer) { const { s: ds, cx } = diceAt(G, o.offer.right), size = Math.min(ds * 1.15, 44); s += cube(G, cx, mid - size / 2, size, o.offer.v, true); }
    if (o.lifted) s += checker(G, o.lifted[0], o.lifted[1], !theirs, '', 'opacity=".92"');
    return s;
  }
  return { geo, col, point, spot, bar, slabX, slabH, barOff, checker, die, diceAt, join, apart, svg };
})();
// ---- end of shared/board.js
let G = null;        // the drawn board's sizes (BOARD.geo), for the taps and the tests: trayY: the strips' rows
const portrait = () => !!(window.matchMedia && matchMedia('(orientation: portrait)').matches);
const boardFlip = () => rvFlip();      // the board turned over: BG Play's review page, on Open Sage's turns (parts/review-page/review.js)
function geometry(W, H) { const port = portrait(), g = BOARD.geo(W, H, { port, mirror: S.mirror, flip: boardFlip(), lhMin: port ? 14 : 15 }); g.trayY = { top: g.trayT, bot: g.trayB }; return g; }
// Home board on the left (BG Play's name; "Swap direction" before 2026-11-27) mirrors the board: Blue's home board and the
// bear-off tray on the left (in portrait the trays run along the top and bottom, from the home side).
const colPoint = (c, isTop) => BOARD.point(c, isTop, S.mirror, boardFlip());

function drawBoard() {
  const svg = $('board');
  const R = svg.getBoundingClientRect();
  if (!R.width) return;
  G = geometry(R.width, R.height);
  svg.setAttribute('viewBox', `0 0 ${G.W} ${G.H}`);
  // the roll on the board, under the arrows, in setup and in the results (BG Play's convention): in the colours of the side on roll (it
  // follows Swap colours), the higher number first, on the right half whichever side the home boards are on (the left, turned over)
  const res = S.mode === 'results' && S.preview, b = res ? S.preview.after : S.board, c = counts(b), own = S.cube.owner, right = !G.flip;
  const dice = S.decision === 'checker' && S.dice ? { v: [Math.max(S.dice[0], S.dice[1]), Math.min(S.dice[0], S.dice[1])], mine: true, right } : null;
  G.cubeBox = own ? null : [G.mid - G.cs / 2, G.mid + G.cs / 2];
  svg.innerHTML = BOARD.svg(G, { board: b, off: [15 - c.me, 15 - c.opp], cube: { at: own, v: own ? S.cube.value : 64 }, pips: pips(b), tag: gameTag(), dice,
    marks: res ? previewMarks(S.board, b) : '', arrows: res ? [arrows(S.board, b, S.preview.name)] : [], cubeLast: true });
}
function parseMove(name) {
  const out = [];
  for (let tok of (name || '').split(/\s+/)) {
    if (!tok) continue;
    let rep = 1; const m = /^(.*)\((\d)\)$/.exec(tok); if (m) { tok = m[1]; rep = +m[2]; }
    const hit = tok.includes('*'), pts = tok.replace(/\*/g, '').split('/').map((x) => x === 'bar' ? 25 : x === 'off' ? 0 : +x);
    for (let i = 0; i < rep; i++) out.push({ from: pts[0], to: pts[pts.length - 1], hit });
  }
  return out;
}
function checkerXY(p, k) {
  if (p === 25) return BOARD.bar(G, true);
  if (p === 0) return G.port ? [BOARD.slabX(G, Math.max(0, Math.min(14, k))) + G.sw / 2, G.trayY[G.flip ? 'top' : 'bot'] + G.th / 2] : [G.trayX + 2 + (G.tw - 2) / 2, G.flip ? G.top + G.zh * 0.8 : G.bot - G.zh * 0.8];
  return BOARD.spot(G, p, k);
}
function arrows(before, after, name) {
  const steps = parseMove(name), usedFrom = {}, usedTo = {}, totalTo = {};
  steps.forEach((s) => { totalTo[s.to] = (totalTo[s.to] || 0) + 1; });
  const AC = arrowColour() || ['var(--arr-plain)', 'var(--arr-plain-edge)'];   // the play's error colour (orange only without a ranking)
  const ends = [];
  for (const s of steps) {
    const nFrom = s.from === 25 ? before[25] : Math.max(0, before[s.from]);
    const kFrom = nFrom - 1 - (usedFrom[s.from] = (usedFrom[s.from] || 0) + 1) + 1;
    const nTo = s.to === 0 ? 15 - counts(after).me : Math.max(0, after[s.to]);   // off: the slab it lands on (portrait)
    const kTo = nTo - totalTo[s.to] + (usedTo[s.to] = (usedTo[s.to] || 0) + 1) - 1;
    ends.push([...checkerXY(s.from, kFrom), ...checkerXY(s.to, kTo)]);
  }
  return { ...BOARD.join(ends, steps.map((s) => [s.from, s.to])), colour: AC[0], edge: AC[1], shade: '.55', id: 'ah' };
}
function previewMarks(before, after) {
  let t = '';
  for (let p = 1; p <= 24; p++) {
    const d = Math.max(0, after[p]) - Math.max(0, before[p]);
    if (d > 0) { const n = Math.min(after[p], 5); for (let k = n - Math.min(d, n); k < n; k++) {
      const [cx, cy] = BOARD.spot(G, p, k);
      t += `<circle cx="${cx}" cy="${cy}" r="${G.r + 1.5}" fill="none" stroke="${landRing()}" stroke-width="2.5"/>`; } }
    if (d < 0) { const n = Math.min(Math.max(0, after[p]), 5); for (let k = n; k < Math.min(n - d, 5); k++) {
      const [cx, cy] = BOARD.spot(G, p, k);
      t += `<circle cx="${cx}" cy="${cy}" r="${G.r - 1}" fill="none" stroke="var(--me)" stroke-width="1.6" stroke-dasharray="3 3"/>`; } }
  }
  if (after[0] > before[0]) t += `<circle cx="${BOARD.bar(G, false)[0]}" cy="${BOARD.bar(G, false)[1]}" r="${G.r + 1.5}" fill="none" stroke="var(--mark-hit)" stroke-width="2.5" stroke-dasharray="4 3"/>`;
  return t;
}

// ------------------------------------------------------------- entry (tap height = count, drag, edge numbers clear)
function hit(px, py) {
  if (!G) return null;
  // number strips clear a point
  const inCols = (x) => {
    if (x >= G.x0 && x < G.barX) return Math.floor((x - G.x0) / G.pw);
    if (x >= G.barX + G.bw && x < G.barX + G.bw + 6 * G.pw) return 6 + Math.floor((x - G.barX - G.bw) / G.pw);
    return -1;
  };
  if (G.port && (py < G.m + G.th || py > G.H - G.m - G.th)) return null;   // the tray strips (portrait): borne-off is counted
  if (px >= G.barX && px < G.barX + G.bw) {
    if (G.cubeBox && py >= G.cubeBox[0] - 4 && py <= G.cubeBox[1] + 4) return { kind: 'cube' };
    return { kind: 'bar', mine: (py > G.H / 2) !== G.flip };
  }
  const c = inCols(px); if (c < 0) return null;
  if (py < G.top) return { kind: 'clear', p: colPoint(c, true) };
  if (py > G.bot) return { kind: 'clear', p: colPoint(c, false) };
  const isTop = py < G.H / 2, p = colPoint(c, isTop);
  const dist = isTop ? py - G.top : G.bot - py;
  const zone = Math.max(1, Math.min(5, Math.floor(dist / G.zh) + 1));
  return { kind: 'point', p, zone };
}
let drag = null;
function setPoint(p, n, sign) { S.board[p] = n * sign; }
function maybeAutoSwitch(before) {
  const c = counts(S.board);
  if (S.placing === 1 && before.me < 15 && c.me === 15 && c.opp < 15) { S.placing = -1; toast(`${meName()} has 15 · now placing ${oppName()}`); }
  else if (S.placing === -1 && before.opp < 15 && c.opp === 15 && c.me < 15) { S.placing = 1; toast(`${oppName()} has 15 · now placing ${meName()}`); }
}
function onDown(ev) {
  if (S.mode !== 'setup' && S.mode !== 'check') return;     // the import's check step (U6) edits the board too
  const R = $('board').getBoundingClientRect(), y = ev.clientY - R.top, h = hit(ev.clientX - R.left, S.flipView ? R.height - y : y);   // flipped picture: the tap mirrored back
  if (!h) return;
  ev.preventDefault();
  const before = counts(S.board);
  if (h.kind === 'clear') { S.board[h.p] = 0; render(); return; }
  if (h.kind === 'cube') { openCube(); return; }
  if (h.kind === 'bar') { const i = h.mine ? 25 : 0; S.board[i] = (S.board[i] + 1) % 5; maybeAutoSwitch(before); render(); return; }
  const sign = S.placing, cur = S.board[h.p] * sign;
  let n;
  if (cur >= 5 && h.zone === 5) n = cur + 1;
  else if (cur === h.zone) n = h.zone - 1;
  else n = h.zone;
  setPoint(h.p, n, sign);
  drag = { id: ev.pointerId, p: h.p, n, zone: h.zone };
  $('board').setPointerCapture(ev.pointerId);
  maybeAutoSwitch(before); render();
}
function onMove(ev) {
  if (!drag || ev.pointerId !== drag.id) return;
  const R = $('board').getBoundingClientRect(), y = ev.clientY - R.top, h = hit(ev.clientX - R.left, S.flipView ? R.height - y : y);
  if (!h || h.kind !== 'point') return;
  const before = counts(S.board);
  if (h.p === drag.p && h.zone !== drag.zone && (S.board[h.p] * S.placing) <= 5) { drag.zone = h.zone; drag.n = h.zone; setPoint(h.p, h.zone, S.placing); }
  else if (h.p !== drag.p) { drag.p = h.p; drag.zone = h.zone; if (drag.n) setPoint(h.p, drag.n, S.placing); }
  else return;
  maybeAutoSwitch(before); render();
}
function onUp(ev) { if (drag && ev.pointerId === drag.id) drag = null; }

// ------------------------------------------------------------- side panel: setup
function dieHtml(v, cls = '') {
  if (!v) return `<span class="die empty ${cls}"></span>`;
  const P = { 1: [[50, 50]], 2: [[27, 27], [73, 73]], 3: [[27, 27], [50, 50], [73, 73]], 4: [[27, 27], [73, 27], [27, 73], [73, 73]],
    5: [[27, 27], [73, 27], [50, 50], [27, 73], [73, 73]], 6: [[27, 25], [73, 25], [27, 50], [73, 50], [27, 75], [73, 75]] }[v];
  return `<span class="die ${cls}">${P.map(([x, y]) => `<i style="left:${x}%;top:${y}%"></i>`).join('')}</span>`;
}
function cubeText() {
  const c = S.cube; if (!c.owner) return 'Centred';
  return `${c.owner === 1 ? 'You own' : 'Opp owns'}`;
}
function sideSetup() {
  if (REVIEW) return rvWait();
  const c = counts(S.board), probs = problems();
  const gameTxt = S.game.type === 'money' ? `Money${S.game.jacoby ? ' · Jacoby' : ''}` : `${S.game.len}-pt match ${S.game.me}–${S.game.opp}${S.game.crawford ? ' C' : ''}`;
  $('side').innerHTML = `
    <div class="bar-top"><div class="title">Setup <span class="muted small">· ${gameTxt}</span></div>${fsBtn()}${posBtn('rec')}<button class="icon" onclick="openMenu()" aria-label="More">⋯</button>${posBtn('x')}</div>${posFromHtml()}
    ${placingSeg(c)}
    <div class="seg">
      ${[['checker', 'Checker play'], ['cube', 'Cube decision']].map(([k, l]) => `<button class="${S.decision === k ? 'on' : ''}" onclick="S.decision='${k}';render()">${l}</button>`).join('')}
    </div>
    <div class="row">
      ${S.decision === 'checker' ? `<div class="tile" onclick="openDice()">${dieHtml(S.dice && S.dice[0])}${dieHtml(S.dice && S.dice[1])}<span>${S.dice ? '' : 'Dice'}</span></div>`
        : `<div class="tile" style="cursor:default;white-space:normal"><span class="small">${S.cube.owner === 1 ? 'Redouble' : 'Double'} / take / pass</span></div>`}
      <div class="tile" onclick="openCube()"><span class="cube">${S.cube.owner ? S.cube.value : 64}</span><span class="small">${cubeText()}</span></div>
    </div>
    <div class="small muted" style="text-align:center;white-space:nowrap">Borne off: you ${Math.max(0, 15 - c.me)} · opp ${Math.max(0, 15 - c.opp)}</div>
    <div class="row"><button onclick="clearBtn()">${isEmpty() ? 'Starting position' : 'Clear'}</button><button onclick="swapBtn()">Swap sides</button></div>
    ${IMP ? impBanner() : `<div class="row"><button class="${S.colorSwap ? 'on' : ''}" onclick="swapColour()">Swap colours</button><button onclick="swapDirection()" title="Tap to move the home board to the other side">Home board on the ${S.mirror ? 'left' : 'right'}</button></div>`}
    ${S.offerLast ? `<div class="row"><button id="offerLast" onclick="restoreLast()">↺ Last position analysed</button></div>` : ''}
    <div class="spacer"></div>

    <div class="setfoot"><button class="onroll" onclick="rollBtn()" title="Change who is on roll (the board stays as it is)"><span class="chip me"></span> <b>${esc(meName())}</b> on roll${probs[0] || engineState !== 'ready' ? ` · <span class="warnt">${posProb(probs[0]) || engineErr || 'Engine loading…'}</span>`
      : S.decision === 'cube' ? ' · cube decision' : ` · to play ${S.dice[0]}-${S.dice[1]}`} <span class="hint">tap to change</span></button>
    ${posGoHtml(engineState === 'error' ? `<button class="primary go" onclick="${weightsBuf ? 'restartPool()' : 'location.reload()'}">Retry</button>` : `<button class="primary go" ${probs.length || engineState !== 'ready' ? 'disabled' : ''} onclick="analyze()">Analyze</button>`)}</div>`;
}
// Which colour a tap places (the setup screen and the import's check step): each button names its colour (the user, 2026-12-10).
function placingSeg(c) {
  return `<div class="seg placing">
      <button class="${S.placing === 1 ? 'on' : ''}" onclick="S.placing=1;render()"><span class="chip me"></span>${esc(meName())} <span class="cnt">${c.me}${c.me === 15 ? ' ✓' : '/15'}</span></button>
      <button class="${S.placing === -1 ? 'on' : ''}" onclick="S.placing=-1;render()"><span class="chip opp"></span>${esc(oppName())} <span class="cnt">${c.opp}${c.opp === 15 ? ' ✓' : '/15'}</span></button>
    </div>`;
}
const isEmpty = () => S.board.every((v) => v === 0);
function clearBtn() { ownColours(); S.board = isEmpty() ? START.slice() : new Array(26).fill(0); S.placing = 1; render(); }
// Swap sides (U4, 2026-12-10): the picture only. The board is drawn turned top to bottom (S.flipView); the position, the
// cube, the score, who is on roll and everything sent to Claude stay as they are (also during an import).
function swapBtn() { S.flipView = !S.flipView; saveView(); render(); toast(`Board turned over: ${meName()} still on roll`); }
// The on-roll line (U4): the other side is on roll. The data is turned over (the cube's owner and the match score with it,
// the colours swapped so each checker keeps its colour) and so is the picture, so the board on screen stays as it was.
function rollBtn() {
  S.board = flip(S.board);
  S.cube.owner = S.cube.owner === 1 ? 2 : S.cube.owner === 2 ? 1 : 0;
  [S.game.me, S.game.opp] = [S.game.opp, S.game.me];
  S.palette = turnTable(S.palette); S.colorSwap = !S.colorSwap; applyLook();   // the checkers and the points keep their colours: only the side on roll changes
  S.flipView = !S.flipView; saveView();             // and the board keeps its place on screen
  if (IMP) { IMP.roll = other(IMP.roll); IMP.homeYou = vNeighbour(IMP.homeYou); [IMP.youName, IMP.themName] = [IMP.themName, IMP.youName]; impDice(); }
  saveState(); render(); toast(`${meName()} is now on roll`);
}
// Saved apart from saveState() (whose body BG Play's review build replaces whole): {flipView}.
function saveView() { try { localStorage.setItem('bgpa-view', JSON.stringify({ flipView: !!S.flipView })); } catch (e) {} }

// Display only: the position and the analysis don't change. Explanations name each side by the colour it shows.
// S.palette (from an imported photo) replaces the two colours: dark = the Blue slot, light = the White slot; its board: photo-colours.js.
function applyLook() {
  document.body.classList.toggle('swapc', !!S.colorSwap);
  const st = document.documentElement.style, P = S.palette;
  for (const [slot, c] of [['blue', P && P.dark], ['white', P && P.light]]) {
    if (c && /^#[0-9a-f]{6}$/i.test(c.fill)) {
      const rgb = hexRgb(c.fill);
      st.setProperty(`--c-${slot}`, c.fill); st.setProperty(`--c-${slot}-edge`, edgeOf(rgb)); st.setProperty(`--c-${slot}-ink`, lumOf(rgb) > 0.6 ? '#222' : '#fff');
    } else ['', '-edge', '-ink'].forEach((x) => st.removeProperty(`--c-${slot}${x}`));
  }
  SCHEME.photo(P, boardFlip());                     // the photo's felt, points, frame and bar
}
function swapColour() { S.colorSwap = !S.colorSwap; applyLook(); saveState(); render(); toast(`You (on roll) now play ${meName()}`); }
function resetColours() { S.palette = null; applyLook(); saveState(); render(); openMenu(); toast('The board is in your own colours again'); }
// --- colours: names, values, the shade of the rim, the ink on a checker
const hexRgb = (h) => (/^#?[0-9a-f]{6}$/i.test(h || '') ? [0, 2, 4].map((i) => parseInt(h.replace('#', '').slice(i, i + 2), 16)) : null);
const rgbHex = (c) => '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const lumOf = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const mixRgb = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const edgeOf = (c) => rgbHex(lumOf(c) > 0.5 ? mixRgb(c, [0, 0, 0], 0.45) : mixRgb(c, [255, 255, 255], 0.32));
// Each colour word a reading may use -> the name shown and a clean shade for the screen.
const CANON = {
  white: ['White', '#fbfaf7'], pearl: ['White', '#f4f2ec'], ivory: ['Cream', '#efe5c8'], cream: ['Cream', '#efe5c8'], bone: ['Cream', '#efe5c8'],
  beige: ['Beige', '#dcc9a3'], tan: ['Tan', '#c9a578'], khaki: ['Beige', '#c8bb8a'], yellow: ['Yellow', '#e8c547'], gold: ['Gold', '#d4a72c'],
  amber: ['Orange', '#d99a2b'], orange: ['Orange', '#e07b2e'], copper: ['Orange', '#b8693a'], bronze: ['Brown', '#9c6b30'],
  red: ['Red', '#c0392b'], burgundy: ['Red', '#8b1e2a'], maroon: ['Red', '#7d1f26'], pink: ['Pink', '#e48aa8'], magenta: ['Pink', '#c2408a'],
  purple: ['Purple', '#6f42a1'], violet: ['Purple', '#7f56b5'], blue: ['Blue', '#2f5d8a'], navy: ['Blue', '#22355e'], cyan: ['Blue', '#3a8fb7'],
  teal: ['Green', '#2a7d62'], turquoise: ['Green', '#2e9580'], green: ['Green', '#2f7d4a'], olive: ['Green', '#6b6b2f'], lime: ['Green', '#7cb342'],
  brown: ['Brown', '#7a4e2a'], grey: ['Grey', '#8e8e8a'], silver: ['Grey', '#c4c6c8'], charcoal: ['Black', '#3b3b3b'], black: ['Black', '#262626'],
};
// The colour word in a description ("dark green" -> green, "off-white" -> white); '' if there is none.
function colourKey(t) {
  const w = (String(t || '').toLowerCase().match(/[a-z]+/g) || []).map((x) => (x === 'gray' ? 'grey' : x));
  for (let i = w.length - 1; i >= 0; i--) if (CANON[w[i]]) return w[i];
  return '';
}
// A palette with clean shades: each colour by its name; two shades of one colour become a lighter and a darker one.
function canonPalette(light, dark) {
  const L = CANON[light] || CANON.white, D = CANON[dark] || CANON.black;
  if (L[0] !== D[0]) { const l = hexRgb(L[1]); return { light: { name: L[0], fill: L[1] }, dark: { name: D[0], fill: rgbHex(shadeFor(hexRgb(D[1]), (c) => farOf(l, c) / 30)) } }; }      // (white and cream: the second a little darker, so that the sides stand apart)
  return { light: { name: 'Light-' + L[0].toLowerCase(), fill: rgbHex(mixRgb(hexRgb(L[1]), [255, 255, 255], 0.45)) },
    dark: { name: 'Dark-' + D[0].toLowerCase(), fill: rgbHex(mixRgb(hexRgb(D[1]), [0, 0, 0], 0.3)) } };
}
// A palette saved by v1.17 used the photo's own pixels: redo it with clean shades from its names.
function fixPalette(P) {
  if (!P || !P.dark || !P.light) return null;
  if (/^(Light|Dark)-/.test(P.light.name)) return P;
  const l = colourKey(P.light.name), d = colourKey(P.dark.name);
  return l && d ? { ...canonPalette(l, d), ...(P.board ? { board: P.board } : {}) } : P;
}
// A plain name for a colour value, when the reading gave none.
function rgbWord(c) {
  const [r, g, b] = c.map((v) => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (l < 0.18) return 'Black';
  if (l > 0.86) return sat < 0.25 ? 'White' : 'Cream';
  if (sat < 0.15) return l > 0.7 ? 'White' : 'Grey';
  let h = d === 0 ? 0 : mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h = (h * 60 + 360) % 360;
  if (h >= 15 && h < 70 && l > 0.68) return 'Cream';                       // light, warm: cream, beige, ivory
  if (h < 15 || h >= 345) return l < 0.3 ? 'Maroon' : 'Red';
  if (h < 45) return l < 0.45 ? 'Brown' : sat < 0.55 ? 'Tan' : 'Orange';
  if (h < 70) return l < 0.45 ? 'Brown' : 'Yellow';
  return h < 165 ? 'Green' : h < 200 ? 'Teal' : h < 255 ? 'Blue' : h < 290 ? 'Purple' : 'Pink';
}
function swapDirection() { S.mirror = !S.mirror; saveState(); render(); toast(`${meName()}'s home board is now on the ${S.mirror ? 'left' : 'right'}`); }   // the button says where it is (the user, 2026-12-10)
// Colour names in the text sent to Claude follow the colours on screen (also inside data keys like blue_wins).
// A play's error band (the user's rule, 2026-11-27, XG's thresholds): 'blunder' 0.080 or more, 'error' 0.020 to 0.080,
// 'close' below, on the error as shown (rounded to 0.001).
const errBand = (e) => { const v = +Math.max(0, e).toFixed(3); return v >= 0.08 ? 'blunder' : v >= 0.02 ? 'error' : v > 0 ? 'close' : 'best'; };
// The shown play's arrows and landing rings by its error (BG Play's convention): green the best play (or one equal to it
// as shown), grey a close play (under 0.020), yellow an error (0.020 to 0.080), red a blunder (0.080 or more).
const BAND_COLOUR = Object.fromEntries(['best', 'close', 'error', 'blunder'].map((b) => [b, [`var(--arr-${b})`, `var(--arr-${b}-edge)`]]));      // the names in shared/style.css
function arrowColour() {
  if (!S.preview || !S.res || S.res.kind !== 'checker' || !S.res.plays || !S.res.plays.length) return null;
  const L = ranked(), i = L.findIndex((p) => sameB(p.b, S.preview.after)); if (i < 0) return null;
  if (rvMine(L[i])) return BAND_COLOUR[rvBand(rvRo().c)];          // a rolled-out decision: your play by its stored cost
  return BAND_COLOUR[i === 0 ? 'best' : errBand(L[i].err)];
}
// Costs in a cube verdict line ("(double −0.045)") in the error colours.
const costBands = (t) => String(t || '').replace(/−(\d+\.\d{3})/g, (m, x) => `<span class="ecost ${errBand(+x)}">${m}</span>`);
function landRing() {
  const ac = arrowColour(); if (ac) return ac[0];     // the landing rings match the arrows
  const f = S.palette && (S.colorSwap ? S.palette.light.fill : S.palette.dark.fill), c = f && hexRgb(f);
  if (!c) return 'var(--mark)';
  const w = rgbWord(c); return w === 'Green' || w === 'Teal' ? 'var(--arr-plain)' : 'var(--mark)';
}
const darkName = () => (S.palette && S.palette.dark.name) || 'Blue', lightName = () => (S.palette && S.palette.light.name) || 'White';
const meName = () => (S.colorSwap ? lightName() : darkName()), oppName = () => (S.colorSwap ? darkName() : lightName());
function nameSwap(t) {
  const me = meName(), op = oppName();
  if (me === 'Blue' && op === 'White') return t;
  const m = { blue: me, white: op };
  return t.replace(/(?<![A-Za-z])(Blue|White|blue|white|BLUE|WHITE)(?![A-Za-z])/g, (x) => {
    const v = m[x.toLowerCase()];
    return x === x.toUpperCase() ? v.toUpperCase() : x === x.toLowerCase() ? v.toLowerCase() : v;
  });
}

// ------------------------------------------------------------- dice pad, cube picker, menu
let padFirst = null;
function openDice() { padFirst = null; renderPad(); $('ovDice').classList.add('open'); }
function renderPad() {
  $('diceTitle').textContent = padFirst ? `First die ${padFirst} · tap the second (same die again for doubles)` : 'Tap the first die';
  $('pad').innerHTML = [1, 2, 3, 4, 5, 6].map((v) => `<button class="${padFirst === v ? 'on' : ''}" onclick="padTap(${v})">${dieHtml(v)}</button>`).join('');
}
function padTap(v) { if (!padFirst) { padFirst = v; renderPad(); return; } S.dice = [Math.max(padFirst, v), Math.min(padFirst, v)]; closeOv(); saveState(); render(); }
function openCube() {
  const vals = [2, 4, 8, 16, 32, 64];
  const btn = (owner, v, label) => `<button class="${S.cube.owner === owner && (owner === 0 || S.cube.value === v) ? 'on' : ''}" onclick="S.cube={value:${v},owner:${owner}};openCube();render()">${label}</button>`;
  $('cubepick').innerHTML = `<span class="small">Centred</span>${btn(0, 1, 'Centred')}<span></span><span></span><span></span><span></span><span></span>
    <span class="small">You own</span>${vals.map((v) => btn(1, v, v)).join('')}
    <span class="small">Opp owns</span>${vals.map((v) => btn(2, v, v)).join('')}`;
  $('ovCube').classList.add('open');
}
function openMenu() {
  if (REVIEW) return rvMenu();
  const g = S.game;
  const tog = (on, js) => `<div class="seg" style="width:120px"><button class="${on ? 'on' : ''}" onclick="${js}=true;openMenu();render()">On</button><button class="${!on ? 'on' : ''}" onclick="${js}=false;openMenu();render()">Off</button></div>`;
  const step = (label, key, min, max) => `<div class="field"><span>${label}</span><span class="stepper"><button onclick="S.game.${key}=Math.max(${min},S.game.${key}-1);openMenu();render()">−</button><b style="min-width:22px;text-align:center">${g[key]}</b><button onclick="S.game.${key}=Math.min(${max},S.game.${key}+1);openMenu();render()">+</button></span></div>`;
  const P = S.palette;
  $('menu').innerHTML = `<h3>Settings</h3>
    <div class="mgrid"><section>
    <h4>Game</h4>
    <div class="seg"><button class="${g.type === 'money' ? 'on' : ''}" onclick="S.game.type='money';openMenu();render()">Money game</button><button class="${g.type === 'match' ? 'on' : ''}" onclick="S.game.type='match';openMenu();render()">Match</button></div>
    ${g.type === 'money' ? `<div class="field"><span>Jacoby rule</span>${tog(g.jacoby, 'S.game.jacoby')}</div><div class="field"><span>Beavers</span>${tog(g.beaver, 'S.game.beaver')}</div>`
      : `${step('Match length', 'len', 1, 25)}${step('Your score', 'me', 0, 24)}${step("Opponent's score", 'opp', 0, 24)}<div class="field"><span>Crawford game</span>${tog(g.crawford, 'S.game.crawford')}</div>`}
    ${POS && !RVX.claude ? '' : `<h4>Import a position</h4>
    <div class="row"><button onclick="closeOv();$('impCam').click()">📷 Take a photo</button><button onclick="closeOv();$('impFile').click()">🖼 From gallery</button><button onclick="closeOv();importClipboard()">From clipboard</button></div>${posCam()}
    <div class="field small muted"><span>Import test</span><input type="text" id="impTest" value="${esc(impTestRaw())}" oninput="impTestSet(this.value)" autocomplete="off" spellcheck="false" style="width:220px;padding:4px 6px"></div>`}
    ${P ? `<h4>Checker colours</h4>
    <div class="field"><span><span class="chip" style="background:${P.dark.fill};border:1.5px solid ${edgeOf(hexRgb(P.dark.fill))}"></span> ${esc(P.dark.name)} &nbsp;<span class="chip" style="background:${P.light.fill};border:1.5px solid ${edgeOf(hexRgb(P.light.fill))}"></span> ${esc(P.light.name)} <span class="muted">${P.board ? 'and the board (from the photo)' : '(from the photo)'}</span></span><button onclick="resetColours()">Use my own</button></div>` : ''}
    <h4>Share</h4>
    <div class="row"><button onclick="openExport()">Export (copy the results and XGID)</button></div>
    </section><section>
    <h4>Position</h4>
    <input type="text" id="xgidBox" value="${toXgid()}" onfocus="this.select()">
    <div class="row" style="margin-top:6px"><button onclick="copyX()">Copy XGID</button><button onclick="loadX()">Load XGID from box</button></div>
    <div class="row" style="margin-top:6px"><button onclick="restoreLast()">Last position analysed</button><button onclick="S.board=START.slice();S.dice=null;S.cube={value:1,owner:0};ownColours();closeOv();if(S.mode!=='setup')backToSetup();render()">Starting position</button></div>
    ${SCHEME.html('<h4>Colours</h4>')}
    <div${POS && RVX.pos.only ? ' style="display:none"' : ''}><h4>Engine</h4>
    <div class="field"><span>Workers (cores used)</span><div class="seg" style="width:200px">${[1, 2, 4, 6].map((n) => `<button class="${S.workers === n ? 'on' : ''}" onclick="setWorkers(${n})">${n}</button>`).join('')}</div></div>
    <div class="small muted">4 is fastest on your phone; 6 gained nothing in the speed test.</div>
    <div class="field"><span>Rollout</span><div class="seg" style="width:220px"><button class="${S.roPreset === 'quick' ? 'on' : ''}" onclick="S.roPreset='quick';saveState();openMenu()">Quick (1-ply)</button><button class="${S.roPreset === 'standard' ? 'on' : ''}" onclick="S.roPreset='standard';saveState();openMenu()">Standard (3-ply)</button></div></div>
    <div class="small muted">Quick: 1296 games at 1-ply, about 15 s a play. Standard: 360 games at 3-ply early and 2-ply late (≈ XG Roller++), about 30-45 s.</div></div>
    ${POS && !RVX.claude ? '' : `<h4>Explanations</h4>
    <div class="row"><button onclick="openRules()">Explanation rules &amp; reference positions</button></div>`}
    ${POS ? '' : `<h4>Screen</h4>
    ${document.fullscreenEnabled ? `<div class="row"><button onclick="toggleFull()">${document.fullscreenElement ? 'Exit full screen' : 'Full screen'}</button></div>${fsLastErr ? `<div class="small muted">Last try was refused: ${esc(fsLastErr)}</div>` : ''}`
      : '<div class="small muted">This view doesn\'t allow full screen: the app shows the analyzer in a frame without that permission.</div>'}`}
    </section></div>
    <div class="row" style="margin-top:12px"><button class="primary" onclick="closeOv()">Done</button></div>`;
  $('ovMenu').classList.add('open');
}
async function copyX() { try { await navigator.clipboard.writeText(toXgid()); toast('XGID copied'); } catch (e) { toast('Copy blocked: select the box and copy'); } }
function loadX() { try { fromXgid($('xgidBox').value); if (POS) posXgid(); closeOv(); saveState(); render(); toast('Position loaded'); } catch (e) { toast(e.message); } }
async function setWorkers(n) { if (n === S.workers) return; S.workers = n; S.workersSet = true; saveState(); openMenu(); if (weightsBuf) { await restartPool(); if (engineState !== 'ready') return; if (S.mode === 'results') backToSetup(); toast(`Engine restarted with ${n} worker${n > 1 ? 's' : ''}`); } }
function fsBtn() { return document.fullscreenElement ? `<button class="icon" onclick="toggleFull()" aria-label="Exit full screen" title="Exit full screen" style="font-size:16px;min-width:36px">⤡</button>` : ''; }
let fsLastErr = '';
async function toggleFull() {
  if (document.fullscreenElement) { closeOv(); try { await document.exitFullscreen(); } catch (e) {} return; }
  if (!document.fullscreenEnabled) { closeOv(); toast('This view doesn\'t allow full screen: the app shows the analyzer in a frame without that permission', 5000); return; }
  let p; try { p = document.documentElement.requestFullscreen(); } catch (e) { p = Promise.reject(e); }   // asked first, inside the tap
  closeOv();
  const slow = setTimeout(() => { if (!document.fullscreenElement) toast('Full screen didn\'t start: this view may not allow it', 4000); }, 2500);
  try { await p; clearTimeout(slow); toast('Full screen · tap ⤡ (top right) or swipe back to leave'); }
  catch (e) { clearTimeout(slow); fsLastErr = (e && e.message) || String(e); toast(`Full screen was refused: ${fsLastErr}`, 5000); }
}
function closeOv() { document.querySelectorAll('.ov').forEach((o) => o.classList.remove('open')); }
document.querySelectorAll('.ov').forEach((o) => o.addEventListener('click', (e) => { if (e.target === o) closeOv(); }));
let toastT = 0;
function toast(t, ms = 1800) { const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), ms); }

// ------------------------------------------------------------- engine: worker pool
// (step 7.2) The before-and-after screen (BG Before and After) opens this page, made into BG Play's review page, in a hidden
// frame, and may hand two things over with its request: jobs, the engine work kept from an earlier run of the position
// ({ fp: the engine worker's fingerprint, get(key): the answer kept as JSON text, or undefined; put(key, text) }), and off,
// deep-pass steps switched off for a trial ({ p2: the pay-now test, n2: the next-turn table }). Both stay null here and
// in every other tile (BG Play's hidden pages fill them in from the request), and then
// nothing below changes: no prompt, no step, no timing line.
const SCREEN = { jobs: (RVX && ((RVX.qx && RVX.qx.jobs) || RVX.jobs)) || null, off: (RVX && RVX.qx && RVX.qx.off) || null };
// A job's key for the kept work: the worker's fingerprint, then the message without its transport id as stable JSON
function screenKey(msg) {
  const st = (v, top) => (Array.isArray(v) ? '[' + v.map((y) => st(y)).join(',') + ']' : v && typeof v === 'object'
    ? '{' + Object.keys(v).filter((k) => !(top && k === 'id') && v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + st(v[k])).join(',') + '}' : JSON.stringify(v));
  return String(SCREEN.jobs.fp || '') + '|' + st(msg, true);
}
class Pool {
  constructor(n) { this.n = n; this.workers = []; this.idle = []; this.queue = []; this.cbs = {}; this.seq = 0; this.deaths = 0; this.ready = false; this.dead = false; }
  // One worker, wired up. A worker that dies (fixed 2026-12-01: its job used to wait for ever, and the analysis hung)
  // ends its job as failed, so the analysis says so, and a new worker takes its place (up to 5 in the life of a pool).
  make() {
    const w = RVX && RVX.worker ? RVX.worker() : new Worker('pa-worker.js');
    w.job = 0;                                           // the job it holds (its id)
    w.onmessage = (ev) => {
      const m = ev.data, cb = this.cbs[m.id];
      if (m.progress) { if (cb && cb.onProgress) cb.onProgress(m.progress); return; }
      delete this.cbs[m.id]; if (w.job === m.id) w.job = 0;
      // (S4, item 8b) a worker whose start failed is never idle: it is dropped, so it must hold no job
      const bootFailed = m.id === w.bootId && !m.ok; if (m.id === w.bootId) w.bootId = 0;
      if (w.stale && !bootFailed) { w.stale = false; this.direct(w, { cmd: 'reset' }); if (cb) cb.res(m); return; }          // (fresh, below)
      if (!bootFailed && !this.idle.includes(w)) this.idle.push(w);
      this.pump(); if (cb) cb.res(m);
    };
    w.onerror = w.onmessageerror = (e) => { if (e && e.preventDefault) e.preventDefault(); this.died(w); };
    this.workers.push(w);
    return w;
  }
  async init(weights, manifest) {
    this.weights = weights; this.manifest = manifest;
    const inits = [];
    for (let i = 0; i < this.n; i++) inits.push(this.boot(this.make()));
    const rs = await Promise.all(inits);
    for (const r of rs) if (!r.ok) throw new Error(r.error);
    this.ready = true;
  }
  died(w) {
    if (this.dead || !this.workers.includes(w)) return;
    const id = w.job, cb = id ? this.cbs[id] : null; w.job = 0; if (id) delete this.cbs[id];
    this.drop(w);
    if (this.ready && ++this.deaths <= 5) {
      const nw = this.make();
      this.boot(nw).then((r) => { if (!r.ok) this.drop(nw); });
    }
    if (cb) cb.res({ ok: false, error: 'the engine stopped (one of its workers failed): try again' });
    this.pump();
  }
  // A worker's start: its 'init' job (its id kept, so a failed start never makes it idle).
  boot(w) { const pr = this.direct(w, { cmd: 'init', weights: this.weights.slice(0), manifest: this.manifest }); w.bootId = w.job; return pr; }
  // (S4, item 8b) a worker let go while it holds a job ends that job as failed: nothing waits for ever
  drop(x) {
    try { x.terminate(); } catch (e) { /* gone already */ }
    this.workers = this.workers.filter((y) => y !== x); this.idle = this.idle.filter((y) => y !== x);
    const id = x.job, cb = id ? this.cbs[id] : null; x.job = 0; if (id) delete this.cbs[id];
    if (cb) cb.res({ ok: false, error: 'the engine stopped (one of its workers failed): try again' });
  }
  direct(w, msg) {
    this.idle = this.idle.filter((x) => x !== w);
    return new Promise((res) => { msg.id = ++this.seq; this.cbs[msg.id] = { res }; w.job = msg.id; w.postMessage(msg, msg.weights ? [msg.weights] : []); });
  }
  run(msg, onProgress) {
    const J = SCREEN.jobs;
    if (J) {       // (step 7.2) the screen's kept work: a kept answer is given back with no worker; a new one is computed and kept
      const key = screenKey(msg), kept = J.get(key);
      if (kept != null) return Promise.resolve(JSON.parse(kept));
      return new Promise((res) => { this.queue.push([msg, (m) => { if (m && m.ok) J.put(key, JSON.stringify({ ok: true, result: m.result })); res(m); }, onProgress]); this.pump(); });
    }
    return new Promise((res) => { this.queue.push([msg, res, onProgress]); this.pump(); });
  }
  all(msg) { return Promise.all(this.workers.map((w) => this.direct(w, Object.assign({}, msg)))); }
  // What every copy remembers of its evaluations emptied, as an analysis begins: the free ones now, one that still has a job (the background
  // pass's, for the position before) as soon as it has done it, before it takes another
  fresh() { this.workers.forEach((w) => { w.stale = !this.idle.includes(w); }); return Promise.all(this.idle.slice().map((w) => this.direct(w, { cmd: 'reset' }))); }
  pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.shift(), [msg, res, onProgress] = this.queue.shift();
      msg.id = ++this.seq; this.cbs[msg.id] = { res, onProgress }; w.job = msg.id; w.postMessage(msg);
    }
  }
  busy() { return this.queue.length > 0 || this.idle.length < this.workers.length; }
  terminate() { this.dead = true; this.workers.forEach((w) => w.terminate()); this.queue.forEach(([m, res]) => res({ ok: false, error: 'cancelled' })); this.queue = []; }
}
let pool = null, weightsBuf = null, manifest = null, engineState = 'loading', engineErr = '';
async function loadEngine() {
  try {
    if (POS && RVX.pos.only) { engineState = 'ready'; render(); return; }      // (Play From Position in the offline app: setup only, no engine here)
    if (RVX && RVX.weights && RVX.manifest) { manifest = RVX.manifest; weightsBuf = RVX.weights; await startPool(); return; }   // BG Play's copy
    manifest = await (await fetch('manifest.json')).json();
    const resp = await fetch('weights-bundle.wasm'), total = manifest.total;
    const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
    if (!reader) weightsBuf = await resp.arrayBuffer();
    else {
      const u8 = new Uint8Array(total); let got = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; u8.set(value, got); got += value.length;
        engineErr = `Loading the engine: ${(got / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB`; if (S.mode === 'setup') sideSetup(); }
      weightsBuf = u8.buffer;
    }
    await startPool();
  } catch (e) { engineState = 'error'; engineErr = 'The engine failed to load: ' + (e.message || e); render(); }
}
// Restarts one after another (the review restarts the pool to drop a position's unfinished work when you move on).
let poolChain = Promise.resolve();
function startPool() {
  const run = poolChain.then(() => startPoolNow()); poolChain = run.catch(() => {});
  return run.then((ok) => { if (ok !== false && !RV.started) { RV.started = true; rvLoad(); if (RV.qx) rvQx(); } });   // (S4, item 8d: not after a failed start)
}
async function startPoolNow() {
  if (pool) pool.terminate();
  engineState = 'loading'; engineErr = 'Starting the engine…'; if (S.mode === 'setup') sideSetup();
  const p = new Pool(S.workers);
  // (S4, item 8d) a start that fails ends its workers and says so, with Retry; it used to say "Starting the engine…" for
  // ever, leave its workers running and keep the pool that had been stopped. Returns false then.
  try { await p.init(weightsBuf, manifest); }
  catch (e) {
    p.terminate(); pool = null; engineState = 'error'; engineErr = 'The engine failed to start: ' + ((e && e.message) || e);
    if (S.mode === 'results') { S.mode = 'setup'; S.explain = null; S.preview = null; }
    render(); return false;
  }
  pool = p; engineState = 'ready'; engineErr = ''; render();
  return true;
}
async function restartPool() { gen++; await startPool(); }
function gameG(game, cube) {
  const g = game || S.game, c = cube || S.cube, money = g.type === 'money';
  return { cv: c.value, co: c.owner, jac: money && g.jacoby ? 1 : 0, bea: money && g.beaver ? 1 : 0,
    a1: money ? 0 : g.len - g.me, a2: money ? 0 : g.len - g.opp, cr: !money && g.crawford ? 1 : 0 };
}
async function job(msg, onProgress) { if (!pool) throw new Error('the engine is not running'); const r = await pool.run(msg, onProgress); if (!r.ok) throw new Error(r.error); return r.result; }

// ------------------------------------------------------------- the XG opening book (the BG Opening Trainer's data and rules)
// book.json and alt.json come from the trainer's page, reply-rules.json is its rules.json, t3/*.json its turn-3 files.
// Turn 1: page OJ (money, Jacoby) / ON (money without Jacoby, or a match with someone over 5-away) / O<a>-<b>[C]; plays XG
// floors at -1.000 are left out. Turn 2: the 34 reply pages, used at every score. Turn 3: Open Sage 3-ply, money with
// Jacoby, cube centred, used at every score. Only with the cube centred at 1, as in the trainer.
let BOOK = null, ALT = null, RRULES = null;
BOOK = RVX && RVX.book ? RVX.book : null;   // BG Play's opening book (open, dropped, reply); no turn-3 files
if (RVX && RVX.target === 'tile') fetch('pa/alt.json').then((r) => (r.ok ? r.json() : null)).then((d) => { ALT = d; }).catch(() => {});
if (RVX && RVX.target === 'tile') fetch('pa/reply-rules.json').then((r) => (r.ok ? r.json() : null)).then((d) => { RRULES = d; }).catch(() => {});
const encK = (n, up) => (n === 0 ? '-' : String.fromCharCode((up ? 64 : 96) + n));
function posKey(b) { let s = encK(b[0], false); for (let p = 1; p <= 24; p++) s += b[p] > 0 ? encK(b[p], true) : encK(-b[p], false); return s + encK(b[25], true); }
function keyBoard(k) {
  const v = (ch) => (ch === '-' ? 0 : ch >= 'a' ? ch.charCodeAt(0) - 96 : -(ch.charCodeAt(0) - 64));
  const b = new Array(26).fill(0);
  b[0] = Math.abs(v(k[0])); b[25] = Math.abs(v(k[25]));
  for (let p = 1; p <= 24; p++) b[p] = -v(k[p]);
  return b;
}
function bookSteps(mv) {
  const steps = [];
  for (let tok of mv.replace(/\*/g, '').trim().split(/\s+/)) {
    if (!tok) continue; let rep = 1; const m = tok.match(/^(.+)\((\d)\)$/); if (m) { tok = m[1]; rep = +m[2]; }
    const pts = tok.split('/').map((x) => (x.toLowerCase() === 'bar' ? 25 : x.toLowerCase() === 'off' ? 0 : parseInt(x, 10)));
    for (let r = 0; r < rep; r++) for (let i = 0; i + 1 < pts.length; i++) steps.push([pts[i], pts[i + 1]]);
  }
  return steps;
}
function bookApply(b, mv) {
  const a = b.slice();
  for (const [fr, to] of bookSteps(mv)) { a[fr]--; if (to) { if (a[to] === -1) { a[to] = 0; a[0]++; } a[to]++; } }
  return a;
}
function pageText(page, game) {
  if (page === 'OJ') return 'money with Jacoby';
  if (page === 'ON') return game.type === 'match' ? 'money without Jacoby (the book’s match pages stop at 5-away)' : 'money without Jacoby';
  const m = page.match(/^O(\d)-(\d)(C?)$/);
  return m ? `opener ${m[1]}-away, opponent ${m[2]}-away${m[3] ? ', Crawford' : ''}` : '';
}
function openingPage(game) {
  if (game.type !== 'match') return game.jacoby ? 'OJ' : 'ON';
  const a = game.len - game.me, b = game.len - game.opp;
  if (Math.max(a, b) > 5) return 'ON';
  const craw = game.crawford && (a === 1 || b === 1) && !(a === 1 && b === 1);
  return `O${a}-${b}${craw ? 'C' : ''}`;
}
// The reply study's rule for a reply (turn 2), as the trainer shows it.
function replyRule(page, key, board, plays) {
  const R = RRULES && RRULES[key], v = R && R.p ? R.p[page] : undefined;
  if (v == null) return null;
  if (typeof v === 'number') return R.r[v] ? { l: R.r[v][0], t: R.r[v][1] } : null;
  const [n, head, play, m0] = v, at = posKey(bookApply(board, play)), p = plays.find((x) => posKey(bookApply(board, x.mv)) === at);
  if (p) p.rule = true;
  return { x: { n, head, play, m: p ? p.err : m0 } };
}
function withAltB(A, id, board) {
  const alt = ALT && id ? ALT[id] : null; if (!alt) return A;
  const at = (mv) => posKey(bookApply(board, mv));
  A.alt = alt; A.plays[0].models = ['xg'];
  for (const m of ['sage', 'gnu']) { if (!alt[m]) continue; const k = at(alt[m][0]), p = A.plays.find((x) => at(x.mv) === k); if (p) (p.models = p.models || []).push(m); }
  return A;
}
const rows2plays = (rows) => rows.map(([mv, e]) => ({ mv, eq: e / 10000, err: (rows[0][1] - e) / 10000 }));
// Book data for a checker play, or null. board = Blue's view, Blue on roll.
async function bookLookup(board, dice, cube, game) {
  const key = `${Math.max(...dice)}${Math.min(...dice)}`;
  const hk = RVX && RVX.qx && RVX.qx.rank;
  if (hk && Array.isArray(hk.rows) && hk.rows.length) {
    const rows = JSON.parse(JSON.stringify(hk.rows)), turn = +hk.turn || 3;
    let A = { kind: 'list', turn, page: String(hk.page || ''), plays: rows2plays(rows), level: String(hk.level || ''), src: String(hk.src || 'the tile\'s list'), srcNote: String(hk.srcNote || ''), calib: String(hk.calib || '') };
    rows.forEach((r, i) => { if (turn < 3 && r[2] && r[2] !== 'b') A.plays[i].screen = true; });      // a row the tile rated at 3-ply because the book leaves the play out
    if (turn < 3) { A = withAltB(A, hk.altId ? String(hk.altId) : null, board); if (turn === 2 && hk.page) A.rule = replyRule(String(hk.page), key, board, A.plays); }
    return A;
  }
  if (!BOOK || cube.value !== 1 || cube.owner !== 0) return null;
  if (board.join() === START.join()) {
    if (dice[0] === dice[1]) return null;
    const page = openingPage(game);
    if ((BOOK.dropped[page] || []).includes(key)) return { kind: 'floored', turn: 1, page };
    const rows = (BOOK.open[page] || {})[key]; if (!rows) return null;
    const plays = rows2plays(rows);
    for (const p of plays) if (!BOOK.reply[posKey(flip(bookApply(board, p.mv)))]) p.tag = 'book ends after this play';
    return withAltB({ kind: 'list', turn: 1, page, plays, src: `XG Opening Book, page ${page}`, srcNote: pageText(page, game) + ', XG rollouts' }, page === 'OJ' ? `OJ_${key}` : null, board);
  }
  const entry = BOOK.reply[posKey(board)];
  if (entry) {
    const rows = entry[2][key]; if (!rows) return null;
    const A = withAltB({ kind: 'list', turn: 2, page: entry[0], plays: rows2plays(rows), src: `XG Opening Book, page ${entry[0]}`,
      srcNote: 'replies, money with Jacoby, XG rollouts' + (game.type === 'match' ? '; used at every match score' : '') }, `${entry[0]}_${key}`, board);
    A.rule = replyRule(entry[0], key, board, A.plays);
    return A;
  }
  return null;
}
const sameB = (a, b) => a.every((v, i) => v === b[i]);
// Notes under the ranking, worded as in the trainer.
function bookNotes(r) {
  if (r.bookFloored) return `<p class="booknote">XG's page ${r.bookFloored} values every play of this roll at −1.000: the leader will drop the trailer's double (a free drop), so the play doesn't matter. The ranking is the engine's.</p>`;
  const A = r.book; if (!A) return '';
  let h = `<p class="booknote"><b>${esc(A.src)}</b> · ${esc(A.srcNote)}${A.turn < 3 ? '. Opening moves are never rolled out: these plays were rolled out for the book.' : ''}${A.calib ? ' ' + esc(A.calib) : ''} Plays the ${A.turn < 3 ? 'book doesn’t list' : 'trainer didn’t store'} are costed by the engine against the best${A.turn < 3 ? ' and never below the book’s worst listed play' : ''}.</p>`;
  if (A.rule) {
    if (!A.rule.x) h += `<p class="booknote rule"><b>${esc(A.rule.l)}.</b> ${esc(A.rule.t)}</p>`;
    else { const { n, head, play, m } = A.rule.x, roll = `${S.pos.dice[0]}-${S.pos.dice[1]}`;
      h += `<p class="booknote rule exc"><b>${esc(`${roll} rule ${n}${head ? `: ${head}` : ''}`)}</b>${head && head.includes(play) ? '' : ` (${esc(play)})`}. <b>This is an exception:</b> here ${A.alt ? 'XG’s book' : 'the book'} prefers ${esc(A.plays[0].mv)}${m != null ? `, by ${m.toFixed(3)}${m < 0.005 ? ' (practically a tie)' : ''}` : ''}.</p>`; }
  }
  if (A.alt) {
    const a = A.alt, shown = (m) => { const p = A.plays.find((x) => (x.models || []).includes(m)); return p ? p.mv : a[m][0]; }, parts = [`XG’s book (rollouts): ${esc(A.plays[0].mv)}`];
    if (a.sage) parts.push(`Open Sage, full rollout: ${esc(shown('sage'))}, XG’s play ${a.sage[1].toFixed(3)} lower (±${a.sage[2].toFixed(3)})`);
    if (a.gnu) parts.push(`GNU Backgammon 3-ply (BackgammonDB): ${esc(shown('gnu'))}, XG’s play ${a.gnu[1].toFixed(3)} lower`);
    if (a.sageXg) parts.push(`Open Sage’s full rollout agrees with XG (its next best ${a.sageXg[0].toFixed(3)} lower, ±${a.sageXg[1].toFixed(3)})`);
    h += `<p class="booknote models"><b>The models disagree.</b> ${parts.join('. ')}. The equities and errors above are XG’s.</p>`;
  }
  return h;
}
// Depth label for a ranked play.
const lvTxt = (p, short) => (p.lv === 6 ? (short ? 'book' : 'XG book') : p.lv === 5 ? (short ? `±${p.ro.se.toFixed(3)}` : `rollout ±${(p.ro.se || 0).toFixed(3)}`) : short ? p.lv + 'p' : p.lv + '-ply');

// ------------------------------------------------------------- analysis
let gen = 0;
// The ranking is done: in "Analyze a position" an explanation asked for meanwhile goes on (posFinish)
function rankDone(my) { if (POS) POS.fin = posFinish(my); }
// The background pass. (K40, the user's idea of 17 December 2026) After the ranking the engine goes on with the plays the ranking cut:
// first every listed play without a 3-ply value to 3-ply (the selected one first, then by its last value), then (30 December 2026, the
// user: "any move within .1 of my move, and all moves better than it, to 4-ply") every play whose 3-ply cost is at most BG_NEAR, or my
// play's cost and BG_NEAR more, to 4-ply, the closest first (bgTodo). Several jobs at a time, on free engine copies only, so that no job
// of the pass ever stands in the queue before another's; the 4-ply part leaves some copies free (bgSpare).
// Never in the way: it waits while an explanation is open or anything else has the engine, and the 4-ply part starts only once the
// position has stood for BG_STAND with its ranking up, so that a run of swipes never meets it. A new Analyze, a rollout and the setup
// screen stop it (bgHalt) and do not wait for its jobs: those end on their copies, their results are dropped, and the engine is not
// restarted for them (bgOnly; Pool.fresh). The selected row stays on its play. BG Play's review page and hidden quiz pages run it too.
// (29 December 2026) After a rollout it goes on (bgOn), so that Claude is told the same levels whoever asked for the rollout.
// What it adds is marked on the play (p.bg: the first level that is the pass's, 3 or 4): the plays to roll out are chosen without it
// (mainAt), so that a Medium or High rolls out the same plays however far the pass came.
// (Hand-off chat 4, the user's decision of 18 December 2026: "pass the 3-ply results") Every prompt built from the ranking
// waits for the pass to end (bgWait: Explain, and so Medium, High, Ask and the deep pass, which build on its prompt; BG
// Play's hidden quiz pages in rvQx), so Claude is told the same rows each time. At most BG_CAP ms: then the pass is
// halted and the rows stay as they are (the explanation's timing record says bgCut). While waited for, the pass runs
// with the explanation open (BG.want), and starts no 4-ply job that would not be done in time. A chat has no such limit
// (bridge/bridge.py sets BG_CAP): nobody waits there, and its computer is slow.
// (1 January 2027, the user: "Let highs wait for the 4ply") A Medium, a High or a question goes on with a pass that this limit cut, and waits for its end,
// BG_DEEP ms at most (bgFinish): so every device tells Claude the same rows there. The quick explanation keeps BG_CAP.
const BG = { run: null, want: false, until: 0 };
let BG_CAP = 3000, BG_DEEP = 15000, BG_STAND = 1000;
const BG_NEAR = 0.10, BG_DRAW = 60;
// BG Play's review page (its own script sets these): mine(), the board after the play made in the game; picked(), a row of the list was tapped
const BG_HOST = { mine: null, picked: null };
const bgSleep = (ms) => new Promise((res) => setTimeout(res, ms));
function bgHalt() { if (BG.run) BG.run.stop = true; }
// How many engine copies its 4-ply part leaves free for what the player does next: half (one copy alone: it runs only while an explanation waits
// for it). A job is 0.8 s on a phone, 3 s at worst, and cannot be stopped: with all six copies taken the next position's first list would come up to
// 1.6 s later, with half of them 0.02 s; the pass takes as long for most positions (docs/tests/2026-12-31-more-plays-at-4-ply.md)
const bgSpare = (n) => Math.ceil(n / 2);
// the engine busy with the pass's jobs alone (pool.bg counts them): nothing to restart it for
const bgOnly = () => !!(pool && pool.bg && !pool.queue.length && pool.workers.length - pool.idle.length <= pool.bg);
const bgRolls = () => !!(S.res && S.res.rollout && !S.res.rollout.done);          // (a rollout under way)
const bgFree = () => engineState === 'ready' && pool && (!pool.busy() || bgOnly()) && (!S.explain || BG.want) && S.mode === 'results' && !bgRolls();
// What is left to do: { ply, plays }, in order. Costs at 3-ply against the ranking's best play; my play: the one made in the game (BG
// Play's review), else the selected one, its cost the larger of its 3- and 4-ply cost.
function bgTodo(r) {
  const row = ranked()[S.sel], low = r.plays.filter((p) => p.e3 == null), v = (p) => (p.e2 != null ? p.e2 : p.e1), on = (p) => !!row && p === row.ref;
  if (low.length) return { ply: 3, plays: low.sort((a, b) => on(b) - on(a) || v(b) - v(a)) };
  const top = rankedBare()[0].ref, b = BG_HOST.mine ? BG_HOST.mine() : null, me = (b && r.plays.find((p) => sameB(p.b, b))) || (row && row.ref) || top;
  const cost = (p) => top.e3 - p.e3, mine = Math.max(cost(me), me.e4 != null && top.e4 != null ? top.e4 - me.e4 : 0), lim = Math.max(BG_NEAR, mine + BG_NEAR) + 1e-9;
  return { ply: 4, plays: r.plays.filter((p) => p.e4 == null && cost(p) <= lim).sort((a, b2) => cost(a) - cost(b2)) };
}
async function bgDeepen(my, board, g) {
  const st = { n4: 0, ms4: 0 }, run = { my, stop: false, low: true, over: false, wake: () => {} };          // low: at its 3-ply part; over: nothing more in the time an explanation gives it
  if (BG.run) BG.run.stop = true;
  BG.run = run;
  const t0 = performance.now(), res = S.res, on = new Set(), got = []; let going = 0, bad = false, drawn = 0;          // on: the plays being worked on; got: answers not in the list yet
  const live = () => !run.stop && my === gen && S.res === res && res.run === my && !bgRolls();
  const nap = (ms) => Promise.race([new Promise((ok) => { run.wake = ok; }), bgSleep(ms)]);
  const start = (p, ply) => {
    const at = pool, t1 = performance.now(); at.bg = (at.bg || 0) + 1; on.add(p); going++;
    job({ cmd: 'eval', board, cand: p.b, ply, g }).catch(() => null).then((r) => {
      at.bg--; going--; if (!r) bad = true; else { got.push([p, ply, r]); if (ply === 4) st.ms4 += performance.now() - t1; }
      run.wake();
    });
  };
  // the answers into the list, several at once: the values and the drawing together, so that a tapped row is the row that was seen
  const put = () => {
    const now = (ranked()[S.sel] || {}).name, read = !!(S.explain && S.explain.deep && S.explain.deep.length);          // read: a Medium or High runs here, and its page is being read
    for (const [p, ply, r] of got.splice(0)) { p['e' + ply] = r.e; p['p' + ply] = r.p; p.bg = p.bg || ply; on.delete(p); if (ply === 4) st.n4++; }
    const el = document.querySelector('#side .list'), top = el ? el.scrollTop : 0;
    selKeep(now); drawn = performance.now(); if (read) return; pickPreview(); render();
    const el2 = document.querySelector('#side .list'); if (el2 && top) el2.scrollTop = top;     // the list keeps its scroll
  };
  // may a 4-ply job start now? With an explanation waiting: only one that will be done in time (by the last ones' time, at first the ranking's own)
  const ms4 = () => (st.n4 ? st.ms4 / st.n4 : res.ms4 || 0);
  const may = () => (BG.want ? performance.now() + ms4() <= BG.until : performance.now() - t0 >= BG_STAND);
  try {
    while (live()) {
      if (got.length && (!going || performance.now() - drawn >= BG_DRAW)) { put(); continue; }
      const { ply, plays } = bgTodo(res), next = plays.filter((p) => !on.has(p)); run.low = ply === 3;
      if (!plays.length || (bad && !going)) break;
      const ok = !bad && bgFree() && (ply === 3 || may()), spare = ply === 4 && !BG.want ? bgSpare(pool.workers.length) : 0;
      if (ok) for (const p of next) { if (pool.queue.length || pool.idle.length <= spare) break; start(p, ply); }
      else if (BG.want && !bad && ply === 4 && !going && bgFree()) run.over = true;                          // (nothing more in the time that is left)
      await nap(got.length ? BG_DRAW : ply === 4 && !BG.want && performance.now() - t0 < BG_STAND ? BG_STAND - (performance.now() - t0) + 1 : 300);
    }
  } finally { if (BG.run === run) BG.run = null; }
}
const bgLive = () => !!(BG.run && !BG.run.stop && BG.run.my === gen);
// The pass (again) on a ranking that has something left for it: a decision opened again, after a rollout or an explanation, another row selected
function bgOn(r) {
  if (!r || S.res !== r || r.kind !== 'checker' || !r.done || r.book || r.frozen || r.plays.length < 2 || S.mode !== 'results' || bgRolls()) return;
  if (bgLive() && r.run === gen) return BG.run.wake();
  if (bgTodo(r).plays.length) { r.run = gen; bgDeepen(gen, S.pos.board, S.pos.g); }
}
// A row of the list tapped: my play may be another now, and with it what is worth 4-ply
function rowPick(i) { if (BG_HOST.picked) BG_HOST.picked(); S.sel = i; pickPreview(); render(); bgOn(S.res); }
// Waits for the pass to end, BG_CAP ms at most; then halts it (the jobs running are let finish and their results dropped).
// null when there was no pass to wait for (a cube decision, the book, nothing left for it, the pass already over).
async function bgWait(cap = BG_CAP) {
  if (!bgLive()) return null;
  const t0 = performance.now(), run = BG.run; BG.want = true; BG.until = t0 + cap; run.wake();
  try { while (bgLive() && !run.over && performance.now() - t0 < cap) await bgSleep(25); } finally { BG.want = false; }
  const cut = bgLive(); if (cut) BG.run.stop = true;
  return { s: Math.round((performance.now() - t0) / 10) / 100, cut };
}
// What is left of the pass, for a Medium, a High or a question: gone on with where it was cut or stands still, and waited for. null: nothing was left.
async function bgFinish(r, say) {
  bgOn(r); if (!bgLive()) return null;
  if (say) say(); const w = await bgWait(Math.max(BG_CAP, BG_DEEP)); return w;
}
const LEVELS = [{ ply: 2, keep: 16, margin: 0.20 }, { ply: 3, keep: 8, margin: 0.12 }];
async function analyze() {
  if (engineState !== 'ready') return;
  bgHalt();                                           // the background pass's jobs end by themselves, on their copies: no wait and no engine restart for them
  if (pool.busy() && !bgOnly()) { await restartPool(); if (engineState !== 'ready') return; }
  const my = ++gen, g = gameG(), t0 = performance.now();
  impAnalyzed();                                      // an import's record, when still open (U6)
  S.mode = 'results'; S.sel = 0; S.explain = (POS && POS.hold) || null; S.preview = null;
  S.pos = { board: S.board.slice(), dice: S.decision === 'checker' && S.dice ? S.dice.slice() : null, cube: { ...S.cube }, game: { ...S.game }, g };
  S.res = { kind: S.decision === 'checker' ? 'checker' : 'cube', depth: 0, t: [], plays: [], levels: {}, rollout: null, run: my };
  saveState(); saveLast(); saveLastLook(); render();
  await pool.fresh();
  try {
    if (S.decision === 'checker') await analyzeChecker(my, g, t0); else await analyzeCube(my, g, t0);
  } catch (e) { if (my === gen) { S.res && (S.res.error = e.message); render(); } }
}
async function analyzeChecker(my, g, t0) {
  const [d1, d2] = S.dice, board = S.board.slice();
  S.res = { kind: 'checker', depth: 0, t: [], pending: 0, plays: [], rollout: null, run: my };
  const ms = await job({ cmd: 'moves', board, d1, d2, g });
  if (my !== gen) return;
  S.res.plays = ms.map((m) => ({ b: m.b, name: m.name, e1: m.e, p1: m.p }));
  const bk = await bookLookup(board, [d1, d2], S.cube, S.game).catch(() => null);
  if (my !== gen) return;
  if (bk && bk.kind === 'floored') S.res.bookFloored = bk.page;
  else if (bk) {   // tie each listed play to the engine's play with the same result; drop the book if one doesn't match
    bk.plays.forEach((x) => { const nb = bookApply(board, x.mv); x.ref = S.res.plays.find((p) => sameB(p.b, nb)); });
    if (bk.plays.every((x) => x.ref)) S.res.book = bk;
  }
  S.res.depth = 1; S.res.t[0] = performance.now() - t0; pickPreview(); render();
  if (S.res.plays.length < 2) { S.res.depth = 4; S.res.done = true; render(); rankDone(my); return; }
  const evalAll = (cands, ply) => Promise.all(cands.map((c) => job({ cmd: 'eval', board, cand: c.b, ply, g }).then((r) => {
    if (my !== gen) return; c['e' + ply] = r.e; c['p' + ply] = r.p; render();
  })));
  let cur = S.res.plays.slice(), key = 'e1';
  for (const L of LEVELS) {
    const best = cur[0][key];
    const cands = cur.filter((c, i) => i < 2 || best - c[key] <= L.margin).slice(0, L.keep);
    rvForce(cands);   // the play made in the game is valued at every depth
    await evalAll(cands, L.ply); if (my !== gen) return;
    key = 'e' + L.ply; cur = cands.sort((a, b) => b[key] - a[key]);
    S.res.depth = L.ply; S.res.t[L.ply - 1] = performance.now() - t0; pickPreview(); render();
  }
  // Book positions stop here, as the trainer: turns 1-2 are the book's rollouts, turn 3 is the stored 3-ply list.
  if (S.res.book) { S.res.done = true; pickPreview(); render(); rankDone(my); return; }
  // 4-ply: the best four first, then every other play that reached 3-ply.
  const first = cur.slice(0, 4), rest = cur.slice(4);
  S.res.pending = rest.length;
  const t3 = performance.now(); await evalAll(first, 4); if (my !== gen) return;
  S.res.ms4 = (performance.now() - t3) / Math.ceil(first.length / Math.max(1, pool.workers.length));      // about one 4-ply job (bgDeepen's guess)
  S.res.depth = 4; S.res.t[3] = S.res.t4 = performance.now() - t0; pickPreview(); render();
  if (rest.length) { await evalAll(rest, 4); if (my !== gen) return; }
  S.res.pending = 0; S.res.done = true; S.res.t[3] = performance.now() - t0; pickPreview(); render();
  rankDone(my);
  bgDeepen(my, board, g);                             // (K40) the plays the ranking cut, in the background
}
async function analyzeCube(my, g, t0) {
  const board = S.board.slice();
  S.res = { kind: 'cube', depth: 0, t: [], levels: {}, rollout: null, run: my };
  const got = (ply, r) => { if (my !== gen) return; S.res.levels[ply] = r; S.res.depth = Math.max(...Object.keys(S.res.levels).map(Number)); S.res.t[ply - 1] = performance.now() - t0; render(); };
  const p34 = [3, 4].map((ply) => job({ cmd: 'cube', board, ply, g }).then((r) => got(ply, r)));
  got(1, await job({ cmd: 'cube', board, ply: 1, g }));
  got(2, await job({ cmd: 'cube', board, ply: 2, g }));
  await Promise.all(p34); if (my !== gen) return;
  S.res.done = true; render(); rankDone(my);
}
// Ranking: each play at its deepest depth; errors against the leader at the play's own depth.
// The book's ranking (exactly the trainer's numbers), then the plays it doesn't list: the engine's cost against the book's
// best play at the deepest depth both have (3-ply at most), never below the book's worst listed play.
function bookRanked(r) {
  const A = r.book, worst = A.plays[A.plays.length - 1].err, best = A.plays[0];
  const deep = (p) => [3, 2, 1].find((k) => p['e' + k] != null);
  const out = A.plays.map((x) => { const p = x.ref, lv = A.turn < 3 && !x.screen ? 6 : 3;
    return { ...p, ref: p, lv, own: x.eq, e: x.eq, err: x.err, probs: p['p' + deep(p)] || p.p1, book: x, unlisted: !!x.screen }; });
  const listed = new Set(A.plays.map((x) => x.ref));
  const rest = r.plays.filter((p) => !listed.has(p)).map((p) => {
    const lv = [3, 2, 1].find((k) => p['e' + k] != null && best.ref['e' + k] != null);
    const cost = Math.max(worst, best.ref['e' + lv] - p['e' + lv]);
    return { ...p, ref: p, lv, own: best.eq - cost, e: best.eq - cost, err: cost, probs: p['p' + lv] || p.p1, unlisted: true };
  }).sort((a, b) => a.err - b.err);
  return out.concat(rest);
}
function ranked() {
  const r = S.res; if (!r || r.kind !== 'checker' || !r.plays.length) return [];
  if (r.frozen) return r.plays;                       // (positions) a kept ranking, as it was shown
  if (r.book && !r.plays.some((p) => p.ro)) return bookRanked(r);
  return rankRows(r.plays, 5);
}
// A play's value at a level as the main ranking has it: nothing the background pass added
const mainAt = (p, k) => (p.bg && k >= p.bg ? null : p['e' + k]);
// the engine's levels alone (top 4), or a rollout above them (5): shared/rolls.js, ROLLOUT.order. at: how a level is read (mainAt), or all of them
const rankRows = (plays, top, at = (p, k) => p['e' + k]) => ROLLOUT.order(plays, (p, k) => (k === 5 ? (p.ro ? p.ro.e : null) : at(p, k)), top)
  .map(({ p, lv, own, err, e }) => ({ ...p, ref: p, lv, own, probs: lv === 5 ? p.ro.p : p['p' + lv] || p.p1, err, e }));
// The ranking as it is without any rollout, whatever has been rolled out: the book's or a stored third-roll list, else the engine's levels,
// without what the background pass added. What is rolled out goes by it, and what a Medium or High says of the order before the rollout.
// top 5: the same with the rollouts above it, for the second round (ROLLOUT.second).
function rankedBare(top = 4) { const r = S.res; return !r || r.kind !== 'checker' || !r.plays.length ? [] : r.book && top < 5 ? bookRanked(r) : rankRows(r.plays, top, mainAt); }
// (K34) the selected row stays on its play when the ranking changes under it (a rollout, the background pass of K40)
function selKeep(name) { if (!name) return; const i = ranked().findIndex((p) => p.name === name); if (i >= 0) S.sel = i; }
function pickPreview() { if (S.rvItem && RV.follow) rvSync(); const r = ranked()[S.sel]; S.preview = r ? { after: r.b, name: r.name } : null; }
function backToSetup() { if (REVIEW) { rvReload(); return; } if (POS) posKeepRank(true); gen++; S.mode = 'setup'; S.preview = null; S.explain = null; if (pool && pool.busy() && !bgOnly()) restartPool(); render(); }
const eqs = (e) => (e >= 0 ? '+' : '−') + Math.abs(e).toFixed(3);
const pct = (x) => (100 * x).toFixed(1) + '%';
const fmtT = (t) => (t == null ? '' : t < 1000 ? ` · ${Math.round(t)} ms` : ` · ${(t / 1000).toFixed(1)} s`);
function statusLine() {
  const r = S.res;
  if (r.frozen) return posStatus(r);
  if (r.waiting) return `<div class="status"><span class="run">Starting…</span></div>`;
  if (!r.depth && !r.done && !r.error) return `<div class="status"><span class="run">Analysing…</span></div>`;   // not "No legal play" before the plays are listed
  if (r.error) return `<div class="status" style="color:var(--bad)">${r.error}</div>`;
  if (r.rollout && !r.rollout.done) return `<div class="status"><span class="run">Rolling out…</span></div>`;
  if (r.rollout && r.rollout.done) return `<div class="status"><b>✓ Rollout</b> · ${r.rollout.label}</div>`;
  if (r.kind === 'checker' && r.plays.length < 2) return `<div class="status"><b>${r.plays.length ? 'Only one legal play' : 'No legal play'}</b></div>`;
  if (r.book) return `<div class="status"><b>✓ ${r.book.turn < 3 ? 'XG opening book' : 'Stored 3-ply (as the trainer)'}</b>${r.done ? '' : ' · <span class="run">costing the other plays…</span>'}</div>`;
  if (r.done) return `<div class="status"><b>✓ 4-ply</b>${fmtT(r.t[3])}</div>`;
  if (r.depth >= 4) return `<div class="status"><b>✓ 4-ply top 4</b> · <span class="run">4-ply for the rest…</span></div>`;
  return `<div class="status"><b>✓ ${r.depth}-ply</b>${fmtT(r.t[r.depth - 1])} · <span class="run">${r.depth + 1}-ply…</span></div>`;
}
function probTable(P, when) {
  const f = (x) => (100 * x).toFixed(1);
  return `<table class="pt"><tr><th>${when}</th><th>Win</th><th>Gammon</th><th>Backgammon</th></tr>
    <tr class="me"><td><span class="chip me"></span>${rvWho(1)}</td><td>${f(P[0])}%</td><td>${f(P[1])}%</td><td>${f(P[2])}%</td></tr>
    <tr class="op"><td><span class="chip opp"></span>${rvWho(2)}</td><td>${f(1 - P[0])}%</td><td>${f(P[3])}%</td><td>${f(P[4])}%</td></tr></table>`;
}
function cubeVerdict(L, cube, game) {
  // Equities from the doubler's side, per unit of the current cube (+1 = opponent passes).
  const owned = cube.owner === 1, d = owned ? 'redouble' : 'double', D = owned ? 'Redouble' : 'Double';
  if (REVIEW && cube.owner !== 2 && game.type === 'match' && game.crawford) return { title: 'Crawford game: no doubling', rows: [['No double', L.equity_nd, true]], you: `can't double`, youCost: '', opp: '—', oppCost: '' };
  if (cube.owner === 2) return { title: `${rvWho(2)} ${rvWho(2) === 'You' ? 'own' : 'owns'} the cube`, rows: [['No double', L.equity_nd, true]], you: `can't double`, youCost: '', opp: '—', oppCost: '' };
  const nd = L.equity_nd, dp = L.equity_dp;
  const take = L.is_beaver ? L.equity_dt / 2 : L.equity_dt;      // the engine reports D/B in equity_dt when the opponent should beaver
  const beaverOK = game.type === 'money' && game.beaver;        // beavers apply to redoubles too
  const answers = [['take', take], ['pass', dp]]; if (beaverOK) answers.push(['beaver', 2 * take]);
  const resp = answers.reduce((a, b) => (b[1] < a[1] ? b : a));
  const doubled = resp[1], best = Math.max(nd, doubled);
  let title, you, youCost;
  // Cashing a game that is won anyway (no double = double/pass) is shown as Double, pass.
  if (doubled > nd + 1e-9 || (resp[0] === 'pass' && doubled >= nd - 1e-9)) { title = `${D}, ${resp[0]}`; you = D; youCost = ` (no ${d} −${(doubled - nd).toFixed(3)})`; }
  else if (nd > dp && resp[0] === 'pass') { title = `Too good to ${d}, pass`; you = 'Play on for the gammon'; youCost = ` (cashing −${(nd - doubled).toFixed(3)})`; }
  else { title = `No ${d}, ${resp[0]}`; you = `No ${d}`; youCost = ` (${d} −${(nd - doubled).toFixed(3)})`; }
  const opp = resp[0][0].toUpperCase() + resp[0].slice(1);
  const oppCost = ' (' + answers.filter((a) => a !== resp).map(([n, e]) => `${n} −${(e - doubled).toFixed(3)}`).join(', ') + ')';
  const rows = [[`No ${d}`, nd, best === nd], [`${D}, take`, take, best === doubled && resp[0] === 'take'], [`${D}, pass`, dp, best === doubled && resp[0] === 'pass']];
  if (beaverOK && resp[0] === 'beaver') rows.push([`${D}, beaver`, 2 * take, best === doubled]);
  return { title, rows, you, youCost, opp, oppCost };
}
function cubeLevel() {
  const r = S.res;
  if (r.rollout && r.rollout.done) return r.rollout.L;
  return r.levels[r.depth];
}

// ------------------------------------------------------------- rollouts (on the phone)
// ---- shared/rolls.js: the one rollout routine. Change it in shared/rolls.js only, then: python3 tools/build.py --write
// Which plays of a decision are rolled out, with what settings, what the engine is asked, and what comes of a cube's four parts (the
// user's design of 28 December 2026: docs/specs/2026-12-28-best-result-kept.md). It reads nothing of the page it is in: the plays, the
// settings and the engine's answers are arguments. A setting's n and cubeN can be made smaller (tests).
const ROLLOUT = (() => {
  const NEAR = 0.08, FIRST = 8, MOST = 12, PARTS = 4, ENGINE_V = '2.1.20261122.2';
  // The ladder, the weakest first. A result on a higher rung takes the place of one on a lower rung, for the whole decision: two rungs
  // never stand in one ranking.
  const quick = { preset: 1, n: 1296, cubeN: 1296, label: '1-ply, truncated at 5 moves, 1296 games', cubeLabel: '1-ply, truncated at 5 moves, 1296 games' };
  const standard = { preset: 3, n: 360, cubeN: 432, label: '3-ply/2-ply, truncated at 7 moves, 360 games (≈ XG Roller++)', cubeLabel: '3-ply/2-ply, truncated at 7 moves, 432 games (≈ XG Roller++)' };
  const LADDER = [quick, standard], rung = (preset) => LADDER.findIndex((P) => P.preset === preset);
  // may a Medium or High rest on this result? Standard or better, and by this engine build (eng: the build a kept result names; none: made here)
  const takes = (preset, eng) => rung(preset) >= rung(standard.preset) && (!eng || eng === ENGINE_V);
  // What the engine is asked. A play: every play of the decision with the same seed, so that they all meet the same dice. A cube decision:
  // four parts, each with dice of its own, whatever the number of workers (a computer with two used to make two parts, and so other dice).
  const play = (post, P, g) => ({ cmd: 'rollPlay', post, preset: P.preset, n: P.n, seed: 1, g });
  const partOf = (P) => Math.round(P.cubeN / PARTS / 36) * 36 || 36, cubeGames = (P) => PARTS * partOf(P);
  const cube = (board, P, g) => Array.from({ length: PARTS }, (_, i) => ({ cmd: 'rollCube', board, preset: P.preset, n: partOf(P), seed: 1 + i * 7919, g }));
  // The figures as they are kept (B2 of the design: whole numbers in the store): equities and chances to a millionth, a standard error to a
  // hundred-thousandth. An engine's answer is rounded as it comes in, so what is worked out from it now and from what was kept is the same.
  const six = (x) => Math.round(x * 1e6) / 1e6, five = (x) => Math.round(x * 1e5) / 1e5;
  const got = (o) => ({ e: six(o.e), se: five(o.se || 0), p: (o.p || []).map(six) });
  // A cube decision from its parts, as the engine gives one at a ply: the doubler's equities and chances, with the standard errors. A take
  // worth less than nothing to the doubler is beavered where beavers are played (money, the cube not the other side's): equity_dt is then
  // the beavered value.
  function cubeOf(out, g) {
    const mean = (f) => out.reduce((a, o) => a + f(o), 0) / out.length, se = (k) => Math.sqrt(out.reduce((a, o) => a + o[k] * o[k], 0)) / out.length;
    const nd = six(mean((o) => o.nd)), dt = six(mean((o) => o.dt)), beaver = !g.a1 && !!g.bea && g.co !== 2 && dt < 0;
    return { equity_nd: nd, equity_dt: beaver ? 2 * dt : dt, equity_dp: 1, is_beaver: beaver, probs: [0, 1, 2, 3, 4].map((i) => six(mean((o) => o.p[i]))), nd_se: five(se('nd_se')), dt_se: five(se('dt_se')) };
  }
  // The ranking: each play at its deepest level, its cost taken against the best play's value at that same level, the deeper level first.
  // at(play, level): its value there, or null; top: the deepest level (4: plies only, 5: a rollout as well). Rows { p, lv, own, err, e }.
  function order(plays, at, top) {
    const L = Array.from({ length: top }, (_, i) => top - i), rows = plays.map((p) => { const lv = L.find((k) => at(p, k) != null) || 1; return { p, lv, own: at(p, lv) }; });
    const deep = Math.max(...rows.map((x) => x.lv)), lead = rows.filter((x) => x.lv === deep).sort((a, b) => b.own - a.own)[0];
    for (const x of rows) {          // (the best play need not have a value at every level: then the deepest one both have)
      const k = at(lead.p, x.lv) != null ? x.lv : L.find((j) => at(lead.p, j) != null && at(x.p, j) != null);
      x.err = at(lead.p, k) - at(x.p, k); x.e = lead.own - x.err;
    }
    return rows.sort((a, b) => b.lv - a.lv || a.err - b.err);
  }
  // Which plays. Both rules read a ranking, the best first, err: what each play costs. First round: from the ranking WITHOUT any rollout
  // (so that a decision partly rolled out before leads to the same plays): the best one, those that have to be in (must: the play asked
  // about, the play compared with it), and every other within NEAR; FIRST at most, but one that has to be in is never dropped for that.
  function first(rows, must) {
    const need = rows.filter((x, i) => !i || must(x)), near = rows.filter((x) => !need.includes(x) && x.err <= NEAR).slice(0, Math.max(0, FIRST - need.length));
    return rows.filter((x) => need.includes(x) || near.includes(x));
  }
  // Second round: from the ranking with the first round's results: one not rolled out (rolled: is it?) that now lands within NEAR of the
  // rolled-out best; MOST in all, n of them the first round's.
  const second = (rows, rolled, n) => rows.filter((x) => !rolled(x) && x.err <= NEAR).slice(0, Math.max(0, MOST - n));
  // ---- what is kept of a decision (the collection `rolls`; progress.js), small: '<play>|equity|error|its five chances; ...', the best first (a
  // play another set of rolls added names it at the end); a cube 'no double|double/take|double/pass|beaver|error|error|the doubler's chances'
  const kindOf = (preset) => (preset === quick.preset ? 'quick' : 'standard'), presetOf = (kind) => (kind === 'quick' ? quick.preset : standard.preset), millions = (L) => L.map((x) => Math.round(x * 1e6)).join(' ');
  const packPlays = (rows, set) => rows.slice().sort((a, b) => b.e - a.e).map((r) => [r.n, Math.round(r.e * 1e6), Math.round((r.se || 0) * 1e5), millions(r.p || []), ...(r.s && r.s !== set ? [r.s] : [])].join('|')).join('; ');
  const nums = (t) => (t ? String(t).split(' ').map((x) => +x / 1e6) : []);
  const unpackPlays = (t, set) => String(t || '').split('; ').filter(Boolean).map((x) => { const [n, e, se, p, s] = x.split('|'); return { n, e: +e / 1e6, se: +se / 1e5, p: nums(p), s: s || set }; });
  const packCube = (L) => [Math.round(L.equity_nd * 1e6), Math.round(L.equity_dt * 1e6), Math.round(L.equity_dp * 1e6), L.is_beaver ? 1 : 0, Math.round((L.nd_se || 0) * 1e5), Math.round((L.dt_se || 0) * 1e5), millions(L.probs || [])].join('|');
  const unpackCube = (t) => { const [nd, dt, dp, bv, a, b, p] = String(t).split('|'); return { equity_nd: +nd / 1e6, equity_dt: +dt / 1e6, equity_dp: +dp / 1e6, is_beaver: bv === '1', probs: nums(p), nd_se: +a / 1e5, dt_se: +b / 1e5 }; };
  // May set b's results stand in the place of a's for a decision? 'new': all of them (a better kind; the same kind by a newer engine build);
  // 'add': the plays a lacks; '': no (Quick never touches Standard)
  const older = (a, b) => { const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };
  const over = (a, b) => (!a ? 'new' : rung(presetOf(b.kind)) !== rung(presetOf(a.kind)) ? (rung(presetOf(b.kind)) > rung(presetOf(a.kind)) ? 'new' : '') : older(a.engine, b.engine) ? 'new' : a.engine === b.engine ? 'add' : '');
  // The engine builds before 2.1.20261122.2 rolled two things out wrongly in a match (FIXED names the first that does not): every cube decision
  // (its result was in match-winning chances, read as equities), and whatever stands at such a score: a gammon with the cube as it stands
  // wins the match for a side and a single game does not (the wrong dice luck was taken off); a cube decision, with the cube turned as well.
  // a1, a2: the points each side needs; v: the cube
  const FIXED = '2.1.20261122.2', luck = (a1, a2, v, cube) => a1 > 0 && a2 > 0 && (cube ? [v, 2 * v] : [v]).some((w) => [a1, a2].some((a) => w < a && a <= 2 * w));
  return { quick, standard, got, kindOf, presetOf, packPlays, unpackPlays, packCube, unpackCube, over, older, FIXED, luck, takes, play, cube, cubeGames, cubeOf, order, first, second, ENGINE_V };
})();
// ---- end of shared/rolls.js
const RO_PRESETS = { quick: ROLLOUT.quick, standard: ROLLOUT.standard };
// What BG Play's review page does otherwise with "Roll out" (its own script sets these; on this page all stay null): ready() before one,
// false: none; away(): a computer that takes it, { job } in place of this engine; names(away): the plays, where a phone or a rollout
// found again named them; kept(by, name): after one ('hand'; name: the computer that made it) and after a Medium's or High's ('explanation'); have(r):
// before a Medium's or High's, what is kept of the decision is put in; bar(r): the panel's lines while a computer has it.
const RO_HOST = { ready: null, away: null, names: null, kept: null, have: null, bar: null };
// (23 December 2026) A rollout always uses the same dice (its seed), so a second one at the same setting gives the same
// figures: what has been rolled out says "Rolled out" (p: the selected play; a cube decision needs none), never "Roll out
// again". A play that was not among those rolled out, or another setting (More: Quick or Standard), can still be rolled out.
// (29 December 2026) the ladder: where a decision is rolled out at Standard by this engine build, Quick is no longer offered for it, and one more
// play is rolled out at Standard too, whatever the menu says: two settings never stand in one ranking
const roAt = (r) => (r.kind === 'checker' ? r.plays.some((p) => p.roPreset === ROLLOUT.standard.preset && roGood(p)) : !!(r.rollout && r.rollout.done && ROLLOUT.takes(r.rollout.preset, r.rollout.eng))) ? RO_PRESETS.standard : RO_PRESETS[S.roPreset];
const roDone = (r, p) => { const n = roAt(r).preset, on = (preset, eng) => preset === n && (!eng || eng === ROLLOUT.ENGINE_V); return r.kind === 'checker' ? !!(p && p.ro && on(p.roPreset, p.ro.eng)) : !!(r.rollout && r.rollout.done && on(r.rollout.preset, r.rollout.eng)); };
const roBtn = (r, p, off) => (roDone(r, p) ? `<button style="flex:1.3" disabled title="Rolled out already: the same dice would give the same figures">Rolled out</button>`
  : `<button style="flex:1.3" ${off ? 'disabled' : ''} onclick="startRollout()">Roll out</button>`);
async function startRollout() {
  if (RO_HOST.ready && !(await RO_HOST.ready())) return;
  const at = gen; await bgHalt();                     // (K40) the background pass stops; its jobs end by themselves, the rollout takes the copies as they come free
  if (gen !== at) return;                             // (29 December 2026) the decision was left meanwhile: no rollout
  const r = S.res, g = S.pos.g, P = roAt(r), cube = r.kind !== 'checker', selName = cube ? '' : (ranked()[S.sel] || {}).name;
  // (23 December 2026) `my` is read after the restart: restartPool raises gen, so with a busy pool every result was
  // dropped and the panel said "Rolling out" for ever. Anything else that raised gen meanwhile (the user left): no rollout.
  let my = gen; const away = RO_HOST.away ? RO_HOST.away() : null, run = away ? away.job : job;
  if (!away && (!pool || (pool.busy() && !bgOnly()))) { await restartPool(); if (engineState !== 'ready' || gen !== my + 1) return; my = gen; }
  const t0 = performance.now(), had = r.rollout && r.rollout.done && r.rollout.preset === P.preset ? r.rollout : null;
  r.rollout = { done: false, prog: {}, label: cube ? P.cubeLabel : P.label, preset: P.preset, had, ...(away ? { away } : {}) };      // had: the rollout this one adds a play to (Cancel goes back to it)
  render();
  const tick = () => { if (my === gen) { const el = $('roProg'); if (el) { const v = Object.values(r.rollout.prog); const f = v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; el.style.width = (100 * f).toFixed(1) + '%'; } } };
  const far = (i) => ([d, t]) => { r.rollout.prog[i] = d / t; tick(); }, secs = () => (performance.now() - t0) / 1000;
  try {
    if (!cube) {
      // (29 December 2026) the plays a Medium or High would roll out, by the same two rounds (until then the four best and the selected one);
      // Quick, a first look, in one round
      const names = RO_HOST.names ? RO_HOST.names(away) : null, pick = names ? ranked().filter((x) => names.includes(x.name)) : roFirst(rankedBare(), selName); let n = 0;
      const round = (L) => Promise.all(L.filter((x) => !roDone(r, x)).map((x) => { const i = n++; return run(ROLLOUT.play(x.b, P, g), far(i))      // (rolled out already at this setting: the same figures, not run again)
        .then((res) => { if (my !== gen) return; x.ref.ro = ROLLOUT.got(res); x.ref.roPreset = P.preset; r.rollout.prog[i] = 1; tick(); }); }));
      await round(pick); if (my !== gen) return;
      if (P === RO_PRESETS.standard) { await round(ROLLOUT.second(rankedBare(5), (x) => roDone(r, x), pick.length)); if (my !== gen) return; roRound(r, P, [], []); }          // (what stood there at Quick, or from another engine build, goes)
      Object.assign(r.rollout, { done: true, secs: secs() }); r.rollout.label += ` · ${r.rollout.secs.toFixed(0)} s`;
    } else {
      const out = await Promise.all(ROLLOUT.cube(S.pos.board, P, g).map((m, i) => run(m, far(i))));
      if (my !== gen) return;
      Object.assign(r.rollout, roCube(P, out, g, secs()));
    }
    selKeep(selName); pickPreview(); render();          // (K34) the selected row stays on its play
    if (RO_HOST.kept) RO_HOST.kept('hand', away ? away.name : '');
    bgOn(r);
  } catch (e) { if (my === gen) { r.rollout = null; toast('Rollout stopped'); render(); } }
}
// A cube decision's rollout, as the decision holds it (S.res.rollout), from its four parts
function roCube(P, out, g, secs) {
  const L = ROLLOUT.cubeOf(out, g);
  return { done: true, prog: {}, label: `${P.cubeLabel} · ±${Math.max(L.nd_se, L.dt_se).toFixed(3)} · ${secs.toFixed(0)} s`, preset: P.preset, L, secs };
}
// (29 December 2026) A Medium's or High's round of rollouts put into the decision, all at once: no ranking holds half a round. What
// stands on a lower rung of the ladder (Quick, by hand), or was made by another engine build (ro.eng: the build a kept result names),
// goes from the decision's other plays, so that the two never stand side by side. plays, out: the round's plays and their results.
const roFirst = (bare, asked) => { const other = bare.length > 1 && bare[0].name === asked ? bare[1].name : ''; return ROLLOUT.first(bare, (p) => p.name === asked || p.name === other); };      // (the play asked about; where that is the best one, the runner-up too)
const roGood = (p) => !!p.ro && ROLLOUT.takes(p.roPreset, p.ro.eng);
function roRound(r, P, plays, out) {
  plays.forEach((p, i) => { p.ro = ROLLOUT.got(out[i]); p.roPreset = P.preset; });
  for (const p of r.plays) if (p.ro && !roGood(p)) { delete p.ro; delete p.roPreset; }
  if (r.rollout && r.rollout.done && !ROLLOUT.takes(r.rollout.preset, r.rollout.eng)) r.rollout = { done: true, prog: {}, label: P.label, preset: P.preset };
}
async function cancelRollout() { const r = S.res, had = (r.rollout && r.rollout.had) || null; r.rollout = had; if (!had && r.kind === 'checker') r.plays.forEach((p) => delete p.ro); await restartPool(); render(); bgOn(r); }
function rolloutBar() {
  if (S.res.rollout.away) return RO_HOST.bar(S.res.rollout.away);
  return `<div class="row" style="align-items:center"><div style="flex:3"><div class="small muted">Rolling out on this device…</div><div class="prog"><div id="roProg"></div></div></div><button style="flex:1" onclick="cancelRollout()">Cancel</button></div>`;
}

// ------------------------------------------------------------- results panel
function sideResults() {
  const r = S.res, title = S.rvItem && S.rvItem.dice ? rvTabs() : r.kind === 'checker' ? `To play ${S.pos.dice[0]}-${S.pos.dice[1]}` : `Cube decision`;
  if (S.rvItem && RV.follow) rvSync();
  const head = `${POS ? '' : rvBar()}<div class="bar-top">${POS ? '<button onclick="backToSetup()">← Edit</button>' : ''}<div class="title">${title}${statusLine()}</div>${fsBtn()}${posBtn('rec')}<button class="icon" onclick="openMenu()" aria-label="More">⋯</button>${posBtn('x')}</div>`;
  const busyRO = r.rollout && !r.rollout.done;
  if (r.kind === 'checker') {
    const list = ranked();
    const rows = list.map((p, i) => `<tr class="${i === S.sel ? 'sel' : ''} ${i === 0 ? 'first' : ''}" onclick="rowPick(${i})"><td class="n">${i + 1}</td><td class="mv">${p.name}${rvTag(p)}${p.book ? (p.book.models || []).map((m) => `<span class="mdl">${{ xg: 'XG', sage: 'Sage', gnu: 'GNU' }[m]}</span>`).join('') + (p.book.rule ? '<span class="mdl rl">Rule</span>' : '') + (p.book.tag ? `<small class="btag">${p.book.tag}</small>` : '') : ''}</td><td class="eq">${(r.book ? p.unlisted : p.lv < Math.max(...list.map((x) => x.lv))) ? `<i>${eqs(p.e)}</i>` : eqs(p.e)}</td><td class="err${rvMine(p) ? ' rvmine' : i ? ' ' + errBand(p.err) : ''}"${rvMine(p) ? ' title="4-ply. Your error was counted from the rollout above."' : ''}>${i ? '−' + Math.max(0, p.err).toFixed(3) : 'best'}</td><td class="d">${lvTxt(p, true)}</td></tr>`).join('');
    const sel = list[S.sel];
    $('side').innerHTML = `${head}${rvRoBlock()}<div class="list"><table>${rows}</table>${bookNotes(r)}${posNote(r)}</div>
      ${sel && sel.probs ? probTable(sel.probs, `after #${S.sel + 1}`) : ''}
      ${busyRO ? rolloutBar() : `${rvAskBox()}<div class="row">${RV.canExplain ? `<button class="primary" style="flex:2;font-size:13.5px" ${list.length < 2 ? 'disabled' : ''} onclick="openExplain()">${posRead() || `Explain #${S.sel + 1}`}</button>${rvAskBtns(list.length < 2)}` : ''}${r.book && r.book.turn < 3 ? '<button style="flex:1.3" disabled title="Opening moves are never rolled out: the book’s plays were rolled out already">Book: no rollout</button>' : roBtn(r, sel, list.length < 2 || !r.done)}</div>`}${posPlayRow()}`;
  } else {
    const L = cubeLevel(); if (!L) { $('side').innerHTML = head + '<div class="small muted">Analysing…</div>'; return; }
    const v = cubeVerdict(L, S.pos.cube, S.pos.game);
    $('side').innerHTML = `${head}${rvRoBlock()}<div class="cubebox"><div class="verdict">${v.title}</div>
      <table>${v.rows.map(([n, e, best]) => `<tr><td>${best ? `<b class="best">${n}</b>` : n}</td><td class="r">${eqs(e)}</td></tr>`).join('')}</table>
      <div class="verdict2">${rvWho(1)}: <b>${v.you}</b>${costBands(v.youCost)}</div>
      <div class="verdict2">${rvWho(2)}: <b>${v.opp}</b>${costBands(v.oppCost)}</div>${rvCubePlayed(L)}${posNote(r)}</div>
      ${probTable(L.probs, 'before rolling')}
      <div class="spacer"></div>
      ${busyRO ? rolloutBar() : `${rvAskBox()}<div class="row">${RV.canExplain ? `<button class="primary" style="flex:2;font-size:13.5px" ${S.pos.cube.owner === 2 ? 'disabled' : ''} onclick="openExplain()">${posRead() || 'Explain'}</button>${rvAskBtns(S.pos.cube.owner === 2)}` : ''}${roBtn(r, null, !r.done || S.pos.cube.owner === 2)}</div>`}${posPlayRow()}`;
  }
}

// ------------------------------------------------------------- Explain (Claude via the page's `sample` capability)
let RULES = '', sampleFn = null, xcache = {};
let METHOD = '';
// The two rules files (S4, item 7, the user's decision of 3 December 2026: retry, then stop with a message). Each is
// fetched up to 3 times (1 s, then 2 s apart). An explanation waits for them: the quick one needs rules.md, Medium and
// High need project-method.md too; if one is still missing it says so and Claude is not asked (it used to write without
// the rules while the stamp named them). A later explanation tries again. rulesReady(both) is true when they are loaded.
const RULES_GET = { rules: null, method: null };
function rulesGet(key, get, set) {
  if (RULES_GET[key]) return RULES_GET[key];
  return (RULES_GET[key] = (async () => {
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((r) => setTimeout(r, 1000 * i));
      try { const r = await get(); if (r.ok) { const t = await r.text(); if (t) { set(t); return true; } } } catch (e) { /* tried again */ }
    }
    RULES_GET[key] = null; return false;
  })());
}
function rulesLoad() {
  const a = RULES || rulesGet('rules', () => fetch('pa/rules.md'), (t) => { RULES = t; });
  const b = METHOD || rulesGet('method', () => fetch('pa/project-method.md'), (t) => { METHOD = t; });
  return [a, b];
}
async function rulesReady(both) { const [a, b] = rulesLoad(); return !!((await a) && (!both || (await b))); }
const RULES_MISSING = 'The explanation rules didn\'t load (the connection may be weak), so Claude was not asked: try again.';
if (RVX && RVX.explain) rulesLoad();             // at once: the first explanation needn't wait
try { const CL = RVX && RVX.explain ? RVX.claude : null; if (CL && CL.use) CL.use('sample').then((f) => { sampleFn = f; }).catch(() => {}); } catch (e) {}
// ---- shared/md.js: an explanation's text drawn as HTML. Change it in shared/md.js only, then: python3 tools/build.py --write
// Paragraphs, bullets, headings, bold and italics, GitHub tables, links, roll grids, reference boards. The text is escaped first: it is Claude's or a
// review's, never markup. how: what a tile draws its own way: { li, hd: the patterns of a bullet (its text) and a heading (its #s, its
// text), h: (number of #s) => the heading's level on the page, trim: paragraphs without the spaces around them }
function mdDraw(t, how) {
  const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // rolls such as 4-3 never break across lines
  const inl0 = (x) => esc(x).replace(/(^|[^\d])([1-6]-[1-6])(?!\d)/g, '$1<span class="nw">$2</span>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)\*(\S[^*]*?)\*(?=\s|$|[.,;:])/g, '$1<i>$2</i>');
  // (step 7.3c, D) a markdown link [text](https://...) opens in a new tab: https only, its text and address escaped; a bare
  // address, a javascript: or an http: link stays text
  const inl = (x) => { const L = []; return inl0(x.replace(/\[([^[\]\n]+)\]\((https:\/\/[^\s()<>"']+)\)/g, (m, t, u) => `\u0002${L.push([t, u]) - 1}\u0002`))
    .replace(/\u0002(\d+)\u0002/g, (m, k) => `<a href="${L[k][1].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')}" target="_blank" rel="noopener">${inl0(L[k][0])}</a>`); };
  // Tables (GitHub style): a row of cells split by |, then a separator row of dashes, then the body rows.
  const cells = (line) => { let x = line.trim(); if (x.startsWith('|')) x = x.slice(1); if (x.endsWith('|') && !x.endsWith('\\|')) x = x.slice(0, -1); return x.split('|').map((c) => c.trim()); };
  const isSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('-');
  const isRow = (line) => line.includes('|') && cells(line).length >= 2;
  // (step 7.3d, rule 4) a ```rollgrid block kept in the text draws as the roll grid: the 1,296 sequences, the doubler's roll
  // as the rows and the reply as the columns, one colour and letter for each group, and its legend with each block's count,
  // counted from the cells. A block that doesn't parse, or doesn't add up to 36 by 36, stays a code block.
  const rollGrid = (src) => {
    let G; try { G = JSON.parse(src); } catch (e) { return null; }
    const X = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const okN = (a) => Array.isArray(a) && a.length && a.every((r) => Array.isArray(r) && typeof r[0] === 'string' && Number.isInteger(r[1]) && r[1] > 0) && a.reduce((s, r) => s + r[1], 0) === 36;
    if (!G || G.v !== 1 || !okN(G.rows) || !okN(G.cols) || !Array.isArray(G.groups) || !Array.isArray(G.cells) || G.cells.length !== G.rows.length) return null;
    const ks = new Set(); for (const g of G.groups) { if (!g || !/^[A-Z]$/.test(g.k) || ks.has(g.k) || typeof g.t !== 'string' || typeof g.s !== 'number') return null; ks.add(g.k); }
    if (!G.cells.every((r) => typeof r === 'string' && r.length === G.cols.length && [...r].every((c) => ks.has(c)))) return null;
    const GAIN = ['#6cc070', '#8fd3c7', '#a3c4f3', '#b5e48c', '#7fb7e6', '#c3e6a1'], LOSS = ['#f4a259', '#f07167', '#e9c46a', '#d4a5e8', '#f6bd8f', '#e39aa6'];
    const col = {}, cnt = {}; let gi = 0, li = 0;
    for (const g of G.groups) { col[g.k] = g.x ? '#bdbdbd' : g.s > 0 ? GAIN[gi++ % 6] : g.s < 0 ? LOSS[li++ % 6] : '#d9d9d9'; cnt[g.k] = 0; }
    G.rows.forEach((r, i) => G.cols.forEach((c, j) => { cnt[G.cells[i][j]] += r[1] * c[1]; }));
    const cs = 7, L = 118, T = 26, W = L + 36 * cs + 4, H = T + 36 * cs + 2, sg = (s) => (s > 0 ? '+' : s < 0 ? '\u2212' : '') + Math.abs(s);
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W * 1.25}px;display:block" role="img" aria-label="The roll grid: 1,296 sequences of Blue's roll (rows) and White's reply (columns)" font-family="sans-serif" font-size="8" fill="currentColor">`
      + `<text x="${L}" y="9">White's reply (columns) \u2192</text><text x="2" y="${T - 3}">Blue's roll (rows) \u2193</text>`;
    let y = T;
    G.rows.forEach((r, i) => {
      const lab = `${r[1]}: ${r[0]}`;
      svg += `<text x="${L - 3}" y="${(y + r[1] * cs / 2 + 3).toFixed(1)}" text-anchor="end"><title>${X(lab)}</title>${X(lab.length > 26 ? lab.slice(0, 25) + '\u2026' : lab)}</text>`;
      let x = L;
      G.cols.forEach((c, j) => {
        const k = G.cells[i][j], w = c[1] * cs, h = r[1] * cs, fs = Math.min(11, 0.85 * Math.min(w, h));
        svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${col[k]}" stroke="#333" stroke-width="0.5"><title>${X(`${k}: ${r[1]} x ${c[1]} = ${r[1] * c[1]} sequences`)}</title></rect>`
          + `<text x="${(x + w / 2).toFixed(1)}" y="${(y + h / 2 + fs * 0.35).toFixed(1)}" font-size="${fs.toFixed(1)}" text-anchor="middle" fill="#111">${k}</text>`;
        x += w;
      });
      y += r[1] * cs;
    });
    let x = L; G.cols.forEach((c) => { svg += `<text x="${(x + c[1] * cs / 2).toFixed(1)}" y="${T - 3}" text-anchor="middle">${c[1]}</text>`; x += c[1] * cs; });
    svg += '</svg>';
    const leg = G.groups.map((g) => `<tr><td style="padding:2px 6px 2px 0;vertical-align:top"><span style="display:inline-block;min-width:18px;text-align:center;border:1px solid #333;border-radius:3px;background:${col[g.k]};color:#111;font-weight:bold">${g.k}</span></td>`
      + `<td style="padding:2px 6px 2px 0;vertical-align:top;white-space:nowrap">${cnt[g.k].toLocaleString('en-US')} of 1,296</td><td style="padding:2px 0;vertical-align:top">${X(g.t)}${g.x ? '' : ` (${sg(g.s)} points a sequence${Array.isArray(g.range) && g.range.length === 2 ? `, ${sg(+g.range[0])} to ${sg(+g.range[1])}` : ''})`}</td></tr>`).join('');
    return `<div class="rollgrid" style="margin:8px 0">${svg}<table class="rollgrid-legend" style="border-collapse:collapse;font-size:0.9em;margin-top:4px"><tbody>${leg}</tbody></table>`
      + `<div style="font-size:0.85em;opacity:0.8;margin-top:2px">Rows, top to bottom: ${G.rows.map((r) => X(`${r[1]}: ${r[0]}`)).join('; ')}. Columns, left to right: ${G.cols.map((c) => X(`${c[1]}: ${c[0]}`)).join('; ')}.</div></div>`;
  };
  // (1 January 2027) a ```refboard block: the reference position an explanation compares with (rules/cards/reference.md). Three lines that read as words
  // too: its name; its XGID, seen from the bottom; "Blue at the bottom; Blue doubles". One that doesn't read so stays a code block.
  const refBoard = (src) => {
    const L = src.trim().split('\n').map((x) => x.trim()), x = /^XGID=([-A-Oa-o]{26}):(\d+):(-?[01]):-?1:/.exec(L[1] || ''), w = /^(\S[^;]*) at the bottom; (\S.*) (re)?doubles$/.exec(L[2] || '');
    if (L.length !== 3 || !x || !w) return null;
    const X = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), light = w[1] === 'White', col = (mine) => (mine === light ? 'white' : 'blue');
    const disc = (cx, cy, mine, n) => { const c = col(mine); return `<circle cx="${cx}" cy="${cy}" r="8" fill="var(--c-${c})" stroke="var(--c-${c}-edge)"/>${n ? `<text x="${cx}" y="${cy + 3.5}" font-size="10" font-weight="700" text-anchor="middle" fill="var(--c-${c}-ink)">${n}</text>` : ''}`; };
    const val = (c) => (c === '-' ? 0 : c < 'a' ? c.charCodeAt(0) - 64 : 96 - c.charCodeAt(0)), at = (p) => { const i = p <= 12 ? 12 - p : p - 13; return 11 + i * 20 + (i > 5 ? 22 : 0) + 10; };
    let g = '<rect x="1" y="14" width="282" height="172" rx="3" fill="var(--felt)" stroke="var(--frame)" stroke-width="2"/><rect x="131" y="14" width="22" height="172" fill="var(--frame)"/>';
    for (let p = 1; p <= 24; p++) {
      const low = p <= 12, cx = at(p), n = val(x[1][p]), k = Math.abs(n);
      g += `<path d="M${cx - 9} ${low ? 185 : 15}h18L${cx} ${low ? 109 : 91}Z" fill="var(--pt${(p % 2) === (low ? 1 : 0) ? 1 : 2})"/><text x="${cx}" y="${low ? 197 : 10}" font-size="9" text-anchor="middle" fill="currentColor">${p}</text>`;
      for (let i = 0; i < Math.min(k, 5); i++) g += disc(cx, low ? 176 - 16 * i : 24 + 16 * i, n > 0, i === 4 && k > 5 ? k : 0);
    }
    const bar = (n, mine) => { const k = Math.abs(n); for (let i = 0; i < Math.min(k, 3); i++) g += disc(142, mine ? 122 + 17 * i : 78 - 17 * i, mine, i === 2 && k > 3 ? k : 0); }; bar(val(x[1][25]), true); bar(val(x[1][0]), false);
    if (x[3] !== '0') { const y = x[3] === '1' ? 166 : 18; g += `<rect x="134" y="${y}" width="16" height="16" rx="3" fill="var(--c-white)" stroke="var(--c-white-edge)"/><text x="142" y="${y + 12}" font-size="10" font-weight="700" text-anchor="middle" fill="var(--c-white-ink)">${2 ** +x[2]}</text>`; }
    return `<figure class="refboard" style="margin:8px 0;max-width:340px"><svg viewBox="0 0 284 200" width="100%" style="display:block" role="img" aria-label="${X(`Reference board: ${L[0]}`)}" font-family="sans-serif">${g}</svg><figcaption style="font-size:0.85em;margin-top:2px"><b>${X(L[0])}</b> <span class="muted">${X(L[2])}</span></figcaption></figure>`;
  };
  const lines = String(t || '').split('\n');
  let out = '', inList = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^```(rollgrid|refboard)\s*$/.exec(line.trim());
    if (fence) {
      let j = i + 1; const body = [];
      for (; j < lines.length && lines[j].trim() !== '```'; j++) body.push(lines[j]);
      if (inList) { out += '</ul>'; inList = false; }
      out += (fence[1] === 'refboard' ? refBoard : rollGrid)(body.join('\n')) || `<pre class="code" style="white-space:pre-wrap;overflow-wrap:anywhere">${esc([line, ...body, ...(j < lines.length ? [lines[j]] : [])].join('\n'))}</pre>`;
      i = j; continue;
    }
    if (isRow(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
      if (inList) { out += '</ul>'; inList = false; }
      const head = cells(line), right = cells(lines[i + 1]).map((c) => /-:$/.test(c));
      const num = (x) => /^[−+-]?\d*\.?\d+%?$/.test(x.replace(/\s/g, ''));
      const rows = []; let j = i + 2;
      for (; j < lines.length && isRow(lines[j]) && !isSep(lines[j]); j++) { const c = cells(lines[j]); while (c.length < head.length) c.push(''); rows.push(c.slice(0, head.length)); }
      // a column is right-aligned when the separator says so, or every filled cell in it is a number
      const numCol = head.map((_, k) => right[k] || (rows.some((r) => r[k]) && rows.every((r) => !r[k] || num(r[k]))));
      const body = rows.map((c) => '<tr>' + c.map((x, k) => `<td class="${numCol[k] ? 'num' : ''}">${inl(x)}</td>`).join('') + '</tr>').join('');
      out += `<div class="mdt"><table><thead><tr>${head.map((x, k) => `<th class="${numCol[k] ? 'num' : ''}">${inl(x)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
      i = j - 1; continue;
    }
    if (isSep(line) && /\|/.test(line)) continue;
    const m = how.li.exec(line), h = how.hd.exec(line);
    if (m) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${inl(m[1])}</li>`; continue; }
    if (inList) { out += '</ul>'; inList = false; }
    const n = h && how.h(h[1].length);
    if (h) out += `<h${n}>${inl(h[2])}</h${n}>`; else if (line.trim()) out += `<p>${inl(how.trim ? line.trim() : line)}</p>`;
  }
  return out + (inList ? '</ul>' : '');
}
// ---- end of shared/md.js
function md(t) { return mdDraw(t, { li: /^\s*[-*•]\s+(.*)/, hd: /^(#{1,3})\s+(.*)/, h: (n) => n }); }
function openRules() {
  $('menu').innerHTML = `<div class="md">${RULES ? md(RULES) : '<p>Rules file not loaded.</p>'}</div><div class="row" style="margin-top:10px"><button class="primary" onclick="closeOv()">Close</button></div>`;
  $('ovMenu').classList.add('open');
}
function boardText(b) {
  const blue = [], white = [];
  for (let p = 24; p >= 1; p--) { if (b[p] > 0) blue.push(`${p}:${b[p]}`); if (b[p] < 0) white.push(`${p}:${-b[p]}`); }
  if (b[25]) blue.push(`bar:${b[25]}`); if (b[0]) white.push(`bar:${b[0]}`);
  const c = counts(b), [pm, po] = pips(b);
  return `Players: Blue (the user; on roll; the bottom side) and White. Points are numbered as on the board, from Blue's side: Blue moves from point 24 to point 1 and bears off from points 1-6; White moves from point 1 to point 24 and bears off from points 19-24.\nBlue's checkers (point:count): ${blue.join(' ')}; borne off ${15 - c.me}.\nWhite's checkers (point:count): ${white.join(' ')}; borne off ${15 - c.opp}.\nPip counts: Blue ${pm}, White ${po}.\n${factSheet(b)}`;
}
// Plain counts, so nobody has to count from the lists (and a checker can verify against them).
function factSheet(b) {
  const side = (sgn, name) => {
    const blots = [], made = [], home = []; let back = 0;
    for (let p = 1; p <= 24; p++) { const n = b[p] * sgn; if (n === 1) blots.push(p); if (n >= 2) { made.push(p); if (sgn > 0 ? p <= 6 : p >= 19) home.push(p); } if (n > 0 && (sgn > 0 ? p >= 19 : p <= 6)) back += n; }
    const bar = sgn > 0 ? b[25] : b[0], pl = (a) => a.length ? ` (on ${a.length > 1 ? 'points' : 'point'} ${a.join(', ')})` : '';
    return `${name} has ${blots.length} blot${blots.length === 1 ? '' : 's'}${pl(blots)}; ${made.length} made point${made.length === 1 ? '' : 's'}${pl(made)}, ${home.length} of them in ${name}'s home board; ${back} checker${back === 1 ? '' : 's'} back in the other home board; ${bar} on the bar.`;
  };
  return `Fact sheet: ${side(1, 'Blue')} ${side(-1, 'White')}${isRace(b) ? ' No contact remains (a pure race): single checkers can\'t be hit, so don\'t call them blots or count them as a risk.' : ''}`;
}
// The board's game tag: CASH, or the match score (the side on roll first) and its length, C in the Crawford game.
function gameTag() {
  const g = (S.mode === 'results' && S.pos ? S.pos.game : S.game) || S.game;
  if (!g || g.type === 'money') return ['CASH'];
  return [`${g.me}–${g.opp}`, `to ${g.len}${g.crawford ? ' C' : ''}`];
}
function gameText() {
  const g = S.pos.game, c = S.pos.cube;
  const cube = c.owner === 0 ? 'cube centred at 1' : `${c.owner === 1 ? 'Blue' : 'White'} owns the cube at ${c.value}`;
  return (g.type === 'money' ? `Money game, Jacoby ${g.jacoby ? 'on' : 'off'}, beavers ${g.beaver ? 'allowed' : 'not allowed'}, ${cube}.` : `${g.len}-point match, Blue ${g.me}, White ${g.opp}${g.crawford ? ', Crawford game' : ''}, ${cube}.`) + rvContext();
}
function keith(b) {
  const adj = (pts) => { let c = 0; for (const [p, n] of Object.entries(pts)) c += +p * n;
    c += 2 * Math.max(0, (pts[1] || 0) - 1) + Math.max(0, (pts[2] || 0) - 1) + Math.max(0, (pts[3] || 0) - 3);
    for (const q of [4, 5, 6]) if (!pts[q]) c += 1; return c; };
  const me = {}, op = {}; for (let p = 1; p <= 24; p++) { if (b[p] > 0) me[p] = b[p]; if (b[p] < 0) op[25 - p] = -b[p]; }
  const a = adj(me) + 25 * b[25], o = adj(op) + 25 * b[0], aRoll = a + Math.floor(a / 7);
  return { blue: a, blue_on_roll: aRoll, white: o, margin: aRoll - o };
}
function isRace(b) {
  let maxMe = 0, minOpp = 25;
  for (let p = 1; p <= 24; p++) { if (b[p] > 0) maxMe = Math.max(maxMe, p); if (b[p] < 0) minOpp = Math.min(minOpp, p); }
  if (b[25] || b[0]) return false;
  return minOpp > maxMe;
}
// What a kept explanation of a checker play depends on: the position, the colours' names, the play asked about, the
// best play, the play compared with it, and whether each is rolled out, and how (Quick or Standard). Any change makes a new explanation.
const xLv = (p) => (p.lv === 5 ? `ro${p.ref.roPreset}` : p.lv);
const xKey = (sel, best, other) => `c:${gen}:${meName()}/${oppName()}:${sel.name}|${best.name}:${xLv(best)}|${other.name}:${xLv(other)}`;
function explainTarget() {
  if (S.res.kind === 'checker') {
    const list = ranked(), sel = list[S.sel], best = list[0], other = sel === best ? list[1] : sel;
    const cost = best.e - other.e, changed = !best.book && other.e3 != null && best.e3 != null && other.e3 > best.e3;
    // (K39) both plays rolled out: the line under the explanation gives the rollout's verdict, not "a rollout could change the order"
    const ro = best.lv === 5 && other.lv === 5 ? { best: best.name, cost } : null;
    return { key: xKey(sel, best, other), sel, best, other, cost, changed, close: !ro && (cost < 0.02 || changed), ro,
      title: sel === best ? `Why ${best.name} is best` : `Why ${best.name} beats ${sel.name}` };
  }
  const L = cubeLevel(), v = cubeVerdict(L, S.pos.cube, S.pos.game);
  return { key: `q:${gen}:${meName()}/${oppName()}:${S.res.rollout && S.res.rollout.done ? `ro${S.res.rollout.preset}` : S.res.depth}`, L, v, title: `Why: ${v.title}` };
}
// The plays in the explanation's table: the best play, the play compared with it, and the next play in the ranking (three at most), in ranking order.
function tablePlays(t) {
  const list = ranked(), names = [t.best.name, t.other.name];
  for (const p of list.slice(1, 3)) if (names.length < 3 && !names.includes(p.name)) names.push(p.name);
  const at = (n) => list.findIndex((p) => p.name === n);
  return names.sort((a, b) => at(a) - at(b)).map((n) => (n === t.best.name ? t.best : n === t.other.name ? t.other : list.find((p) => p.name === n)));
}
async function gatherChecker(t) {
  const g = S.pos.g, rows = tablePlays(t);
  const [facts, why] = await Promise.all([job({ cmd: 'facts', afters: rows.map((p) => p.b), before: S.pos.board, g }), job({ cmd: 'why', best: t.best.b, other: t.other.b, g })]);
  facts.forEach((f, i) => withBackGame(f, rows[i].b));            // back_game after the play, when a side is in one
  return { rows, facts, why };
}
// After the Blue rolls where White cashes: how many of White's rolls would end the game, and which miss (these never get rolled: White doubles first).
function whiteRollNote(rs) {
  const withEnd = rs.filter((r) => r.white_rolls_ending_the_game != null && r.white_rolls_ending_the_game > 0);
  if (!withEnd.length) return 'White would not bear off next turn anyway';
  const counts = [...new Set(withEnd.map((r) => r.white_rolls_ending_the_game))].sort((a, b) => a - b);
  const misses = [...new Set(withEnd.flatMap((r) => r.white_rolls_not_ending_it || []))];
  return `If White rolled, White would bear off with ${counts.join(' or ')} of 36 rolls${misses.length ? ` (missing with ${misses.join(', ')})` : ''}. White never rolls them: White doubles before rolling and Blue passes, so the game ends with the double, not with White bearing off.`;
}
// The engine's part of a cube decision's facts: Blue's 21 rolls (each with Blue's best play and White's cube afterwards) and the exact
// bear-off counts. They do not depend on the verdict, so they are worked out once and kept with the decision (S.res.c21), not on this
// function as until 29 December 2026: another decision opened meanwhile can't mix its rolls in, and a rollout that changes the verdict
// needs no engine job again. Always four jobs, whatever the number of workers: the rolls stand in the order they come back in, and
// the lists Claude is sent with them.
async function gatherCube() {
  const r = S.res; if (r.c21) return r.c21;
  const g = S.pos.g, board = S.pos.board, rolls = []; for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) rolls.push([a, b]);
  const chunks = [0, 1, 2, 3].map((i) => rolls.filter((_, j) => j % 4 === i));
  const rows = (await Promise.all(chunks.map((c) => job({ cmd: 'cubeRows', board, rolls: c, g })))).flat();
  const [bb, bw] = await job({ cmd: 'bear', boards: [board, flip(board)] });
  return (r.c21 = { rows, bear: bb || bw ? { blue_this_turn: bb, white_next_turn: bw } : null });
}
// ... and what is counted from them, by the verdict as it stands now (cubeLevel): the rolls in groups, cube access, the market, the threats
function cubeCounts({ rows }) {
  const groups = {};
  for (const r of rows) {
    const first = r.tags.split(',')[0].trim(), w = first.split(' ')[0];
    const label = r.ends_game ? 'bears off the last checker and wins' : r.white_cashes ? 'after it White doubles and Blue must pass' : { hits: 'hits', enters: 'enters, no hit', leaves: 'leaves a shot', bears: 'bears off' }[w] || first;
    const gq = groups[label] || (groups[label] = { group: label, rolls_of_36: 0, nd: 0, dt: 0, win: 0, gammon: 0, rolls: [] });
    gq.rolls_of_36 += r.w; gq.nd += r.nd * r.w; gq.dt += r.dt * r.w; gq.win += r.win * r.w; gq.gammon += r.gammon * r.w; gq.rolls.push(`${r.roll} ${r.play}`);
  }
  const market = rows.filter((r) => r.white_replies_leaving_a_pass >= 18).sort((a, b) => b.white_replies_leaving_a_pass - a.white_replies_leaving_a_pass);
  const seq = rows.reduce((a, r) => a + r.w * r.white_replies_leaving_a_pass, 0);
  const threat = rows.filter((r) => /hits|closes out|makes/.test(r.tags));
  const enders = rows.filter((r) => r.ends_game), cashes = rows.filter((r) => r.white_cashes), L0 = cubeLevel();
  const sum = (a, f) => a.reduce((x, r) => x + r.w * f(r), 0);
  const counting = sum(rows, (r) => (r.ends_game ? 1 : r.white_cashes ? 0 : r.win));
  const extra = {
    ...(cashes.length ? { cube_access: {
      blue_wins_without_the_cube_of_36: L0 && L0.probs ? +(L0.probs[0] * 36).toFixed(2) : null,
      blue_wins_that_count_with_the_cube_of_36: +counting.toFixed(2),
      blue_rolls_after_which_white_doubles_blue_out: { rolls_of_36: sum(cashes, () => 1), rolls: cashes.map((r) => r.roll) },
      blue_rolls_after_which_white_redoubles_blue_out_if_white_took: sum(rows.filter((r) => r.white_cashes_after_take), () => 1),
      own_roll_of_white_after_blue_misses: whiteRollNote(cashes),
      note: 'Blue\'s wins that would come only after White\'s next cube turn are lost when White doubles Blue out first (cube access in the rules). If the two counts differ, that difference explains the verdict: say so first.',
    } } : {}),
    ...(enders.length ? { blue_rolls_that_end_the_game: { rolls_of_36: enders.reduce((a, r) => a + r.w, 0), rolls: enders.map((r) => r.roll),
      note: 'Blue rolls that bear off Blue\'s last checker this turn. Whether White would bear off with every roll afterwards is in cube_access (own_roll_of_white_after_blue_misses), when White can double Blue out; never assume it.' } } : {}),
    market_losers: { blue_rolls_of_36: market.reduce((a, r) => a + r.w, 0), rolls: market.map((r) => `${r.roll} ${r.play} (White passes after ${r.white_replies_leaving_a_pass} of 36 replies)`),
      sequences_of_1296: seq, note: 'a market loser here = a Blue roll after which at least 18 of White\'s 36 replies leave White a pass of a double next turn' },
    threats: { blue_rolls_of_36_that_hit_or_make_a_point: threat.reduce((a, r) => a + r.w, 0), rolls: threat.map((r) => `${r.roll} ${r.play} (${r.tags})`).slice(0, 10) },
  };
  const list = Object.values(groups).map((x) => ({ group: x.group, rolls_of_36: x.rolls_of_36, blue_wins_after: +(x.win / x.rolls_of_36).toFixed(3),
    blue_gammons_after: +(x.gammon / x.rolls_of_36).toFixed(3), take_share: +((x.dt - x.rolls_of_36) / 36).toFixed(3), double_share: +((x.dt - x.nd) / 36).toFixed(3),
    examples: x.rolls.slice(0, 3) })).sort((a, b) => Math.max(Math.abs(b.take_share), Math.abs(b.double_share)) - Math.max(Math.abs(a.take_share), Math.abs(a.double_share)));
  return { groups: list, extra };
}
// The book's notes for Claude: the source, the reply study's rule, where other engines disagree (as the trainer shows them).
function bookPromptText() {
  const r = S.res, A = r.book;
  if (r.bookFloored) return `\nOpening book note: XG's page ${r.bookFloored} values every play of this roll at -1.000: the leader will drop the trailer's double (a free drop), so the play doesn't matter.\n`;
  if (!A || r.plays.some((p) => p.ro)) return '';
  const tmp = document.createElement('div'); tmp.innerHTML = bookNotes(r);
  return `\n# Opening book notes (as the trainer shows them; quote the rule when it applies)\n${[...tmp.querySelectorAll('p')].map((x) => x.textContent).join('\n')}\n${A.turn < 3 ? 'This is an opening move (turn ' + A.turn + '): the ranking is the XG opening book\'s rollouts and is never rolled out again.' : 'Turn 3 of an opening line: the ranking is the stored list (' + A.src + ').'}\n`;
}
function promptChecker(t, data) {
  const list = ranked().slice(0, 8).map((p, i) => `${i + 1}. ${p.name}: ${i ? 'costs ' + Math.max(0, p.err).toFixed(3) : 'best'} (${lvTxt(p)}${p.unlisted ? ', not in the book' : ''})`).join('\n');
  const book = S.res.book && !S.res.plays.some((p) => p.ro), why = data.why, gap = why.gap_2ply;
  const costOf = (p) => (p.name === t.best.name ? 'best' : `costs ${Math.max(0, p.err).toFixed(3)}`);
  const facts = data.rows.map((p, i) => `${i + 1}. ${p.name} (${costOf(p)}): ${JSON.stringify(data.facts[i])}`).join('\n');
  const F = data.facts, any = (f) => F.some(f);
  const firm = t.cost < 0.01 ? `practically equal (cost ${t.cost.toFixed(3)}, under 0.010): say so in the first line, and that no rule of thumb separates them reliably`
    : t.cost < 0.02 ? `close (cost ${t.cost.toFixed(3)}): say so in the first line` : `clear (cost ${t.cost.toFixed(3)})`;
  const sw = [
    `The decision is ${firm}.${t.changed && !t.ro ? ' The order changed between depths: add that a rollout could change it.' : ''}`,
    book ? 'The ranking is the opening book\'s: say so in the first line, and quote the book\'s rule above if one is given.' : '',
    gap > 0.002 && t.cost >= 0.02 ? `Note: White's replies at 2-ply favour ${t.other.name} overall (gap_2ply ${gap}), although the ranking puts ${t.best.name} first. The deeper evaluation sees something the reply-by-reply look doesn't: say so, and don't invent a reason the data doesn't show.` : '',
    any((f) => f.white_entering) && new Set(F.map((f) => JSON.stringify(f.white_entering || null))).size > 1 ? 'The plays leave White different entering numbers: compare them like with like (rule 1a), from white_entering.' : '',
    any((f) => f.bear_off) ? 'Bear-off: compare the plays by the exact bear-off counts and quote them, with the missing rolls.' : '',
    why.groups.every((gr) => gr.group === 'no hit | no hit' || gr.group === 'White dances | White dances') ? 'White\'s replies hit nothing after either play: explain through structure (rule 1b.3).' : '',
  ].filter(Boolean).join('\n');
  return `${RULES}\n\n---\n# The position\n${gameText()}\n${boardText(S.pos.board)}\nBlue to play ${S.pos.dice[0]}-${S.pos.dice[1]}.\n\n# ${book ? `Ranking: ${S.res.book.src} (${S.res.book.srcNote}), exactly as the BG Opening Trainer shows it; plays it doesn't list are costed by the engine` : 'Engine ranking (Open Sage; error against the best play)'}\n${list}\n${bookPromptText()}\n# Focus\nThe user highlighted ${t.sel.name}. ${t.sel === t.best ? `It is the best play: explain why it beats ${t.other.name} (the runner-up, ${t.cost.toFixed(3)} behind).` : `Explain why ${t.best.name} is better (cost of ${t.sel.name}: ${t.cost.toFixed(3)}).`}

# Facts after each play for the table (computed on the phone; board numbering; "opp" means White)
${facts}
Fields: play_changes = what the play itself did (Blue's points made and given up, White checkers sent to the bar). blots, shots, shots_per_blot, hitting_rolls_per_blot = White's rolls of 36 that could hit (shots; shots_saved_by_duplication = rolls that hit two blots at once, counted once). white_best_reply = what White's best reply actually does over its 36 rolls: the rolls on which it hits (and hits two blots), the rolls on which White dances, and the hitting rolls. white_entering (only when White has checkers on the bar) = White's rolls that bring all its checkers in, leave some on the bar, or dance completely. checkers_on_1to3 = Blue checkers on points 1-3. next_roll = Blue's rolls of 36 on which the engine's best play makes a new point next turn if White stands still, by point. bear_off (when present) = exact bear-off counts after the play: blue_next_turn = Blue's rolls of 36 that bear off every remaining checker next turn (and the two-turn sequences of 1296); white_turn_first = the same for White, whose turn comes first; missing_rolls names the rolls that don't finish, or, when most rolls miss, finishing_rolls names the ones that do. no_contact (a race or bear-off after the play): pips, checkers_on_1to3 (wasted pips), gaps_on_points_4_to_6 (empty points among Blue's 4-6), checkers_left; there are no blots or shots to count.${bgRulesIf(any((f) => f.back_game))}

# White's good and bad rolls after the two plays compared (rolls of 36; White's replies in the board's numbering)
After ${t.best.name}: ${JSON.stringify(why.white_rolls_after_best)}
After ${t.other.name}: ${JSON.stringify(why.white_rolls_after_other)}
(white_jokers: White's rolls that hurt Blue most; white_awkward_rolls: White's rolls that play badly for White; white_rolls_that_leave_blue_a_shot: White's rolls after which Blue has a shot. Compare them between the plays: duplication, anti-joker play, positioning for White's bad numbers.)

# Why: White's best reply to each of its 21 rolls after ${t.best.name} and after ${t.other.name}, grouped
Each group is named "what White's reply does after ${t.best.name} | after ${t.other.name}", largest share first (the reply is chosen at 1-ply and valued at 2-ply). share = the group's part of the 2-ply gap (${gap}; negative favours ${t.best.name}); favours = the play the group favours; part_of_gap = the share divided by the whole gap (1.0 = the whole gap; above 1 when other groups pull the other way). Use these to choose the decisive count; don't quote them. White's replies are written in the board's numbering (White moves upward, e.g. 1/7 = from point 1 to point 7); blue_shots_next = Blue's rolls of 36 that hit a White blot afterwards.
${JSON.stringify(why.groups)}

# Write the explanation now
Follow section 1b of the rules: the first line with the cost; the table of ${data.rows.map((p) => p.name).join(', ')} (in that order); two to four why bullets, the first one the decisive count from the largest group; the last line "At the table:".
${sw}
Call the players by their checker colours, Blue and White; where the data says who a player is, add the name in parentheses at the first mention ("Blue (you)"), then the colour alone. Never a bare "you", "I" or "the opponent". Write rolls high die first (4-1, not 1-4). Use the board's point numbers.`;
}
// ---- Back games (method 2026-12-02.2, the back-game rule; the user's request of 2026-12-02): the facts of the
// toolkit's backgame_facts(b) (bgx.py), ported word for word: same keys, values and key order, null where it gives None.
// Pure arithmetic on the board, no engine call. tests/backgame compares the two; keep both in step.
const BG_MIN_DEFICIT = { '1-2': 90, '1-3': 60, '1-4': 60, '2-3': 50, '2-4': 50, '2-5': 50 };      // backgammon101: least deficit to take
const BG_GROUP = {
  '2-4': 'ranked best by Robertie: easy to time, shots come early',
  '2-3': 'close behind the 2-4 (Robertie); among the best (Ortega)',
  '2-5': 'a high back game (Robertie): hard to prime, slow to give shots, fewer gammons lost; widely separated, so weak (Ortega)',
  '3-4': 'a high back game (Robertie): hard to prime, slow to give shots, fewer gammons lost',
  '3-5': 'a high back game (Robertie): hard to prime, slow to give shots, fewer gammons lost',
  '4-5': 'a high back game (Robertie): hard to prime, slow to give shots, fewer gammons lost',
  '1-2': 'a deep back game: the most shots, needs the most timing, loses the most gammons and backgammons',
  '1-3': 'a deep back game: hard to time, loses many gammons; among the best when timed (Ortega)',
  '1-4': 'little more than an ace-point game (Robertie); widely separated, so weak (Ortega)',
  '1-5': 'the weakest formation (Robertie): extra shots only while the leader clears its bar and 6 points, then an ace-point game' };
// b: 26 numbers from the side S whose checkers are positive ([0] the other side's bar, [25] S's own bar); the leader L is
// negative. null unless S holds two or more points in L's home board and trails in the race. Points in the result are
// in S's own numbering, anchors as L's point numbers, low first.
function backGame(b) {
  const anchors = [], own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  for (let p = 24; p > 18; p--) if (b[p] >= 2) anchors.push(25 - p);
  let pips = 25 * b[25], lpips = 25 * b[0];
  for (let p = 1; p <= 24; p++) { if (b[p] > 0) pips += p * b[p]; else if (b[p] < 0) lpips += (25 - p) * -b[p]; }
  const deficit = pips - lpips;
  if (anchors.length < 2 || deficit <= 0) return null;
  const name = anchors.join('-'), extra = [];
  if (b[25]) extra.push(['bar', b[25]]);
  for (let p = 24; p > 18; p--) { const n = b[p] >= 2 ? b[p] - 2 : b[p]; if (n > 0) extra.push([25 - p, n]); }
  let spare = b[25] * 19;
  for (let p = 7; p <= 24; p++) { let n = b[p]; if (n > 0) { if (p >= 19 && n >= 2) n -= 2; spare += n * (p - 6); } }
  let bearin = b[0] * 19;
  for (let p = 1; p <= 18; p++) if (b[p] < 0) bearin += -b[p] * (19 - p);
  const hi = Math.max(...anchors), lo = Math.min(...anchors), lmade = [];
  for (let p = 1; p <= 24; p++) if (b[p] <= -2) lmade.push(25 - p);                  // L's made points, L's numbering
  const exits = {}, movable = new Set();
  for (let p = 24; p > 18; p--) if (b[p] >= 2) { const v = []; for (let d = 1; d <= 6; d++) if (b[p - d] > -2) v.push(d); exits[String(25 - p)] = v; }
  for (let p = 19; p <= 24; p++) if (b[p] > 0) for (let d = 1; d <= 6; d++) if (b[p - d] > -2) movable.add(d);
  let back = b[25]; for (let p = 19; p <= 24; p++) if (b[p] > 0) back += b[p];
  const home = []; for (let p = 1; p <= 6; p++) if (b[p] >= 2) home.push(p);
  const asc = (a) => a.slice().sort((x, y) => x - y), none = [];
  for (let d = 1; d <= 6; d++) if (!movable.has(d)) none.push(d);
  return {
    formation: name, anchors, group: own(BG_GROUP, name) ? BG_GROUP[name] : 'no published ranking for this formation',
    back_checkers: back, extra_back_checkers: extra,
    pips, leader_pips: lpips, deficit, published_minimum_deficit: own(BG_MIN_DEFICIT, name) ? BG_MIN_DEFICIT[name] : null,
    pips_tied_up_in_the_anchors: 2 * anchors.reduce((a, x) => a + 25 - x, 0),
    spare_pips: spare, leader_bear_in_pips: bearin,
    home_points: home, own_ace_point_made: b[1] >= 2,
    checkers_on_own_1_and_2_points: Math.max(b[1], 0) + Math.max(b[2], 0),
    leader_points_in_front_of_both_anchors: asc(lmade.filter((q) => hi < q && q <= 8)),
    leader_points_between_the_anchors: asc(lmade.filter((q) => lo < q && q < hi)),
    numbers_that_leave_each_anchor: exits,
    numbers_no_back_checker_can_play: none };
}
// `back_game` for Claude's data, for a board from Blue's side (Blue positive: the side on roll, or after a play the
// mover, with White on roll): { blue, white } with only the side(s) in a back game, or null (then no key at all).
function backGameData(b) {
  const out = {};
  for (const [k, bb, who, lead] of [['blue', b, 'Blue', 'White'], ['white', flip(b), 'White', 'Blue']]) {
    const f = backGame(bb); if (!f) continue;
    out[k] = { ...f, held_by: who, leader: lead, anchors_are_points_of: lead, anchors_on_the_board: f.anchors.map((a) => (k === 'blue' ? 25 - a : a)) };
  }
  return out.blue || out.white ? out : null;
}
function withBackGame(f, b) { const g = f && b ? backGameData(b) : null; if (g) f.back_game = g; return f; }
// The back-game rule text (spec/tile_backgame_block.md, word for word): added once, as its own section after the data it
// explains, to a prompt whose data carries a back_game; a position without one gets prompts as before, byte for byte.
const BG_RULES = "# Back games: a side is in one here (the rule, the data field and the reference; they apply to this position)\n- **Back games** (the user's request, 2026-12-02: \"incorporate this into the engines analysis suite so that those insights can be considered when evaluating positions\"; record and sources: claude/back-games-2026-12-02.md). A side is in a back game when it holds two or more points in the other side's home board and trails in the race; one anchor, with or without a loose checker beside it, is a holding game. Every analysis asks whether either side is in one after each compared play. When one is:\n  - **The data:** a play's facts carry `back_game` when a side is in one after that play (Blue's, White's or both), and the position's facts carry it for a cube decision: the formation, the checkers back, the deficit and the published least deficit, spare pips against the leader's bear-in pips, the numbers that leave each anchor. Counts from the board.\n  - **Name it:** whose back game, the formation by the points held, low first (\"a 2-4 back game\"), and the checkers back. Write the formation with the words \"back game\" after the numbers, or name the points in words: the code check reads a bare \"2-4\" as a roll written low die first.\n  - **Timing, by count,** as a player makes it at the table: the deficit set against the published least deficit for the formation (the reference below). Always say that the published figure is for four checkers back and a sound home board, and give the raised figure as a range: 10 to 15 pips more for each checker back beyond four and for a weak or broken home board (with six back, 20 to 30 more). Then the spare pips against the pips the leader still has to bring into its home board, in turns of about 8 pips; the numbers the back checkers can't play, which must then be played at home.\n  - **A count is a difference, not yet a reason** (ground rules). Before timing is given as why one play is better, the timing ladder tests it: `variants` with `versus`, moving the back-game side's checkers outside its home board forward for one variant and back for another (the same change is made after both plays), so the deficit is smaller and larger. If the gap stays while the deficit changes, timing is not what separates the plays, and the analysis says so; if a rung removes half the gap or more, it is the cause or its main part (the gap test's shares). Where a formation stands in the sources' ranking may be quoted as theirs; it is not a tested cause either.\n  - **Giving it up.** When a compared play breaks an anchor, runs the back checkers or buries checkers at home, go through the signs in the reference below (the home board about to break; no spare pips left; the deficit under the published figure) and what the sources keep: the higher anchor goes first, the ace point or the deeper anchor stays, the back-game side's own ace point is not made. Say which signs the facts show.\n  - **Against one.** For the side bearing in, each hit sends a checker back and adds to the other side's timing: give the deficit after each play from the facts (the theme \"a hit gives a back game timing\").\n  - **\"At the table\"** turns it into a habit: name the two points held, count the deficit against the figure for them, count the spare pips against the leader's bear-in.\n  - A published figure, ranking or lesson names its source, its Sources-line link copied exactly (if not, a fact verifier's finding); quoted words must be in the data.\n  - Such an analysis may run to about 400 words.\n- **`back_game`** (from 2026-12-02; in a play's facts, and in the position's facts for a cube decision; present only when a side holds two or more points in the other home board and trails): `blue` and/or `white`, each with the formation and where the sources rank it, the anchors (as the leader's points, and as numbers on Blue's board), the checkers back and those beyond two on each anchor, the pips, the deficit and the published least deficit, the pips tied up in the anchors, spare pips (the side's checkers outside its home board, the two on each anchor left out, counted to its 6 point) against the leader's bear-in pips (its checkers outside its home board, counted to its 6 point), the home points, the leader's points in front of and between the anchors, the numbers that leave each anchor and the numbers no back checker can play. All counts from the board, none from the engine.\n- **Back games: the reference** (the sources are backgammon101, Robertie, Ortega, Woolsey, Goldfarb and Olsen).\n  - **What it is.** Two or more points held in the other side's home board, far behind in the race, waiting for a late shot with a home board that can still hold the checker hit. One anchor is a holding game. Named by the points held, low first: \"2-4\". Early, with both sides undeveloped and many checkers back on both sides, it isn't one yet.\n  - **Least deficit to take a double** (backgammon101; four checkers back, a sound home board): 1-2: 90 pips; 1-3 and 1-4: 60; 2-3, 2-4 and 2-5: 50; none published for the other pairs. Robertie's figures for the 1-3 against a 5-point prime: 49 behind a pass, 55 a bare take, 65 an easy take and a bare double. A fifth checker back on the edge of the prime needs about 10 pips more, on the ace point about 15 more; a broken home board 10 to 15 more. Below the figure the back game is short of timing; well above it, timed. The leader doubles when its checkers are free and it holds three points in front of the anchors (backgammon101).\n  - **Ranking** (opinions differ; quote them as the sources'). Robertie (\"Backgame Timing\"; the 1-5: \"Saving a Weak Back Game\"; the 2-5: \"A Tactic Against a Back Game\"): 2-4 best, 2-3 next; then the high back games (2-5, 3-4, 3-5, 4-5: hard to prime, slow to give shots, fewer gammons lost); then the deep ones (1-2, 1-3: the most shots, the hardest to time, the most gammons and backgammons lost); last the 1-4 and 1-5, little more than ace-point games (the 1-5 gives extra shots only while the leader clears its bar and 6 points). Ortega: best 2-3, 1-3, 2-4; widely separated pairs (1-4, 1-5, 2-5) weak. The more shots a formation gives, the more timing it needs.\n  - **Timing by count.** The turns a side can keep moving before its home board breaks, against the turns the leader needs before it must clear points: spare pips against the leader's bear-in pips, about 8 a turn (Woolsey counts turns, not a formula). Lifelines: the midpoint or a point in the leader's outfield, and spares on the anchors that can still get out. A number the back checkers can't play (6s when the leader holds the point six away; against the 1-2, 5s too) is played at home and burns the board. Being hit adds timing.\n  - **Giving it up.** When the home board is about to break up (Goldfarb); signs: forced off an anchor, checkers buried on the 1 and 2 points, no number that plays without damage. The higher anchor goes first; the ace point or the deeper anchor stays (Goldfarb, Woolsey, Robertie). With a big double in a marginally timed back game, run the front anchor and play a well-timed ace-point game (Robertie). Never make your own ace point (Woolsey). Without a home board, holding both anchors does nothing; an extra win is worth two gammons saved, so the middle play is often right (Robertie).\n  - **Against one.** Don't hit loose checkers when a safe play exists; hit only what costs the other side no timing (Robertie; the theme \"a hit gives a back game timing\").\n- **Sources**, to name an idea, not to quote: [backgammon101, \"Doubling in backgames\"](https://backgammon101.com/doubling-in-backgames/); [Robertie, \"Backgame Timing\"](https://thegammonpress.com/mar-15-2022-backgame-timing/); [Robertie, \"Saving a Weak Back Game\"](https://thegammonpress.com/july-15-2019-saving-a-weak-back-game/); [Robertie, \"A Tactic Against a Back Game\"](https://thegammonpress.com/nov-01-2019-a-tactic-against-a-back-game); [Ortega, \"The Back Game\"](https://bkgm.com/articles/Ortega/TheBackgame/); [Woolsey, \"Anatomy of a Backgame\"](https://bkgm.com/articles/GOL/Mar00/back.html); [Goldfarb, \"Backbreakers\"](https://bkgm.com/articles/Goldfarb/Backgames-Backbreakers/index.html); [Olsen, \"Holding Games & Back Games\"](https://www.backgammongalaxy.com/holding-games-and-back-games).";
const BG_HEAD = BG_RULES.slice(0, BG_RULES.indexOf('\n'));
const bgRulesIf = (on) => (on ? `\n\n${BG_RULES}` : '');
// The deep prompts start with the quick prompt: when the deep data carries the block, the quick prompt's copy is left
// out, so the writer, the fact verifier and the revision read it once.
function bgOnce(prompt, data) { return String(data || '').includes(BG_HEAD) ? prompt.replace(nameSwap(bgRulesIf(true)), '') : prompt; }
// PRAT facts for one side; bb is the board from that side's view (+ = that side), pt maps its points to the board's numbering.
function pratSide(bb, pt) {
  const made = (p) => bb[p] >= 2, list = (ps) => ps.length ? `${ps.length} (on point${ps.length > 1 ? 's' : ''} ${ps.map(pt).join(', ')})` : '0';
  let rear = bb[0] > 0 ? 0 : 25; for (let p = 1; p <= 24; p++) if (bb[p] < 0) { rear = Math.min(rear, p); }
  const home = [], anchors = [], blots = [], front = []; let back = bb[25];
  for (let p = 1; p <= 24; p++) {
    if (p <= 6 && made(p)) home.push(p);
    if (p >= 19 && made(p)) anchors.push(p);
    if (p >= 19 && bb[p] > 0) back += bb[p];
    if (bb[p] === 1) blots.push(p);
  }
  // the other side moves up this side's numbering: points in the six in front of its rearmost checker (the ones that block it), and the longest run among them
  let run = 0, best = 0;
  if (rear < 25) for (let p = rear + 1; p <= Math.min(24, rear + 6); p++) { if (made(p)) { front.push(p); run++; best = Math.max(best, run); } else run = 0; }
  return { home_board_points: list(home), points_blocking_the_other_sides_rearmost_checkers: rear < 25 ? `${list(front)}, longest run ${best}` : 'none (no checkers left to block)',
    back_checkers_in_the_other_home_board_or_bar: back, anchors_in_the_other_home_board: list(anchors), number_of_blots: list(blots), checkers_on_the_bar: bb[25] };
}
// How firm the verdict is: answers at each depth, and the margins at the deepest one.
function firmness() {
  const r = S.res, keys = Object.keys(r.levels).map(Number).sort((a, b) => a - b), out = [];
  const parts = (L) => { const v = cubeVerdict(L, S.pos.cube, S.pos.game).title.split(', '); return { blue: v[0], white: v[1] || '' }; };
  for (const k of keys) out.push({ level: k + '-ply', verdict: cubeVerdict(r.levels[k], S.pos.cube, S.pos.game).title });
  if (r.rollout && r.rollout.done) out.push({ level: 'rollout', verdict: cubeVerdict(r.rollout.L, S.pos.cube, S.pos.game).title, standard_error: +Math.max(r.rollout.L.nd_se || 0, r.rollout.L.dt_se || 0).toFixed(3) });
  const L = cubeLevel(), take = L.is_beaver ? L.equity_dt / 2 : L.equity_dt, dp = L.equity_dp, nd = L.equity_nd, doubled = Math.min(take, dp);
  const deep = out.slice(-3), whiteFlip = new Set(deep.map((x) => x.verdict.split(', ')[1])).size > 1, blueFlip = new Set(deep.map((x) => x.verdict.split(', ')[0])).size > 1;
  const takeMargin = Math.abs(take - dp), doubleMargin = Math.abs(doubled - nd), CLOSE = 0.04;
  return { by_depth: out, take_or_pass_margin: +takeMargin.toFixed(3), double_or_not_margin: +doubleMargin.toFixed(3),
    take_or_pass_is_borderline: takeMargin < CLOSE || whiteFlip, double_or_not_is_borderline: doubleMargin < CLOSE || blueFlip,
    note: `Margins are in equity per unit of the cube; under ${CLOSE} is borderline, and so is an answer that changed between the deepest levels. Final answer: ${parts(L).blue}, ${parts(L).white}.` };
}
// A chance in coarse words ("about one game in four"), the way a player can say it at the table.
function coarse(f, noun = 'game', nouns = 'games') {
  const A = [[1 / 6, 'one', 'six'], [1 / 5, 'one', 'five'], [1 / 4, 'one', 'four'], [1 / 3, 'one', 'three'], [2 / 5, 'two', 'five'], [1 / 2, 'one', 'two'],
    [3 / 5, 'three', 'five'], [2 / 3, 'two', 'three'], [3 / 4, 'three', 'four'], [4 / 5, 'four', 'five'], [5 / 6, 'five', 'six']];
  if (f < 0.13) return `fewer than one ${noun} in seven`;
  if (f > 0.87) return `more than six ${nouns} in seven`;
  let b = A[0]; for (const a of A) if (Math.abs(a[0] - f) < Math.abs(b[0] - f)) b = a;
  const d = f - b[0];
  return `${Math.abs(d) < 0.015 ? 'about' : d > 0 ? 'a little more than' : 'a little less than'} ${b[1]} ${b[1] === 'one' ? noun : nouns} in ${b[2]}`;
}
// White's chances against what a take needs (money only): Janowski's take points with gammons, cube dead and fully live.
function takePoint(L) {
  if (S.pos.game.type !== 'money' || !L || !L.probs) return null;
  const P = L.probs, pw = 1 - P[0], pl = P[0];
  if (pw < 0.01 || pl < 0.01) return null;
  const W = (pw + P[3] + P[4]) / pw, Lv = (pl + P[1] + P[2]) / pl;
  const dead = (Lv - 0.5) / (W + Lv), live = (Lv - 0.5) / (W + Lv + 0.5);
  return {
    white_wins: coarse(pw), white_wins_value: +pw.toFixed(3),
    gammons_among_white_losses: coarse(P[1] / pl, 'White loss', 'White losses'), gammons_among_white_wins: coarse(P[3] / pw, 'White win', 'White wins'),
    white_needs_with_the_cube_dead: coarse(dead), white_needs_with_the_cube_dead_value: +dead.toFixed(3),
    white_needs_with_full_use_of_the_cube: coarse(live), white_needs_with_full_use_of_the_cube_value: +live.toFixed(3),
    note: 'Cubeless chances before Blue rolls. Janowski: the taker needs (L-0.5)/(W+L) with the cube dead and (L-0.5)/(W+L+0.5) with full use of it (W, L = White\'s average win and loss in points). Real positions sit between the two: nearer the full-use figure in long, fluid games; at the dead figure in last-roll positions. Write these in the words given (the _value fields are only for checking), and let the engine\'s verdict decide near the line.',
  };
}
function promptCube(t, facts) {
  const { groups, extra } = cubeCounts(facts), bear = facts.bear, L = t.L, b = S.pos.board, [pm, po] = pips(b), k = keith(b), race = isRace(b), lead = ((po - pm) / pm * 100).toFixed(1);
  const d = S.pos.cube.owner === 1 ? 'redouble' : 'double', f = firmness(), short = race && pm + po < 30;
  const blue = pratSide(b, (p) => p), white = pratSide(flip(b), (p) => 25 - p);
  const rows = facts.rows, leave = rows.filter((r) => r.white_shots > 0), avgShots = rows.reduce((a, r) => a + r.w * r.white_shots, 0) / 36;
  const close = f.take_or_pass_is_borderline || f.double_or_not_is_borderline;
  const tp = race && !short ? takePoint(L) : null, access = extra.cube_access, bgc = backGameData(b);
  // (step 7.3d, rule 4) double now or wait: the quick explanation gets only the count's one line (no engine: page code)
  const wdf = waitDoubleNow(), wdq = wdf ? `\n# Double now or wait (an exact count of the 1,296 sequences of Blue's roll and White's reply, computed on the phone)\n${wdf.line[0].toUpperCase()}${wdf.line.slice(1)}.\n` : '';   // short races: count rolls instead; with contact no take point (S5, item 13: "never a take point")
  const sw = [
    access ? '- Cube access comes first: after some of Blue\'s rolls White doubles Blue out (cube_access in the data); explain the verdict through it.' : '',
    bear ? '- Bear-off: start from the exact counts, with the missing rolls.' : '',
    race ? (short ? '- Short race (under 30 pips in total): count rolls (last roll, near-last roll, cube access); don\'t cite Keith, 8-9-12 or the 10% rule.' : '- Race: the Keith count and the 8-9-12 rule, from the data above; White\'s chances against the take point if it helps.')
      : `- Contact: one PRAT bullet (Position, Race and Threats, each with its fact, and "Blue leads in N of 3"); then market losers as counts of Blue's rolls, or cash or play on when Blue is past the take; gammons in words when they matter. Never a take point or a winning chance: they can't be seen over the board.`,
    close ? '- Borderline: give the case for each answer (1c.3) instead of arguing for one.' : '',
  ].filter(Boolean).join('\n');
  const raceTxt = race ? `Pure race.${short ? ' Under 30 pips in total: count rolls; Keith, 8-9-12 and the 10% rule don\'t apply.' : ` Keith counts: Blue ${k.blue} (+1/7 for being on roll = ${k.blue_on_roll}), White ${k.white}; Blue's count is ${Math.abs(k.margin)} ${k.margin >= 0 ? 'above' : 'below'} White's (Blue's higher count = Blue behind).`}` : 'Contact remains: no race formulas (Keith, 8-9-12) — use PRAT.';
  return `${RULES}\n\n---\n# The position\n${gameText()}\n${boardText(b)}\nBlue is on roll and deciding whether to ${d}; White decides whether to take.\n\n# Engine cube verdict (Open Sage ${S.res.rollout && S.res.rollout.done ? 'rollout' : S.res.depth + '-ply'}; per unit of the current cube, from Blue's side)\nNo ${d} ${L.equity_nd.toFixed(3)}; ${d}/take ${(L.is_beaver ? L.equity_dt / 2 : L.equity_dt).toFixed(3)}; ${d}/pass ${L.equity_dp.toFixed(3)}${L.is_beaver ? `; ${d}/beaver ${L.equity_dt.toFixed(3)}` : ''}.\nVerdict: ${t.v.title}. Blue: ${t.v.you}${t.v.youCost}. White: ${t.v.opp}${t.v.oppCost}.\n\n# How firm the verdict is\n${JSON.stringify(f)}\n${close ? `BORDERLINE (${[f.double_or_not_is_borderline ? 'double or not' : '', f.take_or_pass_is_borderline ? 'take or pass' : ''].filter(Boolean).join('; ')}): follow 1c.3 (Borderline) in the rules.` : 'Clear-cut: explain the engine\'s answer.'}\n\n# Race\nPip counts: Blue ${pm}, White ${po}; Blue ${pm <= po ? 'leads' : 'trails'} by ${Math.abs(po - pm)} pips, ${Math.abs(lead)}% of Blue's count. ${raceTxt}\n${bgc ? `\n# Back game (the position's facts, counted from the board)\n${JSON.stringify({ back_game: bgc })}${bgRulesIf(true)}\n` : ''}${tp ? `\n# Take point (money; White's chances against what a take needs; write them in these words, never as percentages)\n${JSON.stringify(tp)}\n` : ''}${race ? '' : `\n# PRAT facts (computed on the phone; board numbering)\nPosition, Blue: ${JSON.stringify(blue)}\nPosition, White: ${JSON.stringify(white)}\nRace: Blue ${pm}, White ${po} (see above).\nThreats, Blue: ${extra.threats.blue_rolls_of_36_that_hit_or_make_a_point} of Blue's 36 rolls hit or make a point next turn (list under Threats and market).\nThreats, White: after Blue's best play, ${leave.reduce((a, r) => a + r.w, 0)} of Blue's 36 rolls leave White a shot; White's hitting rolls average ${avgShots.toFixed(1)} of 36 across all Blue rolls.\n`}${bear ? `\n# Bear-off counts (exact, computed on the phone; quote these numbers, don't estimate)\n${JSON.stringify(bear)}\n(bears_off_this_turn_of_36: rolls that bear off every remaining checker this turn; missing_rolls: the rolls that don't (when most rolls miss, finishing_rolls lists the rolls that do and misses_with_rolls_of_36 counts the others); bears_off_within_two_turns_of_1296: sequences of two rolls, playing the first roll to give the best chance with the second. White's counts are for White's next turn, which comes after Blue's roll.)\n` : ''}${wdq}\n# Threats and market (counts of rolls, never percentages)\n${JSON.stringify(extra)}\n\n# Blue's 21 rolls, grouped by what Blue's best play does (2-ply cube evaluations of White's position afterwards)\ntake_share > 0: White's take loses on those rolls; double_share > 0: doubling gains for Blue on those rolls. blue_wins_after / blue_gammons_after: Blue's chances after that group of rolls.\n${JSON.stringify(groups)}\n\n# Write the explanation now\nFollow section 1c of the rules: the first line with the engine's verdict exactly as given (${t.v.title})${close ? ', marked as close' : ''}, with what the wrong actions cost; then two to four bullets, in the order of 1c.2; the last line "At the table:".\n${sw}\nCall the players by their checker colours, Blue and White; where the data says who a player is, add the name in parentheses at the first mention ("Blue (you)"), then the colour alone. Never a bare "you", "I" or "the opponent". Write rolls high die first (4-1, not 1-4). Market losers and threats are numbers of rolls (for example "9 of Blue's 36 rolls"), game chances coarse words; never percentages. Use only counts that appear in the data; never say "every roll" or "all" unless the data gives 36 of 36.`;
}
// (27 December 2026) "Claude is busy": the quick explanation is asked again by itself, twice at most, after a wait each time, and the
// page says so. The buttons are there meanwhile; one of them pressed (or a question begun) ends the waiting: the user has moved on.
let QUICK_WAITS = [10000, 30000];          // (let: a test may shorten them)
async function quickAsk(mine, ask) {
  for (let n = 0; ; n++) {
    try { return await ask(); } catch (e) {
      const w = QUICK_WAITS[n]; if (!e || e.code !== 'rate_limited' || w == null || S.explain !== mine || claudeWhy(e) === 'usage' || (RVX && RVX.quick)) throw e;          // (31 December 2026: in BG Play it goes into the queue at once: qkAsk)
      Object.assign(mine, { state: 'done', text: '', slow: false, qwait: `Claude is busy. The quick explanation is asked for again by itself in ${Math.max(1, Math.round(w / 1000))} seconds (${n + 1} of ${QUICK_WAITS.length}).` }); render();
      const t0 = performance.now(), waiting = () => S.explain === mine && !mine.asking && !mine.deep.length;
      while (waiting() && performance.now() - t0 < w) await new Promise((r) => setTimeout(r, 200));
      mine.qwait = ''; if (!waiting()) throw e;
      Object.assign(mine, { state: 'run', step: `Claude is writing… (asked again, ${n + 1} of ${QUICK_WAITS.length})` }); render();
    }
  }
}
// ---- (31 December 2026) a quick explanation Claude refused: it is a job of BG Play's queue (RVX.quick), so the user can go on; opened again, its
// text is found there, or where it stands
const qkWhat = (t) => { if (!RVX || !RVX.quick) return null; if (!POS) return rvWhat(t); const a = posAsk('high', '', true); return a && { ...a, ink: [meName(), oppName()] }; };
function qkFind(t) { try { const w = qkWhat(t), j = w && RVX.quick.find(w); return j && (j.ph === 'done' || j.ph === 'wait') ? JSON.parse(JSON.stringify(j)) : null; } catch (e) { return null; } }
function qkAsk(x, t, prompt, e) {
  try { const w = qkWhat(t), j = w && RVX.quick.add(w, { prompt, opts: { ...QUICK_MODEL }, method: METHOD_VERSION, tile: timingTile(), why: claudeWhy(e), error: String(e.message || '').slice(0, 250) }); if (!j) return false; qkPut(x, JSON.parse(JSON.stringify(j))); return true; } catch (e2) { return false; }
}
function qkPut(x, j) {
  const t = x.t; Object.assign(x, { state: 'done', step: '', slow: false, qerr: '', qwait: '', qj: '' });
  if (j.ph === 'done') { Object.assign(x, { text: j.md, by: j.by, at: j.at, secs: { facts: 0, claude: j.secs }, check: null, checking: false }); xcache[t.key] = { text: x.text, check: null, prompt: x.prompt, deep: x.deep, by: x.by, secs: x.secs, at: x.at }; }
  else if (j.ph === 'wait') { x.text = ''; x.qj = j.id; x.qwait = `${j.line} You can go on: it stands in “Explanations”.`; setTimeout(() => qkLook(x), 1000); }
  else if (j.ph === 'fail') x.qerr = j.line;
  if (S.explain === x) render();
}
function qkLook(x) {
  if (S.explain !== x || !x.qj) return; let j = null; try { j = JSON.parse(JSON.stringify(RVX.quick.state(x.qj) || null)); } catch (e) { j = null; }
  if (!j || j.ph !== 'wait') return qkPut(x, j || { ph: 'gone' }); const l = `${j.line} You can go on: it stands in “Explanations”.`; if (l !== x.qwait) { x.qwait = l; if (!x.asking) render(); }
  setTimeout(() => qkLook(x), 1000);
}
async function openExplain() {
  if (S.res && S.res.kind === 'checker' && S.res.done && ranked().length < 2) { toast('Only one legal play: there is nothing to compare it with'); return; }          // (its button is off; a key, a link or a kept position came here and failed)
  // (hand-off chat 4) the background pass ends first, so the prompt's rows are the same each time (bgWait)
  let w = null, bgw = null;
  // (31 December 2026) ... and takes in what this play asks for, also where its row was selected without a tap (a kept position's, a chat's): without
  // that a rollout by hand, which sets the pass going again, led to other rows than a High that rolls out by itself
  if (!xcache[explainTarget().key]) bgOn(S.res);
  if (bgLive()) { w = S.explain = { t: explainTarget(), text: '', deep: [], check: null, state: 'run', step: 'Finishing the engine’s list…', err: '' }; render(); bgw = await bgWait(); if (S.explain !== w) return; }
  if (POS) { const g0 = gen; await posSettled(); if (gen !== g0 || S.mode !== 'results' || (w && S.explain !== w)) return; }
  const t = explainTarget();
  const hit = xcache[t.key];
  S.explain = Object.assign(w || {}, { bgw, t, stale: hit ? hit.stale || '' : '', secs: hit ? hit.secs || null : null, text: hit ? hit.text : '', by: hit ? hit.by : '', at: hit ? hit.at || '' : '', check: hit ? hit.check : null, prompt: hit ? hit.prompt : '', deep: hit ? hit.deep : [], state: hit ? 'done' : 'run', step: 'Gathering the facts on the phone…', err: '', qerr: hit ? hit.qerr || '' : '', qwait: '' });
  render();
  if (xcache[t.key]) { if (POS) posSync(); return; }
  if (POS && posExplain(t)) return;      // (positions) what is kept for it, or the engine first
  const mine = S.explain;
  // BG Play: the analysis the database keeps for this decision, looked up beside the facts and shown as soon as it is found
  const tk0 = performance.now();
  let keptSecs = null;
  const keptP = rvKept(t).then((k) => { if (k !== undefined) keptSecs = Math.round((performance.now() - tk0) / 10) / 100; if (k && S.explain === mine) rvKeptShow(mine, k); if (S.explain === mine) rvH1Open(mine); return k || null; });
  if (!sampleFn && !(await keptP)) { mine.state = 'err'; mine.err = 'Claude is not available to this page here. Open ' + (POS ? 'BG Play' : 'the analyzer') + ' inside the Claude app, signed in, and allow it to ask Claude.'; render(); return; }
  let waitT = 0, stopT = 0;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  mine.abort = () => { try { ctrl && ctrl.abort(); } catch (e) {} };
  try {
    if (!(await rulesReady(false))) throw Object.assign(new Error(RULES_MISSING), { code: 'no_rules' });     // (S4, item 7)
    const tq0 = performance.now();
    const prompt = nameSwap(S.res.kind === 'checker' ? promptChecker(t, await gatherChecker(t)) : promptCube(t, await gatherCube()));
    if (S.explain !== mine) return;
    const tq1 = performance.now();
    const kept = await keptP, tqk = performance.now();
    if (S.explain !== mine) return;
    const qj = kept ? null : qkFind(t); if (qj) { mine.prompt = prompt; return qkPut(mine, qj); }          // (one refused earlier: its text, or where it stands; nothing asked)
    if (kept || rvOpened(mine)) {            // nothing is asked of Claude: the kept analysis is this decision's explanation (or BG Play's list opened it: no quick one unasked)
      mine.prompt = prompt; mine.state = 'done';
      xcache[t.key] = { text: '', check: null, prompt, deep: mine.deep, by: '', secs: null };
      const sec = (a, b) => Math.round((b - a) / 100) / 10;
      if (kept) timingLog({ level: 'kept', kind: S.res.kind, enginePass: false, total: sec(tk0, tqk), steps: [['database: the kept analysis found (beside the facts)', keptSecs], ['engine: facts for questions and the copy', sec(tq0, tq1)]] });
      render(); return;
    }
    mine.prompt = prompt; mine.step = 'Claude is writing… (uses your Claude usage)'; render();
    // Claude's permission prompt is drawn by the app, outside this page: in full screen it can't be seen.
    // So leave full screen until the first explanation has worked once on this phone.
    let ok = false; try { ok = localStorage.getItem('bgpa-sample-ok') === '1'; } catch (e) {}
    if (!ok && document.fullscreenElement) { try { await document.exitFullscreen(); } catch (e) {} }
    const qp = prompt + nameSwap(QUICK_TASK), qc = callNote(null, 'quick', qp);
    const opts = { ...QUICK_MODEL, onText: ({ text }) => { callText(qc); if (S.explain === mine) { mine.text = text; if (mine.slow) { mine.slow = false; render(); } updateExplainText(); } } };
    if (ctrl) opts.signal = ctrl.signal;
    const r = await quickAsk(mine, () => {
      clearTimeout(waitT); clearTimeout(stopT);
      waitT = setTimeout(() => { if (S.explain === mine && !mine.text) { mine.slow = true; render(); } }, 20000);
      stopT = setTimeout(() => { if (!mine.text) mine.abort(); }, 120000);
      return sampleFn(qp, opts).finally(() => { clearTimeout(waitT); clearTimeout(stopT); });
    });
    qc.r = String((r && r.text) || '').length;
    mine.text = r.text || mine.text; mine.by = whoAnswered(r, QUICK_MODEL); mine.at = new Date().toISOString();
    { const tq2 = performance.now(), sec = (a, b) => Math.round((b - a) / 100) / 10; timingCallsNext = callsRec([qc]); mine.secs = { facts: sec(tq0, tq1), claude: sec(tqk, tq2) };
      timingLog({ level: 'quick', kind: S.res.kind, total: sec(tq0, tq2), steps: [['engine: facts for the quick explanation', sec(tq0, tq1)],
        // the lookup shows in the record only when it took time: beside the facts, and any wait for it after them
        ...(keptSecs != null && keptSecs >= 0.05 ? [['database: looking for a kept analysis (beside the facts)', keptSecs]] : []), ...(sec(tq1, tqk) >= 0.1 ? [['database: waiting for that lookup after the facts', sec(tq1, tqk)]] : []),
        ['Claude: quick explanation', sec(tqk, tq2)]] }); }
    try { localStorage.setItem('bgpa-sample-ok', '1'); } catch (e) {}
    // No second pass (2026-11-29): the quick explanation is a first read, labelled as not checked.
    if (S.explain !== mine) return;
    const check = null;
    mine.check = check; mine.checking = false; mine.state = 'done'; xcache[t.key] = { text: mine.text, check, prompt, deep: mine.deep, by: mine.by, secs: mine.secs, at: mine.at }; if (POS) posKeepQuick(mine); else if (RVX && RVX.pfp && !RV.qx && mine.text) pfPut({ quick: posQuick(mine) });
  } catch (e) {
    if (claudeWhy(e) && S.explain === mine && mine.prompt && qkAsk(mine, t, mine.prompt + nameSwap(QUICK_TASK), e)) { clearTimeout(waitT); clearTimeout(stopT); return; }
    const why = e && e.code === 'no_rules' ? RULES_MISSING
      : e && e.code === 'rate_limited' ? claudeSays(e)
      : e && e.code === 'not_granted' ? 'Permission to ask Claude was not given. Explain needs it; it is asked again on the next try.'
      : e && (e.name === 'AbortError' || e.code === 'aborted') ? 'No reply from Claude after two minutes. Try again.'
      : 'Explain failed: ' + ((e && e.message) || String(e));
    // The facts are there: only the quick explanation is missing. Medium, High and a question need no more than them (mine.prompt),
    // so their buttons stay, and on a phone the decision can still go to a computer (27 December 2026; before, they went with it).
    if (mine.prompt) Object.assign(mine, { state: 'done', qerr: why, text: '', by: '', slow: false }); else { mine.state = 'err'; mine.err = why; }
  }
  clearTimeout(waitT); clearTimeout(stopT);
  if (S.explain === mine) render();
}
function checkFoot(c, retry = 'retryExplain()') {
  if (!c) return '';
  if (c.failed) return `<div class="xfoot close">Not fact-checked: the check didn't return a result. <button style="min-height:28px;margin-left:4px" onclick="${retry}">Try again</button></div>`;
  if (!c.errors.length) return '<div class="xfoot ok">✓ Fact-checked against the engine data: no errors found.</div>';
  return `<details class="xfoot ok"><summary>✓ Fact-checked: ${c.errors.length} correction${c.errors.length > 1 ? 's' : ''} made (tap to see)</summary><ul>${c.errors.map((e) => `<li><s>${esc(e.claim)}</s> → ${esc(e.fix || '')} <span class="muted">(${esc(e.why || '')})</span></li>`).join('')}</ul></details>`;
}
const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// ------------------------------------------------------------- deeper analysis (on request, with the player's question)
// Same rules and data as the quick explanation (its text only in a follow-up's prompt), plus the question; the stronger model; page tools
// so Claude can get exact engine numbers the quick pass didn't have; then the same fact-check, with the tool results.
const normPlay = (x) => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase();
function findPlay(name) {
  const list = ranked(), n = normPlay(name);
  const p = list.find((x) => normPlay(x.name) === n) || list.find((x) => normPlay(x.name).replace(/\*/g, '') === n.replace(/\*/g, ''));
  if (!p) throw new Error(`No play "${name}" in the ranking. Plays: ${list.slice(0, 12).map((x) => x.name).join('; ')}`);
  return p;
}
// Deeper analysis: the model the user analyses with in the project (Opus 5.6, high effort), named explicitly, for the
// answer and for its fact-check. If it can't answer here, the platform falls back to the most capable tier and says so.
const DEEP_MODEL = { model: 'claude-opus-5-6', effort: 'high', modelTier: 'complex' };
const QUICK_MODEL = { modelTier: 'default' };
// The levels of a standard analysis (the user's decision, 2026-11-29; the method's "The levels"): the writer and the
// fact verifier both run at the level's effort; there is no logic verifier. A page may ask for high at most.
const XLEVELS = { medium: { name: 'Medium' }, high: { name: 'High' } };
const levelOf = (l) => (XLEVELS[l] ? l : 'high');
const levelModel = (l) => ({ ...DEEP_MODEL, effort: levelOf(l) });
// The timing record of one explanation, for the tile's database (collection `timing`, one schema in every tile).
const timingTile = () => (RVX && RVX.tile ? String(RVX.tile) : RV.qx ? 'bgplay-quiz' : 'bgplay-review');
const timingId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
function timingDb(doc, id) {      // the host writes, one after another for a run (it outlives this frame)
  try { if (RVX && RVX.timing) RVX.timing(doc, id || timingId()); } catch (err) { /* the host has no database */ }
}
// (hand-off chat 4) bgWait: the seconds the explanation waited for the background pass (0: none), bgCut only when the cap cut it;
// bgDeep: the seconds a Medium or High waited for what was left of it, bgDeepCut only when its limit of 15 s cut it (1 January 2027)
function timingDoc(e, id) {
  const w = e.bgw !== undefined ? e.bgw : id && id in timingBg ? timingBg[id] : S.explain ? S.explain.bgw : null;
  return { v: 2, state: e.state || 'done', error: e.error ? String(e.error).slice(0, 300) : '', at: new Date().toISOString(), tile: timingTile(), method: METHOD_VERSION, rules: TILE_RULES, level: e.level, kind: e.kind, xgid: S.pos ? toXgid(S.pos) : '', question: !!e.question, enginePass: e.enginePass !== false,
    workers: S.workers || 0, total: e.total, steps: (e.steps || []).map((s) => ({ n: String(s[0]), s: +s[1] || 0 })), tools: e.tools || null, reasons: e.reasons !== undefined ? e.reasons : id && timingReasons[id] !== undefined ? timingReasons[id] : null,
    device: String(navigator.userAgent || '').slice(0, 160), cores: navigator.hardwareConcurrency || 0, calls: e.calls || (id && timingCalls[id] ? callsRec(timingCalls[id]) : null), bgWait: w ? w.s : 0, ...(w && w.cut ? { bgCut: true } : {}), ...(w && w.deep ? { bgDeep: w.deep.s, ...(w.deep.cut ? { bgDeepCut: true } : {}) } : {}), ...(id && timingPayNow[id] ? timingPayNow[id] : {}) };
}
// The timing log: the steps of the last 40 explanations made in this browser, to see where the time goes.
function timingLog(e, id) {
  if (!id && timingCallsNext) e = { ...e, calls: timingCallsNext }; timingCallsNext = null;
  try { timingDb(timingDoc(e, id), id); } catch (err) { /* never in the way of the answer */ }      // not awaited; at once, since BG Play's hidden page is closed right after its answer
  if (e.state === 'running') return;                                                         // the browser's own log keeps finished runs only
  try {
    const a = JSON.parse(localStorage.getItem('bgpa-timing') || '[]');
    a.push({ at: new Date().toISOString(), xgid: (S.pos ? toXgid(S.pos) : ''), workers: S.workers, ...e, ...(id && timingPayNow[id] ? timingPayNow[id] : {}) });
    localStorage.setItem('bgpa-timing', JSON.stringify(a.slice(-40)));
  } catch (err) { /* storage off */ }
}
async function copyTiming() {
  let t = '[]'; try { t = localStorage.getItem('bgpa-timing') || '[]'; } catch (e) { /* storage off */ }
  const text = `BG Position Analyzer timing log (${navigator.userAgent})\n${t}`;
  try { await navigator.clipboard.writeText(text); toast('Timing log copied: paste it into the chat'); } catch (e) { toast('Copying was blocked here', 3000); }
}
function timingFoot(steps, total, tools) {
  if (!steps || !steps.length) return '';
  const cl = steps.filter((s) => s[0].startsWith('Claude')).reduce((a, s) => a + s[1], 0), en = steps.reduce((a, s) => a + s[1], 0) - cl;
  return `<details class="xfoot muted"><summary>Timing: ${fmtSecs(total)} (engine ${fmtSecs(en)}, Claude ${fmtSecs(cl)})</summary><ul>${steps.map((s) => `<li>${esc(s[0])}: ${s[1].toFixed(1)} s</li>`).join('')}${tools && tools.calls ? `<li>Inside the Claude steps, engine tools it called (${tools.calls}): ${(tools.writer + tools.verifier).toFixed(1)} s</li>` : ''}</ul><button onclick="copyTiming()" style="min-height:28px">Copy the timing log</button></details>`;
}
// How long each level took the last time it ran here with its engine pass (this browser only; a convenience).
function levelSecs() { try { return JSON.parse(localStorage.getItem('bgpa-level-secs') || '{}') || {}; } catch (e) { return {}; } }
// A level finished here whose seconds are no measure (a High after a Medium of the same decision takes over its engine work; a question does too): Claude was used here
// all the same, which is what makes a computer ready to take a High (quiz.js hiHere). Kept apart, so that the time "last time" stays a whole run's.
function levelUsed(l) { try { const o = JSON.parse(localStorage.getItem('bgpa-level-used') || '{}') || {}; o[l] = 1; localStorage.setItem('bgpa-level-used', JSON.stringify(o)); } catch (e) { /* storage off */ } }
function levelLearn(l, secs) { try { const o = levelSecs(); o[l] = Math.round(secs); localStorage.setItem('bgpa-level-secs', JSON.stringify(o)); } catch (e) { /* storage off */ } }
const fmtSecs = (t) => (t < 90 ? `${Math.max(5, Math.round(t / 5) * 5)} s` : `${Math.round(t / 60)} min`);
const levelTime = (l) => { const t = levelSecs()[l]; return t ? `${fmtSecs(t)} last time` : 'not timed here yet'; };
// The quick explanation (the user's decision, 2026-11-29): shown at once, about 60 words, one call and no check. It is
// added to the prompt for that one call only; Medium and High build on the prompt without it.
const QUICK_TASK = `

=====
# Your task now: the quick explanation
The player is waiting and reads this first; a full analysis can follow. Ignore the answer format and the length described above. Write three short lines and nothing else, at most 60 words in all, each starting with its bold label:
**Verdict:** the best play or cube action, and what the one in question costs.
**Why:** one line of sizes from the data: for a checker play, the size of each set of rolls that matters after each play, like with like (White's shots, then the rolls on which White's best reply really hits; Blue's point-making rolls; dances; return hits), the difference first, a single roll only as an example; a line that is as true of the other play is no reason: give what is left when the two are set against each other; for a cube decision, the one decisive count.
**At the table:** one habit or count that would catch this next time.
No table, no heading, no list of other plays. The ground rules above still hold: Blue and White (a name in parentheses where the data gives one), counts of rolls and never percentages, only numbers that are in the data, shots are not hits.`;
// The project's one method for analysing a position (claude/position-analysis.md). rules.md and project-method.md are
// generated from it; every deeper analysis is stamped with this version, and the Blunder Quiz makes again any
// explanation that carries an older one or none.
const METHOD_VERSION = '2026-11-29.3';
// ---- The stamp under an explanation (2026-12-02; the user's request: "ensure consistency on what's displayed about an
// explanation. The method used, the date written, and other relevant info should all be noted regardless of how the
// explanation was called or where its displayed"). The same lines for the same data in the BG Position Analyzer (and so
// in BG Play's review page), in BG Play's Blunder Quiz (quiz.js) and in the opening tiles (xexplain.js): one copy of
// this code in each; the regen tests compare their text. TILE_RULES names the rules the tiles carry beyond method
// 2026-11-29.3 (the variants tool, the gap test, back games); every Medium, High and quick explanation made from now on
// records it, and a kept one made before TILE_RULES_AT without it says so.
// s: { kind: 'high' | 'medium' | 'quick' | 'review' | 'engine' | 'study', at (an ISO time, or a day "2026-12-02" with
// `time` "21:09"), where, link (a review's), secs, by (the writer as recorded: "Opus 5.5, effort high"), effort (a
// review's), check (the verifier's record), checks / tier / old (an engine explanation's), method, rules, engine (what
// the analysis was built on), replaced ({ kind, at, method, rules }) }. Returns the lines: [{ k, t }], k names the line.
const TILE_RULES = '2027-01-01.2', TILE_RULES_LABEL = 'a cube decision compared with the nearest reference position, its board drawn: TACO, and the borderline boards of the books, each difference tested', TILE_RULES_AT = '2027-01-01T17:00:00Z';
const STAMP_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const STAMP_KIND = { high: 'High', medium: 'Medium', quick: 'Quick explanation', review: 'Full game review', engine: 'Engine explanation', study: 'Reply study' };
const STAMP_WAS = { high: 'the High', medium: 'the Medium', review: 'the full game review\'s section', engine: 'the engine explanation' };
function stampWhen(at, time) {         // "2 Dec 2026, 21:14" in local time; a day alone ("2026-12-02") gives the day only
  const s = String(at || ''), m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return `${+m[3]} ${STAMP_MON[+m[2] - 1]} ${m[1]}${/^\d{1,2}:\d{2}$/.test(String(time || '')) ? `, ${time}` : ''}`;
  const t = Date.parse(s); if (!s || isNaN(t)) return '';
  const d = new Date(t), p = (n) => String(n).padStart(2, '0');
  return `${d.getDate()} ${STAMP_MON[d.getMonth()]} ${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}
const stampDay = (at) => stampWhen(at).replace(/, \d{1,2}:\d\d$/, '');
const stampSecs = (t) => (t < 90 ? `${Math.max(5, Math.round(t / 5) * 5)} s` : `${Math.round(t / 60)} min`);
const stampWho = (by) => { const b = String(by || '').trim(), m = /^(.+?), effort (\w+)$/.exec(b); return m ? `${m[1]} at ${m[2]} effort` : b; };
// What an analysis was built on, read from the deep pass's timing steps when it wasn't recorded ('' when they don't say); the same words
// whether it was rolled out for it or before (29 December 2026)
function stampEngine(steps) {
  let n = 0, seen = false, m;
  for (const x of Array.isArray(steps) ? steps : []) {
    const s = String(Array.isArray(x) ? x[0] : (x && x.n) || '');
    if (/^engine: (rollout of the cube decision|no rollout needed \(the cube decision )/.test(s)) return 'Open Sage, a rollout of the cube decision';
    if ((m = /^engine: rollout of (\d+) plays? \((\d+) more already rolled out\)/.exec(s))) { n += +m[1] + +m[2]; seen = true; }
    else if ((m = /^engine: (?:rollout, second round, |no rollout needed \()(\d+) plays?/.exec(s))) { n += +m[1]; seen = true; }
  }
  return seen ? `Open Sage, rollout of ${n} play${n === 1 ? '' : 's'}` : '';
}
function stampChecked(c) {             // the verifier's result, in the words of the verified footer (2026-11-29)
  if (c.v === 2) {
    const part = [c.factsFailed ? 'the fact verifier gave no result' : `${+c.n || 0} statement${+c.n === 1 ? '' : 's'} checked, ${+c.wrong || 0} wrong or unsupported`];
    if (!c.noLogic) part.push(c.logicFailed ? 'the logic verifier gave no result' : `${+c.logic || 0} reasoning finding${+c.logic === 1 ? '' : 's'}`);
    return `${c.noLogic ? 'facts verified' : 'facts and reasoning verified'}${c.by ? ` by ${stampWho(c.by)}` : ''}: ${part.join('; ')}${c.revised ? '; the writer revised once' : ''}${c.lintLeft ? `; ${c.lintLeft} code-check note${c.lintLeft === 1 ? '' : 's'} left` : ''}${c.reasons && c.reasons.case ? (c.reasons.declared && c.reasons.accepted ? '; reasons declared and tested' : '; the reasons were not all tested before writing (see the corrections)') : ''}`;
  }
  const n = Array.isArray(c.errors) ? c.errors.length : 0;
  return `fact-checked${c.by ? ` by ${stampWho(c.by)}` : ''}: ${n ? `${n} correction${n > 1 ? 's' : ''} made` : 'no errors found'}`;
}
function stampLines(s) {
  const L = [], c = s.check && typeof s.check === 'object' ? s.check : null, at = Date.parse(s.at || '');
  // "Written before the tile's current rules": a Medium or High that records older rules than TILE_RULES (S5, F1: a
  // rules date is "YYYY-MM-DD.N"), or one that records none and was made before TILE_RULES_AT
  const older = (r) => { const x = String(r).split('.'), y = TILE_RULES.split('.'); return x[0] < y[0] || (x[0] === y[0] && +x[1] < +y[1]); };
  const before = (s.kind === 'high' || s.kind === 'medium') && (s.rules ? older(s.rules) : !isNaN(at) && at < Date.parse(TILE_RULES_AT));
  L.push({ k: 'head', t: [STAMP_KIND[s.kind] || 'Analysis', stampWhen(s.at, s.time), s.where || '', +s.secs > 0 ? `took ${stampSecs(+s.secs)}` : ''].filter(Boolean).join(' · ') });
  let who = '';
  if (s.kind === 'quick') who = `Written by ${stampWho(s.by) || 'a model not recorded'}; not checked.`;
  else if (s.kind === 'review') who = s.by ? `Written by ${s.by}${s.effort ? ` at ${s.effort} effort` : ''}.` : s.effort ? `Written at ${s.effort} effort.` : 'Model and effort not recorded.';
  else if (s.kind === 'engine') {
    const k = s.checks || {};
    who = s.old ? 'Written before the standard method (no verifiers).' : `Written by ${stampWho(s.by) || 'Claude Opus 5.5'}${k.n ? `; ${k.n} statements checked against the engine, ${k.wrong ? `${k.wrong} corrected` : 'none wrong'}` : ''}${s.tier === 'mid' ? '; checked, not the full method: the reasoning was not separately verified' : k.logic ? `; ${k.logic} reasoning point${k.logic === 1 ? '' : 's'} revised` : ''}${k.note ? `; ${k.note}` : ''}.`;
  } else if (s.kind === 'study') who = s.by ? `Written by ${stampWho(s.by)}.` : '';
  else who = `Written by ${stampWho(s.by) || 'a model not recorded'}${c && !c.failed ? `; ${stampChecked(c)}.` : c ? '. Not fact-checked: the check didn\'t return a result.' : '.'}`;
  if (who) L.push({ k: 'who', t: who });
  const meth = s.method ? `Method ${s.method}${s.rules ? `, tile rules ${s.rules}` : before ? ` (tile rules before ${TILE_RULES})` : ''}.` : s.rules ? `Tile rules ${s.rules}.` : '';
  if (meth || s.engine) L.push({ k: 'method', t: [meth, s.engine ? `Engine: ${s.engine}.` : ''].filter(Boolean).join(' ') });
  const r = s.replaced && typeof s.replaced === 'object' ? s.replaced : null;
  if (r) L.push({ k: 'replaced', t: `Replaces ${STAMP_WAS[r.kind] || 'the earlier analysis'}${stampDay(r.at) ? ` of ${stampDay(r.at)}` : ''}${r.method ? ` (method ${r.method}${r.rules ? `, tile rules ${r.rules}` : ''})` : ''}.` });
  if (before) L.push({ k: 'before', t: `Written before the tile's current rules (${TILE_RULES}: ${TILE_RULES_LABEL}); New High would use them.` });
  return L;
}
// What a New Medium or High replaces, in the words of the notes over and under the buttons: "the kept High of 30 Nov 2026"
const STAMP_KEPT = { high: 'High', medium: 'Medium', review: 'full game review section', engine: 'engine explanation' };
const stampOver = (w) => `the kept ${STAMP_KEPT[w && w.kind] || 'analysis'}${w && stampDay(w.at) ? ` of ${stampDay(w.at)}` : ''}`;
const stampNewNote = (w, stop) => `New Medium or New High writes this analysis again with the current method and tile rules; it replaces ${stampOver(w)} when it finishes (${stop}).`;
// What a New Medium or High would replace, as its document records it (no text): { kind, at, method, rules }
function stampWas(k) {
  if (!k || typeof k !== 'object') return null;
  const o = { kind: k.kind === 'review' || k.kind === 'engine' ? k.kind : k.level === 'medium' ? 'medium' : 'high' };
  for (const f of ['at', 'method', 'rules']) if (k[f]) o[f] = String(k[f]);
  return o;
}
// Where this page's analyses are made (BG Play's review page names itself)
const xWhere = () => (RV.qx ? String(RV.qx.where || '') || ({ 'opening-quiz': 'Opening Quiz', 'opening-trainer': 'Opening Trainer' })[RVX && RVX.tile] || 'Blunder Quiz' : POS ? 'BG Play positions' : 'BG Play review page');
// The stamp as this page draws it: muted lines under the text; the corrections open from the second line, and a check
// that gave no result keeps its Try again.
function stampHtml(s, retry) {
  const c = s.check && typeof s.check === 'object' ? s.check : null, fixes = c && !c.failed && Array.isArray(c.errors) ? c.errors : [];
  return stampLines(s).map((l) => {
    let h = esc(l.t);
    if (l.k === 'head' && s.link && s.where && /^https:\/\//.test(s.link)) h = h.replace(esc(s.where), `<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.where)}</a>`);
    if (l.k === 'who' && fixes.length) return `<details class="xfoot muted xstamp"><summary>${h} (tap to see)</summary><ul>${fixes.map((e) => `<li>${esc(e.claim)} <span class="muted">(${esc(e.why || '')})</span>${e.fix ? ` → ${esc(e.fix)}` : ''}</li>`).join('')}</ul></details>`;
    if (l.k === 'who' && c && c.failed && retry) h += ` <button style="min-height:28px;margin-left:4px" onclick="${retry}">Try again</button>`;
    return `<div class="xfoot muted xstamp">${h}</div>`;
  }).join('');
}
// A finished Medium or High of this explanation (S.explain.deep), as the stamp takes it
const deepStamp = (d) => ({ kind: d.level === 'medium' ? 'medium' : 'high', at: d.at || '', where: d.where || xWhere(), secs: d.secs || 0, by: d.by || '', check: d.check || null,
  method: d.method || '', rules: d.rules || '', engine: d.engine || stampEngine(d.timing), replaced: d.replaced || null });
// The quick explanation's stamp, under its text (made by this page now: the page's method and rules)
const quickStamp = (x) => ({ kind: 'quick', at: x.at || '', where: xWhere(), secs: x.secs ? x.secs.facts + x.secs.claude : 0, by: x.by, method: METHOD_VERSION, rules: TILE_RULES, ...((x.deep && x.deep.qs) || {}) });
function quickStampHtml(x) {
  if (!x || x.state !== 'done' || !x.text || !x.by) return '';
  return stampHtml(quickStamp(x));
}
// (K41) The stamp of an explanation as the copy packet quotes it: the lines the page shows under it, on one line
const xStampOf = (d) => (d.kept ? rvKeptStamp(d) : deepStamp(d));
const packetStamp = (s) => `Stamp: ${stampLines(s).map((l) => l.t).join(' | ')}`;
function whoAnswered(r, asked) {
  if (!r) return '';
  if (asked.model && r.modelApplied === asked.model) return `Opus 5.6, effort ${asked.effort}`;
  const tier = { complex: 'the most capable tier', default: 'the everyday tier', quick: 'the quick tier' }[r.modelTierApplied] || r.modelTierApplied || 'the platform\'s choice';
  return asked.model ? `${tier} (Opus 5.6 wasn't available)` : tier;
}
// The `variants` tool (2026-12-02): what-if positions that differ from the position after one play of the ranking only
// in where some checkers stand, each valued with White on roll at VARIANTS_PLY (the worker's cube evaluation of the
// position seen from White, reported as Blue's no-double equity), all sent to the worker pool together. For the
// method's rule "When the tables don't show the cause". Points are numbered from Blue's side; the bars and the
// borne-off checkers are "bar" and "off"; each move takes ONE checker of one side, in order.
let VARIANTS_PLY = 3;
const varPly = () => (S.explain && S.explain.varPly) || VARIANTS_PLY;          // (1 January 2027) 4 where 3-ply cannot tell the two compared plays apart (testLevel, rules-list.js)
const VAR_SIDES = () => ({ blue: meName().toLowerCase(), white: oppName().toLowerCase() });   // the names the model sees
function varUnswap(t) {            // a model's own words (a label), put in internal names so that nameSwap gives them back unchanged
  const me = meName(), op = oppName(); if (me === 'Blue' && op === 'White') return String(t);
  const m = { [me.toLowerCase()]: 'blue', [op.toLowerCase()]: 'white' }, esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(t).replace(new RegExp(`(?<![A-Za-z])(${esc(me)}|${esc(op)})(?![A-Za-z])`, 'gi'), (x) => {
    const v = m[x.toLowerCase()]; return x === x.toUpperCase() ? v.toUpperCase() : x === x.toLowerCase() ? v : v[0].toUpperCase() + v.slice(1); });
}
// One variant: the board (Blue's view, b[0] White's bar, b[25] Blue's bar) after its moves, or the list of what is wrong.
function varApply(base, v, i) {
  const b = base.slice(), errs = [], label = String((v && v.label) || `variant ${i + 1}`), side = VAR_SIDES();
  const name = `variant "${label}"`;
  let moves = v && v.moves == null ? [] : v && v.moves;
  if (typeof moves === 'string') {            // the form the tool's schema asks for: "blue 24>23, blue 8>6" ("" = unchanged)
    const parts = moves.split(/[,;\n]+/).map((t) => t.trim()).filter(Boolean), bad = [];
    moves = parts.map((t) => { const m = /^([A-Za-z]+)\s+([A-Za-z0-9]+)\s*(?:->|>|\u2192|\/|\bto\b)\s*([A-Za-z0-9]+)$/i.exec(t); if (!m) bad.push(t); return m ? { who: m[1], from: m[2], to: m[3] } : null; });
    if (bad.length) return { label, errs: [`${name}: cannot read the move${bad.length > 1 ? 's' : ''} "${bad.join('", "')}" (write each as "${side.blue} 24>23", separated by commas)`] };
  }
  if (!Array.isArray(moves)) return { label, errs: [`${name}: moves must be a text such as "${side.blue} 24>23, ${side.blue} 8>6" (an empty text is the unchanged position)`] };
  const loc = (x) => { const s = String(x == null ? '' : x).trim().toLowerCase(); if (s === 'bar' || s === 'off') return s; const n = Number(s); return Number.isInteger(n) && n >= 1 && n <= 24 ? n : null; };
  const offOf = (b, blue) => { const c = counts(b); return 15 - (blue ? c.me : c.opp); };
  moves.forEach((m, j) => {
    const w = String((m && m.who) || '').trim().toLowerCase(), blue = w === side.blue ? true : w === side.white ? false : null;
    const f = loc(m && m.from), t = loc(m && m.to), say = `${name}, move ${j + 1} (${m && m.who} ${m && m.from} to ${m && m.to})`;
    if (blue === null) { errs.push(`${say}: who must be "${side.blue}" or "${side.white}"`); return; }
    if (f === null || t === null) { errs.push(`${say}: from and to must be a point 1 to 24, "bar" or "off"`); return; }
    if (f === t) { errs.push(`${say}: from and to are the same`); return; }
    const sg = blue ? 1 : -1, who = blue ? side.blue : side.white, other = blue ? side.white : side.blue;
    if (f === 'bar') { const k = blue ? 25 : 0; if (b[k] < 1) { errs.push(`${say}: ${who} has no checker on the bar`); return; } b[k]--; }
    else if (f === 'off') { if (offOf(b, blue) < 1) { errs.push(`${say}: ${who} has no checker borne off`); return; } }
    else { if (b[f] * sg < 1) { errs.push(`${say}: point ${f} holds no ${who} checker`); return; } b[f] -= sg; }
    if (t === 'bar') b[blue ? 25 : 0]++;
    else if (t !== 'off') { if (b[t] * sg < 0) { errs.push(`${say}: point ${t} holds a ${other} checker (move that one first, to the bar to hit it)`); return; } b[t] += sg; }
  });
  if (!errs.length) {
    const c = counts(b);
    if (c.me > 15 || c.opp > 15 || offOf(b, true) < 0 || offOf(b, false) < 0) errs.push(`${name}: a side would not have 15 checkers (Blue ${c.me} on the board and bar, White ${c.opp})`);
  }
  return { label, b, errs };
}
// What a variant changes, in words a model can quote: "Blue: 24 from 1 to 0, 23 from 2 to 3".
function varChanged(a, b) {
  const part = (blue) => {
    const sg = blue ? 1 : -1, n = (x, k) => (k === 'bar' ? x[blue ? 25 : 0] : k === 'off' ? 15 - (blue ? counts(x).me : counts(x).opp) : Math.max(0, x[k] * sg)), out = [];
    for (const k of ['bar', ...Array.from({ length: 24 }, (_, i) => 24 - i), 'off']) { const p = n(a, k), q = n(b, k); if (p !== q) out.push(`${k} from ${p} to ${q}`); }
    return out.length ? `${blue ? 'Blue' : 'White'}: ${out.join(', ')}` : '';
  };
  return [part(true), part(false)].filter(Boolean).join('; ') || 'nothing (the unchanged position)';
}
// Blue's no-double equity with White on roll, for each board: the cube evaluation of the flipped board, White's game context.
async function varValues(boards, g, ply) {
  const wg = { ...g, co: g.co === 1 ? 2 : g.co === 2 ? 1 : 0, a1: g.a2, a2: g.a1 };
  return Promise.all(boards.map((b) => job({ cmd: 'cube', board: flip(b), ply, g: wg })));   // White's cube evaluations
}
// White's cube action from one of those evaluations (White's equities per unit of the cube), in the words of the page's
// cube verdicts, and by how much doubling beats not doubling for White (positive = White should double).
function varCube(c, g, game) {
  const owner = g.co === 1 ? 2 : g.co === 2 ? 1 : 0;                       // from White's side
  if (owner === 2) return { white_cube: 'Blue owns the cube: White cannot double', white_double_gain: null };
  const v = cubeVerdict(c, { value: g.cv, owner }, game), take = c.is_beaver ? c.equity_dt / 2 : c.equity_dt;
  const doubled = Math.min(take, c.equity_dp, ...(game.type === 'money' && game.beaver ? [2 * take] : []));
  return { white_cube: v.title, white_double_gain: +(doubled - c.equity_nd).toFixed(3) };
}
// The XGID evaluate_xgid accepts: the position in 26 characters and exactly nine fields after it (2026-12-02: a writer's
// XGID one field short was read with the fields shifted, and the tool answered with wrong figures).
function xgidStrict(text) {
  const t = String(text || ''), m = /XGID=(\S+)/.exec(t), s = m ? m[1] : t.trim(), f = s.split(':');
  const bad = !/^[-A-Oa-o]{26}$/.test(f[0]) ? `the position part has ${f[0].length} characters` : f.length !== 10 ? `${f.length - 1} fields follow the position` : f.slice(1).some((x) => !/^-?\d+$/.test(x)) ? 'a field is not a whole number' : '';
  if (bad) throw new Error(`Not a valid XGID (${bad}): expected XGID= then the position in exactly 26 characters (- or A-O, a-o) and exactly nine fields after it, all separated by colons (cube, cube owner, turn, dice, score, score, Jacoby or Crawford, match length, cube limit), for example XGID=-b----E-C---eE---c-e----B-:0:0:1:52:0:0:1:0:10`);
}
async function variantsRun({ after, variants, versus }, g, ply, extra) {
  const p = findPlay(after), q = versus != null && String(versus).trim() !== '' ? findPlay(versus) : null;
  if (!Array.isArray(variants) || variants.length < 1 || variants.length > 8) throw new Error('variants: give a list of 1 to 8 variants, each {label, moves}');
  const vs = variants.map((v, i) => varApply(p.b, v, i)), errs = vs.flatMap((v) => v.errs);
  if (errs.length) throw new Error(errs.slice(0, 8).join('; ') + '. Nothing was valued: fix these and call again.');
  // with versus (the gap test): every variant's moves are made after both plays, and all the positions valued alike
  const ws = q ? variants.map((v, i) => varApply(q.b, v, i)) : null, werrs = ws ? ws.filter((w) => w.errs.length) : [];
  if (werrs.length) throw new Error(werrs.slice(0, 8).map((w) => `variant "${w.label}" cannot be made after ${q.name} (the play given as versus): ${w.errs.join('; ')}`).join('; ') + `. A gap test needs a change that can be made after both plays (${p.name} and ${q.name}). Nothing was valued.`);
  const more = ws ? [q.b, ...ws.map((w) => w.b)] : extra ? [extra.b] : [], n = vs.length + 1;
  const cubes = await varValues([p.b, ...vs.map((v) => v.b), ...more], g, ply), eq = cubes.map((c) => -c.equity_nd);
  return { p, eq: eq.slice(0, n), vs, cubes: cubes.slice(0, n), q, ws, eqv: eq.slice(n) };
}
function variantsTool(T, g, log) {
  const s = VAR_SIDES(), pt = { type: 'string' };          // a string, so that "bar" and "off" fit; a number is accepted too
  return T('variants', nameSwap(`What-if positions: the position after one play of the ranking with some checkers moved, each valued with White on roll at ${varPly()}-ply, up to 8 in one call. For finding which difference between two plays carries the cost; a variant need not be reachable by a legal play. Points are numbered from Blue's side (Blue moves 24 down to 1, White 1 up to 24); "bar" is that side's bar, "off" its borne-off checkers. A move takes ONE checker to a place with none of the other side's (moves apply in order; to hit, first move the other side's checker to the bar). Returns Blue's equity for each variant, its difference from the unchanged position (negative = worse for Blue) and White's cube action. Gap test: to see whether one difference on the board is why a play is better, make the small change that takes it away and give \`versus\`; the result says how much of the gap between the two plays is left.`),
    { after: { type: 'string', description: 'the play exactly as named in the ranking; the variants change the position after it' },
      variants: { type: 'array', minItems: 1, maxItems: 8, description: 'the what-if positions, 1 to 8',
        items: { type: 'object', required: ['label', 'moves'], properties: {
          label: { type: 'string', description: 'a short name for the variant' },
          // a text, not a list of objects: the platform refuses a tool whose input schema nests deeper than 8 (found 2026-12-02)
          moves: { ...pt, description: 'the checkers moved, one checker a move, each written "<' + s.blue + ' or ' + s.white + '> <from>><to>" and separated by commas, for example "' + s.blue + ' 24>23, ' + s.blue + ' 8>6"; a place is a point 1 to 24 (numbered from ' + meName() + '\'s side), bar or off; "" = the unchanged position' } } } },
      versus: { type: 'string', description: 'optional (the gap test): another play of the ranking, exactly as named there; each variant\'s moves are then made after both plays, and the result gives the gap between them with and without the change' } },
    (input) => variantsExec(input, g, log), ['versus']);
}
// ---- The gap test (2026-12-02, the user's rule "No cause without a test" and the gap test of method 2026-12-02.1):
// `variants` with `versus` values every variant after both compared plays and returns the gap between them with and
// without the change; the writer declares its reasons with `reasons`, which checks each against the tests run.
const GAP_CAUSE = 0.5;      // share of the gap removed: half or more = the cause, or the main part of it
const GAP_PART = 0.25;      // a quarter to a half = part of the gap; less = not a reason
const GAP_MIN = 0.02;       // below this gap between the plays no share is given (null)
const CASE_PART = 0.75;     // the largest Why group carries at least this part of the gap: the case applies
const GAP_READING = { cause: 'the cause, or the main part of it', part: 'part of the gap: say so', none: 'not a reason: the gap stayed' };
const gapShare = (gu, gap) => (Math.abs(gu) < GAP_MIN ? null : (gu - gap) / gu);
const gapReading = (s) => (s == null ? null : s >= GAP_CAUSE ? GAP_READING.cause : s >= GAP_PART ? GAP_READING.part : GAP_READING.none);
const gapLabel = (t) => String(t == null ? '' : t).trim().toLowerCase();
// The case "When the tables don't show the cause": the 3-ply Why section's group with the largest share does the same
// thing after both plays ("no hit | no hit") and carries at least CASE_PART of the gap. False for cube decisions, for
// opening positions ranked from the book and without a 3-ply Why section.
function causeHidden(why, o) {
  o = o || {};
  if (o.cube || o.bookOpening || !why || why.gap_3ply == null || !Array.isArray(why.groups) || !why.groups.length) return false;
  const top = why.groups.reduce((a, b) => (Math.abs(b.share) > Math.abs(a.share) ? b : a));
  const h = String(top.group || '').split(' | ');
  return h.length === 2 && h[0] === h[1] && top.part_of_gap != null && top.part_of_gap >= CASE_PART;
}
// (25 December 2026, the swap test; rules/cards/swap.md) the same case when the groups cancel: those that favour the worse
// play add up to half the gap or more, so no list of White's rolls is what separates the plays. The part they give back, or 0.
const CANCEL_PART = 0.5;
function groupsCancel(why, o) {
  o = o || {};
  if (o.cube || o.bookOpening || !why || why.gap_3ply == null || Math.abs(why.gap_3ply) < GAP_MIN || !Array.isArray(why.groups)) return 0;
  const back = why.groups.reduce((s, gr) => s + (gr.share * why.gap_3ply < 0 ? Math.abs(gr.share) : 0), 0) / Math.abs(why.gap_3ply);
  return back >= CANCEL_PART ? back : 0;
}
function cancelText(best, other, back) {
  return `# This position is the case "When the tables don't show the cause": the groups cancel
Some of White's rolls play better after ${other}, others after ${best}: the groups that favour ${other} give back ${back.toFixed(2)} of the gap. So neither side's list of rolls says why ${best} is better than ${other}. Follow that special rule. Before you write:
1. Set the groups against each other and see what is left.
2. Start from the what-ifs the page made, where the data has them, and find what they don't cover with \`variants\`. The one-sided test first (\`after\` ${other}, no \`versus\`): change one thing at a time that the plays leave standing differently (one checker or one point, of either side), and see which single change brings Blue's equity back to where ${best} has it. Then the other way round (\`after\` ${best}): the change that costs as much. Then say what that checker or point does where it stands that it doesn't do in the other place.
3. Call \`reasons\` once with each reason you will give, its basis, and the same sentence written for the other play (the swap test). Write only reasons it accepts.`;
}
function caseText(best, other) {
  return `# This position is the case "When the tables don't show the cause"
White's replies do the same thing after both plays, so the tables above don't say why ${best} is better than ${other}. Follow that special rule. Before you write: start from the what-ifs the page made, where the data has them, and find what they don't cover with \`variants\`; test every difference on the board you mean to give as a reason with the gap test (\`variants\` with \`versus\`); then call \`reasons\` once with each reason you will give, its basis, and the same sentence written for the other play (the swap test). Write only reasons it accepts. A count you made from the board that wasn't tested may be named as a difference, with the words that it wasn't tested, never as the reason.`;
}
// The plain call's pair: when `after` is one of the two plays the deep pass compares, the other one.
function gapPair(after) {
  const c = S.explain && S.explain.deepCase; if (!c || !c.best || !c.other || c.best === c.other) return null;
  let p; try { p = findPlay(after); } catch (e) { return null; }
  if (p.name === c.best) return { better: true, other: findPlay(c.other) };
  if (p.name === c.other) return { better: false, other: findPlay(c.best) };
  return null;
}
async function variantsExec(input, g, log) {
  const ply = varPly(), r = (x) => +x.toFixed(3), r2 = (x) => (x == null ? null : +x.toFixed(2)), game = S.pos.game, gaps = (log.gaps = log.gaps || []);
  const hasVs = input && input.versus != null && String(input.versus).trim() !== '', pair = hasVs ? null : gapPair(input && input.after);
  const { p, eq, vs, cubes, q, eqv } = await variantsRun(input, g, ply, pair && pair.other);
  const res = { play: p.name, ply, unchanged: { blue_equity: r(eq[0]), blue_pips: pips(p.b)[0], ...varCube(cubes[0], g, game) },
    variants: vs.map((v, i) => ({ label: varUnswap(v.label), changed: varChanged(p.b, v.b), blue_equity: r(eq[i + 1]), vs_unchanged: r(eq[i + 1] - eq[0]), blue_pips: pips(v.b)[0], ...varCube(cubes[i + 1], g, game) })),
    figures: `Blue's equity with White to roll, ${ply}-ply; compare variants with each other and with the unchanged position. white_cube is White's cube action in that position and white_double_gain how much doubling beats not doubling for White (White's equity per unit of the cube; positive = White should double, negative = White should not), both ${ply}-ply, from the same evaluation.` };
  if (q) {
    const gu = eq[0] - eqv[0];
    res.versus = q.name; res.gap_unchanged = r(gu); res.unchanged.versus_blue_equity = r(eqv[0]);
    vs.forEach((v, i) => {
      const gap = eq[i + 1] - eqv[i + 1], s = gapShare(gu, gap);
      Object.assign(res.variants[i], { versus_blue_equity: r(eqv[i + 1]), gap: r(gap), share_of_gap_removed: r2(s), reading: gapReading(s) });
      gaps.push({ after: p.name, versus: q.name, label: v.label, kind: 'gap', gap_unchanged: gu, gap, share: s });
    });
    res.figures += ` gap_unchanged is Blue's equity after ${p.name} minus after ${q.name} (both unchanged), gap the same difference with the variant's change made after both plays (versus_blue_equity: after ${q.name} with the change), and share_of_gap_removed the part of gap_unchanged the change took away (null when gap_unchanged is under ${GAP_MIN}), all ${ply}-ply. reading: ${GAP_CAUSE} or more of the gap gone = the cause or the main part of it, ${GAP_PART} to ${GAP_CAUSE} = part of it, less (or a gap that grew) = not a reason.`;
  } else if (pair) {
    const eo = eqv[0], gb = pair.better ? eq[0] - eo : eo - eq[0], gu = eq[0] - eo;
    res.gap_between_the_plays = r(gb);
    vs.forEach((v, i) => {
      const d = eq[i + 1] - eq[0], s = Math.abs(gb) < GAP_MIN ? null : (pair.better ? -d : d) / gb;
      res.variants[i].share_of_gap = r2(s);
      gaps.push({ after: p.name, versus: pair.other.name, label: v.label, kind: 'share', gap_unchanged: gu, gap: eq[i + 1] - eo, share: s });
    });
    res.figures += ` gap_between_the_plays is Blue's equity after ${pair.better ? p.name : pair.other.name} minus after ${pair.better ? pair.other.name : p.name}, the two plays the deep pass compares (unchanged, ${ply}-ply); share_of_gap is the part of that gap each variant's change accounts for (null when the gap is under ${GAP_MIN}).`;
  }
  return res;
}
// The writer's declaration of its reasons, checked against this step's tests (log.gaps). Kept on the answer (d.declared).
const REASON_BASES = ['table', 'test', 'none'], SWAP_WORDS = ['yes', 'no', 'true', 'false'];
function reasonsCheck(list, log, d) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 6) throw new Error('reasons: give a list of 1 to 6 reasons, each {reason, basis, source, swapped, swapped_true}');
  const bad = [];
  list.forEach((e, i) => {
    const b = String((e && e.basis) || '').trim().toLowerCase(), say = `reason ${i + 1}${e && e.reason ? ` ("${String(e.reason).slice(0, 60)}")` : ''}`;
    if (!e || !String(e.reason || '').trim()) bad.push(`${say}: the reason is empty`);
    if (!REASON_BASES.includes(b)) bad.push(`${say}: basis must be "table", "test" or "none" (got "${e && e.basis}")`);
    else if (!String((e && e.swapped) || '').trim() || !SWAP_WORDS.includes(String(e.swapped_true == null ? '' : e.swapped_true).trim().toLowerCase())) bad.push(`${say}: give in swapped the same sentence written for the other play, with its own rolls and points, and in swapped_true "yes" or "no": is that sentence true as well?`);
    else if (b === 'table' && !String((e && e.source) || '').trim()) bad.push(`${say}: for basis "table" give in source the Why group or the table count it comes from`);
  });
  if (bad.length) throw new Error(bad.join('; ') + '. Nothing was declared: fix these and call again.');
  const tests = new Map(); for (const x of log.gaps || []) tests.set(gapLabel(x.label), x);        // a label run more than once: the last run counts
  const f3 = (x) => (x == null ? '?' : x.toFixed(3)), f2 = (x) => (x == null ? '?' : x.toFixed(2));
  const rows = list.map((e) => {
    const basis = String(e.basis).trim().toLowerCase(), source = String(e.source == null ? '' : e.source), row = { reason: String(e.reason), basis, source, swapped: String(e.swapped) };
    if (['yes', 'true'].includes(String(e.swapped_true).trim().toLowerCase())) return { ...row, status: 'rejected', message: 'the swapped sentence is true as well, so this describes both plays and explains nothing: leave it out, or give only what is left when one side is set against the other, and what a test shows makes it' };
    if (basis === 'table') return { ...row, status: 'ok', message: "taken as a count from the engine's tables; the fact verifier checks it there" };
    if (basis === 'none') return { ...row, status: 'rejected', message: "not tested. If one small change takes this difference away, test it now (variants with versus) and declare again; otherwise don't give it as a reason: it may be named as a difference, with the words that it wasn't tested" };
    const t = tests.get(gapLabel(source));
    if (!t) {
      const have = [...new Set((log.gaps || []).map((x) => x.label))];
      return { ...row, status: 'no_test', message: `no variant labelled "${source}" was valued in this step${have.length ? `; the labels valued: ${have.map((x) => `"${x}"`).join(', ')}` : ': no gap test was run (call variants with versus first)'}` };
    }
    const fig = t.kind === 'gap' ? `${f3(t.gap_unchanged)} → ${f3(t.gap)}` : `share of the gap ${f2(t.share)}`;
    if (t.share == null) return { ...row, status: 'rejected', message: `the gap between the plays is under ${GAP_MIN} (${f3(t.gap_unchanged)}), too small for the test to show a cause: not a reason` };
    if (t.share >= GAP_CAUSE) return { ...row, status: 'ok', message: `the cause, or the main part of it (${t.kind === 'gap' ? 'gap ' : ''}${fig})` };
    if (t.share >= GAP_PART) return { ...row, status: 'part', message: `part of the gap (${fig}): say that it is part` };
    return { ...row, status: 'rejected', message: `the gap stayed (${fig}): not a reason. Leave it out, or say in a clause that it was tested and the gap stayed` };
  });
  const accepted = rows.every((x) => x.status === 'ok' || x.status === 'part');
  const decl = { reasons: rows, accepted };
  log.declared = decl; if (d) d.declared = decl;                     // a later call replaces the earlier declaration
  const u = (x) => varUnswap(x);                                      // the model's own words come back as written (nameSwap)
  return { accepted, reasons: rows.map((x) => ({ reason: u(x.reason), basis: x.basis, status: x.status, message: x.status === 'no_test' ? u(x.message) : x.message })),
    next: accepted ? 'Every reason is accepted: write the answer giving only these reasons, and say "part of the gap" where a reason is part of it.'
      : 'Leave out each reason marked no_test or rejected, or test it now with variants and versus and call reasons again (a later call replaces this declaration); then write giving only the accepted reasons.' };
}
function reasonsTool(T, log, d) {
  return T('reasons', 'Declare, before you write, the reasons you will give for why one play is better, each with its basis; the page checks each against this step\'s tests and the fact verifier sees the result. basis "table": a Why group or a count from the engine\'s tables (source: which); "test": a variant valued in this step by `variants` (source: its label exactly); "none": anything else, such as a count you made from the board. swapped: the same sentence written for the other play; if that is true too, the reason explains nothing. Each reason gets a status: ok; part (say that it is part of the gap); no_test or rejected (don\'t give it as a reason). Give only the reasons it accepts. A later call replaces the earlier declaration.',
    { reasons: { type: 'array', minItems: 1, maxItems: 6, description: 'the reasons you will give, 1 to 6',
      items: { type: 'object', required: ['reason', 'basis', 'source', 'swapped', 'swapped_true'], properties: {
        reason: { type: 'string', description: 'the reason in a few words' },
        basis: { type: 'string', description: 'the text "table", "test" or "none"' },
        source: { type: 'string', description: 'for "table": the Why group or table count it comes from; for "test": the label of the variant valued by variants in this step; for "none": may be empty' },
        swapped: { type: 'string', description: 'the same sentence written for the other play, with that play\'s own rolls and points' },
        swapped_true: { type: 'string', description: 'is the swapped sentence true as well? "yes" or "no"' } } } } },
    async ({ reasons }) => reasonsCheck(reasons, log, d));
}
// The code check's notes on the declaration (only in the case), and the summary kept on the check, the answer and the timing record.
function reasonsRec(d) {
  if (!d || !d.case) return null;
  const rs = d.declared ? d.declared.reasons : [];
  return { case: !!d.case.hidden, declared: !!d.declared, accepted: !!(d.declared && d.declared.accepted), rejected: rs.filter((x) => x.status === 'no_test' || x.status === 'rejected').length };
}
function reasonNotes(d) {
  if (!d || !d.case || !d.case.hidden) return [];
  if (!d.declared) return [`The reasons were not declared with the tool \`reasons\`: every reason under 'Why ${d.case.best || '…'} wins' that is a count made from the board needs a gap test.`];
  if (d.declared.accepted) return [];
  return d.declared.reasons.filter((x) => x.status === 'no_test' || x.status === 'rejected').map((x) => `Declared reason '${x.reason}' (${x.basis}): ${x.status}. It may not be given as a reason unless a gap test supports it.`);
}
const SWAP_FACT = "The swap test: write each reason the analysis gives again for the other play, with that play's own rolls and points, and check that version against the data. If it is true as well (both plays keep White out with as many rolls, say, and each has its own list of rolls that now play well for White), the sentence describes both plays and explains nothing: report it as \"unsupported\", give the swapped sentence as the evidence, and as the fix leave it out, or give only the difference between the two sides and what the tests show makes it. Fewer shots at one blot, given without the total of rolls that hit after each play beside it, is reported the same way. Do the same where a Why group is given as the reason and groups that favour the other play give half of it or more back without the text setting one against the other.";
const GAP_FACT = "List every reason the analysis gives for why one play is better. A reason must be a Why group or a count from the engine's tables above, or have a test behind it. A count the writer made from the board (which numbers get out from a point, how many points are open to land on) is a difference between the plays, not a reason. If such a count is given as a reason and the writer's tests below hold no test of it, run the test yourself in one call: `variants` with `versus`, with the one small change that takes that difference away (a point or a checker of either side moved; the same change is made after both plays). If less than a quarter of the gap goes, report the reason as \"unsupported\", give the gap before and after as the evidence, and as the fix leave the reason out or say that it was tested and the gap stayed. If no small change takes the difference away, report it as \"unsupported\" and say it could not be tested. A difference that is only named, with the words that it wasn't tested, is not a reason: leave it.";
function reasonsBlock(d) {
  const f3 = (x) => (x == null ? 'null' : x.toFixed(3)), f2 = (x) => (x == null ? 'null' : x.toFixed(2)), dc = d && d.declared, gs = (d && d.gaps) || [];
  const dl = dc ? [`Declared (the writer's last call of \`reasons\`; accepted: ${dc.accepted ? 'yes' : 'no'}):`, ...dc.reasons.map((x) => `- "${x.reason}" (basis ${x.basis}; source: ${x.source ? `"${x.source}"` : 'none given'}): ${x.status}. ${x.message}`)] : ['Declared reasons: none declared.'];
  const tl = gs.length ? [`Tests (every gap figure of ${gs.some((x) => x.page) ? 'the tests the page made for the rules above, and then of ' : ''}the writer\'s \`variants\` calls, in order):`, ...gs.map((x) => `- "${x.label}": after ${x.after}, versus ${x.versus} (${x.kind === 'gap' ? `gap test${x.page ? ', made by the page' : ''}` : `share of the gap between the compared plays${x.page ? ', made by the page' : ''}`}): gap ${f3(x.gap_unchanged)} unchanged, ${f3(x.gap)} with the change; share of the gap ${x.kind === 'gap' ? 'removed' : 'accounted for'} ${f2(x.share)}`)] : ['Tests: no tests run.'];
  return `# The writer's declared reasons and tests\n${dl.join('\n')}\n${tl.join('\n')}`;
}
// The timing record's `reasons`, by the run's record id (timingLog's callers pass no more than they did before).
const timingReasons = {};
// the rules' part of a run's record, by timing id (rulesRecord, rules-list.js): { paynow: its seconds, parts and engine copies, or its error }, ...
const timingPayNow = {};
// (the analyzer speed build, 2026-12-17) each Claude call of a run, by timing id, for the record's `calls` beside `steps`:
// [{n: quick|writer|verifier|revision, first: seconds to its first text (null: none yet), p: the prompt's characters,
// r: the reply's characters (null: no reply yet)}]. The quick explanation's record has no id: its list waits in
// timingCallsNext for the record written next without one.
const timingCalls = {};
let timingCallsNext = null;
const timingBg = {};          // (hand-off chat 4) a Medium's or High's run id -> the wait of the explanation it builds on
function callNote(list, n, prompt) { const c = { n, t0: performance.now(), f: null, p: String(prompt || '').length, r: null }; if (list) list.push(c); return c; }
const callText = (c) => { if (c && c.f == null) c.f = performance.now(); };
const callsRec = (list) => (Array.isArray(list) ? list.map((c) => ({ n: c.n, first: c.f == null ? null : Math.round((c.f - c.t0) / 100) / 10, p: c.p, r: c.r })) : null);
// The budget of a step's tools, said once to the writer (deepPrompt) and once to the fact verifier (factPrompt), and nowhere else.
const TOOL_CALLS = 10;
const TOOL_BUDGET = (writer) => (S.res && S.res.kind !== 'checker' ? 'ten calls in all; one call of `blue_roll` takes all 21 rolls, one of `evaluate_xgid` up to 8 positions' : `ten calls in all; one call of \`variants\` takes up to 8 positions${writer ? ', and `reasons` does not count' : ''}`);
// Blue's rolls for the tool blue_roll. One roll: its row as it is; several, or all: a line of text for each, so that all 21 arrive whole
// (deepTools cuts an answer at 6,000 characters).
function rollRows(rows, ask) {
  const t = String(ask == null ? '' : ask), all = /\ball\b|\bevery\b/i.test(t), two = t.replace(/\D/g, ''), names = [], bad = [];
  for (const m of all ? [] : two.length === 2 ? [[two, two]] : t.matchAll(/(\d+)(?:\s*[-\/x]\s*(\d+))?/gi)) {          // (two digits in all are one roll, however it is written)
    const x = m[1] + (m[2] || ''), k = /^[1-6][1-6]$/.test(x) && `${Math.max(+x[0], +x[1])}-${Math.min(+x[0], +x[1])}`;
    if (!k) bad.push(m[0]); else if (!names.includes(k)) names.push(k);
  }
  if (bad.length || (!all && !names.length)) throw new Error(`roll like 6-5${bad.length ? ` (cannot read ${bad.map((x) => `"${x}"`).join(', ')})` : ''}; several separated by commas; or all`);
  const got = all ? rows : names.map((k) => rows.find((x) => x.roll === k)).filter(Boolean); if (!got.length) throw new Error('roll not found');
  if (!all && names.length === 1) return got[0];
  const f = (x) => (x == null ? '-' : (+x).toFixed(3));
  return { columns: 'roll | rolls of 36 | Blue\'s best play | what it does | Blue\'s equity with no double | after double, take | Blue wins | Blue\'s gammons | White\'s replies of 36 that leave a pass | White\'s shots | notes',
    rolls: got.map((r) => [r.roll, r.w, r.play, r.tags, f(r.nd), f(r.dt), f(r.win), f(r.gammon), r.white_replies_leaving_a_pass, r.white_shots,
      [r.ends_game ? 'ends the game' : '', r.white_rolls_ending_the_game ? `White would bear off with ${r.white_rolls_ending_the_game} of 36, not with ${(r.white_rolls_not_ending_it || []).join(' ') || 'none'}` : '', r.white_cashes ? 'White doubles, Blue passes' : '', r.white_cashes_after_take ? 'after a take White redoubles, Blue passes' : ''].filter(Boolean).join('; ') || '-'].join(' | ')) };
}
// The tool evaluate_xgid: one position's answer as it always was; several: the same figures, a line of text for each position
async function evalXgids(text) {
  const t = String(text == null ? '' : text), L = t.match(/XGID=[^\s;,|]+/g) || (/\s/.test(t.trim()) ? t.trim().split(/[\s;,|]+/) : [t]);
  if (L.length === 1) return evalXgid(L[0]);
  if (L.length > 8) throw new Error(`xgid: give 1 to 8 positions in a call, not ${L.length}. Nothing was valued.`);
  const bad = L.map((x, i) => { try { xgidStrict(x); return ''; } catch (e) { return `position ${i + 1}: ${e.message}`; } }).filter(Boolean); if (bad.length) throw new Error(bad.join('; ') + '. Nothing was valued.');
  const n = (x) => (x < 0 ? '' : '+') + x.toFixed(3), out = await Promise.all(L.map(evalXgid));
  return { positions: out.map((r, i) => `${i + 1}. pips ${(r.pips || []).join('-')} | ${r.verdict ? `${r.verdict}: no double ${n(r.no_double)}, double/take ${n(r.double_take)}, double/pass ${n(r.double_pass)}`
    : r.plays.length && r.plays[0].play !== '?' ? `${r.dice}: ${r.plays.map((p) => `${p.play} ${n(p.equity_2ply)}${p.error ? ` (costs ${p.error.toFixed(3)})` : ''}`).join('; ')}` : 'no legal play'}`), figures: 'in the order given; equities at 2-ply for the side on roll in each XGID' };
}
async function evalXgid(xgid) {
  xgidStrict(xgid);
  const x = parseXgid(xgid), gx = gameG(x.game, x.cube);
  if (x.dice) {
    const ms = await job({ cmd: 'moves', board: x.board, d1: x.dice[0], d2: x.dice[1], g: gx });
    if (!ms.length) return { plays: [], note: 'no legal play' };
    const top = ms.slice(0, 8), ev = await Promise.all(top.map((m) => job({ cmd: 'eval', board: x.board, cand: m.b, ply: 2, g: gx })));
    const rows = top.map((m, i) => ({ play: m.name, equity_2ply: +ev[i].e.toFixed(3) })).sort((a, b) => b.equity_2ply - a.equity_2ply);
    return { dice: x.dice.join('-'), pips: pips(x.board), plays: rows.map((r) => ({ ...r, error: +(rows[0].equity_2ply - r.equity_2ply).toFixed(3) })) };
  }
  const c = await job({ cmd: 'cube', board: x.board, ply: 2, g: gx }), v = cubeVerdict(c, x.cube, x.game);
  return { verdict: v.title, no_double: +c.equity_nd.toFixed(3), double_take: +(c.is_beaver ? c.equity_dt / 2 : c.equity_dt).toFixed(3), double_pass: +c.equity_dp.toFixed(3), pips: pips(x.board) };
}
function deepTools(log, writer) {
  log.names = log.names || []; log.gaps = log.gaps || (writer && S.explain && S.explain.pageTests ? S.explain.pageTests.map((t) => ({ ...t, label: nameSwap(t.label) })) : []); if (writer) writer.gaps = log.gaps;     // writer: the deep answer (d) whose writer step this is; the page's own tests (rules-list.js, pageTests) count as made
  const g = S.pos.g, out = (name, input, r) => { const t = nameSwap(JSON.stringify(r)); log.push(`${name} ${JSON.stringify(input)} -> ${t}`); return t.length > 6000 ? t.slice(0, 6000) + '…' : t; };
  let calls = 0;          // (30 December 2026) `reasons` is a declaration, not a question to the engine: the one call outside the count (TOOL_BUDGET says so)
  const T = (name, description, props, run, optional = []) => ({ name, description, inputSchema: { type: 'object', properties: props, required: Object.keys(props).filter((k) => !optional.includes(k)) },
    execute: async (input) => { if (name !== 'reasons' && ++calls > TOOL_CALLS) throw new Error(`Tool budget used (${TOOL_CALLS} calls): write the answer now.`); log.names.push(name); const t0 = performance.now(); try { return out(name, input, await Promise.race([run(input || {}), new Promise((_, rej) => setTimeout(() => rej(new Error(`This engine tool took too long on this device (over ${Math.round(toolMax(name) / 1000)} s): write the answer without it.`)), toolMax(name)))])); } finally { log.ms = (log.ms || 0) + performance.now() - t0; } } });
  const tools = [];
  const evalX = T('evaluate_xgid', 'Analyse a different position given as an XGID, or up to 8 in one call (to test a what-if: a checker moved, a different roll, a different cube). With dice in the XGID: the top 8 plays by 1-ply, each valued at 2-ply. Without dice: the cube decision at 2-ply. The side on roll in the XGID is the one deciding.',
    { xgid: { type: 'string', description: 'XGID=... ; the board part in the standard 26-character form. Several: separated by spaces, at most 8' } },
    ({ xgid }) => evalXgids(xgid));
  if (S.res.kind === 'checker') {
    tools.push(T('ranking', 'The engine ranking of the plays for this roll: name, equity, error against the best, analysis depth.', {}, async () =>
      ranked().slice(0, 15).map((p) => ({ play: p.name, equity: +p.e.toFixed(3), error: +Math.max(0, p.err).toFixed(3), depth: lvTxt(p) }))));
    tools.push(T('play_facts', 'Facts about the position after one play from the ranking: blots and White\'s shots at them (rolls of 36), made points, primes, anchors, pips, Blue\'s rolls on which the engine\'s best play makes a new point next turn, exact bear-off counts.',
      { play: { type: 'string', description: 'the play exactly as named in the ranking' } }, async ({ play }) => {
        const p = findPlay(play); const [f] = await job({ cmd: 'facts', afters: [p.b], g });
        if (f.white_best_reply) {                                                             // as in the deep pass: the reply chosen at 3-ply
          const rows = await rowsSoon(p, g);
          if (rows) f.white_best_reply = replyHits3(rows);
          else { delete f.white_best_reply; f.white_best_reply_note = 'the 3-ply reply counts for this play are still being worked out on the device: call play_facts for it again in a little while, or write without them'; }
        }
        return { play: p.name, ...withBackGame(f, p.b) }; }));
    tools.push(T('compare_plays', 'White\'s 21 replies after each of two plays, each reply chosen and valued at 3-ply, grouped by what White does (hits, enters, makes a point...), with White\'s joker and awkward rolls after each: the over-the-board reason one play beats the other.',
      { better: { type: 'string', description: 'play name' }, worse: { type: 'string', description: 'play name' } }, async ({ better, worse }) => {
        const a = findPlay(better), b = findPlay(worse), [A, B] = await Promise.all([rowsSoon(a, g), rowsSoon(b, g)]);
        if (!A || !B) return { better: a.name, worse: b.name, not_ready: 'the 3-ply replies after these plays are still being worked out on the device: call compare_plays again in a little while, or write without this comparison' };
        return { better: a.name, worse: b.name, ...(await job({ cmd: 'whyGroup', A, B, ply: 3 })) }; }));
    tools.push(variantsTool(T, g, log));
    if (writer) tools.push(reasonsTool(T, log, writer));          // the writer only, a checker play only
    tools.push(...rulesTools('checker', T, g));                  // the structure table's, only where that rule fired (rules-list.js)
  } else {
    const rows = (S.res.c21 || {}).rows || [];                       // (this decision's own, also when another is opened before a call)
    tools.push(...rulesTools('cube', T, g));                         // cube_variants, only where rule 7 fired
    tools.push(T('blue_roll', 'For Blue\'s rolls in this cube decision, one, several or all 21 in one call: Blue\'s best play, what it does, White\'s cube action afterwards (2-ply), White\'s replies that would leave a pass, bear-off details.',
      { roll: { type: 'string', description: 'for example 6-5; several: 6-5, 3-3, 2-1; or all' } }, async ({ roll }) => rollRows(rows, roll)));
  }
  tools.push(evalX);
  return tools;
}
// The project's deep pass, on the phone (START-HERE "How a position answer runs", step 4, and "Close plays"):
// checker plays: a truncated3 rollout of the best play, the play in question and every play within 0.08, then the
// Why section at 3-ply between the best and the play in question; cube decisions: a truncated3 rollout while contact is left
// (29 December 2026), 4-ply in a race or a bear-off.
const ALLROLLS = (() => { const r = []; for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) r.push([a, b]); return r; })();
// One play's 21 White replies, each chosen and valued at 3-ply (the worker's replyRows with pick 3: the reply screen is
// there). One roll is one job, so each worker takes the next roll as it comes free, and the doubles go first, since
// they have the most replies (the engine orders its own roll jobs the same way). Until 2026-11-29 a play's rolls went
// out in at most four fixed chunks, which spread the doubles unevenly and left workers idle. onRoll is called as each
// roll comes back.
const ROLL_ORDER = ALLROLLS.map((_, i) => i).sort((a, b) => (ALLROLLS[b][0] === ALLROLLS[b][1]) - (ALLROLLS[a][0] === ALLROLLS[a][1]) || a - b);
async function replyRows3(after, g, onRoll) {
  const got = {};
  await Promise.all(ROLL_ORDER.map((i) => job({ cmd: 'replyRows', after, g, ply: 3, pick: 3, rolls: [ALLROLLS[i]] }).then((r) => { Object.assign(got, r); if (onRoll) onRoll(); })));
  return Object.fromEntries(ALLROLLS.map((r) => `${Math.max(r[0], r[1])}-${Math.min(r[0], r[1])}`).map((k) => [k, got[k]]));
}
// A play's 3-ply reply rows for a tool call: at once when they are kept; else worked out in the background, and the
// call waits TOOL_ROWS_WAIT ms for them and then goes on without (null). A later call finds them ready.
const TOOL_ROWS_WAIT = 8000, TOOL_MAX = 20000, toolMax = (name) => (name === 'variants' && varPly() > 3 ? 90000 : TOOL_MAX);          // (eight what-ifs after both plays at 4-ply: 18 positions)
function rowsSoon(p, g) {
  const x = S.explain; if (!x) return Promise.resolve(null);
  const kept = (x.rows3 = x.rows3 || new Map()), busy = (x.rowsBusy = x.rowsBusy || new Map());
  if (kept.has(p.name)) return Promise.resolve(kept.get(p.name));
  if (!busy.has(p.name)) busy.set(p.name, replyRows3(p.b, g).then((r) => { kept.set(p.name, r); busy.delete(p.name); return r; }, () => { busy.delete(p.name); return null; }));
  return Promise.race([busy.get(p.name), new Promise((res) => setTimeout(() => res(null), TOOL_ROWS_WAIT))]);
}
// The worker's white_best_reply counts (rolls on which the reply hits, hits two, or is a dance), from 3-ply reply rows.
function replyHits3(rows) {
  let one = 0, two = 0, dance = 0; const rolls = [];
  for (const [k, r] of Object.entries(rows)) { if (r.dance) dance += r.w; if (r.hits.length) { one += r.w; rolls.push(k); } if (r.hits.length >= 2) two += r.w; }
  return { reply_chosen_at: '3-ply', rolls_of_36_where_it_hits: one, rolls_of_36_where_it_hits_two_blots: two, rolls_of_36_where_white_dances: dance, hitting_rolls: rolls };
}
function isOpening(b) {
  const mine = b.map((v, i) => (i && i < 25 && v > 0 ? v : 0)), start = START.map((v, i) => (i && i < 25 && v > 0 ? v : 0));
  if (b[0] || b[25] || mine.join() !== start.join()) return false;
  return pips(b)[1] >= 167 - 24;            // Blue still on the starting position, White at most one roll in: turn 1 or 2
}
// ------------------------------------------------------------- pay now or pay later (S5, P2; the user's decisions of 9 December 2026)
// ---- shared/paynow.js: pay now or pay later, the test. Change it in shared/paynow.js only, then: python3 tools/build.py --write
// One question, from the sources (the user's decision of 27 December 2026; docs/specs/2026-12-27-pay-now-one-question.md):
// what does the shot buy? Only movement: pay now or pay later. A point, an anchor or a hit: the bold play against the safe
// one, which is not this theme. Pure: boards and shot counts in, no engine and nothing of the page: the analyzer's trigger
// and the Blunder Quiz's theme (quiz.js themeOf) carry it.
// Boards are the side on roll's (Blue, or you): [0] the other side's bar, [25] its own, + its own, - the other side's; `before` is the
// board before the roll, a and b the boards after the two compared plays, shotsA and shotsB the other side's rolls of 36 that could
// hit a blot after each. The two plays fit when
//   - one leaves no shot and the other leaves one;
//   - the play with the shot buys only movement: it makes no point that the safe play does not make as well (a point: 2 or
//     more checkers where there were fewer before the roll), and no checker of the other side is on the bar after either
//     play (so neither hits, and the side on roll is not attacking or closing out);
//   - the side on roll leads the race after the roll: its pip count is below the other's after each of the two plays;
//   - contact remains after each play.
// Not an opening and not a cube decision: the caller's part. Returns null, or { wait, pay }: 0 for a, 1 for b.
function payNowFits(before, a, b, shotsA, shotsB) {
  const pipsOf = (x) => { let me = 25 * x[25], op = 25 * x[0]; for (let p = 1; p <= 24; p++) { if (x[p] > 0) me += p * x[p]; else if (x[p] < 0) op += (25 - p) * -x[p]; } return [me, op]; };
  const contact = (x) => { let hi = x[25] ? 25 : 0, lo = x[0] ? 0 : 25; for (let q = 1; q <= 24; q++) { if (x[q] > 0) hi = Math.max(hi, q); if (x[q] < 0) lo = Math.min(lo, q); } return hi > lo; };
  const onlyMoves = (safe, pay) => { for (let q = 1; q <= 24; q++) if (pay[q] >= 2 && before[q] < 2 && safe[q] < 2) return false; return true; };
  if (![a, b].every((x) => contact(x) && pipsOf(x)[0] < pipsOf(x)[1] && !(x[0] > 0))) return null;
  if (shotsA === 0 && shotsB > 0 && onlyMoves(a, b)) return { wait: 0, pay: 1 };
  if (shotsB === 0 && shotsA > 0 && onlyMoves(b, a)) return { wait: 1, pay: 0 };
  return null;
}
// ---- end of shared/paynow.js
// The rule's text (rules/cards/paynow.md, and tests/analyzer/later/tile_paynow_block.md word for word), added once, after the test's figures, only
// to the deep data of a position where the test ran; nothing in rules/ (decision 3).
const PN_RULES = "# Pay now or pay later: the rule (it applies to this position: the test above ran because the two compared plays fit it)\n- **Pay now or pay later** (the user's rule, 2026-12-01: \"Explanations should analyze the position to see if it fits a pay now or later theme, and consider that in replies\"). The two compared plays fit when one leaves a shot that buys only movement (it makes no point and hits nothing that the safe play does not: it pays now, to bring its checkers past White sooner) and the other is safe for the roll. Name the theme in the summary and answer these questions in this order, each with its counts of rolls from the section \"Pay now or pay later\" above; they are the bullets, after the summary, one bullet a question, each opening with its bold label below or that label turned into its answer (\"**Blue pays later, not now**\"), and the analysis may run to about 400 words (about 450 to 500 where the structure table is in the data):\n  1. **The price now:** the shots, the rolls on which the best reply hits, hits two, or makes a point on a blot (part 1 and the Why section).\n  2. **Must Blue pay later, and when?** The rolls Blue can still play safely and the rolls that get away with no shot (part 2; each of these counts says in its own sentence \"with White standing still\", 36 of 36 above all: White does move); which point goes (the section \"Which point goes next turn\"): the anchor behind White's points, which Blue may be glad to clear, or a point nearer home; then in words whether Blue's best play next turn seldom, often or mostly gives the point up, and with or without a shot (part 3).\n  3. **Whose game is getting better?** Whose board grows first next turn, in words (part 3), whether the safe play builds or only buries checkers, and White's spare moves: the replies that give up a point, leave a blot or take a checker off its anchor.\n  4. **The boards when the hit comes:** each side's home points now (part 1) and, in words, at a later hit (part 4).\n  5. **The race and the cube:** the lead after the roll; with the cube in the centre, paying now wins only the one point a safe play could also win.\n- **Parts 3 and 4 are the engine's own play, not counts a player can make** (White's replies of 36 in part 3 are). The bullets say in words what they show (\"Blue seldom has to give the point up next turn\"); the two to four figures behind those words stand in one line after the last bullet, opening \"Evidence, the engine's own play:\", as sequences of 1,296 and as games of 100, never as rolls.\n- **The three premises of waiting are tested one by one**, whether or not the player named them, each with its line in the section above: who gives up the point first (part 4's \"still holds its anchor at that moment\"); White's board when the first hit comes (part 4's \"White has 3 or more home points\"); White's spare moves (part 3's \"a checker leaves its anchor on\"). Say which hold, in words, and then why the verdict follows from them or doesn't. After the five, the bullet on why <the play in question> is tempting states the reasoning for paying now (or later) in the player's own terms, and the sentence after it answers that reasoning.\n- **What a hit costs, now and later,** goes into questions 1 and 4: White's home points now and after its best reply, and Blue's entering rolls after each kind of hit (part 1), then White's home points at a later hit (part 4). In rolls and points, never an equity. \"More home points than now\" counts any point White makes: the count for one named point is another count, taken from White's replies.\n- **Where the pay play gives up no point** (part 3 then opens with the checkers still to come past White), question 2 is about those checkers: whether Blue's best play next turn mostly takes one off its rearmost point with no shot left, with a shot left, or leaves them all there. Say whether paying now ends the risk (part 4: whether Blue is hit later about as often after each play). The premise \"who gives up the point first\" does not arise: leave it out.\n- **Test the board's part** (`variants` with `versus`): one of White's home points opened after both plays, and one more made after both plays. Say in words what each does to the gap.\n- **The questions take the place of the Why bullets only:** the table, the bullet on why <the play in question> is tempting, \"At the table\" and the confidence line stay.\n- **\"At the table\"** turns the questions into a habit: the shots now, the rolls that get away free next turn, whose spare moves run out first, the two boards.\n- **Reading the section:** every point is numbered from Blue's side, except White's replies in part 3, which are in White's own numbering. Parts 1 to 3 are counts of 36 and of 1,296 sequences (White's roll, then Blue's). Part 4 is playouts: \"61 of 100\" is 61 games, not rolls; \"the first hit\" is the first time any Blue checker is hit in a game. \"Gives up point 20\" includes moving both checkers to another point together (2-2 played 20/18(2) moves the anchor; it is not a run home).";
let PN_GAMES = 100;
// The longest the step waits for its extra copies to start (counted from the step's start; they began starting during
// the Why step). A copy starts in about 1-3 s (the sizing's estimate, not measured on the user's devices); 20 s is many
// times that, and about what the whole step takes on 6 copies on the user's desktop (22-40 s measured on 3 December),
// so waiting longer could cost more than the copies would save. Past it the step goes on with the page's own pool alone
// (the same figures, fewer copies), ends the extra copies, and the timing record says so.
let PN_BURST_WAIT = 20000;                 // playout games after each play (the user's decision of 2 December: "Next turn plus 100 games")
// The engine copies for this step (decision 2): min(20, cores - 2) on a device that is not a phone or tablet and reports
// 12 or more logical cores; elsewhere none beyond the page's own pool. A phone or tablet as BG Play's Progress classes
// one (progress.js devLabel and DV.mob, S4's G1 rule): iPhone, iPod, iPad (or a Mac with a touch screen), Android.
function pnMobile() { const ua = navigator.userAgent || ''; return /iPhone|iPod|iPad|Android/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1); }
function pnCopies() { const c = navigator.hardwareConcurrency || 0; return !pnMobile() && c >= 12 ? Math.min(20, c - 2) : 0; }
// The extra copies (all the copies the step uses but the page's own pool), started while the Why step runs so their
// start-up is hidden. Pool's own failure paths (S4, item 8): a copy that fails to start makes `ready` fail; a copy that
// dies ends its job as failed. Returns null when no extra copies are wanted.
function pnBurst() {
  const want = pnCopies(), have = pool ? pool.workers.length : 0, n = want - have;
  if (!(n > 0) || (SCREEN.jobs && SCREEN.jobs.done)) return null;
  const P = new Pool(n), out = { pool: P, n, want };
  out.ready = P.init(weightsBuf, manifest).then(() => P, (e) => { P.terminate(); throw e; });
  out.ready.catch(() => {});                          // seen when the step awaits it; never an unhandled rejection
  return out;
}
// Jobs over one or more pools: as many lanes as each pool has copies, each taking the next job as it comes free. The
// first failed job ends it all with that job's error (nothing waits for ever: Pool ends a dead copy's job as failed).
async function pnRun(pools, msgs, onDone) {
  const out = new Array(msgs.length); let next = 0, failed = null;
  const lane = async (P) => {
    while (!failed && next < msgs.length) {
      const i = next++, r = await P.run(msgs[i]);
      if (failed) return;
      if (!r || !r.ok) { failed = new Error((r && r.error) || 'the engine stopped'); throw failed; }
      out[i] = r.result; if (onDone) onDone(i);
    }
  };
  const lanes = []; for (const P of pools) for (let k = 0; k < Math.max(1, P.workers.length); k++) lanes.push(lane(P));
  await Promise.all(lanes);
  return out;
}
const pyList = (a) => `[${a.join(', ')}]`;
// The test's figures, parts 1-4, in bgx.py later's own lines and labels (artifacts/toolkit/bgx.py.txt cmd_later): a
// tile and a chat read the same test. wait and pay: {name, b}; payRows: the 3-ply reply rows after the pay play (the Why
// step's); payFacts and waitFacts: the facts after each. pools: the pools to run on. Returns {text, secs, copies}.
async function payNowFigures(before, g, wait, pay, payRows, payFacts, waitFacts, pools, say) {
  const aw = wait.b, ap = pay.b, held = [], anchors = [];
  for (let q = 1; q <= 24; q++) if (aw[q] >= 2 && ap[q] < 2) held.push(q);
  for (let q = 1; q <= 7; q++) if (before[q] <= -2) anchors.push(q);
  const name = held.join(', ') || 'no point', made = (b, lo, hi, s) => { const o = []; for (let q = lo; q <= hi; q++) if (s * b[q] >= 2) o.push(q); return o; };
  const roll = (r) => `${Math.max(r[0], r[1])}-${Math.min(r[0], r[1])}`, nr = (r) => (r[0] === r[1] ? 1 : 2);
  const L = [], t0 = performance.now(), secs = {};
  const given = []; for (let q = 1; q <= 24; q++) if (before[q] >= 2 && ap[q] < 2) given.push(q);   // (step 7.4a, K3) held before the roll, given up by the pay play
  L.push(`The pay play gives up: ${given.length ? 'point ' + given.join(', ') : 'no point (it only leaves a shot or changes the spares)'}; White's anchors on Blue's side: ${anchors.length ? pyList(anchors) : 'none'}`);
  // ---- 1 (the Why step's rows and the facts: no new engine work)
  const per = payFacts.shots_per_blot || {}, rows = Object.values(payRows);
  const hit = rows.reduce((s, r) => s + (r.hits.length ? r.w : 0), 0), two = rows.reduce((s, r) => s + (r.hits.length > 1 ? r.w : 0), 0), pointed = rows.reduce((s, r) => s + (r.pointed.length ? r.w : 0), 0);
  const ph = made(ap, 1, 6, 1), pw = made(ap, 19, 24, -1), [pm, po] = pips(ap), owner = ['centered', 'player', 'opponent'][g.co] || 'centered';
  L.push('', '## 1. The price now (after the pay play)');
  L.push(`- blots and the rolls of 36 that could hit each: ${Object.keys(per).map(Number).sort((x, y) => x - y).map((q) => `${q} (${per[q]})`).join(', ') || 'none'}; ${payFacts.shots} of 36 could hit at least one`);
  L.push(`- White's best reply (3-ply) hits on ${hit} of 36 rolls, hits two blots on ${two}, and makes a point on a blot on ${pointed}`);
  L.push(`- home points now: Blue ${ph.length} (${pyList(ph)}), White ${pw.length} (${pyList(pw)})`);
  L.push(`- pips after the roll: Blue ${pm}, White ${po}; cube: value ${g.cv}, owner ${owner} (player = Blue, opponent = White)`);
  L.push(`- the wait play leaves ${waitFacts.shots} of 36 shots; Blue's home points after it: ${made(aw, 1, 6, 1).length}`);
  // (27 December 2026, the one question) what a hit costs now: White's home points after its reply, and Blue's entering rolls
  const now = made(before, 19, 24, -1).length, R1 = ALLROLLS.map((r) => ({ r, ...payRows[roll(r)] })), n1 = (l) => l.reduce((s, x) => s + x.w, 0), more = R1.filter((x) => x.wh > now);
  L.push(`- White has ${now} home points now; after its best reply to the pay play it has more, whichever point it makes, on ${n1(more)} of 36 (${more.map((x) => roll(x.r)).join(', ') || 'none'})`);
  for (const w of [...new Set(R1.filter((x) => x.hits.length).map((x) => x.wh))].sort((x, y) => x - y)) {
    const h = R1.filter((x) => x.hits.length && x.wh === w), e = [...new Set(h.map((x) => x.enters))].sort((x, y) => x - y);
    L.push(`- of the hitting replies, ${n1(h)} leave White with ${w} home points (${h.map((x) => roll(x.r)).join(', ')}): Blue then enters with ${e.length === 1 ? e[0] : `${e[0]} to ${e[e.length - 1]}`} of 36`);
  }
  // ---- 2 and 3: one job for part 2, one a White roll for part 3 (the doubles first)
  let done = 0; say(`next turn after ${wait.name}: 0 of 21 White rolls`);
  let rear = 0; if (!held.length) rear = aw[25] ? 25 : aw.reduce((m, v, q) => (q && q < 25 && v > 0 ? q : m), 0);      // (the pay play gives up no point: the checkers still to come past White are counted on Blue's rearmost point)
  const t1 = performance.now();
  const r23 = await pnRun(pools, [{ cmd: 'laterWait', after: aw, held }, ...ROLL_ORDER.map((i) => ({ cmd: 'nextTurnLater', after: aw, g, roll: ALLROLLS[i], held, anchors, rear }))],
    (i) => { if (i) { done++; say(`next turn after ${wait.name}: ${done} of 21 White rolls`); } });
  secs.next_turn = Math.round((performance.now() - t1) / 100) / 10;
  const w2 = r23[0], byW = new Array(21);
  ROLL_ORDER.forEach((ri, k) => { byW[ri] = r23[k + 1]; });
  L.push('', '## 2. Blue\'s waiting moves (after the wait play, with White standing still)');
  L.push(`- with White standing still, Blue's rolls next turn that can be played keeping every point Blue holds (${pyList(w2.mine)}): ${w2.keep_all} of 36`);
  if (held.length) {
    L.push(`- with White standing still, rolls that can be played keeping point ${name}: ${w2.keep_held} of 36`);
    L.push(`- with White standing still, rolls that take every checker off point ${name} and leave no shot: ${w2.free.reduce((s, r) => s + nr(r), 0)} of 36 (${w2.free.map(roll).join(', ') || 'none'})`);
    const lo = Math.min(...held), front = []; for (let q = lo - 6; q < lo; q++) if (q > 0 && aw[q] <= -2) front.push(q);
    L.push(`- White's points within six pips in front of point ${name} (they block those numbers): ${pyList(front)}`);
  }
  const rs = byW.flatMap((x) => x.rows), wr = byW.map((x) => x.white), T = (f) => rs.reduce((s, r) => s + (f(r) ? r.n : 0), 0);
  L.push('', '## 3. Next turn after the wait play, exact (White\'s best reply to each roll, then Blue\'s best play to each roll, 3-ply; sequences of 1296)');
  if (held.length) {
    const gave = rs.filter((r) => r.held_before && !r.held.every((v) => v >= 2)), G = (f) => gave.reduce((s, r) => s + (f(r) ? r.n : 0), 0), gn = G(() => true);
    L.push(`- Blue keeps point ${name}: ${T((r) => r.held.every((v) => v >= 2))} of 1296; gives it up: ${gn} (every checker leaves: ${G((r) => r.held.reduce((a, v) => a + v, 0) === 0)}; one stays behind: ${G((r) => r.held.reduce((a, v) => a + v, 0) > 0)})`);
    L.push(`- of those ${gn}: no shot left in ${G((r) => r.shots === 0)}, 1 to 17 shots in ${G((r) => r.shots > 0 && r.shots < 18)}, 18 or more in ${G((r) => r.shots >= 18)}; a White checker is hit by the same play in ${G((r) => r.hit)}`);
    const by = new Map();
    for (const r of gave) {
      const k = roll(r.b), e = by.get(k) || [0, new Map()]; by.set(k, e);
      e[0] += nr(r.w); e[1].set(r.move, (e[1].get(r.move) || 0) + nr(r.w));
    }
    L.push('- Blue\'s rolls on which the best play gives it up, with White\'s rolls of 36 after which it does, and the plays:');
    for (const [k, e] of [...by.entries()].sort((x, y) => y[1][0] - x[1][0])) {
      L.push(`  - ${k}: after ${e[0]} of 36 White rolls: ${[...e[1].entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([m, v]) => `${m} (${v})`).join(', ')}`);
    }
  }
  if (rear) {
    const had = aw[rear], off = (r) => r.rear < had; let front = 0; for (let q = 1; q < rear; q++) if (aw[q] < 0) front -= aw[q];
    L.push(`- the checkers still to come past White: Blue's rearmost point is ${rear}, with ${had} checker${had === 1 ? '' : 's'} after the wait play and ${ap[rear]} after the pay play; White checkers in front of it: ${front}`);
    L.push(`- Blue's best play takes a checker off point ${rear} in ${T(off)} of 1296: with no shot left in ${T((r) => off(r) && !r.shots)}, with a shot left in ${T((r) => off(r) && r.shots > 0)}; it leaves them all there in ${T((r) => !off(r))}`);
  }
  L.push(`- Blue's best play leaves a shot in ${T((r) => r.shots > 0)} of 1296; hits a White checker in ${T((r) => r.hit)}`);
  const hl = (key) => [0, 1, 2, 3, 4, 5, 6].filter((v) => T((r) => r[key] === v)).map((v) => `${v} in ${T((r) => r[key] === v)}`).join(', ');
  L.push(`- Blue's home points after its play: ${hl('bh')}`);
  L.push(`- White's home points then: ${hl('wh')}`);
  const Wn = (f) => wr.reduce((s, w) => s + (f(w) ? w.n : 0), 0), Wl = (f) => wr.filter(f).map((w) => roll(w.roll)).join(', ') || 'none';
  L.push(`- White's best replies (rolls of 36): a checker leaves its anchor on ${Wn((w) => w.off_anchor)}; the anchor is given up on ${Wn((w) => w.anchor_gone)} (${Wl((w) => w.anchor_gone)}); `
    + `an outside point is given up on ${Wn((w) => w.outside_given_up.length)} (${Wl((w) => w.outside_given_up.length)}); a blot is left on ${Wn((w) => w.blots.length)}; a Blue checker is hit on ${Wn((w) => w.hits)}; White has more home points than now (${now}), whichever point it makes, on ${Wn((w) => w.wh > now)}`);
  L.push(`- White's reply to each roll: ${wr.map((w) => `${roll(w.roll)} ${w.move}`).join('; ')} (White's own numbering)`);
  // ---- 4: one job a game, the wait play's games first
  const games = PN_GAMES, t2 = performance.now(); done = 0; say(`playouts: 0 of ${2 * games} games`);
  const msgs = []; for (const [after, h] of [[aw, held], [ap, []]]) for (let seed = 0; seed < games; seed++) msgs.push({ cmd: 'playout', after, g, seed, held: h, anchors });
  const po4 = await pnRun(pools, msgs, () => { done++; say(`playouts: ${done} of ${2 * games} games`); });
  secs.playouts = Math.round((performance.now() - t2) / 100) / 10;
  const pwr = po4.slice(0, games).map((x) => x.rec), ppr = po4.slice(games).map((x) => x.rec);
  L.push('', `## 4. Playouts: ${games} games after each play, both sides at 2-ply, the same dice for both (seeds 0 to ${games - 1}). Frequencies from the engine's own play, not counts a player can make at the table.`);
  L.push('| | after the wait play | after the pay play |', '| --- | --- | --- |');
  const H = (r) => r.hit !== null;
  const row = (label, f, sub) => L.push(`| ${label} | ${[pwr, ppr].map((recs) => { const base = sub ? recs.filter(sub) : recs; return `${base.filter(f).length} of ${base.length}`; }).join(' | ')} |`);
  row('A Blue checker is hit at some time', H);
  row('... on White\'s very next roll', (r) => H(r) && r.hit.turn === 0);
  row('Blue hits a White checker before any Blue checker is hit', (r) => r.blue_hits !== null && (r.hit === null || r.hit.first === false));
  row('At the first hit on a Blue checker: Blue has 4 or more home points', (r) => r.hit.bh >= 4, H);
  row('At the first hit: Blue has 2 or fewer home points', (r) => r.hit.bh <= 2, H);
  row('At the first hit: White has 3 or more home points', (r) => r.hit.wh >= 3, H);
  row('At the first hit: two or more Blue checkers on the bar', (r) => r.hit.bar >= 2, H);
  row('At the first hit: White makes a point on the blot', (r) => r.hit.pointed, H);
  const Hl = (r) => H(r) && r.hit.turn > 0;
  row('A Blue checker is hit later, of the games not hit on White\'s very next roll', Hl, (r) => !H(r) || r.hit.turn > 0);
  row(`At the first later hit: White has more home points than now (${now})`, (r) => r.hit.wh > now, Hl);
  if (held.length) {
    const gv = pwr.filter((r) => r.gave).map((r) => r.gave), turns = gv.map((x) => x.turn).sort((x, y) => x - y), c = (f) => gv.filter(f).length;
    L.push('', `After the wait play, Blue gives up point ${name} in ${gv.length} of ${games} games: on its next turn in ${turns.filter((t) => t === 1).length}, `
      + `within three turns in ${turns.filter((t) => t <= 3).length}, median turn ${turns.length ? turns[Math.floor(turns.length / 2)] : '-'}.`);
    L.push(`- White still holds its anchor at that moment in ${c((x) => x.white_anchor)} of ${gv.length} (Blue gives up first); every checker leaves together in ${c((x) => x.left === 0)}, one stays behind in ${c((x) => x.left > 0)}`);
    L.push(`- shots left by that play: none in ${c((x) => x.shots === 0)}, 1 to 17 in ${c((x) => x.shots > 0 && x.shots < 18)}, 18 or more in ${c((x) => x.shots >= 18)}`);
    L.push(`- home points at that moment: Blue 4 or more in ${c((x) => x.bh >= 4)}, White 3 or more in ${c((x) => x.wh >= 3)}`);
  }
  secs.all = Math.round((performance.now() - t0) / 100) / 10;
  return { lines: L, secs, games, keepAll: w2.keep_all };
}
// The step in the deep pass, after the Why step and the facts: the figures as their own section and the rule after
// them. A failure (a copy that fails to start or dies, the engine stopping) ends the step, never the deep pass: the
// explanation goes on without the section and the rule, the stamp's engine line says the test failed, and the timing
// record keeps the error. The extra copies end with the step.
async function payNowStep(x, step, fit, best, cmp, rows3, factsOf, burst, g) {
  const wait = fit.wait === 0 ? best : cmp, pay = fit.wait === 0 ? cmp : best, t0 = performance.now();
  if (step.mark) step.mark('engine: pay now or pay later');
  let copies = pool ? pool.workers.length : 0;
  const rec = (o) => { x.payNow = { wait: wait.name, pay: pay.name, copies, games: PN_GAMES, ...o, secs: Math.round((performance.now() - t0) / 100) / 10 }; };
  try {
    if (!pool) throw new Error('the engine is not running');
    const pools = [pool];
    let burstNote = null;
    if (burst) {
      step(`Deep pass: pay now or pay later, starting ${burst.n} more engine copies…`);
      let timer = 0;
      const late = new Promise((res) => { timer = setTimeout(() => res(null), PN_BURST_WAIT); });
      const P = await Promise.race([burst.ready, late]); clearTimeout(timer);
      if (P) { pools.push(P); copies += burst.n; } else { burst.pool.terminate(); burstNote = { burst: 'start timed out', burst_copies: burst.n }; }
    }
    const say = (s) => step(`Deep pass: pay now or pay later (${wait.name} waits, ${pay.name} pays now), ${s}…`);
    const r = await payNowFigures(S.pos.board, g, wait, pay, rows3.get(pay.name), factsOf(pay), factsOf(wait), pools, say);
    rec({ parts: r.secs, keep_all: r.keepAll, ...(burstNote || {}) });
    return `\n\n# Pay now or pay later (the test's figures; playouts are games of ${r.games}, never rolls)\nThe method's test (bgx.py later in the project), run on the phone with the same engine: wait = ${wait.name} (the play that leaves no shot) | pay = ${pay.name} (the play that pays now) | Blue is the side on roll; points in the board's numbering\n${r.lines.join('\n')}\n\n${PN_RULES}`;
  } catch (e) {
    rec({ error: String((e && e.message) || e).slice(0, 200) });
    return '';
  } finally {
    if (burst) burst.pool.terminate();
  }
}
// (S5, N2) The next-turn table (bgx.py nextturn in the project; the method's section 6): Blue's next roll after each of
// the two compared plays, with White's checkers where they are. Made only when the Why group "no hit | no hit" carries
// four fifths or more of the gap (the method's threshold; kept apart from CASE_PART, the variants case's). 42 jobs on the
// page's own pool (2 plays x 21 rolls), Blue's best play at 3-ply through the reply screen (decision D9). Its reading
// text goes with it, once, into the deep data: nothing in rules/ and nothing in the quick explanation.
let NT_PART = 0.8;          // (let: a test may move it)
const nextTurnFits = (why) => !!(why && Array.isArray(why.groups) && why.groups.some((gr) => gr.group === 'no hit | no hit' && gr.part_of_gap != null && gr.part_of_gap >= NT_PART));
const NT_RULES = "# Reading the next-turn table (it is in the data because White's quiet rolls carry the gap)\n- **The next-turn table** gives Blue's next roll after each of the two compared plays, with White's checkers where they are. For each of Blue's rolls it takes the engine's best play at 3-ply, the shots that play leaves and the points it gives up, the safe plays (no White roll can hit afterwards) and the plays that make a new point. For each play, in rolls of 36: the best play leaves a shot; the best play gives up a point; a safe play exists; a safe play that gives up no point; a new point can be made; a new point without giving one up. White does move in between: write \"with White's checkers where they are\" beside a count taken from it, and take what White's replies do from the Why section as before.";
// (step 7.3a, K28) the share of the gap in words, never the raw figure
function ntPartWords(part) {
  if (part >= 1.05) return 'carries more than the whole gap (the other groups favour the other play by the difference)';
  if (part >= 0.95) return 'carries all of the gap';
  if (part >= 0.85) return 'carries about nine tenths of the gap';
  if (part >= 0.75) return 'carries about four fifths of the gap';
  return `carries about ${Math.round(part * 10)} tenths of the gap`;
}
function nextTurnText(plays, rowsOf, part, because) {
  const hl = (r) => r.roll.split('-').map(Number), ord = (a, b) => hl(a)[0] - hl(b)[0] || hl(a)[1] - hl(b)[1];
  const plist = (ps) => ps.slice().sort((a, b) => b - a).join(', ');
  const L = [`\n\n# Next-turn table (bgx.py nextturn in the project, on the phone with the same engine): Blue's next roll after ${plays[0].name} and after ${plays[1].name}, with White's checkers where they are`,
    `Made because ${because || `the Why group "no hit | no hit" ${ntPartWords(part)}`}. Rolls high die first; of 36: a double counts 1, any other roll 2. Best play = the engine's best at 3-ply (chosen among its leading plays, as for White's replies). safe play = no White roll can hit afterwards (shots, not hits). Points are Blue's, in Blue's numbering.`];
  const T = [];
  for (const p of plays) {
    const rows = rowsOf(p).slice().sort(ord), own = []; for (let q = 24; q >= 1; q--) if (p.b[q] >= 2) own.push(q);
    const S = (f) => rows.reduce((n, r) => n + (f(r) ? r.n : 0), 0), R = (f) => rows.filter(f).map((r) => r.roll).join(' ');
    const bp = (key) => { const pts = [...new Set(rows.flatMap((r) => r[key]))].sort((a, b) => a - b); return pts.map((q) => `the ${q} point ${S((r) => r[key].includes(q))}`).join(', ') || 'none'; };
    const t = { shot: S((r) => r.best_shots > 0), gives: S((r) => r.best_gives_up.length), safe: S((r) => r.safe_plays > 0), safeKeep: S((r) => r.safe_keep), nw: S((r) => r.new_point), newKeep: S((r) => r.new_keep) };
    T.push([p.name, t]);
    L.push('', `## After ${p.name}: Blue's points ${plist(own)}`,
      `Totals after ${p.name} (rolls of 36): the best play leaves a shot on ${t.shot} (${R((r) => r.best_shots > 0) || 'none'}); `
      + `the best play gives up a point on ${t.gives}; a safe play exists on ${t.safe} (none on: ${R((r) => !r.safe_plays) || 'no roll'}); `
      + `a safe play that gives up no point on ${t.safeKeep}; a new point can be made on ${t.nw} (by point: ${bp('made_any')}); `
      + `a new point without giving one up on ${t.newKeep} (by point: ${bp('made_keep')}).`);
    const odd = rows.filter((r) => r.best_shots > 0 || r.best_gives_up.length);
    L.push(`The best play where it leaves a shot or gives up a point: ${odd.map((r) => `${r.roll} ${r.best} (${r.best_shots} shot${r.best_shots === 1 ? '' : 's'}${r.best_gives_up.length ? `, gives up ${plist(r.best_gives_up)}` : ''})`).join('; ') || 'none'}`);
  }
  L.push('', '## Side by side (rolls of 36)', '| After | Best play leaves a shot | Best play gives up a point | A safe play exists | A safe play that gives up no point | Can make a new point | New point without giving one up |', '| --- | --- | --- | --- | --- | --- | --- |',
    ...T.map(([n, t]) => `| ${n} | ${t.shot} | ${t.gives} | ${t.safe} | ${t.safeKeep} | ${t.nw} | ${t.newKeep} |`));
  return `${L.join('\n')}\n\n${NT_RULES}`;
}
// The step: a failure ends the step, never the deep pass (the analysis goes on without the table); the timing record
// keeps its seconds (or the error) under `nextturn`.
async function nextTurnStep(x, step, best, cmp, why, g, because, have) {
  const t0 = performance.now(), secs = () => Math.round((performance.now() - t0) / 100) / 10;
  if (step.mark) step.mark('engine: next-turn table');
  const ng = why && why.groups ? why.groups.find((gr) => gr.group === 'no hit | no hit') : null, part = ng ? ng.part_of_gap : null;
  try {
    let done = 0; const say = () => step(`Deep pass: Blue's next roll after ${best.name} and ${cmp.name}… ${done} of 42 rolls`); say();
    const rows = await Promise.all([best, cmp].map((p) => (have && have.get(p.name)) || Promise.all(ALLROLLS.map((r) => job({ cmd: 'nextTurnTable', after: p.b, g, roll: r }).then((v) => { done++; say(); return v; })))));
    x.nextTurn = { plays: [best.name, cmp.name], part_of_gap: part, copies: pool ? pool.workers.length : 0, secs: secs() };
    x.nextTurnRows = rows;        // roll by roll, for the tests (not sent, not recorded)
    return nextTurnText([best, cmp], (p) => rows[p === best ? 0 : 1], part, because);
  } catch (e) {
    x.nextTurn = { plays: [best.name, cmp.name], error: String((e && e.message) || e).slice(0, 200), secs: secs() };
    return '';
  }
}
// (1 January 2027, the user's flaw report of the 4-1) Which point goes next turn after the wait play: the anchor behind White's points, which Blue may be glad to
// clear, or a point nearer home; and the numbers that leave from each back checker's point after each play. White standing still, Blue's best play at
// 3-ply (the next-turn table's rows, kept for it). Counted from the board: a play's own words say how many checkers leave a point.
const pnBack = (b, q) => q > 12 && htUp(q - 6, q - 1).some((p) => b[p] <= -2);
function pnWhich(wait, pay, rows, keepAll) {
  const b = wait.b, off = (play, q) => play.split(' ').reduce((s, t) => { const m = /^(\d+)\/.*?(?:\((\d)\))?$/.exec(t); return s + (m && +m[1] === q ? +(m[2] || 1) : 0); }, 0);
  const n = { none: 0, back: 0, both: 0, front: 0, tog: 0 }, by = new Map(), anchor = htUp(13, 24).filter((q) => b[q] >= 2 && pnBack(b, q));
  for (const r of rows) {
    const B = r.best_gives_up.filter((q) => pnBack(b, q)), F = r.best_gives_up.filter((q) => !pnBack(b, q)); n[!B.length && !F.length ? 'none' : !F.length ? 'back' : !B.length ? 'front' : 'both'] += r.n;
    if (B.some((q) => off(r.best, q) >= b[q])) n.tog += r.n; for (const q of F) by.set(q, (by.get(q) || 0) + r.n);
  }
  const an = anchor.length ? `the ${anchor.join(' or ')} point` : '', each = [...by.entries()].sort((x, y) => y[1] - x[1]).map(([q, k]) => `the ${q} point on ${k}`).join(', ');
  const which = [n.none ? `no point on ${n.none}` : '', an && n.back ? `only ${an} on ${n.back}` : '', an && n.both ? `${an} and a point nearer home on ${n.both}` : '', n.front ? `${an ? 'a point nearer home alone' : 'a point nearer home'} on ${n.front}` : ''].filter(Boolean).join(', ');
  const from = [wait, pay].map((p) => peFrom(p.b)), lines = ['## Which point goes next turn (after the wait play, with White standing still; Blue\'s best play to each roll at 3-ply, rolls of 36)',
    `- Blue's best play gives up ${which}.${an ? ` ${an[0].toUpperCase() + an.slice(1)} is the anchor behind White's points; both its checkers leave together on ${n.tog}.` : ''}${each ? ` The points nearer home: ${each}.` : ''}`,
    ...(from[0] || from[1] ? [`- The numbers that leave (past White's points in front): after ${wait.name} ${from[0] || 'no back checker is blocked'}; after ${pay.name} ${from[1] || 'no back checker is blocked'}.`] : [])];
  const points = n.none < 36 ? [`After ${wait.name}, with White standing still, ${keepAll ? `${keepAll} of 36 rolls can keep` : 'no roll keeps'} every point. Say which point goes, never just "a point": by Blue's best play ${which}.`] : [];
  if (from[0] !== from[1]) points.push(`The numbers that leave: after ${wait.name} ${from[0] || 'no back checker is blocked'}; after ${pay.name} ${from[1] || 'no back checker is blocked'}.`);
  return { lines, points, n };
}
// The entries of the two rules (rules-list.js). Pay now or pay later: the trigger's board-only part before the Why step, then the two plays'
// real shots (one facts job, milliseconds: K30), so that the extra engine copies start only on a real fit and their start-up is hidden.
const PAYNOW_RULE = { name: 'paynow', kind: 'checker', cards: { 'paynow.md': { PN_RULES } }, keeps: { paynow: 'payNow', paynow_burst: 'payNowBurst' }, failed: 'the pay now or pay later test failed',
  stands: 'last', off: ['p2', 'the pay-now test'],
  early: async (c) => {
    const f = (a, b) => payNowFits(c.pre, c.best.b, c.cmp.b, a, b);
    if (c.opening || !(f(0, 1) || f(1, 0))) return null;
    const fit = f(...(await c.shots())); if (fit) c.start('paynow');
    return fit;
  },
  fits: (c) => c.early.paynow,
  run: async (c) => {        // the whole trigger again, with the facts' shots; when it fires, the step and its section
    const fb = await c.factsOf(c.best), fc = await c.factsOf(c.cmp), fit = payNowFits(c.pre, c.best.b, c.cmp.b, fb.shots, fc.shots), copies = c.take('paynow');
    if (!fit) { if (copies) copies.pool.terminate(); return copies ? { rec: { paynow_burst: { copies: copies.n, used: false } } } : null; }      // (since K30 only if the two fits disagree: never expected)
    const block = await payNowStep(c.x, c.step, fit, c.best, c.cmp, c.rows3, (p) => (p === c.best ? fb : fc), copies, c.g);
    if (c.x.payNow.error) return { block, words: 'the pay now or pay later test failed' };
    const [wait, pay] = fit.wait ? [c.cmp, c.best] : [c.best, c.cmp], rows = await Promise.all(ALLROLLS.map((r) => job({ cmd: 'nextTurnTable', after: wait.b, g: c.g, roll: r }))), w = pnWhich(wait, pay, rows, c.x.payNow.keep_all);
    c.ntRows = new Map([[wait.name, rows]]); c.x.payNow.which = `none ${w.n.none}, anchor ${w.n.back}, both ${w.n.both}, home ${w.n.front}, together ${w.n.tog}`;
    return { block: block.replace(`\n\n${PN_RULES}`, () => `\n\n${w.lines.join('\n')}\n\n${PN_RULES}`), points: w.points, words: `pay now or pay later, ${PN_GAMES} games a play` };
  } };
// The next-turn table, only where White's quiet rolls carry four fifths of the gap (and not beside the ace point's, which has its own).
const NEXTTURN_RULE = { name: 'nextturn', kind: 'checker', cards: { 'nextturn.md': { NT_RULES } }, keeps: { nextturn: 'nextTurn' }, failed: 'the next-turn table failed',
  stands: 'last', off: ['n2', 'the next-turn table'],
  fits: (c) => !c.opening && !c.early.acepoint && nextTurnFits(c.why),
  run: async (c) => ({ block: await nextTurnStep(c.x, c.step, c.best, c.cmp, c.why, c.g, '', c.ntRows), words: c.x.nextTurn.error ? 'the next-turn table failed' : 'the next-turn table' }) };
// ------------------------------------------------------------- (step 7.3b-2) rule 2: bearing off against the ace point
// rules/cards/acepoint.md. Where aceFits holds (White holds Blue's 1 or 2 point, Blue bears in or off, neither compared play
// leaves a shot now): the next-turn table for both plays (N2's, by this trigger) and the playouts' "a Blue checker is hit at
// some time" after each (P2's part 4, play A and play B in place of wait and pay), on the pay-now step's copies, which start
// only when this trigger fires (K30). The toolkit's figures: bgx.py nextturn and bgx.py later (tests/analyzer/tempo).
// The rule's text (rules/cards/acepoint.md, between its marker lines, word for word; tests/build checks it).
const ACEPOINT_RULES = "# Bearing off against the ace point: the rule (it applies to this position: White holds Blue's 1 or 2 point, Blue is bearing in or off, and neither compared play leaves a shot now; the figures are above)\n- **Safe on this roll against safe over the bear-off** (flaw report 2, the user's of 2026-12-04): neither play leaves a shot now, so the difference comes later. The next-turn table above says how Blue's next roll goes after each play (the shots its best play leaves, the points it gives up, the safe plays), with White's checkers where they are; the playouts say how often a Blue checker is hit at some time in the bear-off. The bullets carry both, the next turn first.\n- **Name the published rule this position follows or breaks, with its source by name and its link as given here, in the bullet it explains** (the user's of 2026-12-13), and say whether this position follows it or is an exception:\n  1. Clear the back point first when it can be done smoothly, ahead of odd and even concerns; strip it so it can be cleared on the next roll ([Woolsey, \"Do You Know Your Ace-Point Game?\"](https://bkgm.com/articles/Woolsey/AcePoint-DoYouKnowYourAcePoint/)).\n  2. No tall stack on the top point with stripped points behind it: a smooth position is much safer; a gap next to the outer point is mild, one two points away is serious (Woolsey, the same article).\n  3. Safety first, then gammons ([Robertie, The Gammon Press, \"Bearing Off Against the Ace-Point\"](https://thegammonpress.com/june-15-2019-bearing-off-against-the-ace-point/)). Bearing in, look at the gammon chances first (outside roughly 15 to 40%, play safe), then don't volunteer shots, keep 6-6 and 5-5 safe, strip the 6 point with spares on the 3, 4 and 5 points, and avoid gaps (the 3 and 4 points worst, the 2 and 5 mildest) ([Robertie, \"Bearing In Against the Ace-Point\"](https://thegammonpress.com/july-01-2022-bearing-in-against-the-ace-point/)).\n  4. The exception: clearing the rear point is usually safest, but not when it leaves the position odd-ended (a stripped 3 point); in Robertie's 3-1 problem bearing a checker off is right (Robertie, \"Bearing Off Against the Ace-Point\").\n  5. Don't overdo safety when White's board is crumbling ([Goldfarb, \"Bear Essentials\"](https://www.bkgm.com/articles/Goldfarb/AcePointGame-BearEssentials/index.html)).\n- **Reading the figures:** the next-turn table is read as its own note above says. The playouts are the engine's own play, not counts a player can make: the bullets say in words what they show (\"over the bear-off Blue is hit clearly less often\"), and their figures stand in one line after the last bullet, opening \"Evidence, the engine's own play:\", as games of 100 and never as rolls.";
// Rule 2's trigger: White holds 2 or more checkers on Blue's 1 or 2 point; Blue is bearing in or off (no checker on either
// bar, every Blue checker past every White checker but those on that anchor); neither compared play leaves a shot now.
function aceBoardFits(pre) {
  const anch = [1, 2].filter((q) => pre[q] <= -2); if (!anch.length || pre[0] || pre[25]) return false;
  let hi = 0, lo = 25; for (let q = 1; q <= 24; q++) { if (pre[q] > 0) hi = Math.max(hi, q); if (pre[q] < 0 && !anch.includes(q)) lo = Math.min(lo, q); }
  return hi < lo;
}
const aceFits = (pre, A, B, sA, sB, opening) => !opening && !!A && !!B && !sA && !sB && aceBoardFits(pre);
async function aceStep(x, step, best, cmp, why, burst, g) {
  const t0 = performance.now(), plays = [best, cmp];
  let copies = pool ? pool.workers.length : 0;
  const rec = (o) => { x.ace = { plays: plays.map((p) => p.name), copies, games: PN_GAMES, ...o, secs: Math.round((performance.now() - t0) / 100) / 10 }; };
  try {
    const nt = await nextTurnStep(x, step, best, cmp, why, g, 'rule 2 fires (bearing off against the ace point: neither play leaves a shot now)');
    if (!nt) throw new Error((x.nextTurn && x.nextTurn.error) || 'the next-turn table failed');
    if (step.mark) step.mark('engine: ace-point playouts');
    const pools = [pool]; let burstNote = null;
    if (burst) {
      step(`Deep pass: bearing off against the ace point, starting ${burst.n} more engine copies…`);
      let timer = 0; const late = new Promise((res) => { timer = setTimeout(() => res(null), PN_BURST_WAIT); });
      const P = await Promise.race([burst.ready, late]); clearTimeout(timer);
      if (P) { pools.push(P); copies += burst.n; } else { burst.pool.terminate(); burstNote = { burst: 'start timed out', burst_copies: burst.n }; }
    }
    const anchors = []; for (let q = 1; q <= 7; q++) if (S.pos.board[q] <= -2) anchors.push(q);
    const games = PN_GAMES, msgs = [], t2 = performance.now(); let done = 0;
    for (const p of plays) for (let seed = 0; seed < games; seed++) msgs.push({ cmd: 'playout', after: p.b, g, seed, held: [], anchors });
    const po = await pnRun(pools, msgs, () => { done++; step(`Deep pass: bearing off against the ace point, playouts: ${done} of ${2 * games} games…`); });
    const recs = [po.slice(0, games).map((r) => r.rec), po.slice(games).map((r) => r.rec)], H = (r) => r.hit !== null;
    const cnt = recs.map((rs) => [rs.filter(H).length, rs.filter((r) => H(r) && r.hit.turn === 0).length]);
    const L = [`## Playouts: ${games} games after each play, both sides at 2-ply, the same dice for both (seeds 0 to ${games - 1}; bgx.py later's part 4). Frequencies from the engine's own play, not counts a player can make at the table.`,
      `| | after ${best.name} | after ${cmp.name} |`, '| --- | --- | --- |',
      `| A Blue checker is hit at some time | ${cnt[0][0]} of ${games} | ${cnt[1][0]} of ${games} |`,
      `| ... on White's very next roll | ${cnt[0][1]} of ${games} | ${cnt[1][1]} of ${games} |`];
    rec({ hit: cnt.map((c) => c[0]), playouts: Math.round((performance.now() - t2) / 100) / 10, ...(burstNote || {}) });
    return `\n\n# Bearing off against the ace point (rule 2; bgx.py nextturn and bgx.py later in the project, on the phone with the same engine): ${best.name} against ${cmp.name}${nt}\n\n${L.join('\n')}\n\n${ACEPOINT_RULES}`;
  } catch (e) {
    rec({ error: String((e && e.message) || e).slice(0, 200) });
    return '';
  } finally {
    if (burst) burst.pool.terminate();
  }
}
// The rule's entry (rules-list.js): the trigger's board part and the two plays' real shots before the Why step, so that its engine copies
// start only when it fits
const ACEPOINT_RULE = { name: 'acepoint', kind: 'checker', cards: { 'acepoint.md': { ACEPOINT_RULES } }, keeps: { ace: 'ace' }, failed: 'the ace-point test failed',
  early: async (c) => {
    if (c.opening || !aceBoardFits(c.pre)) return false;
    const [a, b] = await c.shots(), fit = aceFits(c.pre, c.best.b, c.cmp.b, a, b, c.opening); if (fit) c.start('acepoint');
    return fit;
  },
  fits: (c) => c.early.acepoint,
  run: async (c) => ({ block: await aceStep(c.x, c.step, c.best, c.cmp, c.why, c.take('acepoint'), c.g), words: c.x.ace.error ? 'the ace-point test failed' : `the ace-point test (the next-turn table, ${PN_GAMES} games a play)` }) };
// (step 7.3a, rule 9(c)) The structure table (flaw report 9, version c): rows a to k of rules/cards/structure.md for the two
// compared plays, counted from the board and from White's 3-ply replies (rows3); no engine call of its own. The toolkit's
// twin is bgx.py scorecard (scorecard_rows, score_fits); tests/analyzer/scorecard compares the two. Keep both in step with
// the card. Boards are Blue's (the side on roll): [0] White's bar, [25] Blue's bar, + Blue, - White.
const SC_ROWS = [['a', 'A permanent asset made or kept'], ['b', 'Anchor quality'], ['c', 'Hitting and tempo'], ['d', "Safety against White's replies"], ['e', 'Key points'],
  ['f', 'Builders and diversity'], ['g', 'Unstacking'], ['h', 'Outfield control and attackers'], ['i', 'Game plans'], ['j', "Duplication of White's numbers"], ['k', 'The race']];
const SC_ASSET = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 18, 19, 20, 21, 22, 23, 24], SC_ANCHOR_ORDER = [20, 21, 18, 22, 19, 23, 24];
const SC_KEYS = [5, 7, 4, 3, 8], SC_KEYW = { 5: 3, 7: 2, 4: 2, 3: 1, 8: 1 }, SC_SLOT = [4, 5, 7];
const SC_T = { d: 4, e: 4, f: 2, h: 6, i: 4, k: 8 };
const scPips = (x) => { let me = 25 * x[25], op = 25 * x[0]; for (let q = 1; q <= 24; q++) { if (x[q] > 0) me += q * x[q]; else if (x[q] < 0) op += (25 - q) * -x[q]; } return [me, op]; };
const scContact = (x) => { let hi = x[25] ? 25 : 0, lo = x[0] ? 0 : 25; for (let q = 1; q <= 24; q++) { if (x[q] > 0) hi = Math.max(hi, q); if (x[q] < 0) lo = Math.min(lo, q); } return hi > lo; };
const scOpen = (x, q) => x[q] >= -1;
const scSources = (x, q) => { const s = []; for (let p = q + 1; p <= 25; p++) if (x[p] > 0) s.push(p); return s; };
function scReach(x, s, q, d1, d2) {
  const n = s - q;
  if (d1 !== d2) return n === d1 || n === d2 || (n === d1 + d2 && (scOpen(x, s - d1) || scOpen(x, s - d2)));
  for (let k = 1; k <= 4; k++) if (n === k * d1) { for (let j = 1; j < k; j++) if (!scOpen(x, s - j * d1)) return false; return true; }
  return false;
}
function scMakes(x, q, d1, d2) {
  if (x[q] >= 2 || !scOpen(x, q)) return false;
  const need = 2 - Math.max(x[q], 0);
  if (d1 !== d2) {
    if (need === 1) return scSources(x, q).some((s) => scReach(x, s, q, d1, d2));
    const a = q + d1, b = q + d2; return a <= 25 && b <= 25 && x[a] >= 1 && x[b] >= 1;
  }
  let steps = 4, got = 0;
  for (let k = 1; k <= 4; k++) {
    const s = q + k * d1; if (s > 25) break;
    let open = true; for (let j = 1; j < k; j++) if (!scOpen(x, s - j * d1)) open = false;
    if (!open) break;
    for (let c = 0; c < Math.max(x[s], 0); c++) if (steps >= k && got < need) { steps -= k; got++; }
  }
  return got >= need;
}
const scOpenKeys = (x) => SC_KEYS.filter((q) => x[q] < 2 && scOpen(x, q));
const scKeyRolls = (x) => { const ks = scOpenKeys(x); return ALLROLLS.reduce((n, [a, b]) => n + (ks.some((q) => scMakes(x, q, a, b)) ? (a === b ? 1 : 2) : 0), 0); };
const scDistances = (x) => { const ks = scOpenKeys(x), d = new Set(); for (const [a, b] of ALLROLLS) if (a !== b && ks.some((q) => scMakes(x, q, a, b))) d.add(b - a); return [...d].sort((p, q) => p - q); };
const scShotsAt = (x, q) => { if (x[q] >= 2) return 36; const src = scSources(x, q); return ALLROLLS.reduce((n, [a, b]) => n + (src.some((s) => scReach(x, s, q, a, b)) ? (a === b ? 1 : 2) : 0), 0); };
const scRowsHits = (rows, home) => (rows ? Object.values(rows).reduce((n, r) => n + (r.hits.some((p) => (home ? p >= 19 : true)) ? r.w : 0), 0) : null);
const scN = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const scMark = (c) => (c > 0 ? 'contributes' : c < 0 ? 'works against' : 'neutral');
const scPts = (ps) => (ps.length ? ps.map((q) => `the ${q}`).join(', ') : 'none');
const scRun = (pts) => { let best = 0, run = 0, prev = null; for (const q of pts.slice().sort((a, b) => a - b)) { run = prev !== null && q === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = q; } return best; };
function scorecard(pre, A, B, rowsA, rowsB) {
  const X = [A, B], R = [rowsA || null, rowsB || null], out = [], name = Object.fromEntries(SC_ROWS), I = [0, 1];
  const add = (row, marks, counts) => out.push({ row, name: name[row], marks, counts });
  const range = (lo, hi) => { const r = []; for (let q = lo; q <= hi; q++) r.push(q); return r; };
  // a. permanent assets
  { const m = [], c = []; for (const x of X) { const made = SC_ASSET.filter((q) => x[q] >= 2 && pre[q] < 2), lost = SC_ASSET.filter((q) => pre[q] >= 2 && x[q] < 2); m.push(scMark(made.length - lost.length)); c.push(`makes ${scPts(made)}; gives up ${scPts(lost)}`); } add('a', m, c); }
  // b. anchor quality (only when Blue has checkers back)
  if (pre[25] > 0 || range(18, 24).some((q) => pre[q] > 0)) {
    const rank = (x) => { const i = SC_ANCHOR_ORDER.findIndex((q) => x[q] >= 2); return i < 0 ? 7 : i; }, nm = (x) => (rank(x) < 7 ? `the ${SC_ANCHOR_ORDER[rank(x)]} point` : 'none');
    add('b', X.map((x) => scMark(rank(pre) - rank(x))), X.map((x) => `best anchor ${nm(x)} (before the roll: ${nm(pre)})`));
  }
  // c. hitting and tempo
  add('c', X.map((x) => (x[0] - pre[0] > 0 ? 'contributes' : 'neutral')), X.map((x) => { const hit = x[0] - pre[0], gain = scPips(x)[1] - scPips(pre)[1]; return hit > 0 ? `${scN(hit, 'White checker')} on the bar, ${scN(gain, 'pip')}` : 'no hit'; }));
  // d. safety: the rolls on which White's best reply (3-ply) hits
  const H = R.map((r) => scRowsHits(r, false)), home = X.map((x) => range(1, 6).filter((q) => x[q] >= 2).length);
  if (H.includes(null)) add('d', ['not measured', 'not measured'], ['not measured', 'not measured']);
  else add('d', I.map((i) => (H[i] <= H[1 - i] - SC_T.d ? 'contributes' : H[i] >= H[1 - i] + SC_T.d ? 'works against' : 'neutral')), I.map((i) => `White's best reply hits on ${scN(H[i], 'roll')}; Blue has ${scN(home[i], 'home point')}`));
  // e. key points made this turn, else the rolls that make one next turn
  { const K = X.map(scKeyRolls), m = [], c = [];
    X.forEach((x, i) => { const made = SC_KEYS.filter((q) => x[q] >= 2 && pre[q] < 2), lost = SC_KEYS.filter((q) => pre[q] >= 2 && x[q] < 2), net = made.reduce((n, q) => n + SC_KEYW[q], 0) - lost.reduce((n, q) => n + SC_KEYW[q], 0);
      m.push(net ? scMark(net) : K[i] >= K[1 - i] + SC_T.e ? 'contributes' : 'neutral'); c.push(`makes ${scPts(made)}; gives up ${scPts(lost)}; next turn ${scN(K[i], 'roll')} ${K[i] === 1 ? 'makes' : 'make'} a key point`); });
    add('e', m, c); }
  // f. builders and diversity: how many different distances apart the point-making builders are
  { const D = X.map(scDistances); add('f', I.map((i) => (D[i].length >= D[1 - i].length + SC_T.f ? 'contributes' : 'neutral')), I.map((i) => (D[i].length ? `key-point rolls with builders ${D[i].join(', ')} pip${D[i].length === 1 && D[i][0] === 1 ? '' : 's'} apart` : 'no roll makes an open key point'))); }
  // g. unstacking: checkers beyond three on a point
  { const ex = (x) => range(1, 24).reduce((n, q) => n + Math.max(0, x[q] - 3), 0), tall = (x) => range(1, 24).reduce((t, q) => (x[q] >= x[t] ? q : t), 1);
    add('g', X.map((x) => scMark(ex(pre) - ex(x))), X.map((x) => `${scN(ex(x), 'checker')} beyond three on a point (before the roll ${ex(pre)}); tallest: the ${tall(x)} point with ${x[tall(x)]}`)); }
  // h. Blue's shots at a White checker on the points White wants to slot, split to or anchor on
  { const S = X.map((x) => SC_SLOT.map((q) => scShotsAt(x, q))), sum = (a) => a.reduce((n, v) => n + v, 0);
    add('h', I.map((i) => (sum(S[i]) >= sum(S[1 - i]) + SC_T.h ? 'contributes' : 'neutral')), I.map((i) => `shots at a White checker on Blue's ${SC_SLOT.join('/')} point: ${S[i].join('/')}`)); }
  // i. game plans: White's best replies that hit Blue in White's home board; an advanced anchor ends a blitz
  const A2 = R.map((r) => scRowsHits(r, true));
  if (A2.includes(null)) add('i', ['not measured', 'not measured'], ['not measured', 'not measured']);
  else {
    const adv0 = pre[20] >= 2 || pre[21] >= 2, m = [], c = [];
    X.forEach((x, i) => { const adv = !adv0 && (x[20] >= 2 || x[21] >= 2);
      m.push(A2[i] >= A2[1 - i] + SC_T.i ? 'works against' : adv || A2[i] <= A2[1 - i] - SC_T.i ? 'contributes' : 'neutral');
      const zb = range(1, 11).reduce((n, q) => n + Math.max(0, x[q]), 0), zw = range(14, 24).reduce((n, q) => n + Math.max(0, -x[q]), 0);
      c.push(`White's best reply hits Blue in White's home board on ${scN(A2[i], 'roll')}; ${adv ? 'makes an advanced anchor; ' : ''}zone Blue ${zb}, White ${zw}; prime Blue ${scRun(range(1, 24).filter((q) => x[q] >= 2))}, White ${scRun(range(1, 24).filter((q) => x[q] <= -2))}`); });
    add('i', m, c);
  }
  // j. duplication: not counted honestly from the board alone
  add('j', ['not measured', 'not measured'], ['not measured', 'not measured']);
  // k. the race
  { const lead = (x) => scPips(x)[1] - scPips(x)[0], wd = (n) => (n > 0 ? `${n} ahead` : n < 0 ? `${-n} behind` : 'level'), L = X.map(lead);
    add('k', I.map((i) => (L[i] >= L[1 - i] + SC_T.k ? 'contributes' : 'neutral')), I.map((i) => `pips: ${wd(lead(pre))} -> ${wd(L[i])}`)); }
  const meas = out.filter((r) => r.marks[0] !== 'not measured');
  return { rows: out, y: meas.length, tally: I.map((i) => ({ contributes: meas.filter((r) => r.marks[i] === 'contributes').length, against: meas.filter((r) => r.marks[i] === 'works against').length })) };
}
// Rule 9(c)'s trigger (rules/cards/structure.md; step 7.3b-1, the user's pick of 13 December 2026: any checker play with
// contact): a checker play with a compared play, not on turns 1 and 2 (the caller's part), contact before the roll and
// after both plays.
function scoreFits(pre, A, B, opening) {
  return !opening && !!A && !!B && scContact(pre) && scContact(A) && scContact(B);
}
// The rule's text (rules/cards/structure.md, between its marker lines, word for word; tests/build checks it), added once,
// after the table, only to the deep data of a position where scoreFits holds and a row differs; nothing in rules/.
const STRUCTURE_RULES = "# The structure table: the rule (it applies to this position: a checker play with contact, with the table above)\n- **The structure table is the last table** (flaw report 9, the user's of 2026-12-06): after the bullets and the table of plays, a second markdown table of the rows above on which the two plays get different marks: the objective, then for each play its mark (contributes, neutral, works against) and the count behind it, in a player's words. Rows with the same mark for both plays stay out. It does not replace the bullets: they still come from the Why groups and the gap tests.\n- **The summary line goes under it, word for word, with only the play names and the numbers put in:** \"The best move contributes to a of y objectives and works against b of y, whereas <the other play> contributes to d of y and works against e of y. From the tests, the most important of those was …\". a, b, d, e and y are the tally above (all measured rows, not only those shown). The tally is not weighted, so it is never the reason by itself. The second sentence names, from the gap tests, the objective or objectives that carry the gap, in coarse words (\"most of the gap\", \"about a fifth\"; never a share as a number), and names as small those that are true on the board but carry less than about a quarter of it.\n- **An objective is a reason only with a gap test behind it:** `variants` with `versus`, one small change made after both plays that takes the difference away (for example the anchor made into a point after the other play, or the checker put back on its stack), declared with `reasons`. A test's result goes into the bullet it supports, as that bullet's claim (\"**Keeping the 7 point carries the whole gap**\"), never into a bullet of its own about the test. A row not tested is named as a difference, with the words that it was not tested.\n- **Not measured rows are left out of y** (duplication, always): don't guess them.\n- **The full table comes only on request:** the tool `scorecard` gives every row for any two plays of the ranking. Call it only when the player's question asks for the full table, or when a row not shown is needed.\n- **Sources**, to name an idea, not to quote: Robertie ([Problems You Want](https://thegammonpress.com/aug-15-2025-problems-you-want-to-have/), [Anchor or Hit?](https://thegammonpress.com/anchor-or-hit/), [Lesson 29](https://thegammonpress.com/backgammon-lesson-29-hit-or-make-the-20-point/), [Lesson 30](https://thegammonpress.com/backgammon-lesson-30-make-the-20-point-or-the-4-point/), Lesson 45); Magriel (NYT [65](https://bkgm.com/articles/Magriel/NYTimes/column065.html), [67](https://bkgm.com/articles/Magriel/NYTimes/column067.html), [72](https://bkgm.com/articles/Magriel/NYTimes/column072.html)); [Steg, Opening Replies](https://nebackgammon.org/wp-content/uploads/2024/02/UnderstandingReplies_2024.pdf); [Ortega, Magriel's Criteria](https://bkgm.com/articles/Ortega/MagrielsCriteria/); Olsen ([Flexibility](https://www.backgammongalaxy.com/flexibility/), [Golden Point](https://www.backgammongalaxy.com/the-golden-point)); [Rovira, Game Plan](https://www.backgammongalaxy.com/whats-your-game-plan); [Keith, Opening Rolls](https://bkgm.com/openings.html); [Woolsey, When in Rome](https://bkgm.com/articles/GOL/Jul99/rome.htm).";
// (step 7.3b-1, the user's decision of 13 December 2026) where no row differs: no table and no tally, the sentence and the
// search for the elsewhere in their place (rules/cards/structure.md, between its second pair of marker lines; tests/build checks it).
const STRUCTURE_SAME = "# The structure table: the rule when no row differs (it applies to this position: a checker play with contact)\n- **No structure table and no tally** (flaw report 9; the user's decision of 2026-12-13): the two plays get the same mark on every measured row, so there is no second table. In its place, after the table of plays, write, word for word: \"Structurally the two plays are the same; the difference is elsewhere.\" Then one or two sentences that name the elsewhere.\n- **Find the elsewhere before writing:** first the Why groups (the largest group: what White does with those rolls after each play, and what follows); then the next-turn table, when it is in the data; then a gap test of the difference they point to (`variants` with `versus`, declared with `reasons`). Name the cause found, in the summary and the bullets as well, or say plainly that the tests did not isolate it.\n- **The full table comes only on request:** the tool `scorecard` gives every row for any two plays of the ranking. Call it only when the player's question asks for the full table, or when a row not shown is needed.";
const SC_HEAD = '# Structure table (the rows on which the two plays get different marks)';
// The block for the deep data: the tally over every measured row, the rows on which the two plays' marks differ, the rule.
// (step 7.3b-1) Where no row differs: no table and no tally (equal by definition), the line that says so and STRUCTURE_SAME.
function scText(names, sc) {
  const ab = 'abcdefghijk', nm = sc.rows.filter((r) => r.marks[0] === 'not measured').map((r) => r.row), diff = sc.rows.filter((r) => r.marks[0] !== r.marks[1]), same = sc.rows.filter((r) => r.marks[0] === r.marks[1] && r.marks[0] !== 'not measured').map((r) => r.row);
  const out = ab.split('').filter((r) => !sc.rows.some((x) => x.row === r)), left = out.length ? `; left out, as the position makes it irrelevant: ${out.join(', ')}` : '';
  const how = "Rule 9(c), counted on the phone from the board and from White's replies chosen at 3-ply (bgx.py scorecard in the project)";
  if (!diff.length) return `\n\n${SC_HEAD}\n${how}: no row differs. The two plays get the same mark on every measured row (${same.join(', ') || 'none'}; not measured: ${nm.join(', ') || 'none'}${left}), so there is no structure table.\n\n${STRUCTURE_SAME}`;
  const t = (i) => `${names[i]} contributes to ${sc.tally[i].contributes} of ${sc.y} and works against ${sc.tally[i].against} of ${sc.y}`;
  const L = [`\n\n${SC_HEAD}`, `${how}. Each mark (contributes, neutral, works against) has the count behind it. Points are Blue's, in Blue's numbering; rolls of 36.`,
    `Tally over all ${sc.y} measured rows (not measured: ${nm.join(', ') || 'none'}${left}): ${t(0)}; ${t(1)}.`,
    `| Row | ${names[0]} | ${names[1]} |`, '| --- | --- | --- |', ...diff.map((r) => `| ${r.row}. ${r.name} | ${r.marks[0]}: ${r.counts[0]} | ${r.marks[1]}: ${r.counts[1]} |`),
    `The same mark for both plays (not shown; the tool scorecard gives them): ${same.join(', ') || 'none'}.`];
  return `${L.join('\n')}\n\n${STRUCTURE_RULES}`;
}
// The tool: the full table for any two plays of the ranking (default the two compared plays); offered only where the rule fires.
function scorecardTool(T, g) {
  return T('scorecard', 'The structure table (rule 9(c)) for two plays of the ranking: every row a to k (a permanent asset; anchor quality; hitting; safety against White\'s replies; key points; builders; unstacking; outfield control; game plans; duplication; the race), each play\'s mark (contributes, neutral, works against) with the count behind it, and the tally. Default: the two compared plays. Call it only when the player\'s question asks for the full table, or when a row not shown in the data is needed.',
    { play_a: { type: 'string', description: 'play name as in the ranking' }, play_b: { type: 'string', description: 'play name as in the ranking' } }, async ({ play_a, play_b }) => {
      const c = (S.explain && S.explain.deepCase) || {}, a = findPlay(play_a || c.best), b = findPlay(play_b || c.other), [A, B] = await Promise.all([rowsSoon(a, g), rowsSoon(b, g)]);
      if (!A || !B) return { plays: [a.name, b.name], not_ready: "White's 3-ply replies after these plays are still being worked out on the device: call scorecard again in a little while, or write without the full table" };
      return { plays: [a.name, b.name], ...scorecard(S.pos.board, a.b, b.b, A, B) }; }, ['play_a', 'play_b']);
}
// The rule's entry (rules-list.js): board arithmetic and the 3-ply replies, no engine call; the tool gives the full table
const STRUCTURE_RULE = { name: 'structure', kind: 'checker', cards: { 'structure.md': { STRUCTURE_RULES, STRUCTURE_SAME } }, keeps: { scorecard: 'scorecard' }, failed: 'the structure table failed',
  tool: scorecardTool, timing: (r) => ({ y: r.y, shown: r.shown, tally: r.tally, secs: r.secs }),
  fits: (c) => scoreFits(c.pre, c.best.b, c.cmp.b, c.opening),
  run: async (c) => {
    const names = [c.best.name, c.cmp.name], sc = scorecard(c.pre, c.best.b, c.cmp.b, c.rows3.get(names[0]), c.rows3.get(names[1])), block = scText(names, sc);
    return { block, rec: { scorecard: { plays: names, rows: sc.rows, y: sc.y, tally: sc.tally, shown: sc.rows.filter((r) => r.marks[0] !== r.marks[1]).map((r) => r.row), secs: c.secs() } } };
  } };
// ------------------------------------------------------------- (step 7.3b-2) rules 1 and 3: the tempo hit and the blitz
// rules/cards/tempo.md and blitz.md. The toolkit's twin is bgx.py tempo (tempo_fits, blitz_fits, the threats, the tempo
// test, the zone and builder counts, the point-value test, the back-checker shape); tests/analyzer/tempo compares the two.
// Boards are Blue's (the side on roll): [0] White's bar, [25] Blue's bar, + Blue, - White.
const TP_KEY_WHITE = [4, 5, 7, 20, 21];          // White's 4, 5 and bar points, an anchor on Blue's 5 or 4 point (White's numbering)
const tpHits = (pre, x) => x[0] > pre[0];
const tpLoose = (pre, x) => x[0] > pre[0] && [1, 2, 3, 4, 5, 6].some((q) => pre[q] === -1 && x[q] === 1);
// Rule 1's trigger: one compared play hits loose in Blue's home board, the other doesn't hit. Not on turns 1 and 2.
function tempoFits(pre, A, B, opening) {
  if (opening || !A || !B) return null;
  if (tpLoose(pre, A) && !tpHits(pre, B)) return { hit: 0, quiet: 1 };
  if (tpLoose(pre, B) && !tpHits(pre, A)) return { hit: 1, quiet: 0 };
  return null;
}
// Rule 3's trigger: a compared play puts a second White checker on the bar, or hits loose in Blue's home board while White
// has no anchor there. Not on turns 1 and 2. The indexes of the plays that fit (0 for A, 1 for B).
function blitzFits(pre, A, B, opening) {
  if (opening || !A || !B) return [];
  return [A, B].map((x, i) => ((x[0] >= 2 && x[0] > pre[0]) || (tpLoose(pre, x) && ![1, 2, 3, 4, 5, 6].some((q) => x[q] <= -2)) ? i : -1)).filter((i) => i >= 0);
}
// Checkers back: [Blue's on its bar or in White's home board (19-24), White's on its bar or in Blue's home board (1-6)].
const tpBack = (x) => { let b = x[25], w = x[0]; for (let q = 19; q <= 24; q++) if (x[q] > 0) b += x[q]; for (let q = 1; q <= 6; q++) if (x[q] < 0) w -= x[q]; return [b, w]; };
// The board after White's reply to one roll, from the reply row's move (Blue's numbering; worker.js is left unchanged, so the
// reply's board is read from its notation). bgkit's reply_rows gives makes and back from the engine's own board; the tempo
// test compares them.
function tpReplyBoard(after, row) {
  const b = after.slice(); if (!row || !row.move || row.move === '(no move)' || row.move === 'no move' || row.move === '?') return b;
  for (const part of row.move.split(' ')) {
    const m = /^(bar|\d+)\/(off|\d+)(\*?)(?:\((\d)\))?$/.exec(part); if (!m) continue;
    for (let n = +(m[4] || 1); n > 0; n--) {
      if (m[1] === 'bar') b[0]--; else b[+m[1]]++;
      if (m[2] !== 'off') { const t = +m[2]; if (b[t] === 1) { b[t] = 0; b[25]++; } b[t]--; }
    }
  }
  return b;
}
function tpRowExtras(after, row) {
  const nb = tpReplyBoard(after, row), makes = [];
  for (let q = 24; q >= 1; q--) if (nb[q] <= -2 && after[q] > -2) makes.push(25 - q);
  return { makes, back: tpBack(nb) };
}
const tpLead = (x) => { const [m, o] = pips(x); return o - m; };
const tpRolls = (rows, f) => { const ks = Object.keys(rows).filter((k) => f(rows[k], k)); return { n: ks.reduce((s, k) => s + rows[k].w, 0), rolls: ks }; };
// Rule 1's facts: the threats after the quiet play and the return hits after the hit (from the 3-ply reply rows), the
// tempo test (3 positions, White on roll, variants' values), the back-checker shape over White's 36 replies.
async function tempoFacts(pre, H, Q, rowsH, rowsQ, g, known) {
  const t0 = performance.now(), ex = (after, rows) => Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, { ...r, ...tpRowExtras(after, r) }]));
  const RQ = ex(Q.b, rowsQ), RH = ex(H.b, rowsH), key = (r) => r.makes.filter((q) => TP_KEY_WHITE.includes(q));
  const thr = { hits: tpRolls(RQ, (r) => r.hits.length), key: tpRolls(RQ, (r) => key(r).length), either: tpRolls(RQ, (r) => r.hits.length || key(r).length) };
  const ret = { hits: tpRolls(RH, (r) => r.hits.length), key: tpRolls(RH, (r) => key(r).length), dance: tpRolls(RH, (r) => r.dance) };
  // every White checker the hit puts on the bar, both of a double hit's (until 1 January 2027 the first alone)
  const at = []; for (let q = 1; q <= 24; q++) if (pre[q] === -1 && H.b[q] >= 0 && Q.b[q] === -1) at.push(q);
  const Qbar = Q.b.slice(); for (const q of at) { Qbar[q]++; Qbar[0]++; }
  const { cubes } = await valuesKnown([Q.b, Qbar, H.b], g, known || new Map()), v = cubes.map((c) => -c.equity_nd);
  const shape = (R, f) => tpRolls(R, (r) => f(r.back));
  const s3 = (b) => b[0] >= 3 && b[1] <= 1, s2 = (b) => b[0] >= 2 && b[1] >= 2;
  const out = { hit: H.name, quiet: Q.name, points: at, threats: thr, returns: ret, values: { quiet: v[0], quiet_bar: v[1], hit: v[2] },
    tempo: v[1] - v[0], price: v[1] - v[2], net: v[2] - v[0],
    shape: { now: { [H.name]: tpBack(H.b), [Q.name]: tpBack(Q.b) }, lead: { [H.name]: tpLead(H.b), [Q.name]: tpLead(Q.b) },
      blue3: { [H.name]: shape(RH, s3).n, [Q.name]: shape(RQ, s3).n }, both2: { [H.name]: shape(RH, s2).n, [Q.name]: shape(RQ, s2).n } } };
  out.secs = Math.round(performance.now() - t0) / 1000;
  return out;
}
// Rule 3's facts for one play: the zone count (Blue's ammunition), the builders on each open home point, the home points
// and anchors, the White blots Blue could hit next turn (Blue's rolls of 36, White standing still) and where each stands.
function blitzCounts(x) {
  let zone = 0; for (let q = 1; q <= 11; q++) if (x[q] > 0) zone += x[q];
  const builders = []; for (let q = 1; q <= 6; q++) if (x[q] < 2 && x[q] >= -1) { let n = 0; for (let p = q + 1; p <= q + 6; p++) if (x[p] > 0) n += x[p]; builders.push([q, n]); }
  const blueHome = [], whiteHome = [], whiteAnch = [], blueAnch = [], blots = [];
  for (let q = 1; q <= 6; q++) { if (x[q] >= 2) blueHome.push(q); if (x[q] <= -2) whiteAnch.push(q); }
  for (let q = 19; q <= 24; q++) { if (x[q] <= -2) whiteHome.push(25 - q); if (x[q] >= 2) blueAnch.push(q); }
  for (let q = 1; q <= 24; q++) if (x[q] === -1) blots.push([q, scShotsAt(x, q)]);
  return { zone, builders, blue_home: blueHome, white_home: whiteHome.sort((a, b) => a - b), white_anchors: whiteAnch, blue_anchors: blueAnch, white_bar: x[0], white_blots: blots };
}
// Every legal play of a roll ranked at 2-ply (the change B test): the worker's moves and eval commands.
async function rank2(board, d1, d2, g) {
  const ms = await job({ cmd: 'moves', board, d1, d2, g });
  const es = await Promise.all(ms.map((m) => job({ cmd: 'eval', board, cand: m.b, ply: 2, g })));
  return ms.map((m, i) => ({ name: m.name, b: m.b, e: es[i].e })).sort((a, b) => b.e - a.e);
}
// Change B (the user's flaw-3 note, 13 December 2026): how much the value of the point hit on drives the choice. The
// position before the roll with White's hit blot moved to Blue's 4 point, else 5, else 3 (the first open one higher than
// the blot's own point on which the same roll can hit), re-ranked at 2-ply: the best hitting play against the best play
// that doesn't hit, in the real position and the moved one.
async function pointValueTest(pre, hitB, d1, d2, g) {
  const q0 = [1, 2, 3, 4, 5, 6].find((q) => pre[q] === -1 && hitB[q] > 0);
  if (!q0) return { none: 'no roll-preserving test (the hit is not on a point of Blue\'s home board)' };
  const pair = (L, q, base) => { const h = L.find((p) => p.b[q] > 0 && p.b[0] > base[0]), n = L.find((p) => p.b[0] === base[0]); return { hit: h ? { name: h.name, e: h.e } : null, quiet: n ? { name: n.name, e: n.e } : null, gain: h && n ? h.e - n.e : null, top: L.slice(0, 5).map((p) => ({ name: p.name, e: p.e })) }; };
  const real = pair(await rank2(pre, d1, d2, g), q0, pre);
  for (const q of [4, 5, 3]) {
    if (q <= q0 || pre[q] !== 0) continue;
    const mv = pre.slice(); mv[q0] = 0; mv[q] = -1;
    const L = await rank2(mv, d1, d2, g), r = pair(L, q, mv);
    if (r.hit) return { from: q0, to: q, real, moved: r };
  }
  return { from: q0, real, none: 'no roll-preserving test (the same roll cannot hit on Blue\'s 4, 5 or 3 point)' };
}
const tpEq = (x) => (x >= 0 ? '+' : '') + x.toFixed(3);
function tempoText(f) {
  const r = (o) => `${o.n}${o.rolls.length ? ` (${o.rolls.join(', ')})` : ''}`;
  return [`- White's threats after ${f.quiet} (its best reply chosen at 3-ply, rolls of 36): it hits a Blue checker on ${r(f.threats.hits)}; it makes its 4, 5 or bar point, or an anchor on Blue's 4 or 5 point, on ${r(f.threats.key)}; one or the other on ${f.threats.either.n}.`,
    `- After ${f.hit}: White's best reply hits back on ${r(f.returns.hits)}; makes one of those points on ${f.returns.key.n}; dances on ${r(f.returns.dance)}.`,
    `- The tempo test (Blue's equity with White on roll, ${VARIANTS_PLY}-ply, as the tool variants values a position): ${f.quiet} ${tpEq(f.values.quiet)}; ${f.quiet} with White's checker${f.points.length > 1 ? 's' : ''} on Blue's ${f.points.join(' and ')} point${f.points.length > 1 ? 's' : ''} put on the bar ${tpEq(f.values.quiet_bar)}; ${f.hit} ${tpEq(f.values.hit)}. The tempo alone is worth ${f.tempo.toFixed(3)}; its price (the hit as played against the tempo alone) ${f.price.toFixed(3)}; so the hit ${f.net >= 0 ? 'gains' : 'loses'} ${Math.abs(f.net).toFixed(3)} against the quiet play here.`,
    `- The back-checker shape (Blue's checkers on its bar or in White's home board against White's on its bar or in Blue's home board): now Blue ${f.shape.now[f.hit][0]} and White ${f.shape.now[f.hit][1]} after ${f.hit}, Blue ${f.shape.now[f.quiet][0]} and White ${f.shape.now[f.quiet][1]} after ${f.quiet}; Blue leads the race by ${f.shape.lead[f.hit]} pips after ${f.hit} and ${f.shape.lead[f.quiet]} after ${f.quiet} (about 8 pips a turn). After White's reply (its 36 rolls, best reply at 3-ply): Blue 3 or more back against White's 1 or fewer on ${f.shape.blue3[f.hit]} of 36 after ${f.hit} and ${f.shape.blue3[f.quiet]} after ${f.quiet}; both sides 2 or more back on ${f.shape.both2[f.hit]} and ${f.shape.both2[f.quiet]}.`];
}
function blitzText(names, cs, pv) {
  const L = [];
  L.push(`- Blue's ammunition (its checkers on its 1 to 11 points): ${names.map((n, i) => `${cs[i].zone} after ${n}`).join(', ')}.`);
  L.push(`- Builders bearing on each open point of Blue's home board (Blue's checkers 1 to 6 pips above it): ${names.map((n, i) => `after ${n}: ${cs[i].builders.map(([q, k]) => `the ${q} point ${k}`).join(', ') || 'no open point'}`).join('; ')}.`);
  L.push(`- Home points and anchors: ${names.map((n, i) => { const c = cs[i]; return `after ${n}: Blue's home points ${pyList(c.blue_home)}, White's home points (White's numbering) ${pyList(c.white_home)}, White's anchors in Blue's home board ${pyList(c.white_anchors)}, Blue's anchors ${pyList(c.blue_anchors)}, White checkers on the bar ${c.white_bar}`; }).join('; ')}.`);
  L.push(`- What is left worth hitting: the White blots Blue could hit next turn and Blue's rolls of 36 at each, with White's checkers where they are: ${names.map((n, i) => `after ${n}: ${cs[i].white_blots.map(([q, k]) => `on Blue's ${q} point (${k})`).join(', ') || 'none'}`).join('; ')}.`);
  if (pv.none && !pv.real) L.push(`- How much the value of the point hit on drives the choice: ${pv.none}.`);
  else {
    const side = (r) => (r.hit && r.quiet ? `the best hitting play ${r.hit.name} against the best play that doesn't hit, ${r.quiet.name}: ${r.gain >= 0 ? 'hitting is better by' : 'not hitting is better by'} ${Math.abs(r.gain).toFixed(3)}` : r.hit ? `every play hits (best ${r.hit.name})` : 'no play hits');
    L.push(`- How much the value of the point hit on drives the choice (the point-value test: the same roll, every play ranked at 2-ply): with White's blot on Blue's ${pv.from} point, as it is, ${side(pv.real)}.${pv.moved ? ` With that blot moved to Blue's ${pv.to} point (nothing else changed), ${side(pv.moved)}. Top plays there: ${pv.moved.top.map((p) => `${p.name} ${tpEq(p.e)}`).join('; ')}.` : ` ${pv.none}; leave the test to \`variants\`.`}`);
  }
  return L;
}
// (step 7.3b-2) the rules' texts (rules/cards/tempo.md and blitz.md, between their marker lines, word for word; tests/build
// checks them), added once, after the figures, only to the deep data of a position where rule 1 or 3 fires; nothing in rules/.
const TEMPO_RULES = "# The tempo hit: the rule (it applies to this position: one compared play hits loose in Blue's home board and the other doesn't hit; the figures are above)\n- **A tempo hit** (flaw report 1, the user's of 2026-12-04) takes half of White's next roll away, to stop what White would do with the whole roll. It is right only against serious threats that need White's whole roll. A loose hit deep in Blue's home board is costly when it is hit back (a checker hit on Blue's 1, 2 or 3 point loses 22 to 24 pips) and a liability when it isn't; a loose hit on the ace point is almost always wrong, and right by a lot when it is right. Name the idea where it decides the play.\n- **Weigh the threats against the price, each a set of rolls from the figures above:** the threats are White's rolls on which its best reply after the quiet play hits or makes a key point (its 4, 5 or bar point, or an anchor on Blue's 4 or 5 point), not every roll that makes some point; the price is the return hits after the hit, the entering rolls like with like, and Blue's home points. Say what the hit does to the threat rolls: often the half roll still hits back with the same numbers.\n- **The tempo test above splits the hit in two:** the tempo alone (the quiet play with White's checker put on the bar) and its price (the real hit against that position). Use both figures, in coarse words (\"the tempo is worth a lot, but the blot on the ace point gives back more\"), in the bullet they support.\n- **When would the hit be right?** The page's test of one more Blue home point (\"The tests the page made\", above) says whether the hit's case is only a board away.\n- **The back-checker shape** (the user's of 2026-12-13): when the hit is hit back, Blue can end with 3 or more checkers back against White's 1 or fewer, the race lead gone and the game plans swapped. The count above is how often that happens on White's next roll after each play; where the hit's count is clearly larger, say so in the bullet on the price.\n- **Sources**, to name an idea, not to quote: [Robertie, \"The Tempo Hit\"](https://bkgm.com/articles/Robertie/MasteringBackgammon-22/) (Mastering Backgammon); The Gammon Press, [\"The Tempo Hit\"](https://thegammonpress.com/feb-01-2022-the-tempo-hit/) and [\"Hit Loose or Play Quietly?\"](https://thegammonpress.com/oct-15-2021-hit-loose-or-play-quietly/); [Magriel (NYT, 1977)](https://bkgm.com/articles/Magriel/NYTimes/column001.html); [Woolsey and O'Hagan (annotated matches)](https://backgammon.substack.com/p/kit-woolsey-vs-john-ohagan-annotated).";
const BLITZ_RULES = "# The blitz: the rule (it applies to this position: a compared play puts a second White checker on the bar, or hits loose in Blue's home board while White has no anchor there; the figures are above)\n- **A blitz** (flaw report 3, the user's of 2026-12-05, and the user's frame of 2026-12-13) keeps taking risks while it builds Blue's board, with White stuck on the bar. It ends when Blue runs out of ammunition, or when no White checker is left worth hitting. So the bullets weigh two things, each with its count from the figures above: **Blue's ammunition** (its checkers on its 1 to 11 points, and the builders bearing on each open home point) and **the value of the point being hit on** (the point-value test, and the White blots left to hit).\n- **The point-value test says which reason is stronger:** if moving White's blot to a better point of Blue's home board turns the choice to the hit, the value of the point hit on drives this decision, so lead with it; if the choice stays, Blue's ammunition and the two boards are the stronger reason. Name the blitz in the summary where it decides the play.\n- **The rules of thumb, each a first filter, never a verdict by itself:**\n  1. Ammunition: 10 or 11 of Blue's checkers on its 1 to 11 points make a strong blitz, 9 an acceptable one, 8 a weak one (Backgammon Galaxy; Robertie's zone, the ace to the 11 point). Count the builders that bear on the open points: n spares in direct range make n x (n - 1) non-double rolls, plus doubles (Townsend).\n  2. Home points first, with one White checker on the bar: two isn't a blitz, three is borderline, four make loose hits much better (Robertie; Ortega). Two on the bar against two points is counted, not dismissed (the double hit's rule).\n  3. Blitz a weak, shapeless defender: each White home point or anchor makes Blue's blots dearer (Robertie, \"Blitz or Consolidate?\"; Simborg).\n  4. One front at a time: if the attack costs Blue an anchor or leaves its own back checkers loose, secure them first while White is still on the bar (Simborg; Woolsey).\n  5. Hit loose to stop an anchor when the anchor is worth more to White than a return hit costs Blue: the numbers that hit back are the numbers that would otherwise anchor. An advanced anchor (Blue's 4 or 5 point) usually is, a deep one (Blue's 1 or 2 point) usually isn't (Townsend; Ortega).\n  6. Gammons count for more with the cube turned (Robertie).\n  7. The blitz is over once White anchors (Townsend).\n- **The gap tests** are the page's (\"The tests the page made\", above). Look first at the one the point-value test points to: the ammunition when the point's value did not turn the choice, a home point or the anchor when the boards decide.\n- **Sources**, to name an idea, not to quote: [Backgammon Galaxy (learn)](https://www.backgammongalaxy.com/learn); Robertie, The Gammon Press ([\"Blitz or Consolidate?\"](https://thegammonpress.com/aug-01-2022-blitz-or-consolidate/), [\"Playing a Blitz\" part 1](https://thegammonpress.com/jan-01-2021-playing-a-blitz/) and [part 2](https://thegammonpress.com/jan-15-2021-playing-a-blitz-part-2/), [\"Playing a middle game blitz\"](https://thegammonpress.com/aug-15-2019-playing-a-middle-game-blitz), [\"Doubling an early position\"](https://thegammonpress.com/oct-01-2021-doubling-an-early-position/)); [Simborg, \"The Backgammon Blitz\"](https://bkgm.com/articles/Simborg/Blitz/); [Ortega, \"The Blitz\"](https://bkgm.com/articles/Ortega/TheBlitz/); [Townsend, \"Basics of Backgammon\" part 4](https://bkgm.com/articles/Townsend/BasicsOfBackgammon4.html); [Woolsey (match notes with Bagai)](https://bkgm.com/matches/woba-1.html).";
const TB_HEAD = "# The tempo hit and the blitz: the rules (both apply to this position: a compared play hits loose in Blue's home board, the other doesn't hit, and White has no anchor there or a second checker goes to the bar; the figures are above)";
// The block for the deep data: one heading, the figures of the rules that fire, then their rules (once each).
function tbText(names, tf, bf, tfx, bcs, pv, tests) {
  const both = !!tfx && !!bcs, head = both ? '# Tempo hit and blitz (rules 1 and 3; bgx.py tempo in the project, on the phone with the same engine)'
    : tfx ? '# Tempo hit (rule 1; bgx.py tempo in the project, on the phone with the same engine)' : '# Blitz (rule 3; bgx.py tempo in the project, on the phone with the same engine)';
  const L = [`\n\n${head}`, `${tfx ? `Rule 1 fires: ${tfx.hit} hits loose in Blue's home board and ${tfx.quiet} doesn't hit. ` : ''}${bcs ? `Rule 3 fires: ${names[bf[0]]} ${pvWhy(bf)}. ` : ''}Points are Blue's, in Blue's numbering, unless said; rolls of 36.`];
  if (tfx) L.push(...tempoText(tfx));
  if (bcs) L.push(...blitzText(names, bcs, pv));
  const rules = both ? `${TB_HEAD}\n${TEMPO_RULES.slice(TEMPO_RULES.indexOf('\n') + 1)}\n${BLITZ_RULES.slice(BLITZ_RULES.indexOf('\n') + 1)}` : tfx ? TEMPO_RULES : BLITZ_RULES;
  return `${L.join('\n')}${tests ? `\n\n${tests}` : ''}\n\n${rules}`;
  function pvWhy() { return 'puts a second White checker on the bar or hits loose in Blue\'s home board while White has no anchor there'; }
}
// The entry of the two rules, which make one block (rules-list.js): board triggers; the figures from the 3-ply replies, three positions valued as
// variants values them (kept for the later rules), (rule 3) the point-value test, every play of the roll ranked at 2-ply,
// and the tests the page makes (rule-doublehit.js, hitTests)
const TEMPO_RULE = { name: 'tempo', kind: 'checker', cards: { 'tempo.md': { TEMPO_RULES, TB_HEAD }, 'blitz.md': { BLITZ_RULES } }, keeps: { tempo: 'tempo', blitz: 'blitz' }, failed: 'the tempo and blitz tests failed',
  errorIn: ({ tf, bf }) => [...(tf ? ['tempo'] : []), ...(bf.length ? ['blitz'] : [])],
  fits: (c) => { const tf = tempoFits(c.pre, c.best.b, c.cmp.b, c.opening), bf = blitzFits(c.pre, c.best.b, c.cmp.b, c.opening); return tf || bf.length ? { tf, bf } : null; },
  run: async (c, { tf, bf }) => {
    const pl = [c.best, c.cmp], names = pl.map((p) => p.name), rows = (p) => c.rows3.get(p.name), rec = {};
    c.mark('engine: tempo hit and blitz'); c.step('Deep pass: the tempo hit and blitz tests…');
    const t = tf ? await tempoFacts(c.pre, pl[tf.hit], pl[tf.quiet], rows(pl[tf.hit]), rows(pl[tf.quiet]), c.g, c.known) : null;
    const bcs = bf.length ? pl.map((p) => blitzCounts(p.b)) : null, t2 = performance.now();
    const pv = bf.length ? await pointValueTest(c.pre, pl[bf[0]].b, S.pos.dice[0], S.pos.dice[1], c.g) : null;
    c.mark('engine: the tests the page makes (tempo hit and blitz)');
    const tests = await hitTestsRun(c);
    if (t) rec.tempo = { hit: t.hit, quiet: t.quiet, threats: t.threats.either.n, returns: t.returns.hits.n, tempo: +t.tempo.toFixed(3), price: +t.price.toFixed(3), shape: t.shape.blue3, secs: t.secs };
    if (bcs) rec.blitz = { plays: bf.map((i) => names[i]), zone: bcs.map((b) => b.zone), point_value: pv.moved ? { from: pv.from, to: pv.to, real: pv.real.gain == null ? null : +pv.real.gain.toFixed(3), moved: pv.moved.gain == null ? null : +pv.moved.gain.toFixed(3) } : { none: pv.none }, secs: Math.round(performance.now() - t2) / 1000 };
    const dh = doublehitFits(c.pre, c.best.b, c.cmp.b, c.opening);      // (a double hit that is right gives these points with its own)
    return { block: tbText(names, tf, bf, t, bcs, pv, tests), points: dh && !dh.hit && !dhSame(c) ? [] : hitConditions(c), rec, words: [tf ? 'the tempo test' : '', bf.length ? 'the point-value test' : '', tests ? 'the page\'s own tests' : ''].filter(Boolean).join(' and ') };
  } };
// ------------------------------------------------------------- (31 December 2026) the double hit, and the tests the page makes for a hit
// rules/cards/doublehit.md. Boards are Blue's (the side on roll): [0] White's bar, [25] Blue's bar, + Blue, - White.
// The trigger: exactly one compared play puts a second White checker on the bar (two or more there after it, more than before the roll; one or
// none after the other). Not on turns 1 and 2. The blitz fires there too (blitzFits), so its figures stand above this block.
function doublehitFits(pre, A, B, opening) {
  if (opening || !A || !B) return null;
  const two = (x) => x[0] >= 2 && x[0] > pre[0];
  return two(A) && B[0] < 2 ? { hit: 0, other: 1 } : two(B) && A[0] < 2 ? { hit: 1, other: 0 } : null;
}
// White's 36 rolls after the double hit in six sets, from the 3-ply reply rows; ok: the rolls of a set after which Blue is still even or better.
const DH_SETS = ['none enters', 'one enters, no hit', 'one enters and hits', 'both enter, no hit', 'both enter, one hit', 'hits two, or points on a blot'];
const DH_MORE = ['none enters', 'some stay out, no hit', 'some stay out, one hit', 'all enter, no hit', 'all enter, one hit', 'hits two, or points on a blot'];      // (three or more on the bar)
function doublehitFacts(after, rows) {
  const bar = after[0], sets = DH_SETS.map(() => ({ n: 0, ok: 0, in: 0, rolls: [], back: [] }));
  for (const [key, r] of Object.entries(rows)) {
    const nb = tpReplyBoard(after, r), hits = [];
    for (let q = 1; q <= 24; q++) if (after[q] === 1 && nb[q] <= 0 && r.hits.includes(q)) hits.push(q);
    const k = hits.length > 1 || hits.some((q) => nb[q] <= -2) ? 5 : nb[0] === bar ? 0 : (nb[0] > 0 ? 1 : 3) + (hits.length ? 1 : 0), s = sets[k];
    s.n += r.w; s.in += nb[0] > 0 ? 0 : r.w; s.rolls.push(key); s.back.push(r.blue_shots_next || 0); if (r.eq >= 0) s.ok += r.w;
  }
  const points = [1, 2, 3, 4, 5, 6].filter((q) => after[q] >= 2), open = 6 - points.length, all = bar === 2 ? open * open : bar <= 4 ? open : 0;
  return { bar, points, open, all_in: all, out: 36 - all, one_out: points.length ** 2, sets };
}
function doublehitText(name, f) {
  const back = f.sets[2].back, names = f.bar > 2 ? DH_MORE : DH_SETS, ok = (s) => (s.ok === s.n ? 'all' : s.ok ? s.ok : 'none'), num = f.points.map((q) => `a ${q}`), L = names.map((n, i) => [n, f.sets[i]]).filter(([, s]) => s.n);
  return [`# The double hit (${name} puts a second White checker on the bar; rolls of 36, White's best reply chosen at 3-ply)`,
    `- Coming in: White has ${f.open} open point${f.open === 1 ? '' : 's'}, so ${f.bar === 2 ? `both checkers come in on ${f.open} x ${f.open} = ${f.all_in}` : `all ${f.bar} checkers come in on ${f.all_in}`} and at least one stays out on ${f.out}${f.bar === 2 && num.length ? ` (every roll with ${num.join(' or ')})` : ''}. One checker alone would stay out on ${f.one_out}.`,
    `- White's rolls, and in brackets those that still leave Blue even or better: ${L.map(([n, s]) => `${n} ${s.n} (${ok(s)})`).join('; ')}.${back.length ? ` After ${names[2]} Blue has ${Math.min(...back) === Math.max(...back) ? Math.min(...back) : `${Math.min(...back)} to ${Math.max(...back)}`} return shots of 36.` : ''}`].join('\n');
}
const DOUBLEHIT_RULES = "# The double hit: the rule (it applies to this position; the counts are above)\n- **Its argument is in the points this text must hold (the last list of the data), in that order:** the risk set beside the other play's, the rolls that keep a White checker out, what the return hits leave, what the hit gains, and what it rests on. Three or four bullets hold them.\n- **What it rests on is one bullet with all the conditions together,** its label naming none of them alone (\"**Right only while four things hold**\"). Never write of one of them that it carries the gap, and give none a bullet or a label of its own, the shots at one blot neither.\n- **Never set it aside for a thin board:** the counts above decide, not the number of Blue's home points. Where White has no anchor in Blue's home board call it the start of a blitz, or the close-out where Blue has five home points.\n- **At the table:** when a play can put a second checker on the bar, square the open points: that many rolls bring both in, the rest keep one out.\n- **Source**, to name with its link: [Robertie, \"Hit Twice or Not?\"](https://thegammonpress.com/july-1-2019-hit-twice-or-not/).";
const DOUBLEHIT_LOSES = "# The double hit: the rule for the play that hits twice and loses (it applies to this position; the counts are above)\n- **Here hitting twice is the error, so nothing above is a reason for it.** Its rolls that keep a White checker out belong in the bullet on why it tempts.\n- **Say what it costs,** each with its count: the return hits that leave Blue worse, set against White's hits after the better play; what the second hit gave up (a point, a builder, a safe checker, a better use of the roll); and White's board or prime that stands still while it is on the bar.\n- **At the table:** two on the bar is not a reason by itself: ask what the second hit gives up, and how many rolls hit back.";
const DOUBLEHIT_FACT = "The double hit's counts are in the data: the rolls that bring both White checkers in, those that keep one out, each set of White's rolls and how many of them leave Blue even or better must equal the data's; \"no blitz, only two home points\" is wrong where two White checkers are on the bar.";
// What a text about a double hit that is right must hold (rules/cards/doublehit.md, "The points"): the seven points of the user's test of 29 December, each
// only where it is true here; c: the run (hitTestsRun has put its tests on it), f: doublehitFacts of the best play.
const dhSame = (c) => c.best.b.every((v, q) => q === 0 || Math.max(0, v) === Math.max(0, c.cmp.b[q]));
const DH_LIST = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] || '');
async function doublehitPoints(c, f) {
  const H = c.best, Q = c.cmp, n = (p, g) => Object.values(c.rows3.get(p.name)).reduce((s, r) => s + (g(r) ? r.w : 0), 0), hit = (r) => r.hits.length > 0, P = [];
  const hq = n(Q, hit), hh = n(H, hit), threat = n(Q, (r) => hit(r) || tpRowExtras(Q.b, r).makes.some((q) => TP_KEY_WHITE.includes(q))), quiet = !tpHits(c.pre, Q.b);
  // the gain
  const t = H.probs && Q.probs && gammonTest(H, Q), whose = t && gammonsWhose(H, Q), gm = t && t.half && ['White', 'both'].includes(whose.risk) && gammonsCount(c.g), later = gm && !gm.count && gm.money;
  const gain = gm && (gm.count || later), even = t && Math.abs(t.single / 2) < 0.02;
  if (gain) P.push(`Summary: ${H.name} wins more gammons, ${even ? `not more games (Blue wins about as many games after either play)` : `and that is the larger part of its gain (${gammonWins(t, H.name, Q.name)})`}.`);
  // the risk
  P.push(hq >= hh - 6 ? `${Q.name} is not the safe play: White's best reply hits on ${hq} of 36 rolls after it, against ${hh} after ${H.name}.${quiet ? ` After ${Q.name} White hits or makes a key point or an anchor on ${threat}: those are the threats a tempo hit is for ([Robertie, "The Tempo Hit"](https://bkgm.com/articles/Robertie/MasteringBackgammon-22/)).` : ''}`
    : `${H.name} takes the larger risk: White's best reply hits on ${hh} of 36 rolls after it, against ${hq} after ${Q.name}. What those hits leave is the next points.`);
  // the two on the bar
  const [none, one, oneHit, , bothHit, worst] = f.sets, out = none.n + one.n + oneHit.n, ok = none.ok + one.ok + oneHit.ok, back = oneHit.back, hurt = bothHit.n - bothHit.ok + worst.n - worst.ok, bad = worst.n - worst.ok;
  if (f.bar === 2 && f.points.length) P.push(`Two White checkers on the bar against Blue's ${f.points.length} home point${f.points.length === 1 ? '' : 's'} (${f.points.join(', ')}): both come in on ${f.all_in} of 36 rolls, at least one stays out on ${f.out} (every roll with ${f.points.map((q) => `a ${q}`).join(' or ')}). One checker alone would stay out on only ${f.one_out}.`);
  if (oneHit.n && ok >= out - 2) P.push(`The return hits are not all alike. On the ${oneHit.n} that leave a White checker on the bar Blue is still even or better${oneHit.ok < oneHit.n ? ` (on ${oneHit.ok} of them)` : ''}, with ${Math.min(...back) === Math.max(...back) ? Math.min(...back) : `${Math.min(...back)} to ${Math.max(...back)}`} return shots. ${hurt ? `Only the ${hurt} rolls that ${worst.in === worst.n ? `bring ${f.bar === 2 ? 'both' : 'all'} in and hit` : 'hit with every checker in, or hit two blots'} hurt Blue${bad && bad < hurt ? `, ${bad} of them badly (two blots hit, or a point made on one)` : ''}.` : ''}`);
  // the cube, the anchors, the blitz
  const cash = cashFits(c.g, c.opening) ? await cashPair(c) : null, wa = blitzCounts(H.b).white_anchors.length, ba = blitzCounts(H.b).blue_anchors.length || blitzCounts(Q.b).blue_anchors.length;
  if (cash && cash.some((x) => x.pass + x.take)) P.push(`${later ? 'The gammons count once Blue has doubled, and that is near: ' : 'The cube is part of the gain: '}Blue's double next turn is a pass after ${cash[0].pass} of White's 36 rolls and a take after ${cash[0].take} more, against ${cash[1].pass} and ${cash[1].take} after ${Q.name}.`);
  if (!wa) P.push(f.points.length < 5 ? `${H.name} is the start of a blitz: ${ba ? 'White has no anchor in Blue\'s home board' : 'neither side has an anchor'} ([Robertie, "Hit Twice or Not?"](https://thegammonpress.com/july-1-2019-hit-twice-or-not/)).` : `${H.name} plays for the close-out: White has no anchor in Blue's home board.`);
  P.push(...hitConditions(c)); return P;
}
const DOUBLEHIT_RULE = { name: 'doublehit', kind: 'checker', cards: { 'doublehit.md': { DOUBLEHIT_RULES, DOUBLEHIT_LOSES, DOUBLEHIT_FACT } }, keeps: { doublehit: 'doublehit' }, failed: 'the double hit\'s count failed',
  fact: { of: DOUBLEHIT_RULES, or: DOUBLEHIT_LOSES, say: DOUBLEHIT_FACT },
  fits: (c) => doublehitFits(c.pre, c.best.b, c.cmp.b, c.opening),
  run: async (c, { hit }) => {
    const p = [c.best, c.cmp][hit], f = doublehitFacts(p.b, c.rows3.get(p.name));
    // Blue's checkers in the same places after both plays (one checker that passes through and hits twice): only White's second checker differs, and no argument above is about that
    const same = dhSame(c), text = same ? "- After both plays Blue's checkers stand in the same places: what separates them is only White's second checker, on the bar in place of where it stood. Say what it was worth to White there (a dead checker, or one on its way) and what sending it round again does to White's timing." : hit ? DOUBLEHIT_LOSES : DOUBLEHIT_RULES;
    return { block: `${doublehitText(p.name, f)}${same ? '\n' : '\n\n'}${text}`, points: same || hit ? [] : await doublehitPoints(c, f), words: 'the double hit',
      rec: { doublehit: { hit: p.name, best: !hit, open: f.open, all_in: f.all_in, out: f.out, sets: f.sets.map((s) => `${s.n}/${s.ok}`).join(' '), secs: c.secs() } } };
  } };

// ---- The tests the page makes where the tempo hit's, the blitz's or the double hit's rule fires (pageTests, rules-list.js): the same small change
// after both compared plays. Each changes ONE thing: a checker that moves is a spare after both plays (its point keeps two or more) and lands on a
// point held after both, or is the one the test is about, so no other blot appears or goes; one that can't be made so is left out. Each:
// { label, change, holds, kind }, holds what stands as long as the change isn't made, for the line on conditions; kind (Blue's last checker, where
// the hit is the better play): where it still stands, for the line on the race; 'board': White's home point (q).
const htUp = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
const htLow = (A, B, p) => Math.min(A[p], B[p]), htHeld = (A, B, p) => htLow(A, B, p) >= 2;
const htMove = (moves) => (b) => { for (const [f, t] of moves) { b[f]--; b[t]++; } return b; };
// The spares of these points after both plays, one entry a checker: from the tallest stack first, then the nearest to q.
const htSpares = (A, B, from, q) => from.filter((p) => htLow(A, B, p) > 2).sort((x, y) => htLow(A, B, y) - htLow(A, B, x) || Math.abs(x - q) - Math.abs(y - q)).flatMap((p) => Array(htLow(A, B, p) - 2).fill(p));
// One more home point of the side whose view A and B are: its highest open one with no other checker on it after either play, with its own spares
// from above it (up to its 18 point).
function htHomePoint(A, B) {
  const q = [6, 5, 4, 3, 2, 1].find((k) => htLow(A, B, k) >= 0 && A[k] < 2 && B[k] < 2); if (!q) return null;
  const need = 2 - htLow(A, B, q), from = htSpares(A, B, htUp(q + 1, 18), q).slice(0, need); if (from.length < need) return null;
  const at = [...new Set(from)];
  return { q, change: htMove(from.map((p) => [p, q])), with: `with ${need > 1 ? 'two spares' : 'a spare'} from its ${at.join(' and ')} point${at.length > 1 ? 's' : ''}` };
}
function hitTests(A, B, dh) {
  const T = [], add = (label, holds, change, kind = '') => T.push({ label, holds, change, kind });
  if (dh) { const H = [A, B][dh.hit], q = htUp(1, 24).find((k) => H[k] <= 0);
    add(`White's second checker not on the bar, but on Blue's ${q} point`, 'the second White checker is on the bar', (b, i) => { if (i === dh.hit) { b[0]--; b[q]--; } return b; }); }
  const me = htHomePoint(A, B), op = htHomePoint(flip(A), flip(B));
  if (me) add(`Blue's ${me.q} point made, ${me.with}`, `Blue's ${me.q} point is not made`, me.change);
  const back = htUp(19, 24), same = !A[25] && !B[25] && back.every((q) => Math.max(0, A[q]) === Math.max(0, B[q])), at = back.filter((q) => A[q] > 0);
  if (same && at.length > 1 && at.every((q) => A[q] === 1)) {                      // the two nearest to each other, on the more advanced one's point
    const i = at.slice(1).reduce((k, q, j) => (q - at[j] < at[k + 1] - at[k] ? j : k), 0);
    add(`Blue's back checkers anchored, on its ${at[i]} point`, "Blue's back checkers have no anchor", htMove([[at[i + 1], at[i]]]));
  }
  if (op) { add(`White's ${op.q} point made, ${op.with}`, `White's ${op.q} point is not made`, (b) => flip(op.change(flip(b))), 'board'); T[T.length - 1].q = op.q; }
  const to = [8, 6].find((p) => htHeld(A, B, p)), far = to && htSpares(A, B, htUp(12, 18), to)[0], near = htHeld(A, B, 13) && htSpares(A, B, htUp(1, 11), 13)[0];
  if (far) add(`Blue's ammunition one more, a spare from its ${far} to its ${to} point`, `the spare on Blue's ${far} point is still there`, htMove([[far, to]]));
  if (near) add(`Blue's ammunition one fewer, a spare from its ${near} to its 13 point`, `the spare on Blue's ${near} point is there`, htMove([[near, 13]]));
  const loose = htUp(7, 18).reverse().find((p) => A[p] === 1 && B[p] === 1 && [A, B].some((x) => x[0] || htUp(1, p - 1).some((k) => x[k] < 0)));
  const home = loose && htUp(1, 18).filter((p) => htHeld(A, B, p)).sort((a, b) => Math.abs(a - loose) - Math.abs(b - loose) || a - b)[0];
  if (home) add(`Blue's blot on the ${loose} point made safe, on its ${home} point`, `Blue's blot on the ${loose} point is loose`, htMove([[loose, home]]));
  const out = same && at.length === 1 && A[at[0]] === 1 && [13, 18, 17, 16, 15, 14, 12, 11, 10, 9, 8, 7].find((p) => htHeld(A, B, p));
  if (out) add(`Blue's last checker out of White's home board, to its ${out} point (this also changes the race)`, "Blue's last checker is still in White's home board", htMove([[at[0], out]]), A[0] > B[0] ? htBehind(A, at[0]) : '');
  return T;
}
// The White points in front of Blue's last checker on q, down to Blue's 13 point: ", behind three White points".
function htBehind(x, q) {
  let n = 0; for (let p = 13; p < q; p++) if (x[p] <= -2) n++;
  return n ? `, behind ${['one White point', 'two White points', 'three White points', 'four White points', 'five White points', 'six White points'][n - 1] || `${n} White points`}` : ' in White\'s home board';
}
// Their block: a line a test, then, where two or more take half the gap or more, the line on conditions.
function hitTestsText(best, other, tests, rows) {
  const out = tests.find((t) => t.kind && t.kind !== 'board' && rows.some((r) => r.label === t.label && r.share != null && r.share >= GAP_CAUSE)), gone = out && rows.find((r) => r.label === out.label).share >= 1.1;
  const big = tests.filter((t) => rows.some((r) => r.label === t.label && r.share != null && r.share >= GAP_CAUSE)).map((t) => t.holds);
  return [`# The tests the page made (the same small change after both plays, valued as \`variants\` values it: what becomes of the gap between ${best} and ${other})`,
    ...rows.map((r) => `- ${r.label}: ${shareWords(r.share)}.`),
    ...(big.length > 1 ? [`- Conditions: ${best} is right, by this much, only while ${big.slice(0, -1).join(', ')} and ${big[big.length - 1]}. Name them all in one bullet as conditions, none as "the main cause", none as carrying the gap.`] : []),
    ...(out ? [`- The race: a lead of Blue's is no argument yet for ${other}, because Blue's last checker is still back${out.kind}. Where Blue leads, say so${gone ? `, and that ${other} is the better play once that checker is out` : ''}.`] : []),
    '- These tests are made: in `reasons` give basis "test" and the label as the source; do not run them again.'].join('\n');
}
// The conditions as points of the text (rules-list.js, points), from the tests hitTestsRun made: all of them in one sentence; White's board where its test
// left the gap; the race, where Blue's last checker is still back.
function hitConditions(c) {
  const h = c.hitTests; if (!h) return [];
  const at = (t) => h.rows.find((r) => r.label === t.label) || {}, big = h.tests.filter((t) => at(t).share >= GAP_CAUSE), turn = big.filter((t) => at(t).share >= 1.1).length, P = [];
  if (big.length > 1) P.push(`In one bullet, all together, tested by the page: ${c.best.name} is right only while ${DH_LIST(big.map((t) => t.holds))}. Take away any one of them alone and half the gap or more goes${turn ? `; for ${turn === big.length ? 'each' : turn} of them ${c.cmp.name} then becomes the better play` : ''}. They are conditions, none is the cause alone.`);
  const wb = h.tests.find((t) => t.kind === 'board' && at(t).share != null && at(t).share < GAP_PART); if (big.length && wb && tpHits(c.pre, c.best.b) && c.best.b[0] > c.cmp.b[0]) P.push(`White's thin board is not the reason: with White's ${wb.q} point made too, the gap stays (the page's test).`);
  const out = h.tests.find((t) => t.kind && t.kind !== 'board' && at(t).share >= GAP_CAUSE), lead = tpLead(c.best.b);
  if (out) P.push(`${lead > 0 ? `Blue leads the race by ${lead}, but that is no argument yet: ` : ''}Blue's last checker is still back${out.kind}.${at(out).share >= 1.1 ? ` With that checker out, ${c.cmp.name} is the better play, by test.` : ''}`);
  return P;
}
async function hitTestsRun(c) {
  const tests = hitTests(c.best.b, c.cmp.b, doublehitFits(c.pre, c.best.b, c.cmp.b, c.opening)); if (!tests.length) return '';
  const lev = await testLevel(c);
  if (lev.gap < GAP_MIN) return `# The tests the page made\n- None: at ${lev.ply}-ply ${c.best.name} is not far enough ahead of ${c.cmp.name} for a test to show a cause.`;
  const { rows } = await pageTests(c, tests); c.hitTests = { tests, rows };
  return rows.length ? hitTestsText(c.best.name, c.cmp.name, tests, rows) : '';
}
// ---- (step 7.3c) The match table, whether gammons count, and the gammon trade (rules/cards/gammontrade.md, toogood.md).
// MET is the engine's own match equity table (bgsage's get_met), written by tools/mk_met.py: Blue's match winning chances
// needing a1 points against White needing a2 (pre: with a side 1-away, the Crawford game; post1/post2: after it).
const MET = {"pre":[[0.5,0.6773599982261658,0.750760018825531,0.8143600225448608,0.8417900204658508,0.8873100280761719,0.9072399735450745,0.9325000047683716,0.9440199732780457,0.9592750072479248,0.9664419889450073,0.9755340218544006,0.9798449873924255,0.985273003578186,0.9878929853439331,0.9911400079727173,0.9927300214767456,0.9946699738502502,0.9956300258636475,0.9967899918556213,0.9973700046539307,0.9980700016021729,0.998420000076294,0.9988399744033813,0.9990500211715698],[0.32264000177383423,0.5,0.5994700193405151,0.6686999797821045,0.7435899972915649,0.7993999719619751,0.8422499895095825,0.8753899931907654,0.9019700288772583,0.9230340123176575,0.9393110275268555,0.9524700045585632,0.9624950289726257,0.9707009792327881,0.9768869876861572,0.9819599986076355,0.98580002784729,0.9889299869537354,0.9912899732589722,0.9932199716567993,0.9946600198745728,0.9958500266075134,0.996749997138977,0.9974600076675415,0.9980199933052063],[0.2492399960756302,0.40053001046180725,0.5,0.5715000033378601,0.6479499936103821,0.7112299799919128,0.7620900273323059,0.8046799898147583,0.8401700258255005,0.8706380128860474,0.8944169878959656,0.9148309826850891,0.9307019710540771,0.9444260001182556,0.9549310207366943,0.9639899730682373,0.9709299802780151,0.9768700003623962,0.9813899993896484,0.9852200150489807,0.9881399869918823,0.9906200170516968,0.9924799799919128,0.9940699934959412,0.9952700138092041],[0.18564000725746155,0.3312999904155731,0.4284999966621399,0.5,0.5773199796676636,0.6428499817848206,0.6992400288581848,0.7457699775695801,0.7879899740219116,0.824059009552002,0.8539549708366394,0.8791409730911255,0.9002329707145691,0.9180399775505066,0.93265700340271,0.9449499845504761,0.954990029335022,0.9634100198745728,0.9702100157737732,0.9758899807929993,0.9804400205612183,0.984220027923584,0.9872599840164185,0.9897500276565552,0.9917399883270264],[0.15820999443531036,0.25641000270843506,0.3520500063896179,0.42267999053001404,0.5,0.566349983215332,0.6263800263404846,0.6778600215911865,0.7253999710083008,0.7670549750328064,0.802731990814209,0.83365398645401,0.8599339723587036,0.8828660249710083,0.9020130038261414,0.918470025062561,0.9322299957275391,0.9439700245857239,0.9536700248718262,0.9618899822235107,0.9686400294303894,0.9743199944496155,0.9789599776268005,0.9828299880027771,0.9860000014305115],[0.11269000172615051,0.20059999823570251,0.28876999020576477,0.35714998841285706,0.4336499869823456,0.5,0.5626099705696106,0.6163600087165833,0.6678699851036072,0.7130569815635681,0.7534270286560059,0.7886340022087097,0.8195689916610718,0.8466479778289795,0.8699989914894104,0.890209972858429,0.9075599908828735,0.9224600195884705,0.9350799918174744,0.9458299875259399,0.9548799991607666,0.9625399708747864,0.968940019607544,0.9743199944496155,0.9787899851799011],[0.09275999665260315,0.1577499955892563,0.23791000247001648,0.3007600009441376,0.37362000346183777,0.437389999628067,0.5,0.5547999739646912,0.6085399985313416,0.6562830209732056,0.7002090215682983,0.7390540242195129,0.7741209864616394,0.8052030205726624,0.8325660228729248,0.8565899729728699,0.8776100277900696,0.8959100246429443,0.9117100238800049,0.92535001039505,0.9370200037956238,0.9470300078392029,0.9555299878120422,0.9627599716186523,0.9688699841499329],[0.06750000268220901,0.12460999935865402,0.1953199952840805,0.25422999262809753,0.32214000821113586,0.38363999128341675,0.44519999623298645,0.5,0.554419994354248,0.6037179827690125,0.6498990058898926,0.6913560032844543,0.7294470071792603,0.7635930180549622,0.7943969964981079,0.8215799927711487,0.8457800149917603,0.867139995098114,0.885890007019043,0.9023000001907349,0.9165800213813782,0.9289799928665161,0.9396799802780151,0.9489099979400635,0.956820011138916],[0.055980000644922256,0.09803000092506409,0.1598300039768219,0.212009996175766,0.27459999918937683,0.3321300148963928,0.39146000146865845,0.44558000564575195,0.5,0.5501959919929504,0.5979260206222534,0.6414809823036194,0.6821190118789673,0.7189270257949829,0.752813994884491,0.7830100059509277,0.8103700280189514,0.8348299860954285,0.8566200137138367,0.8759099841117859,0.8929399847984314,0.9079099893569946,0.9209799766540527,0.9323999881744385,0.942300021648407],[0.04072500020265579,0.07696600258350372,0.12936200201511383,0.17594100534915924,0.23294499516487122,0.2869429886341095,0.3437170088291168,0.39628198742866516,0.44980400800704956,0.5,0.5485470294952393,0.5934590101242065,0.6358799934387207,0.6748300194740295,0.7111129760742188,0.7437099814414978,0.7737500071525574,0.8009300231933594,0.8254299759864807,0.8474100232124329,0.8670300245285034,0.8844799995422363,0.8999099731445312,0.9135299921035767,0.9254999756813049],[0.03355799987912178,0.06068899855017662,0.10558299720287323,0.1460449993610382,0.19726799428462982,0.24657300114631653,0.29979100823402405,0.3501009941101074,0.40207400918006897,0.45145300030708313,0.5,0.5455520153045654,0.5892419815063477,0.6297360062599182,0.6679270267486572,0.703029990196228,0.7353000044822693,0.7649400234222412,0.7919800281524658,0.8164799809455872,0.8386200070381165,0.858489990234375,0.8762900233268738,0.8921399712562561,0.906220018863678],[0.024466000497341156,0.047529999166727066,0.0851690024137497,0.12085899710655212,0.1663459986448288,0.21136599779129028,0.26094600558280945,0.30864399671554565,0.3585189878940582,0.40654098987579346,0.45444801449775696,0.5,0.5440679788589478,0.5857009887695312,0.6252589821815491,0.6617799997329712,0.6960999965667725,0.7277799844741821,0.7570300102233887,0.783810019493103,0.8082600235939026,0.8304399847984314,0.8505100011825562,0.8685600161552429,0.8847600221633911],[0.02015499956905842,0.037505000829696655,0.06929799914360046,0.09976699948310852,0.140065997838974,0.18043099343776703,0.2258789986371994,0.27055299282073975,0.3178809881210327,0.3641200065612793,0.41075798869132996,0.45593199133872986,0.5,0.5419430136680603,0.5825449824333191,0.6203600168228149,0.6561899781227112,0.6896600127220154,0.7208099961280823,0.7496299743652344,0.7761899828910828,0.8005399703979492,0.8227599859237671,0.8429499864578247,0.8612300157546997],[0.014727000147104263,0.029299000278115273,0.055573999881744385,0.08196000009775162,0.11713399738073349,0.15335200726985931,0.19479699432849884,0.23640699684619904,0.2810730040073395,0.32517001032829285,0.3702639937400818,0.41429901123046875,0.4580569863319397,0.5,0.5407500267028809,0.5794199705123901,0.6163399815559387,0.651170015335083,0.6839100122451782,0.7144799828529358,0.742900013923645,0.7691699862480164,0.7933899760246277,0.8155900239944458,0.835860013961792],[0.0121069997549057,0.02311299927532673,0.045069001615047455,0.06734299659729004,0.09798700362443924,0.1300009936094284,0.16743400692939758,0.2056030035018921,0.24718600511550903,0.28888699412345886,0.33207300305366516,0.37474098801612854,0.4174549877643585,0.45925000309944153,0.5,0.5391600131988525,0.5767899751663208,0.6126099824905396,0.646589994430542,0.6785899996757507,0.708620011806488,0.7366399765014648,0.7626500129699707,0.7866899967193604,0.8088300228118896],[0.008860000409185886,0.018039999529719353,0.036010000854730606,0.05505000054836273,0.08152999728918076,0.10978999733924866,0.14340999722480774,0.17842000722885132,0.21698999404907227,0.2562899887561798,0.296970009803772,0.3382200002670288,0.37964001297950745,0.4205799996852875,0.46083998680114746,0.5,0.5379599928855896,0.5744100213050842,0.6092900037765503,0.6424099802970886,0.6737599968910217,0.7032300233840942,0.7308400273323059,0.7565699815750122,0.780460000038147],[0.007269999943673611,0.0142000000923872,0.029069999232888222,0.045010000467300415,0.06776999682188034,0.09244000166654587,0.12239000201225281,0.15421999990940094,0.18963000178337097,0.22624999284744263,0.2646999955177307,0.30390000343322754,0.34380999207496643,0.3836599886417389,0.4232099950313568,0.4620400071144104,0.5,0.5367599725723267,0.5722200274467468,0.6061800122261047,0.6385599970817566,0.6692500114440918,0.6982200145721436,0.7254199981689453,0.7508699893951416],[0.005330000072717667,0.011070000007748604,0.02312999963760376,0.03658999875187874,0.05603000149130821,0.07754000276327133,0.10408999770879745,0.132860004901886,0.16516999900341034,0.199070006608963,0.23506000638008118,0.2722199857234955,0.3103399872779846,0.3488300144672394,0.38738998770713806,0.42559000849723816,0.46323999762535095,0.5,0.5357400178909302,0.5702300071716309,0.6033599972724915,0.6350100040435791,0.6650999784469604,0.693560004234314,0.7203800082206726],[0.004370000213384628,0.008709999732673168,0.018610000610351562,0.029789999127388,0.04633000120520592,0.06492000073194504,0.08828999847173691,0.11411000043153763,0.14338000118732452,0.1745699942111969,0.20802000164985657,0.24297000467777252,0.2791900038719177,0.3160899877548218,0.353410005569458,0.3907099962234497,0.42778000235557556,0.4642600119113922,0.5,0.5347499847412109,0.5683799982070923,0.6007300019264221,0.6317099928855896,0.6612200140953064,0.6892099976539612],[0.0032099999953061342,0.006779999937862158,0.014779999852180481,0.02411000058054924,0.038109999150037766,0.05417000129818916,0.07464999705553055,0.09769999980926514,0.12409000098705292,0.15259000658988953,0.18352000415325165,0.21618999540805817,0.25036999583244324,0.2855199873447418,0.32141000032424927,0.357589989900589,0.39381998777389526,0.42976999282836914,0.4652499854564667,0.5,0.5338699817657471,0.5666700005531311,0.5982999801635742,0.6286399960517883,0.6575999855995178],[0.002630000002682209,0.0053400001488626,0.011859999969601631,0.01955999992787838,0.03136000037193298,0.0451200008392334,0.06298000365495682,0.08342000097036362,0.10706000030040741,0.13297000527381897,0.16137999296188354,0.1917400062084198,0.22381000220775604,0.257099986076355,0.29137998819351196,0.32624000310897827,0.3614400029182434,0.39664000272750854,0.4316200017929077,0.46612998843193054,0.5,0.5330299735069275,0.5650799870491028,0.5960299968719482,0.625760018825531],[0.001930000027641654,0.004149999935179949,0.009379999712109566,0.015780000016093254,0.025679999962449074,0.037459999322891235,0.052969999611377716,0.07101999968290329,0.09209000319242477,0.11552000045776367,0.1415099948644638,0.1695600003004074,0.1994599997997284,0.23082999885082245,0.26335999369621277,0.29677000641822815,0.3307499885559082,0.3649899959564209,0.3992699980735779,0.4333299994468689,0.4669699966907501,0.5,0.532260000705719,0.5636000037193298,0.5939099788665771],[0.0015800000401213765,0.0032500000670552254,0.007519999984651804,0.012740000151097775,0.021040000021457672,0.031060000881552696,0.04447000101208687,0.06032000109553337,0.07902000099420547,0.10008999705314636,0.12370999902486801,0.14948999881744385,0.17723999917507172,0.20660999417304993,0.2373500019311905,0.2691600024700165,0.30177998542785645,0.33489999175071716,0.3682900071144104,0.4016999900341034,0.4349200129508972,0.467739999294281,0.5,0.5315300226211548,0.5622100234031677],[0.0011599999852478504,0.0025400000158697367,0.005929999984800816,0.010250000283122063,0.017170000821352005,0.025679999962449074,0.03723999857902527,0.051089998334646225,0.06759999692440033,0.08647000044584274,0.10785999894142151,0.13143999874591827,0.1570499986410141,0.1844100058078766,0.21331000328063965,0.2434300035238266,0.2745800018310547,0.30643999576568604,0.3387799859046936,0.37136000394821167,0.40397000312805176,0.43639999628067017,0.4684700071811676,0.5,0.5308600068092346],[0.0009500000160187483,0.001979999942705035,0.004730000160634518,0.008259999565780163,0.014000000432133675,0.021209999918937683,0.031129999086260796,0.04318000003695488,0.05770000070333481,0.07450000196695328,0.09378000348806381,0.11524000018835068,0.1387699991464615,0.1641400009393692,0.19117000699043274,0.21953999996185303,0.2491299957036972,0.2796199917793274,0.3107900023460388,0.3424000144004822,0.3742400109767914,0.40608999133110046,0.43779000639915466,0.4691399931907654,0.5]],"post1":[0.5,0.511970043182373,0.6773599982261658,0.6899800300598145,0.8098800182342529,0.8192800283432007,0.88441002368927,0.8909400105476379,0.9304699897766113,0.9348390102386475,0.9579309821128845,0.9609400033950806,0.9746289849281311,0.9765719771385193,0.9846959710121155,0.9859499931335449,0.9907600283622742,0.9915800094604492,0.9944400191307068,0.994949996471405,0.9966400265693665,0.996969997882843,0.9979699850082397,0.9981799721717834,0.998769998550415],"post2":[0.5,0.48802998661994934,0.32264000177383423,0.31001999974250793,0.19011999666690826,0.1807200014591217,0.11558999866247177,0.10905999690294266,0.06953000277280807,0.06516099721193314,0.042068999260663986,0.03906000033020973,0.025371000170707703,0.023428000509738922,0.015304000116884708,0.014050000347197056,0.009239999577403069,0.008419999852776527,0.0055599999614059925,0.005049999803304672,0.0033599999733269215,0.0030300000216811895,0.00203000009059906,0.001820000004954636,0.001230000052601099]};
function metMwc(a1, a2, post) {
  if (a1 <= 0) return 1; if (a2 <= 0) return 0;
  if (a1 > 25 || a2 > 25 || !MET.pre) return null;
  if (post && a1 === 1) return MET.post1[a2 - 1]; if (post && a2 === 1) return MET.post2[a1 - 1];
  return MET.pre[a1 - 1][a2 - 1];
}
// Blue's match winning chances after this game ends with k points to Blue (k > 0) or to White (k < 0). The next game is
// after the Crawford game when a side is 1-away now (this game is the Crawford game or after it).
const metAfter = (g, k) => { const post = g.a1 === 1 || g.a2 === 1; return k >= 0 ? metMwc(g.a1 - k, g.a2, post) : metMwc(g.a1, g.a2 + k, post); };
const awayTxt = (a1, a2) => (a1 <= 0 ? 'Blue wins the match' : a2 <= 0 ? 'White wins the match' : `Blue ${a1}-away, White ${a2}-away`);
const ratioTxt = (x) => (x == null ? null : x >= 9.95 ? x.toFixed(0) : x.toFixed(2).replace(/0$/, '').replace(/\.$/, ''));
// The shared helper (the gammon trade, rule 7): does an undoubled gammon count here, why, and the extra gammons a play
// needs for each extra loss (2 in a money game: Robertie's two for one; at a match score from the table, at the cube's value).
function gammonsCount(g) {
  const cv = g.cv || 1, money = !g.a1 && !g.a2;
  if (money) {
    if (cv >= 2) return { count: true, why: `the cube has been turned (${g.co === 1 ? 'Blue' : g.co === 2 ? 'White' : 'no one'} owns it at ${cv}), so a gammon wins or loses twice the stake`, needed: 2, money: true };
    if (!g.jac) return { count: true, why: 'a money game without the Jacoby rule, so a gammon counts with the cube in the centre', needed: 2, money: true };
    return { count: false, why: 'a money game with the Jacoby rule and the cube in the centre: an undoubled gammon counts only as a single game', needed: null, money: true };
  }
  const win = metAfter(g, cv), gam = metAfter(g, 2 * cv), loss = metAfter(g, -cv), gl = metAfter(g, -2 * cv);
  if ([win, gam, loss, gl].some((v) => v == null)) return { count: false, why: 'a match score beyond the table (25-away)', needed: null, money: false };
  const blue = gam > win + 1e-9, white = gl < loss - 1e-9, who = blue && white ? 'both sides' : blue ? 'Blue' : white ? 'White' : '';
  const sc = `${awayTxt(g.a1, g.a2)}, the cube at ${cv}`;
  return { count: blue || white, why: who ? `at this score (${sc}) a gammon is worth more than a single win to ${who}` : `at this score (${sc}) a gammon is worth no more than a single win to either side`,
    needed: blue ? (win - loss) / (gam - win) : null, money: false, blue, white };
}
// The gammon trade's flag (the user's pick, 2026-12-15): gammons count, one compared play has more net gammons (Blue's
// gammon wins less its gammon losses) and more losses, by at least 1 point in 100 of net gammons and at least the loss
// difference; no gap floor. From the chances the plays are ranked by (the rollout's where it ran, else the ranking's).
const GT_FLOOR = 0.01;
function gammonTrade(best, cmp, g, opening) {
  if (opening || !best || !cmp || !best.probs || !cmp.probs) return null;
  const gc = gammonsCount(g); if (!gc.count) return null;
  const pl = [best, cmp], net = pl.map((p) => p.probs[1] - p.probs[3]), loss = pl.map((p) => 1 - p.probs[0]);
  const gi = net[0] >= net[1] ? 0 : 1, li = 1 - gi, dG = net[gi] - net[li], dL = loss[gi] - loss[li];
  if (!(dL > 0) || dG < GT_FLOOR || dG < dL) return null;
  const r = dG / dL, need = gc.needed, word = need == null ? 'below' : r >= 1.25 * need ? 'well above' : r <= 0.8 * need ? 'below' : 'about';
  const needTxt = gc.money ? 'the two for one it needs (two extra gammons for each extra loss)'
    : need == null ? 'what it needs: at this score Blue\'s gammons count for no more than single wins' : `the ${ratioTxt(need)} undoubled gammons for each extra loss it needs at this score (a single win against a loss, set against a gammon against a single win, in match equity at the cube's value)`;
  return { gammons: pl[gi].name, losses: pl[gi].name, other: pl[li].name, gi, verdict: word, needed: need == null ? null : +need.toFixed(2), why: gc.why,
    line: `${pl[gi].name} wins more gammons than ${pl[li].name} and loses ${dL < 0.01 ? 'slightly ' : ''}more games; the trade is ${word} ${needTxt}.`,
    check: { net_gammons: net.map((v) => +v.toFixed(4)), losses: loss.map((v) => +v.toFixed(4)) } };
}
// closed_board (the gammon trade, bearing in against a closed-out checker): only when Blue holds all six home points and
// White has a checker on the bar after the play. Blue's next roll with White standing still (it can't enter), rolls of 36:
// the rolls that take a checker off with all six points kept, keep the board and take nothing off, give up a point (and,
// of those, leave a blot: the play with the fewest White shots, and White's hitting rolls after it, as sequences of 1,296).
async function closedBoard(after, g) {
  const home = [1, 2, 3, 4, 5, 6];
  if (!(after[0] > 0) || !home.every((q) => after[q] >= 2)) return null;
  const onBoard = (b) => (b[25] || 0) + b.slice(1, 25).reduce((a, v) => a + (v > 0 ? v : 0), 0);
  const kept = (b) => home.every((q) => b[q] >= 2), blot = (b) => b.slice(1, 25).some((v) => v === 1);
  const outside = []; for (let q = 7; q <= 24; q++) if (after[q] > 0) outside.push([q, after[q]]);
  const spares = home.filter((q) => after[q] > 2).map((q) => [q, after[q] - 2]);
  let six = after[25] || 0; for (let q = 6; q <= 24; q++) if (after[q] > 0) six += after[q];
  const c = { off: [], keep: [], give: [], blot: [] }, risk = []; let seq = 0;
  for (const [d1, d2] of ROLLS21) {
    const ms = await job({ cmd: 'moves', board: after, d1, d2, g }), rs = rollTxt(d1, d2), w = d1 === d2 ? 1 : 2, n0 = onBoard(after);
    if (!ms.length) { c.keep.push(rs); continue; }                                     // no legal play: the board stays
    if (ms.some((m) => kept(m.b) && onBoard(m.b) < n0)) { c.off.push(rs); continue; }
    if (ms.some((m) => kept(m.b))) { c.keep.push(rs); continue; }
    c.give.push(rs);
    if (ms.some((m) => !blot(m.b))) continue;
    c.blot.push(rs);
    const fs = await job({ cmd: 'facts', afters: ms.map((m) => m.b), before: after, g }), hits = Math.min(...fs.map((f) => f.shots));
    risk.push([rs, hits]); seq += w * hits;
  }
  const n = (L) => L.reduce((a, r) => a + (r[0] === r[2] ? 1 : 2), 0);
  return { outside: outside.reduce((a, [, k]) => a + k, 0) + (after[25] || 0), outside_points: outside, spares, six_and_beyond: six, parity: six % 2 ? 'odd' : 'even',
    next_roll: { off: n(c.off), keep: n(c.keep), give_up: n(c.give), blot: n(c.blot), rolls: c }, risk: { rolls: risk, sequences_of_1296: seq } };
}
const ROLLS21 = []; for (let a = 6; a >= 1; a--) for (let b2 = a; b2 >= 1; b2--) ROLLS21.push([a, b2]);
const rollTxt = (a, b2) => `${Math.max(a, b2)}-${Math.min(a, b2)}`;
function gtText(gt, cbs) {
  const L = [`# The gammon trade (the gammon trade rule; from the chances the plays are ranked by; in words only)`,
    `- Gammons count here: ${gt.why}.`,
    `- The trade: ${gt.line}`];
  for (const [name, cb] of cbs) {
    if (!cb) continue;
    const r = cb.next_roll, lst = (a) => (a.length ? ` (${a.join(', ')})` : '');
    L.push(`- Closed board after ${name} (White on the bar), from the board: Blue's checkers outside ${cb.outside}${cb.outside_points.length ? ` (${cb.outside_points.map(([q, k]) => `${k} on its ${q} point`).join(', ')})` : ''}; spares ${cb.spares.length ? cb.spares.map(([q, k]) => `${k} on its ${q} point`).join(', ') : 'none'}; on its 6 point and beyond ${cb.six_and_beyond} (${cb.parity}). Blue's next roll, White standing still, of 36: a checker off with all six points kept ${r.off}${lst(r.rolls.off)}; the board kept, nothing off ${r.keep}; a point given up ${r.give_up}${lst(r.rolls.give)}, ${r.blot} with a blot${lst(r.rolls.blot)}${cb.risk.rolls.length ? `, after which White hits with ${cb.risk.rolls.map(([rs, h]) => `${h} after ${rs}`).join(', ')}: ${cb.risk.sequences_of_1296} of 1,296 sequences` : ''}.`);
  }
  return L.join('\n');
}
const GAMMON_RULES = "# The gammon trade: the rule (it applies here: gammons count, and one compared play wins more gammons and loses more games; the verdict and the counts are above)\n- **Name the trade** (the user's 6-1 of 2026-12-14) in the summary where it decides the play, in the verdict's words above (\"13/6 wins more gammons and loses slightly more games, well above the two for one it needs\"); never a percentage. The two for one may be said: with the cube turned an extra gammon gains one stake and an extra loss costs two ([Robertie, \"Bearing Off to Win a Gammon\"](https://thegammonpress.com/backgammon-lesson-17-bearing-off-to-win-a-gammon/)); at a match score, say what the score makes of the ratio above.\n- **One bullet for each side of the trade, each a count:** the risk (the rolls that give up a point or leave a blot next turn, then the rolls that hit, as sequences of 1,296) and the gain (against a closed-out checker, Blue's checkers outside and the rolls that take a checker off with all six points kept; elsewhere, the gammon race's counts in the gammons' section).\n- **Test the cause before naming it:** the board difference you give (the checkers outside, a spare on the 6 point) is tested with `variants` and `versus` (one change after both plays that takes it away, declared with `reasons`; it need not be legal). One not tested is named as not tested; never write that the data shows no cause.\n- **Judgement:** the engine measures what a head start is worth in gammons; the counts are the player's guide.\n- **At the table** (against a closed-out checker, the cube turned): count your checkers outside before safety; one blotting roll in 36 is a small price for getting down to one.\n- **Published rules, with source and link, where they fit:** keep the closed board while you can (Robertie, the same article); an even number of checkers on the 6 point and beyond against 6-6 ([Floyd, the Stanford backgammon file](https://saildart.org/BACK[1,RWF]3)); don't bury spares deep ([Zare, \"Burying vs. Bearing In\"](https://bkgm.com/articles/Zare/BuryingVsBearingIn.html)).";
const GT_FACT = "The gammon trade's block is in the data: each side of the trade must be a count from the data or a difference tested with `variants`; no percentage; never \"no cause\" or \"the data shows no cause\".";
// The rule's entry (rules-list.js): a flag from the chances the plays are ranked by, then closed_board where it applies
const GAMMONTRADE_RULE = { name: 'gammontrade', kind: 'checker', cards: { 'gammontrade.md': { GAMMON_RULES, GT_FACT } }, keeps: { gammon: 'gammon' }, failed: 'the gammon trade failed',
  fact: { of: GAMMON_RULES, say: GT_FACT },
  fits: (c) => gammonTrade(c.best, c.cmp, c.g, c.opening),
  run: async (c, gt) => {
    c.mark('engine: the gammon trade');
    const cbs = [];
    try { for (const p of [c.best, c.cmp]) cbs.push([p.name, await closedBoard(p.b, c.g)]); } catch (e) { cbs.length = 0; }       // (the trade stands without the counts)
    return { block: `${gtText(gt, cbs)}\n\n${GAMMON_RULES}`, words: 'the gammon trade',
      rec: { gammon: { gammons: gt.gammons, other: gt.other, verdict: gt.verdict, needed: gt.needed, check: gt.check,
        closed: Object.fromEntries(cbs.filter(([, b]) => b).map(([n, b]) => [n, [b.next_roll.off, b.next_roll.keep, b.next_roll.give_up, b.next_roll.blot, b.risk.sequences_of_1296]])), secs: c.secs() } } };
  } };
// ---- (the rules build, 19 December 2026) The gammons in a checker play (rules/cards/gammons.md): the gammon test (the gap
// with gammons counted as single games, from the chances the plays are ranked by; no engine call), then the gammon race in
// crossovers after each compared play, the lost turns, the same counts after the Why groups' first example replies that
// hit, and the lost-turn test where exactly one compared play hits. The toolkit's twin is bgx.py gammonrace (figure for
// figure: tests/analyzer/rulesbuild).
const GAMMONS_HALF = 0.5;
const cubelessEq = (p) => 2 * p[0] - 1 + p[1] - p[3] + p[2] - p[4];
function gammonTest(best, cmp) {
  const full = cubelessEq(best.probs) - cubelessEq(cmp.probs), single = 2 * (best.probs[0] - cmp.probs[0]);
  const part = full > 1e-9 ? (full - single) / full : null;
  return { gap: +full.toFixed(4), single: +single.toFixed(4), part: part == null ? null : +part.toFixed(3), half: part != null && part >= GAMMONS_HALF };
}
function gammonTestWords(t, best, other) {
  const p = t.part;
  if (p == null || p < 0) return `with gammons counted as single games the gammons do not favour ${best}: its edge is in the games it wins`;
  if (p > 1.05) return `with gammons counted as single games ${best} is the worse play: the gammons are the whole gap`;
  if (p >= 0.95) return 'with gammons counted as single games the two plays are about equal: the gammons are the whole gap';
  if (p >= 0.75) return 'the gammons are most of the gap';
  if (p >= GAMMONS_HALF) return 'the gammons are more than half of the gap';
  return 'the gammons are less than half of the gap';
}
// (31 December 2026) The games won beside it, from the same chances (single: twice the difference of the games won), in words, no figure.
function gammonWins(t, best, other) {
  const d = t.single / 2, a = Math.abs(d);
  return a < 0.02 ? `${best} wins about as many games as ${other}` : `${best} wins ${a < 0.05 ? 'a few ' : 'clearly '}${d > 0 ? 'more' : 'fewer'} games than ${other}`;
}
// (the rules build, chat 3) Whose gammons differ between the two plays, from the same chances: Blue's wins (White is the side
// at risk), Blue's losses (Blue is), or both; "mostly" from two thirds of the two differences together. In words, no figure.
const GW_MOST = 2 / 3;
function gammonsWhose(best, cmp) {
  const w = best.probs[1] + best.probs[2] - cmp.probs[1] - cmp.probs[2], l = best.probs[3] + best.probs[4] - cmp.probs[3] - cmp.probs[4], t = Math.abs(w) + Math.abs(l);
  const wn = w >= 0 ? best.name : cmp.name, ln = l >= 0 ? best.name : cmp.name;
  if (t < 0.005) return { risk: null, words: 'the gammons hardly differ between the two plays' };
  if (Math.abs(w) >= GW_MOST * t) return { risk: 'White', words: `mostly Blue's wins: Blue wins more gammons after ${wn}` };
  if (Math.abs(l) >= GW_MOST * t) return { risk: 'Blue', words: `mostly Blue's losses (White's gammons): Blue loses more gammons after ${ln}` };
  return { risk: 'both', words: `both sides': Blue wins more gammons after ${wn}, and loses more after ${ln}` };
}
// The card fires: not turns 1 and 2, gammons count (gammonsCount), and the test gives half the gap or more, or the gammon
// trade's flag fires. (31 December 2026) In a money game with the Jacoby rule and the cube in the centre they count once a side has
// doubled (later): there the test alone decides, and the block says how near a double is (gammonsWhen).
function gammonsFire(best, cmp, g, opening) {
  if (opening || !best || !cmp || !best.probs || !cmp.probs) return null;
  const gc = gammonsCount(g), later = !gc.count && gc.money; if (!gc.count && !later) return null;
  const t = gammonTest(best, cmp), f = gammonTrade(best, cmp, g, opening);
  if (later && best.e - cmp.e < GAP_MIN) return null;      // too close for a reason
  return t.half || f ? { test: t, flag: f, why: gc.why, whose: gammonsWhose(best, cmp), later } : null;
}
// How near a double is, after each compared play: Blue's next turn (the cash count's own counts, cashPair) and White's cube action now (White on
// roll, as variants gives it). sides: whose double makes the gammons that differ count (their winner's; the other side's where only that one is
// near); empty where no double is near.
const GW_PASS = 27;      // Blue's double a pass on three quarters of White's rolls after either play: Blue's gammons will hardly ever count
async function gammonsWhen(c, gf) {
  const pl = [c.best, c.cmp], blue = await cashPair(c), { cubes } = await valuesKnown(pl.map((p) => p.b), c.g, c.known), white = cubes.map((v) => varCube(v, c.g, S.pos.game).white_cube);
  const near = { Blue: blue.some((n) => n.pass + n.take > 0), White: white.some((t) => cashClass(t) !== 'none') }, risk = gf.whose.risk;
  if (risk === 'White' && blue.every((n) => n.pass >= GW_PASS)) near.Blue = false;
  const own = risk === 'White' ? ['Blue'] : risk === 'Blue' ? ['White'] : ['Blue', 'White'], sides = own.some((s) => near[s]) ? own.filter((s) => near[s]) : ['Blue', 'White'].filter((s) => near[s]);
  return { blue: blue.map((n) => [n.pass, n.take]), white, sides, signs: pl.map((p) => gammonSigns(p.b, risk === 'Blue')) };
}
// The board's signs of a gammon to come: Blue's checkers on its 1 to 11 points, White's anchors in Blue's home board, White's checkers on the bar;
// for White's gammons the same, seen from White's side.
function gammonSigns(b, white) {
  const x = white ? flip(b) : b, n = (lo, hi, f) => { let k = 0; for (let q = lo; q <= hi; q++) k += f(x[q]); return k; };
  return [n(1, 11, (v) => Math.max(0, v)), n(1, 6, (v) => (v <= -2 ? 1 : 0)), x[0]];
}
// No double near: the gammons are not the reason, and nothing of their counts is given (31 December 2026: they only took room and pulled at the writer).
const gwFar = (gf, names, w) => `# The gammons in this checker play\n- With gammons counted as single games half the gap or more goes; ${gammonWins(gf.test, names[0], names[1])}. But gammons count only once a side has doubled (a money game with the Jacoby rule, the cube in the centre), and ${w && w.blue.every((n) => n[0] >= GW_PASS) ? `Blue's double next turn is a pass after ${w.blue[0][0]} and ${w.blue[1][0]} of White's 36 rolls, which ends the game first` : "no double is near: Blue has none next turn after any of White's 36 rolls, after either play, and White has none now"}. So the reason is on the board: what gets hit, what stays behind, whose attack goes on. Don't call the gammons the reason; only where the board leaves a real gap unexplained, say in a clause that gammons will count after a later double.`;
function gwText(w, names, risk) {
  const why = 'not now (a money game with the Jacoby rule, the cube in the centre)';
  const say = { Blue: () => `Blue's double next turn is a pass after ${w.blue[0][0]} of White's 36 rolls and a take after ${w.blue[0][1]} more with ${names[0]}, against ${w.blue[1][0]} and ${w.blue[1][1]} with ${names[1]}`,
    White: () => `White's cube action now is "${w.white[0]}" after ${names[0]} and "${w.white[1]}" after ${names[1]}` };
  const [me, op] = risk === 'Blue' ? ['White', 'Blue'] : ['Blue', 'White'], pair = (i) => `${w.signs[0][i]} | ${w.signs[1][i]}`;
  return [`- When the gammons count: once ${w.sides.length > 1 ? 'a side' : w.sides[0]} has doubled, ${why}. How near that is: ${w.sides.map((s) => say[s]()).join('; ')}. ${w.sides.length === 1 && w.sides[0] !== me ? ' (a double by either side makes them count.)' : ''} The bullet on the gammons says both, these counts once.`,
    `- The board's signs, to name beside it (after ${names[0]} | ${names[1]}): ${me}'s checkers on its 1 to 11 points ${pair(0)}; ${op}'s anchors in ${me}'s home board ${pair(1)}; ${op}'s checkers on the bar ${pair(2)}.`];
}
const grXo = (p) => (p === 25 ? 4 : p <= 6 ? 0 : p <= 12 ? 1 : p <= 18 ? 2 : 3);
function grSide(b) {
  const pts = [[25, b[25]]]; for (let q = 1; q <= 24; q++) if (b[q] > 0) pts.push([q, b[q]]);
  const left = pts.reduce((a, [, n]) => a + n, 0), sum = (lo, hi) => { let n = 0; for (let q = lo; q <= hi; q++) if (b[q] > 0) n += b[q]; return n; };
  return { left, off: 15 - left, home_xo: pts.reduce((a, [q, n]) => a + grXo(q) * n, 0), bar: b[25], other_home: sum(19, 24), other_outfield: sum(13, 18), own_outfield: sum(7, 12),
    home_pips: pts.reduce((a, [q, n]) => a + (q > 6 ? (q - 6) * n : 0), 0) };
}
// For each side that has borne off no checker (it can still be gammoned): its save count (crossovers to bring every checker
// home, plus 1 to bear one off), the other side's bear-off count (crossovers home plus one for each checker left), both in
// turns (two crossovers a turn, halved and rounded up; the trailer's pips home at 8 a turn where that is more), and the
// trailer's turns to spare (the leader's turns less the trailer's, one fewer when the leader rolls next). Blue's numbering.
function gammonRace(b, onRoll = 'White') {
  const sides = { Blue: grSide(b), White: grSide(flip(b)) }, out = [];
  for (const [who, other] of [['White', 'Blue'], ['Blue', 'White']]) {
    const t = sides[who], l = sides[other];
    if (t.off || !t.left || !l.left) continue;
    const save = t.home_xo + 1, bear = l.home_xo + l.left, stXo = Math.ceil(save / 2), stPips = Math.ceil(t.home_pips / 8);
    const trail = Math.max(stXo, stPips), lead = Math.ceil(bear / 2);
    out.push({ trailer: who, leader: other, save, save_turns: trail, by_pips: stPips > stXo, bar: t.bar, in_other_home: t.other_home, outside: t.other_outfield + t.own_outfield,
      home_pips: t.home_pips, bear_off: bear, bear_off_turns: lead, spare: lead - trail - (onRoll === other ? 1 : 0) });
  }
  return out;
}
// Lost turns for one race: the trailer's checkers on the bar, its dancing rolls, the leader's home points, and, with one
// home point missing and the trailer on the bar, the leader's rolls of 36 that make it next turn (the trailer standing still).
async function grLostTurns(b, race, g) {
  const lw = race.leader === 'White', x = lw ? flip(b) : b, gl = lw ? swapGp(g) : g;
  const home = [1, 2, 3, 4, 5, 6].filter((q) => x[q] >= 2);
  const out = { bar: race.bar, leader_home_points: home, dances: race.bar ? home.length * home.length : 0, closing_rolls: null };
  if (race.bar && home.length === 5) {
    const miss = [1, 2, 3, 4, 5, 6].find((q) => !home.includes(q)); let n = 0;
    for (const [d1, d2] of ROLLS21) { const ms = await job({ cmd: 'moves', board: x, d1, d2, g: gl }); if (ms.some((m) => m.b[miss] >= 2)) n += d1 === d2 ? 1 : 2; }
    out.closing_rolls = n; out.missing = miss;
  }
  return out;
}
const swapGp = (g) => ({ ...g, co: g.co === 1 ? 2 : g.co === 2 ? 1 : 0, a1: g.a2, a2: g.a1 });
const mirrorMove = (m) => m.replace(/\b(\d+)\b(?!\))/g, (x) => String(25 - +x));
// The board after White's reply in a reply row (its move, in Blue's numbering), from the worker's moves: Blue's numbering.
async function replyBoard(after, key, move, g) {
  const [d1, d2] = key.split('-').map(Number), opp = flip(after);
  const ms = await job({ cmd: 'moves', board: opp, d1, d2, g: swapGp(g) });
  if (move === '(no move)') return flip(ms.length ? ms[0].b : opp);
  const m = ms.find((y) => mirrorMove(y.name) === move);
  return m ? flip(m.b) : null;
}
// The lost-turn test: the quiet play with the hit checker(s) put on the bar, valued as variants values it (3-ply, White on
// roll); Blue's net gammons after the quiet play, that position and the hit, and how much of the hit's gammon difference
// the lost turn alone brings (most: two thirds or more; part: a third or more; little). Positions the tempo hit's rule valued
// (known) are not valued again.
async function lostTurnTest(pre, H, Q, g, known) {
  const qs = []; for (let q = 1; q <= 24; q++) if (pre[q] === -1 && H.b[q] >= 0 && Q.b[q] === -1) qs.push(q);
  if (!qs.length) return null;
  const Qbar = Q.b.slice(); for (const q of qs) { Qbar[q]++; Qbar[0]++; }
  const t0 = performance.now(), { cubes: cs, evaluated } = await valuesKnown([Q.b, Qbar, H.b], g, known || new Map());
  const net = cs.map((c) => c.probs[3] + c.probs[4] - c.probs[1] - c.probs[2]);
  const dh = net[2] - net[0], db = net[1] - net[0], frac = Math.abs(dh) >= 0.01 ? db / dh : null;
  return { hit: H.name, quiet: Q.name, points: qs, net_gammons: net.map((v) => +v.toFixed(4)), fraction: frac == null ? null : +frac.toFixed(3),
    word: frac == null ? null : frac >= 2 / 3 ? 'most' : frac >= 1 / 3 ? 'part' : 'little', reused: !evaluated, secs: Math.round(performance.now() - t0) / 1000 };
}
const grTurns = (n) => `${n} turn${Math.abs(n) === 1 ? '' : 's'}`;
function grLine(r, lost) {
  const where = [r.bar ? `${r.bar} on the bar` : '', r.in_other_home ? `${r.in_other_home} in ${r.leader}'s home board` : '', r.outside ? `${r.outside} in the outfields` : ''].filter(Boolean).join(', ');
  const sp = r.spare, lead = sp > 0 ? `${r.trailer} is ${grTurns(sp)} ahead in the gammon race` : sp < 0 ? `${r.trailer} is ${grTurns(-sp)} behind in the gammon race` : 'the gammon race is level';
  let s = `${r.trailer} can still be gammoned: its save count ${r.save} crossovers (${where || 'all home'}; ${grTurns(r.save_turns)}${r.by_pips ? `, by its ${r.home_pips} pips home` : ''}); ${r.leader}'s bear-off count ${r.bear_off} (${grTurns(r.bear_off_turns)}); ${lead}`;
  if (lost && lost.bar) s += `; ${r.trailer} has ${lost.bar} on the bar and dances on ${lost.dances} of 36 (${r.leader}'s home points ${lost.leader_home_points.join(', ')})${lost.closing_rolls != null ? `; ${r.leader} makes its ${lost.missing} point next turn on ${lost.closing_rolls} of 36 with ${r.trailer} standing still` : ''}`;
  return s;
}
// (the rules build, chat 3) The sides whose gammon is out of reach: GR_FAR turns or more ahead in the gammon race after every
// compared play. Not a side on the bar against five or six home points, unless the gammons that differ are the other side's.
// Their race is left out of the data; races: for each play, a list of [race, lost turns].
const GR_FAR = 8;
function grOut(races, risk) {
  return ['White', 'Blue'].filter((who) => { const rs = races.flatMap((x) => x.filter(([r]) => r.trailer === who)), other = who === 'White' ? 'Blue' : 'White';
    return rs.length > 0 && rs.every(([r]) => r.spare >= GR_FAR) && (risk === other || !rs.some(([r, lost]) => r.bar && lost && lost.leader_home_points.length >= 5)); });
}
function gmText(gf, names, races, reps, lt, when) {
  const risk = gf.whose.risk, out = grOut(races, risk);
  const L = ['# The gammons in this checker play (the gammons rule; from the chances the plays are ranked by and the board; in words and counts only)',
    ...(when ? gwText(when, names, gf.whose.risk) : [`- Gammons count here: ${gf.why}.`]),
    `- The gammon test: ${gammonTestWords(gf.test, names[0], names[1])}; ${gammonWins(gf.test, names[0], names[1])}${gf.flag ? '; the gammon trade above fires' : ''}.`,
    `- Whose gammons differ: ${gf.whose.words}.`];
  for (const who of out) L.push(`- As the race stands, ${who}'s gammon is out of reach after either play (${GR_FAR} turns or more ahead): its counts are left out.`);
  names.forEach((n, i) => { const rs = races[i].filter(([r]) => !out.includes(r.trailer));
    if (rs.length || !races[i].length) L.push(`- The gammon race after ${n} (White on roll): ${rs.length ? rs.map(([r, lost]) => grLine(r, lost)).join('. ') : 'no side can still be gammoned (each has borne off a checker)'}.`); });
  if (when) { const sp = races.map((x) => (x.find(([r]) => r.trailer === risk) || [{}])[0].spare), k = risk === 'Blue' ? -1 : 1;      // the side at risk no worse off after the play that is better for the other side
    if (sp.every((v) => v != null) && (sp[0] - sp[1]) * k >= 0) L.push(`- That race does not show it (${sp[0] === sp[1] ? `${risk} is as far ahead after both plays` : 'it points the other way'}): don't open the bullet with it and give its turns once at most; say what on the board makes the gammons (a checker left back, a blot, a turn lost).`); }
  for (const e of reps) { const rs = e.races.filter((r) => r.spare < GR_FAR);
    if (rs.length) L.push(`- After ${e.play} and White's ${e.roll} (${e.reply}, a hit; the Why group "${e.group}"), Blue on roll: ${rs.map((r) => grLine(r, null)).join('. ')}.`); }
  if (lt && lt.word) L.push(`- The lost-turn test (${lt.quiet} with White's checker${lt.points.length > 1 ? 's' : ''} on Blue's ${lt.points.join(' and ')} point put on the bar, valued as \`variants\` values it, White on roll): the lost turn alone brings ${lt.word} of the gammon difference between ${lt.hit} and ${lt.quiet}.`);
  else if (lt) L.push(`- The lost-turn test (${lt.quiet} with White's checker put on the bar): the hit changes the gammons too little to split.`);
  return L.join('\n');
}
const GAMMONS_RULES = "# The gammons in a checker play: the rule (it applies here: the gammons carry the gap or the trade; the test and the counts are above)\n- **The gammon test above decides the summary's wording:** where the gammons are more than half the gap, and the data doesn't say that no double is near, the summary names them as the reason and says whose they are (the data's line \"Whose gammons differ\"); otherwise they are one reason among others.\n- **One bullet, and it opens with the claim, not the count** (\"**Only lost turns gammon White: it leads the gammon race by two turns**\"). It is about the side whose gammons are at stake; a side the data calls out of reach gets a few words at most. In this order:\n  - its lead in the gammon race after each play, in turns, from the crossovers above. A crossover is a checker moving from one quarter of the board to the next, from the bar into the home board it enters, or from its home board off ([Robertie, \"A Post-Ace-Point Game Problem\"](https://thegammonpress.com/oct-15-2022-a-post-ace-point-game-problem/)); it needs every checker home and one off before the other side bears off its last;\n  - the turns it can lose: a side on the bar moves nothing else, so each dance is a whole turn (the dancing rolls, the rolls that close the board, the lost-turn test in words: most, part or little of the gammon difference);\n  - what a return hit does to that race, where a reply's counts are above.\n- **How to read it:** two or more turns ahead with no way to lose them, no gammon; within about two turns, or on the bar, it is in play, and a play that costs the other side turns can be worth real risk.\n- **The figures:** counts of crossovers, turns and rolls; never a gammon chance or a percentage.\n- **At the table:** with the cube turned or a double near, before choosing between a safe play and a hit, count the crossovers of the side at risk against the other side's to bear off, then the turns it would lose on the bar.";
const GAMMONS_FACT = "The gammons' counts are in the data: each crossover count, each count of turns and each \"turns ahead\" in the text must equal the data's; the gammons named as the reason need the gammon test above, and whose gammons they are (Blue's wins or Blue's losses) must be as the data says; a gammon the data calls out of reach is not said to be in play; where the data says the gammons count once a side has doubled, they are not said to count now, nor called the reason where no double is near; a lost turn given as the cause needs the lost-turn test or a `variants` test behind it; no gammon chance and no percentage.";
// The rule's entry (rules-list.js): the gammon test from the chances the plays are ranked by; where it gives half the gap or more, or the
// gammon trade fires, when the gammons count, the race after each play, the lost turns, the counts after the Why groups' first example replies that hit, the lost-turn test
const GAMMONS_RULE = { name: 'gammons', kind: 'checker', cards: { 'gammons.md': { GAMMONS_RULES, GAMMONS_FACT } }, keeps: { gammons: 'gammons' }, failed: 'the gammons test failed',
  fact: { of: GAMMONS_RULES, say: GAMMONS_FACT },
  fits: (c) => gammonsFire(c.best, c.cmp, c.g, c.opening),
  run: async (c, gf) => {
    const { best, cmp, g, why } = c, pl = [best, cmp], races = [], reps = [], when = gf.later ? await gammonsWhen(c, gf) : null;
    if (when && !when.sides.length) return { block: gwFar(gf, [best.name, cmp.name], when), rec: { gammons: { plays: [best.name, cmp.name], part: gf.test.part, half: gf.test.half, risk: gf.whose.risk, when: 'no double near', secs: c.secs() } }, words: 'the gammons (no double near)' };
    c.mark('engine: the gammons (the gammon race and the lost-turn test)');
    for (const p of pl) { const rs = gammonRace(p.b); races.push(await Promise.all(rs.map(async (r) => [r, await grLostTurns(p.b, r, g)]))); }
    for (const gr of (why && why.groups) || []) {
      const ex = gr.examples && gr.examples[0]; if (!ex) continue;
      for (const [side, p] of [['after_best', best], ['after_other', cmp]]) {
        if (!ex[side] || !ex[side].hits || !ex[side].hits.length) continue;
        const nb = await replyBoard(p.b, ex.roll, ex[side].white_reply, g);
        if (nb) reps.push({ play: p.name, roll: ex.roll, reply: ex[side].white_reply, group: gr.group, races: gammonRace(nb, 'Blue') });
      }
    }
    const hits = pl.map((p) => p.b[0] > c.pre[0]), lt = hits[0] === hits[1] || (when && hits[0] && nearlyBest(c, (p) => p.b[0] <= c.pre[0], 0.03)) ? null : await lostTurnTest(c.pre, hits[0] ? best : cmp, hits[0] ? cmp : best, g, c.known);
    return { block: `${gmText(gf, [best.name, cmp.name], races, reps, lt, when)}\n\n${GAMMONS_RULES}`,
      rec: { gammons: { plays: [best.name, cmp.name], part: gf.test.part, half: gf.test.half, flag: !!gf.flag, risk: gf.whose.risk,
        ...(when ? { when: `once ${when.sides.join(' or ')} has doubled`, blue: when.blue.map((n) => n.join('+')).join(' | '), white: when.white.join(' | ') } : {}),
        race: Object.fromEntries(pl.map((p, i) => [p.name, races[i].map(([r]) => `${r.trailer} ${r.save}/${r.bear_off} spare ${r.spare}`).join('; ')])), replies: reps.length,
        lost_turn: lt ? { word: lt.word, fraction: lt.fraction, reused: lt.reused, secs: lt.secs } : null, secs: c.secs() } },
      words: `the gammons${lt && !lt.reused ? ' (the lost-turn test)' : ''}` };
  } };
// ---- (the rules build) Blue's cash after White's reply (rules/cards/cashcount.md): a checker play in a money game where
// Blue owns the cube or it is centred. The screen: only White's replies after which Blue's equity in the deep pass's reply
// rows is at least CASH_FLOOR are evaluated (Blue's cube action at 2-ply after the reply); the rest count as no double.
// The toolkit's twin is bgx.py cashcount.
const CASHCOUNT_RULES = "# Blue's cash after White's reply: the rule (it applies here: Blue can double next turn, and the two plays' cash counts above differ by 3 rolls or more)\n- **Tell the cash once, in the bullet \"Why <the play in question> is tempting\"** (where the best play cashes more, in the bullet that says why it is best): both plays' counts there, from above (a pass, a take, no double), the passes named as a set (\"all of White's dancing rolls\"). In the summary half a sentence at most; no bullet of its own and no column in the table of plays.\n- **What it means:** on a pass Blue doubles White out instead of playing the next roll, so never build the attraction from Blue's own rolls on those turns. Set it against what White's other rolls cost: more cashes alone do not make a play best.\n- **The figures:** counts of rolls and the cube verdicts in words; never a cube equity, a take point or a winning chance.\n- **At the table:** with the cube on your side, before a loose hit, count White's rolls that leave you a cash, then the rolls that hurt.";
const CASHCOUNT_FACT = "Blue's cash counts are in the data: each count of White's rolls after which Blue's double is a pass, a take or no double must equal the data's; a cash after a dance is claimed only where the data shows it; no cube equity and no percentage.";
const CASH_FLOOR = 0.4, CASH_DIFF = 3;
const cashFits = (g, opening) => !opening && !g.a1 && !g.a2 && g.co !== 2;
const cashClass = (title) => (/^(Re)?[Dd]ouble, pass$/.test(title) || title.startsWith('Too good') ? 'pass' : /^(Re)?[Dd]ouble, (take|beaver)$/.test(title) ? 'take' : 'none');
async function cashRows(after, rows, g, game) {
  const out = {};
  for (const [key, r] of Object.entries(rows)) {
    const row = { w: r.w, eq: +r.eq.toFixed(4), dance: !!r.dance };
    if (r.eq >= CASH_FLOOR) {
      const nb = await replyBoard(after, key, r.move, g);
      if (nb) { const c = await job({ cmd: 'cube', board: nb, ply: 2, g }); row.verdict = cubeVerdict(c, { value: g.cv, owner: g.co }, game).title; row.cls = cashClass(row.verdict); }
    }
    out[key] = row;
  }
  return out;
}
function cashCounts(rows) {
  const n = { pass: 0, take: 0, none: 0 };
  for (const r of Object.values(rows)) n[r.cls || 'none'] += r.w;
  const passes = Object.keys(rows).filter((k2) => rows[k2].cls === 'pass');
  return { ...n, dances: Object.values(rows).reduce((a, r) => a + (r.dance ? r.w : 0), 0), pass_rolls: passes, pass_dances: passes.reduce((a, k2) => a + (rows[k2].dance ? rows[k2].w : 0), 0), too_good: Object.values(rows).filter((r) => r.verdict && r.verdict.startsWith('Too good')).reduce((a, r) => a + r.w, 0),
    evaluated: Object.values(rows).filter((r) => r.cls).length };
}
// Both compared plays' counts, worked out once in a run: the gammons' rule asks for them too, where gammons count only after a double.
const cashPair = (c) => (c.cash = c.cash || (async () => { const cs = []; for (const p of [c.best, c.cmp]) cs.push(cashCounts(await cashRows(p.b, c.rows3.get(p.name), c.g, S.pos.game))); return cs; })());
function ccText(names, cs) {
  const L = [`# Blue's cash after White's reply (the cash count rule; White's best reply to each roll chosen at 3-ply, as in the Why section, then Blue's cube action at 2-ply; rolls of 36)`];
  names.forEach((n, i) => { const c = cs[i];
    if (c.pass && c.pass === c.pass_dances && c.pass === c.dances) { L.push(`- After ${n}: Blue's double next turn is a pass on ${c.pass} (all of White's dancing rolls, and no other${c.too_good ? `; Blue is too good to double on ${c.too_good} of them` : ''}), a take on ${c.take}, no double on ${c.none}.`); return; }
    L.push(`- After ${n}: Blue's double next turn is a pass on ${c.pass}${c.pass ? ` (${c.pass_rolls.join(', ')}${c.pass_dances ? `; ${c.pass_dances === c.pass ? 'every one' : c.pass_dances + ' of them'} a roll on which White dances` : ''}${c.too_good ? `; Blue is too good to double on ${c.too_good} of them` : ''})` : ''}, a take on ${c.take}, no double on ${c.none}.`); });
  L.push(`- Rolls after which Blue's equity in the reply rows is too low for a double to be right are counted as no double without a cube evaluation.`);
  return L.join('\n');
}
// The rule's entry (rules-list.js): the screen first (the reply rows), then Blue's cube action at 2-ply after each reply past it; the block only
// where the two counts differ by CASH_DIFF rolls or more
const CASHCOUNT_RULE = { name: 'cashcount', kind: 'checker', cards: { 'cashcount.md': { CASHCOUNT_RULES, CASHCOUNT_FACT } }, keeps: { cash: 'cash' }, failed: 'the cash count failed',
  fact: { of: CASHCOUNT_RULES, say: CASHCOUNT_FACT }, late: true,
  fits: (c) => cashFits(c.g, c.opening),
  run: async (c) => {
    const pl = [c.best, c.cmp], plays = pl.map((p) => p.name), rows = plays.map((n) => c.rows3.get(n));
    if (!rows.some((r) => Object.values(r).some((y) => y.eq >= CASH_FLOOR))) return { rec: { cash: { plays, fires: false, screened: true } } };
    c.mark('engine: the cash count (Blue\'s cube after White\'s reply)');
    const cs = await cashPair(c);
    const fires = Math.abs(cs[0].pass - cs[1].pass) >= CASH_DIFF;
    return { block: fires ? `${ccText(plays, cs)}\n\n${CASHCOUNT_RULES}` : '', words: fires ? 'the cash count' : 'the cash count (no block: the counts differ by less than 3)',
      rec: { cash: { plays, fires, counts: Object.fromEntries(plays.map((n, i) => [n, { pass: cs[i].pass, take: cs[i].take, none: cs[i].none, evaluated: cs[i].evaluated }])), secs: c.secs() } } };
  } };
// ---- (the rules build, 19 December 2026) What the hit checker was doing for White (rules/cards/hitrole.md; the flaw report
// of 17 December 2026): a checker play where one compared play hits a White blot on Blue's 13 to 24 point that the other
// leaves there. The role from the board, the cover counts from the deep pass's reply rows (the points each reply makes),
// and the role test: the quiet play with the checker moved off its point, on the bar, and with the point made, valued as
// variants values a position (evaluations the tempo test or the lost-turn test already made are reused). The toolkit's
// twin is bgx.py hitrole (tests/analyzer/rulesbuild compares them).
const HITROLE_RULES = "# What the hit checker was doing for White: the rule (it applies to this decision; the role, the cover counts and the role test are above)\n- **When one compared play hits a White checker on White's side of the board, ask what that checker was doing for White**. One bullet, labelled with its claim, names the checker's role (a slot of a home-board point, a builder for one, a spare on a made point) and gives White's rolls that make that point next turn after each play, from the counts above.\n- **Test it before giving it as a reason:** the role test above (the checker moved off its point after the quiet play). Half the gap or more: the cause; a quarter to a half: part; less: say it was tested and is small, or leave it out. Where the tempo test (the checker on the bar) is above too, say which is bigger.\n- **In a back game, both sides of a hit:** a hit gives White's back game timing, and costs it the home board that must hold a later shot when the hit checker was building that board. Give both and say which the tests show is bigger.\n- **The figures:** counts of rolls and the test's verdict in words (the cause, part, small); the equities are for checking only. A published rule may be linked: [bkgm.com, Backgammon Openings](https://bkgm.com/openings.html): if the opponent slots his five-point, hit back if you can.\n- **At the table:** before passing up a hit on a slot, count the rolls that cover it next turn.";
const HITROLE_FACT = "The hit checker's counts are in the data: each count of White's rolls that make the point after each play must equal the data's; the checker's role (a slot or a builder) as the data names it; the role given as the cause, part or small only as the role test above says; no equity and no percentage.";
const HR_CAUSE = 0.5, HR_PART = 0.25;
// The hit checkers of X that Y leaves where they are, on White's side (Blue's 13 to 24 point).
const hrHits = (pre, X, Y) => { const qs = []; for (let q = 24; q >= 13; q--) if (pre[q] === -1 && X[q] >= 0 && Y[q] === -1) qs.push(q); return X[0] > pre[0] ? qs : []; };
// The trigger: not on turns 1 and 2; one compared play hits such a checker (where both do, the best play's is taken).
// { hit: 0 or 1, quiet: 1 or 0, q: the checker's point (Blue's numbering; the deepest in White's board where it hits two) }
function hitroleFits(pre, A, B, opening) {
  if (opening || !A || !B) return null;
  const a = hrHits(pre, A, B), b = hrHits(pre, B, A);
  if (a.length) return { hit: 0, quiet: 1, q: a[0] };
  if (b.length) return { hit: 1, quiet: 0, q: b[0] };
  return null;
}
// The role, from the board before the roll (White's numbering p): a slot of White's 1 to 7 point; on its 8 to 12 point a
// builder for the open points of White's 1 to 7 (neither side holds them) 1 to 6 pips in front of it; else none.
function hitroleRole(pre, q) {
  const p = 25 - q;
  if (p <= 7) return { kind: 'slot', point: p, targets: [p] };
  const t = []; for (let d = 1; d <= 6; d++) { const w = p - d; if (w >= 1 && w <= 7 && pre[25 - w] > -2 && pre[25 - w] < 2) t.push(w); }
  return { kind: t.length ? 'builder' : 'none', point: p, targets: t };
}
// The test boards (Blue's numbering): 1. the checker moved to White's 6 point (Blue's 19), else its midpoint (Blue's 12),
// where Blue has no checker after the quiet play; 2. on the bar; 3. (a slot) White's nearest blot or spare in front of it
// moved onto it.
function hitroleBoards(Q, q, role) {
  const to = [19, 12].find((t) => t !== q && Q[t] <= 0);
  const moved = to ? Q.slice() : null; if (moved) { moved[q]++; moved[to]--; }
  const bar = Q.slice(); bar[q]++; bar[0]++;
  let from = null; if (role.kind === 'slot') for (let x = q - 1; x >= 1; x--) if (Q[x] === -1 || Q[x] <= -3) { from = x; break; }
  const made = from ? Q.slice() : null; if (made) { made[from]++; made[q]--; }
  return { to, moved, bar, from, made };
}
const hrWord = (s) => (s == null ? null : s >= HR_CAUSE ? 'the cause' : s >= HR_PART ? 'part' : 'small');
async function hitroleFacts(pre, H, Q, q, rowsH, rowsQ, g, known) {
  const t0 = performance.now(), role = hitroleRole(pre, q), tb = hitroleBoards(Q.b, q, role);
  const cover = (after, rows) => { const R = Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, { ...r, ...tpRowExtras(after, r) }]));
    return { ...tpRolls(R, (r) => role.targets.length && r.makes.some((w) => role.targets.includes(w))), dance: tpRolls(R, (r) => r.dance).n }; };
  const boards = [Q.b, H.b, tb.moved, tb.bar, tb.made], map = known || new Map(), { evaluated } = await valuesKnown(boards.filter(Boolean), g, map);
  const v = boards.map((b) => (b ? -map.get(b.join()).equity_nd : null)), gap = v[1] - v[0], sh = (x) => (x == null || Math.abs(gap) < 0.005 ? null : +((x - v[0]) / gap).toFixed(3));
  const r4 = (x) => (x == null ? null : +x.toFixed(4));
  const out = { hit: H.name, quiet: Q.name, q, role, cover: { quiet: cover(Q.b, rowsQ), hit: cover(H.b, rowsH) },
    values: { quiet: r4(v[0]), hit: r4(v[1]), moved: r4(v[2]), bar: r4(v[3]), made: r4(v[4]) }, gap: r4(gap), to: tb.to || null, from: tb.from,
    share: sh(v[2]), share_bar: sh(v[3]), cover_worth: v[4] == null ? null : r4(v[0] - v[4]), evaluated, reused: boards.filter(Boolean).length - evaluated };
  out.word = hrWord(out.share); out.secs = Math.round(performance.now() - t0) / 1000;
  return out;
}
const hrPoint = (p) => (p === 7 ? 'its bar point' : `its ${p} point`);
function hrText(f, tempo) {
  const r = f.role, pts = r.targets.map(hrPoint).join(' or ');
  const what = r.kind === 'slot' ? `a slot of ${hrPoint(r.point)}` : r.kind === 'builder' ? `a builder for ${pts}` : 'neither a slot nor a builder for an open home point';
  const roll = (o) => `${o.n}${o.rolls.length ? ` (${o.rolls.join(', ')})` : ''}`;
  const L = ["# What the hit checker was doing for White (the hit checker's rule; the role from the board, the cover counts from White's best replies chosen at 3-ply, the role test valued as `variants` values a position; equities for checking only)",
    `- The hit: ${f.hit} hits White's checker on Blue's ${f.q} point (White's ${r.point} point), which ${f.quiet} leaves there. It was ${what}.`];
  if (r.targets.length) L.push(`- White's rolls of 36 whose best reply makes ${pts} next turn: after ${f.quiet} ${roll(f.cover.quiet)}; after ${f.hit} ${roll(f.cover.hit)}${f.cover.hit.dance ? `, and White dances on ${f.cover.hit.dance}` : ''}.`);
  const e = (x) => tpEq(x), V = f.values;
  let t = `- The role test (Blue's equity with White on roll, ${VARIANTS_PLY}-ply): ${f.quiet} ${e(V.quiet)}; ${f.hit} ${e(V.hit)} (the gap ${f.gap.toFixed(3)})`;
  // (the rules build, chat 2) where the hit is the worse play the share is not a cause: the test then gives what removing
  // the checker is worth to Blue, the part of the hit's appeal that comes from the role
  const rv = V.moved == null ? null : V.moved - V.quiet;
  if (V.moved != null) t += `; 1. ${f.quiet} with that checker moved to White's ${f.to === 19 ? '6 point' : 'midpoint'} ${e(V.moved)}: ${f.gap < 0 ? `the hit is the worse play, so the role is not the cause of the gap; ${rv > 0 ? `taking that checker off its point is worth ${rv.toFixed(3)} to Blue, part of why ${f.hit} is tempting, against what the hit costs` : 'the checker was not helping White there, so its role is no reason for the hit'}` : f.share == null ? 'the plays are too close to split' : `the role carries ${f.share.toFixed(2)} of the gap, ${f.word}`}`;
  t += `; 2. ${f.quiet} with that checker on the bar ${e(V.bar)} (the role and the tempo together${f.share_bar == null ? '' : `: ${f.share_bar.toFixed(2)} of the gap`})`;
  if (V.made != null) t += `; 3. ${f.quiet} with ${hrPoint(r.point)} already made (White's checker on Blue's ${f.from} point moved onto it) ${e(V.made)}: White's cover is worth ${f.cover_worth.toFixed(3)} to White`;
  L.push(t + '.');
  if (tempo) L.push(`- The tempo test above is on the same pair: say which is bigger, the tempo or the role.`);
  return L.join('\n');
}
// The rule's entry (rules-list.js): one compared play hits a White blot on Blue's 13 to 24 point that the other leaves
const HITROLE_RULE = { name: 'hitrole', kind: 'checker', cards: { 'hitrole.md': { HITROLE_RULES, HITROLE_FACT } }, keeps: { hitrole: 'hitrole' }, failed: "the hit checker's role failed",
  fact: { of: HITROLE_RULES, say: HITROLE_FACT, last: true },
  fits: (c) => hitroleFits(c.pre, c.best.b, c.cmp.b, c.opening),
  run: async (c, hf) => {
    c.mark('engine: the hit checker\'s role (the role test)');
    const pl = [c.best, c.cmp], H = pl[hf.hit], Q = pl[hf.quiet], f = await hitroleFacts(c.pre, H, Q, hf.q, c.rows3.get(H.name), c.rows3.get(Q.name), c.g, c.known);
    return { block: `${hrText(f, !!(c.x.tempo && c.x.tempo.hit === H.name))}\n\n${HITROLE_RULES}`, words: "the hit checker's role",
      rec: { hitrole: { plays: [H.name, Q.name], point: f.role.point, role: f.role.kind, cover: [f.cover.quiet.n, f.cover.hit.n], share: f.share, word: f.word, evaluated: f.evaluated, reused: f.reused, secs: f.secs } } };
  } };
// ---- (the rules batch, 31 December 2026) The goalkeeper (rules/cards/goalkeeper.md; the flaw report of 28 December 2026): a checker play where
// Blue holds the same anchor on White's 4, 5 or bar point after both compared plays, and one play keeps one or two checkers behind it that the other
// has fewer of. Everything is counted from the board and from the deep pass's 3-ply reply rows: no engine step of its own.
// tests/analyzer/newrules/test_goalkeeper.py holds the figures.
const GOALKEEPER_RULES = "# The goalkeeper: the rule (it applies to this decision: after one compared play Blue keeps a lone checker behind its anchor in White's home board, and after the other it does not; the counts are above)\n- **Name the checker's job.** A checker kept behind Blue's anchor to hit what lands behind it is a goalkeeper (Robertie calls it a straggler; write \"goalkeeper\"). Say what it is kept for, and answer that reason in the bullets and in \"Why the played move is tempting\".\n- **First, which job does it have here?** Say which, from the counts above. *While White is still building its board* (open home points in front of the goalkeeper, with White builders one number away), it guards against slots: a back checker behind the builders makes it more dangerous to slot or to bring builders down ([Keith, \"How to Play the Opening Rolls\"](https://www.bkgm.com/openings.html)), and a player is told not to slot against split back men and to slot more freely the fewer enemy checkers are in his board ([Senkiewicz, \"Slot That Checker\"](https://bkgm.com/articles/Senkiewicz/TakingRisks-SlotThatChecker/)). Give Blue's rolls that hit a slot on each open point with the goalkeeper and without it, and the price, which grows with each home point White makes (Keith): the rolls on which White's best reply hits it or points on it. *Once every White checker has reached White's midpoint*, it guards landing spots in a holding game, and the guidelines below apply. Where White still has checkers short of its midpoint, say so, and say what those checkers do here: one that can hit Blue's other blots, or one a third checker on the anchor can hit. Whichever job it is, give the points it guards by name, its own included, and the blot numbers after each play.\n- **The holding-game guidelines, each as its count above and each said to point to staying or to leaving** ([Robertie, \"Holding Games with Stragglers\"](https://thegammonpress.com/june-01-2021-holding-games-with-stragglers/)): the race (the further behind, the more the goalkeeper is needed); its distance behind the anchor (the ace point is the ideal spot); the blot numbers it adds; White's board (the open points it guards, its own included); and the rolls on which White's best reply hits it or points on it.\n- **Name the over-the-board rule with its link, and say whether this position follows it or is an exception, and which count makes it one:** well behind and guarding three points or more, stay; guarding only its own point, look to leave; two points, a hard call that leans to staying (Robertie, the same article). For gammons: when in doubt stay, unless staying loses more than two extra gammons for each extra win ([Robertie, \"Running from a Holding Game\"](https://thegammonpress.com/dec-01-2023-running-from-a-holding-game/)); where a gammon test stands above, say in words what it found.\n- **Two counts beyond the guidelines:** the numbers that move the goalkeeper later, with the White points that block the others; and, where the plays differ in something else too, what the rest of the roll does (the blots the other number leaves and the rolls that hit them, or the point it makes). Say how much of the cost is the goalkeeper's and how much the rest only after a `variants` test.\n- **\"At the table:\"** gives the questions in this order: what is it guarding against, slots or landing spots, and is he home yet; which numbers move my checker later; does it add a blot number; what must the rest of this roll do if it stays; then how far behind, and how many open points it guards.";
const GOALKEEPER_FACT = "The goalkeeper's counts are in the data: White's checkers short of its midpoint, the points guarded, the blot numbers after each play, the rolls on which White's best reply hits or points on it, Blue's rolls that hit a slot with it and without it, and the numbers that move it must each equal the data's; a published rule is named with its link as given; the position follows the rule or is an exception only as those counts show; the cost is split between the goalkeeper and the rest of the roll only as a variants test shows; no equity and no percentage.";
// The anchor (Blue's 21, 20 or 18 point, the highest-numbered it holds, or null) and Blue's checkers behind it, the bar left out.
const gkAnchor = (x) => [21, 20, 18].find((q) => x[q] >= 2) || null;
const gkBehind = (x, an) => { let n = 0; for (let q = an + 1; q <= 24; q++) if (x[q] > 0) n += x[q]; return n; };
// The trigger: not on turns 1 and 2; the one play keeps a lone checker or two apart behind the anchor (two on one point are an anchor of their own), the
// other none. { keep, leave: 0 or 1; anchor; q: the goalkeeper's point (the deepest where the keeping play has a checker) }
function goalkeeperFits(A, B, opening) {
  if (opening || !A || !B) return null;
  const an = gkAnchor(A); if (!an || an !== gkAnchor(B)) return null;
  const n = [gkBehind(A, an), gkBehind(B, an)]; if (n[0] === n[1]) return null;
  const keep = n[0] > n[1] ? 0 : 1, K = keep ? B : A;
  if (n[keep] > 2 || n[1 - keep] || K[25]) return null;
  for (let q = 24; q > an; q--) if (K[q] > 0) return K[q] === 1 ? { keep, leave: 1 - keep, anchor: an, q } : null;
  return null;
}
// Which job the counts show. White's board still to build: open home points in front of the goalkeeper with a White spare or single checker one
// number away; White home: no checker short of its midpoint.
function gkJob(made, slots, short) {
  if (made <= 2 && slots) return short ? 'slots' : 'both';
  return short <= 1 ? 'landing' : 'between';
}
// The counts of the card, 1 to 10. K and L: the plays { name, b } that keep the goalkeeper and move it; rK, rL: White's 3-ply reply rows after each.
function goalkeeperFacts(pre, K, L, fit, rK, rL) {
  const k = K.b, l = L.b, { q, anchor } = fit, span = (a, b) => { const o = []; for (let p = a; p >= b; p--) o.push(p); return o; };
  const behind = span(q, anchor + 1), front = span(q - 1, Math.max(anchor + 1, 19)), rows = (r, f) => tpRolls(r, f);
  const spare = (p) => (k[p] === -1 ? 1 : k[p] <= -3 ? -k[p] - 2 : 0);
  const slots = front.filter((p) => k[p] > -2 && k[p] < 2).map((p) => { let n = 0; for (let d = 1; d <= 6; d++) n += spare(p - d); return { point: p, bear: n, hit: [scShotsAt(k, p), scShotsAt(l, p)] }; });
  const short = (x) => { const o = []; for (let p = 1; p <= 11; p++) if (x[p] < 0) o.push([p, -x[p]]); return { n: o.reduce((s, y) => s + y[1], x[0]), at: o, bar: x[0] }; };
  const home = span(24, 19).filter((p) => k[p] <= -2).map((p) => 25 - p), ex = (x, r) => Object.fromEntries(Object.entries(r).map(([n, y]) => [n, { ...y, ...tpRowExtras(x, y) }]));
  const RK = ex(k, rK), RL = ex(l, rL), newHome = (R) => rows(R, (r) => r.makes.some((w) => w <= 6)), shot = (R) => rows(R, (r) => r.blue_shots_next > 0);
  const moves = [1, 2, 3, 4, 5, 6].map((d) => ({ d, to: q - d, open: k[q - d] > -2 }));
  const rest = (x, R) => ({ hits: x[0] > pre[0], blots: span(18, 1).filter((p) => x[p] === 1).map((p) => ({ point: p, hit: rows(R, (r) => r.hits.includes(p)).n })), made: span(24, 1).filter((p) => x[p] >= 2 && pre[p] < 2),
    given: span(24, 1).filter((p) => x[p] < 2 && pre[p] >= 2) });
  const s = short(k), job = gkJob(home.length, slots.some((y) => y.bear), s.n);
  return { keep: K.name, leave: L.name, q, anchor, count: k[q], left: gkBehind(l, anchor), onAnchor: [k[anchor], l[anchor]], job, race: [-tpLead(pre), -tpLead(k), -tpLead(l)],
    guards: behind.filter((p) => k[p] > -2), held: behind.filter((p) => k[p] <= -2), short: [s, short(l)], shots: [shot(RK), shot(RL)],
    hit: rows(RK, (r) => r.hits.includes(q)), pointed: rows(RK, (r) => r.pointed.includes(q)), moves, slots, home, newHome: [newHome(RK), newHome(RL)], rest: [rest(k, RK), rest(l, RL)] };
}
const gkWhite = (p) => { const w = 25 - p; return w === 1 ? 'ace point' : w === 7 ? 'bar point' : `${w} point`; };
// Points of White's home board and bar point by their numbers, the highest first: "its 4, 3 and 2 points" (Blue's numbering in).
const gkPts = (a) => { const w = a.map((p) => 25 - p).sort((x, y) => y - x); return `${gkAnd(w.map((n) => (n === 1 ? 'ace' : n === 7 ? 'bar' : n)))} point${w.length === 1 ? '' : 's'}`; };
const gkAnd = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
// The first line of the counts: which job, in words the writer can take over.
function gkJobText(f) {
  const n = f.home.length, s = f.short[0], bear = f.slots.filter((y) => y.bear).map((y) => y.point), pts = `${n} home point${n === 1 ? '' : 's'}`;
  const open = `White's ${gkPts(bear)} ${bear.length === 1 ? 'is' : 'are'} open in front of the goalkeeper with White checkers one number away`;
  const far = `White is not home: ${s.n} of its checkers ${s.n === 1 ? 'has' : 'have'} still to reach its midpoint`;
  if (f.job === 'slots') return `it guards against slots. White is still building its board (${pts} made; ${open}). ${far}, so the holding-game guidelines are counts to give, not a rule to apply as if White were home`;
  if (f.job === 'both') return `both. White is still building its board (${pts} made; ${open}), so it guards against slots; and every White checker has reached White's midpoint, so it guards landing spots too and the holding-game guidelines apply`;
  if (f.job === 'landing') return s.n ? `it guards landing spots. White is nearly home (one checker still short of its midpoint) and has made ${pts}: the holding-game guidelines apply, with that one checker as the exception to name`
    : `it guards landing spots. Every White checker has reached White's midpoint and White has made ${pts}: the holding-game guidelines apply`;
  return `landing spots, but not yet. White has made ${pts}${bear.length ? `, so few slots are left to guard against (${open})` : ' and has no slot in front of the goalkeeper to make'}. ${far}, so the holding-game guidelines fit only in part: say so`;
}
function gkText(f, gammons) {
  const roll = (o) => `${o.n}${o.rolls.length && o.n < 36 ? ` (${o.rolls.join(', ')})` : ''}`, two = (a, b, w) => (a === b ? `${w(a)} after either play` : `${w(a)} after ${f.keep}, ${w(b)} after ${f.leave}`);
  const by = (n) => (n > 0 ? `trails by ${n}` : n < 0 ? `leads by ${-n}` : 'is level'), open = f.moves.filter((m) => m.open), shut = f.moves.filter((m) => !m.open), up = open.find((m) => m.to === f.anchor);
  const shortText = (s) => (s.n ? `${s.n} (${[...s.at.map(([p, n]) => `${n === 1 ? `a blot on Blue's ${p} point, ${f.anchor - p} pips from Blue's anchor` : `${n} on Blue's ${p} point`}`), ...(s.bar ? [`${s.bar} on the bar`] : [])].join('; ')})` : 'none');
  const rest = (r) => { const p = r.hits ? ['hits a White checker'] : []; if (r.made.length) p.push(`makes Blue's ${gkAnd(r.made)} point${r.made.length > 1 ? 's' : ''}`); if (r.given.length) p.push(`gives up Blue's ${gkAnd(r.given)} point${r.given.length > 1 ? 's' : ''}`);
    const hit = r.blots.filter((b) => b.hit), safe = r.blots.filter((b) => !b.hit);
    if (hit.length) p.push(`leaves ${gkAnd(hit.map((b) => `a blot on the ${b.point} point (White's best reply hits it on ${b.hit})`))}`);
    if (safe.length) p.push(`leaves ${safe.length === 1 ? 'a blot' : 'blots'} on the ${gkAnd(safe.map((b) => b.point))} point${safe.length === 1 ? '' : 's'} that White's best reply never hits`);
    return p.length ? p.join(', ') : 'makes no point and leaves no blot'; };
  // White's blots short of its midpoint that a third checker on the anchor bears on, where only the play that moves the goalkeeper up gives it one
  const near = f.onAnchor[1] > 2 && f.onAnchor[0] < 3 ? f.short[1].at.filter(([p, n]) => n === 1 && f.anchor > p && f.anchor - p <= 12).map((y) => y[0]) : [];
  const third = near.length ? ` After ${f.leave} the anchor's third checker bears on the blot${near.length > 1 ? 's' : ''} on Blue's ${gkAnd(near)} point${near.length > 1 ? 's' : ''} and can hit without breaking the anchor; after ${f.keep} the anchor has no spare.` : '';
  const s0 = shortText(f.short[0]), s1 = shortText(f.short[1]), d = f.shots[0].n - f.shots[1].n;
  return ["# The goalkeeper (counted from the board and from White's best replies chosen at 3-ply; points in Blue's numbering unless they are called White's; rolls of 36)",
    `- The decision: ${f.keep} keeps ${f.count === 1 ? 'a checker' : `${f.count} checkers`} on the ${f.q} point (White's ${gkWhite(f.q)}${f.q === 24 ? ', the ideal spot by the guideline' : ''}), ${f.q - f.anchor} pips behind Blue's anchor on the ${f.anchor} point (White's ${gkWhite(f.anchor)}); after ${f.leave} ${f.left ? `${f.left} ${f.left === 1 ? 'is' : 'are'} left` : 'none is left'} behind the anchor, which then has ${f.onAnchor[1]} checkers (${f.onAnchor[0]} after ${f.keep}).`,
    `- Which job it has here: ${gkJobText(f)}.`,
    `- White's checkers short of its midpoint (on Blue's 1 to 11 points${f.short[0].bar || f.short[1].bar ? ' or the bar' : ''}): ${s0 === s1 ? `${s0} after either play` : `${s0} after ${f.keep}, ${s1} after ${f.leave}`}.${third}`,
    `- The race: before the roll Blue ${by(f.race[0])}; it ${two(f.race[1], f.race[2], by)}.`,
    `- The points it guards (from its own down to the anchor, those White does not hold): ${f.guards.length} (White's ${gkPts(f.guards)})${f.held.length ? `; White holds its ${gkPts(f.held)} there` : ''}.`,
    `- White's rolls after which Blue has a shot: ${two(f.shots[0].n, f.shots[1].n, String)}${f.rest[0].hits !== f.rest[1].hits ? ' (one play hits, so the difference is not the goalkeeper\'s alone)' : d > 0 ? `: it adds ${d}${d <= 2 ? ', next to nothing' : ''}` : ': it adds none'}. The goalkeeper's bullet gives this count. (That is how often White leaves a shot, not how often Blue or White hits.)`,
    f.count > 1 ? '- White cannot hit it: two Blue checkers stand there.' : `- White's best reply hits the goalkeeper on ${roll(f.hit)}${!f.hit.n ? '' : f.pointed.n === f.hit.n ? ', pointing on it every time' : `, and points on it on ${roll(f.pointed)} of those`}.`,
    `- The numbers that move it: ${open.length ? gkAnd(open.map((m) => `${m.d}s`)) : 'none'}${up ? `; the ${up.d} reaches the anchor` : ''}${shut.length ? `; ${gkAnd(shut.map((m) => `White's ${gkWhite(m.to)} blocks ${m.d}s`))}` : ''}.`,
    `- The slots in front of it (White's open home points, the White spares and single checkers one number away, and Blue's rolls that would hit a White blot there): ${f.slots.length ? f.slots.map((y) => `its ${gkWhite(y.point)}: ${y.bear || 'no'} such checker${y.bear === 1 ? '' : 's'}, ${y.hit[0]} rolls after ${f.keep}, ${y.hit[1] || 'none'} after ${f.leave}`).join('; ') : 'none'}.`,
    `- White's board: it has made ${f.home.length ? `its ${gkPts(f.home.map((w) => 25 - w))}` : 'no home point'}; its best reply makes a new one on ${two(f.newHome[0].n, f.newHome[1].n, String)}.`,
    `- The rest of the roll (a hit, points made or given up, and blots outside White's home board): ${f.keep} ${rest(f.rest[0])}; ${f.leave} ${rest(f.rest[1])}.`,
    ...(gammons ? ['- The gammons: their test stands above.'] : [])].join('\n');
}
// The rule's entry (rules-list.js)
const GOALKEEPER_RULE = { name: 'goalkeeper', kind: 'checker', cards: { 'goalkeeper.md': { GOALKEEPER_RULES, GOALKEEPER_FACT } }, keeps: { goalkeeper: 'goalkeeper' }, failed: "the goalkeeper's counts failed",
  fact: { of: GOALKEEPER_RULES, say: GOALKEEPER_FACT },
  // (not where a play as good as the best treats the checker as the other one does: then it is not what separates them)
  fits: (c) => { const f = goalkeeperFits(c.best.b, c.cmp.b, c.opening); return f && !nearlyBest(c, (p) => gkAnchor(p.b) === f.anchor && !gkBehind(p.b, f.anchor) === !gkBehind(c.cmp.b, f.anchor)) ? f : null; },
  run: async (c, fit) => {
    const pl = [c.best, c.cmp], K = pl[fit.keep], L = pl[fit.leave], f = goalkeeperFacts(c.pre, K, L, fit, c.rows3.get(K.name), c.rows3.get(L.name)), gm = c.x.gammons;
    return { block: `${gkText(f, !!(gm && !gm.error))}\n\n${GOALKEEPER_RULES}`, words: "the goalkeeper's counts",
      rec: { goalkeeper: { plays: [K.name, L.name], point: 25 - f.q, anchor: 25 - f.anchor, job: f.job, guards: f.guards.length, short: f.short[0].n, race: f.race[0], shots: [f.shots[0].n, f.shots[1].n], hit: f.hit.n, pointed: f.pointed.n, secs: c.secs() } } };
  } };
// ---- (the rules batch, 31 December 2026) Prime against prime (rules/cards/primevprime.md): a checker play where, after a compared play, both
// sides hold four or more points in a row with an opposing checker behind them. The counts are board arithmetic (the reference:
// reference/books-rules/prime_counts.py); the trapped-checker test is four boards valued as `variants` values them (pageTests).
const PRIMEVPRIME_RULES = "# Prime against prime: the rule (it applies to this decision: after a compared play both sides hold four or more points in a row with an opposing checker behind them; the counts and the trapped-checker test are above)\n- **Name both primes once, each with its points** (\"Blue's 4 to 8 against White's 3 to 6\"). **Weigh them in this order, and give a count only where the plays differ in it:** (1) length: a prime longer by one point is usually the favourite's, by two nearly always; (2) growth: the rolls next turn that make it longer, which decide most often when the lengths are level; (3) the race, last.\n- **The race is no reason for either play where it is about the same after both, and being behind is none by itself.** Being behind helps only when the primes are level and each side has fewer than about 20 spare pips (two or three rolls) before its prime must break; with 30 or more it does not. Say whose spare pips run out first, never \"the trailer is the favourite\". The side that must break first usually loses ([Backgammon Galaxy, \"Prime vs. Prime\"](https://www.backgammongalaxy.com/prime-vs-prime)).\n- **The trapped-checker test says whether the primes are the reason:** the cause, part or small, as given above. Where a count points to the other play, it belongs in what tempts, not in why the best play wins.\n- **At the table:** whose prime is longer, whose has more rolls to grow, and only then who can wait longer.";
const PRIMEVPRIME_FACT = "The primes' counts are in the data: each length, each count of rolls that make a prime longer, each count of spare pips and the race must equal the data's; a prime given as the cause, part or small only as the trapped-checker test says; being behind in the race is given as a help only where the primes are level and the spare pips are under about 20 a side; no equity and no percentage.";
const PV_MIN = 4, PV_COUNTED = 3;      // the trigger's length; a run of three is counted too (a play may cut a prime to three)
// The longest run of n or more made points of the side whose view b is, with an opposing checker behind it (lower points, or on the bar):
// { len, lo } in that side's numbering, or null. Of two as long the lower one.
function pvRun(b, n) {
  let best = null, r = 0, first = b[0] > 0 ? 0 : 1; while (first <= 24 && first > 0 && b[first] >= 0) first++;      // the opposing checker furthest behind (0: on the bar)
  for (let p = 1; p <= 24; p++) {
    r = b[p] >= 2 ? r + 1 : 0;
    if (r >= n && first < p - r + 1 && r > (best ? best.len : 0)) best = { len: r, lo: p - r + 1 };
  }
  return best;
}
const pvBoth = (b) => !!(pvRun(b, PV_MIN) && pvRun(flip(b), PV_MIN));
// The rolls of 36 next turn with which that side can make its run longer, the other side standing still.
async function pvGrow(b, len, g) {
  const n = await Promise.all(ROLLS21.map(async ([d1, d2]) => ((await job({ cmd: 'moves', board: b, d1, d2, g })).some((m) => { const r = pvRun(m.b, PV_COUNTED); return r && r.len > len; }) ? (d1 === d2 ? 1 : 2) : 0)));
  return n.reduce((s, w) => s + w, 0);
}
// One side's counts (its own view b; o: the other side's run in the other's numbering): the run, the opposing checkers behind it (how many of
// them on the bar), the growth, and the spare pips: what its checkers beyond the pair on each point of the run can play down to the run's
// lowest point, without those behind the other side's run.
async function pvSide(b, r, o, g) {
  const len = r ? r.len : 0, wall = o ? 25 - o.lo : 24; let behind = 0, spare = 0;
  if (r) {
    behind = b[0]; for (let p = 1; p < r.lo; p++) if (b[p] < 0) behind -= b[p];
    for (let p = r.lo + 1; p <= wall; p++) if (b[p] > 0) spare += (b[p] - (p < r.lo + len ? 2 : 0)) * (p - r.lo);
  }
  return { len, lo: r ? r.lo : 0, behind, bar: r ? b[0] : 0, grow: await pvGrow(b, len, g), spare };
}
async function pvCounts(b, g) {
  const f = flip(b), B = pvRun(b, PV_COUNTED), W = pvRun(f, PV_COUNTED), [me, op] = pips(b), [blue, white] = await Promise.all([pvSide(b, B, W, g), pvSide(f, W, B, g)]);
  return { blue, white, lead: op - me };      // lead: Blue's in the race
}
// The trigger: both sides primed after a compared play, not on turns 1 and 2, and the plays differ in a count. The counts after both, or null.
async function primeFits(A, B, g, opening) {
  if (opening || !(pvBoth(A) || pvBoth(B))) return null;
  const n = await Promise.all([pvCounts(A, g), pvCounts(B, g)]);
  return JSON.stringify(n[0]) === JSON.stringify(n[1]) ? null : n;
}
// The trapped-checker test's two changes, the same after both plays (A, B): the checkers behind the other side's run, and any on the bar, put on
// their own side's midpoint; where an opposing checker stands there after either play, on the nearest point behind it that has none, still in
// front of the run; without one the change is not made. Where a play leaves no run, the other play's line counts.
function primeChanges(A, B) {
  const change = (X, Y, me, you) => {                       // X, Y in the primed side's view: the trapped checkers are negative there
    const rs = [pvRun(X, PV_COUNTED), pvRun(Y, PV_COUNTED)], top = Math.max(...rs.map((r) => (r ? r.lo + r.len - 1 : 0)));
    let to = 12; while (to > top && (X[to] > 0 || Y[to] > 0)) to--;
    if (to <= top) return null;
    const move = (b, i) => { const lo = (rs[i] || rs[1 - i]).lo, y = b.slice(); let n = y[0]; y[0] = 0; for (let p = 1; p < lo; p++) if (y[p] < 0) { n -= y[p]; y[p] = 0; } y[to] -= n; return y; };
    return { label: `${you}'s checkers behind ${me}'s prime put on ${you}'s ${to === 12 ? 'midpoint' : `${25 - to} point`}`, move };
  };
  const w = change(A, B, 'Blue', 'White'), b = change(flip(A), flip(B), 'White', 'Blue');
  return [w && { label: w.label, change: w.move }, b && { label: b.label, change: (x, i) => flip(b.move(flip(x), i)) }];
}
const pvWord = (s) => (s == null ? null : s >= GAP_CAUSE ? 'the cause' : s >= GAP_PART ? 'part' : s > -0.1 ? 'small' : 'not a reason');
const pvVerdict = (s) => (s == null ? shareWords(s) : s >= GAP_CAUSE ? `${shareWords(s).replace(': ', ', ')}: the cause` : s >= GAP_PART ? `${shareWords(s)}: part` : s > -0.1 ? 'the gap stays, or nearly: small' : shareWords(s));
// The counts by which a prime points to the other play: its length, then its growth, where the lengths are level or say the same (a longer or
// faster Blue prime is Blue's good, White's its bad).
const PV_GROW = 5;      // a difference in growth that says something (the card's test: 361 of 442); a roll or two does not
function pvAgainst(n) {
  const out = [];
  for (const [s, who, sign] of [['blue', "Blue's", 1], ['white', "White's", -1]]) {
    const len = (n[0][s].len - n[1][s].len) * sign, grow = (n[0][s].grow - n[1][s].grow) * sign;
    if (len < 0) out.push(`${who} length`); if (len <= 0 && grow <= -PV_GROW) out.push(`${who} growth`);
  }
  return out;
}
// Is Blue's prime plainly better after the best play, or White's worse: longer, or level and growing on 5 rolls more (the card's own test: 361 of 442)?
const pvBetter = (n) => [['blue', 1], ['white', -1]].some(([s, k]) => { const l = (n[0][s].len - n[1][s].len) * k; return l > 0 || (!l && (n[0][s].grow - n[1][s].grow) * k >= PV_GROW); }) && !pvAgainst(n).length;
function primeText(names, n, tests, rows, hit) {
  const ag = pvAgainst(n), other = ag.length > 0 && !(n[0].blue.len > n[1].blue.len || n[0].white.len < n[1].white.len);
  const run = (other) => (x) => (x.len ? `${x.len} points in a row (its ${x.lo} to ${x.lo + x.len - 1}), ${x.behind} ${other} checker${x.behind === 1 ? '' : 's'} behind them${x.bar ? ` (${x.bar} on the bar)` : ''}, longer next turn on ${x.grow} of 36 rolls`
    : `no three points in a row with a checker behind them, such a row next turn on ${x.grow} of 36 rolls`);
  const two = (f) => { const [a, b] = n.map(f); return a === b ? `after both plays: ${a}` : `after ${names[0]}: ${a}; after ${names[1]}: ${b}`; }, race = (x) => (x.lead ? `Blue ${x.lead > 0 ? 'leads' : 'trails'} by ${Math.abs(x.lead)}` : 'level');
  const L = ['# Prime against prime (the prime rule; counted on the board after each play, White on roll; a prime grows with the other side standing still)',
    ...[['Blue', 'White', 'blue'], ['White', 'Blue', 'white']].map(([who, other, s]) => `- ${who}'s prime, ${two((x) => run(other)(x[s]))}.`),
    `- The race, ${two(race)}. Spare pips (what a side's other checkers can play before they pass its prime's lowest point): Blue's, ${two((x) => x.blue.spare)}; White's, ${two((x) => x.white.spare)}.`];
  for (const [who, s] of [['Blue', 'blue'], ['White', 'white']]) if (n.some((x) => x[s].len >= 6)) L.push(`- ${who} has a full prime (six in a row): length and growth say no more about it. What counts is how long it holds: its spare pips, and the turns it moves nothing else (on the bar).`);
  if (other) L.push(`- Pointing to ${names[1]}, not to ${names[0]}: ${ag.join(', ')}. That is what tempts, not why ${names[0]} is better.`);
  L.push(`- The trapped-checker test, the same change after both plays (it also moves the race): ${tests.map((t, i) => { const r = t && rows.find((y) => y.label === t.label); return r ? `"${r.label}": ${!i && other && r.share != null && r.share >= GAP_CAUSE ? `${shareWords(r.share).replace(': ', ', ')}, but not because of the prime's length or growth, which point the other way: say what those White checkers can do after ${names[1]} (a blot they hit, a way out) that they can't after ${names[0]}` : pvVerdict(r.share)}` : `${i ? "Blue's checkers behind White's" : "White's checkers behind Blue's"} prime: no free point to put them on, not tested`; }).join('; ')}.${rows.length ? ' These tests are made: in `reasons` give basis "test" and the label as the source; do not run them again.' : ''}`);
  if (hit) L.push(`- The hit's rule applies here too. By the test above ${hit === 'primes' ? 'the primes lead; the hit gets a clause' : 'the hit leads'}.`);
  return L.join('\n');
}
// The points its text must hold (rules-list.js, points): both primes with their points, and both plays' rolls that make a prime longer where they differ.
// A count that points to the other play says so: it belongs in what tempts.
function primePoints(names, n) {
  const at = (x) => (x.len ? `${x.len} in a row, ${x.who} ${x.lo} to ${x.lo + x.len - 1}` : 'no three in a row'), P = [], ag = pvAgainst(n);
  const one = (who, s) => { const [a, b] = n.map((x) => ({ ...x[s], who: 'its' })); return a.len === b.len && a.lo === b.lo ? `${who} holds ${at(a)}, after both plays` : `${who} holds ${at(a)} after ${names[0]}, and ${at(b)} after ${names[1]}`; };
  P.push(`Both primes: ${one('Blue', 'blue')}; ${one('White', 'white')}.`);
  for (const [who, s] of [['Blue', 'blue'], ['White', 'white']]) {
    const [a, b] = n.map((x) => x[s]); if (a.grow === b.grow || n.some((x) => x[s].len >= 6) || (who === 'White' && Math.abs(a.grow - b.grow) < PV_GROW)) continue;
    P.push(`${who}'s prime gets longer next turn, with ${who === 'Blue' ? 'White' : 'Blue'} standing still, on ${a.grow} of 36 rolls after ${names[0]} and on ${b.grow} after ${names[1]}: both counts, as the rolls that make the prime longer (not the rolls that make some new point).${ag.includes(`${who}'s growth`) ? ` This count points to ${names[1]}: it belongs in what tempts.` : ''}`);
  }
  return P;
}
// The rule's entry (rules-list.js): both sides primed after a compared play, and a count in which the plays differ
const PRIME_RULE = { name: 'prime', kind: 'checker', cards: { 'primevprime.md': { PRIMEVPRIME_RULES, PRIMEVPRIME_FACT } }, keeps: { prime: 'prime' }, failed: 'the prime against prime counts failed',
  fact: { of: PRIMEVPRIME_RULES, say: PRIMEVPRIME_FACT },
  fits: (c) => primeFits(c.best.b, c.cmp.b, c.g, c.opening),
  run: async (c, n) => {
    c.mark('engine: prime against prime (the trapped-checker test)');
    const names = [c.best.name, c.cmp.name], tests = primeChanges(c.best.b, c.cmp.b), { gap, rows, evaluated } = await pageTests(c, tests.filter(Boolean));
    const share = tests.map((t) => { const r = t && rows.find((y) => y.label === t.label); return r && r.share != null ? +r.share.toFixed(3) : null; });
    const hit = [c.x.tempo, c.x.blitz, c.x.doublehit].some((r) => r && !r.error) ? (share[0] != null && share[0] >= GAP_CAUSE && pvBetter(n) ? 'primes' : 'hit') : null, s = (x) => `${x.len} from ${x.lo}, grows ${x.grow}, spare ${x.spare}`;
    return { block: `${primeText(names, n, tests, rows, hit)}\n\n${PRIMEVPRIME_RULES}`, points: primePoints(names, n), words: 'prime against prime',
      rec: { prime: { plays: names, blue: n.map((x) => s(x.blue)), white: n.map((x) => s(x.white)), race: n.map((x) => x.lead), gap: +gap.toFixed(4), share_white: share[0], share_blue: share[1], word: pvWord(share[0]), leads: hit, evaluated, secs: c.secs() } } };
  } };
// ------------------------------------------------------------- (1 January 2027) the edge of a prime (rules/cards/primeedge.md): Robertie's goals for a priming battle
// A checker is held when the other side has made four or more of the six points in front of it; it stands on the edge when a number takes it past all of
// them (the study: reference/edge-of-prime/edge.py). Boards are Blue's (the side on roll): [0] White's bar, [25] Blue's bar, + Blue, - White.
const PRIMEEDGE_RULES = "# The edge of a prime: the rule (it applies to this decision: both sides hold a checker behind four or more of the six points in front of it, and the two plays differ in a checker freed or brought to the edge; the counts are above)\n- **Say what each play does for the held checkers,** with the counts: the checkers still held, and for each the numbers that leave from its point (\"from 22 a 6 leaves; from 23 none\").\n- **Robertie's goals for a priming battle, in his order, named once with the link:** free a checker (a 6 that runs buys several rolls before your own points must break); hit in the outfield; get to the edge of his prime; do what is hard first ([Robertie, \"Prime Versus Prime\"](https://thegammonpress.com/feb-15-2025-prime-versus-prime/)). Give only the goals the two plays differ in. Knocking a checker off the edge of your own prime is not given as a rule: count the shots it leaves.\n- **\"Do what is hard first\" by its count only:** cite it when the rolls that do the same job next turn, without a hit, are 11 or fewer (one number), and give the count. With more it is not cited; with 20 or more the job can wait: say so.\n- **A goal is a reason only by test:** the page's test (the blocking point opened or closed after both plays) says cause, part or small. Where the goal's play is the worse one, the goal goes under why it tempts, with what outweighs it: whose spare pips run out first, a hit in the outfield, an anchor broken.\n- **At the table:** which of my held checkers has a number that leaves; can the job be done next turn by more than one number; who has to break first.";
const PRIMEEDGE_FACT = "The edge of a prime's counts are in the data: the held checkers and the numbers that leave from each point must equal the data's; \"do what is hard first\" is cited only where the same job is done next turn, without a hit, by 11 rolls or fewer, with that count; a goal of the worse play is given as what tempts, not as a reason for the best one; knocking a checker off the edge is not given as a rule.";
const PE_HELD = 4, PE_HARD = 11, PE_WAITS = 20;
const peBlock = (b, p) => htUp(Math.max(p - 6, 1), p - 1).filter((q) => b[q] <= -2);
// The numbers that take a checker on p past every made point of the six in front of it
function peLeaves(b, p) { const w = peBlock(b, p), far = w.length ? Math.min(...w) : p; return [1, 2, 3, 4, 5, 6].filter((n) => p - n >= 1 && b[p - n] > -2 && (!w.length || p - n < far)); }
const peHeld = (b) => htUp(7, 25).filter((p) => b[p] > 0 && peBlock(b, p).length >= PE_HELD).map((p) => ({ p, n: b[p], made: peBlock(b, p).length, leaves: peLeaves(b, p) }));
const peN = (b) => peHeld(b).reduce((s, x) => s + x.n, 0), peStuck = (b) => peHeld(b).reduce((s, x) => s + (x.leaves.length ? 0 : x.n), 0);
const peBoth = (b) => peHeld(b).length > 0 && peHeld(flip(b)).length > 0;
// The job the plays differ in: { by: 0 the best play, 1 the other; what; done: (board) => is it done there too }, or null
function peJob(pre, A, B) {
  if (![pre, A, B].some(peBoth)) return null;
  for (const [by, X, Y] of [[0, A, B], [1, B, A]]) {
    const h = peN(Y), s = peStuck(Y);
    if (peN(X) < h) return { by, what: 'free', done: (b) => peN(b) < h };
    if (peN(X) === h && peStuck(X) < s) return { by, what: 'edge', done: (b) => peN(b) < h || (peN(b) === h && peStuck(b) < s) };
  }
  return null;
}
// The rolls of 36 that do it next turn after the other play, White standing still: with a hit allowed, and without one; and the number they all hold, if there is one (else 0)
async function peLater(b, done, g) {
  const n = await Promise.all(ROLLS21.map(async ([d1, d2]) => { const ms = (await job({ cmd: 'moves', board: b, d1, d2, g })).filter((m) => done(m.b)), w = d1 === d2 ? 1 : 2; return [ms.length ? w : 0, ms.some((m) => m.b[0] === b[0]) ? w : 0, d1, d2]; })), no = n.filter((x) => x[1]), q = [1, 2, 3, 4, 5, 6].find((k) => no.length && no.every((x) => x[2] === k || x[3] === k));
  return [...n.reduce((s, x) => [s[0] + x[0], s[1] + x[1]], [0, 0]), q || 0];
}
const peNums = (L) => (L.length ? `${L.length === 1 ? `a ${L[0]} leaves` : `${DH_LIST(L.map((n) => `a ${n}`))} leave`}` : 'no number leaves');
function peSay(b, who) { const H = peHeld(b); return H.length ? H.map((x) => `${x.n} on ${x.p === 25 ? 'the bar' : who ? `its ${x.p} point` : x.p} (${x.made} of the six points in front made; ${peNums(x.leaves)})`).join(', ') : 'none'; }
// From each of Blue's points in White's home board after a play, where White has made three or more of the six points in front, the numbers that leave;
// where none does and a White point stops the 6, that point
function peFrom(b) {
  return htUp(19, 24).reverse().filter((p) => b[p] > 0 && peBlock(b, p).length >= PE_HELD - 1).map((p) => { const L = peLeaves(b, p); return `from ${p} ${peNums(L)}${!L.includes(6) && b[p - 6] <= -2 ? ` (a 6 is blocked by White's ${25 - (p - 6)} point)` : ''}`; }).join('; ');
}
const PE_DOES = { free: 'frees a held checker', edge: 'brings a held checker to the edge' }, PE_LINK = '[Robertie, "Prime Versus Prime"](https://thegammonpress.com/feb-15-2025-prime-versus-prime/)';
const PRIMEEDGE_RULE = { name: 'primeedge', kind: 'checker', cards: { 'primeedge.md': { PRIMEEDGE_RULES, PRIMEEDGE_FACT } }, keeps: { primeedge: 'primeEdge' }, failed: 'the edge of a prime failed',
  fact: { of: PRIMEEDGE_RULES, say: PRIMEEDGE_FACT },
  fits: (c) => (c.opening ? null : peJob(c.pre, c.best.b, c.cmp.b)),
  run: async (c, jb) => {
    c.mark('engine: the edge of a prime');
    const pl = [c.best, c.cmp], X = pl[jb.by], Y = pl[1 - jb.by], [n, m, die] = await peLater(Y.b, jb.done, c.g), hard = m <= PE_HARD, six = wiSix(c.best.b, c.cmp.b), { rows } = six.length ? await pageTests(c, six) : { rows: [] };
    const hit = htUp(7, 18).filter((q) => c.pre[q] < 0 && c.best.b[q] > 0 && c.best.b[0] > c.pre[0]), same = (f) => { const [a, b] = pl.map((p) => f(p.b)); return a === b ? `after both plays: ${a}` : `after ${pl[0].name}: ${a}; after ${pl[1].name}: ${b}`; };
    const runs = [c.best.b, c.cmp.b].every((b) => pvRun(b, PV_COUNTED) && pvRun(flip(b), PV_COUNTED)), spare = runs ? (await Promise.all(pl.map((p) => pvCounts(p.b, c.g)))).map((x) => [x.blue.spare, x.white.spare]) : null;
    const open = rows.find((r) => r.label === (six.find((t) => t.six === 'open') || {}).label), word = open && !jb.by ? pvWord(open.share) : null;
    const L = ['# The edge of a prime (counted on the board after each play; a checker is held when White, or Blue, has made four or more of the six points in front of it)',
      `- Blue's held checkers, ${same((b) => peSay(b))}.`, `- White's held checkers (its own numbering), ${same((b) => peSay(flip(b), true))}.`,
      `- The difference: ${X.name} ${PE_DOES[jb.what]}. After ${Y.name} the same is done next turn, with White standing still, on ${n} of 36 rolls, on ${m} without hitting a White checker${hard ? ': one number, so it is hard ("do what is hard first" may be cited, with this count)' : m >= PE_WAITS ? ': the job can wait' : ': not "hard" in the sense of the rule'}.`,
      ...(hit.length && !(c.cmp.b[0] > c.pre[0]) ? [`- ${c.best.name} hits in the outfield (on Blue's ${hit.join(' and ')} point), ${c.cmp.name} hits nothing: that goal stands before the edge.`] : []),
      ...(spare ? [`- Spare pips before a side's own points must break: Blue ${spare[0][0]} and White ${spare[0][1]} after ${pl[0].name}; Blue ${spare[1][0]} and White ${spare[1][1]} after ${pl[1].name}.`] : []),
      `- The test of the blocking point: ${rows.length ? `${rows.map((r) => `"${r.label}": ${shareWords(r.share)}`).join('; ')}.${word ? ` So the number that leaves is ${word}.` : ''}` : 'none could be made (the plays do not leave a back checker on two points, one 6 blocked and the other open), so the goal is named and not called the cause.'}`,
      ...(jb.by ? [`- It is ${X.name}, the worse play, that does it: the goal is what tempts.`] : [])];
    const from = pl.map((p) => peFrom(p.b)), goal = { free: 'free a checker', edge: 'get to the edge of his prime' }[jb.what], P = [];
    if (from[0] !== from[1] && !(c.x.payNow && c.x.payNow.which)) P.push(`The numbers that leave: after ${pl[0].name} ${from[0] || 'no back checker is blocked any more'}; after ${pl[1].name} ${from[1] || 'no back checker is blocked any more'}.`);
    if (!jb.by) P.push(`${X.name} ${PE_DOES[jb.what]}: one of Robertie's goals for a priming battle, ${goal} (${PE_LINK}).${hard ? ` His "do what is hard first" holds too: after ${Y.name} only ${die ? `${die === 1 ? 'an ace' : `a ${die}`} does it next turn without a hit, ${m} of 36 rolls` : `${m} of 36 rolls do it next turn without a hit`}.` : ''}${word ? ` By the page's test of the blocking point this is ${word === 'small' || word === 'not a reason' ? 'no cause of the gap' : word}.` : ''}`);
    else P.push(`${X.name} ${PE_DOES[jb.what]}: one of Robertie's goals for a priming battle, ${goal} (${PE_LINK}). It belongs in why ${X.name} tempts, with what outweighs it${hit.length ? `: ${c.best.name} hits in the outfield, a goal he puts before the edge` : ''}.${m >= PE_WAITS ? ` The job can wait: ${m} of 36 rolls do it next turn without a hit.` : ''}`);
    return { block: `${L.join('\n')}\n\n${PRIMEEDGE_RULES}`, points: P, words: 'the edge of a prime',
      rec: { primeedge: { plays: pl.map((p) => p.name), by: X.name, what: jb.what, later: n, later_no_hit: m, test: word, made: rows.length, secs: c.secs() } } };
  } };
// ------------------------------------------------------------- (1 January 2027) the what-ifs the page makes for every checker play (rules/cards/whatif.md)
// What a writer used to look for with `variants`, one call after another: the two plays taken apart, and the same small change after both plays, each
// changing one thing. Boards are Blue's (the side on roll): [0] White's bar, [25] Blue's bar, + Blue, - White. The helpers ht... are the hit tests' (rule-doublehit.js).
const WHATIF_RULES = "# Reading the what-ifs: the rule\n- **A change that takes half the gap or more names what the best play rests on:** say it as a condition (\"right only while White's 8 point blocks the 6\"), several of them in one bullet, none as the cause alone; where the best play only stays better by less, \"by this much\". It is a condition of the position, the same after both plays: never write that this point or checker carries the gap, or is what one play has over the other. Then say what it does on the board, with a count from the tables.\n- **A change after which the gap stays rules that feature out:** it is no reason, and is named only where a player would think of it.\n- **The plays taken apart** say which half of the roll carries the gap: argue that half, and give the other a clause.\n- Don't list the tests in the text and don't run them again: in `reasons` give basis \"test\" and the label as the source.";
// ---- the two plays taken apart, from the two end positions (6/1 is 5/1 with the ace played 6/5)
// One checker moved by one die: the board after it, or null. f, t: points, 25 Blue's bar, t 0 borne off (not tracked on the board).
function wiStep(b, [f, t]) {
  if (b[f] < 1 || (b[25] && f !== 25) || (t > 0 && b[t] <= -2)) return null;
  const x = b.slice(); x[f]--; if (t > 0) { if (x[t] === -1) { x[t] = 0; x[0]++; } x[t]++; } return x;
}
// Every way to play the roll, one die after the other, that ends in the board `end`: lists of steps [from, to], each list once whatever its order.
function wiWays(pre, end, d1, d2) {
  const out = new Map(), want = end.join(), orders = d1 === d2 ? [[d1, d1, d1, d1]] : [[d1, d2], [d2, d1]];
  const go = (b, dice, steps) => {
    if (b.join() === want) { const s = steps.slice().sort((x, y) => y[0] - x[0] || y[1] - x[1]); out.set(s.join(';'), s); }
    if (!dice.length || out.size > 60) return;
    for (let f = b[25] ? 25 : 24; f >= 1; f--) { if (b[f] < 1) continue; const s = [f, Math.max(0, f - dice[0])], x = wiStep(b, s); if (x) go(x, dice.slice(1), [...steps, s]); }
  };
  for (const o of orders) go(pre, o, []);
  return [...out.values()];
}
const wiName = (pre, s) => s.map(([f, t]) => `${f === 25 ? 'bar' : f}/${t || 'off'}${t && pre[t] === -1 ? '*' : ''}`).join(' ');
// What the plays differ in: { a, b }, the steps of each that the other has not, the fewest there can be; null where that is more than two each.
function wiApart(pre, A, B, d1, d2) {
  let best = null; const key = (s) => s.join();
  for (const x of wiWays(pre, A, d1, d2)) for (const y of wiWays(pre, B, d1, d2)) {
    const b = y.slice(), a = x.filter((s) => { const i = b.findIndex((q) => key(q) === key(s)); if (i < 0) return true; b.splice(i, 1); return false; });
    if (!a.length || a.length !== b.length || a.length > 2) continue;
    const far = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]), two = a.length === 2, cross = two && far(a[0], b[1]) + far(a[1], b[0]) < far(a[0], b[0]) + far(a[1], b[1]);
    const c = { a, b: cross ? [b[1], b[0]] : b, n: a.length, far: 0 }; c.far = c.a.reduce((s, q, i) => s + far(q, c.b[i]), 0);
    if (!best || c.n < best.n || (c.n === best.n && c.far < best.far)) best = { ...c, same: x.filter((s) => !a.includes(s)) };
  }
  return best;
}
// The halves crossed: two positions, each with one half of each play; null for one that can't be set up (a half that needs the other first, a closed point).
function wiCross(pre, w) {
  const put = (s1, s2) => { for (const L of [[s1, s2], [s2, s1]]) { const x = wiStep(pre, L[0]), y = x && wiStep(x, L[1]); if (y) return w.same.reduce((z, s) => z && wiStep(z, s), y); } return null; };
  return [put(w.a[0], w.b[1]), put(w.b[0], w.a[1])];
}
function wiPart(s) {
  return s >= 1.1 ? 'more than the whole gap' : s >= 0.9 ? 'all of the gap' : s >= 2 / 3 ? 'most of the gap' : s > 0.55 ? 'the larger part of the gap' : s >= 0.45 ? 'about half the gap' : s >= GAP_PART ? 'the smaller part of the gap' : s > -0.1 ? 'little or nothing of the gap' : 'nothing: by itself it is a little worse';
}
const WI_HALF = 0.6;          // the half that carries the gap: this share or more, the mean of the two ways
const WI_DIE = ['', 'ace', '2', '3', '4', '5', '6'];
// The lines and the points about it, and its rows among the page's tests. lev: the tests' level (testLevel)
async function wiHalves(c, lev) {
  const [d1, d2] = S.pos.dice, pre = c.pre, w = wiApart(pre, c.best.b, c.cmp.b, d1, d2); if (!w) return null;
  const nm = (s) => wiName(pre, [s]), die = ([f, t]) => (t ? f - t : 0);
  if (w.n === 1) {
    const d = die(w.a[0]) || die(w.b[0]), one = d1 === d2 ? 'one checker' : `the ${WI_DIE[d]}`;
    const s = `The two plays differ in ${one} only: ${nm(w.a[0])} in ${c.best.name}, ${nm(w.b[0])} in ${c.cmp.name}${w.same.length ? `; the rest (${wiName(pre, w.same)}) is played alike` : ''}.`;
    const plain = [c.best.name, c.cmp.name].every((p, i) => p.split(' ').includes(nm([w.a, w.b][i][0])));      // (the notation shows it already)
    return { line: `- ${s}`, points: plain ? [] : [s], rec: { n: 1 } };
  }
  const M = wiCross(pre, w), ok = M.filter(Boolean); if (ok.length < 2) return { line: `- Taken apart: ${nm(w.a[0])} against ${nm(w.b[0])}, and ${nm(w.a[1])} against ${nm(w.b[1])}. One half needs the other first, so they can't be crossed.`, points: [], rec: { n: 2, made: 0 } };
  const { cubes } = await valuesKnown([c.best.b, c.cmp.b, ...ok], c.g, lev.known, lev.ply), v = cubes.map((x) => -x.equity_nd), at = [v[2], v[3]], G = v[0] - v[1];
  if (Math.abs(G) < GAP_MIN) return null;
  // the first half's share of the gap, each way it can be crossed: put into the other play, and taken out of the best one. A half carries the gap only where
  // both ways say so; where they don't agree the halves work together (two hits: each is worth little without the other)
  const ways = [(at[0] - v[1]) / G, (v[0] - at[1]) / G], s1 = (ways[0] + ways[1]) / 2, sh = [s1, 1 - s1];
  const lab = [0, 1].map((i) => `${nm(w.a[i])} in place of ${nm(w.b[i])}`), top = sh[0] >= sh[1] ? 0 : 1, low = Math.min(...ways.map((x) => (top ? 1 - x : x))), one = sh[top] >= WI_HALF && low >= GAP_PART;
  lab.forEach((label, i) => { c.x.pageTests = [...(c.x.pageTests || []), { after: c.best.name, versus: c.cmp.name, label, kind: 'share', gap_unchanged: G, gap: G * (1 - sh[i]), share: one || sh[i] < GAP_PART ? sh[i] : Math.min(sh[i], GAP_CAUSE - 0.01), page: true }]; });
  const line = `- The two plays taken apart and crossed (one half of each put together; as what-ifs, not always plays of this roll): ${one || low >= GAP_PART ? `"${lab[0]}" carries ${wiPart(sh[0])}, "${lab[1]}" ${wiPart(sh[1])}.` : `the halves "${lab[0]}" and "${lab[1]}" do not come apart: each is worth little without the other. Argue them together.`}`;
  const points = one && !doublehitFits(c.pre, c.best.b, c.cmp.b, c.opening) ? [`By the page's test ${lab[top]} carries ${wiPart(sh[top])}; ${lab[1 - top]} carries ${wiPart(sh[1 - top])}. So the bullets argue the first, and say what ${nm(w.a[top])} does there that ${nm(w.b[top])} doesn't.`] : [];
  return { line, points, rec: { n: 2, made: 2, share: +sh[0].toFixed(3), low: +low.toFixed(3), half: lab[0] } };
}
// ---- the same small change after both plays. Each: { label, holds, change } or { label, holds, g } (another cube or rule: the boards as they are)
// The side whose view A and B are: its best home point opened, its two checkers on the nearest point it holds after both plays.
function wiOpenHome(A, B) {
  const q = [5, 4, 3, 2, 6, 1].find((k) => A[k] === 2 && B[k] === 2), to = q && [...htUp(q + 1, 13), ...htUp(1, q - 1).reverse()].find((k) => htHeld(A, B, k));
  return to ? { q, to, change: htMove([[q, to], [q, to]]) } : null;
}
// The back checkers of that side (on the other side's home points), the same after both plays, three at most, out on its midpoint or the nearest
// outfield point where the other side has none.
function wiBackOut(A, B) {
  const at = htUp(19, 24).filter((q) => A[q] > 0 || B[q] > 0), n = at.reduce((s, q) => s + Math.max(0, A[q]), 0);
  if (!n || n > 3 || A[25] || B[25] || at.some((q) => A[q] !== B[q])) return null;
  const to = [13, 14, 12, 15, 11].find((q) => A[q] >= 0 && B[q] >= 0 && (n > 1 || htHeld(A, B, q))); if (!to) return null;
  return { n, to, change: (b) => { for (const q of at) { b[to] += Math.max(0, b[q]); b[q] = 0; } return b; } };
}
// The 6 of a back checker that one play leaves on another point than the other play does: White's point six pips in front of the one, which the other
// does not meet, opened for both; and closed for the other instead.
function wiSix(A, B) {
  const a = htUp(19, 24).find((q) => A[q] > Math.max(0, B[q])), b = htUp(19, 24).find((q) => B[q] > Math.max(0, A[q])); if (!a || !b || a === b) return [];
  const t = [a - 6, b - 6], shut = t.filter((q) => A[q] <= -2 && B[q] <= -2), open = t.filter((q) => A[q] > -2 && B[q] > -2); if (shut.length !== 1 || open.length !== 1) return [];
  const w = shut[0], n = -Math.max(A[w], B[w]), m = Math.min(a, b) - 6, clear = (q) => q > 0 && A[q] === 0 && B[q] === 0, to = [m - 1, m - 2, m - 3].find(clear), from = (x) => x + 6, out = [];
  const mv = (q) => (x) => { const k = x[w]; x[w] = 0; x[q] += k; return x; };
  if (n && to) out.push({ label: `White's ${25 - w} point opened, its checkers on its ${25 - to} point: a 6 then leaves from ${from(w)} and from ${from(open[0])}`, holds: `White's ${25 - w} point blocks the 6 from ${from(w)} and not from ${from(open[0])}`, change: mv(to), six: 'open', then: `with White's ${25 - w} point out of the way of both 6s` });
  if (n && clear(open[0])) out.push({ label: `White's ${25 - w} point on its ${25 - open[0]} point instead: a 6 then leaves from ${from(w)}, not from ${from(open[0])}`, holds: `a 6 leaves from ${from(open[0])} and not from ${from(w)}`, change: mv(open[0]), six: 'shut', then: `with a 6 leaving from ${from(w)} and not from ${from(open[0])}` });
  return out;
}
// Where pay now or pay later fits (the user's three, 31 December 2026; the third is wiSix): Blue given one spare move; White's free checker already round.
function wiWait(A, B) {
  const out = [], p = [1, 2, 3].find((q) => { const n = htLow(A, B, q); return n >= 1 && (n === 1 || n > 2 || (!A[0] && !B[0] && htUp(1, q - 1).every((k) => A[k] >= 0 && B[k] >= 0))); }), to = [8, 7, 6].find((q) => htHeld(A, B, q));
  if (p && to) out.push({ label: `Blue given one spare move more: a checker from its ${p} point on its ${to} point`, holds: 'Blue has no spare move to wait with', change: htMove([[p, to]]), then: 'with one spare move more for Blue' });
  const f = htUp(7, 15).find((q) => A[q] === -1 && B[q] === -1), t = f && [16, 17, 18, 15, 14].find((q) => q > f && A[q] <= 0 && B[q] <= 0);
  if (t) out.push({ label: `White's free checker already round, from Blue's ${f} point on White's ${25 - t} point`, holds: `White's free checker is still on Blue's ${f} point`, change: (x) => { x[f]++; x[t]--; return x; }, then: `with White's free checker already round on its own side of the board` });
  return out;
}
function wiTests(c) {
  const A = c.best.b, B = c.cmp.b, a = flip(A), b = flip(B), T = [], add = (label, holds, change) => T.push({ label, holds, change }), g = c.g, game = S.pos.game;
  const hp = htHomePoint(A, B), wp = htHomePoint(a, b), ho = wiOpenHome(A, B), wo = wiOpenHome(a, b), out = wiBackOut(A, B), wout = wiBackOut(a, b), two = (f) => (x) => flip(f(flip(x))), s = (n) => (n > 1 ? 's' : '');
  if (c.x.payNow && !c.x.payNow.error) T.push(...wiWait(A, B));
  T.push(...wiSix(A, B));
  if (hp && hp.q > 1) add(`Blue's ${hp.q} point made, ${hp.with}`, `Blue's ${hp.q} point is not made`, hp.change);
  if (ho) add(`Blue's ${ho.q} point opened, its checkers on its ${ho.to} point`, `Blue holds its ${ho.q} point`, ho.change);
  if (wp && wp.q > 1) add(`White's ${wp.q} point made, ${wp.with}`, `White's ${wp.q} point is not made`, two(wp.change));
  if (wo) add(`White's ${wo.q} point opened, its checkers on its ${wo.to} point`, `White holds its ${wo.q} point`, two(wo.change));
  if (out) add(`Blue's back checker${s(out.n)} out of White's home board, on its ${out.to} point (this also changes the race)`, `Blue's back checker${s(out.n)} ${out.n > 1 ? 'are' : 'is'} still in White's home board`, out.change);
  if (wout) add(`White's back checker${s(wout.n)} out of Blue's home board, on its ${wout.to} point (this also changes the race)`, `White's back checker${s(wout.n)} ${wout.n > 1 ? 'are' : 'is'} still in Blue's home board`, two(wout.change));
  if (g.co !== 2 && !(game.type === 'match' && game.crawford)) T.push({ label: 'White owning the cube', holds: g.co === 1 ? 'Blue owns the cube' : 'Blue can double', g: { ...g, co: 2 } });
  return T;
}
// The point about the tests that belong to this decision alone (the 6 of a back checker, pay now or pay later): what turns when each is changed.
function wiOwn(c, tests, rows) {
  const all = tests.filter((t) => t.then).map((t) => ({ t, s: (rows.find((r) => r.label === t.label) || {}).share })).filter((x) => x.s != null && x.s >= GAP_CAUSE), big = all.filter((x) => x.t.six !== 'shut' || !all.some((y) => y.t.six === 'open'));      // (the 6 opened and the 6 closed say one thing)
  if (!big.length) return [];
  const say = (s) => (s >= 1.1 ? `${c.cmp.name} is right` : s >= 0.9 ? 'the two plays are about equal' : 'half the gap or more is gone');
  return [`In one bullet, by the page's tests: ${c.best.name} is right only while ${DH_LIST(big.map((x) => x.t.holds))}. ${big.map((x, i) => `${i ? x.t.then : x.t.then[0].toUpperCase() + x.t.then.slice(1)} ${say(x.s)}`).join('; ')}.`];
}
// (the user, 31 December 2026: the cheap form) Both compared plays hit loose, and a play that doesn't hit is within 0.10 of the best: the writer answers in one
// bullet why not, with White's replies counted after that play; with it, when the hit is right against it (the hit's tests, at 3-ply).
const WI_QUIET = 0.10;
async function wiQuiet(c) {
  if (!tpLoose(c.pre, c.best.b) || !tpLoose(c.pre, c.cmp.b)) return null;
  const L = (c.top || []).filter((p) => p !== c.best && p.err <= WI_QUIET && !tpHits(c.pre, p.b)).slice(0, 2); if (!L.length) return null;
  const q = L[0], tests = hitTests(c.best.b, q.b, null), at = tests.map((t) => [t, t.change(c.best.b.slice(), 0), t.change(q.b.slice(), 1)]).filter((x) => x[1] && x[2]);
  const { cubes } = await valuesKnown([c.best.b, q.b, ...at.flatMap((x) => [x[1], x[2]])], c.g, c.known), v = cubes.map((x) => -x.equity_nd), G = v[0] - v[1];
  const big = at.filter((x, i) => { const s = gapShare(G, v[2 + 2 * i] - v[3 + 2 * i]); return s != null && s >= GAP_CAUSE; }).map((x) => x[0].holds);
  // White's replies after each, made here and kept: `compare_plays` finds them ready
  const rows = async (p) => { if (!c.rows3.has(p.name)) c.rows3.set(p.name, await replyRows3(p.b, c.g)); return c.rows3.get(p.name); }, hits = (r) => r.hits.length > 0, R = await Promise.all([c.best, ...L].map(rows)), n = (i, f) => tpRolls(R[i], f).n;
  const key = (p) => (r) => hits(r) || tpRowExtras(p.b, r).makes.some((k) => TP_KEY_WHITE.includes(k));
  const why = `${L.map((p, i) => `${p.name} (costs ${p.err.toFixed(3)}): White's best reply hits on ${n(i + 1, hits)} of 36 rolls, and hits or makes a key point or an anchor on ${n(i + 1, key(p))}`).join('; ')}. After ${c.best.name} it hits on ${n(0, hits)}, does one or the other on ${n(0, key(c.best))} and dances on ${n(0, (r) => r.dance)}: say which of these separates the plays.`;
  return { play: q.name, points: [`Both compared plays hit, so one bullet answers why not a play that doesn't, with these counts: ${why}${big.length ? ` By the page's tests the hit is better than ${q.name} only while ${DH_LIST(big)}.` : ''}`] };
}
// The block: what takes the gap away, in full; what leaves it, in one line.
function wiText(c, lev, halves, tests, rows) {
  const at = (t) => rows.find((r) => r.label === t.label), big = tests.filter((t) => at(t) && at(t).share >= GAP_PART), small = tests.filter((t) => at(t) && at(t).share != null && at(t).share < GAP_PART), cond = tests.some((t) => t.then && at(t) && at(t).share >= GAP_CAUSE) ? [] : tests.filter((t) => at(t) && at(t).share >= GAP_CAUSE);      // (where a test of this decision's own says it, a point of the text does)
  return ['# The what-ifs the page made (the same small change after both plays, each changing one thing; what becomes of the gap between '
      + `${c.best.name} and ${c.cmp.name}, White on roll, ${lev.ply}-ply${lev.ply > VARIANTS_PLY ? `: at ${VARIANTS_PLY}-ply the two plays are too close for a test, so these, and your own \`variants\`, are at ${lev.ply}-ply` : ''})`,
    ...(halves ? [halves.line] : []), ...big.map((t) => `- ${t.label}: ${shareWords(at(t).share)}.`),
    ...(small.length ? [`- The gap stays, or nearly, with each of these, so none is a reason: ${small.map((t) => t.label).join('; ')}.`] : []),
    ...(cond.length > 1 ? [`- So ${c.best.name} is right, by this much, only while ${DH_LIST(cond.map((t) => t.holds))}: conditions, all together, none of them the cause alone.`] : [])].join('\n');
}
// The rule's entry (rules-list.js): every checker play with contact, not on turns 1 and 2, where the plays are far enough apart for a test at the tests' level
const WHATIF_RULE = { name: 'whatif', kind: 'checker', cards: { 'whatif.md': { WHATIF_RULES } }, keeps: { whatif: 'whatif' }, failed: 'the what-ifs failed',
  fits: (c) => !c.opening && !isRace(c.pre) && !isRace(c.best.b) && !isRace(c.cmp.b),
  run: async (c) => {
    c.mark('engine: the what-ifs'); c.step('Deep pass: the what-ifs…');
    const quiet = await wiQuiet(c), lev = await testLevel(c), t0 = (c.x.pageTests || []).length, halves = await wiHalves(c, lev); if (lev.gap < GAP_MIN) return (halves || quiet) && { block: `# The what-ifs the page made\n${halves ? `${halves.line}\n` : ''}- None: at ${lev.ply}-ply ${c.best.name} is not far enough ahead of ${c.cmp.name} for a test to show a cause.`, points: [...(halves ? halves.points : []), ...(quiet ? quiet.points : [])], rec: { whatif: { ply: lev.ply, gap: +lev.gap.toFixed(4), made: 0, secs: c.secs() } }, words: '' };
    const had = new Set((c.x.pageTests || []).map((r) => r.label)), tests = wiTests(c).filter((t) => t.then || !had.has(t.label)), { rows, evaluated } = await pageTests(c, tests), big = rows.filter((r) => r.share >= GAP_CAUSE);
    return { block: `${wiText(c, lev, halves, tests, rows)}\n\n${WHATIF_RULES}`, points: [...(halves ? halves.points : []), ...wiOwn(c, tests, rows), ...(quiet ? quiet.points : [])], words: `the what-ifs${lev.ply > VARIANTS_PLY ? ` at ${lev.ply}-ply` : ''}`,
      rec: { whatif: { ply: lev.ply, gap: +lev.gap.toFixed(4), made: (c.x.pageTests || []).length - t0, big: big.map((r) => `${r.label.slice(0, 60)} ${r.share.toFixed(2)}`).join(' | '), ...(halves ? { halves: halves.rec.share != null ? `${halves.rec.half} ${halves.rec.share}` : `${halves.rec.n}` } : {}), evaluated, ...(quiet ? { quiet: quiet.play } : {}), secs: c.secs() } } };
  } };
// ---- (the rules build) Both sides of a cube decision (rules/cards/cubesides.md; R1's notes of 17 December 2026): the block
// on every cube decision's deep calls; in a money game with the Jacoby rule, the cube in the centre and doubling right, the
// Jacoby-off verdict tooGoodFacts works out (jo) as one fact line.
const CUBESIDES_RULES = "# Both sides of the cube decision: the rule (it applies to every cube decision; the facts are above)\n- **A cube decision is two decisions, the doubler's and the receiver's**. Whichever side the user is on, the text gives each side's right action with its reason: one bullet for the doubler (no double, double, or too good) and one for the receiver (take, pass or beaver), each labelled with its claim (\"**White takes: Blue's hits still leave White a take**\").\n- **The receiver's reasons** come from the counts above: the doubler's market losers, the receiver's counterplay (entering numbers, return shots, an anchor), the race, who wins the gammons, and who owns the cube after a take.\n- **When the doubler is past the take,** give both the market losers (why double now) and cash or play on (why not too good). With the Jacoby rule and the cube in the centre, cash or play on is one line: the doubler can't be too good from the centre, because an undoubled gammon counts as a single game; then the verdict with the Jacoby rule off, in words.\n- **The figures:** verdicts, costs and counts of rolls; never a percentage, a take point or a winning chance.";
function csText(jo) {
  const L = ["# Both sides of the cube decision (the cube rule for both sides; the doubler's and the receiver's reasons are in the Cube section above)"];
  if (jo) L.push(`- With the Jacoby rule, an undoubled gammon counts as a single game, so the doubler can't be too good from the centre; with the rule off (${TOOGOOD_PLY}-ply): ${jo.verdict} (equities for checking only, not for the text: ${JSON.stringify(jo.check)}).`);
  return L.join('\n');
}
// The rule's entry (rules-list.js): every cube decision, before the other rules' blocks; in the timing record only where the Jacoby line is given
const CUBESIDES_RULE = { name: 'cubesides', kind: 'cube', cards: { 'cubesides.md': { CUBESIDES_RULES } }, keeps: { cubesides: 'cubesides' }, failed: 'both sides of the cube failed', stands: 'first',
  fits: () => true,
  run: async (c) => ({ block: `${csText(c.jo || null)}\n\n${CUBESIDES_RULES}`, words: c.jo && !c.x.toogood ? 'both sides of the cube (the Jacoby-off verdict)' : '', rec: { cubesides: c.jo ? { jacoby_off: c.jo.verdict } : null } }) };
// ---- (step 7.3c, rule 6) A back game in prospect (rules/cards/backgame-prospect.md; flaw report 6). bgProspect(b) is the
// toolkit's prospect_facts(b), key for key (tests/analyzer/backgame/test_parity.py): for the side S positive in b (its own
// numbering; the leader negative), not already in a back game, trailing in the race, with (a) five or more checkers back
// (on the bar or in the leader's home board) or (b) one point held there and at least one more checker there, on another
// point (a blot).
function bgProspect(b) {
  if (backGame(b)) return null;
  let pips = 25 * b[25], lpips = 25 * b[0];
  for (let p = 1; p <= 24; p++) { if (b[p] > 0) pips += p * b[p]; else if (b[p] < 0) lpips += (25 - p) * -b[p]; }
  const deficit = pips - lpips; if (deficit <= 0) return null;
  const held = [], blotsBack = []; let there = 0;
  for (let p = 24; p > 18; p--) { if (b[p] >= 2) held.push(25 - p); if (b[p] === 1) blotsBack.push(25 - p); if (b[p] > 0) there += b[p]; }
  const back = there + b[25], a = back >= 5, bb = held.length === 1 && blotsBack.length >= 1;
  if (!a && !bb) return null;
  const out = []; for (let p = 18; p >= 7; p--) if (b[p] === 1) out.push(p);
  const hits = out.map((q) => ({ sent_back: [q], adds: 25 - q, deficit: deficit + 25 - q }));
  out.forEach((q1, i) => out.slice(i + 1).forEach((q2) => hits.push({ sent_back: [q1, q2], adds: 50 - q1 - q2, deficit: deficit + 50 - q1 - q2 })));
  const home = []; for (let p = 1; p <= 6; p++) if (b[p] >= 2) home.push(p);
  const beyond = Math.max(0, back - 4), weak = home.length < 3, k = beyond + (weak ? 1 : 0), could = [];
  if (held.length === 1) for (let x = 1; x <= 6; x++) {
    if (x === held[0]) continue;
    const name = `${Math.min(held[0], x)}-${Math.max(held[0], x)}`, pub = Object.prototype.hasOwnProperty.call(BG_MIN_DEFICIT, name) ? BG_MIN_DEFICIT[name] : null;
    if (pub == null && !blotsBack.includes(x)) continue;
    could.push({ formation: name, published_minimum_deficit: pub, with_the_raise: pub == null ? null : [pub + 10 * k, pub + 15 * k], blot_there: blotsBack.includes(x) });
  }
  return { trigger: a && bb ? 'a and b' : a ? 'a' : 'b', checkers_back: back, points_held: held, blots_back: blotsBack, outfield_blots: out,
    pips, leader_pips: lpips, deficit, after_hits: hits, could_become: could, checkers_beyond_four: beyond, weak_home_board: weak, home_points: home };
}
// `back_game_prospect` for a board from Blue's side (Blue positive): { blue, white } with the side(s) in prospect, or null
function prospectData(b) {
  const out = {};
  for (const [k, bb, who, lead] of [['blue', b, 'Blue', 'White'], ['white', flip(b), 'White', 'Blue']]) {
    const f = bgProspect(bb); if (!f) continue;
    out[k] = { ...f, side: who, leader: lead, points_held_are_points_of: lead, points_held_on_the_board: f.points_held.map((a) => (k === 'blue' ? 25 - a : a)),
      outfield_blots_on_the_board: f.outfield_blots.map((q) => (k === 'blue' ? q : 25 - q)) };
  }
  return out.blue || out.white ? out : null;
}
// The decline test (flaw report 6; the toolkit's decline_test, figure for figure): after Blue's play, for each White roll on
// which some play hits a Blue outfield blot (Blue's 7 to 18 points), White's best hitting play against its best play that
// hits nothing: the top 3 of each in the 1-ply order, each valued at 3-ply (Blue then on roll), White's equity.
const DECLINE_PLY = 3;
async function declineTest(after, g) {
  const opp = flip(after), wg = { ...g, co: g.co === 1 ? 2 : g.co === 2 ? 1 : 0, a1: g.a2, a2: g.a1 };
  const outQ = []; for (let q = 7; q <= 18; q++) if (opp[q] === -1) outQ.push(q);        // White's numbering
  if (!outQ.length) return null;
  const rows = [], t0 = performance.now();
  for (let a = 1; a <= 6; a++) for (let c = a; c <= 6; c++) {
    const ms = await job({ cmd: 'moves', board: opp, d1: a, d2: c, g: wg });
    const hitN = (m) => (m.b[0] > opp[0] ? outQ.filter((q) => m.b[q] !== -1).length : 0);
    const H = ms.filter((m) => hitN(m) > 0), Q = ms.filter((m) => m.b[0] === opp[0]);
    if (!H.length) continue;
    const pick = [...H.slice(0, 3), ...Q.slice(0, 3)];
    const ev = await Promise.all(pick.map((m) => job({ cmd: 'eval', board: opp, cand: m.b, ply: DECLINE_PLY, g: wg })));
    const val = pick.map((m, i) => ({ name: m.name, e: ev[i].e }));
    const best = (L) => L.reduce((x, y) => (y.e > x.e ? y : x), L[0]);
    const h = best(val.slice(0, Math.min(3, H.length))), q = Q.length ? best(val.slice(Math.min(3, H.length))) : null;
    rows.push({ roll: `${c}-${a}`, w: a === c ? 1 : 2, hit: h, quiet: q, margin: q ? h.e - q.e : null, two: H.some((m) => hitN(m) >= 2) });
  }
  const n = (f) => rows.filter(f).reduce((s, r) => s + r.w, 0), hr = rows.filter((r) => r.margin != null);
  const avg = hr.length ? hr.reduce((s, r) => s + r.w * r.margin, 0) / hr.reduce((s, r) => s + r.w, 0) : null;
  return { blots: outQ.map((q) => 25 - q), rolls: n(() => true), hitting_better: n((r) => r.margin == null || r.margin > 0), declining_better: n((r) => r.margin != null && r.margin <= 0),
    forced: n((r) => r.margin == null), two: rows.filter((r) => r.two).map((r) => r.roll), two_n: n((r) => r.two), average_margin: avg, rows, secs: Math.round(performance.now() - t0) / 1000 };
}
const marginWords = (m) => (m == null ? 'not measured' : Math.abs(m) < 0.05 ? 'small' : Math.abs(m) < 0.15 ? 'clear' : 'large');
// (step 7.4a) the facts as the writer gets them: without the fields no instruction uses (trigger, side, leader,
// points_held_are_points_of, and the points in the board's numbering) and without a formation's empty figures; the facts
// themselves (bgProspect, prospectData, the toolkit's prospect_facts) are unchanged
const BP_HIDDEN = ['trigger', 'side', 'leader', 'points_held_are_points_of', 'points_held_on_the_board', 'outfield_blots_on_the_board'];
const bpShown = (pd) => Object.fromEntries(Object.entries(pd).map(([sd, v]) => [sd, Object.fromEntries(Object.entries(v).filter(([k2]) => !BP_HIDDEN.includes(k2))
  .map(([k2, x]) => [k2, k2 === 'could_become' ? x.map((f) => Object.fromEntries(Object.entries(f).filter(([, y]) => y != null))) : x]))]));
function bpText(names, pd, dec) {
  const L = ['# Back game in prospect (rule 6; bgx.py backgame and bgx.py decline in the project)',
    'back_game_prospect after each compared play, counted from the board (points_held and blots_back in the leader\'s numbering, outfield_blots in the side\'s own; after_hits: the deficit if those outfield blots are hit; could_become: the formations one more point there makes, with the published least deficit and the raise):'];
  names.forEach((n, i) => L.push(`${n}: ${pd[i] ? JSON.stringify({ back_game_prospect: bpShown(pd[i]) }) : 'no back game in prospect for either side'}`));
  names.forEach((n, i) => {
    const d = dec[i]; if (!d) return;
    if (d.error) { L.push(`- The decline test after ${n} failed (${d.error}).`); return; }
    const rl = (f) => d.rows.filter(f).map((r) => r.roll);
    L.push(`- The decline test after ${n} (White's rolls that hit Blue's blot on its ${d.blots.join(' or ')} point${d.blots.length > 1 ? 's' : ''}: its best hitting play against its best play that hits nothing, at ${DECLINE_PLY}-ply), rolls of 36: White can hit on ${d.rolls}; hitting is better on ${d.hitting_better}${d.forced ? ` (${d.forced} of them with no play that hits nothing)` : ''}, declining on ${d.declining_better}${d.declining_better ? ` (${rl((r) => r.margin != null && r.margin <= 0).join(', ')})` : ''}; on average hitting is better by a ${marginWords(d.average_margin)} margin${d.average_margin == null ? '' : ` (${d.average_margin.toFixed(3)} in White's equity, for checking only)`}. A play hits both blots on ${d.two_n}${d.two.length ? ` (${d.two.join(', ')})` : ''}.`);
  });
  return L.join('\n');
}
const BG_PROSPECT_RULES = "# A back game in prospect: the rule (it applies here: a side trails with five or more checkers back, or one point and a blot in the other home board; the facts and the decline test are above)\n- **Could a side be playing toward a back game?** (flaw report 6, the user's of 2026-12-05) With many checkers back, being hit may help its timing. Name the idea where it bears on the play; don't judge the plays by shots and hits alone.\n- **Timing first:** the deficit after the play and after the likely hits (after_hits), against the published figure with the raise (could_become). Below the raised figure, a hit leaves the side short of timing; well above it, timed.\n- **Does White want to hit?** Give the decline test's count in the bullet it supports, its margin in words; if hitting is better on nearly every roll, White is not helping Blue's back game.\n- **Does being hit help?** Only a test says so: the free hit (`variants` with `versus`, the outfield blot put on the bar after both plays) and, for timing, a short ladder (spares moved to make the deficit smaller and larger), declared with `reasons`. Without it, say that whether a hit helps was not tested.\n- **At the table:** before welcoming a hit for timing, count the deficit against the published figure plus 10 to 15 for each checker beyond four.\n- **Sources**, to name an idea, not to quote: [backgammon101, \"Doubling in backgames\"](https://backgammon101.com/doubling-in-backgames/); [Robertie, \"Backgame Timing\"](https://thegammonpress.com/mar-15-2022-backgame-timing/); [Ortega, \"The Back Game\"](https://bkgm.com/articles/Ortega/TheBackgame/); [Woolsey, \"Anatomy of a Backgame\"](https://bkgm.com/articles/GOL/Mar00/back.html); [Goldfarb, \"Backbreakers\"](https://bkgm.com/articles/Goldfarb/Backgames-Backbreakers/index.html); [Olsen, \"Holding Games & Back Games\"](https://www.backgammongalaxy.com/holding-games-and-back-games).";
// The rule's entry (rules-list.js): board facts after each compared play, then the decline test where Blue is in prospect with an outfield blot
// (the worker's moves and eval jobs)
const PROSPECT_RULE = { name: 'prospect', kind: 'checker', cards: { 'backgame-prospect.md': { BG_PROSPECT_RULES } }, keeps: { prospect: 'prospect' }, failed: 'the back game in prospect failed',
  fits: (c) => { const pds = c.opening ? [] : [c.best, c.cmp].map((p) => prospectData(p.b)); return pds.some(Boolean) && pds; },
  run: async (c, pds) => {
    c.mark('engine: back game in prospect (the decline test)'); c.step('Deep pass: a back game in prospect, the decline test…');
    const pl = [c.best, c.cmp], names = pl.map((p) => p.name), dec = [];
    for (const [i, p] of pl.entries()) {
      if (!(pds[i] && pds[i].blue && pds[i].blue.outfield_blots.length)) { dec.push(null); continue; }
      try { dec.push(await declineTest(p.b, c.g)); } catch (e) { dec.push(ruleError(e)); }
    }
    return { block: `${bpText(names, pds, dec)}\n\n${BG_PROSPECT_RULES}`,
      words: dec.some((d) => d && d.error) ? 'the decline test failed' : dec.some(Boolean) ? 'the back game in prospect (the decline test)' : 'the back game in prospect',
      // (7.4c) strings and objects only, no arrays in arrays: the database refuses them in a timing record
      rec: { prospect: { plays: names, sides: pds.map((d) => (d ? Object.keys(d).join(' ') : '')), trigger: pds.map((d) => (d ? Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.trigger])) : null)),
        decline: dec.map((d) => (d && !d.error ? { rolls: d.rolls, hitting_better: d.hitting_better, declining_better: d.declining_better, margin: d.average_margin == null ? null : +d.average_margin.toFixed(3), secs: d.secs } : d)), secs: c.secs() } } };
  } };
// ---- (step 7.3c, rule 7) Too good, and what would make it a take (rules/cards/toogood.md; flaw report 7). Cube decisions,
// not on turns 1 and 2. Question 1: doubling is right (double/take or double/pass) and an undoubled gammon counts
// (gammonsCount). Question 2: the verdict is too good, or the Jacoby rule alone makes it a double (money, Jacoby, the cube
// in the centre, doubling right, and too good with the Jacoby rule off: one more cube evaluation). Either fires the block.
const TOOGOOD_PLY = 4, CUBE_VARIANTS_PLY = 4;
const doubleRight = (title) => /^(Re)?[Dd]ouble, (take|pass)$/.test(String(title));
const tooGoodTitle = (title) => /^Too good/.test(String(title));
const r3 = (x) => (x == null ? null : +(+x).toFixed(3));
// The score arithmetic at a match score: where the cash, an undoubled single win, a gammon, a loss and a gammon loss each
// lead (away-scores), Blue's match equity after each (for checking only), and the undoubled gammons playing on needs for
// each loss: (the cash less a loss) against (a gammon less the cash). The cash and a single win lead to the same score.
function scoreArith(g) {
  const cv = g.cv || 1, at = (k) => ({ leads_to: k > 0 ? awayTxt(g.a1 - k, g.a2) : awayTxt(g.a1, g.a2 + k), equity: metAfter(g, k) });
  const cash = at(cv), win = at(cv), gammon = at(2 * cv), loss = at(-cv), gloss = at(-2 * cv);
  const need = gammon.equity > cash.equity + 1e-9 ? (cash.equity - loss.equity) / (gammon.equity - cash.equity) : null;
  return { score: awayTxt(g.a1, g.a2), cube: cv, cash, single_win: win, gammon, loss, gammon_loss: gloss, gammons_needed_for_each_loss: need };
}
async function tooGoodFacts(g, opening, keep) {
  const r = S.res; if (opening || !r || r.kind === 'checker') return null;
  const L = cubeLevel(), cube = S.pos.cube, game = S.pos.game; if (!L || cube.owner === 2) return null;
  const v = cubeVerdict(L, cube, game), right = doubleRight(v.title), tg = tooGoodTitle(v.title), gc = gammonsCount(g);
  let jo = null;
  if (game.type === 'money' && game.jacoby && cube.owner === 0 && right) {
    const c = await job({ cmd: 'cube', board: S.pos.board, ply: TOOGOOD_PLY, g: { ...g, jac: 0 } }), vj = cubeVerdict(c, cube, { ...game, jacoby: false });
    jo = { verdict: vj.title, too_good: tooGoodTitle(vj.title), check: { no_double: r3(c.equity_nd), double_take: r3(c.is_beaver ? c.equity_dt / 2 : c.equity_dt), double_pass: r3(c.equity_dp) } };
    if (keep) keep.jo = jo;       // (the rules build) the cube rule's Jacoby line, also where neither question fires
  }
  const q1 = right && gc.count, q2 = tg || !!(jo && jo.too_good);
  if (!q1 && !q2) return null;
  return { verdict: v.title, q1, q2, q2_why: tg ? 'the verdict is too good' : q2 ? 'the Jacoby rule alone makes it a double: with it off, the same position is too good' : null,
    gammons: gc, jacoby_off: jo, arith: game.type !== 'money' ? scoreArith(g) : null, money: game.type === 'money' };
}
function tgText(f) {
  const L = [`# Too good, and what would make it a take (rule 7; bgx.py toogood in the project, on the phone with the same engine): ${[f.q1 ? 'question 1 (doubling is right and an undoubled gammon counts)' : '', f.q2 ? `question 2 (${f.q2_why})` : ''].filter(Boolean).join('; ')}`,
    `- The verdict: ${f.verdict}. Gammons ${f.gammons.count ? 'count' : 'do not count'} here: ${f.gammons.why}.`];
  if (f.jacoby_off) L.push(`- With the Jacoby rule off (the same position, ${TOOGOOD_PLY}-ply): ${f.jacoby_off.verdict} (equities for checking only, not for the text: ${JSON.stringify(f.jacoby_off.check)}).`);
  const a = f.arith;
  if (a) {
    L.push(`- The score arithmetic (${a.score}, the cube at ${a.cube}; match equities from the engine's own table): the cash leads to ${a.cash.leads_to}; an undoubled single win to ${a.single_win.leads_to}; a gammon to ${a.gammon.leads_to}; a loss to ${a.loss.leads_to}; a gammon loss to ${a.gammon_loss.leads_to}. So playing on instead of cashing gains only with a gammon and loses on every White win.`);
    L.push(`- The gammons playing on needs: ${a.gammons_needed_for_each_loss == null ? 'none would do: at this score a gammon is worth no more than the cash' : `about ${ratioTxt(a.gammons_needed_for_each_loss)} undoubled gammons for each loss`} (Blue's match equity after each result, for checking only, not for the text: cash ${a.cash.equity.toFixed(3)}, gammon ${a.gammon.equity.toFixed(3)}, loss ${a.loss.equity.toFixed(3)}, gammon loss ${a.gammon_loss.equity.toFixed(3)}).`);
  } else if (f.gammons.count) L.push(`- The money rule: with the cube held back, a gammon gains one stake, a loss costs two and a gammon loss three against the cash, so playing on needs Blue's gammons to exceed twice its losses plus its gammon losses.`);
  return L.join('\n');
}
// cube_variants (rule 7, deep tools, cube decisions where TOOGOOD_RULES fires): the position with checkers moved, Blue on roll
// before rolling, valued with the cube at CUBE_VARIANTS_PLY; two lists kept apart. Each variant is made by varApply (one
// checker a move, to a place with none of the other side's; 15 checkers a side, borne-off checkers counted).
function cubeVariantsTool(T, g) {
  const s = VAR_SIDES();
  return T('cube_variants', nameSwap(`What-if positions for this cube decision, up to 8: the position with checkers moved, Blue on roll before rolling, each valued with the cube at ${CUBE_VARIANTS_PLY}-ply. One change a variant, on one side: "doubler" (Blue's position weakened) or "receiver" (White's strengthened); the two lists come back apart, never combine them. Points are numbered from Blue's side; a move takes one checker to a place with none of the other side's ("bar" or "off"); to hit, first move the other side's checker to the bar. Returns each variant's verdict and its no double, double/take and double/pass equities.`),
    { variants: { type: 'array', minItems: 1, maxItems: 8, description: 'the what-if positions, 1 to 8',
      items: { type: 'object', required: ['label', 'side', 'moves'], properties: {
        label: { type: 'string', description: 'a short name for the variant' },
        side: { type: 'string', enum: ['doubler', 'receiver'], description: 'doubler: Blue weakened; receiver: White strengthened' },
        moves: { type: 'string', description: `one checker a move, "<${s.blue} or ${s.white}> <from>><to>", separated by commas, for example "${s.white} 24>20, ${s.white} 13>20"` } } } } },
    (input) => cubeVariantsExec(input, g));
}
async function cubeVariantsExec(input, g) {
  const vs = input && input.variants;
  if (!Array.isArray(vs) || vs.length < 1 || vs.length > 8) throw new Error('cube_variants: give a list of 1 to 8 variants, each {label, side, moves}');
  const sides = vs.map((v) => String((v && v.side) || '').trim().toLowerCase()), ap = vs.map((v, i) => varApply(S.pos.board, v, i));
  const errs = sides.map((x, i) => (x === 'doubler' || x === 'receiver' ? null : `variant ${i + 1}: side must be "doubler" or "receiver"`)).filter(Boolean).concat(ap.flatMap((a) => a.errs));
  if (errs.length) throw new Error(errs.slice(0, 8).join('; ') + '. Nothing was valued: fix these and call again.');
  const cs = await Promise.all([S.pos.board, ...ap.map((a) => a.b)].map((b) => job({ cmd: 'cube', board: b, ply: CUBE_VARIANTS_PLY, g })));
  const row = (c) => ({ verdict: cubeVerdict(c, S.pos.cube, S.pos.game).title, no_double: r3(c.equity_nd), double_take: r3(c.is_beaver ? c.equity_dt / 2 : c.equity_dt), double_pass: r3(c.equity_dp) });
  const out = { ply: CUBE_VARIANTS_PLY, unchanged: row(cs[0]), doubler_weakened: [], receiver_strengthened: [],
    // (29 December 2026) a decision rolled out: the unchanged position's 4-ply value is only what the variants are held against
    figures: `Blue's equities per unit of the cube, ${CUBE_VARIANTS_PLY}-ply, Blue on roll before rolling. The two lists are separate answers: never combine a doubler change and a receiver change.${S.res.rollout && S.res.rollout.done ? ` The unchanged position is valued at ${CUBE_VARIANTS_PLY}-ply only to compare the variants with it: the decision's own verdict and costs are the rollout's, in the data.` : ''}` };
  vs.forEach((v, i) => out[sides[i] === 'doubler' ? 'doubler_weakened' : 'receiver_strengthened'].push({ label: varUnswap(ap[i].label), changed: varChanged(S.pos.board, ap[i].b), ...row(cs[i + 1]) }));
  return out;
}
const TOOGOOD_RULES = "# Too good, and what would make it a take: the rule (it applies to this cube decision; which questions, the verdict and the facts are above)\n- **Every double where gammons count asks: is it too good?** (flaw report 7, the user's of 2026-12-06.) Where question 1 is above, one bullet whose label is its claim (\"**Not too good: a single win is worth the cash at this score**\") says why Blue is not too good: the score arithmetic above (where the cash, a single win, a gammon, a loss and a gammon loss each lead, and the gammons playing on needs for each loss, as the ratio in words) or, in a money game, the rule that playing on needs more gammons than twice the losses plus the gammon losses; then the counts a player can make, from the data above (Blue's rolls that point on a blot against those that hit loose, White's return hits, Blue's own checkers back, White's anchor or entering numbers); then one or two variants from `cube_variants` that would tip it to too good, each with its verdict.\n- **What would make it a take** (question 2: too good, or a double only because of the Jacoby rule): one bullet with single changes found with `cube_variants`, in two lists that are never combined: the doubler's side weakened (a blot left, a point given up, a checker sent back, fewer builders) and the receiver's side strengthened (an anchor, a home point, a checker entered or escaped, a better race). One change a variant, each with the verdict that shows double/take.\n- **The figures:** the match equities and the Jacoby-off equities above are for checking only. In the text, verdicts, away-scores and counts of rolls; never a percentage, a take point or a winning chance.\n- **At the table:** at a match score, ask what a single win does to the score before playing on for the gammon: too good needs White nearly out of the game.";
// The rule's entry (rules-list.js); the Jacoby-off verdict is kept in c.jo for both sides of the cube, also where neither question fires
const TOOGOOD_RULE = { name: 'toogood', kind: 'cube', cards: { 'toogood.md': { TOOGOOD_RULES } }, keeps: { toogood: 'toogood' }, failed: 'too good (rule 7) failed', tool: cubeVariantsTool,
  fits: (c) => tooGoodFacts(c.g, c.opening, c),
  run: async (c, f) => {
    c.mark('engine: too good (rule 7)');
    return { block: `${tgText(f)}\n\n${TOOGOOD_RULES}`, words: `too good (rule 7${f.jacoby_off ? ', the Jacoby-off verdict' : ''})`,
      rec: { toogood: { q1: f.q1, q2: f.q2, verdict: f.verdict, jacoby_off: f.jacoby_off ? f.jacoby_off.verdict : null, needed: f.arith && f.arith.gammons_needed_for_each_loss != null ? +f.arith.gammons_needed_for_each_loss.toFixed(2) : null, secs: c.secs() } } };
  } };
// ---- (step 7.3d, rule 4) Double now or wait in a short bear-off (flaw report 4, the user's of 2026-12-05; rules/cards/
// waitdouble.md). The toolkit's waitdouble_facts (bgx.py waitdouble), ported line for line: the 1,296 sequences of Blue's
// roll and White's reply, each line (doubling now, holding) with the right cube action at each point and the best
// bear-off play, the sequences that end the same struck out, the rest grouped as gains and losses with their swings in
// points, and the roll grid's data. Exact: a cubeful money solver of the two bear-offs (no gammons), in milliseconds, with
// no engine call; the engine's own cube verdict is used only to check the net. tests/analyzer/rules3d compares the two.
const WD_EPS = 1e-9, WD_R21 = [], WD_R36 = [];
for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) WD_R21.push([a, b, a === b ? 1 : 2]);
for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) WD_R36.push([a, b]);
function wdHome(b, side) { const h = []; for (let p = 1; p <= 6; p++) h.push(side > 0 ? Math.max(b[p], 0) : Math.max(-b[25 - p], 0)); return h; }
const wdAny = (h) => h.some((x) => x > 0), wdSum = (h) => h.reduce((a, x) => a + x, 0);
const wdCmp = (x, y) => { for (let i = 0; i < 6; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
function wdStep(h, d) {
  const out = new Map(); let hi = -1; for (let i = 0; i < 6; i++) if (h[i]) hi = i;
  for (let i = 0; i < 6; i++) {
    if (!h[i]) continue;
    const p = i + 1;
    if (p > d) { const n = h.slice(); n[i]--; n[i - d]++; out.set(n.join(','), n); }
    else if (p === d || i === hi) { const n = h.slice(); n[i]--; out.set(n.join(','), n); }
  }
  return [...out.values()];
}
function wdSolver(beaver) {
  const memo = new Map(), pmemo = new Map(), S = { beaver: !!beaver };
  S.plays = (h, a, b) => {
    const key = `${h.join(',')}|${a}${b}`; if (pmemo.has(key)) return pmemo.get(key);
    let st = new Map();
    if (a === b) { st.set(h.join(','), h); for (let k = 0; k < 4; k++) { const nx = new Map(); for (const s of st.values()) for (const y of (wdAny(s) ? wdStep(s, a) : [s])) nx.set(y.join(','), y); st = nx; } }
    else for (const [x, y] of [[a, b], [b, a]]) for (const s of wdStep(h, x)) for (const z of (wdAny(s) ? wdStep(s, y) : [s])) st.set(z.join(','), z);
    const out = [...st.values()].sort(wdCmp); pmemo.set(key, out); return out;
  };
  // the mover's best play: me moves, then opp is on roll with the cube state own (seen from opp's side)
  S.best = (me, opp, own, a, b) => {
    let bp = null, bv = null;
    for (const p of S.plays(me, a, b)) { const v = !wdAny(p) ? 1.0 : -S.e(opp, p, own); if (bv === null || v > bv + WD_EPS) { bp = p; bv = v; } }
    return [bp, bv];
  };
  S.nd = (me, opp, own) => {
    const key = `${me.join(',')}|${opp.join(',')}|${own}`; if (memo.has(key)) return memo.get(key);
    const fo = [0, 2, 1][own]; let t = 0.0;
    for (const [a, b, w] of WD_R21) t += w * S.best(me, opp, fo, a, b)[1];
    memo.set(key, t / 36); return t / 36;
  };
  S.response = (me, opp) => {
    const t = 2 * S.nd(me, opp, 2); let r = ['take', t];
    if (1.0 < r[1] - WD_EPS) r = ['pass', 1.0];
    if (S.beaver && 2 * t < r[1] - WD_EPS) r = ['beaver', 2 * t];
    return r;
  };
  S.doubles = (me, opp, own) => own !== 2 && S.response(me, opp)[1] > S.nd(me, opp, own) + WD_EPS;
  S.e = (me, opp, own) => { const nd = S.nd(me, opp, own); return S.doubles(me, opp, own) ? S.response(me, opp)[1] : nd; };
  S.worst = (h) => {
    const key = `w|${h.join(',')}`; if (memo.has(key)) return memo.get(key);
    let r = 0;
    if (wdAny(h)) { r = -Infinity; for (const [a, b] of WD_R21) r = Math.max(r, Math.min(...S.plays(h, a, b).map((p) => 1 + S.worst(p)))); }
    memo.set(key, r); return r;
  };
  S.finish = (h) => WD_R21.reduce((t, [a, b, w]) => t + (S.plays(h, a, b).some((p) => !wdAny(p)) ? w : 0), 0);
  S.withinTwo = (h) => WD_R21.reduce((t, [a, b, w]) => t + w * Math.max(...S.plays(h, a, b).map((p) => (!wdAny(p) ? 36 : S.finish(p)))), 0);
  return S;
}
// Rule 4's trigger (the toolkit's waitdouble_fits): a money cube decision Blue may make, no contact, every checker home,
// no gammons possible (both sides have borne off), each side at most about two turns from the end (bears off within two of
// its rolls on more than 648 of 1,296, never in more than three; one turn from the end too, the race cube), and a double now
// is taken (not passed). The counts equal the page's exact bear-off counts (bear).
function waitDoubleFits(b, g, S) {
  if (g.a1 || g.a2) return [false, 'a match score (the count is in money terms)', null];
  if (g.co === 2) return [false, 'the other side owns the cube', null];
  if (b[0] || b[25]) return [false, 'not every checker is home (contact, or a checker outside its home board)', null];
  for (let p = 7; p <= 24; p++) if (b[p] > 0) return [false, 'not every checker is home (contact, or a checker outside its home board)', null];
  for (let p = 1; p <= 18; p++) if (b[p] < 0) return [false, 'not every checker is home (contact, or a checker outside its home board)', null];
  const B = wdHome(b, 1), W = wdHome(b, -1);
  if (!wdSum(B) || !wdSum(W)) return [false, 'the game is over', null];
  if (wdSum(B) >= 15 || wdSum(W) >= 15) return [false, 'a side has borne off nothing: gammons are possible', null];
  if (wdSum(B) > 8 || wdSum(W) > 8) return [false, 'more than 8 checkers left on a side (the bear counts stop at 8)', null];
  const cnt = {};
  for (const [who, h] of [['blue', B], ['white', W]]) cnt[who] = { this_turn_of_36: S.finish(h), within_two_of_1296: S.withinTwo(h), worst_rolls: S.worst(h) };
  for (const [who, c] of Object.entries(cnt)) {
    if (c.within_two_of_1296 <= 648 || c.worst_rolls > 3) return [false, `${who} is more than about two turns from the end`, cnt];
  }
  if (S.response(B, W)[0] === 'pass') return [false, 'a double now is passed: there is nothing to wait for', cnt];
  return [true, 'fits', cnt];
}
// One line over Blue's roll r1 and White's reply r2: [events, end, value in units of the present stake, decided before the
// reply]. own is seen from Blue's side.
function wdLine(S, B, W, v, own, r1, r2) {
  const fo = [0, 2, 1], ev = [];
  const p = S.best(B, W, fo[own], r1[0], r1[1])[0];
  ev.push(['B', wdSum(p)]);
  if (!wdAny(p)) return [ev, ['end', v], v, true];
  const ow = fo[own];
  if (ow !== 2 && S.doubles(W, p, ow)) {
    const r = S.response(W, p)[0]; ev.push(['Wd', r, 2 * v]);
    if (r === 'pass') return [ev, ['end', -v], -v, true];
    v = r === 'take' ? 2 * v : 4 * v; own = 1;
  }
  const q = S.best(W, p, own, r2[0], r2[1])[0];
  ev.push(['W', wdSum(q)]);
  if (!wdAny(q)) return [ev, ['end', -v], -v, false];
  if (own !== 2 && S.doubles(p, q, own)) {
    const r = S.response(p, q)[0]; ev.push(['Bd', r, 2 * v]);
    if (r === 'pass') return [ev, ['end', v], v, false];
    v = r === 'take' ? 2 * v : 4 * v; own = 2;
  }
  return [ev, ['state', p, q, v, own], v * S.nd(p, q, own), false];
}
const wdEvs = (e) => e.map((x) => x.join(',')).join(';');
const wdEnd = (e) => (e[0] === 'state' ? `state,${e[3]},${e[4]}` : `end,${e[1]}`);
const wdNum = (x) => { const y = Math.round(x * 100) / 100 + 0; return Object.is(y, -0) ? 0 : y; };
function wdPts(x) {
  const y = Math.round(x * 100) / 100, s = Math.abs(y - Math.round(y)) < 0.005 ? Math.abs(y).toFixed(0) : Math.abs(y).toFixed(2);
  return (y > 0 ? '+' : y < 0 ? '−' : '') + s;
}
const wdCheckers = (n) => (n === 0 ? 'bear off' : `leave ${n} checker${n !== 1 ? 's' : ''}`);
function wdLineWords(ev, end, c, replyDecides) {
  const out = [];
  for (const e of ev.slice(1)) {
    if (e[0] === 'Wd' || e[0] === 'Bd') {
      const [who, other] = e[0] === 'Wd' ? ['White', 'Blue'] : ['Blue', 'White'], act = e[2] * c > 2 ? 'redoubles' : 'doubles';
      out.push(e[1] === 'pass' ? `${who} ${act} to ${e[2] * c} and ${other} passes` : `${who} ${act} to ${e[2] * c} and ${other} ${e[1]}s`);
    }
  }
  if (replyDecides) out.push("White's reply decides");
  else if (end[0] === 'state') out.push(`play goes on with the cube at ${end[3] * c}${end[4] === 0 ? ' in the centre' : end[4] === 1 ? " (Blue's)" : " (White's)"}`);
  return out.join(', ');
}
const wdKeyOf = (r) => `${r[0]}${r[1]}`;
function waitDoubleFacts(b, g) {
  const S = wdSolver(g.bea), [fits, why, cnt] = waitDoubleFits(b, g, S);
  if (!fits) return { fits: false, why, counts: cnt };
  const c = g.cv || 1, B = wdHome(b, 1), W = wdHome(b, -1), own0 = g.co === 0 ? 0 : 1;
  const [resp, dval] = S.response(B, W), hold = S.nd(B, W, own0), d0 = [resp === 'take' ? 2 : 4, 2];
  const seqs = [];
  for (const r1 of WD_R36) for (const r2 of WD_R36) {
    const [De, Dend, Dv, Ddec] = wdLine(S, B, W, d0[0], d0[1], r1, r2), [He, Hend, Hv, Hdec] = wdLine(S, B, W, 1, own0, r1, r2);
    const same = JSON.stringify(Dend) === JSON.stringify(Hend);
    let key;
    if (same) key = 'same';
    else if (Ddec || Hdec) { const pre = (e) => e.filter((x) => x[0] === 'B' || x[0] === 'Wd'); key = `pre|${wdEvs(pre(De))}|${wdEvs(pre(He))}|${+Ddec}${+Hdec}`; }
    else { const mis = (e) => e.map((x) => (x[0] === 'W' && x[1] ? ['W', 'miss'] : x)); key = `post|${wdEvs(mis(De))}|${wdEvs(mis(He))}|${wdEnd(Dend)}|${wdEnd(Hend)}`; }
    seqs.push({ r1, r2, key, sw: c * (Dv - Hv), D: c * Dv, H: c * Hv, De, He, Ddec, Hdec, Dend, Hend });
  }
  const groups = new Map();
  for (const s of seqs) {
    let gr = groups.get(s.key);
    if (!gr) { gr = { key: s.key, n: 0, sw: 0.0, min: null, max: null, D: [], H: [], r1: new Set(), r2: new Set(), first: s }; groups.set(s.key, gr); }
    gr.n++; gr.sw += s.sw; gr.D.push(s.D); gr.H.push(s.H); gr.r1.add(wdKeyOf(s.r1)); gr.r2.add(wdKeyOf(s.r2));
    gr.min = gr.min === null ? s.sw : Math.min(gr.min, s.sw); gr.max = gr.max === null ? s.sw : Math.max(gr.max, s.sw);
  }
  const struck = groups.get('same') || null; groups.delete('same');
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  const order = [...groups.values()].sort((x, y) => (-r6(x.sw / x.n)) - (-r6(y.sw / y.n)) || y.n - x.n || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  if (struck) order.push(struck);
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', outGroups = [];
  order.forEach((gr, i) => {
    gr.k = i < 26 ? letters[i] : '?';
    const n1 = gr.r1.size, n2 = gr.r2.size;
    if (gr.key === 'same') { outGroups.push({ k: gr.k, n: gr.n, s: 0, t: `ends the same either way, struck out: on these ${gr.n} sequences doubling now and holding reach the same cube and the same position (or the same result)`, x: 1 }); return; }
    const f = gr.first;
    const r1d = `Blue's ${n1} roll${n1 !== 1 ? 's' : ''} that ${wdCheckers(f.De[0][1])}`;
    const r2d = (f.Ddec || f.Hdec) ? '' : `, then White's ${n2} roll${n2 !== 1 ? 's' : ''} that ${f.De.filter((x) => x[0] === 'W')[0][1] === 0 ? 'bear off' : 'miss'}`;
    const val = (xs) => (Math.max(...xs) - Math.min(...xs) < 0.005 ? wdPts(xs[0]) : `${wdPts(xs.reduce((a, x) => a + x, 0) / xs.length)} on average`);
    const dw = wdLineWords(f.De, f.Dend, c, f.Hdec && !f.Ddec), hw = wdLineWords(f.He, f.Hend, c, f.Ddec && !f.Hdec);
    const label = `${r1d}${r2d}: doubling now ${dw ? dw + ', ' : ''}${val(gr.D)}; holding ${hw ? hw + ', ' : ''}${val(gr.H)}`;
    outGroups.push({ k: gr.k, n: gr.n, s: wdNum(gr.sw / gr.n), t: label, ...(gr.max - gr.min > 0.005 ? { range: [wdNum(gr.min), wdNum(gr.max)] } : {}) });
  });
  const live = seqs.filter((s) => s.key !== 'same');
  const gains = live.filter((s) => s.sw > WD_EPS).length, losses = live.filter((s) => s.sw < -WD_EPS).length, even = live.filter((s) => Math.abs(s.sw) <= WD_EPS).length;
  const gp = live.filter((s) => s.sw > WD_EPS).reduce((a, s) => a + s.sw, 0), lp = -live.filter((s) => s.sw < -WD_EPS).reduce((a, s) => a + s.sw, 0);
  const net = seqs.reduce((a, s) => a + s.sw, 0) / 1296, ag = gains ? gp / gains : 0.0, al = losses ? lp / losses : 0.0;
  const favours = net > WD_EPS ? 'doubling now' : net < -WD_EPS ? 'holding' : 'neither', says = gains > losses ? 'doubling now' : losses > gains ? 'holding' : 'neither';
  const [big, small] = favours === 'doubling now' ? [ag, al] : [al, ag];
  let plain;
  if (favours === 'neither' || says !== favours) plain = favours !== 'neither' ? 'misleads: the plain count points the other way from the swings' : 'the swings cancel';
  else if (big > small * 1.05) plain = `understates the case for ${favours}: its sequences swing more (${wdPts(big).slice(1)} points on average against ${wdPts(small).slice(1)})`;
  else if (big < small / 1.05) plain = `overstates the case for ${favours}: its sequences swing less (${wdPts(big).slice(1)} points on average against ${wdPts(small).slice(1)})`;
  else plain = 'is about right: the swings are about the same size';
  // the grid: rows Blue's ordered rolls, columns White's, merged where every cell is the same group
  const letOf = new Map(order.map((gr) => [gr.key, gr.k])), cell = new Map(seqs.map((s) => [wdKeyOf(s.r1) + wdKeyOf(s.r2), letOf.get(s.key)]));
  const rsig = new Map(WD_R36.map((r1) => [wdKeyOf(r1), WD_R36.map((r2) => cell.get(wdKeyOf(r1) + wdKeyOf(r2))).join('')]));
  const rows = [...new Set(rsig.values())].sort();
  const rorder = rows.flatMap((sg) => WD_R36.filter((r1) => rsig.get(wdKeyOf(r1)) === sg));
  const csig = new Map(WD_R36.map((r2) => [wdKeyOf(r2), rorder.map((r1) => cell.get(wdKeyOf(r1) + wdKeyOf(r2))).join('')]));
  const cols = [...new Set(csig.values())].sort();
  const cls = (sig, sg) => {
    const rs = WD_R36.filter((r) => sig.get(wdKeyOf(r)) === sg), seen = new Map();
    for (const r of rs) { const hi = Math.max(r[0], r[1]), lo = Math.min(r[0], r[1]); seen.set(`${hi}-${lo}`, [hi, lo]); }
    const names = [...seen.values()].sort((x, y) => (-(x[0] === x[1]) - -(y[0] === y[1])) || (y[0] - x[0]) || (y[1] - x[1]));
    return [names.map(([a, z]) => `${a}-${z}`).join(' '), rs.length];
  };
  const rrep = new Map(rows.map((sg) => [sg, WD_R36.find((r) => rsig.get(wdKeyOf(r)) === sg)])), crep = new Map(cols.map((sg) => [sg, WD_R36.find((r) => csig.get(wdKeyOf(r)) === sg)]));
  const grid = { v: 1, rows: rows.map((sg) => cls(rsig, sg)), cols: cols.map((sg) => cls(csig, sg)),
    cells: rows.map((rs) => cols.map((cs) => cell.get(wdKeyOf(rrep.get(rs)) + wdKeyOf(crep.get(cs)))).join('')), groups: outGroups };
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  return { fits: true, why, counts: cnt, stake: c, response: resp,
    exact: { no_double: r4(hold), double: r4(dval), cost_of_doubling_now: r4(dval - hold) },
    struck: struck ? struck.n : 0, gains, losses, even, gain_points: wdNum(gp), loss_points: wdNum(lp), net_points_per_sequence: r4(net),
    net_per_stake: r4(net / c), plain_count: plain, favours, line: `doubling now gains on ${gains}, loses on ${losses} of 1,296`, groups: outGroups, grid };
}
// The rule-4 facts for this position, once a position (the quick prompt and the deep pass share them); null where it doesn't fire.
function waitDoubleNow() {
  const r = S.res; if (!r || r.kind === 'checker' || isOpening(S.pos.board)) return null;
  const key = toXgid(S.pos);
  if (!r.wd || r.wd.key !== key) { const t0 = performance.now(); let f = null; try { f = waitDoubleFacts(S.pos.board, S.pos.g); } catch (e) { f = { fits: false, why: 'error: ' + ((e && e.message) || e) }; } r.wd = { key, f, ms: Math.round(performance.now() - t0) }; }
  return r.wd.f && r.wd.f.fits ? r.wd.f : null;
}
function wdText(f) {
  const L = cubeLevel(), take = L ? (L.is_beaver ? L.equity_dt / 2 : L.equity_dt) : null, game = S.pos.game;
  const dbl = L ? (game.type === 'money' && game.beaver ? Math.min(take, L.equity_dp, 2 * take) : Math.min(take, L.equity_dp)) : null;
  const eng = L ? r3(dbl - L.equity_nd) : null, agree = eng != null && Math.abs(eng - f.net_per_stake) <= 0.01;
  const cn = f.counts, side = (k, x) => `${k} bears off this turn on ${x.this_turn_of_36} of 36, within two of its rolls on ${x.within_two_of_1296} of 1,296, never in more than ${x.worst_rolls}`;
  return [`# Double now or wait: the count (rule 4; bgx.py waitdouble in the project; exact, counted on the phone, no engine)`,
    `- How far from the end: ${side('Blue', cn.blue)}; ${side('White', cn.white)}. The present stake is ${f.stake} point${f.stake !== 1 ? 's' : ''}; White's right answer to a double now: ${f.response}.`,
    `- The 1,296 sequences of Blue's roll and White's reply, each played both ways (doubling now; holding) with the right cube action at each point and Blue's best bear-off play, grouped (swings in points of the present stake, doubling now against holding; a group's range when its sequences differ):`,
    JSON.stringify(f.groups.map((gr) => ({ group: gr.k, sequences_of_1296: gr.n, ...(gr.x ? { struck: true } : { swing_points: gr.s, ...(gr.range ? { swing_range: gr.range } : {}) }), what_happens: gr.t }))),
    `- Struck: ${f.struck} of 1,296 end the same either way. The rest: ${f.gains} gain for doubling now, ${f.losses} lose${f.even ? `, ${f.even} even` : ''}. The plain count ${f.plain_count}.`,
    `- The line: "${f.line}".`,
    `- For checking only, not for the text: the net over the 1,296 is ${f.net_per_stake} per present stake (exact: no double ${f.exact.no_double}, double ${f.exact.double}); the engine's own cost of doubling now ${eng == null ? 'is not available' : `is ${eng}: ${agree ? 'they agree' : 'THEY DIFFER beyond rounding'}`}.`].join('\n');
}
const WAITDOUBLE_RULES = "# Double now or wait: the rule (it applies to this cube decision: a money game in a short bear-off, no contact and no gammons, each side at most about two turns from the end, and a double now would be taken; the count is above)\n- **Count only the sequences that differ** (flaw report 4, the user's of 2026-12-05). The count above plays Blue's roll and White's reply both ways, doubling now and holding, and groups the 1,296 sequences. The bullets follow its steps, each count in the bullet it supports:\n  1. Name the branches: Blue's rolls that bear off, those that leave checkers, and what White's reply then does.\n  2. Strike the sequences that end the same either way (usually a later double or redouble that is taken), with their count, and say in a few words why they can't decide anything. Where none do, leave this step out.\n  3. Count the rest as gains against losses: the gains (Blue's finishing rolls at the higher cube, market losers) against the losses (White's finishing rolls at the higher cube, Blue's misses that hand White a cash or a recube).\n  4. Give each group's swing in points of the present stake where the swings differ, and say whether the plain count understates or overstates the case, in the words above.\n  5. The net above is for checking only: it agrees with the engine's cost, and it is never quoted.\n  6. Give the result in one line, as above: \"doubling now gains on N, loses on M of 1,296\".\n- Counts of rolls and of sequences, and swings in points, may be said; never a winning chance or a percentage.\n- **The roll grid:** the page adds it under the text, from the same count; don't draw it, describe it or ask for it.\n- **Sources**, to name an idea, not to quote: [backgammon.com, \"Doubling in Races and Bearoffs\"](https://backgammon.com/learn/doubling-in-races-and-bearoffs) (two rolls each to bear off, double and pass; three, double and pass; four, double and take).";
// The grid in the kept text (the rules build, chat 3: always drawn, the user's mark of 22 December 2026 on flaw 4): where
// rule 4's count exists the text ends with the ```rollgrid block that md() draws, whatever the writer wrote; a writer's
// line [roll grid] puts it there instead. A stray line, or a block the writer copied, is taken out.
const WD_MARK = /^[ \t]*\[roll grid\][ \t]*$/m, WD_BLOCK = /^```rollgrid[ \t]*\n[\s\S]*?^```[ \t]*$/gm;
const wdNoGrid = (text) => String(text || '').replace(WD_BLOCK, '').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
function wdGridIn(text, f) {
  let t = wdNoGrid(text);
  if (f) { const block = '```rollgrid\n' + JSON.stringify(f.grid) + '\n```'; t = WD_MARK.test(t) ? t.replace(WD_MARK, () => block) : `${t}\n\n${block}`; }
  return t.replace(new RegExp(WD_MARK.source, 'gm'), '').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}
// The rule's entry (rules-list.js); the count stays on the explanation (x.wdf) for the roll grid the page adds
const WAITDOUBLE_RULE = { name: 'waitdouble', kind: 'cube', cards: { 'waitdouble.md': { WAITDOUBLE_RULES } }, keeps: { waitdouble: 'waitdouble' }, failed: 'double now or wait (rule 4) failed',
  fits: (c) => { c.x.wdf = null; return waitDoubleNow(); },
  run: async (c, f) => {
    c.mark('page: double now or wait (rule 4)');
    const block = `${wdText(f)}\n\n${WAITDOUBLE_RULES}`; c.x.wdf = f;
    return { block, words: 'double now or wait (rule 4, an exact count)', rec: { waitdouble: { gains: f.gains, losses: f.losses, struck: f.struck, groups: f.groups.length, secs: c.secs(), solver_ms: S.res.wd ? S.res.wd.ms : null } } };
  } };
// ---- made by tools/mk_references.py from reference/reference-positions/references.json: don't change it here. The positions an author marks that are borderline in a
// cash game: [id, its line ("double": doubling and waiting are about equal; "take": taking and passing are), what it is, where it stands, the board (an XGID's first field; the doubler is X)]
const REFS = [
  ["boss-1.2b-p16", "double", "an early blitz", "Olsen, \"Cube Like a Boss\", page 16", "aB-B-aC-A---dE---d-e----B-"],
  ["boss-1.2c-p17", "take", "an early blitz", "Olsen, \"Cube Like a Boss\", page 17", "aB-B--CaA---dE--ac-e----B-"],
  ["boss-1.3c-p20", "take", "an early blitz", "Olsen, \"Cube Like a Boss\", page 20", "ba--B-E-A---dE--Ac-e----A-"],
  ["boss-2.1e-p33", "take", "a middle game", "Olsen, \"Cube Like a Boss\", page 33", "-a--aBDBB---dC--ac-e--A-A-"],
  ["boss-2.2b-p35", "double", "a middle game", "Olsen, \"Cube Like a Boss\", page 35", "-b--B-C-C--BcDa--d-e----A-"],
  ["boss-2.3b-p39", "double", "a middle game", "Olsen, \"Cube Like a Boss\", page 39", "-aa--BD-B--BdC---d-dB-a---"],
  ["boss-2.3-p40", "take", "a middle game", "Olsen, \"Cube Like a Boss\", page 40", "a--a-BD-B--BdC---d-dB-a---"],
  ["boss-2.4a-p41", "double", "a middle game", "Olsen, \"Cube Like a Boss\", page 41", "-b--B-CBB---dD--ac-e----B-"],
  ["boss-2.4b-p42", "double", "a middle game", "Olsen, \"Cube Like a Boss\", page 42", "-b--B-CBB---dD---c-f----B-"],
  ["boss-2.5a-p44", "double", "a middle game", "Olsen, \"Cube Like a Boss\", page 44", "--b-BBBBA---bDb--c-d-bB---"],
  ["boss-4.1d-p100", "take", "a holding game", "Olsen, \"Cube Like a Boss\", page 100", "----BBBbC-CCb---abadba----"],
  ["boss-4.2-p102", "double", "a holding game", "Olsen, \"Cube Like a Boss\", page 102", "----AbDBC---dE---c-d-b----"],
  ["boss-4.2-p104", "take", "a holding game", "Olsen, \"Cube Like a Boss\", page 104", "----AbD-C-C-dDa-bb-b-b----"],
  ["boss-4.3b-p106", "take", "a holding game", "Olsen, \"Cube Like a Boss\", page 106", "---AbBC-C-B-dD--bb-bab----"],
  ["boss-4.3-p107", "take", "a holding game", "Olsen, \"Cube Like a Boss\", page 107", "---AbBCBB-B-cC---bbbbb----"],
  ["boss-4.3-p108", "double", "a holding game", "Olsen, \"Cube Like a Boss\", page 108", "---Ab-EBB-B-cC---bbcba----"],
  ["boss-4.4a-p109", "double", "a holding game", "Olsen, \"Cube Like a Boss\", page 109", "---b--ECB-B-cC---bbcba----"],
  ["boss-4.5b-p115", "take", "a holding game", "Olsen, \"Cube Like a Boss\", page 115", "--b-B-D-C-C-dC---bacba----"],
  ["boss-4.5-p117", "take", "a holding game", "Olsen, \"Cube Like a Boss\", page 117", "--b-B-DBC-B-bB-----bbcbb--"],
  ["boss-4.5e-p118", "double", "a holding game", "Olsen, \"Cube Like a Boss\", page 118", "-Bb-B-BBC-B-bB-----bbcbb--"],
  ["boss-4.7-p130", "take", "a holding game", "Olsen, \"Cube Like a Boss\", page 130", "-a-BcCD-C---bC---a-bbbb---"],
  ["boss-5.1b-p141", "double", "one man back", "Olsen, \"Cube Like a Boss\", page 141", "-a----ECC---dD---c-da-b---"],
  ["boss-5.1e-p142", "take", "one man back", "Olsen, \"Cube Like a Boss\", page 142", "-a----ECC-A-dC---c-da-b---"],
  ["boss-5.2c-p146", "take", "one man back", "Olsen, \"Cube Like a Boss\", page 146", "---BaBCBC---cC---babb-bb--"],
  ["boss-5.3b-p149", "double", "one man back", "Olsen, \"Cube Like a Boss\", page 149", "-BABBaC-B---bC---a-cb-bbb-"],
  ["boss-5.3e-p152", "take", "one man back", "Olsen, \"Cube Like a Boss\", page 152", "-BBBBaC-B---bB-----bbbbbb-"],
  ["boss-5.4b-p156", "double", "one man back", "Olsen, \"Cube Like a Boss\", page 156", "-BBBBBC--a---B-----bcbcbb-"],
  ["boss-6.1e-p168", "take", "late contact", "Olsen, \"Cube Like a Boss\", page 168", "-BCDb-D-B--------abbbbbb--"],
  ["boss-6.1d-p169", "take", "late contact", "Olsen, \"Cube Like a Boss\", page 169", "-BCDb-D-B--------abcbabb--"],
  ["boss-6.3b-p175", "double", "late contact", "Olsen, \"Cube Like a Boss\", page 175", "-CbD--E-C---a----abd-ba-b-"],
  ["boss-6.3c-p176", "take", "late contact", "Olsen, \"Cube Like a Boss\", page 176", "-CbCB-D-C---a----abd-bba--"],
  ["boss-6.5a-p182", "double", "late contact", "Olsen, \"Cube Like a Boss\", page 182", "-CCCCaB-a---------Acccbb--"],
  ["boss-6.5c-p185", "take", "late contact", "Olsen, \"Cube Like a Boss\", page 185", "-CCCBaC-a-------A--cccbb--"],
  ["boss-7.1e-p197", "double+take", "after a late hit", "Olsen, \"Cube Like a Boss\", page 197", "aBBBCCC----------------de-"],
  ["boss-7.2c-p201", "double", "after a late hit", "Olsen, \"Cube Like a Boss\", page 201", "-C-----------------cccbbbA"],
  ["boss-7.3b-p206", "double", "after a late hit", "Olsen, \"Cube Like a Boss\", page 206", "a--BBCC-A----B-----A-Acdd-"],
  ["boss-7.3c-p207", "double", "after a late hit", "Olsen, \"Cube Like a Boss\", page 207", "a--BBCC-B----A-----A-Acdd-"],
  ["boss-7.4b-p210", "double", "after a late hit", "Olsen, \"Cube Like a Boss\", page 210", "aBCBCC----------------bbc-"],
  ["boss-7.4c-p211", "take", "after a late hit", "Olsen, \"Cube Like a Boss\", page 211", "aBCCBB----------------bbc-"],
  ["boss-7.6b-p217", "double", "after a late hit", "Olsen, \"Cube Like a Boss\", page 217", "bBBBCCC-----------------a-"],
  ["boss-7.6c-p218", "take", "after a late hit", "Olsen, \"Cube Like a Boss\", page 218", "bBBBCCC-----------------b-"],
  ["boss-9.2b-p249", "double", "prime against prime", "Olsen, \"Cube Like a Boss\", page 249", "--bBB-CBC--Bc--b-c-cb-A---"],
  ["boss-9.3b-p253", "double", "prime against prime", "Olsen, \"Cube Like a Boss\", page 253", "--bBBBBBB---aB---abcbbb-A-"],
  ["boss-9.4e-p261", "take", "prime against prime", "Olsen, \"Cube Like a Boss\", page 261", "-ab-BBCBBB--a-----bcbbbB--"],
  ["boss-10.2-p278", "double", "a prime against a blitz", "Olsen, \"Cube Like a Boss\", page 278", "-b-B-CC-C---dB---cacA-b--A"],
  ["boss-10.4b-p285", "double", "a prime against a blitz", "Olsen, \"Cube Like a Boss\", page 285", "---bB-CBBB--bB---b-c-dAAb-"],
  ["boss-10.4c-p286", "double", "a prime against a blitz", "Olsen, \"Cube Like a Boss\", page 286", "---bB-CBBB--bC---b-cAd--b-"],
  ["boss-10.4d-p287", "take", "a prime against a blitz", "Olsen, \"Cube Like a Boss\", page 287", "---bBBBBBA--bB---b-c-dAAb-"],
  ["boss-10.5-p289", "double", "a prime against a blitz", "Olsen, \"Cube Like a Boss\", page 289", "-aaBB-CBB---bC---c-c-c--bA"],
  ["boss-11.1b-p300", "double", "a blitz against a prime", "Olsen, \"Cube Like a Boss\", page 300", "bB-BB-CAA--AbB----bcbbb-A-"],
  ["boss-11.2-p303", "take", "a blitz against a prime", "Olsen, \"Cube Like a Boss\", page 303", "b-BB-BC-A-A-bB----bcbbAbA-"],
  ["boss-11.3b-p306", "double", "a blitz against a prime", "Olsen, \"Cube Like a Boss\", page 306", "a-BB-BC-A-A-bB-c--bcbBb---"],
  ["boss-11.3c-p307", "take", "a blitz against a prime", "Olsen, \"Cube Like a Boss\", page 307", "aBBB-BB---A-bB-c--bcbBb---"],
  ["boss-11.5c-p313", "take", "a blitz against a prime", "Olsen, \"Cube Like a Boss\", page 313", "bB-B--CAB---cC---cbc---bB-"],
  ["boss-13.2a-p344", "double", "a board about to crunch", "Olsen, \"Cube Like a Boss\", page 344", "-b--B-D-B---cD---B-d--cAc-"],
  ["boss-13.2-p345", "take", "a board about to crunch", "Olsen, \"Cube Like a Boss\", page 345", "-b--B-D-BA--cD---B-d--c-c-"],
  ["boss-13.4b-p352", "double", "a board about to crunch", "Olsen, \"Cube Like a Boss\", page 352", "-a-BB-C-B----B--Aa-bC-cce-"],
  ["boss-14.1a-p363", "double", "a back game", "Olsen, \"Cube Like a Boss\", page 363", "-b-c-BC-B-B-cC---bbcB---A-"],
  ["boss-14.1b-p364", "take", "a back game", "Olsen, \"Cube Like a Boss\", page 364", "-b-c-BCBB---cC---bbcB---A-"],
  ["boss-14.2a-p368", "double", "a back game", "Olsen, \"Cube Like a Boss\", page 368", "-bcBBBCCB--Ac----b-cb-----"],
  ["boss-14.4b-p380", "double", "a back game", "Olsen, \"Cube Like a Boss\", page 380", "--BbBbDBD--Ab----b-cbb----"],
  ["boss-14.4c-p381", "double", "a back game", "Olsen, \"Cube Like a Boss\", page 381", "--BbBbDCD---b----b-cbb----"],
  ["G10-1", "take", "a reference position", "Galaxy quiz 10-1", "-b---BDBB---eC---bBdb-----"],
  ["G3-2", "double", "the standard holding game", "Galaxy quiz 3-2", "----BbC-DB--cDa--b-cbb----"],
  ["G10-16", "double", "a reference position", "Galaxy quiz 10-16", "-a-b-BDBB---cC---c-dBb----"],
  ["G10-18", "double", "a reference position", "Galaxy quiz 10-18", "-b---BDBB---dC---c-dbB----"],
  ["hnts-cube-3-21", "double", "the classic 5-point holding game", "Olsen, \"How To Not Suck At Backgammon\", page 309", "----BbE-C-B-cC---c-dba----"]
];
// ---- (1 January 2027) The reference position of a cube decision (rules/cards/reference.md; the user's words: "when reference positions exist that I should
// know, they should be included in explanations as a comparison with whether we're better or worse than the reference"). The page chooses the
// reference, counts both boards and draws the reference's; Claude names it and places it (the line [reference board]). Blue: the side on roll,
// which doubles. TACO first: one checker closed out (shared/taco.js), its own ladder, no engine.
const REFERENCE_RULES = "# The reference position: the rule (it applies to this cube decision; the reference and the comparison are above)\n- **A reference position is a borderline board worth knowing by heart,** and the player wants to learn them. One bullet names it as the data does, says by the data's counts whether Blue's position is stronger or weaker than it, and ends in the decision. Its label is the comparison in a few words (\"**Two turns short of the TACO-8 reference**\").\n- **The page draws the board:** directly under that bullet write the line [reference board], alone on its line. Don't describe the board checker by checker and don't write its XGID.\n- **The engine's verdict decides.** The reference is a yardstick, never the proof: no sentence says that the verdict follows from it. A difference that the data calls no reason is not given as one.\n- **It stands on one of two lines,** as the data says: the doubling line (is it strong enough to double?) or the take line (is it still a take?). Say in plain words which. Where the data says that it answers the other side's question, say that in the same bullet, and rest the decision asked about on the other bullets.\n- Everything else stays as the other rules ask, PRAT too. Where a PRAT count points the other way from the reference, say so in half a sentence.";
const REFERENCE_FACT = "The analysis compares the position with the reference position in the data: check its name, each count given for the position and for the reference, which of the two is stronger, and that no difference is given as a reason that the data calls none. The line [reference board] only marks where the page draws the reference: it is no statement, and neither it nor its absence is a problem.";
// Whose decision is asked about: 'take' where the user answers the double (the other side is on roll), else 'double'.
const refAsk = () => (rvFlip() || S.flipView ? 'take' : 'double');
const refPts = (L) => L.join(', ').replace(/, (\d+)$/, ' and $1'), refN = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// What the cube verdict says, for the doubler and for the other side: { dbl: 'yes' | 'no' | 'good' (too good), ans: 'take' | 'pass' (a beaver is a take) }
function refVerdict() {
  const t = cubeVerdict(cubeLevel(), S.pos.cube, S.pos.game).title, m = /^(No (?:re)?double|Too good to (?:re)?double|(?:Re)?[Dd]ouble), (take|pass|beaver)$/.exec(t);
  return m ? { title: t, dbl: /^No/.test(m[1]) ? 'no' : /^Too/.test(m[1]) ? 'good' : 'yes', ans: m[2] === 'pass' ? 'pass' : 'take' } : null;
}
// TACO: the step asked about (the first redouble, or for an answer the last take) against the board. null where the count and the engine's verdict
// don't agree, or the counts point both ways: the layout then decides, and the ladder is no help (the folded ladder still stands on the page).
function tacoReference(b, ask, v) {
  const n = TACO.of(b, S.pos.cube, S.pos.game.type === 'money'); if (n < 0 || !v) return null;
  const own = b.slice(1, 25).reduce((a, x) => a + Math.max(0, x), 0), L = TACO.table[n].map((s) => [...s].map(Number)), sum = L.map((a) => a.reduce((x, y) => x + y, 0)), k = ask === 'take' ? 1 : 0, R = L[k], N = sum[k];
  const out = []; for (let p = 24; p >= 7; p--) for (let i = 0; i < b[p]; i++) out.push(p);
  const open = own >= 11 ? [6, 5, 4, 3, 2, 1].filter((p) => b[p] < 2 && R[6 - p] >= 2) : [], ready = !out.length && !open.length, step = ['first redouble', 'last take', 'first pass'][k];
  const weaker = own >= N && !(own === N && ready), stronger = own < N && ready, level = own === N && ready; if (!weaker && !stronger && !level) return null;
  if (ask === 'double' ? (weaker ? v.dbl !== 'no' : v.dbl === 'no') : (weaker || level ? v.ans !== 'take' : v.ans !== 'pass')) return null;
  const moves = Math.max(out.length, open.length) + own - N, turns = Math.ceil(moves / 2), layout = [6, 5, 4, 3, 2, 1].filter((p, i) => R[i]).map((p) => `${p}:${R[6 - p]}`).join(' ');
  const facts = [`${refN(own, 'checker')} left against ${N}`, out.length ? `${out.length} still outside its home board (on its ${refPts([...new Set(out)].map(String))} point${new Set(out).size > 1 ? 's' : ''})` : '', open.length ? `its ${refPts(open.map(String))} point${open.length > 1 ? 's' : ''} open, where the reference has the point made` : ''].filter(Boolean);
  const name = `TACO-${n}`, what = `one White checker on the bar${n ? ` and ${n} more on White's three lowest points` : ', its last'}`;
  const end = ask === 'double' ? (weaker ? 'it is too early to redouble' : v.dbl === 'good' ? 'Blue is past the redouble: too good' : `Blue should redouble${v.ans === 'pass' ? ', and White should pass' : ', and White can still take'}`) : weaker || level ? 'White can take' : 'White should pass';
  const board = b.map((x, p) => (p === 0 ? b[0] : p < 25 && x < 0 ? x : p >= 1 && p <= 6 ? R[6 - p] : 0));
  return { id: `taco-${n}`, step, dir: weaker ? 'weaker' : stronger ? 'stronger' : 'level', board, cube: { value: 2, owner: 1 }, title: `${name}: the ${step}`, turns: weaker && own > N ? turns : 0,
    block: [`# The reference position of this decision: ${name}, the ${step}`, `- This position is a ${name}: ${what}. The reference is ${name}'s ${step}: Blue has ${refN(N, 'checker')} left, all in its home board (point:checkers ${layout}).`,
      `- The steps of ${name} by Blue's checkers left: first redouble at ${sum[0]}, last take at ${sum[1]}, first pass at ${sum[2]}${sum[1] === sum[2] ? ' (the layout decides between the last two)' : ''}.`,
      `- Blue here: ${facts.join('; ')}.`, `- So Blue's position is ${weaker ? 'weaker than' : stronger ? 'stronger than' : 'level with'} the reference${weaker && own > N ? `, at least ${refN(turns, 'turn')} short of it unless Blue rolls a double` : ''}; the engine's verdict (${v.title}) agrees.`].join('\n'),
    points: [`This is a ${name} position (${what}): say so in those words. The reference is ${name}'s ${step}: Blue has ${refN(N, 'checker')} left, all home; the line [reference board] stands under the bullet that says so.`,
      `Against it Blue is ${weaker ? 'weaker' : stronger ? 'stronger' : 'level'}: ${facts.join(', ')}${weaker && own > N ? `; at least ${refN(turns, 'turn')} short` : ''}. So ${end}.`] };
}
// ---- the other references (REFS, refs-table.js, made by tools/mk_references.py): which one is close enough, what differs, and the engine's check
// What is counted on a board (the doubler X, +): the points and blots by their own side's numbering where words are made of them.
function refFeat(b) {
  let oback = b[0], anc = 0, mback = b[25], manc = 0, home = 0, block = 0, blots = 0, ohome = 0, oblots = 0, mp = 25 * b[25], op = 25 * b[0], far = b[25] ? 25 : 0, near = b[0] ? 0 : 99;
  for (let p = 1; p <= 24; p++) {
    const x = b[p]; if (!x) continue;
    if (x > 0) { mp += p * x; far = Math.max(far, p); if (x === 1) blots++; else { if (p <= 6) home++; if (p >= 4 && p <= 9) block++; } if (p >= 18) { mback += x; if (x > 1 && !manc) manc = 25 - p; } }
    else { op -= (25 - p) * x; near = Math.min(near, p); if (x === -1) { if (p <= 18) oblots++; } else if (p >= 19) ohome++; if (p <= 7) { oback -= x; if (x < -1) anc = p; } }
  }
  return { obar: b[0], mbar: b[25], oback, anc, mback, manc, home, block, blots, ohome, oblots, lead: op - mp, contact: far > near };
}
// Each difference with the sign of whom it helps: + the doubler. The race counts from 5 pips on.
const REF_SIGN = { lead: 1, oback: 1, anc: -1, home: 1, block: 1, blots: -1, mback: -1, ohome: -1, oblots: 1 };
function refDiffs(f, r) { const o = {}; for (const [k, s] of Object.entries(REF_SIGN)) { const d = (f[k] - r[k]) * s; if (Math.abs(d) > (k === 'lead' ? 4 : 0)) o[k] = d; } return o; }
const refMoved = (a, b) => { let n = 0; for (let p = 1; p <= 24; p++) n += Math.abs(Math.max(a[p], 0) - Math.max(b[p], 0)) + Math.abs(Math.max(-a[p], 0) - Math.max(-b[p], 0)); return n / 2; };
// The same kind of position: as many on the bar, White's anchor on the same point or the next one, as many checkers back on each side or one more or less
const refKind = (f, r) => f.contact && f.obar === r.obar && f.mbar === r.mbar && !f.anc === !r.anc && Math.abs(f.anc - r.anc) <= 1 && Math.abs(f.oback - r.oback) <= 1 && !f.manc === !r.manc && Math.abs(f.mback - r.mback) <= 1;
const refBoardOf = (s) => parseXgid(`XGID=${s}:0:0:1:00:0:0:3:0:10`).board;
// The references close enough, the nearest first (the fewest checkers elsewhere): at most three visible differences, or four where at most 7 checkers stand
// elsewhere (the user, 1 January 2027). One on the line of the question; where none is near, one on the other line: it answers the other side's question.
function refNear(b, ask) {
  const f = refFeat(b), L = REFS.map(([id, line, kind, src, pos]) => { const rb = refBoardOf(pos), r = refFeat(rb); if (!refKind(f, r)) return null; const d = refDiffs(f, r), n = Object.keys(d).length, far = refMoved(b, rb); return n >= 1 && (n <= 3 || (n === 4 && far <= 7)) ? { id, line, kind, src, b: rb, f: r, d, n, far } : null; }).filter(Boolean).sort((x, y) => x.far - y.far || x.n - y.n);
  const own = L.filter((r) => r.line.includes(ask)).map((r) => ({ ...r, on: ask })), other = ask === 'take' ? 'double' : 'take';
  return own.length ? own : L.filter((r) => r.line.includes(other)).map((r) => ({ ...r, on: other }));
}
// One difference undone in the position itself, by moving one or two checkers of the side it is about: up to three ways, the plainest first (nothing else
// counted changes, or only towards the reference; as much of it undone as two moves can; the race left where it is as nearly as it goes).
const REF_MINE = { home: 1, block: 1, blots: 1, mback: 1, oback: -1, anc: -1, ohome: -1, oblots: -1 }, REF_KEYS = ['home', 'block', 'blots', 'mback', 'oback', 'anc', 'ohome', 'oblots'];
function refUndo(b, rb, k) {
  const f0 = refFeat(b), fr = refFeat(rb), sg = REF_MINE[k], out = [], seen = new Set(), gap0 = Math.abs(f0[k] - fr[k]);
  const moves = (x) => { const L = []; for (let a = 1; a <= 24; a++) if (x[a] * sg > 0) for (let t = 1; t <= 24; t++) if (t !== a && x[t] * sg >= 0) L.push([a, t]); return L; }, mv = (x, [a, t]) => { const y = x.slice(); y[a] -= sg; y[t] += sg; return y; };
  const see = (v, n) => {
    const key = v.join(); if (seen.has(key)) return; seen.add(key); const f = refFeat(v), red = gap0 - Math.abs(f[k] - fr[k]); if (red <= 0 || !f.contact || f.manc !== f0.manc) return; let more = 0;
    for (const j of REF_KEYS) if (j !== k && f[j] !== f0[j]) { if (Math.abs(f[j] - fr[j]) >= Math.abs(f0[j] - fr[j])) return; more++; }
    out.push({ v, red, rank: [more, -red, n, Math.abs(f.lead - f0.lead), refMoved(v, rb)] });
  };
  const one = moves(b).map((m) => mv(b, m)); one.forEach((v) => see(v, 1)); for (const v of one) for (const m of moves(v)) see(mv(v, m), 2);
  out.sort((x, y) => { for (let i = 0; i < 5; i++) if (x.rank[i] !== y.rank[i]) return x.rank[i] - y.rank[i]; return 0; });
  return out.filter((o) => o.rank[0] === out[0].rank[0] && o.red === out[0].red).slice(0, 3);
}
// How much the first double gains on waiting (line double), or how far Blue is past White's take (line take; + White should pass), at 3-ply, the cube in the centre:
// a reference stands near 0.
const REF_G = { cv: 1, co: 0, jac: 1, bea: 1, a1: 0, a2: 0, cr: 0 };
async function refValues(boards, on, g = REF_G) { return (await Promise.all(boards.map((b) => job({ cmd: 'cube', board: b, ply: 3, g })))).map((c) => { const t = c.is_beaver ? c.equity_dt / 2 : c.equity_dt; return on === 'double' ? Math.min(t, c.equity_dp) - c.equity_nd : t - c.equity_dp; }); }
// Does the comparison hold? null, or { dir, by, rows: each difference with what its test says }. Every difference but the race is undone in up to three
// ways: it is a reason where all of them move the decision its way, by 0.020 in the middle one. The reference stands only where the engine's verdict agrees with the direction
// and a tested difference that points there carries a quarter of the step or more.
async function refCheck(b, r, v, redo) {
  const ks = Object.keys(r.d).filter((k) => k !== 'lead'), ways = ks.map((k) => refUndo(b, r.b, k)), val = await refValues([b, r.b, ...ways.flat().map((w) => w.v)], r.on), by = val[0] - val[1];
  if (Math.abs(by) < GAP_MIN) return null;
  const up = by > 0, yes = r.on === 'double' ? v.dbl !== 'no' : v.ans === 'pass'; if (up !== yes && !(redo && up)) return null;
  let at = 2; const rows = ks.map((k, i) => { const s = Math.sign(r.d[k]), L = ways[i].map(() => s * (val[0] - val[at++])), m = L.slice().sort((x, y) => x - y)[Math.floor(L.length / 2)], held = L.length > 0 && Math.min(...L) > 0 && m >= GAP_MIN, share = held ? (s * m) / by : 0;
    return { k, d: r.d[k], held, share, turns: held && share > 0 && L.every((x) => Math.sign(val[0] - s * x) !== Math.sign(val[0])), way: ways[i].length ? ways[i][0] : null, tested: L.length > 0 }; });
  return rows.some((x) => x.share >= GAP_PART) ? { up, by, rows, evaluated: val.length } : null;
}
// The words of one counted difference: the position's count against the reference's, in each side's own numbering
function refCount(k, b, rb) {
  const mine = (x, t) => { const L = []; for (let p = 24; p >= 1; p--) if (t(x[p], p)) L.push(p); return L; }, his = (x, t) => { const L = []; for (let p = 1; p <= 24; p++) if (t(-x[p], p)) L.push(25 - p); return L; };
  const say = (x, on) => { const f = refFeat(x), pts = (L) => (L.length ? ` (${on} ${refPts(L.map(String))})` : '');
    return k === 'lead' ? (f.lead ? `${refN(Math.abs(f.lead), 'pip')} ${f.lead > 0 ? 'ahead' : 'behind'}` : 'level') : k === 'home' ? `${f.home}${pts(mine(x, (n, p) => n > 1 && p <= 6))}` : k === 'block' ? `${f.block}${pts(mine(x, (n, p) => n > 1 && p >= 4 && p <= 9))}` : k === 'blots' ? `${f.blots}${pts(mine(x, (n) => n === 1))}`
      : k === 'mback' ? `${f.mback}${pts(mine(x, (n, p) => n > 0 && p >= 18))}` : k === 'oback' ? `${f.oback}${pts(mine(x, (n, p) => n < 0 && p <= 7))}` : k === 'anc' ? `Blue's ${f.anc} point` : k === 'ohome' ? `${f.ohome}${pts(his(x, (n, p) => n > 1 && p >= 19))}` : `${f.oblots}${pts(mine(x, (n, p) => n === -1 && p <= 18))}`; };
  const what = { lead: 'The race: Blue is', home: "Blue's home points made", block: "Blue's points made from its 4 to its 9", blots: "Blue's blots", mback: "Blue's checkers still back (in White's home or on White's bar point)", oback: "White's checkers still back (in Blue's home or on Blue's bar point)", anc: "White's anchor", ohome: "White's home points made (White's own numbers)", oblots: "White's blots outside its home board (Blue's numbers)" }[k];
  return `${what}${k === 'lead' ? '' : ':'} ${say(b, 'on')} against ${say(rb, 'on')} in the reference`;
}
// What a tried way did, in words: "Blue's 20 to 16"
function refWay(b, w, k) { const side = REF_MINE[k] > 0 ? 'Blue' : 'White', s = REF_MINE[k], L = [], from = [], to = []; for (let p = 24; p >= 1; p--) { const d = (w[p] - b[p]) * s; for (let i = 0; i < Math.abs(d); i++) (d < 0 ? from : to).push(p); } from.forEach((p, i) => L.push(`from ${p} to ${to[i]}`)); return `a ${side} checker moved ${L.join(' and one ')}`; }
// The other references: { id, step, dir, board, cube, title, block, points } as tacoReference gives it, or null
async function farReference(b, ask, v, tried) {
  const redo = S.pos.cube.owner === 1, verb = redo ? 'redouble' : 'double';
  for (const r of refNear(b, ask).slice(0, 3)) {
    tried.n++; const c = await refCheck(b, r, v, redo); if (!c) continue; tried.boards += c.evaluated;
    // a redouble asks for more than a first double: the same reference, and a clear improvement on it. Stronger and still no redouble: not by enough; or, well past it, the first
    // double's extra, the gammons the Jacoby rule holds back until the cube is turned (tested: the same board without the rule)
    let end = '', why = '';
    if (r.on === 'double') {
      if (!c.up) end = redo ? 'it is too early to redouble' : 'it is too early to double';
      else if (v.dbl === 'yes') end = `Blue should ${verb}, and White ${v.ans === 'pass' ? 'should pass' : 'can still take'}`;
      else if (v.dbl === 'good') { end = `Blue is too good to ${verb} and plays on for the gammon`; why = 'with the cube on its side Blue wins a full gammon without turning it'; }
      else if (c.by < 0.06) end = 'Blue is stronger than a bare first double, but not by enough to give up its own cube: no redouble';
      else { const [a, n] = [await refValues([b], 'double'), await refValues([b], 'double', { ...REF_G, jac: 0 })]; if (a[0] - n[0] < 0.06) continue; end = 'Blue is clearly stronger than a bare first double, and still it should not redouble'; why = 'a first double also makes the gammons count (the Jacoby rule); a redouble gains nothing of the kind, since with a turned cube they count already'; }
    } else end = c.up ? 'White should pass' : 'White can take';
    const other = r.on !== ask, name = `the reference of ${r.src} (${r.kind})`, at = r.on === 'double' ? 'doubling for the first time and waiting are about equal there' : 'taking and passing are about equal there', dir = c.up ? 'stronger' : 'weaker';
    const tell = (x) => (x.held ? (x.share > 0 ? (x.share >= GAP_CAUSE ? 'by test a main reason' : 'by test part of the reason') : 'by test it counts, but it points the other way') : x.tested ? 'by test not a reason: don\'t give it as one' : 'not tested: name it, but not as a reason');
    const lead = r.d.lead ? [`- ${refCount('lead', b, r.b)}. Not tested (the race can't change by itself): it points ${r.d.lead > 0 === c.up ? 'the same way' : 'the other way'}; name it, but not as the reason.`] : [];
    const row = (x) => `- ${refCount(x.k, b, r.b)}. It makes Blue ${x.d > 0 ? 'stronger' : 'weaker'}; ${tell(x)}.${x.turns && !redo && r.on === ask ? ` Without it (${refWay(b, x.way.v, x.k)}) the decision turns.` : ''}`, L = c.rows.slice().sort((x, y) => y.share - x.share), main = L.filter((x) => x.share >= GAP_PART), back = L.filter((x) => x.share < 0);
    const said = (x) => refCount(x.k, b, r.b).replace(' in the reference', '');
    return { id: r.id, step: r.on, dir, board: r.b, cube: { value: 1, owner: 0 }, title: `${r.src}: ${r.on === 'double' ? 'a borderline double' : 'a borderline take'}`, key: /(page|quiz) [\d-]+$/.exec(r.src)[0], far: r.far, diffs: r.n, by: +c.by.toFixed(3), main: main.map((x) => x.k).join('+'),
      block: [`# The reference position of this decision: ${r.src}`, `- ${r.src}: ${r.kind}, on the ${r.on} line in a cash game: ${at}. Blue is on roll there too, with the cube in the centre${redo ? ' (a first double; here Blue owns the cube)' : ''}. ${r.far} checkers stand elsewhere.`, '- What differs, this position against the reference:', ...L.map(row), ...lead,
        `- So Blue's position is ${dir} than the reference; the engine's verdict (${v.title}) ${redo && c.up && v.dbl === 'no' ? 'asks for more than that on a redouble' : 'agrees'}: ${end}${why ? `, because ${why}` : ''}.`,
        ...(redo ? ["- A redouble asks for more than a first double: Blue gives up its own cube. The reference is a first double's, so a redouble needs a clear improvement on it."] : []),
        ...(other ? [`- **Which question it answers:** ${r.on === 'take' ? "White's (take or pass), not Blue's (to double or to wait)" : "Blue's (to double or to wait), not White's (take or pass)"}. Say so: it shows ${r.on === 'take' ? (c.up ? 'that White has no take' : 'how easy the take is') : (c.up ? 'that the double is clear' : 'that the double comes too early')}; the other question rests on the other bullets.`] : [])].join('\n'),
      points: [`The reference position is ${name}: a borderline ${r.on === 'double' ? 'double' : 'take'} in a cash game (${at}). The line [reference board] stands under the bullet that says so.`,
        `Against it Blue is ${dir}. ${main.length > 1 ? 'The reasons' : 'The reason'}, by test: ${main.map(said).join('; ')}.${back.length ? ` The other way: ${back.map(said).join('; ')}.` : ''}`,
        ...(redo && r.on === 'double' ? [`The reference is a first double's, and a redouble asks for a clear improvement on it, since Blue gives up its own cube. So ${end}${why ? `, because ${why}` : ''}.`] : [other ? `This reference answers ${r.on === 'take' ? "White's question, not whether Blue should double" : "Blue's question, not whether White can take"}: ${r.on === 'take' ? (c.up ? 'White should pass' : 'White has an easy take') : end}.` : `So ${end}.`])] };
  }
  return null;
}
// The board in the kept text: a ```refboard block that md() draws (shared/md.js), made so that it reads as words too where it is not drawn: its name, its
// XGID seen from the bottom (the user's side), and who stands there and who doubles. In the colours on screen.
function refBlock(f) {
  const turned = refAsk() === 'take', b = turned ? flip(f.board) : f.board, me = nameSwap('Blue'), op = nameSwap('White'), c = f.cube, redo = c.owner ? 'redoubles' : 'doubles';
  const x = toXgid({ board: b, cube: { value: c.value, owner: turned && c.owner ? 3 - c.owner : c.owner }, dice: null, game: S.pos.game }).replace(/^(XGID=[^:]*:[^:]*:[^:]*:)1:/, (m, a) => `${a}${turned ? -1 : 1}:`);
  return `\`\`\`refboard\n${f.title}\n${x}\n${turned ? op : me} at the bottom; ${me} ${redo}\n\`\`\``;
}
const REF_MARK = /^[ \t]*(?:[-*\u2022][ \t]+)?\[reference board\][ \t]*$/m;
// The same text without the drawing, the reference's name and XGID in words: for a copy, a packet, an earlier answer in a prompt
function refWords(t) { return String(t || '').replace(/^```refboard[ \t]*\n([\s\S]*?)^```[ \t]*$/gm, (m, s) => { const L = s.trim().split('\n'); return L.length === 3 ? `(Reference board: ${L[0]}. ${L[1]}; ${L[2]})` : m; }); }
// The board put in: in the place of the writer's line; without one, under the first line that names the reference, or else at the end. f null, or a
// follow-up (again) without the line: none.
function refIn(text, f, again) {
  let t = String(text || ''); const all = new RegExp(REF_MARK.source, 'gm');
  if (f && !t.includes('```refboard')) {
    const block = refBlock(f);
    if (REF_MARK.test(t)) t = t.replace(REF_MARK, () => block);
    else if (!again) { const L = t.split('\n'), i = L.findIndex((l) => /^\s*[-*\u2022]\s/.test(l) && l.includes(f.key)); if (i >= 0) L.splice(i + 1, 0, block); else L.push('', block); t = L.join('\n'); }
  }
  return t.replace(all, '').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}
// The rule's entry (rules-list.js). The reference stays on the explanation (x.refb) for the board the page puts in.
const REFERENCE_RULE = { name: 'reference', kind: 'cube', cards: { 'reference.md': { REFERENCE_RULES, REFERENCE_FACT } }, keeps: { reference: 'reference' }, failed: 'the reference position failed', late: true, says: (x, o) => `${x.refb.title}: ${o.rec.reference.dir}${o.rec.reference.line && o.rec.reference.line !== o.rec.reference.ask && !/^taco/.test(o.rec.reference.id) ? ' (the other side\'s question)' : ''}`, fact: { of: REFERENCE_RULES, say: REFERENCE_FACT },
  fits: (c) => { c.x.refb = null; const g = S.pos.game, b = S.pos.board; if (c.opening || g.type !== 'money' || !g.jacoby || S.pos.cube.owner === 2 || !refVerdict()) return null; const ask = refAsk(), tc = TACO.of(b, S.pos.cube, true) >= 0;
    const f = tc ? tacoReference(b, ask, refVerdict()) : null; return f ? { f } : !tc && refNear(b, ask).length ? { far: true } : null; },
  run: async (c, fit) => {
    if (fit.far) c.step('Deep pass: comparing with the nearest reference position\u2026'); c.mark(fit.far ? 'engine: the reference position' : 'page: the reference position');
    const tried = { n: 0, boards: 0 }, f = fit.f || await farReference(S.pos.board, refAsk(), refVerdict(), tried), rec = { ask: refAsk(), ...(fit.far ? { tried: tried.n } : {}) };
    if (!f) return { rec: { reference: { fires: false, ...rec, secs: c.secs() } } };
    c.x.refb = { board: f.board, cube: f.cube, title: f.title, key: f.key || f.title.split(':')[0] };
    return { block: `${f.block}\n\n${REFERENCE_RULES}`, points: f.points, words: `the reference position (${f.title})`, rec: { reference: { id: f.id, ...rec, line: f.step, dir: f.dir, ...(fit.far ? { far: f.far, diffs: f.diffs, by: f.by, main: f.main } : {}), secs: c.secs() } } };
  } };
// ------------------------------------------------------------- the list of rules (30 December 2026; how one is added: rules/README.md)
// A rule is one module (rule-*.js) with its text inside, and gives one entry; the deep pass (deep-pass.js), the fact verifier's prompt and the
// timing record (copy.js) and the tools offered to Claude (deeper.js) walk this list and are not edited for a new rule. An entry:
//   name    its name: here, in rules/positions.json, for tools/reach.py
//   kind    'checker' or 'cube': the decisions it is asked about (a checker rule only where there is a second play to compare)
//   cards   { 'hitrole.md': { HITROLE_RULES, HITROLE_FACT } }: its card in rules/cards and the constants whose text the card holds, word for
//           word (tests/build/test_rules.py)
//   keeps   { hitrole: 'hitrole' }: its key in the timing record, and the field of the explanation (x) the record is kept in
//   fits    (c) => does it fit? What it gives back (anything but null, false, 0 or '') is handed to run. May ask the engine.
//   run     async (c, fit) => null, or { block, rec, words }: block, the figures and the rule's text for the deep data (without one the
//           writer is told nothing); rec, { hitrole: {...} }, small and flat, no arrays in arrays (the database refuses them); words, what
//           the stamp's engine line says
//   failed  what the engine line says when it threw ("the hit checker's role failed")
// and only where it needs them:
//   fact    { of: HITROLE_RULES, say: HITROLE_FACT }: the fact verifier's clause, given where the text's first line is in the data (or: a second text of the rule's, the same)
//   tool    (T, g) => a tool offered to Claude where the rule fired
//   early   async (c) => a hook before the Why step, kept in c.early[name]; c.start(name) there starts its own engine copies (c.take(name)
//           hands them to run; what is not taken is ended)
//   points  run may give back `points`, a list: finished sentences with this position's own counts that the text may not leave out (rules/cards/points.md)
//   stands  'first' or 'last': its block before or after the others'; else the blocks stand in the list's order
//   timing  (rec) => what of its record goes into the timing record; else all of it
//   errorIn (fit) => under which of its keys an error is kept; else the first
//   off     ['p2', 'the pay-now test']: its switch on the before-and-after screen (SCREEN.off), and its name there
//   says    (x, out) => a few words for tools/reach.py's list: what the rule says there
//   late    true: whether it fires is known only after its work (tools/reach.py then does the work too)
// A rule that throws, in early, fits or run, never breaks an explanation: { error } under its key, "... failed" in the engine line, no block.
//
// The order is the order the rules run in, which is the order of the engine line's words; a later one uses what an earlier one valued (c.known).
const RULE_LIST = [
  PAYNOW_RULE, NEXTTURN_RULE, STRUCTURE_RULE, TEMPO_RULE, DOUBLEHIT_RULE, ACEPOINT_RULE, GAMMONTRADE_RULE, GAMMONS_RULE, HITROLE_RULE, GOALKEEPER_RULE, PRIME_RULE, PRIMEEDGE_RULE, WHATIF_RULE, CASHCOUNT_RULE, PROSPECT_RULE,
  TOOGOOD_RULE, WAITDOUBLE_RULE, CUBESIDES_RULE, REFERENCE_RULE,
];
const ruleError = (e) => ({ error: String((e && e.message) || e).slice(0, 200) });
// What the rules share (c). Both kinds: x (the explanation), step (the line on the screen), mark (a timed step), g, pre (the board before the
// roll), opening, known (evaluations at VARIANTS_PLY with White on roll, by board: valuesKnown), secs() since the rule began. A checker play: best
// and cmp (the two plays compared), rows3 (White's 3-ply replies, by play name), why (the Why groups), top and facts (the top plays and their
// facts), shots() (White's shots after the two plays), factsOf(p). A cube decision: jo, the Jacoby-off verdict once "too good" worked it out.
function rulesContext(kind, x, step, o) {
  const c = { kind, x, step, g: S.pos.g, pre: S.pos.board, known: new Map(), early: {}, broken: {}, copies: {}, t0: performance.now(), ...o };
  c.mark = (name) => { if (step.mark) step.mark(name); };
  c.secs = () => Math.round(performance.now() - c.t0) / 1000;
  c.factsJob = (plays) => job({ cmd: 'facts', afters: plays.map((p) => p.b), before: c.pre, g: c.g });
  let shots = null;
  c.shots = () => (shots = shots || c.factsJob([c.best, c.cmp]).then((f) => [f[0].shots, f[1].shots]));      // one job, whoever asks first
  c.factsOf = async (p) => { const i = (c.top || []).indexOf(p); return i >= 0 && c.facts ? c.facts[i] : (await c.factsJob([p]))[0]; };
  c.start = (name) => { c.copies[name] = pnBurst(); };
  c.take = (name) => { const b = c.copies[name] || null; delete c.copies[name]; return b; };
  const mine = RULE_LIST.filter((r) => r.kind === kind), sw = mine.filter((r) => r.off), off = SCREEN.off || {};
  c.offs = sw.filter((r) => off[r.off[0]]);
  x.stepsOff = c.offs.length ? Object.fromEntries(sw.map((r) => [r.off[0], c.offs.includes(r)])) : null;
  c.rules = kind === 'checker' && !c.cmp ? [] : mine.filter((r) => !c.offs.includes(r));
  for (const r of mine) for (const f of Object.values(r.keeps)) x[f] = null; x.pageTests = null; x.varPly = 0;
  return c;
}
// The hooks before the Why step, and the end of engine copies nobody took.
async function rulesEarly(c) {
  for (const r of c.rules) if (r.early) try { c.early[r.name] = await r.early(c); } catch (e) { c.broken[r.name] = e || new Error('it failed'); }
}
function rulesEnd(c, only) { for (const n of only ? [only] : Object.keys(c.copies)) { const b = c.take(n); if (b) b.pool.terminate(); } }
// The rules of this decision, one after the other: their blocks as one text for the deep data; their records on x, their words in x.deepEngine.
async function rulesRun(c) {
  const x = c.x, blocks = { first: [], mid: [], last: [] }, points = [];
  for (const r of c.rules) {
    let fit = null, out = null; c.t0 = performance.now();
    try {
      if (c.broken[r.name]) throw c.broken[r.name];
      fit = await r.fits(c); out = (fit && await r.run(c, fit)) || {};
      for (const [k, v] of Object.entries(out.rec || {})) x[r.keeps[k]] = v;
    } catch (e) {
      const keys = fit && r.errorIn ? r.errorIn(fit) : Object.keys(r.keeps).slice(0, 1);
      for (const k of keys) x[r.keeps[k]] = ruleError(e);
      out = { words: r.failed }; rulesEnd(c, r.name);
    }
    if (out.words) x.deepEngine += `; ${out.words}`;
    if (out.block) blocks[r.stands || 'mid'].push(`\n\n${out.block.replace(/^\n+/, '')}`); points.push(...(out.points || []));
  }
  rulesEnd(c);
  if (c.offs.length) x.deepEngine += `; ${c.offs.map((r) => r.off[1]).join(' and ')} switched off on the screen`;
  return [...blocks.first, ...blocks.mid, ...blocks.last].join('') + pointsText(points);
}
// (1 January 2027) The points a text must hold (rules/cards/points.md): what the page has worked out for this position and a text may not leave out, last
// in the deep data, numbered; the fact verifier looks for each, and one that is missing starts the revision (verifyDeep: `left`, not counted as wrong).
const POINTS_RULES = "# The points of this text: the rule (the numbered points are above, worked out by the page for this position)\n- **Each point stands in the text once, with its counts, in your own words:** one that begins \"Summary:\" in the summary, the others in the bullets in this order, two or three to a bullet where they belong together. They come first: what another rule asks for goes beside them or stays out. Where the points need it the text may run to about 400 words.\n- A point that a tool's answer contradicts is left out.";
const POINTS_FACT = "The data ends with numbered points that the analysis must hold. Look for each one: a point that is missing, or that stands there without its counts, is a problem of its own: \"claim\": \"(left out)\" and the point in a few words, \"verdict\": \"unsupported\", \"evidence\": \"point N of the data\", \"fix\": the sentence to add and the bullet it goes into. A point given in other words is there.";
const pointsText = (L) => (L.length ? `\n\n# The points this text must hold\n${L.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n${POINTS_RULES}` : '');
// Boards valued as `variants` values them (Blue's equity with White on roll): only those not in `known`, which then holds them all.
async function valuesKnown(boards, g, known, ply = VARIANTS_PLY) {
  const need = boards.filter((b, i) => !known.has(b.join()) && boards.findIndex((y) => y.join() === b.join()) === i);
  const got = need.length ? await varValues(need, g, ply) : [];
  need.forEach((b, i) => known.set(b.join(), got[i]));
  return { cubes: boards.map((b) => known.get(b.join())), evaluated: need.length };
}
// (1 January 2027) The level the tests of this decision are made at: 3-ply, as `variants` values a position; 4-ply where the two plays are less than GAP_MIN
// apart at 3-ply (or the other way round) and GAP_MIN or more in the ranking that decided (4-ply or a rollout). Two flaw reports of 31 December: the tests
// had the answers and read none of them. { ply, gap, known }; kept on the explanation (x.varPly) for the writer's and the verifier's own `variants`.
async function testLevel(c) {
  if (c.level) return c.level;
  const two = [c.best.b, c.cmp.b], at = async (ply, known) => { const { cubes } = await valuesKnown(two, c.g, known, ply); return { ply, known, gap: cubes[1].equity_nd - cubes[0].equity_nd }; };
  let L = await at(VARIANTS_PLY, c.known); if (L.gap < GAP_MIN && c.cmp.err >= GAP_MIN && VARIANTS_PLY < 4) L = await at(4, new Map());
  c.x.varPly = L.ply; return (c.level = L);
}
// (31 December 2026) The gap tests a rule has the page make, instead of asking the writer for them: tests, [{ label, change }], change a function
// (board, 0 for the best play or 1 for the other) => the board after the change, or null where it can't be made; the same change after both compared plays, valued as `variants` with
// `versus` values it (at testLevel's level), in one list of jobs; or { label, g }: the boards as they are in another game (the cube on White's side). A test that can be made
// after one play only is left out. They count as made: kept on the explanation (x.pageTests) under their labels, for the tool `reasons` and the fact verifier's list (deepTools,
// reasonsBlock). One that an earlier rule made (the same label) is not made again: its row is given back.
async function pageTests(c, tests) {
  const lev = await testLevel(c), had = new Map((c.x.pageTests || []).map((r) => [r.label, r])), fresh = tests.filter((t) => !had.has(t.label));
  const at = fresh.filter((t) => t.change).map((t) => ({ t, a: t.change(c.best.b.slice(), 0), b: t.change(c.cmp.b.slice(), 1) })).filter((r) => r.a && r.b), base = [c.best.b, c.cmp.b];
  const { cubes, evaluated } = await valuesKnown([...base, ...at.flatMap((r) => [r.a, r.b])], c.g, lev.known, lev.ply), v = cubes.map((y) => -y.equity_nd), gu = v[0] - v[1], gaps = new Map(at.map(({ t }, i) => [t, v[2 + 2 * i] - v[3 + 2 * i]]));
  const other = fresh.filter((t) => t.g), vo = await Promise.all(other.map((t) => varValues(base, t.g, lev.ply))); other.forEach((t, i) => gaps.set(t, vo[i][1].equity_nd - vo[i][0].equity_nd));
  const rows = fresh.filter((t) => gaps.has(t)).map((t) => { const gap = gaps.get(t); return { after: c.best.name, versus: c.cmp.name, label: t.label, kind: 'gap', gap_unchanged: gu, gap, share: gapShare(gu, gap), page: true }; });
  c.x.pageTests = [...(c.x.pageTests || []), ...rows];
  return { gap: gu, rows: tests.map((t) => had.get(t.label) || rows.find((r) => r.label === t.label)).filter(Boolean), evaluated: evaluated + 2 * other.length };
}
// Is there a play within `within` of the best, not one of the two compared, that has the feature f (p => ...)? Then the feature is not what separates
// them: a rule about it says so or stays silent (the judge's reading of the reach lists, 31 December 2026).
const nearlyBest = (c, f, within = GAP_MIN) => (c.top || []).find((p) => p !== c.best && p !== c.cmp && p.name !== c.cmp.name && p.err <= within && f(p)) || null;
// What a test's share says, in words (the limits are the gap test's own: GAP_CAUSE, GAP_PART).
function shareWords(s) {
  if (s == null) return 'the two plays are too close for the test to show a cause';
  if (s >= 1.1) return 'the whole gap goes, and the other play becomes the better one';
  if (s >= 0.9) return 'the whole gap goes: the two plays are about equal';
  if (s >= 0.75) return 'most of the gap goes';
  if (s >= GAP_CAUSE) return 'half the gap or more goes';
  if (s >= GAP_PART) return 'part of the gap goes, less than half';
  if (s > -0.1) return 'the gap stays: not a reason';
  return 'the gap grows: not a reason';
}
// The rules' part of a run's timing record, or null; the keys in the order they always had (a cube decision's is not the list's).
const CUBE_KEYS = ['waitdouble', 'cubesides', 'toogood', 'reference'];
function rulesRecord(x) {
  const o = {}, at = (r) => (r.kind === 'cube' ? CUBE_KEYS.indexOf(r.name) : -1);
  for (const r of RULE_LIST.slice().sort((a, b) => at(a) - at(b))) {
    for (const [k, f] of Object.entries(r.keeps)) if (x[f]) o[k] = r.timing && !x[f].error ? r.timing(x[f]) : x[f];
    if (r === NEXTTURN_RULE && x.stepsOff) o.off = x.stepsOff;
  }
  return Object.keys(o).length ? o : null;
}
// The fact verifier's clauses of the rules whose text is in the data (the hit checker's came last, and stays there).
function rulesFacts(base) {
  const s = String(base), has = (r) => r.fact && [r.fact.of, r.fact.or].some((t) => t && s.includes(t.slice(0, t.indexOf('\n'))));
  return RULE_LIST.filter(has).sort((a, b) => !!a.fact.last - !!b.fact.last).map((r) => ' ' + r.fact.say).join('') + (s.includes(POINTS_RULES.slice(0, POINTS_RULES.indexOf('\n'))) ? ' ' + POINTS_FACT : '');
}
// The tools of the rules that fired on the open explanation.
const rulesTools = (kind, T, g) => RULE_LIST.filter((r) => { const v = r.tool && r.kind === kind && S.explain && S.explain[Object.values(r.keeps)[0]]; return v && !v.error; }).map((r) => r.tool(T, g));
// (29 December 2026) A cube decision is rolled out before anything else is worked out for it, as a checker play's close plays are: the
// verdict, the table, the rules' facts below and the text then rest on the same rollout, and so do the panel and what BG Play keeps.
// Not where no contact is left (a race, a bear-off: the user's decision, 4-ply is right there), nor where there is nothing to decide.
// Its own jobs on the pool, never startRollout, which restarts a busy engine. '' once it is rolled out (now, or before); else why not.
async function deepCube(r, g, step) {
  const P = ROLLOUT.standard, { board, cube, game } = S.pos, mark = (n) => { if (step.mark) step.mark(n); };
  if (cube.owner === 2 || (game.type === 'match' && game.crawford)) return 'no cube to turn';
  if (isRace(board)) return 'no contact left';
  if (r.rollout && r.rollout.done && ROLLOUT.takes(r.rollout.preset, r.rollout.eng)) { mark('engine: no rollout needed (the cube decision already rolled out)'); return ''; }
  mark('engine: rollout of the cube decision');
  const t0 = performance.now(), jobs = ROLLOUT.cube(board, P, g), far = jobs.map(() => 0), show = () => step(`Deep pass: rolling out the cube decision… ${Math.round(100 * far.reduce((a, b) => a + b, 0) / far.length)}%`);
  show();
  const out = await Promise.all(jobs.map((m, i) => job(m, ([d, n]) => { far[i] = d / n; show(); })));
  r.rollout = roCube(P, out, g, (performance.now() - t0) / 1000);
  if (S.res === r && RO_HOST.kept) RO_HOST.kept('explanation');
  if (S.res === r && !S.explain && S.mode === 'results') render();            // (the explanation was left meanwhile: the panel shows the rollout)
  return '';
}
async function deepEnginePass(x, step) {
  const r = S.res, g = S.pos.g;
  // the ranking (a cube's 4-ply) first, where the explanation was opened before its end: what is rolled out, and what Claude is told, goes
  // by it. null, here and below: another decision has been opened meanwhile, and nothing of it may come into this one's facts
  while (!r.done && !r.error && S.res === r) await bgSleep(50);
  // the whole of the background pass's list, for a checker play: also what the quick explanation did not wait for (bgFinish)
  if (r.kind === 'checker' && S.res === r) x.bgd = await bgFinish(r, () => { if (step.mark) step.mark('engine: the rest of the 4-ply list'); step('Deep pass: finishing the engine’s list at 4-ply…'); });
  if (S.res === r && RO_HOST.have) await RO_HOST.have(r);
  if (S.res !== r) return null;
  if (r.kind !== 'checker') {
    const no = await deepCube(r, g, step); if (S.res !== r) return null;
    x.deepCase = { hidden: false }; x.deepEngine = no ? `Open Sage at 4-ply (${no})` : 'Open Sage, a rollout of the cube decision';
    const blocks = await rulesRun(rulesContext('cube', x, step, { opening: isOpening(S.pos.board) }));        // the rules (rules-list.js): too good, double now or wait, both sides
    const v4 = cubeVerdict(r.levels[r.depth], S.pos.cube, S.pos.game).title, turned = !no && v4 !== cubeVerdict(cubeLevel(), S.pos.cube, S.pos.game).title;
    const how = no ? `4-ply evaluation (${no}: not rolled out)` : `rollout of the cube decision at truncated3 (3-ply early, 2-ply late, truncated at 7 moves, ${ROLLOUT.cubeGames(ROLLOUT.standard)} games; standard error ${Math.max(r.rollout.L.nd_se || 0, r.rollout.L.dt_se || 0).toFixed(3)})`;
    return `# Deep pass (the project's deep pass for a cube decision, on the phone)\nThe cube verdict above is Open Sage's ${how}; the Cube section (Blue's 21 rolls grouped, with market losers) is in the data above.${turned ? `\nThe rollout overturned the 4-ply verdict, which was ${v4}.` : ''}${blocks}`;
  }
  // (29 December 2026) What is rolled out goes by the ranking without any rollout (rankedBare), and what Claude is told is the same whether
  // a play was rolled out now or before: "Roll out" by hand at Standard is taken as it is, and only what is missing is rolled out; one
  // at Quick is a lower rung, rolled out again at Standard (roRound: no Quick value stays beside it).
  const P = ROLLOUT.standard, bare = rankedBare(), plural = (n) => `${n} play${n === 1 ? '' : 's'}`;
  const opening = r.book ? r.book.turn < 3 : isOpening(S.pos.board);
  if (!opening && bare.length > 1) {
    const roll = async (L, say) => {
      const far = L.map(() => 0), show = () => step(`${say}… ${Math.round(100 * far.reduce((a, b) => a + b, 0) / L.length)}%`);
      show(); const out = await Promise.all(L.map((p, i) => job(ROLLOUT.play(p.b, P, g), ([d, n]) => { far[i] = d / n; show(); })));
      roRound(r, P, L.map((p) => p.ref), out);
    };
    // the play asked about and, where that is the best one, the runner-up: by the bare ranking too, as an explanation opened before any rollout has them
    const pick = roFirst(bare, x.t.sel.name), need = pick.filter((p) => !roGood(p.ref)), had = pick.length - need.length;
    if (step.mark) step.mark(need.length ? `engine: rollout of ${plural(need.length)} (${had} more already rolled out)` : `engine: no rollout needed (${plural(had)} already rolled out)`);
    if (need.length) await roll(need, `Deep pass: rolling out ${plural(need.length)}${had ? ` (${had} already rolled out)` : ''}`); else roRound(r, P, [], []);
    if (S.res !== r) return null;
    // close.py's second round: a play left out that now lands within 0.08 of the rolled-out best
    const more = ROLLOUT.second(rankedBare(5), (p) => roGood(p.ref), pick.length);
    if (more.length) {
      if (step.mark) step.mark(`engine: rollout, second round, ${plural(more.length)}`);
      await roll(more, `Deep pass: second round, rolling out ${more.length} more play${more.length > 1 ? 's' : ''}`);
      if (S.res !== r) return null;
    }
    if ((need.length || more.length) && RO_HOST.kept) RO_HOST.kept('explanation');
  }
  const after = ranked(), best = after[0], ros = after.filter((p) => p.lv === 5);
  const roLine = opening ? (r.book ? `Opening move (turn ${r.book.turn}): ranked from the ${r.book.src} (${r.book.srcNote}), never rolled out, as the project does; plays the book doesn't list are costed by the engine against the book's best play and never below its worst listed play.` : 'Opening move (turn 1 or 2) the book has no page for: not rolled out; the ranking is the engine\'s.')
    : bare.length < 2 ? 'Only one legal play.' : `Close-plays rollout at truncated3 (3-ply early, 2-ply late, truncated at 7 moves, ${P.n} games per play): ${plural(ros.length)} (${ros.map((p) => p.name).join('; ')}).`;
  x.deepEngine = opening ? `${r.book ? r.book.src : 'Open Sage'}, no rollout (an opening move)` : bare.length < 2 ? 'Open Sage, one legal play' : `Open Sage, rollout of ${plural(ros.length)}`;
  const cmp = x.t.sel.name !== best.name ? after.find((p) => p.name === x.t.sel.name) : after[1];
  const lines = after.slice(0, 8).map((p, i) => `${i + 1}. ${p.name} | equity ${p.e.toFixed(3)} | cost ${p.err.toFixed(3)} | ${lvTxt(p)}${p.unlisted ? ' (not in the book)' : ''}`);
  // the one place where Claude is given a rolled-out play's figure from before the rollout: where it put another play first (rules, 3: Confidence)
  const first = bare[0], stored = !!first.book, was = (p) => bare.find((q) => q.name === p.name).err, gap = (e) => (e < 0.0005 ? 'level with' : `${e.toFixed(3)} ahead of`);
  const turned = opening || first.name === best.name ? '' : `The rollout overturned the ${stored ? 'stored 3-ply' : '4-ply'} order: ${stored ? 'in the stored 3-ply list' : 'at 4-ply'} the best play was ${first.name}, ${gap(was(best))} ${best.name}${
    cmp && cmp.name !== first.name && was(cmp) < was(best) ? `; ${cmp.name}, the play compared, was ${gap(was(best) - was(cmp))} it as well` : ''}.`;
  const ties = after.filter((p) => p !== best && p.lv === 5 && p.err < 0.01).map((p) => p.name);
  let why = null, facts = [];
  // White's replies are chosen at 3-ply among the screened replies (the 8 best at 1-ply, within 0.16 of the best;
  // the 16 within 0.32 where the 3-ply values scatter those), as the project's toolkit does (the user's decisions of
  // 2026-11-28 and 2026-11-29), so the hit counts here and in a chat agree.
  const rows3 = (x.rows3 = x.rows3 || new Map()), top5 = after.slice(0, 5);          // by play name; the tools reuse them
  // the rules (rules-list.js): what must begin before the Why step now (engine copies of their own), the rules themselves after the facts
  const rc = rulesContext('checker', x, step, { best, cmp, opening, rows3, top: top5 });
  await rulesEarly(rc);
  try {             // (the Why step and the facts: a failure there ends the extra copies too)
  if (cmp) {
    if (step.mark) step.mark('engine: 3-ply replies after the two compared plays');
    let rolled = 0; const say = () => step(`Deep pass: White's replies after ${best.name} and ${cmp.name}, each chosen at 3-ply… ${rolled} of 42 rolls`);
    const tick = () => { rolled++; say(); };
    say();
    const [A, B] = await Promise.all([replyRows3(best.b, g, tick), replyRows3(cmp.b, g, tick)]);
    rows3.set(best.name, A); rows3.set(cmp.name, B);
    why = await job({ cmd: 'whyGroup', A, B, ply: 3 });
  }
  if (step.mark) step.mark('engine: facts for the top plays');
  step('Deep pass: facts for the top plays…');
  facts = await job({ cmd: 'facts', afters: top5.map((p) => p.b), before: S.pos.board, g });
  for (const [i, p] of top5.entries()) {       // the rolls on which White's reply really hits, from the 3-ply replies
    if (!facts[i].white_best_reply) continue;
    if (rows3.has(p.name)) facts[i].white_best_reply = replyHits3(rows3.get(p.name));
    else { delete facts[i].white_best_reply; facts[i].white_best_reply_note = 'not computed up front for this play: call play_facts for its reply counts (chosen at 3-ply) if the answer needs them'; }
  }
  top5.forEach((p, i) => withBackGame(facts[i], p.b));            // back_game after the play, when a side is in one
  } catch (e) { rulesEnd(rc); throw e; }
  rc.why = why; rc.facts = facts;
  const blocks = await rulesRun(rc);
  const bookOp = { bookOpening: !!(r.book && opening) }, same = causeHidden(why, bookOp), back = same ? 0 : groupsCancel(why, bookOp), hidden = same || back > 0;
  x.deepCase = { hidden, ...(back ? { cancel: +back.toFixed(2) } : {}), best: best.name, other: cmp ? cmp.name : null, top: why && why.groups && why.groups.length ? { group: why.groups[0].group, part_of_gap: why.groups[0].part_of_gap } : null };
  return `# Deep pass (the project's deep pass for a checker play, computed on the phone with the same engine)
${roLine}
Ranking (cost = equity behind the best; rolled-out plays are compared with rolled-out plays):
${lines.join('\n')}${turned ? `\n${turned}` : ''}${opening ? '\n' : ''}${bookPromptText()}${ties.length ? `\nWithin 0.01 of the best after the rollout: ${ties.join('; ')} (too close to separate at truncated3; a full rollout could).` : ''}
${why ? `\n# Why section at 3-ply: ${best.name} (best) against ${cmp.name}
White's best reply to each of its 21 rolls after each play (each reply chosen at 3-ply among White's leading replies: the 8 best at 1-ply, within 0.16 of the best, or the 16 within 0.32 where the 3-ply values move those far apart; the project's toolkit chooses the same way), grouped by what it does after ${best.name} | after ${cmp.name}; 'share' adds up to the 3-ply gap (${why.gap_3ply}); negative favours ${best.name}; favours = the play the group favours; part_of_gap = the share divided by the whole gap (above 1 when other groups pull the other way). White's replies use the board's numbering. Every group is listed, the five largest with example rolls.
${JSON.stringify(why)}${same ? `\n\n${caseText(best.name, cmp.name)}` : back ? `\n\n${cancelText(best.name, cmp.name, back)}` : ''}` : ''}
\n# Facts after each of the top plays (play_changes: points made and given up, White checkers hit; blots and White's shots at them in rolls of 36; white_best_reply (given for the best play and the play compared with it; for another play, call play_facts): the rolls on which White's best reply, chosen at 3-ply, actually hits, hits two, or dances; white_entering when White is on the bar; points, primes, anchors, pips, next-roll point making, bear-off counts)
${after.slice(0, 5).map((p, i) => `${p.name}: ${JSON.stringify(facts[i])}`).join('\n')}${blocks}${bgRulesIf(facts.slice(0, 5).some((f) => f && f.back_game))}`;
}
// (S5, item 14, the cheaper version) Medium and High start from the quick explanation's prompt (its ranking, focus play
// and reply counts) and add the deep pass's under the same names: the writer is told where the quick part's data starts
// and that the deep pass supersedes it; the verifier and the revision get one sentence (DEEP_WINS).
const QUICK_DATA_HEAD = "# Before the deeper pass: the quick explanation's data (its ranking, focus play and reply counts come before the deeper pass; where the deep pass below differs, the deep pass supersedes them)";
const DEEP_WINS = "Where the quick explanation's data (before the deeper pass) and the deep pass differ, in the ranking, the costs or the reply counts, the deep pass's figures count.";
const withQuickHead = (prompt) => String(prompt).replace('\n\n---\n# The position\n', () => `\n\n---\n${QUICK_DATA_HEAD}\n\n# The position\n`);
// (step 7.3d, item 14, the full version) a checker play's deep calls (the writer, the fact verifier and the revision) keep
// only the quick prompt's rules, the position (the board, the pips, the roll) and the definitions of the facts' fields (the
// Fields line and the jokers line); its ranking, focus play, facts and 2-ply reply counts are left out, as the deep pass
// carries its own, and (29 December 2026) so is the quick facts' back-game block: the deep data brings it with its own facts,
// and the quick explanation's plays can be others where a rollout was made first. The play the player asked about is named,
// without a figure. Cube decisions keep the quick prompt whole (made again when a rollout changed what it says: runDeeper),
// with QUICK_DATA_HEAD and DEEP_WINS.
function deepBase(x) {
  const s = String(x.prompt || '');
  if (!S.res || S.res.kind !== 'checker') return s;
  const i = s.indexOf('\n\n---\n# The position\n'), j = i < 0 ? -1 : s.indexOf('\n\n# ', i + 6), f = j < 0 ? -1 : s.indexOf('\nFields: ', j);
  if (f < 0) return s;
  let e = s.indexOf('\n', f + 1); if (e < 0) e = s.length;
  const jk = s.indexOf('\n(white_jokers:', e), je = jk < 0 ? -1 : s.indexOf('\n', jk + 1);
  const sel = x.t && x.t.sel ? x.t.sel.name : '';
  return `${s.slice(0, j)}${sel ? `\n\n# The play in question\nThe player asked about ${sel}.` : ''}\n\n# The facts' fields (how to read the facts in the deep pass below)${s.slice(f, e)}${jk < 0 ? '' : s.slice(jk, je < 0 ? s.length : je)}`;
}
const deepWins = () => (S.res && S.res.kind === 'checker' ? '' : DEEP_WINS + ' ');
function deepPrompt(x, q, data) {
  // x.prompt, the quick answer, earlier answers and the question already use the colours on screen; the rest is
  // written with Blue = the side on roll, so it goes through nameSwap (Swap colour) before those are put in.
  const T = '\u0001T\u0001', P = '\u0001P\u0001', Q = '\u0001Q\u0001';
  const prior = !q ? '' : (x.deep || []).filter((d) => d.state === 'done').map((d) => `Question: ${d.q || '(none: the player wanted more depth)'}\nAnswer:\n${refWords(wdNoGrid(d.text))}`).join('\n\n');
  const cube = S.res.kind !== 'checker';
  // (step 7.3b-1) the summary, then bullets whose bold labels tell the story, then the tables; where the structure table
  // is in the data (rule 9(c), a row differs) it is the last table and the length grows
  const sc2 = String(data).includes(STRUCTURE_RULES.slice(0, STRUCTURE_RULES.indexOf('\n')));
  const tables = cube ? 'the engine\'s cube table' : sc2 ? 'the tables (the plays, then the structure table with its summary line)' : 'the table of plays';
  const words = sc2 ? 'about 450 to 500 words plus the tables' : 'about 300 words plus the table';
  // the quick explanation's text goes only into a follow-up's prompt (the user's decision, 2026-12-13: a first deeper answer
  // does not review it); for a cube decision its data stays, as the deep pass's base (QUICK_DATA_HEAD); for a checker play
  // only its rules, the position and the facts' fields stay (step 7.3d, item 14: deepBase)
  const tpl = `=====
${METHOD}

=====
${data}

=====
# Deeper analysis, requested by the player
${prior ? `${x.text ? `The quick explanation the player already saw:\n${T}` : 'The player has seen no quick explanation.'}\n\nEarlier deeper answers in this session:\n${P}\n\nThis is a follow-up question${q ? `: "${Q}"` : ' (none given: go further than the answers above)'}. Answer it directly from the deep pass tables, the data and the tools, building on the answers above without repeating them; include a table only if it helps this question. All the rules below still apply; under about 250 words. Start with one line that answers the question in short. End with one line starting "At the table:".

For reference, the format of a first deeper answer was:` : `The player wants the analysis they would get by pasting this position into the Backgammon Analysis project${q ? `, and asks: "${Q}"` : ''}.

Write the answer the project would write after its deep pass,`} following "The project's analysis method" above, from the deep pass tables, in this order:
${cube ? `- The summary, first, in two lines at most: the cube verdict for both sides, what the wrong actions cost, and why the wrong action loses more, by its mechanism.
- Then 3-5 bullets, each opening with a bold label that is a short claim, not a topic word ("**Blue's 11 market losers end White's take**", not "**Market losers**"): read alone, in order, the labels give the argument, and they follow from the summary. The reasons only from what can be seen over the board, with the tools in the order of rule 1c.2: what surprises first (cube access); exact bear-off counts; a PRAT bullet when contact remains; the Cube section's top groups as rolls Blue and White can count; market losers as rolls, or cash or play on when Blue is past the take; the holding-game rules; the score. Never a take point or a winning chance. If the data marks it borderline, the case for each answer.
- Then the engine's cube table, as a markdown table (a header row, a separator row of dashes, one row per action): no double, double/take, double/pass, each with its equity and what it costs against the best action, from the data. No win or gammon percentage columns.`
  : `- The summary, first, in two lines at most: the best play, what the play in question costs (from the rolled-out ranking), and the insight, which must not be true of the other play as well ("the blot on the 7 opens an escape route through Blue's prime that the blot on the 2 does not").
- Then 2-5 bullets, only as many as explain (every reason passes the swap test, section 1a: written for the other play, with its own rolls and points, it is no longer true; one that fails is cut, not replaced), each opening with a bold label that is a short claim, not a topic word ("**White's best reply hits on 29 of 36**", not "**Shots**"; never a label that only names a step, such as "the test", "the decisive group" or "the trade-off"): read alone, in order, the labels give the argument, and they follow from the summary. The bullets carry, from the 3-ply Why section's top groups and the gap tests, in table terms, the decisive count first: sets before rolls, for each play the size of each set of rolls that matters, like with like (White's shots, then the rolls on which White's best reply really hits; Blue's point-making rolls; dances; return hits), the difference first, a single roll named only as an example; then the largest group's rolls (high die first), what White does with them after each play, and what follows; where groups that favour the other play give much of that back, only what is left when the two are set against each other, and what makes it; then the trade-off in plain words. When the next-turn table is in the data, use it to say what a point kept or given up is worth to Blue's own later rolls (checkers to play awkward numbers from, places to land, spares), not only what it blocks, with the rolls. A count of rolls on which White hits is about White's best reply, not about shots: say which one each count is. A gap test's result goes into the bullet it supports, as that bullet's claim. A raw count that favours the worse play gets a bullet on why it misleads ("**The shot count favours 7/2, but misleads**"). Other differences that a test ruled out share one short bullet or stay out. Never drop for length a finding that carries part of the gap (a Why group's share, the next-turn table, a gap test) or a clear difference in Blue's point-making rolls next turn.
- Then one bullet on why <the play in question> is tempting, when it is not the best play, its label naming the attraction: its real attraction in one or two sentences. State the reason by its own mechanism (a 6 played from the bar point is not a 6 landing on it); when the player has given the reason, use the player's words. The sentence that follows must answer that reason, not another one.
- Then one table of the top 3-5 plays, as a markdown table (a header row, a separator row of dashes, one row per play, cells split by |; keep cells short): cost, and facts a player can see over the board (rolls that hit, blots, points made or given up, anchors, pips when they matter). No win or gammon percentage columns.`}
- ${q ? 'Answer the player\'s question directly, and test their reasoning against the groups: say which parts hold and which don\'t, with the rolls that show it.' : 'Explain the whole decision: this answer stands on its own.'}
- The ground rules in section 1a above still apply (Blue and White; rolls as counts and game chances in coarse words; only numbers from the data, the deep pass or a tool result; shots are not hits; entering rolls like with like), and so do exact bear-off counts and borderline decisions argued both ways. The format above replaces the quick explanation's layout and length: the summary, the bullets, then ${tables}; no headers (the bold labels that open the bullets are not headers); ${words}. End with a line starting "At the table:" (a count or a habit that would have caught this; if the count alone favours the play in question, also name what the count misses), then a line starting "Confidence:" (the engine level${cube ? ', the rollout or 4-ply as the deep pass says' : ''}, and what it can't separate: whether the gap is clear of the rollout's error or too close to call; not what the rollout changed, but where the deep pass says that it overturned the 4-ply ${cube ? 'verdict' : 'order'}, one sentence that says so).
- Tools are available for anything the tables don't cover (say what you tested): ${TOOL_BUDGET(true)}.`;
  return `${S.res.kind === 'checker' ? bgOnce(deepBase(x), data) : withQuickHead(bgOnce(x.prompt, data))}\n\n` + nameSwap(tpl).replace(T, () => x.text).replace(P, () => prior).replace(Q, () => q);
}
// ------------------------------------------------------------- copy for a Max-effort chat in the project
// Everything the analyzer knows about the position, for pasting into a new chat (the project, Opus at Max effort):
// the request, the XGID and position, the engine's results so far (ranking or cube verdict, any rollout, the deep pass),
// the facts and reply tables gathered for the explanation, and the explanations already given, marked as such.
function maxEffortText(q) {
  const x = S.explain, r = S.res, cube = r.kind !== 'checker';
  const Q = '\u0001Q\u0001', D = '\u0001D\u0001', E = '\u0001E\u0001';   // filled in after nameSwap: already in screen colours
  const prb = (P) => (P ? ` | Blue wins ${pct(P[0])} (gammons ${pct(P[1])}, backgammons ${pct(P[2])}), White wins ${pct(1 - P[0])} (gammons ${pct(P[3])}, backgammons ${pct(P[4])})` : '');
  const L = [q ? `Analyze this position, using this engine data as a start, and this additional information: ${Q}` : 'Analyze this position, using this engine data as a start.', '',
    RV.qx ? `(Exported from ${RV.qx.from ? String(RV.qx.from) : 'the Blunder Quiz in my BG Play tile'}, with its engine analysis: Open Sage, run on my device. Blue is the side on roll: X in the XGID. White is the opponent: O.)`
      : '(Exported from "Analyze a position" or a review in my BG Play tile, which runs the Open Sage engine on my device. Blue is the side on roll: X in the XGID, at the bottom of the board. White is the opponent: O.)', '',
    toXgid(S.pos), gameText(),
    cube ? `Cube decision: Blue is on roll and deciding whether to ${S.pos.cube.owner === 1 ? 'redouble' : 'double'}; White decides whether to take.` : `Blue to play ${S.pos.dice[0]}-${S.pos.dice[1]}.`,
    boardText(S.pos.board), '', '# Engine analysis already done'];
  if (!cube) {
    const list = ranked(), bookRank = r.book && !r.plays.some((p) => p.ro);
    L.push(bookRank ? `Ranking: ${r.book.src} (${r.book.srcNote}); plays the book doesn't list are costed by the engine against the book's best play, never below its worst listed play.`
      : `Ranking: Open Sage, ${r.done ? '1- to 4-ply' : `up to ${r.depth}-ply (analysis not finished)`}${list.some((p) => p.lv === 5) ? ', rolled-out plays first' : ''}. Each play's error is against the best play at the deepest depth both have.`);
    list.slice(0, 10).forEach((p, i) => L.push(`${i + 1}. ${p.name} | equity ${eqs(p.e)} | ${i ? 'error ' + Math.max(0, p.err).toFixed(3) : 'best'} | ${lvTxt(p)}${p.lv === 5 ? ` (${(p.ref.roPreset === 1 ? RO_PRESETS.quick : RO_PRESETS.standard).label})` : ''}${p.unlisted ? ', not in the book' : ''}${prb(p.probs)}`));
    if (list.length > 10) L.push(`(${list.length - 10} more legal plays, all further behind)`);
    const bk = bookPromptText(); if (bk.trim()) L.push(bk.trim());
    if (x && x.t && x.t.sel) L.push(`The play I asked about: ${x.t.sel.name}${x.t.sel === x.t.best ? ` (the best play), compared with ${x.t.other.name}` : `, which costs ${x.t.cost.toFixed(3)} against ${x.t.best.name}`}.`);
  } else {
    const Lv = cubeLevel(), v = cubeVerdict(Lv, S.pos.cube, S.pos.game), f = firmness();
    L.push(`Cube verdict (Open Sage ${r.rollout && r.rollout.done ? `rollout: ${r.rollout.label.replace(/ · \d+ s$/, '')}` : `${r.depth}-ply`}): ${v.title}`);          // (how long it took is no news to Claude)
    v.rows.forEach(([n, e]) => L.push(`  ${n}: ${eqs(e)}`));
    L.push(`  Blue: ${v.you}${v.youCost}; White: ${v.opp}${v.oppCost}`, `  Chances${prb(Lv.probs).slice(2)}`,
      `Verdict at each depth: ${f.by_depth.map((d) => `${d.level} ${d.verdict}${d.standard_error ? ` (±${d.standard_error})` : ''}`).join('; ')}.`,
      `Margins at the deepest level: take or pass ${f.take_or_pass_margin}, double or not ${f.double_or_not_margin}${f.take_or_pass_is_borderline || f.double_or_not_is_borderline ? ' (borderline)' : ''}.`);
  }
  if (x && x.deepData) L.push('', x.deepData);
  L.push(D, E);
  // the facts and reply tables gathered for the quick explanation (from its prompt, without the analyzer's own rules)
  let sup = '';
  if (x && x.prompt && !(x.deepData && !cube)) {   // for a checker play the deep pass's 3-ply tables supersede these 2-ply ones
    const from = x.prompt.indexOf(cube ? '\n# Race' : '\n# Facts after each play'), to = x.prompt.lastIndexOf('\n\n# Write the explanation now');
    if (from > 0 && to > from) sup = `\n# More engine data the analyzer computed (2-ply)${x.prompt.slice(from, to)}`;
  }
  // (K41) each quoted explanation is followed by its stamp (level, when, where, writer and checks, method and tile rules)
  const done = x ? [...(RV.qx && RV.qx.prior ? [String(RV.qx.prior)] : []), x.state === 'done' && x.text ? `Quick explanation (${x.t.title}):\n${x.text}${x.by ? `\n${packetStamp(quickStamp(x))}` : ''}` : '',
    ...(x.deep || []).filter((d) => d.state === 'done').map((d) => `Deeper analysis${d.q ? ` (my question: ${d.q})` : ''}:\n${d.text}\n${packetStamp(xStampOf(d))}`)].filter(Boolean) : [];
  const expl = done.length ? `\n# What the analyzer's explanations already said (for reference only: check it, it may contain mistakes)\n${refWords(done.join('\n\n'))}` : '';
  return `BG-PACKET v1 | method ${METHOD_VERSION} | from BG Play\n` + nameSwap(L.join('\n')).replace(Q, () => q).replace(D, () => sup).replace(E, () => expl).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
async function copyMaxEffort() {
  const x = S.explain; if (!x) return;
  if (x.lazy && !(await posReady(x))) return;
  const q = String(($('deepQ') && $('deepQ').value) || x.qDraft || '').trim();
  const text = maxEffortText(q);
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
    try { const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta); ta.focus(); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (e2) { ok = false; }
  }
  if (ok) { x.asking = false; render(); toast('Copied: paste it into a new chat in the Backgammon Analysis project, with Opus 5.6 at Max effort'); return; }
  // Copying blocked here: show the text to copy by hand.
  $('impSheet').innerHTML = `<h3>Copy for Max effort</h3><div class="small" style="margin-bottom:6px">Copying was blocked here. Tap Select all, then copy.</div>
    <textarea id="maxTxt" readonly style="width:100%;height:55vh;font:12px/1.35 ui-monospace,monospace;border:1px solid var(--line);border-radius:8px;padding:6px;background:var(--panel);color:inherit">${esc(text)}</textarea>
    <div class="row" style="margin-top:8px"><button class="primary" onclick="const t=$('maxTxt');t.focus();t.select();try{document.execCommand('copy')}catch(e){}">Select all</button><button onclick="closeOv()">Close</button></div>`;
  $('ovImport').classList.add('open');
}
const maxBtn = (label) => `<button onclick="${label.endsWith('…') ? 'deepAsk()' : 'copyMaxEffort()'}" style="min-height:30px" title="Copies the position, the engine's results so far and a prompt, for a new chat in the Backgammon Analysis project at Max effort">${label}</button>`;
function flawAsk() { const x = S.explain; if (!x) return; x.flaw = true; deepAsk(); }
function deepAsk() { const x = S.explain; if (!x) return; x.asking = true; render(); setTimeout(() => { const el = $('deepQ'); if (el) el.focus(); }, 50); }
// The explanation after its deep pass: the rollout can have changed what it is about (its best play, a cube's verdict). Its key, its
// title, the plays compared and the line under it follow; a quick text about another best play, or another verdict, is withdrawn, and
// says why. (29 December 2026) A cube decision's prompt is kept whole by the deep calls, so it is made again from the rollout: from the
// decision's own rolls (gatherCube has them: no engine job).
async function xFollow(x) {
  const checker = S.res.kind === 'checker', how = S.res.rollout && S.res.rollout.done ? 'rollout' : '4-ply evaluation';
  if (checker) S.sel = Math.max(0, ranked().findIndex((p) => p.name === x.t.sel.name));         // (K34) the selected row stays on the play explained (the rollout re-ranked)
  const was = x.t, t = explainTarget(), about = (y) => (checker ? y.best.name : y.v.title), old = about(was), now = about(t);
  if (t.key === was.key) return;
  delete xcache[was.key]; x.t = t;
  if (old !== now && x.text && !x.qerr) {
    x.stale = checker ? `The rollout changed the best play from ${old} to ${now} after the quick explanation was written, so it was withdrawn. The analysis below uses the rolled-out ranking.`
      : `The ${how} changed the verdict from ${old} to ${now} after the quick explanation was written, so it was withdrawn. The analysis below uses the ${how}.`;
    x.text = ''; x.by = '';
  }
  if (!checker) x.prompt = nameSwap(promptCube(t, await gatherCube()));
  xcache[t.key] = { text: x.text, stale: x.stale || '', check: x.check, prompt: x.prompt, deep: x.deep, by: x.by, secs: x.secs, at: x.at, qerr: x.qerr || '' };
  if (t.title !== was.title && S.explain === x) render();
}
// (31 December 2026) Claude refused a call (rate_limited): 'usage' when the user is out of usage, else 'busy'; and what the page says then
const claudeWhy = (e) => (!e || e.code !== 'rate_limited' ? '' : e.reason === 'usage_limit' ? 'usage' : 'busy');
const claudeSays = (e) => (claudeWhy(e) === 'usage' ? 'You are out of Claude usage: try again once it has reset.' : 'Claude is busy; try again in a minute.');
// (1 January 2027) the connection to Claude was lost in the middle of a call: no refusal, and no fault of the text
const claudeLost = (e) => !!e && e.code === 'upstream_error' && /connection/i.test(e.message || '');
// A call of a Medium or High. Refused, or its connection lost, it is asked again, with all that is done so far kept: BG Play says when (RVX.wait), or to give up.
// o: d (the run), what (which call), hold(on, ms): the run's clocks stand still meanwhile; gone(): left or stopped
async function askClaude(prompt, opts, o) {
  for (let n = 1, since = 0; ; n++) {
    const went = () => { if (n > 1 && RVX.went) RVX.went(); }, tm = n > 1 ? setTimeout(went, 10000) : 0;          // (not refused within 10 s: it is being written)
    try { const r = await sampleFn(prompt, opts); clearTimeout(tm); went(); return r; } catch (e) {
      clearTimeout(tm);
      const why = claudeWhy(e) || (claudeLost(e) ? 'lost' : ''); if (!why || !RVX || !RVX.wait) throw e;
      const was = o.d.step, t0 = performance.now(); since = since || Date.now(); let again = false; o.hold(true, 0);
      try { again = await RVX.wait({ why, n, since, what: o.what, level: o.d.level, tile: timingTile(), error: String(e.message || '').slice(0, 250) }, { gone: o.gone, say: (t) => { if (o.d.step !== t) { o.d.step = t; if (!o.gone()) updateExplainText(); } } }); } catch (x) { again = false; }
      o.hold(false, performance.now() - t0); o.d.step = was; if (!again) throw e;
      if (!o.gone()) updateExplainText();
    }
  }
}
const claudeQueues = (e) => !!(claudeWhy(e) && RV.qx && RVX && RVX.wait);          // (a job's page: given up, it goes back in line)
async function runDeeper(retryOf, level) {
  const x = S.explain; if (POS && x && await posSend(x, retryOf, level)) return;      // (positions) sent to a computer
  if (x && x.lazy && !(await posReady(x, true))) { x.h1Local = false; return; }
  if (!x || !x.prompt) return;
  const q = retryOf ? retryOf.q : String(($('deepQ') && $('deepQ').value) || x.qDraft || '').trim();
  if (x.h1Asking) return;
  const h1Local = !!x.h1Local; x.h1Local = false;
  if (!h1Local && await rvH1(x, level, false, q, retryOf)) return;      // (step 8, H1-B) sent to a computer (a typed question and Try again too: 29 December 2026)
  if (retryOf) x.deep.splice(x.deep.indexOf(retryOf), 1);
  const d = { q, level: levelOf(retryOf ? retryOf.level : level), text: '', state: 'run', step: 'Deep pass on this device…', check: null, t0: Date.now() };
  const fresh = !x.deepData, T = [], tid = timingId();
  timingBg[tid] = x.bgw || null;
  let ended = false;
  // The run's timing record (one id): the steps so far, an open step counted up to now.
  const trec = (state, error) => {
    const now = performance.now(), steps = T.map((t) => [t.name, Math.round((t.ms == null ? now - t.t0 : t.ms) / 100) / 10]);
    timingLog({ state, error, level: d.level, kind: S.res ? S.res.kind : '', question: !!q, enginePass: fresh, total: Math.round((Date.now() - d.t0) / 100) / 10, steps, tools: d.toolSecs || null }, tid);
  };
  // mark(name) starts a timed step and closes the one before it; mark() closes the last
  const mark = (name) => { const now = performance.now(); if (T.length && T[T.length - 1].ms == null) T[T.length - 1].ms = now - T[T.length - 1].t0; if (name) { T.push({ name, t0: now, ms: null }); trec('running'); } };
  d.renew = retryOf ? !!retryOf.renew : !!x.renew; d.was = retryOf ? retryOf.was || null : d.renew ? rvWas(rvShown(x)) : null; x.renew = false; d.h1No = (!q || !!POS) && !!x.h1No; x.h1No = false;
  x.deep.push(d); x.asking = false; x.qDraft = ''; render(); scrollDeep();
  if (x.qerr) xcache[x.t.key] = { text: '', check: null, prompt: x.prompt, deep: x.deep, by: '', secs: null, at: '', qerr: x.qerr };      // (no quick explanation: what is written under it is found again)
  const ctrl = new AbortController(); d.abort = () => { try { ctrl.abort(); } catch (e) {} };
  const late = () => setTimeout(() => d.abort(), RV.qx ? 900000 : 600000), log = [], live = () => S.explain === x; let stopT = late();
  // waiting for Claude is not in the run's time, nor in its steps
  const ask = (what) => (p, o) => askClaude(p, o, { d, what, gone: () => !live() || ctrl.signal.aborted || !!RV.qxStop, hold: (on, ms) => { clearTimeout(stopT); if (on) return; stopT = late(); d.t0 += ms; const k = T[T.length - 1]; if (k && k.ms == null) k.t0 += ms; } });
  try {
    const step = (m) => { d.step = m; if (live()) updateExplainText(); };
    if (!(await rulesReady(true))) throw Object.assign(new Error(RULES_MISSING), { code: 'no_rules' });      // (S4, item 7)
    step.mark = mark; step.calls = timingCalls[tid] = []; if (fresh) mark('engine: start of the deep pass');
    // A follow-up reuses the first deeper round's engine work (the rollout and the 3-ply Why are already done).
    const data = x.deepData || await deepEnginePass(x, step); x.deepData = data; if (fresh && x.bgd) timingBg[tid] = { ...(x.bgw || { s: 0 }), deep: x.bgd };
    if (!data && live()) throw new Error('the position was analysed again meanwhile: try again');
    const rr = fresh ? rulesRecord(x) : null; if (rr) timingPayNow[tid] = rr;       // the rules' part of the record (rules-list.js)
    if (!live()) return;
    await xFollow(x);
    d.case = S.res.kind === 'checker' ? { hidden: !!(x.deepCase && x.deepCase.hidden), best: (x.deepCase && x.deepCase.best) || '', other: (x.deepCase && x.deepCase.other) || '' } : null; d.declared = null;
    if (!q && !d.renew) {            // BG Play: the rolled-out ranking may now agree with an analysis the database keeps at this level or above: it is shown, nothing is written (not for New Medium or New High: 2026-12-02)
      const k = await rvKept(explainTarget(), d.level);
      if (!live()) return;
      if (k) {
        mark(); const steps = T.map((t) => [t.name, Math.round((t.ms || 0) / 100) / 10]);
        Object.assign(d, rvKeptEntry(k));
        ended = true; timingLog({ state: 'done', level: 'kept', kind: S.res.kind, question: false, enginePass: fresh, total: Math.round((Date.now() - d.t0) / 100) / 10, steps }, tid);
        clearTimeout(stopT); render(); scrollDeep(); return;
      }
    }
    mark(`Claude: writer (${d.level})`); step(`${XLEVELS[d.level].name}: Claude is writing the analysis…`);
    const prompt = deepPrompt(x, q, data), wc = callNote(step.calls, 'writer', prompt);
    const r = await ask('writer')(prompt, { ...levelModel(d.level), signal: ctrl.signal, tools: deepTools(log, d),
      onText: ({ text }) => { callText(wc); if (live()) { d.text = text; updateExplainText(); } } });
    wc.r = String((r && r.text) || '').length;
    d.text = r.text || d.text; d.by = whoAnswered(r, levelModel(d.level)); d.model = (r && r.modelApplied) || null; d.tier = (r && r.modelTierApplied) || null;
    if (!live()) return;
    if (RV.qx && RV.qx.onDraft) { try { RV.qx.onDraft(refIn(x.wdf || WD_MARK.test(d.text) ? wdGridIn(d.text, x.wdf) : d.text, x.refb, !!q)); } catch (e) { /* only the draft */ } }
    mark(`Claude: fact verifier (${d.level})`); d.step = 'The fact verifier is checking every statement against the engine…'; d.checking = true; render();
    let check;
    try {
      const base = `${bgOnce(deepBase(x), data)}\n\n${nameSwap(`=====\n${METHOD}\n\n=====\n${data}`)}${log.length ? `\n\n# Tool results the deeper analysis used (engine, computed on the phone)\n${log.join('\n')}` : ''}`;
      check = await verifyDeep(base, d, q, ctrl, step, live, ask);
    } catch (e) { if (!live()) return; if (claudeQueues(e)) throw e; check = { failed: true }; }
    if (!live()) return;
    if (x.wdf || WD_MARK.test(d.text)) d.text = wdGridIn(d.text, x.wdf);     // (rule 4) the page adds the roll grid
    if (x.refb || REF_MARK.test(d.text)) d.text = refIn(d.text, x.refb, !!q);     // (rules/cards/reference.md) and the reference's board
    d.check = check; d.method = METHOD_VERSION; d.checking = false; d.state = 'done'; d.tools = log.length + ((check && check.tools) || 0);
    d.rules = TILE_RULES; d.at = new Date().toISOString(); d.where = xWhere(); d.engine = x.deepEngine || '';     // the stamp's facts (2026-12-02)
    mark(); d.timing = T.map((t) => [t.name, Math.round((t.ms || 0) / 100) / 10]);
    d.toolSecs = { calls: d.tools, writer: Math.round((log.ms || 0) / 100) / 10, verifier: Math.round(((check && check.toolMs) || 0) / 100) / 10, names: { writer: (log.names || []).slice(), verifier: (d.vnames || []).slice() } };
    d.reasons = reasonsRec(d); timingReasons[tid] = d.reasons;
    d.secs = (Date.now() - d.t0) / 1000; if (fresh) levelLearn(d.level, d.secs); else levelUsed(d.level);
    ended = true; timingLog({ state: 'done', level: d.level, kind: S.res.kind, question: !!q, enginePass: fresh, total: Math.round(d.secs * 10) / 10, steps: d.timing, tools: d.toolSecs }, tid);
    rvKeep(d, q);
  } catch (e) {
    d.state = 'err'; d.busy = claudeWhy(e);
    d.err = e && e.code === 'no_rules' ? RULES_MISSING : e && e.code === 'rate_limited' ? claudeSays(e) : e && (e.name === 'AbortError' || e.code === 'aborted') ? (RV.qx ? 'No answer within fifteen minutes.' : 'No answer within ten minutes.')
      : 'Deeper analysis failed: ' + ((e && e.message) || String(e));
    ended = true; trec(live() ? 'failed' : 'left', (e && (e.code || e.name) ? `${e.code || e.name}: ` : '') + ((e && e.message) || String(e)));
  } finally {
    if (!ended) trec('left');                     // the player closed the explanation or moved on before the answer
  }
  clearTimeout(stopT);
  if (live() && d.busy === 'usage' && !RV.qx && await deepQueue(x, d)) return;
  if (live()) { render(); scrollDeep(); }
}
// (31 December 2026, the user: what is refused because he is out of usage waits in the queue) written on this page, for want of a computer or on one
// that writes its own here: it becomes a job, which begins once Claude answers again
async function deepQueue(x, d) {
  const i = x.deep.indexOf(d); if (i < 0 || !RVX || !(POS ? RVX.pos.send : RVX.h1)) return false;
  x.deep.splice(i, 1); x.renew = !!d.renew; let ok = false;
  try { if (POS) { x.qDraft = d.q || ''; ok = await posSend(x, null, d.level, true); } else ok = await rvH1(x, d.level, true, d.q); } catch (e) { ok = false; }
  if (ok) toast('You are out of Claude usage: it waits in “Explanations” and is written after the reset', 5000); else { x.deep.splice(i, 0, d); x.qDraft = ''; }
  return ok;
}
// The method's verification of a deeper answer: a code check, then two verifiers that report and never rewrite (the
// facts, with the engine tools; the reasoning), then one revision by the writer and the code check again.
function lintText(text, data) {
  const out = [], body = String(text || '');
  const T = '(?:(?:every|any|each)\\s+[1-6]\\b|\\b[1-6]-[1-6]\\b(?!\\s*(?:-?points?|-?prime|-?block|-?ply|\\s*away|\\s*back[ -]?games?))|\\b[1-6]s\\b)';
  const run = new RegExp(`${T}(?:\\s*(?:,\\s*and|,\\s*or|,|and|or|plus|&)\\s*${T})*`, 'gi');
  const setOf = (t) => { const r = new Set(); for (const m of t.matchAll(/(?:every|any|each)\s+([1-6])\b|\b([1-6])-([1-6])\b|\b([1-6])s\b/gi)) { if (m[2]) { r.add(m[2] + m[3]); r.add(m[3] + m[2]); } else { const n = m[1] || m[4]; for (let a = 1; a <= 6; a++) { r.add(n + a); r.add(a + n); } } } return r; };
  for (const m of body.matchAll(run)) {
    const n = setOf(m[0]).size, a = body.slice(m.index + m[0].length, m.index + m[0].length + 30).match(/^(?:\s+[a-z]+){0,3}\s*[:,(]?\s*(\d{1,2})\s*(?:rolls?\b|of\s+(?:\w+\W+){0,2}36|shots?\b)/);
    if (a && n > +a[1]) out.push(`"${m[0]}" is ${n} rolls, but the text beside it says ${a[1]}`);
  }
  for (const m of body.matchAll(/\b([1-6])-([1-6])\b(?!\s*(?:-?points?|-?prime|-?block|-?ply|\s*away|\s*back[ -]?games?))/g)) if (+m[1] < +m[2]) out.push(`roll "${m[0]}" is written low die first: write ${m[2]}-${m[1]}`);
  for (const m of body.matchAll(/\b(\d{2,3})\s*of\s+(?:\w+\W+){0,2}36\b/g)) if (+m[1] > 36) out.push(`"${m[0]}": more than 36 rolls`);
  if (/\d\s?%|\bper ?cent\b/.test(body)) out.push('a percentage appears: explanations use counts of rolls, never percentages');
  if (data != null) for (const u of webAddresses(body)) if (!String(data).includes(u)) out.push(`ERROR: the link or web address "${u}" is not in the data: give a source's link only as the data gives it, or none`);
  if (data != null) out.push(...sourceNameChecks(body, data).map((m) => 'ERROR: ' + m));
  out.push(...rollListChecks(body).map((m) => 'CHECK: ' + m));
  out.push(...stillChecks(body).map((m) => 'CHECK: ' + m));
  return [...new Set(out)];
}
// (1 January 2027) "All 36 rolls keep the anchor" is a count with White's checkers where they are, and White moves first: a sentence that gives 36 of 36
// for what a side keeps, and doesn't say so, is flagged for the fact verifier (two of three texts of the 6-1 on 31 December). Not one about replies.
function stillChecks(text) {
  return String(text || '').split(/\n|(?<=[.!?])\s+(?=[A-Z0-9"*(\[])/).filter((s) => /\b36\s+of\s+(?:\w+\W+){0,2}36\b|\ball\s+36\b/i.test(s) && /\b(?:keep|keeps|keeping|kept|hold|holds|holding)\b/i.test(s) && !/\brepl(?:y|ies)\b|stand(?:s|ing)? still|where they (?:are|stand)/i.test(s))
    .map((s) => `a count of all 36 rolls for what a side keeps: if it was made with the other side's checkers where they are, the sentence must say so ("with White standing still"); report it if it does not: "${s.trim().length > 100 ? s.trim().slice(0, 99) + '\u2026' : s.trim()}"`);
}
// (step 7.3d, rule 5's flag; flaw report 5, sets before rolls) a sentence in a reason (a bullet: not a table, not "At the
// table") that names three or more specific rolls with no count beside it (a number of rolls or sequences, "of 36", "of
// 1,296", in the sentence or earlier in its bullet) is flagged for the fact verifier, not as an error. The toolkit's
// roll_list_checks (bgx.py lint) is its twin and gives the same lines.
const RL_ROLL = /\b([1-6])-([1-6])\b(?!\s*(?:-?points?|-?prime|-?block|-?ply|\s*away|\s*back[ -]?games?))/g;
const RL_COUNT = /\b(?:\d{1,4}(?:,\d{3})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:of\s+)?(?:[A-Za-z\u2019']+\s+){0,3}?(?:rolls?|shots?|sequences?|numbers|36|1,?296)\b/i;
function rollListChecks(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*[-*\u2022]\s+(.*)$/.exec(line); if (!m || /^\W*At the table/i.test(m[1])) continue;
    const sents = m[1].replace(/\*\*/g, '').split(/(?<=[.!?])\s+(?=[A-Z0-9"(\[])/);
    let before = '';
    for (const s of sents) {
      const rolls = [];
      for (const r of s.matchAll(RL_ROLL)) { const x = `${Math.max(+r[1], +r[2])}-${Math.min(+r[1], +r[2])}`; if (!rolls.includes(x)) rolls.push(x); }
      if (rolls.length >= 3 && !RL_COUNT.test(before + ' ' + s)) out.push(`a reason names ${rolls.length} rolls (${rolls.join(', ')}) with no count beside it: give the size of the set first (sets before rolls), or confirm a count is there: "${s.length > 100 ? s.slice(0, 99) + '\u2026' : s}"`);
      before += ' ' + s;
    }
  }
  return out;
}
// (step 7.5, the user's mark of the 2-1: "It just needed a link") a source the data links as [Name, "Title"](https://...) and
// that a line of the text names (the name as a whole word, case as written) with none of its links on that line: an ERROR,
// so it starts the revision. The name is the source's key; a key can have several links. Web addresses on the line don't
// count as naming it. A name the data doesn't link stays free. The toolkit's source_name_checks (bgx.py lint) is its twin.
function sourceLinks(data) {
  const keys = new Map();
  for (const m of String(data || '').matchAll(/\[([^\[\]()",\n]{1,40}),\s*["\u201c][^\]\n]*\]\((https?:\/\/[^\s()<>"]+)\)/g)) {
    const k = m[1].trim();
    if (!k) continue;
    if (!keys.has(k)) keys.set(k, new Map());
    if (!keys.get(k).has(m[2])) keys.get(k).set(m[2], m[0]);
  }
  return keys;
}
function sourceNameChecks(text, data) {
  const out = [], lines = String(text || '').split('\n');
  for (const [k, links] of sourceLinks(data)) {
    const re = new RegExp(`(?<![A-Za-z0-9_])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`), urls = [...links.keys()];
    if (!lines.some((l) => re.test(l.replace(/\bhttps?:\/\/[^\s()<>"]+/gi, ' ')) && !urls.some((u) => l.includes(u)))) continue;
    const ls = [...links.values()];
    out.push(`the source "${k}" is named without its link: copy its link from the data, ${ls.length === 1 ? `e.g. ${ls[0]}` : `the one the sentence draws on: ${ls.join('; ')}`}`);
  }
  return out;
}
// (step 7.3c, D) the links and web addresses in a text: every https or http address (to a space, a bracket or a quote; the
// sentence's last stop or comma left off), and every bare address such as bkgm.com/articles/… that is not part of one
function webAddresses(text) {
  const out = [], trim = (u) => u.replace(/[.,;:!?'"]+$/, '');
  const rest = String(text || '').replace(/\bhttps?:\/\/[^\s()<>"]+/gi, (u) => { out.push(trim(u)); return ' '; });
  for (const m of rest.matchAll(/\b(?:www\.)?(?:[a-z0-9-]+\.)+(?:com|org|net|io|edu|de|uk)\b(?:\/[^\s()<>"]*)?/gi)) out.push(trim(m[0]));
  return [...new Set(out)];
}
function parseObj(raw) {
  try { const t = String(raw || ''), o = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); return o && typeof o === 'object' ? o : { failed: true }; } catch (e) { return { failed: true }; }
}
function factPrompt(base, draft, lint, vars, d) {
  return `${base}

=====
# Your task now: verify the facts of the analysis below. Do not rewrite it.
The board, the fact sheet, the engine data, the deep pass and the tool results above are the only source of truth, and you have the engine tools to test a claim the tables don't cover (${TOOL_BUDGET(false)}). ${deepWins()}For every checkable statement in the analysis (each number, count of rolls, list of rolls, named point, blot, play, reply, each "hits", "makes", "enters", "dances", each fraction such as "about four fifths", each table cell), find it in the data or test it with a tool. A count of rolls on which a reply hits must come from white_best_reply, the Why groups or a tool, not from shots. The size given for a set of rolls (shots, hits, point-making rolls, dances, return hits) must match the data for the play it is given for. "Every roll", "all" and "always" need 36 of 36 in the data.${rulesFacts(base)}${vars ? ' Where the analysis rests on a variants test, call \`variants\` once with the same variants and check the figures and the conclusion drawn from them.\n' + GAP_FACT : ''}${S.res && S.res.kind === 'checker' ? '\n' + SWAP_FACT : ''}${lint.length ? `\nA code check flagged these: confirm or clear each.\n${lint.map((l) => '- ' + l).join('\n')}` : ''}
Return only JSON, with no other text: {"checked": the number of statements you checked, "problems": [{"claim": "the words quoted", "verdict": "wrong" or "unsupported", "evidence": "what the data or the tool says", "fix": "the corrected words"}]}. An empty problems list means every statement holds.

# Analysis
${draft}${vars ? `\n\n${reasonsBlock(d)}` : ''}`;
}
function logicPrompt(base, draft, q) {
  return `${base}

=====
# Your task now: review the reasoning of the analysis below. Do not rewrite it, and do not recheck the arithmetic: another verifier does that.
1. Is the reason given first really the largest group in the Why or Cube section, and does it carry the share of the gap the text implies? Is any group that favours the other play presented as support?
2. Does any sentence claim more than the tables show (a general rule drawn from two example rolls; "every" or "always" without 36 of 36; shots taken for hits)?
3. Were the rules applied where they fit: a hit on the 4, 5, 6 or bar point and the anchor it denies; entering rolls like with like; a borderline decision argued both ways; for a cube decision, the over-the-board tools in the order of rule 1c.2 and no take point or winning chance?
4. ${q ? `The player asked: "${q}". Is each part of the question answered and each of the player's arguments tested against the groups?` : 'Is "Why it is tempting" a real attraction of the play, not a straw man?'}
5. Is "At the table" something a player can count or do during a game, and would it have caught this error (if the count alone favours the play in question, the line must name what the count misses)?
6. Does anything contradict the engine's verdict, the confidence line, or another sentence? Are the ground rules kept: colours for the players, rolls high die first, counts and never percentages, the parts in order, about the stated length?
Return only JSON, with no other text: {"problems": [{"where": "the words quoted", "problem": "what is wrong", "suggestion": "what would fix it"}]}. An empty list means the reasoning holds.

# Analysis
${draft}`;
}
function revisePrompt(base, draft, wrong, issues, lint) {
  return `${base}

=====
# Your task now: revise your analysis once
You wrote the analysis below. A fact verifier read it against the data above, and a code check ran on it. Fix what is wrong and keep what is right: the same format and about the same length, no new claim unless the data above supports it, and delete a claim you can't support. ${deepWins()}Return only the revised analysis in the same markdown format, with no preface and no notes.
${wrong.length ? `\nFacts found wrong or unsupported:\n${wrong.map((f) => `- "${f.claim}" (${f.verdict}): ${f.evidence || ''}${f.fix ? ` Fix: ${f.fix}` : ''}`).join('\n')}${wrong.some((f) => /^\W*left out\b/i.test(f.claim)) ? '\nWhere a point was left out, add it as its fix says: the text may grow by those sentences.' : ''}` : ''}${issues.length ? `\nReasoning findings:\n${issues.map((f) => `- "${f.where}": ${f.problem}${f.suggestion ? ` Suggestion: ${f.suggestion}` : ''}`).join('\n')}` : ''}${lint.length ? `\nCode check:\n${lint.map((l) => '- ' + l).join('\n')}` : ''}

# Analysis
${draft}`;
}
async function verifyDeep(base, d, q, ctrl, step, live, ask = () => sampleFn) {
  const vlog = Object.assign([], { names: (d.vnames = []) }), lint1 = [...lintText(d.text, base), ...reasonNotes(d)], opts = { ...levelModel(d.level), signal: ctrl.signal };
  // one after the other, not together: a page's calls to Claude can be rate-limited, and a refused verifier is a lost check
  const soft = (e) => { if (e && (e.name === 'AbortError' || e.code === 'aborted' || claudeQueues(e))) throw e; return null; };
  const ftools = deepTools(vlog), fp = factPrompt(base, d.text, lint1, ftools.some((t) => t.name === 'variants'), d), fc = callNote(step.calls, 'verifier', fp);
  const fv = await ask('fact verifier')(fp, { ...opts, tools: ftools, onText: () => callText(fc) }).catch(soft); if (fv) fc.r = String(fv.text || '').length;
  // No logic verifier (the user's decision, 2026-11-29); logicPrompt stays for a later request.
  const facts = fv ? parseObj(fv.text) : { failed: true }, logic = { problems: [] };
  if (facts.failed) return { failed: true };
  const wrong = (Array.isArray(facts.problems) ? facts.problems : []).filter((f) => f && f.claim);
  const gone = wrong.filter((f) => /^\W*left out\b/i.test(f.claim)).length;          // (points of the data the text lacks: a revision, no wrong statement)
  const issues = (Array.isArray(logic.problems) ? logic.problems : []).filter((f) => f && f.where && f.problem);
  const out = { v: 2, errors: [], n: +facts.checked || 0, wrong: wrong.length - gone, ...(gone ? { left: gone } : {}), logic: issues.length, lint: lint1.length, tools: vlog.length,
    factsFailed: !!facts.failed, logicFailed: false, noLogic: true, level: d.level, toolMs: vlog.ms || 0, by: whoAnswered(fv, levelModel(d.level)), reasons: reasonsRec(d) };
  wrong.forEach((f) => out.errors.push({ claim: f.claim, why: f.evidence || f.verdict || '', fix: f.fix || '' }));
  issues.forEach((f) => out.errors.push({ claim: f.where, why: f.problem, fix: f.suggestion || '' }));
  // (step 7.3d, rule 5's flag) a CHECK line is the fact verifier's to confirm or clear: it doesn't start a revision by itself
  const lintR = lint1.filter((l) => !l.startsWith('CHECK: '));
  if (!wrong.length && !issues.length && !lintR.length) return out;
  if (step.mark) step.mark(`Claude: revision (${d.level})`);
  if (live()) step('The writer is revising from the verifier’s report…');
  const rp = revisePrompt(base, d.text, wrong, issues, lintR), rc = callNote(step.calls, 'revision', rp);
  const rv = await ask('revision')(rp, { ...opts, onText: () => callText(rc) }); rc.r = String((rv && rv.text) || '').length;
  const text = String((rv && rv.text) || '').trim().replace(/^```(?:markdown)?\n/, '').replace(/\n```$/, '');
  if (text.length > 80) { d.text = text; out.revised = true; }
  out.lintLeft = lintText(d.text, base).filter((l) => !l.startsWith('CHECK: ')).length;
  return out;
}
// A flaw in an analysis: the note and the position's packet, for a chat in the project ("flaw:" is routed by START-HERE).
async function copyFlaw() {
  const x = S.explain; if (!x) return;
  if (x.lazy && !(await posReady(x))) return;
  const note = String(($('deepQ') && $('deepQ').value) || x.qDraft || '').trim();
  if (!note) { toast('Type what was wrong in the box first, then Report a flaw', 3000); return; }
  const text = `flaw: ${note}\n\n${maxEffortText('')}`;
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
    try { const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta); ta.focus(); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (e2) { ok = false; }
  }
  toast(ok ? 'Copied: paste it into a chat in the Backgammon Analysis project to log the flaw' : 'Copying was blocked: use Copy data for Max effort and start your message with "flaw:"', 3500);
}
function retryDeep(i) { const x = S.explain; if (x && x.deep[i]) runDeeper(x.deep[i]); }
function scrollDeep() { const el = document.querySelector('#xtext .deep:last-child'); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
function deepHtml() {
  const x = S.explain; if (!x || !x.deep || !x.deep.length) return '';
  return x.deep.map((d, i) => d.kept ? rvKeptHtml(d) : d.h1 ? rvH1Html(d) : `<div class="deep"><div class="dq">${d.level && XLEVELS[d.level] ? XLEVELS[d.level].name : 'Deeper'}${d.q ? `: <i>${esc(d.q)}</i>` : ''}${d.tag ? ` <span class="muted" style="font-weight:400">· ${esc(d.tag)}</span>` : ''}</div>${md(d.text || '') || `<p class="muted">${d.step}</p>`}
    ${d.state === 'err' ? `<div class="xfoot close">${esc(d.err)} <button style="min-height:28px;margin-left:4px" onclick="retryDeep(${i})">Try again</button></div>`
      : d.state === 'run' ? `<div class="xfoot"><span class="status"><span class="run">${d.step}</span></span>${rvH1No(d)}</div>`
      : stampHtml(deepStamp(d), `retryDeep(${i})`) + timingFoot(d.timing, d.secs, d.toolSecs)}</div>`).join('');
}
function deepFoot() {
  const x = S.explain; if (!x || x.state !== 'done') return '';
  if (x.prep) return `<div class="xfoot"><span class="status"><span class="run">${esc(x.prep)}</span></span></div>`;
  if (!x.prompt && !x.lazy) return rvKeptRank(x) ? '<div class="xfoot muted">One moment: the engine\'s facts for questions and the copy…</div>' : '';
  if (x.deep.some((d) => d.state === 'run' && !(POS && d.h1))) return `<div class="xfoot">${maxBtn('Copy data for Max effort')} <span class="muted">copies what's done so far</span></div>`;
  const again = x.deep.some((d) => d.state === 'done');
  // (K14, the user's pick) in the question form, Ask at Medium and Ask at High wait for a question: greyed until one is typed
  const lv = (l, ask) => `<button class="${ask ? 'primary' : ''}" onclick="runDeeper(null,'${l}')" style="min-height:30px" title="The standard analysis with the writer and the fact verifier at ${l} effort"${ask ? ` data-asklv${String(x.qDraft || '').trim() ? '' : ' disabled'}` : ''}>${ask ? 'Ask at ' : ''}${XLEVELS[l].name}</button>`;
  if (x.asking) return `<div class="xfoot deepform"><textarea id="deepQ" rows="2" placeholder="${x.flaw ? 'What was wrong with the explanation? Type it, then press Report a flaw' : again ? 'Your follow-up question' : 'What did the explanation miss? Ask a question'}" oninput="S.explain.qDraft=this.value;document.querySelectorAll('[data-asklv]').forEach((b)=>{b.disabled=!this.value.trim();})">${esc(x.qDraft || '')}</textarea>
    <div class="row" style="flex-wrap:wrap">${lv('medium', true)}${lv('high', true)}${maxBtn('Copy data for Max effort')}<button onclick="copyFlaw()" title="Copies what you typed as a flaw report, with the position, for a chat in the project">Report a flaw</button><button onclick="S.explain.asking=false;S.explain.flaw=false;render()">Cancel</button></div>
    <div class="muted" style="margin-top:3px">Copy data for Max effort: your question, the XGID and the engine's results so far, for a new chat in the project. Report a flaw: type what was wrong, then paste the copy into a chat there.</div></div>`;
  return `<div class="xfoot"><div class="row" style="flex-wrap:wrap">${rvLv(x, lv, 'medium')}${rvLv(x, lv, 'high')}<button onclick="deepAsk()" style="min-height:30px">${again ? 'Ask a follow-up…' : 'Ask a question…'}</button>${maxBtn('Copy data for Max effort…')}<button onclick="flawAsk()" style="min-height:30px" title="Type what was wrong; the copy goes into a chat in the project">Report a flaw…</button></div>
    <div class="muted" style="margin-top:3px">${rvLevelNote(x)}${again ? ' A follow-up question builds on the answers above.' : ''} Copy: the XGID and the engine's results, to paste into a new chat.</div></div>`;
}
// the quick explanation that did not come (sideExplain): while it waits to be asked for again, and after the last try
function quickErrHtml(x) {
  if (x.qwait) return `<div class="xfoot close">${esc(x.qwait)} <button style="min-height:28px;margin-left:4px" onclick="retryExplain()">Try now</button></div>`;
  if (!x.qerr || x.deep.some((d) => d.state === 'done')) return '';
  return `<div class="xfoot close">No quick explanation. ${esc(x.qerr)} <button style="min-height:28px;margin-left:4px" onclick="retryExplain()">Try again</button></div>`;
}
function retryExplain() { if (S.explain && S.explain.abort) S.explain.abort(); delete xcache[S.explain && S.explain.t.key]; openExplain(); }
function closeExplain() { if (S.explain && S.explain.abort && S.explain.state === 'run') S.explain.abort(); if (S.explain && S.explain.deep) S.explain.deep.forEach((d) => { if (d.state === 'run' && d.abort) { d.abort(); d.state = 'err'; d.err = 'Stopped when you left the explanation.'; } }); S.explain = null; render(); }
function updateExplainText() { const el = $('xtext'); if (el && S.explain) el.innerHTML = (S.explain.stale ? `<p class="muted">${esc(S.explain.stale)}</p>` : '') + (md(S.explain.text || '') || (S.explain.state === 'run' ? `<p class="muted">${S.explain.step}</p>` : '')) + quickStampHtml(S.explain) + deepHtml(); }
// The notes and buttons under an explanation fold away so the text gets the screen (2026-12-02). x.fold is a choice
// made by hand; it holds while the number of analyses under the quick explanation (x.deep) stays what it was then.
function xFolded(x) { const n = (x.deep || []).length; return x.fold != null && x.foldN === n ? x.fold : n > 0 && matchMedia('(orientation: portrait)').matches; }
function xFoldLabel(shut) { return shut ? '▲ Buttons and notes' : '▼ Hide buttons and notes'; }
function xFoldHtml(x, inner) {
  if (!inner || x.asking || !(x.deep || []).length) return inner;   // no bar under a quick explanation alone; the question box is never folded
  const shut = xFolded(x);
  return `<div class="xfold${shut ? ' shut' : ''}" id="xfold"><button class="xfoldbar" onclick="xFold()" aria-expanded="${!shut}">${xFoldLabel(shut)}</button><div class="xfoldin">${inner}</div></div>`;
}
function xFold() {   // no render(): the text keeps its scroll position
  const x = S.explain, el = $('xfold'); if (!x || !el) return;
  x.fold = !el.classList.contains('shut'); x.foldN = (x.deep || []).length;
  el.classList.toggle('shut', x.fold);
  const b = el.querySelector('.xfoldbar'); b.textContent = xFoldLabel(x.fold); b.setAttribute('aria-expanded', String(!x.fold));
}
// The plays while reading (step 8, U1; the user, 3 December 2026: "keep the interactive move display available in the
// 'explain' page to allow the board position to be changed while reading"). A strip above the text: the two plays
// explained, then More ▾ with the top plays (open on the desktop page in a landscape window). A tap shows a play on the board: it sets only
// S.preview and redraws the board, as hoverPlay does. No render() (the text keeps its scroll) and never S.sel
// (explainTarget() reads it; BG Play's review page keeps a finished High by it). The choice lives in S.explain, so a
// render() during a run keeps it: x.pv the play shown (its name; null: the explanation's own diagram, x.pv0, the board
// as Explain opened it), x.pvOpen the list open or shut. A running quick, Medium or High goes on.
const XPV_N = 8;
const xPvLabel = (p, i) => (i === 0 ? 'Best' : S.rvPlayed && p && p.b && sameB(p.b, S.rvPlayed) ? (S.rvItem && S.rvItem.who === 'me' ? 'Yours' : 'Played') : `#${i + 1}`);
function xStripHtml(x) {
  if (!S.res || S.res.kind !== 'checker' || !x.t || !x.t.best) return '';
  const list = ranked(), at = (p) => (p ? list.findIndex((q) => q.name === p.name) : -1), ib = at(x.t.best), io = at(x.t.other);
  const on = (p) => (x.pv != null && p && p.name === x.pv ? ' on' : '');
  const chip = (i) => (i < 0 ? '' : `<button class="pvc${on(list[i])}" data-pv="${esc(list[i].name)}" onclick="xPreview(this.dataset.pv)"><span class="pvl">${xPvLabel(list[i], i)}</span> ${esc(list[i].name)}</button>`);
  const open = !!x.pvOpen;
  const rows = list.slice(0, XPV_N).map((p, i) => `<tr class="${on(p).trim()}" data-pv="${esc(p.name)}" onclick="xPreview(this.dataset.pv)"><td class="n">${i + 1}</td><td class="mv">${esc(p.name)}</td><td class="err ${i ? errBand(p.err) : 'best'}">${i ? '−' + Math.max(0, p.err).toFixed(3) : 'best'}</td></tr>`).join('');
  return `<div class="pvs${open ? ' open' : ''}${x.pv != null ? ' moved' : ''}" id="xpvs"><div class="pvline">${chip(ib)}${io !== ib ? chip(io) : ''}<button class="pvmore" onclick="xPvMore()" aria-expanded="${open}">${open ? 'Less ▴' : 'More ▾'}</button><button class="pvback" onclick="xPvBack()">↺ The explained plays</button></div><div class="pvlist"><table>${rows}</table></div></div>`;
}
function xPvMark() {     // the tapped play marked in place
  const x = S.explain, el = $('xpvs'); if (!x || !el) return;
  el.classList.toggle('moved', x.pv != null);
  el.querySelectorAll('[data-pv]').forEach((e) => e.classList.toggle('on', x.pv != null && e.dataset.pv === x.pv));
}
function xPreview(k) {   // k: a play's name, or its index in the ranking
  const x = S.explain; if (!x || !S.res || S.res.kind !== 'checker') return;
  const list = ranked(), r = typeof k === 'number' ? list[k] : list.find((p) => p.name === k); if (!r) return;
  if (!('pv0' in x)) x.pv0 = S.preview;
  x.pv = r.name; S.preview = { after: r.b, name: r.name }; drawBoard(); xPvMark();
}
function xPvBack() {     // the explanation's own diagram again
  const x = S.explain; if (!x) return;
  if ('pv0' in x) S.preview = x.pv0;
  x.pv = null; drawBoard(); xPvMark();
}
function xPvMore() {
  const x = S.explain, el = $('xpvs'); if (!x || !el) return;
  x.pvOpen = !el.classList.contains('open'); el.classList.toggle('open', x.pvOpen);
  const b = el.querySelector('.pvmore'); b.textContent = x.pvOpen ? 'Less ▴' : 'More ▾'; b.setAttribute('aria-expanded', String(x.pvOpen));
}
function xLeave() {      // back to the results: the board shows the selected play again, as before the strip
  const x = S.explain; if (x && 'pv0' in x) S.preview = x.pv0;
  closeExplain(); bgOn(S.res);          // (a pass the explanation cut short goes on)
}
function sideExplain() {
  const x = S.explain, t = x.t;
  if (!('pv0' in x)) x.pv0 = S.preview;
  if (x.pv != null) { const r = S.res.kind === 'checker' ? ranked().find((p) => p.name === x.pv) : null; if (r) S.preview = { after: r.b, name: r.name }; }
  let foot;
  if (S.res.kind === 'checker') foot = t.ro ? `<div class="xfoot">Rollout verdict: ${t.ro.best} better by ${t.ro.cost.toFixed(3)}.</div>` : t.close
    ? `<div class="xfoot close">Close call (${t.cost.toFixed(3)}${t.changed ? '; the order changed between 3- and 4-ply' : ''}): a rollout could change the order. <button style="min-height:28px;margin-left:4px" onclick="S.explain=null;startRollout()">Roll out</button></div>`
    : `<div class="xfoot">Clear-cut at 4-ply (${t.cost.toFixed(3)}); a rollout is unlikely to change the order.</div>`;
  else foot = `<div class="xfoot">${S.res.rollout && S.res.rollout.done ? 'Rollout verdict.' : '4-ply verdict. A rollout would firm up the size of the error, rarely the action.'}</div>`;
  const warn = S.res.kind === 'checker' && t.close;   // a close call's line is a warning: never folded
  $('side').innerHTML = `<div class="bar-top"><button onclick="xLeave()">← Results</button><div class="title">${t.title}</div>${fsBtn()}</div>
    ${xStripHtml(x)}<div class="xbody${x.checking ? ' checking' : ''}" id="xtext"></div>
    ${x.state === 'err' ? `<div class="xfoot close">${x.err} <button style="min-height:28px;margin-left:4px" onclick="retryExplain()">Try again</button> ${maxBtn('Copy data for Max effort')}</div>`
      : x.state === 'run' && x.slow ? `<div class="xfoot close">No reply from Claude yet. If a permission prompt is open, answer it. <button style="min-height:28px;margin-left:4px" onclick="retryExplain()">Try again</button></div>`
      : x.state === 'run' ? `<div class="xfoot"><span class="status"><span class="run">${x.step}</span></span></div>` : quickErrHtml(x) + (warn ? foot : '') + xFoldHtml(x, (x.check ? checkFoot(x.check) : '') + (warn ? '' : foot) + deepFoot())}`;
  updateExplainText();
}

// ------------------------------------------------------------- export and import
function resultsText() {
  if (!S.res || S.mode !== 'results') return `Position\n${toXgid()}`;
  const g = S.pos.game, lines = [];
  lines.push(`Backgammon position (${g.type === 'money' ? `money game${g.jacoby ? ', Jacoby' : ''}` : `${g.len}-point match, ${g.me}-${g.opp}${g.crawford ? ', Crawford' : ''}`})`);
  const [pm, po] = pips(S.pos.board); lines.push(`Pips: Blue (on roll) ${pm}, White ${po}`);
  if (S.res.kind === 'checker') {
    lines.push(`Blue to play ${S.pos.dice[0]}-${S.pos.dice[1]}. ${S.res.book && !S.res.plays.some((p) => p.ro) ? S.res.book.src + ' (' + S.res.book.srcNote + ')' : 'Open Sage ' + (S.res.rollout && S.res.rollout.done ? 'rollout' : S.res.done ? '4-ply' : S.res.depth + '-ply')} ranking:`);
    ranked().slice(0, 8).forEach((p, i) => lines.push(`${i + 1}. ${p.name.padEnd(22)} ${eqs(p.e)}  ${i ? '-' + Math.max(0, p.err).toFixed(3) : 'best  '}  (${lvTxt(p)})`));
  } else {
    const L = cubeLevel(), v = cubeVerdict(L, S.pos.cube, S.pos.game);
    lines.push(`Cube decision (Open Sage ${S.res.rollout && S.res.rollout.done ? 'rollout' : S.res.depth + '-ply'}): ${v.title}`);
    v.rows.forEach(([n, e]) => lines.push(`  ${n.padEnd(18)} ${eqs(e)}`));
    lines.push(`  Blue: ${v.you}${v.youCost}; White: ${v.opp}${v.oppCost}`);
    const P = L.probs; lines.push(`  Blue wins ${pct(P[0])} (gammons ${pct(P[1])}, backgammons ${pct(P[2])}); White wins ${pct(1 - P[0])} (gammons ${pct(P[3])}, backgammons ${pct(P[4])})`);
  }
  const head = nameSwap(lines.join('\n')), tail = [];   // the explanation already uses the colours on screen
  if (S.explain && S.explain.state === 'done') { tail.push('', S.explain.t.title, S.explain.text); (S.explain.deep || []).filter((d) => d.state === 'done').forEach((d) => tail.push('', `Deeper${d.q ? ': ' + d.q : ''}`, refWords(d.text))); }
  tail.push('', toXgid(S.pos));
  return head + tail.join('\n');
}
function openExport() {
  $('menu').innerHTML = `<h3>Export</h3>
    <div class="small muted">The results and the XGID as text, to paste into an email or a message.</div>
    <pre id="exText" style="white-space:pre-wrap;font-size:11px;max-height:38vh;overflow:auto;background:var(--bg);padding:8px;border-radius:8px;user-select:text;-webkit-user-select:text">${resultsText().replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>
    <div class="row"><button class="primary" onclick="copyText()">Copy text</button><button onclick="closeOv()">Close</button></div>`;
  $('ovMenu').classList.add('open');
}
// The text as the panel shows it. Where copying is refused it is selected, to be copied by hand
async function copyText() {
  const el = $('exText');
  try { await navigator.clipboard.writeText(el.textContent); toast('Copied'); }
  catch (e) { const r = document.createRange(), s = getSelection(); r.selectNodeContents(el); s.removeAllRanges(); s.addRange(r); el.scrollTop = 0; toast('Copying was refused. The text is selected: copy it by hand', 5000); }
}
// ------------------------------------------------------------- import from a photo or screenshot (Claude reads the image)
// Claude reports the board as seen (two rows of 12 stacks, colours A = lighter, B = darker); the page works out which
// way the board runs (where each colour's home is) and who is on roll, and the user can rotate / swap before analysing.
// Short line format: far fewer tokens for Claude to write than JSON, so the answer comes back faster.
const IMP_FORMAT = `Answer with exactly these lines and nothing else:
colors: A=<the lighter checkers' colour> B=<the darker checkers' colour>
row1: c c c c c c | c c c c c c
row2: c c c c c c | c c c c c c
bar: A=<n> B=<n>
trays: A=<n> B=<n>
cube: none | <number shown> middle | <number shown> A | <number shown> B
dice: none | <d1> <d2> <A or B or ?>
pips: none | <n> <n>
numbers: none | row1 <first>-<last> row2 <first>-<last>
unsure: none | <r1c1 ... r2c12>
board: felt=<colour> first=<colour> other=<colour> frame=<colour> bar=<colour>
colors: name each colour the way a player would, ignoring shadows and the lighting, with one word from: white, cream, beige, yellow, orange, red, pink, purple, blue, green, brown, grey, black (two different words). Each c is one point: 0 if empty, otherwise the count and colour letter, for example 3A or 5B. Count every checker in a stack, including overlapping ones; if the top checker shows a number, the stack has that many. bar = checkers on the bar strip; trays = checkers in the bear-off trays or off the board. cube: a centred cube usually shows 64; A or B = the side whose half the cube sits on. dice only if two dice show a roll still to be played. pips: pip counts printed on screen. numbers: point numbers printed at the row ends. unsure: points you could not count reliably (r = row, c = 1-12 from the left). board: the board's own colours, named the same way from the same words, with light or dark before the word if needed: felt = the ground between the points; first = the first point of row1; other = the point beside it.`;
// The page straightened the photo using the four corners the user tapped: the user's home board is bottom right.
const IMP_PROMPT_RECT = `This image is a backgammon board, straightened and cropped to the playing area: two rows of 12 points (6 each side of the bar in the middle). Read the checkers on every point.
row1 = the top row, left to right; row2 = the bottom row, left to right.
${IMP_FORMAT}`;
// No corners tapped (for example a screenshot): Claude also works out how the board lies.
const IMP_PROMPT_RAW = `This image shows a backgammon board (a photo or a screenshot): two long sides of 12 points each, the bar dividing each side into two halves of 6. Read the checkers on every point.
First line: layout: vertical (the bar runs top to bottom in the image) or horizontal (the bar runs left to right).
If vertical: row1 = the top row, left to right; row2 = the bottom row, left to right.
If horizontal: row1 = the right-hand column, top to bottom; row2 = the left-hand column, top to bottom.
${IMP_FORMAT}`;

let IMP = null;   // the current import: {read, edit (the reading as the user edited it, kept by Rotate), rect, img (the image sent), url (its address, for the check step), K (colour A's home corner), roll ('A'|'B'), secs, job (its record)}
let IMP_OPEN = null;   // after the check step's Done: what Analyze needs for the record, {job, read, K, roll}
const other = (x) => (x === 'A' ? 'B' : 'A');
const CORNERS = ['BR', 'BL', 'TL', 'TR'];                 // in the canonical frame (vertical bar, rows as reported)
const vNeighbour = (K) => ({ BR: 'TR', TR: 'BR', BL: 'TL', TL: 'BL' })[K];
// Point number (1-24) of a location for the side whose home board is corner K. row 't' = row1, 'b' = row2; c = 0..11 left to right.
function numFor(K, row, c) {
  if (K === 'BR') return row === 'b' ? 12 - c : 13 + c;
  if (K === 'BL') return row === 'b' ? c + 1 : 24 - c;
  if (K === 'TR') return row === 't' ? 12 - c : 13 + c;
  return row === 't' ? c + 1 : 24 - c;                     // TL
}
// Board array from the on-roll side's view, for colour A's home at corner K.
function impBoard(rd, K, roll) {
  const b = new Array(26).fill(0);
  [['t', rd.row1], ['b', rd.row2]].forEach(([row, arr]) => arr.forEach((e, c) => {
    const n = +(e && e[0]) || 0, col = e && e[1]; if (!n || (col !== 'A' && col !== 'B')) return;
    b[numFor(K, row, c)] += col === 'A' ? n : -n;            // + = colour A
  }));
  b[25] = +(rd.bar && rd.bar.A) || 0; b[0] = +(rd.bar && rd.bar.B) || 0;
  return roll === 'A' ? b : flip(b);
}
function impTotals(rd) {
  const t = { A: 0, B: 0 };
  [...rd.row1, ...rd.row2].forEach((e) => { if (e && (e[1] === 'A' || e[1] === 'B')) t[e[1]] += +e[0] || 0; });
  t.A += +(rd.bar && rd.bar.A) || 0; t.B += +(rd.bar && rd.bar.B) || 0; return t;
}
// Pick the most likely reading of the board: displayed pip counts first, then printed point numbers, then the
// orientation where both sides' checkers sit nearest their own homes (lowest total pips).
function impDefaults(rd) {
  const pipsFor = (K) => { const b = impBoard(rd, K, 'A'), [a, bb] = pips(b); return { K, a, b: bb }; };
  const all = CORNERS.map(pipsFor);
  let K = all.slice().sort((x, y) => x.a + x.b - (y.a + y.b))[0].K, roll = null, why = 'checkers nearest their homes';
  const hint = Array.isArray(rd.pip_counts) ? rd.pip_counts.map(Number).filter((x) => x > 0) : [];
  const pn = rd.point_numbers;
  if (hint.length === 2) {
    const m = all.find((x) => (x.a === hint[0] && x.b === hint[1]) || (x.a === hint[1] && x.b === hint[0]));
    if (m) { K = m.K; why = 'matches the pip counts shown'; }
  }
  if (pn && why !== 'matches the pip counts shown') {
    // the corner where point 1 is printed is the home of the side the numbers belong to
    const one = pn.row1_last == 1 ? 'TR' : pn.row1_first == 1 ? 'TL' : pn.row2_last == 1 ? 'BR' : pn.row2_first == 1 ? 'BL' : null;
    if (one) { const a = all.find((x) => x.K === one), b = all.find((x) => x.K === vNeighbour(one)); K = a.a + a.b <= b.a + b.b ? one : vNeighbour(one); why = 'matches the printed point numbers'; }
  }
  if (pn) {
    const one = pn.row1_last == 1 ? 'TR' : pn.row1_first == 1 ? 'TL' : pn.row2_last == 1 ? 'BR' : pn.row2_first == 1 ? 'BL' : null;
    if (one) roll = one === K ? 'A' : 'B';                     // screenshots number the board for the side to play
  }
  if (!roll && rd.dice && (rd.dice.color === 'A' || rd.dice.color === 'B')) roll = rd.dice.color;
  if (!roll) roll = K[0] === 'B' ? 'A' : 'B';                  // otherwise: the side whose home is in the near row
  return { K, roll, why };
}
// Where a canonical corner is in the photo itself (horizontal-bar photos were turned a quarter turn to read them).
function photoCorner(K, dir) {
  const words = { TL: 'top left', TR: 'top right', BL: 'bottom left', BR: 'bottom right' };
  if (dir !== 'horizontal') return words[K];
  return words[{ TL: 'TR', TR: 'BR', BR: 'BL', BL: 'TL' }[K]];
}
// The reading applied under the corner and side on roll chosen: Claude's reading, or the user's edited one (IMP.edit, kept by
// Rotate). keep: the cube and the dice stay as they are (Rotate: the side on roll does not change).
function impApply(toast_, keep) {
  const rd = IMP.edit || IMP.read, b = impBoard(rd, IMP.K, IMP.roll), you = IMP.roll;
  S.board = b; if (S.mode !== 'check') S.mode = 'setup'; S.res = null; S.explain = null; S.preview = null; S.placing = 1;
  const homeYou = you === 'A' ? IMP.K : vNeighbour(IMP.K);
  S.colorSwap = you === 'A';                                   // the side on roll shows the lighter colour when it's the lighter one
  S.mirror = homeYou[1] === 'L';
  S.flipView = homeYou[0] === 'T'; saveView();                 // the board lies as the image does: the side on roll's home in its row
  S.palette = impPalette(rd, IMP.K, you);                      // the photo's own colours, checkers and board (Blue and White when it shows none)
  applyLook();
  // cube and dice, when the image shows them
  const cu = rd.cube;
  if (keep) {} else if (cu && cu.value) {
    const v = +cu.value === 64 ? 1 : +cu.value || 1, w = String(cu.where || 'middle');
    S.cube = /A side/.test(w) ? { value: v, owner: you === 'A' ? 1 : 2 } : /B side/.test(w) ? { value: v, owner: you === 'B' ? 1 : 2 } : { value: 1, owner: 0 };
  } else S.cube = { value: 1, owner: 0 };
  if (!keep) impDice();
  saveState();
  IMP.homeYou = homeYou; IMP.youName = meName(); IMP.themName = oppName();
  render(); if (toast_) toast(toast_);
}
// The image's dice, when they belong to the side on roll (also after the on-roll button: Claude may have picked the wrong side)
function impDice() {
  const rd = IMP.read, you = IMP.roll;
  if (rd.dice && Array.isArray(rd.dice.values) && rd.dice.values.length === 2 && (!rd.dice.color || rd.dice.color === you)) {
    const [d1, d2] = rd.dice.values.map(Number); if (d1 >= 1 && d1 <= 6 && d2 >= 1 && d2 <= 6) { S.dice = [Math.max(d1, d2), Math.min(d1, d2)]; S.decision = 'checker'; }
  }
}
// The reading back from a board (impBoard turned round): the board as it is now, in the image's own frame (rows, colours
// A and B), everything else as Claude read it; impBoard(impUnboard(b, K, roll), K, roll) is b.
function impUnboard(board, K, roll) {
  const b = roll === 'A' ? board : flip(board), cell = (row, c) => { const v = b[numFor(K, row, c)]; return v > 0 ? [v, 'A'] : v < 0 ? [-v, 'B'] : [0, '']; };
  const rows = (row) => [...Array(12).keys()].map((c) => cell(row, c));
  return { ...IMP.read, row1: rows('t'), row2: rows('b'), bar: { A: b[25], B: b[0] } };
}
// Rotate (the user, 2026-12-10): the user's edits are kept and move with the corner.
function impRotate() { IMP.edit = impUnboard(S.board, IMP.K, IMP.roll); IMP.K = CORNERS[(CORNERS.indexOf(IMP.K) + 1) % 4]; IMP.why = 'chosen by you'; impApply(`${IMP.youName}'s home moved`, true); }
function impSwapRoll() { rollBtn(); }                       // as the on-roll line: the other side on roll, the board stays put
function impDone() { impFree(); IMP = null; render(); }
// The URL of the image sent, kept for the check step and Read again: freed when the check step ends.
function impFree() { if (IMP && IMP.url) URL.revokeObjectURL(IMP.url); if (IMP) { IMP.url = null; IMP.img = null; } }
// Who answered the read (U6): the tier, in the words Go deeper uses; a model's name only when the test line named one.
function impWho(j) {
  const tier = esc(whoAnswered({ modelTierApplied: j.tierApplied }, {}));
  return j.test.model ? (j.modelApplied ? esc(j.modelApplied) : `${tier} (${esc(j.test.model)} not used)`) : tier;
}
// The import's line: who is on roll and where their home is, the time and who read it, a test that is on, the warnings.
// The home is named as a place on the image shown (the user, 2026-12-10): the straightened image is the canonical frame,
// and after Skip a screenshot whose bar runs left to right is shown a quarter turn round, as read, so the canonical
// corner is the corner on screen either way. The checker-count warning follows the board as it is now (edits included).
function impInfo(check) {
  const j = IMP.job, c = counts(S.board), unsure = (IMP.read.unsure || []).length, tt = impTestText(j.test);
  const bad = [[meName(), c.me], [oppName(), c.opp]].filter((x) => x[1] > 15);
  const warn = bad.length ? `<div class="why" style="text-align:left">${bad.map(([n, k]) => `${esc(n)} has ${k} checkers`).join('; ')}: fix the board.</div>`
    : !check ? '' : unsure ? `<div class="muted" title="${esc(IMP.read.notes || '')}">Unsure of ${unsure} point${unsure > 1 ? 's' : ''}: compare with the image.</div>` : '<div class="muted">Compare with the image. Tap the board to fix it.</div>';
  return `<div class="small"><b>On roll: ${esc(IMP.youName)}</b>, home at the ${photoCorner(IMP.homeYou, 'vertical')} of the image <span class="muted">· Read in ${IMP.secs.toFixed(1)} s · ${impWho(j)}</span>${tt ? `<div class="muted">Import test on: ${esc(tt)}</div>` : ''}${warn}</div>`;
}
function impBanner() {
  if (!IMP) return '';
  return `<div class="impbox">${impInfo(false)}
    <div class="row" style="margin-top:4px"><button onclick="impRotate()">⟳ Rotate</button><button onclick="impSwapRoll()">Swap roll</button><button onclick="impDone()">✓ Done</button></div>
  </div>`;
}
// The check step (U6): the board as read, editable, beside or under the image it was read from. The image stays in place
// while the board is edited (only the controls under it are redrawn).
function sideCheck() {
  if (!IMP || !IMP.url) { S.mode = 'setup'; return sideSetup(); }
  let im = $('impImg');
  if (!im || im.getAttribute('src') !== IMP.url) {
    $('side').innerHTML = `<div class="impimg"><img id="impImg" src="${IMP.url}" alt="The image read"></div><div class="impctl" id="impCtl"></div>`; im = $('impImg');
  }
  im.className = !IMP.rect && IMP.read.bar_direction === 'horizontal' ? 'qturn' : '';    // read a quarter turn round: shown so
  $('impCtl').innerHTML = `${placingSeg(counts(S.board))}
    <div class="impbox">${impInfo(true)}
      <div class="row" style="margin-top:4px"><button onclick="impRotate()">⟳ Rotate</button><button onclick="impSwapRoll()">Swap roll</button><button onclick="impReadAgain()">Read again</button><button class="primary" onclick="impChecked()">✓ Done</button></div>
    </div>`;
}
// The check step's Done ends the import (the user, 2026-12-10): the record notes it, the setup screen follows with no
// import line; what Analyze needs for the record is kept apart (IMP_OPEN).
function impChecked() {
  if (!IMP) return;
  impLog(IMP.job, 'checked');
  IMP_OPEN = IMP.job && IMP.job.shown && !IMP.job.closed ? { job: IMP.job, read: IMP.read, K: IMP.K, roll: IMP.roll } : null;
  impFree(); IMP = null;
  S.mode = 'setup'; render();
}
// --- the hidden test line (U6): ⋯ menu, Import, "Import test": space-separated key=value, saved in its own key.
// size=840 (the straightened image's width, its height width/1.4; after Skip the long side), q=0.7 (JPEG quality),
// model=… (names a model, with effort=), effort=low (on the tier when no model names one), tier=fast|careful.
// Without it every read is Careful (the most capable tier) at low effort (the analyzer speed build, 2026-12-17: Fast and
// the menu's Reading switch dropped); the line still wins: tier=fast is the everyday tier with no effort sent.
// Empty: the usual read. It reaches the call, it is shown in the import's line, and every record carries it.
function impTestRaw() { try { return localStorage.getItem('bgpa-imptest') || ''; } catch (e) { return ''; } }
function impTestSet(v) { try { v = String(v || '').trim(); if (v) localStorage.setItem('bgpa-imptest', v); else localStorage.removeItem('bgpa-imptest'); } catch (e) {} }
function impTest() {
  const o = {};
  impTestRaw().split(/\s+/).forEach((kv) => {
    const m = kv.match(/^(size|q|model|effort|tier)=(\S+)$/i); if (!m) return;
    const k = m[1].toLowerCase(), v = m[2];
    if (k === 'size' && +v >= 100 && +v <= 4000) o.size = Math.round(+v);
    else if (k === 'q' && +v > 0 && +v <= 1) o.q = +v;
    else if (k === 'model') o.model = v;
    else if (k === 'effort' && /^(low|medium|high|max)$/i.test(v)) o.effort = v.toLowerCase();
    else if (k === 'tier' && /^(fast|careful)$/i.test(v)) o.tier = v.toLowerCase();
  });
  return o;
}
const impTestText = (T) => Object.keys(T || {}).map((k) => `${k}=${T[k]}`).join(' ');
// --- the import's record (U6): one doc per read in the tile's `timing` collection (kind 'import'), written when the
// reading is shown ('read') and again, with the same id, at the check step's Done ('checked'), at Analyze ('analyzed'),
// or when the read is cancelled or fails. Never awaited: it is never in the way of the import.
function impJob(via, file, prev) {
  const T = prev ? prev.test : impTest(), mode = prev ? prev.mode : T.tier || 'careful', effort = prev ? prev.effort : T.effort || (mode === 'careful' && !T.model ? 'low' : null);
  return { id: timingId(), via: prev ? prev.via : via || 'other', mode, tier: mode === 'careful' ? 'complex' : 'default', effort, test: T, ms: {}, n: prev ? prev.n + 1 : 1, first: prev ? prev.first || prev.id : null,
    file: prev ? prev.file : { bytes: (file && file.size) || 0, type: (file && file.type) || '' }, rect: prev ? prev.rect : null, img: prev ? prev.img : null };
}
// The points (and bars) the user changed, against Claude's reading under the corner and roll now chosen (so Rotate and Swap
// roll count nothing). After the check step's Done (o = IMP_OPEN) the on-roll button may have turned the data over: the
// smaller count, against the reading or the reading turned over.
function impChanged(o = IMP) {
  if (!o) return null;
  const ref = impBoard(o.read, o.K, o.roll), diff = (r) => S.board.reduce((n, v, i) => n + (v !== r[i] ? 1 : 0), 0);
  return o === IMP ? diff(ref) : Math.min(diff(ref), diff(flip(ref)));
}
function impDoc(j, state) {
  const ms = {}, c = navigator.connection; Object.keys(j.ms).forEach((k) => { ms[k] = j.ms[k] == null ? null : Math.round(j.ms[k]); });
  return { v: 1, kind: 'import', state, tile: timingTile(), at: new Date().toISOString(), first: j.first, n: j.n, via: j.via, mode: j.mode, tier: j.tier, effort: j.effort || null,
    modelTierApplied: j.tierApplied || null, modelApplied: j.modelApplied || null, truncated: !!j.truncated, rect: j.rect == null ? null : j.rect ? 'corners' : 'skip',
    file: j.file, img: j.img ? { w: j.img.w, h: j.img.h, bytes: j.img.blob.size } : null, prompt: j.prompt || 0, reply: j.reply || 0, ms, recount: j.recount || null,
    first_totals: j.firstTotals || null, totals: j.totals || null, miss: j.miss || [], unsure: j.unsure == null ? null : j.unsure, changed: j.changed == null ? null : j.changed, error: j.error || '', errorText: j.errorText || '',
    test: j.test, device: String(navigator.userAgent || '').slice(0, 160), cores: navigator.hardwareConcurrency || 0, net: (c && c.effectiveType) || '' };
}
function impLog(j, state, err) {
  if (!j || j.closed) return;
  const now = performance.now();
  const o = IMP && IMP.job === j ? IMP : IMP_OPEN && IMP_OPEN.job === j ? IMP_OPEN : null;
  if ((state === 'checked' || state === 'analyzed') && o) { j.changed = impChanged(o); if (j.tShown != null) j.ms[state === 'checked' ? 'check' : 'analyze'] = now - j.tShown; }
  if (err) { j.error = String(err.code || err.name || err).slice(0, 40); j.errorText = String(err.message || '').slice(0, 160); }
  if (state === 'analyzed' || state === 'cancelled' || state === 'failed') j.closed = true;
  try { timingDb(impDoc(j, state), j.id); } catch (e) { /* never in the way of the import */ }
}
function impAnalyzed() {
  if (IMP && IMP.job && IMP.job.shown) impLog(IMP.job, 'analyzed');
  else if (IMP_OPEN) { impLog(IMP_OPEN.job, 'analyzed'); IMP_OPEN = null; }
}
let impCtrl = null;
function impProgress(msg, cancel) {
  $('impSheet').innerHTML = `<h3>Import</h3><div class="status" style="white-space:normal"><span class="run">${msg}</span></div>${cancel ? '<div class="row" style="margin-top:10px"><button onclick="impCancel()">Cancel</button></div>' : '<div class="row" style="margin-top:10px"><button onclick="closeOv()">Close</button></div>'}`;
  $('ovImport').classList.add('open');
}
function impCancel() { const j = impCtrl && impCtrl.job; try { impCtrl && impCtrl.abort(); } catch (e) {} impCtrl = null; closeOv(); if (j) impLog(j, 'cancelled', { code: 'cancelled' }); }
// The JPEG of a canvas, encoded in the call (the analyzer speed build, 2026-12-17): canvas.toBlob is encoded in the
// main thread's idle time, and on the phone it waited about 4 s for it; toDataURL encodes at once, the same pixels and
// quality. Gives the image and the encode's time (ms).
function jpegNow(cv, q) {
  const t = performance.now(), u = cv.toDataURL('image/jpeg', q), b = atob(u.slice(u.indexOf(',') + 1)), a = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
  return { blob: new Blob([a], { type: 'image/jpeg' }), enc: performance.now() - t };
}
async function shrinkImage(bmp, T = {}) {
  // The image as decoded (EXIF rotation applied); long side at most 1568 px (what Claude reads at full detail), or the
  // test line's size; JPEG. Gives the image, its size and the times of the pixels (warp) and the encode (enc).
  const t = performance.now(), k = Math.min(1, (T.size || 1568) / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const warp = performance.now() - t, { blob, enc } = jpegNow(cv, T.q || 0.88);
  return { blob, w, h, warp, enc };
}
function parseRead(text) {
  const lines = {}; String(text || '').split(/\n/).forEach((l) => { const m = l.match(/^\s*[*-]?\s*([a-z0-9]+)\s*:\s*(.*)$/i); if (m) lines[m[1].toLowerCase()] = m[2].trim(); });
  if (!lines.row1 || !lines.row2) throw new Error('no board found in the reply');
  const row = (t) => {
    const cells = t.replace(/\|/g, ' ').split(/[\s,]+/).filter(Boolean).slice(0, 12).map((c) => { const m = c.match(/^(\d+)\s*([AB])?$/i); return m && +m[1] && m[2] ? [Math.min(15, +m[1]), m[2].toUpperCase()] : [0, '']; });
    while (cells.length < 12) cells.push([0, '']); return cells;
  };
  const ab = (t) => { const o = { A: 0, B: 0 }; String(t || '').replace(/([AB])\s*=\s*(\d+)/gi, (_, k, n) => { o[k.toUpperCase()] = +n; }); return o; };
  const colors = { A: 'light', B: 'dark' }, hex = {};
  String(lines.colors || '').replace(/([AB])\s*=\s*([^,;]+?)(?=\s+[AB]\s*=|[,;]|$)/gi, (_, k, n) => {
    const K = k.toUpperCase(), hx = n.match(/#?\b([0-9a-f]{6})\b/i);
    if (hx) hex[K] = '#' + hx[1].toLowerCase();
    const name = n.replace(/\(?#?\b[0-9a-f]{6}\b\)?/i, '').replace(/[()]/g, '').trim(); if (name) colors[K] = name;
  });
  const rd = { bar_direction: /horizontal/i.test(lines.layout || '') ? 'horizontal' : 'vertical', colors, hex, row1: row(lines.row1), row2: row(lines.row2), bar: ab(lines.bar), trays: ab(lines.trays) };
  const cu = (lines.cube || '').match(/(\d+)\s*(middle|A|B)?/i); rd.cube = cu ? { value: +cu[1], where: !cu[2] || /middle/i.test(cu[2]) ? 'middle' : `${cu[2].toUpperCase()} side` } : null;
  const di = (lines.dice || '').match(/([1-6])\D+([1-6])\s*([AB?])?/i); rd.dice = di ? { values: [+di[1], +di[2]], color: di[3] && di[3] !== '?' ? di[3].toUpperCase() : null } : null;
  const pp = (lines.pips || '').match(/(\d+)\D+(\d+)/); rd.pip_counts = pp ? [+pp[1], +pp[2]] : null;
  const nm = (lines.numbers || '').match(/row1\s*(\d+)\s*-\s*(\d+).*row2\s*(\d+)\s*-\s*(\d+)/i); rd.point_numbers = nm ? { row1_first: +nm[1], row1_last: +nm[2], row2_first: +nm[3], row2_last: +nm[4] } : null;
  rd.table = {}; String(lines.board || '').replace(/\b(felt|first|other|frame|bar)\s*=\s*([a-z][a-z -]*?)(?=\s+(?:felt|first|other|frame|bar)\s*=|\s*[,;.]|\s*$)/gi, (_, k, n) => { rd.table[k.toLowerCase()] = n.toLowerCase(); });
  rd.unsure = (lines.unsure || '').match(/r[12]c\d+/gi) || [];
  return rd;
}
// --- corners: the user taps the playing area's four corners, starting at the on-roll side's home corner; the page
// straightens that quadrilateral into a canonical board (home board bottom right), so Claude only has to count.
function solve8(A, b) {   // Gaussian elimination, 8x8
  const n = 8, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function homography(dst, src) {   // maps dst (x, y) -> src (u, v)
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return solve8(A, b);
}
const RW = 1120, RH = 800;   // the straightened board (the test line's size: that width, the height width/1.4)
async function warpBoard(bmp, pts, T = {}) {
  const t = performance.now(), W = T.size || RW, H = T.size ? Math.round(T.size / 1.4) : RH;
  const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height)), sw = Math.round(bmp.width * k), sh = Math.round(bmp.height * k);
  const sc = document.createElement('canvas'); sc.width = sw; sc.height = sh; const sx = sc.getContext('2d'); sx.drawImage(bmp, 0, 0, sw, sh);
  const src = sx.getImageData(0, 0, sw, sh).data;
  const h = homography([[W, H], [0, H], [0, 0], [W, 0]], pts.map(([x, y]) => [x * k, y * k]));
  const dc = document.createElement('canvas'); dc.width = W; dc.height = H; const dx = dc.getContext('2d'), out = dx.createImageData(W, H), o = out.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const w = h[6] * x + h[7] * y + 1, u = Math.round((h[0] * x + h[1] * y + h[2]) / w), v = Math.round((h[3] * x + h[4] * y + h[5]) / w), di = (y * W + x) * 4;
    if (u < 0 || v < 0 || u >= sw || v >= sh) { o[di + 3] = 255; continue; }
    const si = (v * sw + u) * 4; o[di] = src[si]; o[di + 1] = src[si + 1]; o[di + 2] = src[si + 2]; o[di + 3] = 255;
  }
  dx.putImageData(out, 0, 0);
  const warp = performance.now() - t, { blob, enc } = jpegNow(dc, T.q || 0.85);
  return { blob, w: W, h: H, warp, enc };
}
// The two checker colours for the screen and for the names in explanations: the colour word in the reading, else the
// family of a colour value Claude gave. Always shown as clean shades: the photo's own pixels are darker and greyer than
// the checkers look (a 2026-11-17 photo of green and white checkers came out near-black and grey).
function impPalette(rd, K, roll) {
  const names = rd.colors || {}, hex = rd.hex || {};
  const key = (k) => colourKey(names[k]) || (hexRgb(hex[k]) ? rgbWord(hexRgb(hex[k])).toLowerCase() : '');
  const a = key('A'), b = key('B');
  if (!a || !b) return null;                            // no colours in the image: Blue and White
  const P = canonPalette(a, b), n = numFor(K, 't', 0), board = photoTable(rd.table, P, (n % 2 === 1) === (roll === 'A')); return board ? { ...P, board } : P;
}
const CORNER_STEPS = ['1 · the corner of the on-roll side\'s home board, at its outer edge (where it bears off)', '2 · the other corner on that player\'s side of the board',
  '3 · the corner straight across from 2', '4 · the last corner (across from 1)'];
function pickCorners(bmp) {
  return new Promise((resolve) => {
    const pts = [];
    $('impSheet').innerHTML = `<div id="cornerStep" class="small" style="margin-bottom:6px"></div><canvas id="cornerCv" style="touch-action:none;border-radius:8px;display:block;margin:0 auto"></canvas>
      <div class="row" style="margin-top:8px"><button id="cUndo">Undo</button><button id="cSkip">Skip (screenshot)</button><button id="cCancel">Cancel</button></div>`;
    const sheet = $('impSheet'); sheet.classList.add('cornersheet');
    $('ovImport').classList.add('open');
    const cv = $('cornerCv'), dpr = window.devicePixelRatio || 1;
    let sc = 1, g = null;
    // Fit the whole photo in the room the sheet has left after the instructions and the buttons (no scrolling);
    // recomputed when the window turns or resizes. The taps are kept in the photo's own pixels.
    const fit = () => {
      cv.style.width = '10px'; cv.style.height = '10px';
      const used = $('cornerStep').offsetHeight + sheet.querySelector('.row').offsetHeight + 8 + 20 + 6;
      const maxW = sheet.clientWidth - 20, maxH = window.innerHeight * 0.97 - used - 8;
      sc = Math.min(maxW / bmp.width, maxH / bmp.height);
      cv.style.width = bmp.width * sc + 'px'; cv.style.height = bmp.height * sc + 'px'; cv.width = Math.round(bmp.width * sc * dpr); cv.height = Math.round(bmp.height * sc * dpr);
      g = cv.getContext('2d'); draw();
    };
    const draw = () => {
      g.setTransform(dpr * sc, 0, 0, dpr * sc, 0, 0); g.drawImage(bmp, 0, 0);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (pts.length > 1) { g.strokeStyle = '#ff8a00'; g.lineWidth = 2.5; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x * sc, y * sc) : g.moveTo(x * sc, y * sc))); if (pts.length === 4) g.closePath(); g.stroke(); }
      pts.forEach(([x, y], i) => { g.fillStyle = i ? '#ff8a00' : '#2e7d4f'; g.beginPath(); g.arc(x * sc, y * sc, 11, 0, 7); g.fill(); g.fillStyle = '#fff'; g.font = 'bold 13px sans-serif'; g.textAlign = 'center'; g.fillText(String(i + 1), x * sc, y * sc + 4.5); });
      $('cornerStep').innerHTML = pts.length < 4 ? `Tap the playing area's corners. <b>${CORNER_STEPS[pts.length]}</b>` : 'Reading…';
    };
    $('cornerStep').innerHTML = `Tap the playing area's corners. <b>${CORNER_STEPS[0]}</b>`;
    fit(); window.addEventListener('resize', fit);
    const done = (v) => { window.removeEventListener('resize', fit); sheet.classList.remove('cornersheet'); resolve(v); };
    cv.addEventListener('pointerup', (ev) => {
      if (pts.length >= 4) return;
      const r = cv.getBoundingClientRect(); pts.push([(ev.clientX - r.left) / sc, (ev.clientY - r.top) / sc]); draw();
      if (pts.length === 4) setTimeout(() => done(pts.slice()), 250);
    });
    $('cUndo').onclick = () => { pts.pop(); draw(); };
    $('cSkip').onclick = () => done('skip');
    $('cCancel').onclick = () => { closeOv(); done(null); };
  });
}
// With corners: the on-roll side's home is bottom right of the straightened board; which colour that is, the pip count decides.
function impDefaultsRect(rd) {
  const tot = (K) => { const [a, b] = pips(impBoard(rd, K, 'A')); return a + b; };
  return tot('BR') <= tot('TR') ? { K: 'BR', roll: 'A', why: 'from your corners' } : { K: 'TR', roll: 'B', why: 'from your corners' };
}
// A colour can have borne checkers off (the analyzer speed build, 2026-12-17) when all its checkers on the points lie in
// one home board, whatever is on the bar (a checker hit after the bear-off began; the user's photo of 17 December): the six points at one end of one row of the reading (the bar divides
// each row 6 and 6, whichever way it runs in the image). With corners the homes are the right-hand ends: the straightened
// board has the on-roll side's home at the bottom right and the other side's at the top right. After Skip, either end.
function impMayBeOff(rd, k, rect) {
  const q = new Set();
  [rd.row1, rd.row2].forEach((row, r) => row.forEach((e, c) => { if (e && e[1] === k && +e[0] > 0) q.add(r * 2 + (c < 6 ? 0 : 1)); }));
  return q.size === 0 || (q.size === 1 && (!rect || [...q][0] % 2 === 1));
}
// One read of the prepared image (U6: no cached answer, each call timed for the record). Careful mode only: if a colour
// comes to more than 15, or to fewer while it can't have borne off (impMayBeOff: its checkers on the points not in one home), a recount with the first reading in hand;
// a colour short of 15 that can have checkers off is taken as read (recount: {skipped: 'off'}).
async function impRead(j, my) {
  const T = j.test, opts = (c) => ({ images: [j.img.blob], modelTier: j.tier, signal: my.signal, cache: false, ...(T.model ? { model: T.model } : {}), ...(j.effort ? { effort: j.effort } : {}),
    onText: () => { const t = performance.now(); if (c.first == null) c.first = t; c.last = t; } });
  const prompt = j.rect ? IMP_PROMPT_RECT : IMP_PROMPT_RAW, c1 = { t0: performance.now() };
  j.prompt = prompt.length;
  const r = await sampleFn(prompt, opts(c1));
  j.ms.call = performance.now() - c1.t0; j.ms.first = c1.first == null ? null : c1.first - c1.t0; j.ms.last = c1.last == null ? null : c1.last - c1.t0;
  j.tierApplied = r.modelTierApplied; j.modelApplied = r.modelApplied; j.truncated = !!r.truncated; j.reply = String(r.text || '').length;
  let rd = parseRead(r.text);
  if (my !== impCtrl) return null;
  const tot = (x) => { const t = impTotals(x); return { A: t.A + (+x.trays.A || 0), B: t.B + (+x.trays.B || 0), onA: t.A, onB: t.B }; };
  const t = tot(rd); j.firstTotals = { A: t.A, B: t.B };
  const doubt = (k) => t[k] > 15 || (t[k] < 15 && !impMayBeOff(rd, k, j.rect));
  if (j.mode === 'careful' && (t.A !== 15 || t.B !== 15) && !doubt('A') && !doubt('B')) j.recount = { skipped: 'off' };
  else if (j.mode === 'careful' && (t.A !== 15 || t.B !== 15)) {
    j.say = j.msg('Recounting (the totals didn\'t come to 15)');
    const again = `${prompt}\n\nA first reading of this image was:\n${r.text}\nIts totals (points + bar + trays): A ${t.A}, B ${t.B}; each should be 15 (spare checkers can lie in a tray). Look again point by point, recount the tall and overlapping stacks, and answer in the same format.`;
    const c2 = { t0: performance.now() }; j.recount = { kept: false, prompt: again.length };
    try {
      const r2 = await sampleFn(again, opts(c2)), rd2 = parseRead(r2.text), t2 = tot(rd2); j.recount.reply = String(r2.text || '').length;
      if (Math.abs(t2.onA - 15) + Math.abs(t2.onB - 15) <= Math.abs(t.onA - 15) + Math.abs(t.onB - 15) || (t2.A === 15 && t2.B === 15)) { rd = Object.keys(rd2.table).length ? rd2 : { ...rd2, table: rd.table }; j.recount.kept = true; }
    } catch (e) { if (my.signal.aborted || (e && (e.name === 'AbortError' || e.code === 'cancelled'))) throw e; j.recount.error = String((e && (e.code || e.name)) || 'error').slice(0, 40); }
    j.ms.recount = performance.now() - c2.t0;
  }
  const tf = tot(rd); j.totals = { A: tf.A, B: tf.B }; j.miss = ['A', 'B'].filter((x) => tf[x] !== 15); j.unsure = (rd.unsure || []).length;
  return rd;
}
// A read and the check step: the first read of an image (importImage) and Read again (impReadAgain).
async function impReadShow(j) {
  impCtrl = new AbortController(); impCtrl.job = j;
  const my = impCtrl, t0 = performance.now();
  j.msg = (m) => () => { if (my === impCtrl) impProgress(`${m} · ${((performance.now() - t0) / 1000).toFixed(0)} s`, true); };
  j.say = j.msg(`Claude is reading the board${j.mode === 'fast' ? ' (fast)' : ''}`); j.say();
  const tick = setInterval(() => j.say(), 1000);
  try {
    const rd = await impRead(j, my);
    clearInterval(tick);
    if (my !== impCtrl || (j.n > 1 && !IMP)) { impLog(j, 'cancelled', { code: 'cancelled' }); impCtrl = null; return; }
    const d = j.rect ? impDefaultsRect(rd) : impDefaults(rd), secs = (performance.now() - t0) / 1000;
    closeOv(); if (S.mode !== 'setup' && S.mode !== 'check') backToSetup();
    if (j.n === 1) { impFree(); IMP = { rect: j.rect, img: j.img, url: URL.createObjectURL(j.img.blob) }; }
    if (j.n === 1) IMP_OPEN = null;                  // a new import: the last one's record is no longer waiting for Analyze
    Object.assign(IMP, { read: rd, edit: null, K: d.K, roll: d.roll, why: d.why, secs, job: j });
    S.dice = null;                                   // a new position: its dice come from the photo or from you
    S.mode = 'check'; if (POS) POS.from = 'photo';
    const ta = performance.now();
    impApply(`Read in ${secs.toFixed(1)} s: check it against the image`);
    j.ms.apply = performance.now() - ta; j.tShown = performance.now(); j.shown = true;
    impLog(j, 'read');
  } catch (e) {
    clearInterval(tick);
    const cancelled = my.signal.aborted || (e && (e.name === 'AbortError' || e.code === 'cancelled'));
    impLog(j, cancelled ? 'cancelled' : 'failed', e || { code: 'error' });
    if (my !== impCtrl) return;
    impProgress(e && e.code === 'not_granted' ? 'Permission to ask Claude was not given.' : e && e.code === 'rate_limited' ? claudeSays(e)
      : cancelled ? 'Cancelled.' : 'Couldn\'t read a board in that image: ' + esc((e && e.message) || String(e)), false);
  }
  impCtrl = null;
}
// `via`: where the image came from (camera, gallery, clipboard, paste, drop), for the record.
async function importImage(file, via) {
  if (!sampleFn) { toast(`Import needs Claude: open ${POS ? 'BG Play' : 'the analyzer'} in the Claude app and allow it to ask Claude`); return; }
  try { if (sampleFn.limits && !(await sampleFn.limits()).images) { toast('Claude can\'t read images in this view'); return; } } catch (e) {}
  const j = impJob(via, file);
  let t = performance.now(), bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { try { bmp = await createImageBitmap(file); } catch (e2) { toast('That file isn\'t an image'); return; } }
  j.ms.decode = performance.now() - t; t = performance.now();
  const pts = await pickCorners(bmp);
  j.ms.corners = performance.now() - t;                          // the user's own time
  if (!pts) { impLog(j, 'cancelled', { code: 'corners' }); return; }
  j.rect = pts !== 'skip';
  try { j.img = j.rect ? await warpBoard(bmp, pts, j.test) : await shrinkImage(bmp, j.test); } catch (e) { impLog(j, 'failed', e); toast('Couldn\'t prepare that image'); return; }
  j.ms.warp = j.img.warp; j.ms.enc = j.img.enc; j.ms.prep = j.img.warp + j.img.enc;     // prep: the pixels and the encode
  await impReadShow(j);
}
// Read again (the check step): the same prepared image, sent again; a record of its own (the first read's id in it).
function impReadAgain() {
  if (!IMP || !IMP.img || !IMP.job || impCtrl) return;
  impReadShow(impJob(null, null, IMP.job));
}
async function importClipboard() {
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) { const ty = it.types.find((x) => x.startsWith('image/')); if (ty) { importImage(await it.getType(ty), 'clipboard'); return; } }
    toast('No image on the clipboard: copy a screenshot first');
  } catch (e) {
    // Reading the clipboard may be blocked here: fall back to a paste box.
    $('impSheet').innerHTML = `<h3>Paste a screenshot</h3><div contenteditable="true" id="pasteBox" style="min-height:90px;border:2px dashed var(--line);border-radius:9px;padding:10px;color:var(--muted)">Long-press here and choose Paste</div><div class="row" style="margin-top:10px"><button onclick="closeOv()">Cancel</button><button onclick="closeOv();$('impFile').click()">From gallery instead</button></div>`;
    $('ovImport').classList.add('open');
    const box = $('pasteBox');
    box.addEventListener('paste', (ev) => {
      const f = [...(ev.clipboardData && ev.clipboardData.files || [])].find((x) => x.type.startsWith('image/'));
      ev.preventDefault(); if (f) { closeOv(); importImage(f, 'paste'); } else toast('That wasn\'t an image');
    });
    box.focus();
  }
}

// ------------------------------------------------------------- a photo's or a screenshot's board in its own colours
// (28 December 2026, the owner's word) A board drawn from an image has the image's colours, the felt, the points, the frame and the bar as
// well as the checkers, so that the players find on the screen what lies in front of them. Claude names the colours (IMP_FORMAT's last line);
// here each name becomes a clean shade, as the checkers' do (CANON), and shades too close to be told apart are moved apart: lighter or darker,
// never another colour. The palette then carries `board`: { felt, odd, even (the points with odd and even numbers, as the side on roll counts
// them), frame, bar, rim (round a checker on the bar), num (the numbers on the frame), note (a word on the felt), on ('light' or 'dark': which
// of the sheet's two sets of arrows is seen on it) }. shared/scheme.js puts it on the page (SCHEME.photo). It goes with the position: kept,
// opened again, sent to a computer. No board named: the present board, whatever scheme is picked, as with the palettes kept before this day.
// TABLE_OWN: the present board's colours (shared/style.css, light) for a part the reading does not name.
const TABLE_OWN = { felt: '#d9cfb7', odd: '#a8875c', even: '#e9e0cc', frame: '#6b5a43' }, INK_W = [255, 255, 255], INK_B = [0, 0, 0];
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lumW = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a, b) => { const x = lumW(a), y = lumW(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };      // WCAG's contrast, 1 to 21
// how far apart two colours look (the distance in CIE Lab: about 2 is the least a person sees, 100 is black against white)
function labOf(c) {
  const [r, g, b] = c.map(lin), f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const farOf = (a, b) => { const p = labOf(a), q = labOf(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
// The colour, or the nearest lighter or darker shade of it for which good(shade) is at least 1; else the best there is
function shadeFor(c, good) {
  let best = c, top = -1;
  for (let k = 0; k <= 38; k++) for (const ink of k ? (lumW(c) > 0.3 ? [INK_B, INK_W] : [INK_W, INK_B]) : [INK_W]) { const x = mixRgb(c, ink, k * 0.025), g = good(x); if (g >= 1) return x; if (g > top) { top = g; best = x; } }
  return best;
}
// "dark green" -> the clean green, darker; null: no colour in it
function wordRgb(t) {
  const k = colourKey(t); if (!k) return null;
  const c = hexRgb(CANON[k][1]); return /\b(light|pale)\b/i.test(t) ? mixRgb(c, INK_W, 0.35) : /\b(dark|deep)\b/i.test(t) ? mixRgb(c, INK_B, 0.35) : c;
}
// t: the words read ({ felt, first, other, frame, bar }); P: the checkers' palette; odd: the first point of row1 has an odd number for the
// side on roll. -> the palette's board, or null when no part is named
function photoTable(t, P, odd) {
  const w = {}; let any = false; for (const k of ['felt', 'first', 'other', 'frame', 'bar']) { w[k] = wordRgb(t && t[k]); any = any || !!w[k]; }
  if (!any) return null;
  const own = (k) => hexRgb(TABLE_OWN[k]), men = [hexRgb(P.dark.fill), hexRgb(P.light.fill)], off = (c, L, least) => Math.min(...L.map((x) => farOf(c, x))) / least;
  // a checker on a point of its own colour is seen by its edge, as on the table (white on white): the edge has to stand out there, the fill a little
  const rims = men.map((m) => hexRgb(edgeOf(m))), on = (c) => Math.min(off(c, men, 6), off(c, rims, 16));
  const felt = shadeFor(w.felt || own('felt'), (c) => Math.min(off(c, men, 14), off(c, rims, 16)));
  const p1 = shadeFor((odd ? w.first : w.other) || own('odd'), (c) => Math.min(off(c, [felt], 16), on(c)));
  const p2 = shadeFor((odd ? w.other : w.first) || own('even'), (c) => Math.min(off(c, [felt, p1], 16), on(c)));
  const frame = shadeFor(w.frame || own('frame'), (c) => Math.min(off(c, [felt], 14), Math.max(...[INK_W, INK_B].map((x) => Math.min(ratio(x, c), ratio(x, mixRgb(c, INK_B, 0.18))))) / 4.6));
  // on the bar (drawn at 85% over the felt): the rim against the bar, and each checker against its rim or the bar, at least 3 to 1
  const drawn = (c) => mixRgb(felt, c, 0.85), rimOf = (c) => [mixRgb(drawn(c), INK_W, 0.9), mixRgb(drawn(c), INK_B, 0.9)].map((r) => [Math.min(ratio(r, drawn(c)), ...men.map((m) => Math.max(ratio(r, m), ratio(m, drawn(c))))) / 3.05, r]).sort((a, b) => b[0] - a[0])[0];
  const bar = shadeFor(w.bar || frame, (c) => Math.min(rimOf(c)[0], off(drawn(c), [felt], 12)));
  const num = [INK_W, INK_B].sort((a, b) => Math.min(ratio(b, frame), ratio(b, mixRgb(frame, INK_B, 0.18))) - Math.min(ratio(a, frame), ratio(a, mixRgb(frame, INK_B, 0.18))))[0];
  const x = rgbHex; return { felt: x(felt), odd: x(p1), even: x(p2), frame: x(frame), bar: x(bar), rim: x(rimOf(bar)[1]), num: x(num), note: x(ratio(INK_W, felt) > ratio(INK_B, felt) ? INK_W : INK_B), on: lumW(felt) < 0.3 ? 'dark' : 'light' };
}
// The same table seen from the other side: every point's number changes from odd to even
const turnTable = (P) => (P && P.board ? { ...P, board: { ...P.board, odd: P.board.even, even: P.board.odd } } : P);
// A palette as it is kept with a position and sent with a job: plain values only
const plainPalette = (P) => (P ? { light: { name: P.light.name, fill: P.light.fill }, dark: { name: P.dark.name, fill: P.dark.fill }, ...(P.board ? { board: { ...P.board } } : {}) } : null);
// A position with no image behind it is drawn in the tile's own colours
function ownColours() { if (S.palette && !IMP) { S.palette = null; applyLook(); } }
// ------------------------------------------------------------- saved state, start
document.addEventListener('fullscreenchange', () => { render(); if ($('ovMenu').classList.contains('open')) openMenu(); });   // keep the menu's Full screen label true
function saveState() { if (POS) return posSave(); try { localStorage.setItem('bgplay-rv', JSON.stringify({ v: 2, workers: S.workersSet ? S.workers : 0, roPreset: S.roPreset })); } catch (e) {} }
// Opens on the starting position; only the settings carry over. The last analysed position is kept
// under its own key (editing the board doesn't overwrite it), offered under Clear at start-up and in the ⋯ menu.
// The last position's colours, when a photo gave them: apart from saveLast() (whose body BG Play's review build replaces whole)
function saveLastLook() { try { localStorage.setItem('bgpa-last-look', JSON.stringify({ pal: plainPalette(S.palette), swap: !!S.colorSwap })); } catch (e) {} }
function saveLast() { if (POS) posAt(); }
function savedState() {
  if (POS) return posLast();
  const ok = (s) => s && s.board && s.board.length === 26 ? s : null;
  try { return ok(JSON.parse(localStorage.getItem('bgpa-last') || 'null')) || ok(JSON.parse(localStorage.getItem('bgpa-state') || 'null')); } catch (e) { return null; }
}
function loadState() {
  let r = null; try { r = JSON.parse(localStorage.getItem('bgplay-rv') || 'null'); } catch (e) {}
  // workers: one chosen in this menu, else BG Play's choice for the review (six), else the analyzer's default
  if (r && r.v === 2 && r.workers) { S.workers = r.workers; S.workersSet = true; } else S.workers = (RVX && RVX.workers) || S.workers;
  if (r && r.roPreset) S.roPreset = r.roPreset;
  S.offerLast = false; if (POS) posLoad(); applyLook();
}
function restoreLast() {
  S.offerLast = false;
  const s = savedState(); if (!s) { toast('No saved position'); return; }
  S.board = s.board; S.dice = s.dice; S.decision = s.decision || 'checker'; S.cube = s.cube || { value: 1, owner: 0 };
  let k = null; try { k = JSON.parse(localStorage.getItem('bgpa-last-look') || 'null'); } catch (e) {}
  if (k && (k.pal || S.palette)) { S.palette = fixPalette(k.pal); S.colorSwap = !!k.swap; applyLook(); }                          // (a photo's position in its own colours)
  if (S.mode !== 'setup') backToSetup(); closeOv(); render(); toast('Last position restored');
}
// The start-up offer goes as soon as anything else is pressed (it stays in the ⋯ menu).
let offerDropped = false;
document.addEventListener('pointerdown', (e) => {
  if (!S.offerLast || (e.target.closest && e.target.closest('#offerLast'))) return;
  S.offerLast = false; offerDropped = true;
}, { capture: true });
document.addEventListener('pointerup', () => { if (offerDropped) setTimeout(() => { if (offerDropped) { offerDropped = false; render(); } }, 80); });
// ------------------------------------------------------------- keys, paste and drop
let keyDie = null;
document.addEventListener('keydown', (ev) => {
  if (!POS || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const t = ev.target, typing = t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable);
  if (typing) { if (ev.key === 'Escape') t.blur(); return; }
  const open = document.querySelector('.ov.open'), k = ev.key.toLowerCase();
  if (k === 'escape') { if (open) closeOv(); else if (S.explain) xLeave(); else if (S.mode === 'results') backToSetup(); keyDie = null; ev.preventDefault(); return; }
  if (open) return;
  if (S.mode === 'setup') {
    if (/^[1-6]$/.test(k)) {
      if (keyDie == null) { keyDie = +k; toast(`Die ${k}: press the other die`); }
      else { S.dice = [Math.max(keyDie, +k), Math.min(keyDie, +k)]; S.decision = 'checker'; keyDie = null; render(); toast(`Dice ${S.dice[0]}-${S.dice[1]}`); }
      ev.preventDefault(); return;
    }
    if (k === 'c') { S.decision = 'cube'; render(); ev.preventDefault(); return; }
    if (k === 'enter') { const b = [...document.querySelectorAll('#side button.primary')].find((x) => /Analyze/.test(x.textContent)); if (b && !b.disabled) analyze(); ev.preventDefault(); return; }
    return;
  }
  if (S.mode !== 'results') return;
  if (S.explain) { if (k === 'd' && S.explain.state === 'done' && !S.explain.asking) { deepAsk(); ev.preventDefault(); } return; }
  const n = S.res && S.res.kind === 'checker' ? ranked().length : 0;
  if ((k === 'arrowdown' || k === 'arrowup') && n) { rowPick(Math.max(0, Math.min(n - 1, S.sel + (k === 'arrowdown' ? 1 : -1)))); const row = document.querySelector('.list tr.sel'); if (row) row.scrollIntoView({ block: 'nearest' }); ev.preventDefault(); return; }
  if (k === 'e') { const b = [...document.querySelectorAll('#side button.primary')].find((x) => /Explain/.test(x.textContent)); if (b && !b.disabled) openExplain(); ev.preventDefault(); return; }
  if (k === 'r') { const b = [...document.querySelectorAll('#side .row button')].find((x) => /Roll out/.test(x.textContent)); if (b && !b.disabled) startRollout(); ev.preventDefault(); return; }
});
// A screenshot pasted anywhere (Ctrl+V) or an image file dropped on the page is imported (phone and desktop).
document.addEventListener('paste', (ev) => {
  if (REVIEW || !RVX.claude) return;
  const t = ev.target; if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.id === 'pasteBox')) return;
  const f = [...((ev.clipboardData && ev.clipboardData.files) || [])].find((x) => x.type.startsWith('image/'));
  if (f) { ev.preventDefault(); importImage(f, 'paste'); }
});
document.addEventListener('dragover', (ev) => { if ([...(ev.dataTransfer && ev.dataTransfer.types || [])].includes('Files')) { ev.preventDefault(); } });
document.addEventListener('drop', (ev) => {
  if (REVIEW || !RVX.claude) return;
  const f = [...((ev.dataTransfer && ev.dataTransfer.files) || [])].find((x) => x.type.startsWith('image/'));
  if (f) { ev.preventDefault(); importImage(f, 'drop'); }
});

function render() {
  if (POS && posRender()) return;
  $('board').classList.toggle('flipv', !!S.flipView);
  document.body.classList.toggle('results', S.mode === 'results'); document.body.classList.toggle('explain', !!S.explain); document.body.classList.toggle('check', S.mode === 'check');
  if (S.mode === 'setup') sideSetup(); else if (S.mode === 'check') sideCheck(); else if (S.explain) rvSide(); else sideResults();
  rvFit(); rvRollsSee(); rvRollSee();
  drawBoard();
}
const svg = $('board');
svg.addEventListener('pointerdown', onDown);
svg.addEventListener('pointermove', onMove);
svg.addEventListener('pointerup', (e) => { onUp(e); saveState(); });
svg.addEventListener('pointercancel', onUp);
window.addEventListener('resize', () => requestAnimationFrame(render));
let lastBox = '';
try { new ResizeObserver(() => { const r = $('board').getBoundingClientRect(), k = `${Math.round(r.width)}x${Math.round(r.height)}`; if (k !== lastBox) { lastBox = k; requestAnimationFrame(drawBoard); } }).observe($('boardWrap')); } catch (e) {}

// ---- shared/taco.js: the TACO ladder. Change it in shared/taco.js only, then: python3 tools/build.py --write
// Closing out one checker with the cube on your side: the money table of claude/taco-reference-2026-12-20.md (kept for the tests:
// tests/bg-play/fixtures/taco-money.md). A look into a table: no engine and no Claude.
// Boards are the closing side's own view (b[1..24] + its checkers, - the other side's; b[0] the other side's bar). It reads nothing
// of the page it is in.
const TACO = (() => {
  // TACO-0 to TACO-9: [first redouble, last take, first pass], each the checkers on its 6, 5, 4, 3, 2 and 1 points
  const table = [['002202', '000212', '000122'], ['002203', '002023', '002202'], ['002132', '002221', '002122'], ['022202', '020222', '002042'], ['020322', '020223', '022202'], ['022222', '022222', '022203'], ['023222', '022232', '022223'], ['222222', '033222', '022332'], ['222223', '203322', '203232'], ['333222', '323222', '233222']];
  const own = (b) => { let n = 0; for (let p = 1; p <= 25; p++) n += Math.max(0, b[p]); return n; }, left = (n) => `${n} checker${n === 1 ? '' : 's'} left`;
  const home = (b) => { for (let p = 7; p <= 25; p++) if (b[p] > 0) return false; return true; };
  const made = (b) => { let n = 0; for (let p = 1; p <= 6; p++) if (b[p] >= 2) n++; return n; };
  // The number of a position, or -1 where it does not fit: cash, the closing side's cube (owner 1) at 2 or more, one checker on the bar
  // and at most 9 more, all on that side's 1 to 3 points; the closing side all home, or (1 January 2027, the flaw report of a TACO-8 with a
  // point open and two checkers outside) at least five points of its home board made and none of its own on the bar
  function of(b, cube, cash) {
    if (!cash || cube.owner !== 1 || cube.value < 2 || b[0] !== 1 || b[25] || !(home(b) || made(b) >= 5)) return -1;
    let op = 0, low = 0; for (let p = 1; p <= 24; p++) if (b[p] < 0) { op -= b[p]; if (p >= 22) low -= b[p]; }
    const n = own(b); return op === low && low <= 9 && n >= 1 && n <= 15 ? low : -1;
  }
  // What the line says of a board the ladder is not made for yet: a checker still outside, or a point open with none borne off; else ''
  function note(b, who) {
    const open = [6, 5, 4, 3, 2, 1].filter((p) => b[p] < 2);
    if (!home(b)) return `Not all of ${who ? `${who}'s` : 'your'} checkers are home yet: the ladder is for a closed-out checker once they are.`;
    return own(b) === 15 && open.length ? `${who ? `${who}'s` : 'Your'} ${open.join(' and ')} point${open.length > 1 ? 's are' : ' is'} open: the ladder is for a checker that is closed out.` : '';
  }
  // The folding line. o: { n (its number), board, who ('' the user, else the other side's name), open, on (the toggle's script), note (a line of its own) }
  function html(o) {
    const t = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]), P = [6, 5, 4, 3, 2, 1], N = own(o.board), who = t(o.who || '');
    const row = (name, sum, L, cls) => `<tr${cls ? ` class="${cls}"` : ''}><td>${name}</td><td><b>${sum}</b></td>${L.map((x) => `<td>${x || '<span class="muted">–</span>'}</td>`).join('')}</tr>`;
    return `<details class="taco" ${o.open ? 'open' : ''} ontoggle="${o.on}"><summary><b>TACO-${o.n} ladder</b><span class="muted">${who || 'you'} ${who ? 'has' : 'have'} ${left(N)}</span></summary>
      <table><tr><th>Step</th><th>${who ? 'Theirs' : 'Yours'}</th>${P.map((p) => `<th>${p}</th>`).join('')}</tr>${['First redouble', 'Last take', 'First pass'].map((w, i) => { const L = [...table[o.n][i]].map(Number); return row(w, L.reduce((a, x) => a + x, 0), L); }).join('')}${row(`${who || 'You'} now`, N, P.map((p) => Math.max(0, o.board[p])), 'now')}</table>
      ${o.note ? `<div class="small" data-note>${t(o.note)}</div>` : ''}<div class="muted small">${who ? `${who}'s` : 'Your'} checkers in all, and on each point. The layout matters too, not only the number.</div></details>`;
  }
  return { table, of, html, home, note };
})();
// ---- end of shared/taco.js
// ------------------------------------------------------------- BG Play review: the game's positions, one at a time
// Items (from BG Play): {id, who: 'me'|'bot' (on roll), board (its view), dice | null, cube {value, owner 0|1|2},
// game (this page's S.game, from the side on roll), played: {after, name, by} | {action, by}, answer?: {action, by},
// cost (your decision's cost in the game as Progress or the game counted it: rolled out where it was, or null), err (your
// error of 0.020 or more), blunder (0.080 or more), label, base (the label without the cost), costTxt and tier (blunder /
// error / small: the cost's colour), ro? and cubeRo? (S4 build 2: the rollout the cost was counted from, rvRoBlock)}.
const RV = { items: (RVX && RVX.items) || [], idx: 0, mode: 'all', view: 'move', follow: true, cache: new Map(), kro: new Map(), timer: 0, started: false,
  canExplain: !!(RVX && RVX.explain), bot: (RVX && RVX.botName) || 'Open Sage', qx: (RVX && RVX.qx) || null };
if (RV.qx && RV.qx.view === 'cube') RV.view = 'cube';          // (a job about the cube before the roll)
if (RVX && RVX.testRO) { RO_PRESETS.standard.n = RVX.testRO; RO_PRESETS.standard.cubeN = 4 * RVX.testRO; }   // tests: short rollouts
// Three ways through the game (the user's choice, 2026-11-26): all moves, your errors (0.020 or more), your blunders only
// (0.080 or more).
const rvList = () => (RV.mode === 'errors' ? RV.items.filter((x) => x.err) : RV.mode === 'blunders' ? RV.items.filter((x) => x.blunder) : RV.items);
// Labels for the side on roll (1) and the other side (2): You and Open Sage.
const rvWho = (s) => { const it = S.rvItem; if (!it) return s === 1 ? 'You' : 'Opponent'; return (s === 1) === (it.who === 'me') ? 'You' : RV.bot; };
// (31 December 2026) A link tapped here goes to BG Play's own page, where Claude opens a tile's links (app.js rvLink): in this frame it did nothing.
document.addEventListener('click', (ev) => {
  const a = RVX && RVX.link && ev.target && ev.target.closest ? ev.target.closest('a[href]') : null; if (!a || !/^https:\/\//i.test(a.getAttribute('href'))) return;
  ev.preventDefault(); RVX.link(a.href, a.textContent);
}, true);
function rvBoot() {
  const X = RVX || {}, errs = RV.items.filter((x) => x.err);
  RV.mode = X.mode === 'all' || !errs.length ? 'all' : X.mode === 'blunders' && errs.some((x) => x.blunder) ? 'blunders' : 'errors';
  if (X.at && RV.items.some((x) => x.id === X.at) && !rvList().some((x) => x.id === X.at)) RV.mode = 'all';       // (the inbox: a decision that was no error)
  if (X.at && X.open) { RV.want = { id: X.at, how: X.open, sel: X.sel || null }; if (X.sel && X.sel.view === 'cube') RV.view = 'cube'; }
  if (rvIb()) { rvMarks(); RVX.ib.page = { at: rvAt, go: rvGoTo, push: rvPush, look: rvLook, close: rvClose, back: rvBack, sleep: rvSleep, wake: rvWake }; }
  const list = rvList(), i = X.at ? list.findIndex((x) => x.id === X.at) : 0;
  RV.idx = Math.max(0, i);
  rvShow(rvList()[RV.idx]);
}
// The item's position on the board, in BG Play's colours and the way the game was played: each side keeps its colour,
// you at the bottom and Open Sage at the top whoever is on roll (the analyzer works from the side on roll, so rvFlip()
// turns its board over for Open Sage's turns). A roll has two views: the move ('move') and the cube decision before the
// roll ('cube'), switched by swiping the list sideways or by the two tabs; each position opens on the move.
function rvShow(it) {
  if (!it) return;
  const cv = !!it.dice && RV.view === 'cube';
  S.board = it.board.slice(); S.dice = it.dice && !cv ? it.dice.slice() : null; S.decision = S.dice ? 'checker' : 'cube';
  S.cube = { ...it.cube }; S.game = { ...it.game };
  const o = (RVX && RVX.opts) || {}, sw = !!o.swapColour;
  S.colorSwap = it.who === 'me' ? sw : !sw; S.mirror = !!o.mirror;
  if (o.palette && o.palette.light && o.palette.dark) S.palette = canonPalette(String(o.palette.light), String(o.palette.dark));   // a host with other checker colours (the opening tiles: white and black)
  applyLook();
  RV.lad = null; S.rvItem = it; S.rvPlayed = !cv && it.played && it.played.after ? it.played.after.slice() : null; RV.follow = true;
}
function rvFlip() { return !!(S.rvItem && S.rvItem.who === 'bot'); }
const rvKey = (it) => it.id + (it.dice && RV.view === 'cube' ? ':cube' : '');
const rvCubeView = () => !!(S.rvItem && S.rvItem.dice && RV.view === 'cube');
function rvView(v) {
  const it = S.rvItem; if (!it || !it.dice || v === RV.view) return;
  try { localStorage.setItem('bgplay-rv-swipe', '1'); } catch (e) {}
  rvStash(); RV.view = v; rvPreview();
}
function rvTabs() {
  const d = S.rvItem.dice, cv = rvCubeView();
  return `<span class="seg rvtabs"><button class="${cv ? '' : 'on'}" onclick="rvView('move')">To play ${d[0]}-${d[1]}</button><button class="${cv ? 'on' : ''}" onclick="rvView('cube')">Cube before the roll</button></span>`;
}
function rvLoad() {
  const it = rvList()[RV.idx]; if (!it) { render(); return; }
  rvShow(it);
  const c = RV.cache.get(rvKey(it));
  if (c) {
    gen++; S.mode = 'results'; S.explain = null; S.pos = c.pos; S.res = c.res; S.sel = 0; pickPreview(); render();
    // (hand-off chat 4) a checker play left before the background pass ended gets it again, so Explain's rows are the same
    bgOn(c.res);
    rvWanted(it); return;
  }
  analyze(); rvWanted(it);
}
// A finished analysis is kept, so going back to a position shows it at once.
function rvStash() { const it = S.rvItem, r = S.res; if (it && r && r.done && !r.waiting && (!r.rollout || r.rollout.done || r.rollout.away) && S.pos) { if (r.rollout && r.rollout.away && !r.rollout.done) { r.rollout = r.rollout.had || null; RV.rollSeen = null; } RV.cache.set(rvKey(it), { pos: S.pos, res: r }); } }
function rvGo(d) {
  const n = rvList().length; if (!n) return;
  const i = Math.max(0, Math.min(n - 1, RV.idx + d)); if (i === RV.idx) return;
  rvStash(); RV.idx = i; RV.view = 'move'; rvPreview();
}
// Shows the position at once and analyses it after a short pause, so a run of taps skips the positions passed.
function rvPreview() {
  const it = rvList()[RV.idx]; if (!it) { render(); return; }
  gen++; S.explain = null; clearTimeout(RV.timer); rvShow(it);
  if (RV.cache.has(rvKey(it)) || !RV.started) { if (RV.started) rvLoad(); else render(); return; }
  S.mode = 'results'; S.preview = null;
  S.pos = { board: S.board.slice(), dice: S.dice ? S.dice.slice() : null, cube: { ...S.cube }, game: { ...S.game }, g: gameG() };
  S.res = { kind: S.dice ? 'checker' : 'cube', depth: 0, t: [], plays: [], levels: {}, rollout: null, waiting: true };
  render();
  RV.timer = setTimeout(rvLoad, 260);
}
function rvMode(m) {
  if (m === RV.mode) return;
  const cur = S.rvItem; rvStash(); RV.mode = m; RV.view = 'move';
  const list = rvList(); let i = cur ? list.findIndex((x) => x.id === cur.id) : -1;
  if (i < 0 && cur) { const at = RV.items.indexOf(cur); i = list.findIndex((x) => RV.items.indexOf(x) >= at); if (i < 0) i = list.length - 1; }
  RV.idx = Math.max(0, i); rvPreview();
}
function rvReload() { gen++; S.explain = null; if (S.rvItem) RV.cache.delete(rvKey(S.rvItem)); if (engineState === 'ready') rvLoad(); }
function rvClose() { clearTimeout(RV.timer); try { if (S.explain && S.explain.abort) S.explain.abort(); } catch (e) {} try { if (pool) pool.terminate(); } catch (e) {} if (RVX && RVX.close) RVX.close(); }
function rvSync() { if (!S.rvPlayed || !S.res || S.res.kind !== 'checker') return; const i = ranked().findIndex((p) => sameB(p.b, S.rvPlayed)); if (i >= 0) S.sel = i; }
function rvForce(cands) { if (!S.rvPlayed || !S.res || !S.res.plays) return; const p = S.res.plays.find((x) => sameB(x.b, S.rvPlayed)); if (p && !cands.includes(p)) cands.push(p); }
const rvTag = (p) => (S.rvPlayed && p.b && sameB(p.b, S.rvPlayed) ? `<span class="mdl played">${S.rvItem && S.rvItem.who === 'me' ? 'you' : 'played'}</span>` : '');
function rvBar() {
  const list = rvList(), it = list[RV.idx], nE = RV.items.filter((x) => x.err).length, nB = RV.items.filter((x) => x.blunder).length, nA = RV.items.length;
  const seg = (m, text, n, title) => `<button class="${RV.mode === m ? 'on' : ''}" ${n ? '' : 'disabled'} onclick="rvMode('${m}')" title="${title}">${text}</button>`;
  const n = list.length ? RV.idx + 1 : 0, ib = rvIb() ? rvIbBtn() : '';
  if (RVX && RVX.pfp && RVX.open && nA === 1) return `<div class="rvbarbox"><div class="rvbar rvalone"><button onclick="rvClose()" style="min-height:32px" title="Back to the game">‹ Back to the game</button><span style="flex:1"></span>${ib}</div></div>
    <div class="rvlabel">${esc(it.base)} · <span class="rvcost ${it.tier || 'small'}">${esc(it.costTxt)}</span>${rvMk(it.id) ? ' ' + rvMk(it.id) : ''}</div>`;
  return `<div class="rvbarbox"><div class="rvbar${ib ? ' hasib' : ''}"><button class="icon rvx" onclick="rvClose()" title="Back to the game" aria-label="Back to the game">✕</button>${ib}
    <div class="seg">${seg('all', 'All moves', nA, `${nA} positions`)}${seg('errors', `Errors ${nE}`, nE, 'Your errors: 0.020 or more')}${seg('blunders', `Blunders ${nB}`, nB, 'Your blunders: 0.080 or more')}</div>
    <button class="icon rvprev" ${RV.idx > 0 ? '' : 'disabled'} onclick="rvGo(-1)" aria-label="Previous position">‹</button>${RVX && RVX.list ? `<button class="rvpos" onclick="rvPlOpen()" ${list.length ? '' : 'disabled'} title="The list of these positions" aria-label="Position ${n} of ${list.length}: open the list">${n} / ${list.length}</button>` : `<span class="rvpos">${n} / ${list.length}</span>`}<button class="icon" ${RV.idx < list.length - 1 ? '' : 'disabled'} onclick="rvGo(1)" aria-label="Next position">›</button></div></div>
    <div class="rvlabel">${!it ? 'No positions to review.' : it.base == null ? esc(it.label) : esc(it.base) + (it.costTxt ? (it.costTxt === '(forced)' ? ' (forced)' : ` · <span class="rvcost ${it.tier || 'small'}">${esc(it.costTxt)}</span>`) : '')}${it && rvMk(it.id) ? ' ' + rvMk(it.id) : ''}</div>`;
}
// ------------------------------------------------------------- the inbox (BG Play, 24 December 2026)
// The positions of the mode in hand as a list ("3 / 12" opens it): the label, the cost in its colour and, where BG Play gives
// them (RVX.ib, the tile alone), the mark of its explanation: High or Medium (kept), queued, writing, failed. A tap goes there.
const rvIb = () => (RVX && RVX.ib && !RV.qx ? RVX.ib : null);
const RV_MK = { high: 'High', medium: 'Medium', queued: 'queued', writing: 'writing', failed: 'failed' };
function rvMarks() { let m = {}; try { m = JSON.parse(JSON.stringify(rvIb().marks() || {})); } catch (e) { m = {}; } RV.marks = m; }
function rvMk(id) { const t = RV.marks && RV.marks[id]; return RV_MK[t] ? `<span class="rvmk ${t}">${RV_MK[t]}</span>` : ''; }
function rvIbBtn() { let c = null; try { c = RVX.ib.count(); } catch (e) { c = null; } return c && c.any ? `<button class="rvib" onclick="RVX.ib.open()" title="The Mediums and Highs you asked for">Explanations${c.n ? ` <span class="n">${+c.n}</span>` : ''}</button>` : ''; }
function rvPlHtml() {
  const list = rvList(), name = { all: 'All moves', errors: 'Errors', blunders: 'Blunders' }[RV.mode];
  return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><h3 style="margin:0">${name}: ${list.length} position${list.length === 1 ? '' : 's'}</h3><button onclick="closeOv()">Done</button></div>
    <div class="rvrows" id="rvPl">${list.map((it, i) => `<button class="rvrow${i === RV.idx ? ' on' : ''}" data-i="${i}" onclick="rvPlGo(${i})"${i === RV.idx ? ' aria-current="true"' : ''}><span class="t">${esc(it.base == null ? it.label : it.base)}${it.costTxt === '(forced)' ? ' (forced)' : ''}</span>${it.costTxt && it.costTxt !== '(forced)' ? `<span class="rvcost ${it.tier || 'small'}">${esc(it.costTxt)}</span>` : ''}${rvMk(it.id)}</button>`).join('')}</div>`;
}
function rvPlOpen() {
  $('menu').innerHTML = rvPlHtml(); $('ovMenu').classList.add('open');
  const on = document.querySelector('#rvPl .rvrow.on'); if (on) on.scrollIntoView({ block: 'center' });
}
function rvPlGo(i) { closeOv(); if (i !== RV.idx) rvGo(i - RV.idx); }
// (25 December 2026, the user's screenshot) A cube decision's results have no list that gives way, so on a phone held upright
// with a short page (Chrome with its address bar) they ran past the bottom and Explain and Roll out were cut. The board gives
// up what they lack, down to its size beside an explanation; what is still missing scrolls (.rvtight).
function rvFit() {
  const w = $('boardWrap'), s = $('side'); if (!w || !s) return;
  rvTacoPut(s); rvRollsLinePut(s);
  w.style.height = ''; s.classList.remove('rvtight');
  if (S.mode !== 'results' || S.explain) return;
  rvOneScroll(s);
  let over = s.scrollHeight - s.clientHeight; if (over <= 0) return;
  if (matchMedia('(orientation: portrait)').matches) {
    const h = w.offsetHeight, least = Math.min(innerWidth * 0.58 + 48, innerHeight * 0.39);
    if (h > least) { w.style.height = `${Math.max(least, h - over)}px`; over = s.scrollHeight - s.clientHeight; }
  }
  if (over > 0) s.classList.add('rvtight');
}
// (27 December 2026, the user's screenshot) A play with a rollout box: the box took its share of a short phone page and the list of
// plays, which gives way to everything, was left with no height: neither seen nor reached. The two are one scroll now, with the
// list's heading between them, always in view (it stands at the foot until the list is reached; a tap goes there). A row tapped
// writes the panel anew: the scroll stays where it was for as long as the results are the same.
function rvOneScroll(s) {
  const a = s.querySelector(':scope > .rvro'), b = s.querySelector(':scope > .list'), r = S.res; if (!a || !b || !r) return;
  const w = document.createElement('div'), h = document.createElement('button'); w.className = 'rvscr'; h.className = 'rvhead';
  h.textContent = r.plays && r.plays.some((p) => p.ro) ? 'This page\'s rollout ▾' : '4-ply analysis ▾';
  h.onclick = () => { w.scrollTop = b.offsetTop - h.offsetHeight; };
  a.before(w); w.append(a, h, b);
  if (RV.sy && RV.sy.r === r) w.scrollTop = RV.sy.y;
  w.onscroll = () => { if (w.isConnected) RV.sy = { r, y: w.scrollTop }; };          // (the panel written anew: the old box, gone, says 0)
}
// ------------------------------------------------------------- the TACO ladder; Play from here and Add (28 December 2026)
// A cube decision whose board fits (TACO.of: the test looks at that board alone, whatever game it came from): one folding line under
// the cube's result, and above an explanation's text. For your answer to a redouble it is read for the other side's checkers.
// Drawn by the page alone. Folded each time a decision or its explanation opens (RV.lad: the one
// that was opened, kept while the panel is drawn again).
function rvTacoPut(s) {
  if (RV.qx || S.mode !== 'results' || !S.pos || !S.res || S.res.kind !== 'cube' || s.querySelector('.taco')) return;
  const at = S.explain ? $('xtext') : s.querySelector('.cubebox'), n = at ? TACO.of(S.pos.board, S.pos.cube, S.pos.game.type === 'money') : -1; if (n < 0) return;
  const L = RV.lad, open = !!(L && L.pos === S.pos && L.x === S.explain), w = rvWho(1), who = w === 'You' ? '' : w;
  at.insertAdjacentHTML(S.explain ? 'beforebegin' : 'afterend', TACO.html({ n, board: S.pos.board, who, open, on: 'rvLad(this.open)', note: TACO.note(S.pos.board, who) }));
}
function rvLad(open) { const L = RV.lad; if (open === !!(L && L.pos === S.pos && L.x === S.explain)) return; RV.lad = open ? { pos: S.pos, x: S.explain } : null; rvFit(); }
// Under a decision's results: a round from it (RVX.play: BG Play's own review pages), with its board, cube, roll and game, you on the
// side you had; and for a decision of the round on the board, Add to the Blunder Quiz or Keep for the tile (RVX.add)
function rvPlayRow() {
  const it = S.rvItem; if (!it || RV.qx || !RVX || !RVX.play) return ''; const a = RVX.add ? RVX.add.st(it.id) : '';
  return `<div class="rvplay"><button id="rvPlay" onclick="rvPlay()" title="Play Open Sage from this position">Play from here</button>${a && !rvCubeView() ? `<button id="rvAdd" ${a === 'in' || RV.adding ? 'disabled' : ''} onclick="rvAdd()">${esc(RVX.add.word(it.id))}</button>` : ''}</div>`;
}
function rvPlay() {
  const it = S.rvItem; if (!it) return; let why = '';
  try { why = String(RVX.play({ board: it.board, cube: it.cube, dice: it.dice && !rvCubeView() ? it.dice : null, game: it.game, flip: it.who === 'bot', src: { k: 'game', line: it.base == null ? it.label : it.base } }) || ''); } catch (e) { why = String((e && e.message) || e); }
  if (why) return toast(why, 3500); rvClose();
}
async function rvAdd() {
  const it = S.rvItem; if (!it || RV.adding) return; RV.adding = true; render();
  try { await RVX.add.go(it.id, (t, ms) => toast(t, ms)); } finally { RV.adding = false; render(); }
}
// a mark or the number changed: only what shows them is written again
function rvPush() {
  rvMarks();
  const box = document.querySelector('#side > .rvbarbox'), lab = document.querySelector('#side > .rvlabel');
  if (box && lab) {
    const t = document.createElement('template'); t.innerHTML = rvBar();
    const a = t.content.querySelector('.rvbarbox'), b = t.content.querySelector('.rvlabel');
    if (a.outerHTML !== box.outerHTML) box.replaceWith(a);
    if (b.outerHTML !== lab.outerHTML) lab.replaceWith(b);
    rvFit();
  }
  if ($('rvPl') && $('ovMenu').classList.contains('open')) {
    const sh = $('menu'), y = sh.scrollTop, t = document.createElement('template'); t.innerHTML = rvPlHtml();
    if ($('rvPl').innerHTML !== t.content.querySelector('#rvPl').innerHTML) { $('rvPl').innerHTML = t.content.querySelector('#rvPl').innerHTML; sh.scrollTop = y; }
  }
}
// What is on screen, for BG Play: the item, whether its explanation shows (kept: the time of the analysis shown; fail: a job that
// failed shows its reason), and whether this page is writing one that leaving would lose
// the decision on screen, for BG Play to work ahead on (RVX.ib.page.look): what rvWhat would say of the game's own decision; null: not one
function rvLook() {
  const it = S.rvItem; if (!it || rvCubeView()) return null;
  const M = !!it.dice, ro = S.res && S.res.done ? rvRoJob() : null; if (M && !(it.played && it.played.after)) return null;
  return M ? { item: it.id, kind: 'checker', playedB: it.played.after, ro } : { item: it.id, kind: 'cube', ro };
}
function rvAt() {
  const it = S.rvItem, x = S.explain, k = x ? rvShown(x) : null;
  const w = S.res && S.res.done && !S.res.error ? rvWhat() : null;          // (view, cmp: the cube before the roll, another play selected; ans, bad: the jobs whose answers, or failures, show)
  return { id: it ? it.id : '', view: rvCubeView() ? 'cube' : '', cmp: (w && w.cmp) || '', ans: x ? x.deep.filter((d) => d.q && d.h1id).map((d) => d.h1id) : [], bad: x ? x.deep.filter((d) => d.h1 && d.h1.ph === 'fail').map((d) => d.h1.rq || '') : [],
    mode: RV.mode, explain: !!x, kept: k ? String((k.kept ? k.kept.at : k.at) || '') : '', fail: !!(x && x.deep.some((d) => d.h1 && !d.q && d.h1.ph === 'fail')),
    run: !!(x && (x.h1Asking || x.deep.some((d) => d.state === 'run' && !d.h1) || (x.state === 'run' && x.prompt))), ro: !!(S.res && S.res.rollout && !S.res.rollout.done && !S.res.rollout.away) };
}
// A decision of this game opened from BG Play's list: gone to, its explanation showing. false: this review does not have it.
// keep: what is on screen now is what rvBack gives back (25 December 2026).
// sel (29 December 2026): { cmp, cmpB, view, ask }: another play of its list, the cube before the roll, a question's answer
function rvGoTo(id, how, keep, sel) {
  if (!RV.items.some((x) => x.id === id)) return false;
  if (keep) RV.was = { S: { ...S }, idx: RV.idx, mode: RV.mode, view: RV.view, follow: RV.follow, y: rvScrolls() };
  closeOv(); const cur = S.rvItem; RV.want = { id, how: String(how || 'kept'), sel: sel ? JSON.parse(JSON.stringify(sel)) : null }; const view = sel && sel.view === 'cube' ? 'cube' : 'move';
  if (cur && cur.id === id && RV.view === view) { if (S.explain && !rvSelOn(RV.want.sel)) S.explain = null; rvWanted(cur); return true; }
  rvStash(); if (!rvList().some((x) => x.id === id)) RV.mode = 'all';
  RV.view = view; RV.idx = rvList().findIndex((x) => x.id === id); rvPreview();
  return true;
}
// ---- (25 December 2026) Return: the decision this page was at before rvGoTo, with its explanation, the row selected and the
// scrolling as they were; and the whole page asleep while another one stands over it (app.js reviewAside): its engine is stopped
// and what the engine had in hand goes on when it wakes. A Medium or High being written never gets here (rvAt's run).
const RV_SCR = ['#side', '#xtext', '#side .list', '#posList', '#side .rvscr'];
function rvScrolls() { return RV_SCR.map((q) => { const e = document.querySelector(q); return e ? e.scrollTop : 0; }); }
function rvScrolled(y) { RV_SCR.forEach((q, i) => { const e = document.querySelector(q); if (e) e.scrollTop = y[i]; }); }
function rvBack() {
  const w = RV.was; if (!w) return; RV.was = null; rvStash();
  closeOv(); clearTimeout(RV.timer); RV.want = null; RV.wanting = null; gen++;
  for (const k of Object.keys(S)) if (!(k in w.S)) delete S[k];
  Object.assign(S, w.S, { workers: S.workers, workersSet: S.workersSet, roPreset: S.roPreset }); Object.assign(RV, { idx: w.idx, mode: w.mode, view: w.view, follow: w.follow, xid: '' });
  applyLook(); render(); rvScrolled(w.y); if (engineState === 'ready') rvOn(); if (RVX.ib) RVX.ib.look();
}
function rvSleep() { const x = S.explain; RV.y = rvScrolls(); RV.facts = !!(x && x.state === 'run' && !x.early); clearTimeout(RV.timer); gen++; if (pool) try { pool.terminate(); } catch (e) { /* gone */ } pool = null; engineState = 'loading'; engineErr = 'Starting the engine…'; }
function rvWake() { const y = RV.y; startPool().then((ok) => { if (ok !== false) rvOn(); }); if (y) rvScrolled(y); }
// what the engine had not finished: the ranking anew (an explanation read meanwhile stays open), or the background pass's rest
function rvOn() {
  const r = S.res, x = S.explain, facts = RV.facts; RV.facts = false; if (S.mode !== 'results' || !r || r.error || r.frozen) return;
  if (r.waiting || !r.done || (x && x.early)) {
    if (POS) { POS.hold = x || null; analyze(); (async () => { while (S.res === r && engineState === 'ready') await bgSleep(10); POS.hold = null; })(); return; }
    if (x) RV.want = { id: S.rvItem.id, how: 'kept' }; S.explain = null; return rvLoad();
  }
  if (x && facts) { S.explain = null; if (x.asked) RV.asked = true; openExplain(); return; }      // (its facts were being gathered)
  bgOn(r);
}
// The explanation asked for with the position (RV.want): the kept analysis shows at once, while the engine is still at work on
// the position; then Explain opens as by its button, with nothing asked of Claude (rvOpened), the text where it was being read.
const rvOpened = (x) => !!(x && x.asked);
// the row of the play asked for (the game's when none is), and whether it is the one explained now
const rvSelRow = (sel) => { const b = sel && Array.isArray(sel.cmpB) ? sel.cmpB : sel && sel.cmp ? null : S.rvPlayed, L = ranked(); const i = b ? L.findIndex((p) => sameB(p.b, b)) : -1; return i >= 0 || !sel || !sel.cmp ? i : L.findIndex((p) => p.name === sel.cmp); };
const rvSelOn = (sel) => { try { return S.res.kind !== 'checker' || !S.explain.t || !S.explain.t.sel || rvSelRow(sel) === ranked().findIndex((p) => p.name === S.explain.t.sel.name); } catch (e) { return true; } };
async function rvWanted(it) {
  const w = RV.want; if (!w || w.id !== it.id) return; RV.want = null;
  const my = {}; RV.wanting = my; const sel = w.sel || null, live = () => RV.wanting === my && S.rvItem === it && RV.view === (sel && sel.view === 'cube' ? 'cube' : 'move'), wait = () => new Promise((r) => setTimeout(r, 60));
  const ask = { item: it.id, kind: it.dice && !(sel && sel.view) ? 'checker' : 'cube', ...(it.played && it.played.after ? { playedB: it.played.after.slice() } : {}), ...(sel ? { cmp: sel.cmp || '', cmpB: sel.cmpB || null, view: sel.view || '' } : {}) };
  let k = null; try { k = JSON.parse(JSON.stringify(await RVX.kept(ask) || null)); } catch (e) { k = null; }
  if (k && k.md) k.rank = k.kind === 'review' ? 2 : RV_RANK[k.level] || 2; else k = null;
  const settled = () => S.res && !S.res.waiting && (S.res.error || S.res.done);
  const t0 = Date.now(); while (live() && !(S.res && !S.res.waiting && (S.res.done || S.res.run === gen)) && Date.now() - t0 < 60000) await wait();
  if (!live()) return;
  if (S.explain && S.res.done) {                                   // Explain is open on it already: the newest analysis in it
    if (k) { S.explain.deep.splice(0, S.explain.deep.length, ...S.explain.deep.filter((d) => !rvIsKept(d))); rvKeptShow(S.explain, k); }
    await rvH1Open(S.explain); rvAnsTo(sel);
    return;
  }
  const early = { early: true, asked: true, t: { key: '', cost: 0, title: k && k.kind === 'review' ? 'Full game review' : k ? XLEVELS[k.level === 'medium' ? 'medium' : 'high'].name : 'Explanation' }, text: '', deep: k ? [rvKeptEntry(k)] : [], check: null, prompt: '', state: 'run', step: 'The engine is working on the position…', err: '' };
  S.explain = early; render(); if (RVX.ib) RVX.ib.look();
  while (live() && !settled()) { if (S.explain !== early) return; await wait(); }
  if (live() && !S.res.error && bgLive()) await bgWait();           // (as Explain itself waits, at most BG_CAP)
  if (!live() || S.explain !== early || S.res.error) return;
  if (S.res.kind === 'checker' ? ranked().length < 2 : S.pos.cube.owner === 2) { S.explain = null; render(); return; }
  { const i = S.res.kind === 'checker' && sel && sel.cmp ? rvSelRow(sel) : -1; if (i >= 0) { RV.follow = false; S.sel = i; } else RV.follow = true; } pickPreview();
  const hit = xcache[explainTarget().key], top = $('xtext') ? $('xtext').scrollTop : 0;
  if (hit && k) { hit.deep.splice(0, hit.deep.length, ...hit.deep.filter((d) => !rvIsKept(d)), rvKeptEntry(k)); }
  RV.asked = true; RV.xtop = { id: it.id, y: top }; const o = openExplain();
  if (sel && sel.ask) { const x = S.explain; if (hit) rvH1Open(x); Promise.resolve(o).then(() => { if (S.explain === x) rvAnsTo(sel); }); }
}
// a question's answer opened from the list: its text at the top of the panel
const rvAnsTo = (sel) => { if (sel && sel.ask) setTimeout(() => { const e = $(`rvA-${sel.ask}`); if (e) e.scrollIntoView({ block: 'start' }); }, 80); };
// The text keeps its place while the page under it is drawn again (a kept analysis is read from the first moment on); while
// the engine is at work (early) the panel is not drawn again at all.
function rvSide() {
  const x = S.explain, el = $('xtext'); rvRoSee(x); RV.askAt = '';
  if (x.early) { if (el && RV.drawn === x) return; RV.drawn = x; return sideExplain(); }
  if (RV.asked && !x.early) { x.asked = true; RV.asked = false; }
  const id = S.rvItem ? S.rvItem.id : '', y = el && RV.xid === id && rvShown(x) ? Math.max(el.scrollTop, RV.xtop && RV.xtop.id === id && !RV.xtop.used ? RV.xtop.y : 0) : 0;
  const put = RV.xid === id ? rvHold() : null; sideExplain(); RV.xid = id;
  if (y && $('xtext')) { $('xtext').scrollTop = y; if (RV.xtop && $('xtext').scrollTop) RV.xtop.used = true; }
  if (put) put();
}
function rvWait() {
  const it = rvList()[RV.idx];
  $('side').innerHTML = `${rvBar()}<div class="bar-top"><div class="title">${it ? (it.dice ? `To play ${it.dice[0]}-${it.dice[1]}` : 'Cube decision') : 'Review'}<div class="status"><span class="run">${esc(engineState === 'error' ? engineErr : engineErr || 'Starting the engine…')}</span></div></div></div>${it && it === S.rvItem ? rvRoBlock() : ''}${engineState === 'error' && weightsBuf ? '<div class="row"><button class="primary" onclick="restartPool()">Retry</button></div>' : ''}`;
}
// What was played in the game at a cube decision, and what it cost, from this analysis.
function rvCubePlayed(L) {
  const it = S.rvItem, cv = rvCubeView(); if (!it || !L || (!cv && (it.dice || !it.played))) return '';
  const g = S.pos.game, nd = L.equity_nd, dp = L.equity_dp, take = L.is_beaver ? L.equity_dt / 2 : L.equity_dt;
  const ans = { Take: take, Pass: dp }; if (g.type === 'money' && g.beaver) ans.Beaver = 2 * take;
  const doubled = Math.min(...Object.values(ans)), best = Math.max(nd, doubled), owned = S.pos.cube.owner === 1;
  const fmt0 = (c) => (c < 0.0005 ? '<span class="ecost best">right</span>' : `<span class="ecost ${errBand(c)}">−${c.toFixed(3)}</span>`), who = (side) => (side === 'me' ? 'You' : RV.bot), out = [];
  const ro = rvRo(), fmt = (c, by) => fmt0(ro && by === 'me' ? ro.c : c);     // (S4 build 2, K12) your decision rolled out: its stored cost
  const p = cv ? { action: 'No double', by: it.who } : it.played;   // before a roll: the side rolled without doubling
  if (S.pos.cube.owner === 2 || (cv && g.type === 'match' && g.crawford)) return cv ? `<div class="verdict2 rvplayed">In the game: ${who(it.who)} rolled ${it.dice[0]}-${it.dice[1]} (no cube access)</div>` : '';
  out.push(p.action === 'Double' ? `${who(p.by)} ${owned ? 'redoubled' : 'doubled'} (${fmt(best - doubled, p.by)})` : `${who(p.by)} didn't ${owned ? 'redouble' : 'double'} (${fmt(best - nd, p.by)})`);
  if (!cv && it.answer && ans[it.answer.action] != null) out.push(`${who(it.answer.by)} ${{ Take: 'took', Pass: 'passed', Beaver: 'beavered' }[it.answer.action]} (${fmt(ans[it.answer.action] - doubled, it.answer.by)})`);
  return `<div class="verdict2 rvplayed">In the game: ${out.join('; ')}${cv ? `, then rolled ${it.dice[0]}-${it.dice[1]}` : ''}</div>`;
}
// (S4 build 2, B2 with K12) A decision of yours that Progress rolled out when it tracked the game carries what its record
// keeps (it.ro; a roll's no-double before it, it.cubeRo; BG Play's reviewItems): {src: 'ro' (rolled out by the tile) or
// 'rv' (a full review's cost), k, c (the stored cost), b (the best play or action), p (yours), top? (an error's top 5
// rolled-out plays [{m, c}], best first), eq? (an error's cube equities {nd, dt, dp, bv}, the doubler's), games?, cube? (the
// games of the record's rollout)}. (29 December 2026) Where every result was kept with the game, it stands in this page's own list, the
// one table, and nothing here applies (S.res.kro: rvRollsPut). For a game tracked before that: it is shown above this page's own 4-ply
// list; every mark of your decision takes its cost (the label, the arrows and rings, the cube line), and your play's row in the 4-ply
// list keeps its 4-ply figure without a colour. Explain is written from this page's own analysis.
const rvRo0 = () => { const it = S.rvItem; return !it ? null : rvCubeView() ? it.cubeRo || null : it.ro || null; };
const rvRo = () => (S.res && S.res.kro ? null : rvRo0());
const rvBand = (c) => (c < 0.0005 ? 'best' : errBand(c));
const rvMine = (p) => !!(p && p.b && S.rvPlayed && rvRo() && sameB(p.b, S.rvPlayed));
function rvRoBlock() {
  const r = rvRo(), it = S.rvItem; if (!r || !it || rvRollsHave()) return '';
  const ct = (c) => `<span class="ecost ${rvBand(c)}">${c < 0.0005 ? 'best' : '−' + c.toFixed(3)}</span>`, you = ' <span class="mdl played">you</span>';
  const move = r.k === 'M', below = move ? '' : 'Below: this page\'s own 4-ply analysis.';      // (a play: the list's own heading says it, rvOneScroll)
  const n = move ? r.games : r.cube, head = `Rollout when tracked${n ? ` (${n} games${move ? ' a play' : ''}, about XG Roller++)` : ''}`;
  let body = '';
  if (move && r.top) {
    const rows = r.top.map((t) => `<tr><td>${esc(t.m)}${t.m === r.p ? you : ''}</td><td class="r">${ct(t.c)}</td></tr>`);
    if (!r.top.some((t) => t.m === r.p)) rows.push(`<tr><td>${esc(r.p)}${you}</td><td class="r">${ct(r.c)}</td></tr>`);
    body = `<table>${rows.join('')}</table>`;
  } else if (!move && r.eq) {
    const e = r.eq, owned = !!(it.cube && it.cube.owner === 1), D = owned ? 'Redouble' : 'Double';
    let rows;
    if (!'TPB'.includes(r.k)) rows = [[owned ? 'No redouble' : 'No double', e.nd], [`${D}/take`, e.dt], [`${D}/pass`, e.dp]];
    else { const dt = e.bv ? e.dt / 2 : e.dt; rows = [['Take', -dt], ['Pass', -e.dp]]; if (it.game && it.game.type === 'money' && it.game.beaver) rows.push(['Beaver', -2 * dt]); }
    body = `<table>${rows.map(([l, v]) => `<tr><td>${esc(l)}</td><td class="r">${eqs(v)}</td></tr>`).join('')}</table><div class="muted">Your equity, per cube before the double.</div>`;
  }
  // (K26, hand-off chat 3) a cost from Claude's full review shows the record's list too (its top plays or the cube's
  // equities): your play's row there takes the review's cost; the other figures are this device's rollout, and it says so
  if (r.src === 'rv') return `<div class="rvro"><div class="rvroh">From your full review (rolled out)</div><div>Your ${move ? 'play' : 'decision'}: ${ct(r.c)}${r.c < 0.0005 ? '' : `. Best: <b>${esc(r.b)}</b>`}</div>${body ? `${body}<div class="muted">${move ? 'The other rows' : 'These equities'}: this device's rollout when the game was tracked.</div>` : ''}${below ? `<div class="muted">${below}</div>` : ''}</div>`;
  // (K27, hand-off chat 3) with the rolled-out list shown, your row is marked there: no "Yours:" line under it
  return `<div class="rvro"><div class="rvroh">${head}</div>${body}${move && r.top ? '' : `<div>Best: <b>${esc(r.b)}</b>. Yours: ${esc(r.p)} ${ct(r.c)}.</div>`}<div class="muted">Your error was counted from this rollout. ${below}</div></div>`;
}
// For Explain and Go deeper: who Blue and White are, and what was played (Blue/White words; the prompt renames them).
function rvContext() {
  const it = S.rvItem; if (!it) return '';
  if (RV.qx && RV.qx.context) return ' ' + String(RV.qx.context);     // the opening tiles: a drill, not a game played against Open Sage
  const eng = /^open ?sage/i.test(RV.bot) ? `${RV.bot}, the engine the user played` : `${RV.bot}, the user's opponent`, blue = it.who === 'me' ? 'the user' : eng, white = it.who === 'me' ? eng : 'the user';
  let did = '';
  if (rvCubeView()) did = ` This is the cube decision before Blue's roll; in the game Blue ${S.pos && S.pos.cube.owner === 2 ? 'had no access to the cube and' : 'did not double, then'} rolled ${it.dice[0]}-${it.dice[1]} and played ${it.played.name}.`;
  else if (it.dice && it.played) did = ` In the game Blue played ${it.played.name}.`;
  else if (it.played) {
    did = ` In the game Blue ${it.played.action === 'Double' ? 'doubled' : 'did not double'}`;
    if (it.answer) did += ` and White ${{ Take: 'took', Pass: 'passed', Beaver: 'beavered' }[it.answer.action]}`;
    did += '.';
  }
  const names = it.who === 'me' ? `"Blue (you)" and "White (${RV.bot})"` : `"Blue (${RV.bot})" and "White (you)"`;
  return ` This position is from a game the user played against ${RV.bot}, reviewed afterwards: Blue (on roll) is ${blue}; White is ${white}. Write ${names} at the first mention of each, then the colour alone.${did}${RV.qx && RV.qx.note ? ' ' + RV.qx.note : ''}`;
}
function rvMenu() {
  $('menu').innerHTML = `<h3>Review</h3>
    <div class="mgrid"><section>
    <h4>Position</h4>
    <input type="text" id="xgidBox" value="${toXgid()}" readonly onfocus="this.select()">
    <div class="row" style="margin-top:6px"><button onclick="copyX()">Copy XGID</button><button onclick="openExport()">Export</button></div>
    </section><section>
    <h4>Engine</h4>
    <div class="field"><span>Workers (cores used)</span><div class="seg" style="width:200px">${[1, 2, 4, 6].map((n) => `<button class="${S.workers === n ? 'on' : ''}" onclick="setWorkers(${n})">${n}</button>`).join('')}</div></div>
    <div class="field"><span>Rollout</span><div class="seg" style="width:220px"><button class="${S.roPreset === 'quick' ? 'on' : ''}" onclick="S.roPreset='quick';saveState();openMenu()">Quick (1-ply)</button><button class="${S.roPreset === 'standard' ? 'on' : ''}" onclick="S.roPreset='standard';saveState();openMenu()">Standard (3-ply)</button></div></div>
    <div class="small muted">Quick: 1296 games at 1-ply. Standard: 360 games at 3-ply early and 2-ply late (≈ XG Roller++), about 30-45 s.</div>
    ${RV.canExplain ? `<h4>Explanations</h4><div class="row"><button onclick="openRules()">Explanation rules &amp; reference positions</button></div>` : ''}
    </section></div>
    <div class="row" style="margin-top:12px"><button class="primary" onclick="closeOv()">Done</button></div>`;
  $('ovMenu').classList.add('open');
}
// Swiping the list (or the cube table) sideways switches a roll between its move and the cube decision before it.
(() => {
  const el = $('side'); if (!el) return;
  let x0 = 0, y0 = 0, t0 = 0, on = false;
  el.addEventListener('touchstart', (e) => {
    const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; t0 = Date.now();
    on = e.touches.length === 1 && !S.explain && !!(S.rvItem && S.rvItem.dice) && !!(e.target.closest && e.target.closest('.list, .cubebox, .pt, .spacer, .bar-top'));
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (!on) return; on = false;
    const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0;
    if (Math.abs(dx) >= 45 && Math.abs(dx) > 1.5 * Math.abs(dy) && Date.now() - t0 < 1000) rvView(RV.view === 'cube' ? 'move' : 'cube');
  }, { passive: true });
})();
function rvHint() { try { if (!localStorage.getItem('bgplay-rv-swipe') && RV.items.some((x) => x.dice)) setTimeout(() => toast('Swipe the list sideways for the cube decision before the roll', 3500), 1500); } catch (e) {} }
// ------------------------------------------------------------- kept for the Blunder Quiz (the user's request, 2026-11-29)
// "When I do a medium or high explain on the review page … it should be saved to the quiz to avoid wasting that effort."
// A Medium or High that finishes here (not the quiz's own hidden run) is handed to BG Play (RVX.keep), which keeps it
// for the Blunder Quiz's Explain when the position is one of the quiz's, and for this review otherwise. BG Play answers 'kept'
// when it stored it for the quiz; 'kept here' for a decision that is no question of the quiz (23 December 2026), and, since the 29th, for
// everything else that is asked here, each in a place of its own beside the decision: another play picked from the list, the cube
// view of a roll, and the answer to a typed question.
const rvIsKept = (e) => !e.q && !!(e.kept || e.tag === 'kept');          // (the kept analysis; an answer, kept too, is not it)
// The decision and the play on screen, as BG Play is asked about them; null: nothing that is asked about. playedB: the game's play, whatever
// row is selected; cmp and cmpB: the selected one when it is another
function rvWhat(t0) {
  const it = S.rvItem, cv = rvCubeView(), r = S.res; if (!it || !r || RV.qx || (!cv && (r.kind === 'checker') !== !!it.dice)) return null;
  let t = t0; if (!t) try { t = explainTarget(); } catch (e) { return null; }          // (one legal play: nothing to compare)
  if (r.kind !== 'checker') return { item: it.id, kind: 'cube', ...(cv ? { view: 'cube' } : {}), you: /^(Double|Redouble)$/.test(t.v.you) ? 'Double' : 'No double', opp: String(t.v.opp || '') };
  if (!S.rvPlayed || !t.sel || !t.best) return null;
  return { item: it.id, kind: 'checker', playedB: S.rvPlayed.slice(), bestB: t.best.b.slice(), ...(sameB(t.sel.b, S.rvPlayed) ? {} : { cmp: t.sel.name, cmpB: t.sel.b.slice() }) };
}
function rvKeep(d, q) {
  if (POS) return posKeep(d, q);
  if (RVX && RVX.pfp && !RV.qx && d && d.state === 'done' && d.text) { try { const e = posEntry(d, q); pfPut(q ? {} : { deep: e }, q ? e : null); } catch (e) { /* never in the way of the answer */ } }
  try {
    const it = S.rvItem, x = S.explain;
    if (!RVX || typeof RVX.keep !== 'function' || RV.qx || !it || !x || !d || d.state !== 'done' || !d.text) return;
    const t = explainTarget(), w = rvWhat(t); if (!w) return; const out = { ...w, title: t.title, ...(q ? { ask: String(q), at: d.at || '' } : {}) };
    if (S.res.kind === 'checker') { out.best = t.best.name; out.played = t.sel.name; } if (S.res.kind === 'checker' ? t.best.lv === 5 : !!(S.res.rollout && S.res.rollout.done)) out.rolled = true;
    out.userName = rvFlip() ? oppName() : meName();          // the user's colour as the text names it
    const ck = rvCheckCopy(d.check);
    // (2026-12-02) the copy kept with a New Medium or High leaves out the analysis it replaces (its text is not kept)
    let copy = ''; const all = x.deep; if (!q && !w.cmp && !w.view) try { if (d.renew) x.deep = all.filter((e) => e === d || !rvIsKept(e)); copy = maxEffortText(''); } catch (e) { copy = ''; } finally { x.deep = all; }
    Object.assign(out, { md: String(d.text), by: String(d.by || ''), model: d.model || null, tier: d.tier || null, method: d.method || null, level: d.level || null,
      secs: d.secs || 0, timing: d.timing || null, toolSecs: d.toolSecs || null, check: ck, tools: d.tools || 0, copy, rules: d.rules || null, engine: d.engine || null, replace: !!d.renew });
    Promise.resolve(RVX.keep(out)).then((r) => {
      // kept: it is this decision's kept analysis now ("· kept"); the one kept before (New Medium or New High's, or one a
      // plain run replaced in BG Play) leaves the list (2026-12-02: the newest wins)
      if (r === 'kept' || r === 'kept here') {
        toast(r === 'kept' ? 'Kept for the Blunder Quiz' : RVX.pfp ? 'Kept with this position' : 'Kept with this game', 2200); d.tag = 'kept'; if (!q) d.keptRank = RV_RANK[d.level] || 2;
        const old = q ? [] : x.deep.filter((e) => e !== d && rvIsKept(e));
        if (rvIb()) rvPush();
        if (old.length) { d.replaced = d.was || rvWas(old[0]); for (const e of old) x.deep.splice(x.deep.indexOf(e), 1); }
      } else if (r === 'a higher level is kept' || r === 'the full review is kept') d.keptRank = 2;
      if ((d.keptRank || d.tag) && S.explain === x) render();
    }).catch(() => {});
  } catch (e) { /* never in the way of the answer */ }
}
// The verifier's record as BG Play keeps it (with the reasons' test and the code check's notes, which the stamp names)
function rvCheckCopy(c) {
  const ck = c ? { failed: !!c.failed, by: String(c.by || ''), errors: (c.errors || []).map((e) => ({ claim: String(e.claim || ''), fix: String(e.fix || ''), why: String(e.why || '') })) } : null;
  if (ck && c.v === 2) Object.assign(ck, { v: 2, n: c.n || 0, wrong: c.wrong || 0, logic: c.logic || 0, revised: !!c.revised, factsFailed: !!c.factsFailed, logicFailed: !!c.logicFailed, noLogic: !!c.noLogic,
    lintLeft: +c.lintLeft || 0, reasons: c.reasons ? { case: !!c.reasons.case, declared: !!c.reasons.declared, accepted: !!c.reasons.accepted, rejected: +c.reasons.rejected || 0 } : null });
  return ck;
}
// ------------------------------------------------------------- an analysis the database already keeps (the user's rule, 2026-11-29)
// "If a high already exists in the database, reuse it in the review. The high explanation should always be the same for
// a review, the blunder/error quiz, and in-tile runs." BG Play keeps one explanation for each of the quiz's positions: a
// full game review's section, else the Medium or High made in the quiz or kept from this page (quiz.js xOf). When
// Explain opens here on the game's own decision, that explanation is asked for (RVX.kept) and shown as it is: nothing
// is asked of Claude. Medium and High are always offered (2026-12-02): over a kept analysis they are New Medium and New
// High, which write it again with the current method and tile rules and replace it, here and in the quiz, when they
// finish (the newest wins, whatever the levels); a decision still has one kept analysis wherever it is read. A typed
// question gets its own answer; another play picked from the list and the cube view of a roll have their own kept analysis
// (29 December 2026), looked up in the same way when they are explained.
const RV_RANK = { medium: 1, high: 2 };
const rvKeptRank = (x) => (x && x.deep ? x.deep.reduce((m, d) => Math.max(m, d.state === 'done' ? d.keptRank || 0 : 0), 0) : 0);
// -> undefined: nothing to look up here; null: looked up, nothing kept (or only below `min`); else the kept explanation
async function rvKept(t, min) {
  try {
    if (!RVX || typeof RVX.kept !== 'function' || !t || !S.res) return undefined;
    const ask = rvWhat(t); if (!ask) return undefined;
    const k0 = await Promise.race([Promise.resolve(RVX.kept(ask)), new Promise((r) => setTimeout(() => r(null), 3000))]);
    let k = k0 && typeof k0 === 'object' ? JSON.parse(JSON.stringify(k0)) : null;
    if (RVX.pfp) { if (k && k.md) k.pos = k.quiz === false || !!k.pos; else k = await pfKept(t); }
    if (!k || !k.md) return null;
    k.rank = k.kind === 'review' ? 2 : RV_RANK[k.level] || 2;
    return k.rank >= (RV_RANK[min] || 1) ? k : null;
  } catch (e) { return null; }
}
// The kept explanation as one of the explanation's answers (S.explain.deep), finished.
function rvKeptEntry(k) {
  const c = k.check && typeof k.check === 'object' ? { ...k.check, errors: Array.isArray(k.check.errors) ? k.check.errors : [] } : null;
  return { q: '', level: k.kind === 'review' ? null : RV_RANK[k.level] ? k.level : 'high', text: String(k.md), state: 'done', step: '', check: c, checking: false, by: String(k.by || ''), method: k.method || '',
    secs: +k.secs || 0, timing: Array.isArray(k.timing) ? k.timing.map((s) => (Array.isArray(s) ? [String(s[0]), +s[1] || 0] : [String(s.n), +s.s || 0])) : null,
    toolSecs: k.toolSecs || null, tools: +k.tools || 0, kept: k, keptRank: k.rank };
}
// ---- the answers to questions, kept beside the decision (29 December 2026; BG Play: quiz.js ansOf). Those of an earlier visit stand under
// the analysis in a state of their own ('old'), so that they are read but never enter the next question's prompt or the copy, as
// before; one written since this page opened is one of the visit's answers ('done').
function rvAnsEntry(a, now) {
  const c = a.check && typeof a.check === 'object' ? { ...a.check, errors: Array.isArray(a.check.errors) ? a.check.errors : [] } : null;
  return { q: a.q, ans: a, level: a.level === 'medium' ? 'medium' : 'high', text: String(a.md), state: now ? 'done' : 'old', step: '', check: c, checking: false, tag: 'kept', h1id: a.h1 || '', by: a.by || '', method: a.method || '', rules: a.rules || '', at: a.at || '', where: a.where || '', engine: a.engine || '',
    secs: +a.secs || 0, timing: (a.timing || []).map((s) => [String(s.n), +s.s || 0]), toolSecs: a.toolSecs || null, tools: +a.tools || 0, ...(now ? {} : { kept: { kind: 'answer', at: a.at || '' } }) };
}
async function rvAnswers() {
  try { const w = rvWhat(); if (!w || !RVX || typeof RVX.kept !== 'function') return []; const L = await Promise.race([Promise.resolve(RVX.kept({ ...w, op: 'answers' })), new Promise((r) => setTimeout(() => r(null), 3000))]); return Array.isArray(L) ? JSON.parse(JSON.stringify(L)) : []; } catch (e) { return []; }
}
// put under the analysis: those not there yet, before anything of this visit
async function rvAnsOpen(x) {
  const L = await rvAnswers(); if (S.explain !== x || !x.deep) return; const has = (a) => x.deep.some((d) => d.q && (a.h1 ? d.h1id === a.h1 : d.at === a.at)), N = L.filter((a) => !has(a)); if (!N.length) return;
  const i = x.deep.findIndex((d) => !(d.kept || d.tag === 'kept') || (d.q && d.state === 'done')); x.deep.splice(i < 0 ? x.deep.length : i, 0, ...N.map((a) => rvAnsEntry(a))); render(); if (rvIb()) RVX.ib.look();
}
// what an answer is about, when that is not the play on screen
function rvAnsOf(a) { const w = rvWhat(), on = (w && w.cmp) || ''; return a.cmp === on ? '' : a.cmp ? `, about ${a.cmp}` : S.rvItem && S.rvItem.played ? `, about the game's play ${S.rvItem.played.name || ''}` : ''; }
function rvAnsHtml(d) {
  const a = d.ans; return `<div class="deep"${a.h1 ? ` id="rvA-${esc(a.h1)}"` : ''}><div class="dq">${XLEVELS[d.level].name}: <i>${esc(d.q)}</i> <span class="muted" style="font-weight:400">· your question${esc(rvAnsOf(a))} · kept</span></div>${md(d.text)}
    ${stampHtml({ kind: d.level, at: d.at, where: d.where, secs: d.secs, by: d.by, check: d.check, method: d.method, rules: d.rules, engine: d.engine || stampEngine(d.timing), replaced: null })}${timingFoot(d.timing, d.secs, d.toolSecs)}</div>`;
}
function rvKeptShow(x, k) { x.deep.push(rvKeptEntry(k)); x.state = 'done'; x.step = ''; render(); if (rvIb()) RVX.ib.look(); }
// The kept analysis as the stamp takes it (2026-12-02: one stamp in every tile; quiz.js keptForReview hands its facts)
function rvKeptStamp(d) {
  const k = d.kept;
  if (k.kind === 'review') {
    const r = k.rev || {}, known = (v) => (v && v !== 'unknown' ? String(v) : '');
    return { kind: 'review', at: r.date || '', time: r.time || '', where: `full game review "${String(r.title || 'the review').replace(/^Match review:\s*/, '')}"`, link: /^https:\/\//.test(r.link || '') ? r.link : '',
      by: known(r.model), effort: known(r.effort), method: r.method || '' };
  }
  return { kind: d.level === 'medium' ? 'medium' : 'high', at: k.at || '', where: k.where || (k.from === 'review' ? 'BG Play review page' : 'Blunder Quiz'), secs: d.secs || 0, by: d.by || '', check: d.check,
    method: d.method || '', rules: k.rules || '', engine: k.engine || stampEngine(d.timing), replaced: k.replaced || null };
}
function rvKeptHtml(d) {
  if (d.ans) return rvAnsHtml(d);
  const k = d.kept, same = `<div class="xfoot muted">${k.pos ? 'Kept with this position' : k.quiz === false ? 'Kept with this game' : 'The Blunder Quiz shows the same text'}; nothing new was asked of Claude.</div>`, tag = ' <span class="muted" style="font-weight:400">· kept</span>';
  if (k.kind === 'review') {
    const r = k.rev || {};
    return `<div class="deep"><div class="dq">Full game review${tag}</div>${r.cm ? '<p class="muted">This review analysed the cash game as a match at 0-0, so its numbers come from match play.</p>' : ''}${r.note ? `<p class="muted">${esc(r.note)}</p>` : ''}${k.other ? '<p class="muted">The same position, in the same kind of game, came up in that reviewed game: this is its analysis.</p>' : ''}${k.n > 1 ? `<p class="muted">This part of the review covers ${k.n} positions together.</p>` : ''}
      ${k.h ? `<p><b>${esc(k.h)}</b></p>` : ''}${md(d.text)}${stampHtml(rvKeptStamp(d))}${same}</div>`;
  }
  return `<div class="deep"><div class="dq">${XLEVELS[d.level].name}${tag}</div>${md(d.text)}
    ${stampHtml(rvKeptStamp(d))}${timingFoot(d.timing, d.secs, d.toolSecs)}${same}</div>`;
}
// The kept analysis shown in this explanation (BG Play's, or one kept from here this visit), and what a New Medium or
// New High would replace
const rvShown = (x) => (x && x.deep ? x.deep.find((d) => d.state === 'done' && !d.q && (d.kept || d.tag === 'kept')) || null : null);
function rvWas(d) {
  if (!d) return null;
  const k = d.kept;
  if (k && k.kind === 'review') return stampWas({ kind: 'review', at: (k.rev || {}).date, method: (k.rev || {}).method });
  return stampWas(k ? { level: k.level, at: k.at, method: k.method, rules: k.rules } : { level: d.level, at: d.at, method: d.method, rules: d.rules });
}
// Medium and High always (2026-12-02); over a kept analysis New Medium and New High (rvRenew)
function rvLv(x, lv, l) {
  if (POS && x.deep.some((d) => d.h1 && !d.q && d.state === 'run')) return '';       // (positions) one is in the queue already
  if (!rvShown(x)) return lv(l);
  return `<button onclick="rvRenew('${l}')" style="min-height:30px" title="Writes this decision's analysis again at ${l} effort with the current method and tile rules; it replaces the kept one when it finishes">New ${XLEVELS[l].name}</button>`;
}
function rvRenew(l) { const x = S.explain; if (!x || x.deep.some((d) => d.state === 'run' && !d.h1)) return; x.renew = true; runDeeper(null, l); }
function rvLevelNote(x) {
  if (POS && x.deep.some((d) => d.h1 && !d.q && d.state === 'run')) return 'A question gets its own answer.';
  const e = rvShown(x), times = `Medium: ${levelTime('medium')}. High: ${levelTime('high')}.`;
  if (e) return `${stampNewNote(rvWas(e), rvGoes() ? 'you can leave the page meanwhile; Cancel keeps the kept one' : 'leaving before it finishes keeps it')} ${times} A question gets its own answer.`;
  return `${posOther()}Medium and High: the standard analysis (rollout, 3-ply why, Opus 5.6 writer and fact verifier) at that effort. ${times}`;
}
// ------------------------------------------------------------- sent to a computer (step 8, H1-B; the user, 12 December 2026)
// On a phone, a Medium or High of a decision of the game (the play made or the cube action, yours or the opponent's; since
// 23 December 2026 every one, not only pay-now positions) is written by a computer that is ready:
// BG Play is asked first (RVX.h1; only BG Play's review page opened from Progress has it). On 'sent' an entry stands in
// x.deep with where it is (it does no work here: no engine pass, no Claude); on 'done' the kept analysis is shown in its
// place, as rvKeep replaces an old kept entry; on 'fell' it is run here as before. Any other answer: run here at once.
// Leaving the review does not cancel it. (29 December 2026) A typed question, another play from the list and the cube view of a
// roll are sent too: each is a job of its own (w: rvWhat's, with ask), and the job carries all a computer needs to send Claude
// what this page would: rvH1Ask.
// (the queue, 23 December 2026) It is a job in a queue: BG Play gives the line ("Queued for …", "Writing on …"), the entry
// has Cancel and "Write it here instead"; one that failed there says why, with Retry and "Write it here"; Explain opened
// again shows a job still going (rvH1Open); with no computer ready it is written here, with the offer to queue it.
let rvH1n = 0;
function rvH1Entry(arr, lv, renew, key, w) {
  const q = (w && w.ask) || '', d = { q, level: lv, text: '', state: 'run', step: '', w, n: ++rvH1n, h1: { ph: '', name: '', line: '' }, t0: Date.now() };
  const live = () => !!(S.explain && S.explain.deep === arr && arr.includes(d));
  const state = (s0) => {
    try {
      const s = JSON.parse(JSON.stringify(s0 || {}));
      if (s.ph === 'can') return live() && !!S.explain.prompt && !arr.some((e) => e !== d && e.state === 'run' && !e.h1);       // (the inbox: not before the engine's facts are in: the run needs them)
      if (['wait', 'run', 'quiet', 'fail'].includes(s.ph)) {
        const re = s.ph !== d.h1.ph || (s.draft || '') !== (d.h1.draft || ''); d.h1 = s; if (XLEVELS[s.level]) d.level = s.level; d.state = s.ph === 'fail' ? 'err' : 'run';
        if (live()) { if (re) render(); else rvH1Paint(d); } return true;
      }
      const was = live();
      if (s.ph === 'done' && q) {          // its answer, kept by now, takes its place (also in an explanation that is closed: the visit's)
        const put = (a) => { const i = arr.indexOf(d); if (i < 0) return; arr.splice(i, 1, ...(a ? [rvAnsEntry(a, true)] : [])); if (S.explain && S.explain.deep === arr) render(); if (rvIb()) RVX.ib.look(); };
        Promise.resolve(RVX.kept({ ...w, op: 'answers' })).then((L) => put(JSON.parse(JSON.stringify(L || [])).find((e) => e.h1 === s.rq)), () => put(null));
        return true;
      }
      if (arr.includes(d)) arr.splice(arr.indexOf(d), 1);
      if (s.ph === 'done') {
        rvRollsLoad(true);          // (what the computer rolled out for it: in the list once the explanation closes)
        if (!was) { if (key) delete xcache[key]; return true; }          // (opened again later: the kept analysis is looked up then)
        rvKept(explainTarget()).then((k) => {
          if (S.explain && S.explain.deep === arr && k) { for (const e of arr.filter(rvIsKept)) arr.splice(arr.indexOf(e), 1); rvKeptShow(S.explain, k); } else render();
        });
        return true;
      }
      if (s.ph === 'fell' && was) {
        const x = S.explain; if (s.why) toast(s.why, 3500); x.h1Local = true; x.h1NoQ = '';
        if (q) { x.renew = false; x.asking = false; x.qDraft = q; render(); } else x.renew = renew || !!rvShown(x);
        runDeeper(null, d.level); return true;
      }
      if (was) render();
      return s.ph !== 'fell';
    } catch (e) { return false; }
  };
  return { d, state };
}
// What is rolled out now, with its results (posAsk's shape; null: nothing). It is in what Claude is sent, so it goes with a job, and the
// computer puts it into its own ranking (rvRoPut). (Until 29 December 2026 it named the plays still without their 3-ply value as well: a
// rollout ended the pass that gives them, and Claude is told each play's level. The pass goes on after a rollout now, on every device.)
function rvRoNow() {
  const r = S.res; if (!r || !r.done) return null; const M = r.kind === 'checker', o = r.rollout && r.rollout.done ? r.rollout : null, L = M ? ranked() : [];
  const rows = L.filter((p) => p.ref.ro).map((p) => ({ n: p.name, roe: p.ref.ro.e, rose: p.ref.ro.se || 0, rop: posNum(p.ref.ro.p || []), rops: p.ref.roPreset, ...(p.ref.ro.eng ? { eng: p.ref.ro.eng } : {}) }));
  return o || rows.length ? { ...(o ? { ro: { label: o.label, preset: o.preset, ...(o.eng ? { eng: o.eng } : {}), ...(o.L ? { L: posLt(o.L) } : {}) } } : {}), ...(rows.length ? { rows } : {}) } : null;
}
// ... for a job: nothing where all of it is kept with the game anyway: the computer finds it there (quiz.js xExec); a round of Play From
// Position has no such record
function rvRoJob() { const r = S.res, o = rvRoNow(), k = r && !RVX.pfp && r.kro; return !o || !k || (r.kind === 'checker' ? o.rows.some((x) => !k.has.includes(x.n)) : r.rollout !== k.ro) ? o : null; }
function rvRoPut(k0) {
  const k = k0 || {}, r = S.res, was = (ranked()[S.sel] || {}).name; r.rollout = null; for (const p of r.plays || []) { delete p.ro; delete p.roPreset; }
  if (r.kind === 'checker') selKeep(was); posRoBack(k);
}
// A deep pass begins from what was rolled out as its explanation opened: noted as it is first drawn, for a computer to begin from the
// same. (The explanation's prompt can be older, from before a High's rollouts: it is kept with its ranking left out for a checker
// play, and a cube's is made anew after a rollout, so nothing of that state is in what Claude is sent: whole_request.py, W1.)
function rvRoSee(x) { if (!RV.qx && !POS && x && !x.early && x.t && S.res && !('ro1' in x)) x.ro1 = rvRoJob(); }
// what is asked of BG Play for x at this moment, q: the typed question; null: not one that is sent
function rvH1Ask(x, q, but) {
  const w = !RVX || typeof RVX.h1 !== 'function' ? null : rvWhat(); if (!w) return null;
  const ro = x && 'ro1' in x ? x.ro1 : rvRoJob(), said = q ? x.deep.filter((d) => d.state === 'done' && d !== but).map((d) => ({ q: d.q || '', text: d.text })) : [];
  return { ...w, ro, ...(q ? { ask: q, ...(said.length ? { said: { text: x.text || '', deep: said } } : {}) } : {}) };
}
const rvSame = (d, w) => !!(d.h1 && d.w && (d.w.cmp || '') === (w.cmp || '') && (d.w.view || '') === (w.view || '') && (d.w.ask || '') === (w.ask || ''));
// retryOf: a run here that failed, or was not checked: "Try again" goes the way of a first try
async function rvH1(x, level, any, q, retryOf) {
  try {
    const ask = x && rvH1Ask(x, q || '', retryOf); if (!ask) return false;
    if (x.deep.some((d) => rvSame(d, ask) && d.state === 'run')) { toast('It is in the queue already', 2500); return true; }
    const lv = levelOf(level), renew = retryOf ? !!retryOf.renew : !q && !!x.renew, arr = x.deep, { d, state } = rvH1Entry(arr, lv, renew, x.t && x.t.key, ask);
    x.h1Asking = true;
    let r = '';
    try { r = await Promise.race([Promise.resolve(RVX.h1({ ...ask, level: lv, replace: renew, any: !!any }, { state })), new Promise((res) => setTimeout(() => res('no answer'), 5000))]); }
    finally { x.h1Asking = false; }
    if (r === 'asked') { toast('It is in the queue already', 2500); return true; }
    for (const e of arr.filter((e) => e !== d && rvSame(e, ask))) arr.splice(arr.indexOf(e), 1);         // (one that failed there: this one takes its place)
    x.h1No = !q && r === 'no computer'; x.h1NoQ = q && r === 'no computer' ? q : '';
    if (r !== 'sent') return false;
    if (retryOf && arr.includes(retryOf)) arr.splice(arr.indexOf(retryOf), 1);
    if (S.explain !== x) { arr.push(d); return true; }
    x.renew = false; if (q) x.qDraft = ''; arr.push(d); x.asking = false; render(); scrollDeep();
    return true;
  } catch (e) { x.h1Asking = false; return false; }
}
// Explain opened: the answers kept with the decision; the jobs of what is on screen still going, or failed there
async function rvH1Open(x) {
  try {
    await rvAnsOpen(x); if (S.explain !== x) return;
    const w = rvH1Ask(x, ''); if (!w) return; const arr = x.deep, L = await RVX.h1({ op: 'list', item: w.item }); if (!Array.isArray(L)) return;
    for (const j of JSON.parse(JSON.stringify(L)).filter((j) => j.cmp === (w.cmp || '') && j.view === (w.view || ''))) {
      const o = { ...w, ask: j.ask }; if (arr.some((e) => rvSame(e, o))) continue;
      const { d, state } = rvH1Entry(arr, j.level, false, x.t && x.t.key, o);
      if (await RVX.h1({ ...o, op: 'state' }, { state }) === 'sent' && S.explain && S.explain.deep === arr && !arr.some((e) => rvSame(e, o))) { arr.push(d); render(); }
    }
  } catch (e) { /* as if there were none */ }
}
// ---- Medium and High beside Explain (31 December 2026, the user: straight to a High, with no quick explanation first). One tap sends the job of
// the play on screen, and the list stays: its line stands under the buttons, with Cancel. Over a kept analysis they are New Medium and New High.
// With no computer to take it the explanation opens, with no quick text asked for, and it is written there, as from an open explanation.
// RV.ask { key (the decision and the play), s (BG Play's last word of its job) }: BG Play tells one listener at a time, so an explanation that was open is
// followed by asking again (RV.askAt).
const rvAskOn = () => REVIEW && !RV.qx && !!RVX && typeof RVX.h1 === 'function' && !!S.rvItem, rvAskKey = (w) => (w ? `${w.item}|${w.cmp || ''}|${w.view || ''}` : '');
const rvAskNew = (w) => !!(w && !w.cmp && !w.view && /^(high|medium)$/.test((RV.marks || {})[w.item] || ''));
function rvAskBtns(off) {
  if (!rvAskOn()) return ''; const w = rvWhat(), key = rvAskKey(w); if (key && RV.askAt !== key) { RV.askAt = key; rvAskSee(w, key); }
  return ['medium', 'high'].map((l) => `<button class="askb" id="rvAsk-${l}" ${off ? 'disabled' : ''} onclick="rvAskGo('${l}')" title="The standard analysis at ${l} effort, without the quick explanation first">${rvAskNew(w) ? 'New ' : ''}${XLEVELS[l].name}</button>`).join('');
}
function rvAskLine() {
  const A = RV.ask, s = A && A.s; if (!rvAskOn() || !s || A.key !== rvAskKey(rvWhat())) return '';
  return `<div class="xfoot${s.ph === 'fail' ? ' close' : ''}" id="rvAskJ">${esc(XLEVELS[levelOf(s.level)].name)}: <span class="status"><span class="${s.ph === 'fail' ? '' : 'run'}" id="rvAskS">${esc(s.line || '')}</span></span>${s.ph === 'fail' ? '' : ' <button style="min-height:28px;margin-left:4px" onclick="rvAskOff()">Cancel</button>'}</div>`;
}
// (above the buttons: on a short screen the panel's last row stays in view, and that row is theirs)
const rvAskBox = () => (rvAskOn() ? `<div id="rvAskL">${rvAskLine()}</div>` : '');
// what follows a job is written in its own place: the rest of the page is not drawn again (a list half read stays where it is)
function rvAskDraw() {
  const box = $('rvAskL'), w = rvWhat(); if (!box) return render(); box.innerHTML = rvAskLine();
  for (const l of ['medium', 'high']) { const b = $('rvAsk-' + l); if (b) b.textContent = (rvAskNew(w) ? 'New ' : '') + XLEVELS[l].name; }
  rvFit();
}
const rvAskState = (key) => (s0) => {
  const s = JSON.parse(JSON.stringify(s0 || {})), was = RV.ask && RV.ask.key === key ? RV.ask.s : null; if (s.ph === 'can') return false;
  if (['wait', 'run', 'quiet', 'fail'].includes(s.ph)) RV.ask = { key, s }; else { if (was) RV.ask = null; if (s.ph === 'done') { rvRollsLoad(true); const [it, c, v] = key.split('|'); rvMarks(); if (!c && !v) RV.marks[it] = levelOf(s.level || (was && was.level)); } }
  if (S.mode !== 'results' || S.explain || rvAskKey(rvWhat()) !== key) return true;
  const el = $('rvAskS'); if (was && RV.ask && was.ph === s.ph && was.level === s.level && el) el.textContent = s.line || ''; else rvAskDraw();
  return true;
};
async function rvAskSee(w, key) {
  try { const L = JSON.parse(JSON.stringify(await RVX.h1({ op: 'list', item: w.item }) || [])); if (Array.isArray(L) && L.some((j) => !j.ask && (j.cmp || '') === (w.cmp || '') && (j.view || '') === (w.view || ''))) await RVX.h1({ ...w, op: 'state' }, { state: rvAskState(key) }); else if (RV.ask && RV.ask.key === key) { RV.ask = null; rvAskDraw(); } } catch (e) { /* as if there were none */ }
}
async function rvAskGo(l) {
  const w = rvH1Ask(null, ''), key = rvAskKey(w), lv = levelOf(l); if (!w || RV.askGoing) return; RV.askGoing = true; let r = '', kept = false;
  try {
    const k = await Promise.race([Promise.resolve(RVX.kept(w)), new Promise((res) => setTimeout(() => res(null), 3000))]).catch(() => null); kept = !!(k && k.md) || rvAskNew(w);
    r = await Promise.race([Promise.resolve(RVX.h1({ ...w, level: lv, replace: kept, any: false }, { state: rvAskState(key) })), new Promise((res) => setTimeout(() => res('no answer'), 5000))]);
  } catch (e) { r = ''; } finally { RV.askGoing = false; }
  if (r === 'sent') return; if (r === 'asked') return toast('It is in the queue already', 2500);
  if (S.mode !== 'results' || S.explain || rvAskKey(rvWhat()) !== key) return;
  RV.asked = true; await openExplain(); const x = S.explain; if (!x || x.state !== 'done' || !x.prompt || x.deep.some((d) => d.state === 'run')) return;
  x.renew = !!rvShown(x); runDeeper(null, lv);
}
function rvAskOff() { const w = rvWhat(); if (!w) return; RV.ask = null; rvAskDraw(); try { Promise.resolve(RVX.h1({ op: 'cancel', item: w.item, cmp: w.cmp || '', view: w.view || '' }, {})).catch(() => {}); } catch (e) { /* the host is gone */ } }
const rvGoes = () => { try { return !!(RVX && RVX.goes && !RV.qx && RVX.goes()); } catch (e) { return false; } };      // (25 December 2026) a Medium or High goes on without this page
const rvH1Line = (d) => esc((d.h1 && d.h1.line) || 'Sent to a computer');
function rvH1Html(d) {
  if (POS) return posJobHtml(d);
  const s = d.h1 || {}, id = d.q ? `rvH1-${d.n}` : 'rvH1', b = (op, label) => `<button style="min-height:28px;margin-left:4px" onclick="rvH1Op('${op}'${d.q ? `, ${d.n}` : ''})">${label}</button>`;
  return `<div class="deep" id="${id}"><div class="dq">${XLEVELS[d.level].name}${d.q ? `: <i>${esc(d.q)}</i>` : ''} <span class="muted" style="font-weight:400">· ${s.own ? 'on' : 'sent to'} ${esc(s.name || 'a computer')}</span></div>
    <div class="xfoot${s.ph === 'fail' ? ' close' : ''}"><span class="status"><span class="${s.ph === 'fail' ? '' : 'run'}" id="${d.q ? `rvH1s-${d.n}` : 'rvH1s'}">${rvH1Line(d)}</span></span> ${s.ph === 'fail' ? b('retry', 'Retry') + b('here', 'Write it here') : b('cancel', 'Cancel') + (s.own && s.ph !== 'quiet' ? '' : b('here', s.ph === 'quiet' ? 'Write it here' : 'Write it here instead'))}</div>${rvDraft(s)}</div>`;
}
// (24 December 2026) the writer's text of a job a computer is checking, under its line, until the checked one takes its place
const rvDraft = (s) => (s.draft ? `<div class="rvdraft"><div class="xfoot"><b>Draft, not checked yet.</b> The checked version replaces it.</div>${md(s.draft)}</div>` : '');
// the reader's place kept when the text is drawn again with a draft in it, before or after: BG Play's (RVX.hold)
function rvHold() {
  const el = $('xtext'); if (!el || !RVX || !RVX.hold || !(document.querySelector('.rvdraft') || (S.explain && (S.explain.deep || []).some((d) => d.h1 && d.h1.draft)))) return null;
  const put = RVX.hold(el); return put && (() => { const e2 = $('xtext'); if (e2) put(e2); });
}
function rvH1Paint(d) { const el = $(d.q ? `rvH1s-${d.n}` : 'rvH1s'); if (el) el.innerHTML = rvH1Line(d); }
function rvH1Op(op, n) {
  const x = S.explain, d = x && x.deep.find((e) => e.h1 && (n ? e.n === n : !e.q)); if (!d) return; const w = d.w || {};
  if (op === 'cancel') { x.deep.splice(x.deep.indexOf(d), 1); render(); }
  try { Promise.resolve(RVX.h1({ op, item: S.rvItem ? S.rvItem.id : '', cmp: w.cmp || '', view: w.view || '', ask: w.ask || '' }, {})).catch(() => {}); } catch (e) { /* the host is gone */ }
}
// under a run made here because no computer was ready
const rvNoQ = (d) => !!(d.q && d.state === 'run' && !d.h1 && S.explain && S.explain.h1NoQ === d.q);          // (a question's run)
const rvH1No = (d) => (d.h1No || rvNoQ(d) ? `<div class="muted" id="rvH1no" style="margin-top:3px">No computer is ready: writing here; keep this screen open. <button style="min-height:28px" onclick="rvH1Queue()">Queue it for a computer instead</button></div>` : (REVIEW || POS) && !RV.qx && RVX && RVX.goes ? `<div class="muted" id="rvStay" style="margin-top:3px">${d.q ? 'This answer' : 'This one'} is written on this page: leaving the explanation stops it.</div>` : '');
function rvH1Queue() {
  if (POS) return posQueue();
  const x = S.explain, d = x && x.deep.find((e) => (e.h1No && e.state === 'run') || rvNoQ(e)); if (!d) return;
  x.deep.splice(x.deep.indexOf(d), 1); if (d.abort) d.abort();
  x.renew = !!d.renew; rvH1(x, d.level, true, d.q).then((ok) => { if (!ok) render(); });
}
// ------------------------------------------------------------- "Roll out" on a computer (BG Play on a phone, 27 December 2026)
// The user, 26 December: "Roll out" by hand on the phone runs on a computer. BG Play says whether one is open (RVX.roll); then
// startRollout goes its own way as always, but for the engine: its jobs are collected (A.job), sent as one, and answered with
// what the computer's engine gives for the very same jobs (the same plays, games and dice), so the figures are the same. The
// page's bar shows where it is, in the words a High sent to a computer has, with Cancel and "Roll it out here instead". With
// no computer open, or none that takes it in time, it runs here. A rollout goes on when its decision, or the review, is left:
// back at the decision it is found again (rvRollSee) and its result comes into the list.
// A (S.res.rollout.away): { calls [{ msg, res, rej, onp }], at (the plays' names, one found again), key, ph, line, pc, r }
const rvRollKey = () => `${toXgid(S.pos)}|${S.roPreset}`;
const rvRollAsk = (r, on) => { try { return RVX && RVX.roll && !RV.qx ? RVX.roll(r, on) : null; } catch (e) { return null; } };
function rvRollGo() {
  // (both name their decision: a rollout that did not start, the decision left first, says nothing of the next one)
  const key = rvRollKey(), at = RV.rollAt && RV.rollAt.key === key ? RV.rollAt.names : null, here = RV.rollHere; RV.rollAt = null; RV.rollHere = null; if (here === true || here === key) return null;
  if (!at && rvRollAsk({ op: 'can' }) !== true) return null;
  const A = { calls: [], at, key, ph: 'wait', line: at ? '' : 'Sending it to a computer…', pc: 0, r: S.res };
  // (29 December 2026) the second round's jobs: the computer has done them with the first (A.got), from what rvRollSend sent; one it did not is run here
  A.job = (msg, onp) => { if (A.got) { const i = A.got.cmds.findIndex((m) => rvRollSame(m, msg)); return i >= 0 && A.got.res[i] ? Promise.resolve(A.got.res[i]) : job(msg, onp); }
    return new Promise((res, rej) => { A.calls.push({ msg, res, rej, onp }); if (A.calls.length === 1) setTimeout(() => rvRollSend(A), 0); }); };
  return A;
}
const rvRollSame = (a, b) => a && b && a.cmd === b.cmd && a.n === b.n && a.preset === b.preset && a.seed === b.seed && JSON.stringify(a.post || a.board) === JSON.stringify(b.post || b.board);
const rvRollLive = (A) => !!(S.res && S.res === A.r && S.res.rollout && S.res.rollout.away === A);
function rvRollSend(A) {
  if (!rvRollLive(A)) return;
  const names = A.r.kind === 'checker' ? A.calls.map((c) => (A.r.plays.find((p) => sameB(p.b, c.msg.post)) || {}).name || '') : [];
  // more: the other plays with their values by depth, from which the computer picks the second round (ROLLOUT.second), as startRollout would here
  const more = A.r.kind === 'checker' && A.r.rollout.preset === ROLLOUT.standard.preset ? rankedBare().filter((p) => p.err < 0.5).map((p) => ({ post: p.b, e: [1, 2, 3, 4].map((k) => mainAt(p.ref, k) ?? null) })) : null;
  if (rvRollAsk(A.at ? { op: 'attach', key: A.key } : { key: A.key, names, cmds: A.calls.map((c) => c.msg), ...(more ? { more } : {}) }, { state: (s) => rvRollState(A, s) }) !== 'sent') rvRollFell(A);
}
// BG Play's word; true: this decision is still the one on screen
function rvRollState(A, s0) {
  if (!rvRollLive(A)) return false;
  const s = JSON.parse(JSON.stringify(s0 || {})), ph = A.ph;
  if (s.ph === 'can') return true;
  if (s.ph === 'done') {
    A.got = { cmds: s.cmds || [], res: s.res || [] };
    const out = A.calls.map((c) => { const i = (s.cmds || []).findIndex((m) => rvRollSame(m, c.msg)); return i < 0 ? null : (s.res || [])[i]; });
    A.calls.forEach((c, i) => (out[i] ? c.res(out[i]) : c.rej(new Error('no result')))); return true;
  }
  if (s.ph === 'fell') { if (s.why) toast(s.why, 3500); rvRollFell(A); return true; }
  if (s.ph === 'gone') { A.r.rollout = A.r.rollout.had || null; render(); return true; }
  A.ph = s.ph; A.line = String(s.line || ''); A.pc = +s.pc || 0; A.name = s.name || '';
  if (A.ph !== ph) render(); else { const el = $('rvRollS'), b = $('roProg'); if (el) el.textContent = A.line; if (b) b.style.width = `${A.pc}%`; }
  return true;
}
// rolled out here after all
function rvRollFell(A) { if (!rvRollLive(A)) return; A.r.rollout = A.r.rollout.had || null; RV.rollHere = A.key; startRollout(); }
function rvRollOp(op) {
  const A = S.res && S.res.rollout && S.res.rollout.away; if (!A) return;
  if (op === 'retry') { A.ph = 'wait'; A.line = 'Sending it to a computer…'; render(); if (rvRollAsk({ op, key: A.key }, { state: (s) => rvRollState(A, s) }) !== 'sent') rvRollFell(A); return; }
  if (op === 'cancel') { A.r.rollout = A.r.rollout.had || null; render(); }
  if (!rvRollAsk({ op, key: A.key }) && op === 'here') rvRollFell(A);
}
function rvRollBar(A) {
  const b = (op, label) => `<button style="flex:1" onclick="rvRollOp('${op}')">${label}</button>`, bad = A.ph === 'fail' || A.ph === 'quiet';
  return `<div id="rvRoll"><div class="small ${A.ph === 'fail' ? '' : 'muted'}" id="rvRollS">${esc(A.line)}</div>${bad ? '' : `<div class="prog"><div id="roProg" style="width:${A.pc}%"></div></div>`}
    <div class="row" style="margin-top:6px">${A.ph === 'fail' ? b('retry', 'Retry') : ''}${b('cancel', 'Cancel')}${b('here', bad ? 'Roll it out here' : 'Roll it out here instead')}</div></div>`;
}
// A decision whose ranking is there (again): a rollout of it that a computer has, or had while something else was on screen
function rvRollSee() {
  const r = S.res; if (!RVX || !RVX.roll || RV.qx || S.mode !== 'results' || S.explain || !r || !r.done || r.waiting || r.error || r.rollout || r === RV.rollSeen || !S.pos) return;
  RV.rollSeen = r; const j = rvRollAsk({ op: 'state', key: rvRollKey() }); if (!j) return;
  setTimeout(() => { if (S.res === r && !r.rollout && !S.explain) { RV.rollAt = { key: rvRollKey(), names: (j.names || []).map(String) }; startRollout(); } }, 0);
}
// "Roll out" on this page (the analyzer's startRollout asks these: RO_HOST): a kept position is analysed again first, and keeps the
// rollout; on a phone a computer takes it; the plays are those a phone's job or a rollout found again named, else the page's own choice
// The background pass: my play is the one made in the game (none in a kept position: the selected row); a tapped row is followed no more
Object.assign(BG_HOST, { mine: () => S.rvPlayed, picked: () => { RV.follow = false; } });
Object.assign(RO_HOST, { ready: () => !POS || posLive(), away: rvRollGo, names: (A) => (A && A.at) || (RV.qx && RV.qx.rollout && RV.qx.rollout.plays) || null, kept: (by, name) => { if (POS) posKeepRank(); else rvRollsGive(by, name); },
  have: async (r) => { if (POS || RV.qx || r.kro) return; await rvRollsLoad(true); if (S.res === r) rvRollsPut(true); }, bar: rvRollBar });
// ------------------------------------------------------------- the rollouts kept with the game (29 December 2026; BG Play: PG.rolls)
// What was rolled out of a decision of the game before, by the tracking, an explanation, by hand, here or on another device, goes into
// this page's own ranking as soon as that is done (RVX.rolls.give; rvRoNow's shape, with the board after each play), so its list is the one
// table: S.res.kro { by, name, at, kind, games, engine, has (the plays), ro } says so, and rvRollsLine under the list. One that comes late goes in when it
// comes, never while an explanation is open or a rollout runs. What this page rolls out itself is given back (take). For a decision with
// nothing kept (a game tracked before) all is as it was: the box "Rollout when tracked" over the page's own analysis (rvRoBlock).
const rvRollsOn = () => !!(RVX && (RVX.rolls || RVX.pfp) && !RV.qx && !POS && S.rvItem);
function rvRollsLoad(fresh, n = 0) {
  if (!rvRollsOn()) return Promise.resolve(null);
  const it = S.rvItem, key = rvKey(it), was = RV.kro.get(key), t0 = Date.now(); if (was && !fresh) return was.p;
  const o = { v: was ? was.v : undefined }; RV.kro.set(key, o);
  return (o.p = Promise.resolve(RVX.pfp ? pfRolls() : RVX.rolls.give({ item: it.id, view: rvCubeView() ? 'cube' : '', fresh: !!fresh })).then((k) => JSON.parse(JSON.stringify(k || null)), () => null).then((k) => {
    o.v = k; const here = S.rvItem === it && rvKey(it) === key; if (here && k && !S.explain) rvRollsPut();
    if (!k && n < 3 && Date.now() - t0 > 4000) setTimeout(() => { if (S.rvItem === it && rvKey(it) === key && RV.kro.get(key) === o) rvRollsLoad(true, n + 1); }, 3000);          // (the database was slow: asked again)
    return k;
  }));
}
const rvRollsHave = () => { const o = rvRollsOn() ? RV.kro.get(rvKey(S.rvItem)) : null; return o ? o.v : null; };
// into the list; late: by a Medium or High that begins, under its open explanation. What stands here already on the same rung stays
function rvRollsPut(late) {
  const k = rvRollsHave(), r = S.res; if (!k || !r || !r.done || r.waiting || r.error || S.mode !== 'results' || (S.explain && !late) || bgRolls() || (r.kro && r.kro.at === k.at && r.kro.n === (k.rows || []).length)) return;
  const M = r.kind === 'checker', good = M ? r.plays.some(roGood) : !!(r.rollout && r.rollout.done && ROLLOUT.takes(r.rollout.preset, r.rollout.eng)), takes = ROLLOUT.takes(k.ro.preset, k.ro.eng);
  if (good && !takes) return;
  const x = JSON.parse(JSON.stringify(k)); if (!good) { r.rollout = null; for (const p of r.plays || []) { delete p.ro; delete p.roPreset; } }
  if (good && M) x.rows = x.rows.filter((y) => !r.plays.some((p) => p.ro && (y.b ? sameB(p.b, y.b) : p.name === y.n)));
  if (r.rollout) delete x.ro; const was = M ? (ranked()[S.sel] || {}).name : '';
  r.kro = { by: k.by, name: k.name, at: k.at, kind: k.kind, games: k.games, engine: k.engine, n: (k.rows || []).length };          // (before posRoBack draws)
  if (x.ro || (x.rows || []).length) posRoBack(x);
  r.kro.ro = r.rollout; r.kro.has = M ? r.plays.filter((p) => p.ro && k.rows.some((y) => (y.b ? sameB(p.b, y.b) : p.name === y.n))).map((p) => p.name) : [];
  if (M) { if (RV.follow) rvSync(); else selKeep(was); } pickPreview(); render();
}
function rvRollsSee() { if (!rvRollsOn()) return; if (!RV.kro.has(rvKey(S.rvItem))) rvRollsLoad(); else if (rvRollsHave()) rvRollsPut(); }
// what was rolled out here (or for this page on a computer: name), given back; nothing where the game has no record of its own
function rvRollsGive(by, name) {
  const r = S.res, o = rvRoNow(); if (!o) return; const P = roAt(r).preset, M = r.kind === 'checker';
  const s = { by, name: name || '', ro: { preset: P, label: '', ...(o.ro && o.ro.L ? { L: o.ro.L } : {}) }, ...(M ? { rows: r.plays.filter((p) => p.ro && !p.ro.eng && p.roPreset === P).map((p) => ({ n: p.name, b: p.b.slice(), roe: p.ro.e, rose: p.ro.se || 0, rop: posNum(p.ro.p || []), rops: P })) } : {}) };
  if (RV.qx) { try { if (RV.qx.onRolled) RV.qx.onRolled(s); } catch (e) { /* the host is gone */ } return; }
  if (!rvRollsOn() || RVX.pfp) return; const it = S.rvItem;          // (a round's: with its position, pfPut)
  Promise.resolve(RVX.rolls.take({ item: it.id, view: rvCubeView() ? 'cube' : '', set: s })).then((ok) => { if (ok && S.rvItem === it) rvRollsLoad(true).then(() => { if (S.rvItem === it && !S.explain) render(); }); }, () => {});
}
// the line under the table: when, where and how it was rolled out; a full review's cost where that is the one Progress counts
function rvRollsLine() {
  const r = S.res, k = r && r.kro; if (!k || !S.rvItem) return ''; const M = r.kind === 'checker', day = (t) => { const d = new Date(t); return isNaN(d) ? '' : `, ${d.getDate()} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getMonth()]}`; };
  const how = { tracking: 'when the game was tracked', hand: 'by hand', chat: 'in a chat' }[k.by] || 'for an explanation', x = rvRo0();
  return `<div class="muted small rvkro">Rolled out ${how}${k.kind === 'quick' ? ' (Quick)' : ''}: ${+k.games || 0} games${M ? ' a play' : ''}${k.name ? `, on ${esc(k.name)}` : ''}${day(k.at)}.${ROLLOUT.takes(3, k.engine) ? '' : ' By an earlier build of the engine: a Medium or High rolls it out again.'}${
    x && x.src === 'rv' ? ` Your full review's cost: <span class="ecost ${rvBand(x.c)}">${x.c < 0.0005 ? 'best' : '−' + x.c.toFixed(3)}</span>, which is the one Progress counts.` : ''}</div>`;
}
function rvRollsLinePut(s) { if (S.mode !== 'results' || S.explain || s.querySelector('.rvkro')) return; const at = s.querySelector(':scope > .list, :scope > .cubebox'), h = at ? rvRollsLine() : ''; if (h) at.insertAdjacentHTML('afterend', h); }
// ------------------------------------------------------------- the Blunder Quiz's Explain (BG Play, 2026-11-28)
// BG Play opens this page hidden for one quiz position (RVX.qx) and reuses its explanation code: mode 'deeper' runs Go
// deeper (the project's deep pass on the device, then Claude Opus 5.6 at high effort, two verifiers and one revision) without the
// quick explanation; mode 'copy' makes only the Copy data for Max effort text. qx.rollout first rolls out a cube
// decision, as the quiz did. Steps and the streamed text go back through qx.onStep / qx.onText, the result through
// qx.onDone, a failure through qx.onError(message, copy text); BG Play stops a run with qx.abort().
async function rvQx() {
  const X = RV.qx; if (!X || RV.qxRun) return; RV.qxRun = true;
  const say = (m) => { try { X.onStep(String(m || '')); } catch (e) {} };
  const until = async (f, ms, what) => { const t0 = Date.now(); while (!f()) { if (RV.qxStop) throw new Error('Stopped'); if (Date.now() - t0 > ms) throw new Error(what); await new Promise((r) => setTimeout(r, 150)); } };
  let x = null, poll = 0;
  X.abort = () => { RV.qxStop = true; try { if (x) x.deep.forEach((d) => d.abort && d.abort()); } catch (e) {} };
  const copy = () => { try { return S.explain ? maxEffortText(X.q || '') : ''; } catch (e) { return ''; } };
  X.copyNow = copy;                                         // Copy data for Max effort while it runs: what's done so far
  try {
    if (POS) posJobStart(X);
    say('Analysing the position on this device (1- to 4-ply)…');
    await until(() => engineState === 'error' || (S.res && !S.res.waiting && (S.res.done || S.res.error)), 300000, 'The analysis took too long');
    if (engineState === 'error') throw new Error(engineErr || 'The engine failed to start');
    if (S.res.error) throw new Error(S.res.error);
    if (S.res.kind === 'checker' && S.res.plays.length < 2) throw new Error('This roll has only one legal play');
    if (POS) await posJobSel(X);
    else if (S.res.kind === 'checker') { RV.follow = true; rvSync(); pickPreview(); }      // the game's play is the one explained
    if (X.mode === 'deeper' && X.rollout && (S.res.kind === 'checker' ? X.rollout.plays : S.pos.cube.owner !== 2)) {
      if (X.rollout.preset) { if (bgLive()) await bgWait(); say(`Rolling out ${S.res.kind === 'checker' ? 'the plays' : 'the cube decision'} on this device, as the review page did…`); }
      else say('Rolling out the cube decision on this device, as the quiz did…');
      S.roPreset = RO_PRESETS[X.rollout.preset] ? X.rollout.preset : 'standard'; await startRollout();
      if (RV.qxStop) throw new Error('Stopped');
      if (!(S.res.rollout && S.res.rollout.done)) throw new Error('The rollout stopped');
    }
    if (!(await rulesReady(true))) throw new Error(RULES_MISSING);      // (S4, item 7: 3 tries, then this message)
    // (29 December 2026) another play of the list: its row selected, the game's play as it is; what was rolled out by hand put in with its results
    if (X.pick) { const i = rvSelRow({ cmp: X.pick.name, cmpB: X.pick.b }); if (i < 0) throw new Error('its play is not in the list'); RV.follow = false; S.sel = i; pickPreview(); }
    let bgw = null;                                         // (hand-off chat 4) the background pass ends first, as the analyzer's Explain waits
    bgOn(S.res);                                            // (the play selected above may ask for more, as in openExplain)
    if (bgLive()) { say('Finishing the engine’s list…'); bgw = await bgWait(); if (RV.qxStop) throw new Error('Stopped'); }
    if (X.rolled) rvRoPut(JSON.parse(JSON.stringify(X.rolled)));
    say('Gathering the facts on this device…');
    const tq0 = performance.now();
    const t = explainTarget();
    const prompt = nameSwap(S.res.kind === 'checker' ? promptChecker(t, await gatherChecker(t)) : promptCube(t, await gatherCube()));
    if (RV.qxStop) throw new Error('Stopped');
    const said = X.said && X.q ? { text: String(X.said.text || ''), deep: JSON.parse(JSON.stringify(X.said.deep || [])).map((d) => ({ q: String(d.q || ''), text: String(d.text || ''), level: 'high', state: 'done', step: '' })) } : {};
    x = S.explain = { bgw, t, text: String(X.quick || ''), by: '', check: null, prompt, deep: [], ...(POS ? posJobSaid(t) : said), state: 'done', step: '', err: '', qDraft: X.q || '' };
    if (X.mode === 'ahead') {                               // (24 December 2026) the engine's part of a Medium or High alone, its answers kept by BG Play (X.jobs)
      const st = (m) => say(m); st.calls = []; await deepEnginePass(x, st); if (RV.qxStop) throw new Error('Stopped');
      X.onDone({ ahead: true }); return;
    }
    if (X.mode === 'copy') { X.onDone({ title: t.title, copy: copy() }); return; }
    if (!sampleFn) throw new Error('Claude is not available to this tile here');
    if (X.mode === 'quick') {                               // the quick explanation: one call, as the analyzer's Explain makes it
      say('Claude is writing the quick explanation…'); const tq1 = performance.now();
      const ctrl = new AbortController(), stop0 = X.abort; X.abort = () => { stop0(); try { ctrl.abort(); } catch (e) {} };
      const qp = prompt + nameSwap(QUICK_TASK), r = await sampleFn(qp, { ...QUICK_MODEL, signal: ctrl.signal, onText: ({ text }) => { try { X.onText(text); } catch (e) {} } })
        .catch((e) => { throw claudeWhy(e) ? Object.assign(new Error(claudeSays(e)), { busy: claudeWhy(e), quick: { prompt: qp, opts: { ...QUICK_MODEL }, method: METHOD_VERSION, tile: timingTile(), error: String(e.message || '').slice(0, 250) } }) : e; });
      if (RV.qxStop) throw new Error('Stopped');
      x.text = String((r && r.text) || '');
      { const sec = (a, b) => Math.round((b - a) / 100) / 10, tq2 = performance.now();      // before onDone: the host closes this page after it
        timingLog({ level: 'quick', kind: S.res.kind, total: sec(tq0, tq2), steps: [['engine: facts for the quick explanation', sec(tq0, tq1)], ['Claude: quick explanation', sec(tq1, tq2)]] }); }
      X.onDone({ title: t.title, md: x.text, by: whoAnswered(r, QUICK_MODEL), quick: true, copy: copy(), method: METHOD_VERSION, rules: TILE_RULES, at: new Date().toISOString() });
      return;
    }
    let lastStep = '', lastText = '';
    const n0 = x.deep.length;                               // (positions) what was said before a question
    poll = setInterval(() => { const d = x.deep[n0]; if (!d) return; if (d.step !== lastStep) { lastStep = d.step; say(d.step); } if (d.text && d.text !== lastText) { lastText = d.text; try { X.onText(d.text); } catch (e) {} } }, 300);
    await runDeeper(null, X.level);                         // Medium or High: the writer and the fact verifier at that effort
    clearInterval(poll);
    const d = x.deep[n0];
    if (!d || d.state !== 'done') throw Object.assign(new Error((d && d.err) || 'The deeper analysis did not finish'), { busy: (d && d.busy) || '' });
    const ck = rvCheckCopy(d.check);
    // (x.t, not the title of the tap: the rollout can have put another play first, or turned the verdict: xFollow)
    // what the analysis is about (the play explained and the best play after the deep pass, or the cube actions), so a
    // full game review can tell whether this kept analysis is its own decision's (claude/game-reviews-howto.md)
    let dec = null;
    try {
      const t2 = explainTarget(); dec = { kind: S.res.kind, userName: rvFlip() ? oppName() : meName() };
      if (S.res.kind === 'checker') { if (S.rvPlayed && t2.sel && sameB(t2.sel.b, S.rvPlayed)) Object.assign(dec, { played: t2.sel.name, best: t2.best.name, playedB: S.rvPlayed.slice(), bestB: t2.best.b.slice() }); }
      else Object.assign(dec, { you: /^(Double|Redouble)$/.test(t2.v.you) ? 'Double' : 'No double', opp: String(t2.v.opp || '') });
    } catch (e) { dec = null; }
    X.onDone({ title: x.t.title, md: String(d.text || ''), by: String(d.by || ''), model: d.model || null, tier: d.tier || null, method: d.method || null, level: d.level || null, secs: d.secs || 0, timing: d.timing || null, toolSecs: d.toolSecs || null, check: ck, tools: d.tools || 0, copy: POS ? '' : copy(), dec, rules: d.rules || null, engine: d.engine || null, at: d.at || null, ...(POS ? { pos: POS.made || null } : S.rvItem && S.rvItem.pf ? { pos: pfMade(d, X.q) } : {}) });
  } catch (e) {
    clearInterval(poll);
    try { X.onError(String((e && e.message) || e), copy(), { busy: (e && e.busy) || '', quick: (e && e.quick) || null }); } catch (e2) {}
  }
}
document.addEventListener('keydown', (ev) => {
  if (POS) { if (ev.key === 'Escape' && S.mode === 'recent' && !document.querySelector('.ov.open')) posClose(); return; }
  if (document.querySelector('.ov.open') || S.explain || (ev.target && /INPUT|TEXTAREA/.test(ev.target.tagName))) return;
  if (ev.key === 'ArrowRight') { rvGo(1); ev.preventDefault(); } else if (ev.key === 'ArrowLeft') { rvGo(-1); ev.preventDefault(); } else if (ev.key === 'Escape') rvClose();
});

// ------------------------------------------------------------- positions: "Analyze a position" in BG Play (24 December 2026)
// RVX.pos (app.js posHost) keeps each position in BG Play's database, `pos/<id>`: on(), watch(next, err) (the last 50, newest
// first, live) -> stop, get(id), put(id, fields, answer, base), del(id). The id comes from the XGID (the board, the roll or
// cube, the cube, the score), so the same position analysed again is the same document. A document:
//   {v, id, xgid, kind, dice: '3-1' | '', score, from: 'photo' | 'xgid' | 'hand', made, at (its last change: the list's order),
//    view: {swap, mirror, flip, pal}, best, rank (posRankNow), quick, deep, ans: [...]}      (as BG Play gives it: app.js posAns; in the store ans is an object by id)
// No photo and no copy text is kept; no list stands inside a list (a play's board and chances are text).
// A kept position opens as it was shown (S.res.frozen): nothing is asked of the engine or of Claude until a button needs it;
// then the engine analyses it again first (posThaw), and the rollouts kept come back into the ranking (the same dice would
// give the same figures).
const POS_ROWS = 12, posNum = (a) => a.map((v) => String(v)).join(' '), posNums = (t) => String(t || '').split(' ').filter(Boolean).map(Number);
const posCopy = (x) => JSON.parse(JSON.stringify(x));
function posHash(t) {          // 106 bits of the text, as letters and digits
  const one = (seed) => { let a = 0xdeadbeef ^ seed, b = 0x41c6ce57 ^ seed; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909); return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36); };
  return `${one(0)}${one(7)}`;
}
const posId = (xgid) => posHash(String(xgid).replace(/^XGID=/, ''));
const posScore = (g) => (g.type === 'money' ? `Cash${g.jacoby ? '' : ', no Jacoby'}` : `${g.me}–${g.opp} to ${g.len}${g.crawford ? ', Crawford' : ''}`);
const posWhen = (at) => { const d = new Date(at || 0), n = new Date(); return d.toDateString() === n.toDateString() ? `today ${stampWhen(at).split(', ')[1] || ''}` : stampWhen(at); };
// ---- this browser's own settings: the game type and score last set, the workers, the rollout; the colours and the side of
// the home board are BG Play's each time
function posLoad() {
  let r = null; try { r = JSON.parse(localStorage.getItem('bgplay-pos') || 'null'); } catch (e) {}
  if (r && r.game && r.game.type) S.game = { ...S.game, ...r.game };
  if (r && r.workers) { S.workers = r.workers; S.workersSet = true; }
  if (r && r.roPreset) S.roPreset = r.roPreset;
  POS.game = { ...S.game }; posLook();
}
function posSave() {
  if (RVX.qx) return;                                 // (a job's page leaves this browser's settings alone)
  if (S.mode !== 'recent' && !POS.link && !(S.res && S.res.frozen)) POS.game = { ...S.game };
  try { localStorage.setItem('bgplay-pos', JSON.stringify({ v: 1, game: POS.game, workers: S.workersSet ? S.workers : 0, roPreset: S.roPreset })); } catch (e) {}
}
function posLook() { const o = RVX.opts || {}; S.colorSwap = !!o.swapColour; S.mirror = !!o.mirror; S.flipView = false; S.palette = null; applyLook(); }
function posLast() { try { const s = JSON.parse(localStorage.getItem('bgplay-pos-last') || 'null'); return s && s.board && s.board.length === 26 ? s : null; } catch (e) { return null; } }
// (the user, 24 December 2026) in the Claude app on Android the page's camera button opens the gallery: its web view does not
// pass on `capture`
const posCam = () => (POS && /; wv\)/.test(navigator.userAgent) ? '<div class="small muted" id="posCam" style="margin-top:5px">In the Claude app this opens your gallery. Take the picture with your camera first.</div>' : '');
// ---- the list
function posBoot() {
  if (RVX.qx) return;                                 // (a job's position, written out of sight: posJobStart)
  const st = RVX.pos.start ? posCopy(RVX.pos.start) : null; POS.play = !!st;
  if (RVX.pos.only) { document.body.classList.add('pos'); return posStart(st || {}); }
  RVX.pos.page = { at: posShown, tell: posTold, go: posGo, push: posPush, look: posLookAt, close: posClose, end: posOver, sleep: rvSleep, wake: rvWake };
  POS.tick = setInterval(() => { if (S.explain && S.explain.deep && S.explain.deep.some((d) => d.h1)) posSync();
    if (POS.chips && S.mode === 'setup' && !IMP && RVX.pos.from && JSON.stringify(RVX.pos.from.chips()) !== JSON.stringify(POS.chips)) render(); }, 1000);      // (your past positions come in while the screen is open)
  S.mode = 'recent'; document.body.classList.add('pos');
  const el = document.createElement('div'); el.id = 'posList'; el.innerHTML = '<div id="posIn"></div>'; document.body.appendChild(el);
  const late = setTimeout(() => { if (POS.state === 'load') { POS.state = 'late'; render(); } }, 10000);
  POS.stop = RVX.pos.watch((L) => {
    clearTimeout(late); POS.state = 'ok'; POS.list = posCopy(L).filter((d) => d && d.v === 1 && d.xgid);
    const mine = POS.doc && POS.list.find((d) => d.id === POS.doc.id); if (mine && String(mine.at) > String(POS.doc.at || '')) { POS.doc = mine; posNewer(); }      // (another device's newer one)
    if (S.mode === 'recent') render();
  }, (why) => { clearTimeout(late); if (POS.state !== 'ok') { POS.state = why === 'none' ? 'none' : 'err'; if (S.mode === 'recent') render(); } });
  if (RVX.pos.link) posFromLink(posCopy(RVX.pos.link));
  if (st) { posStart(st); if (st.again && RVX.pos.from && RVX.pos.from.ask && posSrc().w) { posOdOpen(); posOdAsk(); } }      // (New position of an On demand start)
}
// ---- Play From Position (25 December 2026): this screen sets a game's start up too. RVX.pos: play(position) -> '' (the page then
// closes and BG Play starts the game) or why it can't be played; start: the setup screen at once, with that position (Edit
// position: { board, cube, dice, game, flip }) or a new one ({}); only (the offline app): setup alone, no list, no analysis.
function posStart(st) {
  posNew(); if (!st.board) return;
  Object.assign(S, { board: st.board, cube: st.cube, dice: st.dice, decision: st.dice ? 'checker' : 'cube', game: { ...S.game, ...st.game }, flipView: !!st.flip });
  if (st.flip) { S.colorSwap = !S.colorSwap; applyLook(); }      // (the user at the bottom keeps the colour of the game)
  const f = st.src; if (f && ['xgid', 'photo', 'game'].includes(f.k)) POS.from = f.k; else if (f && f.k !== 'hand') { POS.src = f; POS.src0 = f.ed ? '' : posAsIs(); }
  render();
}
// (30 December 2026) a position from a link (app.js posLink): on the setup screen, and ranked as after Analyze once the engine is ready (also after a Retry), unless it was changed meanwhile.
// Its game type and score are the link's, not the ones last set here: they are not kept for the next new position (posSave).
async function posFromLink(st) {
  POS.play = false; posStart({ ...st, src: { k: 'xgid' } }); const due = POS.link = {}, x = toXgid(), still = () => POS.link === due && S.mode === 'setup' && toXgid() === x;
  while (still() && engineState !== 'ready') await bgSleep(50);
  if (still() && !problems().length) analyze();
}
// ---- (chat 6, 26 December 2026) the block "Start from", on a setup screen opened to play: RVX.pos.from (app.js pfFrom): chips()
// -> what there is, draw(chip, the start on screen) -> a start, recent() -> the last starting positions. POS.src: the chip
// (or the On demand words) what is on screen came from, POS.src0 the position as it was drawn, to tell one changed by hand.
const posAsIs = () => { const p = posPlayBase(); return JSON.stringify([p.board, p.cube, p.dice, p.game, p.flip]); };
function posSrc() {
  if (S.mode === 'setup' && isEmpty()) POS.src = null;
  if (POS.from !== 'hand' || !POS.src) return { k: POS.from || 'hand' };
  const { ed, ...f } = POS.src; return posAsIs() === POS.src0 ? f : { ...f, ed: 1 };
}
// A start onto the setup screen. The side at the bottom is the user's and keeps its colour, also when they had turned the board
function posPutStart(st) {
  const light = () => S.colorSwap !== S.flipView, was = light(); posStart(posCopy(st));
  if (light() !== was) { S.colorSwap = !S.colorSwap; applyLook(); render(); }
}
function posPick(k, x) {
  const r = RVX.pos.from.role(k) ? { r: 1 } : {}, src = k === 'taco' ? { k, n: x, ...r } : k === 'past' ? { k, c: x } : { k, ...r }, st = RVX.pos.from.draw(src, posCopy(posPlayBase()));
  if (!st) return toast('None of these yet', 2500); posPutStart(st); const l = $('posLine'); if (l) l.scrollIntoView({ block: 'nearest' });
}
// the chip's other role: the same position, you on its other side
function posRole(r) { const f = posSrc(); if (!!f.r !== !!r) posPutStart(RVX.pos.from.turn(posCopy({ ...posPlayBase(), src: f }), r)); }
let posFold = false; try { posFold = localStorage.getItem('bgplay-pf-fold') === '1'; } catch (e) {}
function posFolded(open) { if (open === !posFold) return; posFold = !open; try { localStorage.setItem('bgplay-pf-fold', posFold ? '1' : ''); } catch (e) {} }
function posFromHtml() {
  const F = POS && POS.play && posPlayable() && RVX.pos.from; if (!F) return '';
  const c = POS.chips = posCopy(F.chips()), f = posSrc(), b = (label, js, on, dis, t) => `<button class="${on ? 'on' : ''}" onclick="${js}" ${dis ? 'disabled' : ''} ${t ? `title="${esc(t)}"` : ''}>${label}</button>`;
  const line = f.line ? `${esc(f.line)}${f.ed ? ' Changed by hand.' : ['taco', 'ace', 'past'].includes(f.k) ? ' <span class="muted">Tap again for another.</span>' : ''}` : '';
  return `<details class="pfrom" id="posFrom" ${posFold ? '' : 'open'} ontoggle="posFolded(this.open)"><summary><b>Start from</b>${posFold && line ? ` <span class="small">${line}</span>` : ''}</summary>
      <div class="pfr pfn"><span>TACO</span>${[8, 7, 6, 5, 4, 3, 2, 1, 0].map((n) => b(n, `posPick('taco', ${n})`, f.k === 'taco' && f.n === n, false, `TACO-${n}`)).join('')}</div>
      <div class="pfr">${b('Ace-point bear-off', "posPick('ace')", f.k === 'ace')}${c.od ? b('On demand', 'posOdOpen()', f.k === 'od') : ''}${b('Recent starts', 'posStarts()', false, !F.recent().length)}</div>
      ${c.past ? `<div class="small muted">Your past positions</div><div class="pfr">${c.past.map((x) => b(`${esc(x.name)} <span class="n">${x.n}</span>`, `posPick('past', '${x.c}')`, f.k === 'past' && f.c === x.c, !x.n, `${x.n} position${x.n === 1 ? '' : 's'} from your games`)).join('')}</div>` : ''}
      ${['taco', 'ace'].includes(f.k) ? `<div class="pfrole" id="posRole"><span>You play:</span><div class="seg">${(f.k === 'taco' ? ['turning it around', 'closed out'] : ['bearing off', 'holding the ace point']).map((t, i) => b(t, `posRole(${i})`, !!f.r === !!i)).join('')}</div></div>` : ''}
      ${line ? `<div class="small" id="posLine">${line}</div>` : ''}
      <label class="pfread"><input type="checkbox" id="posRead" ${F.read() ? 'checked' : ''} onchange="RVX.pos.from.setRead(this.checked)"><span><b>Read it first</b>: name its kind and the favourite</span></label>
    </details>`;
}
// The sheet over the setup screen: the recent starts
function posSheet(h) {
  let o = $('ovFrom'); if (!o) { o = document.createElement('div'); o.className = 'ov'; o.id = 'ovFrom'; o.innerHTML = '<div class="sheet" id="fromSheet"></div>'; o.addEventListener('click', (e) => { if (e.target === o) closeOv(); }); document.body.appendChild(o); }
  $('fromSheet').innerHTML = h; o.classList.add('open'); $('fromSheet').scrollTop = 0;
}
// On demand: the words, one call to Claude (app.js pfAsk), the position on the setup screen. POS.od: { w, busy, msg, job }
const posOdLive = (J) => !!(POS.od && POS.od.job === J && $('ovFrom') && $('ovFrom').classList.contains('open') && $('odText'));
function posOdOpen() { const f = posSrc(); POS.od = { w: (POS.od && POS.od.w) || f.w || '', busy: false, msg: '', job: null }; posOdHtml(); setTimeout(() => { const t = $('odText'); if (t && !POS.od.busy) t.focus(); }, 60); }
function posOdHtml() {
  const o = POS.od;
  posSheet(`<div class="bar-top"><h3 style="flex:1;margin:0">On demand</h3><button class="icon" onclick="closeOv()" aria-label="Close">✕</button></div>
    <p class="small" style="margin:6px 0">Say in your own words what you want to play. Claude sets it up, and you see it before you play.</p>
    <textarea id="odText" rows="3" maxlength="400" ${o.busy ? 'disabled' : ''} oninput="POS.od.w = this.value" onkeydown="if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); posOdAsk(); }" placeholder="e.g. my 20 point anchor against their stacked board, I'm 20 pips behind">${esc(o.w)}</textarea>
    ${o.busy ? '<p class="status"><span class="run">Asking Claude…</span></p>' : o.msg ? `<p class="small" id="odMsg" role="alert">${esc(o.msg)}</p>` : ''}
    <div class="row"><button onclick="closeOv()">Cancel</button><button class="primary go" id="odGo" ${o.busy ? 'disabled' : ''} onclick="posOdAsk()">Set it up</button></div>`);
}
async function posOdAsk() {
  const o = POS.od; if (!o || o.busy) return; const w = String(o.w || '').trim(), f = posSrc(), J = {}; if (!w) { o.msg = 'Write what you want first.'; return posOdHtml(); }
  Object.assign(o, { busy: true, msg: '', job: J }); posOdHtml(); let r;
  try { r = posCopy(await RVX.pos.from.ask({ words: w, you: S.flipView ? oppName() : meName(), opp: S.flipView ? meName() : oppName(), last: f.k === 'od' && f.w === w ? posPlayBase() : null })); } catch (e) { r = { no: 'Claude can\'t answer just now: try again in a moment.' }; }
  if (!posOdLive(J)) return; o.busy = false; o.job = null;            // (closed meanwhile: nothing changes)
  if (r && r.st) { const was = posPlayOf(), sel = POS.from; posPutStart(r.st); const p = problems().filter((x) => x !== 'Set the dice'); if (!p.length) return; posPutStart(was); POS.from = sel; r = { no: `Claude's position could not be used: ${p[0]}.` }; o.w = w; }
  o.msg = (r && r.no) || 'That did not work: try again.'; posOdHtml(); $('odText').focus();
}
const posStartName = (e) => (e.k === 'od' ? `On demand: “${e.w || ''}”` : ['taco', 'ace', 'past'].includes(e.k) ? RVX.pos.from.name(e) : { xgid: 'From an XGID', photo: 'From a photo', game: 'From a game' }[e.k] || 'Set up by hand') + (e.ed ? ', changed by hand' : '');
function posStarts() {
  const L = POS.starts = posCopy(RVX.pos.from.recent()), swap = !!(RVX.opts || {}).swapColour;
  const row = (e, i) => { let x; try { x = parseXgid(e.x); } catch (err) { return ''; }
    return `<div class="prow"><button class="pgo" onclick="posStartAt(${i})">${posMini({ xgid: e.x, view: { flip: !!e.f, swap: swap !== !!e.f, mirror: S.mirror } })}<span class="pt1"><b>${esc(posStartName(e))}</b><br>${esc(posScore(x.game))} · ${e.f ? 'Open Sage' : 'you'} ${x.dice ? `to play ${x.dice[0]}-${x.dice[1]}` : 'to roll'}${(e.k === 'past' || e.k === 'game') && e.l ? `<br>${esc(e.l)}` : ''}<br><span class="muted">${esc(posWhen(e.at))}</span></span></button></div>`; };
  posSheet(`<div class="bar-top"><h3 style="flex:1;margin:0">Recent starts</h3><button class="icon" onclick="closeOv()" aria-label="Close">✕</button></div><div class="pstarts">${L.map(row).join('')}</div>`);
}
function posStartAt(i) {
  const e = (POS.starts || [])[i]; if (!e) return; let x; try { x = parseXgid(e.x); } catch (err) { return toast('This start can\'t be read'); }
  posPutStart({ ...x, flip: !!e.f, src: { k: e.k, ...(e.n != null ? { n: e.n } : {}), ...(e.r ? { r: 1 } : {}), ...(e.c ? { c: e.c } : {}), ...(e.w ? { w: e.w } : {}), ...(e.l ? { line: e.l } : {}), ...(e.ed ? { ed: 1 } : {}) } });
}
const posPlayable = () => !!(POS && RVX.pos.play && !RVX.qx);
const posPlayBase = () => { const P = S.mode === 'results' && S.pos ? S.pos : { board: S.board, cube: S.cube, dice: S.decision === 'checker' ? S.dice : null, game: S.game }; return { board: P.board, cube: P.cube, dice: P.dice || null, game: P.game, flip: !!S.flipView }; };
const posPlayOf = () => ({ ...posPlayBase(), src: posSrc() });
function posPlay() {
  const p = posCopy(posPlayOf()); let why = ''; try { why = String(RVX.pos.play(p) || ''); } catch (e) { why = String((e && e.message) || e); }
  if (why) { POS.no = { k: JSON.stringify(p), why }; render(); return; }
  impAnalyzed(); posClose();
}
const posNoHtml = () => (POS.no && POS.no.k === JSON.stringify(posPlayOf()) ? `<div class="small" id="posNo" role="alert">${esc(POS.no.why)}</div>` : '');
// the foot of the setup screen: Analyze, and Play from here beside it (the one the screen was opened for in colour)
function posGoHtml(analyzeBtn) {
  if (!posPlayable()) return analyzeBtn;
  const play = `<button class="${POS.play ? 'primary ' : ''}go" id="posPlay" onclick="posPlay()">Play from here</button>`, a = POS.play ? analyzeBtn.replace('class="primary go"', 'class="go"') : analyzeBtn;
  return `${RVX.pos.only ? play : `<div class="row">${POS.play ? play + a : a + play}</div>`}${posNoHtml() || `<div class="small muted" id="posSide">${POS.play ? 'You' : 'From here you'} play ${esc(S.flipView ? oppName() : meName())}, at the bottom; ${posFirst()}. Swap sides to play ${esc(S.flipView ? meName() : oppName())}.</div>`}`;
}
const posFirst = () => { const d = S.decision === 'checker' && S.dice, w = S.flipView ? esc(meName()) : 'you'; return d ? `${w} play${S.flipView ? 's' : ''} ${d[0]}-${d[1]} first` : `${w} roll${S.flipView ? 's' : ''} first`; };
const posProb = (t) => (POS && POS.play && t === 'Set the dice' ? 'no dice set' : t);
const posPlayRow = () => (!POS ? rvPlayRow() : posPlayable() ? `<div style="display:flex;flex:none"><button id="posPlay" style="flex:1" onclick="posPlay()">Play from here</button></div>${posNoHtml()}` : '');
function posRender() {
  const el = $('posList'); if (!el) return false;
  const on = S.mode === 'recent'; el.classList.toggle('open', on); if (!on) return false;
  const h = posListHtml(); if (POS.html !== h) { POS.html = h; $('posIn').innerHTML = h; }
  return true;
}
// what the queue has of a position, for its row: being written, queued, failed, and an explanation not opened yet
function posMarks(d, J) {
  const L = J.filter((j) => j.ref === d.id), mk = (c, t) => ` <span class="rvmk ${c}">${esc(t)}</span>`, run = L.find((j) => j.ph === 'run'), n = L.filter((j) => j.ph === 'wait').length, q = L.find((j) => j.ph === 'quiet');
  return (run ? mk('writing', `writing on ${run.name}`) : '') + (q ? mk('failed', `${q.name} stopped reporting`) : '') + (n ? mk('queued', n > 1 ? `${n} queued` : 'queued') : '')
    + (L.some((j) => j.ph === 'fail' && (j.isNew || !j.q) && !posSince(j, d)) ? mk('failed', 'failed') : '') + (L.some((j) => j.ph === 'done' && j.isNew) ? mk('new', 'New') : '');
}
function posState(d) {
  const lv = d.deep ? (d.deep.level === 'medium' ? 'medium' : 'high') : '', n = (d.ans || []).length;
  const a = lv ? `<span class="rvmk ${lv}">${XLEVELS[lv].name}</span>` : d.quick ? '<span class="rvmk">Quick only</span>' : '<span class="muted">Not explained</span>';
  return a + (n ? ` <span class="muted">${n} answer${n === 1 ? '' : 's'}</span>` : '');
}
function posListHtml() {
  const L = POS.list || [], J = posJobs();
  const note = POS.state === 'load' ? 'Loading your positions…' : POS.state === 'late' || POS.state === 'err' ? 'Your kept positions can\'t be reached now. You can still analyze a new one.'
    : POS.state === 'none' ? 'Positions can\'t be kept on this device now. You can still analyze one.' : L.length ? '' : 'None yet. Every position you analyze is kept here, with its explanations.';
  return `<div class="ptop"><b>Analyze a position</b><button class="icon rvx" onclick="posClose()" title="Back to BG Play" aria-label="Back to BG Play">✕</button></div>
    <button class="primary pnew" onclick="posNew()">New position</button>
    <h3>Recent positions</h3>${note ? `<div class="muted" id="posNote">${note}</div>` : ''}
    ${L.map((d) => (POS.ask === d.id ? `<div class="prow" data-id="${esc(d.id)}"><div class="pask">Delete this position and its explanations? This can't be undone.<div class="row" style="margin-top:8px"><button onclick="posDel('${esc(d.id)}', true)" style="color:var(--bad)">Delete</button><button onclick="posDel('')">Keep it</button></div></div></div>`
    : `<div class="prow" data-id="${esc(d.id)}"><button class="pgo" onclick="posOpen('${esc(d.id)}')">${posMini(d)}<span class="pt1"><b>${d.dice ? `To play ${esc(d.dice)}` : 'Cube'}</b> <span class="muted">${esc(d.score || '')}</span><br>${esc(d.best || '')}<br><span class="muted">${esc(posWhen(d.at))}</span> · ${posState(d)}${posMarks(d, J)}</span></button><button class="pdel" onclick="posDel('${esc(d.id)}')" aria-label="Delete this position">Delete</button></div>`)).join('')}`;
}
// A small board: the points, the checkers (a number from the sixth on), the bar; the way it lay on screen, in its colours
function posMini(d) {
  let b = null; try { b = parseXgid(d.xgid).board; } catch (e) { return ''; }
  const v = d.view || {}, P = fixPalette(v.pal), hx = (c, f) => (P && /^#[0-9a-f]{6}$/i.test(c.fill) ? [c.fill, edgeOf(hexRgb(c.fill)), lumOf(hexRgb(c.fill)) > 0.6 ? '#222' : '#fff'] : [`var(--c-${f})`, `var(--c-${f}-edge)`, `var(--c-${f}-ink)`]);
  const blue = hx(P && P.dark, 'blue'), white = hx(P && P.light, 'white'), me = v.swap ? white : blue, op = v.swap ? blue : white;
  const W = 140, H = 100, w = 10.5, bw = 8, x0 = 3, X = (c) => x0 + c * w + (c > 5 ? bw : 0);
  const T = (P && P.board) || { felt: 'var(--felt)', odd: 'var(--pt1)', even: 'var(--pt2)', bar: 'var(--frame)' };      // (a photo's own board)
  let s = `<rect width="${W}" height="${H}" fill="${T.felt}"/><rect x="${x0 + 6 * w}" width="${bw}" height="${H}" fill="${T.bar}"/>`;
  const pile = (cx, top, n, mine) => { const c = mine ? me : op, k = Math.min(n, 5), r = 4.6; for (let i = 0; i < k; i++) s += `<circle cx="${cx}" cy="${top ? 5.6 + i * 8.9 : H - 5.6 - i * 8.9}" r="${r}" fill="${c[0]}" stroke="${c[1]}" stroke-width=".9"/>`;
    if (n > 5) s += `<text x="${cx}" y="${(top ? 5.6 + 4 * 8.9 : H - 5.6 - 4 * 8.9) + 2.7}" font-size="7.6" font-weight="700" text-anchor="middle" fill="${c[2]}">${n}</text>`; };
  for (let p = 1; p <= 24; p++) {
    const { c, top } = BOARD.col(p, v.mirror, v.flip);
    const x = X(c); s += `<path d="${top ? `M${x} 0h${w}l${-w / 2} 42z` : `M${x} ${H}h${w}l${-w / 2} -42z`}" fill="${p % 2 ? T.odd : T.even}"/>`;
    if (b[p]) pile(x + w / 2, top, Math.abs(b[p]), b[p] > 0);
  }
  const bx = x0 + 6 * w + bw / 2, bar = (n, mine, top) => { if (!n) return; const c = mine ? me : op, y = top ? 38 : 62; s += `<circle cx="${bx}" cy="${y}" r="4.6" fill="${c[0]}" stroke="${c[1]}" stroke-width=".9"/>${n > 1 ? `<text x="${bx}" y="${y + 2.7}" font-size="7.6" font-weight="700" text-anchor="middle" fill="${c[2]}">${n}</text>` : ''}`; };
  bar(b[25], true, !!v.flip); bar(b[0], false, !v.flip);
  return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${s}</svg>`;
}
function posDel(id, sure) {
  if (!sure) { POS.ask = id; render(); return; }
  POS.ask = ''; if (POS.doc && POS.doc.id === id) { POS.doc = null; POS.id = ''; }
  const L = POS.list; POS.list = (L || []).filter((d) => d.id !== id); render();
  RVX.pos.del(id).then((ok) => { if (!ok) { POS.list = L; render(); toast('It could not be deleted: try again when you are online', 3500); } });
}
// ---- going between the screens
function posBtn(k) { if (POS && RVX.pos.only && k !== 'x') return ''; return !POS ? '' : k === 'x' ? '<button class="icon rvx" onclick="posClose()" title="Back to BG Play" aria-label="Back to BG Play">✕</button>' : '<button class="prec" onclick="posHome()">Recent</button>'; }
function posEnd() {            // what is on screen ends: an import, an explanation, an analysis (kept as far as it got)
  closeOv(); if (S.explain) closeExplain();
  if (S.mode === 'results') backToSetup();
  if (IMP) { impFree(); IMP = null; }
}
function posHome() { posEnd(); posLook();      // (a photo's checker colours are its own position's)
  POS.ask = ''; S.res = null; S.mode = 'recent'; render(); $('posList').scrollTop = 0; }
function posNew() {
  posEnd(); posLook(); S.board = START.slice(); S.dice = null; S.decision = 'checker'; S.placing = 1; S.cube = { value: 1, owner: 0 }; S.game = { ...POS.game };
  S.res = null; POS.doc = null; POS.id = ''; POS.from = 'hand'; POS.src = null; POS.link = null; S.mode = 'setup'; render();
}
function posOver() { try { if (S.mode === 'results') posKeepRank(true); if (IMP) impFree(); if (POS.stop) POS.stop(); clearInterval(POS.tick); } catch (e) { /* closing all the same */ } }
function posClose() { posOver(); rvClose(); }
function posXgid() { POS.from = 'xgid'; if (S.mode !== 'setup') { const b = S.board, c = S.cube, d = S.dice, k = S.decision, g = S.game; backToSetup(); Object.assign(S, { board: b, cube: c, dice: d, decision: k, game: g }); } }
// ---- a kept position on screen, as it was shown
function posOpen(id) {
  const d0 = (POS.list || []).find((d) => d.id === id); if (!d0) return;
  const j = posJobs(id).filter((o) => o.isNew).pop();                      // one not opened yet: its explanation at once, as from the list of explanations
  if (posShow(posCopy(d0), j ? j.sel : null) && j) posOpenX();
}
// Explain, where there is something to read: never a new quick explanation by itself
function posOpenX() { if (S.res.kind === 'checker' && ranked().length < 2) return false; const t = explainTarget(); if (!posKept(t) && !posJobs(POS.id, posTgt(t).sel).some((j) => j.ph !== 'done')) return false; POS.opened = openExplain(); return true; }
// sel: the play to select ('' for a cube decision; null: the one the kept explanation is about). -> on the results screen
function posShow(d, want) {
  const id = d.id; let x = null; try { x = parseXgid(d.xgid); } catch (e) { toast('This position can\'t be read'); return false; }
  gen++; POS.doc = d; POS.id = id; POS.src = null; POS.link = null; POS.from = d.from || 'hand'; POS.ask = ''; POS.fin = null; POS.got = null;
  Object.assign(S, { board: x.board, cube: x.cube, dice: x.dice, decision: x.dice ? 'checker' : 'cube', game: x.game, placing: 1, explain: null, preview: null, sel: 0 });
  const v = d.view || {}; S.colorSwap = !!v.swap; S.mirror = !!v.mirror; S.flipView = !!v.flip; S.palette = fixPalette(v.pal); applyLook();
  if (!d.rank) { S.res = null; S.mode = 'setup'; render(); return false; }
  S.pos = { board: S.board.slice(), dice: S.dice ? S.dice.slice() : null, cube: { ...S.cube }, game: { ...S.game }, g: gameG() };
  S.res = posRes(d); S.mode = 'results';
  const e = d.deep || posNewest(d); if (S.res.kind === 'checker') selKeep(want || (e && e.sel) || d.rank.sel);
  pickPreview(); render(); return true;
}
const posNewest = (d) => [d.quick, d.deep, ...(d.ans || [])].filter(Boolean).sort((a, b) => (String(a.at) < String(b.at) ? 1 : -1))[0] || null;
const posL = (t) => { const [nd, dt, dp, bv, p0, p1, p2, p3, p4, se1, se2] = posNums(t); return { equity_nd: nd, equity_dt: dt, equity_dp: dp, is_beaver: !!bv, probs: [p0, p1, p2, p3, p4], ...(se1 != null ? { nd_se: se1, dt_se: se2 } : {}) }; };
const posLt = (L) => posNum([L.equity_nd, L.equity_dt, L.equity_dp, L.is_beaver ? 1 : 0, ...L.probs, ...(L.nd_se != null ? [L.nd_se, L.dt_se] : [])]);
const posRo = (r) => ({ e: r.roe, se: r.rose, p: posNums(r.rop), ...(r.eng ? { eng: r.eng } : {}) });          // (eng: made by another engine build)
// (29 December 2026) a position's kept rollouts name the engine build that made them; those kept before that have none: they are of the
// builds before the two repairs (shared/rolls.js FIXED). As the page has them: eng only where it is another build's. Shown as they
// are; a Medium or High does not rest on them, it rolls out again
function posOwn(k) {
  const of = (x) => { const { eng, ...y } = x; return eng === ROLLOUT.ENGINE_V ? y : { ...y, eng: eng || 'before 29 December 2026' }; };
  return !k ? k : { ...k, ...(k.ro ? { ro: of(k.ro) } : {}), ...(k.rows ? { rows: k.rows.map((r) => (r.roe != null ? of(r) : r)) } : {}) };
}
function posRes(d) {
  const k = posOwn(d.rank), out = { kind: d.kind, depth: k.lv, t: [], plays: [], levels: {}, rollout: null, done: true, run: gen, frozen: { at: d.at, n: k.n || 0, done: !!k.done } };
  if (k.ro) out.rollout = { done: true, prog: {}, label: k.ro.label, preset: k.ro.preset, ...(k.ro.eng ? { eng: k.ro.eng } : {}), ...(k.ro.L ? { L: posL(k.ro.L) } : {}) };
  if (d.kind === 'cube') { for (const n of [1, 2, 3, 4]) if (k['l' + n]) out.levels[n] = posL(k['l' + n]); return out; }
  const bk = k.book ? JSON.parse(k.book) : null; if (bk) out.book = bk; if (k.floor) out.bookFloored = k.floor;
  out.plays = k.rows.map((r) => { const p = { name: r.n, b: keyBoard(r.b), lv: r.lv, e: r.e, own: r.own, err: r.err, probs: posNums(r.p) }; if (r.roe != null) { p.ro = posRo(r); p.roPreset = r.rops; }
    if (r.un) p.unlisted = true; if (bk && r.bi != null) p.book = bk.plays[r.bi]; p.ref = p; return p; });
  if (bk) bk.plays.forEach((x, i) => { x.ref = out.plays.find((p) => p.book === x) || out.plays[0]; });
  return out;
}
function posStatus(r) {
  const f = r.frozen, how = r.rollout ? `✓ Rollout</b> · ${esc(r.rollout.label)}` : r.book ? `✓ ${r.book.turn < 3 ? 'XG opening book' : 'Stored 3-ply'}</b>` : r.kind === 'checker' && f.n < 2 ? 'Only one legal play</b>' : `✓ ${f.done ? 4 : r.depth}-ply</b>`;
  return `<div class="status"><b>${how} · kept</div>`;
}
function posNote(r) {
  if (!POS || !r.frozen) return '';
  const more = r.kind === 'checker' && r.frozen.n > r.plays.length ? ` The first ${r.plays.length} of ${r.frozen.n} plays.` : '';
  return `<p class="booknote" id="posKept">Kept ${esc(posWhen(r.frozen.at))}.${more} <button style="min-height:28px;margin-left:4px" onclick="posAgain()">Analyze again</button></p>`;
}
// The Explain button over a play (or cube decision) whose explanation is kept
function posRead() { if (!POS || !S.res || !(S.res.frozen || S.res.done) || (S.res.kind === 'checker' && ranked().length < 2)) return ''; const K = posKept(explainTarget()); return !K ? '' : K.deep ? `Read the ${XLEVELS[levelOf(K.deep.level)].name}` : 'Read the explanation'; }
// ---- what is kept
function posAt() {             // an analysis starts: its document, if there is one (the list has it, or the database)
  if (RVX.qx) return;
  const id = posId(toXgid(S.pos)); try { localStorage.setItem('bgplay-pos-last', JSON.stringify({ board: S.board, dice: S.dice, decision: S.decision, cube: S.cube })); } catch (e) {}
  if (POS.id === id && POS.doc) return;
  POS.id = id; POS.last = ''; POS.doc = posCopy((POS.list || []).find((d) => d.id === id) || null); POS.got = null;
  if (!POS.doc) POS.got = RVX.pos.get(id).then((d) => { if (d && POS.id === id && !POS.doc) POS.doc = posCopy(d); }).catch(() => {});
}
// The ranking as it is shown now, small: the first 12 plays (and any other one rolled out, or selected), or the cube's levels
function posRankNow(part) {
  const r = S.res; if (!r || r.frozen || r.error || !S.pos || S.mode !== 'results' || (part ? !(r.depth >= 2) : !r.done)) return null;
  const ro = r.rollout && r.rollout.done ? { label: r.rollout.label, preset: r.rollout.preset, eng: r.rollout.eng || ROLLOUT.ENGINE_V, ...(r.rollout.L ? { L: posLt(r.rollout.L) } : {}) } : null;
  const k = { lv: r.depth, done: !!r.done, ...(ro ? { ro } : {}) };
  if (r.kind === 'cube') { const L = cubeLevel(); if (!L) return null; for (const n of [1, 2, 3, 4]) if (r.levels[n]) k['l' + n] = posLt(r.levels[n]); return { rank: k, best: cubeVerdict(L, S.pos.cube, S.pos.game).title }; }
  const L = ranked(); if (!L.length) return null;
  const bk = r.book && !r.plays.some((p) => p.ro) ? r.book : null, sel = L[S.sel];
  k.n = L.length; k.sel = sel ? sel.name : ''; if (r.bookFloored) k.floor = String(r.bookFloored);
  if (bk) k.book = JSON.stringify({ ...bk, plays: bk.plays.map(({ ref, ...p }) => p) });
  k.rows = L.filter((p, i) => i < POS_ROWS || p.ref.ro || p === sel).map((p) => ({ n: p.name, b: posKey(p.b), lv: p.lv, e: p.e, own: p.own, err: p.err, p: posNum(p.probs || []),
    ...(p.ref.ro ? { roe: p.ref.ro.e, rose: p.ref.ro.se || 0, rop: posNum(p.ref.ro.p || []), rops: p.ref.roPreset, eng: p.ref.ro.eng || ROLLOUT.ENGINE_V } : {}), ...(p.unlisted ? { un: 1 } : {}), ...(bk && p.book ? { bi: bk.plays.indexOf(p.book) } : {}) }));
  return { rank: k, best: L[0].name };
}
function posFields(R) { const D = POS.doc && POS.doc.id === POS.id ? POS.doc : null; return posFieldsOf(R, POS.id, (D && D.from) || POS.from, D && D.made); }
function posFieldsOf(R, id, from, made) {
  const p = S.pos, now = new Date().toISOString();
  return { v: 1, id, xgid: toXgid(p), kind: S.res.kind, dice: p.dice ? `${p.dice[0]}-${p.dice[1]}` : '', score: posScore(p.game), from, made: made || now, at: now,
    view: { swap: !!S.colorSwap, mirror: !!S.mirror, flip: !!S.flipView !== rvFlip(), pal: plainPalette(S.palette) }, best: R.best, rank: R.rank };
}
const posView0 = (f, D) => (D && D.view && !D.view0 && f.view && (D.quick || D.deep || (D.ans || []).length) && JSON.stringify(posInks(f.view)) !== JSON.stringify(posInks(D.view)) ? { ...f, view0: D.view } : f);          // (posInk)
// kept, and in this page's own copy at once; ans: an answer added to those kept. Resolves to true when it is stored
function posPut(f, ans) {
  const id = POS.id, base = POS.doc && POS.doc.id === id ? POS.doc : null; f = posView0(f, base);
  POS.doc = { ...(base || {}), ...f, ...(ans ? { ans: [...((base && base.ans) || []), ans] } : {}) };
  return Promise.resolve(RVX.pos.put(id, f, ans || null, base)).then((r) => { POS.unkept = r !== true; if (r !== true && r !== 'none' && !POS.told) { POS.told = true; toast('This position could not be kept: ' + String(r || 'the database did not answer').slice(0, 80), 4000); } return r === true; }, () => false);
}
// part: the analysis is left before its end: kept as far as it got, never over a finished one
function posKeepRank(part) {
  if (!POS || !POS.id) return;
  const R = posRankNow(part); if (!R) return;
  const D = POS.doc && POS.doc.id === POS.id ? POS.doc : null, key = POS.id + JSON.stringify([R, S.colorSwap, S.mirror, S.flipView]);
  if (part && (S.res.done || (D && D.rank))) return;
  if (key === POS.last) return; POS.last = key; posPut(posFields(R));
}
// The ranking is done: kept; then, once the background pass (bgDeepen) has ended, the rollouts kept with the position come
// back into it, and it is kept again if it changed
async function posFinish(my) {
  if (POS.got) await POS.got; await bgSleep(0);
  const D = POS.doc, had = D && D.id === POS.id && D.rank && (D.rank.ro || (D.rank.rows || []).some((r) => r.roe != null));
  if (my !== gen) return;
  if (!had) posKeepRank();
  while (my === gen && bgLive() && BG.run.low) await bgSleep(40);          // (its 3-ply part: what waits for this, a rollout or an explanation, does not wait for the 4-ply one)
  if (my !== gen || !S.res || S.res.run !== my) return;
  if (had && !S.res.rollout) posRoBack(posOwn(D.rank));
  posKeepRank();
  (async () => { while (my === gen && bgLive()) await bgSleep(200); if (my === gen && S.res && S.res.run === my) posKeepRank(); })();          // ... and what the 4-ply part changed
}
function posRoBack(k) {
  const r = S.res, was = (ranked()[S.sel] || {}).name;
  if (r.kind === 'checker') for (const x of k.rows || []) { const p = x.roe != null && r.plays.find((y) => (x.b && typeof x.b !== 'string' ? sameB(y.b, x.b) : y.name === x.n)); if (p) { p.ro = posRo(x); p.roPreset = x.rops; } }
  if (k.ro && (r.kind !== 'checker' || r.plays.some((p) => p.ro))) r.rollout = { done: true, prog: {}, label: k.ro.label, preset: k.ro.preset, ...(k.ro.eng ? { eng: k.ro.eng } : {}), ...(k.ro.L ? { L: posL(k.ro.L) } : {}) };
  if (r.kind === 'checker') selKeep(was); pickPreview(); render();
}
async function posSettled() { if (POS.fin) await POS.fin; }
// The engine's own analysis under what is on screen: a kept ranking is analysed again first (the explanation stays open).
// true: there now; false: left meanwhile, or it failed
async function posThaw() {
  const x = S.explain;
  if (S.res && S.res.frozen) {
    const r0 = S.res, name = (ranked()[S.sel] || {}).name;
    while (engineState === 'loading' && S.res === r0 && S.explain === x) await bgSleep(100);
    if (engineState !== 'ready') throw new Error(engineErr || 'the engine is not running'); if (S.res !== r0 || S.explain !== x) return false;
    POS.hold = x; let p; try { p = analyze(); while (S.res === r0 && engineState === 'ready') await bgSleep(10); } finally { POS.hold = null; } await p;
    if (S.res && S.res.error) throw new Error(S.res.error);
    if (!S.res || !S.res.done || S.res.run !== gen || S.mode !== 'results' || S.explain !== x) return false;
    if (S.res.kind === 'checker') { selKeep(name); pickPreview(); }
    if (x && bgLive()) x.bgw = await bgWait();
  }
  const g0 = gen; await posSettled(); return gen === g0 && S.explain === x && S.mode === 'results';
}
function posAgain() { if (engineState !== 'ready') return toast(engineState === 'error' ? engineErr : 'The engine is still starting: try again in a moment', 2500); analyze(); }
async function posLive() { try { return await posThaw(); } catch (e) { toast(String((e && e.message) || e), 3500); return false; } }
// ---- the explanations
// what an explanation is about, and whether a kept one is about t: the same play against the same best one, or the same verdict
// (31 December 2026) A text names the sides by the colours they had when it was written: after Swap colours it said Blue for the side that is White
// now. So each entry keeps those two names (ink: the side on roll's, the other's), and is read with today's in their place, wherever it is shown or
// told to Claude again. One from before has none: the colours the position was kept in then (view0, once they changed; else view).
const posInks = (v) => { const P = fixPalette((v && v.pal) || null), d = (P && P.dark.name) || 'Blue', l = (P && P.light.name) || 'White'; return v && v.swap ? [l, d] : [d, l]; };
function posInk(e, D) {
  if (!e) return e;
  const was = Array.isArray(e.ink) && e.ink.length === 2 ? e.ink.map(String) : posInks(D.view0 || D.view), now = [meName(), oppName()]; if (was[0] === was[1] || (was[0] === now[0] && was[1] === now[1])) return e;
  const re = new RegExp(`(?<![A-Za-z])(${was.slice().sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![A-Za-z])`, 'gi');
  const t = (s) => String(s).replace(re, (x) => { const v = now[x.toLowerCase() === was[0].toLowerCase() ? 0 : 1]; return x === x.toUpperCase() ? v.toUpperCase() : x === x.toLowerCase() ? v.toLowerCase() : v; }), c = e.check;
  return { ...e, md: t(e.md), ink: now, ...(e.q ? { q: t(e.q) } : {}), ...(c && Array.isArray(c.errors) ? { check: { ...c, errors: c.errors.map((o) => ({ ...o, claim: t(o.claim || ''), fix: t(o.fix || ''), why: t(o.why || '') })) } } : {}) };
}
const posTgt = (t) => (S.res.kind === 'cube' ? { sel: '', best: t.v.title, title: t.title } : { sel: t.sel.name, best: t.best.name, title: t.title });
function posKept(t) {
  const D = POS.doc; if (!D || D.id !== POS.id) return null;
  const T = posTgt(t), on = (e) => !!(e && e.md && e.sel === T.sel && e.best === T.best), K = { quick: on(D.quick) ? posInk(D.quick, D) : null, deep: on(D.deep) ? posInk(D.deep, D) : null, ans: (D.ans || []).filter(on).map((e) => posInk(e, D)) };
  return K.quick || K.deep || K.ans.length ? K : null;
}
// Explain opened. What is kept for it shows at once, with nothing asked of Claude or the engine; its buttons get the
// engine's facts when one is pressed (x.lazy, posReady). Nothing kept: over a kept ranking the engine works first.
function posExplain(t) {
  const x = S.explain, K = posKept(t) || (posJobs(POS.id, posTgt(t).sel).some((j) => j.ph !== 'done') ? { quick: null, deep: null, ans: [] } : null);       // (one in the queue, or failed there: its state, no quick one unasked)
  if (K) {
    const q = K.quick, L = [...(K.deep ? [K.deep] : []), ...K.ans].sort((a, b) => (String(a.at) < String(b.at) ? -1 : 1));
    Object.assign(x, { text: q ? q.md : '', by: q ? q.by : '', at: q ? q.at : '', secs: q ? { facts: +q.facts || 0, claude: +q.claude || 0 } : null, state: 'done', lazy: true, prompt: '' });
    if (q) x.deep.qs = { method: q.method, rules: q.rules };
    for (const e of L) x.deep.push(e === K.deep ? rvKeptEntry({ ...e, kind: 'deeper', rank: RV_RANK[e.level] || 2, pos: true }) : posAnswer(e));
    render(); posSync(); return true;
  }
  if (!S.res.frozen) return false;
  x.step = 'Analysing the position again first…'; render();
  posThaw().then((ok) => { if (S.explain !== x) return; if (!ok) { S.explain = null; render(); return; } S.explain = null; openExplain(); },
    (e) => { if (S.explain !== x) return; x.state = 'err'; x.err = esc(String((e && e.message) || e)); render(); });
  return true;
}
const posAnswer = (e) => ({ q: e.q, level: levelOf(e.level), text: e.md, state: 'done', step: '', tag: 'kept', h1id: e.h1 || '', check: e.check ? { ...e.check, errors: e.check.errors || [] } : null, checking: false, by: e.by || '', method: e.method || '', rules: e.rules || '', at: e.at, where: e.where || '',
  engine: e.engine || '', secs: +e.secs || 0, timing: (e.timing || []).map((s) => [String(s.n), +s.s || 0]), toolSecs: e.toolSecs || null, tools: +e.tools || 0 });
// The engine's facts and the prompt for an explanation that was opened from what is kept: as Explain itself makes them
async function posReady(x, claude) {
  if (x.prep) return false;
  const say = (m) => { x.prep = m; if (S.explain === x) render(); };
  try {
    say(S.res.frozen ? 'Analysing the position again first…' : 'Gathering the facts on this device…');
    if (claude && !sampleFn) throw new Error('Claude can\'t be reached from here');
    if (!(await posThaw())) return false;
    say('Gathering the facts on this device…');
    if (!(await rulesReady(false))) throw new Error(RULES_MISSING);
    const t = explainTarget(), prompt = nameSwap(S.res.kind === 'checker' ? promptChecker(t, await gatherChecker(t)) : promptCube(t, await gatherCube()));
    if (S.explain !== x) return false;
    x.t = t; x.prompt = prompt; x.lazy = false; xcache[t.key] = { text: x.text, check: null, prompt, deep: x.deep, by: x.by, secs: x.secs, at: x.at };
    return true;
  } catch (e) { x.renew = false; toast(String((e && e.message) || e), 4000); return false; }
  finally { x.prep = ''; if (S.explain === x) render(); }
}
// ---- written by a computer (the second half, 24 December 2026)
// On a phone, a Medium, a High and a typed question go to BG Play's queue (RVX.pos.send: quiz.js "positions in the queue"), and this
// screen is free at once. What stands in x.deep for one is an entry with h1 { id, ph, line, ... }, made from the queue's own
// list (posSync), so it is the same on every device and after a reload; when it is done, the kept text takes its place.
function posJobs(id, sel) { if (!POS || RV.qx || !RVX.pos.jobs) return []; try { return posCopy(RVX.pos.jobs(id) || []).filter((j) => sel == null || j.sel === sel); } catch (e) { return []; } }
const posLook1 = () => { const k = JSON.stringify(posShown()); if (k === POS.look) return; POS.look = k; try { if (RVX.pos.look) RVX.pos.look(); } catch (e) { /* the host is gone */ } };      // (only when it changed)
const posSel = () => (S.res && S.res.kind === 'cube' ? '' : S.explain && S.explain.t && S.explain.t.sel ? S.explain.t.sel.name : '');
// what a computer needs to send Claude what this page would: never the photo, nor what is in the position's document
// (what was said before goes into a question's prompt: it is read there)
function posAsk(level, q, quiet) {
  const t = explainTarget(), T = posTgt(t), cube = S.res.kind === 'cube', D = POS.doc && POS.doc.id === POS.id ? POS.doc : null, R = S.res.frozen ? null : posRankNow(), k = S.res.frozen ? D && D.rank : R && R.rank; if (!k) return null;
  const rows = (k.rows || []).filter((r) => r.roe != null).map(({ n, roe, rose, rop, rops, eng }) => ({ n, roe, rose, rop, rops, ...(eng ? { eng } : {}) })), ro = k.ro || rows.length ? { ...(k.ro ? { ro: k.ro } : {}), ...(rows.length ? { rows } : {}) } : null;
  const score = posScore(S.pos.game), what = cube ? `Cube: ${T.best}` : `${S.pos.dice.join('-')}: ${T.sel}`;
  if (R && POS.unkept && !quiet) posPut(posFields(R));                                  // (the computer writes into this document)
  return { id: `x-${POS.id}-${posHash(`${T.sel}|${q}`).slice(0, 10)}`, ref: POS.id, xgid: toXgid(S.pos), sel: T.sel, best: T.best, level: levelOf(level), q, replace: !!(D && D.deep), ro,
    sw: !!S.colorSwap, pal: plainPalette(S.palette),
    title: `${what}${q ? `, your question: “${q.length > 40 ? `${q.slice(0, 38).trim()}…` : q}”` : ''} · Position, ${score.charAt(0).toLowerCase()}${score.slice(1)}` };
}
// the position whose Explain is open, for BG Play to work ahead on: what its High would be asked with; null: a High is kept, or something runs
function posLookAt() {
  const x = S.explain; if (S.mode !== 'results' || !S.res || !x || !x.t || !x.deep || x.state === 'err' || x.prep || x.deep.some((d) => d.state === 'run')) return null;
  const K = posKept(explainTarget()); return K && K.deep && levelOf(K.deep.level) === 'high' ? null : posAsk('high', '', true);
}
// true: a computer writes it (or has it in its queue already); false: it is written here
async function posSend(x, retryOf, level, any) {
  if (RV.qx || !RVX.pos.send || retryOf || x.h1Local || x.prep || x.state !== 'done' || !S.res) return false;
  const q = String(($('deepQ') && $('deepQ').value) || x.qDraft || '').trim(), a = posAsk(level, q); if (!a) return false;
  let r = ''; try { r = RVX.pos.send(a, !!any); } catch (e) { r = ''; }
  x.h1No = r === 'no computer';
  if (r !== 'sent' && r !== 'asked') return false;
  if (r === 'asked') toast('It is in the queue already', 2500);
  x.renew = false; x.asking = false; x.qDraft = ''; x.h1No = false; posSync(); render(); scrollDeep();
  return true;
}
// the explanation on screen brought up to date with the queue
function posSync() {
  const x = S.explain; if (!POS || RV.qx || !x || !x.t || !x.deep || x.state !== 'done' || !S.res || S.mode !== 'results') return;
  const L = posJobs(POS.id, posSel()), was = JSON.stringify(x.deep.filter((d) => d.h1).map((d) => [d.h1.id, d.h1.ph, d.h1.draft])); let came = false;
  for (const d of x.deep.filter((d) => d.h1)) { const j = L.find((o) => o.id === d.h1.id); if (!j || j.ph === 'done') { if (j) came = true; if (!j || !d.h1.draft) x.deep.splice(x.deep.indexOf(d), 1); } }        // (its draft stays until the checked text is here: posCame)
  for (const j of L) {
    if (j.ph === 'done') { if (j.isNew && !POS.came.has(j.id) && !posHas(j)) came = true; POS.came.add(j.id); continue; }
    let d = x.deep.find((e) => e.h1 && e.h1.id === j.id);
    if (!d) { if (j.ph === 'fail' && j.id !== POS.want && ((!j.isNew && j.q) || posSince(j, POS.doc))) continue; d = { q: j.q, text: '', step: '', t0: Date.now() }; x.deep.push(d); }
    d.h1 = j; d.level = j.level; d.state = j.ph === 'fail' ? 'err' : 'run'; d.err = '';
  }
  if (came) posCame();
  if (JSON.stringify(x.deep.filter((d) => d.h1).map((d) => [d.h1.id, d.h1.ph, d.h1.draft])) !== was) posDraw(); else for (const d of x.deep) if (d.h1) { const el = $(`rvH1s-${d.h1.id}`); if (el && el.innerHTML !== esc(d.h1.line)) el.innerHTML = esc(d.h1.line); }
  posLook1();
}
// drawn again, but never the box under a question being typed
function posDraw() { if (S.explain && S.explain.asking && $('deepQ')) { const put = rvHold(); updateExplainText(); if (put) put(); } else render(); }
// the text of a finished job is on screen: its own, or for a Medium or High a newer one of the same play
const posHas = (j) => !!(S.explain && S.explain.deep.some((d) => d.state === 'done' && (d.kept ? d.kept.h1 === j.id || (!j.q && String(d.kept.at) >= String(j.at)) : d.h1id === j.id || (!j.q && !d.q && String(d.at) >= String(j.at)))));
// ... kept since it was asked for (a failed one is then no news)
function posSince(j, D) { const e = !D || D.id !== j.ref ? null : j.q ? (D.ans || []).find((a) => a.q === j.q && a.sel === j.sel) : D.deep && D.deep.sel === j.sel ? D.deep : null; return !!(e && String(e.at) > String(j.at)); }
// One is done: the position's document read again. Nothing being typed or written here: the position as it is kept now, its
// explanation open at the same play. Else the text is put in beside it.
async function posCame() {
  if (POS.coming) return; POS.coming = true;
  try {
    const id = POS.id, sel = posSel(); let d = null; try { d = await RVX.pos.get(id); } catch (e) { POS.came.clear(); return; }
    if (!d || POS.id !== id || S.mode !== 'results') return;
    POS.doc = posCopy(d); const x = S.explain; if (!x || posSel() !== sel) return posNewer();
    for (const k of Object.keys(xcache)) delete xcache[k];
    if (!x.asking && !x.prep && !posBusy()) { const f = x.fold, n = x.foldN, put = rvHold(); if (posShow(posCopy(d), sel) && posOpenX()) { await POS.opened; if (S.explain && f != null) { S.explain.fold = f; S.explain.foldN = n; } if (put) put(); } return; }
    { const J = posJobs(id); for (const o of x.deep.filter((o) => o.h1 && J.some((j) => j.id === o.h1.id && j.ph === 'done'))) x.deep.splice(x.deep.indexOf(o), 1); }
    const on = (e) => e && e.sel === sel, mine = (a) => x.deep.some((o) => o.h1id === a.h1 || o.at === a.at);
    if (on(d.deep) && !x.deep.some((o) => !o.q && o.state === 'done' && String((o.kept || o).at) >= String(d.deep.at))) { for (const o of x.deep.filter((o) => !o.q && o.state === 'done')) x.deep.splice(x.deep.indexOf(o), 1); x.deep.unshift(rvKeptEntry({ ...posInk(d.deep, d), kind: 'deeper', rank: RV_RANK[d.deep.level] || 2, pos: true })); }
    for (const a of (d.ans || []).filter((a) => on(a) && a.h1 && !mine(a))) { const i = x.deep.findIndex((o) => o.state !== 'done'); x.deep.splice(i < 0 ? x.deep.length : i, 0, posAnswer(posInk(a, d))); }
    posDraw();
  } finally { POS.coming = false; posLook1(); }
}
// something of this page's own is being written, rolled out or read from a photo
const posBusy = () => !!((S.explain && (S.explain.state === 'run' || S.explain.prep || (S.explain.deep || []).some((d) => d.state === 'run' && !d.h1))) || (S.res && S.res.rollout && !S.res.rollout.done && !S.res.rollout.away) || impCtrl);
// the position's document changed on another device, with the results on screen: rollouts made there come into the list
function posNewer() {
  const r = S.res, k = POS.doc && POS.doc.id === POS.id && POS.doc.rank; if (S.mode !== 'results' || !r || !r.done || S.explain || !k || posBusy()) return;
  if (r.frozen) { const s = (ranked()[S.sel] || {}).name; S.res = posRes(POS.doc); selKeep(s); pickPreview(); return render(); }
  const o = posOwn(k), take = (x) => ROLLOUT.takes(x.preset, x.eng);          // (a Medium or High on a computer rolled out again what was Quick, or an older build's)
  if (k.ro ? !r.rollout || (take(o.ro) && !take(r.rollout)) : (k.rows || []).some((x) => x.roe != null && !r.plays.some((p) => p.name === x.n && p.ro))) posRoBack(o); else render();
}
function posJobHtml(d) {
  const j = d.h1, b = (op, label) => `<button style="min-height:28px;margin-left:4px" onclick="posJobOp('${op}','${esc(j.id)}')">${label}</button>`;
  return `<div class="deep" data-job="${esc(j.id)}"><div class="dq">${XLEVELS[levelOf(d.level)].name}${d.q ? `: <i>${esc(d.q)}</i>` : ''} <span class="muted" style="font-weight:400">· ${j.own ? 'on' : 'sent to'} ${esc(j.name || 'a computer')}</span></div>
    <div class="xfoot${j.ph === 'fail' ? ' close' : ''}"><span class="status"><span class="${j.ph === 'fail' ? '' : 'run'}" id="rvH1s-${esc(j.id)}">${esc(j.line)}</span></span> ${j.ph === 'fail' ? b('retry', 'Retry') + b('here', 'Write it here') : b('cancel', 'Cancel') + (j.own && j.ph !== 'quiet' ? '' : b('here', j.ph === 'quiet' ? 'Write it here' : 'Write it here instead'))}</div>${rvDraft(j)}</div>`;
}
function posJobOp(op, id) {
  const x = S.explain, d = x && x.deep.find((e) => e.h1 && e.h1.id === id); if (op === 'cancel' && d) { x.deep.splice(x.deep.indexOf(d), 1); render(); }
  try { RVX.pos.op(op, id); } catch (e) { /* the host is gone */ }
}
// under a run made here because no computer was ready: "Queue it for a computer instead"
function posQueue() {
  const x = S.explain, d = x && x.deep.find((e) => e.h1No && e.state === 'run'); if (!d) return;
  x.deep.splice(x.deep.indexOf(d), 1); if (d.abort) d.abort(); x.renew = !!d.renew; x.qDraft = d.q || '';
  posSend(x, null, d.level, true).then((ok) => { if (!ok) render(); });
}
// ---- what BG Play asks of this page
function posShown() {
  const x = S.explain, on = S.mode === 'results' && !!x && !!x.t && !!x.deep, sel = on ? posSel() : '';
  return { id: S.mode === 'results' ? POS.id : '', sel, explain: on, run: posBusy(), shown: on ? [...posJobs(POS.id, sel).filter((j) => j.ph === 'done' && posHas(j)).map((j) => j.id), ...x.deep.filter((d) => d.h1 && d.h1.ph === 'fail').map((d) => d.h1.id)] : [] };
}
function posTold(id, s) {
  const x = S.explain, d = x && x.deep && x.deep.find((e) => e.h1 && e.h1.id === id);
  if (s.ph === 'can') return !!d && x.state === 'done' && !posBusy() && engineState === 'ready' && !!sampleFn;
  if (s.ph === 'fell') {                      // taken back: written here
    if (!d) return false;
    x.deep.splice(x.deep.indexOf(d), 1); if (s.why) toast(s.why, 3500);
    x.renew = !d.q && !!rvShown(x); x.h1Local = true; x.asking = false; x.qDraft = d.q || ''; render(); runDeeper(null, d.level); return true;
  }
  posSync(); return true;
}
function posPush() { if (S.mode === 'recent') render(); else posSync(); }
// one opened from the list of explanations, or its toast: w { doc, sel, job }
// (link: a position's link, opened while this page is there)
function posGo(w0) { const w = posCopy(w0); if (w.link) { posFromLink(w.link); return true; } if (!w.doc || !w.doc.xgid) return false; posEnd(); POS.want = w.job || ''; if (!posShow(w.doc, w.sel)) return false; posOpenX(); return true; }
// ---- a job's position, on the computer (rvQx): set up from the job alone, as its own page there would have it
function posJobStart(X) {
  const j = posCopy(X.pos), p = parseXgid(j.xgid), D = X.doc ? posCopy(X.doc) : {};
  POS.id = posId(j.xgid); POS.doc = { id: POS.id, rank: j.ro || null, quick: D.quick || null, deep: D.deep || null, ans: D.ans || [], view: D.view || null, view0: D.view0 || null };          // (the views: whose colour names its texts carry, posInk)
  S.colorSwap = !!j.sw; S.palette = fixPalette(j.pal); S.mirror = false; S.flipView = false; applyLook();
  Object.assign(S, { board: p.board, cube: p.cube, dice: p.dice, decision: p.dice ? 'checker' : 'cube', game: p.game, sel: 0 });
  analyze();
}
async function posJobSel(X) {
  if (bgLive()) await bgWait(); await posSettled(); if (S.res.kind !== 'checker') return;
  const i = ranked().findIndex((p) => p.name === X.pos.sel); if (i < 0) throw new Error('its play is not in the list');
  S.sel = i; pickPreview();
}
// what a question's prompt carries of what is kept about its play, as posExplain shows it
function posJobSaid(t) {
  const K = posKept(t); if (!K || !RV.qx.q) return {};
  return { text: K.quick ? K.quick.md : '', deep: [...(K.deep ? [K.deep] : []), ...K.ans].sort((a, b) => (String(a.at) < String(b.at) ? -1 : 1)).map((e) => (e === K.deep ? rvKeptEntry({ ...e, kind: 'deeper', rank: RV_RANK[e.level] || 2, pos: true }) : posAnswer(e))) };
}
function posKeepQuick(x) {
  const R = posRankNow(); if (!R || !x.text || !POS.id) return;
  posPut({ ...posFields(R), quick: posQuick(x) });
}
const posQuick = (x) => ({ md: x.text, by: x.by || '', at: x.at || '', method: METHOD_VERSION, rules: TILE_RULES, where: xWhere(), facts: x.secs ? x.secs.facts : 0, claude: x.secs ? x.secs.claude : 0, ink: [meName(), oppName()], ...posTgt(explainTarget()) });
// a Medium, a High or an answer as a position keeps it
const posEntry = (d, q, was) => ({ md: String(d.text), level: levelOf(d.level), by: String(d.by || ''), model: d.model || null, tier: d.tier || null, at: d.at, where: d.where || xWhere(), method: d.method || '', rules: d.rules || '', engine: d.engine || '', secs: Math.round((d.secs || 0) * 10) / 10,
  timing: (d.timing || []).map(([n, s]) => ({ n, s })), toolSecs: d.toolSecs || null, tools: d.tools || 0, check: rvCheckCopy(d.check), ...(q ? { q: String(q) } : {}), ...(was ? { replaced: was } : {}), ink: [meName(), oppName()], ...pfDid(), ...posTgt(explainTarget()) });
// (a round's cube decision) what was done there: an explanation of a no double is not shown on the double played in its place
const pfDid = () => { const it = S.rvItem; return it && it.pf && !it.dice && it.played ? { did: [it.played.action, it.answer && it.answer.action].filter(Boolean).join('/') } : {}; };
// ---- (Play From Position, 25 December 2026) a decision of its game is shown as a game's review shows it, and what is explained of it
// is a position of the user's as well (RVX.pfp: put(fields, answer), get(id)); what a position keeps of the same play shows here
function pfPut(f, ans) {
  const R = posRankNow(); if (!R) return; const all = { ...posFieldsOf(R, posId(toXgid(S.pos)), 'game'), ...f };
  RV.pfLine = (RV.pfLine || Promise.resolve()).then(() => RVX.pfp.put(all, ans || null)).catch(() => {});
}
function pfMade(d, q) { try { const R = posRankNow(); return R ? { f: posFieldsOf(R, posId(toXgid(S.pos)), 'game'), e: posEntry(d, q) } : null; } catch (e) { return null; } }
// (29 December 2026) the rollouts a position keeps, for a decision of a round there: into the round's list as a game's own are (rvRollsLoad), so
// that the kept High, which is about the rolled-out list, is found again and nothing is rolled out twice
async function pfRolls() {          // (asked before the page has its own result)
  const M = !!S.rvItem.dice && !rvCubeView(), D = posCopy(await RVX.pfp.get(posId(toXgid(S.pos)))) || null, k = D && D.rank ? posOwn(D.rank) : null; if (!k || (D.kind === 'checker') !== M || (!M && !(k.ro && k.ro.L))) return null;
  const all = (k.rows || []).filter((x) => x.roe != null), top = M ? Math.max(0, ...all.map((x) => x.rops || 0)) : k.ro.preset, rows = all.filter((x) => x.rops === top); if (M && !rows.length) return null;          // (a play's: k.ro may be missing, its rows say it)
  const P = top === ROLLOUT.quick.preset ? ROLLOUT.quick : ROLLOUT.standard, eng = (M ? rows[0] : k.ro).eng, ro = M ? { label: P.label, preset: top, ...(eng ? { eng } : {}) } : k.ro;
  return { kind: ROLLOUT.kindOf(top), engine: eng || ROLLOUT.ENGINE_V, by: 'explanation', name: '', at: D.at, games: M ? P.n : ROLLOUT.cubeGames(P), ro, ...(M ? { rows } : {}) };
}
async function pfKept(t) {
  const D = posCopy((await Promise.race([RVX.pfp.get(posId(toXgid(S.pos))), new Promise((r) => setTimeout(() => r(null), 3000))])) || null), T = posTgt(t); let e = D && D.deep; if (!e || !e.md || e.sel !== T.sel || e.best !== T.best || (e.did && e.did !== pfDid().did)) return null;
  e = posInk(e, D);
  return { kind: 'deeper', md: e.md, level: e.level === 'medium' ? 'medium' : 'high', by: e.by || '', method: e.method || '', check: e.check || null, secs: +e.secs || 0, timing: e.timing || null, toolSecs: e.toolSecs || null, tools: e.tools || 0, at: e.at || '', where: e.where || '', rules: e.rules || '', engine: e.engine || '', replaced: e.replaced || null, quiz: false, pos: true };
}
// A Medium or High that finished replaces the one kept (what it replaced is noted in its stamp); an answer to a typed
// question is added to those kept
function posKeep(d, q) {
  try {
    const x = S.explain, R = posRankNow(); if (!x || !R || !POS.id || d.state !== 'done' || !d.text) return;
    const old = POS.doc && POS.doc.id === POS.id ? POS.doc.deep : null, was = q ? null : d.was || (old ? stampWas({ level: old.level, at: old.at, method: old.method, rules: old.rules }) : null);
    const e = posEntry(d, q, was);
    if (RV.qx) { POS.made = { e, rank: R.rank, best: R.best }; return; }      // (a job: BG Play keeps it)
    posPut(q ? posFields(R) : { ...posFields(R), deep: e }, q ? e : null).then((ok) => {
      if (!ok) return;
      toast('Kept with this position', 2200); d.tag = 'kept';
      if (!q) { d.keptRank = RV_RANK[d.level] || 2; if (was) d.replaced = was; for (const o of x.deep.filter((o) => o !== d && !o.q && (o.kept || o.tag === 'kept'))) x.deep.splice(x.deep.indexOf(o), 1); }
      if (S.explain === x) render();
    });
  } catch (e) { /* never in the way of the answer */ }
}
// under Medium and High: one of them kept about another play would be replaced too
function posOther() { const D = POS && POS.doc && POS.doc.id === POS.id ? POS.doc.deep : null; return D ? `This position has a kept ${XLEVELS[levelOf(D.level)].name} (${esc(D.title || '')}): a new Medium or High replaces it. ` : ''; }
loadState();
rvBoot(); if (POS) posBoot();
render();
loadEngine();
rvHint();

