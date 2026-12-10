// quiz.js: the Blunder Quiz inside the BG Play tile (the user's request, 2026-11-27). The positions where you
// blundered (0.080 or more; errors from 0.020 when chosen) in the games Progress tracks and in the earlier reviews,
// played again on BG Play's own board: you move as in a game (or Double / No double, Take / Pass). Within 0.020 of
// the best: the right answer and the top plays' ranking; otherwise "a mistake", with Retry or Show answer. A position
// leaves the quiz once it has been answered right at the first attempt on 3 different days. Filters: checker or cube,
// position type, cube error kind, theme, only last missed, and On Demand (a description Claude turns into a filter),
// as in the Opening Quiz. Rounds go through the chosen positions without repeats. After the answer, Explain (the user's
// request, 2026-11-28) shows the position's section of its full game review when the game was reviewed, else runs the
// review page's Go deeper (Claude Opus 5.5 at high effort) once and keeps it for later passes; Copy data for Max effort
// is the analyzer's own text for a new chat in the project. Exposes window.BQ.
(function () {
  'use strict';
  const V = 1, OK = 0.020, BLUN = 0.080, DAYS = 3, KF = 'bq-focus', KS = 'bq-sess', KT = 'bq-th2', KC = 'bq-st', KX = 'bq-x';
  const THEMES = [['hitting', 'Hitting'], ['attack', 'Attacking without a board'], ['blocking', 'Blocking and priming'], ['anchoring', 'Anchoring'],
    ['entering', 'Entering from the bar'], ['safety', 'Safety'], ['unhittable', 'Blots nothing can hit'], ['holding', 'Holding game'], ['paynow', 'Pay now or pay later'],
    ['backgame', 'Back games'], ['bearin', 'Bear-in, bear-off and races'], ['closing', 'Closing out'], ['gammon', 'Saving the gammon'], ['cube', 'Cube'], ['other', 'Other']];
  const DEF = { errors: false, kind: [], types: [], kinds: [], themes: [], wrong: false, od: false, odq: null, odh: [] };
  const Q = { db: null, docs: new Map(), static: [], loaded: false, err: '', open: false, stash: null, cur: null, F: null, sess: {}, th: {}, stc: {}, qcache: null, od: null,
    xd: new Map(), xl: {}, xq: {}, xnodb: new Set(), xAll: false, xErr: false, xfresh: new Set(), can: undefined };   // explanations: qexp/<id> as read (null: none; undefined: loading; xnodb: read before the
                                                 // database came), and a copy kept in the browser (xl, without the copy text)
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const band = (c) => { const v = r3(Math.max(0, c)); return v >= BLUN ? 'blunder' : v >= OK ? 'error' : v > 0 ? 'close' : 'best'; };
  const BANDCLS = { best: 'bq-best', close: 'bq-close', error: 'bq-error', blunder: 'bq-blunder' };
  const ARROW = { best: 'var(--good)', close: 'var(--muted)', error: 'var(--yel)', blunder: 'var(--bad)' };
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const jget = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };
  const jset = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full: kept in memory */ } };
  const typeName = (k) => ((window.PG && PG.TYPES) || []).find((t) => t[0] === k)?.[1] || k || '';
  const kindName = (k) => ((window.PG && PG.KINDS) || []).find((t) => t[0] === k)?.[1] || k || '';
  const themeName = (k) => (THEMES.find((t) => t[0] === k) || [k, k])[1];
  const costTxt = (c) => (r3(c) < 0.0005 ? 'best' : `−${Math.max(0, c).toFixed(3)}`);

  // ------------------------------------------------------------- positions
  // An XGID (BG Play's: you on roll, or the doubler on roll with dice "D" for a take decision) -> board and context.
  function parseX(x) {
    const f = String(x).replace(/^XGID=/, '').split(':'), pos = f[0] || '';
    if (pos.length !== 26) throw new Error('not an XGID');
    const n = (ch) => (ch === '-' ? 0 : ch >= 'a' ? ch.charCodeAt(0) - 96 : ch.charCodeAt(0) - 64);
    const b = new Array(26).fill(0);
    b[0] = n(pos[0]); b[25] = n(pos[25]);
    for (let p = 1; p <= 24; p++) { const ch = pos[p]; b[p] = ch === '-' ? 0 : ch >= 'a' ? -n(ch) : n(ch); }
    const d = f[4] || '00';
    return { b, cv: 2 ** (+f[1] || 0), co: +f[2] || 0, dice: /^[1-6][1-6]$/.test(d) ? [Math.max(+d[0], +d[1]), Math.min(+d[0], +d[1])] : null,
      s1: +f[5] || 0, s2: +f[6] || 0, flag: +f[7] || 0, len: +f[8] || 0 };
  }
  // The position as you face it: your view of the board, the cube from your side, the score as {me, bot}.
  function setup(q) {
    if (q._P) return q._P;
    const X = parseX(q.x), take = 'TPB'.includes(q.k);
    const rules = q.rules && q.rules.type ? q.rules : X.len ? { type: 'match', length: X.len } : { type: 'cash', jacoby: !!(X.flag & 1), beavers: !!(X.flag & 2) };
    const roller = take ? 'bot' : 'me', other = take ? 'me' : 'bot';
    const cube = { value: X.cv, owner: X.co === 0 ? 0 : X.co > 0 ? roller : other };
    const score = rules.type === 'match' ? (take ? { me: X.s2, bot: X.s1 } : { me: X.s1, bot: X.s2 }) : { me: 0, bot: 0 };
    const P = { board: take ? R.flip(X.b) : X.b.slice(), doubler: X.b.slice(), dice: X.dice, rules, cube, score, crawford: rules.type === 'match' && X.flag === 1, take };
    Object.defineProperty(q, '_P', { value: P, enumerable: false, writable: true, configurable: true });
    return P;
  }
  // A play by its name (or board) -> the legal play {board, seq}.
  function playOf(P, name) {
    const [d1, d2] = P.dice, lp = R.legalPlays(P.board, d1, d2);
    for (const e of lp.plays.values()) if (R.notation(P.board, e.board, d1, d2) === name) return e;
    return null;
  }
  const stepsOf = (e) => (e ? e.seq.map((s) => [s.from, s.to, s.hit]) : []);

  // Every question: your counted decisions of 0.020 or more in the Progress records, and the earlier reviews' errors
  // (quiz documents with pos, written by Claude, rescored at 4-ply). Cached until either collection changes.
  function questions() {
    const pdocs = window.PG && PG._state ? PG._state.docs : new Map();
    if (Q.qcache && Q.qcache.p === pdocs && Q.qcache.q === Q.docs && Q.qcache.s === Q.static) return Q.qcache.list;
    const out = [];
    for (const r of pdocs.values()) {
      if (!r || r.v !== 1 || !Array.isArray(r.decs)) continue;
      for (const d of r.decs) {
        if (!d.n || !(d.c >= OK - 1e-9) || !d.x) continue;
        out.push({ id: `p-${r.id}-${d.t}${d.k}`, src: r.src || 'tile', rec: r.id, at: r.at, opp: r.opp || '', type: r.type, len: r.len || 0, rules: r.rules,
          g: r.match ? r.match.n : 1, t: d.t, k: d.k, x: d.x, p: d.p, b: d.b, c: d.c, pt: d.pt || '', ck: d.ck || '', top: d.top || null, eq: d.eq || null, ro: d.ro ? (r.ro && r.ro.games) || 360 : 0, roc: d.ro ? (r.ro && r.ro.cube) || 432 : 0 });
      }
    }
    // the earlier reviews' errors: the tile's quiz-reviews.json (rescored at 4-ply), and any written to the database
    const seen = new Set(), revs = Q.static.map((r) => [r.id, r]).concat([...Q.docs].filter(([, x]) => x && x.pos));
    for (const [id, x] of revs) {
      const p = x && x.pos; if (!p || !p.x || !(p.c >= OK - 1e-9) || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, src: 'review', rec: null, at: p.at, opp: p.opp || '', type: p.type, len: p.len || 0, rules: p.rules, g: p.g || 1, t: p.t, k: p.k, x: p.x,
        p: p.p, b: p.b, c: p.c, pt: p.pt || '', ck: p.ck || '', th: p.th || '', ls: p.ls || '', rev: p.rev || '', top: p.top || null, eq: p.eq || null });
    }
    out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.t - b.t));
    Q.qcache = { p: pdocs, q: Q.docs, s: Q.static, list: out };
    return out;
  }

  // ------------------------------------------------------------- themes
  // The earlier reviews' errors carry Claude's theme; for the rest, a rough one from what the best play does that
  // yours didn't (a hit, a home or prime point, an anchor, fewer shots; or one of the two pays now where the other waits,
  // by the analyzer's pay now or pay later test), else from the position's type. Guesses are kept under KT ('bq-th2' since S5).
  function shots(a) {        // the opponent's rolls (of 36) that hit one of your blots, counting by distance only
    const blots = [], from = [];
    for (let p = 1; p <= 24; p++) { if (a[p] === 1) blots.push(p); if (a[p] < 0) from.push(p); }
    if (a[0] > 0) from.push(0);
    if (!blots.length || !from.length) return 0;
    const ds = new Set(); for (const p of blots) for (const s of from) if (p > s) ds.add(p - s);
    let n = 0;
    for (let d1 = 1; d1 <= 6; d1++) for (let d2 = 1; d2 <= 6; d2++) {
      const reach = d1 === d2 ? [d1, 2 * d1, 3 * d1, 4 * d1] : [d1, d2, d1 + d2];
      if (reach.some((d) => ds.has(d))) n++;
    }
    return n;
  }
  const blotsOf = (a) => { let n = 0; for (let p = 1; p <= 24; p++) if (a[p] === 1) n++; return n; };
  const made = (b, a, lo, hi) => { let n = 0; for (let p = lo; p <= hi; p++) if (a[p] >= 2 && b[p] < 2) n++; return n; };
  const homePts = (a) => { let n = 0; for (let p = 1; p <= 6; p++) if (a[p] >= 2) n++; return n; };
  const anchors = (a) => { let n = 0; for (let p = 18; p <= 24; p++) if (a[p] >= 2) n++; return n; };
  // blocking: the longest run of points from your 2 to 11 point, plus half the points made from 3 to 8
  const block = (a) => { let run = 0, best = 0, n = 0; for (let p = 2; p <= 11; p++) { run = a[p] >= 2 ? run + 1 : 0; best = Math.max(best, run); if (p >= 3 && p <= 8 && a[p] >= 2) n++; } return best + n / 2; };
  // (S5, P3) pay now or pay later: a copy of the analyzer's payNowFits (artifacts/analyzer/index.html), the code test of
  // claude/pay-now-or-later-2026-12-01.md with contact remaining. Keep the two the same: tests/bg-play/quiz_theme.py
  // runs both on the same positions. Boards are yours ([0] the opponent's bar, [25] yours; + yours, - theirs); before
  // is the board before the roll, a and b after the two plays, shotsA and shotsB the opponent's rolls that hit after each.
  // Returns null, or { wait, pay }: 0 for a, 1 for b.
  function payNowFits(before, a, b, shotsA, shotsB) {
    const pipsOf = (x) => { let me = 25 * x[25], op = 25 * x[0]; for (let p = 1; p <= 24; p++) { if (x[p] > 0) me += p * x[p]; else if (x[p] < 0) op += (25 - p) * -x[p]; } return [me, op]; };
    const contact = (x) => { let hi = x[25] ? 25 : 0, lo = x[0] ? 0 : 25; for (let q = 1; q <= 24; q++) { if (x[q] > 0) hi = Math.max(hi, q); if (x[q] < 0) lo = Math.min(lo, q); } return hi > lo; };
    const pays = (x, s) => {
      if (!(s > 0)) return false;
      for (let q = 7; q <= 24; q++) if (before[q] >= 2 && x[q] < 2) return true;
      for (let q = 13; q <= 24; q++) if (before[q] === 1 && x[q] === 0) return true;
      return false;
    };
    if (![a, b].every((x) => contact(x) && pipsOf(x)[0] < pipsOf(x)[1])) return null;
    if (shotsA === 0 && pays(b, shotsB)) return { wait: 0, pay: 1 };
    if (shotsB === 0 && pays(a, shotsA)) return { wait: 1, pay: 0 };
    return null;
  }
  // the analyzer's isOpening: you still on the starting position, the opponent at most one roll in (turn 1 or 2)
  function isOpening(b) {
    const mine = (x) => x.map((v, i) => (i && i < 25 && v > 0 ? v : 0)).join();
    let op = 25 * b[0]; for (let p = 1; p <= 24; p++) if (b[p] < 0) op += (25 - p) * -b[p];
    return !b[0] && !b[25] && mine(b) === mine(R.START) && op >= 167 - 24;
  }
  const far = (a) => { const s = []; for (let p = 19; p <= 24; p++) if (a[p] > 0) s.push(p + ':' + a[p]); return s.join(','); };   // your checkers in their home board
  const BYTYPE = { holding: 'holding', 'vs-holding': 'holding', backgame: 'backgame', 'vs-backgame': 'backgame', bearin: 'bearin', 'vs-bearin': 'bearin', bearoff: 'bearin',
    race: 'bearin', priming: 'blocking', 'vs-priming': 'blocking', primevprime: 'blocking', blitz: 'hitting', 'vs-blitz': 'entering' };
  function themeOf(q) {
    if (q.th) return q.th;
    if (Q.th[q.id]) return Q.th[q.id];
    let th = 'other';
    try {
      if (q.k !== 'M') th = 'cube';
      else {
        const P = setup(q), b = P.board;
        const rear = (() => { if (b[25] > 0) return 25; for (let p = 24; p >= 1; p--) if (b[p] > 0) return p; return 0; })();
        if (R.noContact(b) || rear <= 12) th = 'bearin';      // bearing in (against a back game too) or racing
        else {
          const be = q.top && q.top[0] ? playOf(P, q.top[0].m) : null, me = playOf(P, q.p);
          if (!be || !me) th = b[25] > 0 ? 'entering' : BYTYPE[q.pt] || 'other';
          else {
            const best = be.board, mine = me.board, hb = best[0] - b[0], hm = mine[0] - b[0];
            const theirBack = (() => { let n = 0; for (let p = 1; p <= 6; p++) if (b[p] <= -2) n++; return n; })();
            const sb = shots(best), sm = shots(mine);
            if (b[0] > 0 && made(b, best, 1, 6) > made(b, mine, 1, 6)) th = 'closing';
            else if (!isOpening(b) && payNowFits(b, best, mine, sb, sm)) th = 'paynow';      // (S5, P3) after the race branch, before the rest
            else if (hb > hm) th = 'hitting';
            else if (hm > hb) th = theirBack >= 2 ? 'backgame' : homePts(b) <= 2 ? 'attack' : 'hitting';
            else if (b[25] > 0 && far(best) !== far(mine)) th = 'entering';
            else if (block(best) > block(mine) + 0.4) th = 'blocking';
            else if (anchors(best) > anchors(mine)) th = 'anchoring';
            else if (blotsOf(best) > blotsOf(mine) && sb <= sm) th = 'unhittable';
            else if (sm > sb + 1) th = 'safety';
            else th = BYTYPE[q.pt] || (sm > sb ? 'safety' : 'other');
          }
        }
      }
    } catch (e) { th = 'other'; }
    Q.th[q.id] = th; jset(KT, Q.th);
    return th;
  }

  // ------------------------------------------------------------- state: the 3 days, the rounds, the focus
  const stOf = (id) => { const d = Q.docs.get(id), a = d && d.st, b = Q.stc[id]; if (a && b) return (a.last || '') >= (b.last || '') ? a : b; return a || b || null; };
  const retired = (id) => { const s = stOf(id); return !!(s && s.days && s.days.length >= DAYS); };
  function saveSt(q, st) {
    st = JSON.parse(JSON.stringify(st)); Q.stc[q.id] = st; jset(KC, Q.stc);
    const cur = Q.docs.get(q.id) || {};
    const doc = cur.pos ? { ...cur, st } : { v: V, ref: q.rec || 'review', st };
    const m = new Map(Q.docs); m.set(q.id, doc); Q.docs = m;
    if (Q.db) Promise.resolve().then(() => Q.db.doc('quiz/' + q.id).set(JSON.parse(JSON.stringify(doc)))).catch((e) => { Q.err = 'Saving your answers: ' + (e.code || e.message || e); });
  }
  function loadLocal() { Q.F = { ...DEF, ...jget(KF, {}) }; Q.sess = jget(KS, {}); Q.th = jget(KT, {}); try { localStorage.removeItem('bq-th'); } catch (e) { /* none */ }   // (S5) the guesses made before the theme Pay now or pay later: dropped once
    Q.stc = jget(KC, {}); Q.xl = jget(KX, {}); }
  const saveF = () => jset(KF, Q.F);
  function focusKey(F = Q.F) {
    const s = (a) => (a || []).slice().sort().join(',');
    return JSON.stringify([F.errors ? 1 : 0, s(F.kind), s(F.types), s(F.kinds), s(F.themes), F.wrong ? 1 : 0, F.od && F.odq ? F.odq.key : '']);
  }
  function sess() {
    const k = focusKey(); let s = Q.sess[k];
    if (!s) { s = Q.sess[k] = { shown: [], right: 0, wrong: 0, cur: null, used: Date.now() }; }
    s.used = Date.now();
    const keys = Object.keys(Q.sess).sort((a, b) => Q.sess[b].used - Q.sess[a].used); for (const x of keys.slice(8)) delete Q.sess[x];
    return s;
  }
  const saveSess = () => jset(KS, Q.sess);
  // Questions that pass the focus (retired ones out). skip: a filter to leave out, for the chips' counts.
  function pool(F = Q.F, skip = '') {
    return questions().filter((q) => {
      if (retired(q.id)) return false;
      if (!F.errors && !(q.c >= BLUN - 1e-9)) return false;
      if (skip !== 'kind' && F.kind.length && !F.kind.includes(q.k === 'M' ? 'checker' : 'cube')) return false;
      if (skip !== 'types' && F.types.length && !F.types.includes(q.pt)) return false;
      if (skip !== 'kinds' && F.kinds.length && !F.kinds.includes(q.ck)) return false;
      if (skip !== 'themes' && F.themes.length && !F.themes.includes(themeOf(q))) return false;
      if (skip !== 'wrong' && F.wrong) { const s = stOf(q.id); if (!s || s.lastOk !== false) return false; }
      if (skip !== 'od' && F.od && F.odq) { if (!Q.od || Q.od.key !== F.odq.key) odCompute(F.odq); if (!Q.od.set.has(q.id)) return false; }
      return true;
    });
  }

  // ------------------------------------------------------------- the quiz on BG Play's board
  // The quiz takes BG Play's board by putting its own game in S.game (the real one waits in Q.stash and is what
  // save() keeps); drive() and finishUserMove() hand quiz turns back here.
  const realGame = () => (Q.open ? Q.stash : S.game);
  function open() {
    if (TARGET !== 'tile') return;
    if (typeof busy !== 'undefined' && busy) return toast('One moment: Open Sage is moving');
    if (!Q.F) loadLocal();
    css();
    if (window.PG && PG.close) try { PG.close(); } catch (e) { /* not open */ }
    if (!Q.open) { Q.stash = S.game; Q.open = true; driveToken++; }
    S.ui.view = null; closeMenu(); xLoadFile();
    const s = sess(), all = pool();
    const resume = s.cur && all.find((q) => q.id === s.cur);
    if (resume) show(resume); else next(true);
  }
  function exit() {
    if (!Q.open) return;
    xCancel();
    Q.open = false; S.game = Q.stash; Q.stash = null; Q.cur = null; S.ui.view = null;
    const ov = $('bqOv'); if (ov) ov.classList.remove('open');
    save(); renderAll(); drive();
  }
  // The next question of the round: one not yet shown in it, at random; the round is over when every one has been.
  function next(fromOpen) {
    if (Q.cur && Q.cur.xrun) return toast('The explanation is still being written: wait for it, or Cancel');
    const s = sess(), all = pool(), left = all.filter((q) => !s.shown.includes(q.id));
    if (!all.length) { Q.cur = { empty: true }; setBoard(null); return paint(); }
    if (!left.length) { Q.cur = { done: true, n: s.shown.filter((id) => all.some((q) => q.id === id)).length }; setBoard(null); return paint(); }
    const avoid = !fromOpen && Q.cur && Q.cur.q ? Q.cur.q.id : null;
    const pick = left.length > 1 ? left.filter((q) => q.id !== avoid) : left;
    show(pick[Math.floor(Math.random() * pick.length)]);
  }
  function newRound() { const k = focusKey(); delete Q.sess[k]; saveSess(); next(true); }
  function show(q, retryOf) {
    let P; try { P = setup(q); } catch (e) { toast('This position can\'t be read'); const s = sess(); s.shown.push(q.id); saveSess(); return next(); }
    const s = sess(); if (!retryOf) { s.cur = q.id; saveSess(); }
    const g = gOf(P.rules, P.score, P.crawford, P.cube, P.take ? 'bot' : 'me');
    const base = { k: q.k === 'M' ? 'M' : q.k, turn: q.t, board: P.take ? P.doubler.slice() : P.board.slice(), dice: P.dice ? P.dice.slice() : null, g, rules: P.rules,
      score: { me: P.score.me, bot: P.score.bot, crawford: P.crawford }, cube: { ...P.cube } };
    Q.cur = { q, P, base, tries: [], state: 'ask', busy: false, sel: null };
    warm(Q.cur); xLoadFile(); xGetP(q);
    setBoard(q, P); paint();
  }
  // The engine starts on the position while you think: the ranking at 4-ply, or the cube. After an engine restart (a
  // review opened and closed) the cancelled work starts again.
  function warm(C) {
    if (!C || !C.base || ENG.state !== 'ready') return;
    const base = C.base;
    if (C.q.k === 'M') { hidden(base, '_rk', null); hidden(base, '_rk', moveRank(base, 'hi')); }
    else { const c = cubeEval(base.board, ER_PLY, base.g, 'hi'); c.catch(() => {}); hidden(base, '_c', c); }
  }
  function restarted() { const C = Q.cur; if (C && C.q) { warm(C); if (C.busy) { C.busy = false; C.pending = null; } paint(); } }
  // The quiz's game in S.game: your move with the dice, your turn before rolling, or their double to answer.
  function setBoard(q, P) {
    if (!Q.open) return;
    if (!q) { S.game = quizShell(); S.ui.view = null; return renderAll(); }      // no question: the starting position, no dice
    const M = q.k === 'M';
    S.game = { ...quizShell(), id: 'quiz-' + q.id, rules: P.rules, score: { ...P.score }, crawford: P.crawford, board: P.board.slice(), cube: { ...P.cube },
      phase: M ? 'move' : P.take ? 'offer' : 'preroll', onRoll: P.take ? 'bot' : 'me', dice: M ? P.dice.slice() : null, turnNo: q.t,
      turnSt: M ? { order: P.dice.slice(), steps: [] } : null, offer: P.take ? { by: 'bot', value: P.cube.value * 2 } : null };
    S.ui.view = null; renderAll();
  }
  const quizShell = () => ({ id: 'quiz', quiz: true, n: 1, rules: { type: 'cash', jacoby: true, beavers: false }, ply: 4, score: { me: 0, bot: 0 }, crawford: false,
    board: R.START.slice(), cube: { value: 1, owner: 0 }, phase: 'quiz', onRoll: null, dice: null, opening: null, turnNo: 0, turnSt: null, events: [], decisions: [],
    botLog: [], last: null, offer: null, resign: null, declined: {}, result: null, er: null, started: Date.now() });

  // ------------------------------------------------------------- answers
  // Your move, from BG Play's turn (Check, Enter, or Done).
  async function moveDone(t) {
    const C = Q.cur; if (!C || !C.q || C.busy || C.state !== 'ask' || C.q.k !== 'M') return;
    if (!t || !t.done) return;
    const P = C.P, after = t.board.slice(), name = R.notation(P.board, after, P.dice[0], P.dice[1]);
    const dec = { ...C.base, after, played: name }; hidden(dec, '_rk', C.base._rk);
    C.busy = true; C.pending = { name, after, steps: t.steps.map((s) => [s.from, s.to, s.hit]) }; paint();
    let r; try { r = await analyzeDecision(dec, 'hi'); } catch (e) { r = null; }
    if (Q.cur !== C) return;
    C.busy = false;
    if (!r || r.err) { C.pending = null; warm(C); paint(); return toast('The engine was busy: check again'); }
    judge({ name, cost: roCost(C.q, name, r.cost), res: r, after, steps: C.pending.steps });
  }
  // Double / No double (your turn before rolling), Take / Pass / Beaver (their double).
  async function cube(k) {
    const C = Q.cur; if (!C || !C.q || C.busy || C.state !== 'ask' || C.q.k === 'M') return;
    if (C.P.take ? !'TPB'.includes(k) : !'RD'.includes(k)) return;
    if (C.q.ro && C.q.eq) { const rr = roCube(C, k); return judge({ name: actName(C, k), k, cost: rr.cost, res: rr }); }
    const dec = { ...C.base, k }; hidden(dec, '_c', C.base._c);
    C.busy = true; paint();
    let r; try { r = await analyzeDecision(dec, 'hi'); } catch (e) { r = null; }
    if (Q.cur !== C) return;
    C.busy = false;
    if (!r || r.err) { warm(C); paint(); return toast('The engine was busy: answer again'); }
    judge({ name: actName(C, k), k, cost: r.cost, res: r });
  }
  // Positions rolled out by Progress (the user's rule, 2026-11-28: the rollout replaces 4-ply wherever it exists). A play
  // the rollout covers costs what the rollout says; one it doesn't (more than 0.08 behind at 4-ply) costs its 4-ply cost,
  // never less than the rollout's last listed play, as with the XG book.
  function roCost(q, name, cost4) {
    if (!q.ro || !q.top || !q.top.length) return cost4;
    const t = q.top.find((x) => x.m === name);
    return t ? t.c : Math.max(cost4, q.top[q.top.length - 1].c);
  }
  function roCube(C, k) {
    const e = C.q.eq, take = !!C.P.take;
    if (!take) {
      const doubled = Math.min(e.dt, e.dp), best = Math.max(e.nd, doubled);
      return { nd: e.nd, dt: e.dt, dp: e.dp, best: doubled > e.nd + 1e-9 ? 'Double' : 'No double', cost: Math.max(0, k === 'R' ? best - e.nd : best - doubled), ro: C.q.roc || 432 };
    }
    const DT = e.bv ? e.dt / 2 : e.dt, E = { P: -e.dp, T: -DT, B: C.base.g.bea ? -2 * DT : -Infinity }, best = Math.max(E.P, E.T, E.B);
    return { E, nd: e.nd, dt: e.dt, dp: e.dp, best: best === E.B ? 'Beaver' : best === E.T ? 'Take' : 'Pass', cost: Math.max(0, best - E[k]), ro: C.q.roc || 432 };
  }
  const actName = (C, k) => {
    const owned = !!C.P.cube.owner;
    return { R: owned ? 'No redouble' : 'No double', D: owned ? 'Redouble' : 'Double', T: 'Take', P: 'Pass', B: 'Beaver' }[k];
  };
  function judge(a) {
    const C = Q.cur, q = C.q, ok = r3(a.cost) < OK;
    C.tries.push(a); C.res = a.res;
    if (C.tries.length === 1 && !C.revealed) record(q, ok);
    C.state = ok ? 'right' : 'missed';
    showPlays(C.tries.length - 1);
    paint();
  }
  // The first attempt at a position each day counts toward the 3 days; the round counts each position once.
  function record(q, ok) {
    const st = { days: [], n: 0, w: 0, ...(stOf(q.id) || {}) }, day = today();
    st.days = (st.days || []).slice();
    if (st.lastDay !== day) { st.lastDay = day; st.n++; if (ok) { if (!st.days.includes(day)) st.days.push(day); } else st.w++; }
    st.lastOk = ok; st.last = new Date().toISOString();
    saveSt(q, st);
    const s = sess(); if (!s.shown.includes(q.id)) { s.shown.push(q.id); if (ok) s.right++; else s.wrong++; } s.cur = null; saveSess();
    Q.cur.st = st; Q.cur.mastered = st.days.length >= DAYS;
  }
  function retry() {
    const C = Q.cur; if (!C || C.state !== 'missed') return;
    C.state = 'ask'; C.pending = null; C.sel = null;
    if (C.q.k === 'M') { S.game.turnSt = { order: C.P.dice.slice(), steps: [] }; S.game.phase = 'move'; }
    S.ui.view = null; paint(); renderAll();
  }
  // Show answer: after a miss, or instead of answering (which counts as a miss for the day).
  async function reveal() {
    const C = Q.cur; if (!C || !C.q || C.busy || C.state === 'right' || C.state === 'shown') return;
    if (!C.tries.length && !C.revealed) record(C.q, false);
    C.revealed = true;
    if (!C.res && C.q.k !== 'M' && C.q.ro && C.q.eq) C.res = roCube(C, C.q.k);
    if (!C.res) {        // nothing answered yet: the analysis of the game's own decision gives the ranking or the cube
      const pl = C.q.k === 'M' ? playOf(C.P, C.q.p) : null;
      const dec = C.q.k === 'M' ? { ...C.base, after: pl ? pl.board : C.P.board, played: C.q.p } : { ...C.base, k: C.q.k };
      if (C.q.k === 'M') hidden(dec, '_rk', C.base._rk); else hidden(dec, '_c', C.base._c);
      C.busy = true; paint();
      let r; try { r = await analyzeDecision(dec, 'hi'); } catch (e) { r = null; }
      if (Q.cur !== C) return;
      C.busy = false;
      if (!r || r.err) { warm(C); paint(); return toast('The engine was busy: try again'); }
      C.res = r;
    }
    C.state = 'shown'; showPlays(C.tries.length ? C.tries.length - 1 : null); paint();
  }
  // The board after an answer: the start position with the best play in green and the play picked (yours by default)
  // in its band's colour.
  function showPlays(i) {
    const C = Q.cur; if (!C || C.q.k !== 'M') return;
    const P = C.P, rows = rankRows(C), best = rows[0], arrows = [];
    let sel = C.sel != null ? rows.find((r) => r.name === C.sel) : i != null && C.tries[i] ? rows.find((r) => r.name === C.tries[i].name) : null;
    if (C.state === 'shown' || C.state === 'right') { if (best && (!sel || sel.name !== best.name)) arrows.push({ steps: best.steps, mine: true, colour: ARROW.best, before: P.board }); }
    if (sel) arrows.push({ steps: sel.steps, mine: true, colour: ARROW[band(sel.cost)], before: P.board });
    S.ui.view = { board: P.board.slice(), arrows };
    renderAll();
  }
  function pick(name) { const C = Q.cur; if (!C) return; C.sel = name; showPlays(null); paint(); }
  // The top plays at 4-ply with every play you tried and the game's play: [{name, cost, steps, tags}]
  function rankRows(C) {
    const P = C.P, r = C.res, rows = [];
    if (!r || !r.cands) return rows;
    const top = r.cands[0].e;
    const add = (name, cost, b) => {
      let row = rows.find((x) => x.name === name);
      if (!row) { const e = b ? R.legalPlays(P.board, P.dice[0], P.dice[1]).plays.get(R.key(b)) : playOf(P, name); row = { name, cost: Math.max(0, cost), steps: stepsOf(e), tags: [] }; rows.push(row); }
      return row;
    };
    // the book's ranking for an opening position (its costs are the book's), the rollout's for a rolled-out one, else 4-ply
    if ((String(r.src || '').startsWith('XG book') || C.q.ro) && C.q.top) for (const t of C.q.top) add(t.m, t.c);
    else for (const c of r.cands) add(c.name, top - c.e, c.b);
    for (const a of C.tries) add(a.name, a.cost).tags.push('yours');
    if (C.q.p) add(C.q.p, C.q.c).tags.push('in the game');
    rows.sort((a, b) => a.cost - b.cost);
    return rows;
  }

  // ------------------------------------------------------------- the panel
  function paint() { if (Q.open) renderSide(); const ov = $('bqOv'); if (ov && ov.classList.contains('open')) ov.innerHTML = focusHtml(); }
  const fmtDate = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); } catch (e) { return ''; } };
  function gameLine(q, P) {
    const opp = q.opp && !/^OpenSage-/.test(q.opp) ? q.opp : 'Open Sage';
    const g = P.rules.type === 'match' ? `${P.rules.length}-point match, game ${q.g} (you ${P.score.me}, ${esc(opp)} ${P.score.bot}${P.crawford ? ', Crawford' : ''})` : `Cash game vs ${esc(opp)}`;
    return `${g} · turn ${q.t} · ${esc(fmtDate(q.at))}${q.src === 'review' ? ' · from a review' : ''}`;
  }
  function side() {
    const C = Q.cur, s = Q.F ? sess() : null, all = Q.F ? pool() : [];
    let h = `<div class="bar-top"><div class="title">Blunder Quiz</div>${btn('Focus', 'BQ.focus()', '', false, 'Choose the positions')}${btn('✕', 'BQ.exit()', 'icon', false, 'Back to BG Play')}</div>`;
    const inRound = s ? s.shown.filter((id) => all.some((q) => q.id === id)).length : 0;
    h += `<div class="score">${all.length ? `${inRound + (C && C.q && !s.shown.includes(C.q.id) ? 1 : 0)} of ${all.length} this round · ${s.right} right, ${s.wrong} wrong` : 'No positions in this focus'}</div>`;
    if (ENG.state !== 'ready' && !(C && C.xrun)) h += `<div class="card"><div class="muted">${esc(ENG.msg || 'Loading the engine…')}</div></div>`;
    if (!C) return h;
    if (C.empty) {
      const any = questions().length, loading = !Q.loaded || (window.PG && PG._state && !PG._state.loaded);
      return h + `<div class="card"><p>${loading ? 'Loading your positions…' : any ? 'No positions match this focus.' : 'No blunders yet. The blunders in your games appear here once they are in Progress, which scores every game as it ends.'}</p><div class="row">${btn('Focus', 'BQ.focus()')}${btn('Back to BG Play', 'BQ.exit()', 'primary')}</div></div>`;
    }
    if (C.done) {
      return h + `<div class="card"><div class="status good">Round complete</div><p class="small">${plural(C.n, 'position')} shown: ${s.right} right first time, ${s.wrong} missed${C.n ? ` (${Math.round((100 * s.right) / Math.max(1, s.right + s.wrong))}% right)` : ''}.</p><div class="row">${btn('Start a new round', 'BQ.newRound()', 'primary')}${btn('Focus', 'BQ.focus()')}</div></div>`;
    }
    const q = C.q, P = C.P, M = q.k === 'M';
    const opp = q.opp && !/^OpenSage-/.test(q.opp) ? q.opp : 'Open Sage';
    let prompt;
    if (M) prompt = `You rolled ${P.dice[0]}-${P.dice[1]}: your play`;
    else if (P.take) prompt = `${esc(opp)} ${P.cube.owner ? 'redoubles' : 'doubles'} to ${P.cube.value * 2}: take or pass?`;
    else prompt = `Your turn: ${P.cube.owner ? 'redouble' : 'double'} or roll?`;
    h += `<div class="card bq"><div class="status">${prompt}</div><div class="small muted">${gameLine(q, P)}</div>`;
    if (C.state === 'ask') {
      if (C.busy) h += `<div class="status run">Checking…</div>`;
      else if (M) {
        const t = S.game.phase === 'move' ? getTurn() : null, done = t && t.done;
        h += `<div class="row big">${btn('↶ Undo', 'userUndo()', '', !(t && t.steps.length))}${btn('✓ Check', 'BQ.check()', 'primary', !done)}</div>`;
        h += `<div class="hint">Make your play as in a game, then Check.</div>`;
      } else if (P.take) {
        const bv = P.rules.type === 'cash' && P.rules.beavers && !P.cube.owner;
        h += `<div class="row big">${btn('Pass', 'BQ.cube(\'P\')')}${btn('Take', 'BQ.cube(\'T\')', 'primary')}${bv ? btn(`Beaver (${P.cube.value * 4})`, 'BQ.cube(\'B\')', 'dbl') : ''}</div>`;
      } else {
        h += `<div class="row big">${btn(`${P.cube.owner ? 'Redouble' : 'Double'} to ${P.cube.value * 2}`, 'BQ.cube(\'D\')', 'dbl')}${btn('Roll', 'BQ.cube(\'R\')', 'primary')}</div>`;
      }
      if (!C.busy) h += `<div class="row">${btn('Show answer', 'BQ.reveal()')}${C.tries.length ? '' : btn('Skip', 'BQ.skip()')}</div>`;
      return h + '</div>';
    }
    const last = C.tries[C.tries.length - 1];
    if (C.state === 'missed') {
      const bd = band(last.cost);
      h += `<div class="verdict ${BANDCLS[bd]}"><b>✗ That's a mistake</b>: ${esc(last.name)} is ${bd === 'blunder' ? 'a blunder' : 'an error'} (${costTxt(last.cost)}).</div>`;
      h += `<div class="row big">${btn('Retry', 'BQ.retry()', 'primary')}${btn('Show answer', 'BQ.reveal()')}</div>`;
      return h + '</div>';
    }
    if (C.busy) return h + `<div class="status run">Working out the answer…</div></div>`;
    // right, or the answer shown
    if (C.state === 'right') {
      const first = C.tries.length === 1 && !C.revealed;
      h += `<div class="verdict ${r3(last.cost) < 0.0005 ? 'bq-best' : 'bq-close'}"><b>✓ Right</b>${r3(last.cost) < 0.0005 ? ': the best play' : `: within 0.020 of the best (${costTxt(last.cost)})`}${first ? '' : ' (not the first attempt, so it doesn\'t count today)'}.</div>`;
    } else h += `<div class="verdict"><b>The answer</b>${last ? `: your ${esc(last.name)} cost ${costTxt(last.cost)}` : ''}.</div>`;
    h += M ? ranking(C) : cubeTable(C);
    // the game and what counts
    const st = C.st || stOf(q.id);
    const days = st && st.days ? st.days.length : 0;
    h += `<div class="small">In the game: ${esc(q.p)} (${costTxt(q.c)}). ${q.pt ? `Position: ${esc(typeName(q.pt))}. ` : ''}Theme: ${esc(themeName(themeOf(q)))}${q.ls ? ` (${esc(q.ls)})` : ''}.</div>`;
    h += `<div class="small muted">${C.mastered ? '<b>Mastered</b>: right first time on 3 different days, so this one leaves the quiz.' : `Right first time on ${days} of ${DAYS} days so far.`}</div>`;
    h += `<div class="row big">${btn('Next ›', 'BQ.next()', 'primary', !!C.xrun)}${btn(C.xv ? 'Hide explanation' : 'Explain', 'BQ.explain()', C.xv ? '' : 'bqxbtn')}</div>`;
    if (!C.xv) h += `<div class="hint">${esc(xHint(q))}</div>`;
    return h + '</div>' + (C.xv ? xHtml(C) : '');
  }
  function ranking(C) {
    const rows = rankRows(C); if (!rows.length) return '';
    let h = '<table class="mini bqrank"><tr><th>Play</th><th>Cost</th><th></th></tr>';
    for (const r of rows.slice(0, 7)) {
      const sel = C.sel ? C.sel === r.name : r.tags.includes('yours') && r.name === C.tries[C.tries.length - 1]?.name;
      h += `<tr class="${sel ? 'sel' : ''}" onclick='BQ.pick(${esc(JSON.stringify(r.name))})'><td>${esc(r.name)}</td><td class="${BANDCLS[band(r.cost)]}">${costTxt(r.cost)}</td><td class="muted small">${esc(r.tags.join(', '))}</td></tr>`;
    }
    return h + `</table><div class="muted small">Tap a play to see it on the board (the best in green). ${String(C.res && C.res.src || '').startsWith('XG book') ? 'Costs from the XG opening book.' : C.q.ro && C.q.top ? `Rolled out: ${C.q.ro} games a play, about XG Roller++ (a play not listed: 4-ply).` : 'Open Sage 4-ply.'}</div>`;
  }
  function cubeTable(C) {
    const r = C.res; if (!r) return '';
    const P = C.P, f = (x) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(3);
    let h = '<table class="mini bqrank">';
    if (!P.take) {
      const owned = !!P.cube.owner, rows = [[owned ? 'No redouble' : 'No double', r.nd], [`${owned ? 'Redouble' : 'Double'}/take`, r.dt], [`${owned ? 'Redouble' : 'Double'}/pass`, r.dp]];
      for (const [l, v] of rows) h += `<tr><td>${esc(l)}</td><td>${f(v)}</td></tr>`;
      h += `</table><div class="small">Best: <b>${esc(r.best === 'Double' ? (owned ? 'Redouble' : 'Double') : owned ? 'No redouble' : 'No double')}</b>. Your equity ${r.ro ? `rolled out (${r.ro} games, about XG Roller++)` : 'at 4-ply'}, per cube before the double.</div>`;
    } else {
      const E = r.E || {};
      for (const [l, v] of [['Take', E.T], ['Pass', E.P], ['Beaver', E.B]]) if (Number.isFinite(v)) h += `<tr><td>${l}</td><td>${f(v)}</td></tr>`;
      h += `</table><div class="small">Best: <b>${esc(r.best)}</b>. Your equity ${r.ro ? `rolled out (${r.ro} games, about XG Roller++)` : 'at 4-ply'}, per cube before the double.</div>`;
    }
    const tried = C.tries.map((a) => `${a.name} ${costTxt(a.cost)}`).join(', ');
    return h + (tried ? `<div class="small muted">Your answer${C.tries.length > 1 ? 's' : ''}: ${esc(tried)}.</div>` : '');
  }

  // ------------------------------------------------------------- Explain (the user's request, 2026-11-28)
  // The explanation of a position, in this order: its section of a full game review (written to qexp/<id> by a later
  // review, or copied from the earlier reviews into quiz-explain.json), then Claude's Go deeper analysis kept from an
  // earlier pass (qexp/<id>), else Go deeper is run now: the review page (the BG Position Analyzer's code) hidden for this
  // one position, with the project's deep pass on the device, then Claude Opus 5.5 at high effort and its fact-check.
  // Copy data for Max effort is the analyzer's text for a new chat in the project; it's kept in qexp/<id> too.
  const XR = { doc: null, byKey: null, loading: null };
  // The position's key (quiz_explain.py xkey): board, cube value and owner, side on roll, dice high first ("00" for a cube
  // decision, which BG Play writes "D" for a take); and money ("m") or the match context, as gkey().
  function xkey(x) {
    const f = String(x || '').replace(/^XGID=/, '').split(':'), d0 = f[4] || '00';
    const d = /^[1-6][1-6]$/.test(d0) ? String(Math.max(+d0[0], +d0[1])) + Math.min(+d0[0], +d0[1]) : '00';
    return `${f[0]}:${+f[1] || 0}:${+f[2] || 0}:${+f[3] || 0}:${d}`;
  }
  function gkey(x) { const f = String(x || '').replace(/^XGID=/, '').split(':'), n = +f[8] || 0; return n ? `${n}:${+f[5] || 0}:${+f[6] || 0}:${(+f[7] || 0) & 1}` : 'm'; }
  function xLoadFile() {
    if (TARGET !== 'tile') { XR.done = true; return Promise.resolve(); }
    if (XR.loading) return XR.loading;
    XR.loading = fetch('quiz-explain.json').then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d || !Array.isArray(d.list) || !Array.isArray(d.secs)) return;
      const m = new Map(); for (const [k, g, s] of d.list) { if (!m.has(k)) m.set(k, []); m.get(k).push({ g, s }); }
      XR.doc = d; XR.byKey = m;
    }).catch(() => {}).then(() => { XR.done = true; paint(); });
    return XR.loading;
  }
  // The review section of a question: a review position takes its own review's; a game in Progress, a review of the same
  // position in the same kind of game (money, or the same match score).
  function revOf(q) {
    const c = XR.byKey && XR.byKey.get(xkey(q.x)); if (!c) return null;
    const D = XR.doc, rv = (e) => D.reviews[D.secs[e.s].r] || {};
    let pick, other = false;
    if (q.src === 'review') pick = c.find((e) => rv(e).link === q.rev);
    else {
      // the same position in the same kind of game; a section about the game's own play first
      const g = c.filter((e) => e.g === gkey(q.x));
      pick = g.find((e) => q.p && D.secs[e.s].h.includes(q.p)) || g[0];
      const r = pick && rv(pick), t = Date.parse(q.at), d = r && Date.parse(r.date);
      other = !!(pick && !(String(r.opp || '') === String(q.opp || '') && t && d && Math.abs(t - d) < 2 * 864e5));
    }
    if (!pick) return null;
    const sec = D.secs[pick.s];
    return { h: sec.h, md: sec.md, n: sec.n || 1, rev: rv(pick), other };
  }
  // qexp/<id>, read once a question is shown (null when there's none, or no database). Since 2026-11-30 the whole
  // collection is read once a visit (setDb: the focus panel counts the positions without a High, so it needs every one);
  // what it holds is used at once and read again in the background (xRefresh); a position it didn't cover, or one dropped
  // from Q.xd to be read again, is read here as before.
  function xGetP(q) {
    if (Q.xAll && Q.xd.has(q.id) && Q.xd.get(q.id) !== undefined) xRefresh(q);
    if (Q.xd.has(q.id)) return Q.xd.get(q.id) === undefined ? Q.xd.get('~' + q.id) : Promise.resolve();
    Q.xd.set(q.id, undefined); if (Q.db) Q.xfresh.add(q.id);
    if (Q.db) Q.xnodb.delete(q.id); else Q.xnodb.add(q.id);
    const p = (Q.db ? Promise.resolve().then(() => Q.db.doc('qexp/' + q.id).get()) : Promise.resolve(null)).then((s) => {
      const d = s && (typeof s.data === 'function' ? (s.exists === false ? null : s.data()) : s);
      Q.xd.set(q.id, d && d.v === 1 ? d : Q.xl[q.id] || null);
    }).catch(() => { Q.xd.set(q.id, Q.xl[q.id] || null); }).then(() => { Q.xd.delete('~' + q.id); if (Q.cur && Q.cur.q === q) paint(); });
    Q.xd.set('~' + q.id, p);
    return p;
  }
  // Once the collection is read, a question shown is read again once in the background, as before (a document written
  // by another device or a cloud task since then is seen even if the collection's update is late); what's shown meanwhile
  // is the collection's.
  function xRefresh(q) {
    if (!Q.db || Q.xfresh.has(q.id)) return; Q.xfresh.add(q.id);
    Promise.resolve().then(() => Q.db.doc('qexp/' + q.id).get()).then((s) => {
      const d = s && (typeof s.data === 'function' ? (s.exists === false ? null : s.data()) : s), v = d && d.v === 1 ? d : Q.xl[q.id] || null, cur = Q.xd.get(q.id);
      if (cur === undefined || canon(v) === canon(cur)) return;
      Q.xd.set(q.id, v); paint();
    }).catch(() => { /* the collection's copy stays */ });
  }
  const xReady = (q) => XR.done && Q.xd.has(q.id) && Q.xd.get(q.id) !== undefined;
  // The user's rule (2026-11-28): only an explanation made by the project's current method (claude/position-analysis.md:
  // Opus 5.5, two verifiers, one revision) is shown; anything older, or with no method recorded, is made again on the
  // first Explain. A review's section carries its review's method (rev.method), Claude's own analysis its own (method).
  const METHOD_MIN = '2026-11-28.1';
  const xFresh = (m) => typeof m === 'string' && m >= METHOD_MIN;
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
  const TILE_RULES = '2026-12-10.1', TILE_RULES_LABEL = 'pay now or pay later, the next-turn table, sets before rolls', TILE_RULES_AT = '2026-12-10T04:52:01Z';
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
  // What an analysis was built on, read from the deep pass's timing steps when it wasn't recorded ('' when they don't say)
  function stampEngine(steps) {
    let n = 0, seen = false;
    for (const x of Array.isArray(steps) ? steps : []) {
      const s = String(Array.isArray(x) ? x[0] : (x && x.n) || '');
      let m = /^engine: rollout of (\d+) plays? \((\d+) more already rolled out\)/.exec(s); if (m) { n += +m[1] + +m[2]; seen = true; continue; }
      m = /^engine: rollout, second round, (\d+) plays?/.exec(s); if (m) { n += +m[1]; seen = true; continue; }
      m = /^engine: no rollout needed \((\d+) plays? already rolled out\)/.exec(s); if (m) return `Open Sage, no rollout needed (${m[1]} play${m[1] === '1' ? '' : 's'} already rolled out)`;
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
  const stampText = (s) => stampLines(s).map((l) => l.t).join('\n');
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
  // The stamp as the quiz card draws it: muted lines under the text; the corrections open from the second line.
  function stampHtml(s) {
    const c = s.check && typeof s.check === 'object' ? s.check : null, fixes = c && !c.failed && Array.isArray(c.errors) ? c.errors : [];
    return stampLines(s).map((l) => {
      let h = esc(l.t);
      if (l.k === 'head' && s.link && s.where && /^https:\/\//.test(s.link)) h = h.replace(esc(s.where), `<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.where)}</a>`);
      if (l.k === 'who' && fixes.length) return `<details class="small muted bqst"><summary>${h} (tap to see)</summary><ul>${fixes.map((e) => `<li>${esc(e.claim)} <span class="muted">(${esc(e.why || '')})</span>${e.fix ? ` → ${esc(e.fix)}` : ''}</li>`).join('')}</ul></details>`;
      return `<div class="small muted bqst">${h}</div>`;
    }).join('');
  }
  // Where a kept analysis was made (documents from before 2026-12-02 don't say: from where they came from)
  // (S4, item 10) the old nightly task's Highs (to 30 November 2026) carry from: 'task' and no where
  const xWhereOf = (d) => String(d.where || '') || (d.from === 'review' ? 'BG Play review page' : d.from === 'task' ? 'nightly task' : d.batch ? 'Blunder Quiz (Proactive Analysis)' : 'Blunder Quiz');
  // The text of a kept analysis as shown: the nightly task's documents end with their own stamp paragraph ("High: written
  // by ... Made by the nightly task on <date>."), which the tile's stamp replaces. Display only: the kept text, and what
  // is copied or sent, stay as they are.
  const NIGHTLY_STAMP = /(^|\n[ \t]*\n)[ \t]*High: written by (?:(?!\n[ \t]*\n)[\s\S])*?Made by the nightly task on \d{4}-\d{2}-\d{2}\.\s*$/;
  const xShownMd = (d) => { const t = String((d && d.md) || ''); return d && d.from === 'task' ? t.replace(NIGHTLY_STAMP, '') : t; };
  // A kept analysis (xOf) as the stamp takes it; the review page draws the same lines from keptForReview's facts
  function xStamp(X) {
    if (X.kind === 'review') {
      const r = X.rev || {}, known = (v) => (v && v !== 'unknown' ? String(v) : '');
      return { kind: 'review', at: r.date || '', time: r.time || '', where: `full game review "${String(r.title || 'the review').replace(/^Match review:\s*/, '')}"`, link: /^https:\/\//.test(r.link || '') ? r.link : '',
        by: known(r.model), effort: known(r.effort), method: r.method || '' };
    }
    return { kind: X.level === 'medium' ? 'medium' : 'high', at: X.at || '', where: xWhereOf(X), secs: +X.secs || 0, by: X.by || '', check: X.check || null,
      method: X.method || '', rules: X.rules || '', engine: X.engine || stampEngine(X.timing), replaced: X.replaced || null };
  }
  // What a new Medium or High replaces (no text: the kind, the day, the method and the rules): the analysis shown, else
  // a document of an older method that is no longer shown
  function xWas(q, X) {
    if (X && X.kind === 'review') return stampWas({ kind: 'review', at: (X.rev || {}).date, method: (X.rev || {}).method });
    if (X && X.kind === 'deeper') return stampWas(X);
    const d = Q.xd.get(q.id) || Q.xl[q.id] || null;
    return d && d.md ? (d.kind === 'review' ? stampWas({ kind: 'review', at: (d.rev || {}).date, method: (d.rev || {}).method }) : stampWas(d)) : null;
  }
  function xOld(q) {      // an explanation from before the current method exists for this position (it is made again)
    const d = Q.xd.get(q.id) || Q.xl[q.id] || null, r = revOf(q);
    return !!((d && d.md && !xFresh(d.kind === 'review' ? d.rev && d.rev.method : d.method)) || (r && !xFresh(r.rev && r.rev.method)));
  }
  function xOf(q) {
    const d = Q.xd.get(q.id) || Q.xl[q.id] || null, mine = d && d.kind === 'deeper' && d.md && xFresh(d.method) ? { ...d, kind: 'deeper' } : null;
    // (2026-12-02: the newest wins) a Medium or High that replaced what was kept, a full review's section included, comes first
    if (mine && d.replaced) return mine;
    if (d && d.kind === 'review' && d.md && xFresh(d.rev && d.rev.method)) return { kind: 'review', h: d.h || '', md: d.md, n: d.n || 1, rev: d.rev || {}, copy: d.copy || '' };
    const r = revOf(q);
    if (r && xFresh(r.rev && r.rev.method)) return { kind: 'review', ...r, copy: (d && d.copy) || '' };
    if (mine) return mine;
    return { kind: xReady(q) ? 'none' : 'loading', copy: (d && d.copy) || '' };
  }
  function xSave(q, patch, fresh) {      // fresh: a new Medium or High, written whole (2026-12-02: the old text is not kept)
    const cur = fresh ? {} : Q.xd.get(q.id) || Q.xl[q.id] || {};
    const doc = JSON.parse(JSON.stringify({ ...cur, ...patch, v: 1, id: q.id, x: q.x, p: q.p })); delete doc.unsaved;
    Q.xd.set(q.id, doc); xKeep(q.id, doc, !Q.db);
    if (Q.db) xPut(q.id, doc);
  }
  function xKeep(id, doc, unsaved) {
    const loc = { ...doc }; delete loc.copy; if (unsaved) loc.unsaved = true;
    if (loc.kind === 'deeper' || unsaved) Q.xl[id] = loc;
    const ids = Object.keys(Q.xl).sort((a, b) => String(Q.xl[b].at || '').localeCompare(String(Q.xl[a].at || '')));
    for (const x of ids.slice(30)) delete Q.xl[x];
    jset(KX, Q.xl);
  }
  function xPut(id, doc) {
    Promise.resolve().then(() => Q.db.doc('qexp/' + id).set(doc)).then(() => { if (Q.xl[id] && Q.xl[id].unsaved) { delete Q.xl[id].unsaved; jset(KX, Q.xl); } })
      .catch((e) => { Q.err = 'Saving the explanation: ' + (e.code || e.message || e); xKeep(id, doc, true); });
  }
  // Kept from the review page (the user's request, 2026-11-29: "it should be saved to the quiz to avoid wasting that
  // effort"). A Medium or High made on the review page for one of the quiz's positions is kept as the quiz's own would
  // be, so Explain shows it instead of making it again. recs: the review's game numbers -> Progress record ids; it: the
  // review's item ("game:turn:kind"); r: what the review page handed over (app.js BGP_RV.keep). Kept only when the
  // position is a quiz question now, the explanation is about the game's own decision and agrees with the quiz on the
  // best play or action, and nothing better is stored: a full review's section stays, and a High is not replaced by a
  // Medium. Resolves to 'kept', or to the reason it was not.
  const XRANK = { medium: 1, high: 2 };
  // What a kept Medium or High is about, stored with it as `dec` (2026-11-29): the play explained and the best play as
  // the analysis page had them after its deep pass (names, and each play's position as the XGID's position field from
  // the side on roll), or the best cube action for your decision; and the colour the text gives you. A full game review
  // uses it to tell whether this kept High is the analysis of its own decision, and then uses it as that error's section
  // instead of writing another (claude/game-reviews-howto.md; src/quiz_explain.py --kept).
  const pkey = (b) => { const enc = (n, up) => (n === 0 ? '-' : String.fromCharCode((up ? 64 : 96) + n)); let s = enc(b[0], false); for (let p = 1; p <= 24; p++) s += b[p] > 0 ? enc(b[p], true) : enc(-b[p], false); return s + enc(b[25], true); };
  function xDec(q, d) {
    if (!d) return null;
    const you = String(d.userName || '');
    if (q.k === 'M') return Array.isArray(d.bestB) && Array.isArray(d.playedB) && d.bestB.length === 26 && d.playedB.length === 26
      ? { kind: 'checker', played: String(d.played || q.p || ''), best: String(d.best || ''), playedKey: pkey(d.playedB), bestKey: pkey(d.bestB), you } : null;
    const best = String(('TPB'.includes(q.k) ? d.opp : d.you) || '');
    return best ? { kind: 'cube', played: String(q.p || ''), best, you } : null;
  }
  // The quiz's question for a review item, when the review page and the quiz agree on the decision (the game's own play
  // and the same best play, or the same cube action); else the reason there is none.
  function xReviewQ(recs, it, r) {
    const [g, t, k] = String((it && it.id) || '').split(':'), rec = recs && recs[g];
    if (!rec || !r) return 'no';
    const q = questions().find((x) => x.id === `p-${rec}-${t}${k}`);
    if (!q) return 'not a quiz position';
    const P = setup(q), same = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);
    if (q.k === 'M') {
      if (r.kind !== 'checker') return 'no';
      const mine = playOf(P, q.p), best = playOf(P, q.top && q.top[0] ? q.top[0].m : q.b);
      if (!mine || !same(mine.board, r.playedB)) return 'another play';
      if (!best || !same(best.board, r.bestB)) return 'another best play';
    } else {
      if (r.kind !== 'cube') return 'no';
      if (String(q.b || '') !== String(('TPB'.includes(q.k) ? r.opp : r.you) || '')) return 'another action';
    }
    return q;
  }
  // qexp/<id> read again if it was first read before the database was connected
  const xLoad = (q) => { if (Q.db && Q.xnodb.has(q.id) && Q.xd.get(q.id) !== undefined) Q.xd.delete(q.id); return Promise.all([xLoadFile(), xGetP(q)]); };
  async function keepFromReview(recs, it, r) {
    if (!r || !r.md || !XRANK[r.level]) return 'no';
    const q = xReviewQ(recs, it, r);
    if (typeof q === 'string') return q;
    await xLoad(q);
    const X = xOf(q);
    // New Medium or New High on the review page (r.replace: it was asked for over the kept analysis) replaces it, whatever
    // is kept (2026-12-02: the newest wins); otherwise a full review's section stays, and a High is not replaced by a Medium
    if (r.replace !== true && X.kind === 'review') return 'the full review is kept';
    if (r.replace !== true && X.kind === 'deeper' && (XRANK[X.level] || 2) > XRANK[r.level]) return 'a higher level is kept';
    const was = xWas(q, X);
    xSave(q, { kind: 'deeper', from: 'review', where: 'BG Play review page', at: new Date().toISOString(), md: String(r.md), by: r.by || '', model: r.model || null, tier: r.tier || null,
      effort: r.level, level: r.level, secs: Math.round(+r.secs || 0), timing: Array.isArray(r.timing) ? r.timing.map((x) => ({ n: String(x[0]), s: +x[1] || 0 })) : null,
      toolSecs: r.toolSecs || null, method: r.method || null, check: r.check || null, tools: r.tools || 0, title: r.title || '', copy: r.copy || '', dec: xDec(q, r),
      rules: r.rules || TILE_RULES, engine: r.engine || null, ...(was ? { replaced: was } : {}) }, true);
    if (Q.cur && Q.cur.q === q) paint();
    return 'kept';
  }
  // The other way round (the user's rule, 2026-11-29: "if a high already exists in the database, reuse it in the review.
  // The high explanation should always be the same for a review, the blunder/error quiz, and in-tile runs"): what the
  // quiz would show for a review item's decision, for the review page to show instead of asking Claude again
  // (app.js BGP_RV.kept). The same sources in the same order as the quiz's own Explain (xOf): a full game review's
  // section, else the kept Medium or High, each by the current method only. Resolves to null when nothing is kept, or
  // when the review page and the quiz don't agree on the decision.
  async function keptForReview(recs, it, r) {
    const q = xReviewQ(recs, it, r);
    if (typeof q === 'string') return null;
    await xLoad(q);
    const X = xOf(q);
    if (X.kind === 'review') {
      const v = X.rev || {};
      return { kind: 'review', md: String(X.md || ''), h: String(X.h || ''), n: X.n || 1, other: !!X.other,
        rev: { title: v.title || '', date: v.date || '', time: v.time || '', link: v.link || '', model: v.model || '', effort: v.effort || '', method: v.method || '', cm: !!v.cm, note: v.note || '' } };
    }
    if (X.kind === 'deeper') return { kind: 'deeper', md: String(X.md || ''), level: XRANK[X.level] ? X.level : 'high', by: X.by || '', method: X.method || '', check: X.check || null,
      secs: +X.secs || 0, timing: Array.isArray(X.timing) ? X.timing : null, toolSecs: X.toolSecs || null, tools: X.tools || 0, at: X.at || '', from: X.from === 'review' ? 'review' : 'quiz',
      where: xWhereOf(X), rules: X.rules || '', engine: X.engine || '', replaced: X.replaced || null };
    return null;
  }
  function xHint(q) {
    const X = xOf(q);
    if (Q.cur && Q.cur.q === q && Q.cur.xrun && Q.cur.xrun.mode === 'deeper') return 'Claude is analysing this position: Explain shows it as it comes.';
    return X.kind === 'review' ? 'Explain: this position\'s analysis from its full game review.'
      : X.kind === 'deeper' ? 'Explain: Claude\'s analysis of this position, kept from an earlier pass.'
      : X.kind === 'none' ? (xOld(q) ? 'Explain: this position\'s earlier explanation was made before the current method. Claude writes a quick explanation at once; Medium and High under it run the standard analysis (it uses your Claude usage, and it\'s kept for later passes).'
        : 'Explain: Claude writes a quick explanation at once; Medium and High under it run the standard analysis (it uses your Claude usage, and it\'s kept for later passes).')
      : '';
  }
  // Explain (or Hide explanation). With no explanation yet, the quick explanation starts as soon as the sources have been
  // checked; Medium and High are buttons under it (the user's decision, 2026-11-29: the levels of the method).
  function explain() {
    const C = Q.cur; if (!C || !C.q || !['right', 'shown'].includes(C.state)) return;
    if (C.xv) { C.xv = false; paint(); return; }
    C.xv = true;
    if (Q.db && Q.xnodb.has(C.q.id) && Q.xd.get(C.q.id) !== undefined) { Q.xd.delete(C.q.id); xGetP(C.q); }
    if (C.q.k === 'M' && C.q.p && C.res) { C.sel = C.q.p; showPlays(null); }     // the board: the best play and the game's
    paint(); xScroll();
    Promise.all([xLoadFile(), xGetP(C.q)]).then(() => {
      if (Q.cur !== C || !C.xv) return;
      if (xOf(C.q).kind === 'none' && !Q.xq[C.q.id] && !C.xrun && !C.xerr && !C.xauto) { C.xauto = true; xRun('quick'); } else paint();
    });
  }
  const xScroll = () => setTimeout(() => { const el = $('bqX'); if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 60);
  const xOpp = (q) => (q.opp && !/^OpenSage-/.test(q.opp) ? q.opp : 'Open Sage');
  const xQuestion = (q) => (q.k === 'M'
    ? `This position is from my Blunder Quiz: in the game I played ${q.p}, an error. Explain why the best play is better, and what I should look for at the table.`
    : `This position is from my Blunder Quiz: my cube action in the game (${q.p}) was an error. Explain the right action and why.`);
  // The question as the review page takes a position (app.js reviewItems): the side on roll, its view of the board and
  // the cube, the game from its side, and what was played.
  function xItem(q, P) {
    const take = !!P.take, who = take ? 'bot' : 'me';
    const cube = { value: P.cube.value, owner: P.cube.owner === 0 ? 0 : P.cube.owner === who ? 1 : 2 };
    const it = { id: 'quiz:' + q.id, who, board: (take ? P.doubler : P.board).slice(), dice: q.k === 'M' ? P.dice.slice() : null, cube,
      game: ctxOf({ rules: P.rules, score: { me: P.score.me, bot: P.score.bot }, crawford: P.crawford }, who),
      cost: q.c, err: true, blunder: q.c >= BLUN, base: `Turn ${q.t}`, label: `Turn ${q.t}`, costTxt: costTxt(q.c), tier: band(q.c) };
    if (q.k === 'M') { const e = playOf(P, q.p); it.played = { after: (e ? e.board : P.board).slice(), name: q.p, by: 'me' }; }
    else if (take) { it.played = { action: 'Double', by: 'bot' }; it.answer = { action: { T: 'Take', P: 'Pass', B: 'Beaver' }[q.k], by: 'me' }; }
    else it.played = { action: q.k === 'D' ? 'Double' : 'No double', by: 'me' };
    return it;
  }
  // A run of the review page for the current question: 'quick' (the quick explanation, kept for this visit), 'deeper'
  // (the method at a level, 'medium' or 'high', kept) or 'copy' (Copy data for Max effort).
  const XLV = { medium: 'Medium', high: 'High' };
  function xSecs() { try { return JSON.parse(localStorage.getItem('bgp-level-secs') || '{}') || {}; } catch (e) { return {}; } }
  const xDur = (t) => (t < 90 ? `${Math.max(5, Math.round(t / 5) * 5)} s` : `${Math.round(t / 60)} min`);
  const xTime = (l) => { const t = xSecs()[l]; return t ? `${xDur(t)} last time` : 'not timed here yet'; };
  // One run of the review page, hidden, for a position: the question on screen (xRun) or one that is not (a Proactive
  // Analysis, 2026-11-30: "make this an option I can call from the Blunder Quiz module"). Resolves to {ok, r} (what the
  // page handed over), {ok: false, msg, copy}, or {stopped} after cancel(). on: step(m) and text(t) as the page reports
  // them; stay: BG Play's engine is left stopped when the page goes (the run restarts it once at its end); timeout (ms).
  // (2026-12-01, evening) a run's steps and its timeout on timers that keep time in a hidden window (app.js BGP_later): a
  // Proactive Analysis handed to a minimized PC must not wait a minute on each slowed page timer
  const later = (fn, ms) => (window.BGP_later ? BGP_later(fn, ms) : setTimeout(fn, ms)), unlater = (id) => (window.BGP_later ? BGP_later.clear(id) : clearTimeout(id));
  function xExec(q, mode, level, on = {}) {
    const P = setup(q), X = xOf(q), job = { done: false, qx: null };
    // a kept analysis with no copy text (a Proactive Analysis keeps none, review 2026-11-30): Copy data for Max effort makes
    // the text now and carries the analysis, as the copy kept with a High by hand does
    const prior = X.kind === 'review' && mode === 'copy' ? `From the full game review ${revName(X.rev)} (model ${X.rev.model || 'unknown'}, effort ${X.rev.effort || 'unknown'}):\n${X.h}\n\n${X.md}`
      : X.kind === 'deeper' && mode === 'copy' ? `Deeper analysis:\n${X.md}` : '';     // (2026-12-02) a Medium or High's copy is kept with it: not the text it replaces
    // the frame goes once its call back here has returned (onDone and onError run inside its script); only this run's frame
    const close = () => { if ($('rvFrame') && window.BGP_RV && BGP_RV.qx === job.qx) closeReview(!!on.stay); };
    job.p = new Promise((resolve) => {
      const fin = (v) => { if (job.done) return; job.done = true; unlater(job.timer); later(() => { close(); resolve(v); }, 0); };     // the next run's page never meets this one
      job.cancel = () => {
        if (job.done) return; job.done = true; unlater(job.timer);
        try { if (job.qx.abort) job.qx.abort(); } catch (e) { /* the page is going anyway */ }
        close(); resolve({ stopped: true });
      };
      job.qx = { mode, level, quick: (Q.xq[q.id] || {}).md || '', q: xQuestion(q), prior, rollout: !!(q.ro && q.k !== 'M'), note: 'It is one of the user\'s errors in their Blunder Quiz.',
        onStep: (m) => { if (!job.done && on.step) on.step(String(m || '')); },
        onText: (t) => { if (!job.done && on.text) on.text(String(t || '')); },
        onDone: (r0) => fin({ ok: true, r: JSON.parse(JSON.stringify(r0 || {})) }),
        onError: (m, copy) => fin({ ok: false, msg: String(m || 'It stopped'), copy: String(copy || '') }) };
      if (on.timeout) job.timer = later(() => { try { if (job.qx.abort) job.qx.abort(); } catch (e) { /* gone */ } fin({ ok: false, msg: 'It took too long', copy: '' }); }, on.timeout);
      Promise.resolve().then(() => showReview([xItem(q, P)], 'Blunder Quiz: explanation', null, xOpp(q), job.qx)).then(() => { if (job.done) close(); })   // cancelled while it loaded
        .catch((e) => fin({ ok: false, msg: 'The review page didn\'t load: ' + ((e && e.message) || e), copy: '' }));
    });
    return job;
  }
  // A Medium or High from the review page, kept: the same document whoever asked for it (the High button, or a Proactive
  // Analysis, which adds only `batch`), and the level's time on this device for the buttons' notes.
  function xKeepDeeper(q, r, level, secs, extra) {
    const was = xWas(q, xOf(q));        // (2026-12-02) the newest wins: what it replaces, recorded without its text
    xSave(q, { kind: 'deeper', at: new Date().toISOString(), md: String(r.md || ''), by: r.by || '', model: r.model || null, tier: r.tier || null,
      effort: r.level || level, level: r.level || level, secs, timing: Array.isArray(r.timing) ? r.timing.map((t) => ({ n: String(t[0]), s: +t[1] || 0 })) : null, toolSecs: r.toolSecs || null, method: r.method || null, check: r.check || null, tools: r.tools || 0, title: r.title || '', copy: r.copy || '', dec: xDec(q, r.dec),
      rules: r.rules || TILE_RULES, engine: r.engine || null, where: extra && extra.batch ? 'Blunder Quiz (Proactive Analysis)' : 'Blunder Quiz', ...(was ? { replaced: was } : {}), ...(extra || {}) }, true);
    try { const o = xSecs(); o[r.level || level] = secs; localStorage.setItem('bgp-level-secs', JSON.stringify(o)); } catch (e) { /* storage off */ }
  }
  async function xRun(mode, level) {
    const C = Q.cur; if (!C || !C.q || C.xrun) return;
    if (PA.run) return toast('One moment: the Proactive Analysis is running');
    if ($('rvFrame')) return toast('One moment: a review is open');
    if (!ENG.weights || typeof showReview !== 'function') return toast('The engine is still loading');
    const q = C.q;
    const run = { mode, level: mode === 'deeper' ? (XLV[level] ? level : 'high') : null, step: 'Starting the engine…', text: '', t0: Date.now() };
    C.xrun = run; C.xerr = null;
    const job = run.job = xExec(q, mode, run.level, { step: (m) => { if (C.xrun === run) { run.step = m; xPaint(); } }, text: (t) => { if (C.xrun === run) { run.text = t; xPaint(); } } });
    run.qx = job.qx; run.tick = setInterval(xPaint, 1000);
    paint(); xScroll();
    const v = await job.p;
    if (C.xrun !== run) return;          // cancelled, or the quiz left
    clearInterval(run.tick); C.xrun = null;
    if (!v.ok) { C.xerr = { mode, level: run.level, msg: v.msg, copy: v.copy }; if (Q.cur === C) paint(); return; }
    const r = v.r;
    if (mode === 'quick') {
      Q.xq[q.id] = { md: String(r.md || ''), by: r.by || '', at: r.at || new Date().toISOString(), secs: Math.round((Date.now() - run.t0) / 1000), method: r.method || '', rules: r.rules || TILE_RULES, where: 'Blunder Quiz' };
      if (Q.cur === C) { paint(); xScroll(); }
    } else if (mode === 'deeper') {
      xKeepDeeper(q, r, run.level, Math.round((Date.now() - run.t0) / 1000));
      if (Q.cur === C) { C.xv = true; paint(); xScroll(); }
    } else {
      const cur = Q.xd.get(q.id) || Q.xl[q.id] || {};
      if (r.copy) xSave(q, { copy: r.copy, cat: new Date().toISOString(), kind: cur.kind || 'copy', at: cur.at || new Date().toISOString() });
      if (Q.cur === C) paint();
      if (r.copy) xCopyText(r.copy); else toast('The data could not be gathered');
    }
  }
  function xCancel() {
    const C = Q.cur, run = C && C.xrun; if (!run) return;
    clearInterval(run.tick); C.xrun = null; if (run.job) run.job.cancel();
    if ($('rvFrame') && !PA.run) closeReview();
    if (run.mode !== 'copy') C.xerr = { mode: run.mode, level: run.level, msg: 'Stopped.', copy: '' };
    paint();
  }
  function xRetry() { const C = Q.cur; if (!C || C.xrun) return; const e = C.xerr || {}; C.xerr = null; if (e.mode === 'deeper') xRun('deeper', e.level); else xRun('quick'); }
  function xLevel(l) { const C = Q.cur; if (!C || C.xrun) return; C.xerr = null; xRun('deeper', l); }
  // Copy data for Max effort: at once when it's kept, else the review page makes it (a few seconds), then it's kept.
  function xCopy() {
    const C = Q.cur; if (!C || !C.q) return;
    if (C.xrun) {      // Go deeper is running: what the review page has so far
      let t = ''; try { t = C.xrun.qx && C.xrun.qx.copyNow ? String(C.xrun.qx.copyNow() || '') : ''; } catch (e) { t = ''; }
      return t ? xCopyText(t) : toast('Not ready yet: the engine is still analysing the position');
    }
    const X = xOf(C.q), have = X.copy || (C.xerr && C.xerr.copy);
    if (have) return xCopyText(have);
    xRun('copy');
  }
  // Report a flaw (the user's request, 2026-11-28: under every explanation): the note typed, then the same data as Copy
  // data for Max effort, for a chat in the project ("flaw:" is routed by START-HERE to the method's flaw log).
  function xFlaw() { const C = Q.cur; if (!C || !C.q) return; C.flawOpen = !C.flawOpen; paint(); if (C.flawOpen) setTimeout(() => { const el = $('bqFlaw'); if (el) el.focus(); }, 50); }
  function xFlawCopy() {
    const C = Q.cur; if (!C || !C.q) return;
    const note = String(($('bqFlaw') && $('bqFlaw').value) || C.flawNote || '').trim();
    if (!note) return toast('Type what was wrong with the explanation first');
    C.flawNote = note; C.flawArmed = true; xCopy();
  }
  async function xCopyText(t) {
    const C0 = Q.cur, flaw = !!(C0 && C0.flawArmed);
    if (flaw) { t = `flaw: ${C0.flawNote}\n\n${t}`; C0.flawArmed = false; }
    let ok = false;
    try { await navigator.clipboard.writeText(t); ok = true; } catch (e) {
      try { const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta); ta.focus(); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (e2) { ok = false; }
    }
    if (ok) { toast(flaw ? 'Copied: paste it into a chat in the Backgammon Analysis project to log the flaw' : 'Copied: paste it into a new chat in the Backgammon Analysis project, with Opus 5.5 at Max effort', 4000); return; }
    xSheet(t);     // copying needs a tap here (the data took a few seconds): the text, with Copy and Select all
  }
  function xSheet(t) {
    css();
    let el = $('bqXs'); if (!el) { el = document.createElement('div'); el.id = 'bqXs'; el.className = 'bqod'; el.setAttribute('role', 'dialog'); document.body.appendChild(el); }
    el.innerHTML = `<div class="bqodbox"><h3>Copy data for Max effort</h3><p class="small">Ready: tap Copy, then paste it into a new chat in the Backgammon Analysis project, with Opus 5.5 at Max effort.</p>
      <textarea id="bqXsText" rows="10" readonly></textarea><div class="row">${btn('Copy', 'BQ.xSheetCopy()', 'primary')}${btn('Select all', 'BQ.xSheetSelect()')}${btn('Close', 'BQ.xSheetClose()')}</div></div>`;
    $('bqXsText').value = t; el.classList.add('open');
  }
  async function xSheetCopy() {
    const ta = $('bqXsText'); if (!ta) return;
    let ok = false;
    try { await navigator.clipboard.writeText(ta.value); ok = true; } catch (e) { try { ta.focus(); ta.select(); ok = document.execCommand('copy'); } catch (e2) { ok = false; } }
    if (ok) { xSheetClose(); toast('Copied: paste it into a new chat in the Backgammon Analysis project, with Opus 5.5 at Max effort', 4000); } else toast('Copy blocked here: Select all, then copy');
  }
  function xSheetSelect() { const ta = $('bqXsText'); if (ta) { ta.focus(); ta.select(); } }
  function xSheetClose() { const el = $('bqXs'); if (el) el.classList.remove('open'); }
  const dayTxt = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? fmtDate(new Date(+m[1], +m[2] - 1, +m[3]).toISOString()) : fmtDate(s); };
  const revName = (r) => `"${String(r.title || 'the review').replace(/^Match review:\s*/, '')}" (${dayTxt(r.date)}${r.time ? `, ${r.time}` : ''})`;
  // While Go deeper runs only its own block is redrawn (the streamed text arrives several times a second).
  function xPaint() {
    const C = Q.cur, el = $('bqXrun');
    if (C && C.xrun && C.xrun.mode !== 'copy' && el) { el.innerHTML = xRunInner(C.xrun); return; }
    if (C && C.xrun && C.xrun.mode === 'copy') { const b = $('bqXcopy'); if (b) { b.textContent = `Preparing… ${Math.round((Date.now() - C.xrun.t0) / 1000)} s`; return; } }
    paint();
  }
  const xRunInner = (run) => `<div class="status run">${esc(run.step)} · ${Math.round((Date.now() - run.t0) / 1000)} s</div>${run.text ? `<div class="md">${md(run.text)}</div>` : ''}`;
  // The kept analysis as the card shows it: its heading names its kind ("· kept"), the text, then the stamp (2026-12-02)
  function xKeptHtml(q, X) {
    let h = '';
    if (X.kind === 'review') {
      const r = X.rev;
      h += `<div class="small"><b>Full game review</b> <span class="muted">· kept</span></div>`;
      if (r.cm) h += `<div class="small muted">This review analysed the cash game as a match at 0-0, so its numbers come from match play.</div>`;
      if (r.note) h += `<div class="small muted">${esc(r.note)}</div>`;
      if (X.other) h += `<div class="small muted">The same position, in the same kind of game, came up in that reviewed game: this is its analysis.</div>`;
      if (X.n > 1) h += `<div class="small muted">This part of the review covers ${X.n} positions together.</div>`;
      h += `<div class="bqxh">${esc(X.h)}</div><div class="md">${md(X.md)}</div>${stampHtml(xStamp(X))}`;
      const d = Q.xd.get(q.id) || Q.xl[q.id];
      if (d && d.kind === 'deeper' && d.md) h += `<details class="small"><summary>Claude's Go deeper analysis from an earlier pass (${esc(d.by || 'model not recorded')})</summary><div class="md">${md(xShownMd(d))}</div>${stampHtml(xStamp({ ...d, kind: 'deeper' }))}</details>`;
      return h;
    }
    return `<div class="small"><b>${XLV[X.level] || 'High'}</b> <span class="muted">· kept</span></div><div class="md">${md(xShownMd(X))}</div>${stampHtml(xStamp(X))}${timingFoot(X)}`;
  }
  const xCap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  function xHtml(C) {
    const q = C.q, X = xOf(q), run = C.xrun, kept = X.kind === 'review' || X.kind === 'deeper', was = kept ? xWas(q, X) : null;
    let h = '<div class="card bqx" id="bqX">';
    // Medium and High (the method at that level: Opus 5.5 writer and fact verifier at that effort, one revision), always
    // (2026-12-02): over a kept analysis New Medium and New High, which replace it when they finish
    const lvBtns = () => ['medium', 'high'].map((l) => btn(`${kept ? 'New ' : ''}${XLV[l]}`, `BQ.xLevel('${l}')`, '', false, kept ? `Writes this position's analysis again at ${l} effort with the current method and tile rules; it replaces the kept one when it finishes` : `The standard analysis with the writer and the fact verifier at ${l} effort`).replace('<button', `<button id="bqXlv-${l}"`)).join('');
    const times = `Medium: ${xTime('medium')}. High: ${xTime('high')}.`;
    const lvNote = `<div class="small muted" id="bqXlvNote">${kept ? `${stampNewNote(was, 'Cancel keeps it')} ${times}` : `Medium and High: the standard analysis (the project's deep pass on this device, Opus 5.5 writer and fact verifier at that effort, one revision), kept for later passes. ${times}`}</div>`;
    const quick = Q.xq[q.id];
    const quickHtml = quick ? `<div class="md">${md(quick.md)}</div>${stampHtml({ kind: 'quick', at: quick.at || '', where: quick.where || 'Blunder Quiz', secs: +quick.secs || 0, by: quick.by || '', method: quick.method || '', rules: quick.rules || '' })}` : '';
    if (run && run.mode === 'quick') {
      h += `<div id="bqXrun">${xRunInner(run)}</div><div class="row">${btn('Cancel', 'BQ.xCancel()')}</div>`;
      return h + '</div>';
    }
    if (run && run.mode === 'deeper') {
      if (X.kind === 'none') h += quickHtml;
      // a New run: the kept analysis stays until the new one finishes (folded under this line)
      else h += `<details class="small" id="bqXkeep"><summary>${esc(xCap(stampOver(was)))} stays until the new ${XLV[run.level]} finishes; then the new one replaces it (Cancel keeps it).</summary>${xKeptHtml(q, X)}</details>`;
      h += `<div class="small muted">${XLV[run.level]}: Claude (Opus 5.5, ${run.level} effort) is analysing this position: the project's deep pass on this device, then the writing, a fact verifier and one revision. It uses your Claude usage, and it's kept for later passes.</div>`;
      h += `<div id="bqXrun">${xRunInner(run)}</div><div class="row">${btn('Cancel', 'BQ.xCancel()')}${btn('Copy data for Max effort', 'BQ.xCopy()', '', false, 'What\'s done so far: the position, the engine\'s results and the explanation so far')}</div>`;
      h += `<div class="small muted">Copy data for Max effort copies what's done so far, for a new chat in the Backgammon Analysis project.</div>`;
      return h + '</div>';
    }
    const err = C.xerr && C.xerr.mode !== 'copy' ? C.xerr : null, shown = kept || !!quick;
    if (kept) h += xKeptHtml(q, X);
    else if (X.kind === 'none' && (quick || err)) h += quickHtml;
    else h += `<div class="small muted">Looking for this position's explanation…</div>`;
    if (err && (kept || X.kind === 'none')) h += `<div class="small bad">${err.mode === 'deeper' ? `${XLV[err.level] || 'The analysis'}: ` : 'Quick explanation: '}${esc(err.msg)}</div>`;
    if (kept || (X.kind === 'none' && (quick || err))) h += `<div class="row">${err && err.mode === 'quick' ? btn('Try again', 'BQ.xRetry()') : ''}${lvBtns()}</div>${lvNote}`;
    const busy = run && run.mode === 'copy';
    h += `<div class="row">${btn(busy ? 'Preparing…' : 'Copy data for Max effort', 'BQ.xCopy()', '', busy, 'The position, the engine\'s results and the explanation, for a new chat in the project at Max effort').replace('<button', '<button id="bqXcopy"')}`;
    if (shown) h += btn('Report a flaw…', 'BQ.xFlaw()', '', busy, 'Type what was wrong; the copy goes into a chat in the project').replace('<button', '<button id="bqXflaw"');
    if (q.rec && window.PG && PG.review) h += btn('Review the game', `BQ.reviewGame(${esc(JSON.stringify(q.rec))})`);
    if (X.kind !== 'review' && q.rev && /^https:\/\//.test(q.rev)) h += `<a class="btnlink" href="${esc(q.rev)}" target="_blank" rel="noopener">Open the review</a>`;
    h += `</div>`;
    if (C.flawOpen && shown) h += `<div class="bqflaw"><textarea id="bqFlaw" rows="2" style="width:100%;box-sizing:border-box" placeholder="What was wrong with the explanation?" oninput="BQ._flawNote(this.value)">${esc(C.flawNote || '')}</textarea><div class="row">${btn('Copy the flaw report', 'BQ.xFlawCopy()', 'primary')}${btn('Cancel', 'BQ.xFlaw()')}</div></div>`;
    h += `<div class="small muted">Copy data for Max effort: the position, the engine's results${shown ? ' and this explanation' : ''}, to paste into a new chat in the Backgammon Analysis project.</div>`;
    if (C.xerr && C.xerr.mode === 'copy') h += `<div class="small bad">${esc(C.xerr.msg)}</div>`;
    return h + '</div>';
  }
  // Where an analysis's time went: the review page's steps (the engine on this device, then Claude), kept with it.
  function timingFoot(X) {
    const st = X.timing; if (!Array.isArray(st) || !st.length) return '';
    const cl = st.filter((s) => String(s.n).startsWith('Claude')).reduce((a, s) => a + s.s, 0), all = st.reduce((a, s) => a + s.s, 0), tl = X.toolSecs;
    return `<details class="small"><summary>Timing: ${xDur(X.secs || all)} in all (engine ${xDur(all - cl)}, Claude ${xDur(cl)}; the rest is starting the review page and its first analysis)</summary><ul>${st.map((s) => `<li>${esc(s.n)}: ${Number(s.s).toFixed(1)} s</li>`).join('')}${tl && tl.calls ? `<li>Inside the Claude steps, engine tools it called (${tl.calls}): ${(tl.writer + tl.verifier).toFixed(1)} s</li>` : ''}</ul></details>`;
  }
  function checkFoot(c) {
    if (!c) return '';
    if (c.v === 2 && !c.failed) {       // the method's two verifiers (facts, reasoning) and the writer's one revision
      const part = [c.factsFailed ? 'the fact verifier gave no result' : `${c.n} statement${c.n === 1 ? '' : 's'} checked, ${c.wrong} wrong or unsupported`];
      if (!c.noLogic) part.push(c.logicFailed ? 'the logic verifier gave no result' : `${c.logic} reasoning finding${c.logic === 1 ? '' : 's'}`);   // before 2026-11-29: a logic verifier too
      const head = `✓ Verified (${c.noLogic ? 'facts' : 'facts and reasoning'}): ${part.join('; ')}${c.revised ? '; the writer revised once' : ''}.`;
      if (!c.errors || !c.errors.length) return `<div class="small good">${head}</div>`;
      return `<details class="small"><summary class="good">${head} (tap to see)</summary><ul>${c.errors.map((e) => `<li>${esc(e.claim)} <span class="muted">(${esc(e.why || '')})</span>${e.fix ? ` → ${esc(e.fix)}` : ''}</li>`).join('')}</ul></details>`;
    }
    if (c.failed) return '<div class="small muted">Not fact-checked: the check didn\'t return a result.</div>';
    if (!c.errors || !c.errors.length) return '<div class="small good">✓ Fact-checked against the engine data: no errors found.</div>';
    return `<details class="small"><summary class="good">✓ Fact-checked: ${c.errors.length} correction${c.errors.length > 1 ? 's' : ''} made (tap to see)</summary><ul>${c.errors.map((e) => `<li><s>${esc(e.claim)}</s> → ${esc(e.fix || '')} <span class="muted">(${esc(e.why || '')})</span></li>`).join('')}</ul></details>`;
  }
  // The analyzer's markdown (review.js md): paragraphs, bullets, headings, bold and italics, GitHub tables; rolls such as
  // 4-3 never break across lines. Its text is escaped first: it's Claude's or a review's, never markup.
  function md(t) {
    const e = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const inl = (x) => e(x).replace(/(^|[^\d])([1-6]-[1-6])(?!\d)/g, '$1<span class="nw">$2</span>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)\*(\S[^*]*?)\*(?=\s|$|[.,;:])/g, '$1<i>$2</i>');
    const cells = (line) => { let x = line.trim(); if (x.startsWith('|')) x = x.slice(1); if (x.endsWith('|') && !x.endsWith('\\|')) x = x.slice(0, -1); return x.split('|').map((c) => c.trim()); };
    const isSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('-');
    const isRow = (line) => line.includes('|') && cells(line).length >= 2;
    const lines = String(t || '').split('\n');
    let out = '', inList = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isRow(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
        if (inList) { out += '</ul>'; inList = false; }
        const head = cells(line), right = cells(lines[i + 1]).map((c) => /-:$/.test(c));
        const num = (x) => /^[−+-]?\d*\.?\d+%?$/.test(x.replace(/\s/g, ''));
        const rows = []; let j = i + 2;
        for (; j < lines.length && isRow(lines[j]) && !isSep(lines[j]); j++) { const c = cells(lines[j]); while (c.length < head.length) c.push(''); rows.push(c.slice(0, head.length)); }
        const numCol = head.map((_, k) => right[k] || (rows.some((r) => r[k]) && rows.every((r) => !r[k] || num(r[k]))));
        const body = rows.map((c) => '<tr>' + c.map((x, k) => `<td class="${numCol[k] ? 'num' : ''}">${inl(x)}</td>`).join('') + '</tr>').join('');
        out += `<div class="mdt"><table><thead><tr>${head.map((x, k) => `<th class="${numCol[k] ? 'num' : ''}">${inl(x)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
        i = j - 1; continue;
      }
      if (isSep(line) && /\|/.test(line)) continue;
      const m = /^\s*[-*•]\s+(.*)/.exec(line), hd = /^(#{1,6})\s+(.*)/.exec(line);
      if (m) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${inl(m[1])}</li>`; continue; }
      if (inList) { out += '</ul>'; inList = false; }
      const n = Math.min(6, (hd ? hd[1].length : 0) + 2);
      if (hd) out += `<h${n}>${inl(hd[2])}</h${n}>`; else if (line.trim()) out += `<p>${inl(line)}</p>`;
    }
    return out + (inList ? '</ul>' : '');
  }

  // ------------------------------------------------------------- the focus panel
  function focus() { css(); xLoadFile(); let ov = $('bqOv'); if (!ov) { ov = document.createElement('div'); ov.id = 'bqOv'; ov.className = 'bqov'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-label', 'Blunder Quiz focus'); document.body.appendChild(ov); } ov.innerHTML = focusHtml(); ov.classList.add('open'); }
  function focusClose() { const ov = $('bqOv'); if (ov) ov.classList.remove('open'); if (Q.open) { const C = Q.cur, all = pool(); if (!C || C.empty || C.done || (C.q && C.state === 'ask' && !all.some((q) => q.id === C.q.id))) next(true); else paint(); } }
  function chips(key, list, counts) {
    const F = Q.F; let h = '<div class="bqchips">';
    for (const [k, name] of list) {
      const n = counts[k] || 0, on = F[key].includes(k); if (!n && !on) continue;
      h += `<button class="${on ? 'on' : ''}" onclick='BQ.toggle(${esc(JSON.stringify(key))}, ${esc(JSON.stringify(k))})'>${esc(name)} <span class="n">${n}</span></button>`;
    }
    return h + '</div>';
  }
  const countBy = (list, f) => { const m = {}; for (const q of list) { const k = f(q); m[k] = (m[k] || 0) + 1; } return m; };
  function focusHtml() {
    const F = Q.F, all = pool(), s = sess();
    const qs = questions(), mastered = qs.filter((q) => retired(q.id)).length;
    let h = `<div class="bqhead"><div class="title">Blunder Quiz: focus</div>${btn('Done', 'BQ.focusClose()', 'primary')}</div><div class="bqbody">`;
    const pa = paHead(all);     // the positions without a High, and Proactive Analysis (2026-11-30)
    h += `<p class="small" id="bqFocusHead"><b>${plural(all.length, 'position')}</b> in this focus${pa.line}${mastered ? ` · ${mastered} mastered (right first time on 3 days)` : ''}. This round: ${s.shown.filter((id) => all.some((q) => q.id === id)).length} of ${all.length} shown, ${s.right} right, ${s.wrong} wrong. ${btn('Start over', 'BQ.newRound()', 'small')}${pa.btn}</p>${pa.note}`;
    h += `<h4>Mistakes</h4><div class="seg">${[[false, 'Blunders (0.080+)'], [true, 'Errors too (0.020+)']].map(([v, l]) => `<button class="${F.errors === v ? 'on' : ''}" onclick="BQ.set('errors', ${v})">${l}</button>`).join('')}</div>`;
    h += `<h4>Decisions</h4>${chips('kind', [['checker', 'Checker plays'], ['cube', 'Cube decisions']], countBy(pool(F, 'kind'), (q) => (q.k === 'M' ? 'checker' : 'cube')))}`;
    h += `<h4>Position type</h4>${chips('types', (window.PG && PG.TYPES) || [], countBy(pool(F, 'types'), (q) => q.pt))}`;
    h += `<h4>Theme</h4>${chips('themes', THEMES, countBy(pool(F, 'themes'), themeOf))}`;
    const ck = countBy(pool(F, 'kinds').filter((q) => q.ck), (q) => q.ck);
    if (Object.keys(ck).length || F.kinds.length) h += `<h4>Cube error kind</h4>${chips('kinds', (window.PG && PG.KINDS) || [], ck)}`;
    const nw = pool(F, 'wrong').filter((q) => { const st = stOf(q.id); return st && st.lastOk === false; }).length;
    h += `<h4>More</h4><div class="bqchips"><button class="${F.wrong ? 'on' : ''}" onclick="BQ.set('wrong', ${!F.wrong})">Only ones I missed last time <span class="n">${nw}</span></button>`;
    h += `<button class="${F.od ? 'on' : ''}" onclick="BQ.odOpen()">On Demand${F.od && F.odq ? `: “${esc(F.odq.text.slice(0, 40))}${F.odq.text.length > 40 ? '…' : ''}”` : ''}</button></div>`;
    h += `<p class="muted small">Chips show how many positions each adds with the rest of the focus. None picked in a row = any. Themes for your BG Play games are worked out from what the best play does that yours didn't (a hit, a point, an anchor, fewer shots); the earlier reviews' positions carry their review's theme.</p>`;
    return h + '</div>';
  }
  function toggle(key, k) { const a = Q.F[key], i = a.indexOf(k); if (i >= 0) a.splice(i, 1); else a.push(k); saveF(); const ov = $('bqOv'); if (ov) ov.innerHTML = focusHtml(); }
  function set(key, v) { Q.F[key] = v; saveF(); const ov = $('bqOv'); if (ov) ov.innerHTML = focusHtml(); }

  // ------------------------------------------------------------- On Demand: a description -> a filter, by Claude
  const OD_LANG = `A JSON filter over backgammon positions, as nested arrays. The position is the one faced before the decision, seen from "me" (the player deciding); "opp" is the opponent. Points are in each side's own numbering (1-6 its home board, 25 its bar).
Numbers: ["at",side,point] checkers of that side on its point; ["count",side,lo,hi] its checkers on points lo..hi; ["blots",side,lo,hi]; ["points",side,lo,hi] points it holds (2+ checkers) in lo..hi; ["bar",side]; ["off",side] checkers borne off; ["pips",side]; ["cost"] what the game's decision cost; ["cube"] the cube value; ["turn"]; ["len"] match length (0 cash); ["away",side] points still needed in a match; ["+",a,b,...]; ["-",a,b]; plain numbers.
Tests: ["==",a,b] ["!=",a,b] ["<",a,b] ["<=",a,b] [">",a,b] [">=",a,b]; ["and",t,...] ["or",t,...] ["not",t]; ["is",field,[values]] with field one of kind (checker|cube), decision (M checker play, R no double, D double, T take, P pass, B beaver), type (opening, blitz, vs-blitz, primevprime, priming, vs-priming, bearin, backgame, holding, vs-bearin, vs-backgame, vs-holding, middle, race, bearoff), theme (hitting, attack, blocking, anchoring, entering, safety, unhittable, holding, paynow, backgame, bearin, closing, gammon, cube, other), cubeKind (missed-DP, missed-TG, wrong-DP, wrong-TG, wrong-take, wrong-pass, wrong-beaver, missed-beaver), game (cash|match), source (bgplay|galaxy|review), roll ("6-4", higher first; "6-6"), opp (opponent name).
Plays (checker plays only): ["best",t] the best play satisfies t; ["played",t] the play made in the game satisfies t. Inside them numbers describe the position after that play, and ["hits"] (checkers it hit), ["made",lo,hi] (points it newly made in lo..hi of my side), ["slots",lo,hi] (points where it left a new lone checker) also work.`;
  const OD_EX = `Examples: "their 5 point slotted" -> ["==",["at","opp",5],1]. "I'm on the bar" -> [">=",["bar","me"],1]. "best play hits" -> ["best",[">=",["hits"],1]]. "I made my 5 point in the game but shouldn't have" -> ["played",[">=",["made",5,5],1]]. "races where I'm behind" -> ["and",["is","type",["race"]],[">",["pips","me"],["pips","opp"]]]. "cube decisions in matches" -> ["and",["is","kind",["cube"]],["is","game",["match"]]].`;
  const NUMS = new Set(['at', 'count', 'blots', 'points', 'bar', 'off', 'pips', 'cost', 'cube', 'turn', 'len', 'away', '+', '-', 'hits', 'made', 'slots']);
  const TESTS = new Set(['==', '!=', '<', '<=', '>', '>=', 'and', 'or', 'not', 'is', 'best', 'played']);
  const FIELDS = new Set(['kind', 'decision', 'type', 'theme', 'cubeKind', 'game', 'source', 'roll', 'opp']);
  function odCheck(e, inPlay = false, want = 'test') {
    const bad = (m) => { throw new Error(m); };
    if (typeof e === 'number') { if (want !== 'num') bad('a number where a test belongs'); return; }
    if (!Array.isArray(e) || typeof e[0] !== 'string') bad('every part must be ["op", ...] or a number');
    const op = e[0];
    if (want === 'num' && !NUMS.has(op)) bad(`"${op}" isn't a number`);
    if (want === 'test' && !TESTS.has(op)) bad(`"${op}" isn't a test`);
    const side = (s) => { if (s !== 'me' && s !== 'opp') bad(`side must be "me" or "opp", not ${JSON.stringify(s)}`); };
    const pt = (p) => { if (!Number.isInteger(p) || p < 0 || p > 25) bad(`point ${JSON.stringify(p)} out of 0-25`); };
    switch (op) {
      case 'at': side(e[1]); pt(e[2]); break;
      case 'count': case 'blots': case 'points': side(e[1]); pt(e[2]); pt(e[3]); break;
      case 'bar': case 'off': case 'pips': case 'away': side(e[1]); break;
      case 'cost': case 'cube': case 'turn': case 'len': break;
      case 'hits': if (!inPlay) bad('"hits" works only inside "best" or "played"'); break;
      case 'made': case 'slots': if (!inPlay) bad(`"${op}" works only inside "best" or "played"`); pt(e[1]); pt(e[2]); break;
      case '+': if (e.length < 3) bad('"+" needs two numbers'); e.slice(1).forEach((x) => odCheck(x, inPlay, 'num')); break;
      case '-': if (e.length !== 3) bad('"-" needs two numbers'); odCheck(e[1], inPlay, 'num'); odCheck(e[2], inPlay, 'num'); break;
      case '==': case '!=': case '<': case '<=': case '>': case '>=': if (e.length !== 3) bad(`"${op}" needs two numbers`); odCheck(e[1], inPlay, 'num'); odCheck(e[2], inPlay, 'num'); break;
      case 'and': case 'or': if (e.length < 2) bad(`"${op}" needs tests`); e.slice(1).forEach((x) => odCheck(x, inPlay, 'test')); break;
      case 'not': if (e.length !== 2) bad('"not" takes one test'); odCheck(e[1], inPlay, 'test'); break;
      case 'is': if (!FIELDS.has(e[1])) bad(`unknown field "${e[1]}"`); if (!Array.isArray(e[2]) || !e[2].length || !e[2].every((v) => typeof v === 'string')) bad('"is" needs a list of values'); break;
      case 'best': case 'played': if (inPlay) bad('a play inside a play'); if (e.length !== 2) bad(`"${op}" takes one test`); odCheck(e[1], true, 'test'); break;
      default: bad(`unknown "${op}"`);
    }
  }
  function odEval(e, x) {      // x: {q, b (the position or the board after a play), before (inside a play), after}
    if (typeof e === 'number') return e;
    const [op] = e, b = x.b, q = x.q;
    const at = (s, p) => (p === 25 ? (s === 'me' ? b[25] : b[0]) : s === 'me' ? Math.max(0, b[p] || 0) : Math.max(0, -(b[25 - p] || 0)));
    const range = (s, lo, hi, f) => { let n = 0; for (let p = Math.min(lo, hi); p <= Math.max(lo, hi); p++) if (p >= 1 && p <= 24) n += f(at(s, p)); return n; };
    switch (op) {
      case 'at': return at(e[1], e[2]);
      case 'count': return range(e[1], e[2], e[3], (n) => n);
      case 'blots': return range(e[1], e[2], e[3], (n) => (n === 1 ? 1 : 0));
      case 'points': return range(e[1], e[2], e[3], (n) => (n >= 2 ? 1 : 0));
      case 'bar': return e[1] === 'me' ? b[25] : b[0];
      case 'off': { const c = R.counts(b); return 15 - (e[1] === 'me' ? c.me : c.op); }
      case 'pips': { const p = R.pips(b); return e[1] === 'me' ? p[0] : p[1]; }
      case 'cost': return q.c;
      case 'cube': return setup(q).cube.value;
      case 'turn': return q.t;
      case 'len': return setup(q).rules.type === 'match' ? setup(q).rules.length : 0;
      case 'away': { const P = setup(q); return P.rules.type === 'match' ? P.rules.length - (e[1] === 'me' ? P.score.me : P.score.bot) : 0; }
      case '+': return e.slice(1).reduce((s, y) => s + odEval(y, x), 0);
      case '-': return odEval(e[1], x) - odEval(e[2], x);
      case 'hits': return Math.max(0, x.after[0] - x.before[0]);
      case 'made': { let n = 0; for (let p = Math.min(e[1], e[2]); p <= Math.max(e[1], e[2]); p++) if (p >= 1 && p <= 24 && x.after[p] >= 2 && x.before[p] < 2) n++; return n; }
      case 'slots': { let n = 0; for (let p = Math.min(e[1], e[2]); p <= Math.max(e[1], e[2]); p++) if (p >= 1 && p <= 24 && x.after[p] === 1 && x.before[p] <= 0) n++; return n; }
      case '==': return odEval(e[1], x) === odEval(e[2], x);
      case '!=': return odEval(e[1], x) !== odEval(e[2], x);
      case '<': return odEval(e[1], x) < odEval(e[2], x);
      case '<=': return odEval(e[1], x) <= odEval(e[2], x);
      case '>': return odEval(e[1], x) > odEval(e[2], x);
      case '>=': return odEval(e[1], x) >= odEval(e[2], x);
      case 'and': return e.slice(1).every((y) => odEval(y, x));
      case 'or': return e.slice(1).some((y) => odEval(y, x));
      case 'not': return !odEval(e[1], x);
      case 'is': {
        const P = setup(q), v = { kind: q.k === 'M' ? 'checker' : 'cube', decision: q.k, type: q.pt, theme: themeOf(q), cubeKind: q.ck, game: P.rules.type,
          source: q.src === 'review' ? 'review' : q.src === 'galaxy' || q.src === 'xg' ? 'galaxy' : 'bgplay', roll: P.dice ? `${P.dice[0]}-${P.dice[1]}` : '', opp: q.opp }[e[1]];
        return e[2].some((w) => String(w).toLowerCase() === String(v || '').toLowerCase());
      }
      case 'best': case 'played': {
        if (q.k !== 'M') return false;
        const P = setup(q), name = op === 'best' ? (q.top && q.top[0] ? q.top[0].m : q.b) : q.p, pl = playOf(P, name);
        if (!pl) return false;
        return !!odEval(e[1], { q, b: pl.board, before: P.board, after: pl.board });
      }
      default: return false;
    }
  }
  function odCompute(odq) {
    const set = new Set();
    for (const q of questions()) { try { const P = setup(q); if (odEval(odq.expr, { q, b: P.board })) set.add(q.id); } catch (e) { /* not this one */ } }
    Q.od = { key: odq.key, set };
    return set;
  }
  // The box: a description, the recent ones, Find / Use / Turn off.
  function odOpen() {
    css();
    let el = $('bqOd'); if (!el) { el = document.createElement('div'); el.id = 'bqOd'; el.className = 'bqod'; el.setAttribute('role', 'dialog'); document.body.appendChild(el); }
    Q.odTry = Q.F.od && Q.F.odq ? { ...Q.F.odq } : null; Q.odMsg = Q.F.od ? 'On now.' : '';
    el.classList.add('open'); odPaint(); setTimeout(() => { const t = $('bqOdText'); if (t) t.focus(); }, 50);
  }
  function odClose() { const el = $('bqOd'); if (el) el.classList.remove('open'); const ov = $('bqOv'); if (ov && ov.classList.contains('open')) ov.innerHTML = focusHtml(); }
  function odPaint() {
    const el = $('bqOd'); if (!el) return;
    const T = Q.odTry, F = Q.F, txt = $('bqOdText') ? $('bqOdText').value : T ? T.text : '';
    let h = `<div class="bqodbox"><h3>On Demand</h3><p class="small">Describe the positions you want, in your own words: Claude turns it into a filter.</p>`;
    h += `<textarea id="bqOdText" rows="3" placeholder="e.g. positions where I'm on the bar against a 4-point board">${esc(txt)}</textarea>`;
    if ((F.odh || []).length) h += `<div class="bqchips">${F.odh.map((r, i) => `<button onclick="BQ.odRecent(${i})">${esc(r.text.slice(0, 40))}${r.text.length > 40 ? '…' : ''}</button>`).join('')}</div>`;
    if (Q.odBusy) h += `<p class="status run">Asking Claude…</p>`;
    if (Q.odMsg) h += `<p class="small ${Q.odBad ? 'bad' : 'muted'}">${esc(Q.odMsg)}</p>`;
    if (T && T.expr) {
      const set = odCompute(T), withF = pool({ ...F, od: true, odq: T }).length;
      const ex = questions().filter((q) => set.has(q.id)).slice(0, 3).map((q) => `${q.k === 'M' ? `${setup(q).dice.join('-')}: ${q.p}` : q.p} (${typeName(q.pt)})`);
      h += `<div class="card"><div><b>Claude's reading:</b> ${esc(T.sum || '')}</div>${T.cav ? `<div class="small muted">${esc(T.cav)}</div>` : ''}<div class="small">${plural(set.size, 'position')} match; ${withF} with the rest of your focus.</div>${ex.length ? `<div class="small muted">For example: ${esc(ex.join('; '))}</div>` : ''}<details><summary class="small">The filter</summary><code class="small">${esc(JSON.stringify(T.expr))}</code></details></div>`;
    }
    h += `<div class="row">${btn('Find positions', 'BQ.odFind()', 'primary', Q.odBusy)}${btn('Use this filter', 'BQ.odUse()', '', !(T && T.expr))}${F.od ? btn('Turn off', 'BQ.odOff()') : ''}${btn('Cancel', 'BQ.odClose()')}</div></div>`;
    el.innerHTML = h;
    const t = $('bqOdText'); if (t) t.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); odFind(); } else if (ev.key === 'Escape') odClose(); ev.stopPropagation(); };
  }
  async function odFind() {
    const text = ($('bqOdText') ? $('bqOdText').value : '').trim();
    if (!text) { Q.odMsg = 'Write what you want first.'; Q.odBad = true; return odPaint(); }
    let sample = null; try { sample = window.claude && (await window.claude.use('sample')); } catch (e) { sample = null; }
    if (!sample) { Q.odMsg = 'Claude can\'t be reached from here.'; Q.odBad = true; return odPaint(); }
    Q.odBusy = true; Q.odMsg = ''; Q.odBad = false; Q.odTry = { text }; odPaint();
    const ask = (extra) => `You turn a backgammon player's description of quiz positions into a filter.\n\n${OD_LANG}\n\n${OD_EX}\n\nThe player's description: ${JSON.stringify(text)}\n${extra || ''}\nAnswer with JSON only: {"filter": <the filter>, "summary": "<one sentence: what the filter selects, in plain words>", "caveat": "<anything you couldn't express or had to interpret; empty if none>"}`;
    try {
      let out = await sample.json(ask(), { modelTier: 'default' }), why = '';
      try { odCheck(out && out.filter); } catch (e) { why = e.message; }
      if (why) { out = await sample.json(ask(`Your last filter was ${JSON.stringify(out && out.filter)}, which is wrong: ${why}. Correct it.`), { modelTier: 'default' }); odCheck(out && out.filter); }
      const T = { text, expr: out.filter, sum: String(out.summary || ''), cav: String(out.caveat || ''), key: JSON.stringify(out.filter) };
      Q.odTry = T; Q.odMsg = '';
    } catch (e) {
      Q.odMsg = e && e.code === 'not_granted' ? 'Claude isn\'t allowed here.' : `Claude's filter didn't work: ${(e && e.message) || e}`; Q.odBad = true;
    } finally { Q.odBusy = false; odPaint(); }
  }
  function odUse() {
    const T = Q.odTry; if (!T || !T.expr) return;
    Q.F.od = true; Q.F.odq = T; Q.F.odh = [T, ...(Q.F.odh || []).filter((r) => r.text !== T.text)].slice(0, 6); saveF();
    odClose(); if (Q.open && !$('bqOv')?.classList.contains('open')) next(true);
  }
  function odOff() { Q.F.od = false; saveF(); Q.odTry = null; Q.odMsg = ''; odClose(); if (Q.open && !$('bqOv')?.classList.contains('open')) next(true); }
  function odRecent(i) { const r = (Q.F.odh || [])[i]; if (!r) return; Q.odTry = { ...r }; Q.odMsg = ''; const t = $('bqOdText'); if (t) t.value = r.text; odPaint(); }

  // ------------------------------------------------------------- Proactive Analysis (the user's request, 2026-11-30)
  // "All of them need to make it into this process. Rather than only relying on the nightly agent, make this an option I
  // can call from the Blunder Quiz module. Put it in the 'focus' section." The focus panel counts the positions without a
  // High; Proactive Analysis asks for the weekly usage gone and the share to allow, suggests a number from past runs, then
  // runs the High button's own analysis (xExec) for one position after another, here in the tile (measured by the user
  // the same day: 10 Highs in the tile moved the weekly bar less than 1 point; a cloud agent cost 3.3 times as much). At
  // the end it asks for the weekly reading again: "I'll only enter something here if I can do it with no other usage
  // occurring except the proactive analysis." The state is qexp/_proactive (the collection is owner-only already), with a
  // copy in this browser for when the database can't be reached.
  const KP = 'bq-pa', PA_SEED = { n: 10, d: 0 }, PA_FIVE = 0.5, PA_SECS = 60, PA_MAX = 40, PA_TIMEOUT = 15 * 60000;
  const PA = { st: null, checked: false, run: null, end: null, chain: Promise.resolve(), inflight: 0, wl: null, req: null, rq: null, seen: new Map(), px: undefined, hi: undefined, no: null };
  const canon = (x) => (Array.isArray(x) ? `[${x.map(canon).join(',')}]` : x && typeof x === 'object' ? `{${Object.keys(x).sort().map((k) => JSON.stringify(k) + ':' + canon(x[k])).join(',')}}` : JSON.stringify(x === undefined ? null : x));
  const xHigh = (q) => { const X = xOf(q); return X.kind === 'review' || (X.kind === 'deeper' && (XRANK[X.level] || 2) >= 2); };
  // the count and the button: the tile only, with the database and Claude, once every qexp document has been read
  // (Claude is asked for when the dialog opens, as On Demand does: review 2026-11-30, no call to sample at start-up)
  const paCan = () => TARGET === 'tile' && !!Q.db && !Q.xErr;
  const paLoaded = () => Q.xAll && XR.done;
  const paFresh = () => ({ v: 1, kind: 'proactive-state', cur: '', runs: [] });
  const paSt = () => PA.st || (PA.st = (jget(KP, {}).s) || paFresh());
  // (2026-12-02: two pages of the tile on the user's PC both took a handed-off run) of the pages that share this browser's
  // storage only the working copy (progress.js, its Web Lock) runs, takes, publishes and writes the state; a second window
  // shows it, and a run of this device's going on in the other window is shown as another's
  const paSecond = () => !!(window.PG && PG.second && PG.second()), paSole = () => !window.PG || !PG.sole || PG.sole();
  const PA_OTHERWIN = 'this device\'s other window';
  function paSave() {
    const st = paSt(); st.runs = st.runs.slice(-PA_MAX);
    if (PA.run) PA.run.rec.upd = new Date().toISOString();       // a run's last sign of life, for another device (paOther)
    const copy = JSON.parse(JSON.stringify(st)); jset(KP, { s: copy, unsaved: true });
    // one write after another, so an earlier state never lands after a later one
    if (!Q.db) return;
    PA.inflight++;
    PA.chain = PA.chain.then(() => Q.db.doc('qexp/_proactive').set(copy)).then(() => { const l = jget(KP, {}); if (l.s && canon(l.s) === canon(copy)) jset(KP, { s: copy, unsaved: false }); })
      .catch((e) => { Q.err = 'Saving the Proactive Analysis: ' + (e.code || e.message || e); }).then(() => { PA.inflight--; });
  }
  // qexp/_proactive as the database has it; a copy this browser could not write yet goes in now (the runs by id, this
  // browser's own version first)
  function paFromDb(d) {
    if (PA.run) return;           // this page's own run is the newest state
    const db = d && d.kind === 'proactive-state' && Array.isArray(d.runs) ? d : null, loc = jget(KP, {});
    // a second window: the database's word as it is (no merge, no save, no check: the working copy's to do)
    if (!paSole()) { PA.st = db ? JSON.parse(JSON.stringify(db)) : loc.s || paFresh(); return; }
    if (loc.s && loc.unsaved) {
      const m = new Map(); for (const r of (db ? db.runs : []).concat(loc.s.runs || [])) if (r && r.id) m.set(r.id, r);
      PA.st = { ...paFresh(), cur: loc.s.cur || '', runs: [...m.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-PA_MAX) };
      if (db && canon({ cur: db.cur, runs: db.runs }) === canon({ cur: PA.st.cur, runs: PA.st.runs })) jset(KP, { s: PA.st, unsaved: false });
      else if (!PA.inflight) paSave();          // (writes on their way carry it already)
    } else PA.st = db ? JSON.parse(JSON.stringify(db)) : loc.s || paFresh();
    paCheck1();
  }
  // once a visit (in the working copy: at its first state, or when it becomes the working copy): a run still marked in
  // progress was cut short by closing the tile
  function paCheck1() {
    if (PA.checked || PA.run || !paSole()) return;
    PA.checked = true;
    const st = paSt(), r = st.cur && st.runs.find((x) => x.id === st.cur), me = paDev(); let ch = false;
    // (SPEC C2) taken from the other window by the user: that page is alive and finishes its run (one that said something
    // in the last 3 minutes is left alone); after a quiet taking, or the lock passed on a close, it is not running
    const user = !!(window.PG && PG.soleWhy && PG.soleWhy() === 'user'), live = (x) => user && Date.now() - (Date.parse(x.upd || x.at) || 0) < 180000;
    // only this device's own run, or one that has said nothing for 20 minutes: another device's may be going on
    if (st.cur && !r) { st.cur = ''; ch = true; } else if (r && !r.stopped && ((r.dev === me && !live(r)) || paStale(r))) { r.stopped = 'closed'; ch = true; }
    // (2026-12-02) and every other run of this device's left open (a second page's, from before only one could run)
    for (const x of st.runs) if (x && x.dev === me && !x.end && !x.stopped && !live(x)) { x.stopped = 'closed'; ch = true; }
    if (ch) paSave();
  }
  // weekly points per position: the measured runs (a reading at the end, at least one position written) and the user's own
  // test as a seed (10 positions, 67% to 67%); one point more than shown, as the bars show whole points
  function paCal() {
    const m = paSt().runs.filter((r) => typeof r.w1 === 'number' && typeof r.w0 === 'number' && r.done >= 1);
    const D = PA_SEED.d + m.reduce((a, r) => a + (r.w1 - r.w0), 0), P = PA_SEED.n + m.reduce((a, r) => a + r.done, 0);
    return { D, P, R: 1 + m.length, per: (D + 1) / P };
  }
  // the positions of the focus without a High: largest cost first (blunders before errors), newest first among equals
  const paTodo = () => pool().filter((q) => !xHigh(q)).sort((a, b) => r3(b.c) - r3(a.c) || (a.at < b.at ? 1 : a.at > b.at ? -1 : b.t - a.t));
  const PA_STALE = 20 * 60000, paStale = (r) => !(Date.now() - Date.parse(r.upd || r.at || 0) <= PA_STALE);
  // a run going on on another device (review 2026-11-30): its notice instead of the button, and no run started here
  const paOther = () => { const st = paSt(), r = st.cur && st.runs.find((x) => x.id === st.cur); return r && !r.stopped && !PA.run && (r.dev !== paDev() || paSecond()) && !paStale(r) ? r : null; };
  const paClosed = () => { const st = paSt(), r = st.cur && st.runs.find((x) => x.id === st.cur); return r && r.stopped === 'closed' && !PA.run ? r : null; };
  // the focus panel's first line, and the notice of a run cut short
  function paHead(all) {
    if (!paCan()) return { line: '', btn: '', note: '' };
    if (!paLoaded()) return { line: `, counting those without 'high' explanation…`, btn: '', note: '' };
    const m = all.filter((q) => !xHigh(q)).length, c = paClosed(), o = paOther(), s = paRqState(), L = paLate();
    // (2026-12-01, evening) a run asked for from here: where it stands, with Show (its overlay); another's run: its device's name
    const show = ' ' + btn('Show', 'BQ.paRqShow()', 'small').replace('<button', '<button id="bqPaShow"');
    if (s && s.ph !== 'ended') {
      const nm = esc(s.rq.toName || 'the other device'), r = s.run;
      return { line: `, ${m} without 'high' explanation`, btn: ` <span class="muted" id="bqPaOther">${r ? `Proactive Analysis is running on ${nm}: ${(r.done || 0) + (r.failed || 0) + (r.skip || 0)} of ${r.asked} done.` : `Proactive Analysis sent to ${nm}: not started yet.`}</span>${show}`, note: '' };
    }
    if (o) return { line: `, ${m} without 'high' explanation`, btn: ` <span class="muted" id="bqPaOther">Proactive Analysis is running on ${o.dev === paDev() && paSecond() ? esc(PA_OTHERWIN) : o.devName ? esc(o.devName) : 'another device'}: ${o.done + o.failed + (o.skip || 0)} of ${o.asked} done.</span>`, note: '' };
    const sec = paSecond() ? ' <span class="muted" id="bqPaSecond">Proactive Analysis runs in the other BG Play window open on this device.</span> ' + btn('Use this window', "PG.soleTake('user')", 'small').replace('<button', '<button id="bqPaUse"') : '';     // (2026-12-02: no Proactive Analysis button; SPEC C2: Use this window)
    return { line: `, ${m} without 'high' explanation`, btn: m && !PA.run ? sec || ' ' + btn('Proactive Analysis', 'BQ.paOpen()', 'small').replace('<button', '<button id="bqPaBtn"') : '',
      note: c ? `<p class="small" id="bqPaClosed">The last Proactive Analysis stopped after ${c.done + c.failed} of ${c.asked} (the tile was closed). ${btn('Add the reading', 'BQ.paEndOpen()', 'small')}</p>`
        : L ? `<p class="small" id="bqPaLateNote">The last Proactive Analysis (on ${esc(L.devName || 'another device')}) finished: ${L.done} written, ${L.failed} failed. ${btn('Add the reading', 'BQ.paEndOpen()', 'small')}</p>` : '' };
  }
  const paNum = (id) => { const el = $(id), t = el ? String(el.value).trim() : ''; return t === '' ? null : Number(t); };
  const paDlg = () => { css(); let el = $('bqPa'); if (!el) { el = document.createElement('div'); el.id = 'bqPa'; el.className = 'bqod'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Proactive Analysis'); document.body.appendChild(el); } return el; };
  const paFmt = (x) => (Math.round(x * 10) / 10).toString();
  // (2026-12-01, evening: "proactive analysis in the blunder quiz could be offloaded to whatever platform is fastest") the
  // copies that publish px (paPx) and are fresh can be chosen to run it; the default is the fastest: another device when
  // both times of a High are known and its is shorter, or when a time is unknown and its speed is over 1.25 times this one's
  function paOns() {
    const me = paMe(); if (!me || !window.PG || !PG.devs) return [];
    let L = []; try { L = PG.devs().filter((d) => d.id !== me && d.fresh && d.x && d.x.px === 1); } catch (e) { L = []; }
    return L.map((d) => ({ id: d.id, name: String(d.name || 'another device'), hi: +d.x.hi > 0 ? Math.round(+d.x.hi) : 0, sc: +d.sc || 0, vis: d.vis }));
  }
  function paBest(L) {
    const mine = +xSecs().high || 0, sc = window.PG && PG.dev ? +PG.dev().sc || 0 : 0;
    const ok = L.filter((o) => (o.hi && mine ? o.hi < mine : o.sc > 1.25 * sc));
    ok.sort((a, b) => (a.hi && b.hi ? a.hi - b.hi : b.sc - a.sc));
    return ok.length ? ok[0].id : '';
  }
  function paOpen() {
    if (paRqState()) return paRqShow();          // a request of this device's is going on: its overlay
    if (!paCan() || !paLoaded() || PA.run || paOther() || paSecond()) return;
    const todo = paTodo(), M = todo.length, N = pool().length; if (!M) return;
    const c = paCal(), el = paDlg(), ons = paOns();
    const D = PA.dlg = { M, N, S: null, can: undefined, ons, on: paBest(ons) };
    const mine = +xSecs().high || 0, ago = (o) => [o.hi ? `about ${o.hi} s a position` : '', o.vis === 'off' ? 'in the background' : o.vis === 'on' ? 'on screen' : ''].filter(Boolean).join(', ');
    const radio = (v, label, note) => `<label class="bqpaon1"><input type="radio" name="bqPaOn" value="${esc(v)}"${D.on === v ? ' checked' : ''} onchange="BQ.paInput('bqPaOn')"><span><b>${esc(label)}</b>${note ? ` <span class="small muted">${esc(note)}</span>` : ''}</span></label>`;
    const choice = ons.length ? `<fieldset class="bqpaon" id="bqPaOn"><legend class="small">Run it on:</legend>${ons.map((o) => radio(o.id, o.name, ago(o))).join('')}${radio('', 'This device', `about ${mine || PA_SECS} s a position`)}</fieldset>` : '';
    Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false)
      .then((ok) => { if (PA.dlg !== D) return; D.can = ok; if ($('bqPaW0')) paInput(''); });
    el.innerHTML = `<div class="bqodbox bqpa"><h3>Proactive Analysis</h3>
      <p class="small" id="bqPaIntro">${paIntro(D)}</p>
      <label class="bqpaf"><span>Weekly usage used so far (%)</span><input id="bqPaW0" type="number" inputmode="decimal" min="0" max="100" step="1" oninput="BQ.paInput(this.id)"><span class="small muted">Claude's Settings › Usage, the weekly bar</span></label>
      <label class="bqpaf"><span>Weekly usage to allow for this run (%)</span><input id="bqPaAl" type="number" inputmode="decimal" min="0" max="100" step="1" oninput="BQ.paInput(this.id)"></label>
      ${choice}
      <div class="bqpaf" id="bqPaSug" hidden><span>Suggested: <b id="bqPaS"></b> positions</span><span class="bqpan"><input id="bqPaN" type="number" inputmode="numeric" min="1" max="${M}" step="1" oninput="BQ.paInput(this.id)" aria-label="Positions to analyse"> of ${M}</span></div>
      <p class="small muted" id="bqPaBasis">From ${c.P} positions in ${plural(c.R, 'measured run')}: about ${c.per.toFixed(2)} of a weekly point each, counted carefully while runs are few.</p>
      <p class="small" id="bqPaTime" hidden></p>
      <p class="small" id="bqPaKeep">${paKeep(D)}</p>
      <p class="small bad" id="bqPaMsg"></p>
      <div class="row">${btn('Start', 'BQ.paStart()', 'primary', true).replace('<button', '<button id="bqPaGo"')}${btn('Cancel', 'BQ.paClose()')}</div></div>`;
    el.classList.add('open'); setTimeout(() => { const t = $('bqPaW0'); if (t && !el.contains(document.activeElement)) t.focus(); }, 50);
  }
  const paOnOf = (D) => (D && D.on ? D.ons.find((o) => o.id === D.on) || null : null);
  const paIntro = (D) => { const o = paOnOf(D); return `${D.M} of the ${D.N} positions in this focus have no High explanation. Claude writes them one after another, ${o ? `on ${esc(o.name)}` : 'here in the tile'}, as the High button does, and keeps each for the quiz.`; };
  const paKeep = (D) => { const o = paOnOf(D); return o ? `${esc(o.name)} does the work: this device can be closed. ${esc(o.name)}'s tile must stay open.` : 'Keep this window open and on screen until it finishes.'; };
  // the fields as typed: the suggestion follows the two percentages; the number stays as the user changed it until they change
  function paInput(id) {
    const D = PA.dlg; if (!D) return;
    if (id === 'bqPaOn') { const r = document.querySelector('input[name="bqPaOn"]:checked'); D.on = r ? r.value : ''; $('bqPaIntro').innerHTML = paIntro(D); $('bqPaKeep').innerHTML = paKeep(D); }
    const on = paOnOf(D);
    const w0 = paNum('bqPaW0'), al = paNum('bqPaAl'), c = paCal();
    let msg = '';
    const pct = (v) => v !== null && Number.isFinite(v) && v >= 0 && v <= 100;
    if ((w0 !== null && !pct(w0)) || (al !== null && !pct(al))) msg = 'Enter percentages from 0 to 100.';
    else if (al !== null && !(al > 0)) msg = 'The usage to allow must be more than 0.';
    else if (w0 !== null && al !== null && w0 + al > 100) msg = 'That would pass 100% of the weekly limit.';
    const both = !msg && w0 !== null && al !== null;
    const sug = $('bqPaSug'), nEl = $('bqPaN');
    if (both) {
      const S = Math.max(1, Math.min(D.M, Math.floor(al / c.per + 1e-9)));
      if (S !== D.S && id !== 'bqPaN') { nEl.value = S; }
      D.S = S; $('bqPaS').textContent = S; sug.hidden = false;
    } else { sug.hidden = true; D.S = null; }
    const n = both ? paNum('bqPaN') : null, nOk = n !== null && Number.isInteger(n) && n >= 1 && n <= D.M;
    if (both && !nOk) msg = `The number of positions must be a whole number from 1 to ${D.M}.`;
    const tl = $('bqPaTime');
    if (both && nOk) {
      const per = on ? on.hi || PA_SECS : +xSecs().high || PA_SECS;
      const T = Math.max(1, Math.round((n * per) / 60));
      tl.textContent = `About ${T} minute${T === 1 ? '' : 's'} ${on ? `on ${on.name}` : 'on this device'}. About ${paFmt(PA_FIVE * n)} points of the 5-hour limit (0.5 a position, measured 2026-11-30): if that limit is reached the run stops, and what is finished is kept.`;
      tl.hidden = false;
    } else tl.hidden = true;
    if (D.can === false && !on) msg = 'Claude can\'t be reached from here.';       // (only this device's run needs Claude here)
    const go = both && nOk && (on ? true : D.can === true);
    $('bqPaMsg').textContent = msg; $('bqPaGo').disabled = !go;
    D.v = go ? { w0, al, n, per: c.per, on: on ? { id: on.id, name: on.name } : null } : null;
  }
  function paClose() { const el = $('bqPa'); if (el) el.classList.remove('open'); PA.dlg = null; PA.endFor = null; paint(); }
  // a screen wake lock for the run (released by the browser when the tile is hidden: asked again when it's back)
  async function paLock() { try { if (PA.run && navigator.wakeLock && !PA.wl) { PA.wl = await navigator.wakeLock.request('screen'); PA.wl.addEventListener('release', () => { PA.wl = null; }); } } catch (e) { PA.wl = null; } }
  const paUnlock = () => { try { if (PA.wl) PA.wl.release(); } catch (e) { /* gone */ } PA.wl = null; };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && PA.run) paLock(); });
  async function paStart() {
    const D = PA.dlg; if (!D || !D.v || PA.run || paOther() || paRqState()) return;
    const { w0, al, n, per, on } = D.v, list = paTodo().slice(0, n);
    if (on) { paClose(); return paSend(list, { w0, al, per }, on); }      // (2026-12-01, evening) another device does the work
    if (Q.cur && Q.cur.xrun) return toast('One moment: an explanation is being written');
    if ($('rvFrame')) return toast('One moment: a review is open');
    if (!ENG.weights || typeof showReview !== 'function') return toast('The engine is still loading');
    paClose();
    return paRun(list, { w0, al, per });
  }
  // One run, one position after another (the dialog's, Run it here's, or a request taken from another device: o.rq).
  // (2026-12-01, evening) a request's run reads the request and the state before each position (a hidden copy's listeners
  // are late) and the position's kept document (a High made elsewhere is skipped); it stops at the requester's Stop,
  // and stops quietly, writing nothing more, when the requester has closed it (3.5: it went silent).
  async function paRun(list, o) {
    if (!paSole()) return toast('Proactive Analysis runs in the other BG Play window open on this device.', 4000);     // (2026-12-02: defence)
    const st = paSt(), id = 'pa-' + Date.now().toString(36), rq = o.rq || null;
    const rec = { id, at: new Date().toISOString(), end: '', dev: paDev(), asked: list.length, done: 0, failed: 0, stopped: '', secs: 0, w0: o.w0, allow: o.al, w1: null, per: Math.round(o.per * 1e4) / 1e4 };
    if (rq) { const me = PG.dev(); Object.assign(rec, { req: rq.id, for: rq.from, forName: rq.fromName || '', devId: me.id, devName: me.name || '', skip: 0 }); }
    rec.upd = rec.at; st.runs.push(rec); st.cur = id; paSave();
    const R = PA.run = { rec, list, i: 0, skipped: 0, q: null, step: '', t0: Date.now(), job: null, stop: false, rq, chkAt: Date.now() };
    if (rq) { PG.setBusy(true); paX(R); }
    paPub(); paLock(); paOv(); R.tick = setInterval(paOvPaint, 1000);
    let fails = 0;
    try {
      if (rq && await paCheck(R)) list = [];
      for (const q of list) {
        if (R.stop || R.quiet) break;
        R.q = q; R.step = 'Starting…'; R.tq = Date.now(); paOvPaint();
        if (rq) await xReread(q);
        if (xHigh(q)) { R.skipped++; if (rq) rec.skip = R.skipped; R.i++; paSave(); paX(R); continue; }       // a High made meanwhile (by hand, or another device)
        const job = R.job = xExec(q, 'deeper', 'high', { stay: true, timeout: PA_TIMEOUT, step: (m) => { R.step = m; paOvPaint(); } });
        const v = await job.p; R.job = null;
        if (!v.stopped && !R.stop && rq) await paCheck(R);             // the requester's word before anything is kept
        if (v.stopped || R.stop || R.quiet) break;                       // Stop: nothing kept for the position in hand
        const r = v.r || {}, ck = r.check;
        if (v.ok && r.md && !(ck && (ck.failed || ck.factsFailed))) {
          // no copy text (review 2026-11-30: ~20 KB each would make the collection read on every visit ~7 MB); Copy data
          // for Max effort makes it on demand for such a position (xCopy -> xRun('copy'))
          xKeepDeeper(q, r, 'high', Math.round((Date.now() - R.tq) / 1000), { batch: id, copy: '' });
          rec.done++; fails = 0;
        } else {                                               // no answer, no check, a timeout: counted, and the run goes on
          rec.failed++; fails++; R.lastErr = v.ok ? (r.md ? 'the check did not return' : 'no text') : v.msg;
          if (fails >= 2) { rec.stopped = 'failures'; break; }
        }
        R.i++; rec.secs = Math.round((Date.now() - R.t0) / 1000); paSave(); paX(R); paint();
      }
    } catch (e) { rec.stopped = rec.stopped || 'failures'; R.lastErr = String((e && e.message) || e); }
    finally {
      clearInterval(R.tick); paUnlock();
      if (R.quiet) {           // closed by the requester (it went silent): its record as the database has it, nothing written
        if (R.dbSt) { PA.st = JSON.parse(JSON.stringify(R.dbSt)); jset(KP, { s: PA.st, unsaved: false }); }
      } else {
        if (R.stop && !rec.stopped) rec.stopped = 'user';
        rec.secs = Math.round((Date.now() - R.t0) / 1000); rec.end = new Date().toISOString(); st.cur = ''; paSave();
      }
      PA.run = null; PA.end = rq ? null : { rec };        // a request's run: no end question here (nobody may be there)
      if (rq) { PG.setBusy(false); PG.setX('pa', null); const el = $('bqPaRun'); if (el) el.classList.remove('open'); }
      if ($('rvFrame') && window.BGP_RV && BGP_RV.qx) closeReview(true);
      restartPool();                                           // BG Play's engine, stopped since the first position
      paOvPaint(); paint(); paPub();
    }
  }
  function paStop() { const R = PA.run; if (!R || R.stop) return; R.stop = true; R.step = 'Stopping…'; if (R.rq) R.rec.stopBy = PG.dev().name || ''; if (R.job) R.job.cancel(); paOvPaint(); }
  function paDev() { let d = ''; try { d = localStorage.getItem('bq-dev') || ''; if (!d) { d = Math.random().toString(36).slice(2, 10); localStorage.setItem('bq-dev', d); } } catch (e) { d = 'unknown'; } return d; }
  // the overlay while it runs, then the end question
  function paOv() { css(); let el = $('bqPaRun'); if (!el) { el = document.createElement('div'); el.id = 'bqPaRun'; el.className = 'bqod bqparun'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Proactive Analysis running'); document.body.appendChild(el); } el.classList.add('open'); return el; }
  const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  function paOvPaint() {
    const el = $('bqPaRun'); if (!el || !el.classList.contains('open')) return;
    const R = PA.run;
    if (R) {
      const rec = R.rec, k = R.i, q = R.q, secs = Math.round((Date.now() - R.t0) / 1000);
      let pos = '';
      if (q) { const P = setup(q); pos = `${P.rules.type === 'match' ? `${P.rules.length}-point match` : 'Cash game'} vs ${esc(xOpp(q))} · turn ${q.t} · played ${esc(q.p)} (${costTxt(q.c)})`; }
      el.innerHTML = `<div class="bqodbox bqpa"><h3>Proactive Analysis: ${k} of ${rec.asked} done</h3>
        <div class="small muted">${rec.done} written${rec.failed ? `, ${rec.failed} failed` : ''}${R.skipped ? `, ${R.skipped} had a High already` : ''}</div>
        ${q ? `<p class="small"><b>Now:</b> ${pos}</p>` : ''}<div class="status run" id="bqPaStep">${esc(R.step || '')}</div>
        ${R.rq ? `<p class="small" id="bqPaFor">Asked for from ${esc(R.rq.fromName || 'another device')}.</p>` : ''}<p class="small muted">${mmss(secs)} so far. Keep this window open and on screen until it finishes.</p>
        <div class="row">${btn(R.stop ? 'Stopping…' : 'Stop', 'BQ.paStop()', '', R.stop)}</div></div>`;
      return;
    }
    if (PA.end) el.innerHTML = paEndHtml(PA.end.rec, PA.end);
    else if (PA.rq && PA.rq.show) { const s = paRqState(); if (s && s.ph !== 'ended') el.innerHTML = paRqHtml(s); else paRqHide(); }
  }
  function paEndHtml(rec, E) {
    const why = rec.stopped === 'failures' ? '<p class="small bad">Stopped: Claude didn\'t answer twice in a row (a usage limit, or the connection).</p>'
      : rec.stopped === 'user' ? `<p class="small">Stopped by you${rec.stopBy ? ` (on ${esc(rec.stopBy)})` : ''}.</p>` : rec.stopped === 'closed' ? '<p class="small">It stopped when the tile was closed.</p>'
      : rec.stopped === 'lost' ? `<p class="small bad">Stopped from here: ${esc(rec.devName || 'the other device')} had stopped reporting.</p>` : '';
    let h = `<div class="bqodbox bqpa"><h3>Proactive Analysis${rec.devName && rec.dev !== paDev() ? ` on ${esc(rec.devName)}` : ''}${rec.stopped === 'closed' ? ': the last run' : ': finished'}</h3>
      <p><b>${rec.done} written, ${rec.failed} failed, ${Math.round(rec.secs / 60)} min</b></p>${why}`;
    if (E.saved) {
      const c = paCal();
      h += `<p class="small good" id="bqPaCal">Calibration: about ${c.per.toFixed(2)} of a weekly point a position, from ${c.P} positions in ${plural(c.R, 'measured run')}.</p><div class="row">${btn('Close', 'BQ.paEndClose()', 'primary')}</div></div>`;
      return h;
    }
    h += `<label class="bqpaf"><span>Weekly usage now (%)</span><input id="bqPaW1" type="number" inputmode="decimal" min="0" max="100" step="1" value="${esc(E.typed || '')}" oninput="BQ._paTyped(this.value)"></label>
      <p class="small muted">Enter it only if nothing else used Claude since the run started. Otherwise leave it empty.</p>
      <p class="small muted">At the start: ${rec.w0}%.</p><p class="small bad" id="bqPaEndMsg">${esc(E.msg || '')}</p>
      <div class="row">${btn('Save reading', 'BQ.paEndSave()', 'primary')}${btn('Skip', 'BQ.paEndSkip()')}</div></div>`;
    return h;
  }
  // the end question for a run cut short by closing the tile, from the focus panel
  function paEndOpen() { const r = paLate() || paClosed(); if (!r) return; paRqHide(); PA.end = { rec: r }; const el = paOv(); el.innerHTML = paEndHtml(r, PA.end); }
  function paEndSave() {
    const E = PA.end; if (!E) return;
    const v = paNum('bqPaW1'), rec = E.rec;
    E.typed = $('bqPaW1') ? $('bqPaW1').value : '';
    if (v === null) E.msg = 'Enter the reading, or Skip.';
    else if (!Number.isFinite(v) || v < 0 || v > 100) E.msg = 'Enter a percentage from 0 to 100.';
    else if (v < rec.w0) E.msg = 'Lower than at the start: the weekly limit must have reset. Not used.';
    else {
      const st = paSt(), r = st.runs.find((x) => x.id === rec.id) || rec;
      r.w1 = v; if (st.cur === r.id) st.cur = ''; paSave(); E.saved = true; E.msg = ''; E.rec = r;
    }
    const el = $('bqPaRun'); if (el) el.innerHTML = paEndHtml(E.rec, E);
  }
  function paEndSkip() {
    const E = PA.end;
    if (E) { const st = paSt(), r = st.runs.find((x) => x.id === E.rec.id); let ch = false; if (st.cur === E.rec.id) { st.cur = ''; ch = true; } if (r && r.for && !r.ack) { r.ack = 1; ch = true; } if (ch) paSave(); }   // a requested run's: not offered again
    paEndClose();
  }
  function paEndClose() { PA.end = null; const el = $('bqPaRun'); if (el) el.classList.remove('open'); paint(); }

  // ------------------------------------------------------------- the hand-off (2026-12-01, evening)
  // The user: "Note that proactive analysis in the blunder quiz could be offloaded to whatever platform is fastest." A High
  // takes about 63 s on the PC against 116 to 131 s on the phone, and a run on the phone needs it on screen throughout. So
  // a run started on one device can be done by another copy (the PC's, often minimized: its room paused, its listeners
  // late, its page timers slowed; its explicit reads and writes and its clock worker work). The asking device writes the
  // request qexp/_pa-req and says so in its status record (x.pa); the other copy finds it (its qexp listener, its poll's
  // BQ.devs hook, or its clock's BQ.tick), reads both documents fresh and takes it, or says why not (x.pa.no). The run is
  // the same loop (paRun), its record in qexp/_proactive carries req/for/devId; the asking device follows it from the two
  // documents and its status records, can stop it, cancel it, run it itself, close it when it goes silent (PA_QUIET), and
  // asks the weekly reading at the end. Nothing that decides waits on a page timer: the clock (BQ.tick), the poll
  // (BQ.devs) and the listener drive it; the overlays' 1 s clocks only paint.
  const PA_ACCEPT = +window.BGP_PA_ACCEPT || 180000, PA_QUIET = +window.BGP_PA_QUIET || 300000, PA_CHECK = +window.BGP_PA_CHECK || 60000, PA_REQ_AGE = +window.BGP_PA_REQ_AGE || 10 * 60000, PA_NO = 5 * 60000;
  // (review, 2026-12-01 evening) a slow position is not a silent run: the runner's status record, written every 45 s while it
  // runs (PG.setBusy), says it is alive when it is under PA_ALIVE old and names this request; the running panel says how long
  // it has been on a position from PA_SLOW on
  const PA_ALIVE = +window.BGP_PA_ALIVE || 180000, PA_SLOW = +window.BGP_PA_SLOW || 120000;
  const PA_WHY = { busy: 'a game or another analysis is in progress there', claude: 'Claude can\'t be reached from there', data: 'its quiz data hasn\'t loaded' };
  const paMe = () => { try { return window.PG && PG.dev ? String(PG.dev().id || '') : ''; } catch (e) { return ''; } };
  const paGet = (id) => Promise.resolve().then(() => Q.db.doc('qexp/' + id).get()).then((s) => { const d = s && (typeof s.data === 'function' ? (s.exists === false ? null : s.data()) : s); return d ? JSON.parse(JSON.stringify(d)) : null; });
  // a position's kept document read again (xRefresh reads once a visit): a High made elsewhere since is skipped
  async function xReread(q) { try { const d = await paGet(q.id); if (d && d.v === 1) Q.xd.set(q.id, d); } catch (e) { /* the copy here stays */ } }
  // Why this copy wouldn't take a request now ('' when it would: px). A computer, the quiz's data loaded, a High finished
  // on this device before (Claude has been used from this tile here: no permission prompt waits on an unattended screen),
  // the engine loaded, nothing else going on.
  function paWhy() {
    if (TARGET !== 'tile' || !paCan() || !paLoaded()) return 'data';
    if (!paSole()) return 'busy';                      // (2026-12-02: not the working copy: never offered from here)
    if (PA.run || (Q.cur && Q.cur.xrun) || $('rvFrame') || (typeof gameActive === 'function' && gameActive()) || !ENG.weights) return 'busy';
    if (window.PG && PG.dev && PG.dev().mob) return 'busy';
    if (!(+xSecs().high > 0)) return 'claude';
    return '';
  }
  // the extras this copy publishes (its status record's x): px, hi; written only when they change
  function paPub() {
    if (TARGET !== 'tile' || !window.PG || !PG.setX || !paSole()) return;
    const px = paWhy() ? null : 1, hi = +xSecs().high > 0 ? Math.round(+xSecs().high) : null;
    if (px !== PA.px) { PA.px = px; PG.setX('px', px); }
    if (hi !== PA.hi) { PA.hi = hi; PG.setX('hi', hi); }
    if (PA.no && Date.now() >= PA.no.until && !PA.run) { PA.no = null; PG.setX('pa', null); }        // a refusal says so for 5 minutes
  }
  const paX = (R) => { if (R.rq) PG.setX('pa', { run: R.rq.id, i: R.i, n: R.list.length }); };
  // the request as the database has it (the listener, or a read); an older copy of this device's own never replaces a newer
  function paReqFromDb(d) {
    const r = d && d.v === 1 && d.kind === 'proactive-request' && d.id ? JSON.parse(JSON.stringify(d)) : null;
    if (r && PA.req && r.id === PA.req.id && String(r.upd || '') < String(PA.req.upd || '')) return;
    PA.req = r;
  }
  function paReqPut(rq) {
    rq.upd = new Date().toISOString(); PA.req = rq;
    const copy = JSON.parse(JSON.stringify(rq));
    PA.rqChain = (PA.rqChain || Promise.resolve()).then(() => Q.db.doc('qexp/_pa-req').set(copy)).catch((e) => { Q.err = 'Saving the request: ' + (e.code || e.message || e); });
    return PA.rqChain;
  }
  // ---- the copy that takes it
  // A request for this device that it hasn't handled: from the listener, the BQ.devs hook (x.pa.to) or the clock.
  const paSeen = (id) => (PA.seen.get(id) || 0) > Date.now();
  function paTake() {
    if (PA.taking || PA.run || !Q.db || TARGET !== 'tile' || !paSole()) return PA.taking;     // (2026-12-02: the working copy's alone)
    return (PA.taking = (async () => {
      try {
        const me = paMe(); if (!me) return;
        const [rq, pd] = await Promise.all([paGet('_pa-req'), paGet('_proactive')]);
        paFromDb(pd); paReqFromDb(rq);
        if (!rq || rq.kind !== 'proactive-request' || rq.to !== me || PA.run) return;
        const id = rq.id; if (paSeen(id)) return;
        const fin = () => { PA.seen.set(id, Infinity); };
        if (rq.state !== 'open' || !(Date.now() - (Date.parse(rq.at) || 0) < PA_REQ_AGE)) return fin();
        if (pd && Array.isArray(pd.runs) && pd.runs.some((r) => r && r.req === id)) return fin();       // taken already
        let why = paWhy();
        if (!why) { const ok = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false); if (!ok) why = 'claude'; }
        if (!why) why = paWhy();                                         // (anything started meanwhile)
        if (why) { PA.no = { id, why, until: Date.now() + PA_NO }; PA.seen.set(id, PA.no.until); PG.setX('pa', { no: id, why }); return; }
        fin();
        // the positions in the request's order; a record this copy lacks is read by id once, an id still unknown is left out
        const qid = () => new Map(questions().map((q) => [q.id, q])), ids = (Array.isArray(rq.ids) ? rq.ids : []).filter((x) => typeof x === 'string');
        let m = qid(); const miss = [...new Set(ids.filter((x) => !m.has(x)).map((x) => x.replace(/^p-/, '').replace(/-\d+[MRDTPB]$/, '')))];
        if (miss.length && PG.need) { await PG.need(miss); Q.qcache = null; m = qid(); }
        if (PA.run || paWhy()) return;
        const list = ids.map((x) => m.get(x)).filter(Boolean);
        paRun(list, { w0: +rq.w0 || 0, al: +rq.allow || 0, per: +rq.per || 0, rq });
      } catch (e) { Q.err = 'Taking the Proactive Analysis: ' + ((e && (e.code || e.message)) || e); }
    })().finally(() => { PA.taking = null; }));
  }
  // The requester's word, read fresh: 'stop' (its Stop: the run stops, nothing more kept), 'quiet' (it closed the run as
  // silent: stop writing anything), else ''. One read at a time.
  function paCheck(R) {
    if (R.checking) return R.checking;
    R.chkAt = Date.now();
    return (R.checking = Promise.all([paGet('_pa-req'), paGet('_proactive')]).then(([rq, pd]) => {
      const run = pd && Array.isArray(pd.runs) ? pd.runs.find((x) => x && x.id === R.rec.id) : null;
      if (run && run.end) { R.quiet = true; R.dbSt = pd; R.step = 'Closed from ' + (R.rq.fromName || 'the other device'); return 'quiet'; }
      if (!rq || rq.id !== R.rq.id || rq.state !== 'open') { if (!R.stop) { R.stop = true; R.step = 'Stopping…'; R.rec.stopBy = R.rq.fromName || 'the other device'; } return 'stop'; }
      return '';
    }, () => '').then((c) => { R.checking = null; return c; }));
  }
  // during a position, about once a minute (the clock and the poll, never a page timer): the job in hand cancelled on a stop
  function paRunCheck() {
    const R = PA.run; if (!R || !R.rq || R.checking || R.stop || R.quiet || Date.now() - R.chkAt < PA_CHECK) return;
    paCheck(R).then((c) => { if (c && R.job) R.job.cancel(); paOvPaint(); });
  }
  // ---- the copy that asks
  function paSend(list, o, on) {
    const me = PG.dev(), at = new Date().toISOString();
    const rq = { v: 1, kind: 'proactive-request', id: 'rq-' + Date.now().toString(36), at, upd: at, from: me.id, fromName: me.name || '', to: on.id, toName: on.name || '', ids: list.map((q) => q.id),
      w0: o.w0, allow: o.al, per: Math.round(o.per * 1e4) / 1e4, state: 'open' };
    paReqPut(rq); PG.setX('pa', { req: rq.id, to: on.id }); PA.rqX = true;
    PA.rq = { id: rq.id, show: true }; paRqShow();
  }
  // where this device's own request stands, from the two documents (a reload restores it): wait, late (not started after
  // PA_ACCEPT), no (refused), run, quiet (not updated for PA_QUIET), ended; null when there is none going on
  function paRqState() {
    const rq = PA.req, me = paMe(); if (!rq || !me || rq.from !== me) return null;
    const run = paSt().runs.filter((r) => r && r.req === rq.id).slice(-1)[0] || null;
    if (rq.state !== 'open' && rq.state !== 'stop') return null;
    if (run && (run.end || run.stopped)) return { ph: 'ended', rq, run };     // (stopped with no end: the runner's page reloaded, 'closed')
    const L = PA.rq && PA.rq.id === rq.id ? PA.rq : (PA.rq = { id: rq.id, show: false });
    let dev = null; try { dev = PG.devs().find((d) => d.id === rq.to) || null; } catch (e) { dev = null; }
    if (run) {
      const last = Date.parse(run.upd || run.at) || 0, now = Date.now(), alive = !!(dev && now - dev.at <= PA_ALIVE && dev.x && dev.x.pa && dev.x.pa.run === rq.id);
      return { ph: now - Math.max(last, L.quietFrom || 0) > PA_QUIET && !alive ? 'quiet' : 'run', rq, run, last, slow: now - last >= PA_SLOW ? Math.max(1, Math.floor((now - last) / 60000)) : 0 };
    }
    const no = dev && dev.x && dev.x.pa && dev.x.pa.no === rq.id ? String(dev.x.pa.why || 'busy') : '';
    if (no) L.no = no;
    if (L.no) return { ph: 'no', rq, why: L.no };
    if (!(Date.now() - (Date.parse(rq.at) || 0) < PA_REQ_AGE)) return { ph: 'old', rq };      // (review: it can no longer be taken)
    return { ph: Date.now() - Math.max(Date.parse(rq.at) || 0, L.waitFrom || 0) > PA_ACCEPT ? 'late' : 'wait', rq };
  }
  // what follows from it (the listener, the clock, the poll): the extra x.pa while it waits (again after a reload), cleared
  // once it's taken, cancelled or done; a run that ended: the request done, the end panel if its overlay is open
  function paRqStep() {
    if (!Q.db) return;
    const s = paRqState();
    if (!s) { if (PA.rqX && !PA.run && !PA.no) { PA.rqX = false; PG.setX('pa', null); } return; }
    if (s.run || s.rq.state !== 'open') { if (PA.rqX) { PA.rqX = false; PG.setX('pa', null); } }
    else if (!PA.rqX) { PA.rqX = true; PG.setX('pa', { req: s.rq.id, to: s.rq.to }); }
    if (s.ph === 'ended') {
      s.rq.state = 'done'; paReqPut(s.rq);
      const el = $('bqPaRun'), open = PA.rq && PA.rq.show && el && el.classList.contains('open');
      paRqHide();
      if (open && !PA.run && !PA.end) { PA.end = { rec: s.run }; const e = paOv(); e.innerHTML = paEndHtml(s.run, PA.end); }
      paint();
    } else paOvPaint();
  }
  function paRqShow() {
    const s = paRqState(); if (!s) return;
    if (s.ph === 'ended') return paRqStep();
    PA.rq.show = true; paOv(); paOvPaint();
    if (!PA.rqTick) PA.rqTick = setInterval(paOvPaint, 1000);          // (it only paints)
  }
  function paRqHide() {
    if (PA.rq) PA.rq.show = false;
    if (PA.rqTick) { clearInterval(PA.rqTick); PA.rqTick = 0; }
    const el = $('bqPaRun'); if (el && !PA.run && !PA.end) el.classList.remove('open');
  }
  const hhmm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function paRqHtml(s) {
    const rq = s.rq, nm = esc(rq.toName || 'the other device'), msg = PA.rq && PA.rq.msg ? `<p class="small bad">${esc(PA.rq.msg)}</p>` : '';
    if (s.ph === 'run' || s.ph === 'quiet') {
      const r = s.run, k = (r.done || 0) + (r.failed || 0) + (r.skip || 0), secs = Math.max(0, Math.round((Date.now() - (Date.parse(r.at) || Date.now())) / 1000)), stopping = rq.state === 'stop';
      return `<div class="bqodbox bqpa"><h3>Proactive Analysis on ${nm}: ${k} of ${r.asked} done</h3>
        <div class="small muted">${r.done || 0} written, ${r.failed || 0} failed, ${r.skip || 0} had a High already</div>
        <p class="small muted">${mmss(secs)} so far.</p><p class="small">This device can be closed: ${nm} carries on.</p>
        ${s.slow && s.ph === 'run' ? `<p class="small" id="bqPaSlow">On this position for ${s.slow} min.</p>` : ''}${s.ph === 'quiet' ? `<p class="small bad" id="bqPaQuiet">${nm} has not reported since ${hhmm(s.last)}.</p>` : ''}${msg}
        <div class="row">${s.ph === 'quiet' ? btn('Stop it', 'BQ.paRqLost()', 'primary') + btn('Keep waiting', 'BQ.paRqWait()') : btn(stopping ? 'Stopping…' : 'Stop', 'BQ.paRqStop()', '', stopping) + btn('Hide', 'BQ.paRqHide()')}</div></div>`;
    }
    const secs = Math.max(0, Math.round((Date.now() - (Date.parse(rq.at) || Date.now())) / 1000));
    const body = s.ph === 'no' ? `<p class="small bad" id="bqPaNo">${nm} didn't take it: ${esc(PA_WHY[s.why] || PA_WHY.busy)}.</p>`
      : s.ph === 'old' ? `<p class="small bad" id="bqPaOld">${nm} didn't start it in ${plural(Math.round(PA_REQ_AGE / 60000), 'minute')}: it can no longer be taken.</p>`
      : s.ph === 'late' ? `<p class="small bad" id="bqPaLate">${nm} hasn't started it.</p>` : '<p class="small">Waiting for it to start (a copy in the background checks every minute).</p>';
    const row = s.ph === 'no' || s.ph === 'old' ? btn('Run it here', 'BQ.paRqHere()', 'primary') + btn('Cancel', 'BQ.paRqCancel()')
      : s.ph === 'late' ? btn('Run it here', 'BQ.paRqHere()', 'primary') + btn('Keep waiting', 'BQ.paRqWait()') + btn('Cancel', 'BQ.paRqCancel()') : btn('Cancel', 'BQ.paRqCancel()');
    return `<div class="bqodbox bqpa"><h3>Proactive Analysis: sent to ${nm}</h3>${body}<p class="small muted">${mmss(secs)} so far.</p>${msg}<div class="row">${row}</div></div>`;
  }
  function paRqWait() { const s = paRqState(); if (!s || !PA.rq) return; if (s.ph === 'quiet') PA.rq.quietFrom = Date.now(); else PA.rq.waitFrom = Date.now(); paOvPaint(); }
  function paRqCancel() { const s = paRqState(); if (!s || s.run) return; s.rq.state = 'cancelled'; paReqPut(s.rq); paRqHide(); PA.rq = null; paRqStep(); paint(); }
  function paRqStop() { const s = paRqState(); if (!s || !s.run || s.rq.state !== 'open') return; s.rq.state = 'stop'; paReqPut(s.rq); paOvPaint(); }
  // 3.5: the run went silent (its page closed, or stuck): the request stopped, the run closed as lost; a runner that was
  // only slow finds `end` at its next position and stops without writing
  function paRqLost() {
    const s = paRqState(); if (!s || !s.run || s.ph !== 'quiet') return;
    s.rq.state = 'stop'; paReqPut(s.rq);
    const st = paSt(), r = st.runs.find((x) => x.id === s.run.id); if (!r) return;
    r.stopped = 'lost'; r.end = new Date().toISOString(); if (st.cur === r.id) st.cur = ''; paSave(); paRqStep();
  }
  // Run it here: the request cancelled, then the same list with the same percentages, on this device (it needs Claude here)
  async function paRqHere() {
    const s = paRqState(); if (!s || s.run) return;
    const rq = s.rq; rq.state = 'cancelled'; paReqPut(rq); paRqHide(); PA.rq = null; paRqStep(); paint();
    const ok = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false);
    if (!ok) return toast('Claude can\'t be reached from here: the request is cancelled', 4000);
    if (PA.run) return;
    if (Q.cur && Q.cur.xrun) return toast('One moment: an explanation is being written');
    if ($('rvFrame')) return toast('One moment: a review is open');
    if (!ENG.weights || typeof showReview !== 'function') return toast('The engine is still loading');
    const m = new Map(questions().map((q) => [q.id, q])), list = (rq.ids || []).map((x) => m.get(x)).filter(Boolean);
    return paRun(list, { w0: +rq.w0 || 0, al: +rq.allow || 0, per: +rq.per || 0 });
  }
  // a run asked for from here that ended while this tile was closed, with no reading and not dismissed (the focus panel)
  const paLate = () => { const me = paMe(); if (!me || PA.run || PA.end) return null; const r = paSt().runs.filter((x) => x && x.for === me).slice(-1)[0]; return r && r.end && r.w1 == null && !r.ack ? r : null; };     // (a run closed by its own reload: paClosed's notice)
  // the clock (every 15 s, from the clock worker: it works in a hidden window)
  function tick() {
    if (TARGET !== 'tile' || !Q.db) return;
    if (Q.xAll) paCheck1();                            // (2026-12-02: a second window that has just become the working copy)
    paPub(); paRunCheck();
    const me = paMe(), rq = PA.req;
    if (rq && me && rq.to === me && rq.state === 'open' && !paSeen(rq.id) && !PA.run) paTake();
    // a request of this device's: the two documents read again every PA_CHECK (this window's listener may be late)
    if (rq && me && rq.from === me && (rq.state === 'open' || rq.state === 'stop') && document.hidden && Date.now() - (PA.rqRead || 0) >= PA_CHECK) {     // (on screen the listener delivers them)
      PA.rqRead = Date.now();
      Promise.all([paGet('_pa-req'), paGet('_proactive')]).then(([a, b]) => { paFromDb(b); paReqFromDb(a); paRqStep(); paint(); }, () => {});
    } else paRqStep();
  }
  // the poll and the status records (progress.js, after each): a fresh device that asks this one (x.pa.to), a stop, a refusal
  function devs() {
    if (TARGET !== 'tile' || !Q.db) return;
    const me = paMe(); paRunCheck();
    if (me && !PA.run) { let L = []; try { L = PG.devs(); } catch (e) { L = []; } if (L.some((d) => d.fresh && d.x && d.x.pa && d.x.pa.to === me && d.x.pa.req && !paSeen(d.x.pa.req))) paTake(); }
    if (PA.req && PA.req.from === me) paRqStep();
  }

  // ------------------------------------------------------------- the database
  function setDb(db) {
    if (!db || Q.db) return; Q.db = db;
    for (const [id, d] of Object.entries(Q.xl)) if (d && d.unsaved) { const x = { ...d }; delete x.unsaved; xPut(id, x); }
    try {
      db.collection('quiz').onSnapshot((snap) => {
        const m = new Map(); for (const d of snap.docs) { const x = d.data(); if (x) m.set(d.id, x); }
        Q.docs = m; Q.loaded = true; Q.err = '';
        // answers given while the database was out of reach go in now
        for (const [id, st] of Object.entries(Q.stc)) {
          const d = m.get(id); if (d && d.st && (d.st.last || '') >= (st.last || '')) continue;
          if (!d && !id.startsWith('p-')) continue;
          const doc = d ? { ...d, st } : { v: V, ref: id.replace(/^p-/, '').replace(/-\d+[MRDTPB]$/, ''), st };
          Promise.resolve().then(() => db.doc('quiz/' + id).set(JSON.parse(JSON.stringify(doc)))).catch(() => {});
        }
        if (Q.open && Q.cur && Q.cur.empty) next(true); else paint();
      }, (err) => { Q.err = String((err && (err.code || err.message)) || err); paint(); });
    } catch (e) { Q.err = String(e.message || e); }
    // Every qexp document once a visit, as the quiz collection is read (Proactive Analysis, 2026-11-30: the focus panel
    // counts the positions without a High). Ids that start with "_" are not positions: _nightly (a cloud task's leftover
    // list), _proactive (the runs, above).
    try {
      db.collection('qexp').onSnapshot((snap) => {
        const seen = new Set(); let pa = null, rq = null;
        for (const d of snap.docs) {
          if (String(d.id).startsWith('_')) { if (d.id === '_proactive') pa = d.data(); else if (d.id === '_pa-req') rq = d.data(); continue; }      // (_pa-req: 2026-12-01, evening)
          const x = d.data(); seen.add(d.id); Q.xd.set(d.id, x && x.v === 1 ? x : Q.xl[d.id] || null); Q.xnodb.delete(d.id); Q.xd.delete('~' + d.id);
        }
        for (const q of questions()) if (!seen.has(q.id) && !(Q.xd.has(q.id) && Q.xd.get(q.id) === undefined)) { Q.xd.set(q.id, Q.xl[q.id] || null); Q.xnodb.delete(q.id); }
        Q.xAll = true; Q.xErr = false; paFromDb(pa); paReqFromDb(rq); xLoadFile(); paint();
        // a request: this device's own (where it stands), or one for this device (taken, or refused)
        const me = paMe(); if (PA.req && me && PA.req.from === me) paRqStep();
        if (PA.req && me && PA.req.to === me && PA.req.state === 'open' && !paSeen(PA.req.id) && !PA.run) paTake();
        paPub();
      }, () => { Q.xErr = true; paint(); });
    } catch (e) { Q.xErr = true; }
  }
  // Called by Progress when its records change, so a newly tracked game's blunders join.
  function refresh() { Q.qcache = null; if (Q.open && Q.cur && Q.cur.empty) next(true); }
  function reviewGame(id) { if (window.PG && PG.review) PG.review(id); }
  function key(ev) {
    const C = Q.cur, k = ev.key.toLowerCase();
    if ($('bqOd') && $('bqOd').classList.contains('open')) return;
    if (PA.run || ($('bqPaRun') && $('bqPaRun').classList.contains('open'))) return;
    if ($('bqPa') && $('bqPa').classList.contains('open')) { if (k === 'escape') paClose(); return; }
    if ($('bqXs') && $('bqXs').classList.contains('open')) { if (k === 'escape') xSheetClose(); return; }
    if (!C || !C.q) { if (k === 'escape') exit(); return; }
    if (k === 'escape') { ev.preventDefault(); return exit(); }
    if (C.state === 'ask') {
      if (C.q.k === 'M') {
        if (k === 'enter' || k === ' ') { ev.preventDefault(); check(); } else if (k === 'backspace' || k === 'u') userUndo(); else if (k === 's') tapDice();
      } else if (C.P.take && 'tpb'.includes(k)) cube(k.toUpperCase());
      else if (!C.P.take && (k === 'd' || k === 'r')) cube(k.toUpperCase());
    } else if (C.state === 'missed') { if (k === 'r') retry(); else if (k === 'a') reveal(); }
    else if (k === 'e') { ev.preventDefault(); explain(); }
    else if (k === 'enter' || k === ' ' || k === 'n') { ev.preventDefault(); next(); }
  }
  function check() { const t = S.game && S.game.quiz && S.game.phase === 'move' ? getTurn() : null; if (t && t.done) moveDone(t); }
  function skip() { const s = sess(), C = Q.cur; if (C && C.q && !s.shown.includes(C.q.id)) { s.shown.push(C.q.id); s.cur = null; saveSess(); } next(); }

  let cssDone = false;
  function css() {
    if (cssDone) return; cssDone = true;
    const st = document.createElement('style');
    st.textContent = `
  .bq .verdict { margin: 8px 0; padding: 8px 10px; border-radius: 8px; background: var(--bg); border: 1px solid var(--line); font-size: 14px; }
  .bq-best { color: var(--good); } .bq-close { color: var(--muted); } .bq-error { color: var(--yel); } .bq-blunder { color: var(--bad); }
  .verdict.bq-best, .verdict.bq-close, .verdict.bq-error, .verdict.bq-blunder { border-color: currentColor; }
  table.bqrank { width: 100%; margin-top: 6px; } table.bqrank tr { cursor: pointer; } table.bqrank tr.sel td { background: var(--bg); font-weight: 650; }
  table.bqrank td:nth-child(2) { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .bqov { position: fixed; inset: 0; z-index: 22; background: var(--bg); color: var(--ink); display: none; flex-direction: column; }
  .bqov.open { display: flex; }
  .bqov .bqhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px max(10px, env(safe-area-inset-right)) 8px max(10px, env(safe-area-inset-left)); border-bottom: 1px solid var(--line); background: var(--panel); }
  .bqov .bqhead .title { font-weight: 700; font-size: 16px; }
  .bqov .bqbody { flex: 1; min-height: 0; overflow-y: auto; padding: 8px max(12px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left)); max-width: 900px; width: 100%; margin: 0 auto; box-sizing: border-box; }
  .bqov h4 { margin: 14px 0 6px; font-size: 13px; color: var(--muted); font-weight: 650; }
  .bqov .seg { display: inline-flex; } .bqov .seg button { flex: 0 0 auto; padding: 0 12px; min-height: 36px; white-space: nowrap; }
  .bqchips { display: flex; flex-wrap: wrap; gap: 6px; }
  .bqchips button { min-height: 34px; padding: 0 10px; border-radius: 17px; font-size: 13.5px; }
  .bqchips button .n { color: var(--muted); font-size: 12px; margin-left: 2px; } .bqchips button.on .n { color: inherit; opacity: .8; }
  .bqod { position: fixed; inset: 0; z-index: 30; background: rgba(0,0,0,.45); display: none; align-items: flex-start; justify-content: center; padding: 6vh 10px; box-sizing: border-box; overflow-y: auto; }
  .bqod.open { display: flex; }
  .bqodbox { background: var(--panel); color: var(--ink); border-radius: 12px; padding: 14px; width: min(560px, 100%); box-shadow: 0 8px 30px rgba(0,0,0,.3); }
  .bqodbox h3 { margin: 0 0 6px; } .bqodbox textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); }
  .bqodbox .card { margin: 8px 0; } .bqodbox code { word-break: break-all; }
  .bqx { margin-top: 8px; } .bqx .bqxh { font-weight: 650; margin: 8px 0 2px; font-size: 13.5px; }
  .bqx .md { font-size: 13.5px; line-height: 1.45; } .bqx .md p { margin: 6px 0; } .bqx .md ul { margin: 4px 0 6px; padding-left: 18px; } .bqx .md li { margin: 3px 0; }
  .bqx .md h3, .bqx .md h4, .bqx .md h5, .bqx .md h6 { font-size: 13.5px; margin: 10px 0 4px; }
  .bqx .mdt { overflow-x: auto; margin: 6px 0; } .bqx .mdt table { border-collapse: collapse; font-size: 12.5px; }
  .bqx .mdt th, .bqx .mdt td { border-bottom: 1px solid var(--line); padding: 3px 6px; text-align: left; vertical-align: top; }
  .bqx .mdt th { color: var(--muted); font-weight: 600; } .bqx .mdt .num { text-align: right; font-variant-numeric: tabular-nums; } .bqx .mdt td:first-child { font-weight: 600; }
  .bqx .nw { white-space: nowrap; } .bqx details ul { margin: 4px 0; padding-left: 18px; } .bqx a { color: var(--accent); }
  .bqx .status.run { margin: 6px 0; } .bqx .row { margin-top: 8px; flex-wrap: wrap; } .bqx .row > * { flex: 1 1 auto; }
  .bqodbox textarea#bqXsText { font: 12px/1.35 ui-monospace, monospace; height: 40vh; }
  .bqpa p { margin: 6px 0; } .bqpa .bqpaf { display: flex; flex-direction: column; gap: 3px; margin: 10px 0; font-size: 14px; }
  .bqpa input { font: inherit; font-size: 16px; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); width: 7em; box-sizing: border-box; }
  .bqpa .bqpan { display: flex; align-items: center; gap: 6px; } .bqpa .row { margin-top: 10px; } .bqpa .status.run { margin: 8px 0; min-height: 1.3em; }
  .bqparun { z-index: 29; background: rgba(0,0,0,.55); }
  .bqpa fieldset.bqpaon { border: 0; padding: 0; margin: 10px 0; min-width: 0; } .bqpa fieldset.bqpaon legend { padding: 0; margin-bottom: 3px; }
  .bqpa label.bqpaon1 { display: flex; align-items: flex-start; gap: 8px; margin: 2px 0; min-height: 32px; font-size: 14px; cursor: pointer; } .bqpa label.bqpaon1 input { width: auto; margin: 3px 0 0; padding: 0; flex: 0 0 auto; }
`;
    document.head.appendChild(st);
  }

  function init() {
    loadLocal();
    if (TARGET !== 'tile') return;
    fetch('quiz-reviews.json').then((r) => (r.ok ? r.json() : null)).then((x) => { if (x && Array.isArray(x.list)) { Q.static = x.list; refresh(); } }).catch(() => {});
  }
  window.BQ = { init, setDb, refresh, restarted, open, exit, next, newRound, moveDone, check, cube, retry, reveal, skip, pick, focus, focusClose, toggle, set, side, key,
    xFlaw, xFlawCopy, _flawNote: (v) => { if (Q.cur) Q.cur.flawNote = v; },
    // (SPEC C2) the working copy changed: a page that stepped down runs its once-a-visit check again if it comes back
    sole: () => { if (window.PG && PG.second && PG.second()) PA.checked = false; paint(); }, runElsewhere: () => { const o = paSecond() ? paOther() : null; return !!(o && o.dev === paDev()); },
    paOpen, paInput, paClose, paStart, paStop, paEndOpen, paEndSave, paEndSkip, paEndClose, tick, devs, paRqShow, paRqHide, paRqWait, paRqCancel, paRqStop, paRqLost, paRqHere, _paRqState: () => paRqState(), _paWhy: () => paWhy(), _paTyped: (v) => { if (PA.end) PA.end.typed = v; }, _PA: PA, _paCal: paCal, _paTodo: paTodo, _xHigh: xHigh,
    realGame, reviewGame, odOpen, odClose, odFind, odUse, odOff, odRecent, explain, xCancel, xRetry, xLevel, xCopy, xSheetCopy, xSheetSelect, xSheetClose, keepFromReview, keptForReview,
    _stampLines: stampLines, _stampHtml: stampHtml, _stampEngine: stampEngine, _xStamp: xStamp,     // (2026-12-02) tests/regen
    get on() { return Q.open; }, _Q: Q, _show: (id) => { const q = questions().find((x) => x.id === id); if (q) show(q); }, _questions: questions, _pool: pool, _themeOf: themeOf, _payNowFits: payNowFits, _parseX: parseX, _setup: setup, _odCheck: odCheck, _odCompute: odCompute, _shots: shots, _xOf: xOf, _revOf: revOf, _xkey: xkey, _gkey: gkey, _XR: XR };
})();
