// quiz.js: the Blunder Quiz inside the BG Play tile (the user's request, 2026-11-27). The positions where you
// blundered (0.080 or more; errors from 0.020 when chosen) in the games Progress tracks and in the earlier reviews,
// played again on BG Play's own board: you move as in a game (or Double / No double, Take / Pass). Within 0.020 of
// the best: the right answer and the top plays' ranking; otherwise "a mistake", with Retry or Show answer. A position
// leaves the quiz once it has been answered right at the first attempt on 3 different days. Filters: checker or cube,
// position type, cube error kind, theme, only last missed, and On Demand (a description Claude turns into a filter),
// as in the Opening Quiz. Rounds go through the chosen positions without repeats. After the answer, Explain (the user's
// request, 2026-11-28) shows the position's section of its full game review when the game was reviewed, else runs the
// review page's Go deeper (Claude Opus 5.6 at high effort) once and keeps it for later passes; Copy data for Max effort
// is the analyzer's own text for a new chat in the project. Read the position first (24 December 2026, a switch in the focus
// panel): the kind of position and the favourite asked before the roll is shown. Exposes window.BQ.
(function () {
  'use strict';
  const V = 1, OK = 0.020, BLUN = 0.080, DAYS = 3, KF = 'bq-focus', KS = 'bq-sess', KT = 'bq-th3', KC = 'bq-st', KX = 'bq-x', KR = 'bq-read';
  const THEMES = [['hitting', 'Hitting'], ['attack', 'Attacking without a board'], ['blocking', 'Blocking and priming'], ['anchoring', 'Anchoring'],
    ['entering', 'Entering from the bar'], ['safety', 'Safety'], ['unhittable', 'Blots nothing can hit'], ['holding', 'Holding game'], ['paynow', 'Pay now or pay later'],
    ['backgame', 'Back games'], ['bearin', 'Bear-in, bear-off and races'], ['closing', 'Closing out'], ['gammon', 'Saving the gammon'], ['cube', 'Cube'], ['other', 'Other']];
  const DEF = { errors: false, kind: [], types: [], kinds: [], themes: [], wrong: false, od: false, odq: null, odh: [], mq: null };   // mq: the morning quiz's round {key, ids} (U5)
  const Q = { db: null, docs: new Map(), static: [], loaded: false, err: '', open: false, stash: null, cur: null, F: null, sess: {}, th: {}, stc: {}, qcache: null, od: null,
    xd: new Map(), xl: {}, xq: {}, xnodb: new Set(), xAll: false, xErr: false, xfresh: new Set(), can: undefined, ask: {}, fold: {}, rd: { on: false, keep: {}, card: null, all: false } };   // explanations: qexp/<id> as read (null: none; undefined: loading; xnodb: read before the
                                                 // database came), and a copy kept in the browser (xl, without the copy text)
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const band = (c) => { const v = r3(Math.max(0, c)); return v >= BLUN ? 'blunder' : v >= OK ? 'error' : v > 0 ? 'close' : 'best'; };
  const BANDCLS = { best: 'bq-best', close: 'bq-close', error: 'bq-error', blunder: 'bq-blunder' };
  const ARROW = { best: 'var(--arr-best)', close: 'var(--arr-close)', error: 'var(--arr-error)', blunder: 'var(--arr-blunder)' };      // the board's names, as in the review page
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const jget = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };
  const jset = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full: kept in memory */ } };
  const typeName = (k) => ((window.PG && PG.TYPES) || []).find((t) => t[0] === k)?.[1] || k || '';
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
  const recQ = (r, d) => ({ id: `p-${r.id}-${d.t}${d.k}`, src: r.src || 'tile', rec: r.id, at: r.at, opp: r.opp || '', type: r.type, len: r.len || 0, rules: r.rules,
    g: r.match ? r.match.n : 1, t: d.t, k: d.k, x: d.x, p: d.p, b: d.b, c: d.c, pt: d.pt || '', ck: d.ck || '', top: d.top || null, eq: d.eq || null, ro: d.ro ? (r.ro && r.ro.games) || 360 : 0, roc: d.ro ? (r.ro && r.ro.cube) || 432 : 0 });
  function questions() {
    const pdocs = window.PG && PG._state ? PG._state.docs : new Map();
    if (Q.qcache && Q.qcache.p === pdocs && Q.qcache.q === Q.docs && Q.qcache.s === Q.static) return Q.qcache.list;
    const out = [];
    for (const r of pdocs.values()) {
      if (!r || r.v !== 1 || !Array.isArray(r.decs)) continue;
      for (const d of r.decs) {
        if (!d.n || !(d.c >= OK - 1e-9) || !d.x) continue;
        out.push(recQ(r, d));
      }
    }
    // the earlier reviews' errors: the tile's quiz-reviews.json (rescored at 4-ply), and any written to the database
    const seen = new Set(), revs = Q.static.map((r) => [r.id, r]).concat([...Q.docs].filter(([, x]) => x && x.pos));
    for (const [id, x] of revs) {
      const p = x && x.pos; if (!p || !p.x || !(p.c >= OK - 1e-9) || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, src: p.src === 'pfp' ? 'pfp' : 'review', rec: null, at: p.at, opp: p.opp || '', type: p.type, len: p.len || 0, rules: p.rules, g: p.g || 1, t: p.t, k: p.k, x: p.x,
        p: p.p, b: p.b, c: p.c, pt: p.pt || '', ck: p.ck || '', th: p.th || '', ls: p.ls || '', rev: p.rev || '', top: p.top || null, eq: p.eq || null });
    }
    out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.t - b.t));
    Q.qcache = { p: pdocs, q: Q.docs, s: Q.static, list: out };
    return out;
  }

  // ------------------------------------------------------------- themes
  // The earlier reviews' errors carry Claude's theme; for the rest, a rough one from what the best play does that
  // yours didn't (a hit, a home or prime point, an anchor, fewer shots; or one of the two pays now where the other waits,
  // by the analyzer's pay now or pay later test), else from the position's type. Guesses are kept under KT ('bq-th3' since 27 December 2026: the one question).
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
    Q.th[q.id] = th; if (!Q.thAll) jset(KT, Q.th);
    return th;
  }
  // (29 December 2026) of many questions at once (the morning quiz takes them from all games): the browser's copy is written once
  function themesOf(qs) { if (qs.every((q) => q.th || Q.th[q.id])) return; Q.thAll = true; try { for (const q of qs) themeOf(q); } finally { Q.thAll = false; jset(KT, Q.th); } }

  // ------------------------------------------------------------- state: the 3 days, the rounds, the focus
  const stOf = (id) => { const d = Q.docs.get(id), a = d && d.st, b = Q.stc[id]; if (a && b) return (a.last || '') >= (b.last || '') ? a : b; return a || b || null; };
  const retired = (id) => { const s = stOf(id); return !!(s && s.days && s.days.length >= DAYS); };
  function saveSt(q, st) {
    st = JSON.parse(JSON.stringify(st)); Q.stc[q.id] = st; jset(KC, Q.stc);
    const cur = Q.docs.get(q.id) || {};
    const doc = cur.pos ? { ...cur, st } : { v: V, ref: q.rec || 'review', st }, rd = rdOf(q.id); if (rd) doc.rd = rd;
    const m = new Map(Q.docs); m.set(q.id, doc); Q.docs = m;
    if (Q.db) Promise.resolve().then(() => Q.db.doc('quiz/' + q.id).set(JSON.parse(JSON.stringify(doc)))).catch((e) => { Q.err = 'Saving your answers: ' + (e.code || e.message || e); });
  }
  function loadLocal() { Q.F = { ...DEF, ...jget(KF, {}) }; Q.sess = jget(KS, {}); Q.th = jget(KT, {}); try { localStorage.removeItem('bq-th'); localStorage.removeItem('bq-th2'); } catch (e) { /* none */ }   // the guesses made before the theme Pay now or pay later (S5), and those made by its first test: dropped once
    Q.stc = jget(KC, {}); Q.xl = jget(KX, {}); Q.rd = { ...Q.rd, on: false, at: '', keep: {}, card: null, ...jget(KR, {}) }; if (Q.rd.on && !Q.rd.at) Q.rd.at = RD_FIRST; }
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
    if (Q.cur && Q.cur.look && IB.back) return ibReturn();          // (the inbox) an opened explanation: back to where the user was
    xCancel();
    Q.open = false; S.game = Q.stash; Q.stash = null; Q.cur = null; S.ui.view = null;
    const ov = $('bqOv'); if (ov) ov.classList.remove('open');
    save(); renderAll(); drive();
  }
  // The next question of the round: one not yet shown in it, at random (the morning quiz's in its order); the round is over when every one has been.
  function next(fromOpen) {
    if (Q.cur && Q.cur.look && IB.back) return Q.cur.xrun ? toast('The explanation is still being written: wait for it, or Cancel') : ibReturn();
    if (Q.cur && Q.cur.xrun) return toast('The explanation is still being written: wait for it, or Cancel');
    const s = sess(), all = pool(), left = all.filter((q) => !s.shown.includes(q.id));
    if (!all.length) { Q.cur = { empty: true }; setBoard(null); return paint(); }
    if (!left.length) { Q.cur = { done: true, n: s.shown.filter((id) => all.some((q) => q.id === id)).length }; setBoard(null); return paint(); }
    const avoid = !fromOpen && Q.cur && Q.cur.q ? Q.cur.q.id : null;
    const pick = left.length > 1 ? left.filter((q) => q.id !== avoid) : left;
    const mq = Q.F.mq && Q.F.mq.ids; if (mq) return show(pick.slice().sort((a, b) => mq.indexOf(a.id) - mq.indexOf(b.id))[0]);
    show(pick[Math.floor(Math.random() * pick.length)]);
  }
  function newRound() { const k = focusKey(); delete Q.sess[k]; saveSess(); next(true); }
  function show(q, retryOf) {
    let P; try { P = setup(q); } catch (e) { toast('This position can\'t be read'); const s = sess(); s.shown.push(q.id); saveSess(); return next(); }
    if (IB.back) { IB.back = null; IB.ret = null; reviewAsideDrop(); ibRetDraw(); }      // (a question of the round: no way back to what an opened explanation covered)
    const s = sess(); if (!retryOf) { s.cur = q.id; saveSess(); }
    Q.cur = { q, P, base: baseOf(q, P), tries: [], state: 'ask', busy: false, sel: null };
    if (Q.rd.on) rdStart(Q.cur);
    warm(Q.cur); xLoadFile(); xGetP(q);
    setBoard(q, P); paint();
  }
  // the decision as BG Play's engine work takes it
  function baseOf(q, P) {
    const g = gOf(P.rules, P.score, P.crawford, P.cube, P.take ? 'bot' : 'me');
    return { k: q.k === 'M' ? 'M' : q.k, turn: q.t, board: P.take ? P.doubler.slice() : P.board.slice(), dice: P.dice ? P.dice.slice() : null, g, rules: P.rules,
      score: { me: P.score.me, bot: P.score.bot, crawford: P.crawford }, cube: { ...P.cube } };
  }
  // The engine starts on the position while you think: the ranking at 4-ply, or the cube. After an engine restart (a
  // review opened and closed) the cancelled work starts again.
  function warm(C) {
    if (!C || !C.base || ENG.state !== 'ready') return;
    rdWarm(C);                                         // (the reading's own evaluation first)
    const base = C.base;
    if (C.q.k === 'M') { hidden(base, '_rk', null); hidden(base, '_rk', moveRank(base, 'hi')); }
    else { const c = cubeEval(base.board, ER_PLY, base.g, 'hi'); c.catch(() => {}); hidden(base, '_c', c); }
  }
  function restarted() { const C = Q.cur; if (C && C.q) { if (!(C.look && C.look.kept)) warm(C); if (C.busy) { C.busy = false; C.pending = null; } if (C.look) ibRank(C); paint(); } }
  // The quiz's game in S.game: your move with the dice, your turn before rolling, or their double to answer.
  function setBoard(q, P) {
    if (!Q.open) return;
    if (!q) { S.game = quizShell(); S.ui.view = null; return renderAll(); }      // no question: the starting position, no dice
    if (rdAsk(Q.cur)) { S.game = { ...quizShell(), id: 'quiz-' + q.id, rules: P.rules, score: { ...P.score }, crawford: P.crawford, board: P.board.slice(), cube: { ...P.cube } }; S.ui.view = null; return renderAll(); }      // the reading first: no dice, no double, no move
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
    const C = Q.cur; if (!C || !C.q || C.busy || C.state !== 'ask' || C.q.k !== 'M' || rdAsk(C)) return;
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
    const C = Q.cur; if (!C || !C.q || C.busy || C.state !== 'ask' || C.q.k === 'M' || rdAsk(C)) return;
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
  // (29 December 2026) a Medium or High of this card is done: its rollout can have given the decision another cost or best play, and the
  // record has followed (PG.rolls): the card takes them. No longer an error by it: the card stays as it was
  async function xAnew(C) {
    const m = /^p-(.+)-\d+[MRDTPB]$/.exec(C.q.id); if (!m || !window.PG || !PG.recNow || C.q.src === 'pfp') return; await PG.recNow(m[1]); Q.qcache = null;
    const q = questions().find((x) => x.id === C.q.id), of = (x) => JSON.stringify([x.c, x.b, x.ro, x.top, x.eq]); if (Q.cur !== C || !q || of(q) === of(C.q)) return;
    C.q = q; if (q.k !== 'M' && q.ro && q.eq && C.res) { const a = C.tries[C.tries.length - 1]; C.res = roCube(C, (a && a.k) || q.k); } if (q.k === 'M' && C.res) showPlays(C.tries.length ? C.tries.length - 1 : null); paint();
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
    saveSt(q, st); mqAnswer(q.id); if (Q.rd.card) rdKeepCard(null); if (Q.cur.rd) Q.cur.rd.open = null;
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
    const C = Q.cur; if (!C || !C.q || C.busy || C.state === 'right' || C.state === 'shown' || rdAsk(C)) return;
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
    const C = Q.cur; if (!C || C.q.k !== 'M') return; if (C.look && C.look.link) return ibRdBoard(C);
    const P = C.P, rows = rankRows(C), best = rows[0], arrows = [];
    let sel = C.sel != null ? rows.find((r) => r.name === C.sel) : i != null && C.tries[i] ? rows.find((r) => r.name === C.tries[i].name) : null;
    if (C.state === 'shown' || C.state === 'right') { if (best && (!sel || sel.name !== best.name)) arrows.push({ steps: best.steps, mine: true, colour: ARROW.best, before: P.board }); }
    if (sel) arrows.push({ steps: sel.steps, mine: true, colour: ARROW[band(sel.cost)], before: P.board });
    S.ui.view = { board: P.board.slice(), arrows, ...(C.look ? { dice: { roll: P.dice, mine: true } } : {}) };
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
    if (C.q.p) add(C.q.p, C.q.c).tags.push(C.look && C.look.kept ? 'explained' : 'in the game');
    rows.sort((a, b) => a.cost - b.cost);
    return rows;
  }

  // ------------------------------------------------------------- the panel
  function paint() { ibSoon(); if (Q.open) { const el = $('side'), put = $('bqXdraft') || el.querySelector('.bqjob') || h1Draft(h1Of(Q.cur && Q.cur.q)) ? drHold(el) : null; renderSide(); if (put) put(el); } const ov = $('bqOv'); if (ov && ov.classList.contains('open')) ov.innerHTML = focusHtml(); }
  const fmtDate = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); } catch (e) { return ''; } };
  function gameLine(q, P) {
    const opp = q.opp && !/^OpenSage-/.test(q.opp) ? q.opp : 'Open Sage';
    const g = P.rules.type === 'match' ? `${P.rules.length}-point match, game ${q.g} (you ${P.score.me}, ${esc(opp)} ${P.score.bot}${P.crawford ? ', Crawford' : ''})` : `Cash game vs ${esc(opp)}`;
    return `${g} · turn ${q.t} · ${esc(fmtDate(q.at))}${q.src === 'review' ? ' · from a review' : q.src === 'pfp' ? ' · played from a position' : ''}`;
  }
  function side() {
    const C = Q.cur; if (C && C.look) return C.look.link ? ibRdSide(C) : ibSide(C);
    const s = Q.F ? sess() : null, all = Q.F ? pool() : [];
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
    if (rdAsk(C)) return h + rdHtml(C);
    if (C.rd) h += rdGradeHtml(C);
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
    return h + `</table><div class="muted small">Tap a play to see it on the board (the best in green). ${String(C.res && C.res.src || '').startsWith('XG book') ? 'Costs from the XG opening book.' : C.res && C.res.note ? esc(C.res.note) : C.q.ro && C.q.top ? `Rolled out: ${C.q.ro} games a play, about XG Roller++ (a play not listed: 4-ply).` : 'Open Sage 4-ply.'}</div>`;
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
    return h + (tried ? `<div class="small muted">Your answer${C.tries.length > 1 ? 's' : ''}: ${esc(tried)}.</div>` : '') + tacoLine(C);
  }
  // The TACO ladder (shared/taco.js) under the cube's figures, so only once the answer is there: folded at each question, and as you leave it
  // while that one is on the card. Read for the side that doubles, the other side's checkers on a take; a position Open Sage was on roll in
  // (C.look.link.bot) has that side as its own.
  function tacoLine(C) {
    const P = C.P, side = P.take ? 'bot' : 'me', b = sideBoard(P, side), n = TACO.of(b, relCube(P.cube, side), P.rules.type === 'cash'); if (n < 0) return '';
    const who = (side === 'me') === !(C.look && C.look.link && C.look.link.bot) ? '' : xOpp(C.q);
    return TACO.html({ n, board: b, who, open: Q.lad === C, on: 'BQ.lad(this.open)', note: TACO.note(b, who) });
  }

  // ------------------------------------------------------------- Explain (the user's request, 2026-11-28)
  // The explanation of a position, in this order: its section of a full game review (written to qexp/<id> by a later
  // review, or copied from the earlier reviews into quiz-explain.json), then Claude's Go deeper analysis kept from an
  // earlier pass (qexp/<id>), else Go deeper is run now: the review page (the BG Position Analyzer's code) hidden for this
  // one position, with the project's deep pass on the device, then Claude Opus 5.6 at high effort and its fact-check.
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
    if (/^d-/.test(q.id)) return null;          // (a decision that is no question of the quiz: only its own analysis)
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
  // the other id's document of the decision (xAlt), read singly only while the whole collection has not been read
  const xGetAlt = (q, id = q.id) => { const a = xAlt(id); return a && !Q.xAll ? xGetP(q, a) : Promise.resolve(); };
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
    const d = xDoc(id);
    return d && d.md ? (d.kind === 'review' ? stampWas({ kind: 'review', at: (d.rev || {}).date, method: (d.rev || {}).method }) : stampWas(d)) : null;
  }
  // ---- (part C of the queue, 23 December 2026: "every Medium and High is sent", and kept) A decision's document: p-R-tk
  // (R the game's record, t the turn, k the decision's letter) for an error of yours of 0.020 or more, the quiz's own id,
  // also before its record is there; d-R-tk for every other decision of a review (Open Sage's, or yours that was right or
  // cost less). A cost can change (a rollout, a full review), so a decision can have been kept under one id and be looked
  // for under the other: both are looked at, and the newest is the decision's one analysis. The quiz, its counts,
  // Proactive Analysis, the statistics and the morning quiz go through the questions, so a d- document alone is none.
  const xAlt = (id) => { const m = /^([pd])-(.+-\d+[MRDTPB](?:~.+)?)$/.exec(String(id)); return m ? `${m[1] === 'p' ? 'd' : 'p'}-${m[2]}` : ''; };
  const dkey = (id) => String(id || '').replace(/^d-(?=.+-\d+[MRDTPB]$)/, 'p-');           // the decision, whichever id names it
  const xRaw = (id) => (id && (Q.xd.get(id) || Q.xl[id])) || null;
  function xDoc(id) {
    const a = xRaw(id), b = xRaw(xAlt(id)); if (!b || b.kind !== 'deeper' || !b.md || !xFresh(b.method)) return a;
    const old = !a || !a.md || (a.kind === 'deeper' && !xFresh(a.method)) || (a.kind === 'review' && !xFresh(a.rev && a.rev.method));
    return old || String(a.at || '') < String(b.at || '') ? b : a;
  }
  function xOld(q) {      // an explanation from before the current method exists for this position (it is made again)
    const d = xDoc(q.id), r = revOf(q);
    return !!((d && d.md && !xFresh(d.kind === 'review' ? d.rev && d.rev.method : d.method)) || (r && !xFresh(r.rev && r.rev.method)));
  }
  // id (step 8, flaw report 8): a quiz play's document (xid) holds only its own Medium or High; every reader that looks
  // a position up (Proactive, the focus panel, the morning quiz, hiOne, the review page) passes no id: the game's play
  function xOf(q, id = q.id) {
    const d = xDoc(id), mine = d && d.kind === 'deeper' && d.md && xFresh(d.method) ? { ...d, kind: 'deeper' } : null;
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
  // explanation is about the game's own decision, agrees with the quiz on the best play or action where the position is a
  // quiz question, and nothing better is stored: a full review's section stays, and a High is not replaced by a Medium.
  // Resolves to 'kept' ('kept here': a decision that is no question of the quiz, part C), or to the reason it was not.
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
  // A decision of a review in the shape of a question (part C), made from the review's item alone: its game's record may
  // not be here, or not be there yet. it: the item, which the run then takes as it is (xExec).
  function xItemQ(id, it, opp) {
    const m = /^[pd]-(.+)-(\d+)([MRDTPB])$/.exec(String(id)), g = it && it.game, M = m && m[3] === 'M', b26 = (b) => Array.isArray(b) && b.length === 26 && b.every(Number.isInteger);
    if (!m || !g || !it.cube || !b26(it.board) || !it.played || (M ? !Array.isArray(it.dice) || !b26(it.played.after) : !it.played.action)) throw new Error('its position did not come with it');
    const rules = g.type === 'match' ? { type: 'match', length: g.len } : { type: 'cash', jacoby: !!g.jacoby, beavers: !!g.beaver }, owned = !!it.cube.owner;
    const x = R.xgid(it.board, it.cube, M ? it.dice : null, rules, { mine: g.me, theirs: g.opp, crawford: !!g.crawford });          // (as progress.js xgidOf writes a record's)
    return { id, it, src: 'tile', rec: m[1], at: '', opp: opp || '', type: rules.type, len: rules.length || 0, rules, g: 1, t: +m[2], k: m[3], x: 'TPB'.includes(m[3]) ? x.replace(/^(XGID=[^:]*:[^:]*:[^:]*:[^:]*:)00:/, '$1D:') : x,
      p: M ? String(it.played.name || '') : { R: owned ? 'No redouble' : 'No double', D: owned ? 'Redouble' : 'Double', T: 'Take', P: 'Pass', B: 'Beaver' }[m[3]], b: '', c: +it.cost || 0, pt: '', ck: '', top: null, eq: null, ro: 0, roc: 0 };
  }
  // The decision of a review item: the quiz's question, or (part C) one made from the item: p- when it is an error of yours
  // whose record is not here yet, else d-. Else the reason there is none: another play than the game's. keep: an analysis
  // made on the review page is kept for a question only where the page and the quiz agree on the best play or action; one that rests
  // on a rollout always (r.rolled, 29 December 2026: every Medium and High is rolled out now, the record may still be at 4-ply; a job's is kept so too).
  // (29 December 2026) r.view 'cube': the cube decision before a roll, asked for from the roll; r.cmp: another play picked from the
  // list (r.playedB is the game's all the same); r.ask: a question. All three are about this decision, whatever is best.
  function xReviewQ(recs, it, r0, keep0) {
    const r = r0 && r0.view === 'cube' ? { ...r0, kind: 'checker', playedB: it && it.played && it.played.after } : r0, keep = keep0 && !(r && (r.view || r.cmp || r.ask));
    const [g, t, k] = String((it && it.id) || '').split(':'), rec = recs && recs[g], same = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);
    if (!rec || !r || r.kind !== (k === 'M' ? 'checker' : 'cube')) return 'no';
    const q = questions().find((x) => x.id === `p-${rec}-${t}${k}`);
    if (!q) {
      if (k === 'M' && !(it.played && same(it.played.after, r.playedB))) return 'another play';
      const here = !!(it.pf || (window.PG && PG._state && PG._state.docs.has(rec)));      // (pf: a decision of a position's game never has a record)
      try { return xItemQ(`${it.err && !here ? 'p' : 'd'}-${rec}-${t}${k}`, it, r.opp0); } catch (e) { return 'no'; }
    }
    const P = setup(q);
    if (q.k === 'M') {
      const mine = playOf(P, q.p), best = playOf(P, q.top && q.top[0] ? q.top[0].m : q.b);
      if (!mine || !same(mine.board, r.playedB)) return 'another play';
      if (!keep) return q;
      if (!r.rolled && (!best || !same(best.board, r.bestB))) return 'another best play';
    } else if (keep) {
      if (!r.rolled && String(q.b || '') !== String(('TPB'.includes(q.k) ? r.opp : r.you) || '')) return 'another action';
    }
    return q;
  }
  // qexp/<id> read again if it was first read before the database was connected
  const xLoad = (q, id = q.id) => { if (Q.db && Q.xnodb.has(id) && Q.xd.get(id) !== undefined) Q.xd.delete(id); return Promise.all([xLoadFile(), xGetP(q, id), xGetAlt(q, id), ansLoad(q)]); };
  async function keepFromReview(recs, it, r) {
    if (!r || !r.md || !XRANK[r.level]) return 'no';
    const q = xReviewQ(recs, it, r, true);
    if (typeof q === 'string') return q;
    const id = xref(q, r.ask ? {} : { cmp: r.cmp, cmpB: r.cmpB, view: r.view }), beside = id !== q.id, doc = () => ({ at: new Date().toISOString(), md: String(r.md), by: r.by || '', model: r.model || null, level: r.level, secs: Math.round(+r.secs || 0),
      timing: Array.isArray(r.timing) ? r.timing.map((x) => ({ n: String(x[0]), s: +x[1] || 0 })) : null, toolSecs: r.toolSecs || null, method: r.method || null, check: r.check || null, tools: r.tools || 0, rules: r.rules || TILE_RULES, engine: r.engine || null, where: 'BG Play review page' });
    if (r.ask) { ansPut(q.id, ansEntry({ ...doc(), at: r.at || new Date().toISOString() }, { q: r.ask, cmp: r.cmp, view: r.view })); return 'kept here'; }          // (29 December 2026) an answer: beside the decision
    await xLoad(q, id); const other = beside || /^d-/.test(q.id);          // (part C: no question of the quiz: kept without the copy text)
    const X = xOf(q, id);
    // New Medium or New High on the review page (r.replace: it was asked for over the kept analysis) replaces it, whatever
    // is kept (2026-12-02: the newest wins); otherwise a full review's section stays, and a High is not replaced by a Medium
    if (r.replace !== true && X.kind === 'review') return 'the full review is kept';
    if (r.replace !== true && X.kind === 'deeper' && (XRANK[X.level] || 2) > XRANK[r.level]) return 'a higher level is kept';
    const was = xWas(q, X, id);
    xSave(q, { kind: 'deeper', from: 'review', ...doc(), tier: r.tier || null, effort: r.level, title: r.title || '', copy: other ? '' : r.copy || '', dec: beside ? null : xDec(q, r),
      ...(beside ? { qid: q.id, ...(r.cmp ? { cmp: r.cmp, cmpKey: Array.isArray(r.cmpB) ? pkey(r.cmpB) : '' } : { view: r.view }) } : {}), ...(was ? { replaced: was } : {}) }, true, id);
    if (Q.cur && Q.cur.q && dkey(Q.cur.q.id) === dkey(q.id)) paint();
    return other ? 'kept here' : 'kept';
  }
  // The other way round (the user's rule, 2026-11-29: "if a high already exists in the database, reuse it in the review.
  // The high explanation should always be the same for a review, the blunder/error quiz, and in-tile runs"): what the
  // quiz would show for a review item's decision, for the review page to show instead of asking Claude again
  // (app.js BGP_RV.kept). The same sources in the same order as the quiz's own Explain (xOf): a full game review's
  // section, else the kept Medium or High, each by the current method only. Resolves to null when nothing is kept, or for
  // another play than the game's. (part C) also a decision that is no question of the quiz (quiz: false)
  async function keptForReview(recs, it, r) {
    const q = xReviewQ(recs, it, r);
    if (typeof q === 'string') return null;
    const id = xref(q, { cmp: r.cmp, cmpB: r.cmpB, view: r.view }); await xLoad(q, id);
    if (r.op === 'answers') return ansOf(q.id).filter((a) => a.view === (r.view || ''));          // (29 December 2026) the answers to questions about this decision (or the cube before it)
    const X = xOf(q, id);
    if (X.kind === 'review') {
      const v = X.rev || {};
      return { kind: 'review', md: String(X.md || ''), h: String(X.h || ''), n: X.n || 1, other: !!X.other,
        rev: { title: v.title || '', date: v.date || '', time: v.time || '', link: v.link || '', model: v.model || '', effort: v.effort || '', method: v.method || '', cm: !!v.cm, note: v.note || '' } };
    }
    if (X.kind === 'deeper') return { kind: 'deeper', md: String(X.md || ''), level: XRANK[X.level] ? X.level : 'high', by: X.by || '', method: X.method || '', check: X.check || null,
      secs: +X.secs || 0, timing: Array.isArray(X.timing) ? X.timing : null, toolSecs: X.toolSecs || null, tools: X.tools || 0, at: X.at || '', from: X.from === 'review' ? 'review' : 'quiz', quiz: id === q.id && !/^d-/.test(q.id),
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
    Promise.all([xLoadFile(), xGetP(C.q), xGetAlt(C.q), ansLoad(C.q), ...(qp ? [xGetP(C.q, qp.id), xGetAlt(C.q, qp.id)] : [])]).then(() => {
      if (Q.cur !== C || !C.xv) return;
      if (xOf(C.q).kind === 'none' && !Q.xq[C.q.id] && !C.xrun && !C.xerr && !C.xauto && !h1Of(C.q) && !h1Bad(C.q) && !qkOf({ one: C.q.id })) { C.xauto = true; xRun('quick'); } else paint();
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
  // ------------------------------------------------------------- the answers to typed questions (29 December 2026)
  // The user: every answer is kept, the newest 5 of a decision, whatever play or view they are about. They stand in a document of
  // their own beside the decision's, qexp/<id>~ans { v 1, kind 'answers', id, qid, ans { <key>: entry } }: in the decision's own a New
  // High, which is written whole, would wipe them, and two devices would overwrite each other. Written by merges, so two answers
  // at once are both kept; one beyond the newest 5, each by its own time, is set to null (two sixth ones at once drop the same oldest). An entry: q (the question), cmp (another play than the game's), view
  // ('cube': the cube decision before a roll), h1 (the job that wrote it), md, level and the stamp's facts; no copy text. The document's id
  // field has the ~, so the full review's query never returns it, and no reader of a decision's own document meets it. No play's
  // slug is 'ans' or 'cube' (a play's name has a digit).
  const ANS_MAX = 5, ansId = (id) => `${id}~ans`, ansIds = (id) => [ansId(id), ansId(xAlt(id))].filter((x) => x !== '~ans');
  const ansIn = (d) => (d && d.kind === 'answers' && d.ans ? Object.entries(d.ans).filter(([, a]) => a && a.md) : []);
  const ansOld = (a, b) => (String(a[1].at) < String(b[1].at) ? -1 : 1);
  // a decision's answers as they are shown, the oldest first
  function ansOf(id) {
    const m = new Map(); for (const k of ansIds(id)) for (const d of [Q.xl[k], Q.xd.get(k)]) for (const [n, a] of ansIn(d)) m.set(n, a);
    return [...m].sort(ansOld).slice(-ANS_MAX).map(([, a]) => a);
  }
  const ansBy = (d, rq) => { const e = ansIn(d).find(([, a]) => a.h1 === rq); return e ? e[1] : null; };          // the answer a job wrote
  // d: a Medium or High as kept (xDeeper, or the review page's); o: { q, cmp, view, h1 }
  const ansEntry = (d, o) => JSON.parse(JSON.stringify({ q: String(o.q), cmp: o.cmp || '', view: o.view || '', ...(o.h1 ? { h1: o.h1 } : {}), md: d.md, level: d.level, at: d.at, by: d.by || '', model: d.model || null, where: d.where || '', method: d.method || '', rules: d.rules || '',
    engine: d.engine || '', secs: d.secs || 0, timing: d.timing || null, toolSecs: d.toolSecs || null, tools: d.tools || 0, check: d.check || null }));
  // kept, and shown at once. Resolves to true once it is stored, else to the reason (this browser then keeps it: ansRest)
  function ansPut(id, e) {
    const k = ansId(id), key = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, blank = { v: 1, kind: 'answers', id: k, qid: id, ans: {} };
    const was = Q.xd.get(k); Q.xd.set(k, { ...(was && was.kind === 'answers' ? was : blank), ans: { ...((was && was.ans) || {}), [key]: e } }); if (Q.cur && Q.cur.q && dkey(Q.cur.q.id) === dkey(id)) paint();
    return (Q.ansLine = (Q.ansLine || Promise.resolve()).then(() => ansStore(id, key, e)).then(() => true, (x) => {
      const o = Q.xl[k] || blank; Q.xl[k] = { ...o, ans: { ...o.ans, [key]: e }, unsaved: true }; jset(KX, Q.xl); Q.err = 'Saving the answer: ' + ((x && (x.code || x.message)) || x); return xWhyShort((x && (x.code || x.message)) || x);
    }));
  }
  async function ansStore(id, key, e) {
    if (!Q.db) throw new Error('no database');
    const k = ansId(id), D = Q.db.doc('qexp/' + k);
    for (let n = 0; ; n++) {
      const a = await paGetF(k), L = [...ansIn(a.d).filter(([x]) => x !== key), [key, e]].sort(ansOld), ans = { [key]: e }; for (const [x] of L.slice(0, -ANS_MAX)) ans[x] = null;
      if (!ans[key]) return;                                // (stored late, and the newest 5 are all newer)
      if (a.d || !a.ok) {
        try { await (typeof D.update === 'function' ? D.update({ ans }) : D.set({ ...a.d, ans: { ...a.d.ans, ...ans } })); return; } catch (x) { if (!noDoc(x) || n >= 5) throw x; }
      }
      // none yet: made by one device alone (the lease); the other then finds it there
      const holder = `${paMe()}:${HQ.tok}:ans`; let got = null, lease = typeof D.acquire === 'function';
      if (lease) try { got = await D.acquire({ holder, ttlMs: 10000 }); } catch (x) { if (!x || x.code !== 'capability_removed') throw x; lease = false; }
      if (lease && !(got && got.acquired)) { if (n >= 5) throw new Error('another device was at it'); await new Promise((r) => later(r, 1500)); continue; }
      const b = await paGetF(k); if (b.d) continue; if (!b.ok) throw new Error('the database did not answer');
      await D.set({ v: 1, kind: 'answers', id: k, qid: id, ans: { [key]: e } });
      if (lease) { Promise.resolve().then(() => D.acquire({ holder, ttlMs: 1000 })).catch(() => {}); return; }
      await new Promise((r) => later(r, 1500)); const c = await paGetF(k); if (!c.ok || (c.d && c.d.ans && c.d.ans[key])) return; if (n >= 5) throw new Error('another device was at it');
    }
  }
  // the database is there (again): the answers this browser could not store
  function ansRest(k, d) {
    for (const [key, e] of ansIn(d)) Q.ansLine = (Q.ansLine || Promise.resolve()).then(() => ansStore(d.qid, key, e)).then(() => { const o = Q.xl[k]; if (o && o.ans) { delete o.ans[key]; if (!Object.keys(o.ans).length) delete Q.xl[k]; jset(KX, Q.xl); } }).catch(() => {});
  }
  // read for a card or a review whose collection has not been read whole yet
  const ansLoad = (q) => Promise.all(Q.xAll ? [] : ansIds(q.id).map((k) => xGetP(q, k)));
  // ---- (step 8, flaw report 8; the user, 6 December 2026: "if a different move is made in the quiz itself, there needs to
  // be a way to regenerate the explanation focusing on that new move. The original explanation can be kept as well") The
  // quiz play: the first play answered this visit, when it is neither the best play nor the game's (compared by the
  // position after it). Its Medium or High is kept beside the game's under its own document id, qexp/<q.id>~<slug(play)>,
  // with its own `id` field and qid, cmp, cmpKey (so the full-review task's query on field id never returns it, and
  // every reader that looks a position up by q.id ignores it); the game play's document keeps its key and its fields.
  const slug = (mv) => mv.replace(/\((\d)\)/g, '~$1').replace(/\//g, '-').replace(/\*/g, 'x').replace(/ /g, '_');     // the opening tiles' (quiz_src)
  const xid = (q, cmp) => (cmp ? `${q.id}~${slug(String(cmp))}` : q.id);
  // (29 December 2026) a play picked on a review comes with its board: its document is named as the quiz names that play, however the
  // page wrote it (the order, the hits), so the same play is one document
  function xplay(q, cmp, b) { try { const P = setup(q), e = Array.isArray(b) && R.legalPlays(P.board, P.dice[0], P.dice[1]).plays.get(R.key(b)); return e ? R.notation(P.board, e.board, P.dice[0], P.dice[1]) : cmp; } catch (e) { return cmp; } }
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
    if (C && C.look && C.look.cmp && C.q.k === 'M') { const b = boardOf(C.P, C.look.cmp); return { name: C.look.cmp, key: b ? pkey(b) : 'name:' + C.look.cmp, id: xid(C.q, C.look.cmp) }; }      // (the inbox) the play the opened job is about
    if (!C || !C.q || C.q.k !== 'M' || !C.tries.length || !C.res) return null;
    const a = C.tries[0], best = rankRows(C)[0]; if (!a || !best) return null;
    const keyOf = (name, b) => { const x = b || boardOf(C.P, name); return x ? pkey(x) : 'name:' + name; };
    const k = keyOf(a.name, a.after);
    if (k === keyOf(best.name) || (C.q.p && k === keyOf(C.q.p))) return null;
    return { name: a.name, key: k, id: xid(C.q, a.name) };
  }
  // ---- (Play From Position, 25 December 2026) one of its decisions as a question: a document quiz/p-<its name>-<turn><kind> with
  // pos, as the earlier reviews' errors have; no game record belongs to it, so Progress counts nothing. Its explanation is
  // found by the same name (xDoc: d- or p-). d: the decision with its result. Resolves to true, or why not.
  const pfQid = (d, rec) => `p-${rec}-${d.turn}${d.k}`;
  const pfHas = (d, rec) => { const x = Q.docs.get(pfQid(d, rec)); return !!(x && x.pos); };
  // the question itself: { id, doc }, or null for a decision with no result. The offline app keeps it for the tile (app.js pfKeepIt)
  function pfDoc(d, rec, gm) {
    const r = PG.decRec(d); if (!r) return null;
    const id = pfQid(d, rec), cash = d.rules.type !== 'match', at = new Date().toISOString();
    const doc = JSON.parse(JSON.stringify({ v: V, ref: 'pfp', pos: { src: 'pfp', at, opp: botName(gm.ply), type: cash ? 'cash' : 'match', len: cash ? 0 : d.rules.length, rules: d.rules, g: 1, t: r.t, k: r.k, x: r.x, p: r.p, b: r.b, c: r.c,
      pt: PG.posType('TPB'.includes(d.k) ? R.flip(d.board) : d.board, 99), ck: r.ck || '', ...(r.top ? { top: r.top } : {}), ...(r.eq ? { eq: r.eq } : {}) } }));
    return { id, doc };
  }
  // One that came with a paste from the offline app: taken only as this page itself would have written it. Every field is read and
  // written again: the position a legal one, the plays legal plays of its roll, the words its own, the figures numbers. Else null.
  function pfRead(x) {
    try {
      const m = /^p-pf[0-9a-z]{6,24}n\d{1,4}-(\d{1,4})([MRDTPB])$/.exec(x.id), o = x.doc.pos, num = (v) => { if (typeof v !== 'number' || !(Math.abs(v) < 1000)) throw new Error('number'); return v; };
      const k = m[2], t = +m[1], M = k === 'M', R0 = o.rules, cash = R0.type !== 'match', rules = cash ? { type: 'cash', jacoby: !!R0.jacoby, beavers: !!R0.beavers } : { type: 'match', length: R0.length };
      if (!(t > 0) || o.t !== t || o.k !== k || (!cash && !(Number.isInteger(R0.length) && R0.length > 0 && R0.length < 100)) || !/^XGID=[-A-Oa-o]{26}:\d{1,2}:(-1|0|1):1:([1-6]{2}|00|D):\d{1,2}:\d{1,2}:[0-3]:\d{1,2}:10$/.test(o.x)) return null;
      const P = setup({ x: o.x, k, rules }), n = R.counts(P.board); if (!n.me || !n.op || n.me > 15 || n.op > 15 || M !== !!P.dice || P.take !== /:D:/.test(o.x)) return null;
      const own = P.cube.owner === 'me', words = { R: [own ? 'No redouble' : 'No double'], D: [own ? 'Redouble' : 'Double'], T: ['Take'], P: ['Pass'], B: ['Beaver'] }[k], bests = P.take ? ['Take', 'Pass', 'Beaver'] : ['Double', 'No double'], play = (v) => { if (typeof v !== 'string' || !playOf(P, v)) throw new Error('play'); return v; };
      const at = new Date(Date.parse(o.at)).toISOString(), cks = PG.KINDS.map((y) => y[0]); if (!M && (!words.includes(o.p) || !bests.includes(o.b))) return null;
      return { id: x.id, doc: { v: V, ref: 'pfp', pos: { src: 'pfp', at, opp: /^OpenSage-[1-4]ply$/.test(o.opp) ? o.opp : 'Open Sage', type: cash ? 'cash' : 'match', len: cash ? 0 : rules.length, rules, g: 1, t, k, x: o.x, p: M ? play(o.p) : o.p, b: M ? play(o.b) : o.b, c: Math.max(0, num(o.c)),
        pt: PG.posType(P.board, 99), ck: cks.includes(o.ck) ? o.ck : '', ...(M && o.top ? { top: o.top.slice(0, 5).map((y) => ({ m: play(y.m), c: num(y.c) })) } : {}), ...(!M && o.eq ? { eq: { nd: num(o.eq.nd), dt: num(o.eq.dt), dp: num(o.eq.dp), bv: o.eq.bv ? 1 : 0 } } : {}) } } };
    } catch (e) { return null; }
  }
  async function pfAdd(d, rec, gm) {
    if (!Q.db) return ''; if (pfHas(d, rec)) return true;
    const x = pfDoc(d, rec, gm); if (!x) return 'it has no result'; const { id, doc } = x;
    try { await Q.db.doc('quiz/' + id).set(doc); } catch (e) { return String((e && (e.code || e.message)) || e); }
    if (!Q.docs.has(id)) { const m = new Map(Q.docs); m.set(id, doc); Q.docs = m; }
    return true;
  }
  // (chat 6, 26 December 2026) the questions as starts for the setup screen's chips (app.js pfPastOf): the board before the roll, or
  // before the double, with that decision's cube, rules, score and side on roll; pt, its kind (PG.TYPES); line, the game it came
  // from. The same list again until the questions change.
  let PFQ = { of: null, list: [] };
  function pfPast() {
    const of = questions(); if (PFQ.of === of) return PFQ.list; const list = [];
    for (const q of of) try {
      if (!q.pt || ['opening', 'middle', 'race', 'bearoff'].includes(q.pt)) continue;
      const P = setup(q), who = P.take ? 'bot' : 'me', g = P.rules.type === 'match', opp = xOpp(q), vs = opp === 'game' ? '' : ` against ${opp}`;      // (an earlier review without the opponent's name says 'game')
      list.push({ pt: q.pt, st: { board: (P.take ? P.doubler : P.board).slice(), cube: { value: P.cube.value, owner: P.cube.owner === 0 ? 0 : P.cube.owner === who ? 1 : 2 }, dice: null, game: ctxOf({ rules: P.rules, score: P.score, crawford: P.crawford }, who), flip: !!P.take },
        line: `From your ${g ? `${P.rules.length}-point match${vs}, game ${q.g}` : `cash game${vs}`}, turn ${q.t}${q.at ? `, ${fmtDate(q.at)}` : ''}.` });
    } catch (e) { /* a position that can't be read: not this one */ }
    PFQ = { of, list }; return list;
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
  // (26 December 2026, the user's report: a new computer never took a High) a High finished on this device: from the quiz's own record,
  // else from the review page's (levelLearn there): one written on a game's review page counts too, also where it has no time of its own (levelUsed: 1 s)
  const hiHere = () => { let v = +xSecs().high || 0; if (!v) try { v = +(JSON.parse(localStorage.getItem('bgpa-level-secs') || '{}') || {}).high || +(JSON.parse(localStorage.getItem('bgpa-level-used') || '{}') || {}).high || 0; } catch (e) { v = 0; } return v; };
  const xTime = (l) => { const t = xSecs()[l]; return t ? `${xDur(t)} last time` : 'not timed here yet'; };
  // One run of the review page, hidden, for a position: the question on screen (xRun) or one that is not (a Proactive
  // Analysis, 2026-11-30: "make this an option I can call from the Blunder Quiz module"). Resolves to {ok, r} (what the
  // page handed over), {ok: false, msg, copy}, or {stopped} after cancel(). on: step(m) and text(t) as the page reports
  // them; stay: BG Play's engine is left stopped when the page goes (the run restarts it once at its end); timeout (ms).
  // (2026-12-01, evening) a run's steps and its timeout on timers that keep time in a hidden window (app.js BGP_later): a
  // Proactive Analysis handed to a minimized PC must not wait a minute on each slowed page timer
  const later = (fn, ms) => (window.BGP_later ? BGP_later(fn, ms) : setTimeout(fn, ms)), unlater = (id) => (window.BGP_later ? BGP_later.clear(id) : clearTimeout(id));
  // xo (step 8): { ask: a question typed on the card, the run's only question (U2; since step 7.4c no fixed question
  // otherwise); cmp: the quiz play, explained in place of the game's (flaw report 8: the item's play and qx.context);
  // (part C) page: a job's, so that Claude is sent what the device that asked would send: { sw: its Swap colour, ro: what was rolled out by hand
  // on its review page }; rv: asked for on a review page: no word of the Blunder Quiz, no rollout of its own accord }
  // (29 December 2026) What is kept of the decision's rollouts (PG.rolls), read fresh, goes with the run, joined with what the job itself
  // carries (page.ro): the deep pass rolls out only what is missing. What it does roll out goes back (onRolled) before the run is over
  const xRec = (q) => { const m = /^[pd]-(.+)-\d+[MRDTPB]$/.exec(String((q && q.id) || '')); return m && !q.pos && window.PG && PG.rolls && PG.rolls.has(m[1]) ? m[1] : ''; };
  async function xRolled(q, it, view, ro) {
    const rec = xRec(q); let k = rec ? await PG.rolls.give(rec, it, view, true).catch(() => null) : null; if (k && k.ro.eng) k = null; if (!k) return ro || null; if (!ro) return k;
    const std = (x) => (x.ro && x.ro.preset === 3 ? 2 : (x.rows || []).some((r) => r.rops === 3) ? 2 : 1), a = std(k), b = std(ro); if (a !== b) return a > b ? k : ro;
    return k.rows ? { ro: ro.ro || k.ro, rows: [...k.rows, ...(ro.rows || []).filter((r) => r.rops === k.ro.preset)] } : k;
  }
  // (part C) q.it: a decision that came with its review item, which is what the page is given
  // (29 December 2026) a review's own: pick (another play of its list: the row selected, the game's play stays the item's), view 'cube' (the
  // cube before the roll), said (what a question's prompt has from before it); page.ro with results: put into the ranking, not rolled again
  // q.pos: a position's job (posQ): the page is "Analyze a position", which makes everything from what the job carries
  function xExec(q, mode, level, on = {}, xo = {}) {
    const ask = String((q.pos ? q.pos.q : xo && xo.ask) || ''), cmp = q.k === 'M' ? String((xo && xo.cmp) || '') : '';
    const P = q.it || q.pos ? null : setup(q), rv = !!(xo && xo.rv), pg = (xo && xo.page) || {}, X = q.pos ? { kind: 'none' } : xOf(q, xid(q, cmp)), job = { done: false, qx: null, gave: null }, got = rv && roGot(pg.ro), it = q.pos ? null : q.it || xItem(q, P, cmp), view = String((xo && xo.view) || '');
    // a kept analysis with no copy text (a Proactive Analysis keeps none, review 2026-11-30): Copy data for Max effort makes
    // the text now and carries the analysis, as the copy kept with a High by hand does
    // (K41, hand-off chat 3) each kept analysis quoted with its stamp, as the card shows it and as paTen quotes it
    const prior = X.kind === 'review' && mode === 'copy' ? `From the full game review ${revName(X.rev)} (model ${X.rev.model || 'unknown'}, effort ${X.rev.effort || 'unknown'}):\n${X.h}\n\n${X.md}\nStamp: ${stampLines(xStamp(X)).map((l) => l.t).join(' | ')}`
      : X.kind === 'deeper' && mode === 'copy' ? `Deeper analysis:\n${X.md}\nStamp: ${stampLines(xStamp(X)).map((l) => l.t).join(' | ')}` : '';     // (2026-12-02) a Medium or High's copy is kept with it: not the text it replaces
    // the frame goes once its call back here has returned (onDone and onError run inside its script); only this run's frame
    // (bg-anywhere, 12 December 2026) on.bg: the background page (a run of hiOne), else the user's page
    const close = () => closeReviewOf(job.qx, !!on.stay);
    job.p = new Promise((resolve) => {
      const fin = (v) => { if (job.done) return; job.done = true; unlater(job.timer); unlater(job.startT); later(() => { close(); if (!job.gave) return resolve(v); let w = 0; const go = () => { unlater(w); resolve(v); }; Promise.race([job.gave, new Promise((r) => { w = later(r, 6000); })]).then(go, go); }, 0); };     // the next run's page never meets this one
      job.cancel = () => {
        if (job.done) return; job.done = true; unlater(job.timer); unlater(job.startT);
        try { if (job.qx.abort) job.qx.abort(); } catch (e) { /* the page is going anyway */ }
        close(); resolve({ stopped: true });
      };
      job.qx = { mode, level, quick: cmp || (xo && xo.job) ? '' : (Q.xq[q.id] || {}).md || '',          // (a job: never this device's own quick text; what a prompt has of the asking page's is in said)
        q: ask || '', prior, rollout: q.pos || got || !rv ? false : pg.ro || false,          // (an older phone's job: a recipe, with no results)
        onRolled: (s) => { const rec = xRec(q); if (rec) job.gave = Promise.all([job.gave, PG.rolls.take(rec, it, view, JSON.parse(JSON.stringify(s)))]).catch(() => {}); },
        ...(xo && xo.pick ? { pick: xo.pick } : {}), ...(xo && xo.view ? { view: xo.view } : {}), ...(xo && xo.said ? { said: xo.said } : {}), note: rv || q.it || q.pos ? '' : XNOTE, ...(q.pos ? { pos: q.pos, doc: q.doc || null } : {}), ...(pg.sw != null ? { sw: pg.sw } : {}), ...(on.jobs ? { jobs: on.jobs } : {}), ...(cmp ? { context: xContext(q, cmp) } : {}),
        onStep: (m) => { const t = String(m || ''); if (typeof RV_PRE !== 'undefined' && RV_PRE.includes(t)) job.pre = t; else job.began = true; if (!job.done && on.step) on.step(t); },     // (hidden-check: began: the review page's own first step)
        onText: (t) => { if (!job.done && on.text) on.text(String(t || '')); },
        ...(on.draft ? { onDraft: (t) => { if (!job.done) on.draft(String(t || '')); } } : {}),      // (24 December 2026) the writer is done, the check starts
        onHold: (yes) => { if (job.done) return; if (yes) { unlater(job.timer); job.h0 = Date.now(); } else if (job.h0) { job.held = (job.held || 0) + Date.now() - job.h0; job.h0 = 0; if (on.timeout) job.timer = later(late, on.timeout); } },          // (31 December 2026) it waits for Claude (clWait): not in its time
        onDone: (r0) => fin({ ok: true, r: JSON.parse(JSON.stringify(r0 || {})) }),
        onError: (m, copy, x) => fin({ ok: false, msg: String(m || 'It stopped'), copy: String(copy || ''), ...(x && x.busy ? { busy: String(x.busy) } : {}), ...(x && x.quick ? { quick: JSON.parse(JSON.stringify(x.quick)) } : {}) }) };
      const late = () => { try { if (job.qx.abort) job.qx.abort(); } catch (e) { /* gone */ } fin({ ok: false, msg: 'It took too long', copy: '' }); }; if (on.timeout) job.timer = later(late, on.timeout);
      // (hidden-check, 16 December 2026) on.start: a run whose review page has not said its own first step by then is given
      // up (its files or its engine's workers did not load): it waited for PA_TIMEOUT, 15 minutes, on a tile hidden for hours
      if (on.start) job.startT = later(() => { if (job.began || job.done) return; try { if (job.qx.abort) job.qx.abort(); } catch (e) { /* gone */ } fin({ ok: false, msg: `The review page did not start in ${Math.round(on.start / 1000)} s (at: ${job.pre || 'opening'})`, copy: '' }); }, on.start);
      Promise.resolve().then(async () => { if (q.pos) return; const k = await xRolled(q, it, view, got ? pg.ro : null); if (k && !job.done) job.qx.rolled = k; }).then(() => (job.done ? null : showReview(q.pos ? [] : [it], 'Blunder Quiz: explanation', null, xOpp(q), job.qx, undefined, !!on.bg, q.pos ? { pos: { put: async () => true, get: async () => null } } : undefined))).then(() => { if (job.done) close(); })   // cancelled while it loaded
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
  // (at least 1: paClaude reads 0 as "no High was ever finished here", and the computer withdrew at its next tick; 25 December 2026)
  const xLearn = (l, secs) => { try { const o = xSecs(); o[l] = Math.max(1, secs); localStorage.setItem('bgp-level-secs', JSON.stringify(o)); } catch (e) { /* storage off */ } };
  // A Medium or High as kept (xKeepDeeper), and what a question's answer is kept from (ansEntry)
  function xDeeper(q, r, level, secs, extra, was) {
    return { kind: 'deeper', at: new Date().toISOString(), md: String(r.md || ''), by: r.by || '', model: r.model || null, tier: r.tier || null,
      effort: r.level || level, level: r.level || level, secs, timing: Array.isArray(r.timing) ? r.timing.map((t) => ({ n: String(t[0]), s: +t[1] || 0 })) : null, toolSecs: r.toolSecs || null, method: r.method || null, check: r.check || null, tools: r.tools || 0, title: r.title || '', copy: r.copy || '', dec: xDec(q, r.dec),
      rules: r.rules || TILE_RULES, engine: r.engine || null, where: extra && extra.batch ? 'Blunder Quiz (Proactive Analysis)' : 'Blunder Quiz', ...(was ? { replaced: was } : {}), ...(extra || {}) };
  }
  // o (step 8): { ask: the question typed on the card (a Medium or High whose answer is kept beside the decision, ansPut;
  // U2), cmp: the quiz play (its analysis, kept under its own document; flaw report 8) }
  async function xRun(mode, level, o = {}) {
    const C = Q.cur; if (!C || !C.q || C.xrun) return;
    const want = { cmp: C.q.k === 'M' ? String(o.cmp || '') : '', ask: String(o.ask || '') };
    if (mode === 'deeper' && h1Of(C.q, want)) return toast('It is in the queue already');                     // (step 8, H1) sent to a computer: its state is on the card
    // (bg-anywhere, 12 December 2026) on a device that never holds, a run on the background page leaves this one alone
    if (PA.run && !bgAny()) return toast('One moment: the Proactive Analysis is running');
    if (rvBlock(false)) return toast('One moment: a review is open');
    // (step 8, H1; a queue job since 23 December 2026) on a phone, a Medium or High (every position's since then; a typed question's since the 29th)
    // goes to a computer; with none ready it is run here, with the offer to queue it; o.local: written here after all
    let noPc = !!o.noPc;
    if (mode === 'deeper' && !o.local) {
      const why = h1Want(C.q, want); if (why === 'asked') return toast('It is in the queue already');
      if (!why && h1Send(C.q, XLV[level] ? level : 'high', { ...want, where: 'quiz', replace: !want.ask && xOf(C.q, xid(C.q, want.cmp)).kind !== 'none' })) { if (want.ask) { const A = xAskOf(xid(C.q, want.cmp)); A.open = false; A.draft = ''; A.err = null; paint(); } return xScroll(); }
      noPc = why === 'no computer';
    }
    if (!ENG.weights || typeof showReview !== 'function') return toast('The engine is still loading');
    const q = C.q, ask = mode === 'deeper' ? String(o.ask || '') : '', cmp = mode !== 'quick' && q.k === 'M' ? String(o.cmp || '') : '', id = xid(q, cmp);
    const run = { mode, level: mode === 'deeper' ? (XLV[level] ? level : 'high') : null, step: 'Starting the engine…', text: '', t0: Date.now(), ask, cmp, id, note: noPc ? H1_NOPC : String(o.note || ''), noPc };
    const bad = mode === 'deeper' ? h1Bad(q, { cmp, ask }) : null; if (bad) h1Drop(bad, 'done');          // (a job of it that failed there: this run takes its place)
    C.xrun = run; if (ask) { const A = xAskOf(id); A.open = false; A.err = null; } else C.xerr = null;
    const job = run.job = xExec(q, mode, run.level, { step: (m) => { if (C.xrun === run) { run.step = m; xPaint(); } }, text: (t) => { if (C.xrun === run) { run.text = t; xPaint(); } } }, ask || cmp ? { ask, cmp } : undefined);
    run.qx = job.qx; run.tick = setInterval(xPaint, 1000);
    paint(); xScroll();
    const v = await job.p;
    if (C.xrun !== run) return;          // cancelled, or the quiz left
    clearInterval(run.tick); C.xrun = null;
    if (!v.ok && v.busy && Q.cur === C) {          // (31 December 2026) refused: a quick one queues itself; a Medium or High the user is out of usage for goes into the queue
      const o = { cmp, ask, where: 'quiz' };
      if (mode === 'quick' && v.quick && qkAdd(q, { where: 'quiz' }, { ...v.quick, why: v.busy })) return paint();
      if (mode === 'deeper' && v.busy === 'usage' && h1Want(q, o) !== 'asked' && h1Send(q, run.level, { ...o, replace: !ask && xOf(q, id).kind !== 'none', any: true })) { ibMsg('You are out of Claude usage: it waits in "Explanations"'); return; }
    }
    if (!v.ok) {
      if (ask) xAskOf(id).err = { q: ask, level: run.level, msg: v.msg }; else C.xerr = { mode, level: run.level, msg: v.msg, copy: v.copy, ...(cmp ? { cmp, id } : {}) };
      if (Q.cur === C) paint(); return;
    }
    const r = v.r;
    if (ask) {          // the answer: kept beside the decision (ansPut), its analysis as it was
      const secs = Math.round((Date.now() - run.t0) / 1000), l = XLV[r.level] ? r.level : run.level, A = xAskOf(id);
      ansPut(q.id, ansEntry({ ...xDeeper(q, r, run.level, secs), level: l }, { q: ask, cmp })); A.open = false; A.draft = '';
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
      xAnew(C);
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
    if (ok) { toast(flaw ? 'Copied: paste it into a chat in the Backgammon Analysis project to log the flaw' : 'Copied: paste it into a new chat in the Backgammon Analysis project, with Opus 5.6 at Max effort', 4000); return; }
    xSheet(t);     // copying needs a tap here (the data took a few seconds): the text, with Copy and Select all
  }
  function xSheet(t) {
    css();
    let el = $('bqXs'); if (!el) { el = document.createElement('div'); el.id = 'bqXs'; el.className = 'bqod'; el.setAttribute('role', 'dialog'); document.body.appendChild(el); }
    el.innerHTML = `<div class="bqodbox"><h3>Copy data for Max effort</h3><p class="small">Ready: tap Copy, then paste it into a new chat in the Backgammon Analysis project, with Opus 5.6 at Max effort.</p>
      <textarea id="bqXsText" rows="10" readonly></textarea><div class="row">${btn('Copy', 'BQ.xSheetCopy()', 'primary')}${btn('Select all', 'BQ.xSheetSelect()')}${btn('Close', 'BQ.xSheetClose()')}</div></div>`;
    $('bqXsText').value = t; el.classList.add('open');
  }
  async function xSheetCopy() {
    const ta = $('bqXsText'); if (!ta) return;
    let ok = false;
    try { await navigator.clipboard.writeText(ta.value); ok = true; } catch (e) { try { ta.focus(); ta.select(); ok = document.execCommand('copy'); } catch (e2) { ok = false; } }
    if (ok) { xSheetClose(); toast('Copied: paste it into a new chat in the Backgammon Analysis project, with Opus 5.6 at Max effort', 4000); } else toast('Copy blocked here: Select all, then copy');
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
      const d = xDoc(q.id);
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
  // analysis (its draft, the last error); Q.fold[id]: the bar's choice by hand.
  const xAskOf = (id) => Q.ask[id] || (Q.ask[id] = { open: false, draft: '', err: null });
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
  // (29 December 2026) An answer to a question, kept beside the decision (ansOf): under the analysis, headed with the question and what it
  // is about when that is not the play on screen
  const xAnsHtml = (q, V) => ansOf(q.id).map((a) => {
    const of = a.view ? 'about the cube before the roll' : a.cmp ? (V.mine && a.cmp === V.cmp ? '' : `about ${a.cmp}`) : V.mine ? `about the game's play ${q.p}` : '';
    return `<div class="bqans"${a.h1 ? ` id="bqA-${esc(a.h1)}"` : ''}><div class="small"><b>${XLV[a.level] || 'High'}</b> <span class="muted">· your question${of ? `, ${esc(of)}` : ''}: <i>${esc(a.q)}</i></span></div><div class="md">${md(a.md)}</div>${stampHtml(xStamp({ ...a, kind: 'deeper' }))}${timingFoot(a)}</div>`;
  }).join('');
  // the questions of this decision still in the queue, or failed there, each with its own line and buttons
  const xAsksHtml = (q) => h1All().filter((x) => x.ask && dkey(x.qid) === dkey(q.id)).map((x) => {
    const b = (op, label) => btn(label, `BQ.h1Op('${op}', ${esc(JSON.stringify(x.rq))})`).replace('<button', `<button data-h1="${op}"`), dr = h1Draft(x);
    return `<div class="bqans bqjob" data-job="${esc(x.rq)}"><div class="small"><b>${XLV[x.level]}</b> <span class="muted">· your question${x.view ? ', about the cube before the roll' : x.cmp ? `, about ${esc(x.cmp)}` : ''}: <i>${esc(x.ask)}</i> · ${h1Self(x) ? `on ${h1Dev()}` : x.toName ? `sent to ${esc(x.toName)}` : 'waiting for a computer'}</span></div>`
      + `<div class="${x.fail ? 'small bad' : 'status run'}" id="bqXh1-${esc(x.rq)}">${esc(h1Line(x))}</div><div class="row">${x.fail ? b('retry', 'Retry') + b('here', 'Write it here') : b('cancel', 'Cancel') + (x.want != null || (h1Self(x) && !x.quiet) ? '' : b('here', x.quiet ? 'Write it here' : 'Write it here instead'))}</div>`
      + (dr ? `<div class="small"><b>Draft, not checked yet.</b> The checked version replaces it.</div><div class="md">${md(dr)}</div>` : '') + '</div>';
  }).join('');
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
    const A = xAskOf(id), n = (kept ? 1 : 0) + ansOf(q.id).length, told = () => xAnsHtml(q, V) + xAsksHtml(q);
    // (flaw report 8) the play each analysis is about, named once there is a quiz play: in the heading, not the stamp
    const about = V.mine ? `about your quiz play ${V.qp.name}` : V.qp ? `about the game's play ${q.p}` : '', keptHtml = () => xKeptHtml(q, X, about);
    let h = '<div class="card bqx" id="bqX">';
    if (V.has) {            // the switch: never folded; one run at a time, so it waits while one goes
      const sw = (v, label, on) => btn(esc(label), `BQ.xSwitch('${v}')`, on ? 'on' : '', !!run).replace('<button', `<button id="bqXsw-${v}" aria-pressed="${on}"`);
      h += `<div class="row bqsw" id="bqXsw">${sw('game', `The game's play ${q.p}`, !V.mine)}${sw('mine', `Your quiz play ${V.qp.name}`, V.mine)}</div>`;
    }
    if (q.k === 'M' && q.p && C.res) h += `<div class="small"><a href="#" id="bqXplays" onclick="BQ.xShowPlays();return false">Show the explained plays</a> <span class="muted">(the best play and ${V.mine ? 'your quiz play' : 'the game\'s'})</span></div>`;
    // Medium and High (the method at that level: Opus 5.6 writer and fact verifier at that effort, one revision), always
    // (2026-12-02): over a kept analysis New Medium and New High, which replace it when they finish
    const lvBtns = () => ['medium', 'high'].map((l) => btn(`${kept ? 'New ' : ''}${XLV[l]}`, `BQ.xLevel('${l}')`, '', false, kept ? `Writes this position's analysis again at ${l} effort with the current method and tile rules; it replaces the kept one when it finishes` : `The standard analysis with the writer and the fact verifier at ${l} effort`).replace('<button', `<button id="bqXlv-${l}"`)).join('');
    const times = `Medium: ${xTime('medium')}. High: ${xTime('high')}.`;
    const lvNote = `<div class="small muted" id="bqXlvNote">${kept ? `${stampNewNote(was, h1Goes() ? 'you can go on meanwhile; Cancel keeps the kept one' : 'Cancel keeps it')} ${times}` : `Medium and High: the standard analysis (the project's deep pass on this device, Opus 5.6 writer and fact verifier at that effort, one revision), kept for later passes. ${times}`}</div>`;
    const QJ = kept || V.mine ? null : qkOf({ one: q.id }), quick = Q.xq[q.id] || (QJ && QJ.state === 'done' ? { md: QJ.md, by: QJ.by, at: QJ.end, secs: QJ.secs, method: QJ.method, rules: QJ.rules, where: 'Blunder Quiz' } : null), qw = !quick && QJ && QJ.state === 'wait' ? QJ : null;          // (qw: refused, waiting: claude-busy.js)
    const quickHtml = quick ? `<div class="md">${md(quick.md)}</div>${stampHtml({ kind: 'quick', at: quick.at || '', where: quick.where || 'Blunder Quiz', secs: +quick.secs || 0, by: quick.by || '', method: quick.method || '', rules: quick.rules || '' })}` : '';
    const askBtn = () => btn('Ask a question…', 'BQ.xAskOpen(true)', '', false, `Ask what the explanation missed; the answer is kept under it (the newest ${ANS_MAX})`).replace('<button', '<button id="bqXask"');
    function askBox() {
      if (!A.open) return ''; const a = (l) => btn(`Ask at ${XLV[l]}`, `BQ.xAsk('${l}')`, '', false, `Your question, answered by the standard analysis at ${l} effort`).replace('<button', `<button id="bqXask-${l}"`);
      return `<div class="bqask"><textarea id="bqXq" rows="2" placeholder="What did the explanation miss? Ask a question" oninput="BQ._askDraft(this.value)" data-id="${esc(id)}">${esc(A.draft)}</textarea>` +
        `<div class="row">${a('medium')}${a('high')}${btn('Cancel', 'BQ.xAskOpen(false)')}</div>` +
        `<div class="small muted">The question goes to the standard analysis at that level (Medium: ${xTime('medium')}; High: ${xTime('high')}). The answer is kept under the analysis (the newest ${ANS_MAX} of a decision), which stays as it is. A later question does not see the earlier answers.</div></div>`;
    }
    if (run && run.mode === 'quick') {
      h += `<div id="bqXrun">${xRunInner(run)}</div><div class="row">${btn('Cancel', 'BQ.xCancel()')}</div>`;
      return h + '</div>';
    }
    const S1 = h1Of(q);
    if (S1 && !(run && run.mode !== 'copy')) {         // (step 8, H1) sent to a computer: where it stands, in the place a run's state shows, with Cancel
      h += `<div class="small"><b>${XLV[S1.level]}</b> <span class="muted">· ${S1.cmp ? `your quiz play ${esc(S1.cmp)}, ` : ''}${h1Self(S1) ? `on ${h1Dev()}` : S1.toName ? `sent to ${esc(S1.toName)}` : 'waiting for a computer'}</span></div>`;
      h += `<div class="status run" id="bqXh1">${esc(h1Line(S1))}</div><div class="row">${btn('Cancel', 'BQ.h1Cancel()').replace('<button', '<button id="bqXh1x"')}${S1.want != null || (h1Self(S1) && !S1.quiet) ? '' : btn(S1.quiet ? 'Write it here' : 'Write it here instead', 'BQ.h1ToHere()').replace('<button', '<button id="bqXh1w"')}</div>`;
      const dr = h1Draft(S1); if (dr) h += `<div id="bqXdraft"><div class="small"><b>Draft, not checked yet.</b> The checked version replaces it.</div><div class="md">${md(dr)}</div></div>`;
      if (kept && S1.id === id) h += `<details class="small" id="bqXkeep"><summary>${esc(xCap(stampOver(was)))} stays until the new ${XLV[S1.level]} comes back; then it replaces it (Cancel keeps it).</summary>${keptHtml()}</details>`;
      else if (kept) h += `<div class="bqqpgame">${keptHtml()}</div>`;
      else if (X.kind === 'none' && quick) h += quickHtml;
      return h + told() + (kept || quick ? askBox() || `<div class="row">${askBtn()}</div>` : '') + '</div>';
    }
    const runFoot = () => `<div class="row">${btn('Cancel', 'BQ.xCancel()')}${run.noPc ? btn('Queue it for a computer instead', 'BQ.h1Queue()').replace('<button', '<button id="bqXh1q"') : ''}${btn('Copy data for Max effort', 'BQ.xCopy()', '', false, 'What\'s done so far: the position, the engine\'s results and the explanation so far')}</div>`
      + `<div class="small muted">Copy data for Max effort copies what's done so far, for a new chat in the Backgammon Analysis project.</div>${run.mode === 'deeper' && !run.noPc ? '<div class="small" id="bqXstay">It is written on this card: leaving the quiz stops it.</div>' : ''}`;
    if (run && run.mode === 'deeper' && run.cmp && run.id !== id && !run.ask) {     // (flaw report 8) the quiz play's first analysis: the game's view as it is, under this line
      h += `<div class="small"><b>${XLV[run.level]}</b> <span class="muted">· your quiz play ${esc(run.cmp)}, being explained</span></div>`;
      h += `<div class="small muted">Claude (Opus 5.6, ${run.level} effort) is analysing your quiz play against the best play: the project's deep pass on this device, then the writing, a fact verifier and one revision. It uses your Claude usage, and it's kept beside the game's analysis, not in its place.</div>`;
      h += `<div id="bqXrun">${xRunInner(run)}</div>${runFoot()}`;
      if (kept) h += `<div class="bqqpgame">${keptHtml()}</div>`; else if (X.kind === 'none' && quick) h += `<div class="bqqpgame">${quickHtml}</div>`;
      return h + '</div>';
    }
    if (run && run.mode === 'deeper' && run.ask) {          // a question being answered: the analysis stays as it is, no bar
      if (kept) h += keptHtml(); else if (X.kind === 'none') h += quickHtml;
      h += told();
      h += `<div class="small"><b>${XLV[run.level]}</b> <span class="muted">· your question, being answered: <i>${esc(run.ask)}</i></span></div>`;
      h += `<div class="small muted">Claude (Opus 5.6, ${run.level} effort) is answering your question: the project's deep pass on this device, then the writing, a fact verifier and one revision. It uses your Claude usage; the answer is kept under the analysis.</div>`;
      h += `<div id="bqXrun">${xRunInner(run)}</div>${runFoot()}`;
      return h + '</div>';
    }
    if (run && run.mode === 'deeper') {
      if (X.kind === 'none') h += quickHtml;
      // a New run: the kept analysis stays until the new one finishes (folded under this line)
      else h += `<details class="small" id="bqXkeep"><summary>${esc(xCap(stampOver(was)))} stays until the new ${XLV[run.level]} finishes; then the new one replaces it (Cancel keeps it).</summary>${keptHtml()}</details>`;
      h += `<div class="small muted">${XLV[run.level]}: Claude (Opus 5.6, ${run.level} effort) is analysing this position: the project's deep pass on this device, then the writing, a fact verifier and one revision. It uses your Claude usage, and it's kept for later passes.</div>`;
      h += `<div id="bqXrun">${xRunInner(run)}</div>${runFoot()}`;
      return h + '</div>';
    }
    const err = C.xerr && C.xerr.mode !== 'copy' && (C.xerr.id || q.id) === id ? C.xerr : null, shown = kept || (!V.mine && !!quick);
    if (kept) h += keptHtml();
    else if (X.kind === 'none' && (quick || err || C.xjob || h1Bad(q))) h += quickHtml;
    else if (qw) h += `<div class="status run" id="bqXqw">${esc(qkLine(qw))}</div><div class="small muted">You can go on: it stands in “Explanations”.</div><div class="row">${btn('Cancel', `BQ.qkCancel(${esc(JSON.stringify(qw.id))})`)}</div>`;
    else h += `<div class="small muted">Looking for this position's explanation…</div>`;
    h += told();
    if (err && (kept || X.kind === 'none')) h += `<div class="small bad">${err.mode === 'deeper' ? `${XLV[err.level] || 'The analysis'}: ` : 'Quick explanation: '}${esc(err.msg)}</div>`;
    if (A.err) h += `<div class="small bad" id="bqXaskErr">${esc(XLV[A.err.level] || 'The answer')} · your question “${esc(A.err.q)}”: ${esc(A.err.msg)}</div>`;
    const F1 = h1Bad(q);           // (the queue) a job that failed there: the reason, Retry (a new job), Write it here
    if (F1) h += `<div class="small bad" id="bqXh1f">${XLV[F1.level]}${F1.cmp ? ` · your quiz play ${esc(F1.cmp)}` : ''}: ${esc(h1Line(F1))}</div><div class="row">${btn('Retry', 'BQ.h1Retry()').replace('<button', '<button id="bqXh1r"')}${btn('Write it here', 'BQ.h1ToHere()').replace('<button', '<button id="bqXh1w"')}</div>`;
    const busy = run && run.mode === 'copy';
    let foot = `<div class="row">${btn(busy ? 'Preparing…' : 'Copy data for Max effort', 'BQ.xCopy()', '', busy, 'The position, the engine\'s results and the explanation, for a new chat in the project at Max effort').replace('<button', '<button id="bqXcopy"')}`;
    if (shown) foot += btn('Report a flaw…', 'BQ.xFlaw()', '', busy, 'Type what was wrong; the copy goes into a chat in the project').replace('<button', '<button id="bqXflaw"');
    if (q.rec && window.PG && PG.review) foot += btn('Review the game', `BQ.reviewGame(${esc(JSON.stringify(q.rec))})`);
    if (X.kind !== 'review' && q.rev && /^https:\/\//.test(q.rev)) foot += `<a class="btnlink" href="${esc(q.rev)}" target="_blank" rel="noopener">Open the review</a>`;
    foot += `</div><div class="small muted" id="bqXcopyNote">Copy data for Max effort: the position, the engine's results${shown ? ' and this explanation' : ''}, to paste into a new chat in the Backgammon Analysis project.</div>`;
    const levels = kept || (X.kind === 'none' && (quick || err || C.xjob || F1 || qw));
    if (levels && A.open && !busy) {            // the question box: never folded, and no bar while it is open
      h += askBox() + foot;
    } else if (levels) {
      h += xFoldHtml(id, n, `<div class="row">${err && err.mode === 'quick' ? btn('Try again', 'BQ.xRetry()') : ''}${lvBtns()}${askBtn()}</div>${lvNote}${foot}`);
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
  function md(t) { return mdDraw(t, { li: /^\s*[-*•]\s+(.*)/, hd: /^(#{1,6})\s+(.*)/, h: (n) => Math.min(6, n + 2) }); }

  // ------------------------------------------------------------- Read the position first (the reading drill, 24 December 2026)
  // An optional step before a card's own question: the kind of position and the favourite, named before the roll (or the
  // double, or the cube question) is shown. progress.js has the questions, each kind's own test and the grade (PG.READ);
  // here are the step on the card, its count and where it is kept. Off (Q.rd.on): nothing of it runs.
  // The switch is one for every copy of BG Play (24 December 2026: Chrome and the Claude app each have a storage of their own):
  // qexp/_read { v 1, kind 'reading-switch', on, at }, the newest change wins. This browser's own copy (on, at) is the first word,
  // until the database answers. at '' : never touched here, and then nothing is ever written.
  // C.rd, the card's reading: st 'ask' | 'wait' (answered, the engine still at it) | 'done' | 'skip'; kind, side, fav (the
  // picks); v (the value, yours; null: the engine couldn't); g (the grade); again (a reading of it counted earlier today);
  // open (the grade unfolded). A copy in Q.rd.card, kept in the browser, so that leaving halfway loses nothing.
  // Kept with the position's own quiz/<id>: rd: { <day>: { l (the label), k (kind right 1 | 0), f (favourite right; none when
  // not graded), t } }, the first reading of each day. Q.rd.keep: this browser's own ones, for a store that is away and for
  // another device writing the document whole over them (rdHeal).
  const RD_KEEP = 14 * 864e5, RD_WAIT = 8000;      // (a write just made may not be in the snapshot yet)
  const rdAsk = (C) => !!(C && C.rd && (C.rd.st === 'ask' || C.rd.st === 'wait'));
  // (chat 6, 26 December 2026) the same step before a game from a position (app.js: phase 'read', the picks in the game's rd): its card,
  // C.pf, is a card like the quiz's with no question behind it. It is kept with the game, never counted, and its end starts the
  // game (app.js pfReadDone). rdNow: the card the step is about now, the quiz's or the game's.
  let PFR = { gm: null, C: null };
  function rdPfC(gm) {
    if (!gm || !gm.pfp || !gm.rd) return null; if (PFR.gm === gm && PFR.C.rd === gm.rd) return PFR.C;
    const p = pfPlan(gm.start), P = { board: p.board, take: p.roller === 'bot', cube: p.cube, rules: p.rules, score: p.score, crawford: p.crawford };
    PFR = { gm, C: { pf: true, q: {}, P, base: { board: P.take ? R.flip(p.board) : p.board.slice(), g: gOf(p.rules, p.score, p.crawford, p.cube, p.roller) }, rd: gm.rd, state: 'ask', tries: [] } }; return PFR.C;
  }
  const rdNow = () => (!Q.open && S.game && S.game.phase === 'read' ? rdPfC(S.game) : Q.cur), rdPaint = (C) => (C && C.pf ? renderSide() : paint());
  // the engine is there (app.js drive): its evaluation, asked again after a restart; an answer that waited for it is graded
  function pfReadGo() { const C = rdNow(), r = C && C.rd; if (!C || !C.pf) return; if (r.v === undefined) { r.job = null; rdWarm(C); } else if (r.st === 'wait') rdDone(C); }
  const pfReadHtml = (gm) => { css(); const C = rdPfC(gm); if (!C) return ''; if (gm.phase === 'read') return rdHtml(C); return rdGradeHtml({ ...C, state: gm.decisions.length ? 'played' : 'ask' }); };
  const rdSave = () => jset(KR, { on: Q.rd.on, at: Q.rd.at || '', keep: Q.rd.keep, card: Q.rd.card });
  const RD_FIRST = '2026-12-24T07:01:00.000Z';     // (switched on before the time was kept: older than any change since)
  function rdOnPut() {
    if (!Q.db || !Q.rd.at || Q.rd.putting || TARGET !== 'tile') return;
    const at = Q.rd.at; Q.rd.putting = true;
    Promise.resolve().then(() => Q.db.doc('qexp/_read').set({ v: 1, kind: 'reading-switch', on: !!Q.rd.on, at })).then(() => { Q.rd.dbAt = at; Q.rd.putting = false; if (Q.rd.at !== at) rdOnPut(); }, () => { Q.rd.putting = false; });
  }
  // the switch as the database has it; old: from this device's own old copy, on whose word nothing is written
  function rdOnFromDb(d, old) {
    const at = d && d.v === 1 && d.kind === 'reading-switch' ? String(d.at || '') : ''; Q.rd.dbAt = at;
    if (at > (Q.rd.at || '')) { Q.rd.at = at; if (!!d.on !== !!Q.rd.on) rdTurn(!!d.on); rdSave(); }
    else if (!old && (Q.rd.at || '') > at) rdOnPut();
  }
  const rdRef = (id) => (id.startsWith('p-') ? id.replace(/^p-/, '').replace(/-\d+[MRDTPB]$/, '') : 'review');
  function rdOf(id) { const d = Q.docs.get(id), a = d && d.rd, b = Q.rd.keep[id]; return a || b ? { ...(b || {}), ...(a || {}) } : null; }
  function rdKeepCard(C) { if (C && C.pf) return save(); const r = C && C.rd; Q.rd.card = r ? { id: C.q.id, st: r.st, kind: r.kind, side: r.side, fav: r.fav, g: r.g || null, again: !!r.again } : null; rdSave(); }
  function rdStart(C) {
    const k = Q.rd.card; C.rd = k && k.id === C.q.id ? { ...k } : { st: 'ask', kind: '', side: '', fav: '' };
    if (C.rd.st !== 'done') C.rd.g = null;
    rdKeepCard(C);
  }
  // The engine's 3-ply cube evaluation for the side on roll, ahead of everything that waits (the card's own 4-ply work
  // starts beside it). Cancelled by an engine restart: restarted() asks again.
  function rdWarm(C) {
    const r = C.rd; if (!rdAsk(C) || r.v !== undefined) return;
    const P = C.P, who = P.take ? 'bot' : 'me', can = R.canDouble(who, P.cube, P.rules, { crawfordGame: P.crawford, score: P.score }), T = r.job = {};
    const end = (v) => { if (r.job !== T || C.rd !== r) return; r.job = null; r.v = v; if (r.st === 'wait' && (rdNow() === C || (IB.back && IB.back.cur === C))) rdDone(C); };      // (a card left meanwhile: graded when it comes back)
    const go = (n) => cubeEval(C.base.board, PG.READ.PLY, C.base.g, 'first').then((c) => end(PG.READ.value(c, who, can)), (e) => { if (r.job !== T || stopped(e)) return; if (n) go(n - 1); else end(null); });
    go(1);
  }
  const rdPick = (r) => (!r.kind || (PG.READ.sided(r.kind) && !r.side) ? '' : PG.READ.key(r.kind, r.side));
  function rdSet1(f, v) { const C = rdNow(); if (!C || !C.rd || C.rd.st !== 'ask') return; C.rd[f] = v; rdKeepCard(C); rdPaint(C); }
  const rdKind = (k) => rdSet1('kind', k), rdSide = (w) => rdSet1('side', w), rdFav = (w) => rdSet1('fav', w);
  function rdCheck() {
    const C = rdNow(), r = C && C.rd; if (!r || r.st !== 'ask' || !rdPick(r) || !r.fav) return;
    r.st = 'wait';
    if (r.v !== undefined) return rdDone(C);
    rdKeepCard(C); if (!r.job) rdWarm(C); rdPaint(C);
  }
  function rdDone(C) {
    const r = C.rd, q = C.q; r.g = PG.READ.grade({ board: C.P.board, pick: rdPick(r), fav: r.fav, value: r.v }); r.st = 'done';
    if (C.pf) return pfReadDone();
    r.again = !rdCount(q, r.g);
    rdKeepCard(C);
    if (Q.cur === C) setBoard(q, C.P);                 // (else an explanation is open over it: ibBack shows the roll)
  }
  function rdSkip() { const C = rdNow(); if (!rdAsk(C)) return; C.rd.st = 'skip'; if (C.pf) return pfReadDone(); rdKeepCard(C); setBoard(C.q, C.P); }
  // The first reading of a position each day, kept: false when there is one already. The document's other fields are left alone.
  function rdCount(q, g) {
    const day = today(), old = rdOf(q.id); if (old && old[day]) return false;
    const e = { l: g.label, k: g.kindOk ? 1 : 0, t: new Date().toISOString() }; if (g.favOk != null) e.f = g.favOk ? 1 : 0;
    Q.rd.keep[q.id] = { ...(Q.rd.keep[q.id] || {}), [day]: e };
    const m = new Map(Q.docs); m.set(q.id, { ...(m.get(q.id) || { v: V, ref: q.rec || 'review' }), rd: rdOf(q.id) }); Q.docs = m;
    rdPut(q.id, { [day]: e }); return true;
  }
  // one write of the readings alone (doc.update merges); a position with no document yet gets one
  function rdPut(id, days) {
    if (!Q.db) return;
    const D = Q.db.doc('quiz/' + id), whole = () => { const d = Q.docs.get(id) || {}, st = Q.stc[id]; return D.set(JSON.parse(JSON.stringify({ v: V, ref: rdRef(id), ...(st ? { st } : {}), ...d, rd: rdOf(id) || days }))); };
    Promise.resolve().then(() => (typeof D.update === 'function' ? D.update(JSON.parse(JSON.stringify({ rd: days }))).catch(async (e) => { if (!noDoc(e)) throw e; const s = await D.get(); if (s && s.exists !== false && s.data()) throw e; return whole(); }) : whole()))
      .catch((e) => { Q.err = 'Saving your readings: ' + (e.code || e.message || e); });
  }
  // the readings of this browser that the database lacks go in (old: the store's own old copy, nothing is judged on it)
  function rdHeal(old) {
    if (old) return; let ch = false; const now = Date.now();
    for (const [id, days] of Object.entries(Q.rd.keep)) {
      const has = (Q.docs.get(id) || {}).rd || {}, miss = {};
      for (const [day, e] of Object.entries(days)) if (!has[day]) { if (now - (Date.parse(e.t) || 0) > RD_WAIT) miss[day] = e; } else if (now - (Date.parse(e.t) || 0) > RD_KEEP) { delete days[day]; ch = true; }
      if (Object.keys(miss).length) rdPut(id, miss); else if (!Object.keys(days).length) { delete Q.rd.keep[id]; ch = true; }
    }
    if (ch) rdSave();
  }
  function rdTally() {
    const T = { n: 0, k: 0, fn: 0, f: 0, by: {} };
    for (const id of new Set([...Q.docs.keys(), ...Object.keys(Q.rd.keep)])) for (const e of Object.values(rdOf(id) || {})) {
      if (!e || !e.l) continue;
      T.n++; T.k += e.k ? 1 : 0; const o = T.by[e.l] || (T.by[e.l] = [0, 0]); o[1]++; o[0] += e.k ? 1 : 0;
      if (e.f != null) { T.fn++; T.f += e.f ? 1 : 0; }
    }
    T.list = Object.entries(T.by).map(([l, [k, n]]) => ({ l, k, n })).sort((a, b) => a.k / a.n - b.k / b.n || b.n - a.n || (a.l < b.l ? -1 : 1));
    return T;
  }
  // ---- on the card: the questions; then the grade, above the card's own question (folded once that is answered)
  function rdHtml(C) {
    const r = C.rd, q = C.q, P = C.P, opp = xOpp(q), pips = R.pips(P.board), wait = r.st === 'wait', sided = PG.READ.sided(r.kind);
    const b = (label, fn, on, dis) => btn(esc(label), fn, on ? 'on' : '', dis || wait).replace('<button', `<button aria-pressed="${!!on}"`);
    let h = `<div class="card bq bqrd" id="bqRead"><div class="status">Read the position first</div>${C.pf ? '' : `<div class="small muted">${gameLine(q, P)}</div>`}`;
    h += `<div class="small"><b>${P.take ? `${esc(opp)} is` : 'You are'} on roll</b>, before the roll. Pips: you ${pips[0]}, ${esc(opp)} ${pips[1]}.</div>`;
    h += `<div class="bqrdq">What kind of position is it?</div><div class="bqchips">${PG.READ.KINDS.map(([k, name]) => b(name, `BQ.rdKind('${k}')`, r.kind === k)).join('')}</div>`;
    h += `<div class="bqrdl${sided ? '' : ' off'}" id="bqRdSide"><span>Whose?</span><div class="seg">${[['me', 'Yours'], ['bot', 'Theirs']].map(([w, l]) => b(l, `BQ.rdSide('${w}')`, sided && r.side === w, !sided)).join('')}</div></div>`;
    h += `<div class="bqrdl" id="bqRdFav"><span>Favourite</span><div class="seg">${[['me', 'You'], ['even', 'About even'], ['bot', 'Opponent']].map(([w, l]) => b(l, `BQ.rdFav('${w}')`, r.fav === w)).join('')}</div></div>`;
    if (wait) h += '<div class="status run">Checking…</div>';
    return h + `<div class="row">${btn('Skip this step', 'BQ.rdSkip()')}${btn('Check', 'BQ.rdCheck()', 'primary', wait || !rdPick(r) || !r.fav)}</div></div>`;
  }
  const rdLow = (key) => { const n = PG.READ.name(key); return n.charAt(0).toLowerCase() + n.slice(1); };
  function rdGradeHtml(C) {
    const r = C.rd, g = r.g; if (r.st !== 'done' || !g) return '';
    const K = PG.READ, mark = (ok) => (ok ? '<b class="good">✓</b>' : '<b class="bad">✗</b>'), said = { me: 'you', even: 'about even', bot: 'opponent' }[r.fav];
    const answered = C.state !== 'ask' || C.tries.length > 0, open = r.open == null ? !answered : r.open;
    let h = `<p>${mark(g.kindOk)} You said: <b>${esc(rdLow(rdPick(r)))}</b>. ${g.fits.length ? (g.fits.length > 1 ? 'These fit:' : 'This fits:') : `No kind's own test fits this board${g.kindOk ? '' : ': the answer was “none of these”'}.`}</p>`;
    for (const k of g.fits) h += `<p class="bqrdfit"><b>${esc(K.name(k))}</b>: ${esc(K.TESTS[k])}.</p>`;
    h += g.favOk == null ? '<p>The favourite: the engine could not evaluate this position, so it isn\'t graded.</p>'
      : `<p>${mark(g.favOk)} Favourite, you said: <b>${said}</b>. ${g.side === 'even' ? 'Too close to call: any answer counts.' : g.side === 'me' ? 'You are the favourite.' : 'The opponent is the favourite.'}</p>`;
    if (r.again) h += '<p class="small muted">You read this one earlier today: only the first reading of a day counts.</p>';
    return `<div class="card bqrdg" id="bqRdG"><details ${open ? 'open' : ''}><summary onclick="BQ._rdFold('card', !this.parentNode.open)"><b>Your reading</b>: ${mark(g.kindOk)} kind${g.favOk == null ? '' : `, ${mark(g.favOk)} favourite`}</summary>${h}</details></div>`;
  }
  // ---- in the focus panel: the switch, and the count under it
  function rdSet(on) {
    Q.rd.at = new Date(Math.max(Date.now(), (Date.parse(Q.rd.dbAt || Q.rd.at || '') || 0) + 1)).toISOString(); rdTurn(on); rdSave(); rdOnPut(); paint();
  }
  function rdTurn(on) {
    Q.rd.on = !!on; const C = Q.cur;
    if (!on) { if (C && C.rd) { const asked = rdAsk(C); C.rd = null; if (asked) setBoard(C.q, C.P); } Q.rd.card = null; }       // off in the middle: the card as it would have been
  }
  function rdFocusHtml() {
    const on = Q.rd.on, T = rdTally(), of = (x) => `${esc(rdLow(x.l))} ${x.k} of ${x.n}`, weak = T.list.filter((x) => x.k < x.n).slice(0, 2), C = Q.cur;
    let h = `<h4>Read the position first</h4><label class="tog"><input type="checkbox" id="bqRdOn" ${on ? 'checked' : ''} onchange="BQ.rdSet(this.checked)"><span>Before each roll, name the kind of position and the favourite</span></label>`;
    if (on && Q.open && C && C.q && !C.rd && !C.look && C.state === 'ask') h += '<p class="small muted">It starts with the next position.</p>';
    if (!T.n) return h + (on ? '<p class="small muted" id="bqRdLine">No readings yet.</p>' : '');
    const line = `Reading: ${T.k} of ${T.n}${weak.length ? `; ${weak.map(of).join(', ')}` : ''}`;
    h += `<details class="small" id="bqRdAll" ${Q.rd.all ? 'open' : ''}><summary id="bqRdLine" onclick="BQ._rdFold('all', !this.parentNode.open)">${line}</summary><table class="mini bqrdt"><tr><th>Kind</th><th>Right</th></tr>`;
    for (const x of T.list) h += `<tr><td>${esc(PG.READ.name(x.l))}</td><td>${x.k} of ${x.n}</td></tr>`;
    return h + `<tr><td>The favourite</td><td>${T.f} of ${T.fn}</td></tr></table><p class="small muted">The first reading of a position each day counts. A wrong answer counts under the first kind that fits.</p></details>`;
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
    if (TARGET === 'tile') h += `<button id="bqMqChip" class="${F.mq ? 'on' : ''}" onclick="BQ.${F.mq ? 'mqLeave' : 'mqOpen'}()">Morning quiz <span class="n">${esc(mqState())}${mhChip(MQ.doc) ? ` · ${esc(mhChip(MQ.doc))}` : ''}</span></button>${F.mq ? '<button id="bqMqRead" onclick="BQ.mqOpen()">Read the lesson</button>' : ''}`;     // (U5; U5+ the Highs; 31 December 2026, the user: on, a tap turns it off and stays here)
    if (ibOn()) h += `<button id="bqIbChip" class="ibbtn" onclick="BQ.ibOpen()">${ibLabel()}</button>`;
    h += '</div>';
    h += rdFocusHtml();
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
    let sample = null; try { sample = window.claude && claudeIn(await window.claude.use('sample')); } catch (e) { sample = null; }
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
  // (K46) old: from a copy the store has not confirmed: shown, never written back (it would put an earlier visit's runs over
  // today's), and the once-a-visit check waits for a confirmed one
  const paLast = (s) => ((s && s.runs) || []).reduce((a, r) => { const t = String((r && (r.upd || r.at)) || ''); return t > a ? t : a; }, '');      // a state's last sign of life
  function paFromDb(d, old) {
    if (PA.run) return;           // this page's own run is the newest state
    if (old && PA.st && paLast(d) < paLast(PA.st)) return;      // (an old copy from before what is known here)
    PA.stOld = !!old;
    const db = d && d.kind === 'proactive-state' && Array.isArray(d.runs) ? d : null, loc = jget(KP, {});
    // a second window: the database's word as it is (no merge, no save, no check: the working copy's to do)
    if (!paSole()) { PA.st = db ? JSON.parse(JSON.stringify(db)) : loc.s || paFresh(); return; }
    if (loc.s && loc.unsaved) {
      const m = new Map(); for (const r of (db ? db.runs : []).concat(loc.s.runs || [])) if (r && r.id) m.set(r.id, r);
      PA.st = { ...paFresh(), cur: loc.s.cur || '', runs: [...m.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-PA_MAX) };
      if (db && canon({ cur: db.cur, runs: db.runs }) === canon({ cur: PA.st.cur, runs: PA.st.runs })) jset(KP, { s: PA.st, unsaved: false });
      else if (!PA.inflight && !old) paSave();  // (writes on their way carry it already)
    } else PA.st = db ? JSON.parse(JSON.stringify(db)) : loc.s || paFresh();
    paCheck1();
  }
  // once a visit (in the working copy: at its first state, or when it becomes the working copy): a run still marked in
  // progress was cut short by closing the tile
  function paCheck1() {
    if (PA.checked || PA.stOld || PA.run || !paSole()) return;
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
        : L ? `<p class="small" id="bqPaLateNote">The last Proactive Analysis (on ${esc(L.devName || 'another device')}) finished: ${L.done} written, ${L.failed} failed. ${btn('Add the reading', 'BQ.paEndOpen()', 'small')}</p>`
        : PA.fail && !PA.run ? `<p class="small" id="bqPaFailNote">The Proactive Analysis sent to ${esc(PA.fail.toName || 'another device')} didn't run there: ${esc(PA.fail.err || 'failed')}. ${btn('Show', 'BQ.paEndOpen()', 'small')}</p>` : '' };
  }
  const paNum = (id) => { const el = $(id), t = el ? String(el.value).trim() : ''; return t === '' ? null : Number(t); };
  const paDlg = () => { css(); let el = $('bqPa'); if (!el) { el = document.createElement('div'); el.id = 'bqPa'; el.className = 'bqod'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Proactive Analysis'); document.body.appendChild(el); } return el; };
  const paFmt = (x) => (Math.round(x * 10) / 10).toString();
  // (2026-12-01, evening: "proactive analysis in the blunder quiz could be offloaded to whatever platform is fastest") the
  // copies that publish px (paPx) and are fresh can be chosen to run it; the default is the fastest: another device when
  // both times of a High are known and its is shorter, or when a time is unknown and its speed is over 1.25 times this one's
  // (the hand-off module, 18 December 2026) the fit computers and the pick are the module's (hoCands, hoPick: by the live
  // speed reading, rule C), asked for through the router; the user's choice in the dialog stays
  function paOpen() {
    if (paRqState()) return paRqShow();          // a request of this device's is going on: its overlay
    if (!paCan() || !paLoaded() || PA.run || paOther() || paSecond()) return;
    const M0 = paTodo().length, K = paOld().length, N = pool().length; if (!M0 && !K) return;
    const c = paCal(), el = paDlg(), to = route('proactive'), ons = to.all;
    // (step 7.4c, R1) old: the stale Highs redone after the missing ones (on by itself only when none is missing)
    const old = !M0, D = PA.dlg = { M: M0 + (old ? K : 0), M0, K, old, N, S: null, can: undefined, ons, on: to.dev ? to.dev.id : '' };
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
  // one packet for BG Before and After (it can't read BG Play's database): first line BGPLAY-R1 v2.
  // (hand-off chat 3, R1's packet faults) v2: the cost written in full (String(q.c): the screen bands it as band() does; to
  // 3 decimals an edge cost such as 0.0795 banded wrongly), a Rollout line (a cube card's rollout flag, q.ro/q.roc, was
  // lost), and the kept text escaped: a line starting "===" or a backslash gets a backslash in front (the screen takes it off), so a
  // kept line such as "=== 2 of 3: …" can't split the packet. The screen's page reads v1 and v2.
  const paCost = (c) => (!(c > 0) ? 'best' : `\u2212${c}`);
  const paEsc = (md) => String(md || '').split('\n').map((l) => (/^(===|\\)/.test(l) ? '\\' + l : l)).join('\n');
  function paTen() {
    const L = paOld().slice(0, 10), out = [`BGPLAY-R1 v2`, `${L.length} kept Highs written before the tile's current rules (${TILE_RULES}), largest cost first, for BG Before and After: before = the kept text, after = a new High on the quiz path.`];
    L.forEach((q, i) => {
      const X = xOf(q), P = setup(q);
      out.push('', `=== ${i + 1} of ${L.length}: ${q.id}`, `XGID=${String(q.x).replace(/^XGID=/, '')}`,
        `${q.k === 'M' ? 'Played' : 'Cube action'}: ${q.p} (${paCost(q.c)}), turn ${q.t}, ${P.rules.type === 'match' ? `${P.rules.length}-point match` : 'cash game'} vs ${xOpp(q)}`,
        `Stamp: ${stampLines(xStamp(X)).map((l) => l.t).join(' | ')}`, `Rollout: ${q.ro ? `yes (${q.ro} games a play, ${q.roc || 432} a cube)` : 'no'}`, 'Kept text:', paEsc(X.md));
    });
    return out.join('\n');
  }
  function paCopy10() { const t = paTen(); return paOld().length ? xCopyText(t) : toast('No High written before the current rules in this focus'); }
  function paClose() { const el = $('bqPa'); if (el) el.classList.remove('open'); PA.dlg = null; PA.endFor = null; paint(); }
  // a screen wake lock for the run (released by the browser when the tile is hidden: asked again when it's back)
  async function paLock() { try { if (PA.run && navigator.wakeLock && !PA.wl) { PA.wl = await navigator.wakeLock.request('screen'); PA.wl.addEventListener('release', () => { PA.wl = null; }); } } catch (e) { PA.wl = null; } }
  const paUnlock = () => { try { if (PA.wl) PA.wl.release(); } catch (e) { /* gone */ } PA.wl = null; };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && PA.run) paLock(); });
  // (K45, 23 December 2026) this copy is an older version than another device's (app.js verOld): it starts no run and sends
  // none; one already going finishes the position in hand and ends there (rec.stopped 'older')
  const PA_OLD = 'a newer version of BG Play is out (open it there to update it)';
  const paOldHere = () => { if (!verOld()) return false; toast('A newer version of BG Play is out: reload this page first', 4000); return true; };
  async function paStart() {
    const D = PA.dlg; if (!D || !D.v || PA.run || paOther() || paRqState() || paOldHere()) return;
    const { w0, al, n, per, on, old } = D.v, list = paTodo(old).slice(0, n), redo = list.filter(mhStale).map((q) => q.id);     // (step 7.4c, R1)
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
    if (paOldHere()) return false;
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
  // (part C) on.rv and on.page: xExec's, for a queue job
  // (step 8, H1) on.level ('medium' or 'high'; default 'high') and on.cmp (a quiz play: kept under its own document, xid,
  // with qid, cmp and cmpKey, as xRun keeps one): a Medium or High a phone handed over. Proactive Analysis and the morning
  // Highs pass neither: a High of the game's play under q.id, as before.
  const HI_START = +window.BGP_HI_START || 90000;        // (hidden-check: the review page's first step, or the High is given up)
  async function hiOne(q, R, on) {
    ahStop();                    // (a real analysis: the work ahead, AH, gives way)
    const level = XLV[on.level] ? on.level : 'high', cmp = q.k === 'M' ? String(on.cmp || '') : '', view = on.view || '', id = xref(q, { cmp, cmpB: on.cmpB, view });
    // (bg-anywhere, 12 December 2026) on the background page, on every device: the morning Highs, a Proactive Analysis
    // (by hand too: the simpler code) and an H1 taken from a phone
    const job = R.job = xExec(q, 'deeper', level, { stay: true, bg: true, timeout: PA_TIMEOUT, start: HI_START, draft: on.draft, jobs: on.jobs, step: (m) => { R.step = m; on.paint(); } }, cmp || on.rv || on.page || on.ask || on.job ? { cmp: on.rv ? '' : cmp, ask: on.ask, ...(on.rv ? { pick: cmp ? { name: cmp, b: on.cmpB } : null, view: on.view, said: on.said } : {}), job: !!on.job, rv: on.rv, page: on.page } : undefined);
    const v = await job.p; R.job = null; R.tq += job.held || 0; R.held = (R.held || 0) + (job.held || 0); R.busy = v.busy || '';          // (held: it waited for Claude, clWait)
    if (on.after) await on.after(v);
    if (v.stopped || R.stop || R.quiet) return 'stopped';
    if (v.busy) { R.lastErr = clSays(v.busy); return 'busy'; }          // (refused all that time: no failure)
    const r = v.r || {}, ck = r.check;
    if (v.ok && r.md && !(ck && (ck.failed || ck.factsFailed))) {
      if (q.pos) {                    // (a position's job) into its document, unless that was deleted meanwhile
        const p = r.pos || {}, e = { ...(p.e || {}), ...(on.extra || {}) }, k = p.e ? await posWrite(q.ref, { rank: p.rank, best: p.best, at: new Date().toISOString(), ...(q.pos.q ? {} : { deep: e }) }, q.pos.q ? e : null, null, true) : 'its text did not come back';
        if (k === true) { xLearn(level, Math.round((Date.now() - R.tq) / 1000)); return 'done'; }
        if (k === 'gone') { R.gone = true; return 'stopped'; }
        R.lastErr = xWhyShort(k); return 'failed';
      }
      // no copy text (review 2026-11-30: ~20 KB each would make the collection read on every visit ~7 MB); Copy data
      // for Max effort makes it on demand for such a position (xCopy -> xRun('copy'))
      const b = !cmp ? null : on.cmpB || boardOf(setup(q), cmp), secs = Math.round((Date.now() - R.tq) / 1000), pf = q.it && q.it.pf && r.pos;
      if (on.ask) {                    // (29 December 2026) a question: its answer beside the decision
        const e = ansEntry(xDeeper(q, r, level, secs, on.extra), { q: on.ask, cmp, view, h1: (on.extra || {}).h1 }), k = await ansPut(q.id, e); if (k !== true) { R.lastErr = k; return 'failed'; }
        xLearn(level, secs); if (pf) await pfKeep(r.pos.f, { ...r.pos.e, ...(on.extra || {}) }); return 'done';
      }
      xKeepDeeper(q, r, level, secs, { ...(on.extra || {}), ...(cmp ? { qid: q.id, cmp, cmpKey: b ? pkey(b) : '' } : view ? { qid: q.id, view } : {}), copy: '' }, id);
      if (pf) await pfKeep({ ...r.pos.f, deep: { ...r.pos.e, ...(on.extra || {}) } });      // (Play From Position) as a position too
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
        if (verOld()) { rec.stopped = 'older'; rec.lastErr = PA_OLD; break; }                    // (K45) a newer version seen since: the rest is left to a computer that has it
        // (the queue, 23 December 2026) what a phone asked for meanwhile is written first; it is no position of this run's:
        // not in its counts, and its time (R.qMs) not in its minutes
        if (await hqBetween(R)) paSave();
        if (R.stop || R.quiet) break;
        R.q = q; R.step = 'Starting…'; R.tq = Date.now(); paOvPaint();
        if (rq) await xReread(q);
        // a High made meanwhile (by hand, or another device); (step 7.4c, R1) a redo: only a current one (mhCur)
        if (redo.has(q.id) ? mhCur(q) : xHigh(q)) { R.skipped++; if (rq) rec.skip = R.skipped; R.i++; paSave(); paX(R); continue; }
        // the requester's word before anything is kept
        const res = await hiOne(q, R, { paint: paOvPaint, after: (v) => (!v.stopped && !R.stop && rq ? paCheck(R) : null), extra: { batch: id } });
        R.qMs = (R.qMs || 0) + (R.held || 0); R.held = 0;
        if (res === 'busy') { rec.stopped = R.busy; rec.lastErr = R.lastErr; break; }          // (31 December 2026, the user: it stops; nothing is queued)
        if (res === 'stopped') break;                                     // Stop: nothing kept for the position in hand
        if (res === 'done') { rec.done++; fails = 0; } else {   // no answer, no check, a timeout: counted, and the run goes on
          rec.failed++; fails++; rec.lastErr = R.lastErr || 'failed';      // (bg-anywhere: why, short)
          if (fails >= 2) { rec.stopped = 'failures'; break; }
        }
        R.i++; rec.secs = paSecs(R); paSave(); paX(R); paint();
      }
    } catch (e) { rec.stopped = rec.stopped || 'failures'; R.lastErr = String((e && e.message) || e); }
    finally {
      clearInterval(R.tick); paUnlock();
      if (R.quiet) {           // closed by the requester (it went silent): its record as the database has it, nothing written
        if (R.dbSt) { PA.st = JSON.parse(JSON.stringify(R.dbSt)); jset(KP, { s: PA.st, unsaved: false }); }
      } else {
        if (R.stop && !rec.stopped) rec.stopped = 'user';
        rec.secs = paSecs(R); rec.end = new Date().toISOString(); st.cur = ''; paSave();
      }
      PA.run = null; PA.end = rq ? null : { rec };        // a request's run: no end question here (nobody may be there)
      if (rq) { const el = $('bqPaRun'); if (el) el.classList.remove('open'); }       // (the hand-off module: hoEnd clears x.pa and the busy mark)
      if (!rq && !R.quiet && !R.stop) hoVeto(rec.failed && !rec.done ? 'failed' : 'done', rec.lastErr, { done: rec.done, failed: rec.failed });      // (bg-anywhere: every position failed here)
      rvRunEnd();                                              // BG Play's engine, if it was stopped since the first position
      paOvPaint(); paint(); paPub();
    }
    // (the hand-off module) a taken request's result, for hoEnd: stopped (the requester's Stop, or closed as silent),
    // failed (nothing written, a position failed), part (some written, some failed), done
    if (rq) {
      const got = { done: rec.done, failed: rec.failed, skip: R.skipped || 0 };
      const old = rec.stopped === 'older' || !!R.busy;
      const res = R.stop || R.quiet ? 'stopped' : (rec.failed || old) && !rec.done ? 'failed' : rec.failed || old ? 'part' : 'done';
      return { res, err: res === 'stopped' ? (R.quiet ? 'closed by the requester' : 'stopped by the requester') : rec.lastErr || '', got };
    }
  }
  const paSecs = (R) => Math.round((Date.now() - R.t0 - (R.qMs || 0)) / 1000);        // a run's own seconds
  function paStop() { const R = PA.run; if (!R || R.stop) return; R.stop = true; R.step = HQ.job ? `Stopping, once the analysis for ${HQ.job.rq.fromName || 'your phone'} is written…` : 'Stopping…'; if (R.rq) R.rec.stopBy = PG.dev().name || ''; if (R.job) R.job.cancel(); paOvPaint(); }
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
  // (the hand-off module, 18 December 2026) a run asked for from here that failed there (the request's res failed or part):
  // the computer's reason, and Run it here for the positions still without a High (no automatic retry: the user's budget)
  // (the run's own record says so too: its end can reach this device before the computer's result in the request does)
  const paFailed = (E) => !!(E && E.rq && (E.rq.res === 'failed' || E.rq.res === 'part'
    || (E.rec && E.rec.req === E.rq.id && (/^(older|usage|busy)$/.test(E.rec.stopped) || (E.rec.failed > 0 && (!E.rec.stopped || E.rec.stopped === 'failures'))))));     // ('older': K45)
  function paFailHtml(rq) {
    const nm = esc(rq.toName || 'the other device');
    return `<div class="bqodbox bqpa"><h3>Proactive Analysis on ${nm}: not run</h3><p class="small bad" id="bqPaWhy">${nm} took it but couldn't run it: ${esc(rq.err || 'failed')}.</p>
      <div class="row">${btn('Run it here', 'BQ.paEndHere()', 'primary').replace('<button', '<button id="bqPaHere"')}${btn('Close', 'BQ.paEndSkip()')}</div></div>`;
  }
  function paEndHtml(rec, E) {
    if (!rec) return paFailHtml(E.rq);
    const fw = paFailed(E) ? `<p class="small bad" id="bqPaWhy">${esc(rec.devName || E.rq.toName || 'The other device')} ${/^(older|usage|busy)$/.test(rec.stopped) ? 'stopped before the end' : `couldn't write ${rec.failed || 'them'}`}: ${esc(E.rq.err || rec.lastErr || 'failed')}. ${btn('Run it here', 'BQ.paEndHere()', 'small').replace('<button', '<button id="bqPaHere"')}</p>` : '';
    const why = fw + (rec.stopped === 'usage' && !fw ? '<p class="small bad" id="bqPaUse">Stopped: you are out of Claude usage. Start it again once it has reset; what is written is kept.</p>' : rec.stopped === 'busy' && !fw ? '<p class="small bad" id="bqPaUse">Stopped: Claude was busy all the time. Start it again later; what is written is kept.</p>' : rec.stopped === 'failures' ? '<p class="small bad">Stopped: Claude didn\'t answer twice in a row (a usage limit, or the connection).</p>'
      : rec.stopped === 'user' ? `<p class="small">Stopped by you${rec.stopBy ? ` (on ${esc(rec.stopBy)})` : ''}.</p>` : rec.stopped === 'closed' ? '<p class="small">It stopped when the tile was closed.</p>'
      : rec.stopped === 'older' && !fw ? '<p class="small">Stopped: a newer version of BG Play is out. Reload the page, then start again.</p>'
      : rec.stopped === 'lost' ? `<p class="small bad">Stopped from here: ${esc(rec.devName || 'the other device')} had stopped reporting.</p>` : '');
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
  function paEndOpen() {
    if (!paLate() && !paClosed() && PA.fail) { const rq = PA.fail; PA.fail = null; paRqHide(); PA.end = { rec: null, rq }; const el = paOv(); el.innerHTML = paEndHtml(null, PA.end); return; }     // (the hand-off module: taken, not run)
    const r = paLate() || paClosed(); if (!r) return; paRqHide(); PA.end = { rec: r, rq: PA.req && r.req && PA.req.id === r.req ? PA.req : null }; const el = paOv(); el.innerHTML = paEndHtml(r, PA.end);
  }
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
    PA.fail = null;
    if (E && E.rec) { const st = paSt(), r = st.runs.find((x) => x.id === E.rec.id); let ch = false; if (st.cur === E.rec.id) { st.cur = ''; ch = true; } if (r && r.for && !r.ack) { r.ack = 1; ch = true; } if (ch) paSave(); }   // a requested run's: not offered again
    paEndClose();
  }
  function paEndClose() { PA.end = null; const el = $('bqPaRun'); if (el) el.classList.remove('open'); paint(); }
  // Run it here, from the end panel of a run that failed there: the request's positions still without a High (a redo: a
  // current one), with its percentages, on this device (it needs Claude here)
  async function paEndHere() {
    const E = PA.end, rq = E && E.rq; if (!rq || paOldHere()) return;
    paEndSkip();
    const ok = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false);
    if (!ok) return toast('Claude can\'t be reached from here', 4000);
    if (PA.run || !paHere()) return;
    if (!ENG.weights || typeof showReview !== 'function') return toast('The engine is still loading');
    const redo = new Set(Array.isArray(rq.redo) ? rq.redo : []), m = new Map(questions().map((q) => [q.id, q]));
    const list = (rq.ids || []).map((x) => m.get(x)).filter((q) => q && !(redo.has(q.id) ? mhCur(q) : xHigh(q)));
    if (!list.length) return toast('Each of them has its High now');
    return paRun(list, { w0: +rq.w0 || 0, al: +rq.allow || 0, per: +rq.per || 0, redo: [...redo] });
  }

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
  // (step 8, H1; a queue job) a Medium or High sent by a phone, first in line: not taken within H1_ON (the computer's record says on screen) or H1_OFF
  // (hidden, or not known), the phone runs it itself; the computer's beat in the request while it runs (about H1_BEAT)
  const H1_ON = +window.BGP_H1_ON || 20000, H1_OFF = +window.BGP_H1_OFF || 90000, H1_BEAT = +window.BGP_H1_BEAT || 60000;
  const PA_WHY = { busy: 'a game or another analysis is in progress there', claude: 'Claude can\'t be reached from there', data: 'its quiz data hasn\'t loaded',
    files: 'it can\'t load its files now (hidden over an hour)', older: 'BG Play there is an older version (open it there to update it)' };      // (files: the hand-off module's rule C)
  const paMe = () => { try { return window.PG && PG.dev ? String(PG.dev().id || '') : ''; } catch (e) { return ''; } };
  const snapDoc = (s) => { const d = s && (typeof s.data === 'function' ? (s.exists === false ? null : s.data()) : s); return d ? JSON.parse(JSON.stringify(d)) : null; };
  const paGet = (id) => Promise.resolve().then(() => Q.db.doc('qexp/' + id).get()).then(snapDoc);
  // (K46, 23 December 2026) the store's own word: { ok, d }. ok is false when the read failed or was answered from the copy
  // this device keeps (metadata.fromCache: an earlier visit's, or while the connection is gone), which may be minutes old
  // (the platform refuses a change of a document that isn't there as invalid_argument; not_found: older test pages)
  const noDoc = (e) => !!e && (e.code === 'invalid_argument' || e.code === 'not_found');
  const snapOld = (s) => !!(s && s.metadata && s.metadata.fromCache === true);
  const paGetF = (id) => Promise.resolve().then(() => Q.db.doc('qexp/' + id).get()).then((s) => ({ ok: !snapOld(s), d: snapDoc(s) }), () => ({ ok: false, d: null }));
  // a position's kept document read again (xRefresh reads once a visit): a High made elsewhere since is skipped
  async function xReread(q) { try { const d = await paGet(q.id); if (d && d.v === 1) Q.xd.set(q.id, d); } catch (e) { /* the copy here stays */ } }
  // Why this copy wouldn't take a request now ('' when it would: px). A computer, the quiz's data loaded, a High finished
  // on this device before (Claude has been used from this tile here: no permission prompt waits on an unattended screen),
  // the engine loaded, nothing else going on.
  // (the queue, 23 December 2026) in two: being busy WRITING (a Proactive Analysis, the morning Highs, another job) is a no
  // for a new run (px), not for a queue job, which is written next (hqWhy: x.hq)
  const hqWriting = () => !!(PA.run || MH.run || H1R || HO.job || HQ.job || HQ.going);
  const hqWhy = () => paWhy(true);
  function paWhy(queue) {
    if (TARGET === 'tile' && verOld()) return 'older';       // (K45, 23 December 2026) another device, or the server, has a newer BG Play: nothing offered or taken here
    if (TARGET !== 'tile' || !paCan() || !paLoaded()) return 'data';
    if (!paSole()) return 'busy';                      // (2026-12-02: not the working copy: never offered from here)
    const w = hqWriting(); if ((w && !queue) || !ENG.weights) return 'busy';
    // (bg-anywhere, 12 December 2026) a device that never holds takes it whatever is on screen; any other as before
    if (!bgAny() && ((Q.cur && Q.cur.xrun) || (w ? !!$('rvFrame') : rvAnyOpen()) || (typeof gameActive === 'function' && gameActive()))) return 'busy';
    if (window.PG && PG.dev && PG.dev().mob) return 'busy';
    if (!hoFiles()) return 'files';                   // (the hand-off module: rule C, fault 1)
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
  const paClaude = () => hiHere() > 0 && !pxVetoOf();
  // a failure's reason, short, for the records (qexp/_morning hiWhy, a Proactive run's lastErr)
  const xWhyShort = (t) => String(t || 'failed').replace(/\s+/g, ' ').trim().slice(0, 80);
  // the extras this copy publishes (its status record's x): px, hi; written only when they change
  function paPub() {
    if (TARGET !== 'tile' || !window.PG || !PG.setX || !paSole()) return;
    const why = paWhy(), px = why ? null : 1, hi = hiHere() > 1 ? Math.round(hiHere()) : null;
    const ej = ejFit() ? 1 : null; if (ej !== EJ.x) { EJ.x = ej; PG.setX('ej', ej); }          // (27 December 2026: takes the engine's jobs)
    if (px !== PA.px) { PA.px = px; PG.setX('px', px); }
    const hq = px || !hqWhy() ? 1 : null; if (hq !== PA.hq) { PA.hq = hq; PG.setX('hq', hq); }          // (the queue) takes jobs, now or next
    if (hi !== PA.hi) { PA.hi = hi; PG.setX('hi', hi); }
    // (bg-anywhere) the veto's why; (the hand-off module) else 'files' when rule C is why px is withdrawn
    const pv = pxVetoOf(), pw = why === 'older' ? 'older' : pv ? pv.why : why === 'files' ? 'files' : null;     // (K45: 'older')
     if (pw !== PA.pxWhy) { PA.pxWhy = pw; PG.setX('pxWhy', pw); }
    if (PA.no && Date.now() >= PA.no.until && !PA.run && !HO.job) { PA.no = null; PG.setX('pa', null); }        // a refusal says so for 5 minutes
  }
  const paX = (R) => { if (R.rq) PG.setX('pa', { run: R.rq.id, i: R.i, n: R.list.length }); };
  // the request as the database has it (the listener, or a read); an older copy of this device's own never replaces a newer
  // (K46) old: from a copy the store has not confirmed: shown, but nothing is written on its word (it could be another
  // request's turn by now), and the once-a-visit check waits for a confirmed one
  function paReqFromDb(d, old) {
    const r = d && d.v === 1 && d.kind === 'proactive-request' && d.id ? JSON.parse(JSON.stringify(d)) : null;
    if (r && r.state === 'open' && !old) h1Again(r);       // (step 8, H1; the hand-off module: every kind) a request this device left, open again
    if (r && PA.req && r.id === PA.req.id && String(r.upd || '') < String(PA.req.upd || '')) return;
    PA.req = r; PA.reqOld = !!old;
    hoCheck1();                   // (the hand-off module: a job this tile had taken before it was reloaded)
  }
  function paReqPut(rq) {
    rq.upd = new Date().toISOString(); PA.req = rq;
    const copy = JSON.parse(JSON.stringify(rq));
    PA.rqChain = (PA.rqChain || Promise.resolve()).then(() => Q.db.doc('qexp/_pa-req').set(copy)).catch((e) => { Q.err = 'Saving the request: ' + (e.code || e.message || e); });
    return PA.rqChain;
  }
  // ============================================================= the hand-off (HO) (18 December 2026)
  // claude/handoff-module-spec-2026-12-18.md, section 4: one hand-off for the three kinds that share the one request
  // document qexp/_pa-req (kind proactive-request): Proactive Analysis ('proactive'), the morning quiz's Highs ('morning',
  // marked mq) and one Medium or High a phone sent ('one', marked one). The kind comes from the request (hoKind), so the
  // request's fields stay as they were; every kind now also gets took, res, err and got.
  // The worker (this part): hoTake takes a request for this device (the tests that were paTake's, and the kind's own),
  // writes took {at, dev, name} first (no beat: h1.py's crossed write), x.pa {run, i, n} and PG.setBusy, then the kind's
  // runner (paRun, mhRun, hiOne). hoBeat, on the clock, the poll and the listener: took.beat about every H1_BEAT, the
  // request read about every PA_CHECK (not open: the job in hand stops; Proactive reads its run too, paCheck); the
  // request is read again before anything is kept. hoEnd marks it done with res (done, part, failed, stopped), err and
  // got {done, failed, skip}, for every kind, and withdraws px once (hoVeto) when a run here wrote nothing. A tile
  // reloaded in the middle of a job ends it as failed ("the tile was reloaded") at its next start (choice 7: hoCheck1).
  // Fit (paWhy) with rule C (hoFiles): a computer whose files are not held is fit only while on screen, or hidden for
  // under HO_SHOWN (window.BGP_HO_SHOWN): from about an hour hidden its server refuses them (HTTP 403, fault 1).
  // The requester's part (hoSend, hoStep, hoCancel, hoRestore, hoPick, the attempt log) goes below it.
  // (the queue, 23 December 2026) A Medium or High a phone asks for is now a document of its own (qexp/_hq-<id>, the part HQ
  // below), and that document is the request: hoRun, hoBeat, hoAfter and hoEnd work on the job's own document (J.path),
  // _pa-req or _hq-<id>. 'one' in _pa-req is still taken, from a phone on an older version.
  const HO = { job: null, checked: false, hidAt: document.hidden ? Date.now() : 0, wake: Date.now(), beat: Date.now(), log: null, logChain: null, ended: new Set() };
  const HO_SHOWN = +window.BGP_HO_SHOWN || 60 * 60000;
  const hoKind = (rq) => (rq && rq.one ? 'one' : rq && rq.mq ? 'morning' : 'proactive');
  document.addEventListener('visibilitychange', () => { HO.hidAt = document.hidden ? Date.now() : 0; if (!document.hidden) hoWoke(); });
  // (K46, 23 December 2026) A device that slept judges nobody on what it knew before. Seen live: a phone frozen while the
  // computer took its request and kept the High woke 2 minutes later, found every sign of the computer older than
  // PA_ALIVE (its own, from before the sleep), read the request from its own old copy, wrote "cancelled" over the
  // computer's word and logged the attempt as lost. So: HO.wake is when this page was last shown, started, or came back
  // from a silence of over HO_GAP; every silence is counted from it at the earliest (hoFrom); nobody is judged silent
  // before that device's record is newer than it, or HO_GRACE has passed (hoSure); and the verdict itself reads the request and what it would
  // have made from the store (paGetF: never on this device's own copy), and is put off while the store can't be reached.
  const HO_GRACE = +window.BGP_HO_GRACE || 30000, HO_GAP = +window.BGP_HO_GAP || 90000, HO_AGAIN = 3000;
  // The listener's copy may stay unconfirmed for good (the platform marks a collection too large to read whole so), and what
  // waits for a confirmed one must not wait for ever: the two documents read by themselves, while something waits for them.
  function hoConfirm() {
    if (HO.asking || !Q.db || !Q.xAll || PA.run || HO.job || !paSole() || !(PA.stOld || PA.reqOld)) return;
    const r = PA.req, again = r && r.state === 'open' && H1X.has(r.id) && H1X.get(r.id) !== 'done';
    if (PA.checked && HO.checked && !again && (PA.inflight || !jget(KP, {}).unsaved)) return;
    HO.asking = true;
    Promise.all([paGetF('_pa-req'), paGetF('_proactive')]).then(([a, b]) => { if (b.ok) paFromDb(b.d); if (a.ok) paReqFromDb(a.d); if (a.ok && b.ok) paint(); }).then(() => { HO.asking = false; }, () => { HO.asking = false; });
  }
  function hoWoke() { HO.wake = HO.beat = Date.now(); }
  function hoPulse() { const now = Date.now(); if (now - HO.beat > HO_GAP) HO.wake = now; HO.beat = now; }
  const hoFrom = (t) => Math.max(+t || 0, HO.wake);
  const hoSure = (dev) => !!(dev && dev.at > HO.wake) || Date.now() - HO.wake >= HO_GRACE;
  // rule C: its files held (app.js HELD, the status record's x.held 'ok'), or on screen, or hidden for under HO_SHOWN
  function hoFiles() {
    let held = false; try { held = typeof HELD !== 'undefined' && HELD.m.size > 0 && !HELD.newer; } catch (e) { held = false; }
    return held || !document.hidden || !HO.hidAt || Date.now() - HO.hidAt < HO_SHOWN;
  }
  // a refusal, said in the status record for PA_NO (the requester's x.pa.no): exactly { no, why }
  function hoNo(id, why) { PA.no = { id, why, until: Date.now() + PA_NO }; PA.seen.set(id, PA.no.until); PG.setX('pa', { no: id, why }); }
  // ---- the copy that takes it
  // A request for this device that it hasn't handled: from the listener, the BQ.devs hook (x.pa.to), the clock or H3.
  const paSeen = (id) => (PA.seen.get(id) || 0) > Date.now();
  function hoTake() {
    if (PA.taking || PA.run || H1R || HO.job || HQ.going || !Q.db || TARGET !== 'tile' || !paSole()) return PA.taking;     // (2026-12-02: the working copy's alone)
    return (PA.taking = (async () => {
      try {
        const me = paMe(); if (!me) return;
        const [a, b] = await Promise.all([paGetF('_pa-req'), paGetF('_proactive')]), rq = a.d, pd = b.d;
        if (!a.ok || !b.ok) return;                                      // (K46: not on this device's own old copy; the next tick, poll or word asks again)
        paFromDb(pd); paReqFromDb(rq);
        if (!rq || rq.kind !== 'proactive-request' || rq.to !== me || PA.run || HO.job) return;
        const id = rq.id, kind = hoKind(rq); if (paSeen(id)) return;
        const fin = () => { PA.seen.set(id, Infinity); };
        if (rq.state !== 'open' || rq.took || !(Date.now() - (Date.parse(rq.at) || 0) < PA_REQ_AGE)) return fin();
        if (pd && Array.isArray(pd.runs) && pd.runs.some((r) => r && r.req === id)) return fin();       // taken already
        let why = paWhy();
        if (!why) { const ok = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false); if (!ok) { why = 'claude'; pxVeto('sample'); } }
        if (!why) why = paWhy();                                         // (anything started meanwhile)
        if (why) return hoNo(id, why);
        fin();
        // the positions in the request's order; a record this copy lacks is read by id once, an id still unknown is left out
        const qid = () => new Map(questions().map((q) => [q.id, q])), ids = (Array.isArray(rq.ids) ? rq.ids : []).filter((x) => typeof x === 'string');
        let m = qid(); const miss = [...new Set(ids.filter((x) => !m.has(x)).map((x) => x.replace(/^p-/, '').replace(/-\d+[MRDTPB]$/, '')))];
        if (miss.length && PG.need) { await PG.need(miss); Q.qcache = null; m = qid(); }
        if (PA.run || HO.job || paWhy()) return;
        const list = ids.map((x) => m.get(x)).filter(Boolean);
        // the kind's own tests (step 8, H1: its one position; U5+: still this morning quiz's, and no other copy writes them)
        if (kind === 'one' && (!list[0] || list[0].id !== rq.one)) return hoNo(id, 'data');
        if (kind === 'morning') {
          if (mhOff() || MH.run) return;
          let d = null; try { d = await paGet('_morning'); } catch (e) { d = null; }
          if (d) mqFromDb(d);
          if (!d || d.v !== 1 || d.kind !== 'morning' || d.at !== rq.mq || d.state !== 'done') return;
          if (mhOther(d) && d.hiRun.rq !== rq.id) return;             // another copy writes them already
        }
        // read fresh, then marked taken: took first, with no beat
        const c = await paGetF('_pa-req').then((x) => (x.ok ? x.d : null));
        if (!c) { PA.seen.delete(id); return; }                          // (K46: the store did not answer: asked again)
        if (c.id !== id || c.state !== 'open' || c.took) return;
        if (PA.run || H1R || MH.run || HO.job || paWhy()) return hoNo(id, paWhy() || 'busy');
        const dv = PG.dev(); c.took = { at: new Date().toISOString(), dev: dv.id, name: dv.name || '' };
        const J = HO.job = { id, kind, path: '_pa-req', rq: c, R: null, at: Date.now(), beatAt: Date.now(), chkAt: Date.now(), checking: null, stop: false, ended: false };
        paReqPut(c); hoMark(); PG.setX('pa', { run: id, i: 0, n: list.length }); paPub();
        hoRun(J, list);                                                  // (not awaited: HO.job says it runs)
      } catch (e) { Q.err = 'Taking the Proactive Analysis: ' + ((e && (e.code || e.message)) || e); }
    })().finally(() => { PA.taking = null; }));
  }
  // this copy's status record says it is alive every 45 s while a job is written for another device
  const hoMark = () => PG.setBusy(!!(HO.job || HQ.job || EJ.run.size));
  // the kind's runner; each returns { res, err, got } for a taken request
  async function hoRun(J, list) {
    const c = J.rq; let o = null, err = '';
    try {
      if (J.kind === 'one' && c.where === 'lesson') o = await mqRunJob(J);
      else if (J.kind === 'one') o = await h1Run(J, J.queue ? await hqQ(c) : list[0]);
      else if (J.kind === 'morning') {
        const p = mhStart(list, { at: c.mq, rq: c }); J.R = MH.run && MH.run.rq === c ? MH.run : null;
        o = await p; if (!o || !o.res) { o = null; err = 'another copy is writing them'; }
      } else {
        const p = paRun(list, { w0: +c.w0 || 0, al: +c.allow || 0, per: +c.per || 0, rq: c, redo: Array.isArray(c.redo) ? c.redo : [] }); J.R = PA.run && PA.run.rq === c ? PA.run : null;
        o = await p; if (!o || !o.res) { o = null; err = 'it could not start there'; }
      }
    } catch (e) { err = String((e && e.message) || e); o = null; if (e && e.final) J.final = true; if (e && e.gone) J.none = true; }
    return hoEnd(J, o ? o.res : 'failed', o ? o.err : err, o ? o.got : null);
  }
  // the job in hand stops (the requester's Stop, a cancel after a fall-back): nothing more is kept
  function hoStop(J) {
    if (J.stop) return;
    J.stop = true; const R = J.R;
    if (R && !R.stop) { R.stop = true; if (J.kind === 'proactive') { R.step = 'Stopping…'; if (R.rec) R.rec.stopBy = (R.rq && R.rq.fromName) || 'the other device'; } else R.step = 'Stopped'; }
    if (R && R.job) R.job.cancel();
  }
  // the job's document still asks for it from this copy; and that document on the store's own word, asked for again while
  // only this device's old copy answers (K46)
  const hoOn = (J, d) => !!(d && d.id === J.id && (J.queue ? hqDoc(d) && hqDoc(d).state === 'run' && d.took && d.took.dev === paMe() : d.state === 'open'));
  async function hoGet(J, ms) {
    for (const t = Date.now(); ;) {
      const a = await paGetF(J.path); if (a.ok || Date.now() - t >= ms) return a;
      await new Promise((r) => later(r, Math.min(HO_AGAIN, ms)));
    }
  }
  // before a position's result is kept: the request read again; not open (the requester fell back, cancelled or stopped):
  // nothing kept. The store not answering for HO_GRACE: nothing kept either, but for a queue job, which nobody else writes
  // while this copy holds it: kept (its end is written once the store answers: hqHeal)
  const hoAfter = (J) => async (v) => {
    if (v.stopped || J.stop || (J.R && J.R.stop)) return;
    const a = await hoGet(J, HO_GRACE);
    if (a.ok ? !hoOn(J, a.d) : !J.queue) hoStop(J);
  };
  // while it runs (the clock, the poll, the listener): the requester's word (the listener's at once, else the document
  // read every PA_CHECK) and the beat in the request about every H1_BEAT, for every kind
  // (the queue) a Proactive Analysis taken from a phone and a queue job between two of its positions: both keep their beat
  function hoBeat() { for (const J of [HO.job, HQ.job]) if (J) hoBeat1(J); }
  function hoBeat1(J) {
    if (J.ended || J.checking) return;
    const P = J.queue ? HQ.m.get(J.id) : PA.reqOld ? null : PA.req, mine = () => (J.queue ? HQ.job : HO.job) === J;
    if (P && P.id === J.id && !hoOn(J, P)) hoStop(J);
    if (J.stop) return;
    const now = Date.now(); if (now - J.chkAt < PA_CHECK && now - J.beatAt < H1_BEAT) return;
    const was = J.chkAt; J.chkAt = now;
    const R = J.R;
    const rd = J.kind === 'proactive' && R && R.rec
      ? paCheck(R).then((w) => { if (w) { J.stop = true; if (R.job) R.job.cancel(); } paOvPaint(); return w ? null : R.rqDoc; })      // (its run read too: closed as silent)
      : paGetF(J.path).then((a) => { if (!a.ok) { J.chkAt = was; return null; } if (!hoOn(J, a.d)) { hoStop(J); return null; } return a.d; });       // (K46: an old copy says nothing: read again at the next step)
    J.checking = rd.then(async (d) => {
      if (d && Date.now() - J.beatAt >= H1_BEAT && mine() && !J.ended && !J.stop) {
        J.beatAt = Date.now(); const beat = new Date().toISOString();
        if (J.queue) await hqUp(d, { took: { beat } }); else { d.took = { ...(d.took || {}), beat }; await paReqPut(d); }
      }
    }).catch(() => {}).then(() => { J.checking = null; });
  }
  // px withdrawn for PX_VETO when a run here wrote nothing and failed (not stopped): 'files' when it failed on a refused
  // file (HTTP 403 or 404: rule C, belt and braces), else 'failed'. One rule for every run, handed off or not.
  function hoVeto(res, err, got) {
    if (res !== 'failed' || !got || !(got.failed > 0) || got.done > 0) return;
    pxVeto(/HTTP 40[34]/.test(String(err || '')) ? 'files' : 'failed');
  }
  // the end of a taken job: the request done with its result, for every kind (read fresh: only while still this job's,
  // or marked done by its requester without a result); the extras cleared; the veto
  async function hoEnd(J, res, err, got) {
    if (J.ended) return; J.ended = true;
    if (J.queue) { await hqEnd(J, res, err); if (!J.stop && !(J.R && J.R.busy)) hoVeto(res, err, got); if (!J.gone) { if (!PA.run && !MH.run) rvRunEnd(); paint(); paPub(); } return; }
    if (HO.job === J) HO.job = null;
    if (!J.gone) { hoMark(); PG.setX('pa', null); }
    const d = (await hoGet(J, HO_GRACE)).d, me = paMe();
    if (d && d.id === J.id && (d.state === 'open' || d.state === 'stop' || (d.state === 'done' && !d.res && d.took && d.took.dev === me))) {
      d.state = 'done'; d.res = res || 'failed';
      if (d.res !== 'done') d.err = xWhyShort(err || (d.res === 'stopped' ? 'it stopped' : 'failed')); else delete d.err;
      if (got) d.got = { done: +got.done || 0, failed: +got.failed || 0, skip: +got.skip || 0 };
      await paReqPut(d);
    }
    if (!J.stop) hoVeto(res, err, got);
    if (!J.gone) { rvRunEnd(); paint(); paPub(); }
  }
  // (choice 7) once a visit, once the request is known: a job this device had taken and not ended (its page reloaded or
  // closed in the middle) ends as failed at once, so its requester acts now instead of after PA_ALIVE. Not when the
  // user has just taken this window over from another that may still be running it (SPEC C2, as paCheck1).
  function hoCheck1() {
    if (HO.checked || PA.reqOld || HO.job || PA.run || MH.run || (H1R && !HQ.job) || !Q.db || !Q.xAll || TARGET !== 'tile' || !paSole()) return;
    const me = paMe(), r = PA.req; if (!me) return;
    HO.checked = true;
    if (!r || !r.took || r.took.dev !== me || (r.state !== 'open' && r.state !== 'stop')) return;
    const user = !!(window.PG && PG.soleWhy && PG.soleWhy() === 'user');
    if (user && Date.now() - (Date.parse(r.took.beat || r.took.at) || 0) < 180000) return;
    hoEnd({ id: r.id, kind: hoKind(r), path: '_pa-req', rq: r, gone: true, ended: false, stop: false }, 'failed', 'the tile was reloaded', null);
  }
  // ============================================================= the queue (HQ) (23 December 2026)
  // The user, 18 December 2026: ask from the phone, several in a row, and put it away. One job, one document
  // qexp/_hq-<id>: v 1, kind 'queue-job', id, at, upd, from, fromName, level, cmp, where, replace, one (the decision), ref
  // (the kept document's id), title (a plain line), state ('wait' | 'run' | 'done' | 'failed' | 'cancelled' | 'here': the
  // phone wrote it itself), mob 1 (a phone asked: the push, PU), to, toName ('' when no computer was ready at the tap: then the phone never takes it back by
  // itself), took {dev, name, at, beat}, tried [device ids], err, end, seenAt;
  // (part C) item (from a review page: the review's item, hqItem), page (what the asking device's page adds to the prompt: xExec); cx 1 once its asker is done with it (a
  // computer's claim that crosses a cancel then can't open it again). qexp/_hq is the bell { at, id }, written after a
  // job is written, cancelled or put back: a hidden computer reads that one document, and the jobs only when it changed.
  // Which copy writes a job is settled on the job's own document: a lease (doc.acquire), a read the store confirmed, then
  // the claim (hqClaim), on the computer ('run') and on the phone ('here') alike. Changes are merges (doc.update).
  // A computer writes the oldest that no other has, one at a time, and every fit computer writes at once (hqNext); also between the positions of a Proactive
  // Analysis and of the morning Highs, and before those start (hqBetween). A job that fails goes once to the next fit
  // computer, else ends as failed with the reason.
  // (positions, 24 December 2026) A Medium, a High or a typed question of "Analyze a position": the same document with v 2,
  // where 'pos', one 'x-<position>-<the play and the question, as a short code>', ref the position (pos/<ref>) and pos
  // { xgid, sel, best, q, sw, pal, ro }: what its page there would use (posQ). v 2 because BG Play before it reads
  // v 1 alone: a computer on an older version never sees one, so it can't take it and fail it.
  // (29 December 2026) v 5: the morning lesson (where 'lesson': the part morning-job.js; v 4 was the one that chose its problems another way); not in the list of explanations. v 3, for the same reason: a job with ask (a typed question; said: { text, deep [{ q, text }] }, what the page had said before), view
  // 'cube', cmp from a review (cmpB: its board), or page.ro with results (h1About, h1V).
  // (31 December 2026) v 6, level 'quick': a quick explanation Claude refused; the device that asked writes it itself (claude-busy.js): no computer's work.
  // hold and bz { why, at, next }: a job that waits for Claude on its computer, and one that is back in line for that reason (the same part).
  const HQ_NET = +window.BGP_HQ_NET || 5 * 60000, HQ_SECOND = +window.BGP_HQ_SECOND || 45000, HQ_TTL = 30000, HQ_SOON = 2000, HQ_KEEP = +window.BGP_HQ_KEEP || 40, HQ_LOOK = 5000;
  const HQ = { held: new Map(), m: new Map(), snap: new Set(), job: null, going: null, tok: Math.random().toString(36).slice(2, 8), bell: '', askAt: 0, lookAt: 0, due: new Map(), heal: new Map(), healing: false, hint: '', lost: new Map(), log: null, n: { bell: 0, jobs: 0 } };
  const hqId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`;
  const hqOpen = (d) => !!d && (d.state === 'wait' || d.state === 'run'), hqWork = (d) => hqOpen(d) && d.level !== 'quick';          // (hqWork: a computer's)
  // who has tried it: also the computer it died on, unless it only waited for Claude there
  const hqTried = (d) => (d.state === 'run' && d.took && !d.hold ? hqUnion(d.tried, d.took.dev) : d.tried);
  const hqOrder = (a, b) => (String(a.at) < String(b.at) ? -1 : String(a.at) > String(b.at) ? 1 : a.id < b.id ? -1 : 1);
  const hqUnion = (...a) => [...new Set(a.flat().filter(Boolean))];
  function hqDoc(d) {
    if (!d || !(d.v === 1 || (d.v === 2 && d.pos) || (d.v === 3 && !d.pos) || (d.v === 5 && d.where === 'lesson') || (d.v === 6 && d.level === 'quick')) || d.kind !== 'queue-job' || !d.id) return null;
    const j = JSON.parse(JSON.stringify(d)); if (!Array.isArray(j.tried)) j.tried = []; if (j.cx && hqOpen(j)) j.state = 'cancelled'; return j;
  }
  // a job as seen (the listener, a query, a read): the newest word stays; sure: a single read the store confirmed
  function hqSee(d, sure) { const j = hqDoc(d), o = j && HQ.m.get(j.id); if (j && (sure || !o || String(j.upd || '') >= String(o.upd || ''))) { if (o && o.upd !== j.upd) HQ.lost.delete(j.id); HQ.m.set(j.id, j); ibSoon(); if (o && o.state === 'run' && j.state !== 'run' && !o.hold) clFreed(); } }
  const hqKey = (b) => (b && b.kind === 'queue-bell' ? `${b.at} ${b.id}` : '');
  function hqFromDb(L, bell, old) {
    for (const d of L) { hqSee(d); if (!old) h1Crossed(d); }
    if (old) return;                          // (K46: this device's own old copy: shown, nothing else)
    const ids = new Set(L.map((d) => d && d.id)); for (const id of HQ.snap) if (!ids.has(id)) HQ.m.delete(id);       // pruned
    HQ.snap = ids; HQ.askAt = Date.now(); HQ.sure = true; HQ.bell = hqKey(bell); clBell(bell); ibSoon(); qkTick();
  }
  // one job read by itself, on the store's own word: { ok, d }
  async function hqRead(id, W) { if (W) return W.read(id); const a = await paGetF('_hq-' + id); if (a.ok) { if (a.d) hqSee(a.d, true); else { HQ.m.delete(id); ibSoon(); } } return { ok: a.ok, d: hqDoc(a.d) }; }
  // a change: only the fields that change (doc.update merges, so two devices changing different fields don't lose each
  // other's); upd always goes forward, whatever this device's clock says
  function hqUp(d, patch, W) {          // (W: another kind of job by the same rules, the engine's: EJ below)
    const k = (W || HQ).m.get(d.id), up = Math.max(Date.now(), ...[d, k].map((x) => (Date.parse((x && x.upd) || '') || 0) + 1)), p = JSON.parse(JSON.stringify({ ...patch, upd: new Date(up).toISOString() }));
    const full = JSON.parse(JSON.stringify(k && String(k.upd) > String(d.upd) ? k : d));
    for (const [f, v] of Object.entries(p)) full[f] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(full[f] || {}), ...v } : v;
    const D = Q.db.doc('qexp/' + (W ? W.pre : '_hq-') + d.id);
    return Promise.resolve().then(() => (typeof D.update === 'function' ? D.update(p) : D.set(full))).then(() => { if (W) { W.see(full); return W.m.get(d.id) || full; } hqSee(full); return HQ.m.get(d.id); });
  }
  // (only its own fields: "Try now" (go, claude-busy.js) and the engine jobs' word stay as they are)
  function hqRing(id, go) { return Promise.resolve().then(() => { const D = Q.db.doc('qexp/_hq'), b = { v: 1, kind: 'queue-bell', at: new Date().toISOString(), id, ...(go ? { go } : {}) }; return typeof D.update !== 'function' ? D.set(b) : D.update(b).catch((e) => { if (!noDoc(e)) throw e; return D.set(b); }); }).catch(() => {}); }
  // The claim, on either side. fits(d): still to be had; patch(d): what the claim writes. Resolves to the job as claimed;
  // null: not now (another has the lease, the store didn't answer itself, or the lease ran out meanwhile): again at the
  // next step; false: no longer to be had (HQ.m says why). The lease's holder is this page (a device can have two windows).
  async function hqClaim(id, fits, patch, W) {
    const D = Q.db.doc('qexp/' + (W ? W.pre : '_hq-') + id), t0 = Date.now(), holder = `${paMe()}:${HQ.tok}`; let lease = typeof D.acquire === 'function';
    if (lease) {
      try {
        const a = await D.acquire({ holder, ttlMs: HQ_TTL });
        if (!a || !a.acquired) {          // (expiresAt: an RFC 3339 string. 30 December 2026: not waited for: the holder lets go as soon as its claim is written, and a phone
          // that has just sent a game is about to. Asked again after HQ_SOON, then after as long as the lease has been held: at most 5 times in one)
          const x = a && (typeof a.expiresAt === 'number' ? a.expiresAt : Date.parse(a.expiresAt)), left = x > t0 ? Math.min(HQ_TTL, x - t0) : HQ_SOON, wait = Math.min(left, Math.max(HQ_SOON, HQ_TTL - left));
          (W || HQ).lost.set(id, t0 + wait); if (x > t0) later(hqKick, wait + 200);
          return null;
        }
      }
      catch (e) { if (!e || e.code !== 'capability_removed') return null; lease = false; }
    }
    const a = await hqRead(id, W); if (!a.ok) return null;
    const none = !a.d && W && W.blank ? W.blank(id) : null; if (none) a.d = none;          // (EJ: no document yet: the claim makes it)
    if (!a.d || !fits(a.d)) return false;
    if (Date.now() - t0 > HQ_TTL * 2 / 3) return null;                        // (this page slept in between: the lease may be another's by now)
    const p = patch(a.d); let c = null;
    try { c = none ? await W.make({ ...none, ...p }) : await hqUp(a.d, p, W); } catch (e) { return null; }
    // (the claim is written, so the lease has done its work: renewed for its shortest time, for there is no giving it back; a
    // job that fails at once is then the next computer's at once)
    if (lease) { Promise.resolve().then(() => D.acquire({ holder, ttlMs: 1000 })).catch(() => {}); return c; }
    // no lease on this platform: a moment for a crossed write to land, then it must still name this device
    await new Promise((r) => later(r, 1500));
    const b = await hqRead(id, W); if (!b.ok) return null;
    return b.d && b.d.state === p.state && (!p.took || (b.d.took && b.d.took.dev === p.took.dev && b.d.took.at === p.took.at)) ? b.d : false;
  }
  // a running job whose computer has given a sign of life within PA_ALIVE (its beat, or its status record naming the job)
  function hqAlive(d) {
    if (HQ.job && HQ.job.id === d.id) return true;
    const now = Date.now(), k = d.took || {}; if (now - (Date.parse(k.beat || k.at) || 0) < PA_ALIVE) return true;
    let v = null; try { v = PG.devs().find((x) => x.id === k.dev); } catch (e) { v = null; }
    return !!(v && v.at && now - v.at <= PA_ALIVE && v.x && v.x.qr === d.id);
  }
  // the attempt log (qexp/_ho): one entry an attempt, from the store's own copy (a hidden computer's may be old)
  // more: what the live figures are read from (hid, wk: the computer hidden, and awake by the wake word, when it took the job)
  function hqLog(d, res, why, more) {
    const n = d.tried.length + 1, k = d.took || {}, t = new Date().toISOString();
    const e = { job: d.id, rq: n > 1 ? `${d.id}/${n}` : d.id, kind: 'one', from: d.from, to: k.dev || d.to || '', toName: k.name || d.toName || '', at: d.at, ...(k.at || !res ? { took: k.at || '' } : {}), end: res ? t : '', res: res || '', why: why ? xWhyShort(why) : '', n: 1, try: n, ...(more || {}) };
    hqLogPut(e);
  }
  function hqLogPut(e) { HQ.log = (HQ.log || Promise.resolve()).then(async () => { await HO.logChain; const a = await paGetF('_ho'); if (a.ok && a.d && Array.isArray(a.d.list)) HO.log = a.d; hoLog(e); await HO.logChain; }).catch(() => {}); }
  // ---- the computer
  const hqAbout = () => { const me = paMe(), now = Date.now(); let L = []; try { L = PG.devs(); } catch (e) { L = []; } return L.some((d) => d.id !== me && d.at && now - d.at < h3Age()); };
  // a hidden computer's look (its listener can be minutes late): the bell; the jobs when it changed, or every HQ_NET
  // (24 December 2026) fast: the wake word's pace (WK below). Resolves to true when every read was answered
  async function hqLook(fast) {
    const now = Date.now(); if (!fast && (now - HQ.lookAt < HQ_LOOK || !(hqAbout() || wkOn()))) return false;
    HQ.lookAt = now; HQ.n.bell++;
    const b = await paGetF('_hq'), k = b.ok ? hqKey(b.d) : HQ.bell;
    if (b.ok) { ejBell(b.d); clBell(b.d); }
    let ok = b.ok; const w = (b.d && b.d.w) || ''; if (w && w !== HQ.w) { HQ.w = w; wkRead(); }          // (LK: the word has a decision)
    if (k !== HQ.bell || now - HQ.askAt >= HQ_NET) await hqFind(b.ok ? b.d : null).then((r) => { ok = ok && r; });
    return ok;
  }
  // the jobs, by a query (it may be answered from an old copy: good for finding one, never for claiming it)
  async function hqFind(bell) {
    try {
      const c = Q.db.collection('qexp'); if (typeof c.where !== 'function') return false;
      HQ.n.jobs++; const s = await c.where('kind', '==', 'queue-job').get(); for (const d of s.docs) hqSee(d.data());
      const id = bell && bell.id; if (id && snapOld(s) && !(await hqRead(id)).ok) return false;          // (the job the bell names, for sure)
      if (bell) HQ.bell = hqKey(bell); HQ.askAt = Date.now(); return true;
    } catch (e) { return false; /* at the next look */ }
  }
  // the poll: a device whose record names a job (x.qj) this copy has not heard of
  function hqHint() {
    let L = []; try { L = PG.devs(); } catch (e) { L = []; }
    const d = !hqWhy() && L.find((x) => x.fresh && x.x && x.x.qj && x.x.qj !== HQ.hint && !HQ.m.has(x.x.qj));
    if (d) { const id = d.x.qj; HQ.hint = id; hqRead(id).then((a) => { if (!a.ok) HQ.hint = ''; hqKick(); }); } else hqKick();
  }
  // The next job for this copy, or null: { j, fail }. Every computer works the pick out for itself, as the phone does.
  // (24 December 2026: both computers at once) A job that no live computer has, oldest first, goes to a fit computer that is
  // writing none, a free one before one in the middle of a run of its own, then the fastest; the next job to the next such
  // computer, and so on; this copy takes the one that falls to it. One that falls to another is taken here only when it still
  // waits HQ_SECOND after that one should have taken it. A computer gone silent holds nothing up: its job is taken over like
  // one that failed there. (Two that take the same job all the same: the lease on its document, hqClaim.)
  const hqRuns = () => new Set([...HQ.m.values()].filter((j) => j.state === 'run' && j.took && hqAlive(j)).map((j) => j.took.dev));          // the computers writing one now
  // (25 December 2026) the computer that asked writes its own, if it is free: nothing starts it sooner
  const hqOwn = (j) => (a, b) => (b.id === j.from ? 1 : 0) - (a.id === j.from ? 1 : 0) || hqFirst(a, b);
  const hqFirst = (a, b) => (b.free ? 1 : 0) - (a.free ? 1 : 0) || (PG.rank ? PG.rank(a, b) : b.sc - a.sc);
  function hqNext() {
    const me = paMe(), now = Date.now(); let J = [...HQ.m.values()].filter(hqWork).sort(hqOrder);
    if (!me || !J.length || hqWhy()) return null;
    // (Claude refuses: nothing new meanwhile, then the first in line alone; and a quick explanation that waits goes before the next High)
    const G = clGate(), wait = G ? G.until - now : qkWaits() ? CL.freed + CL_FIRST - now : 0; if (wait > 0) { if (wait < 864e5 && !HQ.gateT) { HQ.gateT = true; later(() => { HQ.gateT = false; hqKick(); }, Math.min(wait, 60000) + 50); } return null; }
    if (G && G.first) J = J.filter((j) => j.state === 'wait').slice(0, 1);
    const runs = hqRuns(), given = new Set(); let L0 = []; try { L0 = PG.devs(); } catch (e) { L0 = []; }
    for (const j of J) {
      const dead = j.state === 'run'; if (dead && (!j.took || j.took.dev === me || hqAlive(j))) continue;           // (this device's own: hqHeal)
      if ((HQ.lost.get(j.id) || 0) > now) continue;                       // (another is claiming it at this moment)
      const tried = hqTried(j), A = hoCands({ queue: true, tried }), mine = !tried.includes(me);
      // two computers tried it, or this one did and no other is there to: it ends as failed
      if (tried.length >= HO_TRIES || (!mine && !A.length && now - (Date.parse(j.upd) || 0) > PA_ACCEPT)) return { j, fail: true };
      const L = A.filter((d) => !runs.has(d.id));
      if (mine) { const d = PG.dev(); L.push({ id: me, sc: +d.sc || 0, me: true, free: !PA.run && !MH.run }); }
      const top = L.sort(hqOwn(j)).find((d) => !given.has(d.id)); if (!top) continue;
      if (top.me) return { j };
      given.add(top.id); if (!mine) continue;
      const v = L0.find((x) => x.id === top.id);
      let w = HQ.due.get(j.id); if (!w || w.to !== top.id || (v && v.x && v.x.px !== 1)) { HQ.due.set(j.id, w = { to: top.id, t: now }); if (!HQ.dueT) { HQ.dueT = true; later(() => { HQ.dueT = false; hqKick(); }, HQ_SECOND + 100); } }
      if (now - w.t >= HQ_SECOND) return { j };
    }
    return null;
  }
  // Where a waiting job stands: { place, dev, name }. The jobs being written, and the older ones waiting, are dealt out to the fit
  // computers by the same rule (every job counted as long as another), so its place is the one in the line of the computer
  // that will write it, and only what really goes before it counts. dev '': no fit computer is known.
  function hqPlan(id) {
    const me = HQ.m.get(id), J = [...HQ.m.values()].filter(hqWork).sort(hqOrder), n = new Map(), my = paMe(); if (!me) return { place: 1, dev: '', name: '' };
    const all = hoCands({ queue: true }); if (my && !PG.dev().mob && !hqWhy()) { const d = PG.dev(); all.push({ id: my, name: d.name || '', sc: +d.sc || 0, free: PA.px === 1 }); }
    for (const x of hqRuns()) n.set(x, 1);
    for (const j of J) {
      if (j.state === 'run' && hqAlive(j)) continue;
      const tried = hqTried(j), L = all.filter((d) => !tried.includes(d.id)), c = (d) => n.get(d.id) || 0;
      const d = L.sort((a, b) => c(a) - c(b) || hqOwn(j)(a, b))[0]; if (!d && j.id !== id) continue;
      if (d) n.set(d.id, c(d) + 1);
      if (j.id === id) return d ? { place: c(d), dev: d.id, name: d.name } : { place: 1 + J.filter((x) => x.id !== id && (x.state === 'run' ? hqAlive(x) : hqOrder(x, me) < 0)).length, dev: '', name: '' };
    }
    return { place: 1, dev: '', name: '' };
  }
  function hqKick() { ejKick(); if (Q.db && !PA.taking && !hqWriting() && hqNext()) hqDrain(); }
  // the jobs for this copy, one after another; halt(): stop after the one in hand (a Proactive Analysis told to stop)
  function hqDrain(halt) {
    return HQ.going || (HQ.going = (async () => {
      for (let i = 0; i < 100 && !hqWhy() && !(halt && halt()); i++) {
        if (document.hidden) await hqLook();
        const n = hqNext(); if (!n || ((await hqTake(n)) === null && !((HQ.lost.get(n.j.id) || 0) > Date.now()))) return;          // (one that another is claiming: the next one)
      }
    })().catch((e) => { Q.err = 'Taking a queued analysis: ' + ((e && (e.code || e.message)) || e); }).then(() => { HQ.going = null; HQ.due.forEach((v, k) => { if (!hqOpen(HQ.m.get(k))) HQ.due.delete(k); }); paPub(); wkPace(); }));
  }
  // between two positions of a run here (R), and before its first: the jobs first; true when any was written
  async function hqBetween(R) {
    if (hqWhy()) return false;
    const t = Date.now(), n = HQ.done || 0;
    await hqDrain(() => R.stop || R.quiet);
    R.qMs = (R.qMs || 0) + Date.now() - t;
    return (HQ.done || 0) > n;
  }
  // one job claimed and written; null: not now
  async function hqTake({ j, fail }) {
    if (!fail) {
      const ok = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false);
      if (!ok) { pxVeto('sample'); return null; }
      if (hqWhy()) return null;
    }
    const v = PG.dev(), at = new Date().toISOString(); let lost = null;
    const c = await hqClaim(j.id, (d) => d.state === 'wait' || (d.state === 'run' && !!d.took && d.took.dev !== v.id && !hqAlive(d)), (d) => {
      const dead = d.state === 'run', tried = hqTried(d); if (dead) lost = d;
      return fail || tried.length >= HO_TRIES ? { state: 'failed', tried, err: dead ? 'it stopped reporting' : d.err || 'no computer took it', end: at } : { state: 'run', ...(d.hold ? { hold: null } : {}), tried, to: v.id, toName: v.name || '', took: { dev: v.id, name: v.name || '', at, beat: '' } };
    });
    if (lost && c) { hqLog(lost, 'lost'); drDel(lost.id, lost.took.at); }
    if (c && c.state === 'failed') puEnded(c);
    if (!c || c.state !== 'run') return c;
    const J = HQ.job = { id: c.id, kind: 'one', queue: true, path: '_hq-' + c.id, rq: c, R: null, at: Date.now(), beatAt: Date.now(), chkAt: Date.now(), checking: null, stop: false, ended: false, more: { hid: document.hidden ? 1 : 0, wk: wkOn() ? 1 : 0 } };
    hoMark(); PG.setX('qr', c.id); paPub();
    const R = PA.run || MH.run; if (R) R.step = c.from === v.id ? 'First, the explanation you asked for…' : `First, an analysis for ${c.fromName || 'another device'}…`;
    paint(); await hoRun(J, []);
    return c;
  }
  // the quiz's question of a job, its game's record read by id when this copy lacks it; (part C) or the decision made from
  // the item that came with the job: nothing else is needed. One that can't be written anywhere (final) is not passed on.
  async function hqQ(c) {
    const no = (m) => { throw Object.assign(new Error(m), { final: true }); };
    if (c.where === 'lesson') return null;
    if (isPos(c)) {
      if (!/^XGID=/.test(String(c.pos.xgid || ''))) no('its position did not come with it');
      const t0 = Date.now(); let a = await jobGetF(c);
      while (!a.ok && c.pos.q && Date.now() - t0 < HO_GRACE) { await new Promise((r) => later(r, HO_AGAIN)); a = await jobGetF(c); }       // (what was said before goes into a question's prompt)
      if (a.ok && !a.doc) throw Object.assign(new Error('the position was deleted'), { gone: true });
      if (!a.ok && c.pos.q) throw new Error('the database did not answer');
      return posQ(c, a.doc);
    }
    if (c.item || /^d-/.test(String(c.one))) {
      let q = null; try { q = xItemQ(c.one, c.item, (c.item || {}).opp); } catch (e) { no(e.message); }
      if (c.view === 'cube') return q;          // (the cube before the roll: whatever the roll then left to play)
      const plays = q.k === 'M' ? R.legalPlays(q.it.board, q.it.dice[0], q.it.dice[1]).plays : null, n = plays ? plays.size : 2, moved = q.k !== 'M' || q.it.played.after.some((v, i) => v !== q.it.board[i]);
      if (c.cmp && c.where === 'review' && !(plays && Array.isArray(c.cmpB) && c.cmpB.length === 26 && plays.has(R.key(c.cmpB)))) no('the play asked about is not a legal play of this roll');
      if (!moved || n < 2) no(moved ? 'this roll has only one legal play' : 'no checker can move with this roll');
      return q;
    }
    const f = () => questions().find((x) => x.id === c.one); let q = f();
    if (!q && PG.need) { await PG.need([String(c.one).replace(/^p-/, '').replace(/-\d+[MRDTPB]$/, '')]); Q.qcache = null; q = f(); }
    if (!q) throw new Error('its quiz data doesn\'t have the position');
    return q;
  }
  // the end of a job (hoEnd): done; or failed: back to waiting for the next fit computer, once, else failed with its reason
  // (31 December 2026) let go because Claude refused (J.R.busy): back in line as it was, no try counted
  async function hqEnd(J, res, err) {
    const a = await hoGet(J, HO_GRACE), d = hqDoc(a.d), me = paMe(), end = new Date().toISOString(), why = res === 'done' ? '' : xWhyShort(err || 'it stopped'); let over = false; const held = d && (d.hold || d.bz) ? { hold: null, bz: null } : {}, why1 = J.R && J.R.busy, old = d && Date.now() - Date.parse(d.at) >= CL_DAYS;
    try {
      if (a.ok && a.d && a.d.cx && a.d.state === 'run') await hqUp(d, { state: 'cancelled' });           // (a cancel that this copy's claim crossed)
      if (a.ok && hoOn(J, a.d)) {
        if (J.none || (J.R && J.R.gone)) await hqUp(d, { state: 'cancelled', cx: 1, ...held, err: J.noneWhy || 'the position was deleted', ...hqLean(d), end });
        else if (res === 'done') { await hqUp(d, { state: 'done', err: '', end, ...held, ...hqLean(d) }); over = true; }
        else if (why1 && !old) { await hqUp(d, { state: 'wait', took: null, hold: null, err: '', bz: { why: why1, at: end, next: new Date(Date.now() + clStep(why1, CL_STEPS.length)).toISOString() } }); hqRing(d.id); }
        else {
          if (why1) err = `${clSays(why1)} for ${Math.round(CL_DAYS / 864e5)} days`;
          const tried = hqUnion(d.tried, me), nx = !J.final && !why1 && tried.length < HO_TRIES ? hoCands({ queue: true, tried })[0] : null;
          await hqUp(d, nx ? { state: 'wait', tried, ...held, err: why, took: null, to: nx.id, toName: nx.name } : { state: 'failed', tried, ...held, err: why1 ? err : why, end });
          if (nx) hqRing(d.id); else over = true;
        }
      }
    } catch (e) { /* the store is away: hqHeal ends it */ }
    drOff(J); if (d && d.drs) J.more = { ...J.more, drs: d.drs };
    if (HQ.job === J) { HQ.job = null; HQ.done = (HQ.done || 0) + 1; }
    if (!J.gone) { PG.setX('qr', null); hoMark(); }
    if (over && d.where === 'lesson' && res === 'done') later(() => mhGo('made'), 0);          // (its 5 Highs: the one that wrote it starts them, once this job is let go)
    hqLog(J.rq, J.none || (J.R && J.R.gone) ? 'cancelled' : J.stop ? 'stopped' : res, why, J.more); if (over) puEnded(d); hqPrune();
  }
  // finished jobs beyond the newest HQ_KEEP go
  function hqPrune() {
    for (const d of qkAll()) if (d.state === 'wait' && d.from !== paMe() && Date.now() - Date.parse(d.at) > CL_DAYS + 864e5) hqUp(d, { state: 'failed', bz: null, err: 'its device was not there any more', end: new Date().toISOString() }).catch(() => {});
    const L = [...HQ.m.values()].filter((d) => !hqOpen(d)).sort((a, b) => (String(a.end || a.upd) < String(b.end || b.upd) ? 1 : -1));
    for (const d of L.slice(HQ_KEEP)) { HQ.m.delete(d.id); try { const D = Q.db.doc('qexp/_hq-' + d.id); if (typeof D.delete === 'function') Promise.resolve(D.delete()).catch(() => {}); } catch (e) { /* next time */ } }
  }
  // a job this device had taken and is not writing (its page was reloaded or closed in the middle; or its end could not be
  // written): ended now, as done when its analysis is kept (hoCheck1's rule for _pa-req)
  function hqHeal() {
    if (HQ.healing || HQ.job || HQ.going || TARGET !== 'tile' || !Q.db || !Q.xAll || !paSole()) return;
    const me = paMe(), now = Date.now(), j = me && [...HQ.m.values()].find((d) => d.state === 'run' && d.took && d.took.dev === me && now >= (HQ.heal.get(d.id) || 0)); if (!j) return;
    if (PG.soleWhy && PG.soleWhy() === 'user' && now - (Date.parse(j.took.beat || j.took.at) || 0) < PA_ALIVE) return;       // (the other window may still be writing it)
    HQ.healing = true; HQ.heal.set(j.id, now + HO_GRACE);
    Promise.all([hqRead(j.id), jobGetF(j)]).then(([a, k]) => {
      if (!a.ok || !k.ok || HQ.job || HQ.going || !a.d || a.d.state !== 'run' || a.d.took.dev !== me) return;
      const kept = j.where === 'lesson' ? !!(k.d && k.d.job === j.id && k.d.state === 'done') : !!(k.d && k.d.h1 === j.id);
      // (25 December 2026) a computer's own, asked and written here: begun again, twice at most
      if (!kept && (a.d.hold || (j.from === me && !j.mob && (+a.d.again || 0) < 2))) return hqUp(a.d, { state: 'wait', took: null, ...(a.d.hold ? { hold: null, bz: a.d.hold } : { again: (+a.d.again || 0) + 1 }) }).then((c) => { drDel(j.id, j.took.at); hqLog(j, 'lost', 'the tile was reloaded'); return hqRing(c.id); });
      return hoEnd({ id: j.id, kind: 'one', queue: true, path: '_hq-' + j.id, rq: a.d, gone: true, ended: false, stop: false }, kept ? 'done' : 'failed', kept ? '' : 'the tile was reloaded', null);
    }).catch(() => {}).then(() => { HQ.healing = false; hqKick(); paint(); });
  }
  // (end of the worker's part of the hand-off)
  // ---- the copy that asks (the hand-off module's requester side, 18 December 2026)
  // One pick for the three kinds (hoPick among hoCands): a fresh record that publishes px, rule C on its record (its files
  // held, x.held 'ok'; or on screen; or shown within HO_SHOWN), never a computer already tried for this job, nor one that
  // failed this job (or this morning quiz) within PX_VETO (the attempt log); fastest first by the live speed reading
  // (PG.rank: sc to one decimal, then id), never by the remembered time of a High (x.hi goes stale: fault 6; it stays for
  // the dialog's estimate). On a computer (Proactive's dialog default) only one over PG.LEAD_X times as fast as this one.
  // One send (hoSend): the request in the one document with job (the first request of the job) and try, x.pa {req, to},
  // the attempt logged. One step (hoStep) from the clock, the poll, the listener and H1's 1 s timer: the kind's phases
  // and policy (HO_KIND); one cancel (hoCancel: cancelled before took, stop after); one restore after a reload
  // (hoRestore). Every attempt in qexp/_ho (fault 4: the last HO_LOG, written at the send and at the attempt's end).
  const HO_TRIES = 2, HO_LOG = 40;
  // the kind table: the accept limit; not taken or refused; taken, then failed or silent
  const HO_KIND = {
    proactive: { accept: () => PA_ACCEPT, notTaken: 'ask', failed: 'ask' },        // the late or no panel; the end panel with the reason and Run it here (no retry: the user's budget)
    morning: { accept: () => PA_ACCEPT, notTaken: 'next', failed: 'next' },         // the next fit computer (HO_TRIES computers a job), then this phone (mhNext)
    // (one Medium or High: a queue job of its own since 23 December 2026, H1 and HQ; an older phone's 'one' is only taken here)
  };
  const hoList = () => (HO.log && Array.isArray(HO.log.list) ? HO.log.list : []);
  // the devices that failed this job, or this morning quiz, within PX_VETO (res failed, part or lost)
  function hoFailed(o) {
    const s = new Set(), now = Date.now(); if (!o.job && !o.mq) return s;
    for (const e of hoList()) if (e && e.to && ((o.job && e.job === o.job) || (o.mq && e.mq === o.mq)) && /^(failed|part|lost)$/.test(e.res || '') && now - (Date.parse(e.end) || 0) < PX_VETO) s.add(e.to);
    return s;
  }
  // the fit computers, fastest first; o: job, tried (device ids), mq, queue (those that take queue jobs: x.hq, 23 December 2026)
  // (K45, 23 December 2026) never one whose record names an older version than the newest seen, this copy's own included; and
  // none at all from a copy that is older itself (it sends nothing)
  function hoCands(o = {}) {
    const me = paMe(); if (!me || !window.PG || !PG.devs || verOld()) return [];
    let L = []; try { L = PG.devs(); } catch (e) { L = []; }
    const now = Date.now(), tried = new Set(o.tried || []), bad = hoFailed(o);
    L = L.filter((d) => d.id !== me && d.fresh && d.x && (o.queue ? d.x.hq : d.x.px) === 1 && !verOlder(d.ver, verMax()) && !tried.has(d.id) && !bad.has(d.id)
      && (d.x.held === 'ok' || d.vis !== 'off' || !d.visAt || now - d.visAt < HO_SHOWN));      // rule C (a hidden record with no time: its own px says)
    L.sort(PG.rank || ((a, b) => (+b.sc || 0) - (+a.sc || 0)));
    return L.map((d) => ({ id: d.id, name: String(d.name || 'another device'), hi: +d.x.hi > 0 ? Math.round(+d.x.hi) : 0, sc: +d.sc || 0, vis: d.vis, visAt: d.visAt || null, free: d.x.px === 1 }));
  }
  function hoPick(L) {
    const top = L[0]; if (!top) return null;
    const me = PG.dev ? PG.dev() : {};
    return me.mob || top.sc > (PG.LEAD_X || 1.25) * (+me.sc || 0) ? top : null;
  }
  // the one request document is in use: an open (or stopping) request of any kind not yet too old, one being written (its
  // beat), a Proactive Analysis run of it going on, or the morning Highs it asked for. One Medium or High stopped by its
  // phone: only while its run may still be going (the computer marks it done when it has stopped). (Was h1Busy.)
  function hoBusy(c) {
    if (!c || c.kind !== 'proactive-request' || (c.state !== 'open' && c.state !== 'stop')) return false;
    const now = Date.now(), beat = c.took ? now - (Date.parse(c.took.beat || c.took.at) || 0) < PA_ALIVE : false;
    if (c.one) return beat || (c.state === 'open' && now - (Date.parse(c.at) || 0) < PA_REQ_AGE);
    if (now - (Date.parse(c.at) || 0) < PA_REQ_AGE) return true;
    if (beat) return true;
    if (paSt().runs.some((r) => r && r.req === c.id && !r.end && !r.stopped && !paStale(r))) return true;
    return !!(c.mq && MQ.doc && mhFresh(MQ.doc) && MQ.doc.hiRun.rq === c.id);
  }
  // the request written (f: the kind's fields; o: id, job, try), x.pa, the attempt logged
  function hoSend(kind, on, f, o = {}) {
    const me = PG.dev(), at = new Date().toISOString(), id = o.id || 'rq-' + Date.now().toString(36);
    const rq = { v: 1, kind: 'proactive-request', id, at, upd: at, from: me.id, fromName: me.name || '', to: on.id, toName: on.name || '', ids: [], w0: 0, allow: 0, per: 0, state: 'open', ...f, job: o.job || id, try: o.try || 1 };
    paReqPut(rq); PG.setX('pa', { req: id, to: on.id });
    hoLog({ job: rq.job, rq: id, kind, from: me.id, to: on.id, toName: on.name || '', at, took: '', end: '', res: '', why: '', n: rq.ids.length, try: rq.try, ...(f.mq ? { mq: f.mq } : {}) });
    return rq;
  }
  // before it is taken: cancelled; after (took): stopped (the computer stops, nothing is kept). Remembered (H1X), so a
  // crossed write that opens it again is undone (h1Again)
  function hoCancel(c, v) { c.state = c.state === 'open' && c.took ? 'stop' : 'cancelled'; H1X.set(c.id, v || 'cancel'); return paReqPut(c); }
  // qexp/_ho: the listener's copy; this device's entries upserted by request id (one write each, in order)
  function hoLogFromDb(d) { if (d && d.kind === 'handoff-log' && Array.isArray(d.list) && (!HO.log || String(d.upd || '') >= String(HO.log.upd || ''))) HO.log = JSON.parse(JSON.stringify(d)); }
  function hoLog(e) {
    if (!Q.db || !paSole()) return;                 // (a second window writes nothing)
    const L = hoList().slice(), i = L.findIndex((x) => x && x.rq === e.rq);
    if (i >= 0) L[i] = { ...L[i], ...e }; else L.push(e);
    HO.log = { v: 1, kind: 'handoff-log', upd: new Date().toISOString(), list: L.slice(-HO_LOG) };
    const copy = JSON.parse(JSON.stringify(HO.log));
    HO.logChain = (HO.logChain || Promise.resolve()).then(() => Q.db.doc('qexp/_ho').set(copy)).catch(() => {});
  }
  // an attempt's end, once: r the request (or what this device knows of it), res (done, part, failed, stopped, refused,
  // not taken, lost, cancelled, fell), why
  function hoLogEnd(r, res, why) {
    if (!r || !r.id || HO.ended.has(r.id)) return;
    HO.ended.add(r.id);
    const base = hoList().some((x) => x && x.rq === r.id) ? {} : { job: r.job || r.id, kind: hoKind(r), from: paMe(), to: r.to || '', toName: r.toName || '', at: r.at || '', n: Array.isArray(r.ids) ? r.ids.length : 0, try: +r.try || 1, ...(r.mq ? { mq: r.mq } : {}) };
    hoLog({ ...base, rq: r.id, took: (r.took && r.took.at) || '', end: new Date().toISOString(), res: String(res || 'done'), why: why ? xWhyShort(why) : '' });
  }
  // the devices tried for a job (the log, and the one named)
  const hoTried = (job, to) => [...new Set(hoList().filter((e) => e && e.job === job && e.to).map((e) => e.to).concat(to ? [to] : []))];
  // after a reload (or a write that brought it back): this device's open request of each kind, from the document
  // (Proactive's: paRqState reads the document itself)
  function hoRestore() { h1Restore(); mhRestore(); }
  // the step: the clock (src 'tick': a hidden requester reads both documents every PA_CHECK, its listener may be late), the
  // poll ('devs'), the listener ('listen') and the 1 s timer of this phone's jobs ('h1')
  function hoStep(src) {
    if (TARGET !== 'tile' || !Q.db) return;
    hoPulse(); hoRestore();
    const me = paMe(), rq = PA.req;
    // (on screen the listener delivers them; K46: but after waking they are read once, as soon as the store answers itself)
    const woke = !((PA.rqRead || 0) > HO.wake);
    if (src === 'tick' && rq && me && rq.from === me && (rq.state === 'open' || rq.state === 'stop') && (woke || (document.hidden && Date.now() - (PA.rqRead || 0) >= PA_CHECK))) {
      const t = Date.now(); if (!woke) PA.rqRead = t;
      Promise.all([paGetF('_pa-req'), paGetF('_proactive')]).then(([a, b]) => {
        if (a.ok && b.ok) { PA.rqRead = Math.max(t, PA.rqRead || 0); paFromDb(b.d); paReqFromDb(a.d); }
        paRqStep(); mhRqStep(); paint();
      }, () => {});
    } else { paRqStep(); mhRqStep(); }
    if (src === 'tick') h1Read();
    h1Step();
  }
  // The requester's word, read fresh: 'stop' (its Stop: the run stops, nothing more kept), 'quiet' (it closed the run as
  // silent: stop writing anything), else ''. One read at a time.
  function paCheck(R) {
    if (R.checking) return R.checking;
    R.chkAt = Date.now();
    return (R.checking = Promise.all([paGetF('_pa-req'), paGetF('_proactive')]).then(([a, b]) => {
      if (!a.ok || !b.ok) { R.rqDoc = null; return ''; }                 // (K46: this device's own old copy says nothing about the requester)
      const rq = a.d, pd = b.d;
      R.rqDoc = rq && rq.id === R.rq.id ? rq : null;
      const run = pd && Array.isArray(pd.runs) ? pd.runs.find((x) => x && x.id === R.rec.id) : null;
      if (run && run.end) { R.quiet = true; R.dbSt = pd; R.step = 'Closed from ' + (R.rq.fromName || 'the other device'); return 'quiet'; }
      if (!rq || rq.id !== R.rq.id || rq.state !== 'open') { if (!R.stop) { R.stop = true; R.step = 'Stopping…'; R.rec.stopBy = R.rq.fromName || 'the other device'; } return 'stop'; }
      return '';
    }, () => '').then((c) => { R.checking = null; return c; }));
  }
  // ---- the copy that asks
  function paSend(list, o, on) {
    const rq = hoSend('proactive', on, { ids: list.map((q) => q.id), w0: o.w0, allow: o.al, per: Math.round(o.per * 1e4) / 1e4, ...(o.redo && o.redo.length ? { redo: o.redo.slice() } : {}) });     // (step 7.4c, R1: the redo ids)
    PA.rqX = true; PA.rq = { id: rq.id, show: true }; paRqShow();
  }
  // where this device's own request stands, from the two documents (a reload restores it): wait, late (not started after
  // PA_ACCEPT), no (refused), run, quiet (not updated for PA_QUIET), ended; null when there is none going on
  function paRqState() {
    const rq = PA.req, me = paMe(); if (!rq || !me || rq.from !== me || rq.mq || rq.one) return null;      // (U5+: the morning quiz's is its own; step 8, H1: so is one Medium or High's)
    const run = paSt().runs.filter((r) => r && r.req === rq.id).slice(-1)[0] || null, ended = !!(run && (run.end || run.stopped));
    // (the hand-off module, 18 December 2026) the computer marks the request done when its run ends: the run's end is
    // still followed here, once (PA.rqEnd), for the end panel
    // (the hand-off module) taken, then ended as failed with no run record (it never started there, or its page reloaded
    // before its first position): ended too, with the computer's reason
    const fail = !run && rq.state === 'done' && !!rq.took && (rq.res === 'failed' || rq.res === 'part');
    if (rq.state !== 'open' && rq.state !== 'stop' && !(rq.state === 'done' && (ended || fail) && PA.rqEnd !== rq.id)) return null;
    if (ended || fail) return { ph: 'ended', rq, run };     // (stopped with no end: the runner's page reloaded, 'closed')
    const L = PA.rq && PA.rq.id === rq.id ? PA.rq : (PA.rq = { id: rq.id, show: false });
    let dev = null; try { dev = PG.devs().find((d) => d.id === rq.to) || null; } catch (e) { dev = null; }
    if (run) {
      const last = Date.parse(run.upd || run.at) || 0, now = Date.now(), alive = !!(dev && now - dev.at <= PA_ALIVE && dev.x && dev.x.pa && dev.x.pa.run === rq.id);
      return { ph: now - hoFrom(Math.max(last, L.quietFrom || 0)) > PA_QUIET && !alive && hoSure(dev) ? 'quiet' : 'run', rq, run, last, slow: now - last >= PA_SLOW ? Math.max(1, Math.floor((now - last) / 60000)) : 0 };
    }
    const no = dev && dev.x && dev.x.pa && dev.x.pa.no === rq.id ? String(dev.x.pa.why || 'busy') : '';
    if (no) L.no = no;
    if (L.no) return { ph: 'no', rq, why: L.no };
    if (!(Date.now() - (Date.parse(rq.at) || 0) < PA_REQ_AGE) && hoSure(dev)) return { ph: 'old', rq };      // (review: it can no longer be taken)
    return { ph: Date.now() - hoFrom(Math.max(Date.parse(rq.at) || 0, L.waitFrom || 0)) > PA_ACCEPT && hoSure(dev) ? 'late' : 'wait', rq };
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
      // (the hand-off module) the computer marks it done with its result (hoEnd); this device only when the run was
      // closed as silent here (lost), or ended over PA_ALIVE ago and the request is still not done (the computer gone)
      const r = s.run, old = r && Date.now() - hoFrom(Date.parse(r.end || r.upd || r.at)) > PA_ALIVE;
      if (r && s.rq.state !== 'done') {
        if (r.stopped === 'lost') { s.rq.state = 'done'; paReqPut(s.rq); }
        else if (old && !PA.rqEnding) {        // (K46: on the store's own word; the computer's result must not be written over)
          PA.rqEnding = true;
          paGetF('_pa-req').then((a) => { if (a.ok && a.d && a.d.id === s.rq.id) { if (a.d.state === 'open' || a.d.state === 'stop') { a.d.state = 'done'; paReqPut(a.d); } else paReqFromDb(a.d); } }).then(() => { PA.rqEnding = false; }, () => { PA.rqEnding = false; });
        }
      }
      if (PA.rqEnd === s.rq.id) return;
      PA.rqEnd = s.rq.id;
      hoLogEnd(s.rq, s.rq.res || (r && r.stopped === 'lost' ? 'lost' : r && r.stopped === 'older' ? (r.done ? 'part' : 'failed') : r && r.stopped ? 'stopped' : 'done'), s.rq.err || (r && r.lastErr) || '');      // (fault 4)
      const el = $('bqPaRun'), open = PA.rq && PA.rq.show && el && el.classList.contains('open');
      paRqHide();
      // the end panel (with the reason when it failed there: Run it here); none open and no run record: a note in the focus
      if (open && !PA.run && !PA.end) { PA.end = { rec: r, rq: s.rq }; const e = paOv(); e.innerHTML = paEndHtml(r, PA.end); }
      else if (!r) PA.fail = s.rq;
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
  function paRqCancel() { const s = paRqState(); if (!s || s.run) return; hoLogEnd(s.rq, 'cancelled'); hoCancel(s.rq); paRqHide(); PA.rq = null; paRqStep(); paint(); }
  function paRqStop() { const s = paRqState(); if (!s || !s.run || s.rq.state !== 'open') return; hoCancel(s.rq); paOvPaint(); }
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
    const s = paRqState(); if (!s || s.run || paOldHere()) return;
    const rq = s.rq; hoLogEnd(rq, 'fell', s.ph === 'no' ? 'refused' : s.ph); hoCancel(rq, 'fell'); paRqHide(); PA.rq = null; paRqStep(); paint();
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
    hoConfirm();                                       // (K46)
    if (Q.xAll) paCheck1();                            // (2026-12-02: a second window that has just become the working copy)
    hoCheck1(); hqHeal(); paPub(); hoBeat(); hqKick(); mhTick(); mqTick(); h3Read(); wkSay(); wkRead(); ejTick(); drClean(); ahTick(); ibSoon();
    const me = paMe(), rq = PA.req;
    if (rq && me && rq.to === me && rq.state === 'open' && !rq.took && !paSeen(rq.id) && !PA.run && !HO.job) hoTake();
    hoStep('tick');                // (the hand-off module: a request of this device's, every kind)
  }
  // the poll and the status records (progress.js, after each): a fresh device that asks this one (x.pa.to), a stop, a refusal
  function devs() {
    if (TARGET !== 'tile' || !Q.db) return;
    if (verOld()) paPub();                                   // (K45) a newer version just seen in a record: px withdrawn now, not at the next tick
    const me = paMe(); hoBeat();
    if (me && !PA.run && !HO.job) { let L = []; try { L = PG.devs(); } catch (e) { L = []; } if (L.some((d) => d.fresh && d.x && d.x.pa && d.x.pa.to === me && d.x.pa.req && !paSeen(d.x.pa.req))) hoTake(); }
    hqHint(); hoStep('devs');
  }

  // ============================================================= the router (RT) (29 December 2026)
  // The user, 27 December: anything that computes or asks Claude runs in the background, on the fastest device there is. One place
  // says where a piece of work runs and why; every caller that starts one asks it, and keeps only its own screens (the lines,
  // Cancel, "Write it here instead"). Which computer then takes a job is the claiming side's: hqNext, hqPlan, hqClaim and ejKick.
  // route(kind, o) -> { to: 'here' (on the page that asks), 'own' (a computer's own job, on its background page), 'job' (sent to dev) or
  // 'none' (nobody yet), dev { id, name, vis, ... } or null, why (one plain reason), all (the fit computers, fastest first) }
  // Short work is never sent: a trip to a computer takes 1 to 2 s and the writes, about what the work itself takes.
  const RT_SHORT = {
    moves: 'Open Sage\'s moves: you wait for them at the board', ranking: 'the ranking of a decision: a few seconds', quick: 'the quick explanation: its text comes as it is written',
    score1: 'a play\'s score in Play From Position: you wait for it at the board', grade: 'a quiz answer\'s grade: you wait for it', ondemand: 'On demand: one short call', reading: 'the reading drill: worked out at once',
    photo: 'a board photo: the picture would have to travel, and documents are no place for one',
  };
  // Everything else. wait(vis): how long a sent job waits for its computer before the device that asked does it itself (vis: that
  // computer on screen or not). Where they differ there is a reason:
  //   explain   20 s on screen, 90 s hidden or not known: a hidden computer looks every 2 s when it was woken, else about once a minute
  //   score     the same: nobody waits for a finished game's record
  //   roll      20 s always: the user is looking at the bar
  //   lesson    20 s always: the user tapped it and waits (the owner's answer, 29 December 2026)
  //   proactive, highs   a request on a clock of its own (PA_ACCEPT), then asked about, or the next computer
  const RT = {
    explain: { wait: (vis) => (vis === 'on' ? H1_ON : H1_OFF), go: rtExplain }, score: { wait: (vis) => (vis === 'on' ? H1_ON : H1_OFF), go: rtEngine }, roll: { wait: () => EJ_TAKE, go: rtEngine },
    lesson: { wait: () => MQ_WAIT, go: rtLesson }, proactive: { wait: () => PA_ACCEPT, go: rtProactive }, highs: { wait: () => PA_ACCEPT, go: rtHighs }, rollouts: { wait: () => 0, go: rtRollouts },
  };
  const rtTo = (to, why, dev, all) => ({ to, dev: dev || null, why, all: all || [] });
  const routeWait = (kind, vis) => RT[kind].wait(vis);
  function route(kind, o = {}) { if (RT_SHORT[kind]) return rtTo('here', RT_SHORT[kind]); if (!RT[kind]) throw new Error('no such work: ' + kind); return RT[kind].go(o, kind); }
  // A Medium, a High or a typed question, from the card, a review page or a position. A computer that takes queue jobs writes its own out
  // of sight; one that cannot take it (its Claude not used yet or refused, one that holds) sends it as a phone does, not from a
  // second window. why 'no', 'older' or 'no computer': the words the callers know. window.BGP_OWNQ 0: a computer's own on the page that asks (tests)
  function rtExplain() {
    if (TARGET !== 'tile' || !Q.db || !window.PG || !PG.dev) return rtTo('here', 'no');
    const me = PG.dev(), all = hoCands({ queue: true });
    if (!me.mob) {
      if (window.BGP_OWNQ !== 0 && bgAny() && !hqWhy()) return rtTo('own', 'its own background page', { id: me.id, name: me.name || '', vis: 'on' }, all);
      return window.BGP_OWNQ !== 0 && paSole() && all.length ? rtTo('job', 'this computer cannot take it now', all[0], all) : rtTo('here', 'no', null, all);
    }
    if (verOld()) return rtTo('here', 'older');                            // (K45: an older version sends nothing)
    const on = hoPick(all); return on ? rtTo('job', 'the fastest computer that is ready', on, all) : rtTo('here', 'no computer');
  }
  // The engine's jobs: a finished game to score, "Roll out" by hand. Only from a device that holds its work during a game (a phone, a
  // tablet, a small computer: sends); a small computer only to one over PG.LEAD_X times as fast. o.again: Retry, whatever this device is now
  function rtEngine(o) {
    let sends = false; try { sends = EJ_ON && TARGET === 'tile' && !!Q.db && !!paMe() && !bgAny() && !verOld(); } catch (e) { sends = false; }
    const out = (r) => ({ ...r, sends }); if (!sends && !o.again) return out(rtTo('here', 'this device does its own engine work'));
    const all = ejCands(), c = all[0], me = PG.dev(); if (!c) return out(rtTo('here', 'no computer'));
    return out(o.again || me.mob || c.sc > (PG.LEAD_X || 1.25) * (+me.sc || 0) ? rtTo('job', 'the fastest computer that is open', c, all) : rtTo('here', 'no computer is faster', null, all));
  }
  // The morning lesson tapped: a phone's goes to a computer; a computer writes it on its own page, as overnight. window.BGP_MQJ 0: a phone's
  // on the phone, as before 29 December 2026 (tests)
  function rtLesson() {
    if (TARGET !== 'tile' || !Q.db || !window.PG || !PG.dev) return rtTo('here', 'no');
    if (!PG.dev().mob || window.BGP_MQJ === 0) return rtTo('here', 'a computer writes its own'); if (verOld()) return rtTo('here', 'older');
    const all = hoCands({ queue: true }), on = hoPick(all); return on ? rtTo('job', 'the fastest computer that is ready', on, all) : rtTo('here', 'no computer');
  }
  // Proactive Analysis: the dialog lists all, and its default is dev (o.among: the pick among those). The user's choice stands
  function rtProactive(o) { const all = o.among || hoCands(), on = hoPick(all); return on ? rtTo('job', 'the fastest computer that is ready', on, all) : rtTo('here', all.length ? 'no computer is faster' : 'no computer', null, all); }
  // The morning Highs: a phone's go to a computer. One request document serves both: one in use is not written over. o: mq (the lesson),
  // job, tried, prev (a next try: its own request before this one does not count as in use)
  function rtHighs(o) {
    if (!PG.dev().mob && !o.job) return rtTo('here', 'a computer writes its own');
    const all = hoCands({ mq: o.mq, ...(o.job ? { job: o.job, tried: o.tried } : {}) }), on = hoPick(all); if (!on) return rtTo('here', all.length ? 'no computer is faster' : 'no computer', null, all);
    return PA.req && PA.req.id !== o.prev && hoBusy(PA.req) ? rtTo('here', 'another request is under way', null, all) : rtTo('job', 'the fastest computer that is ready', on, all);
  }
  // Progress's rollouts: every open copy works out the same one that does them (progress.js dvLeader); o: alone (no room and no
  // database), solo, knows (it has heard the others), lead()
  function rtRollouts(o) {
    if (o.alone) return o.solo ? rtTo('here', 'no other copy') : rtTo('none', 'not known yet');
    const L = o.knows ? o.lead() : null; if (!L) return rtTo('none', o.knows ? 'no copy is ready' : 'not known yet');
    return L.me ? rtTo('here', 'the fastest open copy') : rtTo('job', 'the fastest open copy does them', { id: L.did, name: L.label || '' });
  }
  // ------------------------------------------------------------- H1: a phone's Medium or High written by a computer (step 8, build 3)
  // The user's decisions (12 December 2026; every position since the 23rd, not only pay now or pay later): a Medium or a High asked for on a phone is sent at once
  // to a computer that is ready: on the Blunder Quiz card (the game's play, New Medium and New High included, and Explain my
  // quiz play) and on BG Play's review page (H1-B: the game's own decision).
  // (29 December 2026, the one router) A job carries its whole request, so nothing asked for stays behind: a typed question (ask,
  // and said: what the page had said before, which goes into its prompt), another play picked from the list of a review (cmp with
  // cmpB, its board), the cube decision before a roll (view 'cube'), and what was rolled out by hand first with its results (page.ro).
  // Such a job is v 3: a computer on an older version reads v 1 and 2 alone, so it never takes one and answers something else.
  // (the queue, 23 December 2026) Each is a job of its own (HQ above): several can be asked in a row, and the phone is free
  // at once. H1s: this phone's jobs, one a question, followed from the job's document (h1Step: the clock, the poll, the
  // listener, a 1 s timer while the card or the review page that asked is on screen), also after a reload (h1Restore). The
  // phone writes a job itself only when told to ("Write it here"), or, while its position is on screen, when it is first
  // in line and not taken within H1_ON (the computer on screen) or H1_OFF (hidden or not known) of becoming so. One that
  // failed there, or whose computer went silent, says so, with Retry and Write it here. With no computer ready at the
  // tap it is written here at once, with "Queue it for a computer instead".
  const H1s = new Map(); let H1R = null;         // H1s: this phone's jobs, by id; H1R: the run on this computer
  const H1X = new Map();                         // requests this phone is done with: 'done' (the result came), 'fell' (run here), 'cancel'
  const H1_NOPC = 'No computer is ready: writing here; keep this screen open.';
  // A request this phone fell back from or cancelled, found open again in the database (a computer's write of took, made
  // from a read before the phone's, crossed it): cancelled again (stopped once taken), so the computer keeps nothing
  function h1Again(r) {
    const v = H1X.get(r.id), me = paMe(); if (!v || v === 'done' || !me || r.from !== me || (MH.rq && MH.rq.id === r.id)) return;
    const c = JSON.parse(JSON.stringify(r)); c.state = v === 'cancel' && c.took ? 'stop' : 'cancelled'; paReqPut(c);
  }
  // the same for a queue job: a cancel that did not reach the store (it could not be written then)
  function h1Crossed(d) { const v = d && H1X.get(d.id), j = v && v !== 'done' && d.from === paMe() ? hqDoc(d) : null; if (hqOpen(j)) hqUp(j, { state: 'cancelled', cx: 1, end: new Date().toISOString() }).catch(() => {}); }
  // ---- (25 December 2026, the user's: "It shouldn't matter which device is doing the writing -- behavior in the tile should be the
  // same.") A computer's own Medium or High is a job of the queue too, and the computer writes it itself on its background page (or
  // another that is free does, while it writes one), so the page that asked can be left. Only where this copy takes queue jobs
  // (hqWhy): not on a device that holds, a second window, without the database, or while its Claude is refused: there it is
  // written on the page that asked, as before. window.BGP_OWNQ 0: that way everywhere (tests).
  // (26 December 2026, the user's report) A computer that cannot take it (its Claude not used yet or refused a while ago, one that
  // holds) sends it to a computer that is ready, as a phone does (h1Away; the job says so: away). Only with none ready is it written
  // on the page that asked. Not from a second window.
  // (29 December 2026: the router, route('explain'), says which)
  const h1Mob = () => !!(window.PG && PG.dev && PG.dev().mob);
  const h1Dev = () => (h1Mob() ? 'this phone' : 'this computer'), h1Name = (id, name) => (id && id === paMe() ? h1Dev() : name || 'a computer');
  // whether a Medium or High asked for now can be left alone (the notes on the pages)
  const h1Goes = () => route('explain').to !== 'here';
  // Several jobs can be open for one decision (29 December 2026): the game's play, another play, the cube before the roll, and each
  // question are jobs of their own. o: { cmp, view, ask }, the one meant; left out: what the card shows in the place of the
  // analysis (the game's play or the quiz play; not a question, nor what only a review asks for).
  const jkey = (d) => [dkey(d.one || d.qid), d.cmp || '', d.view || '', d.ask || ''].join('\u0001');
  const h1Is = (S1, q, o) => dkey(S1.qid) === dkey(q.id) && (o ? S1.cmp === (o.cmp || '') && S1.view === (o.view || '') && S1.ask === (o.ask || '') : !S1.ask && !S1.view && !(S1.cmp && S1.where === 'review'));
  const xref = (q, o) => (o.ask ? ansId(q.id) : o.view ? `${q.id}~${o.view}` : xid(q, o.cmpB ? xplay(q, o.cmp, o.cmpB) : o.cmp));          // where what is asked for is kept
  // the same request open in the queue, asked for on any device (what a job of today's kinds never looked at stays so)
  const h1Twin = (q, o) => !!(o.ask || o.view || (o.cmp && o.where === 'review')) && [...HQ.m.values()].some((d) => hqWork(d) && jkey(d) === jkey({ ...o, one: q.id }));
  // '' when this run goes to a computer, else why not; o: as h1Is's
  function h1Want(q, o) {
    const R = route('explain'); if (R.to === 'here' && R.why !== 'no computer') return R.why;
    return h1Of(q, o) || h1Twin(q, o) ? 'asked' : R.to === 'here' ? R.why : '';
  }
  const h1All = () => [...H1s.values()], h1New = (L) => L.reduce((a, b) => (!a || b.t >= a.t ? b : a), null);
  const h1Of = (q, o) => (q ? h1New(h1All().filter((S1) => h1Is(S1, q, o) && !S1.fail)) : null);                 // the decision's open job
  const h1Bad = (q, o) => (q ? h1New(h1All().filter((S1) => h1Is(S1, q, o) && S1.fail)) : null);                 // ... and one that failed
  const h1Cur = () => h1Of(Q.cur && Q.cur.q) || h1New(h1All().filter((S1) => !S1.fail));
  // the job's plain line, for lists: the roll and the play, or the cube action; the game and the turn
  // o: the job (cmp, view, ask, where); a question is named after what it is about, before the game
  function hqTitle(q, o = {}) {
    const ask = String(o.ask || ''), cmp = o.cmp || '';
    try {
      const P = setup(q), said = ask ? `, your question: “${ask.length > 40 ? `${ask.slice(0, 38).trim()}…` : ask}”` : '', g = `${q.it && q.it.pf ? 'From a position, ' : ''}${P.rules.type === 'match' ? `${P.rules.length}-point match` : q.it && q.it.pf ? 'cash' : 'Cash game'} vs ${xOpp(q)}, turn ${q.t}`;
      return `${o.view ? `Cube before the roll ${P.dice.join('-')}` : q.k === 'M' ? `${P.dice.join('-')}: ${cmp ? `${cmp} (${o.where === 'review' ? 'another play' : 'your quiz play'})` : q.p}${!cmp && q.it && q.it.who !== 'me' ? ` (${xOpp(q)}'s play)` : ''}` : { D: 'Double', T: 'Take', P: 'Pass', B: 'Beaver' }[q.k] || 'No double'}${said} · ${g}`.slice(0, 170);
    } catch (e) { return String(q.p || ''); }
  }
  const h1Mk = (d, o = {}) => ({ rq: d.id, qid: d.one, id: d.ref, level: XLV[d.level] ? d.level : 'high', cmp: d.cmp || '', cmpB: d.cmpB || null, view: d.view || '', ask: d.ask || '', said: d.said || null, where: isPos(d) ? 'pos' : d.where === 'review' ? 'review' : 'quiz', pos: d.pos || null, title: d.title || '', replace: !!d.replace, t: Date.parse(d.at) || Date.now(), at: d.at, to: d.to || '', toName: d.toName || '', away: !!d.away,
    vis: o.vis || null, took: null, tookT: 0, beatT: 0, first: 0, quiet: false, want: null, fail: '', on: o.on || null, rv: o.rv || null, item: d.item || null, page: d.page || null });
  // The item of a job asked for on a review page (part C): the review's own (app.js reviewItems), without what
  // is only shown there (its label, its rollout), with the opponent's name; the computer writes from it alone. No list
  // inside a list, for the database. About 0.4 KB.
  const hqItem = (it, opp) => JSON.parse(JSON.stringify({ id: it.id, who: it.who, board: it.board, dice: it.dice || null, cube: it.cube, game: it.game, played: it.played, answer: it.answer, cost: it.cost == null ? null : it.cost, ...(it.pf ? { pf: 1 } : {}), err: !!it.err, opp }));
  // what this device's own page would bring to the prompt (xExec's page): its colours
  const h1Page = () => ({ sw: S.set.swapColour ? 1 : 0 });
  // the job written, then the bell (nothing is read first, nothing waited for: the phone is free); o: cmp, where ('quiz' |
  // 'review'), replace, any (also with no computer ready), page (what that page adds to the job's: xExec's page), on (the review page's callback) and rv (its BGP_RV)
  // (positions) q.pos: posQ's, with its job's title
  // what a job is about, from which the computer writes it (and works ahead: LK)
  function h1About(q, level, o) {
    const view = q.k === 'M' && o.view === 'cube' ? 'cube' : '', cmp = q.k === 'M' && !view ? String(o.cmp || '') : '', ask = q.pos ? '' : String(o.ask || '');
    return { level: XLV[level] ? level : 'high', cmp, where: q.pos ? 'pos' : o.where === 'review' ? 'review' : 'quiz', one: q.id, ref: q.pos ? q.ref : xref(q, { cmp, cmpB: o.cmpB, view, ask }),
      ...(cmp && o.cmpB ? { cmpB: o.cmpB } : {}), ...(view ? { view } : {}), ...(ask ? { ask } : {}), ...(ask && o.said ? { said: o.said } : {}), ...(q.pos ? { pos: q.pos } : { ...(q.it ? { item: hqItem(q.it, xOpp(q)) } : {}), page: { ...h1Page(), ...(o.page || {}) } }) };
  }
  // ro: what was rolled out by hand (or by an analysis before this one) as the engine's part begins, with its results
  const revPage = (r) => (r.ro ? { ro: r.ro } : {});
  const roGot = (ro) => !!(ro && (ro.ro || ro.rows));          // (results; an older phone's job has a recipe: { preset, plays })
  const h1V = (d) => (d.ask || d.view || (d.cmp && d.where === 'review') || (d.page && roGot(d.page.ro)) ? 3 : 1);
  function h1Send(q, level, o = {}) {
    const me = PG.dev(), to = route('explain'), own = to.to === 'own'; let on = to.dev || to.all[0] || null; if (h1Of(q, o) || (!on && !o.any)) return false;
    const about = h1About(q, level, o), at = new Date().toISOString(), old = h1Bad(q, about);
    const d = { v: q.pos ? 2 : h1V(about), kind: 'queue-job', id: hqId(), at, upd: at, from: me.id, fromName: me.name || '', ...(me.mob ? { mob: 1 } : own ? {} : { away: 1 }), ...about, replace: !!o.replace, title: q.pos ? q.title : hqTitle(q, about),
      state: 'wait', to: on ? on.id : '', toName: on ? on.name || '' : '', took: null, tried: [], err: '', end: '', seenAt: '', ...clNew() };
    if (old) h1Drop(old, 'done');
    hqSee(d); if (on) { const P = hqPlan(d.id); on = (own && P.dev === me.id ? null : to.all.find((x) => x.id === P.dev)) || on; d.to = on.id; d.toName = on.name || ''; hqSee(d); }          // (the one it falls to: another may be writing)
    const S1 = h1Mk(d, { vis: on && on.vis, on: o.on, rv: o.rv }); H1s.set(d.id, S1); if (own && o.rv && o.rv.jobs) { HQ.held.set(d.id, o.rv.jobs); for (const k of [...HQ.held.keys()].slice(0, -6)) HQ.held.delete(k); }          // (what the review page's engine worked out already)
    Promise.resolve(q.pos ? posThen(q.ref, () => 0) : 0).then(() => Q.db.doc('qexp/_hq-' + d.id).set(JSON.parse(JSON.stringify(d)))).then(() => { hqLog(d); if (own) hqKick(); return hqRing(d.id); }, (e) => { if (H1s.get(d.id) === S1) { S1.fail = xWhyShort((e && (e.code || e.message)) || e); S1.unsent = true; h1Tell(S1); paint(); } });
    ibOld(d); qkOver(d);
    h1X(); h1Clock(); setTimeout(() => h1Tell(S1), 0); paint();
    return true;
  }
  // what only the writing needed goes once a job has ended well, was cancelled or was taken back (finished jobs stay in the list, and qexp is
  // read whole at every start); one that failed keeps it, for Retry
  const hqLean = (d) => ({ ...(d.plan ? { plan: null } : {}), ...(d.said ? { said: null } : {}), ...(d.cmpB ? { cmpB: null } : {}), ...(d.page && roGot(d.page.ro) ? { page: { ro: null } } : {}) });
  // the newest job still waiting, in this phone's status record: a computer's poll finds it there (hqHint)
  function h1X() { const L = h1All().filter((S1) => !S1.fail && !S1.took); try { PG.setX('qj', L.length ? h1New(L).rq : null); } catch (e) { /* none */ } }
  // its place in the line of the computer that will write it (hqPlan)
  const hqPos = (id) => hqPlan(id).place;
  const ordinal = (n) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  const h1Secs = (S1) => Math.max(0, Math.round((Date.now() - (S1.took ? S1.tookT : S1.t)) / 1000));
  function h1Line(S1) {           // (plain text: the review page shows it too)
    const P = S1.took || S1.fail || S1.quiet || S1.want != null ? null : hqPlan(S1.rq), at = S1.took ? S1.took.dev : P && S1.to ? P.dev : S1.to, nm = h1Name(at, (P && S1.to && P.name) || S1.toName), Nm = xCap(nm);
    if (S1.fail) return S1.unsent ? `It could not be sent (${S1.fail}).` : `${nm === h1Dev() ? Nm : nm} couldn't write it: ${S1.fail}.`;
    if (S1.want != null) return 'One moment: it will be written here…';
    if (S1.quiet) return `${nm === h1Dev() ? Nm : nm} stopped reporting.`;
    { const w = clOf(HQ.m.get(S1.rq)); if (w) return `Waiting${S1.took ? ` on ${nm}` : ''}: ${clSays(w)}. ${clGoes(w)}.`; }          // (31 December 2026)
    const k = P ? P.place : 0;
    return S1.took ? `Writing on ${nm} (${h1Secs(S1)} s) · ${at === paMe() ? 'you can go on meanwhile' : `${h1Dev()} is free`}` : `Queued for ${nm}${k > 1 ? ` (${ordinal(k)})` : ''}`;
  }
  // the review page that asked (H1-B): its callback, with copies only; false when it is gone or refuses
  const h1Live = (S1) => (S1.where === 'pos' ? posShows(S1) : !!(S1.on && S1.rv && window.BGP_RV === S1.rv && $('rvFrame')));
  function h1Call(S1, s0) { if (!h1Live(S1)) return false; const s = { ...s0, rq: S1.rq }; if (S1.where === 'pos') return posTell(S1, s); try { return S1.on(JSON.parse(JSON.stringify(s))) === true; } catch (e) { return false; } }
  const h1Self = (S1) => ((S1.took && S1.took.dev) || S1.to) === paMe();          // (written on this very device, out of sight: nothing to take back)
  const h1Tell = (S1) => { if (H1s.get(S1.rq) === S1) h1Call(S1, { ph: S1.fail ? 'fail' : S1.quiet ? 'quiet' : S1.took ? 'run' : 'wait', level: S1.level, name: h1Name((S1.took && S1.took.dev) || S1.to, S1.toName), own: h1Self(S1), secs: h1Secs(S1), line: h1Line(S1), draft: h1Draft(S1) }); };
  // the 1 s timer: it paints the line; for a job whose card or review page is on screen it also runs h1Step
  let h1Tm = 0;
  function h1Clock() {
    if (h1Tm || !h1Cur()) return;
    h1Tm = setInterval(() => {
      if (!h1Cur()) { clearInterval(h1Tm); h1Tm = 0; return; }
      const S1 = h1Of(Q.cur && Q.cur.q), el = $('bqXh1'); if (el && S1) el.textContent = h1Line(S1);
      const L = h1All().filter((x) => !x.fail); L.forEach((x) => { h1Tell(x); const e = x.ask && $(`bqXh1-${x.rq}`); if (e) e.textContent = h1Line(x); });
      if (L.some((x) => h1Card(x) || h1Live(x))) hoStep('h1');
    }, 1000);
  }
  const h1Card = (S1) => !!(Q.open && Q.cur && Q.cur.q && dkey(Q.cur.q.id) === dkey(S1.qid));
  function h1Drop(S1, v) { if (v) H1X.set(S1.rq, v); if (H1s.get(S1.rq) !== S1) return; H1s.delete(S1.rq); if (h1Card(S1)) Q.cur.xjob = true; h1X(); paint(); }        // (xjob: the card's buttons are back, also with no quick explanation there)
  // this phone's jobs, from the documents (after a reload; found in the listener's word): the open ones, and the last one
  // of a decision when it failed and nothing was kept since
  function h1Restore() {
    const me = paMe(); if (!me || !HQ.m.size || TARGET !== 'tile') return;
    const L = [...HQ.m.values()].filter((d) => d.from === me && d.where !== 'lesson' && d.level !== 'quick' && !H1s.has(d.id) && !H1X.has(d.id)); if (!L.length) return;
    let n = 0;
    for (const d of L) {
      if (!hqOpen(d)) {
        const k = Q.xd.get(d.ref);
        if (d.state !== 'failed' || (k && String(k.at || '') > String(d.at)) || (d.ask && ansBy(k, d.id)) || [...HQ.m.values()].some((x) => x.id !== d.id && x.from === me && jkey(x) === jkey(d) && hqOrder(x, d) > 0)) continue;
      }
      const S1 = h1Mk(d); if (d.state === 'failed') S1.fail = d.err || 'failed'; H1s.set(d.id, S1); n++;
    }
    if (n) { h1X(); h1Clock(); paint(); }
  }
  // on the clock: a phone back from sleep, or hidden, reads its open jobs one by one (its listener may be late, or silent)
  function h1Read() {
    const L = h1All().filter((S1) => !S1.fail), now = Date.now(); if (!L.length || HQ.reading) return;
    if ((HQ.rdAt || 0) > HO.wake && !(document.hidden && now - HQ.rdAt >= PA_CHECK)) return;
    HQ.reading = true;
    if (!document.hidden) for (const S1 of L) if (S1.took) drRead(S1.rq);
    Promise.all(L.map((S1) => hqRead(S1.rq))).then((R) => { if (R.every((a) => a.ok)) HQ.rdAt = Math.max(now, HO.wake + 1); return h1Step(); }).catch(() => {}).then(() => { HQ.reading = false; });
  }
  // where it can be written now: the card of the position, free; or the review page that asked, if it still shows it
  function h1Host(S1) {
    const C = Q.cur, own = S1.where === 'review' && (S1.cmp || S1.view || S1.ask); if (document.hidden) return '';          // (own: only a review sends Claude what this one asks for)
    if (!own && h1Card(S1) && ['right', 'shown'].includes(C.state) && !C.xrun && !PA.run && !rvBlock(false) && ENG.weights) return 'card';
    if (h1Call(S1, { ph: 'can' })) return 'frame';
    return '';
  }
  // the kept analysis is this job's; or one made since by another way, when none was kept at the tap
  const h1Kept = (S1, d) => !!(d && d.v === 1 && d.kind === 'deeper' && (d.h1 === S1.rq || (!S1.ask && !S1.replace && String(d.at || '') > String(S1.at || ''))));
  // what this copy has of it: the kept document, or a question's answer in the shape of one
  const ansAs = (D, rq) => { const e = ansBy(D, rq); return e ? { v: 1, kind: 'deeper', md: e.md, at: e.at, h1: rq, level: e.level, method: e.method } : null; };
  const h1Here1 = (S1) => (S1.ask ? ansAs(Q.xd.get(S1.id), S1.rq) : Q.xd.get(S1.id));
  // (1 January 2027) The kept text, the job's end and the draft's removal can reach the phone as one change: the job then ends here before the card is drawn again. Drawn
  // first, the card had neither draft nor text for a moment, and the reader's place in it was lost.
  function h1Landed() { if ($('bqXdraft')) for (const S1 of h1All()) if (!S1.stepping && !S1.fail && h1Card(S1) && h1Kept(S1, h1Here1(S1))) h1Done(S1); }
  // The rule: taken; the result; failed; first in line and not taken in time; silent
  function h1Step() { h1Restore(); h1All().forEach(h1Step1); }
  async function h1Step1(S1) {
    if (H1s.get(S1.rq) !== S1 || S1.stepping || S1.fail || !Q.db) return;
    const d = HQ.m.get(S1.rq), now = Date.now(), run = d && d.state === 'run' && d.took;
    // where it goes: as its document says, or while it waits, to the computer it falls to now (hqPlan)
    const P = d && d.state === 'wait' && d.to ? hqPlan(d.id) : null, to = d && hqOpen(d) ? (P && P.dev ? { id: P.dev, name: P.name } : { id: d.to, name: d.toName }) : null;
    if (to && (S1.to !== to.id || S1.toName !== to.name)) { S1.to = to.id; S1.toName = to.name; S1.vis = null; if (P) { h1Tell(S1); paint(); } }
    if (run && (!S1.took || S1.took.dev !== run.dev || S1.took.at !== run.at)) { S1.took = run; S1.tookT = S1.beatT = now; S1.quiet = false; h1X(); h1Tell(S1); paint(); }
    else if (run && run.beat !== S1.took.beat) { S1.took = run; S1.beatT = now; if (S1.quiet) { S1.quiet = false; paint(); } }
    else if (S1.took && d && d.state === 'wait') { S1.took = null; S1.quiet = false; S1.first = 0; h1X(); h1Tell(S1); paint(); }        // it failed there: the next computer's
    if (h1Kept(S1, h1Here1(S1))) return h1Done(S1);
    if (d && d.state === 'done') return h1End(S1);
    if (d && d.state === 'failed') { S1.fail = d.err || 'failed'; h1X(); h1Tell(S1); return paint(); }
    if (d && !hqOpen(d)) return h1Drop(S1, 'cancel');                  // cancelled, or written, by this phone's other window
    if (S1.want != null) return h1Here(S1, S1.want, true);
    let dev = null; const at = S1.took ? S1.took.dev : S1.to; try { dev = PG.devs().find((x) => x.id === at) || null; } catch (e) { dev = null; }
    if (!h1Mob() && !S1.away && (!S1.took || (HQ.job && HQ.job.id === S1.rq))) return;           // (a computer's own: it takes it itself as soon as it can; "Write it here" stays the user's)
    if (!S1.took) {
      // first in line: nothing being written (nor by its computer for itself), nothing older waiting. No computer at the
      // tap (to ''): the user queued it all the same, and it waits
      const x = (dev && dev.x) || {}; if (!S1.to || hqPos(S1.rq) > 1 || clHolds() || (dev && dev.fresh && x.hq === 1 && x.px !== 1)) { S1.first = 0; return; }
      if (!S1.first) S1.first = now;
      const lim = routeWait('explain', dev ? dev.vis : S1.vis);
      if (now - hoFrom(S1.first) >= lim && hoSure(dev)) return h1Here(S1, `${S1.toName || 'The computer'} didn't start it in ${Math.round(lim / 1000)} s. Written on ${h1Dev()} instead.`);
    } else if (!S1.quiet) {
      const alive = !!(dev && dev.at && now - dev.at <= PA_ALIVE && dev.x && dev.x.qr === S1.rq);
      if (now - hoFrom(S1.beatT) > PA_ALIVE && !alive && hoSure(dev)) return h1Quiet(S1);
    }
  }
  // its computer has gone silent: said so once the job itself, read from the store, has no newer beat (K46)
  async function h1Quiet(S1) {
    if (Date.now() < (S1.again || 0)) return;
    S1.stepping = true;
    try {
      const a = await hqRead(S1.rq); if (!a.ok) { S1.again = Date.now() + HO_AGAIN; return; }
      if (!a.d || a.d.state !== 'run' || a.d.took.at !== S1.took.at || a.d.took.beat !== S1.took.beat) return;          // (the next step reads it)
      S1.quiet = true; hqLog(a.d, 'lost'); h1Tell(S1); paint();
    } finally { S1.stepping = false; }
  }
  // the job done by the computer: the kept document (read when the listener is late), on the store's own word
  async function h1End(S1) {
    if (Date.now() < (S1.again || 0)) return;
    S1.stepping = true;
    try {
      const k = await h1GetF(S1); if (!k.ok) { S1.again = Date.now() + HO_AGAIN; return; }
      if (H1s.get(S1.rq) !== S1) return;
      if (k.d && k.d.v === 1) { h1Set(S1, k); return h1Done(S1); }
      if (S1.pos) return h1Drop(S1, 'done');               // (its position deleted since, or a newer one in its place)
      S1.fail = 'the analysis is not in the database'; h1Tell(S1); paint();
    } finally { S1.stepping = false; }
  }
  function h1Done(S1) {
    const read = !!$('bqXdraft'), C = Q.cur; h1Drop(S1, 'done');          // (read: its draft was on the card: the reader stays where they are)
    if (C && C.q && dkey(C.q.id) === dkey(S1.qid)) { xAnew(C); if (S1.cmp && !S1.ask && S1.where !== 'review') C.xview = 'mine'; if (!S1.ask) C.xerr = null; if (['right', 'shown'].includes(C.state)) C.xv = true; paint(); if (!read) xScroll(); }
    h1Call(S1, { ph: 'done', name: h1Name((S1.took && S1.took.dev) || S1.to, S1.toName || 'the computer') });
  }
  // Written here: by itself (h1Step1's rule) or as the user asked (user: a job being written there too: that computer then
  // keeps nothing). The job is claimed as a computer claims it, after the kept analysis was read (one of this job's ends it
  // as done, whatever the job says: K46); not to be had now: nothing, or, asked for by the user, again at the next steps.
  async function h1Here(S1, why, user) {
    if (H1s.get(S1.rq) !== S1 || S1.stepping || Date.now() < (S1.again || 0)) return;
    const host = h1Host(S1); if (!host) { if (user) { S1.want = null; toast(`One moment: ${h1Dev()} is writing something else`); paint(); } return; }
    S1.stepping = true;
    try {
      const k = await h1GetF(S1), now = Date.now(); if (!k.ok && !S1.unsent) { S1.again = now + HO_AGAIN; if (user) S1.want = why; return; }
      if (h1Kept(S1, k.d)) { h1Set(S1, k); return h1Done(S1); }
      if (!user) { await hqFind(); if (hqPos(S1.rq) > 1) return; }            // (still first in line, the store asked)
      const end = new Date(now).toISOString(), open = HQ.m.get(S1.rq), P = { state: 'here', cx: 1, end, ...hqLean(open || {}) }; let c = S1.unsent ? {} : await hqClaim(S1.rq, (d) => d.state === 'wait' || (user && (d.state === 'failed' || (d.state === 'run' && !hqAlive(d)))), () => P);
      if (!c && user) { const a = await hqRead(S1.rq); if (a.ok && (!a.d || (a.d.state === 'run' && hqAlive(a.d)))) c = a.d ? await hqUp(a.d, P).catch(() => null) : {}; }        // (being written: no claim to cross)
      if (H1s.get(S1.rq) !== S1) return;
      if (!c && !HQ.m.has(S1.rq)) c = {};                       // (it never reached the store; if it does later: h1Crossed)
      if (!c) { S1.again = Date.now() + HO_AGAIN; if (user) S1.want = why; return; }
      if (open) { hqLog(open, S1.fail ? 'failed' : S1.quiet ? 'lost' : user ? 'fell' : 'not taken', S1.fail || ''); if (S1.took) hqRing(S1.rq); }     // (fault 4)
      h1Drop(S1, 'fell');
      if (host === 'card' && h1Host(S1) === 'card') xRun('deeper', S1.level, { cmp: S1.cmp, ask: S1.ask, local: true, note: why, noPc: why === H1_NOPC });
      else h1Call(S1, { ph: 'fell', name: S1.toName || 'the computer', why });
    } finally { S1.stepping = false; }
  }
  const h1Item = (S1) => S1 || h1Of(Q.cur && Q.cur.q) || h1Bad(Q.cur && Q.cur.q);
  // no: Retry with no computer to take it (h1Retry)
  function h1ToHere(S0, no) { const S1 = h1Item(S0); if (!S1) return; S1.again = 0; return h1Here(S1, no && h1Mob() && route('explain').why === 'no computer' ? H1_NOPC : S1.fail || S1.quiet ? `Written on ${h1Dev()}: keep this screen open.` : 'Written here, as you asked: keep this screen open.', true); }
  // Retry, after it failed there: the same again, as a new job, to a computer that is ready. (30 December 2026) With none ready it is
  // written here, and says so: the only computer, just failed at it, offers itself again after PX_VETO alone, and a job for nobody (any)
  // waited that long. Such a job is made by "Queue it for a computer instead" only.
  function h1Retry(S0) {
    const S1 = S0 || h1Bad(Q.cur && Q.cur.q); let q = null; if (!S1) return false;
    try { q = S1.pos ? posQ({ id: S1.rq, one: S1.qid, ref: S1.id, title: S1.title, pos: S1.pos }) : S1.item ? xItemQ(S1.qid, S1.item, S1.item.opp) : questions().find((x) => x.id === S1.qid); } catch (e) { q = null; }          // (part C: whole, as it was asked)
    if (!q) return false;
    if (route('explain').to === 'here') { h1ToHere(S1, true); return true; }
    return h1Send(q, S1.level, { cmp: S1.cmp, cmpB: S1.cmpB, view: S1.view, ask: S1.ask, said: S1.said, where: S1.where, replace: S1.replace, on: S1.on, rv: S1.rv, page: S1.page });
  }
  // "Queue it for a computer instead", over a run here for want of a computer: that run stops, nothing of it is kept
  function h1Queue() {
    const C = Q.cur, r = C && C.xrun; if (!r || !r.noPc) return;
    const { level, cmp, ask } = r; xCancel(); if (ask) { const A = xAskOf(r.id); A.err = null; A.draft = ''; } else C.xerr = null;
    h1Send(C.q, level, { cmp, ask, where: 'quiz', replace: !ask && xOf(C.q, xid(C.q, cmp)).kind !== 'none', any: true });
  }
  // Cancel (the card, or the review page): the job cancelled; a computer writing it stops at its next check and keeps nothing
  function h1Op(op, rq) { const S1 = H1s.get(rq); if (S1) return op === 'cancel' ? h1Cancel(S1) : op === 'here' ? h1ToHere(S1) : h1Retry(S1); }          // (a question's own buttons on the card)
  async function h1Cancel(S0) {
    const S1 = h1Item(S0); if (!S1) return;
    const k = HQ.m.get(S1.rq); h1Drop(S1, 'cancel'); h1Call(S1, { ph: 'gone' }); if (!k) return;
    try {
      const a = await hqRead(S1.rq); if (a.ok && a.d && !hqOpen(a.d)) return;             // (ended meanwhile: its own word stays)
      const c = await hqUp(a.d || k, { state: 'cancelled', cx: 1, end: new Date().toISOString(), ...hqLean(a.d || k) }); hoBeat(); hqRing(S1.rq); hqLog(c, 'cancelled');
    } catch (e) { /* the store is away: h1Crossed cancels it when it is seen again */ }
  }
  // H1-B: the review page asks for a Medium or High of a game's own decision (app.js BGP_RV.h1). r: { item, kind,
  // playedB, bestB, level, replace, any }, or { op: 'state' | 'cancel' | 'here' | 'retry', item }; on: { state(s) } from the
  // page. (29 December 2026) r also: cmp and cmpB (another play of the list), view 'cube' (the cube before the roll), ask (a typed
  // question) with said; op 'list': the jobs of this decision this device follows. Resolves to 'sent' (then on.state({ ph: 'wait' | 'run' | 'quiet' | 'fail' | 'done' | 'fell' | 'gone', level, name,
  // secs, line, why }); ph 'can' asks whether it can run it itself now), or why not: the page then runs it itself at once.
  async function h1Review(recs, it, r, on) {
    const st = on && typeof on.state === 'function' ? on.state : null;
    const [g, t, k] = String((r && r.item) || '').split(':'), rec = recs && recs[g], qid = rec ? `p-${rec}-${t}${k}` : '';          // (or its d- id: dkey)
    const o = { cmp: String((r && r.cmp) || ''), cmpB: (r && r.cmpB) || null, view: r && r.view === 'cube' ? 'cube' : '', ask: String((r && r.ask) || ''), where: 'review' };
    if (r && r.op) {
      h1Restore();
      if (r.op === 'list') return h1All().filter((x) => dkey(x.qid) === qid).map((x) => ({ cmp: x.cmp, view: x.view, ask: x.ask, level: x.level, fail: !!x.fail }));
      const S1 = qid && h1New(h1All().filter((x) => h1Is(x, { id: qid }, o))); if (!S1) return 'none';
      if (st) { S1.on = st; S1.rv = window.BGP_RV; }
      if (r.op === 'cancel') await h1Cancel(S1); else if (r.op === 'here') h1ToHere(S1); else if (r.op === 'retry') h1Retry(S1); else setTimeout(() => h1Tell(S1), 0);
      return 'sent';
    }
    const q = xReviewQ(recs, it, r);
    if (typeof q === 'string') return q;
    const S1 = h1Of(q, o);
    if (S1) { S1.on = st; S1.rv = window.BGP_RV; h1Clock(); setTimeout(() => h1Tell(S1), 0); return 'sent'; }     // already sent (the page opened again): its state
    const why = h1Want(q, o); if (why && !(why === 'no computer' && r.any)) return why;
    // (part C) every one carries its item, a question of the quiz's too: the quiz's data does not say what Open Sage answered
    // to your double, which the page tells Claude
    return h1Send({ ...q, it: q.it || it }, XLV[r.level] ? r.level : 'high', { ...o, said: r.said || null, replace: !o.ask && !!r.replace, any: !!r.any, on: st, rv: window.BGP_RV, page: revPage(r) }) ? 'sent' : 'busy';
  }
  // ---- the computer (the hand-off module's 'one' kind): hoTake took it (px, Claude, the fresh reads, took written); the
  // run as Proactive Analysis writes a position (hiOne) at the level asked, with the quiz play, the request read again
  // before anything is kept (hoAfter); hoEnd then marks it done
  // (the queue) a job whose analysis is kept already (another computer kept it and died before saying so; or one of that
  // level was made since, when none was kept at the tap) is not written again
  async function h1Run(J, q) {
    const c = J.rq, me = PG.dev();
    if (J.queue) {
      const k = await jobGetF(c), d = k.ok && k.d && k.d.kind === 'deeper' && k.d.md ? k.d : null;
      if (d) { if (!isPos(c)) Q.xd.set(c.ref, k.doc || d); if (d.h1 === c.id || (!c.ask && !c.replace && xFresh(d.method) && (XRANK[d.level] || 0) >= (XRANK[c.level] || 2))) return { res: 'done', err: '', got: { done: 0, failed: 0, skip: 1 } }; }
    }
    const R = H1R = J.R = { rq: c, q, job: null, step: '', tq: Date.now(), stop: J.stop, lastErr: '' };
    let res = 'failed';
    try {
      if (J.stop) return { res: 'stopped', err: '', got: null };        // (stopped while its question was looked up)
      const jobs = J.queue ? await ahFor(J, R) : null; if (J.stop || R.stop) return { res: 'stopped', err: '', got: null };
      const asked = c.fromName || 'another device', wrote = me.name || 'a computer', by = c.from === me.id ? '' : ` (asked on ${asked}, written on ${wrote})`;
      const extra = isPos(c) ? { where: `BG Play positions${by}` } : c.where === 'review' ? { where: `BG Play review page${by}`, from: 'review' } : { where: `Blunder Quiz${by}` };
      res = await hiOne(q, R, { job: true, level: c.level, cmp: c.cmp, cmpB: c.cmpB || null, view: c.view || '', ask: c.ask || '', said: c.said || null, ...(J.queue ? { rv: c.where === 'review', page: c.page || null } : {}), paint: () => {}, extra: { ...extra, h1: c.id }, after: hoAfter(J), ...(J.queue ? { draft: (t) => drPut(J, t) } : {}), ...(jobs ? { jobs } : {}) });
    } catch (e) { R.lastErr = String((e && e.message) || e); res = 'failed'; }
    finally { H1R = null; }
    return { res, err: res === 'done' ? '' : String(R.lastErr || 'it stopped'), got: { done: res === 'done' ? 1 : 0, failed: res === 'failed' ? 1 : 0, skip: 0 } };
  }
  // ---- positions in the queue (24 December 2026): what the queue needs to know of "Analyze a position"
  const isPos = (d) => !!(d && d.where === 'pos' && d.pos);
  // a job in the shape of a question, for xExec and h1Send; doc: its position's document, for what was said before
  const posQ = (c, doc) => ({ id: c.one, ref: c.ref, title: c.title || '', k: 'X', pos: c.pos, doc: doc || null });
  // A job's kept analysis, on the store's own word, in the shape of the quiz's: qexp/<ref>, or in pos/<ref> the entry written
  // for it, else the kept Medium or High of its play. doc: the position's document
  async function jobGetF(c) {
    if (!isPos(c)) { const a = await paGetF(c.ref); return c.ask ? { ok: a.ok, doc: a.d, d: ansAs(a.d, c.id) } : a; }
    const a = await posGetF(c.ref), D = a.d, own = D && [D.deep, ...(D.ans || [])].find((e) => e && e.h1 === c.id), e = own || (D && !c.pos.q && D.deep && D.deep.sel === c.pos.sel ? D.deep : null);
    return { ok: a.ok, doc: D, d: e ? { v: 1, kind: 'deeper', md: e.md, at: e.at, h1: e.h1 || '', level: e.level, method: e.method } : null };
  }
  const h1GetF = (S1) => (S1.pos ? jobGetF({ id: S1.rq, ref: S1.id, where: 'pos', pos: S1.pos }) : jobGetF({ id: S1.rq, ref: S1.id, ask: S1.ask }));
  const h1Set = (S1, k) => { if (!S1.pos) Q.xd.set(S1.id, k.doc || k.d); };
  // the page, while it is open: at(), tell(job, state), go(what), push(); and whether it shows this job's explanation
  function posPage() { const X = window.BGP_RV; return X && X.pos && X.pos.page && $('rvFrame') ? X.pos.page : null; }
  function posNow() { const p = posPage(); try { return p ? JSON.parse(JSON.stringify(p.at())) : null; } catch (e) { return null; } }
  function posShows(S1) { const a = posNow(); return !!(a && a.explain && a.id === S1.id && a.sel === S1.pos.sel); }
  function posTell(S1, s) { try { return posPage().tell(S1.rq, JSON.parse(JSON.stringify(s))) === true; } catch (e) { return false; } }
  // The page asks for one (posSend in review.js): 'sent'; 'asked' (the same is in the queue already, from any device); else why it is
  // written on the device itself: 'no' (a computer), 'no computer' (any: queued all the same), 'older'
  const posAskQ = (a) => ({ id: a.id, ref: a.ref, title: String(a.title || '').slice(0, 120), k: 'X', pos: { xgid: a.xgid, sel: a.sel, best: a.best, q: a.q || '', sw: a.sw ? 1 : 0, pal: a.pal || null, ro: a.ro || null } });
  function posSend(a, any) {
    if (!a || !a.id || !a.ref || !a.xgid) return 'no';
    const twin = [...HQ.m.values()].find((d) => isPos(d) && d.one === a.id && hqWork(d)); if (twin) return 'asked';
    const q = posAskQ(a);
    const why = h1Want(q, {}); if (why && !(why === 'no computer' && any)) return why;
    return h1Send(q, a.level, { replace: !!a.replace, any: !!any, rv: window.BGP_RV }) ? 'sent' : 'no';
  }
  // The jobs of a position (or of all): what the page's list and its Explain show; the newest of the same question only
  function posJobs(id) {
    if (!Q.db) return [];
    const m = ibMem(), L = new Map();
    for (const d of [...HQ.m.values()].filter((x) => isPos(x) && x.level !== 'quick' && (!id || x.ref === id) && x.state !== 'cancelled' && x.state !== 'here').sort(hqOrder)) { L.delete(d.one); L.set(d.one, d); }
    return [...L.values()].map((d) => {
      const S1 = H1s.get(d.id), bad = d.state === 'failed' || ibUnsent(d) || !!(S1 && S1.fail), quiet = !bad && ibQuiet(d);
      return { id: d.id, ref: d.ref, sel: d.pos.sel, q: d.pos.q || '', level: XLV[d.level] ? d.level : 'high', at: d.at, name: h1Name(d.state === 'wait' && d.to ? hqPlan(d.id).dev || d.to : (d.took && d.took.dev) || d.to, (d.state === 'wait' && d.to && hqPlan(d.id).name) || d.toName), own: ((d.took && d.took.dev) || (d.state === 'wait' && d.to ? hqPlan(d.id).dev || d.to : d.to)) === paMe(), isNew: ibNew(d, m),
        ph: bad ? 'fail' : quiet ? 'quiet' : d.state, draft: bad ? '' : drOf(d), line: S1 && (hqOpen(d) || bad) ? h1Line(S1) : ibLine(d) };
    });
  }
  // the buttons of a job on the page: as the review page's, on whatever device
  function posOp(op, id) {
    const d = HQ.m.get(id); if (!isPos(d)) return;
    if (op === 'cancel') return h1Cancel(H1s.get(id) || h1Mk(d));
    if (op === 'retry') return route('explain').to === 'here' ? h1ToHere(h1Take(d), true) : ibRetry(id);
    if (op === 'here') return h1ToHere(h1Take(d));
  }
  // a job of any device's, followed here (it is about to be written here)
  function h1Take(d) {
    let S1 = H1s.get(d.id); if (!S1) { S1 = h1Mk(d); if (d.state === 'failed') S1.fail = d.err || 'failed'; else if (ibQuiet(d)) S1.quiet = true; H1X.delete(d.id); H1s.set(d.id, S1); h1Clock(); }
    return S1;
  }
  // its position was deleted: what waits for it is cancelled, what ended is no longer new
  function posGone(ref) { for (const d of [...HQ.m.values()]) if (isPos(d) && d.ref === ref) { if (hqOpen(d)) h1Cancel(H1s.get(d.id) || h1Mk(d)); else { ibSee(d); const S1 = H1s.get(d.id); if (S1) h1Drop(S1, 'done'); } } }
  // ---- H3: a hidden computer reads the request itself at each tick while another device is about (its listener can be
  // minutes late): one read a tick; none on screen (the listener delivers it), none while it runs something, none when no
  // other device's status record is under 15 minutes old
  const h3Age = () => +window.BGP_H3_AGE || 15 * 60000;
  function h3Read() {
    if (!document.hidden || TARGET !== 'tile' || !Q.db || !paSole() || PA.taking || hqWriting() || !window.PG || !PG.dev || PG.dev().mob) return;
    const me = paMe(); if (!me || !(hqAbout() || wkOn())) return;
    hqLook().then(hqKick);                                   // (the queue: its bell beside the request, 23 December 2026)
    PA.h3 = (PA.h3 || 0) + 1;
    paGetF('_pa-req').then(({ ok, d: c }) => {
      if (!c || !ok) return;
      paReqFromDb(c);
      if (c.kind === 'proactive-request' && c.to === me && c.state === 'open' && !c.took && Date.now() - (Date.parse(c.at) || 0) < PA_REQ_AGE && !paSeen(c.id) && !hqWriting()) hoTake();
    }, () => {});
  }

  // ============================================================= the engine's jobs (EJ) (27 December 2026)
  // The user, 26 December 2026: what a phone's engine has to do goes to a computer. Two kinds of job, each a document of its
  // own, qexp/_ej-<id> { v 1, kind 'engine-job', what, id, at, upd, from, fromName, to, toName, state ('wait' | 'run' | 'done' |
  // 'failed' | 'cancelled' | 'here'), took {dev, name, at, beat}, tried [device ids], err, end, data (JSON text) }:
  // - what 'score', id 's-<the game's record id>': a finished game. progress.js sends it (give), scores it (kick) and writes its
  //   record; here is which copy may: the one whose claim stands in the document (ejOwn), whether the game came from a
  //   phone's job, a saved game's file or a game Claude was given to track, so one copy scores a game, never two. The
  //   document goes when the record is written: the record itself then says that the game is done.
  // - what 'roll', id 'r-<...>': "Roll out" by hand on a phone's review page or position. data has the engine's messages as the
  //   page itself would send them (the same plays, games and dice, so the figures are the same), pc how far it is (0 to
  //   100), res the results, secs the time it took there. It is kept until its page has shown them, EJ_OLD at most.
  // The claim (a lease, a read the store confirmed, the write), the changes and the order are the queue's (hqClaim, hqUp).
  // A computer needs no Claude for these, so what keeps it from a High (hqWhy) does not matter: x.ej in its status record
  // says that it takes them (ejFit), and it does them beside whatever it is writing. The bell is the queue's document
  // qexp/_hq, in a field of its own (e), so that the queue's readers are not woken.
  const EJ_ON = window.BGP_EJ !== 0, EJ_SECOND = +window.BGP_EJ_SECOND || 15000, EJ_TAKE = +window.BGP_EJ_TAKE || 20000, EJ_PROG = +window.BGP_EJ_PROG || 2000, EJ_DEAD = +window.BGP_EJ_DEAD || 45000, EJ_ROLL = 30 * 60000, EJ_OLD = 24 * 3600000;
  const EJ = { m: new Map(), snap: new Set(), lost: new Map(), due: new Map(), run: new Map(), hand: new Set(), first: new Map(), mute: new Map(), rolls: new Map(), bell: '', askAt: 0, x: null, pace: false, tm: 0, n: { look: 0, find: 0 } };
  function ejDoc(d) {
    if (!d || d.v !== 1 || d.kind !== 'engine-job' || !d.id || !/^(score|roll)$/.test(d.what)) return null;
    const j = JSON.parse(JSON.stringify(d)); if (!Array.isArray(j.tried)) j.tried = [];
    if (j.cx && hqOpen(j)) j.state = 'cancelled';
    return j;
  }
  function ejSee(d, sure) { const j = ejDoc(d), o = j && EJ.m.get(j.id); if (j && (sure || !o || String(j.upd || '') >= String(o.upd || ''))) { if (!o || o.upd !== j.upd) EJ.lost.delete(j.id); EJ.m.set(j.id, j); } }          // (lost: whoever held the lease has written)
  async function ejRead(id) { const a = await paGetF('_ej-' + id), d = ejDoc(a.d); if (a.ok) { if (d) ejSee(a.d, true); else EJ.m.delete(id); } return { ok: a.ok, d: a.ok && d ? EJ.m.get(id) : d }; }
  const ejMk = (what, id, on, data) => { const v = PG.dev(), at = new Date().toISOString(); return { v: 1, kind: 'engine-job', what, id, at, upd: at, from: v.id, fromName: v.name || '', to: on ? on.id : '', toName: on ? on.name || '' : '', state: 'wait', took: null, tried: [], err: '', end: '', pc: 0, data: JSON.stringify(data) }; };
  const ejPut = (d) => Promise.resolve().then(() => Q.db.doc('qexp/_ej-' + d.id).set(JSON.parse(JSON.stringify(d)))).then(() => { ejSee(d); return EJ.m.get(d.id); });
  const ejDel = (id) => { EJ.m.delete(id); try { const D = Q.db.doc('qexp/_ej-' + id); if (typeof D.delete === 'function') Promise.resolve(D.delete()).catch(() => {}); } catch (e) { /* the next look finds it done */ } };
  // (blank: a game no copy has asked for: the claim makes its document)
  const EJW = { pre: '_ej-', m: EJ.m, lost: EJ.lost, read: ejRead, see: ejSee, blank: (id) => (/^s-/.test(id) ? { ...ejMk('score', id, null, null), data: '' } : null), make: ejPut };
  function ejFromDb(L, old) {
    for (const d of L) ejSee(d);
    if (!old) { const ids = new Set(L.map((d) => d && d.id)); for (const id of EJ.snap) if (!ids.has(id)) EJ.m.delete(id); EJ.snap = ids; EJ.askAt = Date.now(); }
    ejSteps(); if (window.PG && PG.look && [...EJ.m.values()].some((d) => d.what === 'score')) PG.look();
  }
  const ejRing = (id) => Promise.resolve().then(() => { const D = Q.db.doc('qexp/_hq'), e = `${new Date().toISOString()} ${id}`; return typeof D.update !== 'function' ? null : D.update({ e }).catch((x) => { if (!noDoc(x)) throw x; return D.set({ v: 1, kind: 'queue-bell', at: '', id: '', e }); }); }).catch(() => {});
  // whether its copy is still at it: its beat (a rollout's comes every EJ_PROG, a game's about every 18 s)
  // (took.pg: the page that has it: a device can have two windows; one of this device's own that is silent is soon given up: a reload)
  const ejAlive = (d) => (d.took.pg === HQ.tok ? EJ.run.has(d.id) : Date.now() - (Date.parse(d.took.beat || d.took.at) || 0) < (d.what === 'roll' || d.took.dev === paMe() ? EJ_DEAD : PA_ALIVE));
  // this copy takes them: a computer's working copy that never holds, not older than another's, its engine free to work
  const ejFit = () => { try { return EJ_ON && TARGET === 'tile' && !!Q.db && paSole() && bgAny() && !verOld() && PG.engOk(); } catch (e) { return false; } };
  // the computers that do, fastest first (PG.rank: by their real rollouts); one closed since its last record is none
  function ejCands(tried = []) {
    const me = paMe(); let L = []; try { L = PG.devs(); } catch (e) { L = []; }
    return L.filter((d) => d.id !== me && d.fresh && !d.gone && d.x && d.x.ej === 1 && !verOlder(d.ver, verMax()) && !tried.includes(d.id)).sort(PG.rank).map((d) => ({ id: d.id, name: String(d.name || 'another device'), sc: +d.sc || 0, vis: d.vis }));
  }
  // ---- the device that sends: one that holds its work during a game (a phone, a tablet, a small computer)
  // (29 December 2026: route('score'), route('roll'))
  // A waiting job that nobody took in time, counted from when this device could first know, and never on what it knew before
  // it slept (K46): on a computer that is on screen H1_ON, else H1_OFF; a rollout the user waits for, EJ_TAKE
  function ejLate(d, lim) {
    const now = Date.now(); if (!EJ.first.has(d.id)) EJ.first.set(d.id, now);
    let v = null; try { v = PG.devs().find((x) => x.id === d.to) || null; } catch (e) { v = null; }
    return now - hoFrom(EJ.first.get(d.id)) >= (lim || routeWait(d.what, v && v.vis)) && hoSure(v);
  }
  // A game of Progress's queue handed to a computer: true while one has it, or will have; false: this device scores it.
  function ejGive(rec, mk) {
    const id = 's-' + rec, d = EJ.m.get(id), now = Date.now();
    if (EJ.mute.has(id)) return false;
    if (d && d.state === 'run') { if (d.took.dev === paMe()) return false; if (ejAlive(d)) { EJ.first.set(id, now); return true; } return !ejLate(d, H1_OFF); }          // (gone silent: another computer's first)
    // (30 December 2026) put back by this phone as the next game began, or sent to a computer that has gone since: nobody is there to take it,
    // so it is scored here as soon as it can be. One that comes first still takes it
    if (d && d.state === 'wait') return !(!route('score').dev && hoSure(null)) && !ejLate(d);
    const on = d && d.state === 'failed' ? null : route('score').dev; if (!on) return false;
    const j = ejMk('score', id, on, mk()); EJ.first.set(id, now); ejSee(j);
    // (written under the lease, as a claim is: a computer that has the game too, from its file, may be claiming it at this moment,
    // and its claim must not be written over; another copy's document that is there already: nothing to send)
    hqClaim(id, (x) => x.state === 'wait' && !x.took && !x.data, () => ({ ...j }), EJW).then((c) => (c ? ejRing(id) : c === false ? 0 : ejRead(id).then((a) => { if (!a.ok) throw new Error('not sent'); if (!a.d) EJ.m.delete(id); })))
      .catch(() => { EJ.m.delete(id); EJ.mute.set(id, now); later(() => EJ.mute.delete(id), 60000); PG.kick(); });      // (not sent: scored here, or sent again)
    return true;
  }
  // ---- one copy scores a game (progress.js kick, on every device, before a game's scoring starts)
  // 'yes': this copy has it now; 'no': another has (or, on a phone, a computer will); 'done': its record came meanwhile.
  // The store giving no word at all for H1_OFF (no connection): 'yes', so a game played offline is still scored; its record
  // is written later and never over one that has come further (progress.js put).
  async function ejOwn(rec, mk) {          // (mk: the game, for a phone's own claim: a computer can take over from it)
    if (!EJ_ON || TARGET !== 'tile' || !Q.db) return 'yes';
    const id = 's-' + rec, me = PG.dev(), at = new Date().toISOString(), now = Date.now();
    const c = await hqClaim(id, (d) => d.state === 'wait' || (d.state === 'run' && !!d.took && !ejAlive(d)) || d.state === 'failed' && !bgAny(),
      (d) => ({ state: 'run', to: me.id, toName: me.name || '', took: { dev: me.id, name: me.name || '', at, beat: '', pg: HQ.tok }, ...(!d.data && mk && !bgAny() ? { data: JSON.stringify(mk()) } : {}) }), EJW);
    if (c) {
      const J = { id, at }; EJ.nul = null; EJ.run.set(id, J); hoMark(); ejBeat(J);
      if (await PG.recNow(rec)) { ejOver(rec); return 'done'; }          // (whoever had it before wrote the record first and let go after)
      return 'yes';
    }
    if (c === false || (EJ.lost.get(id) || 0) > now) { EJ.nul = null; return 'no'; }
    if (!EJ.nul) EJ.nul = { t: now };
    return now - EJ.nul.t >= H1_OFF ? 'yes' : 'no';
  }
  // a game being scored: the beat in its document, on a timer that keeps going in a hidden window; none while this device holds
  // its work (a game is played on the phone that had to score the last one): another may have it then
  function ejBeat(J) { later(() => { if (EJ.run.get(J.id) !== J) return; const d = EJ.m.get(J.id); if (d && !J.quiet && !holdWork()) hqUp(d, { took: { beat: new Date().toISOString() } }, EJW).catch(() => {}); ejBeat(J); }, Math.min(H1_BEAT, PA_ALIVE / 3, EJ_DEAD / 2.5)); }
  // still this copy's, before the record is written (the store giving no word: yes, the writing itself looks again)
  async function ejStill(rec) {
    const id = 's-' + rec, J = EJ.run.get(id); if (!J) return true;
    const a = await ejRead(id); if (!a.ok || (a.d && a.d.state === 'run' && a.d.took && a.d.took.dev === paMe() && a.d.took.at === J.at)) return true;
    ejLeft(id); return false;
  }
  const ejLeft = (id) => { EJ.run.delete(id); EJ.hand.delete(id); EJ.first.delete(id); hoMark(); };
  function ejOver(rec) { const id = 's-' + rec; ejLeft(id); if (EJ_ON && Q.db) ejDel(id); later(ejKick, 50); }
  // the engine stopped in the middle (a review, a game): let go, so that another copy can have it at once
  function ejBack(rec) {
    const id = 's-' + rec, J = EJ.run.get(id), d = EJ.m.get(id); ejLeft(id); if (!J || !d) return;
    if (!d.data) return ejDel(id);                                       // (this copy's own claim, nobody's job: nothing to do it from)
    hqUp(d, { state: 'wait', took: null }, EJW).then(() => ejRing(id)).catch(() => {});
  }
  // a game that can't be read here: no other copy could either; the sender says why
  function ejBad(rec, e) { const id = 's-' + rec, d = EJ.m.get(id); ejLeft(id); if (d) hqUp(d, { state: 'failed', err: xWhyShort((e && e.message) || e), end: new Date().toISOString() }, EJW).catch(() => {}); }
  // may a computer try for these games again? (nobody has them, as far as it knows; the claim itself decides)
  const ejFree = (recs) => recs.some((r) => { const id = 's-' + r, d = EJ.m.get(id); return (EJ.lost.get(id) || 0) <= Date.now() && !(d && d.state === 'run' && ejAlive(d)); });
  // who has these games, for Progress's words: "your Desktop"; '' when this device has one, or nobody
  function ejWhere(recs) { const L = recs.map((r) => EJ.m.get('s-' + r)).filter((d) => d && hqOpen(d)), n = L.map((d) => (d.took && d.took.name) || d.toName).find(Boolean); return n && !L.some((d) => d.took && d.took.dev === paMe()) ? 'your ' + n : ''; }
  // ---- the computer
  // Its jobs, oldest first, one game and one rollout at a time each. A job goes to the fastest fit computer that has none of
  // its kind in hand; one that falls to another is taken here only when that one lets it wait EJ_SECOND.
  // (27 December 2026) A game that has its record already, still waiting in the queue: a phone back from a silence can send one it had not
  // yet heard was scored. No copy could do anything with it (scoreJob), so it stayed the oldest job, was dealt out first at every
  // look, and kept every computer from the games behind it for hours. Whoever knows the record takes it out: a computer at its look, its sender.
  const ejStale = () => { for (const d of [...EJ.m.values()]) if (d.what === 'score' && !EJ.run.has(d.id) && !(d.state === 'run' && d.took && ejAlive(d)) && PG.recHas(d.id.slice(2))) { EJ.hand.delete(d.id); ejDel(d.id); } };
  function ejKick() {
    if (!EJ.m.size || !ejFit()) return;
    ejStale(); ejHand();
    const me = paMe(), now = Date.now(), J = [...EJ.m.values()].filter(hqOpen).sort(hqOrder), given = { score: new Set(), roll: new Set() };
    for (const j of J) if (j.state === 'run' && j.took && ejAlive(j)) given[j.what].add(j.took.dev);
    for (const id of EJ.hand) given[/^s-/.test(id) ? 'score' : 'roll'].add(me);
    for (const j of J) {
      if (EJ.hand.has(j.id) || (j.state === 'run' && ejAlive(j)) || (EJ.lost.get(j.id) || 0) > now || !j.data || (j.what === 'roll' && now - (Date.parse(j.at) || 0) > EJ_ROLL)) continue;
      const tried = j.state === 'run' && j.took.dev !== me ? hqUnion(j.tried, j.took.dev) : j.tried; if (tried.includes(me)) continue;
      const L = [...ejCands(tried), { id: me, sc: +PG.dev().sc || 0, me: true }].sort(PG.rank), top = L.find((d) => !given[j.what].has(d.id)); if (!top) continue;
      given[j.what].add(top.id);
      if (!top.me) {
        let w = EJ.due.get(j.id); if (!w || w.to !== top.id || w.upd !== j.upd) EJ.due.set(j.id, w = { to: top.id, upd: j.upd, t: now });
        if (now - w.t < EJ_SECOND) { if (!EJ.tm) EJ.tm = later(() => { EJ.tm = 0; ejKick(); }, EJ_SECOND + 100); continue; }
        if (given[j.what].has(me)) continue; given[j.what].add(me);
      }
      EJ.hand.add(j.id);
      if (j.what === 'roll') ejRollRun(j);
      else { let d = null; try { d = JSON.parse(j.data); } catch (e) { d = null; } if (d && d.g) PG.scoreJob(j.id.slice(2), d); else { EJ.hand.delete(j.id); ejBad(j.id.slice(2), 'the game did not come with it'); } }
    }
    ejHand();
  }
  // a game that is no longer in Progress's queue here (its claim refused, say), or has its record: not in hand any more
  function ejHand() { for (const id of [...EJ.hand]) if (/^s-/.test(id) && !EJ.run.has(id) && !PG._state.q.some((x) => x.job && 's-' + x.id === id)) EJ.hand.delete(id); }
  // the second round's messages: the plays not rolled out that land within 0.08 of the rolled-out best; more: [{ post, e: [1- to 4-ply] }]
  function ejSecond(msgs, res, more) {
    if (!Array.isArray(more) || !msgs.every((m) => m.cmd === 'rollPlay')) return [];
    const k = (b) => JSON.stringify(b), ro = new Map(msgs.map((m, i) => [k(m.post), res[i]])), m0 = msgs[0], RL = PG.ROLLOUT;
    return RL.second(RL.order(more, (p, lv) => (lv === 5 ? (ro.get(k(p.post)) || {}).e : p.e[lv - 1]), 5), (x) => ro.has(k(x.p.post)), msgs.length).map((x) => ({ ...m0, post: x.p.post }));
  }
  // one rollout job: claimed, its engine messages run (on workers of their own: app.js Pool.roll), how far it is written every EJ_PROG with
  // the beat; a job no longer this copy's (cancelled, taken back) stops there and nothing is written
  async function ejRollRun(j) {
    const v = PG.dev(), at = new Date().toISOString(), id = j.id; let c = null;
    try {
      c = await hqClaim(id, (d) => d.state === 'wait' || (d.state === 'run' && !!d.took && !ejAlive(d)), (d) => ({ state: 'run', to: v.id, toName: v.name || '', tried: d.state === 'run' && d.took.dev !== v.id ? hqUnion(d.tried, d.took.dev) : d.tried, took: { dev: v.id, name: v.name || '', at, beat: '', pg: HQ.tok } }), EJW);
      if (!c || c.state !== 'run') return;
      EJ.run.set(id, { id, at }); hoMark();
      const P = ENG.pool, D = JSON.parse(c.data), msgs = (D.cmds || []).filter((m) => m && /^roll(Play|Cube)$/.test(m.cmd)).slice(0, 12), pc = msgs.map(() => 0), t0 = Date.now(); let o = null, said = -1, add = [];
      if (!P || !msgs.length) throw new Error(P ? 'nothing to roll out' : 'the engine is not running');
      // (29 December 2026) then the second round, as the page itself would make it (shared/rolls.js), from the plays' values that came along
      const two = (r1) => { add = ejSecond(msgs, r1, D.more); if (!add.length) return r1; pc.push(...add.map(() => 0)); return P.roll(add, (i, [d, t]) => { pc[msgs.length + i] = t ? d / t : 0; }).then((r2) => r1.concat(r2)); };
      const all = P.roll(msgs, (i, [d, t]) => { pc[i] = t ? d / t : 0; }).then(two).then((r) => { o = { r }; }, (e) => { o = { e }; });
      const still = (a) => !a.ok || !!(a.d && a.d.state === 'run' && a.d.took && a.d.took.dev === v.id && a.d.took.at === at);
      while (!o) {
        await Promise.race([all, new Promise((r) => later(r, EJ_PROG))]); if (o) break;
        if (!still(await ejRead(id))) { P.dropRoll(msgs); P.dropRoll(add); return; }
        const n = Math.round(100 * pc.reduce((a, b) => a + b, 0) / pc.length); if (o) break;
        await hqUp(c, { pc: Math.max(n, said), took: { beat: new Date().toISOString() } }, EJW).catch(() => {}); said = Math.max(n, said);
      }
      if (o.e) throw o.e;
      if (still(await ejRead(id))) { await hqUp(c, { state: 'done', pc: 100, ...(add.length ? { add: JSON.stringify(add) } : {}), res: JSON.stringify(o.r), secs: Math.round((Date.now() - t0) / 100) / 10, end: new Date().toISOString() }, EJW); ejRing(id); }
    } catch (e) {
      if (!c || c.state !== 'run') return;
      const tried = hqUnion(c.tried, v.id), nx = tried.length < HO_TRIES ? ejCands(tried)[0] : null, why = xWhyShort((e && e.message) || e);
      await hqUp(c, nx ? { state: 'wait', took: null, tried, err: why, to: nx.id, toName: nx.name } : { state: 'failed', tried, err: why, end: new Date().toISOString() }, EJW).then(() => (nx ? ejRing(id) : 0)).catch(() => {});
    } finally { EJ.run.delete(id); EJ.hand.delete(id); hoMark(); later(ejKick, 50); }
  }
  // a hidden computer hears late of a new document: the bell is read at the clock's tick, and every WK_PACE while a phone says
  // that BG Play is on screen there (WK), also by a computer that is writing or could not take a High
  async function ejBell(b) {
    const k = b ? String(b.e || '') || hqKey(b) : ''; if (!ejFit() || EJ.finding || (k === EJ.bell && Date.now() - EJ.askAt < HQ_NET)) return;
    EJ.finding = true; EJ.n.find++;
    try {
      const s = await Q.db.collection('qexp').where('kind', '==', 'engine-job').get(), ids = new Set(); for (const d of s.docs) { const x = d.data(); ids.add(x.id); ejSee(x); }
      const id = b && b.e ? String(b.e).split(' ')[1] : ''; if (snapOld(s)) { if (id && !(await ejRead(id)).ok) return; } else for (const x of [...EJ.m.keys()]) if (!ids.has(x) && !EJ.run.has(x)) EJ.m.delete(x);
      EJ.bell = k; EJ.askAt = Date.now();
    } catch (e) { /* at the next look */ } finally { EJ.finding = false; }
    ejKick();
  }
  async function ejLook() { EJ.n.look++; const b = await paGetF('_hq'); if (b.ok) await ejBell(b.d); return b.ok; }
  async function ejPace() {
    if (EJ.pace || !document.hidden || !ejFit()) return; EJ.pace = true;
    try {
      if (!wkCan()) { const w = await paGetF('_wake'); if (w.ok && w.d) wkSee({ ...w.d, look: null }); }          // (else wkRead does)
      if (!wkCan() && (hqAbout() || wkOn())) await ejLook();                                                      // (else hqLook does)
      while (document.hidden && wkOn() && ejFit()) { await new Promise((r) => later(r, WK_PACE)); if (!WK.pace && !(await ejLook())) return; }
    } finally { EJ.pace = false; }
  }
  // the clock: the hidden look, the jobs, what is old
  function ejTick() {
    if (!EJ_ON) return;
    const now = Date.now(), me = paMe();
    ejStale(); ejPace(); ejKick();
    for (const d of [...EJ.m.values()]) if (d.from === me && !EJ.run.has(d.id) && now - (Date.parse(d.upd) || 0) > EJ_OLD) ejDel(d.id);
  }
  // ---- "Roll out" by hand on the phone (app.js BGP_RV.roll; review.js rvRoll)
  // r: { op: 'can' } -> true when it would go to a computer; { op: 'state', key } -> { names } when a rollout of that decision (key)
  // is under way, failed, or done and not shown yet; { key, names, cmds } sends one, { op: 'attach' | 'cancel' | 'here' | 'retry', key }.
  // on.state(s), s as a High's (h1Call): ph 'wait' | 'run' | 'quiet' | 'fail' | 'done' | 'fell' | 'gone', name, line, pc, and with
  // 'done' cmds and res; it answers true when the page still shows that decision.
  const ejRolls = (key) => [...EJ.m.values()].filter((d) => d.what === 'roll' && d.from === paMe() && d.key === key && /^(wait|run|done|failed)$/.test(d.state)).sort(hqOrder).pop() || null;
  function ejRoll(r, on) {
    const op = r.op || 'send'; if (op === 'can') return route('roll').to === 'job';
    const d = ejRolls(r.key); if (op === 'state') return d ? { names: d.names || [] } : null;
    if (op === 'cancel' || op === 'here') return d ? (op === 'here' && d.state === 'wait' ? ejRollHere(d, '', true) : ejRollOff(d, op)) : null;
    if (op === 'attach' || (op === 'send' && d && hqOpen(d))) { if (!d) return 'none'; ejRollOn(d, on); return 'sent'; }
    let j = null; const was = d && EJ.rolls.get(d.id), on1 = on || (was && { state: was.on });
    if (op === 'retry') { if (!d) return 'none'; const to = route('roll', { again: true }).dev; j = { ...ejMk('roll', 'r-' + hqId(), to, null), data: d.data, key: d.key, names: d.names || [] }; ejDel(d.id); }
    else { const to = route('roll').dev; if (!to) return 'no computer'; j = { ...ejMk('roll', 'r-' + hqId(), to, { cmds: r.cmds, ...(r.more ? { more: r.more } : {}) }), key: String(r.key), names: (r.names || []).map(String) }; if (d) ejDel(d.id); }
    if (d) EJ.rolls.delete(d.id);                                       // (the old one's end is no news to the page: this one takes its place)
    ejSee(j); ejRollOn(j, on1);
    ejPut(j).then(() => ejRing(j.id)).catch(() => { if (EJ.m.has(j.id)) { EJ.m.delete(j.id); ejRollTell(j, { ph: 'fell', why: 'It could not be sent. Rolling it out here.' }); } });
    return 'sent';
  }
  function ejRollOn(d, on) {
    EJ.rolls.set(d.id, { id: d.id, on: on && on.state, rv: window.BGP_RV, t: Date.now(), tookT: 0, ph: '', readAt: 0, away: 0 }); if (!EJ.first.has(d.id)) EJ.first.set(d.id, Date.now());
    if (!EJ.clk) EJ.clk = setInterval(() => { if (!EJ.rolls.size) { clearInterval(EJ.clk); EJ.clk = 0; return; } ejSteps(); }, 1000);
    setTimeout(ejSteps, 0);
  }
  function ejRollTell(d, s) { const E = EJ.rolls.get(d.id); if (!E || !E.on || window.BGP_RV !== E.rv || !$('rvFrame')) return false; try { return E.on(JSON.parse(JSON.stringify(s))) === true; } catch (e) { return false; } }
  function ejRollLine(d, E) {
    const nm = (d.took && d.took.name) || d.toName || 'a computer';
    if (E.ph === 'fail') return `${nm} couldn't roll it out: ${d.err || 'it stopped'}.`;
    if (E.ph === 'quiet') return `${nm} stopped reporting.`;
    if (E.ph === 'run') return `Rolling out on ${nm} (${Math.max(0, Math.round((Date.now() - E.tookT) / 1000))} s) · ${h1Dev()} is free`;
    const k = 1 + [...EJ.m.values()].filter((x) => x.what === 'roll' && x.id !== d.id && hqOpen(x) && hqOrder(x, d) < 0).length; return `Queued for ${nm}` + (k > 1 ? ` (${ordinal(k)})` : '');
  }
  function ejSteps() { for (const E of [...EJ.rolls.values()]) ejStep(E); }
  function ejStep(E) {
    const d = EJ.m.get(E.id), now = Date.now(); if (E.busy) return;
    if (!d) { EJ.rolls.delete(E.id); ejRollTell2(E, { ph: 'gone' }); return; }
    // (the listener may be late after a sleep: a job that shows no change for EJ_PROG x 3 is read by itself)
    if (hqOpen(d) && !document.hidden && now - (Date.parse(d.upd) || 0) > 3 * EJ_PROG && now - E.readAt > 3 * EJ_PROG) { E.readAt = now; ejRead(E.id).then(() => ejStep(E)); }
    if (d.state === 'run' && !E.tookT) E.tookT = now; if (d.state === 'wait') E.tookT = 0;
    E.ph = d.state === 'wait' ? 'wait' : d.state === 'failed' ? 'fail' : d.state === 'done' ? 'done' : d.state === 'run' ? (now - Math.max(Date.parse(d.took.beat || d.took.at) || 0, E.tookT) < EJ_DEAD || now - HO.wake < HO_GRACE ? 'run' : 'quiet') : 'gone';
    if (E.ph === 'wait' && ejLate(d)) return ejRollHere(d, `${d.toName || 'The computer'} didn't start it in ${Math.round(EJ_TAKE / 1000)} s. Rolling it out on ${h1Dev()} instead.`);
    if (E.ph === 'done') { let c = [], res = []; try { c = JSON.parse(d.data).cmds.concat(d.add ? JSON.parse(d.add) : []); res = JSON.parse(d.res); } catch (e) { res = []; } if (ejRollTell(d, { ph: 'done', cmds: c, res, secs: d.secs })) { EJ.rolls.delete(E.id); ejDel(E.id); } else ejRollGone(E); return; }
    if (E.ph === 'gone') { EJ.rolls.delete(E.id); ejRollTell2(E, { ph: 'gone' }); return; }
    if (!ejRollTell(d, { ph: E.ph, name: (d.took && d.took.name) || d.toName || '', line: ejRollLine(d, E), pc: d.state === 'run' ? +d.pc || 0 : 0 }) && E.ph === 'fail') ejRollGone(E);
  }
  // ended while its page shows something else: nothing more to follow; the page asks when it is there again (op 'state')
  function ejRollGone(E) { if (!E.on || window.BGP_RV !== E.rv || !$('rvFrame') || ++E.away > 5) EJ.rolls.delete(E.id); }
  function ejRollTell2(E, s) { if (E.on && window.BGP_RV === E.rv && $('rvFrame')) try { E.on(s); } catch (e) { /* the page is gone */ } }
  // Rolled out here: by itself (nobody took it: only with that decision still on screen) or as the user asked. The job is
  // claimed first, so a computer that takes it at the same moment keeps it.
  async function ejRollHere(d, why, user) {
    const E = EJ.rolls.get(d.id); if (!E || E.busy) return; E.busy = true;
    try {
      if (!user && !ejRollTell(d, { ph: 'can' })) return;
      const c = await hqClaim(d.id, (x) => x.state === 'wait', () => ({ state: 'here', cx: 1, end: new Date().toISOString() }), EJW);
      if (!c && user) return void ejRollOff(d, 'here');
      if (!c && c === false) return;
      if (!c && EJ.lost.has(d.id) && EJ.lost.get(d.id) > Date.now()) return;           // (a computer is claiming it at this moment)
      ejRollTell(d, { ph: 'fell', why }); EJ.rolls.delete(d.id); ejDel(d.id);
    } finally { E.busy = false; }
  }
  // cancelled (or taken back while it runs there: the computer stops at its next look and keeps nothing)
  function ejRollOff(d, op) {
    if (op === 'here') ejRollTell(d, { ph: 'fell', why: '' }); EJ.rolls.delete(d.id); EJ.m.delete(d.id);
    if (!hqOpen(d)) { ejDel(d.id); return true; }
    hqUp(d, { state: 'cancelled', cx: 1, end: new Date().toISOString() }, EJW).then(() => ejRing(d.id)).catch(() => {}).then(() => later(() => ejDel(d.id), 3 * EJ_DEAD));
    return true;
  }

  // ---- the wake word (WK, 24 December 2026): a phone says that BG Play is on screen there, in a document of its own,
  // qexp/_wake { v, kind 'queue-wake', at, dev, name, vis 'on' | 'off', by }: when it is shown, about every WK_EVERY while it stays
  // on screen, and once when it is hidden, if the page still can. A hidden computer that could take a job reads the word at
  // every tick of the clock, whoever has been about; while it is under WK_AGE old it reads the queue's bell every WK_PACE, on
  // timers that keep going in a hidden window (later). Older than that, or after a read that failed: the 15 s ticks again. No
  // fast reading on screen (the listener delivers the jobs), nor while this copy writes something.
  // The word's age: two devices' clocks can differ, so a word seen to change between two reads counts from now.
  // (25 December 2026) by { <device>: { at, vis } }: each phone's own last word, for the push (puLook). A phone can run BG Play
  // in two copies (the browser, the Claude app), and the newest word alone is the last writer's: the other copy's is lost. So a
  // word is a change, which the store merges (wkPut); at, dev, name, vis and look stay the newest word's, as a computer on an
  // older version reads them. A second window of the same browser (PG.second: it keeps no status record) says its word too, as
  // by.<device>.b: until then the page in front of the user could be silent while the one behind it had said 'off'.
  const WK_EVERY = +window.BGP_WK_EVERY || 4 * 60000, WK_AGE = +window.BGP_WK_AGE || 10 * 60000, WK_PACE = +window.BGP_WK_PACE || 2000;
  const WK = { b: false, at: 0, vis: '', key: '', readAt: 0, until: 0, reading: false, pace: false, n: 0 };
  function wkOn() { return Date.now() < WK.until; }
  document.addEventListener('visibilitychange', () => wkSay());
  // the phone
  function wkSay(look) {
    if (TARGET !== 'tile' || !Q.db || !window.PG || !PG.dev || !PG.dev().mob || !(paSole() || paSecond()) || verOld()) return;
    const vis = document.hidden ? 'off' : 'on', now = Date.now(), me = PG.dev(), two = !paSole();
    if (vis === 'off' ? WK.vis !== 'on' : !look && WK.vis === 'on' && now - WK.at < WK_EVERY) return;
    WK.vis = vis; WK.at = now;
    const at = new Date(now).toISOString(), wasB = WK.b, about = LK.d; WK.b = two;
    Promise.resolve().then(() => wkPut({ v: 1, kind: 'queue-wake', at, dev: me.id, name: me.name || '', vis, by: { [me.id]: two ? { b: { at, vis } } : { at, vis, ...(wasB ? { b: null } : {}) } } }, about, now)).then(() => { if (LK.d) lkRing(now); }, () => { if (WK.at === now) { WK.vis = ''; LK.said = ''; } });       // (said again at the next tick)
  }
  // The merge goes into objects, so a decision named before (look) is taken away first, or parts of it would stay in the new
  // one; a newer word said in between (WK.at) goes first, and this one is dropped. No document yet: a whole one.
  async function wkPut(w, look, now) {
    const D = Q.db.doc('qexp/_wake'), whole = () => D.set({ ...w, ...(look ? { look } : {}) }); if (typeof D.update !== 'function') return whole();
    try { if (look) { await D.update({ look: null }); if (WK.at !== now) return; } await D.update({ ...w, look: look || null }); } catch (e) { if (!noDoc(e)) throw e; return whole(); }
  }
  // the computer: the word as read, or as the listener brings it
  function wkSee(w) {
    if (!w || w.kind !== 'queue-wake' || !w.at) return;
    const key = `${w.dev} ${w.at}`, now = Date.now(); if (key === WK.key) return;
    WK.until = Math.max(WK.until, (WK.key && now - WK.readAt < 60000 ? now : Math.min(now, Date.parse(w.at) || 0)) + WK_AGE); WK.key = key;
    if (w.look) ahSee(w.look);
  }
  const wkCan = () => document.hidden && TARGET === 'tile' && !!Q.db && !PA.taking && !hqWriting() && !hqWhy();          // (hqWhy: never a phone, nor a copy that could not write one)
  function wkRead() {
    if (WK.reading || !wkCan()) return;
    WK.reading = true; WK.n++;
    paGetF('_wake').then(({ ok, d }) => { WK.reading = false; if (ok) { wkSee(d); WK.readAt = Date.now(); wkPace(); } });
  }
  async function wkPace() {
    if (WK.pace || !wkOn() || !wkCan()) return;
    WK.pace = true;
    try { while (wkOn() && wkCan() && await hqLook(true)) { hqKick(); await new Promise((r) => later(r, WK_PACE)); } } finally { WK.pace = false; }
  }

  // ---- the engine's work ahead of time (LK on the phone, AH on the computer, 24 December 2026)
  // The phone: one decision open for LK_AFTER (an error in a review, a quiz card once its answer is shown, the Explain of a
  // position), with no High kept for it and none in the queue, goes with the wake word (look: what a job for its High would say,
  // h1About), and the bell's w tells the computers that read the bell. A quiz card before its answer: never.
  // The computer: the one that would take the job now, if nobody is using it, runs the engine's part of that High in its
  // background page (review.js's mode 'ahead': no Claude) and holds every answer of the engine in memory, each under the exact
  // question asked of it (the way of the before-and-after screen: qx.jobs). The job then asks the same questions and takes
  // the answers held; a question that is not among them is worked out as always. Held only for the same decision, play,
  // level, rollouts, version and rules (ahKey); the last AH_KEEP, for AH_AGE. Only the newest decision named is worked on; anything
  // real stops it at once, but its own job, which waits for its end (ahFor).
  const LK_AFTER = +window.BGP_LK_AFTER || 3000, AH_KEEP = 3, AH_AGE = +window.BGP_AH_AGE || 15 * 60000, AH_WAIT = 60000, AH_MAX = 3 * 60000, AH_IDLE = window.BGP_AH_IDLE != null ? +window.BGP_AH_IDLE : 60000;
  const LK = { k: '', t: 0, said: '', d: null, tm: 0 }, AH = { m: new Map(), run: null, want: null, n: 0 };
  const lkSort = (v) => (Array.isArray(v) ? v.map(lkSort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, lkSort(v[k])])) : v);
  const ahKey = (c) => JSON.stringify(lkSort([c.one, c.ref, c.cmp || '', c.level, c.where, c.item || null, c.page || null, c.pos || null, VERSION, TILE_RULES]));
  // the phone
  function lkNow() {
    if (document.hidden || !Q.db || !PG.dev().mob) return null;
    const H = ibPage(), p = posPage(), C = Q.cur, plain = (x) => (x ? JSON.parse(JSON.stringify(x)) : null); let q = null, o = null;
    if (p) { const a = p.look ? plain(p.look()) : null; if (a) { q = posAskQ(a); o = {}; } }
    else if (H) {
      const a = H.page.look ? plain(H.page.look()) : null, it = a && window.BGP_RV.items.find((x) => x.id === a.item); if (!it || !it.err) return null;
      const r = xReviewQ(H.recs, it, { ...a, opp0: window.BGP_RV.botName }); if (typeof r !== 'string') { q = { ...r, it: r.it || it }; o = { where: 'review', page: revPage(a) }; }
    } else if (Q.open && C && C.q && !(C.look && C.look.link) && !$('rvFrame') && !C.xrun && ['right', 'shown'].includes(C.state)) { q = C.q; o = { where: 'quiz', cmp: xViewOf(C).cmp }; }
    if (!q || h1Of(q)) return null;
    const d = h1About(q, 'high', o); if (!q.pos) { const X = xOf(q, d.ref); if (X.kind === 'loading' || X.kind === 'review' || (X.kind === 'deeper' && X.level !== 'medium')) return null; }
    return plain(d);
  }
  function lkTick() {
    if (window.BGP_LK_OFF) return;                      // (tests)
    let d = null; try { d = lkNow(); } catch (e) { d = null; }
    const k = d ? ahKey(d) : '', now = Date.now(); if (k !== LK.k) { LK.k = k; LK.t = now; LK.said = ''; if (!document.hidden) LK.d = null; }          // (opened again: named again; a computer that still holds it does nothing)
    if (!k || LK.said === k || now - LK.t < LK_AFTER || route('explain').to !== 'job') return;
    LK.said = k; LK.d = d; wkSay(true);
  }
  const lkRing = (at) => Q.db.doc('qexp/_hq').update({ w: new Date(at).toISOString() }).catch(() => {});          // (a merge: the bell's own at and id stay; no bell yet: the next tick)
  // the computer
  const ahHeld = (k) => { const h = AH.m.get(k); return h && Date.now() - h.at < AH_AGE ? h : null; };
  const ahUsed = () => userAt() || (!document.hidden && Date.now() - ((PG._dv || {}).touch || 0) < AH_IDLE) || PG._ro.busy || PG._state.busy;          // (someone is at this computer, or it scores or rolls out games)
  function ahSee(d) { AH.want = { d: JSON.parse(JSON.stringify(d)), at: Date.now() }; ahStep(); }
  function ahStep() {
    const W = AH.want; if (!W) return;
    if (Date.now() - W.at > 120000) { AH.want = null; return; }
    const k = ahKey(W.d); if (ahHeld(k) || (AH.run && AH.run.k === k)) { AH.want = null; return; }
    ahStop();                                             // (the newest decision named, alone)
    if (TARGET !== 'tile' || PA.taking || paWhy() || !bgAny() || $('rvFrameBg') || ahUsed()) return;
    const me = PG.dev(), runs = hqRuns(), L = hoCands({ queue: true }).filter((x) => !runs.has(x.id)).concat({ id: me.id, sc: +me.sc || 0, free: true, me: true }).sort(hqFirst); if (!L[0].me) return;
    AH.want = null; ahRun(k, W.d);
  }
  function ahTick() {
    for (const [k, h] of AH.m) if (Date.now() - h.at >= AH_AGE) AH.m.delete(k);
    ahStep();
  }
  // what the page asks its engine through (review.js SCREEN.jobs): get, put
  function ahStore() {
    const m = new Map();
    return { fp: VERSION, done: false, hit: 0, miss: 0, get(k) { const v = m.get(k); if (v === undefined) this.miss++; else this.hit++; return v; }, put(k, v) { m.set(k, v); }, size: () => [...m].reduce((a, [k, v]) => a + k.length + v.length, 0) };
  }
  function ahRun(k, d) {
    const A = AH.run = { k, jobs: ahStore(), job: null, t: Date.now() }; AH.n++;
    A.p = (async () => {
      let ok = false;
      try {
        const q = await hqQ({ ...d, id: 'ahead' }); if (AH.run !== A) return;
        if (!isPos(d) && xOf(q, d.ref).kind === 'deeper' && xOf(q, d.ref).level === 'high') return;
        A.job = xExec(q, 'ahead', 'high', { stay: true, bg: true, timeout: AH_MAX, start: HI_START, jobs: A.jobs }, { cmp: d.cmp, rv: d.where === 'review', page: d.page || null });
        const v = await A.job.p; ok = !!(v.ok && v.r && v.r.ahead);
      } catch (e) { /* nothing held */ }
      if (AH.run !== A) return;
      AH.run = null; if (!ok) return;
      A.jobs.done = true; A.jobs.hit = A.jobs.miss = 0; AH.m.delete(k); AH.m.set(k, { at: Date.now(), jobs: A.jobs, ms: Date.now() - A.t });
      for (const x of [...AH.m.keys()].slice(0, -AH_KEEP)) AH.m.delete(x);
    })();
    ahWatch(A);
  }
  async function ahWatch(A) {
    while (AH.run === A) {
      await new Promise((r) => later(r, 1000)); if (AH.run !== A) return;
      if (HQ.job && ahKey(HQ.job.rq) === A.k) continue;                       // (its own job waits for it)
      if (hqWriting() && !HQ.going || ahUsed() || [...HQ.m.values()].some((j) => j.state === 'run' && j.took && j.took.dev !== paMe() && ahKey(j) === A.k)) return ahStop();
    }
  }
  function ahStop() { const A = AH.run; if (!A) return; AH.run = null; if (A.job) A.job.cancel(); }
  // a job starts here: what is held for it, or null. The same decision being worked out: its end is waited for (the work began
  // earlier than the job, so its rest is shorter than the whole); it takes longer than AH_WAIT: what there is of it is used
  async function ahFor(J, R) {
    const own = HQ.held.get(J.id); HQ.held.delete(J.id); if (own) { ahStop(); own.hit = own.miss = 0; J.more = { ...J.more, held: 'page' }; return own; }
    const k = ahKey(J.rq), A = AH.run; let h = ahHeld(k); J.more = { ...J.more, held: h ? 'yes' : 'no' };
    if (!h && A && A.k === k) {
      R.step = 'Finishing the engine\'s work…'; const t = Date.now(); while (AH.run === A && !J.stop && !R.stop && Date.now() - t < AH_WAIT) await new Promise((r) => later(r, 150));
      if (AH.run === A) { ahStop(); h = { jobs: A.jobs }; } else h = ahHeld(k);
      if (h) J.more.held = 'joined';
    }
    ahStop(); return h ? h.jobs : null;
  }

  // ---- the draft (DR, 24 December 2026): when the writer of a queue job is done and its check starts, the computer stores the
  // text for the phone that asked, in a document of its own, qexp/_dr-<job id> { v, kind 'queue-draft', id, dev, tk (the claim it
  // belongs to: took.at), at, level, md }. Shown under the running line, while the job is being written under that same claim;
  // it is never the kept analysis: nothing reads it but drOf. Deleted when the job ends in any way (hqEnd), or by the computer
  // that takes the job over; one that is left over, by any device that sees it for DR_OLD without its job (drClean).
  const DR = { m: new Map(), bad: new Map(), said: new Set() }, DR_OLD = +window.BGP_DR_OLD || 20000;
  function drPut(J, md0) {
    if (J.stop || J.ended || !md0) return;
    const at = new Date().toISOString(), k = J.rq.took || {};
    J.more = { ...J.more, dr: at };
    J.dr = Promise.resolve().then(() => Q.db.doc('qexp/_dr-' + J.id).set({ v: 1, kind: 'queue-draft', id: J.id, dev: k.dev || '', tk: k.at || '', at, level: J.rq.level, md: md0 })).catch(() => {});
  }
  function drOff(J) { if (J.dr || J.gone) Promise.resolve(J.dr).then(() => drDel(J.id, (J.rq.took || {}).at)); }
  // only the draft of that claim (tk): never one that another computer has written since
  async function drDel(id, tk) {
    const x = DR.m.get(id); if (x && x.tk === tk) DR.m.delete(id);
    try { const a = await paGetF('_dr-' + id); if (a.ok && a.d && a.d.tk === tk) await Q.db.doc('qexp/_dr-' + id).delete(); } catch (e) { /* drClean, later */ }
  }
  const drSee = (d) => { if (d && d.kind === 'queue-draft' && d.id) DR.m.set(d.id, JSON.parse(JSON.stringify(d))); };
  function drFromDb(L, old) { if (old) return; DR.m.clear(); L.forEach(drSee); DR.sure = true; if (L.length) { h1All().forEach(h1Tell); drClean(); } }
  function drRead(id) { paGetF('_dr-' + id).then((a) => { if (a.ok && a.d) { drSee(a.d); paint(); } }); }
  const drOf = (d) => { const x = d && d.state === 'run' && d.took ? DR.m.get(d.id) : null; return x && x.tk === d.took.at ? String(x.md || '') : ''; };
  function h1Draft(S1) {
    const t = S1 && !S1.fail ? drOf(HQ.m.get(S1.rq)) : '';
    if (t && !DR.said.has(S1.rq) && !document.hidden && (h1Card(S1) || h1Live(S1))) { DR.said.add(S1.rq); hqUp(HQ.m.get(S1.rq), { drs: new Date().toISOString() }).catch(() => {}); }      // (when it was first on screen, for the log)
    return t;
  }
  function drClean() {
    if (!DR.sure || !HQ.sure || !Q.db || !paSole()) return;
    const now = Date.now(); for (const id of [...DR.bad.keys()]) if (!DR.m.has(id)) DR.bad.delete(id);
    for (const [id, x] of [...DR.m]) {
      const d = HQ.m.get(id); if (drOf(d) || (HQ.job && HQ.job.id === id)) { DR.bad.delete(id); continue; }
      if (!DR.bad.has(id)) DR.bad.set(id, now); else if (now - DR.bad.get(id) >= DR_OLD) { DR.bad.delete(id); drDel(id, x.tk); }
    }
  }
  // The reader's place in a scrolled text (el) that is about to be drawn again: the first line in view, found again by its
  // words (or by the line before it, where the check changed it), is put back at the same height. Returns what does that.
  function drHold(el) {
    if (!el || el.scrollTop <= 0) return null;
    const at = (b) => b.getBoundingClientRect(), all = (e) => [...e.querySelectorAll('p, li, tr')].filter((b) => b.offsetHeight > 0 && !b.closest('details:not([open])')), txt = (b) => b.textContent.trim();
    const v = at(el), L = all(el), k = L.findIndex((b) => at(b).bottom > v.top + 1); if (k < 0 || at(L[k]).top > v.bottom) return null;
    const y = at(L[k]).top - v.top, T = L.map(txt), y0 = el.scrollTop;
    return (e2) => {
      const N = all(e2), W = N.map(txt); let j = -1;
      for (let o = 0; o <= k && j < 0; o++) { let m = -1; W.forEach((t, i) => { if (t === T[k - o] && (m < 0 || Math.abs(i - k + o) < Math.abs(m - k + o))) m = i; }); if (m >= 0) j = Math.min(N.length - 1, m + o); }          // (the nearest, where a line stands twice)
      e2.scrollTop = y0; if (j >= 0) e2.scrollTop += at(N[j]).top - at(e2).top - y;
    };
  }

  // ============================================================= Claude refuses a call: busy, or out of usage (CL) (31 December 2026)
  // The user: a High refused as busy is no failure, a refused quick explanation queues itself, and what is refused because he is out of usage
  // stays in the queue and goes through after the reset (all but Proactive Analysis, which stops). A call refused with rate_limited: 'usage'
  // when the platform says it is his own limit (reason 'usage_limit'; it does not say when it resets), else 'busy' (too many at once, or too often).
  // A Medium or High (and the lesson) WAITS WHERE IT IS: the page keeps the engine's work and the writer's text, and asks again
  //   - once something of Claude's has ended, here or on another device (CL.freed: a slot is free), or at "Try now" (CL.now, for every device: the
  //     bell's `go`); else after CL_STEPS (1, 2, 5, 10 minutes), out of usage every CL_USAGE (30 minutes);
  //   - its job says so in its document (hold { why, at, next }): the other computers begin nothing new meanwhile (clGate), and it is shown as
  //     waiting, not as writing. No try is counted and no computer is withdrawn.
  //   - after CL_BUSY (busy) or CL_KEEP (out of usage) it lets go: the job is back in line (bz { why, at, next }), and begins again from the
  //     start, the first in line alone, until one has gone through. At most CL_DAYS after it was asked for.
  // (1 January 2027) A call whose connection to Claude is lost ('lost'; the review page tells it: claudeLost) waits in the same way, for a shorter time: asked
  // again after CL_LOST (5, 15, 30, 60 s), for CL_LOSTMAX (5 minutes) at most, then it fails as any other. Its job says nothing of a hold: the other computers go on.
  // Every refusal leaves a record in `timing` (state 'refused', level, call, its message, how many were running).
  const CL_STEPS = window.BGP_CL_STEPS || [60000, 120000, 300000, 600000], CL_USAGE = +window.BGP_CL_USAGE || 30 * 60000, CL_BUSY = +window.BGP_CL_BUSY || 20 * 60000, CL_KEEP = +window.BGP_CL_KEEP || 6 * 3600000,
    CL_DAYS = +window.BGP_CL_DAYS || 8 * 864e5, CL_FIRST = 4000, CL_LOST = window.BGP_CL_LOST || [5000, 15000, 30000, 60000], CL_LOSTMAX = +window.BGP_CL_LOSTMAX || 5 * 60000;
  const CL = { freed: 0, now: 0, go: null, holds: 0, rd: 0, no: null };
  const clWhy = (e) => (!e || e.code !== 'rate_limited' ? '' : e.reason === 'usage_limit' ? 'usage' : 'busy');
  const clSays = (why) => (why === 'lost' ? 'the connection to Claude was lost' : why === 'usage' ? 'out of Claude usage' : 'Claude is busy'), clStep = (why, n) => { const L = why === 'lost' ? CL_LOST : CL_STEPS; return why === 'usage' ? CL_USAGE : L[Math.min(n, L.length) - 1]; };
  const clGoes = (why) => (why === 'usage' ? `It goes on after the reset (tried every ${Math.round(CL_USAGE / 60000)} minutes)` : 'It goes on by itself');
  const clErr = (e) => String((e && e.message) || e || '').slice(0, 200);
  // something of Claude's has ended: what waits asks again
  function clFreed() { CL.freed = Date.now(); CL.no = null; qkTick(); }
  function clRecord(o) {
    CL.no = { why: o.why, t: Date.now() };
    try {
      const at = new Date().toISOString();
      Promise.resolve(Q.db.doc(`timing/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`).set(JSON.parse(JSON.stringify({ v: 2, state: 'refused', why: o.why, error: `${o.why === 'lost' ? 'upstream_error' : 'rate_limited'}${o.why === 'usage' ? ' (usage_limit)' : ''}: ${String(o.error || '').slice(0, 250)}`, at, tile: o.tile || 'bgplay-quiz', level: o.level || '', call: o.what || '', n: o.n || 1,
        rules: TILE_RULES, running: [...HQ.m.values()].filter((d) => d.state === 'run' && !d.hold && hqAlive(d)).length, waiting: [...HQ.m.values()].filter((d) => d.state === 'run' && d.hold).length, vis: document.hidden ? 'off' : 'on', device: String(navigator.userAgent || '').slice(0, 160), cores: navigator.hardwareConcurrency || 0 })))).catch(() => {});
    } catch (e) { /* no database */ }
  }
  // "Try now", on every device: the bell says it (a hidden computer reads the bell)
  function clBell(b) { const go = String((b && b.go) || ''); if (CL.go === null) { CL.go = go; return; } if (go > CL.go) { CL.go = go; CL.now = Date.now(); qkTick(); later(hqKick, 0); } }
  function clTry() {
    CL.now = Date.now(); CL.no = null; const go = CL.go = new Date(Math.max(CL.now, (Date.parse(CL.go || '') || 0) + 1)).toISOString();          // (always forward, whatever this device's clock says)
    for (const d of HQ.m.values()) if (d.state === 'wait' && d.bz && d.level !== 'quick') hqUp(d, { bz: { next: go } }).catch(() => {});
    hqRing('', go); qkTick(); later(hqKick, 300); ibMsg('Asking Claude again…'); ibList();
  }
  // What holds the queue: { why, until }: nothing new begins before; first: only the first in line. null: nothing. A job that waits on a computer
  // for Claude; or one that was let go, until its next try, and from then on alone until something has gone through since
  function clGate() {
    const L = [...HQ.m.values()], now = Date.now(); let G = null;
    const next = (d) => { const t = Date.parse(d.bz.next) || 0; return t - now > 2 * 3600000 ? 0 : t; }, since = (d) => L.some((x) => x.state === 'done' && String(x.end) > String(d.bz.at));          // (further ahead than any wait: another device's clock is wrong)
    for (const d of L) {
      if (d.level === 'quick') { if (d.state === 'wait' && d.bz && d.bz.why === 'usage' && now < next(d) && !G && !(CL.now > Date.parse(d.bz.at)) && !since(d)) G = { why: 'usage', until: next(d) }; continue; }
      if (d.state === 'run' && d.hold && hqAlive(d)) return { why: d.hold.why, until: Infinity };
      if (d.state === 'wait' && d.bz && !since(d)) { const t = next(d); if (now < t) { if (!G || t > G.until) G = { why: d.bz.why, until: t }; } else if (!G) G = { why: d.bz.why, until: 0, first: true }; }
    }
    if (G && G.first && L.some((d) => d.state === 'run' && hqAlive(d) && d.level !== 'quick')) return { why: G.why, until: Infinity };
    return G;
  }
  // why a job is waiting for Claude, or ''
  const clOf = (d) => (!d ? '' : d.state === 'run' ? (d.hold ? d.hold.why : '') : d.state === 'wait' ? (d.level === 'quick' ? (d.bz ? d.bz.why : '') : (clGate() || {}).why || '') : '');
  // nothing begins on any computer for now (a phone then doesn't write a waiting one itself either)
  const clHolds = () => { const G = clGate(); return !!G && G.until > Date.now(); };
  // the user was found out of usage here a moment ago: a job asked for now begins its life waiting
  const clNew = () => (CL.no && CL.no.why === 'usage' && Date.now() - CL.no.t < 60000 ? { bz: { why: 'usage', at: new Date().toISOString(), next: new Date(Date.now() + CL_USAGE).toISOString() } } : {});
  // The wait of one refused call. o: why, n (the refusals of this call so far), since (the first one), what ('writer', 'fact verifier', 'revision',
  // 'lesson'), level, error, tile; qx (the hidden page's run it is of), own (the lesson); gone(): stopped; say(line). true: ask again; false: give up
  async function clWait(o) {
    const now = Date.now(), at = (R) => !!(R && R.job && R.job.qx && R.job.qx === o.qx), J = o.qx && HQ.job && at(HQ.job.R) ? HQ.job : null, pa = !!o.qx && !J && at(PA.run), own = !!(J || o.own || (o.qx && at(MH.run)));
    clRecord(o);
    if (o.why === 'usage' && (pa || !own)) return false;                      // (a run stops; what the user looks at goes into the queue: the page's part)
    const max = o.why === 'lost' ? CL_LOSTMAX : o.own ? CL_DAYS : o.why === 'usage' ? CL_KEEP : CL_BUSY; if (now - o.since >= max) return false;
    const dl = now + clStep(o.why, o.n), hold = (on) => { try { if (o.qx && o.qx.onHold) o.qx.onHold(on); } catch (e) { /* the run is over */ } };
    CL.holds++; hold(true);
    if (J && o.why !== 'lost') J.hw = hqUp(HQ.m.get(J.id) || J.rq, { hold: { why: o.why, at: new Date(now).toISOString(), next: new Date(dl).toISOString() } }).catch(() => {});
    try {
      for (;;) {
        if (o.gone()) return false;
        const t = Date.now(), sig = Math.max(CL.freed, CL.now); if (t >= dl || (sig > now && t - sig >= (CL.now <= now && qkWaits() ? CL_FIRST : 0))) return true;          // (a quick explanation that waits goes first)
        o.say(`${xCap(clSays(o.why))}: waiting. ${clGoes(o.why)}.`); if (o.beat) o.beat();
        if (document.hidden && t - CL.rd >= 60000) { CL.rd = t; paGetF('_hq').then((b) => { if (b.ok) clBell(b.d); }, () => {}); }
        await new Promise((r) => later(r, 500));
      }
    } finally { CL.holds--; hold(false); }
  }
  // the call went through (or was not refused at once): the job is being written again
  function clWent(o) { const J = o && o.qx && HQ.job && HQ.job.R && HQ.job.R.job && HQ.job.R.job.qx === o.qx ? HQ.job : null; if (J) Promise.resolve(J.hw).then(() => { const d = HQ.m.get(J.id); if (d && d.hold && d.state === 'run') return hqUp(d, { hold: null }); }).catch(() => {}); }          // (after the write that said it waits)
  // a call of BG Play's own (the lesson's two), asked again as above
  async function clAsk(call, o) {
    for (let n = 1, since = 0; ; n++) {
      try { return await call(); } catch (e) { const why = clWhy(e); since = since || Date.now(); if (!why || !(await clWait({ ...o, why, n, since, own: true, error: clErr(e) }))) throw e; }
    }
  }
  // ---- A quick explanation that was refused (level 'quick', v 6: a computer on an older version never sees one). The device that asked asks Claude
  // again itself, with the very words of the first call, while BG Play is open there; the words are kept in its browser (qkMem), so it goes on when BG Play is
  // opened again. It goes ahead of the Highs that wait (CL_FIRST). Its text stands in the job's own document (md), or in its position's; it is
  // never the decision's kept analysis: nothing counts it, and it replaces nothing.
  const KQ = 'bq-quick', QK_MAX = 8, QK_TIME = +window.BGP_QK_TIME || 120000, QK = { going: false, tm: 0, b: {} };          // (QK_TIME: a call's limit, as the first one's; b: this page's own word on each: qkB)
  const qkMem = (f) => { const m = jget(KQ, {}); if (f) { f(m); for (const k of Object.keys(m).sort((a, b) => (m[a].at < m[b].at ? 1 : -1)).slice(QK_MAX)) delete m[k]; jset(KQ, m); } return m; };
  // what this page knows of one by itself, so that no lost write has Claude asked again at once: last (the last call), nb (not before), n, to (calls
  // without a reply), got (its text, still to be written), w (the words, also where the browser's storage is full)
  const qkB = (id) => QK.b[id] || (QK.b[id] = { last: 0, nb: 0, n: 0, to: 0, got: null, w: null }), qkWords = (id) => qkMem()[id] || (QK.b[id] || {}).w || null;
  // its document changed; one that never reached the store is written whole
  const qkUp = (d, p) => hqUp(d, p).catch((e) => { if (!noDoc(e)) throw e; const full = JSON.parse(JSON.stringify({ ...d, ...p, upd: new Date().toISOString() })); return Q.db.doc('qexp/_hq-' + d.id).set(full).then(() => { hqSee(full, true); return full; }); });
  const qkThere = (id) => { try { const v = PG.devs().find((x) => x.id === id); return !!(v && v.fresh); } catch (e) { return false; } };
  const qkAll = () => [...HQ.m.values()].filter((d) => d.level === 'quick').sort(hqOrder), qkKey = (d) => [dkey(d.one), d.cmp || '', d.view || ''].join('\u0001');
  const qkOf = (o) => qkAll().filter((d) => ((d.state === 'wait' && (d.from === paMe() || qkThere(d.from))) || (d.state === 'done' && d.md)) && qkKey(d) === qkKey(o)).pop() || null;          // the newest of this decision (one that waits on a device that is not there holds up no other)
  // one waits on a device that is there to ask
  function qkWaits() { const me = paMe(); let L = null; return qkAll().some((d) => { if (d.state !== 'wait') return false; if (d.from === me) return !!qkWords(d.id); if (!L) try { L = PG.devs(); } catch (e) { L = []; } const v = L.find((x) => x.id === d.from); return !!(v && v.fresh && v.vis !== 'off'); }); }
  // o: cmp, cmpB, view, where; ask: { prompt, opts, method, why, error, tile }. The job, or null (no database, an older version, a second window)
  function qkAdd(q, o, ask) {
    if (TARGET !== 'tile' || !Q.db || !paMe() || verOld() || !paSole() || !ask || !ask.prompt) return null;
    const me = PG.dev(), t = Date.now(), at = new Date(t).toISOString(), { level, ...about } = h1About(q, 'high', o);
    clRecord({ ...ask, level: 'quick', what: 'quick' });
    const old = qkOf(about); if (old && old.state === 'wait') return old;
    const d = { v: 6, kind: 'queue-job', id: hqId(), at, upd: at, from: me.id, fromName: me.name || '', ...(me.mob ? { mob: 1 } : {}), ...about, level: 'quick', replace: false, title: q.pos ? q.title : hqTitle(q, about), state: 'wait', to: me.id, toName: me.name || '', took: null, tried: [], err: '', end: '', seenAt: '',
      bz: { why: ask.why, at, next: new Date(t + clStep(ask.why, 1)).toISOString(), n: 1 } };
    qkMem((m) => { m[d.id] = { at, prompt: String(ask.prompt), opts: ask.opts || {}, method: ask.method || '', tile: ask.tile || '' }; }); Object.assign(qkB(d.id), { last: t, n: 1, w: { at, prompt: String(ask.prompt), opts: ask.opts || {}, method: ask.method || '', tile: ask.tile || '' } });
    hqSee(d); Q.db.doc('qexp/_hq-' + d.id).set(JSON.parse(JSON.stringify(d))).then(() => hqRing(d.id), () => {}); qkClock(); paint();
    return d;
  }
  function qkClock() { if (!QK.tm) QK.tm = setInterval(() => { if (!qkAll().some((d) => d.state === 'wait' && d.from === paMe())) { clearInterval(QK.tm); QK.tm = 0; return; } qkTick(); }, 1000); }
  async function qkTick() {
    if (QK.going || TARGET !== 'tile' || !Q.db || !paSole()) return;
    const me = paMe(), now = Date.now(), L = qkAll().filter((d) => d.state === 'wait' && d.from === me); if (!L.length) return; qkClock();
    const d = L[0], K = qkWords(d.id), b = qkB(d.id), seen = b.last || Date.parse(d.bz && d.bz.at) || 0, sig = Math.max(CL.freed, CL.now) > seen;
    if (!sig && now < Math.max(b.nb, b.got ? 0 : Date.parse(d.bz && d.bz.next) || 0)) return;
    QK.going = true; b.last = now; b.nb = now + CL_STEPS[0];
    const end = () => new Date().toISOString(), bzOf = (why, n) => ({ bz: { why, at: end(), next: new Date(Date.now() + clStep(why, n)).toISOString(), n } }), failed = (err) => qkUp(d, { state: 'failed', bz: null, err, end: end() });
    try {
      if (!HQ.sure) { const a = await hqRead(d.id); if (!a.ok || !a.d || a.d.state !== 'wait') return; }          // (the list is not confirmed yet, or never is: this one by itself)
      if (!b.got) {
        if (!K) return void await failed('its words are no longer on this device: open the decision and tap Explain');
        if (now - Date.parse(d.at) > CL_DAYS) return void await failed(`${clSays((d.bz || {}).why)} for ${Math.round(CL_DAYS / 864e5)} days`);
        let sample = null; try { sample = window.claude && claudeIn(await window.claude.use('sample')); } catch (e) { sample = null; }
        if (!sample) return void await qkUp(d, { bz: { next: new Date(Date.now() + CL_STEPS[0]).toISOString() } });
        const t0 = Date.now(), ac = new AbortController(); let r = null, tm = 0;
        try { r = await Promise.race([sample(K.prompt, { ...(K.opts || {}), signal: ac.signal }), new Promise((_, bad) => { tm = later(() => { bad(Object.assign(new Error('no reply from Claude after two minutes'), { slow: true })); ac.abort(); }, QK_TIME); })]); } catch (e) {
          const why = clWhy(e) || (e && e.slow && ++b.to < 3 ? 'busy' : ''), n = b.n = Math.max(b.n, +(d.bz || {}).n || 1) + 1; if (clWhy(e)) clRecord({ why, error: clErr(e), n, level: 'quick', what: 'quick', tile: K.tile });
          b.last = Date.now(); b.nb = b.last + (why ? clStep(why, n) : CL_STEPS[0]); const x = HQ.m.get(d.id); if (!x || x.state !== 'wait') return;
          return void await (why ? qkUp(x, bzOf(why, n)) : failed(xWhyShort(clErr(e))));
        } finally { unlater(tm); }
        const md = String((r && r.text) || ''), by = { complex: 'the most capable tier', default: 'the everyday tier', quick: 'the quick tier' }[r && r.modelTierApplied] || (r && r.modelTierApplied) || 'the platform\'s choice'; if (!md.trim()) return void await failed('Claude returned no text');
        b.got = { md, by: String(by), at: end(), method: K.method || '', rules: TILE_RULES, secs: Math.round((Date.now() - t0) / 100) / 10 }; CL.freed = Date.now(); CL.no = null;
      }
      // the text, kept until it is written: Claude is not asked for it twice
      b.nb = Date.now() + 5000; const x = HQ.m.get(d.id); if (!x || x.state !== 'wait') return;          // (cancelled meanwhile)
      const { secs, ...e } = b.got;
      if (isPos(x)) { const k = await posWrite(x.ref, { quick: { ...e, where: 'BG Play positions', facts: 0, claude: secs, ...(x.pos.ink ? { ink: x.pos.ink } : {}), sel: x.pos.sel, best: x.pos.best, title: x.title } }, null, null, true); if (k === 'gone') return void await qkUp(x, { state: 'cancelled', bz: null, end: end() }); }
      await qkUp(x, { state: 'done', bz: null, ...e, secs, end: end() }); qkMem((m) => { delete m[d.id]; }); delete QK.b[d.id];
    } catch (e) { /* the store is away: again after b.nb */ }
    finally { QK.going = false; hqPrune(); paint(); ibSoon(); }
  }
  // the page's word for one: { id, ph: 'wait' | 'done' | 'fail' | 'gone', line, md, by, at, secs, method, rules }
  function qkView(d) { return !d ? null : { id: d.id, ph: { wait: 'wait', done: 'done', failed: 'fail' }[d.state] || 'gone', line: qkLine(d), md: d.md || '', by: d.by || '', at: d.end || '', secs: +d.secs || 0, method: d.method || '', rules: d.rules || '' }; }
  function qkLine(d) {
    if (d.state === 'wait') return `${xCap(clSays((d.bz || {}).why))}: the quick explanation waits${d.from === paMe() ? '' : ` on ${d.fromName || 'another device'}`}. ${clGoes((d.bz || {}).why)}.`;
    return d.state === 'failed' ? `It couldn't be written: ${d.err || 'failed'}.` : d.state === 'done' ? 'Ready' : 'Cancelled';
  }
  // the review page's door (app.js BGP_RV.quick): w: rvWhat's, or a position's posAsk
  function qkHook(recs, items, opp) {
    const of = (w) => { if (w.xgid) { const q = posAskQ(w); q.pos.ink = w.ink || null; return { q, o: {} }; } const it = items.find((x) => x.id === w.item), q = it && xReviewQ(recs, it, { ...w, opp0: opp() }); return !q || typeof q === 'string' ? null : { q: { ...q, it: q.it || it }, o: { cmp: w.cmp || '', cmpB: w.cmpB || null, view: w.view === 'cube' ? 'cube' : '', where: 'review' } }; };
    return { find: (w0) => { const f = of(JSON.parse(JSON.stringify(w0))); return f ? qkView(qkOf({ one: f.q.id, ...f.o })) : null; },
      add: (w0, a) => { const f = of(JSON.parse(JSON.stringify(w0))); return f ? qkView(qkAdd(f.q, f.o, JSON.parse(JSON.stringify(a)))) : null; }, state: (id) => qkView(HQ.m.get(id)), cancel: (id) => qkCancel(id) };
  }
  function qkCancel(id) { const d = HQ.m.get(id); if (!d || d.state !== 'wait') return; qkMem((m) => { delete m[id]; }); delete QK.b[id]; qkUp(d, { state: 'cancelled', bz: null, end: new Date().toISOString() }).then(() => { hqRing(id); paint(); ibList(); }, () => {}); }
  // a Medium or High of the decision is asked for: the quick one has no more to say
  function qkOver(o) { for (const d of qkAll()) if (d.state === 'wait' && qkKey(d) === qkKey(o)) qkCancel(d.id); }
  // from the list: a High in its place
  function qkHigh(id) {
    const d = HQ.m.get(id); let q = null; if (!d) return;
    try { q = isPos(d) ? posQ(d) : d.item ? xItemQ(d.one, d.item, d.item.opp) : questions().find((x) => x.id === d.one); } catch (e) { q = null; }
    const o = { cmp: d.cmp || '', cmpB: d.cmpB || null, view: d.view || '', where: d.where, page: d.page || {}, any: true };
    if (!q || h1Want(q, o) === 'asked' || !h1Send(q, 'high', o)) return ibMsg(q ? 'A High of it is in the queue already' : 'It could not be sent: its position is no longer in the quiz');
    qkCancel(id); ibList();
  }
  // Retry, after another failure: the same words again, or the decision opened
  function qkRetry(id) { const d = HQ.m.get(id); if (!d) return; if (!qkWords(id)) return ibMsg('Open the decision and tap Explain: its words are no longer on this device'); Object.assign(qkB(id), { last: 0, nb: 0, to: 0 }); qkUp(d, { state: 'wait', err: '', end: '', bz: { why: 'busy', at: new Date().toISOString(), next: new Date().toISOString(), n: 1 } }).then(() => { qkTick(); ibList(); }, () => {}); }
  // ---- the push (PU, 24 December 2026): the phone is told when the explanations it asked for are ready. No page can do that, but
  // a scheduled task of the user's can (settings/bg-play.json's push_task_id): the computer that ended the last job of a phone
  // starts it, through the connector that starts a game's review, with two lines: the words (the toast's own, ibText) and
  // x-<job id>, the newest job that ended; the task's text makes the link from that name.
  // When: a job that a phone asked for (mob) ended as done or failed; that phone has no other job waiting or being written; its
  // newest word (its status record or its own wake word, WK by) says hidden, or is older than PU_OLD; and all of this still holds
  // PU_WAIT later. The switch, qexp/_push { v 1, kind 'push-switch', on, at }, off until turned on, is one for every device, as
  // the reading switch is (rdOnFromDb): read from the store at each of the two looks.
  // Once for each time the queue empties: qexp/_pushed { v 1, kind 'queue-push', at, by, ids } names the jobs already told of,
  // under a lease (as hqClaim). A start that fails is noted in qexp/_ho (kind 'push') and not tried again: it may have worked.
  const PU_TASK = window.BGP_PUSH_TASK || '', KPU = 'bq-push', PU_WAIT = +window.BGP_PU_WAIT || 10000, PU_OLD = 5 * 60000, PU_MAX = +window.BGP_PU_MAX || 60000, PU_GAP = 60000, PU_KEEP = 80;
  const PU = { on: false, at: '', dbAt: '', putting: false, n: 0, last: '', old: PU_OLD, stay: 6 * 60000, look: 30000, ...jget(KPU, {}) };
  const puSleep = (ms) => new Promise((r) => later(r, ms));
  // the switch
  function pushRow() { return PU_TASK ? `<div class="tograw"><label class="tog"><input type="checkbox" id="bqPush" ${PU.on ? 'checked' : ''} onchange="BQ.pushSet(this.checked)"> Tell my phone when explanations are ready</label></div>` : ''; }
  const puKeep = () => jset(KPU, { on: PU.on, at: PU.at });
  function pushSet(on) { PU.at = new Date(Math.max(Date.now(), (Date.parse(PU.dbAt || PU.at) || 0) + 1)).toISOString(); PU.on = !!on; puKeep(); puPut(); }
  function puPut() {
    if (!Q.db || !PU.at || PU.putting) return;
    const at = PU.at; PU.putting = true;
    Promise.resolve().then(() => Q.db.doc('qexp/_push').set({ v: 1, kind: 'push-switch', on: PU.on, at })).then(() => { PU.dbAt = at; PU.putting = false; if (PU.at !== at) puPut(); }, () => { PU.putting = false; });
  }
  function puFromDb(d, old) {
    const at = d && d.kind === 'push-switch' ? String(d.at || '') : ''; PU.dbAt = at;
    if (at > PU.at) { const was = PU.on; PU.at = at; PU.on = !!d.on; puKeep(); if (PU.on !== was && S.ui.menu === 'main') renderMenu(); }
    else if (!old && PU.at > at) puPut();
  }
  // a document on the store's own word; the store silent for HO_GRACE: no push
  async function puRead(D) {
    for (const t = Date.now(); ;) {
      const a = await Promise.resolve().then(() => D.get()).then((s) => (snapOld(s) ? null : { d: snapDoc(s) }), () => null);
      if (a) return a.d;
      if (Date.now() - t >= HO_GRACE) throw new Error('the database did not answer');
      await puSleep(HO_AGAIN);
    }
  }
  // a job of a phone's ended here (hqEnd, or hqTake: no computer could write it)
  function puEnded(d) {
    if (!PU_TASK || !d.mob || !paSole()) return;
    PU.n++;
    puRun(d).catch((e) => { puLog(d, 0, (e && (e.code || e.message)) || e); return 'failed'; }).then((r) => { PU.last = r; PU.n--; });
  }
  const puLog = (d, n, why) => { const t = new Date().toISOString(), id = 'push-' + d.id; hqLogPut({ job: id, rq: id, kind: 'push', from: d.from, by: paMe(), to: '', toName: '', at: t, end: t, res: why ? 'failed' : 'sent', why: why ? xWhyShort(why) : '', n, try: 1 }); };
  async function puRun(d) {
    let no = await puAway(d); if (no) return no;
    await puSleep(PU_WAIT);                              // (the phone may come back, or ask for another)
    no = await puLook(d); if (no) return no;
    const L = await puClaim(d); if (!L.length) return 'told already';
    let t = 0; const limit = new Promise((_, bad) => { t = later(() => bad(new Error('no answer in ' + PU_MAX / 1000 + ' s')), PU_MAX); });
    try { await Promise.race([fireTrigger(PU_TASK, `${ibText(L).replace(/\s+/g, ' ').trim().slice(0, 160)}\nx-${L[0].id}`), limit]); } finally { unlater(t); }
    puLog(d, L.length, ''); return 'sent';
  }
  // A phone that was locked may not have got its last word out: it says 'on screen' until that word is PU_OLD old. So one that
  // seems on screen is looked at again every 30 s for 6 minutes, unless the explanation has been opened by then.
  async function puAway(d) {
    for (const t = Date.now(); ;) {
      const no = await puLook(d); if (no !== 'on screen' || Date.now() - t >= PU.stay) return no;
      await puSleep(PU.look);
      const a = await hqRead(d.id); if (a.ok && (!a.d || a.d.seenAt)) return 'opened';
    }
  }
  // why no push now, or ''
  async function puLook(d) {
    const sw = await puRead(Q.db.doc('qexp/_push')); if (!sw || sw.kind !== 'push-switch' || !sw.on) return 'off';
    const [r, w, bell] = await Promise.all([Q.db.doc('devices/' + d.from), Q.db.doc('qexp/_wake'), Q.db.doc('qexp/_hq')].map(puRead)), T = (x) => Date.parse(x.at) || 0;
    const own = w && w.by && w.by[d.from], x = [r, own || (w && w.dev === d.from ? w : null)].filter((y) => y && T(y)).sort((a, b) => T(b) - T(a))[0], on = (y) => !!y && y.vis === 'on' && Date.now() - T(y) <= PU.old;
    if (on(x) || on(own && own.b)) return 'on screen';
    if (!(await hqFind(bell))) throw new Error('the database did not answer');
    hqKick();
    for (const j of ibJobs().filter((y) => y.from === d.from && hqWork(y))) { const a = await hqRead(j.id); if (!a.ok) throw new Error('the database did not answer'); if (hqWork(a.d)) return 'more to come'; }
    return '';
  }
  // the jobs to tell of, the newest first, marked as told: [] when another computer has done so
  async function puClaim(d) {
    const D = Q.db.doc('qexp/_pushed'), holder = `${paMe()}:${HQ.tok}:${d.id}`; let lease = typeof D.acquire === 'function', t0 = 0;
    for (let i = 0; lease; i++) {
      let a = null; t0 = Date.now();
      try { a = await D.acquire({ holder, ttlMs: HQ_TTL }); } catch (e) { if (!e || e.code !== 'capability_removed') throw e; lease = false; break; }
      if (a && a.acquired) break;
      if (i >= 3) throw new Error('another computer was at it');
      await puSleep(Math.max(0, Math.min(HQ_TTL, (Date.parse(a && a.expiresAt) || t0 + 2000) - t0)) + 200);
    }
    const k = await puRead(D), said = new Set((k && k.ids) || []), L = said.has(d.id) ? [] : puJobs(d, said), me = paMe(), at = new Date().toISOString();
    if (lease && Date.now() - t0 > HQ_TTL * 2 / 3) throw new Error('the database was too slow');           // (the lease may be another's by now)
    if (L.length) await D.set({ v: 1, kind: 'queue-push', at, by: me, ids: [...said, ...L.map((x) => x.id)].slice(-PU_KEEP) });
    if (lease) Promise.resolve().then(() => D.acquire({ holder, ttlMs: 1000 })).catch(() => {});             // (given back, as hqClaim)
    else if (L.length) { await puSleep(1500); const c = await puRead(D); if (!c || c.at !== at || c.by !== me) return []; }
    return L;
  }
  // that phone's jobs that ended since its queue was last empty (for over PU_GAP), not opened and not told of yet
  function puJobs(d, said) {
    const E = (x) => Date.parse(x.end || x.upd) || 0, out = []; let from = 0;
    for (const x of [...HQ.m.values()].filter((y) => y.from === d.from && y.mob && ibEnded(y) && !y.seenAt && !said.has(y.id)).sort((a, b) => E(b) - E(a) || (a.id < b.id ? 1 : -1))) {
      if (out.length && E(x) < from - PU_GAP) break;
      out.push(x); from = Math.min(out.length > 1 ? from : Infinity, Date.parse(x.at) || 0);
    }
    return out;
  }

  // ------------------------------------------------------------- the morning quiz (U5, step 10, 11 December 2026)
  // The user's decisions of 10 December 2026 (claude/step10-cards-2026-12-10.md) and of 29 December 2026: a chip in the
  // focus panel, next to On Demand. The theme: your counted errors and blunders in the games of the last MQ_DAYS days are
  // grouped by the quiz's own theme rule and ranked by the equity they lost, Cube included. Among the 4 costliest themes, the
  // theme of the day is the costliest not used in the last 3 morning quizzes (with k < 4 themes, the last k-1); no Cube
  // questions in two quizzes in a row, the fill included. The problems: 5 of its mistakes from all your games (Play From
  // Position is none), not mastered, not answered right today, not in a morning quiz of the last 30 days (14 when missed
  // there), at most 2 from one game. The code makes a short list, a short Claude call chooses the five; filled from the next
  // themes when fewer fit. One Claude call (the High writer's model, high effort) writes the lesson from the theme's "At the
  // table" line (pa/rules.md section 3) and its advice (morning-advice.json, the library researched on the web). One
  // document, qexp/_morning. A new one is due at the first 10 pm Central after the last was made and reviewed (its essay
  // opened and its questions answered once): the computer's open tile makes it on the clock, else the chip's first tap does.
  const MQ_PICKS = 5, MQ_TOP = 4, MQ_POS = 40, MQ_FRESH = 5 * 60000, MQ_HIST = 5, MQ_TZ = 'America/Chicago', MQ_HOUR = 22, MQ_NONE = 30 * 60000;
  const MQ_MODEL = { model: 'claude-opus-5-6', effort: 'high', modelTier: 'complex' };          // review.js DEEP_MODEL, at high effort
  // (29 December 2026) the short list: MQ_SHORT of the theme, MQ_UNDER of its places kept for errors (under BLUN); a theme with
  // fewer than MQ_FEW is followed by the next themes' up to that number. A problem rests MQ_BACK days, MQ_MISSED when missed.
  // The call that chooses: a cheaper tier than the essay's, review.js QUICK_MODEL's (the platform's default model)
  const MQ_DAYS = 30, MQ_BACK = 30, MQ_MISSED = 14, MQ_SHORT = 25, MQ_UNDER = 8, MQ_FEW = 10, MQ_DAY = 86400000;
  const MQ_CHK_MODEL = { modelTier: 'default' };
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
  // The window: the counted decisions of the games of the last MQ_DAYS days, in Progress's order (by date).
  function mqWindow() {
    const recs = window.PG && PG.recs ? PG.recs() : [], t0 = mqNow() - MQ_DAYS * MQ_DAY, w = [], games = new Set();
    for (const r of recs) if (Date.parse(r.at) >= t0) for (const d of r.decs || []) if (d.n) { w.push([r, d]); games.add(r.id); }
    return { n: w.length, games: games.size, from: w.length ? w[0][0].at : '', to: w.length ? w[w.length - 1][0].at : '', lost: w.reduce((a, [, d]) => a + Math.max(0, +d.c || 0), 0),
      ids: new Set(w.map(([r, d]) => `p-${r.id}-${d.t}${d.k}`)) };
  }
  // Which problem was in a morning quiz when (used: id -> time) and which were answered right there at the first try (right), of
  // the last MQ_BACK days; d: the lesson that is there, its own five with it. One made before this was kept has no right: from the
  // answers' own store
  function mqMem(d) {
    const m = { used: {}, right: {} }, now = mqNow(); if (!d || typeof d !== 'object') return m;
    const U = { ...(d.used || {}) }; if (d.state === 'done') for (const id of mqPicked(d)) if (!U[id]) U[id] = +d.at;
    for (const [id, t] of Object.entries(U)) {
      if (!(now - t < MQ_BACK * MQ_DAY)) continue;
      m.used[id] = +t; const s = d.right ? null : stOf(id);
      if (d.right ? d.right[id] : s && s.lastOk && Date.parse(s.last || '') >= t) m.right[id] = 1;
    }
    return m;
  }
  const mqRested = (m, id, now) => !m.used[id] || now - m.used[id] >= (m.right[id] ? MQ_BACK : MQ_MISSED) * MQ_DAY;
  // The theme of the day. rank: the themes with mistakes, costliest first; hist: the last morning quizzes, newest first.
  function mqTheme(rank, hist) {
    const skip = !!(hist[0] && hist[0].cube), L = rank.filter((t) => !(skip && t === 'cube')), top = L.slice(0, MQ_TOP), k = top.length;
    if (!k) return { theme: '', skip };
    const used = new Set(hist.slice(0, Math.min(MQ_TOP - 1, k - 1)).map((h) => h.theme));
    return { theme: top.find((t) => !used.has(t)) || top[0], skip };
  }
  // The plan: the window, the sums by theme, the ranking, the theme of the day; the problems that may be asked (pool: by theme, of
  // all games, the costliest first), the short list, and the picks as the rule takes them (the call's choice comes later).
  // prev: the lesson that is there (its history, its memory). n: a theme's mistakes in the window and the blunders among them;
  // own: those of the theme of the day, the costliest, enough for the essay's list.
  function mqPlan(prev = null) {
    const hist = Array.isArray(prev) ? prev : prev && Array.isArray(prev.hist) ? prev.hist : [], mem = mqMem(prev);
    const W = mqWindow(), all = questions().filter((q) => q.src !== 'pfp'), qs = all.filter((q) => W.ids.has(q.id)), sums = {}, by = {}, n = {}, day = today(), now = mqNow();
    themesOf(all); const cost = (a, b) => b.c - a.c || (a.id < b.id ? -1 : 1);
    for (const q of qs) { const th = themeOf(q); sums[th] = (sums[th] || 0) + Math.max(0, q.c); (by[th] = by[th] || []).push(q); }
    for (const th of Object.keys(by)) { by[th].sort(cost); n[th] = [by[th].length, by[th].filter((q) => q.c >= BLUN - 1e-9).length]; }
    const ranks = Object.keys(sums).sort((a, b) => sums[b] - sums[a] || (a < b ? -1 : 1));
    const rank = ranks.filter((t) => t !== 'other');           // Other is no theme: no advice, no "At the table" line
    const T = mqTheme(rank, hist);
    const P = { window: { days: MQ_DAYS, games: W.games, n: W.n, from: W.from, to: W.to }, lost: W.lost, ids: qs.map((q) => q.id), sums, all: ranks, rank, theme: T.theme, skip: T.skip, picks: [], fill: [], by, n,
      own: (by[T.theme] || []).slice(0, MQ_POS + MQ_SHORT), pool: {}, short: null };
    if (!T.theme) return P;
    for (const q of all) if (!mqNot(q, day) && mqRested(mem, q.id, now)) { const th = themeOf(q); (P.pool[th] = P.pool[th] || []).push(q); }
    for (const th of Object.keys(P.pool)) P.pool[th].sort(cost);
    P.short = mqShort(P); mqTake(P, []);
    return P;
  }
  const mqNot = (q, day) => { if (retired(q.id)) return true; const s = stOf(q.id); return !!(s && s.lastDay === day && s.lastOk === true); };
  const mqThemes = (P) => [P.theme, ...P.rank.filter((t) => t !== P.theme && !(P.skip && t === 'cube'))];
  const mqGame = (q) => q.rec || `${q.rev || q.at} ${q.g}`;           // (an earlier review's position has no record)
  // a list being taken: at most 2 from one game, none twice
  function mqBag() {
    const per = {}, of = {}, ids = [];
    return { ids, of, add(q, th) { const g = mqGame(q); if (of[q.id] || (per[g] || 0) >= 2) return false; per[g] = (per[g] || 0) + 1; of[q.id] = th; ids.push(q.id); return true; } };
  }
  // The short list { ids, of: id -> the theme it stands under }, the theme's first, each theme's costliest first
  function mqShort(P) {
    const B = mqBag(), L = P.pool[P.theme] || [], take = (l, th, n) => { for (const q of l) { if (B.ids.length >= n) break; B.add(q, th); } };
    take(L, P.theme, MQ_SHORT - MQ_UNDER); take(L.filter((q) => q.c < BLUN - 1e-9), P.theme, MQ_SHORT); take(L, P.theme, MQ_SHORT);
    const c = new Map(L.map((q, i) => [q.id, i])); B.ids.sort((a, b) => c.get(a) - c.get(b));
    for (const th of mqThemes(P).slice(1)) { if (B.ids.length >= MQ_FEW) break; take(P.pool[th] || [], th, MQ_FEW); }
    return { ids: B.ids, of: B.of };
  }
  // The five (P.picks, P.fill), n when more are wanted: of the short list the theme's, those the call chose (ask, in its order) before the others by
  // cost; then, with fewer than five, the short list's of the next themes in the same way; then, unchecked, the next themes the
  // short list did not reach, and last any left. bad: the misfits, never taken
  function mqTake(P, ask, bad = new Set(), n = MQ_PICKS) {
    const S = P.short, ths = mqThemes(P), B = mqBag(), by = new Map(ths.flatMap((th) => (P.pool[th] || []).map((q) => [q.id, q]))), seen = new Set(S.ids), last = Math.max(0, ...S.ids.map((id) => ths.indexOf(S.of[id])));
    const add = (id, th) => { if (B.ids.length < n && !bad.has(id) && by.has(id)) B.add(by.get(id), th); };
    const own = (id) => S.of[id] === P.theme;
    for (const f of [own, (id) => !own(id)]) { for (const id of ask) if (seen.has(id) && f(id)) add(id, S.of[id]); for (const id of S.ids) if (f(id)) add(id, S.of[id]); }
    for (const l of [ths.slice(last + 1), ths]) for (const th of l) for (const q of P.pool[th] || []) if (!seen.has(q.id)) add(q.id, th);
    P.picks = B.ids; P.fill = [];
    for (const id of B.ids) if (B.of[id] !== P.theme) { const f = P.fill.find((x) => x.theme === B.of[id]); if (f) f.ids.push(id); else P.fill.push({ theme: B.of[id], ids: [id] }); }
    return P;
  }
  // (step 7.4c, fix B; claude/morning-pick-theme-bug-2026-12-14.md; 29 December 2026: it chooses too) one short Claude call before the
  // essay: of each problem on the short list whether it fits the theme it stands under, and the five that teach the lesson best, in
  // the order to ask them. Resolves to { chk, swapped, chkSecs, chkModel } and changes P (picks, fill, bad: the misfits, left out of
  // the essay's list). A failed call, or one with no JSON: the rule's picks stand and chk records why; a poor answer (too few, ids
  // that are not on the list, misfits): what is good of it, then the rule.
  const mqGap = (q) => (q.nx !== undefined ? q.nx : q.k === 'M' && q.top && q.top[1] ? r3(q.top[1].c) : null);
  function mqCheckPrompt(P) {
    const { ids, of } = P.short, byId = mqById(P), ths = [...new Set(ids.map((id) => of[id]))], name = themeName(P.theme);
    return `You check the picks of a backgammon player's morning quiz (the BG Play tile) and choose its ${MQ_PICKS} questions, before its lesson, on ${name}, is written.
The quiz files each mistake under a theme by a rough rule from the boards (what the best play does that the player's play didn't), which agrees with a careful reading about two times in three. So first say of each position below whether the decision is really about the theme named on its line: would a lesson on that theme teach what the player got wrong here? If not, name the theme it fits.
Then choose the ${MQ_PICKS} that teach the lesson on ${name} best, in the order to ask them (the plainest example first):
- clearly about ${name};
- a clear right answer: the best play well ahead of the second-best, for a reason a player can see at the table;
- different causes among them, so that no two teach the same thing; where two do, the one that cost more.${ths.length > 1 ? `
- a position under another theme only when fewer than ${MQ_PICKS} fit ${name}.` : ''}

# The themes to check against, with the project's habit for each ("At the table")
${ths.map((t) => `- ${t}: ${themeName(t)}. At the table: ${mqTable(t) || '(none)'}`).join('\n')}

# The theme keys you may answer with
${THEMES.map(([k, n]) => `${k} (${n})`).join(', ')}

# The positions
Each line: the id, the theme to check it against, what the mistake cost in equity (and how far the second-best play is behind the best), then the position as BG Play's XGID (the side on roll is Blue, the player, for a checker play or a double; for a take decision White, who doubled, is on roll), the game, the turn, the roll, Blue's play, the best play and the engine's top 3.
${ids.map((id) => { const q = byId.get(id), g = mqGap(q); return `- id ${id}; check against: ${themeName(of[id])} (${of[id]}); cost ${r3(q.c)}${g === null ? '' : `, second-best ${g} behind`}. ${mqLine(q).replace(/^- /, '')}`; }).join('\n')}

# Answer
JSON only. "pick": the ${MQ_PICKS} ids in the order to ask them; "fits": one entry for every id above, true, or the key of the theme it fits: {"pick": ["<id>", "<id>"], "fits": {"<id>": true, "<id>": "<key>"}}`;
  }
  async function mqCheck(P, sample) {
    const t0 = Date.now(), { ids, of } = P.short, was = P.picks;
    const out = { chk: null, swapped: [], chkSecs: 0, chkModel: MQ_CHK_MODEL.modelTier };
    let r = null, why = '';
    try { r = await sample(mqCheckPrompt(P), { ...MQ_CHK_MODEL }); } catch (e) { why = String((e && e.message) || e || 'It stopped'); }
    out.chkSecs = Math.round((Date.now() - t0) / 1000);
    let J = null; const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
    if (!why) { const t = String((r && r.text) || ''), i = t.indexOf('{'), j = t.lastIndexOf('}'); try { J = i >= 0 && j > i ? JSON.parse(t.slice(i, j + 1)) : null; } catch (e) { J = null; } if (!obj(J)) why = 'no JSON in the answer'; }
    if (why) { out.chk = { failed: why }; return out; }
    if (r && r.modelApplied) out.chkModel = String(r.modelApplied);
    const res = {}, bad = new Set(), F = obj(J.fits) ? J.fits : {}, ask = [...new Set(Array.isArray(J.pick) ? J.pick.map(String) : [])];
    for (const id of ids) {
      const a = F[id]; if (a === undefined || a === null) continue;                  // not answered: taken as it is
      if (a === true || a === of[id]) { res[id] = { fits: true, th: of[id] }; continue; }
      res[id] = { fits: false, th: of[id], theme: THEMES.some((t) => t[0] === a) ? a : 'other' }; bad.add(id);
    }
    mqTake(P, ask, bad); P.bad = bad;
    out.chk = { res, pick: ask.filter((id) => ids.includes(id)).slice(0, MQ_PICKS) };
    out.swapped = was.filter((id) => bad.has(id));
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
    const d = xDoc(q.id);
    if (!d || d.kind !== 'deeper' || !d.md) return '';
    const m = /^[\s>*-]*\**At the table:?\**:?\s*(.+)$/im.exec(xShownMd(d));
    return m ? m[1].replace(/\*\*/g, '').trim() : '';
  }
  // (29 December 2026) a plan that came with a job has its questions' lines with it (ln): morning-job.js
  const mqById = (P) => P.q || new Map(questions().map((q) => [q.id, q]));
  function mqLine(q, mark) {
    if (q.ln) return `- ${mark ? `**[${mark}]** ` : ''}${q.ln}`;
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
    const th = P.theme, name = themeName(th), adv = mqAdvice(th), byId = mqById(P);
    const fillOf = new Map(); for (const f of P.fill) for (const id of f.ids) fillOf.set(id, f.theme);
    const mark = new Map(P.picks.map((id, i) => [id, `Pick ${i + 1}${fillOf.has(id) ? `, fill from ${themeName(fillOf.get(id))}` : ''}`]));
    // (step 7.4c) every mistake of the theme in the window, misfits found by the check left out (fix B), up to MQ_POS (change 2)
    const inW = new Set(P.ids), gone = P.own.filter((q) => P.bad && P.bad.has(q.id)), own = P.own.filter((q) => !gone.includes(q)).slice(0, MQ_POS);
    const nT = P.n[th][0] - gone.length, bT = P.n[th][1] - gone.filter((q) => q.c >= BLUN - 1e-9).length, nAll = P.all.reduce((a, t) => a + P.n[t][0], 0), span = `the last ${P.window.days} days`;
    const list = own.concat(P.picks.map((id) => byId.get(id)).filter((q) => q && !own.includes(q))), old = P.picks.filter((id) => !inW.has(id));
    const srcs = adv && Array.isArray(adv.sources) ? adv.sources.filter((x) => x && /^https:\/\//.test(String(x.url || ''))) : [];
    const ranks = P.all.map((t, i) => `${i + 1}. ${themeName(t)}${t === 'other' ? ' (no theme found)' : ''}: ${plural(P.n[t][0], 'mistake')}, ${P.n[t][1]} of them blunders`);
    const fills = P.fill.map((f) => `${plural(f.ids.length, 'pick')} from ${themeName(f.theme)} (${f.ids.map((id) => mark.get(id).split(',')[0]).join(', ')})`);
    return `You write the morning lesson of a backgammon player's Blunder Quiz (the BG Play tile), in markdown.

# The theme of the day: ${name}
Of the player's mistakes in ${span}, this theme lost the most equity among those not used in the last few morning lessons. The quiz files each mistake under a theme by a rough rule from the boards (what the best play does that the player's play didn't), which agrees with a careful reading about two times in three: some positions below may belong under another theme.

## "At the table" for ${name} (the project's habit for this theme)
${mqTable(th) || '(none)'}

## Advice on ${name} (the project's library, researched on the web)
${adv ? adv.text : '(none)'}

## Its sources (the only ones you may name or link)
${srcs.length ? srcs.map((x) => `- [${String(x.title).replace(/[[\]]/g, '')}](${x.url}): ${x.author}${x.year ? `, ${x.year}` : ''}`).join('\n') : '(none)'}

# The player's last ${P.window.days} days (${plural(P.window.games, 'game')}, ${P.window.n} decisions, ${String(P.window.from).slice(0, 10)} to ${String(P.window.to).slice(0, 10)}): errors and blunders by theme, ranked by the equity they lost
${ranks.join('\n')}

# The positions
Each line: the position as BG Play's XGID (the side on roll is Blue, the player, for a checker play or a double; for a take decision White, who doubled, is on roll), the game's date, the game, the turn, the roll, Blue's play, the best play and the engine's top 3. Marked **[Pick k]**: the ${plural(P.picks.length, 'question')} of today's quiz, which the player answers after reading this lesson. ${fills.length ? `Marked "fill": ${fills.join('; ')}, taken because ${name} had fewer than ${MQ_PICKS} questions left to give (not mastered, not answered right today, not in a morning quiz of the last weeks, at most 2 from one game).` : ''} ${name}'s mistakes in ${span}: ${nT} (${bT} of them blunders), of the player's ${nAll} errors and blunders in ${span}; ${nT > own.length ? `the ${own.length} costliest are listed (the other ${nT - own.length} are like them)` : 'all are listed'}, marked or not.${old.length ? ` The questions are chosen from all the player's games: ${old.map((id) => mark.get(id).split(',')[0]).join(', ')} ${old.length > 1 ? 'are' : 'is'} from before ${span} and ${old.length > 1 ? 'do' : 'does'} not count in "The pattern".` : ''}
${list.map((q) => mqLine(q, mark.get(q.id))).join('\n')}

# Write the lesson
800 to 1,200 words of markdown, under three headings (##):
1. **The pattern**: the causes of these mistakes, as counts the player can follow without the boards: group ${name}'s ${nT} mistakes of ${span} by cause and write lines such as "x of your ${nT} mistakes in this theme in ${span} (z of them blunders) came from ...", then explain each cause in general terms; where it helps, set the theme against all of them ("this theme holds ${nT} of your ${nAll} errors and blunders in ${span}"). Only counts you can make from the list above. No dates, turns, rolls, plays or roll counts in this section, and no single position; write "your" here as the player would ("your mistakes"), not the colours.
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
  // (30 December 2026) was: the document as it was read, for a change of a lesson that is there: only what changed is written, as a merge
  // (doc.update), so that a phone's marks (opened, ans) and a computer's (hi, hiRun), made at the same moment, both stay. Whole (no
  // was) where the lesson is made, and where the platform cannot merge
  function mqPut(d, was) {
    MQ.doc = JSON.parse(JSON.stringify(d)); mqPaint(); paint();
    const copy = JSON.parse(JSON.stringify(d)), p = was && mqDiff(was, copy); MQ.out = (MQ.out || 0) + 1;
    MQ.chain = (MQ.chain || Promise.resolve()).then(() => { const D = Q.db.doc('qexp/_morning'); return p && typeof D.update === 'function' ? D.update(p).catch((e) => { if (!noDoc(e)) throw e; return D.set(copy); }) : D.set(copy); }).catch((e) => { Q.err = 'Saving the morning quiz: ' + (e.code || e.message || e); }).then(() => { MQ.out--; });
    return MQ.chain;
  }
  // what b has otherwise than a, map by map; a field that is gone: null (a merge takes none away)
  function mqDiff(a, b) {
    const p = {}, map = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const x = a[k] == null ? null : a[k], y = b[k] == null ? null : b[k]; if (JSON.stringify(x) !== JSON.stringify(y)) p[k] = map(x) && map(y) ? mqDiff(x, y) : y; }
    return p;
  }
  // The lesson as the store has it (x), with the marks of this page's newer copy that it lacks (one not written yet, or not
  // written for good). What both have is the store's: another device's word may be the later one
  function mqBoth(x, c) {
    if (!x || !c || x.at !== c.at || x.state !== 'done' || c.state !== 'done' || (+c.upd || 0) <= (+x.upd || 0)) return x;
    const d = JSON.parse(JSON.stringify(x)), k = JSON.parse(JSON.stringify(c));
    for (const m of ['ans', 'right', 'hi', 'hiTry']) if (k[m]) d[m] = { ...k[m], ...(d[m] || {}) };
    for (const m of ['opened', 'reviewed']) d[m] = d[m] || k[m] || 0;
    if (!d.hiRun && k.hiRun && MH.run && k.hiRun.id === paMe()) d.hiRun = k.hiRun;
    return d;
  }
  // the time of a change goes forward, whatever this device's clock says (hqUp's rule)
  const mqUpd = (d) => Math.max(mqNow(), (+d.upd || 0) + 1);
  function mqFromDb(d) {
    const x = d && d.v === 1 && d.kind === 'morning' ? JSON.parse(JSON.stringify(d)) : null, c = MQ.doc;
    if (MQ.run && (!x || x.at !== MQ.run.at)) return;                                                  // this page's own, being written
    if (x && c && x.at === c.at && (+x.upd || 0) < (+c.upd || 0)) {                                    // an older copy of the same one
      if (!MQ.out && x.state === 'done' && c.state === 'done') { MQ.doc = mqBoth(x, c); mqPaint(); }       // (... or two devices' changes that crossed: the store has both)
      return;
    }
    MQ.doc = x;
    if (x && x.state === 'done' && MQ.open && !MQ.busy) mqMark(true); else mqPaint();
  }
  const mqPicked = (d) => (d && Array.isArray(d.picks) ? d.picks : []);
  const mqDone = (d, id) => { if (d.ans && d.ans[id]) return true; const s = stOf(id), t = s && Date.parse(s.last || ''); return !!(t && t >= +d.at); };
  // what the chip says
  function mqState() {
    const d = MQ.doc, now = mqNow();
    if (MQ.run) return 'being written here'; if (mqJobOn(d)) return `sent to ${MQ.job.name || 'a computer'}`;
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
    await MQ.chain;
    const d0 = MQ.doc; if (!Q.db || !d0 || d0.state !== 'done') return mqPaint();
    let d = null; try { d = await paGet('_morning'); } catch (e) { d = JSON.parse(JSON.stringify(d0)); }
    if (!d || d.at !== d0.at || d.state !== 'done') return mqPaint();
    const was = JSON.parse(JSON.stringify(d)); d = JSON.parse(JSON.stringify(mqBoth(d, MQ.doc)));
    const ans = { ...(d.ans || {}) }; let ch = false;
    if (seen && !d.opened) { d.opened = mqNow(); ch = true; }
    for (const id of mqPicked(d)) if (!ans[id] && mqDone(d, id)) { ans[id] = Date.parse(stOf(id).last); if (stOf(id).lastOk) d.right = { ...(d.right || {}), [id]: 1 }; ch = true; }          // (right: it rests longer, mqMem)
    d.ans = ans;
    if (!d.reviewed && d.opened && mqPicked(d).length && mqPicked(d).every((id) => ans[id])) { d.reviewed = mqNow(); ch = true; }
    if (ch) { d.upd = mqUpd(d); await mqPut(d, was); } else mqPaint();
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
    let sample = null; try { sample = window.claude && claudeIn(await window.claude.use('sample')); } catch (e) { sample = null; }
    if (!sample) { pxVeto('sample'); return no('sample', 'Claude can\'t be reached from here.'); }
    if (!(await mqLoad())) return no('sources', 'The lesson\'s sources (the themes\' lines and the advice) could not be loaded: try again.');
    if (MQ.run) return;
    const hist = prev && Array.isArray(prev.hist) ? prev.hist.slice(0, MQ_HIST) : [], P = mqPlan(prev);
    if (!P.picks.length) {
      MQ.noneAt = Date.now(); mqX('none');
      MQ.msg = P.theme ? 'Nothing to quiz: every error and blunder in your games is mastered, was answered right today, or was in a morning quiz of the last weeks.' : `Nothing to quiz: no errors or blunders in your games of the last ${MQ_DAYS} days.`;
      return mqPaint();
    }
    if ((await mqWrite(P, { src, hist, mem: mqMem(prev), sample })) !== 'done') return;
    if (MQ.open) mqMark(true);
    mhGo('made');                    // (U5+) the 5 Highs, as part of the routine
  }
  // The lesson of a plan written on this copy: "making", the picks' check, the essay, then "done" (or "failed" with the reason).
  // o: src, hist, mem (mqMem of the lesson before: its five counted in; this one's five join it once it is written), sample; for a job (morning-job.js) job (its id) and still() (asked before anything is kept). Resolves to 'done', 'failed' or
  // 'stopped'
  async function mqWrite(P, o) {
    const { src, hist, mem } = o, sample = (i, x) => clAsk(() => o.sample(i, x), { what: 'lesson', level: 'lesson', tile: 'bgplay-morning', gone: () => !MQ.run || !!(o.gone && o.gone()), say: (t) => { if (MQ.run) MQ.run.wait = t; }, beat: hold }).finally(() => { if (MQ.run) MQ.run.wait = ''; });
    let beatAt = Date.now(); const hold = () => { if (Date.now() - beatAt < MQ_FRESH / 2) return; beatAt = Date.now(); mqPut({ ...base, state: 'making', upd: mqNow() }); };          // (it waits for Claude: still being written, for the other devices)
    const me = PG.dev(), t0 = mqNow(), r3s = {}; for (const [k, v] of Object.entries(P.sums)) r3s[k] = r3(v);
    const base = { v: 1, kind: 'morning', at: t0, upd: t0, by: { id: String(me.id || ''), name: String(me.name || '') }, src, window: P.window, theme: P.theme, fill: P.fill,
      sums: r3s, md: '', picks: P.picks, opened: 0, ans: {}, reviewed: 0, hist, used: mem.used, right: mem.right, ...(o.job ? { job: o.job } : {}) };
    MQ.run = { at: t0, t0: Date.now(), src, step: 'check' }; MQ.failAt = 0; mqX(null);
    mqPut({ ...base, state: 'making' });
    // (step 7.4c, fix B) the five chosen, the misfits out; the essay is told the picks after it
    const K = await mqCheck(P, sample);
    Object.assign(base, { fill: P.fill, picks: P.picks, chk: K.chk, swapped: K.swapped, chkSecs: K.chkSecs, chkModel: K.chkModel });
    const prompt = mqPrompt(P);
    if (o.still && !(await o.still())) { MQ.run = null; return 'stopped'; }
    MQ.run.step = 'essay'; MQ.run.t1 = Date.now();
    let r = null, why = '';
    try { r = await sample(prompt, { ...MQ_MODEL }); if (!r || !String(r.text || '').trim()) why = 'Claude returned no text'; } catch (e) { why = e && e.code === 'not_granted' ? 'Claude isn\'t allowed here' : String((e && e.message) || e || 'It stopped'); if (e && e.code === 'not_granted') pxVeto('refused'); }
    const secs = Math.round((Date.now() - (MQ.run.t1 || MQ.run.t0)) / 1000); 
    if (o.still && !(await o.still())) { MQ.run = null; return 'stopped'; }
    MQ.run = null;       // (the essay's own seconds; the check's are chkSecs)
    if (why) { await mqPut({ ...base, state: 'failed', why, secs, upd: mqNow() }); return 'failed'; }
    const qk = mqById(P), cube = P.picks.some((id) => (qk.get(id) || {}).k !== 'M');
    const used = { ...mem.used }, right = { ...mem.right }; for (const id of P.picks) { used[id] = t0; delete right[id]; }
    await mqPut({ ...base, used, right, state: 'done', md: String(r.text), model: r.modelApplied || null, secs, upd: mqNow(), hist: [{ theme: P.theme, cube, at: t0 }, ...hist].slice(0, MQ_HIST) });
    return 'done';
  }
  // The chip: the current one (with its state), or a new one when it is due, or "being written" on another device.
  function mqEl() { css(); let el = $('bqMq'); if (!el) { el = document.createElement('div'); el.id = 'bqMq'; el.className = 'bqod'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Morning quiz'); document.body.appendChild(el); } return el; }
  async function mqOpen() {
    const el = mqEl(); MQ.open = true; MQ.msg = ''; el.classList.add('open');
    if (!MQ.ptick) MQ.ptick = setInterval(() => { const d = MQ.doc; if (MQ.job) mqJobStep(); if (MQ.job || MQ.run || MH.run || (d && d.state === 'making')) mqPaint(); }, 1000);     // the time so far (it only paints, and follows a lesson sent to a computer)
    if (TARGET !== 'tile' || !Q.db) { MQ.msg = 'The morning quiz needs the tile and its database.'; return mqPaint(); }
    MQ.busy = true; mqPaint();
    let d; try { d = await paGet('_morning'); } catch (e) { d = MQ.doc === undefined ? null : MQ.doc; }
    mqFromDb(d); MQ.busy = false; d = MQ.doc;
    if (MQ.run || !MQ.open) return mqPaint();
    const now = mqNow();
    if (d && d.state === 'making' && now - (+d.upd || 0) < MQ_FRESH) return mqPaint();          // being written elsewhere: the listener brings it
    if (!d || d.state !== 'done' || (d.reviewed && now >= mqDue(d))) return mqAsk(d);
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
  // (also the chip in Focus, on: Focus stays, and its Done goes on to the next question)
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
    else if (MQ.run) h += `<div class="status run" id="bqMqRun">Writing your morning lesson${MQ.run.step === 'check' ? ' (choosing the questions)' : ''} · ${Math.round((Date.now() - MQ.run.t0) / 1000)} s</div>${MQ.run.wait ? `<p class="small" id="bqMqWait">${esc(MQ.run.wait)}</p>` : ''}<p class="small muted">One Claude call (Opus 5.6, high effort), usually 1 to 2 minutes. Keep this window open.</p>`;
    else if (mqJobOn(d) || (MQ.job && MQ.job.quiet)) h += mqJobHtml();
    else if (d && d.state === 'making' && now - (+d.upd || 0) < MQ_FRESH) h += `<p class="status run" id="bqMqElse">Being written on ${esc((d.by && d.by.name) || 'another device')} · ${Math.max(0, Math.round((now - (+d.at || now)) / 1000))} s</p><p class="small muted">${d.job ? 'You can close this: it goes on there, and the chip says when it is ready.' : 'It appears here when it is done.'}</p>`;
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
    const vw = (pxVetoOf() || {}).why, cl = hiHere() > 0 && !(vw && vw !== 'sample');
    const why = PG.dev().mob ? 'phone' : !paSole() ? 'lock' : !bgAny() && !(PG.quiet && PG.quiet()) ? 'busy' : !cl ? 'claude'
      : due && MQ.noneAt && Date.now() - MQ.noneAt < MQ_NONE ? 'none' : due && MQ.failAt && Date.now() < MQ.failAt ? MQ.failWhy || 'sample' : '';
    if (why) { if (due) mqX(why); return; }
    MQ.ticking = true;
    paGet('_morning').then((f) => { mqFromDb(f); const x = MQ.doc; if (x && x.state === 'done' && x.reviewed && mqNow() >= mqDue(x) && !MQ.run) return mqMake('overnight', x); if (res) mhGo('tick'); }, () => {})
      .finally(() => { MQ.ticking = false; });
  }

  // ---- the morning lesson tapped on a phone, written by a computer (29 December 2026; the owner's answer: overnight a computer goes on
  // writing it on its clock; tapped, one that is ready is tried for 20 s, then the phone writes it, as before)
  // A job of the queue (qexp/_hq-<id>, v 5, where 'lesson', one 'lesson', ref '_morning') with the phone's plan: the window, the sums, the
  // theme, the short list, the picks, and of each question what the two prompts say of it, its line made on the phone. So a computer whose data is
  // a little old writes the same lesson, with the same two calls. prev: the lesson that was there at the tap: another one there since
  // (the computer's clock, a second phone) and the job is no longer wanted. The claim settles who writes: a computer that comes after
  // the phone took it back finds it gone. The document it writes is qexp/_morning as always, with job, this job's id.
  const MQ_WAIT = +window.BGP_MQ_WAIT || 20000, mqPrev = (d) => (d ? `${d.at} ${d.state}` : '');
  // (v 5: the short list and the five chosen from it; a computer on an older version, which would choose another way, does not see it, nor
  // this one a v 4.) The memory (mqMem) is not in the plan: the computer reads it in the lesson that is there, the same one (prev)
  // the plan as text (no list inside a list in the database). Of the window's mistakes: counts, and
  // the theme's costliest (own). Of the problems that may be asked (pool): the short list, and what would follow if it all were misfits
  function mqPack(P, hist) {
    const byId = mqById(P), next = mqTake({ ...P }, [], new Set(P.short.ids), 2 * MQ_PICKS).picks, may = new Set([...P.short.ids, ...next]), win = new Set(P.ids), th = {}; for (const t of Object.keys(P.pool)) for (const x of P.pool[t]) if (may.has(x.id)) th[x.id] = t;
    const q = [...new Set([...P.own.map((x) => x.id), ...may])].map((id) => { const x = byId.get(id), g = mqGap(x); return { i: id, r: mqGame(x), c: x.c, k: x.k, l: mqLine(x).replace(/^- /, ''), ...(g === null ? {} : { g }), ...(win.has(id) ? { w: 1 } : {}), ...(th[id] ? { p: th[id] } : {}) }; });
    return JSON.stringify({ window: P.window, lost: P.lost, sums: P.sums, all: P.all, rank: P.rank, theme: P.theme, skip: P.skip, picks: P.picks, fill: P.fill, short: P.short, n: P.n, own: P.own.map((x) => x.id), hist, q });
  }
  function mqUnpack(t) {
    const o = JSON.parse(t), P = { ...o, ids: o.q.filter((x) => x.w).map((x) => x.i), pool: {}, q: new Map() };
    for (const x of o.q) { const q = { id: x.i, rec: x.r, c: x.c, k: x.k, ln: x.l, nx: x.g === undefined ? null : x.g }; P.q.set(q.id, q); if (x.p) (P.pool[x.p] = P.pool[x.p] || []).push(q); }
    for (const l of Object.values(P.pool)) l.sort((a, b) => b.c - a.c || (a.id < b.id ? -1 : 1));
    P.own = o.own.map((id) => P.q.get(id)); return P;
  }
  // ---- the phone
  // a lesson sent from here, or followed here, that is not in the lesson's own document yet
  const mqJobOn = (d) => !!(MQ.job && hqOpen(HQ.m.get(MQ.job.id)) && !(d && d.job === MQ.job.id));
  // a new one is wanted, by a tap; d: the lesson that is there
  async function mqAsk(d) {
    if (MQ.job && !hqOpen(HQ.m.get(MQ.job.id))) MQ.job = null;                              // (ended while the window was closed)
    const open = [...HQ.m.values()].filter((j) => j.where === 'lesson' && hqOpen(j)).sort(hqOrder).pop();          // (one tapped before this window was opened again, or on another phone)
    if (open && PG.dev().mob) return mqFollow(open);
    const bad = [...HQ.m.values()].some((j) => j.where === 'lesson' && j.state === 'failed' && j.from === paMe() && Date.now() - (Date.parse(j.end) || 0) < 3600000), to = bad ? null : route('lesson');          // (a computer has just failed at it: here)
    const hist = d && Array.isArray(d.hist) ? d.hist.slice(0, MQ_HIST) : [], P = to && to.to === 'job' && (await mqLoad()) && !MQ.run && !MQ.job ? mqPlan(d) : null;
    if (!P || !P.picks.length || !MQ.open) return MQ.job || (P && !MQ.open) ? undefined : mqMake('tap', d);
    const me = PG.dev(), at = new Date().toISOString(), on = to.dev;
    const j = { v: 5, kind: 'queue-job', id: hqId(), at, upd: at, from: me.id, fromName: me.name || '', level: 'high', cmp: '', where: 'lesson', one: 'lesson', ref: '_morning', replace: false, title: 'The morning lesson', prev: mqPrev(d), plan: mqPack(P, hist),
      state: 'wait', to: on.id, toName: on.name || '', took: null, tried: [], err: '', end: '', seenAt: '' };
    hqSee(j); mqFollow(j);
    try { await Q.db.doc('qexp/_hq-' + j.id).set(j); hqLog(j); hqRing(j.id); } catch (e) { HQ.m.delete(j.id); if (MQ.job && MQ.job.id === j.id) { MQ.job = null; mqMake('tap', d); } }
  }
  function mqFollow(j) { MQ.job = { id: j.id, t: Date.now(), name: (j.took && j.took.name) || j.toName || '', took: null, busy: false, at: 0 }; PG.setX('qj', j.id); mqPaint(); paint(); }
  function mqJobOff() { MQ.job = null; h1X(); mqPaint(); paint(); }          // (h1X: x.qj, which named it for a computer's poll)
  // once a second while the window is open: where it stands. In time: nothing; not taken: taken back and written here; failed there: here
  async function mqJobStep() {
    const W = MQ.job; if (!W || W.busy) return; const j = HQ.m.get(W.id), now = Date.now(); W.busy = true;
    try {
      if (now - W.at > HO_AGAIN) { W.at = now; hqRead(W.id).catch(() => {}); }          // (the listener may be late)
      if (!j) return;
      if (j.state === 'run') { W.took = j.took; W.name = (j.took && j.took.name) || W.name; W.quiet = !hqAlive(j); const d = MQ.doc; if (!(d && d.job === W.id) && now - (W.rd || 0) > HO_AGAIN) { W.rd = now; paGet('_morning').then((x) => { if (x && x.job === W.id) mqFromDb(x); }, () => {}); } return; }
      if (j.state === 'wait') { W.took = null; if (clHolds()) W.t = now; else if (now - hoFrom(W.t) >= routeWait('lesson') && !document.hidden) await mqBack(j); return; }
      let d = null; try { d = await paGet('_morning'); } catch (e) { d = MQ.doc; } if (MQ.job !== W) return;
      mqJobOff(); if (d) mqFromDb(d);
      if (j.state === 'failed' && MQ.open && !MQ.run) return void mqMake('tap', d);          // (left meanwhile: the chip says it failed, and a tap writes it here)
    } finally { W.busy = false; }
  }
  // taken back, as a computer claims it: whoever has it writes it. user: "Write it here", over a computer that went silent
  async function mqBack(j, user) {
    const c = await hqClaim(j.id, (x) => x.state === 'wait' || (!!user && x.state === 'run' && !hqAlive(x)), () => ({ state: 'here', cx: 1, end: new Date().toISOString(), plan: null })); if (!c) return;
    hqLog(j, user ? 'fell' : 'not taken'); mqJobOff(); let d = null; try { d = await paGet('_morning'); } catch (e) { d = MQ.doc; } if (!MQ.run) mqMake('tap', d);
  }
  function mqHere() { const W = MQ.job, j = W && HQ.m.get(W.id); if (j) return mqBack(j, true); }
  function mqJobHtml() {
    const W = MQ.job, nm = esc(W.name || 'a computer'), s = Math.max(0, Math.round((Date.now() - (W.took ? Date.parse(W.took.at) || W.t : W.t)) / 1000));
    return W.quiet ? `<p class="small bad" id="bqMqJob">${nm} stopped reporting.</p><div class="row">${btn('Write it here', 'BQ.mqHere()')}</div>`
      : W.took ? `<p class="status run" id="bqMqJob">Being written on ${nm} · ${s} s</p><p class="small muted">You can close this: it goes on there, and the chip says when it is ready.</p>`
        : `<p class="status run" id="bqMqJob">Sent to ${nm} · ${s} s</p><p class="small muted">If no computer starts it in ${Math.round(MQ_WAIT / 1000)} s, it is written here.</p>`;
  }
  // ---- the computer (handoff.js hoRun): the job J in hand
  async function mqRunJob(J) {
    const c = J.rq, R = J.R = { rq: c, q: null, stop: false, job: { cancel() { R.stop = true; } }, step: 'Writing the morning lesson…' }, none = (why) => { J.none = true; J.noneWhy = why; return { res: 'stopped', err: '', got: null }; };
    const a = await hoGet({ path: '_morning' }, HO_GRACE); if (!a.ok) throw new Error('the database did not answer');
    const was = (d) => mqPrev(d) === c.prev || (d && d.job === c.id); if (!was(a.d)) return none('another lesson has been written since');          // (its own: a computer that failed at it, or went silent)
    if (MQ.run) return none('a lesson is being written here'); mqFromDb(a.d);
    const sample = window.claude && claudeIn(await window.claude.use('sample')); if (!sample) { pxVeto('sample'); throw new Error('Claude can\'t be reached from here'); }
    if (!(await mqLoad())) throw new Error('the lesson\'s sources could not be loaded');
    if (J.stop || MQ.run) return { res: 'stopped', err: '', got: null };
    let P; try { P = mqUnpack(c.plan); } catch (e) { throw Object.assign(new Error('its plan did not come with it'), { final: true }); }
    const res = await mqWrite(P, { src: 'tap', hist: P.hist || [], mem: mqMem(a.d), sample, job: c.id, gone: () => J.stop || R.stop, still: async () => { await hoAfter(J)({}); return !J.stop && !R.stop; } });
    return { res, err: res === 'failed' ? (MQ.doc && MQ.doc.why) || 'it stopped' : '', got: { done: res === 'done' ? 1 : 0, failed: res === 'failed' ? 1 : 0, skip: 0 } };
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
  // done or kept: only when its High is now stale. Failed (the hand-off module, fault 5): at most MH_TRIES tries a pick
  // (hiTry: at most 15 Highs a quiz); within that, at an opening of the overlay or after a computer failed it (again), and
  // on a computer's clock when another device failed it (hiFail's by; at once) or this one did over MH_RETRY ago.
  const MH_TRIES = 3, MH_RETRY = +window.BGP_MH_RETRY || 30 * 60000;
  function mhList(d, again) {
    const byId = new Map(questions().map((q) => [q.id, q])), hi = (d && d.hi) || {}, tr = (d && d.hiTry) || {}, hf = (d && d.hiFail) || {}, me = paMe(), now = Date.now(), need = [], kept = [];
    for (const id of mqPicked(d)) {
      const q = byId.get(id), h = hi[id]; if (!q) continue;
      if (h === 'done' || h === 'kept') { if (mhStale(q)) need.push(q); continue; }
      const f = hf[id], retry = h !== 'failed' || ((+tr[id] || 0) < MH_TRIES && (again || !f || f.by !== me || now - (+f.at || 0) >= MH_RETRY));
      if (h === 'failed' && !again && !retry) continue;
      if (mhCur(q)) kept.push(id); else if (retry) need.push(q);
    }
    return { need, kept };
  }
  const mhFresh = (d) => { const r = d && d.hiRun; return !!(r && Date.now() - (+r.upd || 0) < MQ_HI_FRESH); };
  const mhOther = (d) => mhFresh(d) && (d.hiRun.id !== paMe() || !!d.hiRun.wait);     // another copy writes them, or was asked to
  const mhWant = (d) => !mhOff() && !verOld() && !MH.run && !MH.rq && !MH.going && !PA.run && Date.now() >= MH.wait && paLoaded() && d && d.state === 'done' && !mhOther(d) && mhList(d, false).need.length > 0;
  // qexp/_morning changed for the Highs: read fresh (another device's answers), what this page's newer copy has more kept, then fn(d)
  // (false: nothing written), and only what fn changed is written (mqPut); resolves to false when the morning quiz is no longer this one. One at a time.
  function mhPatch(at, fn) {
    return (MH.chain = (MH.chain || Promise.resolve()).then(async () => {
      await MQ.chain;
      let d = null; try { d = await paGet('_morning'); } catch (e) { d = MQ.doc ? JSON.parse(JSON.stringify(MQ.doc)) : null; }
      const was = d && JSON.parse(JSON.stringify(d)); d = d && JSON.parse(JSON.stringify(mqBoth(d, MQ.doc)));
      if (!d || d.v !== 1 || d.kind !== 'morning' || d.at !== at || d.state !== 'done') return false;
      if (fn(d) === false) return false;
      d.upd = mqUpd(d); await mqPut(d, was); return true;
    }).catch(() => false));
  }
  const mhMark = (at, ids, v) => (ids.length ? mhPatch(at, (x) => { x.hi = { ...(x.hi || {}) }; for (const id of ids) x.hi[id] = v; }) : Promise.resolve(true));
  // this device can write them: the engine and Claude here
  async function mhCan() {
    if (!ENG.weights || typeof showReview !== 'function') return false;
    const ok = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false);
    if (!ok) { MH.wait = Date.now() + MQ_HI_WAIT; pxVeto('sample'); }
    return ok && !MH.run && !PA.run;
  }
  // The Highs of the morning quiz now in qexp/_morning, if any is needed: how is 'made' (its essay just written here),
  // 'open' (the overlay opened: the failed ones again too) or 'tick' (a computer's clock).
  async function mhGo(how) {
    mhRqStep();                                                 // (a hand-off of this device's that has ended is dropped first)
    if (mhOff() || TARGET !== 'tile' || verOld() || !Q.db || MH.run || MH.rq || MH.going || MH.stepping || PA.run || !paLoaded() || !window.PG || !PG.dev || !paSole()) return;
    MH.going = true;
    try {
      await MQ.chain;                                           // (the essay's own write first)
      let d = null; try { d = await paGet('_morning'); } catch (e) { d = null; }
      if (d) mqFromDb(d);
      d = MQ.doc; if (!d || d.state !== 'done' || MH.run || MH.rq) return;
      const L = mhList(d, how === 'open');
      if (L.kept.length) await mhMark(d.at, L.kept, 'kept');
      if (!L.need.length || mhOther(MQ.doc)) return;            // nothing to write, or another copy writes them
      const to = route('highs', { mq: d.at }); if (to.to === 'job') return mhSend(d, L.need, to.dev);          // (a phone: a computer that is ready writes them)
      if (await mhCan()) mhStart(L.need, { at: d.at });          // (not awaited: MH.run says it runs)
    } finally { MH.going = false; }
  }
  // The run here: the start marked (hiRun, hiBy), then one High after another; the morning record after each.
  // o: at (the morning quiz's), rq (a request taken from a phone), claim (a request id whose wait mark it may take over).
  // (K45, 23 December 2026) none from an older version than another device's: neither on the clock nor for its own run; one going
  // finishes the High in hand and ends (R.old), and the picks left are another computer's
  function mhStart(list, o) { if (!MH.run && !PA.run && paSole() && !verOld()) return mhRun(list, o); }
  async function mhRun(list, o) {
    const me = PG.dev(), myId = String(me.id || ''), rq = o.rq || null, claim = o.claim || (rq && rq.id) || '';
    const R = MH.run = { at: o.at, list, i: 0, q: null, step: '', job: null, stop: false, pause: false, idle: false, rq, t0: Date.now(), tq: 0, hi: {}, why: {}, ht: {}, hf: {} };
    const ok = await mhPatch(o.at, (x) => {
      const r = x.hiRun;
      // (o.over: the phone writes them after it stopped its request to a computer that failed or went silent: that
      // computer's mark gives way; a computer that took a request late never takes over this phone's)
      if (mhOther(x) && !(claim && r.rq === claim && (r.wait || r.id === myId || o.over))) return false;
      x.hi = { ...(x.hi || {}) }; x.hiBy = String(me.name || ''); x.hiRun = { id: myId, name: String(me.name || ''), upd: Date.now(), rq: claim || null, wait: null };          // (rq, wait: null, not left out: a merge would leave a request's mark standing)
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
          await hqBetween(R); if (R.stop) break;                // (the queue: what a phone asked for goes first, before the first High too)
          if (verOld()) { R.old = true; break; }                // (K45) a newer version seen since the last High
          // read fresh: still this morning quiz, still this copy's to write (another may have taken over)
          let d = null; try { d = await paGet('_morning'); } catch (e) { d = MQ.doc; }
          if (!d || d.at !== R.at || d.state !== 'done' || (d.hiRun && d.hiRun.id !== myId && mhFresh(d))) { R.stop = true; break; }
          R.t0q = +((d.hiTry || {})[q.id]) || 0;                // (fault 5: the tries so far)
          R.tq = Date.now(); R.step = 'Starting…'; mqPaint();
          await xReread(q);                                     // a High made meanwhile (by hand, or another device)
          if (mhCur(q)) { res = 'kept'; break; }
          res = await hiOne(q, R, { paint: mqPaint, extra: { mq: R.at, where: 'Blunder Quiz (morning quiz)' }, ...(rq && HO.job && HO.job.rq === rq ? { after: hoAfter(HO.job) } : {}) });     // (the hand-off module: a taken request read again before keeping)
          if (res !== 'stopped' || !R.pause || R.stop) break;
          R.pause = false;                                      // it gave way to the user: written again afterwards
        }
        if (R.stop || res === 'stopped' || res === 'busy' || (R.old && !res)) break;          // (busy: Claude refused all that time: not counted, the clock begins again)
        R.i++;                                                  // one failure does not stop the others
        R.hi[q.id] = res;          // (every result of this run is written again each time: a write from a stale read can't lose one)
        if (res === 'failed') R.why[q.id] = R.lastErr || 'failed'; else delete R.why[q.id];     // (bg-anywhere: hiWhy, why each failed)
        if (res !== 'kept') R.ht[q.id] = (R.t0q || 0) + 1;     // (fault 5: hiTry, hiFail)
        if (res === 'failed') R.hf[q.id] = { by: myId, at: Date.now() }; else delete R.hf[q.id];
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
        if (mine) x.hiRun = null;
      });
      // (bg-anywhere) every result failed: px withdrawn (hoVeto: here; a taken request's at hoEnd, which also marks it done)
      const rs = Object.values(R.hi), got = { done: rs.filter((v) => v === 'done').length, failed: rs.filter((v) => v === 'failed').length, skip: rs.filter((v) => v === 'kept').length };
      if (!rq && !R.stop) hoVeto(got.failed && !got.done ? 'failed' : 'done', Object.values(R.why)[0] || '', got);
      R.got = got;
      rvRunEnd();                                               // BG Play's engine, if it was stopped since the first High
      mqPaint(); paint(); paPub();
    }
    // (the hand-off module) a taken request's result, for hoEnd
    if (rq) {
      const g = R.got, left = g.done + g.failed + g.skip < list.length, old = R.old && left && !R.stop;
      const res = R.stop && left ? 'stopped' : (g.failed || old || (R.busy && left)) && !g.done ? 'failed' : g.failed || old || (R.busy && left) ? 'part' : 'done';
      return { res, err: res === 'done' ? '' : old ? PA_OLD : res === 'stopped' ? (R.err || 'it stopped') : xWhyShort(Object.values(R.why)[0] || R.err || R.lastErr || 'failed'), got: g };
    }
  }
  // (bg-anywhere, 12 December 2026) qexp/_morning's hiWhy {id: text} beside hi: why each failed High failed; a High done
  // or kept since takes its id out
  function mhWhy(x, R) {
    const w = { ...(x.hiWhy || {}) };
    for (const [id, v] of Object.entries(R.hi)) { if (v === 'failed') w[id] = xWhyShort(R.why[id]); else delete w[id]; }
    if (Object.keys(w).length) x.hiWhy = w; else delete x.hiWhy;
    mhTries(x, R);
  }
  // (the hand-off module, fault 5) hiTry {id: n}, the Highs tried for a pick (the most known: a write from a stale read
  // can't lower it), and hiFail {id: {by, at}}, who failed it last and when (gone once it is written or kept)
  function mhTries(x, R) {
    const t = { ...(x.hiTry || {}) }, f = { ...(x.hiFail || {}) };
    for (const [id, n] of Object.entries(R.ht || {})) t[id] = Math.max(+t[id] || 0, n);
    for (const [id, v] of Object.entries(R.hi)) { if (v === 'failed' && R.hf && R.hf[id]) f[id] = R.hf[id]; else if (v === 'done' || v === 'kept') delete f[id]; }
    if (Object.keys(t).length) x.hiTry = t;
    if (Object.keys(f).length) x.hiFail = f; else delete x.hiFail;
  }
  // the user first: the quiz's board in front (not covered by the morning overlay or the focus panel), a game, a review
  // opened, an explanation asked for, a Proactive Analysis
  // (bg-anywhere, 12 December 2026) on a device that never holds the Highs no longer give way (they run on the background
  // page): only the other background runs (a Proactive Analysis, an H1 for a phone) come first
  const mhUser = () => (bgAny() ? !!(PA.run || H1R) : mhUserHold());
  // (the hand-off module, fault 3) the quiz's own board is no game here (gameActive() is true all through the quiz): the
  // term after it decides (the morning screen or the focus panel in front: they are written; a question on the board: wait)
  const mhUserHold = () => !!((typeof gameActive === 'function' && gameActive() && !(S.game && S.game.quiz)) || (Q.open && !MQ.open && !($('bqOv') && $('bqOv').classList.contains('open')))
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
  // ---- a phone hands them to a computer that is ready (the hand-off module: hoPick, hoSend)
  // (the record's mark first: the computer that takes the request finds it there, and its own start is never overwritten;
  // o.prev: the request this one follows in the same job, whose mark gives way)
  async function mhSend(d, need, on, o = {}) {
    const id = 'rq-' + Date.now().toString(36);
    const ok = await mhPatch(d.at, (x) => { if (mhOther(x) && !(o.prev && x.hiRun.rq === o.prev)) return false; x.hi = { ...(x.hi || {}) }; x.hiRun = { id: on.id, name: on.name || '', upd: Date.now(), rq: id, wait: 1 }; });
    if (!ok || MH.run || MH.rq) return false;
    const rq = hoSend('morning', on, { ids: need.map((q) => q.id), mq: d.at }, { id, job: o.job, try: o.try });
    MH.rq = { id, at: d.at, t: Date.now(), to: on.id, toName: on.name || '', job: rq.job, try: rq.try, tried: [...(o.tried || []), on.id], took: null, tookT: 0, beatT: 0 }; MH.fell = '';
    mqPaint(); paint();
    return true;
  }
  // after a reload: this phone's open request of the morning's, from the document
  function mhRestore() {
    const me = paMe(), d = MQ.doc, P = PA.req;
    if (MH.rq || MH.run || mhOff() || !paSole() || !P || !P.mq || !me || P.from !== me || (P.state !== 'open' && P.state !== 'stop') || !d || d.at !== P.mq || H1X.has(P.id)) return;
    const job = P.job || P.id;
    MH.rq = { id: P.id, at: P.mq, t: Date.parse(P.at) || Date.now(), to: P.to, toName: P.toName || '', job, try: +P.try || 1, tried: hoTried(job, P.to), took: P.took || null, tookT: P.took ? Date.now() : 0, beatT: Date.now() };
  }
  // Where the hand-off stands (hoStep: the clock, the poll, the listener). Followed until it ends (fault 2: no longer
  // dropped once taken): taken (took, or the computer's hiRun names it), its beat; done: finished, or failed or part: the
  // failure policy (mhNext); refused (its x.pa.no), not taken within PA_ACCEPT, or silent for PA_ALIVE once taken: mhNext.
  function mhRqStep() {
    if (mhOff() || !Q.db) return;
    mhRestore();
    const H = MH.rq; if (!H || MH.stepping) return;
    const d = MQ.doc, P = PA.req && PA.req.id === H.id ? PA.req : null, now = Date.now();
    if (!d || d.at !== H.at || d.state !== 'done') return mhRqDrop();
    const tk = (P && P.took) || (d.hiRun && d.hiRun.rq === H.id && !d.hiRun.wait ? { at: '' } : null);
    if (tk && !H.took) { H.took = tk; H.tookT = H.beatT = now; mqPaint(); paint(); }
    else if (P && P.took && P.took.beat && P.took.beat !== (H.took || {}).beat) { H.took = P.took; H.beatT = now; }
    if (P && P.state === 'done') {
      const res = P.res || 'done';
      if (res === 'failed' || res === 'part') return mhNext(H, `failed: ${P.err || 'failed'}`, res);
      hoLogEnd(P, res, P.err); return mhRqDrop();
    }
    if (P && P.state !== 'open') { hoLogEnd(P, P.state === 'stop' ? 'stopped' : 'cancelled'); return mhRqDrop(); }      // (this phone's other window)
    if (!P && !mhList(d, false).need.length) return mhRqDrop();          // (the request not known here: finished)
    let dev = null; try { dev = PG.devs().find((x) => x.id === H.to) || null; } catch (e) { dev = null; }
    if (!H.took) {
      const no = !!(dev && dev.x && dev.x.pa && dev.x.pa.no === H.id);
      if (no || (now - hoFrom(H.t) >= HO_KIND.morning.accept() && hoSure(dev))) mhNext(H, no ? 'refused' : 'not taken');
    } else {
      const alive = !!(dev && dev.at && now - dev.at <= PA_ALIVE && dev.x && dev.x.pa && dev.x.pa.run === H.id) || !!(d.hiRun && d.hiRun.rq === H.id && now - (+d.hiRun.upd || 0) <= PA_ALIVE);
      if (now - hoFrom(H.beatT || H.tookT) > PA_ALIVE && !alive && hoSure(dev)) mhNext(H, 'lost');
    }
  }
  function mhRqDrop() { if (!MH.rq) return; MH.rq = null; try { PG.setX('pa', null); } catch (e) { /* none */ } mqPaint(); paint(); }
  // The policy (the kind table's 'next'): the request read fresh (taken meanwhile: followed); else cancelled (stopped once
  // taken) and logged; the picks still needed (the failed ones too, under MH_TRIES) go to the next fit computer, at most
  // HO_TRIES computers a job, never one tried; then this phone writes them itself (MH.fell says why). res: the computer's
  // result when it ended as failed or part.
  // (K46, 23 December 2026) both from the store itself, else nothing now: as h1Fall
  async function mhNext(H, why, res) {
    if (MH.rq !== H || MH.stepping || Date.now() < (H.again || 0)) return;
    MH.stepping = true;
    try {
      const [a, b] = await Promise.all([paGetF('_pa-req'), paGetF('_morning')]), rq = a.d, d = b.d;
      if (!a.ok || !b.ok) { H.again = Date.now() + HO_AGAIN; return; }
      if (d) mqFromDb(d);
      if (rq) paReqFromDb(rq);
      if (MH.rq !== H) return;
      const c = rq && rq.id === H.id ? rq : null;
      if (!res && c && c.state === 'done') return;                                                // ended meanwhile: the next step reads its result
      if (!res && c && c.took && !H.took) { H.took = c.took; H.tookT = H.beatT = Date.now(); return; }      // taken meanwhile
      if (!res && why === 'lost' && c && c.took && c.took.beat && c.took.beat !== (H.took || {}).beat) { H.took = c.took; H.beatT = Date.now(); return; }    // a beat meanwhile
      if (!res && why === 'lost' && d && d.hiRun && d.hiRun.rq === H.id && !d.hiRun.wait && Date.now() - (+d.hiRun.upd || 0) <= PA_ALIVE) { H.beatT = Date.now(); return; }     // (K46) its sign of life in the morning record
      if (c && c.state === 'open') await hoCancel(c, 'fell');
      H1X.set(H.id, 'fell');
      hoLogEnd(c || { id: H.id, job: H.job, to: H.to, toName: H.toName, try: H.try, mq: H.at }, res || why, res ? (c && c.err) || '' : '');
      mhRqDrop();
      const x = MQ.doc; if (!x || x.at !== H.at || x.state !== 'done' || verOld()) return;
      const L = mhList(x, true);
      if (L.kept.length) await mhMark(x.at, L.kept, 'kept');
      if (!L.need.length) return;
      if (H.try < HO_TRIES) {
        const to = route('highs', { job: H.job, tried: H.tried, mq: H.at, prev: H.id });
        if (to.to === 'job' && await mhSend(x, L.need, to.dev, { job: H.job, try: H.try + 1, tried: H.tried, prev: H.id })) return;
      }
      MH.fell = why; mqPaint(); paint();
      if (await mhCan()) mhStart(L.need, { at: x.at, claim: H.id, over: true });
    } finally { MH.stepping = false; }
  }
  // the clock (every 15 s): the user first, the hand-off, and the run's sign of life in hiRun
  function mhTick() {
    if (mhOff()) return;
    mhYield();                      // (the hand-off: hoStep, from the same clock)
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
    if (MH.rq && MH.rq.at === d.at) return MH.rq.took || (mhFresh(d) && !d.hiRun.wait) ? `Writing the Highs on ${MH.rq.toName || 'a computer'}: ${c.k} of ${c.n}` : `Highs: ${c.k} of ${c.n} · sent to ${MH.rq.toName || 'a computer'}, waiting for it to start`;
    if (mhFresh(d) && (d.hiRun.id !== paMe() || d.hiRun.wait)) return d.hiRun.wait ? `Highs: ${c.k} of ${c.n} · sent to ${d.hiRun.name || 'a computer'}, waiting for it to start` : `Writing the Highs on ${d.hiRun.name || 'another device'}: ${c.k} of ${c.n}`;
    return `Highs: ${c.k} of ${c.n}${c.f ? ` · ${c.f} failed` : ''}${d.hiBy ? ` · written on ${d.hiBy}` : ''}`;
  }

  // ============================================================= the inbox (IB) (24 December 2026)
  // Everything the queue (HQ) knows of, in one list on every device: "Explanations", with the number of jobs that ended and
  // have not been opened (done or failed, no seenAt). Opening one writes seenAt into its document (a merge), so every
  // device's number drops. The device that asked also says it, in a message that stays until it is tapped, closed with its ✕, or
  // the explanation is opened, here or elsewhere (ibSay; 25 December 2026: it went after 6 s); #x-<job id> opens
  // one from a link (ibLink). Nothing is read for this but on a tap, a link, or, on screen, the jobs about to be said while the
  // store has not confirmed any list this visit; nothing is written but seenAt.
  // IB.ret: the way back from an opened explanation (25 December 2026, "Return" below); IB.back: what its quiz card covered.
  // Kept in the browser (bq-ib): shut (the jobs whose message was tapped or closed here; what the version before had said once,
  // its list `said`, counts as closed) and seen (opened here, not in the store yet).
  const KI = 'bq-ib', IB_WAIT = +window.BGP_IB_WAIT || 45000;
  const IB = { t: 0, ret: null, back: null, going: false, x: '', open: new Set(), toast: null, toastT: 0, placeT: 0, dock: '', sig: '', movedAt: 0, again: 0, saving: false, key: '', list: 0, bad: new Set(), sure: new Set(), pushed: '' };
  const ibJobs = () => [...HQ.m.values()].filter((d) => d.where !== 'lesson');          // (the morning lesson is no explanation: its chip says when it is ready)
  const lvName = (d) => (d.level === 'quick' ? 'Quick' : XLV[d.level] || 'High');
  const ibOn = () => TARGET === 'tile' && !!Q.db;
  function ibMem(f) { const m = jget(KI, {}); m.shut = Array.isArray(m.shut) ? m.shut : Array.isArray(m.said) ? m.said : []; m.seen = m.seen && typeof m.seen === 'object' ? m.seen : {}; if (f) { f(m); delete m.said; m.shut = m.shut.slice(-80); jset(KI, m); } return m; }
  const ibShutIds = (ids) => ibMem((m) => { for (const id of ids) if (!m.shut.includes(id)) m.shut.push(id); });
  // a job's state as the list shows it: its document's, but one that never reached the store is 'unsent'
  const ibUnsent = (d) => { const S1 = H1s.get(d.id); return !!(S1 && S1.unsent); };
  const ibEnded = (d) => d.state === 'done' || d.state === 'failed';
  const ibNew = (d, m) => ibEnded(d) && !d.seenAt && !(m || ibMem()).seen[d.id];
  const ibFresh = () => { const m = ibMem(); return ibJobs().filter((d) => ibNew(d, m)); };
  function ibCount() { return ibOn() ? { n: ibFresh().length, any: ibJobs().length > 0 } : { n: 0, any: false }; }
  function ibLabel() { const n = ibCount().n; return `Explanations${n ? ` <span class="ibn">${n}</span>` : ''}`; }
  // the button: 'home' (the start screen and the menu: always), 'game' (only once there is a job)
  function ibBtn(where) { return !ibOn() || (where === 'game' && !ibJobs().length) ? '' : btn(ibLabel(), 'BQ.ibOpen()', 'ibbtn', false, 'The Mediums and Highs you asked for'); }
  // the kept analysis of a job: written for it, or since it was asked for
  function ibKept(d) { if (d.level === 'quick') return d.state === 'done' ? d : null; if (isPos(d)) return d.state === 'done' || d.state === 'here'; if (d.ask) return ansAs(xRaw(d.ref), d.id); const k = xRaw(d.ref), alt = xRaw(xAlt(d.ref)), ok = (x) => !!(x && x.kind === 'deeper' && x.md && (x.h1 === d.id || String(x.at || '') >= String(d.at))); return ok(k) ? k : ok(alt) ? alt : null; }
  // ---- opened: seenAt, in the store at once or at the next chance
  function ibSee(d) {
    if (!d || !ibEnded(d) || d.seenAt) return;
    const at = new Date().toISOString(); ibMem((m) => { if (!m.seen[d.id]) m.seen[d.id] = at; });
    IB.again = 0; ibSoon(); ibFlush();
  }
  async function ibFlush() {
    if (IB.saving || !Q.db || Date.now() < IB.again) return;
    const L = Object.entries(ibMem().seen); if (!L.length) return;
    IB.saving = true;
    const drop = (id) => ibMem((m) => { delete m.seen[id]; });
    try {
      for (const [id, at] of L) {
        const d = HQ.m.get(id);
        if (!d) { if (HQ.sure) drop(id); continue; }                       // (pruned)
        if (d.seenAt || !ibEnded(d)) { drop(id); continue; }
        try { await hqUp(d, { seenAt: at }); drop(id); }
        catch (e) { if (noDoc(e)) drop(id); else { IB.again = Date.now() + 10000; break; } }
      }
    } finally { IB.saving = false; }
  }
  // the older failures of a decision just sent again: no longer new
  function ibOld(d) { for (const x of HQ.m.values()) if (x.id !== d.id && x.state === 'failed' && (x.level === 'quick') === (d.level === 'quick') && jkey(x) === jkey(d)) ibSee(x); }
  // ---- what is on screen
  const ibListOn = () => { const el = $('ibOv'); return !!(el && el.classList.contains('open')); };
  function ibPage() { const X = window.BGP_RV; return X && !X.qx && X.ib && X.ib.page && $('rvFrame') ? X.ib : null; }          // the user's review page
  function ibAt(H) { try { return JSON.parse(JSON.stringify(H.page.at())); } catch (e) { return { id: '', view: '', cmp: '', ans: [], bad: [] }; } }
  const ibCovered = () => !!document.querySelector('.ov.open, .pgov.open, .bqov.open:not(#ibOv), .bqod.open');
  // 2: the job's result is on screen; 1: its decision is; 0: neither
  function ibShown(d) {
    if (document.hidden || ibListOn()) return 0;
    if (isPos(d)) { const a = posNow(); return !a || a.id !== d.ref ? 0 : a.shown.includes(d.id) ? 2 : a.explain && a.sel === d.pos.sel ? 1 : 0; }
    const H = ibPage();
    if (H) {
      const a = ibAt(H), [g, t, k] = String(a.id || '').split(':'), rec = H.recs && H.recs[g];
      if ((d.cmp && d.where !== 'review') || !rec || dkey(d.one) !== `p-${rec}-${t}${k}` || (d.view || '') !== a.view) return 0;
      if (d.ask && a.explain && (d.state === 'failed' ? a.bad : a.ans).includes(d.id)) return 2;          // (another play than the one on screen, or its question: not there)
      if ((d.ask || d.cmp) && ((d.cmp || '') !== a.cmp || (d.ask && !a.explain))) return 0; if (d.ask) return 1;
      return a.explain && (d.state === 'failed' ? a.fail : String(a.kept || '') >= String(d.at)) ? 2 : 1;
    }
    const C = Q.cur, f = $('rvFrame');
    if ((f && !f.classList.contains('qx')) || !Q.open || !C || !C.q || dkey(C.q.id) !== dkey(d.one) || ibCovered()) return 0;
    if (d.where === 'review' && !d.ask && (d.cmp || d.view)) return 0;
    if (!['right', 'shown'].includes(C.state) || !C.xv || (!d.ask && xViewOf(C).cmp !== (d.cmp || ''))) return 1;
    return (d.state === 'failed' ? H1s.has(d.id) : !!ibKept(d)) ? 2 : 1;
  }
  // ---- one step after every change of a job, a repaint, the clock and the window shown
  function ibSoon() { if (IB.t || TARGET !== 'tile') return; IB.t = setTimeout(() => { IB.t = 0; try { ibStep(); } catch (e) { Q.err = 'The list of explanations: ' + ((e && e.message) || e); } }, 60); }
  function ibStep() {
    if (!ibOn()) return;
    const J = ibJobs(), vis = !document.hidden, m = ibMem(), was = new Set(IB.open);
    for (const d of J) if (hqOpen(d)) IB.open.add(d.id);
    if (vis) {
      // seen here: its result is on screen; or it ended with its decision in the review page in front of the user (its mark)
      for (const d of J) if (ibNew(d, m)) { const s = ibShown(d); if (s === 2 || (s === 1 && was.has(d.id) && ibPage())) ibSee(d); }
      for (const d of J) if (!hqOpen(d)) IB.open.delete(d.id);
      ibSay();
    }
    ibFlush(); ibPaint();
  }
  // ---- the message: on the device that asked, until it is tapped, closed or opened
  const ibHead = (d) => { const t = String(d.title || ''), h = t.split(' · ')[0], n = /turn (\d+)/.exec(t); return /^\d-\d: /.test(h) ? h.replace(': ', ', ') : `${h}${n ? `, turn ${n[1]}` : ''}`; };
  function ibText(D) {
    const bad = D.filter((d) => d.state !== 'done').length, n = D.length;
    return n === 1 ? `${D[0].level === 'quick' ? 'Quick explanation' : lvName(D[0])} ${bad ? 'failed' : 'ready'}: ${ibHead(D[0])}` : !bad ? `${n} new explanations` : bad === n ? `${n} explanations failed` : `${n} explanations: ${n - bad} ready, ${bad} failed`;
  }
  async function ibSay() {
    const me = paMe(); if (!me || IB.x || IB.saying || IB.going) return;
    const T = IB.toast; if (T && !T.go) return;                              // (a short note first: ibHide comes back here)
    const due = () => { const m = ibMem(); return ibJobs().filter((d) => d.from === me && !m.shut.includes(d.id) && (ibNew(d, m) || ibUnsent(d)) && !ibShown(d)).sort(hqOrder); };
    let L = ibListOn() ? [] : due();                                         // (over the list: the list says it)
    // from this device's own old copy: each asked of the store first (another device may have opened it)
    if (L.length && !HQ.sure) {
      IB.saying = true;
      try { for (const d of L.filter((x) => !IB.sure.has(x.id) && !ibUnsent(x)).slice(0, 5)) if ((await hqRead(d.id)).ok) IB.sure.add(d.id); } finally { IB.saying = false; }
      if (document.hidden || IB.x || (IB.toast && !IB.toast.go)) return;
      L = ibListOn() ? [] : due().filter((d) => IB.sure.has(d.id) || ibUnsent(d));
    }
    if (!L.length) { if (IB.toast) ibHide(); ibDock(''); if (IB.foot) { IB.foot = false; ibFit(); } return; }
    const text = ibText(L), ids = L.map((d) => d.id); if (IB.toast && IB.toast.text === text && IB.toast.ids.join() === ids.join()) return;
    ibShow(text, { ids, go: true, short: L.length > 1 ? `${L.length} new` : `${lvName(L[0])} ${L[0].state === 'done' ? 'ready' : 'failed'}` });
  }
  // o.go: the message: a tap opens what it names, its ✕ closes it, it stays; else a short note, for o.ms, or o.hold: until the next one
  function ibShow(text, o = {}) {
    css(); let el = $('ibToast'); if (!el) { el = document.createElement('div'); el.id = 'ibToast'; el.className = 'ibtoast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.innerHTML = o.go ? `<div class="ibm"><button type="button" class="ibgo" onclick="BQ.ibToastGo()"><span class="l">${esc(text)}</span><span class="s">${esc(o.short || text)}</span><b>Open</b></button><button type="button" class="ibx" onclick="BQ.ibShut()" aria-label="Close this message" title="Close this message">✕</button></div>` : `<div class="ibnote">${esc(text)}</div>`;
    IB.toast = { ids: o.ids || [], text, go: !!o.go }; clearTimeout(IB.toastT); clearInterval(IB.placeT);
    IB.at = null; el.classList.add('show'); if (!o.go && !o.hold) IB.toastT = setTimeout(ibHide, o.ms || 4000);
    ibPlace(); IB.placeT = setInterval(ibPlace, 250);
  }
  const ibMsg = (t, o) => ibShow(t, { ms: 4000, ...(o || {}) });
  function ibHide() { const el = $('ibToast'); if (el) el.classList.remove('show'); clearTimeout(IB.toastT); clearInterval(IB.placeT); IB.toast = null; IB.at = null; ibSoon(); }
  // Where it stands (25 December 2026: it stays, so it covers nothing). First a free place beside the board (the side panel's
  // column, of BG Play or of the review page over it; over a panel, its whole width): clear of every button, field and row that
  // can be tapped, of the board and of all text; the lowest first, else as a short line in a corner of it. Where there is none (a text or a list
  // fills the screen): a strip of its own at the bottom (IB.dock 'strip'), and everything above it is as much shorter; on a
  // screen that lies on its side, the foot of the side panel ('side': the board keeps its height). It moves when something
  // comes under it, and gives the strip up once a place is free. A short note covers what it covers least, as before.
  const IB_TAP = 'button, a[href], input, select, textarea, summary, label, [onclick], #board, svg', IB_DOCKH = 48;
  function ibDock(how) {
    const f = $('rvFrame'); let fd = null; try { fd = f && !f.classList.contains('qx') ? f.contentDocument : null; } catch (e) { fd = null; }
    document.body.classList.toggle('ibdock', how === 'strip'); for (const d of [document, fd]) if (d && d.body) d.body.classList.toggle('ibfoot', how === 'side' && (d === fd || !fd));
    if (IB.dock === how) return; IB.dock = how; IB.sig = ''; const el = $('ibToast'); if (el) el.classList.toggle('dock', how === 'strip');
  }
  // what is on screen now: its root, the column, and the boxes of what may not be covered
  function ibRoot() {
    const f = $('rvFrame'), fd = !ibListOn() && f && !f.classList.contains('qx') ? f.contentDocument : null, top = (L) => [...document.querySelectorAll(L)].pop();
    const sheet = fd && fd.querySelector('.ov.open'), root = fd ? sheet || fd.querySelector('#posList.open') || fd.body : ibListOn() ? $('ibOv') : top('.bqod.open') || top('.bqov.open') || top('.pgov.open') || top('.ov.open') || $('app');
    return root ? { root, dy: fd ? f.getBoundingClientRect().top : 0, s: !sheet && root.querySelector('#side'), over: !!sheet || root.matches('.ov, .bqod') } : null;
  }
  // text: also every line of text, and a panel that scrolls as one box (what is in it moves under a finger); else the buttons,
  // fields and the board alone, as far as they are in view
  function ibBoxes(O, text) {
    const W = O.root.ownerDocument.defaultView, L = [], own = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    const walk = (e, c) => {
      const r = e.getBoundingClientRect(), b = [Math.max(r.left, c[0]), Math.max(r.top, c[1]), Math.min(r.right, c[2]), Math.min(r.bottom, c[3])], seen = b[2] > b[0] && b[3] > b[1];
      const tap = e !== O.root && e.matches(IB_TAP); if (seen && (tap || (text && own(e)))) L.push([b[0], b[1] + O.dy, b[2], b[3] + O.dy]);
      if (tap || !e.firstElementChild) return; const st = W.getComputedStyle(e); if (st.display === 'none' || st.visibility === 'hidden') return;
      if (st.overflowY !== 'visible') { if (!seen) return; if (text && e.scrollHeight > e.clientHeight + 1 && st.overflowY !== 'hidden') { L.push([b[0], b[1] + O.dy, b[2], b[3] + O.dy]); return; } c = b; }
      for (const k of e.children) walk(k, c);
    };
    walk(O.root, [-1e6, -1e6, 1e6, 1e6]);
    const ret = $('ibRet'); if (ret && ret.offsetHeight) for (const e of text ? ret.children : [ret]) if (e.tagName !== 'SPAN') { const r = e.getBoundingClientRect(); L.push([r.left, r.top, r.right, r.bottom]); }
    return L;
  }
  const ibSize = (el, w) => { el.style.width = w ? `${Math.round(w)}px` : 'max-content'; return [el.offsetWidth, el.offsetHeight]; };
  // a free place for the message, or null: { x, y, w, short }
  function ibFree(el, O) {
    if (O.over) return null;                              // (a sheet: beside it a tap closes it)
    const vw = innerWidth, vh = innerHeight, c = O.s ? O.s.getBoundingClientRect() : { left: 0, right: vw, top: 0, bottom: vh - O.dy }, L = ibBoxes(O, true), G = 4;
    const box = { l: Math.max(4, c.left), r: Math.min(vw - 4, c.right), t: Math.max(4, c.top + O.dy), b: Math.min(vh - 4, c.bottom + O.dy) }, clear = (x, y, w, h) => !L.some((r) => x < r[2] + G && x + w > r[0] - G && y < r[3] + G && y + h > r[1] - G);
    el.classList.remove('short'); let [w, h] = ibSize(el, Math.min(420, box.r - box.l)); const x0 = (box.l + box.r - w) / 2;
    if (IB.at && !IB.at.short && clear(IB.at.x, IB.at.y, w, h) && IB.at.w === w && IB.at.x === Math.round(x0) && IB.at.y + h <= box.b) return IB.at;
    for (let y = box.b - h; y >= box.t; y -= 4) if (clear(x0, y, w, h)) return { x: Math.round(x0), y: Math.round(y), w };
    el.classList.add('short'); [w, h] = ibSize(el, 0);
    if (IB.at && IB.at.short && !IB.at.ret && clear(IB.at.x, IB.at.y, w, h) && IB.at.y + h <= box.b) return IB.at;
    for (let y = box.b - h; y >= box.t; y -= 4) for (const x of [box.r - w, (box.l + box.r - w) / 2, box.l]) if (x >= box.l && clear(x, y, w, h)) return { x: Math.round(x), y: Math.round(y), short: true };
    const ret = $('ibRet'); if (ret && ret.offsetHeight) { const [a, , b] = [...ret.children].map((e) => e.getBoundingClientRect()), l = a.right, r = b ? b.left : vw - 4; if (r - l >= w + 2 * G) return { x: Math.round((l + r - w) / 2), y: Math.max(0, Math.round((ret.offsetHeight - h) / 2)), short: true, ret: true }; }
    return null;
  }
  // (the review page fits its panel again when the message has taken the foot of it, or given it back: rvFit)
  function ibPlace() { const was = IB.foot; ibPlace1(); IB.foot = IB.dock === 'side'; if (IB.foot !== was) ibFit(); }
  function ibFit() { const f = $('rvFrame'); try { if (f && !f.classList.contains('qx')) f.contentWindow.dispatchEvent(new Event('resize')); } catch (e) { /* the page is going */ } }
  function ibPlace1() {
    const el = $('ibToast'), T = IB.toast; if (!el || !T) return;
    const O = ibRoot(); if (!O) return;
    if (!T.go) return ibNoteAt(el, O);
    const vw = innerWidth, vh = innerHeight, sig = () => `${vw}x${vh}|${T.text}|${ibBoxes(O, true).map((r) => r.map(Math.round).join()).join(';')}`;
    if (IB.dock) {
      const k = sig(); if (k === IB.sig) return;
      // (looked for as the page stands, beside the strip: the strip given up and taken again would draw a review page anew)
      let at = ibFree(el, O); if (at) { ibDock(''); at = ibFree(el, O); } if (!at) { ibDocked(el, O); IB.sig = sig(); return; }
      IB.at = null; return ibPut(el, at);
    }
    const at = ibFree(el, O); if (at) return ibPut(el, at);
    IB.at = null; IB.movedAt = Date.now(); ibDocked(el, O); IB.sig = sig();
  }
  function ibPut(el, at) {
    const o = IB.at; el.classList.toggle('short', !!at.short); ibSize(el, at.short ? 0 : at.w); el.style.transform = `translate(${at.x}px, ${at.y}px)`; el.dataset.at = at.ret ? 'bar' : at.short ? 'short' : 'free';
    if (!o || o.x !== at.x || o.y !== at.y) IB.movedAt = Date.now(); IB.at = at;
  }
  function ibDocked(el, O) {
    const side = innerWidth > innerHeight && !!O.s && !O.over; ibDock(side ? 'side' : 'strip'); el.classList.remove('short'); el.dataset.at = side ? 'foot' : 'strip'; el.style.width = ''; el.style.transform = '';
    if (side) { const c = O.s.getBoundingClientRect(), [, h] = ibSize(el, c.width); el.style.transform = `translate(${Math.round(c.left)}px, ${Math.round(Math.min(innerHeight - h - 2, c.bottom + O.dy + 4))}px)`; }
  }
  // a short note: beside the board, where it covers least (the strip, while the message has it)
  function ibNoteAt(el, O) {
    if (IB.dock) return ibDocked(el, O);
    el.classList.remove('short'); el.dataset.at = 'note';
    const vw = innerWidth, vh = innerHeight, c = O.s ? O.s.getBoundingClientRect() : { left: 0, right: vw, top: 0, bottom: vh - O.dy }, box = { l: Math.max(4, c.left), r: Math.min(vw - 4, c.right), t: Math.max(4, c.top + O.dy), b: Math.min(vh - 6, c.bottom + O.dy) }, [w, h] = ibSize(el, Math.min(420, box.r - box.l)), x = Math.round((box.l + box.r - w) / 2);
    const L = ibBoxes(O, false).filter((r) => r[2] > x && r[0] < x + w), over = (y) => L.reduce((a, r) => a + Math.max(0, Math.min(y + h + 3, r[3]) - Math.max(y - 3, r[1])) * Math.max(0, Math.min(x + w, r[2]) - Math.max(x, r[0])), 0);
    if (IB.at && IB.at.x === x && IB.at.y + h <= box.b + 1 && !over(IB.at.y)) return;
    let best = null; for (let y = box.b - h - 4; y >= box.t; y -= 5) { const o = over(y); if (!best || o < best.o) best = { o, y }; if (!o) break; }
    const y = Math.round(best ? best.y : box.t); IB.at = { x, y }; el.style.transform = `translate(${x}px, ${y}px)`;
  }
  // (a tap meant for what stood there a moment before is not the message's)
  const ibEarly = () => Date.now() - (IB.movedAt || 0) < 350;
  function ibShut() { const T = IB.toast; if (!T || !T.go || ibEarly()) return; ibShutIds(T.ids); ibHide(); }
  function ibToastGo() {
    const T = IB.toast; if (!T || !T.go || ibEarly()) return; const ids = T.ids; ibHide();
    const L = ids.map((id) => HQ.m.get(id)).filter((d) => d && ibNew(d));
    if (L.length === 1 && L[0].state === 'done') return ibGo(L[0].id).then((ok) => { if (!ok && IB.bad.has(L[0].id)) { ibShutIds(ids); if (!ibListOn()) ibOpen(true); } });          // (not now: the note says why, and the message comes back)
    ibShutIds(ids); ibOpen();
  }
  // ---- the list
  function ibOpen(keep) {
    if (!ibOn()) return;
    css(); let el = $('ibOv');
    if (!el) { el = document.createElement('div'); el.id = 'ibOv'; el.className = 'bqov'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Explanations'); el.innerHTML = `<div class="bqhead"><div class="title">Explanations</div>${btn('Done', 'BQ.ibClose()', 'primary').replace('<button', '<button id="ibDone"')}</div><div class="bqbody" id="ibBody"></div>`; document.body.appendChild(el); }
    if (S.ui.menu && S.ui.menu !== 'scoring') closeMenu();
    if (!keep) ibHide();
    el.classList.add('open'); IB.listKey = ''; ibList(); $('ibBody').scrollTop = 0; $('ibDone').focus({ preventScroll: true });
    clearInterval(IB.list); IB.list = setInterval(ibList, 1000);
    ibSoon();
  }
  function ibClose() { clearInterval(IB.list); IB.list = 0; const el = $('ibOv'); if (el) el.classList.remove('open'); ibSoon(); }
  function ibKey(ev) { if (!ibListOn()) return false; if (ev.key === 'Escape') { ev.preventDefault(); ibClose(); } return true; }
  const ibSecs = (d) => { const S1 = H1s.get(d.id); return S1 && S1.took ? h1Secs(S1) : Math.max(0, Math.round((Date.now() - (Date.parse((d.took || {}).at) || Date.now())) / 1000)); };
  const ibFor = (s) => (s < 120 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`);
  const ibQuiet = (d) => d.state === 'run' && !hqAlive(d);
  // its state in words (h1Line's, as the card says it)
  function ibLine(d) {
    const nm = h1Name((d.took && d.took.dev) || d.to, d.toName);
    if (d.level === 'quick') return qkLine(d);
    if (ibUnsent(d)) return h1Line(H1s.get(d.id));
    if (d.state === 'wait') return h1Line(h1Mk(d));
    if (d.state === 'run' && d.hold && !ibQuiet(d)) return h1Line({ ...h1Mk(d), took: d.took });
    if (d.state === 'run') return ibQuiet(d) ? h1Line({ ...h1Mk(d), quiet: true }) : `Writing on ${nm}, ${ibFor(ibSecs(d))}`;
    if (d.state === 'failed') return h1Line({ ...h1Mk(d), fail: d.err || 'failed' }).replace(/^a computer/, 'A computer');
    if (d.state === 'cancelled') return 'Cancelled';
    if (d.state === 'here') return 'Taken back from the queue and written on the device itself';
    return `Ready, written on ${nm}`;
  }
  const ibWhen = (at) => { const t = new Date(at); return isNaN(t) ? '' : t.toDateString() === new Date().toDateString() ? hhmm(t) : `${t.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${hhmm(t)}`; };
  function ibList() {
    const el = $('ibBody'); if (!el || !ibListOn()) return;
    const m = ibMem(), J = ibJobs().sort((a, b) => hqOrder(b, a)), nNew = J.filter((d) => ibNew(d, m)).length, L = {};
    const b = (label, fn, d, cls = '') => btn(label, `BQ.${fn}(${esc(JSON.stringify(d.id))})`, cls).replace('<button', `<button data-ib="${fn}"`);
    let h = nNew >= 2 ? `<div class="row" style="margin-bottom:8px">${btn('Mark all as opened', 'BQ.ibAll()').replace('<button', '<button id="ibAll"')}</div>` : '';
    { const w = J.filter((d) => clOf(d)); if (w.length) h += `<div class="row" id="ibWait" style="margin-bottom:8px;align-items:center"><span style="flex:1">${xCap(clSays(w.some((d) => clOf(d) === 'usage') ? 'usage' : 'busy'))}: ${plural(w.length, 'request')} waiting.</span>${btn('Try now', 'BQ.clTry()').replace('<button', '<button id="ibTry"')}</div>`; }
    if (!J.length) h += '<p id="ibNone">Nothing here yet. The Medium and High explanations you ask for on your phone are listed here.</p>';
    for (const d of J) {
      const isNew = ibNew(d, m), bad = d.state === 'failed' || ibUnsent(d), kept = d.state === 'here' && !!ibKept(d);
      const bs = d.level === 'quick' ? (d.state === 'wait' ? b('Cancel', 'qkCancel', d) + b('Make it a High', 'qkHigh', d) : d.state === 'failed' ? b('Retry', 'qkRetry', d, isNew ? 'primary' : '') + (isNew ? b('Dismiss', 'ibDismiss', d) : '') : d.state === 'done' ? b('Open', 'ibGo', d, isNew ? 'primary' : '') + (isNew && IB.bad.has(d.id) ? b('Dismiss', 'ibDismiss', d) : '') : '') : ibUnsent(d) ? b('Retry', 'ibRetry', d, 'primary') + b('Write it here', 'ibHere', d) : hqOpen(d) ? b('Cancel', 'ibCancel', d) + (ibQuiet(d) ? b('Write it here', 'ibHere', d) : '')
        : bad ? b('Retry', 'ibRetry', d, isNew ? 'primary' : '') + b('Write it here', 'ibHere', d) + (isNew ? b('Dismiss', 'ibDismiss', d) : '')
        : d.state === 'done' || kept ? b('Open', 'ibGo', d, isNew ? 'primary' : '') + (isNew && IB.bad.has(d.id) ? b('Dismiss', 'ibDismiss', d) : '') : '';
      L[d.id] = `${ibLine(d)} · asked ${ibWhen(d.at)}`;
      h += `<div class="ibrow${isNew ? ' new' : ''}" data-id="${esc(d.id)}" data-state="${ibUnsent(d) ? 'unsent' : d.state}"><div class="ibt"><div class="ibtt">${isNew ? '<span class="ibtag">New</span>' : ''}<b>${lvName(d)}</b> · ${esc(d.title || '')}</div><div class="ibs${d.state === 'run' && !ibQuiet(d) && !d.hold ? ' run' : bad ? ' bad' : ''}"></div></div>${bs ? `<div class="ibb">${bs}</div>` : ''}</div>`;
    }
    if (J.length) h += `<p class="small muted">The newest ${HQ_KEEP} finished ones stay in this list; the explanations themselves are kept with their positions.</p>`;
    // (drawn again only when a job or a button changed: a second more never replaces a button under the finger)
    const y = el.scrollTop, all = h !== IB.listKey; if (all) { IB.listKey = h; el.innerHTML = h; }
    for (const r of el.querySelectorAll('.ibrow')) { const s = r.querySelector('.ibs'), t = L[r.dataset.id]; if (s && s.textContent !== t) s.textContent = t; }
    if (all) el.scrollTop = y;
  }
  function ibAll() { for (const d of ibFresh()) ibSee(d); ibList(); }
  function ibDismiss(id) { ibSee(HQ.m.get(id)); ibList(); }
  function ibCancel(id) { const d = HQ.m.get(id); if (!d || !hqOpen(d)) return; const S1 = H1s.get(id) || h1Mk(d); return Promise.resolve(h1Cancel(S1)).then(() => { ibList(); ibSoon(); }); }
  // an open job of the same decision, from any device
  const ibTwin = (d) => ibJobs().find((x) => x.id !== d.id && hqWork(x) && !ibUnsent(x) && jkey(x) === jkey(d));
  function ibRetry(id, sure) {
    const d = HQ.m.get(id); if (!d) return;
    if (paOldHere()) return ibMsg('A newer version of BG Play is out: reload this page first');
    if (ibTwin(d)) { ibSee(d); ibMsg('It is in the queue again already'); return ibList(); }
    if (isPos(d) && !sure) return posGetF(d.ref).then((a) => { if (a.ok && !a.d) { ibSee(d); ibMsg('That position was deleted, with its explanations'); return ibList(); } return ibRetry(id, true); });
    if (route('explain').to === 'here') return ibHere(id, true);          // (no computer to take it: opened, and written here)
    const un = ibUnsent(d);
    if (!h1Retry(H1s.get(id) || h1Mk(d))) return ibMsg('It could not be sent again: its position is no longer in the quiz');
    if (un) HQ.m.delete(id);                            // (it never reached the store: the new one stands for it)
    ibSee(d); ibList();
  }
  // ---- opening one
  // why a decision can't be opened now, in words; '' when it can. The guards of Full reviews and the Blunder Quiz during a
  // game, and nothing being written on screen is ever lost by it. card: on the quiz's board; d: the job (a position's goes to
  // "Analyze a position", also while that is open)
  function ibBlock(card, d) {
    const gm = realGame(), H = ibPage(), a = H ? ibAt(H) : null;
    const pp = !!(window.BGP_RV && BGP_RV.pos);
    if (pp) { const p = posNow(); if (!p || p.run) return 'One moment: something is being worked out or written on this screen'; if (isPos(d)) return ''; }
    if (busy) return 'One moment: Open Sage is moving';
    if (!Q.open && !H && !pp && gm && gm.phase !== 'over' && !atHome() && gm.onRoll !== 'me') return gm.phase === 'offer' || gm.phase === 'resign' ? 'Answer Open Sage first' : 'One moment: Open Sage is moving';
    if ((Q.cur && Q.cur.xrun) || (a && a.run)) return 'One moment: an explanation is being written on this screen';
    if (a && a.ro) return 'One moment: a rollout is running on this screen';
    if (RVJOB) return 'One moment: a game is being scored';
    if ((PA.run && !bgAny()) || (card && $('bqPaRun') && $('bqPaRun').classList.contains('open'))) return 'One moment: finish with the Proactive Analysis window first';
    if ($('rvFrameBg') && !bgAny() && !card) return 'One moment: this device is writing an analysis';
    if (!card && !ENG.weights) return 'The engine is still loading';
    return '';
  }
  // the job's analysis as the store has it, when this copy lacks it
  async function ibDoc(d) { if (d.state !== 'done' || ibKept(d) || !d.ref) return; const k = await paGetF(d.ref); if (k.ok && k.d && k.d.v === 1) Q.xd.set(d.ref, k.d); }
  const ibRec = (one) => /^[pd]-(.+)-(\d+)([MRDTPB])$/.exec(String(one));
  const ibIsCard = (d) => d.where !== 'review' && (!!d.cmp || !/^d-/.test(d.one));
  // how: 'kept' (its analysis), 'here' (to be written here next). Resolves to true once it is on screen.
  async function ibGo(id, how = 'kept') {
    if (IB.going) return false;
    const d = HQ.m.get(id); if (!d) { ibOpen(); ibMsg('That explanation is no longer in the list'); return false; }
    const card = ibIsCard(d), no = () => { const w = ibBlock(card, d); if (w) ibMsg(w); return !!w; };
    if (no()) return false;
    IB.going = true; const R0 = IB.ret; if (!R0) IB.ret = { ...ibWhere(), fresh: true };          // (where Return leads: what is on screen now)
    let done = false;
    try {
      await ibDoc(d);
      let q = null, ok = false, at = null;
      if (isPos(d)) {
        at = await posGetF(d.ref);
        if (!at.d) { if (at.ok) { ibSee(d); ibList(); } ibMsg(at.ok ? 'That position was deleted, with its explanations' : 'It could not be opened now: try it again in a moment'); return false; }
      }
      if (card) {
        q = questions().find((x) => x.id === d.one) || null; const m = ibRec(d.one);
        if (!q && m && PG.need) { await PG.need([m[1]]); Q.qcache = null; q = questions().find((x) => x.id === d.one) || null; }
      }
      if (no()) return false;
      if (at) { ok = await ibPos(d, at.d); if (!ok) { ibMsg('It could not be opened now: try it again in a moment'); return false; } }
      if (q) ok = ibCard(q, d);
      if (!ok) { if (ibBlock(false)) { ibMsg(ibBlock(false)); return false; } ok = await ibReview(d, how); }
      if (!ok) { IB.bad.add(d.id); ibList(); ibMsg('Its position can\'t be shown: the game is no longer in your Progress'); return false; }
      ibClose(); ibHide(); if (how === 'kept') ibSee(d);
      done = true; IB.ret.fresh = false; IB.ret.page = $('rvFrame') ? window.BGP_RV : null; return true;
    } finally { IB.going = false; if (!done && (!R0 || !(Q.cur && Q.cur.look) && !$('rvFrame'))) IB.ret = null; ibRetDraw(); }
  }
  // ---- Return (25 December 2026, the user's request: "a return button ... back to what I was doing in the tile")
  // One bar at the top of the screen, the same over an explanation on the quiz's board, in a review and in "Analyze a position": it
  // stands above the page, which is drawn under it, so it is in view however far the text is scrolled. It says where it leads:
  // what the first of the explanations opened one after another covered. IB.ret { to (the words), page (the review page it was
  // opened in, if any), was (the user's own review gone to another decision of it: its page.back), side (the panel's scroll), menu }. The user's own review or position that made room waits as it stands
  // (app.js reviewAside).
  function ibWhere() {
    const on = (id) => { const el = $(id); return !!(el && el.classList.contains('open')); }, g = realGame();
    const to = posPage() ? 'to your position' : ibPage() ? 'to the review' : MQ.open || on('bqOv') || on('bqOd') || on('bqPa') || on('bqXs') ? 'to the quiz' : on('progOv') ? 'to Progress' : Q.open ? 'to the quiz' : g && !atHome() ? 'to your game' : 'home';
    return { to, page: null, was: false, side: $('side') ? $('side').scrollTop : 0, menu: ['main', 'saved', 'match'].includes(S.ui.menu) ? S.ui.menu : '' };
  }
  // what is open over the board, closed for the card and opened again as it was (its text, its scrolling), without being made anew
  const IB_OVER = ['progOv', 'bqOv', 'bqOd', 'bqPa', 'bqXs', 'bqMq'];
  function ibAway() {
    const L = []; for (const id of IB_OVER) { const el = $(id); if (el && el.classList.contains('open')) { L.push({ el, y: [el, ...el.querySelectorAll('*')].filter((e) => e.scrollTop > 0).map((e) => [e, e.scrollTop]) }); el.classList.remove('open'); } }
    const mq = !!MQ.open; if (mq) { MQ.open = false; clearInterval(MQ.ptick); MQ.ptick = 0; }
    return { L, mq };
  }
  function ibAwayBack(A) {
    if (!A) return;
    for (const x of A.L) { x.el.classList.add('open'); for (const [e, y] of x.y) if (e.isConnected) e.scrollTop = y; }
    if (A.L.some((x) => x.el.id === 'progOv')) PG.open();
    if (A.mq) { MQ.open = true; if (!MQ.ptick) MQ.ptick = setInterval(() => { if (MQ.run || MH.run || (MQ.doc && MQ.doc.state === 'making')) mqPaint(); }, 1000); mqPaint(); }
  }
  const IB_RETH = 48;
  function ibRetDraw() {
    // (not over a review opened the ordinary way from the card, "Review the game": its own ✕ leads back to the card)
    const R = IB.ret, X = window.BGP_RV, own = !!($('rvFrame') && X && !X.qx && R && R.page !== X), on = !!R && !IB.going && !own, was = document.body.classList.contains('ibret'); let el = $('ibRet');
    if (on && !el) { css(); el = document.createElement('div'); el.id = 'ibRet'; document.body.appendChild(el); }
    if (on) { const h = btn(`‹ Return ${R.to}`, 'BQ.ibBack()', 'primary').replace('<button', '<button id="ibBack"') + '<span></span>' + ibBtn('game'); if (el.dataset.h !== h) { el.dataset.h = h; el.innerHTML = h; } }
    if (on !== was) document.body.classList.toggle('ibret', on);
    const C = Q.cur; document.body.classList.toggle('iblook', on && !!(C && C.look && C.xv));
    ibFrame(X, true);
  }
  // the review page under the bar has no ✕ of its own, nor a second Explanations button
  function ibFrame(rv, drawn) {
    const f = $('rvFrame'); try { if (f && rv && !rv.qx && rv === window.BGP_RV) f.contentDocument.body.classList.toggle('ret', !!IB.ret && (IB.going || IB.ret.page === rv)); } catch (e) { /* the page is going */ }
    if (!drawn && IB.ret && !IB.going) ibRetDraw();
  }
  // The page on screen makes room for another: the user's own waits as it stands, one opened since the first explanation is
  // closed. true when there was one
  function ibRoom(stay) {
    const X = window.BGP_RV, f = $('rvFrame'), R = IB.ret; if (!f || !X || X.qx) return false;
    if (!(R && (R.fresh || (R.was && R.page === X)) && reviewAside(stay))) { try { if (X.pos && X.pos.page.end) X.pos.page.end(); } catch (e) { /* closing all the same */ } closeReview(stay); }
    return true;
  }
  // The bar's button: the page closed as by its own ✕ (rvClosed goes on from there), or the card
  function ibReturn() {
    const R = IB.ret, X = window.BGP_RV, f = $('rvFrame'); if (!R || IB.going) return;
    if (f && X && !X.qx) {
      if (R.was && R.page === X) { IB.ret = null; X.ib.page.back(); ibRetDraw(); return ibSoon(); }
      R.page = X; const p = X.pos ? X.pos.page : X.ib && X.ib.page; if (p && p.close) return p.close();
      closeReview();
    }
    ibDone();
  }
  // the user's review page closed (app.js pfClosed). gone: a game from a position begins under it, and nothing is given back
  function ibRvClosed(gone, rv) {
    if (gone) ibRetDraw();
    else if (IB.ret && IB.ret.page === rv) ibDone(); else if (IB.ret) ibRetDraw();
    ibSoon();
  }
  // nothing is given back: a game from a position begins (app.js pfClosed); the quiz, if it was open, is left
  function ibLeave() {
    IB.ret = null; IB.back = null; reviewAsideDrop(); if (!Q.open) return;
    xCancel(); Q.open = false; S.game = Q.stash; Q.stash = null; Q.cur = null; S.ui.view = null; for (const id of IB_OVER) { const el = $(id); if (el) el.classList.remove('open'); }
  }
  // what the explanation covered, as it was
  function ibDone() {
    const R = IB.ret, b = IB.back, C = Q.cur; IB.ret = null;
    if (C && C.look) { if ($('rvFrame')) closeReview(); ibCardOff(b); }
    const back = reviewBack(); if (back && R && R.was) try { window.BGP_RV.ib.page.back(); } catch (e) { /* where it is */ }
    ibRetDraw(); if (!R) return;
    if (!back && $('side')) $('side').scrollTop = R.side;
    if (R.menu && !back && !S.ui.menu) openMenu(R.menu);
  }
  // the card gives the board back; b: what it covered (IB.back)
  function ibCardOff(b) {
      const C = Q.cur; IB.back = null; xCancel(); if (C.look.link) { ibLinkTimes(true); ibLinkLook(null); }
      if (b && b.on) {
        Q.cur = b.cur; S.game = b.game; S.ui.view = b.view; const D = Q.cur;
        if (D && D.busy) { D.busy = false; D.pending = null; }
        if (D && D.q && !D.res) warm(D);
        if (D && D.rd && !rdAsk(D) && D.state === 'ask' && S.game.phase === 'quiz') setBoard(D.q, D.P);      // (its reading was graded meanwhile)
        renderAll(); paint();
      } else { Q.cur = null; if (b) S.ui.view = null; exit(); if (b && b.view) { S.ui.view = b.view; renderAll(); } }
      ibAwayBack(b && b.away);
  }
  // the quiz's board taken for a card that is only looked at; what it covers comes back with ibBack
  function ibEnter() {
    if (!Q.F) loadLocal();
    css(); const new1 = !(Q.open && Q.cur && Q.cur.look && IB.back), was = Q.open;
    if (new1) IB.back = { on: was, cur: Q.cur, game: S.game, view: S.ui.view, away: ibAway() };
    if (!Q.open) { Q.stash = S.game; Q.open = true; driveToken++; }
    ibRoom();                                          // (Q.open first: the game under it stays where it is)
    closeMenu(); mhYield();
  }
  // The card in its answered state with the kept analysis showing. Nothing of it is recorded: no answer, no round, no day.
  function ibCard(q, d) {
    let P; try { P = setup(q); } catch (e) { return false; }
    if (Q.cur && Q.cur.look && Q.cur.look.link) { ibLinkTimes(true); ibLinkLook(null); }
    ibEnter();
    const C = Q.cur = { q, P, base: baseOf(q, P), tries: [], state: 'shown', revealed: true, busy: false, sel: d.cmp || null, xv: true, xauto: true, xjob: true, xview: d.cmp ? 'mine' : 'game', look: { id: d.id, cmp: d.cmp || '' } };
    setBoard(q, P);
    if (q.k === 'M') { C.sel = d.cmp || q.p; S.ui.view = { board: P.board.slice(), arrows: [], dice: { roll: P.dice, mine: true } }; }
    warm(C); renderAll(); xScroll();
    Promise.all([xLoadFile(), xGetP(q), xGetAlt(q), ansLoad(q), ...(d.cmp ? [xGetP(q, xid(q, d.cmp))] : [])]).then(() => { if (Q.cur !== C) return; paint(); if (d.ask) setTimeout(() => { const el = $(`bqA-${d.id}`); if (el) el.scrollIntoView({ block: 'start' }); }, 80); });
    ibRank(C);
    return true;
  }
  // its ranking or cube, from the engine (as reveal gets it; it comes when it comes: the analysis is there at once)
  async function ibRank(C) {
    if (C.res || C.ranking || !C.look) return;
    const q = C.q; if (q.k !== 'M' && q.ro && q.eq) { C.res = roCube(C, q.k); return paint(); }
    if (ENG.state !== 'ready') return;                 // (restarted() asks again)
    const pl = q.k === 'M' ? playOf(C.P, q.p) : null, dec = q.k === 'M' ? { ...C.base, after: pl ? pl.board : C.P.board, played: q.p } : { ...C.base, k: q.k };
    if (q.k === 'M') hidden(dec, '_rk', C.base._rk); else hidden(dec, '_c', C.base._c);
    C.ranking = true; let r = null; try { r = await analyzeDecision(dec, 'hi'); } catch (e) { r = null; }
    C.ranking = false; if (Q.cur !== C || !r || r.err) return;
    const put = drHold($('side')); C.res = r; if (q.k === 'M') showPlays(null); paint(); if (put) put($('side'));
  }
  function ibSide(C) {
    const q = C.q, P = C.P, M = q.k === 'M', opp = xOpp(q);
    let h = '<div class="score">From your list: nothing here counts in the Blunder Quiz.</div>';
    if (ENG.state !== 'ready' && !C.xrun) h += `<div class="card"><div class="muted">${esc(ENG.msg || 'Loading the engine…')}</div></div>`;
    h += `<div class="card bq"><div class="status">${M ? `You rolled ${P.dice[0]}-${P.dice[1]}` : P.take ? `${esc(opp)} ${P.cube.owner ? 'redoubled' : 'doubled'} to ${P.cube.value * 2}` : `Your turn: ${P.cube.owner ? 'redouble' : 'double'} or roll`}</div><div class="small muted">${gameLine(q, P)}</div>`;
    h += C.res ? (M ? ranking(C) : cubeTable(C)) : `<div class="small muted">The engine is working out ${M ? 'the plays' : 'the cube'}…</div>`;
    h += `<div class="small">In the game: ${esc(q.p)} (${costTxt(q.c)}). ${q.pt ? `Position: ${esc(typeName(q.pt))}. ` : ''}Theme: ${esc(themeName(themeOf(q)))}${q.ls ? ` (${esc(q.ls)})` : ''}.</div>`;
    h += `<div class="row">${btn(C.xv ? 'Hide explanation' : 'Explain', 'BQ.explain()', C.xv ? '' : 'bqxbtn')}</div></div>`;
    return h + (C.xv ? xHtml(C) : '');
  }
  // ---- a position's: "Analyze a position" at it, its explanation showing
  async function ibPos(d, doc) {
    let p = posPage(); const mine = !!p && IB.ret.page === window.BGP_RV;       // (opened from the list too: gone on in it)
    ibLinkOff(); if (!mine) { const had = ibRoom(true); await openPositions(); p = posPage(); if (!p) { if (!reviewBack() && had) poolBack(true); return false; } }
    return p.go({ doc, sel: d.pos.sel, job: d.id }) === true;
  }
  // ---- a review's: its game's review at the decision, Explain open; else a review of that decision alone, from the job
  async function ibReview(d, how) {
    const m = ibRec(d.one); if (!m) return false;
    const [, rec, t, k] = m, H = ibPage(), sel = d.cmp || d.view || d.ask ? { cmp: d.cmp || '', cmpB: d.cmpB || null, view: d.view || '', ask: d.ask ? d.id : '' } : null, o = { how, job: d.id, ...(sel ? { sel } : {}) };
    if (H) { const g = Object.keys(H.recs || {}).find((x) => H.recs[x] === rec); if (g != null) { const own = IB.ret.fresh; try { if (H.page.go(`${g}:${t}:${k}`, how, own, sel) === true) { if (own) IB.ret.was = true; return true; } } catch (e) { /* another page for it */ } } }
    const S0 = PG._state && PG._state.docs; if (!(S0 && S0.has(rec)) && PG.need && !(d.item && d.item.pf)) await PG.need([rec]);
    if (ibBlock(false)) return false;
    ibLinkOff(); const had = ibRoom(true); let ok = await PG.review(rec, `${t}:${k}`, o) === true;
    const it0 = d.item;
    if (!ok && it0) {
      const g = String(it0.id || '').split(':')[0] || '1', id = `${g}:${t}:${k}`, c = it0.cost, who = it0.who === 'me' ? 'You' : it0.opp || 'Open Sage';
      const it = { ...it0, id, base: `Turn ${t} · ${it0.dice ? `${who} rolled ${it0.dice[0]}-${it0.dice[1]}: ${(it0.played || {}).name || ''}` : `${who}: ${String(d.title || '').split(' · ')[0]}`}`, costTxt: c == null ? null : costTxt(c), tier: c == null ? null : r3(c) < 0.0005 ? 'best' : r3(c) >= BLUN ? 'blunder' : r3(c) >= OK ? 'error' : 'small', err: !!it0.err, blunder: !!it0.err && r3(+c || 0) >= BLUN };
      it.label = it.base + (it.costTxt ? ` · ${it.costTxt}` : ''); delete it.opp;
      await showReview([it], `Review: one decision vs ${it0.opp || 'Open Sage'}`, id, it0.opp || 'Open Sage', null, { [g]: rec }, false, o); ok = true;
    }
    ok = ok && !!$('rvFrame');
    if (!ok && !reviewBack() && had) poolBack(true);
    return ok;
  }
  // ---- Write it here, from the list, on whatever device: the decision opened, then the job taken back and written
  async function ibHere(id, no) {          // (no: Retry with no computer to take it)
    const d = HQ.m.get(id); if (!d || IB.going) return;
    const claude = await Promise.resolve().then(() => window.claude && window.claude.use && window.claude.use('sample')).then((x) => !!x, () => false);
    if (!claude) return ibMsg('It can\'t be written here: Claude can\'t be reached from this device');
    if (ENG.state === 'error' || !ENG.weights) return ibMsg('It can\'t be written here yet: the engine is not ready on this device');
    if (ibTwin(d)) { ibSee(d); return ibMsg('It is in the queue again already'); }
    let S1 = H1s.get(id); if (!S1) { S1 = h1Mk(d); if (d.state === 'failed') S1.fail = d.err || 'failed'; else S1.quiet = true; H1X.delete(id); H1s.set(id, S1); }
    if (!(await ibGo(id, 'here'))) return;
    const T0 = Date.now(), H = ibPage() || posPage(), C = Q.cur; if (H || ENG.state !== 'ready') ibMsg('Getting ready to write it here…', { hold: true });
    const still = () => H1s.get(id) === S1 && (H ? (ibPage() || posPage()) === H : Q.cur === C);
    while (still() && Date.now() - T0 < 120000 && !(h1Host(S1) && (H || ENG.state === 'ready'))) await new Promise((r) => later(r, 300));
    if (IB.toast && !IB.toast.ids.length) ibHide();
    if (!still()) return;
    if (!h1Host(S1)) return ibMsg('It can\'t be written here now: the engine did not get ready');
    return h1ToHere(S1, no);
  }
  // ---- #x-<job id>, a notification's link
  // (25 December 2026) First the reader (ibLinkFirst): the text, the board with the play marked and the Return bar from two reads,
  // the job and its text, before the collections, the records and the engine, which a cold start gives way for until the text
  // is on screen (app.js boot; at most LINK_FIRST). A job from a quiz card has no board in it: its game's record is read beside
  // the text. It is the quiz's board and a card on it, nothing counted, as ibCard; the ranking comes in under the text, so nothing
  // moves; "Open the full page" (the review, the quiz card or the position) once that can open: only a tap goes there. A job
  // that is not ready, or lacks one of these: ibLink, as before: as a tap in the list, once the database, the records and the engine
  // are there.
  // C.look.link { d (the job), k (its text), bot (the other side's decision: the board turned), full, t0, t { text, rank, full } in
  // ms since the link was opened }: written once into `timing` (tile 'bgplay-link', the field link).
  const LINK_FIRST = 6000;
  function ibLinkFirst(id, dbP) {
    if (TARGET !== 'tile' || IB.x === id) return null;
    IB.x = id; const cold = !Q.db, t0 = cold ? 0 : performance.now(), mine = () => IB.x === id;
    ibShow('Opening…', { hold: true });
    // (a database that never answers: ibLink says so in the end)
    const p = Promise.race([ibLinkRead(id, dbP, mine), new Promise((r) => setTimeout(r, IB_WAIT / 3))]).catch(() => null).then((r) => { if (!mine()) return; IB.x = ''; let ok = false; try { ok = !!r && ibReader(r, { cold, t0 }); } catch (e) { Q.err = 'The link: ' + ((e && e.message) || e); if (Q.cur && Q.cur.look && Q.cur.look.link) ibDone(); } if (!ok) ibLink(id, true); });
    return Promise.race([p, new Promise((r) => setTimeout(r, LINK_FIRST))]);
  }
  async function ibLinkRead(id, dbP, mine) {
    const db = await dbP; if (!db || !mine()) return null;
    const get = (path) => db.doc(path).get().then((s) => (snapOld(s) ? null : snapDoc(s))), d = hqDoc(await get('qexp/_hq-' + id));
    if (!d || d.state !== 'done' || d.level === 'quick' || !d.ref || !mine()) return null; hqSee(d, true);
    const m = ibRec(d.one), rec = !isPos(d) && !d.item && m && !questions().some((q) => q.id === d.one);
    const [k, r] = await Promise.all([get(isPos(d) ? 'pos/' + d.ref : 'qexp/' + d.ref), rec ? get('progress/' + m[1]) : null]); if (!k) return null;
    if (isPos(d)) { const e = [k.deep, ...Object.values(k.ans || {})].find((x) => x && x.md && x.h1 === d.id) || (k.deep && k.deep.sel === d.pos.sel ? k.deep : null); return e && k.xgid ? { d, k: { ...e, kind: 'deeper' }, pos: k } : null; }
    if (d.view) return null;                          // (the cube before a roll: the review itself shows it)
    const ans = d.ask ? ansAs(k, d.id) && { ...ansBy(k, d.id), kind: 'deeper' } : null; if (d.ask && !ans) return null;
    if (!ans && (k.v !== 1 || !k.md || k.kind !== 'deeper' || !(k.h1 === d.id || String(k.at || '') >= String(d.at)))) return null;
    let q = questions().find((x) => x.id === d.one) || null; const dec = r && r.v === 1 && Array.isArray(r.decs) ? r.decs.find((x) => x.x && `${x.t}${x.k}` === `${m[2]}${m[3]}`) : null;
    if (!q && dec) q = { ...recQ(r, dec), id: d.one }; if (!q && d.item) q = xItemQ(d.one, d.item, d.item.opp);
    return q ? (ans ? { d, k: ans, doc: k, q } : { d, k, q }) : null;
  }
  function ibReader(r, o) {
    const d = r.d, D = r.pos; if (ibBlock(true, d) && !(o.cold && !busy && !$('rvFrame'))) return false;
    let q = r.q, P; try {
      if (D) q = { id: d.one, src: 'pos', rec: null, at: D.at, opp: '', g: 1, t: 0, k: D.dice ? 'M' : 'R', x: String(D.xgid), p: d.pos.sel || '', b: '', c: 0, top: null, eq: null };
      P = setup(q);
    } catch (e) { return false; }
    if (!IB.ret) IB.ret = ibWhere(); ibEnter(); if (!D) Q.xd.set(d.ref, r.doc || r.k);
    const L = { d, k: r.k, pos: D || null, bot: !!(!D && q.it && q.it.who === 'bot' && !P.take), full: false, cold: !!o.cold, t0: o.t0, t: {}, done: false };
    const C = Q.cur = { q, P, base: baseOf(q, P), tries: [], state: 'shown', revealed: true, busy: false, sel: d.cmp || q.p || null, xv: true, look: { id: d.id, cmp: d.cmp || '', link: L, kept: !!D } };
    if (D) { C.res = ibKeptRes(D, C); ibLinkLook(D.view || {}); }
    setBoard(q, P); ibRdBoard(C); $('side').scrollTop = 0; ibHide(); ibUnhash(); ibSee(d); ibRetDraw(); renderAll();
    ibRank(C); requestAnimationFrame(() => setTimeout(() => { ibLinkMark(C, 'text'); ibRdFill(C); }, 0)); L.tm = setInterval(() => (Q.cur === C ? ibRdFill(C) : clearInterval(L.tm)), 400);
    return true;
  }
  // a position's ranking as it is kept, in the shape of the engine's
  function ibKeptRes(D, C) {
    const k = D.rank; if (!k) return null; const note = `Kept with this position: ${k.ro ? `rolled out (${k.ro.label})` : k.book ? 'the XG opening book' : `Open Sage ${k.lv > 4 ? 4 : k.lv}-ply`}.`;
    if (C.q.k === 'M') return { cands: (k.rows || []).map((r) => ({ name: r.n, e: -(+r.err || 0) })), note };
    const L = (k.ro && k.ro.L) || k.l4 || k.l3 || k.l2 || k.l1; if (!L) return null; const [nd, dt, dp] = String(L).split(' ').map(Number), dbl = Math.min(dt, dp);
    return { nd, dt, dp, best: dbl > nd + 1e-9 ? 'Double' : 'No double', note };
  }
  // the checkers in the colours the text names them by: a position keeps its own (a photo's too)
  function ibLinkLook(v) {
    const b = document.body, K = ['me', 'opp'], P = v && v.pal && v.pal.light && v.pal.dark ? v.pal : null, hex = (c) => /^#[0-9a-f]{6}$/i.test((c && c.fill) || '');
    b.classList.toggle('swapc', v && 'swap' in v ? !!v.swap : !!S.set.swapColour); for (const k of K) for (const x of ['', '-edge', '-ink']) b.style.removeProperty(`--${k}${x}`);
    SCHEME.photo(P);                                // (28 December 2026) and the board of the photo it was read from
    if (P && hex(P.light) && hex(P.dark)) K.forEach((k, i) => { const c = (i === 0) === !v.swap ? P.dark : P.light, n = parseInt(c.fill.slice(1), 16), lum = (0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255)) / 255; b.style.setProperty(`--${k}`, c.fill); b.style.setProperty(`--${k}-edge`, lum > 0.6 ? '#6f6c63' : '#1e1e1e'); b.style.setProperty(`--${k}-ink`, lum > 0.6 ? '#222' : '#fff'); });
  }
  // The board: the position with the play marked (the row picked in the ranking, else the one explained) and the best one
  function ibRdBoard(C) {
    const L = C.look.link, q = C.q, P = C.P, who = L.bot ? 'bot' : 'me', turn = (b) => (L.bot ? R.flip(b) : b.slice()), G = S.game; if (!G) return;
    Object.assign(G, { board: turn(P.board), onRoll: P.take ? 'bot' : who, turnSt: L.bot ? null : G.turnSt, cube: { ...P.cube, owner: L.bot && P.cube.owner ? (P.cube.owner === 'me' ? 'bot' : 'me') : P.cube.owner }, ...(L.bot ? { score: { me: P.score.bot, bot: P.score.me } } : {}) });
    if (q.k !== 'M') { S.ui.view = null; return renderAll(); }
    const rows = rankRows(C), best = rows[0] ? rows[0].name : (L.k.dec && L.k.dec.kind === 'checker' && L.k.dec.best) || L.k.best || '', name = C.sel || q.p, row = rows.find((r) => r.name === name), cost = row ? row.cost : name === q.p && !L.pos && q.c != null ? q.c : null;
    const arr = (n, c) => { const st = stepsOf(playOf(P, n)); return st.length ? [{ steps: st, mine: !L.bot, colour: c, before: P.board }] : []; };
    S.ui.view = { board: turn(P.board), dice: { roll: P.dice, mine: !L.bot }, arrows: [...(best && best !== name ? arr(best, ARROW.best) : []), ...arr(name, name === best ? ARROW.best : cost == null ? 'var(--arrow)' : ARROW[band(cost)])] };
    renderAll();
  }
  const ibRdRank = (C) => (C.res ? (C.q.k === 'M' ? ranking(C) : cubeTable(C)).replace(/Your equity/g, C.look.link.bot ? 'The equity of the side on roll' : 'Your equity') : `<div class="small muted">${ENG.state === 'error' ? esc(ENG.msg) : ENG.state === 'ready' ? 'The engine is working it out…' : 'The engine is starting…'}</div>`);
  // Drawn once; what comes in later is put in its own place under the text (ibRdFill), so the reader's place stays
  function ibRdSide(C) {
    const L = C.look.link, d = L.d, el = $('ibRd'); if (el && el.dataset.id === d.id) { ibRdFill(C); return null; }
    const t = String(d.title || ''), ask = (isPos(d) && d.pos.q) || d.ask ? `your question: “${d.ask || d.pos.q}”` : d.cmp ? `about ${d.where === 'review' ? '' : 'your quiz play '}${d.cmp}` : '';
    return `<div id="ibRd" data-id="${esc(d.id)}"><div class="ibrdh"><div class="t"><b>${XLV[d.level] || 'High'}</b> · ${esc(t)}</div>${btn('', 'BQ.ibFullGo()', '', true).replace('<button', '<button id="ibFull"')}</div>
      <div class="small"><a href="#" id="ibRankTo" onclick="document.getElementById('ibRank').scrollIntoView({ block: 'start', behavior: 'smooth' });return false"></a></div>
      <div class="card bqx" id="bqX">${xKeptHtml(C.q, { ...L.k, kind: 'deeper' }, ask)}</div><div class="card bq" id="ibRank"></div></div>`;
  }
  // whether the full page can open now: what a tap in the list needs
  function ibLinkCan(d) {
    if (!(Q.db && Q.xAll && Q.loaded && ENG.weights && (ENG.state === 'ready' || ENG.state === 'review'))) return false;
    return !!(PG._state && PG._state.loaded) && !ibBlock(isPos(d) ? false : ibIsCard(d), d);
  }
  function ibRdFill(C) {
    const L = C.look.link, el = $('ibRd'); if (!el || el.dataset.id !== L.d.id) return;
    const put = (id, h) => { const e = $(id); if (e && e.dataset.h !== h) { e.dataset.h = h; e.innerHTML = h; } }, can = L.full || ibLinkCan(L.d), b = $('ibFull');
    put('ibRank', `<h4>${C.q.k === 'M' ? 'The plays, ranked' : 'The cube'}</h4>${ibRdRank(C)}`); put('ibRankTo', C.res ? (C.q.k === 'M' ? 'The ranking is under the text' : 'The cube\'s figures are under the text') : 'The ranking comes under the text');
    put('ibFull', can ? 'Open the full page' : 'Full page: getting ready…'); if (b) b.disabled = !can;
    if (C.res) ibLinkMark(C, 'rank'); if (can) { L.full = true; ibLinkMark(C, 'full'); } if (L.t.rank && L.t.full) ibLinkTimes();
  }
  function ibFullGo() { const C = Q.cur; if (C && C.look && C.look.link) return ibGo(C.look.link.d.id); }
  // the reader goes, for the full page; what it covered is under that one
  function ibLinkOff() { const C = Q.cur; if (C && C.look && C.look.link) { ibCardOff(IB.back); ibRetDraw(); } }
  function ibLinkMark(C, k) { const L = C.look.link; if (!(k in L.t) && (k === 'text' || L.t.text)) L.t[k] = Math.round(performance.now() - L.t0); }
  // the times of this opening, once: when the full page can open, or the reader is left before
  function ibLinkTimes(left) {
    const C = Q.cur, L = C && C.look && C.look.link; if (!L || L.done || (left && !L.t.text)) return; if (left) clearInterval(L.tm); if (!Q.db) return; L.done = true;
    const doc = { v: 2, state: 'done', at: new Date().toISOString(), tile: 'bgplay-link', level: 'link', kind: C.q.k === 'M' ? 'checker' : 'cube', total: Math.round(L.t.text / 100) / 10, steps: [], link: { ...L.t, cold: L.cold ? 1 : 0, how: isPos(L.d) ? 'position' : ibIsCard(L.d) ? 'quiz' : 'review' }, device: String(navigator.userAgent || '').slice(0, 160), cores: navigator.hardwareConcurrency || 0 };
    Promise.resolve().then(() => Q.db.doc(`timing/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`).set(doc)).catch(() => {});
  }
  const ibUnhash = () => hashOff(/^#x-/);
  async function ibLink(id, again) {
    if (TARGET !== 'tile' || IB.x === id) return;
    const d0 = HQ.m.get(id); if (!again && !(d0 && ibEnded(d0) && ibLinkCan(d0))) return void ibLinkFirst(id, Q.db || (window.claude && window.claude.use ? window.claude.use('db') : null));          // (everything here already: the full page at once)
    IB.x = id; const t0 = Date.now(), mine = () => IB.x === id; let d = null, gone = false, sure = false, late = false;
    ibShow('Opening…', { hold: true });
    while (mine()) {
      if (Q.db && Q.xAll && Q.loaded) {
        d = HQ.m.get(id) || null;
        if (!sure && (!d || !ibEnded(d))) { const a = await hqRead(id); if (!mine()) return; if (a.ok) { sure = true; d = a.d; } }
        if (sure && !d) { gone = true; break; }
        if (d && d.state !== 'done' && (sure || d.state === 'failed')) break;                      // the list says where it stands
        if (d && d.state === 'done') {
          const recs = !!(PG._state && PG._state.loaded), known = isPos(d) || !ibIsCard(d) || questions().some((q) => q.id === d.one) || Date.now() - t0 > IB_WAIT / 3;
          if (recs && known && ENG.weights && (ENG.state === 'ready' || ENG.state === 'review') && !ibBlock(isPos(d) ? false : ibIsCard(d), d)) break;
        }
      }
      if (Date.now() - t0 >= IB_WAIT) { late = true; break; }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!mine()) return;
    ibUnhash(); ibHide();
    if (!late && d && d.state === 'done') { const ok = await ibGo(id); IB.x = ''; if (!ok && !ibListOn()) ibOpen(true); return ibSoon(); }
    IB.x = '';
    if (ibOn()) ibOpen(true);
    if (gone) ibMsg('That explanation is no longer in the list');
    else if (late) ibMsg(ibOn() ? 'It could not be opened now: try it from this list in a moment' : 'It could not be opened: the tile can\'t reach its database. Try again when you\'re online', { ms: 6000 });
  }
  // ---- painting: the numbers in place; a screen drawn again only when the button comes or goes; the review page told
  function ibPaint() {
    const c = ibCount(), k = `${ibOn()}|${c.any}`, lab = ibLabel();
    for (const el of document.querySelectorAll('.ibbtn')) if (el.innerHTML !== lab) el.innerHTML = lab;
    if (IB.ret) ibRetDraw();
    if (k !== IB.key) { IB.key = k; renderSide(); if (S.ui.menu === 'main') renderMenu(); }
    ibList();
    const H = ibPage(); if (H) try { H.page.push(); } catch (e) { /* the page is going */ }
    const p = posPage(); if (p) try { p.push(); } catch (e) { /* the page is going */ }
  }
  // The hook of the user's review page (app.js showReview, BGP_RV.ib): recs (a game's number -> its record), count(), open(),
  // look() (what it shows changed), marks(): an item's id -> 'high' | 'medium' (kept) | 'queued' | 'writing' | 'failed', the
  // newest of the decision's own (either id: dkey); the page puts its side into .page: at(), go(id, how), push()
  function ibHook(recs, items) { return { recs: recs || {}, page: null, count: ibCount, open: () => ibOpen(), look: () => ibSoon(), marks: () => ibMarks(recs, items) }; }
  function ibMarks(recs, items) {
    const out = {}; if (!ibOn() || !recs) return out;
    const J = new Map(), qs = new Map(questions().map((q) => [q.id, q]));
    for (const d of HQ.m.values()) if (d.level !== 'quick' && !d.cmp && !d.view && !d.ask && d.state !== 'cancelled') { const k = dkey(d.one), o = J.get(k); if (!o || hqOrder(o, d) < 0) J.set(k, d); }
    for (const it of items) {
      const [g, t, k] = String(it.id).split(':'), rec = recs[g]; if (!rec) continue;
      const id = `p-${rec}-${t}${k}`, d = J.get(id), X = xOf(qs.get(id) || { id: 'd' + id.slice(1), x: '' }), lv = X.kind === 'review' ? 'high' : X.kind === 'deeper' ? (X.level === 'medium' ? 'medium' : 'high') : '';
      const st = !d ? '' : ibUnsent(d) || d.state === 'failed' ? (lv && String(X.at || '') > String(d.at) ? '' : 'failed') : d.state === 'wait' ? 'queued' : d.state === 'run' ? 'writing' : '';
      if (st || lv) out[it.id] = st || lv;
    }
    return out;
  }

  // ------------------------------------------------------------- the database
  function setDb(db) {
    if (!db || Q.db) return; Q.db = db; if (TARGET === 'tile') { css(); ibSoon(); if (window.PG && PG.dev && PG.dev().mob) LK.tm = setInterval(lkTick, 1000); }
    for (const [id, d] of Object.entries(Q.xl)) if (d && d.unsaved) { if (d.kind === 'answers') { ansRest(id, d); continue; } const x = { ...d }; delete x.unsaved; xPut(id, x); }
    try {
      db.collection('quiz').onSnapshot((snap) => {
        if (window.startSee) startSee('quiz', snap);
        const m = new Map(); for (const d of snap.docs) { const x = d.data(); if (x) m.set(d.id, x); }
        Q.docs = m; Q.loaded = true; Q.err = '';
        // answers given while the database was out of reach go in now
        for (const [id, st] of Object.entries(Q.stc)) {
          const d = m.get(id); if (d && d.st && (d.st.last || '') >= (st.last || '')) continue;
          if (!d && !id.startsWith('p-')) continue;
          const doc = d ? { ...d, st } : { v: V, ref: rdRef(id), st }, rd = rdOf(id); if (rd) doc.rd = rd;
          Promise.resolve().then(() => db.doc('quiz/' + id).set(JSON.parse(JSON.stringify(doc)))).catch(() => {});
        }
        rdHeal(snapOld(snap));
        if (Q.open && Q.cur && Q.cur.empty) next(true); else paint();
      }, (err) => { Q.err = String((err && (err.code || err.message)) || err); paint(); });
    } catch (e) { Q.err = String(e.message || e); }
    // Every qexp document once a visit, as the quiz collection is read (Proactive Analysis, 2026-11-30: the focus panel
    // counts the positions without a High). Ids that start with "_" are not positions: _nightly (a cloud task's leftover
    // list), _proactive (the runs, above).
    try {
      db.collection('qexp').onSnapshot((snap) => {
        if (window.startSee) startSee('qexp', snap);
        const seen = new Set(), old = snapOld(snap); let pa = null, rq = null, mq = null, ho = null, bell = null, sw = null, pu = null, wk = null, rs = null; const jobs = [], drs = [], ejs = [];      // (K46: old: this device's own copy, the store has not answered yet)
        for (const d of snap.docs) {
          if (String(d.id).startsWith('_')) { if (d.id === '_proactive') pa = d.data(); else if (d.id === '_pa-req') rq = d.data(); else if (d.id === '_morning') mq = d.data(); else if (d.id === '_ho') ho = d.data(); else if (d.id === '_hq') bell = d.data(); else if (d.id === '_read') sw = d.data(); else if (d.id === '_push') pu = d.data(); else if (d.id === '_wake') wk = d.data(); else if (d.id === '_starts') rs = d.data(); else if (String(d.id).startsWith('_dr-')) drs.push(d.data()); else if (String(d.id).startsWith('_ej-')) ejs.push(d.data()); else if (String(d.id).startsWith('_hq-')) jobs.push(d.data()); continue; }      // (_pa-req: 2026-12-01, evening; _morning: U5)
          const x = d.data(); seen.add(d.id); Q.xd.set(d.id, x && x.v === 1 ? x : Q.xl[d.id] || null); Q.xnodb.delete(d.id); Q.xd.delete('~' + d.id);
        }
        for (const q of questions()) if (!seen.has(q.id) && !(Q.xd.has(q.id) && Q.xd.get(q.id) === undefined)) { Q.xd.set(q.id, Q.xl[q.id] || null); Q.xnodb.delete(q.id); }
        Q.xAll = true; Q.xErr = false; paFromDb(pa, old); paReqFromDb(rq, old); hqFromDb(jobs, bell, old); ejFromDb(ejs, old); drFromDb(drs, old); mqFromDb(mq); rdOnFromDb(sw, old); if (TARGET === 'tile') pfRsDb(rs, old); puFromDb(pu, old); xLoadFile(); if (!old) h1Landed(); paint();
        // a request: this device's own (where it stands), or one for this device (taken, or refused)
        const me = paMe(); hoLogFromDb(ho);
        if (old) hoConfirm();           // (K46)
        hoStep('listen');               // (the hand-off module) a request of this device's, every kind: taken, or ended
        hoBeat();                       // a job here stopped by its requester
        if (PA.req && me && PA.req.to === me && PA.req.state === 'open' && !PA.req.took && !paSeen(PA.req.id) && !PA.run && !HO.job) hoTake();
        paPub(); hqHeal(); hqKick(); if (!old && wk) { wkSee(wk); wkPace(); } wkSay();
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
    if (C.look && C.look.link) { if (k === 'enter' && !(ev.target && ev.target.tagName === 'BUTTON')) { ev.preventDefault(); ibReturn(); } return; }
    if (rdAsk(C)) { if (k === 'enter' && !(ev.target && ev.target.tagName === 'BUTTON')) { ev.preventDefault(); rdCheck(); } return; }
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
  function skip() { const s = sess(), C = Q.cur; if (C && C.q && !s.shown.includes(C.q.id)) { s.shown.push(C.q.id); s.cur = null; saveSess(); } if (Q.rd.card) rdKeepCard(null); next(); }

  let cssDone = false;
  function css() {
    if (cssDone) return; cssDone = true;
    const st = document.createElement('style');
    st.textContent = `
  .bq .verdict { margin: 8px 0; padding: 8px 10px; border-radius: 8px; background: var(--bg); border: 1px solid var(--line); font-size: 14px; }
  .bq-best { color: var(--e-best); } .bq-close { color: var(--e-close); } .bq-error { color: var(--e-error); } .bq-blunder { color: var(--e-blunder); }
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
  .bqrd .bqrdq { margin: 8px 0 5px; font-size: 13px; font-weight: 650; } .bqrd .bqchips { gap: 5px; } .bqrd .bqchips button { min-height: 34px; padding: 0 10px; }
  .bqrd .bqrdl { display: flex; align-items: center; gap: 10px; margin-top: 8px; } .bqrd .bqrdl > span { flex: 0 0 auto; font-size: 13px; font-weight: 650; } .bqrd .bqrdl.off > span { opacity: .45; font-weight: 400; }
  .bqrd .bqrdl .seg { flex: 1 1 0; } .bqrd .bqrdl .seg button { min-height: 36px; font-size: 13.5px; } .bqrd > .row { position: sticky; bottom: 0; margin: 2px -10px -8px; padding: 8px 10px; border-radius: 10px; background: var(--panel); } .bqrd > .row button { min-height: 44px; } .bqrd .status.run { margin-top: 8px; }
  .bqrdg { font-size: 13px; line-height: 1.4; } .bqrdg summary { cursor: pointer; } .bqrdg details[open] summary { margin-bottom: 4px; } .bqrdg p { margin: 3px 0; }
  .bqrdt { width: auto !important; min-width: min(300px, 100%); } .bqrdt td { white-space: normal !important; } #bqRdAll summary { cursor: pointer; }
  .bqx { margin-top: 8px; } .bqx .bqxh { font-weight: 650; margin: 8px 0 2px; font-size: 13.5px; }
  .bqx .md { font-size: 13.5px; line-height: 1.45; } .bqx .md p { margin: 6px 0; } .bqx .md ul { margin: 4px 0 6px; padding-left: 18px; } .bqx .md li { margin: 3px 0; }
  .bqx .md h3, .bqx .md h4, .bqx .md h5, .bqx .md h6 { font-size: 13.5px; margin: 10px 0 4px; }
  .bqx .mdt { margin: 6px 0; } .bqx .mdt table { font-size: 12.5px; }
  .bqx .mdt th, .bqx .mdt td { padding: 3px 6px; } .bqx .mdt td:first-child { font-weight: 600; }
  .bqx details ul { margin: 4px 0; padding-left: 18px; } .bqx a { color: var(--accent); }
  .bqx .status.run { margin: 6px 0; } .bqx .row { margin-top: 8px; flex-wrap: wrap; } .bqx .row > * { flex: 1 1 auto; }
  .bqfold .bqfoldbar { width: 100%; margin-top: 8px; } .bqfold.shut .bqfoldin { display: none; }
  .bqx .bqask textarea { width: 100%; box-sizing: border-box; margin-top: 8px; font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); }
  .bqx .bqans { margin-top: 10px; padding-top: 6px; border-top: 1px solid var(--line); }
  .bqx .bqsw { flex-wrap: nowrap; gap: 0; } .bqx .bqsw button { flex: 1 1 0; min-width: 0; white-space: normal; } .bqx .bqsw button.on { background: var(--accent); color: #fff; border-color: var(--accent); } :root[data-scheme] .bqx .bqsw button.on { color: var(--accent-ink); }
  .bqx .bqqp { margin-top: 10px; padding: 6px 8px; border: 1px dashed var(--line); border-radius: 8px; } .bqx .bqqpgame { margin-top: 10px; padding-top: 6px; border-top: 1px solid var(--line); }
  .bqodbox textarea#bqXsText { font: 12px/1.35 ui-monospace, monospace; height: 40vh; }
  .bqpa p { margin: 6px 0; } .bqpa .bqpaf { display: flex; flex-direction: column; gap: 3px; margin: 10px 0; font-size: 14px; }
  .bqpa input { font: inherit; font-size: 16px; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); width: 7em; box-sizing: border-box; }
  .bqpa .bqpan { display: flex; align-items: center; gap: 6px; } .bqpa .row { margin-top: 10px; } .bqpa .status.run { margin: 8px 0; min-height: 1.3em; }
  .bqparun { z-index: 29; background: rgba(0,0,0,.55); }
  .bqodbox.bqmq { width: min(760px, 100%); } .bqmq .bqx { margin-top: 6px; } .bqmqqs { margin-top: 8px; } .bqmqqs > summary { cursor: pointer; font-weight: 600; } .bqmq .row { margin-top: 10px; flex-wrap: wrap; }
  .bqpa fieldset.bqpaon { border: 0; padding: 0; margin: 10px 0; min-width: 0; } .bqpa fieldset.bqpaon legend { padding: 0; margin-bottom: 3px; }
  .bqpa label.bqpaon1 { display: flex; align-items: flex-start; gap: 8px; margin: 2px 0; min-height: 32px; font-size: 14px; cursor: pointer; } .bqpa label.bqpaon1 input { width: auto; margin: 3px 0 0; padding: 0; flex: 0 0 auto; }
  .ibn { display: inline-block; min-width: 18px; margin-left: 2px; padding: 0 5px; border-radius: 9px; background: var(--bad); color: #fff; font-size: 12px; line-height: 18px; font-weight: 700; text-align: center; font-variant-numeric: tabular-nums; }
  .ibhome > * { flex: 1 1 auto; } .scorerow { display: flex; align-items: center; gap: 8px; } .scorerow .score { flex: 1; }
  .scorerow .ibbtn { flex: none; min-height: 30px; padding: 0 9px; font-size: 12.5px; border-radius: 8px; }
  #ibRet { position: fixed; z-index: 44; left: 0; right: 0; top: 0; display: none; align-items: center; gap: 8px; box-sizing: border-box; height: calc(${IB_RETH}px + env(safe-area-inset-top)); padding: env(safe-area-inset-top) max(6px, env(safe-area-inset-right)) 0 max(6px, env(safe-area-inset-left)); background: var(--panel); border-bottom: 1px solid var(--line); }
  body.ibret #ibRet { display: flex; } #ibRet > span { flex: 1; } #ibRet button { min-height: 44px; } #ibRet button.ibbtn { min-height: 38px; font-size: 13.5px; }
  body.ibret #app { top: calc(${IB_RETH}px + env(safe-area-inset-top)); padding-top: 5px; } body.ibret #rvFrame:not(.qx) { top: calc(${IB_RETH}px + env(safe-area-inset-top)); height: calc(100% - ${IB_RETH}px - env(safe-area-inset-top)); }
  /* a phone held upright: beside an explanation the board is as small as in a review, so the text has the room */
  @media (orientation: portrait) { body.iblook #boardWrap { height: min(calc(58vw + 48px), 39vh); } }
  body.ibret .bqod { top: ${IB_RETH}px; }
  @media (orientation: landscape) and (max-height: 480px) { #ibRet { height: 40px; padding-top: 0; } #ibRet button, #ibRet button.ibbtn, .ibtoast[data-at=bar] .ibm button { min-height: 36px; } body.ibret #app { top: 40px; } body.ibret #rvFrame:not(.qx) { top: 40px; height: calc(100% - 40px); } body.ibret .bqod { top: 40px; } }
  .ibrdh { display: flex; align-items: center; gap: 8px; } .ibrdh .t { flex: 1; font-size: 13.5px; line-height: 1.3; overflow-wrap: anywhere; } #ibFull { flex: none; min-height: 40px; font-size: 13.5px; width: 176px; padding: 0 6px; }
  #ibRankTo { color: var(--accent); } #ibRd > * + * { margin-top: 6px; } #ibRd h4 { margin: 0 0 2px; font-size: 13.5px; }
  #ibOv { z-index: 45; } #ibOv .bqhead { padding-top: max(8px, env(safe-area-inset-top)); }
  .ibrow { border: 1px solid var(--line); border-radius: 10px; background: var(--panel); padding: 8px 10px; margin-bottom: 8px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
  .ibrow.new { border-left: 4px solid var(--accent); } .ibrow .ibt { flex: 1 1 200px; } .ibrow .ibtt { font-size: 14px; line-height: 1.35; overflow-wrap: anywhere; }
  .ibrow .ibs { font-size: 12.5px; color: var(--muted); margin-top: 2px; overflow-wrap: anywhere; } .ibrow .ibs.run { color: var(--accent); } .ibrow .ibs.bad { color: var(--bad); }
  .ibrow .ibtag { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 8px; background: var(--accent); color: var(--accent-ink); font-size: 11.5px; line-height: 17px; font-weight: 650; }
  .ibrow .ibb { display: flex; flex-wrap: wrap; gap: 6px; } .ibrow .ibb button { min-height: 36px; padding: 0 12px; font-size: 13.5px; }
  .ibtoast { position: fixed; z-index: 46; left: 0; top: 0; visibility: hidden; opacity: 0; transition: opacity .2s; }
  .ibtoast.show { visibility: visible; opacity: 1; }
  .ibtoast > * { width: 100%; box-sizing: border-box; border-radius: 10px; background: var(--ink); color: var(--bg); font-size: 13.5px; line-height: 1.3; box-shadow: 0 3px 14px rgba(0,0,0,.35); }
  .ibnote { padding: 9px 14px; min-height: 40px; text-align: center; pointer-events: none; }
  .ibm { display: flex; align-items: stretch; } .ibm button { font: inherit; color: inherit; background: none; border: 0; border-radius: 10px; min-height: 44px; margin: 0; }
  .ibm .ibgo { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; padding: 4px 6px 4px 14px; text-align: left; white-space: normal; } .ibm .ibgo span { flex: 1; min-width: 0; overflow-wrap: anywhere; } .ibm .ibgo b { flex: none; text-decoration: underline; }
  .ibm .ibx { flex: none; width: 46px; padding: 0; font-size: 16px; opacity: .85; }
  .ibm .s, .ibtoast.short .l { display: none; } .ibtoast.short .s { display: block; white-space: nowrap; } .ibtoast.short .ibgo { padding-left: 12px; } .ibtoast.dock .l, .ibtoast[data-at=foot] .l { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ibtoast.dock { left: 0; right: 0; top: auto; bottom: 0; transition: none; } .ibtoast.dock > * { border-radius: 0; box-shadow: none; padding-bottom: env(safe-area-inset-bottom); min-height: ${IB_DOCKH}px; align-items: center; } .ibtoast.dock > .ibnote { padding-top: 6px; }
  body.ibdock #app, body.ibdock .pgov, body.ibdock .bqov, body.ibdock .bqod, body.ibdock .ov { bottom: calc(${IB_DOCKH}px + env(safe-area-inset-bottom)); } body.ibdock .sheet { max-height: calc(96dvh - ${IB_DOCKH}px); }
  body.ibdock #rvFrame:not(.qx) { height: calc(100% - ${IB_DOCKH}px - env(safe-area-inset-bottom)); } body.ibdock.ibret #rvFrame:not(.qx) { height: calc(100% - ${IB_DOCKH + IB_RETH}px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
  body.ibfoot #side { margin-bottom: ${IB_DOCKH}px; }
  @media (orientation: landscape) and (max-height: 480px) { body.ibdock.ibret #rvFrame:not(.qx) { height: calc(100% - ${IB_DOCKH + 40}px); } }
`;
    document.head.appendChild(st);
  }

  function init() {
    loadLocal();
    if (TARGET !== 'tile') return;
    document.addEventListener('visibilitychange', () => { if (!document.hidden) ibSoon(); });
    fetch('quiz-reviews.json').then((r) => (r.ok ? r.json() : null)).then((x) => { if (x && Array.isArray(x.list)) { Q.static = x.list; refresh(); } }).catch(() => {});
  }
  // (the hand-off module, 18 December 2026) a run of the quiz's is under way here, also between its steps: a Proactive
  // Analysis (or one being taken), a morning run (MH.run, also while it waits between Highs), a single Medium or High
  // (H1R), a hand-off job taken here (HO.job), the queue (HQ), a push about to be sent (PU). progress.js's dvIdle and dvQuiet ask it, so the held files' version reload (reloadIdle) and dvRecover never
  // reload a tile in the middle of one.
  function bqBusy() { return !!(PA.taking || hqWriting() || PU.n || EJ.run.size); }
  window.BQ = { init, setDb, refresh, restarted, open, exit, next, newRound, moveDone, check, cube, retry, reveal, skip, pick, xShowPlays, focus, focusClose, toggle, set, side, key,
    xFlaw, xFlawCopy, _flawNote: (v) => { if (Q.cur) Q.cur.flawNote = v; },
    // (SPEC C2) the working copy changed: a page that stepped down runs its once-a-visit check again if it comes back
    sole: () => { if (window.PG && PG.second && PG.second()) PA.checked = false; paint(); wkSay(true); }, runElsewhere: () => { const o = paSecond() ? paOther() : null; return !!(o && o.dev === paDev()); },
    paOpen, paInput, paClose, paStart, paStop, paEndOpen, paEndSave, paEndSkip, paEndClose, paEndHere, tick, devs, paRqShow, paRqHide, paRqWait, paRqCancel, paRqStop, paRqLost, paRqHere, _paRqState: () => paRqState(), _paWhy: () => paWhy(), _paTyped: (v) => { if (PA.end) PA.end.typed = v; }, _PA: PA, _HO: HO, _paCal: paCal, _paTodo: paTodo, _paOld: () => paOld(), _paTen: () => paTen(), paCopy10, _paSend: (ids, o, on) => { const m = new Map(questions().map((q) => [q.id, q])); return paSend(ids.map((id) => m.get(id)).filter(Boolean), o, on); }, _xHigh: xHigh,
    realGame, reviewGame, odOpen, odClose, odFind, odUse, odOff, odRecent, explain, xCancel, xRetry, xLevel, xCopy, xFold, xAsk, xAskOpen, _askDraft: xAskDraft, xQuizPlay, xSwitch, _xQp: () => xQp(Q.cur), _xid: (id, cmp) => xid({ id }, cmp), _xView: () => (Q.cur && Q.cur.q ? xViewOf(Q.cur) : null), _boardOf: boardOf, xSheetCopy, xSheetSelect, xSheetClose, keepFromReview, keptForReview,
    _stampLines: stampLines, _stampHtml: stampHtml, _stampEngine: stampEngine, _xStamp: xStamp,     // (2026-12-02) tests/regen
    mqOpen, mqClose, mqHere, mqStart, mqLeave, clWait, clWent, clFreed, clTry, clWhy, qkHook, qkCancel, qkHigh, qkRetry, _CL: CL, _QK: QK, _clGate: () => clGate(), _qkMem: () => qkMem(), _qkOf: (o) => qkOf(o), _MQ: MQ, _mqQs: (v) => { MQ.qsOpen = !!v; }, _mqMd: (d) => mqMd(d), _mqCheck: (P, f) => mqCheck(P, f), _mqShort: (P) => mqShort(P), _mqTake: (P, ask, bad, n) => mqTake(P, ask, bad, n), _mqMem: (d) => mqMem(d), _mqPlan: mqPlan, _mqPack: () => mqPack(mqPlan([]), []), _mqTheme: mqTheme, _mqWindow: mqWindow, _mqNext: mqNext, _mqDue: mqDue, _mqState: () => mqState(), _mqMark: (seen) => mqMark(seen), _mhPatch: (at, fn) => mhPatch(at, fn), _mqPrompt: (p) => mqPrompt(p),
    ibOpen, ibClose, ibAll, ibGo: (id) => ibGo(id), ibCancel, ibRetry: (id) => ibRetry(id), ibHere, ibDismiss: (id) => ibDismiss(id), ibBack: ibReturn, ibFrame, ibLeave, ibToastGo, ibShut, ibLink, ibLinkFirst, _read: ibLinkRead, _reader: ibReader, ibFullGo, ibKey, ibBtn, ibHook, rvClosed: ibRvClosed, _IB: IB,      // (the inbox, 24 December 2026)
    pxVeto, _pxVeto: () => pxVetoOf(), busy: bqBusy,      // (the hand-off module: progress.js dvIdle and dvQuiet)
        // (bg-anywhere, 12 December 2026: app.js rvClaude, and tests)
    route, _RT: { short: RT_SHORT, jobs: RT, wait: routeWait }, _mqJob: () => MQ.job,      // (the router, 29 December 2026)
    ejGive, ejOwn, ejStill, ejOver, ejBack, ejBad, ejFree, ejWhere, ejRoll, _EJ: EJ, _ejKick: () => ejKick(), _ejCands: (t) => ejCands(t),      // (27 December 2026: progress.js kick, app.js showReview)
    pfReadGo, pfReadHtml, pfHas, pfAdd, pfPast, pfDoc, pfRead,
    posSend, posJobs, posOp, posGone, posLook: () => ibSoon(),      // (positions in the queue, 24 December 2026: app.js posHost)
    h1Cancel: () => h1Cancel(), h1ToHere: () => h1ToHere(), h1Retry: () => h1Retry(), h1Queue, h1Op, h1Review, h1Goes, jobStore: () => (window.BGP_OWNQ !== 0 ? ahStore() : null), _H1: () => h1Cur(), _H1s: () => h1All(), _HQ: HQ, _WK: WK, _wkSay: (l) => wkSay(l), _AH: AH, _LK: LK, _DR: DR, drHold, pushRow, pushSet, _PU: PU, _puEnded: (d) => puEnded(d), _puLook: (d) => puLook(d), _hqNext: () => hqNext(), _hqKick: () => hqKick(), _h1Auto: () => { const S1 = h1Cur(); return S1 ? h1Here(S1, 'Written on this phone instead.') : null; }, _paRun: (l, o) => paRun(l, o), _hqWhy: () => hqWhy(), _H1R: () => H1R,     // (step 8, H1) tests/h1
    _hoCands: (o) => hoCands(o), _h1Want: (id, cmp, ask) => { const q = questions().find((x) => x.id === id); return q ? h1Want(q, { cmp, ask }) : null; }, _ansOf: ansOf, _ansPut: ansPut, _h3: () => PA.h3 || 0, _paint: () => paint(),
    _hiOne: (id, on) => { const q = questions().find((x) => x.id === id); return q ? hiOne(q, { tq: Date.now() }, { paint: () => {}, ...(on || {}) }) : Promise.resolve('no'); },
    _MH: MH, _mhCur: (id) => { const q = questions().find((x) => x.id === id); return q ? mhCur(q) : null; }, _mhStale: (id) => { const q = questions().find((x) => x.id === id); return q ? mhStale(q) : null; }, _mhGo: (h) => mhGo(h), _mhChip: () => mhChip(MQ.doc),     // (U5+) tests/morning
    lad: (on) => { Q.lad = on ? Q.cur : null; }, rdSet, rdKind, rdSide, rdFav, rdCheck, rdSkip, _rdFold: (f, on) => { if (f === 'all') Q.rd.all = !!on; else if (!Q.open && S.game && S.game.pfp && S.game.rd) S.game.rd.open = !!on; else if (Q.cur && Q.cur.rd) Q.cur.rd.open = !!on; }, _rdTally: rdTally, _rdOf: rdOf, _rdHtml: rdHtml, _rdDb: rdOnFromDb,      // (the reading drill, 24 December 2026)
    get on() { return Q.open; }, _Q: Q, _show: (id) => { const q = questions().find((x) => x.id === id); if (q) show(q); }, _questions: questions, _pool: pool, _themeOf: themeOf, _payNowFits: payNowFits, _parseX: parseX, _setup: setup, _odCheck: odCheck, _odCompute: odCompute, _shots: shots, _xOf: xOf, _revOf: revOf, _xkey: xkey, _gkey: gkey, _XR: XR };
})();
