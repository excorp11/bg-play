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
  const DEF = { errors: false, kind: [], types: [], kinds: [], themes: [], wrong: false, od: false, odq: null, odh: [], mq: null };   // mq: the morning quiz's round {key, ids} (U5)
  const Q = { db: null, docs: new Map(), static: [], loaded: false, err: '', open: false, stash: null, cur: null, F: null, sess: {}, th: {}, stc: {}, qcache: null, od: null,
    xd: new Map(), xl: {}, xq: {}, xnodb: new Set(), xAll: false, xErr: false, xfresh: new Set(), can: undefined, ask: {}, fold: {} };   // explanations: qexp/<id> as read (null: none; undefined: loading; xnodb: read before the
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
    const k = [F.errors ? 1 : 0, s(F.kind), s(F.types), s(F.kinds), s(F.themes), F.wrong ? 1 : 0, F.od && F.odq ? F.odq.key : ''];
    if (F.mq && F.mq.ids) k.push('mq:' + F.mq.key);          // (U5) the morning round: its own round, the other keys as before
    return JSON.stringify(k);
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
    const mq = F.mq && Array.isArray(F.mq.ids) ? new Set(F.mq.ids) : null;
    return questions().filter((q) => {
      if (retired(q.id)) return false;
      if (mq) return mq.has(q.id);           // (U5) the morning round: its questions alone, whatever the rest of the focus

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
    mhYield();           // (U5+) the morning quiz's Highs give way to the quiz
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
    if (C.tries.length === 1 && !C.revealed) record(q, ok, a.name);
    C.state = ok ? 'right' : 'missed';
    showPlays(C.tries.length - 1);
    paint();
  }
  // The first attempt at a position each day counts toward the 3 days; the round counts each position once. (step 8,
  // flaw report 8) The counted attempt's play or action is kept as st.p (the attempt judge pushed: its name; none when
  // the answer was shown without one), to count later how often the quiz's answer is a third play.
  function record(q, ok, name) {
    const st = { days: [], n: 0, w: 0, ...(stOf(q.id) || {}) }, day = today();
    st.days = (st.days || []).slice();
    if (st.lastDay !== day) { st.lastDay = day; st.n++; if (ok) { if (!st.days.includes(day)) st.days.push(day); } else st.w++; if (name) st.p = String(name); else delete st.p; }
    st.lastOk = ok; st.last = new Date().toISOString();
    saveSt(q, st); mqAnswer(q.id);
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
  // (step 8, U1) the board back on the explanation's own diagram: the best play and the game's, as Explain set it
  function xShowPlays() { const C = Q.cur; if (!C || !C.q || C.q.k !== 'M' || !C.q.p || !C.res) return; pick(xViewOf(C).cmp || C.q.p); }     // (flaw report 8) the play of the analysis on screen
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
  // id (step 8, flaw report 8): the document, by default the position's own (q.id); a quiz play's has its own (xid)
  function xGetP(q, id = q.id) {
    if (Q.xAll && Q.xd.has(id) && Q.xd.get(id) !== undefined) xRefresh(q, id);
    if (Q.xd.has(id)) return Q.xd.get(id) === undefined ? Q.xd.get('~' + id) : Promise.resolve();
    Q.xd.set(id, undefined); if (Q.db) Q.xfresh.add(id);
    if (Q.db) Q.xnodb.delete(id); else Q.xnodb.add(id);
    const p = (Q.db ? Promise.resolve().then(() => Q.db.doc('qexp/' + id).get()) : Promise.resolve(null)).then((s) => {
      const d = s && (typeof s.data === 'function' ? (s.exists === false ? null : s.data()) : s);
      Q.xd.set(id, d && d.v === 1 ? d : Q.xl[id] || null);
    }).catch(() => { Q.xd.set(id, Q.xl[id] || null); }).then(() => { Q.xd.delete('~' + id); if (Q.cur && Q.cur.q === q) paint(); });
    Q.xd.set('~' + id, p);
    return p;
  }
  // Once the collection is read, a question shown is read again once in the background, as before (a document written
  // by another device or a cloud task since then is seen even if the collection's update is late); what's shown meanwhile
  // is the collection's.
  function xRefresh(q, id = q.id) {
    if (!Q.db || Q.xfresh.has(id)) return; Q.xfresh.add(id);
    Promise.resolve().then(() => Q.db.doc('qexp/' + id).get()).then((s) => {
      const d = s && (typeof s.data === 'function' ? (s.exists === false ? null : s.data()) : s), v = d && d.v === 1 ? d : Q.xl[id] || null, cur = Q.xd.get(id);
      if (cur === undefined || canon(v) === canon(cur)) return;
      Q.xd.set(id, v); paint();
    }).catch(() => { /* the collection's copy stays */ });
  }
  const xReady = (q, id = q.id) => XR.done && Q.xd.has(id) && Q.xd.get(id) !== undefined;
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
  const TILE_RULES = '2026-12-16.6', TILE_RULES_LABEL = 'step 7: the rules from the flaw reports (the structure table, tempo hits and blitzes, back games and a back game in prospect, too good, double now or wait, ace-point bear-offs, the gammon trade), source links, quiz Highs with no fixed question', TILE_RULES_AT = '2026-12-16T21:30:00Z';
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
  function xWas(q, X, id = q.id) {
    if (X && X.kind === 'review') return stampWas({ kind: 'review', at: (X.rev || {}).date, method: (X.rev || {}).method });
    if (X && X.kind === 'deeper') return stampWas(X);
    const d = Q.xd.get(id) || Q.xl[id] || null;
    return d && d.md ? (d.kind === 'review' ? stampWas({ kind: 'review', at: (d.rev || {}).date, method: (d.rev || {}).method }) : stampWas(d)) : null;
  }
  function xOld(q) {      // an explanation from before the current method exists for this position (it is made again)
    const d = Q.xd.get(q.id) || Q.xl[q.id] || null, r = revOf(q);
    return !!((d && d.md && !xFresh(d.kind === 'review' ? d.rev && d.rev.method : d.method)) || (r && !xFresh(r.rev && r.rev.method)));
  }
  // id (step 8, flaw report 8): a quiz play's document (xid) holds only its own Medium or High; every reader that looks
  // a position up (Proactive, the focus panel, the morning quiz, hiOne, the review page) passes no id: the game's play
  function xOf(q, id = q.id) {
    const d = Q.xd.get(id) || Q.xl[id] || null, mine = d && d.kind === 'deeper' && d.md && xFresh(d.method) ? { ...d, kind: 'deeper' } : null;
    if (id !== q.id) return mine || { kind: xReady(q, id) ? 'none' : 'loading', copy: (d && d.copy) || '' };
    // (2026-12-02: the newest wins) a Medium or High that replaced what was kept, a full review's section included, comes first
    if (mine && d.replaced) return mine;
    if (d && d.kind === 'review' && d.md && xFresh(d.rev && d.rev.method)) return { kind: 'review', h: d.h || '', md: d.md, n: d.n || 1, rev: d.rev || {}, copy: d.copy || '' };
    const r = revOf(q);
    if (r && xFresh(r.rev && r.rev.method)) return { kind: 'review', ...r, copy: (d && d.copy) || '' };
    if (mine) return mine;
    return { kind: xReady(q) ? 'none' : 'loading', copy: (d && d.copy) || '' };
  }
  function xSave(q, patch, fresh, id = q.id) {      // fresh: a new Medium or High, written whole (2026-12-02: the old text is not kept)
    const cur = fresh ? {} : Q.xd.get(id) || Q.xl[id] || {};
    const doc = JSON.parse(JSON.stringify({ ...cur, ...patch, v: 1, id, x: q.x, p: q.p })); delete doc.unsaved;
    Q.xd.set(id, doc); xKeep(id, doc, !Q.db);
    if (Q.db) xPut(id, doc);
  }
  function xKeep(id, doc, unsaved) {
    const loc = { ...doc }; delete loc.copy; if (unsaved) loc.unsaved = true;
    if (loc.kind === 'deeper' || unsaved) Q.xl[id] = loc;
    const ids = Object.keys(Q.xl).sort((a, b) => String(Q.xl[b].at || '').localeCompare(String(Q.xl[a].at || '')));
    for (const x of ids.slice(30)) if (!Q.xl[x].unsaved) delete Q.xl[x];     // (bg-anywhere, K36: one not yet in the database is never dropped)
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
    if (C.q.k === 'M' && C.q.p && C.res) { C.sel = xViewOf(C).cmp || C.q.p; showPlays(null); }     // the board: the best play and the game's (or the quiz play's)
    paint(); xScroll();
    const qp = xQp(C);
    Promise.all([xLoadFile(), xGetP(C.q), ...(qp ? [xGetP(C.q, qp.id)] : [])]).then(() => {
      if (Q.cur !== C || !C.xv) return;
      if (xOf(C.q).kind === 'none' && !Q.xq[C.q.id] && !C.xrun && !C.xerr && !C.xauto) { C.xauto = true; xRun('quick'); } else paint();
    });
  }
  const xScroll = () => setTimeout(() => { const el = $('bqX'); if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 60);
  const xOpp = (q) => (q.opp && !/^OpenSage-/.test(q.opp) ? q.opp : 'Open Sage');
  // (step 7.4c, Difference 1 (b), the user's pick of 12 December) xExec no longer sends xQuestion or xQuestionMine: a quiz
  // High is asked as the review page asks it (no fixed question; a question typed on the card still goes first; the
  // quiz-play path keeps xContext, which names both plays). Both stay here as the wording the published BG Play sends,
  // which the screen's before side copies (tests/screen: check 7 compares them word for word, mkcases.js reads them).
  const xQuestion = (q) => (q.k === 'M'
    ? `This position is from my Blunder Quiz: in the game I played ${q.p}, an error. Explain why the best play is better, and what I should look for at the table.`
    : `This position is from my Blunder Quiz: my cube action in the game (${q.p}) was an error. Explain the right action and why.`);
  const XNOTE = 'It is one of the user\'s errors in their Blunder Quiz.';
  // ---- (step 8, flaw report 8; the user, 6 December 2026: "if a different move is made in the quiz itself, there needs to
  // be a way to regenerate the explanation focusing on that new move. The original explanation can be kept as well") The
  // quiz play: the first play answered this visit, when it is neither the best play nor the game's (compared by the
  // position after it). Its Medium or High is kept beside the game's under its own document id, qexp/<q.id>~<slug(play)>,
  // with its own `id` field and qid, cmp, cmpKey (so the full-review task's query on field id never returns it, and
  // every reader that looks a position up by q.id ignores it); the game play's document keeps its key and its fields.
  const slug = (mv) => mv.replace(/\((\d)\)/g, '~$1').replace(/\//g, '-').replace(/\*/g, 'x').replace(/ /g, '_');     // the opening tiles' (quiz_src)
  const xid = (q, cmp) => (cmp ? `${q.id}~${slug(String(cmp))}` : q.id);
  // A play's name -> the board after it: the page's own notation, else the name read move by move ("13/11 24/18",
  // "8/4(2)", "bar/22*", "6/off", "24/18/13"), kept only when the result is a legal play. null when it can't be read.
  function boardOf(P, name) {
    const e = playOf(P, name); if (e) return e.board;
    if (!P.dice || !name) return null;
    const b = P.board.slice(), pt = (x) => (/^bar$/i.test(x) ? 25 : /^off$/i.test(x) ? 0 : /^\d{1,2}$/.test(x) ? +x : NaN);
    for (const tok of String(name).trim().split(/\s+/)) {
      const m = /^([^()]+?)(?:\((\d)\))?$/.exec(tok); if (!m) return null;
      const pts = m[1].replace(/\*/g, '').split('/').map(pt);
      if (pts.length < 2 || pts.some((x) => !(x >= 0 && x <= 25))) return null;
      for (let k = 0; k < (+m[2] || 1); k++) for (let i = 0; i + 1 < pts.length; i++) {
        const f = pts[i], t = pts[i + 1]; if (f < 1 || b[f] <= 0 || t >= f) return null;
        b[f]--; if (t > 0) { if (b[t] === -1) { b[t] = 0; b[0]++; } else if (b[t] < 0) return null; b[t]++; }
      }
    }
    const hit = R.legalPlays(P.board, P.dice[0], P.dice[1]).plays.get(R.key(b));
    return hit ? hit.board : null;
  }
  // The quiz play of the card, {name, key (the position after it), id (its document)}, or null: checker questions only
  function xQp(C) {
    if (!C || !C.q || C.q.k !== 'M' || !C.tries.length || !C.res) return null;
    const a = C.tries[0], best = rankRows(C)[0]; if (!a || !best) return null;
    const keyOf = (name, b) => { const x = b || boardOf(C.P, name); return x ? pkey(x) : 'name:' + name; };
    const k = keyOf(a.name, a.after);
    if (k === keyOf(best.name) || (C.q.p && k === keyOf(C.q.p))) return null;
    return { name: a.name, key: k, id: xid(C.q, a.name) };
  }
  // What the review page's rvContext says for the game's play, with the played sentence for the quiz play (review.js
  // takes qx.context in place of its whole text, the note included)
  function xContext(q, cmp) {
    const bot = xOpp(q), eng = /^open ?sage/i.test(bot) ? `${bot}, the engine the user played` : `${bot}, the user's opponent`;
    return `This position is from a game the user played against ${bot}, reviewed afterwards: Blue (on roll) is the user; White is ${eng}. Write "Blue (you)" and "White (${bot})" at the first mention of each, then the colour alone. In the game Blue played ${q.p}; in the Blunder Quiz the user chose ${cmp} instead. ${XNOTE}`;
  }
  const xQuestionMine = (q, cmp) => `This position is from my Blunder Quiz: in the game I played ${q.p}; in the quiz I chose ${cmp}. Compare my quiz play with the best play: explain the difference, and what I should look for at the table.`;
  // The question as the review page takes a position (app.js reviewItems): the side on roll, its view of the board and
  // the cube, the game from its side, and what was played.
  function xItem(q, P, cmp) {
    const take = !!P.take, who = take ? 'bot' : 'me';
    const cube = { value: P.cube.value, owner: P.cube.owner === 0 ? 0 : P.cube.owner === who ? 1 : 2 };
    const it = { id: 'quiz:' + q.id, who, board: (take ? P.doubler : P.board).slice(), dice: q.k === 'M' ? P.dice.slice() : null, cube,
      game: ctxOf({ rules: P.rules, score: { me: P.score.me, bot: P.score.bot }, crawford: P.crawford }, who),
      cost: q.c, err: true, blunder: q.c >= BLUN, base: `Turn ${q.t}`, label: `Turn ${q.t}`, costTxt: costTxt(q.c), tier: band(q.c) };
    if (q.k === 'M' && cmp) { const b = boardOf(P, cmp); it.played = { after: (b || P.board).slice(), name: cmp, by: 'me' }; }     // (flaw report 8) the quiz play
    else if (q.k === 'M') { const e = playOf(P, q.p); it.played = { after: (e ? e.board : P.board).slice(), name: q.p, by: 'me' }; }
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
  // xo (step 8): { ask: a question typed on the card, the run's only question (U2; since step 7.4c no fixed question
  // otherwise); cmp: the quiz play, explained in place of the game's (flaw report 8: the item's play and qx.context) }
  function xExec(q, mode, level, on = {}, xo = {}) {
    const ask = String((xo && xo.ask) || ''), cmp = q.k === 'M' ? String((xo && xo.cmp) || '') : '';
    const P = setup(q), X = xOf(q, xid(q, cmp)), job = { done: false, qx: null };
    // a kept analysis with no copy text (a Proactive Analysis keeps none, review 2026-11-30): Copy data for Max effort makes
    // the text now and carries the analysis, as the copy kept with a High by hand does
    const prior = X.kind === 'review' && mode === 'copy' ? `From the full game review ${revName(X.rev)} (model ${X.rev.model || 'unknown'}, effort ${X.rev.effort || 'unknown'}):\n${X.h}\n\n${X.md}`
      : X.kind === 'deeper' && mode === 'copy' ? `Deeper analysis:\n${X.md}` : '';     // (2026-12-02) a Medium or High's copy is kept with it: not the text it replaces
    // the frame goes once its call back here has returned (onDone and onError run inside its script); only this run's frame
    // (bg-anywhere, 12 December 2026) on.bg: the background page (a run of hiOne), else the user's page
    const close = () => closeReviewOf(job.qx, !!on.stay);
    job.p = new Promise((resolve) => {
      const fin = (v) => { if (job.done) return; job.done = true; unlater(job.timer); unlater(job.startT); later(() => { close(); resolve(v); }, 0); };     // the next run's page never meets this one
      job.cancel = () => {
        if (job.done) return; job.done = true; unlater(job.timer); unlater(job.startT);
        try { if (job.qx.abort) job.qx.abort(); } catch (e) { /* the page is going anyway */ }
        close(); resolve({ stopped: true });
      };
      job.qx = { mode, level, quick: cmp ? '' : (Q.xq[q.id] || {}).md || '', q: ask || '', prior, rollout: !!(q.ro && q.k !== 'M'), note: XNOTE, ...(cmp ? { context: xContext(q, cmp) } : {}),
        onStep: (m) => { const t = String(m || ''); if (typeof RV_PRE !== 'undefined' && RV_PRE.includes(t)) job.pre = t; else job.began = true; if (!job.done && on.step) on.step(t); },     // (hidden-check: began: the review page's own first step)
        onText: (t) => { if (!job.done && on.text) on.text(String(t || '')); },
        onDone: (r0) => fin({ ok: true, r: JSON.parse(JSON.stringify(r0 || {})) }),
        onError: (m, copy) => fin({ ok: false, msg: String(m || 'It stopped'), copy: String(copy || '') }) };
      if (on.timeout) job.timer = later(() => { try { if (job.qx.abort) job.qx.abort(); } catch (e) { /* gone */ } fin({ ok: false, msg: 'It took too long', copy: '' }); }, on.timeout);
      // (hidden-check, 16 December 2026) on.start: a run whose review page has not said its own first step by then is given
      // up (its files or its engine's workers did not load): it waited for PA_TIMEOUT, 15 minutes, on a tile hidden for hours
      if (on.start) job.startT = later(() => { if (job.began || job.done) return; try { if (job.qx.abort) job.qx.abort(); } catch (e) { /* gone */ } fin({ ok: false, msg: `The review page did not start in ${Math.round(on.start / 1000)} s (at: ${job.pre || 'opening'})`, copy: '' }); }, on.start);
      Promise.resolve().then(() => showReview([xItem(q, P, cmp)], 'Blunder Quiz: explanation', null, xOpp(q), job.qx, undefined, !!on.bg)).then(() => { if (job.done) close(); })   // cancelled while it loaded
        .catch((e) => fin({ ok: false, msg: 'The review page didn\'t load: ' + ((e && e.message) || e), copy: '' }));
    });
    return job;
  }
  // A Medium or High from the review page, kept: the same document whoever asked for it (the High button, or a Proactive
  // Analysis, which adds only `batch`), and the level's time on this device for the buttons' notes.
  // id (step 8, flaw report 8): a quiz play's document, with extra { qid, cmp, cmpKey }: the newest replaces only its own
  function xKeepDeeper(q, r, level, secs, extra, id = q.id) {
    const was = xWas(q, xOf(q, id), id);        // (2026-12-02) the newest wins: what it replaces, recorded without its text
    xSave(q, xDeeper(q, r, level, secs, extra, was), true, id);
    xLearn(r.level || level, secs);
  }
  const xLearn = (l, secs) => { try { const o = xSecs(); o[l] = secs; localStorage.setItem('bgp-level-secs', JSON.stringify(o)); } catch (e) { /* storage off */ } };
  // A Medium or High as kept (xKeepDeeper), and a question's answer as shown (never kept; step 8, U2)
  function xDeeper(q, r, level, secs, extra, was) {
    return { kind: 'deeper', at: new Date().toISOString(), md: String(r.md || ''), by: r.by || '', model: r.model || null, tier: r.tier || null,
      effort: r.level || level, level: r.level || level, secs, timing: Array.isArray(r.timing) ? r.timing.map((t) => ({ n: String(t[0]), s: +t[1] || 0 })) : null, toolSecs: r.toolSecs || null, method: r.method || null, check: r.check || null, tools: r.tools || 0, title: r.title || '', copy: r.copy || '', dec: xDec(q, r.dec),
      rules: r.rules || TILE_RULES, engine: r.engine || null, where: extra && extra.batch ? 'Blunder Quiz (Proactive Analysis)' : 'Blunder Quiz', ...(was ? { replaced: was } : {}), ...(extra || {}) };
  }
  // o (step 8): { ask: the question typed on the card (a Medium or High whose answer is shown for the visit, never kept;
  // U2), cmp: the quiz play (its analysis, kept under its own document; flaw report 8) }
  async function xRun(mode, level, o = {}) {
    const C = Q.cur; if (!C || !C.q || C.xrun) return;
    if (mode === 'deeper' && (h1Of(C.q) || H1go)) return;           // (step 8, H1) sent to a computer: its state is on the card
    // (bg-anywhere, 12 December 2026) on a device that never holds, a run on the background page leaves this one alone
    if (PA.run && !bgAny()) return toast('One moment: the Proactive Analysis is running');
    if (rvBlock(false)) return toast('One moment: a review is open');
    // (step 8, H1) on a phone, a pay-now position's Medium or High (not a typed question) goes to a computer that is ready;
    // o.local: its fall-back, run here
    if (mode === 'deeper' && !o.local && !o.ask) {
      const c0 = C.q.k === 'M' ? String(o.cmp || '') : '';
      if (!h1Want(C.q, c0, '') && await h1Send(C.q, XLV[level] ? level : 'high', { cmp: c0, where: 'quiz', replace: xOf(C.q, xid(C.q, c0)).kind !== 'none' })) return;
      if (Q.cur !== C || C.xrun || h1Of(C.q)) return;
    }
    if (!ENG.weights || typeof showReview !== 'function') return toast('The engine is still loading');
    const q = C.q, ask = mode === 'deeper' ? String(o.ask || '') : '', cmp = mode !== 'quick' && q.k === 'M' ? String(o.cmp || '') : '', id = xid(q, cmp);
    const run = { mode, level: mode === 'deeper' ? (XLV[level] ? level : 'high') : null, step: 'Starting the engine…', text: '', t0: Date.now(), ask, cmp, id, note: String(o.note || '') };
    C.xrun = run; if (ask) { const A = xAskOf(id); A.open = false; A.err = null; } else C.xerr = null;
    const job = run.job = xExec(q, mode, run.level, { step: (m) => { if (C.xrun === run) { run.step = m; xPaint(); } }, text: (t) => { if (C.xrun === run) { run.text = t; xPaint(); } } }, ask || cmp ? { ask, cmp } : undefined);
    run.qx = job.qx; run.tick = setInterval(xPaint, 1000);
    paint(); xScroll();
    const v = await job.p;
    if (C.xrun !== run) return;          // cancelled, or the quiz left
    clearInterval(run.tick); C.xrun = null;
    if (!v.ok) {
      if (ask) xAskOf(id).err = { q: ask, level: run.level, msg: v.msg }; else C.xerr = { mode, level: run.level, msg: v.msg, copy: v.copy, ...(cmp ? { cmp, id } : {}) };
      if (Q.cur === C) paint(); return;
    }
    const r = v.r;
    if (ask) {          // the answer: shown under the analysis for this visit; no qexp, no bq-x, Q.xd as it was
      const secs = Math.round((Date.now() - run.t0) / 1000), l = XLV[r.level] ? r.level : run.level, A = xAskOf(id);
      A.answers.push({ q: ask, level: l, doc: JSON.parse(JSON.stringify({ ...xDeeper(q, r, run.level, secs), copy: '' })) }); A.open = false; A.draft = '';
      xLearn(l, secs);          // the level's time, as xexplain.js learns it from a question's run too
      if (Q.cur === C) { paint(); xScroll(); }
      return;
    }
    if (mode === 'quick') {
      Q.xq[q.id] = { md: String(r.md || ''), by: r.by || '', at: r.at || new Date().toISOString(), secs: Math.round((Date.now() - run.t0) / 1000), method: r.method || '', rules: r.rules || TILE_RULES, where: 'Blunder Quiz' };
      if (Q.cur === C) { paint(); xScroll(); }
    } else if (mode === 'deeper') {
      const b = cmp ? boardOf(C.P, cmp) : null;
      xKeepDeeper(q, r, run.level, Math.round((Date.now() - run.t0) / 1000), cmp ? { qid: q.id, cmp, cmpKey: b ? pkey(b) : '' } : undefined, id);
      if (cmp) C.xview = 'mine';          // the quiz play's analysis on screen once it is kept
      if (Q.cur === C) { C.xv = true; paint(); xScroll(); }
    } else {
      const cur = Q.xd.get(id) || Q.xl[id] || {};
      if (r.copy) xSave(q, { copy: r.copy, cat: new Date().toISOString(), kind: cur.kind || 'copy', at: cur.at || new Date().toISOString() }, false, id);
      if (Q.cur === C) paint();
      if (r.copy) xCopyText(r.copy); else toast('The data could not be gathered');
    }
  }
  function xCancel() {
    const C = Q.cur, run = C && C.xrun; if (!run) return;
    clearInterval(run.tick); C.xrun = null; if (run.job) run.job.cancel();
    if ($('rvFrame') && window.BGP_RV && BGP_RV.qx && BGP_RV.qx === run.qx) closeReview();     // (bg-anywhere: this run's page only)
    if (run.ask) xAskOf(run.id).err = { q: run.ask, level: run.level, msg: 'Stopped.' };     // a question's run: noted with the question
    else if (run.mode !== 'copy') C.xerr = { mode: run.mode, level: run.level, msg: 'Stopped.', copy: '', ...(run.cmp ? { cmp: run.cmp, id: run.id } : {}) };
    paint();
  }
  function xRetry() { const C = Q.cur; if (!C || C.xrun) return; const e = C.xerr || {}; C.xerr = null; if (e.mode === 'deeper') xRun('deeper', e.level, e.cmp ? { cmp: e.cmp } : {}); else xRun('quick'); }
  // New Medium / New High (or Medium / High): on the analysis on screen, the game's play or the quiz play's (flaw report 8)
  function xLevel(l) { const C = Q.cur; if (!C || C.xrun) return; C.xerr = null; const V = xViewOf(C); xRun('deeper', l, V.cmp ? { cmp: V.cmp } : {}); }
  // (flaw report 8) Explain my quiz play: Medium or High on the quiz play, kept beside the game's analysis
  function xQuizPlay(l) { const C = Q.cur; if (!C || C.xrun) return; const qp = xQp(C); if (!qp) return; C.xerr = null; xRun('deeper', XLV[l] ? l : 'high', { cmp: qp.name }); }
  // (flaw report 8) the switch: the game's play or the quiz play; the board follows (the best play and the play explained)
  function xSwitch(v) {
    const C = Q.cur; if (!C || !C.q || C.xrun) return;
    C.xview = v === 'game' ? 'game' : 'mine'; C.flawOpen = false;
    const V = xViewOf(C); if (C.q.k === 'M' && C.res) { C.sel = V.cmp || C.q.p; showPlays(null); }
    paint();
  }
  // Copy data for Max effort: at once when it's kept, else the review page makes it (a few seconds), then it's kept.
  function xCopy() {
    const C = Q.cur; if (!C || !C.q) return;
    if (C.xrun) {      // Go deeper is running: what the review page has so far
      let t = ''; try { t = C.xrun.qx && C.xrun.qx.copyNow ? String(C.xrun.qx.copyNow() || '') : ''; } catch (e) { t = ''; }
      return t ? xCopyText(t) : toast('Not ready yet: the engine is still analysing the position');
    }
    const V = xViewOf(C), X = xOf(C.q, V.id), have = X.copy || (C.xerr && (C.xerr.id || C.q.id) === V.id && C.xerr.copy);
    if (have) return xCopyText(have);
    xRun('copy', null, V.cmp ? { cmp: V.cmp } : {});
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
  // (step 8, H1) run.note: why a Medium or High sent to a computer is written here after all
  const xRunInner = (run) => `<div class="status run">${esc(run.step)} · ${Math.round((Date.now() - run.t0) / 1000)} s</div>${run.note ? `<div class="small muted" id="bqXh1note">${esc(run.note)}</div>` : ''}${run.text ? `<div class="md">${md(run.text)}</div>` : ''}`;
  // The kept analysis as the card shows it: its heading names its kind ("· kept"), the text, then the stamp (2026-12-02)
  // about (step 8, flaw report 8): the play it is about, in its heading ("about your quiz play 24/18 13/11")
  function xKeptHtml(q, X, about) {
    let h = '';
    const ab = about ? `${esc(about)} · ` : '';
    if (X.kind === 'review') {
      const r = X.rev;
      h += `<div class="small"><b>Full game review</b> <span class="muted">· ${ab}kept</span></div>`;
      if (r.cm) h += `<div class="small muted">This review analysed the cash game as a match at 0-0, so its numbers come from match play.</div>`;
      if (r.note) h += `<div class="small muted">${esc(r.note)}</div>`;
      if (X.other) h += `<div class="small muted">The same position, in the same kind of game, came up in that reviewed game: this is its analysis.</div>`;
      if (X.n > 1) h += `<div class="small muted">This part of the review covers ${X.n} positions together.</div>`;
      h += `<div class="bqxh">${esc(X.h)}</div><div class="md">${md(X.md)}</div>${stampHtml(xStamp(X))}`;
      const d = Q.xd.get(q.id) || Q.xl[q.id];
      if (d && d.kind === 'deeper' && d.md) h += `<details class="small"><summary>Claude's Go deeper analysis from an earlier pass (${esc(d.by || 'model not recorded')})</summary><div class="md">${md(xShownMd(d))}</div>${stampHtml(xStamp({ ...d, kind: 'deeper' }))}</details>`;
      return h;
    }
    return `<div class="small"><b>${XLV[X.level] || 'High'}</b> <span class="muted">· ${ab}kept</span></div><div class="md">${md(xShownMd(X))}</div>${stampHtml(xStamp(X))}${timingFoot(X)}`;
  }
  const xCap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  // ---- (step 8, U2; the user, 4 December 2026: "the same button options, the same 'show or hide' bar for the buttons and
  // notes") The rules of the opening tiles' xexplain.js (askOf, folded, foldHtml, fold, ansHtml, levelHtml, ask), after the
  // analyzer page's (xFolded, xFoldHtml, xFold, deepAsk), in the quiz's own code: the bar appears once at least one Medium,
  // High or kept analysis, or a question's answer, is on the card; folded by default in portrait; a choice by hand holds
  // while that number stays the same; a tap on the bar repaints only its own block (the text keeps its scroll). What it
  // folds: the level buttons with Ask a question… and Try again, their note, the row Copy data / Report a flaw / Review
  // the game / Open the review, and the Copy-data note. Never folded: the question box and the flaw box while open, a
  // run's progress and Cancel, error lines, Show the explained plays, the text. Q.ask[id]: the question box of an
  // analysis (its draft, the answers shown for this visit, the last error); Q.fold[id]: the bar's choice by hand.
  const xAskOf = (id) => Q.ask[id] || (Q.ask[id] = { open: false, draft: '', answers: [], err: null });
  function xFolded(id, n) { const f = Q.fold[id]; return f && f.n === n ? f.fold : n > 0 && matchMedia('(orientation: portrait)').matches; }
  const xFoldLabel = (shut) => (shut ? '▲ Buttons and notes' : '▼ Hide buttons and notes');
  function xFoldHtml(id, n, inner) {
    if (!inner || !n) return inner;
    const shut = xFolded(id, n);
    return `<div class="bqfold${shut ? ' shut' : ''}" id="bqXfold" data-id="${esc(id)}" data-n="${n}"><button type="button" class="bqfoldbar" onclick="BQ.xFold()" aria-expanded="${!shut}">${xFoldLabel(shut)}</button><div class="bqfoldin">${inner}</div></div>`;
  }
  function xFold() {         // no repaint of the card: the text keeps its scroll
    const el = $('bqXfold'); if (!el) return;
    const shut = !el.classList.contains('shut');
    Q.fold[el.dataset.id] = { fold: shut, n: +el.dataset.n };
    el.classList.toggle('shut', shut);
    const b = el.querySelector('.bqfoldbar'); b.textContent = xFoldLabel(shut); b.setAttribute('aria-expanded', String(!shut));
  }
  // An answer to a question: under the analysis for this visit, headed with the question, never kept
  const xAnsHtml = (a) => `<div class="bqans"><div class="small"><b>${XLV[a.level] || 'High'}</b> <span class="muted">· your question: <i>${esc(a.q)}</i></span></div><div class="md">${md(a.doc.md)}</div>${stampHtml(xStamp(a.doc))}${timingFoot(a.doc)}` +
    '<div class="small muted">An answer to a question is shown for this visit only: it is not kept, and the analysis above stays as it is.</div></div>';
  // The analysis on screen: the game's play (q.id), or the quiz play's (flaw report 8) when one is kept for the play
  // answered this visit and the switch is on it (its default). A run shows its own analysis.
  function xViewOf(C) {
    const q = C.q, qp = xQp(C), has = !!(qp && xOf(q, qp.id).kind === 'deeper'), r = C.xrun;
    const mine = has && (r && r.mode !== 'quick' ? r.id === qp.id : C.xview !== 'game');
    return { qp, has, mine, id: mine ? qp.id : q.id, cmp: mine ? qp.name : '' };
  }
  function xAskOpen(on) { const C = Q.cur; if (!C || !C.q) return; const A = xAskOf(xViewOf(C).id); A.open = !!on; if (on) A.err = null; paint(); if (on) { const t = $('bqXq'); if (t) t.focus(); } }
  function xAskDraft(v) { const t = $('bqXq'), C = Q.cur, id = t ? t.dataset.id : C && C.q ? xViewOf(C).id : null; if (id != null) xAskOf(id).draft = String(v || ''); }
  // A question at Medium or High: an empty one keeps the box open and runs nothing; one at a time
  function xAsk(l) {
    const C = Q.cur; if (!C || !C.q) return;
    const V = xViewOf(C), A = xAskOf(V.id), q = String(A.draft || '').trim();
    if (!q) { A.open = true; A.err = null; paint(); const t = $('bqXq'); if (t) t.focus(); return; }
    if (C.xrun) return;
    xRun('deeper', XLV[l] ? l : 'high', { ask: q, cmp: V.cmp });          // on the quiz play's analysis: with the quiz play (flaw report 8)
  }
  function xHtml(C) {
    const q = C.q, V = xViewOf(C), id = V.id, X = xOf(q, id), run = C.xrun, kept = X.kind === 'review' || X.kind === 'deeper', was = kept ? xWas(q, X, id) : null;
    const A = xAskOf(id), n = (kept ? 1 : 0) + A.answers.length;
    // (flaw report 8) the play each analysis is about, named once there is a quiz play: in the heading, not the stamp
    const about = V.mine ? `about your quiz play ${V.qp.name}` : V.qp ? `about the game's play ${q.p}` : '', keptHtml = () => xKeptHtml(q, X, about);
    let h = '<div class="card bqx" id="bqX">';
    if (V.has) {            // the switch: never folded; one run at a time, so it waits while one goes
      const sw = (v, label, on) => btn(esc(label), `BQ.xSwitch('${v}')`, on ? 'on' : '', !!run).replace('<button', `<button id="bqXsw-${v}" aria-pressed="${on}"`);
      h += `<div class="row bqsw" id="bqXsw">${sw('game', `The game's play ${q.p}`, !V.mine)}${sw('mine', `Your quiz play ${V.qp.name}`, V.mine)}</div>`;
    }
    if (q.k === 'M' && q.p && C.res) h += `<div class="small"><a href="#" id="bqXplays" onclick="BQ.xShowPlays();return false">Show the explained plays</a> <span class="muted">(the best play and ${V.mine ? 'your quiz play' : 'the game\'s'})</span></div>`;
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
    const S1 = h1Of(q);
    if (S1 && !(run && run.mode !== 'copy')) {         // (step 8, H1) sent to a computer: where it stands, in the place a run's state shows, with Cancel
      h += `<div class="small"><b>${XLV[S1.level]}</b> <span class="muted">· ${S1.cmp ? `your quiz play ${esc(S1.cmp)}, ` : ''}sent to ${esc(S1.toName || 'a computer')}</span></div>`;
      h += `<div class="status run" id="bqXh1">${h1Line(S1)}</div><div class="row">${btn('Cancel', 'BQ.h1Cancel()').replace('<button', '<button id="bqXh1x"')}</div>`;
      if (kept && S1.id === id) h += `<details class="small" id="bqXkeep"><summary>${esc(xCap(stampOver(was)))} stays until the new ${XLV[S1.level]} comes back; then it replaces it (Cancel keeps it).</summary>${keptHtml()}</details>`;
      else if (kept) h += `<div class="bqqpgame">${keptHtml()}</div>`;
      else if (X.kind === 'none' && quick) h += quickHtml;
      return h + '</div>';
    }
    const runFoot = () => `<div class="row">${btn('Cancel', 'BQ.xCancel()')}${btn('Copy data for Max effort', 'BQ.xCopy()', '', false, 'What\'s done so far: the position, the engine\'s results and the explanation so far')}</div>`
      + `<div class="small muted">Copy data for Max effort copies what's done so far, for a new chat in the Backgammon Analysis project.</div>`;
    if (run && run.mode === 'deeper' && run.cmp && run.id !== id && !run.ask) {     // (flaw report 8) the quiz play's first analysis: the game's view as it is, under this line
      h += `<div class="small"><b>${XLV[run.level]}</b> <span class="muted">· your quiz play ${esc(run.cmp)}, being explained</span></div>`;
      h += `<div class="small muted">Claude (Opus 5.5, ${run.level} effort) is analysing your quiz play against the best play: the project's deep pass on this device, then the writing, a fact verifier and one revision. It uses your Claude usage, and it's kept beside the game's analysis, not in its place.</div>`;
      h += `<div id="bqXrun">${xRunInner(run)}</div>${runFoot()}`;
      if (kept) h += `<div class="bqqpgame">${keptHtml()}</div>`; else if (X.kind === 'none' && quick) h += `<div class="bqqpgame">${quickHtml}</div>`;
      return h + '</div>';
    }
    if (run && run.mode === 'deeper' && run.ask) {          // a question being answered: the analysis stays as it is, no bar
      if (kept) h += keptHtml(); else if (X.kind === 'none') h += quickHtml;
      h += A.answers.map(xAnsHtml).join('');
      h += `<div class="small"><b>${XLV[run.level]}</b> <span class="muted">· your question, being answered: <i>${esc(run.ask)}</i></span></div>`;
      h += `<div class="small muted">Claude (Opus 5.5, ${run.level} effort) is answering your question: the project's deep pass on this device, then the writing, a fact verifier and one revision. It uses your Claude usage; the answer is shown for this visit and not kept.</div>`;
      h += `<div id="bqXrun">${xRunInner(run)}</div>${runFoot()}`;
      return h + '</div>';
    }
    if (run && run.mode === 'deeper') {
      if (X.kind === 'none') h += quickHtml;
      // a New run: the kept analysis stays until the new one finishes (folded under this line)
      else h += `<details class="small" id="bqXkeep"><summary>${esc(xCap(stampOver(was)))} stays until the new ${XLV[run.level]} finishes; then the new one replaces it (Cancel keeps it).</summary>${keptHtml()}</details>`;
      h += `<div class="small muted">${XLV[run.level]}: Claude (Opus 5.5, ${run.level} effort) is analysing this position: the project's deep pass on this device, then the writing, a fact verifier and one revision. It uses your Claude usage, and it's kept for later passes.</div>`;
      h += `<div id="bqXrun">${xRunInner(run)}</div>${runFoot()}`;
      return h + '</div>';
    }
    const err = C.xerr && C.xerr.mode !== 'copy' && (C.xerr.id || q.id) === id ? C.xerr : null, shown = kept || (!V.mine && !!quick);
    if (kept) h += keptHtml();
    else if (X.kind === 'none' && (quick || err)) h += quickHtml;
    else h += `<div class="small muted">Looking for this position's explanation…</div>`;
    h += A.answers.map(xAnsHtml).join('');
    if (err && (kept || X.kind === 'none')) h += `<div class="small bad">${err.mode === 'deeper' ? `${XLV[err.level] || 'The analysis'}: ` : 'Quick explanation: '}${esc(err.msg)}</div>`;
    if (A.err) h += `<div class="small bad" id="bqXaskErr">${esc(XLV[A.err.level] || 'The answer')} · your question “${esc(A.err.q)}”: ${esc(A.err.msg)}</div>`;
    const busy = run && run.mode === 'copy';
    let foot = `<div class="row">${btn(busy ? 'Preparing…' : 'Copy data for Max effort', 'BQ.xCopy()', '', busy, 'The position, the engine\'s results and the explanation, for a new chat in the project at Max effort').replace('<button', '<button id="bqXcopy"')}`;
    if (shown) foot += btn('Report a flaw…', 'BQ.xFlaw()', '', busy, 'Type what was wrong; the copy goes into a chat in the project').replace('<button', '<button id="bqXflaw"');
    if (q.rec && window.PG && PG.review) foot += btn('Review the game', `BQ.reviewGame(${esc(JSON.stringify(q.rec))})`);
    if (X.kind !== 'review' && q.rev && /^https:\/\//.test(q.rev)) foot += `<a class="btnlink" href="${esc(q.rev)}" target="_blank" rel="noopener">Open the review</a>`;
    foot += `</div><div class="small muted" id="bqXcopyNote">Copy data for Max effort: the position, the engine's results${shown ? ' and this explanation' : ''}, to paste into a new chat in the Backgammon Analysis project.</div>`;
    const levels = kept || (X.kind === 'none' && (quick || err));
    if (levels && A.open && !busy) {            // the question box: never folded, and no bar while it is open
      const a = (l) => btn(`Ask at ${XLV[l]}`, `BQ.xAsk('${l}')`, '', false, `Your question, answered by the standard analysis at ${l} effort; the answer is not kept`).replace('<button', `<button id="bqXask-${l}"`);
      h += `<div class="bqask"><textarea id="bqXq" rows="2" placeholder="What did the explanation miss? Ask a question" oninput="BQ._askDraft(this.value)" data-id="${esc(id)}">${esc(A.draft)}</textarea>` +
        `<div class="row">${a('medium')}${a('high')}${btn('Cancel', 'BQ.xAskOpen(false)')}</div>` +
        `<div class="small muted">The question goes to the standard analysis at that level (Medium: ${xTime('medium')}; High: ${xTime('high')}). The answer is shown here for this visit; it is not kept, and the analysis above stays as it is. One question at a time: a later question does not see the earlier answers.</div></div>`;
      h += foot;
    } else if (levels) {
      const ask = btn('Ask a question…', 'BQ.xAskOpen(true)', '', false, 'Ask what the explanation missed; the answer is shown here and not kept').replace('<button', '<button id="bqXask"');
      h += xFoldHtml(id, n, `<div class="row">${err && err.mode === 'quick' ? btn('Try again', 'BQ.xRetry()') : ''}${lvBtns()}${ask}</div>${lvNote}${foot}`);
    } else h += foot;
    if (V.qp && !V.has) {            // (flaw report 8) Explain my quiz play: kept beside the game's analysis
      const qe = C.xerr && C.xerr.mode === 'deeper' && C.xerr.id === V.qp.id ? C.xerr : null;
      const ob = (l) => btn(`${qe && qe.level === l ? 'Try again: ' : ''}${XLV[l]}`, `BQ.xQuizPlay('${l}')`, '', false, `Your quiz play against the best play, by the standard analysis at ${l} effort; kept beside the game's analysis`).replace('<button', `<button id="bqXqp-${l}"`);
      h += `<div class="bqqp" id="bqXqp"><div class="small"><b>Explain my quiz play ${esc(V.qp.name)}:</b></div>${qe ? `<div class="small bad">${XLV[qe.level] || 'The analysis'}: ${esc(qe.msg)}</div>` : ''}<div class="row">${ob('medium')}${ob('high')}</div>`
        + `<div class="small muted">Kept beside the game's analysis, not in its place. Medium: ${xTime('medium')}. High: ${xTime('high')}.</div></div>`;
    }
    if (C.flawOpen && shown) h += `<div class="bqflaw"><textarea id="bqFlaw" rows="2" style="width:100%;box-sizing:border-box" placeholder="What was wrong with the explanation?" oninput="BQ._flawNote(this.value)">${esc(C.flawNote || '')}</textarea><div class="row">${btn('Copy the flaw report', 'BQ.xFlawCopy()', 'primary')}${btn('Cancel', 'BQ.xFlaw()')}</div></div>`;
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
    const inl0 = (x) => e(x).replace(/(^|[^\d])([1-6]-[1-6])(?!\d)/g, '$1<span class="nw">$2</span>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)\*(\S[^*]*?)\*(?=\s|$|[.,;:])/g, '$1<i>$2</i>');
    // (step 7.4c, part 3; as the analyzer page's md, step 7.3c, D) a markdown link [text](https://...) opens in a new tab:
    // https only, its text and address escaped; a bare address, a javascript: or an http: link stays text
    const inl = (x) => { const L = []; return inl0(x.replace(/\[([^[\]\n]+)\]\((https:\/\/[^\s()<>"']+)\)/g, (m, t, u) => `\u0002${L.push([t, u]) - 1}\u0002`))
      .replace(/\u0002(\d+)\u0002/g, (m, k) => `<a href="${L[k][1].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')}" target="_blank" rel="noopener">${inl0(L[k][0])}</a>`); };
    const cells = (line) => { let x = line.trim(); if (x.startsWith('|')) x = x.slice(1); if (x.endsWith('|') && !x.endsWith('\\|')) x = x.slice(0, -1); return x.split('|').map((c) => c.trim()); };
    const isSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('-');
    const isRow = (line) => line.includes('|') && cells(line).length >= 2;
    // (step 7.4c, part 3; a copy of the analyzer page's md, step 7.3d, rule 4: tests/build/test_md.js checks both draw the
    // same grid) a ```rollgrid block kept in the text draws as the roll grid: the 1,296 sequences, the doubler's roll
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
    const lines = String(t || '').split('\n');
    let out = '', inList = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^```rollgrid\s*$/.test(line.trim())) {
        let j = i + 1; const body = [];
        for (; j < lines.length && lines[j].trim() !== '```'; j++) body.push(lines[j]);
        if (inList) { out += '</ul>'; inList = false; }
        out += rollGrid(body.join('\n')) || `<pre class="code" style="white-space:pre-wrap;overflow-wrap:anywhere">${e([line, ...body, ...(j < lines.length ? [lines[j]] : [])].join('\n'))}</pre>`;
        i = j; continue;
      }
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
  function focusClose() { const ov = $('bqOv'); if (ov) ov.classList.remove('open'); if (Q.open) { const C = Q.cur, all = pool(); if (!C || C.empty || C.done || (C.q && C.state === 'ask' && !all.some((q) => q.id === C.q.id))) next(true); else paint(); } mhYield(); }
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
    h += `<button class="${F.od ? 'on' : ''}" onclick="BQ.odOpen()">On Demand${F.od && F.odq ? `: “${esc(F.odq.text.slice(0, 40))}${F.odq.text.length > 40 ? '…' : ''}”` : ''}</button>`;
    if (TARGET === 'tile') h += `<button id="bqMqChip" class="${F.mq ? 'on' : ''}" onclick="BQ.mqOpen()">Morning quiz <span class="n">${esc(mqState())}${mhChip(MQ.doc) ? ` · ${esc(mhChip(MQ.doc))}` : ''}</span></button>`;     // (U5; U5+ the Highs)
    h += '</div>';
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
  // (step 7.4c, R1 with K38) one stale test, for Proactive Analysis (R1) and the morning quiz's Highs alike: a kept High of
  // the game's play (a quiz play's document, qexp/<id>~<slug>, is never read by xOf(q)) written before the tile's current
  // rules, by the stamp's own test (its 'before' line); never a chat's High (where exactly "in a chat": H1's where names
  // devices). H1-written and morning documents are ordinary Highs here. mhCur: a current High (a redo's skip).
  const mhStale = (q) => { const X = xOf(q); return X.kind === 'deeper' && (XRANK[X.level] || 2) >= 2 && X.where !== 'in a chat' && stampLines(xStamp(X)).some((l) => l.k === 'before'); };
  const mhCur = (q) => xHigh(q) && !mhStale(q);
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
  // the positions of the focus without a High: largest cost first (blunders before errors), newest first among equals;
  // (step 7.4c, R1) old: then the positions whose High was written before the current rules (mhStale), in the same order
  const paOrder = (a, b) => r3(b.c) - r3(a.c) || (a.at < b.at ? 1 : a.at > b.at ? -1 : b.t - a.t);
  const paOld = () => pool().filter(mhStale).sort(paOrder);
  const paTodo = (old) => pool().filter((q) => !xHigh(q)).sort(paOrder).concat(old ? paOld() : []);
  const PA_STALE = 20 * 60000, paStale = (r) => !(Date.now() - Date.parse(r.upd || r.at || 0) <= PA_STALE);
  // a run going on on another device (review 2026-11-30): its notice instead of the button, and no run started here
  const paOther = () => { const st = paSt(), r = st.cur && st.runs.find((x) => x.id === st.cur); return r && !r.stopped && !PA.run && (r.dev !== paDev() || paSecond()) && !paStale(r) ? r : null; };
  const paClosed = () => { const st = paSt(), r = st.cur && st.runs.find((x) => x.id === st.cur); return r && r.stopped === 'closed' && !PA.run ? r : null; };
  // the focus panel's first line, and the notice of a run cut short
  function paHead(all) {
    if (!paCan()) return { line: '', btn: '', note: '' };
    if (!paLoaded()) return { line: `, counting those without 'high' explanation…`, btn: '', note: '' };
    const m = all.filter((q) => !xHigh(q)).length, c = paClosed(), o = paOther(), s = paRqState(), L = paLate();
    const k = all.filter(mhStale).length, old = k ? `, ${k} with a High written before the current rules` : '';      // (step 7.4c, R1)
    // (2026-12-01, evening) a run asked for from here: where it stands, with Show (its overlay); another's run: its device's name
    const show = ' ' + btn('Show', 'BQ.paRqShow()', 'small').replace('<button', '<button id="bqPaShow"');
    if (s && s.ph !== 'ended') {
      const nm = esc(s.rq.toName || 'the other device'), r = s.run;
      return { line: `, ${m} without 'high' explanation${old}`, btn: ` <span class="muted" id="bqPaOther">${r ? `Proactive Analysis is running on ${nm}: ${(r.done || 0) + (r.failed || 0) + (r.skip || 0)} of ${r.asked} done.` : `Proactive Analysis sent to ${nm}: not started yet.`}</span>${show}`, note: '' };
    }
    if (o) return { line: `, ${m} without 'high' explanation${old}`, btn: ` <span class="muted" id="bqPaOther">Proactive Analysis is running on ${o.dev === paDev() && paSecond() ? esc(PA_OTHERWIN) : o.devName ? esc(o.devName) : 'another device'}: ${o.done + o.failed + (o.skip || 0)} of ${o.asked} done.</span>`, note: '' };
    const sec = paSecond() ? ' <span class="muted" id="bqPaSecond">Proactive Analysis runs in the other BG Play window open on this device.</span> ' + btn('Use this window', "PG.soleTake('user')", 'small').replace('<button', '<button id="bqPaUse"') : '';     // (2026-12-02: no Proactive Analysis button; SPEC C2: Use this window)
    return { line: `, ${m} without 'high' explanation${old}`, btn: (m || k) && !PA.run ? sec || ' ' + btn('Proactive Analysis', 'BQ.paOpen()', 'small').replace('<button', '<button id="bqPaBtn"') : '',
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
    const M0 = paTodo().length, K = paOld().length, N = pool().length; if (!M0 && !K) return;
    const c = paCal(), el = paDlg(), ons = paOns();
    // (step 7.4c, R1) old: the stale Highs redone after the missing ones (on by itself only when none is missing)
    const old = !M0, D = PA.dlg = { M: M0 + (old ? K : 0), M0, K, old, N, S: null, can: undefined, ons, on: paBest(ons) };
    const mine = +xSecs().high || 0, ago = (o) => [o.hi ? `about ${o.hi} s a position` : '', o.vis === 'off' ? 'in the background' : o.vis === 'on' ? 'on screen' : ''].filter(Boolean).join(', ');
    const radio = (v, label, note) => `<label class="bqpaon1"><input type="radio" name="bqPaOn" value="${esc(v)}"${D.on === v ? ' checked' : ''} onchange="BQ.paInput('bqPaOn')"><span><b>${esc(label)}</b>${note ? ` <span class="small muted">${esc(note)}</span>` : ''}</span></label>`;
    const choice = ons.length ? `<fieldset class="bqpaon" id="bqPaOn"><legend class="small">Run it on:</legend>${ons.map((o) => radio(o.id, o.name, ago(o))).join('')}${radio('', 'This device', `about ${mine || PA_SECS} s a position`)}</fieldset>` : '';
    Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false)
      .then((ok) => { if (PA.dlg !== D) return; D.can = ok; if ($('bqPaW0')) paInput(''); });
    el.innerHTML = `<div class="bqodbox bqpa"><h3>Proactive Analysis</h3>
      <p class="small" id="bqPaIntro">${paIntro(D)}</p>
      <label class="bqpaf"><span>Weekly usage used so far (%)</span><input id="bqPaW0" type="number" inputmode="decimal" min="0" max="100" step="1" oninput="BQ.paInput(this.id)"><span class="small muted">Claude's Settings › Usage, the weekly bar</span></label>
      <label class="bqpaf"><span>Weekly usage to allow for this run (%)</span><input id="bqPaAl" type="number" inputmode="decimal" min="0" max="100" step="1" oninput="BQ.paInput(this.id)"></label>
      ${choice}${K ? `<div class="bqpaf" id="bqPaOldRow"><label><input type="checkbox" id="bqPaOld"${old ? ' checked' : ''}${M0 ? '' : ' disabled'} onchange="BQ.paInput(this.id)"> Also redo the ${plural(K, 'High')} written before the current rules (${M0 ? 'after the missing ones' : 'none is missing'})</label>
        <span>${btn('Copy 10 for the screen', 'BQ.paCopy10()', 'small').replace('<button', '<button id="bqPaCopy10"')} <span class="small muted">the first ${Math.min(10, K)}, with their kept texts, for BG Before and After</span></span></div>` : ''}
      <div class="bqpaf" id="bqPaSug" hidden><span>Suggested: <b id="bqPaS"></b> positions</span><span class="bqpan"><input id="bqPaN" type="number" inputmode="numeric" min="1" max="${D.M}" step="1" oninput="BQ.paInput(this.id)" aria-label="Positions to analyse"> of <span id="bqPaM">${D.M}</span></span></div>
      <p class="small muted" id="bqPaBasis">From ${c.P} positions in ${plural(c.R, 'measured run')}: about ${c.per.toFixed(2)} of a weekly point each, counted carefully while runs are few.</p>
      <p class="small" id="bqPaTime" hidden></p>
      <p class="small" id="bqPaKeep">${paKeep(D)}</p>
      <p class="small bad" id="bqPaMsg"></p>
      <div class="row">${btn('Start', 'BQ.paStart()', 'primary', true).replace('<button', '<button id="bqPaGo"')}${btn('Cancel', 'BQ.paClose()')}</div></div>`;
    el.classList.add('open'); setTimeout(() => { const t = $('bqPaW0'); if (t && !el.contains(document.activeElement)) t.focus(); }, 50);
  }
  const paOnOf = (D) => (D && D.on ? D.ons.find((o) => o.id === D.on) || null : null);
  const paIntro = (D) => { const o = paOnOf(D); return `${D.M0} of the ${D.N} positions in this focus have no High explanation${D.K ? `; ${D.K} have a High written before the current rules${D.old ? ', redone after them' : ''}` : ''}. Claude writes them one after another, ${o ? `on ${esc(o.name)}` : 'here in the tile'}, as the High button does, and keeps each for the quiz.`; };
  const paKeep = (D) => { const o = paOnOf(D); return o ? `${esc(o.name)} does the work: this device can be closed. ${esc(o.name)}'s tile must stay open.` : 'Keep this window open and on screen until it finishes.'; };
  // the fields as typed: the suggestion follows the two percentages; the number stays as the user changed it until they change
  function paInput(id) {
    const D = PA.dlg; if (!D) return;
    if (id === 'bqPaOn') { const r = document.querySelector('input[name="bqPaOn"]:checked'); D.on = r ? r.value : ''; $('bqPaIntro').innerHTML = paIntro(D); $('bqPaKeep').innerHTML = paKeep(D); }
    if (id === 'bqPaOld') {        // (step 7.4c, R1) the stale Highs in or out: the number of positions follows
      const x = $('bqPaOld'); D.old = !!(x && x.checked) || !D.M0; D.M = D.M0 + (D.old ? D.K : 0);
      $('bqPaN').max = D.M; $('bqPaM').textContent = D.M; $('bqPaIntro').innerHTML = paIntro(D); D.S = null;
    }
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
    D.v = go ? { w0, al, n, per: c.per, on: on ? { id: on.id, name: on.name } : null, old: !!D.old } : null;
  }
  // (step 7.4c, R1) "Copy 10 for the screen": the first 10 stale Highs in Proactive Analysis's order, each with its XGID,
  // the game's play or cube action, its cost, the kept text and its stamp (stampLines: the two-device where included), as
  // one packet for BG Before and After (it can't read BG Play's database): first line BGPLAY-R1 v1
  function paTen() {
    const L = paOld().slice(0, 10), out = [`BGPLAY-R1 v1`, `${L.length} kept Highs written before the tile's current rules (${TILE_RULES}), largest cost first, for BG Before and After: before = the kept text, after = a new High on the quiz path.`];
    L.forEach((q, i) => {
      const X = xOf(q), P = setup(q);
      out.push('', `=== ${i + 1} of ${L.length}: ${q.id}`, `XGID=${String(q.x).replace(/^XGID=/, '')}`,
        `${q.k === 'M' ? 'Played' : 'Cube action'}: ${q.p} (${costTxt(q.c)}), turn ${q.t}, ${P.rules.type === 'match' ? `${P.rules.length}-point match` : 'cash game'} vs ${xOpp(q)}`,
        `Stamp: ${stampLines(xStamp(X)).map((l) => l.t).join(' | ')}`, 'Kept text:', String(X.md || ''));
    });
    return out.join('\n');
  }
  function paCopy10() { const t = paTen(); return paOld().length ? xCopyText(t) : toast('No High written before the current rules in this focus'); }
  function paClose() { const el = $('bqPa'); if (el) el.classList.remove('open'); PA.dlg = null; PA.endFor = null; paint(); }
  // a screen wake lock for the run (released by the browser when the tile is hidden: asked again when it's back)
  async function paLock() { try { if (PA.run && navigator.wakeLock && !PA.wl) { PA.wl = await navigator.wakeLock.request('screen'); PA.wl.addEventListener('release', () => { PA.wl = null; }); } } catch (e) { PA.wl = null; } }
  const paUnlock = () => { try { if (PA.wl) PA.wl.release(); } catch (e) { /* gone */ } PA.wl = null; };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && PA.run) paLock(); });
  async function paStart() {
    const D = PA.dlg; if (!D || !D.v || PA.run || paOther() || paRqState()) return;
    const { w0, al, n, per, on, old } = D.v, list = paTodo(old).slice(0, n), redo = list.filter(mhStale).map((q) => q.id);     // (step 7.4c, R1)
    if (on && (H1 || H1go)) return toast('One moment: an analysis sent to a computer is still going');     // (step 8, H1: one request at a time)
    if (on) { paClose(); return paSend(list, { w0, al, per, redo }, on); }      // (2026-12-01, evening) another device does the work
    if (!paHere()) return;
    if (!ENG.weights || typeof showReview !== 'function') return toast('The engine is still loading');
    paClose();
    return paRun(list, { w0, al, per, redo });
  }
  // (bg-anywhere, 12 December 2026) whether a Proactive Analysis can start here now (it runs on the background page): on a
  // device that never holds, unless an H1 for another device is being written (the morning Highs give way, in paRun);
  // elsewhere as before (U5+: not during the morning Highs, an explanation or a review). Says why not.
  function paHere() {
    if (bgAny()) { if (H1R) { toast('One moment: an analysis for another device is being written'); return false; } return true; }
    if (MH.run) { toast('One moment: the morning quiz\'s Highs are being written'); return false; }
    if (Q.cur && Q.cur.xrun) { toast('One moment: an explanation is being written'); return false; }
    if (rvBlock(true)) { toast('One moment: a review is open'); return false; }
    return true;
  }
  // One High as Proactive Analysis writes it (and the morning quiz's 5, U5+): the High button's run of the review page
  // (xExec), kept by xKeepDeeper when it came back with its check. R: the run (job, step, tq: when the position began,
  // stop, quiet, lastErr); on: paint(), after(v) (awaited before anything is kept), extra (kept with the document).
  // Resolves to 'done', 'failed' (no answer, no check, a timeout) or 'stopped' (cancelled: nothing kept).
  // (step 8, H1) on.level ('medium' or 'high'; default 'high') and on.cmp (a quiz play: kept under its own document, xid,
  // with qid, cmp and cmpKey, as xRun keeps one): a Medium or High a phone handed over. Proactive Analysis and the morning
  // Highs pass neither: a High of the game's play under q.id, as before.
  const HI_START = +window.BGP_HI_START || 90000;        // (hidden-check: the review page's first step, or the High is given up)
  async function hiOne(q, R, on) {
    const level = XLV[on.level] ? on.level : 'high', cmp = q.k === 'M' ? String(on.cmp || '') : '', id = xid(q, cmp);
    // (bg-anywhere, 12 December 2026) on the background page, on every device: the morning Highs, a Proactive Analysis
    // (by hand too: the simpler code) and an H1 taken from a phone
    const job = R.job = xExec(q, 'deeper', level, { stay: true, bg: true, timeout: PA_TIMEOUT, start: HI_START, step: (m) => { R.step = m; on.paint(); } }, cmp ? { cmp } : undefined);
    const v = await job.p; R.job = null;
    if (on.after) await on.after(v);
    if (v.stopped || R.stop || R.quiet) return 'stopped';
    const r = v.r || {}, ck = r.check;
    if (v.ok && r.md && !(ck && (ck.failed || ck.factsFailed))) {
      // no copy text (review 2026-11-30: ~20 KB each would make the collection read on every visit ~7 MB); Copy data
      // for Max effort makes it on demand for such a position (xCopy -> xRun('copy'))
      const b = cmp ? boardOf(setup(q), cmp) : null;
      xKeepDeeper(q, r, level, Math.round((Date.now() - R.tq) / 1000), { ...(on.extra || {}), ...(cmp ? { qid: q.id, cmp, cmpKey: b ? pkey(b) : '' } : {}), copy: '' }, id);
      return 'done';
    }
    R.lastErr = xWhyShort(v.ok ? (r.md ? 'the check did not return' : 'no text') : v.msg);
    return 'failed';
  }
  // (bg-anywhere, 13 December 2026) what the user has in front here: a game or the quiz's board (not covered by the focus
  // panel or the morning overlay), an explanation asked for, a review page
  function userAt() { return !!((typeof gameActive === 'function' && gameActive() && !(Q.open && (MQ.open || ($('bqOv') && $('bqOv').classList.contains('open'))))) || (Q.cur && Q.cur.xrun) || $('rvFrame')); }
  // One run, one position after another (the dialog's, Run it here's, or a request taken from another device: o.rq).
  // (2026-12-01, evening) a request's run reads the request and the state before each position (a hidden copy's listeners
  // are late) and the position's kept document (a High made elsewhere is skipped); it stops at the requester's Stop,
  // and stops quietly, writing nothing more, when the requester has closed it (3.5: it went silent).
  async function paRun(list, o) {
    if (!paSole()) return toast('Proactive Analysis runs in the other BG Play window open on this device.', 4000);     // (2026-12-02: defence)
    const st = paSt(), id = 'pa-' + Date.now().toString(36), rq = o.rq || null, redo = new Set(Array.isArray(o.redo) ? o.redo : []);
    const rec = { id, at: new Date().toISOString(), end: '', dev: paDev(), asked: list.length, done: 0, failed: 0, stopped: '', secs: 0, w0: o.w0, allow: o.al, w1: null, per: Math.round(o.per * 1e4) / 1e4 };
    if (redo.size) rec.redo = redo.size;              // (step 7.4c, R1) how many of the asked were redos of stale Highs
    if (rq) { const me = PG.dev(); Object.assign(rec, { req: rq.id, for: rq.from, forName: rq.fromName || '', devId: me.id, devName: me.name || '', skip: 0 }); }
    rec.upd = rec.at; st.runs.push(rec); st.cur = id; paSave();
    const R = PA.run = { rec, list, i: 0, skipped: 0, q: null, step: '', t0: Date.now(), job: null, stop: false, rq, chkAt: Date.now() };
    mhPause();                    // (bg-anywhere: a High of the morning quiz in hand gives way, and is written again afterwards)
    if (rq) { PG.setBusy(true); paX(R); }
    // (bg-anywhere, 13 December 2026) a run taken from another device, on a device that never holds, with the user at
    // something here (userAt): no running panel over it (the run is in the background; the requester's panel shows it)
    paPub(); paLock(); if (!(rq && bgAny() && userAt())) paOv(); R.tick = setInterval(paOvPaint, 1000);
    let fails = 0;
    try {
      if (rq && await paCheck(R)) list = [];
      for (const q of list) {
        if (R.stop || R.quiet) break;
        R.q = q; R.step = 'Starting…'; R.tq = Date.now(); paOvPaint();
        if (rq) await xReread(q);
        // a High made meanwhile (by hand, or another device); (step 7.4c, R1) a redo: only a current one (mhCur)
        if (redo.has(q.id) ? mhCur(q) : xHigh(q)) { R.skipped++; if (rq) rec.skip = R.skipped; R.i++; paSave(); paX(R); continue; }
        // the requester's word before anything is kept
        const res = await hiOne(q, R, { paint: paOvPaint, after: (v) => (!v.stopped && !R.stop && rq ? paCheck(R) : null), extra: { batch: id } });
        if (res === 'stopped') break;                                     // Stop: nothing kept for the position in hand
        if (res === 'done') { rec.done++; fails = 0; } else {   // no answer, no check, a timeout: counted, and the run goes on
          rec.failed++; fails++; rec.lastErr = R.lastErr || 'failed';      // (bg-anywhere: why, short)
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
      if (!R.quiet && !R.stop && rec.failed && !rec.done) pxVeto('failed');      // (bg-anywhere: every position failed here)
      rvRunEnd();                                              // BG Play's engine, if it was stopped since the first position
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
  // (step 8, H1) a Medium or High sent by a phone: not taken within H1_ON (the computer's record says on screen) or H1_OFF
  // (hidden, or not known), the phone runs it itself; the computer's beat in the request while it runs (about H1_BEAT)
  const H1_ON = +window.BGP_H1_ON || 20000, H1_OFF = +window.BGP_H1_OFF || 90000, H1_BEAT = +window.BGP_H1_BEAT || 60000;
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
    if (PA.run || MH.run || H1R || HCR || !ENG.weights) return 'busy';     // (HCR: the hidden check's own High)
    // (bg-anywhere, 12 December 2026) a device that never holds takes it whatever is on screen; any other as before
    if (!bgAny() && ((Q.cur && Q.cur.xrun) || rvAnyOpen() || (typeof gameActive === 'function' && gameActive()))) return 'busy';
    if (window.PG && PG.dev && PG.dev().mob) return 'busy';
    if (!paClaude()) return 'claude';
    return '';
  }
  // (bg-anywhere, 12 December 2026) "Claude works here" kept current: a High finished here before (xSecs().high: used
  // before), unless vetoed in the last 30 minutes: claude.use('sample') gave nothing ('sample'), a call was refused
  // ('refused'), or a background run here ended with every position failed ('failed'). The veto withdraws px and the
  // status record's x.pxWhy says why; kept in the browser so a reload keeps it.
  const PX_VETO = window.BGP_PX_VETO != null ? +window.BGP_PX_VETO : 30 * 60000;
  const pxVetoOf = () => { try { const v = JSON.parse(localStorage.getItem('bgp-px-veto') || 'null'); return v && Date.now() < +v.until ? v : null; } catch (e) { return null; } };
  function pxVeto(why) {
    if (TARGET !== 'tile' || !(PX_VETO > 0)) return;
    try { localStorage.setItem('bgp-px-veto', JSON.stringify({ why: String(why || 'failed').slice(0, 12), until: Date.now() + PX_VETO })); } catch (e) { /* storage off */ }
    paPub();
  }
  const paClaude = () => +xSecs().high > 0 && !pxVetoOf();
  // a failure's reason, short, for the records (qexp/_morning hiWhy, a Proactive run's lastErr)
  const xWhyShort = (t) => String(t || 'failed').replace(/\s+/g, ' ').trim().slice(0, 80);
  // the extras this copy publishes (its status record's x): px, hi; written only when they change
  function paPub() {
    if (TARGET !== 'tile' || !window.PG || !PG.setX || !paSole()) return;
    const px = paWhy() ? null : 1, hi = +xSecs().high > 0 ? Math.round(+xSecs().high) : null;
    if (px !== PA.px) { PA.px = px; PG.setX('px', px); }
    if (hi !== PA.hi) { PA.hi = hi; PG.setX('hi', hi); }
    const pv = pxVetoOf(), pw = pv ? pv.why : null; if (pw !== PA.pxWhy) { PA.pxWhy = pw; PG.setX('pxWhy', pw); }     // (bg-anywhere)
    if (PA.no && Date.now() >= PA.no.until && !PA.run) { PA.no = null; PG.setX('pa', null); }        // a refusal says so for 5 minutes
  }
  const paX = (R) => { if (R.rq) PG.setX('pa', { run: R.rq.id, i: R.i, n: R.list.length }); };
  // the request as the database has it (the listener, or a read); an older copy of this device's own never replaces a newer
  function paReqFromDb(d) {
    const r = d && d.v === 1 && d.kind === 'proactive-request' && d.id ? JSON.parse(JSON.stringify(d)) : null;
    if (r && r.one && r.state === 'open') h1Again(r);       // (step 8, H1) a request this phone left, open again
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
    if (PA.taking || PA.run || H1R || !Q.db || TARGET !== 'tile' || !paSole()) return PA.taking;     // (2026-12-02: the working copy's alone)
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
        if (!why) { const ok = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false); if (!ok) { why = 'claude'; pxVeto('sample'); } }
        if (!why) why = paWhy();                                         // (anything started meanwhile)
        if (why) { PA.no = { id, why, until: Date.now() + PA_NO }; PA.seen.set(id, PA.no.until); PG.setX('pa', { no: id, why }); return; }
        fin();
        // the positions in the request's order; a record this copy lacks is read by id once, an id still unknown is left out
        const qid = () => new Map(questions().map((q) => [q.id, q])), ids = (Array.isArray(rq.ids) ? rq.ids : []).filter((x) => typeof x === 'string');
        let m = qid(); const miss = [...new Set(ids.filter((x) => !m.has(x)).map((x) => x.replace(/^p-/, '').replace(/-\d+[MRDTPB]$/, '')))];
        if (miss.length && PG.need) { await PG.need(miss); Q.qcache = null; m = qid(); }
        if (PA.run || paWhy()) return;
        const list = ids.map((x) => m.get(x)).filter(Boolean);
        if (rq.one) return h1Take(rq, list);         // (step 8, H1) one Medium or High from a phone
        if (rq.mq) return mhTake(rq, list);          // (U5+) the morning quiz's Highs: no dialog, no end question
        paRun(list, { w0: +rq.w0 || 0, al: +rq.allow || 0, per: +rq.per || 0, rq, redo: Array.isArray(rq.redo) ? rq.redo : [] });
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
      w0: o.w0, allow: o.al, per: Math.round(o.per * 1e4) / 1e4, state: 'open', ...(o.redo && o.redo.length ? { redo: o.redo.slice() } : {}) };     // (step 7.4c, R1: the redo ids)
    paReqPut(rq); PG.setX('pa', { req: rq.id, to: on.id }); PA.rqX = true;
    PA.rq = { id: rq.id, show: true }; paRqShow();
  }
  // where this device's own request stands, from the two documents (a reload restores it): wait, late (not started after
  // PA_ACCEPT), no (refused), run, quiet (not updated for PA_QUIET), ended; null when there is none going on
  function paRqState() {
    const rq = PA.req, me = paMe(); if (!rq || !me || rq.from !== me || rq.mq || rq.one) return null;      // (U5+: the morning quiz's is its own; step 8, H1: so is one Medium or High's)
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
    if (PA.run || !paHere()) return;
    if (!ENG.weights || typeof showReview !== 'function') return toast('The engine is still loading');
    const m = new Map(questions().map((q) => [q.id, q])), list = (rq.ids || []).map((x) => m.get(x)).filter(Boolean);
    return paRun(list, { w0: +rq.w0 || 0, al: +rq.allow || 0, per: +rq.per || 0, redo: Array.isArray(rq.redo) ? rq.redo : [] });
  }
  // a run asked for from here that ended while this tile was closed, with no reading and not dismissed (the focus panel)
  const paLate = () => { const me = paMe(); if (!me || PA.run || PA.end) return null; const r = paSt().runs.filter((x) => x && x.for === me).slice(-1)[0]; return r && r.end && r.w1 == null && !r.ack ? r : null; };     // (a run closed by its own reload: paClosed's notice)
  // the clock (every 15 s, from the clock worker: it works in a hidden window)
  function tick() {
    if (TARGET !== 'tile' || !Q.db) return;
    if (Q.xAll) paCheck1();                            // (2026-12-02: a second window that has just become the working copy)
    paPub(); paRunCheck(); mhTick(); mqTick(); h1RunCheck(); h1Step(); h3Read(); hcTick();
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
    mhRqStep(); h1RunCheck(); h1Step();
  }

  // ------------------------------------------------------------- H1: a phone's Medium or High written by a computer (step 8, build 3)
  // The user's decisions (12 December 2026): a Medium or a High asked for on a phone, on a pay-now position, is sent at once
  // to a computer that is ready (px), and comes back to the phone if it isn't taken: on the Blunder Quiz card (the game's
  // play, New Medium and New High included, and Explain my quiz play) and on BG Play's review page (H1-B: the game's own
  // decision). A typed question is never sent (its answer is not kept: nothing would come back). The request is the one
  // document qexp/_pa-req (kind proactive-request, so every other reader sees an open request and keeps off it), marked
  // one (the position) with its level, the quiz play (cmp), where it was asked and replace. The computer marks it taken in
  // the document (took), writes a beat in it about every H1_BEAT while it runs, honours the phone's Stop, reads it again
  // before keeping (nothing is kept once the phone has fallen back or cancelled), keeps it as the card's run would (the
  // newest replaces) and marks it done. The phone shows where it stands; it runs it itself when refused (or it failed
  // there), when not taken within H1_ON (the computer on screen) or H1_OFF (hidden or not known), or when the run went
  // silent (PA_ALIVE); its rule is h1Step, from the clock, the poll, the listener and a 1 s timer while the card or the
  // review page that asked is on screen. A fall-back runs where the position is on screen; elsewhere it waits for it.
  let H1 = null, H1R = null, H1go = false;      // H1: this phone's request; H1R: the run on this computer
  const H1X = new Map();                         // requests this phone is done with: 'done' (the result came), 'fell' (run here), 'cancel'
  // A request this phone fell back from or cancelled, found open again in the database (a computer's write of took, made
  // from a read before the phone's, crossed it): cancelled again (stopped once taken), so the computer keeps nothing
  function h1Again(r) {
    const v = H1X.get(r.id), me = paMe(); if (!v || v === 'done' || !me || r.from !== me || (H1 && H1.rq === r.id)) return;
    const c = JSON.parse(JSON.stringify(r)); c.state = v === 'cancel' && c.took ? 'stop' : 'cancelled'; paReqPut(c);
  }
  // a pay-now position: the analyzer's test, as themeOf takes it (not in the opening), between the best play and the play
  // explained (the game's, or the quiz play). The engine's ranking after a rollout may differ: that costs only the hand-off.
  function h1Fits(q, cmp) {
    if (!q || q.k !== 'M') return false;
    try {
      const P = setup(q); if (isOpening(P.board)) return false;
      const be = playOf(P, q.top && q.top[0] ? q.top[0].m : q.b), e = cmp ? null : playOf(P, q.p), mine = cmp ? boardOf(P, cmp) : e && e.board;
      return !!(be && mine && payNowFits(P.board, be.board, mine, shots(be.board), shots(mine)));
    } catch (e) { return false; }
  }
  // the one request document is in use: an open (or stopping) request of any kind not yet too old, one being written (its
  // beat), a Proactive Analysis run of it going on, or the morning Highs it asked for. One Medium or High stopped by its
  // phone: only while its run may still be going (the computer marks it done when it has stopped)
  function h1Busy(c) {
    if (!c || c.kind !== 'proactive-request' || (c.state !== 'open' && c.state !== 'stop')) return false;
    const now = Date.now(), beat = c.took ? now - (Date.parse(c.took.beat || c.took.at) || 0) < PA_ALIVE : false;
    if (c.one) return beat || (c.state === 'open' && now - (Date.parse(c.at) || 0) < PA_REQ_AGE);
    if (now - (Date.parse(c.at) || 0) < PA_REQ_AGE) return true;
    if (beat) return true;
    if (paSt().runs.some((r) => r && r.req === c.id && !r.end && !r.stopped && !paStale(r))) return true;
    return !!(c.mq && MQ.doc && mhFresh(MQ.doc) && MQ.doc.hiRun.rq === c.id);
  }
  // '' when this run goes to a computer, else why not
  function h1Want(q, cmp, ask) {
    if (ask) return 'a question';
    if (TARGET !== 'tile' || !Q.db || !window.PG || !PG.dev || !PG.dev().mob) return 'no';
    if (!h1Fits(q, cmp)) return 'not pay-now';
    if (!paOns().length) return 'no computer';
    if (H1 || H1go || h1Busy(PA.req)) return 'busy';
    return '';
  }
  const h1Of = (q) => (H1 && q && H1.qid === q.id ? H1 : null);
  // the request written (the document read fresh first: never over another); o: cmp, where ('quiz' | 'review'), replace,
  // on (the review page's callback) and rv (its BGP_RV). Resolves to true when sent.
  async function h1Send(q, level, o = {}) {
    if (H1 || H1go) return false;
    H1go = true;
    try {
      let c = null; try { c = await paGet('_pa-req'); } catch (e) { return false; }
      paReqFromDb(c);
      if (H1 || h1Busy(c)) return false;
      const ons = paOns(), to = ons.length ? paBest(ons) || ons[0].id : '', on = ons.find((x) => x.id === to); if (!on) return false;
      const me = PG.dev(), at = new Date().toISOString(), id = 'rq-' + Date.now().toString(36), cmp = q.k === 'M' ? String(o.cmp || '') : '', where = o.where === 'review' ? 'review' : 'quiz', lv = XLV[level] ? level : 'high';
      const rq = { v: 1, kind: 'proactive-request', id, at, upd: at, from: me.id, fromName: me.name || '', to: on.id, toName: on.name || '', ids: [q.id], w0: 0, allow: 0, per: 0, state: 'open',
        one: q.id, level: lv, cmp, where, replace: !!o.replace };
      H1 = { rq: id, qid: q.id, id: xid(q, cmp), level: lv, cmp, where, t: Date.now(), at, to: on.id, toName: on.name || '', vis: on.vis || null, took: null, tookT: 0, beatT: 0, on: o.on || null, rv: o.rv || null };
      paReqPut(rq); PG.setX('pa', { req: id, to: on.id });
      h1Clock(); h1Tell(); paint();
      return true;
    } finally { H1go = false; }
  }
  const h1Secs = (S1) => Math.max(0, Math.round((Date.now() - (S1.took ? S1.tookT : S1.t)) / 1000));
  function h1Line(S1) {
    const nm = esc(S1.toName || 'the computer'), n = h1Secs(S1);
    return S1.took ? `Writing on ${nm} (${n} s) · this phone can be closed: ${nm} carries on` : `Sent to ${nm}: waiting for it to start (${n} s)`;
  }
  // the review page that asked (H1-B): its callback, with copies only; false when it is gone or refuses
  const h1Live = (S1) => !!(S1.on && S1.rv && window.BGP_RV === S1.rv && $('rvFrame'));
  function h1Call(S1, s) { if (!h1Live(S1)) return false; try { return S1.on(JSON.parse(JSON.stringify(s))) === true; } catch (e) { return false; } }
  const h1Tell = () => { if (H1) h1Call(H1, { ph: H1.took ? 'run' : 'wait', name: H1.toName || 'the computer', secs: h1Secs(H1) }); };
  // the 1 s timer: it paints the seconds; while the card or the review page that asked is on screen it also runs h1Step
  function h1Clock() {
    if (!H1 || H1.tick) return;
    const S1 = H1;
    S1.tick = setInterval(() => {
      if (H1 !== S1) return clearInterval(S1.tick);
      const el = $('bqXh1'); if (el) el.innerHTML = h1Line(S1);
      h1Tell();
      if (h1Card(S1) || h1Live(S1)) h1Step();
    }, 1000);
  }
  const h1Card = (S1) => !!(Q.open && Q.cur && Q.cur.q && Q.cur.q.id === S1.qid);
  function h1Drop(S1) {
    if (H1 !== S1) return;
    clearInterval(S1.tick); H1 = null;
    try { PG.setX('pa', null); } catch (e) { /* none */ }
    paint();
  }
  // after a reload (or a write that brought it back): this phone's open request, from the document
  function h1Restore() {
    const P = PA.req, me = paMe();
    if (H1 || H1go || !P || !P.one || !me || P.from !== me || P.state !== 'open' || H1X.has(P.id)) return;
    const q = questions().find((x) => x.id === P.one); if (!q) return;
    const cmp = q.k === 'M' ? String(P.cmp || '') : '';
    H1 = { rq: P.id, qid: q.id, id: xid(q, cmp), level: XLV[P.level] ? P.level : 'high', cmp, where: P.where === 'review' ? 'review' : 'quiz', t: Date.parse(P.at) || Date.now(), at: P.at, to: P.to, toName: P.toName || '',
      vis: null, took: P.took || null, tookT: P.took ? Date.now() : 0, beatT: Date.now(), on: null, rv: null };
    try { PG.setX('pa', { req: P.id, to: P.to }); } catch (e) { /* none */ }
    h1Clock(); paint();
  }
  // where a fall-back can run now: the card of the position, free; or the review page that asked, if it still shows it
  function h1Host(S1) {
    const C = Q.cur;
    if (h1Card(S1) && ['right', 'shown'].includes(C.state) && !C.xrun && !PA.run && !rvBlock(false) && ENG.weights) return 'card';
    if (h1Call(S1, { ph: 'can' })) return 'frame';
    return '';
  }
  const h1Kept = (S1, d) => !!(d && d.v === 1 && d.kind === 'deeper' && (d.h1 === S1.rq || String(d.at || '') > String(S1.at || '')));
  // The rule (the clock, the poll, the listener, the 1 s timer): taken; the result; refused; not taken in time; silent
  async function h1Step() {
    h1Restore();
    const S1 = H1; if (!S1 || S1.stepping || !Q.db) return;
    const P = PA.req && PA.req.id === S1.rq ? PA.req : null;
    if (P && P.took) {
      if (!S1.took) { S1.took = P.took; S1.tookT = S1.beatT = Date.now(); h1Tell(); paint(); }
      else if (P.took.beat && P.took.beat !== S1.took.beat) { S1.took = P.took; S1.beatT = Date.now(); }
    }
    if (h1Kept(S1, Q.xd.get(S1.id))) return h1Done(S1);
    if (P && P.state === 'done') return h1End(S1);
    if (P && P.state !== 'open') return h1Drop(S1);        // cancelled or stopped (by this phone's other window)
    let dev = null; try { dev = PG.devs().find((x) => x.id === S1.to) || null; } catch (e) { dev = null; }
    const now = Date.now();
    if (!S1.took) {
      if (dev && dev.x && dev.x.pa && dev.x.pa.no === S1.rq) return h1Fall(S1, 'no', String(dev.x.pa.why || 'busy'));
      const lim = (dev ? dev.vis : S1.vis) === 'on' ? H1_ON : H1_OFF;
      if (now - S1.t >= lim) return h1Fall(S1, 'late', lim);
    } else {
      const alive = !!(dev && dev.at && now - dev.at <= PA_ALIVE && dev.x && dev.x.pa && dev.x.pa.run === S1.rq);
      if (now - (S1.beatT || S1.tookT) > PA_ALIVE && !alive) return h1Fall(S1, 'lost');
    }
  }
  // the request done by the computer: the document (read when the listener is late), or its failure there
  async function h1End(S1) {
    if (S1.stepping) return;
    S1.stepping = true;
    let d = Q.xd.get(S1.id);
    try {
      if (!h1Kept(S1, d) && !S1.endRead) { S1.endRead = true; try { d = await paGet(S1.id); } catch (e) { d = null; } if (h1Kept(S1, d)) Q.xd.set(S1.id, d); }     // (once: a failure waits for a host)
    } finally { S1.stepping = false; }
    if (H1 !== S1) return;
    if (h1Kept(S1, d)) return h1Done(S1);
    const P = PA.req && PA.req.id === S1.rq ? PA.req : null;
    return h1Fall(S1, 'err', P && P.err ? String(P.err) : '');
  }
  function h1Done(S1) {
    H1X.set(S1.rq, 'done'); h1Drop(S1);
    const C = Q.cur;
    if (C && C.q && C.q.id === S1.qid) { if (S1.cmp) C.xview = 'mine'; C.xerr = null; if (['right', 'shown'].includes(C.state)) C.xv = true; paint(); xScroll(); }
    h1Call(S1, { ph: 'done', name: S1.toName || 'the computer' });
  }
  // the fall-back: where it can run now (else it waits for the position to be on screen); the request read fresh: taken
  // meanwhile (and not silent), nothing; else cancelled, then run here with a note why
  async function h1Fall(S1, kind, arg) {
    if (H1 !== S1 || S1.stepping) return;
    const host = h1Host(S1); if (!host) return;
    S1.stepping = true;
    try {
      let c = null; try { c = await paGet('_pa-req'); } catch (e) { c = PA.req ? JSON.parse(JSON.stringify(PA.req)) : null; }
      if (H1 !== S1) return;
      if (c) paReqFromDb(c);
      const mine = !!(c && c.id === S1.rq);
      if (mine && c.state === 'done' && kind !== 'err') { S1.stepping = false; return h1End(S1); }
      if (mine && c.took && !S1.took) { S1.took = c.took; S1.tookT = S1.beatT = Date.now(); h1Tell(); paint(); return; }       // taken meanwhile
      if (mine && kind === 'lost' && c.took && c.took.beat && c.took.beat !== (S1.took || {}).beat) { S1.took = c.took; S1.beatT = Date.now(); return; }    // a beat meanwhile
      if (mine && (c.state === 'open' || c.state === 'stop')) { c.state = 'cancelled'; await paReqPut(c); }
      if (H1 !== S1) return;
      const nm = S1.toName || 'the computer';
      const why = kind === 'no' ? `${nm} didn't take it: ${PA_WHY[arg] || PA_WHY.busy}.` : kind === 'late' ? `${nm} didn't start it in ${Math.round(arg / 1000)} s.`
        : kind === 'err' ? `${nm} couldn't write it${arg ? ` (${arg})` : ''}.` : `${nm} stopped reporting.`;
      H1X.set(S1.rq, 'fell'); h1Drop(S1);
      if (host === 'card' && h1Host(S1) === 'card') xRun('deeper', S1.level, { cmp: S1.cmp, local: true, note: `${why} Written on this phone instead.` });
      else h1Call(S1, { ph: 'fell', name: nm, why });
    } finally { S1.stepping = false; }
  }
  // Cancel (the card, or the review page): before it is taken the request cancelled; after, stopped (the computer stops,
  // nothing is kept)
  async function h1Cancel() {
    const S1 = H1; if (!S1 || S1.stepping) return;
    S1.stepping = true;
    try {
      let c = null; try { c = await paGet('_pa-req'); } catch (e) { c = PA.req ? JSON.parse(JSON.stringify(PA.req)) : null; }
      if (c && c.id === S1.rq && c.state === 'open') { c.state = c.took ? 'stop' : 'cancelled'; await paReqPut(c); }
      H1X.set(S1.rq, 'cancel'); h1Drop(S1);
      h1Call(S1, { ph: 'gone' });
    } finally { S1.stepping = false; }
  }
  // H1-B: the review page asks for a Medium or High of a game's own decision (app.js BGP_RV.h1). r: { item, kind,
  // playedB, bestB, level, replace } (or { op: 'cancel' }); on: { state(s) } from the page. Resolves to 'sent' (then
  // on.state({ ph: 'wait' | 'run' | 'done' | 'fell' | 'gone', name, secs, why }); ph 'can' asks whether it can run it
  // itself now), or why not: the page then runs it itself at once.
  async function h1Review(recs, it, r, on) {
    if (r && r.op === 'cancel') { if (H1 && H1.where === 'review') await h1Cancel(); return 'cancelled'; }
    const q = xReviewQ(recs, it, r);
    if (typeof q === 'string') return q;
    const st = on && typeof on.state === 'function' ? on.state : null;
    if (H1 && H1.qid === q.id && !H1.cmp) { H1.on = st; H1.rv = window.BGP_RV; h1Clock(); setTimeout(h1Tell, 0); return 'sent'; }     // already sent (the page opened again): its state
    const why = h1Want(q, '', ''); if (why) return why;
    const ok = await h1Send(q, XLV[r.level] ? r.level : 'high', { cmp: '', where: 'review', replace: !!r.replace, on: st, rv: window.BGP_RV });
    if (ok) setTimeout(h1Tell, 0);
    return ok ? 'sent' : 'busy';
  }
  // ---- the computer: paTake's tests passed (px, Claude, the fresh reads); the request marked taken in the document, the
  // run as Proactive Analysis writes a position (hiOne) at the level asked, with the quiz play, the request read again
  // before anything is kept; then done
  async function h1Take(rq, list) {
    const q = list[0], me = PG.dev();
    const no = (why) => { PA.no = { id: rq.id, why, until: Date.now() + PA_NO }; PA.seen.set(rq.id, PA.no.until); PG.setX('pa', { no: rq.id, why }); };     // (as paTake refuses)
    if (!q || q.id !== rq.one) return no('data');
    let c = null; try { c = await paGet('_pa-req'); } catch (e) { c = null; }
    if (!c || c.id !== rq.id || c.state !== 'open' || c.took) return;
    if (H1R || PA.run || paWhy()) return no(paWhy() || 'busy');
    c.took = { at: new Date().toISOString(), dev: me.id, name: me.name || '' };
    const R = H1R = { rq: c, q, job: null, step: '', tq: Date.now(), stop: false, chkAt: Date.now(), beatAt: Date.now(), lastErr: '' };
    paReqPut(c); PG.setBusy(true); PG.setX('pa', { run: c.id, i: 0, n: 1 }); paPub();
    let res = 'failed';
    try {
      const asked = c.fromName || 'another device', wrote = me.name || 'a computer';
      const extra = c.where === 'review' ? { where: `BG Play review page (asked on ${asked}, written on ${wrote})`, from: 'review' } : { where: `Blunder Quiz (asked on ${asked}, written on ${wrote})` };
      res = await hiOne(q, R, { level: c.level, cmp: c.cmp, paint: () => {}, extra: { ...extra, h1: c.id },
        after: async (v) => {          // still this request, still open: else nothing is kept (the phone fell back, or cancelled)
          if (v.stopped || R.stop) return;
          let d = null; try { d = await paGet('_pa-req'); } catch (e) { d = null; }
          if (!d || d.id !== c.id || d.state !== 'open') { R.stop = true; R.step = 'Stopped'; }
        } });
    } catch (e) { R.lastErr = String((e && e.message) || e); res = 'failed'; }
    finally {
      H1R = null; PG.setBusy(false); PG.setX('pa', null);
      let d = null; try { d = await paGet('_pa-req'); } catch (e) { d = null; }
      if (d && d.id === c.id && (d.state === 'open' || d.state === 'stop')) { d.state = 'done'; d.res = res; if (res !== 'done') d.err = String(R.lastErr || 'it stopped'); paReqPut(d); }
      if (res === 'failed' && !R.stop) pxVeto('failed');        // (bg-anywhere: its one position failed here)
      rvRunEnd();                                               // BG Play's engine, if it was stopped for the run
      paint(); paPub();
    }
  }
  // while it runs (the clock, the poll, the listener): the phone's Stop or cancel (the listener's word at once, else the
  // document read every PA_CHECK), and the beat in the request about every H1_BEAT
  function h1RunCheck() {
    const R = H1R; if (!R || R.checking || R.stop) return;
    const P = PA.req;
    if (P && P.id === R.rq.id && P.state !== 'open') return h1Stop(R);
    if (Date.now() - R.chkAt < PA_CHECK && Date.now() - R.beatAt < H1_BEAT) return;
    R.chkAt = Date.now(); R.checking = true;
    paGet('_pa-req').then(async (d) => {
      if (!d || d.id !== R.rq.id || d.state !== 'open') return h1Stop(R);
      if (Date.now() - R.beatAt >= H1_BEAT && H1R === R) { R.beatAt = Date.now(); d.took = { ...(d.took || {}), beat: new Date().toISOString() }; await paReqPut(d); }
    }, () => {}).then(() => { R.checking = false; });
  }
  function h1Stop(R) { if (R.stop) return; R.stop = true; R.step = 'Stopped'; if (R.job) R.job.cancel(); }
  // ---- H3: a hidden computer reads the request itself at each tick while another device is about (its listener can be
  // minutes late): one read a tick; none on screen (the listener delivers it), none while it runs something, none when no
  // other device's status record is under 15 minutes old
  const h3Age = () => +window.BGP_H3_AGE || 15 * 60000;
  function h3Read() {
    if (!document.hidden || TARGET !== 'tile' || !Q.db || !paSole() || PA.run || PA.taking || MH.run || H1R || !window.PG || !PG.dev || PG.dev().mob) return;
    const me = paMe(), now = Date.now(); let L = []; try { L = PG.devs(); } catch (e) { L = []; }
    if (!me || !L.some((d) => d.id !== me && d.at && now - d.at < h3Age())) return;
    PA.h3 = (PA.h3 || 0) + 1;
    paGet('_pa-req').then((c) => {
      if (!c) return;
      paReqFromDb(c);
      if (c.kind === 'proactive-request' && c.to === me && c.state === 'open' && Date.now() - (Date.parse(c.at) || 0) < PA_REQ_AGE && !paSeen(c.id) && !PA.run && !H1R) paTake();
    }, () => {});
  }

  // ---- (hidden-check, 16 December 2026) An experiment, to be taken out by the hand-off module's step. The user's tests of
  // 16 December: a computer whose tile has been hidden for about 3.5 hours takes a request and then hangs; from the code,
  // on a new load of the tile's files (claude/xps14-diagnosis-log-2026-12-16.md). So that the answer needs no one at the
  // computer: every HC_EVERY a computer's working copy tries, each with a time limit, a new load of a tile file (net), a
  // load of one it has loaded before (warm), a worker from a tile file loaded before (worker), a worker from text kept in memory (blob)
  // and, every second time, one short call to Claude (claude). Once the tile has been hidden for HC_HIGH minutes (and
  // again at twice that) it writes one High for itself, on the first position without one, and keeps the steps it
  // reached with their seconds. All of it is kept in qexp/_hc-<device id> (the newest 60 entries; the quiz ignores ids
  // that start with "_"). At most HC_HIGHS Highs and HC_DAYS days from its first run on a device.
  // window.BGP_HC_OFF (the tests' pages): none of it.
  const HC_EVERY = +window.BGP_HC_EVERY || 30 * 60000, HC_LIM = +window.BGP_HC_LIM || 10000, HC_HIGH = window.BGP_HC_HIGH != null ? +window.BGP_HC_HIGH : 210, HC_HIGHS = 4, HC_DAYS = 3;
  const HC = { at: 0, busy: false, k: 0, runs: null, hidAt: document.hidden ? Date.now() : 0, up: Date.now(), ev: [], tw: null, cb: new Map(), n: 0, echo: '', ws: [], highs: 0, kept0: false };
  let HCR = null;
  document.addEventListener('visibilitychange', () => { HC.hidAt = document.hidden ? Date.now() : 0; HC.highs = 0; });
  for (const e of ['freeze', 'resume']) document.addEventListener(e, () => { HC.ev = HC.ev.concat(e + ' ' + new Date().toISOString().slice(11, 19)).slice(-6); });
  const hcSt = () => { try { return JSON.parse(localStorage.getItem('bgp-hc') || 'null') || {}; } catch (e) { return {}; } };
  const hcSet = (o) => { try { localStorage.setItem('bgp-hc', JSON.stringify(o)); } catch (e) { /* storage off */ } };
  // TextWorker: the same Worker, under a name of its own for a worker made from text held in memory: it names no file of
  // the tile (tools/bgplay.py's check of the files the code starts reads "new Worker" followed by a file's name)
  const TextWorker = window.Worker;
  // a wait that needs no load and is not slowed in a hidden window: a worker made from text
  function hcWait(ms) {
    return new Promise((res) => {
      try {
        if (!HC.tw) {
          HC.echo = URL.createObjectURL(new Blob(['onmessage=(e)=>{const d=e.data||{};setTimeout(()=>postMessage(d.id||0),d.ms||0)}'], { type: 'text/javascript' }));
          HC.tw = new TextWorker(HC.echo); HC.tw.onmessage = (e) => { const f = HC.cb.get(e.data); HC.cb.delete(e.data); if (f) f(); };
        }
        const id = ++HC.n; HC.cb.set(id, res); HC.tw.postMessage({ id, ms });
      } catch (e) { later(res, ms); }
    });
  }
  // f()'s answer, "error: …" or "no answer", with the milliseconds it took
  function hcLim(f, ms) {
    const a = performance.now(); let p; try { p = Promise.resolve(f()); } catch (e) { p = Promise.reject(e); }
    return Promise.race([p.then((v) => String(v), (e) => 'error: ' + String((e && e.message) || e).slice(0, 60)), hcWait(ms).then(() => 'no answer')]).then((t) => `${t} ${Math.round(performance.now() - a)}ms`);
  }
  // a worker that answers one message (clock.js answers {t}; the text worker answers {id})
  const hcWorker = (mk) => new Promise((res, rej) => {
    const w = mk(); HC.ws.push(w);
    w.onmessage = () => res('ok'); w.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); rej(new Error('worker error')); };
    w.postMessage({ t: 1, id: 1, ms: 0 });
  });
  async function hcPut(r) {
    const me = PG.dev(), id = '_hc-' + String(me.id || 'x');
    if (!HC.runs) { let d = null; try { d = await paGet(id); } catch (e) { d = null; } HC.runs = d && Array.isArray(d.runs) ? d.runs : []; }
    HC.runs = HC.runs.concat(r).slice(-60);
    const doc = { v: 1, kind: 'hidden-check', id: String(me.id || ''), name: String(me.name || ''), ver: typeof VERSION === 'string' ? VERSION : '', app: (navigator.userAgent.match(/Claude\/[\d.]+/) || [''])[0], upd: Date.now(), runs: HC.runs };
    try { await Q.db.doc('qexp/' + id).set(JSON.parse(JSON.stringify(doc))); } catch (e) { /* the next entry carries it */ }
  }
  const hcBase = (t0) => ({ at: new Date(t0).toISOString(), hid: document.hidden ? 1 : 0, hidMin: HC.hidAt ? Math.round((t0 - HC.hidAt) / 60000) : 0, upMin: Math.round((t0 - HC.up) / 60000) });
  async function hcRun() {
    const t0 = Date.now(), r = hcBase(t0);
    for (const w of HC.ws.splice(0)) { try { w.terminate(); } catch (e) { /* gone */ } }
    r.net = await hcLim(() => fetch('review.html', { cache: 'no-store' }).then((x) => 'http ' + x.status), HC_LIM);
    r.warm = await hcLim(() => fetch('manifest.json').then((x) => 'http ' + x.status), HC_LIM);
    r.worker = await hcLim(() => hcWorker(() => new Worker('clock.js')), HC_LIM);
    r.blob = await hcLim(async () => { if (!HC.echo) await hcWait(0); return hcWorker(() => new TextWorker(HC.echo)); }, HC_LIM);
    if (HC.k % 2 === 0) r.claude = await hcLim(async () => {
      const f = window.claude && window.claude.use ? await window.claude.use('sample') : null; if (!f) return 'no sample';
      const x = await f('Reply with the one word OK.', { modelTier: 'default' }); return 'ok: ' + String((x && x.text) || '').trim().slice(0, 12);
    }, 60000);
    r.kept = typeof RV_SRC !== 'undefined' && RV_SRC ? 1 : 0;
    if (HC.ev.length) r.ev = HC.ev.join(', ');
    HC.k++;
    return hcPut(r);
  }
  async function hcHigh() {
    const t0 = Date.now(), r = hcBase(t0), q = paTodo()[0];
    r.kept = typeof RV_SRC !== 'undefined' && RV_SRC ? 1 : 0;
    if (!q) { r.high = 'no position without a High'; return hcPut(r); }
    const R = HCR = { tq: t0, step: '', job: null, stop: false, lastErr: '' }, trail = []; let last = '';
    r.q = q.id; PG.setBusy(true); paPub();
    try {
      r.high = await hiOne(q, R, { paint: () => { if (R.step && R.step !== last) { last = R.step; if (trail.length < 40) trail.push(`${Math.round((Date.now() - t0) / 1000)}s ${last.slice(0, 70)}`); } }, extra: { batch: 'hidden-check' } });
      if (r.high !== 'done') r.err = String(R.lastErr || '');
    } catch (e) { r.high = 'error'; r.err = String((e && e.message) || e).slice(0, 80); }
    finally { HCR = null; PG.setBusy(false); rvRunEnd(); paPub(); }
    r.trail = trail; r.secs = Math.round((Date.now() - t0) / 1000);
    return hcPut(r);
  }
  function hcTick() {
    if (window.BGP_HC_OFF || TARGET !== 'tile' || !Q.db || !Q.xAll || HC.busy || !window.PG || !PG.dev || PG.dev().mob || typeof bgAny !== 'function' || !bgAny() || !paSole()) return;
    const s = hcSt(), now = Date.now();
    if (!s.t0) { s.t0 = now; s.highs = 0; hcSet(s); }
    if (now - s.t0 > HC_DAYS * 864e5) return;
    if (!HC.kept0 && typeof rvSrc === 'function') { HC.kept0 = true; try { rvSrc().catch(() => {}); } catch (e) { /* at the first High */ } }
    const hidMin = HC.hidAt ? (now - HC.hidAt) / 60000 : 0;
    const high = HC_HIGH >= 0 && !!HC.hidAt && (s.highs || 0) < HC_HIGHS && HC.highs < 2 && hidMin >= HC_HIGH * (HC.highs + 1)
      && !PA.run && !MH.run && !H1R && !PA.taking && paLoaded() && +xSecs().high > 0 && !!ENG.weights && !(Q.cur && Q.cur.xrun) && typeof showReview === 'function';
    if (!high && now - HC.at < HC_EVERY) return;
    HC.busy = true;
    (async () => {
      try {
        if (high) { HC.highs++; s.highs = (s.highs || 0) + 1; hcSet(s); await hcHigh(); }
        else { HC.at = now; await hcRun(); }
      } catch (e) { /* the next tick */ } finally { HC.busy = false; }
    })();
  }

  // ------------------------------------------------------------- the morning quiz (U5, step 10, 11 December 2026)
  // The user's decisions of 10 December 2026 (claude/step10-cards-2026-12-10.md): a chip in the focus panel, next to On
  // Demand. Over the last WIN_N counted decisions, cut as Progress cuts them, your errors and blunders (the quiz's
  // questions) are grouped by the quiz's own theme rule and ranked by the equity they lost, Cube included. Among the 4
  // costliest themes, the theme of the day is the costliest not used in the last 3 morning quizzes (with k < 4 themes, the
  // last k-1); no Cube questions in two quizzes in a row, the fill included. 5 of its mistakes (largest first; not
  // mastered, not answered right today, at most 2 from one game), filled from the next themes when it has fewer. One
  // Claude call (the High writer's model, high effort) writes the lesson from the theme's "At the table" line (pa/rules.md
  // section 3) and its advice (morning-advice.json, the library researched on the web). One document, qexp/_morning. A
  // new one is due at the first 10 pm Central after the last was made and reviewed (its essay opened and its questions
  // answered once): the computer's open tile makes it on the clock, else the chip's first tap does.
  const MQ_PICKS = 5, MQ_TOP = 4, MQ_POS = 40, MQ_FRESH = 5 * 60000, MQ_HIST = 5, MQ_TZ = 'America/Chicago', MQ_HOUR = 22, MQ_NONE = 30 * 60000;
  const MQ_MODEL = { model: 'claude-opus-5-5', effort: 'high', modelTier: 'complex' };          // review.js DEEP_MODEL, at high effort
  // (step 7.4c, fix B) the check of the picks' theme: a cheaper tier than the essay's, review.js QUICK_MODEL's (the
  // platform's default model); up to MQ_CAND candidates checked beside the picks
  const MQ_CHK_MODEL = { modelTier: 'default' }, MQ_CAND = 5;
  const MQ = { doc: undefined, run: null, msg: '', busy: false, open: false, rules: '', advice: null, loading: null, ticking: false, noneAt: 0 };
  const MQ_RETRY = +window.BGP_MQ_RETRY || 5 * 60000;     // (bg-anywhere: a failed sample or sources load on the clock, tried again)
  // (bg-anywhere) the status record's x.mq: written only when it changes (PG.setX writes only a change)
  function mqX(why) { const w = why || null; if (w === (MQ.mqX || null)) return; MQ.mqX = w; try { PG.setX('mq', w); } catch (e) { /* no record */ } }
  const mqNow = () => (typeof window.BGP_MQ_NOW === 'function' ? +window.BGP_MQ_NOW() : Date.now());     // (tests: the clock)
  // 10 pm in Chicago, daylight saving included, from the platform's time zones (Intl), not a fixed offset
  const mqFmt = (() => { try { return new Intl.DateTimeFormat('en-US', { timeZone: MQ_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (e) { return null; } })();
  const mqParts = (t) => {
    const o = {}, d = new Date(t);
    if (!mqFmt) return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() };     // (no time zones here: the device's own)
    for (const p of mqFmt.formatToParts(d)) if (p.type !== 'literal') o[p.type] = +p.value;
    return o;
  };
  const mqOff = (t) => { const p = mqParts(t); return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(t / 1000) * 1000; };
  const mqAt = (y, m, d) => { const wall = Date.UTC(y, m - 1, d, MQ_HOUR); return wall - mqOff(wall - mqOff(wall)); };
  // the first 10 pm Central strictly after t
  function mqNext(t) {
    const p = mqParts(t); let c = mqAt(p.year, p.month, p.day);
    if (c <= t) { const n = new Date(Date.UTC(p.year, p.month - 1, p.day + 1)); c = mqAt(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate()); }
    return c;
  }
  // when the next one is due: never while this one is unreviewed (or not done)
  const mqDue = (d) => (d && d.state === 'done' && d.reviewed ? mqNext(Math.max(+d.at || 0, +d.reviewed || 0)) : Infinity);
  // The window: Progress's records in its order (by date), their counted decisions, the last WIN_N (Progress's constant).
  function mqWindow() {
    const recs = window.PG && PG.recs ? PG.recs() : [], N = (window.PG && PG.WIN_N) || 0, ds = [];
    for (const r of recs) for (const d of r.decs || []) if (d.n) ds.push([r, d]);
    const w = N > 0 ? ds.slice(-N) : [];
    return { n: w.length, from: w.length ? w[0][0].at : '', to: w.length ? w[w.length - 1][0].at : '', lost: w.reduce((a, [, d]) => a + Math.max(0, +d.c || 0), 0),
      ids: new Set(w.map(([r, d]) => `p-${r.id}-${d.t}${d.k}`)) };
  }
  // The theme of the day. rank: the themes with mistakes, costliest first; hist: the last morning quizzes, newest first.
  function mqTheme(rank, hist) {
    const skip = !!(hist[0] && hist[0].cube), L = rank.filter((t) => !(skip && t === 'cube')), top = L.slice(0, MQ_TOP), k = top.length;
    if (!k) return { theme: '', skip };
    const used = new Set(hist.slice(0, Math.min(MQ_TOP - 1, k - 1)).map((h) => h.theme));
    return { theme: top.find((t) => !used.has(t)) || top[0], skip };
  }
  // The plan: the window, the sums by theme, the ranking, the theme of the day, the picks and the fill.
  function mqPlan(hist = []) {
    const W = mqWindow(), qs = questions().filter((q) => W.ids.has(q.id)), sums = {}, by = {};
    for (const q of qs) { const th = themeOf(q); sums[th] = (sums[th] || 0) + Math.max(0, q.c); (by[th] = by[th] || []).push(q); }
    const all = Object.keys(sums).sort((a, b) => sums[b] - sums[a] || (a < b ? -1 : 1));
    const rank = all.filter((t) => t !== 'other');           // Other is no theme: no advice, no "At the table" line
    const T = mqTheme(rank, hist);
    const P = { window: { n: W.n, from: W.from, to: W.to }, lost: W.lost, ids: qs.map((q) => q.id), sums, all, rank, theme: T.theme, skip: T.skip, picks: [], fill: [], by };
    if (!T.theme) return P;
    const S = mqSelect(P, MQ_PICKS);
    P.picks = S.picks; P.fill = S.fill;
    return P;
  }
  // The picks in mqPlan's order: the theme of the day's mistakes largest first, then the next themes in the ranking (the
  // fill); not mastered, not answered right today, at most 2 from one game. n: how many; skip(q, th) (fix B): left out.
  // Returns { picks, fill, of: id -> the theme it was taken under }.
  const mqThemes = (P) => [P.theme, ...P.rank.filter((t) => t !== P.theme && !(P.skip && t === 'cube'))];
  function mqSelect(P, n, skip) {
    const day = today(), per = {}, picks = [], fill = [], of = {};
    const ok = (q, th) => { if (skip && skip(q, th)) return false; if (retired(q.id)) return false; const s = stOf(q.id); if (s && s.lastDay === day && s.lastOk === true) return false; return (per[q.rec] || 0) < 2; };
    for (const th of mqThemes(P)) {
      if (picks.length >= n) break;
      const got = [];
      for (const q of (P.by[th] || []).slice().sort((a, b) => b.c - a.c || (a.id < b.id ? -1 : 1))) {
        if (picks.length >= n) break;
        if (!ok(q, th)) continue;
        per[q.rec] = (per[q.rec] || 0) + 1; picks.push(q.id); got.push(q.id); of[q.id] = th;
      }
      if (th !== P.theme && got.length) fill.push({ theme: th, ids: got });
    }
    return { picks, fill, of };
  }
  // (step 7.4c, fix B; claude/morning-pick-theme-bug-2026-12-14.md) one short Claude call before the essay checks that
  // each pick fits the theme it was taken under (a fill pick its own fill theme), with up to MQ_CAND candidates in the
  // order mqPlan would take them next; a misfit is swapped for the next candidate that fits, and when none is left the fill
  // from the next theme works as before (mqSelect again: the order of cost, 2 a game). Resolves to
  // { chk, swapped, chkSecs, chkModel } and changes P (picks, fill, bad: the misfits, left out of the essay's list). A
  // failed call, or one with no JSON: the picks stand and chk records why.
  function mqCheckPrompt(P, ids, of) {
    const byId = new Map(questions().map((q) => [q.id, q])), ths = [...new Set(ids.map((id) => of[id]))];
    return `You check the picks of a backgammon player's morning quiz (the BG Play tile) before its lesson is written.
The quiz files each mistake under a theme by a rough rule from the boards (what the best play does that the player's play didn't), which agrees with a careful reading about two times in three. For each position below, say whether the decision is really about the theme named on its line: would a lesson on that theme teach what the player got wrong here? If not, name the theme it fits.

# The themes to check against, with the project's habit for each ("At the table")
${ths.map((t) => `- ${t}: ${themeName(t)}. At the table: ${mqTable(t) || '(none)'}`).join('\n')}

# The theme keys you may answer with
${THEMES.map(([k, n]) => `${k} (${n})`).join(', ')}

# The positions
Each line: the id, the theme to check it against, then the position as BG Play's XGID (the side on roll is Blue, the player, for a checker play or a double; for a take decision White, who doubled, is on roll), the game, the turn, the roll, Blue's play, the best play and the engine's top 3.
${ids.map((id) => `- id ${id}; check against: ${themeName(of[id])} (${of[id]}). ${mqLine(byId.get(id)).replace(/^- /, '')}`).join('\n')}

# Answer
JSON only, one entry for every id above: {"<id>": {"fits": true}, "<id>": {"fits": false, "theme": "<key>"}}`;
  }
  async function mqCheck(P, sample) {
    const t0 = Date.now(), W = mqSelect(P, MQ_PICKS + MQ_CAND), ids = W.picks;       // the picks, then the candidates
    const out = { chk: null, swapped: [], chkSecs: 0, chkModel: MQ_CHK_MODEL.modelTier };
    let r = null, why = '';
    try { r = await sample(mqCheckPrompt(P, ids, W.of), { ...MQ_CHK_MODEL }); } catch (e) { why = String((e && e.message) || e || 'It stopped'); }
    out.chkSecs = Math.round((Date.now() - t0) / 1000);
    let J = null;
    if (!why) { const t = String((r && r.text) || ''), i = t.indexOf('{'), j = t.lastIndexOf('}'); try { J = i >= 0 && j > i ? JSON.parse(t.slice(i, j + 1)) : null; } catch (e) { J = null; } if (!J || typeof J !== 'object' || Array.isArray(J)) why = 'no JSON in the answer'; }
    if (why) { out.chk = { failed: why }; return out; }
    if (r && r.modelApplied) out.chkModel = String(r.modelApplied);
    const res = {}, bad = new Set();
    for (const id of ids) {
      const a = J[id]; if (!a || typeof a !== 'object') continue;                  // not answered: taken as it is
      const fits = a.fits !== false && a.fits !== 'no';
      res[id] = fits ? { fits: true, th: W.of[id] } : { fits: false, th: W.of[id], theme: THEMES.some((t) => t[0] === a.theme) ? a.theme : 'other' };
      if (!fits) bad.add(id);
    }
    out.chk = { res };
    if (bad.size) {
      // a misfit out; in the themes the check reached, only what it checked (the next candidate that fits); after them, the
      // fill as before (unchecked)
      const ths = mqThemes(P), last = Math.max(...ids.map((id) => ths.indexOf(W.of[id])));
      const S = mqSelect(P, MQ_PICKS, (q, th) => (W.of[q.id] ? bad.has(q.id) : ths.indexOf(th) <= last));
      out.swapped = P.picks.filter((id) => !S.picks.includes(id));
      P.picks = S.picks; P.fill = S.fill;
    }
    P.bad = bad;
    return out;
  }
  // The sources the essay is given: the themes' "At the table" lines (pa/rules.md, section 3) and the advice library.
  function mqLoad() {
    if (MQ.rules && MQ.advice) return Promise.resolve(true);
    if (MQ.loading) return MQ.loading;
    MQ.loading = Promise.all([fetch('pa/rules.md').then((r) => (r.ok ? r.text() : '')), fetch('morning-advice.json').then((r) => (r.ok ? r.json() : null))])
      .then(([t, a]) => { if (t) MQ.rules = t; if (a && Array.isArray(a.themes)) MQ.advice = a; return !!(MQ.rules && MQ.advice); }, () => false)
      .then((ok) => { MQ.loading = null; return ok; });
    return MQ.loading;
  }
  function mqTable(th) {
    const sec = String(MQ.rules || '').split(/\n## /).find((x) => x.startsWith('3.')) || '', head = `- **${themeName(th)}:**`;
    const line = sec.split('\n').find((l) => l.startsWith(head));
    return line ? line.slice(head.length).trim() : '';
  }
  const mqAdvice = (th) => ((MQ.advice && MQ.advice.themes) || []).find((t) => t.key === th) || null;
  // a kept Medium or High's "At the table" line
  function mqKeptLine(q) {
    const d = Q.xd.get(q.id) || Q.xl[q.id];
    if (!d || d.kind !== 'deeper' || !d.md) return '';
    const m = /^[\s>*-]*\**At the table:?\**:?\s*(.+)$/im.exec(xShownMd(d));
    return m ? m[1].replace(/\*\*/g, '').trim() : '';
  }
  function mqLine(q, mark) {
    const P = setup(q), opp = xOpp(q), M = q.k === 'M';
    const game = P.rules.type === 'match' ? `${P.rules.length}-point match against ${opp}, game ${q.g}, Blue ${P.score.me} White ${P.score.bot}${P.crawford ? ', Crawford' : ''}` : `cash game against ${opp}`;
    let h = `- ${mark ? `**[${mark}]** ` : ''}${q.x}; ${String(q.at || '').slice(0, 10)}, ${game}, turn ${q.t}; `;
    if (M) h += `roll ${P.dice[0]}-${P.dice[1]}; Blue played ${q.p}; the best play ${q.b || (q.top && q.top[0] ? q.top[0].m : '?')}${q.top && q.top.length ? `; the engine's top 3, best first: ${q.top.slice(0, 3).map((t) => t.m).join('; ')}` : ''}`;
    else h += P.take ? `cube decision: White ${P.cube.owner ? 'redoubled' : 'doubled'}; Blue chose ${q.p}; the best action ${q.b}` : `cube decision: Blue chose ${q.p}; the best action ${q.b}`;
    h += `; theme by the quiz's rule: ${themeName(themeOf(q))}.`;
    const k = mqKeptLine(q); if (k) h += ` Its kept analysis says "At the table: ${k}"`;
    return h;
  }
  function mqPrompt(P) {
    const th = P.theme, name = themeName(th), adv = mqAdvice(th), byId = new Map(questions().map((q) => [q.id, q]));
    const fillOf = new Map(); for (const f of P.fill) for (const id of f.ids) fillOf.set(id, f.theme);
    const mark = new Map(P.picks.map((id, i) => [id, fillOf.has(id) ? `Pick ${i + 1}, fill from ${themeName(fillOf.get(id))}` : `Pick ${i + 1}`]));
    // (step 7.4c) every mistake of the theme in the window, misfits found by the check left out (fix B), up to MQ_POS (change 2)
    const all = (P.by[th] || []).filter((q) => !(P.bad && P.bad.has(q.id))).sort((a, b) => b.c - a.c), own = all.slice(0, MQ_POS);
    const blun = (qs) => qs.filter((q) => q.c >= BLUN - 1e-9).length, nAll = P.all.reduce((a, t) => a + (P.by[t] || []).length, 0);
    const list = own.concat(P.picks.map((id) => byId.get(id)).filter((q) => q && !own.includes(q)));
    const srcs = adv && Array.isArray(adv.sources) ? adv.sources.filter((x) => x && /^https:\/\//.test(String(x.url || ''))) : [];
    const ranks = P.all.map((t, i) => { const qs = P.by[t] || [], bl = qs.filter((q) => q.c >= BLUN - 1e-9).length; return `${i + 1}. ${themeName(t)}${t === 'other' ? ' (no theme found)' : ''}: ${plural(qs.length, 'mistake')}, ${bl} of them blunders`; });
    const fills = P.fill.map((f) => `${plural(f.ids.length, 'pick')} from ${themeName(f.theme)} (${f.ids.map((id) => mark.get(id).split(',')[0]).join(', ')})`);
    return `You write the morning lesson of a backgammon player's Blunder Quiz (the BG Play tile), in markdown.

# The theme of the day: ${name}
Of the player's recent mistakes, this theme lost the most equity among those not used in the last few morning lessons. The quiz files each mistake under a theme by a rough rule from the boards (what the best play does that the player's play didn't), which agrees with a careful reading about two times in three: some positions below may belong under another theme.

## "At the table" for ${name} (the project's habit for this theme)
${mqTable(th) || '(none)'}

## Advice on ${name} (the project's library, researched on the web)
${adv ? adv.text : '(none)'}

## Its sources (the only ones you may name or link)
${srcs.length ? srcs.map((x) => `- [${String(x.title).replace(/[[\]]/g, '')}](${x.url}): ${x.author}${x.year ? `, ${x.year}` : ''}`).join('\n') : '(none)'}

# The player's last ${P.window.n} decisions (${String(P.window.from).slice(0, 10)} to ${String(P.window.to).slice(0, 10)}): errors and blunders by theme, ranked by the equity they lost
${ranks.join('\n')}

# The positions
Each line: the position as BG Play's XGID (the side on roll is Blue, the player, for a checker play or a double; for a take decision White, who doubled, is on roll), the game's date, the game, the turn, the roll, Blue's play, the best play and the engine's top 3. Marked **[Pick k]**: the ${plural(P.picks.length, 'question')} of today's quiz, which the player answers after reading this lesson. ${fills.length ? `Marked "fill": ${fills.join('; ')}, taken because ${name} had fewer than ${MQ_PICKS} questions left to give (not mastered, not answered right today, at most 2 from one game).` : ''} ${name}'s mistakes in the window: ${all.length} (${blun(all)} of them blunders), of the player's ${nAll} errors and blunders in the last ${P.window.n} decisions; ${all.length > own.length ? `the ${own.length} costliest are listed (the other ${all.length - own.length} are like them)` : 'all are listed'}, marked or not.
${list.map((q) => mqLine(q, mark.get(q.id))).join('\n')}

# Write the lesson
800 to 1,200 words of markdown, under three headings (##):
1. **The pattern**: the causes of these mistakes, as counts the player can follow without the boards: group ${name}'s ${all.length} mistakes by cause and write lines such as "x of your ${all.length} mistakes in this theme (z of them blunders) came from ...", then explain each cause in general terms; where it helps, set the theme against the whole window ("this theme holds ${all.length} of your ${nAll} errors and blunders in the last ${P.window.n} decisions"). Only counts you can make from the list above. No dates, turns, rolls, plays or roll counts in this section, and no single position; write "your" here as the player would ("your mistakes"), not the colours.
2. **How to judge it at the table**: how to judge this kind of decision during a game, as counts and checks a player can make, building on the "At the table" line and the advice above. Name the teacher behind each point and link the source as a markdown link, [title](address), using as many of the sources listed above as fit; at most one short phrase quoted from a source; no source or link that is not in that list. End the section with a short "Sources" list of the ones you used, as markdown links.
3. **Today's ${plural(P.picks.length, 'question')}**: one short line on each pick, in order, on what to look for, without giving away the best play.${fills.length ? ' Say which picks come from the fill, and from which theme.' : ''}
Rules:
- Counts of rolls only in sections 2 and 3 ("11 of Blue's 36 rolls"): no percentages, no equity or cost figures, no chances of winning or of a gammon, in figures or in words. Give only counts you can check on the boards given; never "every roll" unless it is 36 of 36.
- In sections 2 and 3, call the players by their checker colours, Blue and White; Blue is the player: add "(you)" at the first mention ("Blue (you)"), then the colour alone. Never a bare "you", "I" or "the opponent". Write rolls high die first (4-1, not 1-4).
- Who is on roll, every time: whenever a position is brought up, say who is on roll and what is being decided, by colour: "Blue (you) on roll with 6-1"; "Blue on roll, deciding whether to double"; "White has doubled; Blue to take or pass".
- Whose rolls, every time: every count names the side whose rolls they are and the turn they are rolled on: "White's 11 entering rolls on White's next turn"; "Blue's 27 hitting rolls this turn". Never a bare count such as "count the hitting rolls" or "11 rolls hit".
- The colours stay as given throughout: Blue is always the player and White the other side; never "you" alone for Blue, and never a colour whose side the reader has to guess.
- Bad: "Count the 11 rolls with a 5 that enter and hit." Good: "White has doubled and Blue must take or pass: on White's next turn, White's 11 rolls containing a 5 enter and hit."
- If some positions still look misfiled under ${name}, you may say so in one sentence at the end of section 3, not in "The pattern".
- Answer with the lesson only.`;
  }
  // the document: written by this page (the newest state at once), and as the listener has it
  function mqPut(d) {
    MQ.doc = JSON.parse(JSON.stringify(d)); mqPaint(); paint();
    const copy = JSON.parse(JSON.stringify(d));
    MQ.chain = (MQ.chain || Promise.resolve()).then(() => Q.db.doc('qexp/_morning').set(copy)).catch((e) => { Q.err = 'Saving the morning quiz: ' + (e.code || e.message || e); });
    return MQ.chain;
  }
  function mqFromDb(d) {
    const x = d && d.v === 1 && d.kind === 'morning' ? JSON.parse(JSON.stringify(d)) : null, c = MQ.doc;
    if (MQ.run && (!x || x.at !== MQ.run.at)) return;                                                  // this page's own, being written
    if (x && c && x.at === c.at && (+x.upd || 0) < (+c.upd || 0)) return;                              // an older copy of the same one
    MQ.doc = x;
    if (x && x.state === 'done' && MQ.open && !MQ.busy) mqMark(true); else mqPaint();
  }
  const mqPicked = (d) => (d && Array.isArray(d.picks) ? d.picks : []);
  const mqDone = (d, id) => { if (d.ans && d.ans[id]) return true; const s = stOf(id), t = s && Date.parse(s.last || ''); return !!(t && t >= +d.at); };
  // what the chip says
  function mqState() {
    const d = MQ.doc, now = mqNow();
    if (MQ.run) return 'being written here';
    if (d === undefined) return '…';
    if (!d) return 'new';
    if (d.state === 'making') return now - (+d.upd || 0) < MQ_FRESH ? `being written on ${(d.by && d.by.name) || 'another device'}` : 'new';
    if (d.state === 'failed') return 'failed: tap to try again';
    if (!d.opened) return 'new';
    if (!d.reviewed) return `${mqPicked(d).filter((id) => mqDone(d, id)).length} of ${mqPicked(d).length} answered`;
    return now >= mqDue(d) ? 'new' : 'next after 10 pm';
  }
  // The essay opened, an answer to one of the picks (here or on another device: the answers' own times): kept, and the
  // quiz reviewed once both are there. Read fresh first: another device may have written since.
  function mqMark(seen) {          // one at a time; calls meanwhile run once more after it
    MQ.want = MQ.want || { seen: false }; if (seen) MQ.want.seen = true;
    if (MQ.marking) return MQ.marking;
    return (MQ.marking = (async () => { while (MQ.want) { const w = MQ.want; MQ.want = null; await mqMark1(w.seen); } })().catch(() => {}).finally(() => { MQ.marking = null; }));
  }
  async function mqMark1(seen) {
    const d0 = MQ.doc; if (!Q.db || !d0 || d0.state !== 'done') return mqPaint();
    let d = null; try { d = await paGet('_morning'); } catch (e) { d = JSON.parse(JSON.stringify(d0)); }
    if (!d || d.at !== d0.at || d.state !== 'done') return mqPaint();
    if (MQ.doc && MQ.doc.at === d.at && (+MQ.doc.upd || 0) > (+d.upd || 0)) d = JSON.parse(JSON.stringify(MQ.doc));
    const ans = { ...(d.ans || {}) }; let ch = false;
    if (seen && !d.opened) { d.opened = mqNow(); ch = true; }
    for (const id of mqPicked(d)) if (!ans[id] && mqDone(d, id)) { ans[id] = Date.parse(stOf(id).last); ch = true; }
    d.ans = ans;
    if (!d.reviewed && d.opened && mqPicked(d).length && mqPicked(d).every((id) => ans[id])) { d.reviewed = mqNow(); ch = true; }
    if (ch) { d.upd = mqNow(); await mqPut(d); } else mqPaint();
  }
  function mqAnswer(id) { const d = MQ.doc; if (TARGET === 'tile' && d && d.state === 'done' && mqPicked(d).includes(id) && !(d.ans && d.ans[id])) mqMark(false); }
  // One morning quiz made: the plan, "making", one Claude call, then "done" (or "failed" with the reason). prev: the
  // document as just read; its history goes on.
  async function mqMake(src, prev) {
    if (MQ.run) return;
    MQ.msg = '';
    // (bg-anywhere, 12 December 2026) a failure says so in the status record (x.mq) and, on the clock, is tried again no
    // sooner than MQ_RETRY (it was every 15 s, with no record)
    const no = (why, msg) => { MQ.msg = msg; mqX(why); if (src === 'overnight') { MQ.failAt = Date.now() + MQ_RETRY; MQ.failWhy = why; } return mqPaint(); };
    let sample = null; try { sample = window.claude && (await window.claude.use('sample')); } catch (e) { sample = null; }
    if (!sample) { pxVeto('sample'); return no('sample', 'Claude can\'t be reached from here.'); }
    if (!(await mqLoad())) return no('sources', 'The lesson\'s sources (the themes\' lines and the advice) could not be loaded: try again.');
    if (MQ.run) return;
    const hist = prev && Array.isArray(prev.hist) ? prev.hist.slice(0, MQ_HIST) : [], P = mqPlan(hist);
    if (!P.picks.length) {
      MQ.noneAt = Date.now(); mqX('none');
      MQ.msg = P.ids.length ? `Nothing to quiz: every error and blunder in your last ${P.window.n} decisions is mastered or was answered right today.` : `Nothing to quiz: no errors or blunders in your last ${P.window.n} decisions.`;
      return mqPaint();
    }
    const me = PG.dev(), t0 = mqNow(), r3s = {}; for (const [k, v] of Object.entries(P.sums)) r3s[k] = r3(v);
    const base = { v: 1, kind: 'morning', at: t0, upd: t0, by: { id: String(me.id || ''), name: String(me.name || '') }, src, window: P.window, theme: P.theme, fill: P.fill,
      sums: r3s, md: '', picks: P.picks, opened: 0, ans: {}, reviewed: 0, hist };
    MQ.run = { at: t0, t0: Date.now(), src, step: 'check' }; MQ.failAt = 0; mqX(null);
    mqPut({ ...base, state: 'making' });
    // (step 7.4c, fix B) the picks' theme checked, misfits swapped; the essay is told the picks after the swap
    const K = await mqCheck(P, sample);
    Object.assign(base, { fill: P.fill, picks: P.picks, chk: K.chk, swapped: K.swapped, chkSecs: K.chkSecs, chkModel: K.chkModel });
    const prompt = mqPrompt(P);
    MQ.run.step = 'essay'; MQ.run.t1 = Date.now();
    let r = null, why = '';
    try { r = await sample(prompt, { ...MQ_MODEL }); if (!r || !String(r.text || '').trim()) why = 'Claude returned no text'; } catch (e) { why = e && e.code === 'not_granted' ? 'Claude isn\'t allowed here' : String((e && e.message) || e || 'It stopped'); if (e && e.code === 'not_granted') pxVeto('refused'); }
    const secs = Math.round((Date.now() - (MQ.run.t1 || MQ.run.t0)) / 1000); MQ.run = null;       // (the essay's own seconds; the check's are chkSecs)
    if (why) { await mqPut({ ...base, state: 'failed', why, secs, upd: mqNow() }); return; }
    const qk = new Map(questions().map((q) => [q.id, q.k])), cube = P.picks.some((id) => qk.get(id) !== 'M');
    await mqPut({ ...base, state: 'done', md: String(r.text), model: r.modelApplied || null, secs, upd: mqNow(), hist: [{ theme: P.theme, cube, at: t0 }, ...hist].slice(0, MQ_HIST) });
    if (MQ.open) mqMark(true);
    mhGo('made');                    // (U5+) the 5 Highs, as part of the routine
  }
  // The chip: the current one (with its state), or a new one when it is due, or "being written" on another device.
  function mqEl() { css(); let el = $('bqMq'); if (!el) { el = document.createElement('div'); el.id = 'bqMq'; el.className = 'bqod'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Morning quiz'); document.body.appendChild(el); } return el; }
  async function mqOpen() {
    const el = mqEl(); MQ.open = true; MQ.msg = ''; el.classList.add('open');
    if (!MQ.ptick) MQ.ptick = setInterval(() => { const d = MQ.doc; if (MQ.run || MH.run || (d && d.state === 'making')) mqPaint(); }, 1000);     // the time so far (it only paints)
    if (TARGET !== 'tile' || !Q.db) { MQ.msg = 'The morning quiz needs the tile and its database.'; return mqPaint(); }
    MQ.busy = true; mqPaint();
    let d; try { d = await paGet('_morning'); } catch (e) { d = MQ.doc === undefined ? null : MQ.doc; }
    mqFromDb(d); MQ.busy = false; d = MQ.doc;
    if (MQ.run || !MQ.open) return mqPaint();
    const now = mqNow();
    if (d && d.state === 'making' && now - (+d.upd || 0) < MQ_FRESH) return mqPaint();          // being written elsewhere: the listener brings it
    if (!d || d.state !== 'done' || (d.reviewed && now >= mqDue(d))) return mqMake('tap', d);
    mqMark(true);
    mhGo('open');                    // (U5+) Highs missing, stale or failed: written now (or by a computer that is ready)
  }
  function mqClose() { MQ.open = false; clearInterval(MQ.ptick); MQ.ptick = 0; const el = $('bqMq'); if (el) el.classList.remove('open'); paint(); mhYield(); }
  // Start the 5 questions: the focus's morning flag, its own round
  function mqStart() {
    const d = MQ.doc; if (!d || d.state !== 'done' || !mqPicked(d).length) return;
    if (!Q.F) loadLocal();
    Q.F.mq = { key: String(d.at), ids: mqPicked(d).slice() }; saveF(); delete Q.sess[focusKey()]; saveSess();
    mqClose(); const ov = $('bqOv'); if (ov) ov.classList.remove('open');
    if (Q.open) next(true); else open();
    mhYield();
  }
  function mqLeave() { if (!Q.F) return; Q.F.mq = null; saveF(); mqPaint(); paint(); if (Q.open && !$('bqOv')?.classList.contains('open')) next(true); }
  // (step 7.4c, change 1) the essay with its third section, "Today's questions", folded in a closed <details> (no
  // spoilers before the questions); an essay without that heading is shown whole. Its state is kept across repaints.
  function mqMd(d) {
    const t = String(d.md || ''), m = /^##\s+Today['\u2019]s\b.*$/m.exec(t);
    if (!m) return md(t);
    if (MQ.qsAt !== d.at) { MQ.qsAt = d.at; MQ.qsOpen = false; }
    return md(t.slice(0, m.index)) + `<details id="bqMqQs" class="bqmqqs"${MQ.qsOpen ? ' open' : ''} ontoggle="BQ._mqQs(this.open)"><summary>Show today's questions (hints)</summary>${md(t.slice(m.index))}</details>`;
  }
  function mqPaint() {
    const el = $('bqMq'); if (!el || !el.classList.contains('open')) return;
    const d = MQ.doc, now = mqNow(), F = Q.F || DEF;
    let h = '<div class="bqodbox bqmq"><h3>Morning quiz</h3>';
    if (MQ.busy) h += '<p class="small muted">Looking for today\'s…</p>';
    else if (MQ.run) h += `<div class="status run" id="bqMqRun">Writing your morning lesson${MQ.run.step === 'check' ? ' (checking the picks\' theme)' : ''} · ${Math.round((Date.now() - MQ.run.t0) / 1000)} s</div><p class="small muted">One Claude call (Opus 5.5, high effort), usually 1 to 2 minutes. Keep this window open.</p>`;
    else if (d && d.state === 'making' && now - (+d.upd || 0) < MQ_FRESH) h += `<p class="status run" id="bqMqElse">Being written on ${esc((d.by && d.by.name) || 'another device')} · ${Math.max(0, Math.round((now - (+d.at || now)) / 1000))} s</p><p class="small muted">It appears here when it is done.</p>`;
    else if (MQ.msg) h += `<p class="small" id="bqMqMsg">${esc(MQ.msg)}</p>`;
    else if (d && d.state === 'failed') h += `<p class="small bad" id="bqMqFail">The morning lesson could not be written: ${esc(d.why || 'it stopped')}.</p>`;
    else if (d && d.state === 'done') {
      const n = mqPicked(d).length, k = mqPicked(d).filter((id) => mqDone(d, id)).length, fill = (d.fill || []).map((f) => `${f.ids.length} from ${themeName(f.theme)}`);
      h += `<div class="small muted" id="bqMqHead">Theme: <b>${esc(themeName(d.theme))}</b> · ${esc(stampWhen(new Date(+d.at).toISOString()))}${d.src === 'overnight' ? ` · written overnight on ${esc((d.by && d.by.name) || 'a computer')}` : ''} · ${plural(n, 'question')}${fill.length ? ` (${esc(fill.join(', '))}: the fill)` : ''} · ${k} of ${n} answered</div>`;
      const hl = mhLine(d); if (hl) h += `<div class="small${MH.run && MH.run.at === d.at ? ' status run' : ''}" id="bqMqHi">${esc(hl)}</div>`;      // (U5+)
      h += `<div class="bqx"><div class="md" id="bqMqMd">${mqMd(d)}</div></div>`;
      if (d.reviewed) h += `<p class="small good" id="bqMqNext">Reviewed. ${now >= mqDue(d) ? 'A new one can be made now: tap Morning quiz again.' : `The next one comes after 10 pm Central (${esc(stampWhen(new Date(mqDue(d)).toISOString()))}).`}</p>`;
    }
    const can = !MQ.busy && !MQ.run && d && d.state === 'done' && mqPicked(d).length;
    h += `<div class="row">${can ? btn(`Start the ${mqPicked(d).length} questions`, 'BQ.mqStart()', 'primary') : ''}${!MQ.busy && !MQ.run && d && d.state === 'failed' && !MQ.msg ? btn('Try again', 'BQ.mqOpen()', 'primary') : ''}${F.mq ? btn('Leave the morning round', 'BQ.mqLeave()') : ''}${btn('Close', 'BQ.mqClose()')}</div></div>`;
    el.innerHTML = h;
  }
  // The computer's open tile, on the clock (every 15 s, hidden too): a new one when it is due, if this copy is a
  // computer, the working copy, idle, and Claude has been used here before (paWhy's test).
  // (U5+) By the same tests, the Highs of a morning quiz left missing or stale (a tile closed midway) are resumed.
  // (bg-anywhere, 12 December 2026) On a device that never holds, whatever is on screen (no PG.quiet()); elsewhere as before.
  // While one is due and this copy doesn't make it, its status record's x.mq names the blocker: lock (not the working copy),
  // claude (never used here, or vetoed), sample, sources (mqMake), none (nothing to quiz), making (another device is),
  // phone; busy: a device that holds, not quiet (not in the spec's list). Cleared when it is made or not due.
  function mqTick() {
    if (TARGET !== 'tile' || !Q.db || !Q.xAll || !Q.loaded || MQ.run || MQ.ticking || !window.PG || !PG.dev) return;
    const d = MQ.doc;
    if (d && d.state === 'making' && mqNow() - (+d.upd || 0) < MQ_FRESH) { if (!d.by || d.by.id !== paMe()) mqX('making'); return; }
    if (!d || d.state !== 'done') return mqX(null);
    const due = !!d.reviewed && mqNow() >= mqDue(d), res = !due && mhWant(d);
    if (!due) mqX(null);
    if (!due && !res) return;
    if (!(PG._state && PG._state.loaded)) return;
    // (a veto for nothing from use('sample') doesn't hold the essay: its own retry, MQ_RETRY after a failed sample, does)
    const vw = (pxVetoOf() || {}).why, cl = +xSecs().high > 0 && !(vw && vw !== 'sample');
    const why = PG.dev().mob ? 'phone' : !paSole() ? 'lock' : !bgAny() && !(PG.quiet && PG.quiet()) ? 'busy' : !cl ? 'claude'
      : due && MQ.noneAt && Date.now() - MQ.noneAt < MQ_NONE ? 'none' : due && MQ.failAt && Date.now() < MQ.failAt ? MQ.failWhy || 'sample' : '';
    if (why) { if (due) mqX(why); return; }
    MQ.ticking = true;
    paGet('_morning').then((f) => { mqFromDb(f); const x = MQ.doc; if (x && x.state === 'done' && x.reviewed && mqNow() >= mqDue(x) && !MQ.run) return mqMake('overnight', x); if (res) mhGo('tick'); }, () => {})
      .finally(() => { MQ.ticking = false; });
  }

  // ------------------------------------------------------------- the morning quiz's 5 Highs (U5+, 11 December 2026)
  // The user: "The morning quiz should proactively generate high explanations for each of the 5 problems as part of its
  // routine. That will save considerable time when I'm using it. If a high exists, but is 'stale' (i.e. the rules of themes
  // for generating the explanations have changed since it was created) redo it." Once the essay is written (state done),
  // each pick without a current High gets one, one after another, as Proactive Analysis writes them (hiOne), with no usage
  // dialog and no end question. Current: a High by the current method (xHigh: a full review's section counts) whose stamp
  // does not say "Written before the tile's current rules" (stampLines' own test); a kept Medium does not count, and the
  // High replaces it (the newest replaces, as always). Who writes them: a computer copy itself (by a tap there, or on the
  // clock after the overnight making); a phone hands them to a computer that publishes px (qexp/_pa-req, the request
  // marked mq: the morning quiz's at), else writes them itself while the tile stays open; a hand-off refused, or not taken
  // within PA_ACCEPT, falls back to the phone. qexp/_morning keeps hi {id: 'done' | 'failed' | 'kept'} (kept: it had a
  // current High), hiBy (the device that wrote them) and hiRun {id, name, upd, rq, wait} (who writes them now, or was asked
  // to: wait): no other copy starts while it is fresh (read fresh before starting, as the making is guarded). A run cut
  // short (the tile closed) is resumed on the next computer tick, by the overnight making's tests, or at the next opening
  // of the morning overlay, which also tries the failed ones again. The Highs give way to the user: none is written while
  // the quiz's board is in front or a game is on, and one in hand then is stopped and written again afterwards.
  const MQ_HI_FRESH = +window.BGP_MQ_HI_FRESH || MQ_FRESH, MQ_HI_BEAT = +window.BGP_MQ_HI_BEAT || 60000, MQ_HI_WAIT = 5 * 60000;
  const MH = { run: null, rq: null, going: false, wait: 0, beat: 0, chain: null, stepping: false, fell: '' };
  const mhOff = () => !!window.BGP_MQ_NOHI;        // (tests: the earlier sections of tests/bg-play/morning.py)
  // a kept High written before the tile's current rules: mhStale and mhCur, beside xHigh (step 7.4c: one test with R1's)
  // The picks that need a High (need: their questions) and those that have a current one not yet marked (kept). Marked
  // done or kept: only when its High is now stale; failed: again only at an opening of the overlay.
  function mhList(d, again) {
    const byId = new Map(questions().map((q) => [q.id, q])), hi = (d && d.hi) || {}, need = [], kept = [];
    for (const id of mqPicked(d)) {
      const q = byId.get(id), h = hi[id]; if (!q) continue;
      if (h === 'done' || h === 'kept') { if (mhStale(q)) need.push(q); } else if (h === 'failed' && !again) continue;
      else if (mhCur(q)) kept.push(id); else need.push(q);
    }
    return { need, kept };
  }
  const mhFresh = (d) => { const r = d && d.hiRun; return !!(r && Date.now() - (+r.upd || 0) < MQ_HI_FRESH); };
  const mhOther = (d) => mhFresh(d) && (d.hiRun.id !== paMe() || !!d.hiRun.wait);     // another copy writes them, or was asked to
  const mhWant = (d) => !mhOff() && !MH.run && !MH.rq && !MH.going && !PA.run && Date.now() >= MH.wait && paLoaded() && d && d.state === 'done' && !mhOther(d) && mhList(d, false).need.length > 0;
  // qexp/_morning changed for the Highs: read fresh (another device's answers), this page's newer copy kept, then fn(d)
  // (false: nothing written); resolves to false when the morning quiz is no longer this one. One at a time.
  function mhPatch(at, fn) {
    return (MH.chain = (MH.chain || Promise.resolve()).then(async () => {
      await MQ.chain;
      let d = null; try { d = await paGet('_morning'); } catch (e) { d = MQ.doc ? JSON.parse(JSON.stringify(MQ.doc)) : null; }
      if (MQ.doc && d && MQ.doc.at === d.at && (+MQ.doc.upd || 0) > (+d.upd || 0)) d = JSON.parse(JSON.stringify(MQ.doc));
      if (!d || d.v !== 1 || d.kind !== 'morning' || d.at !== at || d.state !== 'done') return false;
      if (fn(d) === false) return false;
      d.upd = mqNow(); await mqPut(d); return true;
    }).catch(() => false));
  }
  const mhMark = (at, ids, v) => (ids.length ? mhPatch(at, (x) => { x.hi = { ...(x.hi || {}) }; for (const id of ids) x.hi[id] = v; }) : Promise.resolve(true));
  // this device can write them: the engine and Claude here
  async function mhCan() {
    if (!ENG.weights || typeof showReview !== 'function') return false;
    const ok = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false);
    if (!ok) { MH.wait = Date.now() + MQ_HI_WAIT; pxVeto('sample'); }
    return ok && !MH.run && !PA.run && !HCR;
  }
  // another Proactive Analysis request waits in qexp/_pa-req (one document): not overwritten
  const mhReqBusy = () => { const r = PA.req; return !!(r && r.state === 'open' && !r.mq && (Date.now() - (Date.parse(r.at) || 0) < PA_REQ_AGE || (r.one && h1Busy(r)))); };     // (step 8, H1: one still being written too)
  // The Highs of the morning quiz now in qexp/_morning, if any is needed: how is 'made' (its essay just written here),
  // 'open' (the overlay opened: the failed ones again too) or 'tick' (a computer's clock).
  async function mhGo(how) {
    mhRqStep();                                                 // (a hand-off of this device's that has ended is dropped first)
    if (mhOff() || TARGET !== 'tile' || !Q.db || MH.run || MH.rq || MH.going || MH.stepping || PA.run || !paLoaded() || !window.PG || !PG.dev || !paSole()) return;
    MH.going = true;
    try {
      await MQ.chain;                                           // (the essay's own write first)
      let d = null; try { d = await paGet('_morning'); } catch (e) { d = null; }
      if (d) mqFromDb(d);
      d = MQ.doc; if (!d || d.state !== 'done' || MH.run || MH.rq) return;
      const L = mhList(d, how === 'open');
      if (L.kept.length) await mhMark(d.at, L.kept, 'kept');
      if (!L.need.length || mhOther(MQ.doc)) return;            // nothing to write, or another copy writes them
      if (PG.dev().mob) {                                       // a phone: a computer that is ready writes them
        const ons = paOns(), to = ons.length ? paBest(ons) || ons[0].id : '';
        if (to && !mhReqBusy()) return mhSend(d, L.need, ons.find((o) => o.id === to));
      }
      if (await mhCan()) mhStart(L.need, { at: d.at });          // (not awaited: MH.run says it runs)
    } finally { MH.going = false; }
  }
  // The run here: the start marked (hiRun, hiBy), then one High after another; the morning record after each.
  // o: at (the morning quiz's), rq (a request taken from a phone), claim (a request id whose wait mark it may take over).
  function mhStart(list, o) { if (!MH.run && !PA.run && paSole()) return mhRun(list, o); }
  async function mhRun(list, o) {
    const me = PG.dev(), myId = String(me.id || ''), rq = o.rq || null, claim = o.claim || (rq && rq.id) || '';
    const R = MH.run = { at: o.at, list, i: 0, q: null, step: '', job: null, stop: false, pause: false, idle: false, rq, t0: Date.now(), tq: 0, hi: {}, why: {} };
    const ok = await mhPatch(o.at, (x) => {
      const r = x.hiRun;
      if (mhOther(x) && !(claim && r.rq === claim && (r.wait || r.id === myId))) return false;
      x.hi = { ...(x.hi || {}) }; x.hiBy = String(me.name || ''); x.hiRun = { id: myId, name: String(me.name || ''), upd: Date.now(), ...(claim ? { rq: claim } : {}) };
    });
    if (!ok || MH.run !== R) { if (MH.run === R) MH.run = null; return; }
    MH.beat = Date.now();
    if (rq) PG.setBusy(true);
    mqPaint(); paint(); paPub();
    try {
      for (const q of list) {
        if (R.stop) break;
        R.q = q; let res = '';
        for (;;) {
          await mhIdle(R);
          // read fresh: still this morning quiz, still this copy's to write (another may have taken over)
          let d = null; try { d = await paGet('_morning'); } catch (e) { d = MQ.doc; }
          if (!d || d.at !== R.at || d.state !== 'done' || (d.hiRun && d.hiRun.id !== myId && mhFresh(d))) { R.stop = true; break; }
          R.tq = Date.now(); R.step = 'Starting…'; mqPaint();
          await xReread(q);                                     // a High made meanwhile (by hand, or another device)
          if (mhCur(q)) { res = 'kept'; break; }
          res = await hiOne(q, R, { paint: mqPaint, extra: { mq: R.at, where: 'Blunder Quiz (morning quiz)' } });
          if (res !== 'stopped' || !R.pause || R.stop) break;
          R.pause = false;                                      // it gave way to the user: written again afterwards
        }
        if (R.stop || res === 'stopped') break;
        R.i++;                                                  // one failure does not stop the others
        R.hi[q.id] = res;          // (every result of this run is written again each time: a write from a stale read can't lose one)
        if (res === 'failed') R.why[q.id] = R.lastErr || 'failed'; else delete R.why[q.id];     // (bg-anywhere: hiWhy, why each failed)
        await mhPatch(R.at, (x) => { x.hi = { ...(x.hi || {}), ...R.hi }; mhWhy(x, R); if (x.hiRun && x.hiRun.id === myId) x.hiRun.upd = Date.now(); });
        MH.beat = Date.now(); mqPaint(); paint();
      }
    } catch (e) { R.err = String((e && e.message) || e); }
    finally {
      MH.run = null;
      await mhPatch(R.at, (x) => {
        const mine = !!(x.hiRun && x.hiRun.id === myId), miss = Object.keys(R.hi).filter((id) => !(x.hi && x.hi[id]));
        if (!mine && !miss.length) return false;
        x.hi = { ...(x.hi || {}) }; for (const id of mine ? Object.keys(R.hi) : miss) x.hi[id] = R.hi[id];
        mhWhy(x, R);
        if (mine) delete x.hiRun;
      });
      const rs = Object.values(R.hi); if (!R.stop && rs.length && rs.every((v) => v === 'failed')) pxVeto('failed');     // (bg-anywhere)
      if (rq) {
        PG.setBusy(false);
        paGet('_pa-req').then((c) => { if (c && c.id === rq.id && c.state === 'open') { c.state = 'done'; paReqPut(c); } }, () => {});
      }
      rvRunEnd();                                               // BG Play's engine, if it was stopped since the first High
      mqPaint(); paint(); paPub();
    }
  }
  // (bg-anywhere, 12 December 2026) qexp/_morning's hiWhy {id: text} beside hi: why each failed High failed; a High done
  // or kept since takes its id out
  function mhWhy(x, R) {
    const w = { ...(x.hiWhy || {}) };
    for (const [id, v] of Object.entries(R.hi)) { if (v === 'failed') w[id] = xWhyShort(R.why[id]); else delete w[id]; }
    if (Object.keys(w).length) x.hiWhy = w; else delete x.hiWhy;
  }
  // the user first: the quiz's board in front (not covered by the morning overlay or the focus panel), a game, a review
  // opened, an explanation asked for, a Proactive Analysis
  // (bg-anywhere, 12 December 2026) on a device that never holds the Highs no longer give way (they run on the background
  // page): only the other background runs (a Proactive Analysis, an H1 for a phone) come first
  const mhUser = () => (bgAny() ? !!(PA.run || H1R) : mhUserHold());
  const mhUserHold = () => !!((typeof gameActive === 'function' && gameActive()) || (Q.open && !MQ.open && !($('bqOv') && $('bqOv').classList.contains('open')))
    || PA.run || H1R || (Q.cur && Q.cur.xrun) || !!$('rvFrame'));     // (step 8, H1: a phone's Medium or High written here is the user's; bg-anywhere: the Highs' own page is #rvFrameBg)
  async function mhIdle(R) {
    while (!R.stop && mhUser()) { if (!R.idle) { R.idle = true; mqPaint(); paint(); } await new Promise((res) => later(res, 1000)); }
    if (R.idle) { R.idle = false; mqPaint(); paint(); }
  }
  // the High in hand stopped when the user comes first (the engine back for the quiz at once)
  function mhYield() { if (mhUser()) mhPause(); }
  // (bg-anywhere) the same stop, asked for by a Proactive Analysis starting here (paRun)
  function mhPause() {
    const R = MH.run; if (!R || !R.job || R.pause) return;
    R.pause = true; R.step = 'Waiting while the quiz or a game is open'; R.job.cancel(); poolBack(false); mqPaint();
  }
  // ---- a phone hands them to a computer that is ready
  // (the record's mark first: the computer that takes the request finds it there, and its own start is never overwritten)
  async function mhSend(d, need, on) {
    const me = PG.dev(), id = 'rq-' + Date.now().toString(36);
    const ok = await mhPatch(d.at, (x) => { if (mhOther(x)) return false; x.hi = { ...(x.hi || {}) }; x.hiRun = { id: on.id, name: on.name || '', upd: Date.now(), rq: id, wait: 1 }; });
    if (!ok || MH.run || MH.rq) return;
    const at = new Date().toISOString();
    const rq = { v: 1, kind: 'proactive-request', id, at, upd: at, from: me.id, fromName: me.name || '', to: on.id, toName: on.name || '',
      ids: need.map((q) => q.id), w0: 0, allow: 0, per: 0, state: 'open', mq: d.at };
    MH.rq = { id, at: d.at, t: Date.now(), to: on.id, toName: on.name || '' }; MH.fell = '';
    paReqPut(rq); PG.setX('pa', { req: id, to: on.id });
    mqPaint(); paint();
  }
  // where the hand-off stands (the clock, the poll): taken (the computer's hiRun names it), refused (its x.pa.no), or not
  // taken within PA_ACCEPT: then the phone writes them itself
  function mhRqStep() {
    if (mhOff() || !Q.db) return;
    const me = paMe(), d = MQ.doc, P = PA.req;
    if (!MH.rq && !MH.run && P && P.mq && me && P.from === me && P.state === 'open' && d && d.at === P.mq) MH.rq = { id: P.id, at: P.mq, t: Date.parse(P.at) || Date.now(), to: P.to, toName: P.toName || '' };     // (after a reload)
    const H = MH.rq; if (!H || MH.stepping) return;
    if (!d || d.at !== H.at || d.state !== 'done') return mhRqDrop();
    if (d.hiRun && d.hiRun.rq === H.id && !d.hiRun.wait) return mhRqDrop();      // taken: the computer writes them
    if ((P && P.id === H.id && P.state !== 'open') || !mhList(d, false).need.length) return mhRqDrop();      // finished (or cancelled)
    let dev = null; try { dev = PG.devs().find((x) => x.id === H.to) || null; } catch (e) { dev = null; }
    const no = !!(dev && dev.x && dev.x.pa && dev.x.pa.no === H.id);
    if (no || Date.now() - H.t >= PA_ACCEPT) mhFallback(no ? 'refused' : 'not taken');
  }
  function mhRqDrop() { if (!MH.rq) return; MH.rq = null; try { PG.setX('pa', null); } catch (e) { /* none */ } mqPaint(); paint(); }
  async function mhFallback(why) {
    const H = MH.rq; if (!H || MH.stepping) return;
    MH.stepping = true;
    try {
      let rq = null, d = null; try { [rq, d] = await Promise.all([paGet('_pa-req'), paGet('_morning')]); } catch (e) { /* as known here */ }
      if (d) mqFromDb(d);
      if (d && d.hiRun && d.hiRun.rq === H.id && !d.hiRun.wait) return mhRqDrop();     // taken meanwhile
      if (rq && rq.id === H.id && rq.state === 'open') { rq.state = 'cancelled'; await paReqPut(rq); }
      mhRqDrop(); MH.fell = why;
      d = MQ.doc; if (!d || d.at !== H.at || d.state !== 'done') return;
      const L = mhList(d, false);
      if (L.kept.length) await mhMark(d.at, L.kept, 'kept');
      if (L.need.length && await mhCan()) mhStart(L.need, { at: d.at, claim: H.id });
    } finally { MH.stepping = false; }
  }
  // ---- the computer that takes it (paTake, after its own tests: px, Claude, the records)
  async function mhTake(rq, list) {
    if (mhOff() || MH.run) return;
    let d = null; try { d = await paGet('_morning'); } catch (e) { d = null; }
    if (d) mqFromDb(d);
    if (!d || d.v !== 1 || d.kind !== 'morning' || d.at !== rq.mq || d.state !== 'done') return;
    if (mhOther(d) && d.hiRun.rq !== rq.id) return;             // another copy writes them already
    mhStart(list, { at: d.at, rq });
  }
  // the clock (every 15 s): the user first, the hand-off, and the run's sign of life in hiRun
  function mhTick() {
    if (mhOff()) return;
    mhYield(); mhRqStep();
    const R = MH.run, id = paMe();
    if (R && Date.now() - MH.beat >= MQ_HI_BEAT) { MH.beat = Date.now(); mhPatch(R.at, (x) => { if (!x.hiRun || x.hiRun.id !== id) return false; x.hiRun.upd = Date.now(); }); }
  }
  // what the chip and the overlay say
  function mhCount(d) {
    if (!d || d.state !== 'done' || !d.hi || typeof d.hi !== 'object') return null;
    const p = mqPicked(d); return { n: p.length, k: p.filter((id) => d.hi[id] === 'done' || d.hi[id] === 'kept').length, f: p.filter((id) => d.hi[id] === 'failed').length };
  }
  const mhChip = (d) => { const c = mhCount(d); return c ? `Highs: ${c.k} of ${c.n}` : ''; };
  function mhLine(d) {
    const c = mhCount(d); if (!c) return '';
    if (MH.run && MH.run.at === d.at) return `Writing the Highs: ${c.k} of ${c.n} · keep BG Play open${MH.run.idle ? ' (waiting while the quiz or a game is open)' : ''}`;
    if (MH.rq && MH.rq.at === d.at && !(mhFresh(d) && !d.hiRun.wait)) return `Highs: ${c.k} of ${c.n} · sent to ${MH.rq.toName || 'a computer'}, waiting for it to start`;
    if (mhFresh(d) && (d.hiRun.id !== paMe() || d.hiRun.wait)) return d.hiRun.wait ? `Highs: ${c.k} of ${c.n} · sent to ${d.hiRun.name || 'a computer'}, waiting for it to start` : `Writing the Highs on ${d.hiRun.name || 'another device'}: ${c.k} of ${c.n}`;
    return `Highs: ${c.k} of ${c.n}${c.f ? ` · ${c.f} failed` : ''}${d.hiBy ? ` · written on ${d.hiBy}` : ''}`;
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
        const seen = new Set(); let pa = null, rq = null, mq = null;
        for (const d of snap.docs) {
          if (String(d.id).startsWith('_')) { if (d.id === '_proactive') pa = d.data(); else if (d.id === '_pa-req') rq = d.data(); else if (d.id === '_morning') mq = d.data(); continue; }      // (_pa-req: 2026-12-01, evening; _morning: U5)
          const x = d.data(); seen.add(d.id); Q.xd.set(d.id, x && x.v === 1 ? x : Q.xl[d.id] || null); Q.xnodb.delete(d.id); Q.xd.delete('~' + d.id);
        }
        for (const q of questions()) if (!seen.has(q.id) && !(Q.xd.has(q.id) && Q.xd.get(q.id) === undefined)) { Q.xd.set(q.id, Q.xl[q.id] || null); Q.xnodb.delete(q.id); }
        Q.xAll = true; Q.xErr = false; paFromDb(pa); paReqFromDb(rq); mqFromDb(mq); xLoadFile(); paint();
        // a request: this device's own (where it stands), or one for this device (taken, or refused)
        const me = paMe(); if (PA.req && me && PA.req.from === me) paRqStep();
        mhRqStep();                     // (U5+) a hand-off of the morning quiz's Highs: taken, or ended
        h1RunCheck(); h1Step();         // (step 8, H1) a run here stopped by its phone; a phone's request taken, or ended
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
    if ($('bqMq') && $('bqMq').classList.contains('open')) { if (k === 'escape') mqClose(); return; }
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
  .bqfold .bqfoldbar { width: 100%; margin-top: 8px; } .bqfold.shut .bqfoldin { display: none; }
  .bqx .bqask textarea { width: 100%; box-sizing: border-box; margin-top: 8px; font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); }
  .bqx .bqans { margin-top: 10px; padding-top: 6px; border-top: 1px solid var(--line); }
  .bqx .bqsw { flex-wrap: nowrap; gap: 0; } .bqx .bqsw button { flex: 1 1 0; min-width: 0; white-space: normal; } .bqx .bqsw button.on { background: var(--accent); color: #fff; border-color: var(--accent); }
  .bqx .bqqp { margin-top: 10px; padding: 6px 8px; border: 1px dashed var(--line); border-radius: 8px; } .bqx .bqqpgame { margin-top: 10px; padding-top: 6px; border-top: 1px solid var(--line); }
  .bqodbox textarea#bqXsText { font: 12px/1.35 ui-monospace, monospace; height: 40vh; }
  .bqpa p { margin: 6px 0; } .bqpa .bqpaf { display: flex; flex-direction: column; gap: 3px; margin: 10px 0; font-size: 14px; }
  .bqpa input { font: inherit; font-size: 16px; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); width: 7em; box-sizing: border-box; }
  .bqpa .bqpan { display: flex; align-items: center; gap: 6px; } .bqpa .row { margin-top: 10px; } .bqpa .status.run { margin: 8px 0; min-height: 1.3em; }
  .bqparun { z-index: 29; background: rgba(0,0,0,.55); }
  .bqodbox.bqmq { width: min(760px, 100%); } .bqmq .bqx { margin-top: 6px; } .bqmqqs { margin-top: 8px; } .bqmqqs > summary { cursor: pointer; font-weight: 600; } .bqmq .row { margin-top: 10px; flex-wrap: wrap; }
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
  window.BQ = { init, setDb, refresh, restarted, open, exit, next, newRound, moveDone, check, cube, retry, reveal, skip, pick, xShowPlays, focus, focusClose, toggle, set, side, key,
    xFlaw, xFlawCopy, _flawNote: (v) => { if (Q.cur) Q.cur.flawNote = v; },
    // (SPEC C2) the working copy changed: a page that stepped down runs its once-a-visit check again if it comes back
    sole: () => { if (window.PG && PG.second && PG.second()) PA.checked = false; paint(); }, runElsewhere: () => { const o = paSecond() ? paOther() : null; return !!(o && o.dev === paDev()); },
    paOpen, paInput, paClose, paStart, paStop, paEndOpen, paEndSave, paEndSkip, paEndClose, tick, devs, paRqShow, paRqHide, paRqWait, paRqCancel, paRqStop, paRqLost, paRqHere, _paRqState: () => paRqState(), _paWhy: () => paWhy(), _paTyped: (v) => { if (PA.end) PA.end.typed = v; }, _PA: PA, _paCal: paCal, _paTodo: paTodo, _paOld: () => paOld(), _paTen: () => paTen(), paCopy10, _paSend: (ids, o, on) => { const m = new Map(questions().map((q) => [q.id, q])); return paSend(ids.map((id) => m.get(id)).filter(Boolean), o, on); }, _xHigh: xHigh,
    realGame, reviewGame, odOpen, odClose, odFind, odUse, odOff, odRecent, explain, xCancel, xRetry, xLevel, xCopy, xFold, xAsk, xAskOpen, _askDraft: xAskDraft, xQuizPlay, xSwitch, _xQp: () => xQp(Q.cur), _xid: (id, cmp) => xid({ id }, cmp), _xView: () => (Q.cur && Q.cur.q ? xViewOf(Q.cur) : null), _boardOf: boardOf, xSheetCopy, xSheetSelect, xSheetClose, keepFromReview, keptForReview,
    _stampLines: stampLines, _stampHtml: stampHtml, _stampEngine: stampEngine, _xStamp: xStamp,     // (2026-12-02) tests/regen
    mqOpen, mqClose, mqStart, mqLeave, _MQ: MQ, _mqQs: (v) => { MQ.qsOpen = !!v; }, _mqMd: (d) => mqMd(d), _mqCheck: (P, f) => mqCheck(P, f), _mqSelect: (P, n) => mqSelect(P, n), _mqPlan: mqPlan, _mqTheme: mqTheme, _mqWindow: mqWindow, _mqNext: mqNext, _mqDue: mqDue, _mqState: () => mqState(), _mqPrompt: (p) => mqPrompt(p),
    pxVeto, _pxVeto: () => pxVetoOf(), _hc: () => HC, _hcTick: hcTick,     // (hidden-check: tests)
        // (bg-anywhere, 12 December 2026: app.js rvClaude, and tests)
    h1Cancel, h1Review, _H1: () => H1, _H1R: () => H1R, _h1Fits: (id, cmp) => { const q = questions().find((x) => x.id === id); return q ? h1Fits(q, cmp || '') : null; },     // (step 8, H1) tests/h1
    _h1Want: (id, cmp, ask) => { const q = questions().find((x) => x.id === id); return q ? h1Want(q, cmp || '', ask || '') : null; }, _h3: () => PA.h3 || 0, _paint: () => paint(),
    _hiOne: (id, on) => { const q = questions().find((x) => x.id === id); return q ? hiOne(q, { tq: Date.now() }, { paint: () => {}, ...(on || {}) }) : Promise.resolve('no'); },
    _MH: MH, _mhCur: (id) => { const q = questions().find((x) => x.id === id); return q ? mhCur(q) : null; }, _mhStale: (id) => { const q = questions().find((x) => x.id === id); return q ? mhStale(q) : null; }, _mhGo: (h) => mhGo(h), _mhChip: () => mhChip(MQ.doc),     // (U5+) tests/morning
    get on() { return Q.open; }, _Q: Q, _show: (id) => { const q = questions().find((x) => x.id === id); if (q) show(q); }, _questions: questions, _pool: pool, _themeOf: themeOf, _payNowFits: payNowFits, _parseX: parseX, _setup: setup, _odCheck: odCheck, _odCompute: odCompute, _shots: shots, _xOf: xOf, _revOf: revOf, _xkey: xkey, _gkey: gkey, _XR: XR };
})();
