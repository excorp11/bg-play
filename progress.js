// progress.js: progress tracking for BG Play (the user's request, 2026-11-27).
// Every finished game is scored on the device and kept as one record in the tile's database (progress/<id>):
//  - your decisions at 4-ply with XG's counting rules and the XG opening book for turns 1-2 (the end-of-game ER's
//    numbers), each with its XGID, the play or action and the best one, the cost, the gap to the second-best choice,
//    the position type and, for a cube error, its kind;
//  - Open Sage's decisions at 4-ply, for its PR;
//  - every roll's luck at 1-ply (XG: the equity after the roll with the best play, minus the equity before it; a joker
//    is luck above +0.300, an anti-joker below -0.300; the opening roll is left out).
// The Progress tab charts the records: PR over time (each game, and the last 1000 decisions with a 95% range), monthly
// totals, splits, position types, cube errors, luck. Games come from the tile (each game as it ends), from Saved games
// (the back-fill, and games sent for review) and from the offline app (pasted, marked for review or for progress only).
// The offline app scores nothing for progress: it keeps every finished game and sends it to the tile.
// Loaded before app.js; it uses app.js's functions (job, analyzeDecision, decisionsOf, gOf, ...) when it runs, and
// exposes only window.PG.
(function () {
  'use strict';
  const CRIT = 0.020, JOKER = 0.300, WIN_N = 1000, Z95 = 1.96, SD0 = 19, KEY = 'bgplay-track', V = 1;
  // The band colours of the arrows and lists (the user's rule, 2026-11-27): best green, close grey, error yellow,
  // blunder red.
  const COL = { best: '#2e9e4f', close: '#a4a4a4', error: '#f2c230', blunder: '#e0413a' };
  const BAND_NAMES = { best: 'Best', close: 'Close (under 0.020)', error: 'Error (0.020 to 0.080)', blunder: 'Blunder (0.080 or more)' };
  // XG's rating bands for PR (eXtreme Gammon 2 manual).
  const RATINGS = [[0, 2.5, 'World Champ'], [2.5, 5, 'World Class'], [5, 7.5, 'Expert'], [7.5, 12.5, 'Advanced'], [12.5, 17.5, 'Intermediate'],
    [17.5, 22.5, 'Casual Player'], [22.5, 30, 'Beginner'], [30, Infinity, 'Distracted']];
  const rating = (pr) => (pr == null ? '' : (RATINGS.find(([a, b]) => pr >= a && pr < b) || RATINGS[7])[2]);
  // XG's labels for the average luck per roll (normalized equity).
  const LUCKL = [[-0.040, 'Not your day'], [-0.030, 'Very unlucky'], [-0.020, 'Unlucky'], [-0.010, 'Quite unlucky'], [-0.002, 'Average'], [0.002, 'Insignificant'],
    [0.010, 'Average'], [0.020, 'Quite lucky'], [0.030, 'Lucky'], [0.040, 'Very lucky'], [Infinity, 'It\'s in the wrist']];
  const luckLabel = (x) => (x == null ? '' : LUCKL.find(([hi]) => x < hi)[1]);
  // Position types (agreed 2026-11-27), from your side: the first that fits, in this order.
  const TYPES = [['opening', 'Opening (turns 1-4)'], ['blitz', 'Blitz: you attack'], ['vs-blitz', 'Blitz: you are attacked'], ['primevprime', 'Prime vs prime'],
    ['priming', 'Priming: your prime'], ['vs-priming', 'Primed: their prime'], ['bearin', 'Bearing in or off against contact'], ['backgame', 'Back game: yours'],
    ['holding', 'Holding game: your anchor'], ['vs-bearin', 'They bear in or off against you'], ['vs-backgame', 'Against a back game'],
    ['vs-holding', 'Against a holding game'], ['middle', 'Other middle game'], ['race', 'Race'], ['bearoff', 'Bear-off']];
  // Cube errors by kind: missed and wrong doubles near the doubling point or near too good (GNU Backgammon's split, at an
  // equity of 0.95), wrong takes and passes.
  const KINDS = [['missed-DP', 'Missed double, near the doubling point'], ['missed-TG', 'Missed double, near too good (a cash)'],
    ['wrong-DP', 'Wrong double, too early'], ['wrong-TG', 'Wrong double, too good to double'], ['wrong-take', 'Wrong take'], ['wrong-pass', 'Wrong pass'],
    ['wrong-beaver', 'Wrong beaver'], ['missed-beaver', 'Missed beaver']];
  const r3 = (x) => Math.round(x * 1000) / 1000, r4 = (x) => Math.round(x * 10000) / 10000;
  // a save that fails (storage full or blocked): app.js shows one warning a visit (S4, item 3)
  const saveWarn = (e) => { try { if (typeof saveFailed === 'function') saveFailed(e); } catch (x) { /* nothing more to do */ } };
  const bandOf = (c) => { const v = r3(Math.max(0, c)); return v >= 0.08 ? 'blunder' : v >= 0.02 ? 'error' : v > 0 ? 'close' : 'best'; };
  const TR = { q: [], out: [], docs: new Map(), db: null, loaded: false, busy: false, cur: null, err: '', dbErr: '', view: { type: 'all', len: 0, metric: 'pr', vals: false }, hover: -1 };
  try { TR.view.metric = localStorage.getItem('bgplay-pgmetric') || 'pr'; } catch (e) { /* the default */ }

  // ------------------------------------------------------------- position types
  // b: one side's view (positive = that side's checkers, [25] its bar, [0] the other side's bar).
  function feats(b) {
    const made = (p) => b[p] >= 2;
    let homePts = 0, blotsIn = 0, ptsIn = 0;
    for (let p = 1; p <= 6; p++) { if (made(p)) homePts++; if (b[p] === -1) blotsIn++; if (b[p] <= -2) ptsIn++; }
    // attacking: 3+ home points, the other side on the bar or with 2+ blots in this home board, and no anchor there
    // (one blot deep behind your points is a prime or a bear-in, not a blitz)
    const blitz = homePts >= 3 && (b[0] > 0 || blotsIn >= 2) && ptsIn === 0;
    // a prime: 4+ made points in a row with an opposing checker behind it (lower points, or on the bar)
    let prime = false, run = 0;
    for (let p = 1; p <= 24 && !prime; p++) {
      run = made(p) ? run + 1 : 0;
      if (run >= 4) { const lo = p - run + 1; if (b[0] > 0) prime = true; for (let q = 1; q < lo && !prime; q++) if (b[q] < 0) prime = true; }
    }
    let back = 0; for (let p = 19; p <= 24; p++) if (made(p)) back++;          // points held in the other side's home board
    const holding = made(18) || made(19) || made(20) || made(21);           // an anchor on their bar, 6, 5 or 4 point
    let rear = b[25] > 0 ? 25 : 0; for (let p = 24; p >= 1 && !rear; p--) if (b[p] > 0) rear = p;
    return { blitz, prime, back, holding, in12: rear <= 12, pips: R.pips(b)[0] };
  }
  // b: your view. The game plan decides, in this order: a blitz, a back game, a bear-in, primes, a holding game (each yours,
  // then theirs). So bearing in against a back game counts as against a back game, a bear-in with your board in front of
  // their ace anchor is a bear-in, and your anchor behind their prime is being primed.
  function posType(b, turn) { return turn <= 4 ? 'opening' : fitsOf(b)[0] || 'middle'; }
  // (the reading drill, 24 December 2026) Every type whose OWN test fits the board, in posType's order; often several, and
  // none for "other middle game". Each type's own test (yours; theirs is the same with the sides exchanged):
  //   race         no contact left                                     bearoff  the same, with all your checkers home
  //   (all the others: there is still contact)
  //   blitz        3+ home points, the other side on the bar or with 2+ blots in your home board, and no anchor there
  //   backgame     2+ points in their home board, and 30+ pips behind
  //   bearin       none of your checkers beyond your 12 point (nor on the bar)
  //   primevprime  both sides have a prime: 4+ points in a row with an opposing checker behind it (or on the bar)
  //   priming      you have a prime (with both, all three fit: prime against prime, yours and theirs)
  //   holding      an anchor on their 4, 5, 6 or bar point, and behind in the race
  // The turn is no part of it: "opening" (turns 1-4) is posType's alone, and an opening-turn board gives what its checkers
  // give, most often nothing (the starting position fits none).
  function fitsOf(b) {
    if (R.noContact(b)) return [R.allHome(b) ? 'bearoff' : 'race'];
    const me = feats(b), op = feats(R.flip(b)), out = [], add = (k, on) => { if (on) out.push(k); };
    add('blitz', me.blitz); add('vs-blitz', op.blitz);
    add('backgame', me.back >= 2 && me.pips >= op.pips + 30); add('vs-backgame', op.back >= 2 && op.pips >= me.pips + 30);
    add('bearin', me.in12); add('vs-bearin', op.in12);
    add('primevprime', me.prime && op.prime); add('priming', me.prime); add('vs-priming', op.prime);
    add('holding', me.holding && me.pips > op.pips); add('vs-holding', op.holding && op.pips > me.pips);
    return out;
  }

  // ------------------------------------------------------------- reading a position (the drill "Read the position first")
  // The questions and the grade, with nothing of the quiz in them: Play From Position can use them as they are. A side is
  // 'me' or 'bot'. A kind is asked for by its name and, where it has one, its side: key('holding', 'bot') = 'vs-holding'.
  const READ = {
    PLY: 3, BAND: 0.10,
    // [name in the code, on the button, has a side]
    KINDS: [['race', 'Race or bear-off', false], ['blitz', 'Blitz', true], ['backgame', 'Back game', true], ['bearin', 'Bearing in', true],
      ['primevprime', 'Prime against prime', false], ['priming', 'Priming', true], ['holding', 'Holding game', true], ['none', 'None of these', false]],
    TESTS: {
      race: 'the two sides have passed each other, so no contact is left',
      blitz: 'you hold three or more points in your home board, they have a checker on the bar or two or more blots in there, and no anchor',
      'vs-blitz': 'they hold three or more points in their home board, you have a checker on the bar or two or more blots in there, and no anchor',
      backgame: 'you hold two or more points in their home board and are 30 or more pips behind',
      'vs-backgame': 'they hold two or more points in your home board and are 30 or more pips behind',
      bearin: 'none of your checkers is beyond your 12 point, and there is still contact',
      'vs-bearin': 'none of their checkers is beyond their 12 point, and there is still contact',
      primevprime: 'both sides hold four or more points in a row with a checker behind them',
      priming: 'you hold four or more points in a row with a checker of theirs behind them',
      'vs-priming': 'they hold four or more points in a row with a checker of yours behind them',
      holding: 'you hold their 4, 5, 6 or bar point and are behind in the race',
      'vs-holding': 'they hold your 4, 5, 6 or bar point and are behind in the race',
    },
    sided: (kind) => !!(READ.KINDS.find((k) => k[0] === kind) || [])[2],
    key: (kind, side) => (side === 'bot' && READ.sided(kind) ? 'vs-' : '') + kind,
    name: (key) => { const k = String(key).replace(/^vs-/, ''), x = READ.KINDS.find((y) => y[0] === k); return x ? x[1] + (x[2] ? (k === key ? ' (yours)' : ' (theirs)') : '') : String(key); },
    // the kinds that fit a board (your view), as the drill names them: a race and a bear-off are one kind
    fits: (b) => fitsOf(b).map((k) => (k === 'bearoff' ? 'race' : k)),
    // the position's value to you before the roll: c, the engine's cube evaluation for the side on roll (roller); can: whether
    // that side may double now. With the cube in reach it does the better of not doubling and doubling (then you or they
    // take or pass, whichever costs less).
    value: (c, roller, can) => { const v = can ? Math.max(c.equity_nd, Math.min(c.equity_dt, c.equity_dp)) : c.equity_nd; return roller === 'bot' ? -v : v; },
    // o: { board (your view), pick (a key, or 'none'), fav ('me' | 'even' | 'bot'), value (yours; null: not known) } ->
    // { fits, kindOk, label (what it counts under), side ('me' | 'bot' | 'even'), favOk (null: not graded) }
    grade: (o) => {
      const fits = READ.fits(o.board), kindOk = o.pick === 'none' ? !fits.length : fits.includes(o.pick), v = Number.isFinite(o.value) ? r3(o.value) : null;
      const side = v == null ? null : Math.abs(v) <= READ.BAND ? 'even' : v > 0 ? 'me' : 'bot';
      return { fits, kindOk, label: kindOk ? o.pick : fits[0] || 'none', side, favOk: side == null ? null : side === 'even' || side === o.fav };
    },
  };

  // ------------------------------------------------------------- the queue
  function load() { try { const x = JSON.parse(localStorage.getItem(KEY) || 'null'); if (x) { TR.q = x.q || []; TR.out = x.out || []; for (const it of TR.q) delete it.away; } } catch (e) { /* start empty */ } for (const r of TR.out) TR.docs.set(r.id, r); }
  function persist() { try { localStorage.setItem(KEY, JSON.stringify({ q: TR.q.filter((x) => !x.job), out: TR.out })); } catch (e) { saveWarn(e); } }   // full: the queue lives on in memory, and one warning a visit (S4)
  const tracked = (id) => TR.docs.has(id) || TR.out.some((r) => r.id === id);
  const queued = (id) => TR.q.some((x) => x.id === id || (x.ids && x.ids.includes(id))) || (TR.cur && TR.cur.id === id);
  // The games in a BG Play game file: [{id, ...}] with their own ids (a match: <file id>-g<n>).
  function fileGames(e) {
    const chk = R.checkBgPlayMat(e.mat), h = chk.parsed.head;
    const d = (h.EventDate || '').split('.').map(Number), t = (h.EventTime || '').split('.').map(Number);
    const at0 = d.length === 3 && d.every(Number.isFinite) ? new Date(d[0], d[1] - 1, d[2], t[0] || 0, t[1] || 0).getTime() : (+e.at || Date.now());
    return chk.games.map((G, i) => ({ id: chk.kind === 'match' ? `${e.id}-g${G.n}` : e.id, src: e.src || 'tile', at: at0 + i, rules: chk.rules, ply: chk.ply,
      matchId: chk.kind === 'match' ? e.id : null, G, events: chk.parsed.games[i].events }));
  }
  // A game file (a saved game, or one pasted from the offline app): queued unless all its games are tracked already.
  function enqueueFile(e) {
    if (TARGET !== 'tile' || !e || typeof e.mat !== 'string') return;
    let ids; try { ids = fileGames(e).map((x) => x.id); } catch (err) { return; }
    if (ids.every((id) => tracked(id) || queued(id))) return;
    TR.q.push({ file: true, id: 'file:' + e.id, fid: e.id, ids, src: e.src || 'tile', at: +e.at || Date.now(), mat: e.mat, ply: e.ply });
    persist(); kick();
  }
  // The game that just ended in the tile (called by app.js once its ER is done). Your decisions' results come along,
  // so they aren't worked out twice. The offline app keeps the game to send to the tile instead.
  // (27 December 2026) early: called as the game ends, before its ER is there (app.js endGame): only a device that sends its
  // games to a computer, with one open, queues the game then; the results still missing are the computer's to work out.
  function gameOver(gm, M0, early) {
    const M = M0 || S.match;                         // the game's own match (a new one may have started since)
    if (early && !(TARGET === 'tile' && window.BQ && BQ.route && BQ.route('score').to === 'job')) return;
    if (TARGET === 'pwa') return keepForTile(gm, M);
    const isMatch = gm.rules.type === 'match';
    if (isMatch && !M) return;
    const id = isMatch ? `${M.id}-g${gm.n}` : gm.id;
    const pre = {}; for (const d of gm.decisions) if (d.res && !d.res.err) pre[d.turn + ':' + d.k] = d.res;
    const was = !tracked(id) && TR.q.find((x) => x.id === id && x.g); if (was && TR.cur == null) { was.pre = pre; GX.delete(was); persist(); }      // (queued as it ended: now with every result, should this device score it after all)
    if (tracked(id) || queued(id)) return was ? void kick() : undefined;
    TR.q.push({ id, src: 'tile', at: gm.started, rules: gm.rules, ply: gm.ply, matchId: isMatch ? M.id : null,
      g: { n: gm.n, score: [gm.score.me, gm.score.bot], crawford: !!gm.crawford, events: gm.events }, pre });
    persist(); kick();
  }
  // Offline app: every finished game (a match once it ends) is kept to go to the tile with Send to the tile, for
  // progress; Save for full analysis marks it for review as well.
  function keepForTile(gm, M) {
    const isMatch = gm.rules.type === 'match';
    if (isMatch && !(M && M.over)) return;
    keep(isMatch ? buildMat('match', gm, M) : buildMat('cash', gm, M));
  }
  // A match left unfinished (a new cash game or match started): the games played in it, for your progress.
  function keepMatch(M) { if (TARGET === 'pwa' && M && M.games.length) keep(buildMat('match', null, M)); }
  function keep(e) {
    if (S.saved.find((x) => x.id === e.id)) return;
    S.saved.unshift({ ...e, created: Date.now(), status: 'local', want: 'track' });
    save(); prepareBundle(); renderAll();
  }
  // A game file Claude was given in the chat to track (Galaxy, XG): Claude writes it to progress/<id> as
  // {pending: 1, src, at, opp, rules, games: JSON text of [{n, score: [you, them], crawford, events}]} (BG Play's own
  // event format, converted by src/track_mat.js), and the tile scores it here like any other game. A cash game's
  // record then takes that document's place; a match's games get <id>-g<n> and the pending document is deleted.
  function enqueueExt(did, x) {
    if (TARGET !== 'tile' || queued('ext:' + did)) return;
    let list; try { list = JSON.parse(x.games); } catch (e) { return; }
    if (!Array.isArray(list) || !list.length || !x.rules || !['cash', 'match'].includes(x.rules.type)) return;
    const match = x.rules.type === 'match', ids = list.map((g) => (match ? `${did}-g${g.n}` : did));
    if (ids.every((id) => tracked(id))) { if (match) dropPending(did); return; }
    TR.q.push({ ext: true, id: 'ext:' + did, did, ids, src: String(x.src || 'file').slice(0, 20), at: Date.parse(x.at) || Date.now(), opp: String(x.opp || 'Opponent').slice(0, 40),
      rules: match ? { type: 'match', length: +x.rules.length } : { type: 'cash', jacoby: !!x.rules.jacoby, beavers: !!x.rules.beavers }, games: x.games });
    persist(); kick();
  }
  function dropPending(did) { if (TR.db) try { Promise.resolve(TR.db.doc('progress/' + did).delete()).catch(() => {}); } catch (e) { /* left for next time */ } }
  // Back-fill: every saved game (the tile's Saved games mirror its database) gets a record once.
  function scan() {
    if (TARGET !== 'tile' || !TR.loaded) return;
    for (const e of S.saved) if (e.mat) enqueueFile({ id: e.id, src: e.source || 'tile', at: e.created, mat: e.mat, ply: e.ply });
  }
  function expand(it) {
    if (it.file) return fileGames({ id: it.fid, src: it.src, at: it.at, mat: it.mat, ply: it.ply });
    if (it.ext) {
      const list = JSON.parse(it.games), match = it.rules.type === 'match';
      const Gs = R.replayGames({ games: list.map((g) => ({ n: g.n, score: g.score, crawford: !!g.crawford, events: g.events })) }, it.rules, { botNoDoubles: true });
      return Gs.map((G, i) => ({ id: match ? `${it.did}-g${G.n}` : it.did, src: it.src, at: it.at + i, rules: it.rules, ply: null, opp: it.opp, matchId: match ? it.did : null, G, events: list[i].events }));
    }
    const G = R.replayGames({ games: [{ n: it.g.n, score: it.g.score, crawford: it.g.crawford, events: it.g.events }] }, it.rules, { botNoDoubles: true })[0];
    return [{ ...it, G, events: it.g.events }];
  }
  // (27 December 2026, the user's report of the 26th) A finished game goes to a computer to be scored. On his phone the scoring
  // waited while the next game was played, while a review had the engine and while the phone slept: two games finished by 22:44
  // UTC had their records at 23:00. Now a device that holds its work during a game (a phone, a tablet, under 8 cores) hands
  // every game of its queue to a computer that is open, as the game ends, whatever its own engine does; it scores one itself
  // only when no computer is open, or none has taken it in time (quiz.js, EJ, which also sees to it that a game is scored by
  // one copy alone, wherever it comes from: this queue, a saved game's file, a game Claude was given to track).
  // An item's away: another copy has every game of it that has no record yet; it stays in the queue until the records are here.
  const GX = new WeakMap();
  function gamesOf(it) { let g = GX.get(it); if (!g) { g = expand(it); GX.set(it, g); } return g; }
  const qHere = () => TR.q.some((it) => !it.away);
  const ej = () => (TARGET === 'tile' && window.BQ && BQ.ejOwn ? BQ : null);
  function give() {
    const B = ej(); if (!B) return;
    const sends = B.route('score').sends; let gone = false;
    for (const it of TR.q.slice()) {
      if (it.job) continue;
      let L; try { L = gamesOf(it); } catch (e) { continue; }                       // (kick says why and drops it)
      const left = L.filter((x) => !tracked(x.id));
      if (!left.length) { if (!TR.busy) { if (it.ext && it.rules.type === 'match') dropPending(it.did); TR.q = TR.q.filter((x) => x !== it); gone = true; } continue; }
      if (sends) it.away = left.map((x) => !(TR.cur && TR.cur.id === x.id) && B.ejGive(x.id, () => pack(x))).every(Boolean);
      else if (it.away && B.ejFree(left.map((x) => x.id))) it.away = false;          // (a computer: another has let it go)
    }
    if (gone) persist();
  }
  // a game as a queue's item, whatever it came from: what a computer needs to score it (the results known here come along)
  const pack = (x) => ({ src: x.src || 'tile', at: x.at, rules: x.rules, ply: x.ply == null ? null : x.ply, opp: x.opp || '', matchId: x.matchId || null,
    g: x.g || { n: x.G.n, score: [x.G.score.me, x.G.score.bot], crawford: !!x.G.crawford, events: x.events }, pre: x.pre || {} });
  // a game another device sent, taken here (quiz.js EJ): scored like this copy's own, never kept in this browser's queue
  function scoreJob(id, d) { if (!tracked(id) && !TR.q.some((x) => x.job && x.id === id)) TR.q.push({ ...d, id, job: 1 }); kick(); }
  // Works through the queue in the engine's background priority (after Open Sage's moves and your ER).
  async function kick() {
    if (TARGET !== 'tile') return;
    give();
    if (!DV.per) dvBench(); dvPresence();                // the engine may have just started (see DV)
    if (TR.busy || holdWork()) return;                   // (S4, G1) a device that holds its work during a game: after it
    if (!qHere()) return roKick();
    if (ENG.state !== 'ready' || !ENG.pool) return;
    TR.busy = true; paint();
    const seen = new Set(), B = ej(); let it;
    try {
      while ((it = TR.q.find((x) => !x.away && !seen.has(x))) && ENG.state === 'ready' && ENG.pool) {
        seen.add(it); const off = () => { TR.q = TR.q.filter((x) => x !== it); persist(); };
        let games; try { games = gamesOf(it); } catch (e) { off(); if (it.job && B) B.ejBad(it.id, e); else TR.err = `A game couldn't be read: ${e.message || e}`; continue; }
        let stop = false, rest = false;
        for (const x of games) {
          if (tracked(x.id)) continue;
          if (it.file) x.G = R.replayGames({ games: [{ n: x.G.n, score: [x.G.score.me, x.G.score.bot], crawford: x.G.crawford, events: x.events }] }, x.rules, { botNoDoubles: true })[0];
          const own = B ? await B.ejOwn(x.id, () => pack(x)) : 'yes';                       // one copy scores a game: this one has it now?
          if (own === 'done' || tracked(x.id)) { if (own === 'yes') B.ejOver(x.id); continue; }
          if (own !== 'yes') { rest = true; continue; }
          if (ENG.state !== 'ready' || !ENG.pool || holdWork()) { if (B) B.ejBack(x.id); stop = true; break; }     // (a game or a review began meanwhile)
          TR.cur = { id: x.id, at: x.at }; paint();
          const rec = await scoreGame(x);
          if (!rec) { if (B) B.ejBack(x.id); stop = true; break; }         // the engine stopped (a review opened): carried on after the restart
          if (B && !(await B.ejStill(x.id))) { rest = true; continue; }    // (another copy took it over meanwhile: this one's word is late)
          await store(rec); if (B) B.ejOver(x.id); paint(); dsWant();      // the record's want: the others see it (2026-12-01, evening)
        }
        TR.cur = null;
        if (stop) break;
        if (rest && !it.job) { it.away = true; continue; }
        if (it.ext && it.rules.type === 'match' && !rest) dropPending(it.did);
        off();
      }
    } finally { TR.busy = false; TR.cur = null; paint(); }
    if (!qHere()) roKick();
  }

  // ------------------------------------------------------------- scoring a game
  // Open Sage's decisions, as analyzeDecision takes them (its view, its score first).
  function botDecisions(G) {
    const out = [], base = { rules: G.rules, score: { me: G.score.bot, bot: G.score.me, crawford: G.crawford }, game: G.n };
    for (const P of G.pos) {
      const g = (side) => gOf(G.rules, G.score, G.crawford, P.cube, side);
      if (P.type === 'roll' && P.side === 'bot' && P.n > 1) out.push({ ...base, k: 'M', turn: P.turn, board: P.before, dice: P.dice, after: P.after, played: P.name, g: g('bot'), cube: { ...P.cube } });
      else if (P.type === 'nodouble' && P.side === 'bot') out.push({ ...base, k: 'R', turn: P.turn, board: P.board, g: g('bot'), cube: { ...P.cube } });
      else if (P.type === 'double' && P.side === 'bot') out.push({ ...base, k: 'D', turn: P.turn, board: P.board, g: g('bot'), cube: { ...P.cube } });
      else if (P.type === 'double') out.push({ ...base, k: { take: 'T', drop: 'P', beaver: 'B' }[P.answer], turn: P.turn, board: P.board, g: g('me'), cube: { ...P.cube } });
    }
    return out;
  }
  // A roll's luck: its best play's 1-ply equity minus the average over all 36 rolls (the equity before the roll).
  async function luckOf(P, G) {
    try {
      const v = await job({ cmd: 'luck', board: P.before, g: gOf(G.rules, G.score, G.crawford, P.cube, P.side) }, 'bg');
      let sum = 0, i = 0, got = 0; const [hi, lo] = P.dice;
      for (let a = 1; a <= 6; a++) for (let b = 1; b <= a; b++, i++) { sum += v[i] * (a === b ? 1 : 2); if (a === hi && b === lo) got = v[i]; }
      return { side: P.side, luck: got - sum / 36, cube: P.cube.value };
    } catch (e) { if (stopped(e)) return null; return { side: P.side, luck: 0, cube: P.cube.value, err: 1 }; }
  }
  async function scoreGame(x) {
    const G = x.G, mine = decisionsOf(G), theirs = botDecisions(G);
    if (x.pre) for (const d of mine) { const r = x.pre[d.turn + ':' + d.k]; if (r && !r.err) d.res = r; }
    const rolls = G.pos.filter((P) => P.type === 'roll' && P.turn > 1), lucks = [];
    await Promise.all([...mine, ...theirs].map((d) => analyzeDecision(d, 'bg')).concat(rolls.map((P) => luckOf(P, G).then((l) => { if (l) lucks.push(l); }))));
    if ([...mine, ...theirs].some((d) => !d.res) || lucks.length !== rolls.length) return null;
    return record(x, G, mine, theirs, lucks);
  }
  // The gap between the best choice and the next one (book plays from the book).
  function gapOf(d) {
    const r = d.res; if (!r || r.err) return null;
    if (d.k === 'M') {
      if (String(r.src || '').startsWith('XG book')) { const bk = bookFor(d); return bk && bk.plays.length > 1 ? bk.plays[1].err - bk.plays[0].err : null; }
      return r.cands && r.cands.length > 1 ? r.cands[0].e - r.cands[1].e : null;
    }
    if (d.k === 'R' || d.k === 'D') return Math.abs(r.nd - Math.min(r.dt, r.dp));
    const v = r.E ? [r.E.T, r.E.P, r.E.B].filter(Number.isFinite).sort((a, b) => b - a) : [];
    return v.length > 1 ? v[0] - v[1] : null;
  }
  function cubeKind(d) {
    const r = d.res; if (d.k === 'M' || !r || !(r.cost >= 0.0005)) return '';
    if (d.k === 'R') return r.best === 'Double' ? (Math.min(r.dt, r.dp) < 0.95 ? 'missed-DP' : 'missed-TG') : '';
    if (d.k === 'D') return r.best === 'No double' ? (r.nd >= 0.95 ? 'wrong-TG' : 'wrong-DP') : '';
    if (d.k === 'T') return r.best === 'Pass' ? 'wrong-take' : r.best === 'Beaver' ? 'missed-beaver' : '';
    return d.k === 'P' ? 'wrong-pass' : 'wrong-beaver';
  }
  // Your decision's XGID: the side on roll is you, or the doubler for a take decision (dice "D", as XG writes it).
  function xgidOf(d) {
    const take = 'TPB'.includes(d.k), xs = take ? 'bot' : 'me', sc = d.score || { me: 0, bot: 0 };
    const own = d.cube.owner === 0 ? 0 : d.cube.owner === xs ? 1 : 2;
    const x = R.xgid(d.board, { value: d.cube.value, owner: own }, d.k === 'M' ? d.dice : null, d.rules, { mine: take ? sc.bot : sc.me, theirs: take ? sc.me : sc.bot, crawford: !!sc.crawford });
    return take ? x.replace(/^(XGID=[^:]*:[^:]*:[^:]*:[^:]*:)00:/, '$1D:') : x;
  }
  function decRec(d) {
    const r = d.res; if (!r || r.err) return null;
    const take = 'TPB'.includes(d.k), owned = !!d.cube.owner, gap = gapOf(d), ck = cubeKind(d);
    const why = d.k === 'M' ? (r.counted ? '' : r.n > 1 ? 'flat' : 'forced') : d.k === 'R' ? ({ 'optional double': 'opt', 'obvious no double': 'nd', 'obvious too good': 'tg', 'very negative': 'low' }[r.why] || '') : '';
    const o = { t: d.turn, k: d.k, x: xgidOf(d), p: d.k === 'M' ? d.played : { R: owned ? 'No redouble' : 'No double', D: owned ? 'Redouble' : 'Double', T: 'Take', P: 'Pass', B: 'Beaver' }[d.k],
      b: String(r.best || ''), c: r4(+r.cost || 0), n: r.counted ? 1 : 0, pt: posType(take ? R.flip(d.board) : d.board, d.turn) };
    if (why) o.w = why;
    if (gap != null && Number.isFinite(gap)) o.g = r4(gap);
    if (ck) o.ck = ck;
    // errors keep their alternatives (for a quiz or a later look): the top plays with their costs, or the cube equities
    if (r.counted && r3(+r.cost || 0) >= CRIT) {
      if (d.k === 'M') {
        const bk = String(r.src || '').startsWith('XG book') ? bookFor(d) : null;
        o.top = bk ? bk.plays.slice(0, 5).map((p) => ({ m: R.notation(d.board, p.b, d.dice[0], d.dice[1]), c: r4(p.err) }))
          : (r.cands || []).slice(0, 5).map((p) => ({ m: p.name, c: r4(r.cands[0].e - p.e) }));
      } else o.eq = { nd: r4(r.nd), dt: r4(r.dt), dp: r4(r.dp), bv: r.beaver ? 1 : 0 };
    }
    return o;
  }
  // Totals over counted decisions (XG's PR counting).
  function sums(decs) {
    const s = { n: 0, nM: 0, nC: 0, lost: 0, lostM: 0, lostC: 0, err: 0, blun: 0, best: 0, crit: 0, critBest: 0 };
    for (const d of decs) {
      const r = d.res; if (!r || r.err || !r.counted) continue;
      const c = Math.max(0, +r.cost || 0), band = bandOf(c), g = gapOf(d);
      s.n++; s.lost += c; if (d.k === 'M') { s.nM++; s.lostM += c; } else { s.nC++; s.lostC += c; }
      if (band === 'blunder') s.blun++; else if (band === 'error') s.err++; else if (band === 'best') s.best++;
      if (g != null && r3(g) >= CRIT) { s.crit++; if (band === 'best') s.critBest++; }
    }
    for (const k of ['lost', 'lostM', 'lostC']) s[k] = r4(s[k]);
    return s;
  }
  function record(x, G, mine, theirs, lucks) {
    const rules = G.rules, cash = rules.type !== 'match', res = G.result || {};
    const pts = res.points ? (res.winner === 'me' ? res.points : -res.points) : 0;
    const L = { you: 0, them: 0, youPts: 0, themPts: 0, jokers: [0, 0], anti: [0, 0], rolls: [0, 0] };
    for (const l of lucks) {
      const i = l.side === 'me' ? 0 : 1; if (l.err) continue;
      L.rolls[i]++; L[i ? 'them' : 'you'] += l.luck; L[i ? 'themPts' : 'youPts'] += l.luck * l.cube;
      if (l.luck > JOKER) L.jokers[i]++; else if (l.luck < -JOKER) L.anti[i]++;
    }
    for (const k of ['you', 'them', 'youPts', 'themPts']) L[k] = r4(L[k]);
    return { v: V, bld: ROLLOUT.ENGINE_V, id: x.id, src: x.src || 'tile', at: new Date(x.at).toISOString(), added: new Date().toISOString(), type: cash ? 'cash' : 'match', len: cash ? 0 : rules.length,
      rules: cash ? { type: 'cash', jacoby: !!rules.jacoby, beavers: !!rules.beavers } : { type: 'match', length: rules.length },
      opp: x.opp || botName(x.ply), ply: x.ply || null, match: cash ? null : { id: x.matchId, n: G.n, score: [G.score.me, G.score.bot], crawford: !!G.crawford },
      res: { pts, kind: res.kind || 0, how: res.how || '' }, eng: `Open Sage ${ER_PLY}-ply`,
      you: sums(mine), them: sums(theirs), luck: L, lar: cash ? r4(pts - (L.youPts - L.themPts)) : null,
      // the game itself, for its review (as a JSON string: the database takes no arrays inside arrays)
      ev: { n: G.n, score: [G.score.me, G.score.bot], crawford: !!G.crawford, events: JSON.stringify(x.events) },
      decs: mine.map(decRec).filter(Boolean) };
  }

// ---- shared/rolls.js: the one rollout routine. Change it in shared/rolls.js only, then: python3 tools/build.py --write
// Which plays of a decision are rolled out, with what settings, what the engine is asked, and what comes of a cube's four parts (the
// user's design of 28 December 2026: docs/specs/2026-12-28-best-result-kept.md). It reads nothing of the page it is in: the plays, the
// settings and the engine's answers are arguments. A setting's n and cubeN can be made smaller (tests).
const ROLLOUT = (() => {
  const NEAR = 0.08, FIRST = 8, MOST = 12, PARTS = 4, ENGINE_V = '3.4.20261222.1';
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
  // ------------------------------------------------------------- rollout level (the user's request, 2026-11-28)
  // Your decisions only. Once a game has its 4-ply record, the decisions where a rollout can change the cost (your play
  // wasn't the 4-ply best, or another play came within 0.08; every counted cube decision) are rolled out by the one routine
  // (ROLLOUT above; 29 December 2026: the plays of its two rounds, 12 at most, where it was one round of 6). Turns 1-2 keep the
  // XG book (XG's own rollouts), races and bear-offs 4-ply. When a game is done, every result is kept in rolls/<its record's id>
  // (RL below), then its record takes the rolled-out costs (the 4-ply cost stays as c4, not shown) and
  // lvl 'ro'; until then Progress shows its 4-ply figures. Newest games first, while the tile is open (with it open on more
  // than one device, on the fastest: see DV); a game cut short carries on from its last decision (kept in the browser).
  const RO = { busy: false, cur: null, left: 0, jobs: 0, n: +window.BGP_RO_N || 360, cubeN: +window.BGP_RO_CUBEN || 432, cache: {} };   // (tests set fewer games)
  const roP = () => ({ ...ROLLOUT.standard, n: RO.n, cubeN: RO.cubeN });
  const RO_KEY = 'bgplay-ro', WIDE = 0.08, NOCONTACT = new Set(['race', 'bearoff']);
  try { RO.cache = JSON.parse(localStorage.getItem(RO_KEY) || '{}') || {}; } catch (e) { RO.cache = {}; }
  if (RO.cache._eng !== ROLLOUT.ENGINE_V) RO.cache = { _eng: ROLLOUT.ENGINE_V };     // (half a game rolled out by another engine build is not gone on with)
  const roSave = () => { try { if (Object.keys(RO.cache).some((k) => k !== '_eng')) localStorage.setItem(RO_KEY, JSON.stringify(RO.cache)); else localStorage.removeItem(RO_KEY); } catch (e) { saveWarn(e); } };   // redone next time; one warning a visit (S4)
  const roWants = (d) => !!(d.n && d.t > 2 && !NOCONTACT.has(d.pt) && (d.k !== 'M' || d.c >= 0.0005 || (d.g != null && d.g < WIDE)));
  const roPending = (r) => !!(r && r.v === V && r.lvl !== 'ro' && r.ev && Array.isArray(r.decs));
  const roList = () => [...TR.docs.values()].filter(roPending).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  // (29 December 2026) What the engine's builds before ROLLOUT.FIXED rolled out wrongly in a match is rolled out again, once, by itself: every
  // cube decision, and the plays at the scores the fault shows at, also where a full review's cost stands (its rollout had the same fault;
  // a cube decision away from those scores keeps the review's cost, and gets its own back into cd and eq). After the games that wait, and
  // never by a phone. Of a record: the decisions to do. The record's ro names the engine build from then on.
  function rdOf(r) {
    if (!r || r.v !== V || r.type !== 'match' || r.lvl !== 'ro' || !r.ev || !Array.isArray(r.decs) || !ROLLOUT.older((r.ro && r.ro.eng) || '0', ROLLOUT.FIXED)) return [];
    return r.decs.filter((d) => {
      const f = String(d.x || '').replace(/^XGID=/, '').split(':'), len = +f[8] || 0, cube = d.k !== 'M', bad = ROLLOUT.luck(len - (+f[5] || 0), len - (+f[6] || 0), 2 ** (+f[1] || 0), cube);
      return d.t > 2 && !NOCONTACT.has(d.pt) && (cube ? !!d.ro || (d.cd != null && bad) : bad && (!!d.ro || d.cd != null));
    });
  }
  const rdList = () => (DV.mob || gameActive() ? [] : [...TR.docs.values()].filter((r) => rdOf(r).length).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)));
  // (January 2027, the move from Open Sage 2.1 to 3.4; the user's choice) The games tracked with an older engine, scored and rolled out again, every
  // decision, so that an error rate rests on one engine. Only on a computer, only when its button on the Progress screen was pressed there (CV.on,
  // kept in this browser), after the games that wait, newest first. A game keeps its old record until its new one is whole. bld: the engine
  // build that made a record, from its 4-ply costs on; a record without one is older than that.
  const CV_KEY = 'bgplay-convert', CV = { on: false, n: 0, ms: 0, bad: new Set() };
  try { CV.on = localStorage.getItem(CV_KEY) === '1'; } catch (e) { /* storage off: it stops with the window */ }
  const cvOld = (r) => !!(r && r.v === V && (r.lvl === 'ro' || r.rv) && r.ev && Array.isArray(r.decs) && ROLLOUT.older(r.bld || '0', '3'));
  const cvAll = () => [...TR.docs.values()].filter((r) => cvOld(r) && !CV.bad.has(r.id)).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const cvList = () => (!CV.on || DV.mob || gameActive() ? [] : cvAll());
  const cvHead = (L) => L.find((r) => !DV.peers.some((p) => p.cur === r.id)) || L[0];          // (two computers converting: not the game the other is on)
  function cvSet(on) { CV.on = !!on && !DV.mob; try { if (CV.on) localStorage.setItem(CV_KEY, '1'); else localStorage.removeItem(CV_KEY); } catch (e) { saveWarn(e); }
    if (CV.on) CV.bad.clear(); else if (RO.conv) { RO.yield = true; if (ENG.pool) try { ENG.pool.cancelRo(); } catch (e) { /* gone */ } } paint(); roKick(); }
  // One game: scored as a finished game is (4-ply), then rolled out as one. null: the engine stopped; the game waits for the next time.
  async function cvRecord(r) {
    const at = () => new Date().toISOString(), was = r.you ? { n: r.you.n, lost: r.you.lost, err: r.you.err, blun: r.you.blun } : null, old = (r.ro && r.ro.eng) || '2.1';
    let x;
    try {
      const events = typeof r.ev.events === 'string' ? JSON.parse(r.ev.events) : r.ev.events;
      const G = R.replayGames({ games: [{ n: r.ev.n || 1, score: r.ev.score, crawford: !!r.ev.crawford, events }] }, r.rules, { botNoDoubles: true })[0];
      x = { id: r.id, src: r.src, at: Date.parse(r.at), rules: r.rules, ply: r.ply, opp: r.opp, matchId: r.match && r.match.id, G, events };
      if (!decisionsOf(G).length) throw new Error('no decisions');
    } catch (e) { CV.bad.add(r.id); note('convert: ' + String(e.message || e).slice(0, 60)); return false; }
    const four = await scoreGame(x); if (!four || RO.yield) return null;
    const rec = await roRecord({ ...four, added: r.added }, true); if (!rec) return null;
    return { ...rec, cv: { at: at(), eng: old, was }, ...(r.rv ? { rv: { ...r.rv, old: 1 } } : {}) };       // (rv: the review's costs were the older engine's; its mark stays, so that they are not taken again)
  }
  // The line on the Progress screen: how many games are left, the button, and how long it will take (from the games done here)
  const cvLeft = () => { const n = cvAll().length, per = CV.n ? CV.ms / CV.n : 0; return { n, per, h: per * n / 3600000 }; };
  function cvLine() {
    const { n, h } = cvLeft(); if (!n) return CV.bad.size ? `${plural(CV.bad.size, 'game')} could not be read again and keep the older engine's figures.` : '';
    const games = `${plural(n, 'game')} still ${n === 1 ? 'has' : 'have'} the older engine's figures (Open Sage 2.1).`;
    if (DV.mob) return `${games} A computer can bring them to 3.4: open Progress there.`;
    const long = h ? ` About ${h < 1 ? `${Math.max(1, Math.round(h * 60))} minutes` : `${h.toFixed(h < 10 ? 1 : 0)} hours`} left on this computer.` : '';
    return CV.on ? `<span class="run">Bringing your games to Open Sage 3.4: ${n} to go${RO.conv && RO.cur && RO.cur.n ? ` (this one ${RO.cur.done} of ${RO.cur.n})` : ''}.</span>${long} ${btn('Stop', 'PG.convert(0)', 'small')}`
      : `${games} Your error rate mixes both engines until they are brought to 3.4. It takes hours, in the background, while BG Play is open. ${btn('Bring them to 3.4 on this computer', 'PG.convert(1)', 'small')}`;
  }
  const roTodo = () => { const L = roList(); if (L.length) return L; const D = rdList(); return D.length ? D : cvList(); };
  async function roKick() {
    if (TARGET !== 'tile' || RO.busy || TR.busy || qHere() || !TR.loaded || ENG.state !== 'ready' || !ENG.pool || RO.off || window.BGP_NO_ROLLOUT || holdWork()) return;
    dvPeers();                                           // (2026-12-01, evening) the records' word is fresh, as the room's
    let list = roTodo(); if (!list.length) return;
    if (!dvMine() && !(sole() && cvOld(list[0]) && !roPending(list[0]) && !rdOf(list[0]).length)) return;   // another copy of the tile does them (see DV below); the conversion is this computer's own
    RO.busy = true; RO.yield = false; RO.left = list.length; RO.passAt = Date.now(); dvExtra(); dvTook(); paint(); dsWant();
    try {
      while (list.length && ENG.state === 'ready' && ENG.pool && !qHere() && !RO.yield) {
        // (2026-12-02: a phone back from 21 minutes in the background began rolling out a game the computer had finished
        // meanwhile, on what it knew from before) the record is read again first: a copy whose listener is late (hidden, or
        // just awake) may hold a game another copy has rolled out since, or one that is gone
        const r0 = roPending(list[0]) || rdOf(list[0]).length ? list[0] : cvHead(list); RO.conv = !roPending(r0) && !rdOf(r0).length;
        if (!(await roFresh(r0))) { list = roTodo(); RO.left = list.length; paint(); continue; }
        RO.cur = { id: r0.id, done: 0, n: 0 }; RO.gameAt = Date.now(); paint(); dsWant();   // the record shows the game soon (the claim)
        // (2026-12-01, evening) what the pass does, for the record's ro: the pool's jobs and their own ms, the threads, on
        // screen or not (a pass in a window hidden for long seemed 5 times slower while the short speed test was not)
        const P0 = ENG.pool, s0 = P0 ? { ...P0.roStat } : { jobs: 0, ms: 0 }, th = P0 ? roCap(P0.n) + P0.extra.length : 0, v0 = visible(), vn = DS.visN;
        const rec = RO.conv ? await cvRecord(r0) : await roRecord(r0);
        if (rec === false) { list = roTodo(); RO.left = list.length; paint(); continue; }        // (a game that can't be read again: left as it is)
        if (!rec) break;                                   // the engine stopped (a review opened), or another copy took over
        if (RO.conv) { CV.n++; CV.ms += Date.now() - RO.gameAt; }
        await store(rec);
        const P1 = ENG.pool, st = P1 ? P1.roStat : { jobs: 0, ms: 0 }, b0 = P1 === P0 ? s0 : { jobs: 0, ms: 0 };   // a restarted pool: what the new one counted
        DS.ro = { s: Math.round((Date.now() - RO.gameAt) / 1000), j: st.jobs - b0.jobs, ms: Math.round(st.ms - b0.ms), th, v: DS.visN !== vn || visible() !== v0 ? 'mix' : v0 ? 'on' : 'off', n: (rec.ro && +rec.ro.n) || 0 };
        // (2026-12-02: the last pass alone was overwritten by the next game before it could be read) the last three, in words
        DS.roH = (DS.roH || []).concat(`${DS.ro.n}d ${DS.ro.s}s ${DS.ro.v} ${iso().slice(11, 16)}`).slice(-3);
        DS.roN++; DS.roLast = iso(); DS.roSecs = Math.round((Date.now() - RO.gameAt) / 1000); dsWant();   // for the status record
        list = roTodo(); RO.left = list.length; paint();
      }
    } finally { RO.busy = false; RO.conv = false; RO.cur = null; RO.yield = false; RO.last = Date.now(); paint(); dsWant(); }
  }
  // Is this record still waiting for its rollout, as the database has it now? False when it was rolled out or deleted
  // meanwhile (this copy's own record follows). With no database, a record not sent yet, or a read that fails: true.
  async function roFresh(r) {
    if (!TR.db || TR.out.some((o) => o.id === r.id)) return true;
    try {
      const d = await TR.db.doc('progress/' + r.id).get(), x = d && d.exists !== false && typeof d.data === 'function' ? d.data() : null;
      if (!x) { if (d && d.exists === false) { TR.docs.delete(r.id); if (window.BQ) BQ.refresh(); return false; } return true; }
      if (x.v === V && !roPending(x) && !rdOf(x).length && !(CV.on && cvOld(x))) { TR.docs.set(r.id, x); if (window.BQ) BQ.refresh(); return false; }
      return true;
    } catch (e) { return true; }
  }
  // This copy starts rolling out because the copy that would lead is stalled (see dvPeers): noted in its status record.
  function dvTook() {
    if (!DV.room && !DS.db) return;                      // (2026-12-01, evening) a stalled record peer too, and with no room
    const raw = dvPick(dvCands(true)), p = raw && !raw.me ? DV.peers.find((x) => x.peer === raw.peer) : null;
    if (p && p.stalled) note('took-over:' + p.label);
  }
  // A rollout job finished: counted (the others see this copy's progress, job by job) and the watchdog's clock reset.
  // At most one presence send from here every 5 s (a computer finishing 8 rollouts at once; the room's rate limit is
  // unknown): the count is kept for every job, and the beat and the other callers send it as before.
  const PR_EVERY = +window.BGP_PR_EVERY || 5000;
  const roJob = (pr) => pr.then((x) => { RO.jobs++; RO.jobAt = Date.now(); if (RO.jobAt - (RO.prAt || 0) >= PR_EVERY) { RO.prAt = RO.jobAt; RO.prSends = (RO.prSends || 0) + 1; dvPresence(); } return x; });
  // your decisions of a record, as analyzeDecision takes them
  function roMine(r) {
    const ev = typeof r.ev.events === 'string' ? JSON.parse(r.ev.events) : r.ev.events;
    return decisionsOf(R.replayGames({ games: [{ n: r.ev.n || 1, score: r.ev.score, crawford: !!r.ev.crawford, events: ev }] }, r.rules, { botNoDoubles: true })[0]);
  }
  async function roRecord(r, cv) {          // cv: a game being converted (cvRecord), not the record the database has
    const again = r.lvl === 'ro', want = again ? rdOf(r) : r.decs.filter(roWants), done = RO.cache[r.id] || (RO.cache[r.id] = {}), now = () => new Date().toISOString();
    let mine = [];
    if (want.length) {
      try { mine = roMine(r); } catch (e) { delete RO.cache[r.id]; roSave(); return { ...r, lvl: 'ro', ro: { ...(again ? r.ro : {}), at: now(), n: 0, eng: ROLLOUT.ENGINE_V, err: String(e.message || e).slice(0, 120) } }; }
    }
    const had = want.length ? (await rlRead(r.id, true)) || {} : {};          // (a High can have rolled a decision out before this game's turn came)
    RO.cur.n = want.length; RO.cur.done = want.filter((x) => done[x.t + ':' + x.k]).length; paint();
    // A decision has 2-6 rollouts, so a copy with more workers (a computer, see dvExtra) works on a few at once: about
    // one decision per 3 rollouts it may run. The engine stopping (a review opened) or another copy taking over (RO.yield)
    // ends the pass; the decisions done stay in the browser for next time.
    const todo = want.filter((x) => !done[x.t + ':' + x.k]), P = ENG.pool, lanes = Math.max(1, Math.round(((P ? roCap(P.n) + P.extra.length : 1)) / 3));
    RO.lanes = lanes;
    let halt = false;
    const one = async (old) => {
      const key = old.t + ':' + old.k, d = mine.find((x) => x.turn === old.t && x.k === old.k);
      let res = null;
      if (d) { try { res = d.k === 'M' ? await roPlay(d) : await roCube(d); } catch (e) { if (stopped(e)) { halt = true; return; } res = 'keep'; } }
      if (!res) { if (!ENG.pool || ENG.state !== 'ready') { halt = true; return; } res = 'keep'; }
      let o = null;
      if (res !== 'keep') { d.res = d.k === 'M' ? rlMore(d, res, rlOf(had, old.t + d.k)) : res; o = decRec(d); }
      done[key] = o ? { ...o, n: 1, ...(old.w ? { w: old.w } : {}), c4: old.c4 != null ? old.c4 : old.c, ro: 1, all: res.all } : { ...old };   // a decision that can't be rolled out keeps 4-ply (all: the whole result, for `rolls`)
      roSave(); RO.cur.done++; paint();
    };
    await Promise.all(Array.from({ length: Math.min(lanes, todo.length) }, async () => { while (todo.length && !halt && !RO.yield) await one(todo.shift()); }));
    if (halt || RO.yield || want.some((x) => !done[x.t + ':' + x.k])) return null;
    const adds = [], ofK = (x) => done[x.t + ':' + x.k], lean = ({ all, ...x }) => x;
    for (const x of want) { const o = ofK(x); if (o && o.all) adds.push({ key: x.t + x.k, ...(x.k === 'M' ? { rows: ROLLOUT.unpackPlays(o.all) } : { L: ROLLOUT.unpackCube(o.all) }) }); }
    const now1 = cv ? r : TR.docs.get(r.id) || r, rv = !!now1.rv; let moved = 0; const said = [];
    // the results first, so that whoever finds the record rolled out finds them (n: how many decisions; all: every one of the record's)
    const keep = (decs) => rlAdd(r.id, adds, rlMeta('standard', 'tracking'), (D) => { const L = decs.filter((x) => x.ro); return L.every((x) => D[x.t + x.k]) ? { all: 1, n: L.length } : { n: L.filter((x) => D[x.t + x.k]).length }; });
    if (!again) {
      if (rv) { delete RO.cache[r.id]; roSave(); return null; }     // the review's costs came meanwhile: they stay
      const decs = r.decs.map((x) => (ofK(x) ? lean(ofK(x)) : x)); await keep(decs);
      delete RO.cache[r.id]; roSave();
      return { ...r, decs, you: sumsRec(decs), lvl: 'ro', ro: { at: now(), n: want.length, games: RO.n, cube: RO.cubeN, eng: ROLLOUT.ENGINE_V } };
    }
    const decs = now1.decs.map((x) => {
      const o0 = want.some((w) => w.t === x.t && w.k === x.k) && ofK(x), o = o0 && lean(o0); if (!o || !o0.all) return x;
      const f = String(x.x).replace(/^XGID=/, '').split(':'), len = +f[8] || 0, own = x.cd != null && x.k !== 'M' && !ROLLOUT.luck(len - (+f[5] || 0), len - (+f[6] || 0), 2 ** (+f[1] || 0), true);
      if (own) return { ...x, cd: o.c, ...(x.eq || o.eq ? { eq: o.eq || x.eq } : {}) };          // the review's cost stays
      if (Math.abs(o.c - x.c) >= 0.010) { moved++; said.push(`${x.t}${x.k} ${x.c.toFixed(3)}>${o.c.toFixed(3)}`); }
      return { ...o, n: x.n, ...(x.w ? { w: x.w } : {}), c4: x.c4 != null ? x.c4 : o.c4 };
    });
    await keep(decs); delete RO.cache[r.id]; roSave(); rdSay(want.length, moved, said);
    return { ...now1, decs, you: sumsRec(decs), ro: { ...(now1.ro || {}), eng: ROLLOUT.ENGINE_V, redo: { at: now(), n: want.length, moved } } };
  }
  // what was done again, in a few words for the device's status record (kept in the browser: it is read some time later)
  const RD_KEY = 'bgplay-redo';
  function rdSay(n, moved, said) {
    let x = { g: 0, n: 0, m: 0, l: [] }; try { x = JSON.parse(localStorage.getItem(RD_KEY) || 'null') || x; } catch (e) { /* from nothing */ }
    x = { g: x.g + 1, n: x.n + n, m: x.m + moved, l: x.l.concat(said).slice(-12) }; try { localStorage.setItem(RD_KEY, JSON.stringify(x)); } catch (e) { /* storage off */ } RO.redo = x; dsWant();
  }
  const rdStr = () => { let x = RO.redo; if (x === undefined) { try { x = JSON.parse(localStorage.getItem(RD_KEY) || 'null'); } catch (e) { x = null; } RO.redo = x; } return x ? `${x.g}g ${x.n}d, ${x.m} moved 0.010 or more${x.l.length ? ': ' + x.l.join(', ') : ''}`.slice(0, 260) : null; };
  // A checker play: the 4-ply ranking again (the record keeps only the costs), then the plays of the two rounds rolled out, the play
  // made always in. all: the whole result, packed.
  async function roPlay(d) {
    const rk = await moveRank(d, 'ro');
    if (!rk || rk.plays.length < 2) return null;
    const P = roP(), ro = new Map(), at = (p, k) => (k === 5 ? (ro.has(p) ? ro.get(p).e : null) : p.e[k] == null ? null : p.e[k]);
    const roll = async (L) => { const out = await Promise.all(L.map((x) => roJob(job(ROLLOUT.play(x.p.b, P, d.g), 'ro')))); L.forEach((x, i) => ro.set(x.p, ROLLOUT.got(out[i]))); };
    const one = ROLLOUT.first(ROLLOUT.order(rk.plays, at, 4), (x) => R.same(x.p.b, d.after)); await roll(one);
    await roll(ROLLOUT.second(ROLLOUT.order(rk.plays, at, 5), (x) => ro.has(x.p), one.length));
    return playRes(d, [...ro].map(([p, x]) => ({ b: p.b, name: R.notation(d.board, p.b, d.dice[0], d.dice[1]), ...x })), rk.plays.length);
  }
  // a play's result from its rolled-out plays [{ b, name, e, se, p }]; null when yours is not among them
  function playRes(d, L, n) {
    const rows = L.slice().sort((a, b) => b.e - a.e), played = rows.find((x) => x.b && R.same(x.b, d.after)); if (!played) return null;
    return { cost: Math.max(0, rows[0].e - played.e), counted: true, best: rows[0].name, bestB: rows[0].b, src: 'rollout', cands: rows, playedE: played.e, n, ply: 'ro', all: ROLLOUT.packPlays(rows.map((x) => ({ n: x.name, e: x.e, se: x.se, p: x.p }))) };
  }
  // A cube decision (the doubler's board, as at 4-ply): no double and double/take rolled out; double/pass is +1.
  async function roCube(d) {
    return roCubeRes(d, ROLLOUT.cubeOf(await Promise.all(ROLLOUT.cube(d.board, roP(), d.g).map((m) => roJob(job(m, 'ro')))), d.g));
  }
  function roCubeRes(d, L) {
    const res = cubeRes(d, L, 'ro');
    res.counted = true; res.why = ''; res.all = ROLLOUT.packCube(L);                       // counted at 4-ply, so it stays counted
    return res;
  }
  // ------------------------------------------------------------- the rollouts kept (29 December 2026: docs/specs/2026-12-28-best-result-kept.md)
  // Every result of a rollout of a game's decision, in a document of its own, rolls/<the record's id> { v 1, id, at, all, n, sets
  // { <a>: { kind, games, cube, parts, cut, ply, seed, engine, dev, name, by, at } }, d { <turn and kind>: { s, p } or { s, c } } }: written by the
  // tracking above ('a') before the record says 'ro', and by whatever rolls a decision out later: a Medium or High, "Roll out" by hand.
  // Nothing listens to it and nothing reads it at the start. A decision's key: 41M, 12R, 12D, 17T, 17P, 17B, with 'o' in front for the
  // opponent's. This is the one door to it: rlRead, rlGive, rlAdd (PG.rolls).
  // A write is a change of the decisions it is about and no more, so two devices that add to one document lose nothing. One that fails is
  // kept in this browser (RL.out) and sent again when the database answers; what this copy knows (RL.m) has it at once.
  const RL_KEY = 'bgplay-rolls', RL_WAIT = +window.BGP_RL_WAIT || 5000, RL = { m: new Map(), p: new Map(), out: {}, line: Promise.resolve(), n: { get: 0, put: 0 } };
  try { RL.out = JSON.parse(localStorage.getItem(RL_KEY) || '{}') || {}; } catch (e) { RL.out = {}; }
  const rlSave = () => { try { localStorage.setItem(RL_KEY, JSON.stringify(RL.out)); } catch (e) { saveWarn(e); } };
  const rlNo = (e) => !!e && (e.code === 'invalid_argument' || e.code === 'not_found'), rlLater = (f, ms) => (window.BGP_later ? BGP_later(f, ms) : setTimeout(f, ms));
  // a document with a change put into it (a decision's entry is replaced whole)
  function rlMerge(D, id, x) { const o = D || { v: 1, id }; return { ...o, ...x, sets: { ...o.sets, ...x.sets }, d: { ...o.d, ...x.d } }; }
  const rlPlain = (x) => JSON.parse(JSON.stringify(x));
  async function rlGet(id) {          // { ok, d }: the store's own word
    RL.n.get++; const a = await TR.db.doc('rolls/' + id).get(), x = a && a.exists !== false && typeof a.data === 'function' ? a.data() : null;
    return { ok: !(a && a.metadata && a.metadata.fromCache === true), d: x && x.v === 1 ? rlPlain(x) : null };
  }
  // A record's document: kept for the visit; fresh: read again. No answer in RL_WAIT, no database, none there: null, and all goes on without
  async function rlRead(id, fresh) {
    if (!id || TARGET !== 'tile' || (!fresh && RL.m.has(id))) return RL.m.get(id) || null;
    if (!TR.db) return RL.out[id] ? rlMerge(null, id, RL.out[id]) : RL.m.get(id) || null;
    if (fresh || !RL.p.has(id)) {
      const p = rlGet(id).then((a) => { if (a.d || a.ok) RL.m.set(id, RL.out[id] ? rlMerge(a.d, id, RL.out[id]) : a.d); }, () => {}).then(() => { if (RL.p.get(id) === p) RL.p.delete(id); });
      RL.p.set(id, p);
    }
    let w = 0; await Promise.race([RL.p.get(id), new Promise((r) => { w = rlLater(r, RL_WAIT); })]); (window.BGP_later ? BGP_later.clear : clearTimeout)(w); return RL.m.get(id) || null;
  }
  async function rlStore(id, x) {
    if (!TR.db) throw new Error('no database');
    const D = TR.db.doc('rolls/' + id); RL.n.put++;
    for (let n = 0; ; n++) {
      if (typeof D.update === 'function') try { await D.update(x); return; } catch (e) { if (!rlNo(e) || n >= 5) throw e; }
      // none yet: made by one device alone (the lease); another then finds it there
      const holder = `${DS.id}:rolls`; let got = null, lease = typeof D.acquire === 'function';
      if (lease) try { got = await D.acquire({ holder, ttlMs: 10000 }); } catch (e) { if (!e || e.code !== 'capability_removed') throw e; lease = false; }
      if (lease && !(got && got.acquired)) { if (n >= 5) throw new Error('another device was at it'); await new Promise((r) => rlLater(r, 1500)); continue; }
      const a = await rlGet(id); if (!a.ok) throw Object.assign(new Error('the database did not answer'), { code: 'unavailable' });
      if (a.d && typeof D.update === 'function') continue;
      await D.set(rlPlain(rlMerge(a.d, id, x))); if (lease) Promise.resolve().then(() => D.acquire({ holder, ttlMs: 1000 })).catch(() => {}); return;
    }
  }
  function rlPut(id, x0) {
    const x = rlPlain(x0); RL.m.set(id, rlMerge(RL.m.get(id), id, x));
    return (RL.line = RL.line.then(() => rlStore(id, x)).then(() => true, () => { RL.out[id] = RL.out[id] ? rlMerge(RL.out[id], id, x) : x; rlSave(); return false; }));
  }
  function rlFlush() {
    for (const id of Object.keys(RL.out)) RL.line = RL.line.then(async () => { const x = RL.out[id]; if (!x || !TR.db) return; const { v, id: i, ...c } = x; await rlStore(id, c); if (RL.out[id] === x) { delete RL.out[id]; rlSave(); } }).catch(() => {});
  }
  const RL_CUT = { quick: { cut: 5, ply: '1' }, standard: { cut: 7, ply: '3, then 2 after two half-rolls' } };
  const rlMeta = (kind, by, o = {}) => { const P = kind === 'quick' ? ROLLOUT.quick : roP(); return { kind, games: P.n, cube: ROLLOUT.cubeGames(P), parts: 4, ...RL_CUT[kind], seed: 1, engine: ROLLOUT.ENGINE_V, dev: DS.id, name: String(o.name || DV.name || ''), by, at: new Date().toISOString() }; };
  // a decision's kept set: { kind, engine, by, name, at, games, rows [{ n, e, se, p, s }] } or { ..., L }
  function rlOf(D, key) {
    const x = D && D.d && D.d[key], m = x && D.sets && D.sets[x.s]; if (!m) return null;
    return { kind: m.kind, engine: m.engine, by: m.by, name: m.name, at: m.at, games: x.c ? m.cube : m.games, ...(x.c ? { L: ROLLOUT.unpackCube(x.c) } : { rows: ROLLOUT.unpackPlays(x.p, x.s) }) };
  }
  // Sets given to a document by the ladder (ROLLOUT.over); list: [{ key, rows } or { key, L }], fin(d): what else is written once the
  // decisions are known. -> the keys that were taken
  async function rlAdd(id, list, meta, fin) {
    if (!list.length && !fin) return [];
    const D = (await rlRead(id, true)) || {}, sets = D.sets || {}, sid = meta.by === 'tracking' && !sets.a ? 'a' : 'b' + Math.random().toString(36).slice(2, 6).padEnd(4, '0'), out = {};
    for (const { key, rows, L } of list) {
      const x = (D.d || {})[key], how = ROLLOUT.over(x && sets[x.s], meta); if (!how) continue;
      if (how === 'new') { out[key] = L ? { s: sid, c: ROLLOUT.packCube(L) } : { s: sid, p: ROLLOUT.packPlays(rows) }; continue; }
      if (L || !x.p) continue; const have = ROLLOUT.unpackPlays(x.p, x.s), more = rows.filter((r) => !have.some((h) => h.n === r.n));
      if (more.length) out[key] = { s: x.s, p: ROLLOUT.packPlays([...have, ...more.map((r) => ({ ...r, s: sid }))], x.s) };
    }
    const keys = Object.keys(out), f = fin ? fin({ ...D.d, ...out }) : {}; if (!keys.length && !Object.keys(f).some((k) => D[k] !== f[k])) return [];
    await rlPut(id, { at: meta.at, ...f, sets: keys.length ? { [sid]: meta } : {}, d: out }); return keys;
  }
  // The board after a play, from its name as BG Play writes it (his 34 kept names agreed with the page's); null: not found by it
  function rlAfter(board, dice, name) {
    const flat = (s) => String(s).toLowerCase().replace(/\*/g, '').split(/\s+/).flatMap((t) => { const m = /^(.*?)\((\d)\)$/.exec(t); return m ? Array(+m[2]).fill(m[1]) : [t]; }).sort().join(' ');
    let near = null; for (const e of R.legalPlays(board, dice[0], dice[1]).plays.values()) { const n = R.notation(board, e.board, dice[0], dice[1]); if (n === name) return e.board; if (!near && flat(n) === flat(name)) near = e.board; }
    return near;
  }
  // tracking's result with the plays another rollout of this decision had beside its own (the same kind, the same engine build)
  function rlMore(d, res, k) {
    if (!k || !k.rows || k.kind !== 'standard' || k.engine !== ROLLOUT.ENGINE_V || k.rows.every((x) => res.cands.some((c) => c.name === x.n))) return res;
    const L = k.rows.filter((x) => !res.cands.some((c) => c.name === x.n)).map((x) => ({ name: x.n, b: rlAfter(d.board, d.dice, x.n), e: x.e, se: x.se, p: x.p })).filter((x) => x.b);
    return playRes(d, res.cands.concat(L), res.n) || res;
  }
  // ---- for the review page, the quiz and the jobs. it: a review's item (its board, dice and side); view 'cube': the cube before a roll
  const rlKey = (it, view) => { const m = /:(\d+):([MRDTPB])$/.exec(it.id) || /-(\d+)([MRDTPB])$/.exec(it.id);          // (a review's '1:41:M', the quiz's 'quiz:p-<record>-41M')
    return m ? (it.who === 'bot' && 'MR'.includes(m[2]) ? 'o' : '') + m[1] + (view === 'cube' ? 'R' : m[2]) : ''; };
  const rlHas = (rec) => !!rec && TARGET === 'tile' && !/^pf/.test(rec);          // (a round of Play From Position has no record: its rollouts are kept in `pos`)
  // what is kept of a decision, in the shape the review page has for what was rolled out (rvRoNow), plays with the board after them
  async function rlGive(rec, it, view, fresh) {
    if (!rlHas(rec)) return null; const k = rlOf(await rlRead(rec, fresh), rlKey(it, view)); if (!k) return null;
    const P = k.kind === 'quick' ? ROLLOUT.quick : ROLLOUT.standard, eng = k.engine === ROLLOUT.ENGINE_V ? {} : { eng: k.engine }, o = { kind: k.kind, engine: k.engine, by: k.by, name: k.name, at: k.at, games: k.games };
    if (k.L) { const L = k.L; return { ...o, ro: { label: `${P.cubeLabel.replace(/\d+ games/, `${k.games} games`)} · ±${Math.max(L.nd_se, L.dt_se).toFixed(3)}`, preset: P.preset, ...eng, L: [L.equity_nd, L.equity_dt, L.equity_dp, L.is_beaver ? 1 : 0, ...L.probs, L.nd_se, L.dt_se].join(' ') } }; }
    return { ...o, ro: { label: P.label.replace(/\d+ games/, `${k.games} games`), preset: P.preset, ...eng }, rows: k.rows.map((r) => ({ n: r.n, b: rlAfter(it.board, it.dice, r.n), roe: r.e, rose: r.se, rop: r.p.join(' '), rops: P.preset, ...eng })) };
  }
  // ... and one rolled out since: s: { by, name, ro, rows } in that shape. -> true when the document took it; the record follows
  async function rlTake(rec, it, view, s) {
    if (!rlHas(rec) || !s || !s.ro || !(s.ro.L || (s.rows || []).length)) return false;
    const key = rlKey(it, view); if (!key || s.ro.eng) return false; const kind = ROLLOUT.kindOf(s.ro.preset), num = (t) => String(t || '').split(' ').filter(Boolean).map(Number); let one;
    if (s.ro.L) { const [nd, dt, dp, bv, a, b, c, d, e, x, y] = num(s.ro.L); one = { key, L: { equity_nd: nd, equity_dt: dt, equity_dp: dp, is_beaver: !!bv, probs: [a, b, c, d, e], nd_se: x, dt_se: y } }; }
    else one = { key, rows: s.rows.filter((r) => r.rops === s.ro.preset && !r.eng).map((r) => { const b = r.b || rlAfter(it.board, it.dice, r.n); return { n: b ? R.notation(it.board, b, it.dice[0], it.dice[1]) : r.n, e: r.roe, se: r.rose, p: num(r.rop) }; }) };
    if (one.rows && !one.rows.length) return false;
    const took = await rlAdd(rec, [one], rlMeta(kind, s.by === 'hand' ? 'hand' : 'explanation', { name: s.name })); if (took.length) await rlFollow(rec, key);
    return took.length > 0;
  }
  // The record after its decision's kept set: another cost or best play than it has (a second round on an old game that found a better play)
  // goes into it, as a review's costs do (adopt), never where those stand. Not for the book's turns nor where no contact is left.
  async function rlFollow(id, key) {
    const m = /^(\d+)([MRDTPB])$/.exec(key), k = m && rlOf(RL.m.get(id), key); if (!k || k.kind !== 'standard' || k.engine !== ROLLOUT.ENGINE_V) return;
    if (!TR.out.some((x) => x.id === id)) await recNow(id); const r = TR.docs.get(id), i = r && r.lvl === 'ro' && r.ev ? r.decs.findIndex((x) => x.t === +m[1] && x.k === m[2]) : -1, old = i >= 0 ? r.decs[i] : null;
    if (!old || !old.n || old.cd != null || old.t <= 2 || NOCONTACT.has(old.pt)) return;
    let d; try { d = roMine(r).find((x) => x.turn === old.t && x.k === old.k); } catch (e) { return; } if (!d) return;
    d.res = k.L ? roCubeRes(d, k.L) : playRes(d, k.rows.map((x) => ({ name: x.n, b: rlAfter(d.board, d.dice, x.n), e: x.e, se: x.se, p: x.p })), 2); const o = d.res && decRec(d);
    if (!o || (o.c === old.c && o.b === old.b)) return;
    const decs = r.decs.slice(); decs[i] = { ...o, n: 1, ...(old.w ? { w: old.w } : {}), c4: old.c4 != null ? old.c4 : old.c, ro: 1 };
    await store({ ...r, decs, you: sumsRec(decs) });
  }
  // A record's totals from its decisions (as sums, from the stored costs).
  function sumsRec(decs) {
    const s = { n: 0, nM: 0, nC: 0, lost: 0, lostM: 0, lostC: 0, err: 0, blun: 0, best: 0, crit: 0, critBest: 0 };
    for (const d of decs) {
      if (!d.n) continue;
      const c = Math.max(0, +d.c || 0), band = bandOf(c);
      s.n++; s.lost += c; if (d.k === 'M') { s.nM++; s.lostM += c; } else { s.nC++; s.lostC += c; }
      if (band === 'blunder') s.blun++; else if (band === 'error') s.err++; else if (band === 'best') s.best++;
      if (d.g != null && r3(d.g) >= CRIT) { s.crit++; if (band === 'best') s.critBest++; }
    }
    for (const k of ['lost', 'lostM', 'lostC']) s[k] = r4(s[k]);
    return s;
  }
  // ------------------------------------------------------------- a full review's costs (the user's request, 2026-11-28)
  // A game with a full review has two sets of rolled-out costs, this device's and the review's, a few tenths of ER
  // apart because each rollout meets its own dice. The review's are the record. When a saved game's review brings its
  // decisions (the field review_costs of games/<id>, written by the review from `bgkit.py er --json`: every decision of
  // yours with its cost and whether it counts), each record of that game takes the review's cost and counting for the
  // decisions the two share (matched by turn and kind), keeps its own cost as cd, and is marked rv; a record not yet
  // rolled out here no longer needs to be. Progress and the review then show the same error rate.
  const ADOPT = new Map();
  function adopt(e, costs) {
    if (!e || !e.id || !costs) return;
    ADOPT.set(e.id, { id: e.id, kind: e.kind, costs });
    tryAdopt();
  }
  function tryAdopt() {
    if (!TR.loaded) return;
    for (const [key, a] of [...ADOPT]) {
      let list; try { list = typeof a.costs === 'string' ? JSON.parse(a.costs) : a.costs; } catch (err) { ADOPT.delete(key); continue; }
      const decs = list && Array.isArray(list.decisions) ? list.decisions : null;
      if (!decs) { ADOPT.delete(key); continue; }
      const stamp = `${list.n}:${list.total}`, games = new Map();
      for (const d of decs) { if (!games.has(d.g)) games.set(d.g, new Map()); games.get(d.g).set(`${d.t}:${d.k}`, d); }
      let missing = false;
      for (const [g, m] of games) {
        const id = a.kind === 'match' ? `${a.id}-g${g}` : a.id, r = TR.docs.get(id);
        if (!r || r.v !== V || !Array.isArray(r.decs)) { missing = true; continue; }
        if (r.rv && r.rv.stamp === stamp) continue;
        const rec = JSON.parse(JSON.stringify(r)); let n = 0;
        for (const d of rec.decs) {
          const x = m.get(`${d.t}:${d.k}`); if (!x) continue;
          if (d.cd == null) d.cd = d.c;
          d.c = Math.max(0, +x.c || 0); d.n = x.n ? 1 : 0; n++;
          if (d.k === 'M') { if (x.b) d.b = String(x.b); } else if (d.c < 0.0005) d.b = d.p; else if (d.b === d.p && x.b) d.b = String(x.b);
          if (Array.isArray(d.top)) for (const t of d.top) if (t.m === d.p) t.c = r4(d.c);
        }
        if (!n) continue;
        rec.you = sumsRec(rec.decs); rec.lvl = 'ro'; rec.rv = { stamp, at: new Date().toISOString(), n, er: list.er };
        delete RO.cache[rec.id]; roSave();
        store(rec);
      }
      if (!missing) ADOPT.delete(key);
    }
  }
  // For the end panel, the review and the Full reviews list: a game's record, its costs once rolled out, a saved game's ER.
  const recIdOf = (gm, M) => (gm.rules.type === 'match' && M ? `${M.id}-g${gm.n}` : gm.id);
  const recOf = (gm, M) => TR.docs.get(recIdOf(gm, M)) || null;
  // part (S4 build 2): the decisions of the games whose records are rolled out, the others left out (a saved match rolled
  // out in part); without it, every game's or null.
  function costsFor(pairs, part) {
    const recs = pairs.map(([, id]) => TR.docs.get(id)), ok = (r) => !!(r && r.lvl === 'ro');
    if (!part && (!recs.length || !recs.every(ok))) return null;
    return pairs.flatMap(([g], i) => (ok(recs[i]) ? recs[i].decs.map((d) => decCost(recs[i], g, d)) : []));
  }
  // (S4 build 2, B2) A decision's cost for the review, with what the record keeps of its rollout (ro): for a decision
  // rolled out here, its rolled-out cost and best play and, for an error (0.020 or more), the rollout's top plays with
  // their costs (top) or the cube's equities (eq), and the games of the record's rollout when it says; for one whose cost
  // came from a full review (cd kept), that cost and best play. A decision at 4-ply or from the
  // book has none. The review shows it above its own 4-ply list (review.js rvRoBlock) for a game tracked before the results were kept
  // (29 December 2026: RL above): with them there, the page's own list is the one table.
  function roOf(r, d) {
    if (d.cd == null && !d.ro) return null;
    const x = { src: d.cd != null ? 'rv' : 'ro', k: d.k, c: d.c, b: d.b, p: d.p };       // (K26) a full review's cost keeps the record's list too
    if (Array.isArray(d.top) && d.top.length) x.top = d.top;
    if (d.eq) x.eq = d.eq;
    if (r.ro && +r.ro.games) x.games = +r.ro.games;
    if (r.ro && +r.ro.cube) x.cube = +r.ro.cube;
    return x;
  }
  const decCost = (r, g, d) => { const x = roOf(r, d); return { g, t: d.t, k: d.k, c: d.c, n: d.n, b: d.b, ...(x ? { ro: x } : {}) }; };
  const nGames = new Map();
  function erOf(e) {
    if (!e || !e.id) return null;
    let ids = [e.id];
    if (e.kind === 'match') {
      let n = nGames.get(e.id); if (n == null) { try { n = R.checkBgPlayMat(e.mat).games.length; } catch (err) { n = 0; } nGames.set(e.id, n); }
      ids = Array.from({ length: n }, (_, i) => `${e.id}-g${i + 1}`);
    }
    const recs = ids.map((id) => TR.docs.get(id));
    if (!recs.length || recs.some((r) => !r || r.lvl !== 'ro')) return null;
    const n = recs.reduce((a, r) => a + r.you.n, 0), lost = recs.reduce((a, r) => a + r.you.lost, 0);
    return { er: n ? (lost * 500) / n : 0, n, total: lost };
  }

  // ------------------------------------------------------------- devices (the user's request, 2026-11-28)
  // With the tile open on more than one device (a computer and a phone, say), the rollouts go to the fastest. Each copy
  // keeps its state in the room's presence (who has the page open right now; nothing is stored): the device, how fast it
  // rolls out (a short test rollout when its engine starts, times the rollouts it can run at once), whether it is ready,
  // and the game it is rolling out. Only the fastest ready copy rolls out; the others leave the rollouts to it (one in
  // the middle of a game stops, its finished decisions kept in that browser) and say where they are going. When that
  // copy closes, or goes quiet for 3 minutes (a computer asleep), the next fastest takes over; one that was ready in the
  // last 2 minutes keeps its turn (a review open on it, say). The 4-ply records stay with the device a game was played
  // on. Without the room (no connection) each copy rolls out on its own, as before. On a computer, the copy rolling out
  // adds workers that take only rollouts, up to 8 at once with two cores left over, and lets them go 2 minutes after.
  // 2026-12-01 (a computer's copy stopped for 9 hours with nothing to say why): any number of copies; each device has a
  // name and an id (bgplay-dev) and a status record in the database (devices/<id>, see DS); a clock in a worker
  // (clock.js) that a hidden window doesn't slow down drives the beat, the kick and the watchdogs; the speed is measured
  // again when the window is hidden or shown and after a silence; a copy that keeps the turn but makes no progress for
  // 5 minutes loses it (stalled), and a copy rolling out keeps it unless another is over 1.25 times as fast; a copy whose
  // own rollouts stop restarts its engine; the progress listener is set again when the others have newer records; and
  // on a computer, as a last resort, the page reloads itself when idle (see dvRecover).
  const PROTO = 1, BEAT = +window.BGP_DV_BEAT || 30000, STALE = +window.BGP_DV_STALE || 180000, GRACE = 120000,
    SETTLE = +window.BGP_DV_SETTLE || 3000, RO_THREADS = 8, EXTRA_IDLE = +window.BGP_RO_IDLE || 120000;   // (tests set shorter times)
  const TICK = +window.BGP_TICK || Math.min(15000, Math.round(BEAT / 2)), GAP = +window.BGP_GAP || 120000,
    STALL = +window.BGP_DV_STALL || 300000, RO_STALL = +window.BGP_RO_STALL || 300000, RESTART = +window.BGP_RESTART_GAP || 600000,
    HIDE_BENCH = +window.BGP_HIDE_BENCH || 60000, SHOW_BENCH = +window.BGP_SHOW_BENCH || 5000, RECOVER = +window.BGP_RECOVER || 600000,
    BEHIND = +window.BGP_BEHIND || 180000, UNTOUCHED = +window.BGP_UNTOUCHED || 300000, LEAD_X = 1.25,
    RELOAD = typeof window.BGP_RELOAD === 'function' ? window.BGP_RELOAD : null;   // (tests: a reload goes to the hook)
  const DV = { room: null, solo: false, wait: true, me: '', t0: 0, peers: [], seen: new Map(), per: 0, fails: 0, bench: null, beat: 0, pres: '', st: '', label: devLabel(),
    name: '', waitAt: 0, restarts: [], sick: 0, asked: false, touch: Date.now(), benchMs: 0, inRoom: new Map() };
  DV.mob = /iPhone|iPad|Android/.test(DV.label);
  function devLabel() {
    const ua = navigator.userAgent || '';
    if (/iPhone|iPod/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
    if (/Mac OS X|Macintosh/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows PC';
    if (/CrOS/.test(ua)) return 'Chromebook';
    if (/Linux/.test(ua)) return 'Linux computer';
    return 'other device';
  }
  // This device's name and id (made once): the name is its kind ("Windows PC") unless the owner typed one; a second
  // device of the same kind becomes "Windows PC 2" when the status records first arrive (dsSnap).
  const DEV_KEY = 'bgplay-dev', NAME_MAX = 24;
  const DS = { id: '', typed: false, checked: false, db: null, on: false, started: false, dbAt: 0, others: new Map(), last: '', lastW: 0, due: 0, timer: 0, vt: 0,
    writing: false, force: false, fails: 0, writes: 0, sizes: [], ev: [], gaps: [], err: '', app: 0, up: '', vis: true, visAt: '', scOn: 0, scOnAt: '', scOff: 0, scOffAt: '',
    roLast: '', roN: 0, roSecs: 0, la: '', unsubP: null, behind: 0, resubs: 0, resubAt: 0, since: {}, benchAt: 0, benchVis: true, edit: null,
    got: false, polls: 0, pollFails: 0, pollAt: 0, polling: null, x: {}, busy: false, ro: null, wAt: 0, chk: null, visN: 0, wp: null };   // (2026-12-01, evening: see dvPoll, dsRec; wp: K35, see dsFlush)
  const iso = (t) => new Date(t == null ? Date.now() : t).toISOString().slice(0, 19) + 'Z';      // to the second (a smaller record)
  const visible = () => document.visibilityState !== 'hidden';
  (function () {
    let x = null; try { x = JSON.parse(localStorage.getItem(DEV_KEY) || 'null'); } catch (e) { x = null; }
    if (!x || typeof x.id !== 'string' || x.id.length !== 10) { const a = new Uint8Array(10); crypto.getRandomValues(a); x = { id: Array.from(a, (v) => 'abcdefghijklmnopqrstuvwxyz0123456789'[v % 36]).join(''), name: '' }; }
    DS.id = x.id; DS.typed = !!x.typed; DS.checked = !!x.checked; DV.name = String(x.name || DV.label).slice(0, NAME_MAX);
    DS.up = iso(); DS.vis = visible(); DS.visAt = DS.up; dsKeep();
  })();
  function dsKeep() { try { localStorage.setItem(DEV_KEY, JSON.stringify({ id: DS.id, name: DV.name, typed: DS.typed ? 1 : 0, checked: DS.checked ? 1 : 0 })); } catch (e) { /* kept for this visit */ } }
  // ------------------------------------------------------------- one working copy a device (2026-12-02)
  // (the user's PC had two pages of the tile open, one made by the Claude app for a reason not known: both took a handed-off
  // Proactive Analysis run, 3 ms apart, and both wrote devices/<id>) The pages that share this browser's storage share the
  // device id; of them exactly one does the device's background work (the status record, the speed test, the poll, the
  // rollouts, runs handed over, the reload): the one holding the Web Lock 'bgplay-working-<id>', first come, first served,
  // never stolen. The others are second windows: they play, show, review and explain, and queue for the lock, so one takes
  // over when the working copy's page goes. ask: not answered yet (nothing done); yes; no. No Web Locks, or the request
  // refused: yes, as before (lk 0). A second window tells the working copy about itself in localStorage (bgplay-second):
  // the working copy's record says how many wait for the lock now and what the last one was (sw).
  // 2026-12-02, later (SPEC C2: a page can exist and not run, paused by the app or frozen, and keep the lock: the page the
  // user looks at would stay a second window for ever) the working copy writes a heartbeat (bgplay-working) every tick; a
  // second window that sees it unchanged for LOCK_QUIET of its own running time takes the lock (steal, 'quiet'), at most
  // twice a page and not within 10 minutes of the last taking by any page (bgplay-taken); the user can take it too (Use
  // this window, 'user'). A working copy whose lock is taken steps down in place: a second window, queued again.
  const SW_KEY = 'bgplay-second', HB_KEY = 'bgplay-working', TAKEN_KEY = 'bgplay-taken';
  const LOCK_QUIET = +window.BGP_LOCK_QUIET || 90000, LOCK_GAP = +window.BGP_LOCK_GAP || 40000, TAKE_GAP = +window.BGP_TAKE_GAP || 600000;
  const SOLE = { st: 'ask', lk: 0, name: '', n: 0, swAt: 0, t: 0, askAt: 0, err: 0, gen: 0, ac: null, why: '', takes: 0, taking: false,
    pg: Math.random().toString(36).slice(2, 10), hbT: 0, w: { v: undefined, since: 0, last: 0 } };
  const sole = () => SOLE.st === 'yes', second = () => SOLE.st === 'no';
  // One lock request: its callback makes this page the working copy (a null lock: onNull); the lock taken from it later
  // (its promise rejects) makes it step down. Other failures go to the caller.
  function soleReq(opts, onNull, why) {
    let g = 0;
    const p = navigator.locks.request(SOLE.name, opts, (lock) => {
      if (!lock) { if (onNull) onNull(); return null; }
      g = ++SOLE.gen; soleSet('yes', 1, why); return new Promise(() => {});      // held for the life of the page
    });
    // A request that held the lock and rejects had it taken: never a lock-error, and never queued a second time. (The
    // page may have stepped down already: soleBeat saw the other's heartbeat before the rejection came.)
    return Promise.resolve(p).catch((e) => { if (!g) throw e; if (g === SOLE.gen && sole()) soleDown(); });
  }
  // (review 2026-12-02) a queued request failing never makes this page the working copy: another may hold the lock, and
  // double work is the worse failure; it stays a second window (a device with no working copy until a reload)
  const lockErr = () => { if (!SOLE.err) { SOLE.err = 1; note('lock-error'); } };
  function soleQueue() {
    const ac = typeof AbortController === 'function' ? new AbortController() : null, sig = ac ? ac.signal : undefined;
    SOLE.ac = ac;
    try { soleReq(sig ? { signal: sig } : {}, null, '').catch(() => { if (!(sig && sig.aborted)) lockErr(); }); } catch (e) { lockErr(); }
  }
  function soleAsk() {
    SOLE.name = 'bgplay-working-' + DS.id; SOLE.askAt = Date.now();
    setTimeout(soleSilent, LOCK_SILENT + 50);           // (and the clock's tick: a hidden page's timers are slowed)
    const L = navigator.locks;
    if (!L || typeof L.request !== 'function') return soleSet('yes', 0);
    const fall = () => { if (SOLE.st === 'ask') soleSet('yes', 0); };
    try { soleReq({ ifAvailable: true }, () => { soleSet('no', 1); soleQueue(); }, '').catch(fall); } catch (e) { fall(); }   // (never steal at load)
  }
  // a lock that never answers: after 8 s, the working copy as before this fix (lk 0)
  const LOCK_SILENT = +window.BGP_LOCK_SILENT || 8000;
  function soleSilent() { if (SOLE.st === 'ask' && SOLE.askAt && Date.now() - SOLE.askAt >= LOCK_SILENT) { soleSet('yes', 0); note('lock-silent'); } }
  function soleSet(st, lk, why) {
    const was = SOLE.st; if (was === st || was === 'yes') return;      // (yes -> no: soleDown alone)
    if (was === 'no') swWrite(true);                     // (no longer a second window)
    SOLE.st = st; SOLE.lk = lk; SOLE.t = Math.round(performance.now());     // (t: when, for the tests and measurements)
    if (st === 'no') { swWrite(); dvPresence(); paint(); if (window.BQ && BQ.sole) BQ.sole(); return; }
    // the working copy: what one does, from now on
    SOLE.why = why || ''; SOLE.taking = false;
    if (was === 'no') { if (DS.db) DS.dbAt = Date.now(); note(why ? 'window-took-over:' + why : 'window-took-over'); }   // (its work starts now: the record waits for the speed test)
    SOLE.hbT = 0; soleBeat(); dvPresence(); if (!DV.per) dvBench(); dsStart(); dsWant(true); if (dvPollNeed()) dvPoll(); swQuery(); roKick();
    if (window.BQ && BQ.tick) BQ.tick();
    if (window.BQ && BQ.sole) BQ.sole();
    paint();
  }
  // The lock taken from this page (another page stole it): a second window in place. A rollout pass in hand stops as
  // when another copy takes the lead; a status write waiting is dropped; a Proactive Analysis run in hand goes on.
  function soleDown() {
    SOLE.st = 'no'; SOLE.n = 0; SOLE.why = ''; SOLE.t = Math.round(performance.now());
    if (RO.busy) { RO.yield = true; if (ENG.pool) try { ENG.pool.cancelRo(); } catch (e) { /* gone */ } }
    clearTimeout(DS.timer); DS.timer = 0; DS.due = 0; clearTimeout(DS.vt);
    note('stepped-down');                               // (kept: written if this page becomes the working copy again)
    swWrite(); dvPresence(); soleQueue();
    if (window.BQ && BQ.sole) BQ.sole();
    paint();
  }
  // the heartbeat (the working copy, every tick); a heartbeat of another page newer than this page's own last one: the
  // lock was taken and the rejection hasn't come yet (a page that wakes up): step down now
  function soleBeat() {
    let x = null; try { x = JSON.parse(localStorage.getItem(HB_KEY) || 'null'); } catch (e) { x = null; }
    if (SOLE.lk && SOLE.hbT && x && x.pg !== SOLE.pg && +x.t > SOLE.hbT) return soleDown();     // (lk 0: no lock to lose)
    const t = Date.now();
    try { localStorage.setItem(HB_KEY, JSON.stringify({ t, up: DS.up, pg: SOLE.pg })); SOLE.hbT = t; } catch (e) { /* changes nothing else */ }
  }
  // a second window, every tick: the heartbeat unchanged for LOCK_QUIET of this page's own running (the watch starts
  // again when the value changes, and when this page's own previous tick is over LOCK_GAP old: it was paused itself)
  function soleWatch(now) {
    let v = null; try { v = localStorage.getItem(HB_KEY); } catch (e) { v = null; }
    const W = SOLE.w;
    if (!W.last || now - W.last > LOCK_GAP || v !== W.v) { W.v = v; W.since = now; }
    W.last = now;
    if (now - W.since >= LOCK_QUIET && soleMay(now)) soleTake('quiet');
  }
  // may this page take the lock by itself? its own storage works (else the heartbeat means nothing), twice a page at
  // most, and no taking by any page in the last 10 minutes (no ping-pong whatever goes wrong)
  function soleMay(now) {
    try { const k = 'bgplay-probe', v = SOLE.pg + now; localStorage.setItem(k, v); if (localStorage.getItem(k) !== v) return false; localStorage.removeItem(k); } catch (e) { return false; }
    if (SOLE.takes >= 2) return false;
    let last = 0; try { last = +localStorage.getItem(TAKEN_KEY) || 0; } catch (e) { return false; }
    return !(now - last < TAKE_GAP);
  }
  // Taking the lock (steal): 'quiet' (above) or 'user' (Use this window). The queued request is withdrawn first (the
  // working copy itself must not count as waiting). A failure leaves this page a second window, queued again.
  function soleTake(why) {
    if (!second() || SOLE.taking || !navigator.locks) return false;
    SOLE.taking = true; SOLE.takes++;
    try { localStorage.setItem(TAKEN_KEY, String(Date.now())); } catch (e) { /* the user's taking works all the same */ }
    if (SOLE.ac) { try { SOLE.ac.abort(); } catch (e) { /* gone */ } SOLE.ac = null; }
    const bad = () => { SOLE.taking = false; if (second()) { lockErr(); soleQueue(); } };
    try { soleReq({ steal: true }, null, why).then(() => { SOLE.taking = false; }, bad); } catch (e) { bad(); }
    return true;
  }
  // a second window's details, for the working copy's record: when it learns it is second, when shown or hidden, on
  // pagehide (gone), on the tick at most once a minute
  function swWrite(gone) {
    if (!second()) return;
    SOLE.swAt = Date.now();
    try { localStorage.setItem(SW_KEY, JSON.stringify({ at: iso(), up: DS.up, app: DS.app ? 1 : 0, vis: visible() ? 'on' : 'off', wh: `${innerWidth}x${innerHeight}`, gone: gone ? iso() : '' })); } catch (e) { /* not kept */ }
  }
  // the working copy: how many second windows wait for the lock now (refreshed on the tick; a write never waits for it)
  function swQuery() {
    if (!sole() || !SOLE.lk) return;
    try {
      navigator.locks.query().then((s) => { const n = ((s && s.pending) || []).filter((x) => x && x.name === SOLE.name).length; if (n !== SOLE.n) { SOLE.n = n; dsWant(); if (isOpen()) paint(); } }, () => {});
    } catch (e) { /* not known */ }
  }
  function swStr() {
    let x = null; try { x = JSON.parse(localStorage.getItem(SW_KEY) || 'null'); } catch (e) { x = null; }
    const t = (s) => (typeof s === 'string' ? s.slice(11, 19) : '?');
    const last = x && typeof x === 'object' && Date.now() - (Date.parse(x.at) || 0) < 864e5
      ? `last: ${t(x.up)} app${x.app ? 1 : 0} ${x.vis === 'off' ? 'off' : 'on'} ${String(x.wh || '').slice(0, 11)}, seen ${t(x.at)}${x.gone ? `, gone ${t(x.gone)}` : ''}` : '';
    return SOLE.n || last ? `${SOLE.n} now${last ? '; ' + last : ''}`.slice(0, 120) : null;
  }
  function setRoom(room, err) {
    if (TARGET !== 'tile' || DV.room) return;
    DV.asked = !!room || !!err;                        // a room was offered (or asking failed): being alone is worth recovering from
    if (!room || typeof room.presence !== 'function' || typeof room.peers !== 'function') { if (DV.wait) dvSolo(err ? 'room-error' : ''); return; }
    DV.room = room; DV.wait = false; DV.solo = false; DV.t0 = 0;
    try { room.onPeers(() => dvUpdate(), () => dvSolo('room-lost')); } catch (e) { dvSolo('room-lost'); return; }
    try { if (typeof room.onConnection === 'function') room.onConnection((c) => dvConn(!!c), () => {}); } catch (e) { /* a platform without it */ }
    dvPresence(); dvBench();
    setTimeout(() => { if (DV.room && !DV.me) dvSolo('room-silent'); }, 20000);                // the room never answered
  }
  function dvSolo(why) { if (why && !DV.solo) note(why); DV.wait = false; DV.solo = true; DV.room = null; DV.peers = []; paint(); roKick(); dsWant(); }
  // A beat (every 30 s, from the clock): the others see this copy is alive.
  function dvBeat() { if (!DV.room && !DS.db) return; DV.beat++; dvUpdate(); dvPresence(); }
  // The other copies open now (any device of yours; a guest's copy never), each heard from in the last 3 minutes. For
  // each, its progress (sig: the game it is rolling out, decisions done, rollout jobs finished) and since when it last
  // changed: a copy that has had the turn while games waited, with no progress for STALL, is stalled and loses the turn
  // until its progress moves again (or no games wait).
  // 2026-12-01, evening (a minimized computer's room connection is paused by the platform after 5 minutes while the
  // computer stays alive and writes its status record): every other device known by a fresh status record that says it
  // is ready joins the list as a record peer, unless a live room peer stands for it (the newer word wins: a room peer
  // quiet for over 2 beats loses to a record written after it). A record peer that has had the turn while games waited
  // and shows no game in hand for REC_CLAIM (3 minutes; one in hand: STALL) is stalled until its record moves, even when
  // no games wait: a copy that writes records but never takes a game costs one wait, not one a game.
  function dvPeers() {
    let list = []; if (DV.room) try { list = DV.room.peers() || []; } catch (e) { list = []; }
    // (to find out why two copies didn't see each other, 2026-12-01) every other document the room lists, as it came:
    // kind, yours or not, guest, this tile's presence or not; seconds since its presence changed; its device name
    try { DV.raw = list.filter((p) => p && !p.sameTab).slice(0, 6).map((p) => { const x = p.presence || {}; return `${String(p.kind || '?')[0]}${p.isMe ? 1 : 0}${p.guest ? 1 : 0}${x.bgp === PROTO ? 1 : 0}${x.sec ? 's' : ''}:${Math.min(9999, Math.round((Date.now() - (+p.updatedAt || 0)) / 10000) * 10)}:${String(x.dev || '').slice(0, 14)}`; }).join(' | '); } catch (e) { DV.raw = 'error'; }
    const now = Date.now(), out = [];
    for (const p of list) {
      if (!p) continue;
      if (p.sameTab) { DV.me = String(p.peer); continue; }
      const x = p.presence || {};
      // (2026-12-02) a second window of any device does none of its device's work: not a peer (its device's working copy is,
      // live or by its record), so it neither stands for its device nor counts as one of this device's copies
      if (x.sec) continue;
      // (SPEC C2) in the working copy, any other page of this device is not a copy: one that lost the lock while frozen
      // still shows its old presence until it wakes (and then steps down)
      if (sole() && x.did === DS.id) continue;
      // yours: the platform says so, or it carries the id of one of your devices' status records (an owner-only collection)
      const own = p.isMe !== false || (typeof x.did === 'string' && DS.others.has(x.did));
      if (p.kind !== 'viewer' || !own || p.guest || x.bgp !== PROTO || now - (+p.updatedAt || 0) > STALE) continue;
      const s = DV.seen.get(p.peer) || { sigAt: now }; if (x.ok) s.ok = now; s.at = now; DV.seen.set(p.peer, s);
      const q = { peer: String(p.peer), label: String(x.dev || 'other device').slice(0, 30), did: typeof x.did === 'string' ? x.did.slice(0, 12) : '', sc: +x.sc || 0, ok: !!x.ok,
        ready: !!x.ok || (!x.hold && !!(s.ok && now - s.ok < GRACE)), cur: typeof x.cur === 'string' ? x.cur.slice(0, 80) : '', d: +x.d || 0, nd: +x.nd || 0,   // (G1: hold, not ready at once)
        vis: x.vis == null ? null : +x.vis ? 1 : 0, pr: +x.pr || 0, q: +x.q || 0, la: typeof x.la === 'string' ? x.la.slice(0, 30) : '', upd: +p.updatedAt || 0 };
      const sig = `${q.cur}|${q.d}|${q.pr}`; if (s.sig !== sig) { s.sig = sig; s.sigAt = now; s.stall = false; }
      if (q.did) DV.inRoom.set(q.did, now);              // when this copy last saw that device in the room (the card)
      out.push(q);
    }
    for (const r of DS.others.values()) {
      // (2026-12-02) in a second window this device's record is the working copy's, a copy like any other
      if (!r || (r.id === DS.id && !second()) || r.v !== 1 || r.ok !== 1 || !(+r.sc > 0)) continue;     // an older build never writes ok
      // only a copy that can be alive outside the room: a record saying its room connection is on, read by a copy whose
      // connection is on and that doesn't see it in the room, is from a copy closed (or reloaded) since; a minimized
      // computer writes conn 0 when its room is paused, a copy with no room null; this copy off the room counts them all
      if (r.conn === 1 && dsConn() === 1) continue;
      const at = Date.parse(r.at) || 0; if (now - at > REC_FRESH) continue;
      const i = out.findIndex((q) => q.did === r.id);
      if (i >= 0) { if (now - out[i].upd > 2 * BEAT + 5000 && at > out[i].upd) out.splice(i, 1); else continue; }
      const k = 'rec:' + r.id, s = DV.seen.get(k) || { sigAt: now }; s.ok = now; s.at = now; DV.seen.set(k, s);
      const q = { peer: k, rec: true, did: r.id, label: String(r.name || 'other device').slice(0, 30), sc: +r.sc, ok: true, ready: true, cur: r.cur ? String(r.cur.id) : '', d: r.cur ? +r.cur.d || 0 : 0,
        nd: r.cur ? +r.cur.n || 0 : 0, vis: r.vis === 'on' ? 1 : 0, pr: +r.jobs || 0, q: +r.left || 0, la: '', at };
      const sig = `${r.up}|${q.cur}|${q.d}|${q.pr}`; if (s.sig !== sig) { s.sig = sig; s.sigAt = now; s.stall = false; }
      out.push(q);
    }
    for (const [k, s] of DV.seen) if (now - (s.at || 0) > 3600000) DV.seen.delete(k);      // gone for an hour
    const waiting = TR.loaded && roList().length > 0;
    if (!waiting) DV.waitAt = 0; else if (!DV.waitAt) DV.waitAt = now;
    for (const q of out) {
      const s = DV.seen.get(q.peer);
      if (q.rec) { if (!s.stall && waiting && s.ledAt && now - Math.max(DV.waitAt, s.sigAt, s.ledAt) >= (q.cur ? STALL : REC_CLAIM)) s.stall = true; }
      else if (!waiting) s.stall = false;
      else if (!s.stall && s.ledAt && now - Math.max(DV.waitAt, s.sigAt, s.ledAt) >= STALL) s.stall = true;
      q.stalled = !!s.stall; q.since = s.sigAt;
    }
    DV.peers = out;
    if (DV.me && !DV.t0) DV.t0 = now;
    const L = dvLeader();                                // since when each copy has had the turn, as this copy sees it
    for (const q of out) { const s = DV.seen.get(q.peer); s.ledAt = L && L.peer === q.peer ? s.ledAt || now : 0; }
  }
  const dvSick = () => !!(DV.sick && Date.now() - DV.sick < 3 * RESTART);
  // (S4, G1) not while this device holds its work during a game: its presence and record say ok 0 (and hold 1), and the others
  // take the rollouts at once
  const dvOk = () => sole() && !RO.off && !window.BGP_NO_ROLLOUT && ENG.state === 'ready' && !!ENG.pool && TR.loaded && DV.per > 0 && !dvSick() && !holdWork();
  // ... and may its engine work for another device (quiz.js EJ)? The same, whatever Progress's own rollouts are allowed
  const engOk = () => sole() && ENG.state === 'ready' && !!ENG.pool && TR.loaded && DV.per > 0 && !dvSick() && !holdWork();
  // Rollouts this copy can run at once when it's free: its workers but one, or on a computer up to 8 with extra workers.
  const dvTarget = () => (DV.mob ? 0 : Math.min(RO_THREADS, (navigator.hardwareConcurrency || 2) - 2));
  const dvThreads = () => Math.max(1, (ENG.pool ? ENG.pool.n : S.set.workers) - 1, dvTarget());
  // (27 December 2026) The rank by what a copy really does. The speed test alone (18 games from one position) put the XPS-14
  // above the Desktop, which needed 2.17 s for a rollout job against 2.98 s. So every rollout of Progress's passes is
  // counted (pool.roTake: its games and its worker's own time), on screen and hidden apart (a hidden window can be slower),
  // over about the last RS_KEEP jobs, kept in this browser; once RS_MIN are counted, that is the speed the copies are ranked
  // by, the state the window is in first, else the other one's. A copy with none yet, or none for RS_OLD, has its speed test.
  // One scale for both: RS_K speed-test games are one job of 360 games (his computers on 26 December: 29 and 44), so a
  // computer that has never rolled out gets its turn beside those that have, and then its own figure. A cube job (108 games,
  // both ways) counts as RS_CUBE of a play's.
  const RS_KEY = 'bgplay-rs', RS_K = 36, RS_CUBE = 0.6, RS_KEEP = 400, RS_MIN = +window.BGP_RS_MIN || 40, RS_OLD = 14 * 864e5;
  let RS = {}; try { RS = JSON.parse(localStorage.getItem(RS_KEY) || '{}') || {}; } catch (e) { RS = {}; }
  function roMs(msg, ms) {
    const w = msg.cmd === 'rollPlay' ? msg.n / 360 : (msg.n / 108) * RS_CUBE; if (!(ms > 0) || !(w > 0) || (msg.n < 100 && !window.BGP_RS_MIN)) return;      // (short rollouts, the tests': not a measure)
    const k = visible() ? 'on' : 'off', x = RS[k] && Date.now() - RS[k].at < RS_OLD ? RS[k] : { w: 0, ms: 0, at: 0 };
    x.w += w; x.ms += ms; if (x.w > RS_KEEP) { x.w /= 2; x.ms /= 2; } x.at = Date.now(); RS[k] = x;
    try { localStorage.setItem(RS_KEY, JSON.stringify(RS)); } catch (e) { /* for this visit */ }
  }
  const rsOf = (k) => { const x = RS[k]; return x && x.w >= RS_MIN && Date.now() - x.at < RS_OLD ? x : null; };
  const rsNow = () => (visible() ? rsOf('on') || rsOf('off') : rsOf('off') || rsOf('on'));
  // (27 December 2026, the same day) The one scale did not hold in hidden windows: a short speed test there is nearly as fast as
  // on screen, a real pass is not. The Desktop did a job in 6.07 s where its test promised 2.6, the XPS-14 in 12.36, so a computer
  // with none counted (the XPS-15) stood above both. So a copy with counted rollouts says in its record what its test was
  // worth (rk: its real speed over its test's), and one with none takes the middle of the others' figures; 1 when nobody has one.
  const rsReal = (x) => (RS_K * x.w * 1000) / x.ms;
  const rsWorth = () => { const x = rsNow(); return x && DV.per > 1e-3 ? r3(rsReal(x) / DV.per) : null; };
  function rsCal() {
    const L = [...DS.others.values()].filter((r) => r && r.id !== DS.id && +r.rk > 0 && Date.now() - (Date.parse(r.at) || 0) < RS_OLD).map((r) => +r.rk).sort((a, b) => a - b), n = L.length;
    return n ? (L[(n - 1) >> 1] + L[n >> 1]) / 2 : 1;
  }
  const dvScore = () => { const x = rsNow(); return r3((x ? rsReal(x) : DV.per * rsCal()) * dvThreads() * (+window.BGP_DEV_SPEED || 1)); };
  const rsStr = () => ['on', 'off'].filter((k) => RS[k] && RS[k].w > 0).map((k) => `${(RS[k].ms / RS[k].w / 1000).toFixed(2)}s x${Math.round(RS[k].w)} ${k}`).join(', ') || null;     // (the record: seconds a job of 360 games, the jobs)
  const dvSettled = () => !!(DV.room && DV.me && DV.t0 && Date.now() - DV.t0 >= SETTLE);
  // Does this copy know the others well enough to pick (2026-12-01, evening)? In the room: settled. With no room: the
  // status records have come once, or 5 s have passed since the database came (none to come).
  const dvKnows = () => (DV.room ? dvSettled() : !!(DS.db && (DS.got || Date.now() - DS.dbAt >= 5000)));
  // The ready copies (this one included), fastest first, stalled ones left out unless asked for. The speeds compared to
  // one decimal (a record's precision), ties by device id (else peer id): two copies reach the same order from each
  // other's published figures (2026-12-01, evening).
  const r1 = (x) => Math.round(x * 10) / 10, cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  // (the hand-off module, 18 December 2026) the order, shared with quiz.js's pick of a computer (PG.rank): faster first
  // (to one decimal), then by device id (a copy here: did; PG.devs(): id), else by peer id (two windows of one device)
  const dvRk = (x) => x.did || x.id || '';
  const dvRank = (a, b) => r1(+b.sc || 0) - r1(+a.sc || 0) || (dvRk(a) && dvRk(b) && dvRk(a) !== dvRk(b) ? cmp(dvRk(a), dvRk(b)) : cmp(a.peer, b.peer));
  function dvCands(all) {
    const c = DV.peers.filter((p) => p.ready && p.sc > 0 && (all || !p.stalled));
    if (dvOk()) c.push({ peer: DV.me, did: DS.id, label: DV.name, sc: dvScore(), me: true, cur: RO.busy && RO.cur ? RO.cur.id : '' });
    return c.sort(dvRank);   // (two windows of one device: one id)
  }
  // Who leads: a copy rolling out now (the fastest of those) keeps the turn unless the fastest ready copy is over 1.25
  // times as fast; with none rolling out, the fastest. Every copy gets the same answer from the same presence.
  function dvPick(c) {
    const top = c[0]; if (!top) return null;
    const inc = c.find((x) => x.cur);
    return inc && !(top.sc > LEAD_X * inc.sc) ? inc : top;
  }
  function dvLeader() { return dvPick(dvCands(false)); }
  // May this copy roll out? On its own (no room, no database), or when it is the fastest ready copy (once the room has
  // had time to answer, or with no room the status records: 2026-12-01, evening).
  // (29 December 2026: the router says it, from what every copy knows)
  const dvMine = () => sole() && !!(window.BQ && BQ.route) && BQ.route('rollouts', { alone: !DV.room && !DS.db, solo: DV.solo, knows: !DV.wait && dvKnows(), lead: dvLeader }).to === 'here';
  // The copy that rolls out instead of this one, if another does.
  function dvOther() { if (!dvKnows()) return null; const L = dvLeader(); return L && !L.me ? L : null; }
  // The room's connection going off and on (for the status record: the last 6 changes; a reconnect within 3 s is not kept).
  function dvConn(c) {
    const now = Date.now(), L = DV.rc || (DV.rc = []), last = L[L.length - 1];
    if (c && last && !last.c && now - last.t < 3000) L.pop(); else if (!last || last.c !== c) L.push({ c, t: now });
    if (L.length > 6) L.splice(0, L.length - 6);
    dsWant();
    if (!c) dvPoll();                                    // the room's word stops: the database's (2026-12-01, evening)
  }
  function dvUpdate() {
    if (!DV.room && !DS.db) return;                      // (with no room, the status records: 2026-12-01, evening)
    dvPeers();
    if (RO.busy && !RO.conv && !RO.yield && dvOther()) { RO.yield = true; if (ENG.pool) ENG.pool.cancelRo(); }   // a faster copy takes over
    else if (!RO.busy) roKick();
    if (!DV.per) dvBench();
    const st = statusLine(); if (st !== DV.st) { DV.st = st; paint(); }
  }
  function dvPresence() {
    if (!DV.room || SOLE.st === 'ask') return;            // (2026-12-02: not before it knows whether it is a second window)
    const c = RO.busy && RO.cur ? RO.cur : null;
    const x = { bgp: PROTO, dev: DV.name, did: DS.id, sc: DV.per ? dvScore() : 0, ok: dvOk() ? 1 : 0, cur: c ? c.id : null, d: c ? c.done : 0, nd: c ? c.n : 0, beat: DV.beat,
      vis: visible() ? 1 : 0, pr: RO.jobs, q: TR.loaded ? roList().length : 0, la: DS.la || null };
    // (27 December 2026) null, not left out: the room merges what it is given, so a flag once set stayed for the page's life. A window
    // that took over from another was "a second window" to every other device, and the phone sent its game past the Desktop
    x.sec = second() ? 1 : null;                         // a second window: the others leave it out (dvPeers)
    x.hold = holdWork() ? 1 : null;                      // (S4, G1) holding its work during a game (dvPeers)
    const s = JSON.stringify(x); if (s === DV.pres) return; DV.pres = s;
    try { Promise.resolve(DV.room.presence(x)).catch(() => {}); } catch (e) { /* the room has gone: dvSolo follows */ }
  }
  // How fast this copy rolls out: a short rollout (18 games at truncated3 from an opening position) on up to 3 workers at
  // once, timed in the workers (games a second per worker). Again (again = true) when the window is hidden or shown and
  // after a silence: a hidden window can be slower; the last of each kind is kept (scOn, scOff).
  const BENCH = [0, -2, 0, 0, 0, 2, 4, 0, 2, 0, 0, 0, -5, 5, 0, 0, 0, -3, 0, -5, 0, 0, 0, 0, 2, 0], BENCH_G = { cv: 1, co: 0, jac: 1, bea: 1, a1: 0, a2: 0, cr: 0 };
  const BENCH_RETRY = +window.BGP_BENCH_RETRY || 30000;
  function dvBench(again) {
    // (2026-12-02: the user's PC read 56 against 94 idle, measured during a rollout pass, close to the phone's 51: it
    // could have lost the turn) never again while a pass or a game's scoring runs: the test would time the engine
    // against its own work. Put off and tried again every 30 s (watch); the first measurement of a visit is not put off.
    if (!sole()) return;                                // (2026-12-02: the working copy's alone)
    // (bg-anywhere, 12 December 2026) the engine now stays up under a review page on a computer: never against a review
    // page's work either (the user's page or the background page), put off the same way
    if (again && DV.per && (RO.busy || TR.busy || $('rvFrame') || $('rvFrameBg'))) { DS.benchAt = Date.now() + BENCH_RETRY; DS.benchVis = visible(); return; }
    if ((DV.per && !again) || DV.bench || (!DV.room && !DS.db) || ENG.state !== 'ready' || !ENG.pool) return;   // (with no room, for the record)
    const P = ENG.pool, k = Math.max(1, Math.min(3, P.n - 1)), n = +window.BGP_BENCH_N || 18, vis = visible(), t0 = performance.now();
    DV.bench = Promise.all(Array.from({ length: k }, () => P.run({ cmd: 'rollPlay', post: BENCH, preset: RO.preset, n, seed: 7, g: BENCH_G }, 'lo')))
      .then((rs) => {
        const sp = rs.filter((r) => r && r.ok && r.ms > 0).map((r) => n / (r.ms / 1000));
        if (sp.length) {
          DV.per = sp.reduce((a, x) => a + x, 0) / sp.length; DV.benchMs = performance.now() - t0;
          const sc = Math.round(DV.per * dvThreads() * (+window.BGP_DEV_SPEED || 1) * 10) / 10; if (vis) { DS.scOn = sc; DS.scOnAt = iso(); } else { DS.scOff = sc; DS.scOffAt = iso(); }
          DS.benchLast = Date.now(); DS.sp = (DS.sp || []).concat({ t: DS.benchLast, v: vis ? 1 : 0, s: sc }).slice(-8);   // the last 8 measurements, for the status record
        } else if (++DV.fails >= 2 && !DV.per) DV.per = 1e-6;   // still a copy that can roll out
      })
      .catch(() => {}).finally(() => { DV.bench = null; if (DV.per) { dvPresence(); dvUpdate(); dsStart(); dsWant(); } });
  }
  // The copy rolling out, on a computer: extra workers for the rollouts (see Pool.addRo), up to 8 rollouts at once.
  function dvExtra() {
    const P = ENG.pool; if (!P || P.adding) return;
    const k = Math.max(0, dvTarget() - Math.max(1, P.n - 1)) - P.extra.length;
    if (k > 0) P.addRo(k).catch(() => {});
  }
  // The other open copies, for the Progress screen without the database: "your iPhone", "your Mac (2 windows)".
  function dvAlso() {
    const m = new Map(); for (const p of DV.peers) m.set(p.label, (m.get(p.label) || 0) + 1);
    return [...m].map(([l, n]) => esc(l) + (n > 1 ? ` (${n} windows)` : '')).join(' and ');
  }

  // ------------------------------------------------------------- the clock and the watchdogs (2026-12-01)
  // A tick every 15 s from clock.js (a worker: a hidden window doesn't slow it down), or from a page timer when the
  // worker can't run. Each tick: the kick (Progress's queue and rollouts), the beat every second tick, the watchdogs
  // and the status record. A tick more than 2 minutes after the one before is a silence (the computer slept, or the
  // browser stopped the page): it is recorded, and the copy wakes up: beats, looks at the others, kicks, and measures
  // its speed again.
  // lag (2026-12-01, evening): the seconds between the clock worker sending a tick and the page handling it, on screen
  // and hidden (does a hidden window's main thread hear its workers late?): [count, sum, max] each.
  const CLK = { w: null, t: 0, n: 0, last: 0, vis: true, ms: 0, cnt: 0, lag: { on: [0, 0, 0], off: [0, 0, 0] } };
  const KICK_EVERY = Math.max(1, Math.round(15000 / TICK)), BEAT_EVERY = Math.max(1, Math.round(BEAT / TICK));
  function clockStart() {
    if (CLK.w || CLK.t) return;
    try {
      const w = new Worker('clock.js');
      w.onmessage = (ev) => tick(+ev.data || 0);           // the worker's send time: the tick's lag (see CLK.lag)
      w.onerror = w.onmessageerror = (e) => { if (e && e.preventDefault) e.preventDefault(); clockPage('the clock stopped'); };
      w.postMessage({ ms: TICK }); CLK.w = w;
    } catch (e) { clockPage('the clock could not start'); }
  }
  function clockPage(why) {
    if (CLK.w) { try { CLK.w.terminate(); } catch (e) { /* gone */ } CLK.w = null; }
    if (why) dsErr(why);
    if (!CLK.t) CLK.t = setInterval(tick, TICK);     // as before: the page's own timer
  }
  function tick(sent) {
    if (window.__bgpFrozen) return;                     // (TESTS ONLY: a frozen page, which headless Chrome can't make; tests/two_windows.py)
    const t0 = performance.now(), now = Date.now(), was = CLK.last, off = !CLK.vis;
    CLK.last = now; CLK.vis = visible(); CLK.n++;
    if (SOLE.st === 'ask') soleSilent(); else if (sole()) soleBeat(); else soleWatch(now);     // (2026-12-02: the lock's heartbeat)
    if (sent > 0) { const L = CLK.lag[CLK.vis ? 'on' : 'off'], d = Math.max(0, now - sent) / 1000; L[0]++; L[1] += d; if (d > L[2]) L[2] = d; }
    try {
      if (was && now - was > GAP) {
        DS.gaps.push({ a: iso(was), b: iso(now), off: off ? 1 : 0 }); DS.gaps = DS.gaps.slice(-5); note('gap');
        dvBeat(); if (DV.room) dvPeers(); kickTick(); dvBench(true); if (dvPollNeed()) dvPoll();
      } else {
        if (CLK.n % KICK_EVERY === 0) kickTick();
        if (CLK.n % BEAT_EVERY === 0) dvBeat();
      }
      watch(now);
    } catch (e) { dsErr('tick: ' + (e.message || e)); }
    CLK.ms += performance.now() - t0; CLK.cnt++;
  }
  // What init's 15 s timer did: the queue, the rollouts, unsent records, the extra workers let go when idle.
  function kickTick() {
    if (!TR.busy && TR.q.length) kick(); else roKick(); if (TR.out.length) flush(); dsCheck();
    if (window.BQ && BQ.tick) BQ.tick();                // (2026-12-01, evening: the Blunder Quiz's hook on the clock)
    const P = ENG.pool; if (P) { P.pump(); if (P.extra.length && !RO.busy && Date.now() - (RO.last || 0) > EXTRA_IDLE) P.dropExtra(); P.dropHands(EXTRA_IDLE); }
  }
  function watch(now) {
    if (DS.db && !DS.started && now - DS.dbAt >= 30000) dsStart();
    if (DS.started && now - DS.lastW >= DS_BEAT) dsWant(true);                    // the heartbeat
    // (2026-12-01, evening) rolling out while another copy may know this one only by its record: written every RO_REC
    // (it changes with the jobs); the Blunder Quiz's busy flag: every RO_REC, as a heartbeat
    else if (DS.started && now - DS.lastW >= RO_REC) { if (DS.busy) dsWant(true); else if (RO.busy && dvDepends()) dsWant(); }
    if (dvPollDue(now)) dvPoll();                                                   // the database asked (see dvPoll)
    if (DS.due && now >= DS.due && !DS.writing) dsWrite();                          // a write a hidden window's timer held back
    if (DS.benchAt && now >= DS.benchAt) dvBenchDue();
    // hidden: the speed measured again every 5 minutes while nothing is rolling out (a window hidden for long may slow down)
    // (2026-12-02, the user's "Add that.") on screen too, while nothing else has the engine (dvQuiet): the copies are ranked
    // by the latest reading, the user's choice, so a PC that has slowed gives the turn away and one that has recovered must
    // be able to see it. A reading taken on screen at a busy moment stayed until the window was next hidden or shown
    // (64.1 from 03:37 to 05:44 UTC that night).
    if ((!visible() || dvQuiet()) && DV.room && !RO.busy && !DV.bench && now - (DS.benchLast || DS.dbAt || now) >= HID_BENCH) dvBench(true);
    // this copy's own watchdog: rolling out, and no rollout job has finished for RO_STALL
    if (RO.busy && ENG.pool && !holdWork() && now - Math.max(RO.jobAt || 0, RO.passAt || 0) >= RO_STALL) dvRestart('pool-restart');   // (G1: not while held)
    dvBehind(now); dvRecover(now);
    if (sole()) swQuery(); else if (second() && now - SOLE.swAt >= 60000) swWrite();      // (2026-12-02: second windows)
  }
  // Restarts the engine (its workers), at most once in 10 minutes; a second time within 30 minutes also marks this copy
  // not ready for 30 minutes (or until a reload), so another copy takes the rollouts. The pass that was cut short ends
  // (its jobs end as cancelled) and starts again when the engine is back (startPool kicks Progress).
  function dvRestart(why) {
    const now = Date.now(), last = DV.restarts[DV.restarts.length - 1] || 0;
    if (last && now - last < RESTART) return false;
    if (last && now - last < 3 * RESTART) DV.sick = now;
    DV.restarts = DV.restarts.concat(now).slice(-5); RO.jobAt = now; note(why);
    try { restartPool(); } catch (e) { dsErr('restart: ' + (e.message || e)); }
    dvPresence(); return true;
  }
  // Something happened worth keeping in the status record: 'start', 'gap', 'took-over:<name>', 'pool-restart',
  // 'worker-died', 'resub', 'reload:<why>', 'room-lost', ...
  function note(e) {
    if (TARGET !== 'tile') return;
    if (e === 'worker-storm') { note('worker-died'); dvRestart('pool-restart'); return; }
    DS.ev.push({ t: iso(), e: String(e).slice(0, 40) }); DS.ev = DS.ev.slice(-10); dsWant();
  }
  function dsErr(t) { DS.err = String(t).slice(0, 100); }
  // (S4, G1) app.js: this device's hold of the work during a game started (the others are told, and a pass under way gives
  // way to a copy that can take it) or ended (the scoring and the rollouts carry on)
  function held(on) {
    if (TARGET !== 'tile') return;
    dvPresence(); dsWant();
    if (on) dvUpdate(); else { RO.jobAt = Date.now(); kick(); }      // (the watchdog counts from the end of the hold)
  }
  // The window hidden or shown: written 2 s later (a flicker writes once), and the speed measured again 60 s after it
  // was hidden (if it still is) or 5 s after it was shown.
  function onVis() {
    const v = visible(); if (v === DS.vis) return;
    DS.vis = v; DS.visAt = iso(); DS.visN++; if (v) DV.touch = Date.now(); swWrite();
    clearTimeout(DS.vt); DS.vt = setTimeout(() => dsWant(), 2000);
    const ms = v ? SHOW_BENCH : HIDE_BENCH; DS.benchAt = Date.now() + ms; DS.benchVis = v; setTimeout(dvBenchDue, ms + 50);
    dvPresence();
  }
  function dvBenchDue() { if (!DS.benchAt || Date.now() < DS.benchAt) return; DS.benchAt = 0; if (visible() === DS.benchVis) dvBench(true); }

  // ------------------------------------------------------------- the status records (2026-12-01)
  // devices/<id> in the database: what each copy is doing and has done, for the Devices card on every device. Written
  // when the engine is ready and the speed known (or 30 s after the database came), when the window is hidden or shown,
  // when a rollout pass starts or ends and when a game's rollout is done, on an event, and every 5 minutes; never twice
  // within 20 s (wants in between become one later write), never when nothing but the time changed (the 5-minute
  // heartbeat excepted: its time is the news), one at a time. A record over 30 days old is deleted by the copy that sees it.
  const HID_BENCH = +window.BGP_HID_BENCH || 300000;
  const DS_BEAT = +window.BGP_DS_BEAT || 300000, DS_MIN = +window.BGP_DS_MIN || 20000, DS_OLD = 30 * 864e5;
  // (2026-12-01, evening) a record counts for 2 minutes past its heartbeat; a record peer that never takes a game loses the
  // turn after REC_CLAIM; the poll's pace; a pass's record every RO_REC while another copy may depend on it
  const REC_FRESH = +window.BGP_REC_FRESH || DS_BEAT + 120000, REC_CLAIM = +window.BGP_REC_CLAIM || 180000, POLL = +window.BGP_POLL || 60000, RO_REC = +window.BGP_RO_REC || 45000;
  function dsRoom() { return DV.solo ? 'alone' : DV.room && DV.me ? 'ok' : 'waiting'; }
  // The games whose rollouts wait (the newest 3), for the copies that read this record (see dvPoll).
  const dsWantIds = () => (TR.loaded ? roList().slice(0, 3).map((r) => r.id) : []);
  const dsConn = () => (DV.room && typeof DV.room.connected === 'function' ? (DV.room.connected() ? 1 : 0) : null);
  function dsLag() {
    const f = (k) => { const L = CLK.lag[k]; return L[0] ? `${(L[1] / L[0]).toFixed(1)}/${L[2].toFixed(1)} ${k}` : ''; };
    return [f('on'), f('off')].filter(Boolean).join(', ') || null;
  }
  // the polls, for the record (2026-12-02: did a hidden copy's own check find the game?): polls, failures, records read
  // by id, and the last poll's time
  const dsPl = () => (DS.polls ? `${DS.polls}p ${DS.pollFails}f ${DS.fetched || 0}r ${iso(DS.pollAt).slice(11, 19)}` : null);
  function dsRec() {
    const c = RO.busy && RO.cur ? { id: RO.cur.id, d: RO.cur.done, n: RO.cur.n } : null, L = dvKnows() ? dvLeader() : null, P = ENG.pool, rc = DV.rc || [];
    const r = { v: 1, id: DS.id, name: DV.name, label: DV.label, app: DS.app, ver: VERSION, cores: navigator.hardwareConcurrency || 0, workers: P ? P.workers.length : 0,
      up: DS.up, at: iso(), vis: visible() ? 'on' : 'off', visAt: DS.visAt, room: dsRoom(), lead: L ? (L.me ? 'this' : L.label) : null,
      sc: DV.per ? Math.round(dvScore() * 10) / 10 : 0, scOn: DS.scOn, scOnAt: DS.scOnAt || null, scOff: DS.scOff, scOffAt: DS.scOffAt || null,
      conn: dsConn(), pn: DV.peers.length, seen: DV.raw || null,
      sp: (DS.sp || []).map((x) => `${x.s} ${x.v ? 'on' : 'off'} ${iso(x.t).slice(11, 16)}`).join(', ') || null,
      rc: (DV.rc || []).map((x) => (x.c ? 'on ' : 'off ') + iso(x.t).slice(11, 19)).join(', ') || null,
      left: TR.loaded ? roList().length : 0, cur: c, roLast: DS.roLast || null, roN: DS.roN, roSecs: DS.roSecs, jobs: RO.jobs, gaps: DS.gaps.slice(), ev: DS.ev.slice(), err: DS.err || null,
      // (2026-12-01, evening) for the copies that know this one by its record: ready, the games waiting, when the room's
      // connection last changed, the last game's rollout as measured, the clock's lag, the other modules' extras
      ok: dvOk() ? 1 : 0, want: dsWantIds(), connAt: rc.length ? iso(rc[rc.length - 1].t) : null, ro: DS.ro || null, roH: (DS.roH || []).join(', ') || null, lag: dsLag(), pl: dsPl(),
      rs: rsStr(), rk: rsWorth(), lk: SOLE.lk, sw: swStr() };                         // (2026-12-02: the lock held, or a fallback; second windows)
    const rd = rdStr(); if (rd) r.rd = rd;                                            // (29 December 2026) the match rollouts done again
    if (Object.keys(DS.x).length) r.x = { ...DS.x };
    while (JSON.stringify(r).length > 1500 && r.ev.length > 3) r.ev.shift();          // kept small: the oldest events go first
    return r;
  }
  function dsStart() {
    if (!DS.db || DS.started || DS.off || !sole()) return;      // (2026-12-02: the working copy writes the record)
    if (!(ENG.state === 'ready' && DV.per > 0) && Date.now() - DS.dbAt < 30000) return;
    DS.started = true; note('start');
  }
  function dsWant(force) {
    if (!DS.db || !DS.started || DS.off || !sole()) return;
    if (force) DS.force = true;
    const at = Math.max(Date.now(), DS.lastW + DS_MIN);
    if (DS.due && DS.due <= at) return;                // one is set already, no later
    DS.due = at; clearTimeout(DS.timer); DS.timer = setTimeout(dsWrite, at - Date.now() + 5);
  }
  async function dsWrite(now) {
    clearTimeout(DS.timer); DS.timer = 0;
    if (!DS.db || DS.off || !sole()) return;
    if (DS.writing) { DS.due = 0; return dsWant(); }
    if (!now && Date.now() < DS.lastW + DS_MIN) { DS.due = 0; return dsWant(); }
    DS.due = 0;
    const rec = dsRec(), key = JSON.stringify({ ...rec, at: 0, seen: 0, lag: 0, pl: 0, rs: 0, rk: 0, sw: SOLE.n });   // (sw: its count alone)
    if (key === DS.last && !DS.force) return;
    DS.force = false; DS.writing = true; DS.lastW = Date.now();
    try {
      const w = DS.db.doc('devices/' + DS.id).set(rec); DS.wp = Promise.resolve(w).then(() => {}, () => {});     // (K35) the write in flight, for dsFlush
      await w;
      DS.last = key; DS.writes++; DS.fails = 0; DS.wAt = Date.now(); DS.sizes = DS.sizes.concat(JSON.stringify(rec).length).slice(-20); DS.others.set(DS.id, rec);
    } catch (e) {
      // refused three times: no more. (2026-12-01, evening: the records now carry the coordination) a transient failure
      // (unavailable: the platform's "retry"; resource_exhausted: its rate limit; offline) doesn't count, the next
      // heartbeat tries again; revoked switches off at once.
      const c = e && e.code; dsErr('saving the status: ' + (c || (e && e.message) || e));
      if (c === 'revoked') DS.off = true;
      else if (!(c === 'unavailable' || c === 'resource_exhausted' || (!c && navigator.onLine === false)) && ++DS.fails >= 3) DS.off = true;
    }
    finally { DS.writing = false; }
  }
  // (K35, hand-off chat 3) The record written now, after a write in flight: before a reload (dvRecover, reloadIdle) the event
  // just noted must be stored. dsWrite(true) alone returned at once when a write fell due in the same tick (the clock's
  // watch() runs it just before dvRecover): that write carried the record as it was, and the page reloaded first.
  async function dsFlush() {
    for (let i = 0; i < 3 && DS.writing && DS.wp; i++) { await DS.wp; await null; }
    return dsWrite(true);
  }
  // Every copy listens to the records (the Devices card).
  function dsListen(db) {
    try {
      const r = db.collection('devices').onSnapshot((snap) => { try { dsSnap(snap); } catch (e) { dsErr('reading the status: ' + (e.message || e)); } },
        (err) => { dsErr('reading the status: ' + ((err && (err.code || err.message)) || err)); });
      DS.unsubD = typeof r === 'function' ? r : null;
    } catch (e) { dsErr('reading the status: ' + (e.message || e)); }
  }
  function dsSnap(snap) {
    const m = new Map(), now = Date.now();
    for (const d of snap.docs || []) {
      const x = d.data(); if (!x || x.v !== 1 || typeof x.id !== 'string') continue;
      verSee(x.ver);                                    // (K45) the version of BG Play it runs or ran, whatever the record's age
      if (x.id !== DS.id && now - (Date.parse(x.at) || 0) > DS_OLD) { dsDrop(x.id); continue; }
      m.set(x.id, x);
    }
    DS.others = m;
    if (!DS.checked) {                                  // the first time: a name another device has already gets a number
      DS.checked = true;
      if (!DS.typed) {
        const taken = new Set([...m.values()].filter((x) => x.id !== DS.id).map((x) => x.name));
        if (taken.has(DV.name)) { let n = 2; while (taken.has(`${DV.label} ${n}`)) n++; DV.name = `${DV.label} ${n}`.slice(0, NAME_MAX); dvPresence(); dsWant(); }
      }
      dsKeep();
    }
    DS.got = true;
    if (isOpen()) paint();
    if (window.BQ && BQ.devs) BQ.devs();
    dvUpdate();                                         // new records acted on at once (2026-12-01, evening)
  }
  // 2026-12-01, evening: the state the others act on changed (ready, the games waiting, the room's connection): written.
  function dsCheck() {
    if (!DS.started) return;
    const k = [dvOk() ? 1 : 0, dsWantIds().join(), dsConn()].join('|');
    if (k !== DS.chk) { DS.chk = k; dsWant(); }
  }
  // May another copy depend on this one's record? Its room connection is off or it has none, or a device with a fresh
  // record is not live in this copy's room. Two copies that see each other in the room write no more than before.
  function dvDepends() {
    if (dsConn() !== 1) return true;
    const now = Date.now(), live = new Set(DV.peers.filter((p) => !p.rec && p.did).map((p) => p.did));
    return [...DS.others.values()].some((r) => r.id !== DS.id && now - (Date.parse(r.at) || 0) <= REC_FRESH && !live.has(r.id) && r.conn !== 1);   // (conn 1 not seen: closed)
  }
  // ------------------------------------------------------------- the poll (2026-12-01, evening)
  // A minimized computer's room connection is paused by the platform 5 minutes after the window is hidden, and a hidden
  // window hears late of new documents (2.5 minutes in the one case seen), while its explicit reads and writes work. So
  // a copy that can't count on live delivery (hidden, its room connection off, or no room) reads the status records
  // itself: every POLL (a minute) while another device's record is under 15 minutes old, else at the heartbeat's pace;
  // from the clock (watch), one at a time; at once when the room's connection goes off and after a silence. The games
  // the others say wait (their records' want, 3 a poll at most) that this copy doesn't have are read by id. On screen
  // with the room connected: never.
  const dvPollNeed = () => !!(TARGET === 'tile' && sole() && DS.db && (!visible() || !DV.room || dsConn() === 0));
  function dvPollDue(now) {
    if (DS.polling || !dvPollNeed()) return false;
    const young = [...DS.others.values()].some((r) => r.id !== DS.id && now - (Date.parse(r.at) || 0) < 900000);
    return now - (DS.pollAt || DS.dbAt) >= (young ? POLL : DS_BEAT);
  }
  function dvPoll() {
    if (!DS.db || !sole()) return Promise.resolve(false);
    if (DS.polling) return DS.polling;
    DS.pollAt = Date.now(); DS.polls++;
    return (DS.polling = (async () => {
      try {
        dsSnap(await DS.db.collection('devices').get());
        const now = Date.now(), ids = [];
        for (const r of DS.others.values()) {
          if (r.id === DS.id || now - (Date.parse(r.at) || 0) > REC_FRESH || !Array.isArray(r.want)) continue;
          for (const id of r.want) if (typeof id === 'string' && ids.length < 3 && !ids.includes(id) && (TR.docs.get(id) || {}).v !== V) ids.push(id);
        }
        await dvFetch(ids);
        return true;
      } catch (e) { DS.pollFails++; dsErr('poll: ' + (e.code || e.message || e)); return false; }
      finally { DS.polling = null; if (window.BQ && BQ.devs) BQ.devs(); }
    })());
  }
  // Progress records read by id (those this copy lacks), then what the progress listener does after an update.
  async function dvFetch(ids) {
    let got = 0;
    for (const id of TR.db ? ids : []) {
      const d = await TR.db.doc('progress/' + id).get(), x = d && d.exists ? d.data() : null;
      if (x && x.v === V) { TR.docs.set(id, x); got++; if (typeof x.added === 'string' && x.added > (DS.la || '')) DS.la = x.added; }
    }
    if (got) { DS.fetched = (DS.fetched || 0) + got; tryAdopt(); scan(); paint(); roKick(); if (window.BQ) BQ.refresh(); }
    return got;
  }
  // For the Blunder Quiz: records it was told of that this copy lacks (at most 10 a call); the number read, never throws.
  async function dvNeed(ids) {
    try {
      const want = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && id && (TR.docs.get(id) || {}).v !== V))].slice(0, 10);
      return await dvFetch(want);
    } catch (e) { dsErr('need: ' + (e.code || e.message || e)); return 0; }
  }
  // For the Blunder Quiz (2026-12-01, evening): the other devices this copy knows, newest word first.
  function dvDevs() {
    const now = Date.now(), m = new Map();
    // visAt (the hand-off module, 18 December 2026): when the device was last shown or hidden (ms), from its record, when
    // the record's vis agrees with what is known now; else null
    for (const p of DV.peers) if (!p.rec && p.did !== DS.id) { const id = p.did || 'peer:' + p.peer; m.set(id, { id, name: p.label, live: true, fresh: false, ok: !!p.ready, sc: p.sc, vis: p.vis == null ? null : p.vis ? 'on' : 'off', visAt: null, at: 0, x: {}, t: now }); }
    for (const r of DS.others.values()) {
      if (r.id === DS.id) continue;
      const at = Date.parse(r.at) || 0, fresh = now - at <= REC_FRESH, o = m.get(r.id), x = r.x && typeof r.x === 'object' ? { ...r.x } : {};
      const rv = r.vis === 'on' || r.vis === 'off' ? r.vis : null, va = Date.parse(r.visAt) || null;
      if (o) { o.fresh = fresh; o.at = at; o.x = x; o.ver = r.ver; o.gone = false; if (rv && (o.vis == null || o.vis === rv)) o.visAt = va; } else m.set(r.id, { id: r.id, name: r.name, live: false, fresh, ok: r.ok === 1, sc: +r.sc || 0, vis: rv, visAt: rv ? va : null, at, x, ver: r.ver, gone: r.conn === 1 && dsConn() === 1, t: at });          // (gone: closed since, as dvPeers judges it)
    }
    return [...m.values()].sort((a, b) => b.t - a.t).map(({ t, ...o }) => o);
  }
  function dsSetX(k, v) {
    const was = JSON.stringify(DS.x);
    if (v == null) delete DS.x[k]; else DS.x[k] = JSON.parse(JSON.stringify(v));
    if (JSON.stringify(DS.x) !== was) dsWant();
  }
  function dsDrop(id) { try { const d = DS.db.doc('devices/' + id); if (d && typeof d.delete === 'function') Promise.resolve(d.delete()).catch(() => {}); } catch (e) { /* left for next time */ } }
  // The owner's name for this device (the Devices card's Rename).
  function dvRename(on) { DS.edit = on ? DV.name : null; paint(); if (on) setTimeout(() => { const el = $('dvName'); if (el) { el.focus(); el.select(); } }, 0); }
  function dvSave() {
    const v = String(DS.edit == null ? '' : DS.edit).replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
    DS.edit = null;
    if (v && v !== DV.name) { DV.name = v; DS.typed = true; DS.checked = true; dsKeep(); dvPresence(); note('renamed'); }
    paint();
  }
  function dvKey(ev) { if (ev.key === 'Enter') { ev.preventDefault(); dvSave(); } else if (ev.key === 'Escape') { ev.preventDefault(); dvRename(false); } }

  // ------------------------------------------------------------- getting the listener and the room back (2026-12-01)
  // The progress listener: when another copy has had newer records than this one for 3 minutes and nothing here is
  // unsent, it is set again (at most once in 10 minutes, 3 times a visit).
  function dvBehind(now) {
    if (!DS.db || !TR.db) return;
    const top = DV.peers.reduce((a, p) => (p.la > a ? p.la : a), '');
    if (top && top > (DS.la || '')) { if (!DS.behind) DS.behind = now; } else DS.behind = 0;
    if (DS.behind && now - DS.behind >= BEHIND && !TR.out.length && DS.resubs < 3 && (!DS.resubAt || now - DS.resubAt >= 600000)) {
      DS.resubs++; DS.resubAt = now; note('resub'); listen(TR.db);
    }
  }
  // The last resort, on a computer only: the page reloads itself when one of these has lasted 10 minutes: alone (no
  // room) while online; the progress listener failed; still behind after 3 tries; marked not ready by its watchdog.
  // Only when idle (no game, review, Blunder Quiz or Proactive Analysis, no rollout, nothing unsent, and the window
  // hidden or untouched for 5 minutes); at most once in 30 minutes and 3 times a day.
  function dvRecover(now) {
    if (DV.mob || DS.reloading || !(DS.db || DV.asked) || !sole()) return;     // (a second window is not ready by design)
    const c = { alone: DV.solo && DV.asked && navigator.onLine !== false, listener: !!TR.dbErr, behind: !!DS.behind && DS.resubs >= 3, 'not-ready': dvSick() };
    for (const k in c) DS.since[k] = c[k] ? DS.since[k] || now : 0;
    const why = Object.keys(c).find((k) => DS.since[k] && now - DS.since[k] >= RECOVER);
    if (!why || !dvIdle(now)) return;
    let L = []; try { L = JSON.parse(localStorage.getItem('bgplay-reload') || '[]').filter((t) => now - t < 864e5); } catch (e) { L = []; }
    if (L.length >= 3 || (L.length && now - L[L.length - 1] < 1800000)) return;
    try { localStorage.setItem('bgplay-reload', JSON.stringify(L.concat(now))); } catch (e) { return; }   // no record of it: no reload
    DS.reloading = true; note('reload:' + why);
    const go = () => { try { (RELOAD || (() => location.reload()))(why); } catch (e) { /* stays */ } };
    Promise.race([dsFlush(), sleep(5000)]).then(go, go);          // (K35: the write in flight first; at most 5 s)
  }
  // (held files, 17 December 2026) app.js found a newer version on the server (heldCheck): the page reloads once it is
  // idle, as above, on a computer's working copy only; at most once in 30 minutes and 3 times a day (a count of its own)
  function reloadIdle(why) {
    const now = Date.now();
    if (DV.mob || DS.reloading || !sole() || !dvIdle(now)) return false;
    let L = []; try { L = JSON.parse(localStorage.getItem('bgplay-reload-ver') || '[]').filter((t) => now - t < 864e5); } catch (e) { L = []; }
    if (L.length >= 3 || (L.length && now - L[L.length - 1] < 1800000)) return false;
    try { localStorage.setItem('bgplay-reload-ver', JSON.stringify(L.concat(now))); } catch (e) { return false; }   // no record of it: no reload
    DS.reloading = true; note('reload:' + why);
    const go = () => { try { (RELOAD || (() => location.reload()))(why); } catch (e) { /* stays */ } };
    Promise.race([dsFlush(), sleep(5000)]).then(go, go);          // (K35: the write in flight first; at most 5 s)
    return true;
  }
  // (bg-anywhere, 12 December 2026: nor while a background run has its review page open)
  function dvIdle(now) {
    const BQx = window.BQ;
    return !gameActive() && !$('rvFrame') && !$('rvFrameBg') && !(BQx && (BQx.on || (BQx._PA && BQx._PA.run) || (BQx.busy && BQx.busy()))) && !RO.busy && !TR.busy && !qHere() && !TR.out.length
      && !S.saved.some((x) => ['queued', 'sending', 'error'].includes(x.status)) && (!visible() || now - DV.touch >= UNTOUCHED);
  }
  // Nothing else has the engine (for the speed test's repeat on screen, 2026-12-02): no game, review, Blunder Quiz or
  // Proactive Analysis, no rollout, no game being scored or waiting to be.
  // (bg-anywhere, 12 December 2026: nor a background run's review page)
  // (the hand-off module, 18 December 2026: nor a run of the Blunder Quiz's between its steps, BQ.busy(): a morning run
  // waiting between Highs, a single Medium or High, a hand-off taken here)
  const dvQuiet = () => { const B = window.BQ; return !gameActive() && !$('rvFrame') && !$('rvFrameBg') && !(B && (B.on || (B._PA && B._PA.run) || (B.busy && B.busy()))) && !RO.busy && !TR.busy && !qHere(); };

  // ------------------------------------------------------------- the database
  // (27 December 2026) How far a record has come: 0 at 4-ply, 1 rolled out, 2 with a full review's costs. A record never goes
  // back: before one is written, the one that is there is read, and when that has come further it stays, here and in the
  // database (a phone back from sleep with a 4-ply record of a game a computer has rolled out meanwhile). A read that the
  // store itself does not answer: written later (flush, which reads again).
  const lvlOf = (r) => (!r || r.v !== V ? -1 : r.rv ? 2 : r.lvl === 'ro' ? 1 : 0);
  async function put(rec) {
    const D = TR.db.doc('progress/' + rec.id), a = await D.get(), x = a && a.exists !== false && typeof a.data === 'function' ? a.data() : null;
    if (a && a.metadata && a.metadata.fromCache === true) throw Object.assign(new Error('the database did not answer'), { code: 'unavailable' });
    if (lvlOf(x) > lvlOf(rec)) { TR.docs.set(rec.id, x); note('late-record'); if (window.BQ) BQ.refresh(); return; }
    await D.set(rec);
  }
  async function store(rec) {
    rec = JSON.parse(JSON.stringify(rec));              // plain data only (no undefined)
    if (lvlOf(TR.docs.get(rec.id)) > lvlOf(rec)) return;
    TR.docs.set(rec.id, rec); if (window.BQ) BQ.refresh();
    if (TR.db) { try { await put(rec); TR.out = TR.out.filter((r) => r.id !== rec.id); persist(); return; } catch (e) { TR.err = 'Saving progress: ' + (e.code || e.message || e); } }
    if (!TR.out.some((r) => r.id === rec.id)) TR.out.push(rec);
    persist();
  }
  async function flush() {
    rlFlush(); if (!TR.db || !TR.out.length) return;
    for (const rec of TR.out.slice()) {
      try { await put(rec); TR.out = TR.out.filter((r) => r.id !== rec.id); persist(); TR.err = ''; } catch (e) { TR.err = 'Saving progress: ' + (e.code || e.message || e); break; }
    }
  }
  // the record of a game read from the store now, for a copy about to score it: true when there is one (it is this copy's too then)
  async function recNow(id) {
    if (!TR.db) return tracked(id);
    try { const d = await TR.db.doc('progress/' + id).get(), x = d && d.exists !== false && typeof d.data === 'function' ? d.data() : null; if (x && x.v === V) { TR.docs.set(id, x); paint(); return true; } } catch (e) { /* not known */ }
    return tracked(id);
  }
  function setDb(db) {
    if (!db || TR.db) return; TR.db = db;
    listen(db);
    if (TARGET === 'tile') { DS.db = db; DS.dbAt = Date.now(); dsListen(db); dsStart(); }       // the status records (see DS)
  }
  // The progress listener (set again by dvBehind when the others have newer records: the old one stopped first).
  function listen(db) {
    if (DS.unsubP) { try { DS.unsubP(); } catch (e) { /* gone already */ } DS.unsubP = null; }
    try {
      const un = db.collection('progress').onSnapshot((snap) => {
        if (window.startSee) startSee('progress', snap);
        const m = new Map(), pend = []; let la = '';
        for (const d of snap.docs) { const x = d.data(); if (x && x.v === V) { m.set(d.id, x); if (typeof x.added === 'string' && x.added > la) la = x.added; } else if (x && x.pending === 1 && typeof x.games === 'string') pend.push([d.id, x]); }
        DS.la = la;                                    // the newest record this copy has from the database (the others compare)
        for (const r of TR.out) if (lvlOf(r) >= lvlOf(m.get(r.id))) m.set(r.id, r);
        TR.docs = m; TR.loaded = true; TR.dbErr = ''; tryAdopt();
        for (const [id, x] of pend) enqueueExt(id, x);
        flush(); scan(); if (TR.q.some((x) => x.away)) give(); paint(); roKick();
        if (window.BQ) BQ.refresh();               // the Blunder Quiz takes the new blunders
      }, (err) => { TR.dbErr = String((err && (err.code || err.message)) || err); paint(); });
      DS.unsubP = typeof un === 'function' ? un : null;
    } catch (e) { TR.dbErr = String(e.message || e); }
  }

  // ------------------------------------------------------------- figures
  // Counted decisions -> totals: PR overall, per checker play and per cube decision (XG's separate levels), the PR
  // that blunders, errors and smaller misses make up, errors and blunders per 100 decisions, best moves, critical ones.
  function agg(list) {
    const a = { n: 0, nM: 0, nC: 0, lost: 0, lostM: 0, lostC: 0, band: { best: 0, close: 0, error: 0, blunder: 0 }, part: { close: 0, error: 0, blunder: 0 }, crit: 0, critBest: 0, sq: 0 };
    for (const d of list) {
      const c = Math.max(0, d.c), band = bandOf(c);
      a.n++; a.lost += c; a.sq += (c * 500) ** 2;
      if (d.k === 'M') { a.nM++; a.lostM += c; } else { a.nC++; a.lostC += c; }
      a.band[band]++; if (band !== 'best') a.part[band] += c;
      if (d.g != null && r3(d.g) >= CRIT) { a.crit++; if (band === 'best') a.critBest++; }
    }
    const per = (x, n) => (n ? (x * 500) / n : null);
    a.pr = per(a.lost, a.n); a.prM = per(a.lostM, a.nM); a.prC = per(a.lostC, a.nC);
    return a;
  }
  const counted = (recs) => recs.flatMap((r) => (r.decs || []).filter((d) => d.n));
  // The spread of one decision's error in PR units, from your own data once there are 100 decisions (19 before:
  // Lasse Madsen's figure for online matches); the 95% range of a PR over n decisions is 1.96 x sd / sqrt(n).
  function sdOf(list) {
    if (list.length < 100) return SD0;
    const xs = list.map((d) => Math.max(0, d.c) * 500), m = xs.reduce((a, b) => a + b, 0) / xs.length;
    return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
  }
  // The figures the trend chart can draw: each headline figure (the user's request, 2026-11-27). Each one per game,
  // over a rolling window of its own decisions with its 95% range, and over all games so far. Cube and critical
  // decisions are rarer than the rest, so their window is 100. xg: XG's rating bands are shaded (they rate a PR over
  // all decisions, so not the checker-only or cube-only one).
  const isBand = (b) => (d) => bandOf(d.c) === b, every = () => true;
  const METRICS = [
    { k: 'pr', name: 'PR', chip: 'PR', unit: 'pr', win: WIN_N, one: 'decision', pick: every, xg: true },
    { k: 'prM', name: 'Checker play PR', chip: 'Checker PR', unit: 'pr', win: WIN_N, one: 'checker play', pick: (d) => d.k === 'M' },
    { k: 'prC', name: 'Cube PR', chip: 'Cube PR', unit: 'pr', win: 100, one: 'cube decision', pick: (d) => d.k !== 'M' },
    { k: 'best', name: 'Best moves', chip: 'Best moves', unit: 'pct', win: WIN_N, one: 'decision', pick: every, hit: isBand('best') },
    { k: 'crit', name: 'Critical decisions: best found', chip: 'Critical best', unit: 'pct', win: 100, one: 'critical decision', pick: (d) => d.g != null && r3(d.g) >= CRIT, hit: isBand('best') },
    { k: 'err', name: 'Errors per 100 decisions', chip: 'Errors /100', unit: 'per', win: WIN_N, one: 'decision', pick: every, hit: isBand('error') },
    { k: 'blu', name: 'Blunders per 100 decisions', chip: 'Blunders /100', unit: 'per', win: WIN_N, one: 'decision', pick: every, hit: isBand('blunder') },
    { k: 'opp', name: 'Opponent PR', chip: 'Opponent PR', unit: 'pr', win: WIN_N, one: 'decision', opp: true, xg: true },
  ];
  const metricOf = (k) => METRICS.find((m) => m.k === k) || METRICS[0];
  const fmtOf = (m) => (m.unit === 'pr' ? f2 : m.unit === 'pct' ? (x) => (x == null || !Number.isFinite(x) ? '–' : `${Math.round(x)}%`) : f1);
  // The 95% range of a share: Wilson's interval (it stays within 0-100% and still works at none or all).
  function wilson(h, n) {
    const p = h / n, z2 = Z95 * Z95, d = 1 + z2 / n, c = (p + z2 / (2 * n)) / d, w = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
    return [Math.max(0, c - w), Math.min(1, c + w)];
  }
  // One point per game: g this game (gn decisions of the kind, gh of them hits), roll over the window (rn decisions,
  // lo-hi its 95% range), cum over all so far (cn). PR in PR units; shares and rates per 100.
  function seriesOf(m, recs) {
    const out = [];
    if (m.opp) {      // only the opponent's game totals are kept: whole games make the window, and there's no range
      const win = []; let n = 0, lost = 0, cn = 0, cl = 0;
      recs.forEach((r, i) => {
        const t = r.them && r.them.n ? r.them : null;
        if (t) { win.push(t); n += t.n; lost += t.lost; cn += t.n; cl += t.lost; while (win.length > 1 && n - win[0].n >= m.win) { const o = win.shift(); n -= o.n; lost -= o.lost; } }
        out.push({ i, r, g: t ? (t.lost * 500) / t.n : null, gn: t ? t.n : 0, roll: n ? (lost * 500) / n : null, rn: n, lo: null, hi: null, cum: cn ? (cl * 500) / cn : null, cn });
      });
      return out;
    }
    const sd = m.hit ? 0 : sdOf(counted(recs).filter(m.pick)), sc = m.hit ? 100 : 500;
    const win = []; let sum = 0, cn = 0, cs = 0;
    recs.forEach((r, i) => {
      const ds = (r.decs || []).filter((d) => d.n && m.pick(d)); let gs = 0;
      for (const d of ds) { const v = m.hit ? (m.hit(d) ? 1 : 0) : Math.max(0, d.c); gs += v; cs += v; cn++; win.push(v); sum += v; if (win.length > m.win) sum -= win.shift(); }
      const n = win.length, p = n ? sum / n : null; let lo = null, hi = null;
      if (n) {
        if (m.hit) { const w = wilson(Math.round(sum), n); lo = w[0] * sc; hi = w[1] * sc; }
        else { const ci = (Z95 * sd) / Math.sqrt(n); lo = Math.max(0, p * sc - ci); hi = p * sc + ci; }
      }
      out.push({ i, r, g: ds.length ? (gs / ds.length) * sc : null, gn: ds.length, gh: m.hit ? gs : null, roll: p == null ? null : p * sc, rn: n, lo, hi, cum: cn ? (cs / cn) * sc : null, cn });
    });
    return out;
  }
  const rangeText = (m, p) => (m.opp || p.roll == null ? '' : m.unit === 'pr' ? `± ${f1(p.hi - p.roll)}` : `(95%: ${fmtOf(m)(p.lo)}–${fmtOf(m)(p.hi)})`);
  const oppName = (o) => { const m = /^OpenSage-(\d)ply$/.exec(o || ''); return m ? `Open Sage ${m[1]}-ply` : o || ''; };
  const gameName = (r, long) => (r.type === 'cash' ? (long ? 'cash game' : 'Cash') : long ? `${r.len}-point match, game ${r.match ? r.match.n : ''}` : `${r.len}-pt, game ${r.match ? r.match.n : ''}`);
  // Chooses the chart's figure: from a headline figure (scrolls to the chart) or the chips over it.
  function metric(k, fromTile) {
    TR.view.metric = metricOf(k).k; TR.hover = -1; try { localStorage.setItem('bgplay-pgmetric', TR.view.metric); } catch (e) { /* only for now */ }
    paint();
    if (fromTile) { const h2 = $('pgChartH'); if (h2) h2.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
  }

  // ------------------------------------------------------------- the Progress tab
  const f1 = (x) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(1)), f2 = (x) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(2));
  const pc = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
  const per100 = (a, n) => (n ? ((100 * a) / n).toFixed(1) : '–');
  const sgn = (x, d = 1) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
  const day = (iso, opt) => new Date(iso).toLocaleDateString(undefined, opt || { month: 'short', day: 'numeric' });
  const when = (iso) => { const d = new Date(iso); return `${day(iso)} ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`; };
  function all() {
    return [...TR.docs.values()].filter((r) => r && r.v === V).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }
  function filtered() {
    const v = TR.view;
    return all().filter((r) => (v.type === 'all' || r.type === v.type) && (!v.len || r.len === v.len));
  }
  // (2026-12-02) seen from a second window, the copy that leads may be this device's working copy: named as such
  const OTHER_WIN = 'this device\'s other window', dvOwn = (L) => !!(L && !L.me && second() && L.did === DS.id);
  const dvWhere = (L) => (dvOwn(L) ? esc(OTHER_WIN) : 'your ' + esc(L.label)), dvLead = (L) => (L.me ? DV.name : dvOwn(L) ? OTHER_WIN : L.label);
  const xCap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function statusLine() {
    const n = TR.q.reduce((a, x) => a + (x.ids ? x.ids.filter((id) => !tracked(id)).length : 1), 0);
    if (TR.dbErr) return `<span class="bad">The progress records can't be read here: ${esc(TR.dbErr)}</span>`;
    const aw = TR.q.length && !qHere() && window.BQ && BQ.ejWhere ? BQ.ejWhere(TR.q.flatMap((x) => x.ids || [x.id])) : '';
    if (n && aw) return `<span class="run">${esc(xCap1(aw))} is scoring ${plural(n, 'game')} for your progress…</span>`;
    if (n) return `<span class="run">Adding ${plural(n, 'game')} to your progress${ENG.state === 'ready' ? '' : ' (when the engine is free)'}…</span>`;
    const left = all().filter(roPending).length, L = left ? dvOther() : null;
    if (L) return `<span class="run">Rolling out your close decisions on ${dvWhere(L)}: ${plural(left, 'game')} to go${L.cur && L.nd ? ` (this one ${Math.min(L.d, L.nd)} of ${L.nd})` : ''}…</span>`;
    if (left) return `<span class="run">Rolling out your close decisions: ${plural(left, 'game')} to go${RO.cur && RO.cur.n ? ` (this one ${RO.cur.done} of ${RO.cur.n})` : ''}${ENG.state === 'ready' ? '' : ', when the engine is free'}…</span>`;
    if (TR.err) return `<span class="bad">${esc(TR.err)}</span>`;
    return '';
  }
  function open() {
    if (TARGET !== 'tile') return;
    css();
    let ov = $('progOv'); if (!ov) { ov = document.createElement('div'); ov.id = 'progOv'; ov.className = 'pgov'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-label', 'Progress'); document.body.appendChild(ov); }
    ov.classList.add('open'); closeMenu(); paint(); kick();
  }
  function close() { const ov = $('progOv'); if (ov) ov.classList.remove('open'); renderAll(); }
  function setView(k, v) { TR.view[k] = v; if (k === 'type' && v !== 'match') TR.view.len = 0; TR.hover = -1; paint(); }
  const isOpen = () => { const ov = $('progOv'); return !!(ov && ov.classList.contains('open')); };
  // Redraws the tab when it's open (keeping its scroll), else the end-of-game panel's progress line.
  // (S4, B1) the view is kept by the row or heading at its top, not by pixels: the chart is drawn first, so the page has
  // its full height when the scroll is put back, and a line above that changed height (the status line, the Devices
  // card) doesn't move what is being read.
  function paint() {
    dvPresence();                                       // the other open copies see this one's state (sent only when it changes)
    if (S.ui.menu === 'imported' && typeof renderMenu === 'function') renderMenu();     // a paste's summary: games added
    if (!isOpen()) { if (typeof renderSide === 'function' && S.game && S.game.phase === 'over') renderSide(); return; }
    const ov = $('progOv'), body = ov.querySelector('.pgbody'), top = body ? body.scrollTop : 0, at = body && top ? topMark(body) : null;
    const fe = document.activeElement, sel = fe && fe.id === 'dvName' ? [fe.selectionStart, fe.selectionEnd] : null;   // typing a name: kept
    ov.innerHTML = page();
    if (sel) { const el = $('dvName'); if (el) { el.focus(); try { el.setSelectionRange(sel[0], sel[1]); } catch (e) { /* fine */ } } }
    hookChart();
    const nb = ov.querySelector('.pgbody'); if (nb) { nb.scrollTop = top; if (at) backTo(nb, at); }
  }
  // The first marked row or heading (data-a) not above the view's top, and how far below the top it starts.
  function topMark(body) {
    const bt = body.getBoundingClientRect().top;
    for (const el of body.querySelectorAll('[data-a]')) { const r = el.getBoundingClientRect(); if (r.height && r.bottom > bt + 1) return { k: el.getAttribute('data-a'), off: r.top - bt }; }
    return null;
  }
  function backTo(body, at) {
    let el = null; for (const e of body.querySelectorAll('[data-a]')) if (e.getAttribute('data-a') === at.k) { el = e; break; }
    if (el) body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - at.off;
  }
  function page() {
    const recs = filtered(), v = TR.view, lens = [...new Set(all().filter((r) => r.type === 'match').map((r) => r.len))].sort((a, b) => a - b);
    let h = `<div class="pghead"><div class="title">Progress</div>${btn('✕', 'PG.close()', 'icon', false, 'Close')}</div>`;
    h += '<div class="pgbody"><div class="pgwrap">';
    const st = statusLine(); if (st) h += `<div class="small">${st}</div>`;
    const cv = TR.db && TR.loaded ? cvLine() : ''; if (cv) h += `<div class="small" id="cvLine">${cv}</div>`;
    h += `<div class="pgfilters"><div class="seg">${[['all', 'All games'], ['cash', 'Cash'], ['match', 'Match']].map(([k, l]) => `<button class="${v.type === k ? 'on' : ''}" onclick="PG.setView('type','${k}')">${l}</button>`).join('')}</div>`;
    if (v.type === 'match' && lens.length) h += `<div class="seg">${[0, ...lens].map((L) => `<button class="${v.len === L ? 'on' : ''}" onclick="PG.setView('len',${L})">${L ? `${L}-point` : 'All lengths'}</button>`).join('')}</div>`;
    h += '</div>';
    if (!recs.length) {
      h += `<div class="card"><p>${all().length ? 'No games in this selection yet.' : 'No games tracked yet. Every game you finish in BG Play is added here: your PR, the plays you found, the cube, the luck.'}</p></div>`;
      if (TR.db) h += dvCard();
      return h + '</div></div>';
    }
    const list = counted(recs), A = agg(list), m = metricOf(v.metric), P = seriesOf(METRICS[0], recs), last = P[P.length - 1];
    const lastCi = last.roll == null ? null : last.hi - last.roll;
    // headline figures: each one is drawn over time below when tapped
    const them = recs.reduce((a, r) => { a.n += (r.them && r.them.n) || 0; a.lost += (r.them && r.them.lost) || 0; return a; }, { n: 0, lost: 0 });
    const tile = (k, cls, lab, val, sub) => `<button class="tile${cls ? ' ' + cls : ''}${m.k === k ? ' sel' : ''}" aria-pressed="${m.k === k}" onclick="PG.metric('${k}', 1)"><span class="lab">${lab}</span><span class="val">${val}</span><span class="sub">${sub}</span></button>`;
    h += '<div class="tiles" data-a="tiles">';
    h += tile('pr', 'hero', `PR, last ${Math.min(WIN_N, last.rn)} decisions`, f2(last.roll), `± ${f1(lastCi)} (95%) · ${esc(rating(last.roll))}`);
    h += tile('pr', '', `PR, all ${plural(A.n, 'decision')}`, f2(A.pr), `${plural(recs.length, 'game')} · ${esc(rating(A.pr))}`);
    h += tile('prM', '', 'Checker play PR', f2(A.prM), plural(A.nM, 'checker play'));
    h += tile('prC', '', 'Cube PR', f2(A.prC), plural(A.nC, 'cube decision'));
    h += tile('best', '', 'Best moves', pc(A.band.best, A.n), `of ${plural(A.n, 'decision')}`);
    h += tile('crit', '', 'Critical: best found', pc(A.critBest, A.crit), plural(A.crit, 'critical decision'));
    h += tile('err', '', 'Errors per 100', per100(A.band.error, A.n), '0.020 to 0.080');
    h += tile('blu', '', 'Blunders per 100', per100(A.band.blunder, A.n), '0.080 or more');
    h += tile('opp', '', 'Opponent PR', f2(them.n ? (them.lost * 500) / them.n : null), plural(them.n, 'decision'));
    h += '</div>';
    // the chosen figure over time, with its values as a table
    const S2 = seriesOf(m, recs), fmt = fmtOf(m), many = `${m.one}s`;
    const lineName = m.opp ? `Last ${WIN_N} or so decisions (whole games)` : `Last ${m.win} ${many}`;
    h += `<h2 id="pgChartH" data-a="h:chart">${esc(m.name)} over time</h2>`;
    h += `<div class="mchips" role="group" aria-label="The figure to chart">${METRICS.map((x) => `<button class="${x.k === m.k ? 'on' : ''}" aria-pressed="${x.k === m.k}" onclick="PG.metric('${x.k}')">${esc(x.chip)}</button>`).join('')}</div>`;
    h += `<div class="legend"><span><svg class="key" width="12" height="12"><circle cx="6" cy="6" r="4" fill="var(--muted)"/></svg>Each game</span><span><svg class="key" width="18" height="12"><line x1="1" y1="6" x2="17" y2="6" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/></svg>${esc(lineName)}</span>${m.opp ? '' : '<span><svg class="key" width="14" height="12"><rect x="1" y="2" width="12" height="8" rx="2" fill="var(--accent)" opacity=".16"/></svg>95% range</span>'}<span><svg class="key" width="20" height="12"><line x1="1" y1="6" x2="19" y2="6" stroke="var(--ink)" stroke-opacity=".6" stroke-width="1.5" stroke-dasharray="5 3"/></svg>All so far</span>${m.xg ? '<span class="muted">Shading: XG\'s rating bands</span>' : ''}</div>`;
    h += `<div class="chart" id="pgChart" data-a="chart" tabindex="0" aria-label="${esc(m.name)} over time: each game, the ${esc(lineName.toLowerCase())} and all games so far. The chart's values are in the table under it."></div>`;
    h += `<details class="vals"${v.vals ? ' open' : ''} ontoggle="PG.vals(this.open)"><summary>The chart's values</summary><div class="tscroll"><table class="pt"><tr><th>Date</th><th>Game</th><th>This game</th><th class="w">${esc(many[0].toUpperCase() + many.slice(1))}</th><th>${esc(m.opp ? `Last ~${WIN_N}` : `Last ${m.win}`)}</th><th class="w">95% range</th><th>All so far</th></tr>`;
    for (const p of S2.slice().reverse()) h += `<tr><td>${esc(day(p.r.at))}<span class="w"> ${esc(when(p.r.at).split(' ').pop())}</span></td><td>${esc(gameName(p.r))}</td><td>${fmt(p.g)}</td><td class="w">${m.hit && p.gn ? `${p.gh} of ${p.gn}` : p.gn}</td><td>${fmt(p.roll)}</td><td class="w">${esc(rangeText(m, p).replace(/^\(95%: |\)$/g, '')) || '–'}</td><td>${fmt(p.cum)}</td></tr>`;
    h += '</table></div></details>';
    const sdM = m.hit || m.opp ? 0 : sdOf(list.filter(m.pick));
    const notes = {
      pr: `PR = equity lost × 500 / decisions, counted as XG counts them (forced and obvious decisions left out). The 95% range uses the spread of your own errors (${f1(sdM)} per decision).`,
      prM: `Checker play PR: PR over your checker plays alone (XG's level). The 95% range uses the spread of your checker-play errors (${f1(sdM)} per play). XG's rating bands rate a PR over all decisions, so they aren't shaded here.`,
      prC: `Cube PR: PR over your counted cube decisions alone (XG's level); they're rarer, so the line takes your last 100. The 95% range uses the spread of your cube errors (${f1(sdM)} per decision). No rating bands: XG's rate a PR over all decisions.`,
      best: 'Best moves: the share of your counted decisions where you chose the engine\'s best (or shown as 0.000). The 95% range is Wilson\'s interval for a share.',
      crit: 'Critical decisions: those where the second-best choice cost 0.020 or more, so only the best avoided an error; the line takes your last 100. The 95% range is Wilson\'s interval for a share.',
      err: 'Errors: decisions that cost 0.020 to 0.080, per 100 counted decisions. The 95% range is Wilson\'s interval for a share.',
      blu: 'Blunders: decisions that cost 0.080 or more, per 100 counted decisions. The 95% range is Wilson\'s interval for a share.',
      opp: 'Opponent PR: your opponent\'s decisions, counted and scored the same way. Only each game\'s totals are kept for the opponent, so the line takes whole games (about ' + WIN_N + ' decisions) and has no 95% range.',
    };
    h += `<p class="muted small">${notes[m.k]}</p>`;
    const nRo = recs.filter((r) => r.lvl === 'ro').length;
    h += `<p class="muted small">Your costs: rolled out (Open Sage truncated rollouts, 360 games a play, about XG Roller++) where the decision was close or your play wasn't the best, once a game's rollout is done (${nRo} of ${plural(recs.length, 'game')} so far); otherwise ${ER_PLY}-ply, and turns 1-2 from the XG opening book. The opponent's stay at ${ER_PLY}-ply.</p>`;
    if (TR.db) h += dvCard();                           // the Devices card (with the database), else the old line
    else if (!DV.solo && DV.peers.length) {
      const L = dvSettled() ? dvLeader() : null;
      h += `<p class="muted small">The tile is also open on your ${dvAlso()}. Rollouts go to the fastest copy that's ready${L ? `: ${L.me ? `this one (${esc(DV.label)})` : `your ${esc(L.label)}`}` : ''}.</p>`;
    }
    // monthly
    const months = new Map(); for (const r of recs) { const k = r.at.slice(0, 7); if (!months.has(k)) months.set(k, []); months.get(k).push(r); }
    h += `<h2 data-a="h:By month">By month</h2><div class="tscroll"><table class="pt"><tr><th>Month</th><th class="w">Games</th><th class="w">Decisions</th><th>PR</th><th>Checker</th><th>Cube</th><th>Errors /100</th><th>Blunders /100</th><th>Best</th></tr>`;
    for (const [k, rs] of [...months.entries()].reverse()) {
      const a = agg(counted(rs)), d = new Date(k + '-15');
      h += `<tr><td>${esc(d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }))}</td><td class="w">${rs.length}</td><td class="w">${a.n}</td><td>${f2(a.pr)}</td><td>${f2(a.prM)}</td><td>${f2(a.prC)}</td><td>${per100(a.band.error, a.n)}</td><td>${per100(a.band.blunder, a.n)}</td><td>${pc(a.band.best, a.n)}</td></tr>`;
    }
    h += '</table></div>';
    // splits
    const rows = [['All', list], ['Checker plays', list.filter((d) => d.k === 'M')], ['Cube decisions', list.filter((d) => d.k !== 'M')]];
    if (v.type === 'all') rows.push(['Cash games', counted(recs.filter((r) => r.type === 'cash'))], ['Matches', counted(recs.filter((r) => r.type === 'match'))]);
    if (v.type !== 'cash' && !v.len) for (const L of [...new Set(recs.filter((r) => r.type === 'match').map((r) => r.len))].sort((a, b) => a - b)) rows.push([`${L}-point matches`, counted(recs.filter((r) => r.type === 'match' && r.len === L))]);
    h += `<h2 data-a="h:Splits">Splits</h2><div class="tscroll"><table class="pt"><tr><th></th><th class="w">Decisions</th><th>PR</th><th>from blunders</th><th>from errors</th><th>from smaller</th><th class="w">Errors /100</th><th class="w">Blunders /100</th><th>Best</th><th class="w">Critical best</th></tr>`;
    for (const [name, ds] of rows) {
      const a = agg(ds), pp = (x) => (a.n ? f2((x * 500) / a.n) : '–');
      h += `<tr><td>${esc(name)}</td><td class="w">${a.n}</td><td>${f2(a.pr)}</td><td>${pp(a.part.blunder)}</td><td>${pp(a.part.error)}</td><td>${pp(a.part.close)}</td><td class="w">${per100(a.band.error, a.n)}</td><td class="w">${per100(a.band.blunder, a.n)}</td><td>${pc(a.band.best, a.n)}</td><td class="w">${a.crit ? `${pc(a.critBest, a.crit)} of ${a.crit}` : '–'}</td></tr>`;
    }
    h += `</table></div><p class="muted small">Checker and cube PR are each over their own decisions (XG's levels); the three \"from\" columns add up to the row's PR. Critical: the decisions where the second-best choice cost 0.020 or more, so only the best one avoided an error.</p>`;
    // position types
    const byType = new Map(); for (const d of list) { const k = d.pt || 'middle'; if (!byType.has(k)) byType.set(k, []); byType.get(k).push(d); }
    h += `<h2 data-a="h:By position type">By position type</h2><div class="legend">${['best', 'close', 'error', 'blunder'].map((b) => `<span><svg class="key" width="12" height="12"><rect x="1" y="1" width="10" height="10" rx="2" fill="${COL[b]}"/></svg>${BAND_NAMES[b]}</span>`).join('')}</div>`;
    h += `<div class="tscroll"><table class="pt types"><tr><th>Position type · decisions</th><th>PR</th><th>Best</th><th>Critical best</th></tr>`;
    for (const [k, name] of TYPES) {
      const ds = byType.get(k); if (!ds || !ds.length) continue;
      const a = agg(ds), seg = ['best', 'close', 'error', 'blunder'].filter((b) => a.band[b]).map((b) => `<i style="flex:${a.band[b]};background:${COL[b]}" title="${BAND_NAMES[b]}: ${a.band[b]} (${pc(a.band[b], a.n)})"></i>`).join('');
      h += `<tr><td class="tname"><div>${esc(name)} <span class="muted">· ${a.n}</span></div><span class="seg8" role="img" aria-label="best ${a.band.best}, close ${a.band.close}, errors ${a.band.error}, blunders ${a.band.blunder}">${seg}</span></td><td>${f2(a.pr)}</td><td>${pc(a.band.best, a.n)}</td><td>${a.crit ? `${pc(a.critBest, a.crit)}<span class="w"> of ${a.crit}</span>` : '–'}</td></tr>`;
    }
    h += `</table></div><p class="muted small">Each position gets the first type that fits, in this order (each yours, then theirs): opening (turns 1-4); race and bear-off (no contact); blitz (3+ home points against a checker on the bar or 2+ blots in that board, with no anchor there); back game (2+ points in the other home board and 30+ pips behind); bearing in (no checker beyond the 12 point, with contact); prime vs prime, then a prime (4+ points in a row with a checker behind it); holding game (an anchor on the other side's 4, 5, 6 or bar point, behind in the race); else other middle game.</p>`;
    // cube errors
    const cube = list.filter((d) => d.k !== 'M'), kinds = new Map();
    for (const d of counted(recs).filter((x) => x.ck)) { const e = kinds.get(d.ck) || { n: 0, err: 0, lost: 0 }; e.n++; if (r3(d.c) >= CRIT) e.err++; e.lost += d.c; kinds.set(d.ck, e); }
    h += `<h2 data-a="h:Cube">Cube</h2>`;
    if (!cube.length) h += '<p class="muted">No counted cube decisions in this selection.</p>';
    else {
      h += `<div class="tscroll"><table class="pt"><tr><th>Kind</th><th>Times</th><th>0.020 or more</th><th class="w">Equity lost</th><th>PR points</th></tr>`;
      for (const [k, name] of KINDS) { const e = kinds.get(k); if (!e) continue; h += `<tr><td class="wrap">${esc(name)}</td><td>${e.n}</td><td>${e.err}</td><td class="w">${e.lost.toFixed(3)}</td><td>${f2((e.lost * 500) / A.n)}</td></tr>`; }
      if (!kinds.size) h += `<tr><td colspan="5" class="muted" style="text-align:left">No cube errors: ${plural(cube.length, 'counted cube decision')}, all right.</td></tr>`;
      h += `</table></div><p class="muted small">Near the doubling point: the best action's equity under 0.95; near too good: 0.95 or more (GNU Backgammon's split). PR points: each kind's share of the PR above (over all ${A.n} decisions).</p>`;
    }
    // luck
    const lk = recs.reduce((a, r) => { const L = r.luck || {}; a.you += L.you || 0; a.them += L.them || 0; a.ry += (L.rolls || [0])[0] || 0; a.rt += (L.rolls || [0, 0])[1] || 0;
      a.jy += (L.jokers || [0])[0] || 0; a.jt += (L.jokers || [0, 0])[1] || 0; a.ay += (L.anti || [0])[0] || 0; a.at += (L.anti || [0, 0])[1] || 0; return a; }, { you: 0, them: 0, ry: 0, rt: 0, jy: 0, jt: 0, ay: 0, at: 0 });
    const cashR = recs.filter((r) => r.type === 'cash' && r.lar != null), won = cashR.reduce((a, r) => a + r.res.pts, 0), lar = cashR.reduce((a, r) => a + r.lar, 0);
    h += `<h2 data-a="h:Luck">Luck</h2><div class="tscroll"><table class="pt"><tr><th></th><th class="w">Rolls</th><th>Luck per roll</th><th>XG's word for it</th><th>Jokers</th><th>Anti-jokers</th></tr>`;
    h += `<tr><td>You</td><td class="w">${lk.ry}</td><td>${lk.ry ? sgn(lk.you / lk.ry, 3) : '–'}</td><td>${esc(luckLabel(lk.ry ? lk.you / lk.ry : null))}</td><td>${lk.jy}</td><td>${lk.ay}</td></tr>`;
    h += `<tr><td>Opponents</td><td class="w">${lk.rt}</td><td>${lk.rt ? sgn(lk.them / lk.rt, 3) : '–'}</td><td>${esc(luckLabel(lk.rt ? lk.them / lk.rt : null))}</td><td>${lk.jt}</td><td>${lk.at}</td></tr></table></div>`;
    if (cashR.length) h += `<p class="small">Cash games: ${sgn(won, 0)} ${Math.abs(won) === 1 ? 'point' : 'points'} in ${plural(cashR.length, 'game')}; luck-adjusted, ${sgn(lar, 1)}. The luck-adjusted result takes the dice out: the points won minus the net luck in points (your luck minus your opponent's, at each roll's cube).</p>`;
    h += `<p class="muted small">Luck of a roll: the equity after it with the best play minus the equity before it, at 1-ply (XG's definition); a joker gains more than 0.300, an anti-joker loses more than 0.300. Opening rolls are left out.</p>`;
    // games: the chart's table
    h += `<h2 data-a="h:Games">Games</h2><div class="tscroll"><table class="pt games"><tr><th>Date</th><th class="w">Opponent</th><th>Game</th><th>Result</th><th>PR</th><th class="w">Last ${WIN_N}</th><th class="w">Opponent PR</th><th class="w">Luck</th><th class="w">Decisions</th><th></th></tr>`;
    // (S4, B3) each row's PR is the game's own, counted as the chart counts it; Last N and Decisions are the PR line's,
    // whichever figure the chart shows
    for (const s of P.slice().reverse()) {
      const r = s.r, L = r.luck || {}, net = (L.youPts || 0) - (L.themPts || 0);
      const game = r.type === 'cash' ? 'Cash' : `${r.len}-pt, game ${r.match ? r.match.n : ''}`;
      h += `<tr data-a="${esc('g:' + r.id)}"><td>${esc(day(r.at))}<span class="w"> ${esc(when(r.at).split(' ').pop())}</span></td><td class="w">${esc(oppName(r.opp))}</td><td>${esc(game)}</td><td>${sgn(r.res ? r.res.pts : 0, 0)}</td><td>${f2(agg(counted([r])).pr)}</td><td class="w">${f2(s.roll)}</td><td class="w">${f2(r.them && r.them.n ? (r.them.lost * 500) / r.them.n : null)}</td><td class="w">${sgn(net, 2)}</td><td class="w">${s.gn}</td><td>${btn('Review', `PG.review(${esc(JSON.stringify(r.id))})`, 'small')}</td></tr>`;
    }
    h += `</table></div><p class="muted small">Luck: your net luck in the game, in points (your luck minus your opponent's, at each roll's cube). Turn the phone sideways for every column.</p>`;
    return h + '</div></div>';
  }
  // The trend chart of the chosen figure: a dot per game, the rolling window as a line with its 95% range, all games
  // so far dashed, and for PR XG's rating bands shaded behind. Crosshair and tooltip; arrow keys step through games.
  function hookChart() {
    const el = $('pgChart'); if (!el) return;
    const m = metricOf(TR.view.metric), recs = filtered(), S2 = seriesOf(m, recs), fmt = fmtOf(m);
    if (!S2.some((p) => p.g != null || p.roll != null)) { el.innerHTML = `<p class="muted small" style="margin:8px">No counted ${esc(m.one)}s in this selection yet.</p>`; el.onkeydown = el.onfocus = el.onblur = null; return; }
    const W = Math.max(280, el.clientWidth - 12), H = Math.max(190, Math.min(300, Math.round(W * 0.42)));
    const ml = 34, mr = m.xg ? 82 : 14, mt = 10, mb = 24, pw = W - ml - mr, ph = H - mt - mb;
    const qt = (xs, f) => { const a = xs.filter((z) => z != null && Number.isFinite(z)).sort((p, q) => p - q); return a.length ? a[Math.floor(f * (a.length - 1))] : null; };
    // the scale: PR and rates from 0 to a round top over 90% of what's drawn; shares up to 100% from a round floor
    let bot = 0, top, ticks = [];
    if (m.unit === 'pct') {
      top = 100; const low = qt(S2.flatMap((p) => [p.g, p.lo]), 0.1);
      bot = Math.max(0, Math.min(60, Math.floor(((low == null ? 0 : low) - 2) / 10) * 10));
      let step = 10; if (top - bot > 50) { step = 20; bot = Math.floor(bot / 20) * 20; }
      for (let t = bot; t <= top; t += step) ticks.push(t);
    } else {
      const want = qt(S2.flatMap((p) => [p.g, p.hi != null ? p.hi : p.roll]), 0.9) || 0;
      const ladder = m.xg ? [7.5, 12.5, 17.5, 22.5, 30, 40, 60] : m.unit === 'per' ? [2, 5, 10, 15, 20, 30, 40, 60, 100] : [5, 10, 15, 20, 30, 40, 60];
      top = ladder.find((t) => t >= want) || ladder[ladder.length - 1];
      if (!m.xg) { const step = top <= 2 ? 0.5 : top <= 5 ? 1 : top <= 10 ? 2 : top <= 20 ? 5 : top <= 40 ? 10 : 20; for (let t = 0; t <= top + 1e-9; t += step) ticks.push(Math.round(t * 10) / 10); }
    }
    const x = (i) => ml + (S2.length === 1 ? pw / 2 : (i / (S2.length - 1)) * pw), y = (v) => mt + ph - ((Math.min(Math.max(v, bot), top) - bot) / (top - bot)) * ph;
    const lab = (t) => (m.unit === 'pct' ? `${t}%` : String(t));
    let s = '';
    if (m.xg) {
      RATINGS.forEach(([a, b, name], i) => {
        if (a >= top) return; const b2 = Math.min(b, top);
        if (i % 2) s += `<rect x="${ml}" y="${y(b2)}" width="${pw}" height="${y(a) - y(b2)}" fill="var(--pgband)"/>`;
        s += `<text x="${ml + pw + 6}" y="${(y(a) + y(b2)) / 2 + 3.5}" font-size="10.5" fill="var(--muted)">${esc(name)}</text>`;
        s += `<line x1="${ml}" x2="${ml + pw}" y1="${y(a)}" y2="${y(a)}" stroke="var(--line)" stroke-width="1"/><text x="${ml - 5}" y="${y(a) + 3.5}" font-size="10.5" text-anchor="end" fill="var(--muted)">${a}</text>`;
      });
      s += `<text x="${ml - 5}" y="${y(top) + 3.5}" font-size="10.5" text-anchor="end" fill="var(--muted)">${top}</text>`;
    } else for (const t of ticks) s += `<line x1="${ml}" x2="${ml + pw}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)" stroke-width="1"/><text x="${ml - 5}" y="${y(t) + 3.5}" font-size="10.5" text-anchor="end" fill="var(--muted)">${lab(t)}</text>`;
    const R2 = S2.filter((p) => p.roll != null), C2 = S2.filter((p) => p.cum != null);
    if (R2.length && !m.opp) {
      const up = R2.map((p) => `${x(p.i)},${y(p.hi)}`), dn = R2.slice().reverse().map((p) => `${x(p.i)},${y(p.lo)}`);
      s += `<polygon points="${up.concat(dn).join(' ')}" fill="var(--accent)" opacity=".14"/>`;
    }
    if (C2.length > 1) s += `<polyline points="${C2.map((p) => `${x(p.i)},${y(p.cum)}`).join(' ')}" fill="none" stroke="var(--ink)" stroke-opacity=".6" stroke-width="1.5" stroke-dasharray="5 4" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (R2.length) s += R2.length > 1 ? `<polyline points="${R2.map((p) => `${x(p.i)},${y(p.roll)}`).join(' ')}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` : `<circle cx="${x(R2[0].i)}" cy="${y(R2[0].roll)}" r="3" fill="var(--accent)"/>`;
    for (const p of S2) if (p.g != null) {     // off the scale: a triangle at the edge, pointing the way it went
      const X = x(p.i);
      if (p.g > top) s += `<path d="M${X - 4},${y(top) + 6} L${X + 4},${y(top) + 6} L${X},${y(top)} z" fill="var(--muted)" stroke="var(--panel)" stroke-width="1.5"/>`;
      else if (p.g < bot) s += `<path d="M${X - 4},${y(bot) - 6} L${X + 4},${y(bot) - 6} L${X},${y(bot)} z" fill="var(--muted)" stroke="var(--panel)" stroke-width="1.5"/>`;
      else s += `<circle cx="${X}" cy="${y(p.g)}" r="4" fill="var(--muted)" stroke="var(--panel)" stroke-width="2"/>`;
    }
    // dates along the bottom: up to 5, evenly spread
    const nL = Math.min(5, S2.length), idx = [...new Set(Array.from({ length: nL }, (_, k) => Math.round((k * (S2.length - 1)) / Math.max(1, nL - 1))))];
    for (const i of idx) s += `<text x="${x(i)}" y="${H - 6}" font-size="10.5" text-anchor="${i === 0 && S2.length > 1 ? 'start' : i === S2.length - 1 && S2.length > 1 ? 'end' : 'middle'}" fill="var(--muted)">${esc(day(S2[i].r.at))}</text>`;
    s += `<g id="pgHov"></g><rect id="pgHit" x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="transparent"/>`;
    el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-hidden="true">${s}</svg><div class="tip" id="pgTip"></div>`;
    const svg = el.querySelector('svg'), hov = el.querySelector('#pgHov'), tip = el.querySelector('#pgTip');
    const inR = (v) => v != null && v >= bot && v <= top;
    const show = (i) => {
      TR.hover = i; if (i < 0 || !S2[i]) { hov.innerHTML = ''; tip.style.display = 'none'; return; }
      const p = S2[i], r = p.r, X = x(i);
      hov.innerHTML = `<line x1="${X}" x2="${X}" y1="${mt}" y2="${mt + ph}" stroke="var(--muted)" stroke-width="1"/>${inR(p.cum) ? `<circle cx="${X}" cy="${y(p.cum)}" r="3.5" fill="var(--panel)" stroke="var(--ink)" stroke-width="1.5"/>` : ''}${p.roll != null ? `<circle cx="${X}" cy="${y(p.roll)}" r="4.5" fill="var(--accent)" stroke="var(--panel)" stroke-width="2"/>` : ''}${inR(p.g) ? `<circle cx="${X}" cy="${y(p.g)}" r="5.5" fill="var(--ink)" stroke="var(--panel)" stroke-width="2"/>` : ''}`;
      const cnt = !p.gn ? `no ${m.one}s` : m.hit ? `${p.gh} of ${plural(p.gn, m.one)}` : plural(p.gn, m.one);
      tip.innerHTML = `<div class="muted">${esc(when(r.at))} · ${esc(gameName(r, true))} vs ${esc(oppName(r.opp))} · ${sgn(r.res ? r.res.pts : 0, 0)}</div>`
        + `<div><b>${fmt(p.g)}</b> this game <span class="muted">(${esc(cnt)})</span></div>`
        + `<div><b>${fmt(p.roll)}</b> ${esc(rangeText(m, p))} last ${p.rn}${m.opp ? ' (whole games)' : ''} <span class="muted">${m.xg ? esc(rating(p.roll)) : ''}</span></div>`
        + `<div><b>${fmt(p.cum)}</b> all so far <span class="muted">(${plural(p.cn, m.one)})</span></div>`;
      tip.style.display = 'block';
      const tw = tip.offsetWidth, left = Math.min(Math.max(6, X + 12), el.clientWidth - tw - 6);
      tip.style.left = `${X + 12 + tw > el.clientWidth - 6 ? Math.max(6, X - tw - 12) : left}px`; tip.style.top = '8px';
    };
    const near = (ev) => { const b = svg.getBoundingClientRect(), px = ev.clientX - b.left; let best = 0, bd = Infinity; S2.forEach((p) => { const d = Math.abs(x(p.i) - px); if (d < bd) { bd = d; best = p.i; } }); return best; };
    svg.addEventListener('pointermove', (ev) => show(near(ev)));
    svg.addEventListener('pointerdown', (ev) => show(near(ev)));
    svg.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') show(-1); });
    el.onkeydown = (ev) => {
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); const i = TR.hover < 0 ? S2.length - 1 : Math.max(0, Math.min(S2.length - 1, TR.hover + (ev.key === 'ArrowRight' ? 1 : -1))); show(i); }
      else if (ev.key === 'Escape') show(-1);
    };
    el.onfocus = () => { if (TR.hover < 0) show(S2.length - 1); };
    el.onblur = () => show(-1);
    if (TR.hover >= 0) show(Math.min(TR.hover, S2.length - 1));
  }
  // A tracked game in the review (the analyzer's display), from its record: the game replayed, your costs as scored.
  // at ('8:M'), open (the inbox): the review on that decision, its explanation showing; resolves to true once it is open, false
  // when this game's review does not have it
  async function review(id, at, open) {
    const r = TR.docs.get(id); if (!r || !r.ev) return false;
    if (!ENG.weights || (!ENG.pool && !open)) return toast('The engine is still loading');
    let games; try { const ev = typeof r.ev.events === 'string' ? JSON.parse(r.ev.events) : r.ev.events; games = R.replayGames({ games: [{ n: r.ev.n || 1, score: r.ev.score, crawford: r.ev.crawford, events: ev }] }, r.rules); } catch (e) { return toast('This game can\'t be reviewed: ' + (e.message || e), 4000); }
    const n = games[0].n, costs = costMap((r.decs || []).map((d) => decCost(r, n, d)));     // (B2: with the rollout)
    const opp = r.opp && !/^OpenSage-/.test(r.opp) ? r.opp : 'Open Sage';
    const items = reviewItems(games, costs, opp); if (!items.length) return toast('Nothing to review in this game');
    const it = at ? `${n}:${at}` : undefined; if (at && !items.some((x) => x.id === it)) return false;
    await showReview(items, `Review: ${r.type === 'cash' ? 'cash game' : `${r.len}-point match, game ${n}`} vs ${opp}, ${when(r.at)}`, it, opp, null, { [n]: id }, false, open);
    return true;
  }
  // The Devices card (2026-12-01): one line per device with a status record (and any open copy without one), this
  // device first, then the others most recently seen first, at most 6: open or not, on screen or in the background,
  // what it is doing, its speed, its last silence.
  const hm = (t) => { const d = new Date(t), h = d.getHours(); return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
  const at12 = (s) => { const t = typeof s === 'number' ? s : Date.parse(s); if (!t) return ''; return Date.now() - t < 864e5 ? hm(t) : `${day(new Date(t).toISOString())}, ${hm(t)}`; };
  const ago = (t) => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `on ${day(new Date(t).toISOString())}`; };
  const rolling = (left, d, n) => `rolling out: ${plural(Math.max(1, left), 'game')} to go${n ? ` (this one ${Math.min(d, n)} of ${n})` : ''}`;
  const ALONE = 'working alone (no connection to the other copies)';
  const SEC_NOTE = 'This is a second BG Play window on this device. The other window does its background work (rollouts, runs handed over). This one takes over when the other closes or stops answering.';
  // (SPEC C2) Use this window: not while a run of this device goes on in the other window (its notice is shown instead)
  const useBtn = () => (window.BQ && BQ.runElsewhere && BQ.runElsewhere() ? '' : ' ' + btn('Use this window', "PG.soleTake('user')", 'small').replace('<button', '<button id="dvUse"'));
  function dvCard() {
    const now = Date.now(), L = dvKnows() ? dvLeader() : null, live = new Map();
    for (const p of DV.peers) live.set(p.did || 'peer:' + p.peer, p);
    const list = [...DS.others.values()].filter((r) => r.id !== DS.id).map((r) => ({ r, p: live.get(r.id) || null }));
    for (const [k, p] of live) if (k !== DS.id && !DS.others.has(k)) list.push({ r: null, p });   // open, with no record (an older version)
    for (const x of list) x.t = x.p && !x.p.rec ? now : Date.parse(x.r.at) || 0;
    list.sort((a, b) => b.t - a.t);
    // (2026-12-02) a second window: this device's line is the working copy's (its record, and the room's word), with a note;
    // the working copy: a note when other windows are open
    const w = second() ? DS.others.get(DS.id) : null, one = (n) => `Also open in ${n} other window${n === 1 ? '' : 's'} on this device: only this one does background work.`;
    const own = w ? dvRow(w, live.get(DS.id) || null, false, L, now, SEC_NOTE, true) : dvRow(dsRec(), null, true, L, now, second() ? SEC_NOTE : sole() && SOLE.n > 0 ? one(SOLE.n) : '');
    const rows = [own].concat(list.slice(0, 5).map((x) => dvRow(x.r, x.p, false, L, now)));
    return `<div class="card dvcard"><h2 data-a="h:Devices">Devices</h2>${rows.join('')}</div>`;
  }
  function dvRow(r, p, mine, L, now, note, self) {
    const fresh = mine || !!p || (r && now - (Date.parse(r.at) || 0) <= REC_FRESH);
    const name = mine ? DV.name : r ? r.name : p.label, bits = [];
    // (2026-12-01, evening) a fresh record is trusted, a candidate or not: its on screen bit and what it does are shown
    // ("after some time covered and unused, the in background label disappears"); a record that isn't fresh shows neither
    // on screen or not: the room's word is the newest; the time it changed comes from the record
    const vis = mine ? visible() : p && p.vis != null ? !!p.vis : r ? r.vis === 'on' : null, visAt = r && (r.vis === 'on') === vis ? r.visAt : null;
    // ... except a record from a copy closed since (it says its room connection is on, this copy's is on, it isn't here)
    const gone = !mine && !p && !!r && r.conn === 1 && dsConn() === 1;
    if (fresh && !gone && vis != null) bits.push(vis ? 'on screen' : `in the background${visAt ? ` since ${at12(visAt)}` : ''}`);
    // (2026-12-01, evening: the user's request) both times on every line: in the live room, and the status record
    if (mine) {
      const c = dsConn(), rc = DV.rc || [], off = rc.length && !rc[rc.length - 1].c ? rc[rc.length - 1].t : 0;
      bits.push(!DV.room ? 'room: none' : c === 0 ? `room: off${off ? ` since ${at12(off)}` : ''}` : 'room: connected', `record: ${DS.wAt ? ago(DS.wAt) : 'none'}`);
    } else {
      const inRoom = p && !p.rec, said = !r ? 0 : r.conn === 1 ? Date.parse(r.at) || 0 : r.conn === 0 ? Date.parse(r.connAt) || 0 : 0;
      const seen = Math.max(r || p ? DV.inRoom.get(r ? r.id : p.did) || 0 : 0, said);
      bits.push(inRoom ? 'room: now' : seen ? `room: ${ago(seen)}` : 'room: not seen', `record: ${r ? ago(Date.parse(r.at) || 0) : 'none'}`);
    }
    let doing = '';
    const rl = (x) => (second() && x === DV.name ? OTHER_WIN : x);     // (a record's leader: this device's, from a second window)
    if (mine) doing = DV.solo && !DS.db ? ALONE : RO.busy && RO.cur ? rolling(RO.left, RO.cur.done, RO.cur.n) : L ? (L.me ? 'rolls out next' : `waiting for ${dvLead(L)}`) : '';
    else if (p) doing = p.stalled ? `${p.rec ? 'not answering' : 'not responding'} since ${at12(p.since)}` : p.cur ? rolling(p.q, p.d, p.nd) : L ? (L.peer === p.peer ? 'rolls out next' : `waiting for ${dvLead(L)}`) : '';
    else if (fresh && !gone && 'ok' in r) doing = r.cur ? rolling(r.left, r.cur.d, r.cur.n) : r.ok === 0 ? 'engine busy' : r.lead === 'this' ? 'rolls out next' : r.lead ? `waiting for ${rl(r.lead)}` : '';   // a new build's record
    else if (fresh && !gone) doing = r.room === 'alone' ? ALONE : r.cur ? rolling(r.left, r.cur.d, r.cur.n) : r.lead === 'this' ? 'rolls out next' : r.lead ? `waiting for ${rl(r.lead)}` : '';   // an older build's
    if (doing) bits.push(doing);
    const sc = mine ? (DV.per ? dvScore() : 0) : p ? p.sc : r.sc, on = r ? +r.scOn || 0 : 0, off = r ? +r.scOff || 0 : 0, n0 = (x) => Math.round(x);
    if (on >= 0.5 && off >= 0.5 && Math.abs(on - off) > 0.1 * Math.max(on, off)) bits.push(`rollout games a second: ${n0(off)} in the background, ${n0(on)} on screen`);   // (not a rank: 2026-12-01, evening)
    else if (sc >= 0.5) bits.push(`${n0(sc)} rollout games a second`);
    const g = r && Array.isArray(r.gaps) ? r.gaps[r.gaps.length - 1] : null;
    if (g && now - (Date.parse(g.b) || 0) < 864e5) bits.push(`silent ${at12(g.a)} to ${at12(g.b)}`);
    const app = mine ? DS.app : r && r.app;
    let top = `<b>${esc(name)}</b>${mine || self ? ' <span class="muted">(this device)</span>' : ''}${app ? ' <span class="muted">· installed app</span>' : ''}`;
    if (mine && DS.edit == null) top += ' ' + btn('Rename', 'PG.dvRename(1)', 'small dvren', false, 'Give this device a name of your own');
    let h = `<div class="dvrow"><span class="dvdot${fresh ? ' on' : ''}" role="img" aria-label="${fresh ? 'open now or seen in the last few minutes' : 'not seen lately'}"></span><div class="dvtx"><div class="dvn">${top}</div>`;
    if (mine && DS.edit != null) h += `<div class="dvedit"><input id="dvName" type="text" maxlength="${NAME_MAX}" value="${esc(DS.edit)}" aria-label="This device's name" oninput="PG.dvEdit(this.value)" onkeydown="PG.dvKey(event)">${btn('Save', 'PG.dvSave()', 'small')}${btn('Cancel', 'PG.dvRename(0)', 'small')}</div>`;
    return h + `<div class="dvd">${bits.map(esc).join(' · ')}</div>${note ? `<div class="dvd dvnote">${esc(note)}${note === SEC_NOTE ? useBtn() : ''}</div>` : ''}</div></div>`;
  }
  // The end-of-game panel's words on this game's progress record (tile).
  function endState(gm, M0) {
    if (TARGET !== 'tile') return '';
    const M = M0 || S.match, id = recIdOf(gm, M), r = TR.docs.get(id);
    if (r && r.lvl === 'ro') return 'Added to your progress, rolled out.';
    const L = tracked(id) ? dvOther() : null;
    if (L) return `Added to your progress at 4-ply; rolled out next on ${dvOwn(L) ? OTHER_WIN : 'your ' + L.label}.`;      // plain text (the panel escapes it)
    const aw = !tracked(id) && TR.q.some((x) => x.id === id && x.away) && window.BQ && BQ.ejWhere ? BQ.ejWhere([id]) : '';
    if (aw) return `${xCap1(aw)} is scoring it for your progress.`;
    return tracked(id) ? 'Added to your progress at 4-ply; rolled out next.' : gm.er ? 'Adding to your progress…' : 'Added to your progress once your ER is ready.';
  }
  let cssDone = false;
  function css() {
    if (cssDone) return; cssDone = true;
    const st = document.createElement('style');
    st.textContent = `
  .pgov { position: fixed; inset: 0; z-index: 20; background: var(--bg); color: var(--ink); display: none; flex-direction: column; --pgband: rgba(127,127,127,.08); }
  .pgov.open { display: flex; }
  .pgov .pghead { display: flex; align-items: center; gap: 8px; padding: max(6px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) 6px max(10px, env(safe-area-inset-left)); border-bottom: 1px solid var(--line); }
  .pgov .pghead .title { flex: 1; font-size: 17px; font-weight: 650; }
  .pgov .pgbody { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 10px max(10px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left)); }
  .pgov .pgwrap { max-width: 1000px; margin: 0 auto; display: flex; flex-direction: column; gap: 10px; }
  .pgov h2 { font-size: 15px; margin: 10px 0 0; }
  .pgov .pgfilters { display: flex; flex-wrap: wrap; gap: 8px; }
  .pgov .pgfilters .seg button { flex: 0 0 auto; white-space: nowrap; min-height: 34px; padding: 0 12px; font-size: 13.5px; }
  .pgov .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
  .pgov .tile { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; align-items: flex-start; text-align: left; min-height: 0; white-space: normal; font: inherit; color: var(--ink); cursor: pointer; }
  .pgov .tile.sel { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .pgov .tile .lab { font-size: 12px; color: var(--muted); }
  .pgov .tile .val { font-size: 24px; font-weight: 650; line-height: 1.25; }
  .pgov .tile.hero .val { font-size: 48px; line-height: 1.1; }
  .pgov .tile .sub { font-size: 12px; color: var(--muted); }
  .pgov .mchips { display: flex; flex-wrap: wrap; gap: 6px; }
  .pgov .mchips button { min-height: 34px; padding: 0 11px; font-size: 13px; border-radius: 17px; }
  .pgov details.vals summary { cursor: pointer; font-size: 13px; color: var(--accent); padding: 2px 0; }
  .pgov details.vals[open] summary { margin-bottom: 6px; }
  .pgov details.vals .tscroll { max-height: 340px; overflow-y: auto; }
  .pgov .tscroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
  .pgov table.pt { border-collapse: collapse; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums; }
  .pgov table.pt th { text-align: right; font-weight: 600; color: var(--muted); font-size: 11.5px; padding: 4px 6px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  .pgov table.pt td { text-align: right; padding: 5px 6px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  .pgov table.pt td:first-child, .pgov table.pt th:first-child { text-align: left; }
  .pgov table.pt td.tname { white-space: normal; width: 60%; }
  .pgov table.pt td.tname .seg8 { margin-top: 5px; max-width: 360px; }
  .pgov table.pt td.wrap { white-space: normal; }
  @media (max-width: 560px) { .pgov .w { display: none; } .pgov table.pt th { white-space: normal; vertical-align: bottom; } .pgov table.pt td, .pgov table.pt th { padding-left: 4px; padding-right: 4px; } }
  .pgov table.games button { min-height: 28px; padding: 0 8px; font-size: 12.5px; }
  .pgov .seg8 { display: flex; gap: 2px; height: 8px; border-radius: 4px; overflow: hidden; }
  .pgov .seg8 i { display: block; min-width: 2px; }
  .pgov .chart { position: relative; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 6px; outline-offset: 2px; touch-action: pan-y; }
  .pgov .chart svg { display: block; }
  .pgov .tip { position: absolute; pointer-events: none; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; font-size: 12px; line-height: 1.45; box-shadow: 0 2px 10px rgba(0,0,0,.18); display: none; white-space: nowrap; z-index: 2; }
  .pgov .tip b { font-size: 13px; }
  .pgov .legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--ink); align-items: center; }
  .pgov .legend .key { vertical-align: -1px; margin-right: 5px; }
  .pgov .card p { margin: 4px 0; }
  .pgov .run { color: var(--accent); }
  .pgov .dvcard h2 { margin: 0 0 2px; }
  .pgov .dvrow { display: flex; gap: 9px; align-items: flex-start; padding: 7px 0; border-top: 1px solid var(--line); }
  .pgov .dvcard h2 + .dvrow { border-top: 0; }
  .pgov .dvdot { flex: none; width: 10px; height: 10px; border-radius: 50%; margin-top: 5px; border: 2px solid var(--muted); box-sizing: border-box; }
  .pgov .dvdot.on { background: var(--accent); border-color: var(--accent); }
  .pgov .dvtx { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .pgov .dvn { font-size: 14px; line-height: 1.5; }
  .pgov .dvd { font-size: 12.5px; color: var(--muted); line-height: 1.45; }
  .pgov .dvnote { margin-top: 3px; color: var(--ink); }
  .pgov .dvrow button { min-height: 28px; padding: 0 9px; font-size: 12.5px; vertical-align: 1px; }
  .pgov .dvedit { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 4px 0; }
  .pgov .dvedit input { flex: 1 1 140px; min-width: 0; max-width: 260px; font: inherit; font-size: 14px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--ink); }`;
    document.head.appendChild(st);
  }
  function init() {
    load();
    if (TARGET !== 'tile') { SOLE.st = 'yes'; return; }          // (the offline app: no lock)
    soleAsk();                                         // (2026-12-02) before the room, the database and the engine come
    addEventListener('pagehide', () => swWrite(true));
    addEventListener('storage', (e) => { if (e.key === SW_KEY && sole()) { swQuery(); dsWant(); } });
    setTimeout(() => { if (DV.wait) { DV.asked = true; dvSolo('room-silent'); } }, 25000);           // no word from the room: on its own
    clockStart();                                      // the kick every 15 s, the beat, the watchdogs (see CLK)
    document.addEventListener('visibilitychange', onVis);
    const touched = () => { DV.touch = Date.now(); };
    document.addEventListener('pointerdown', touched, true); document.addEventListener('keydown', touched, true);
    let rz = 0; window.addEventListener('resize', () => { if (!isOpen()) return; cancelAnimationFrame(rz); rz = requestAnimationFrame(hookChart); });   // turning the phone: the chart takes the new width
  }
  window.PG = { init, setDb, kick, gameOver, keepMatch, enqueueFile, scan, open, close, setView, metric, vals: (o) => { TR.view.vals = !!o; }, review, endState, isTracked: tracked, posType, decRec, fitsOf, READ, TYPES, KINDS, COL, METRICS,
    recOf, recIdOf, costsFor, erOf, adopt, ROLLOUT, rolls: { read: rlRead, give: rlGive, take: rlTake, key: rlKey, has: rlHas, _: RL, _add: rlAdd, _follow: rlFollow }, _rdOf: rdOf, convert: cvSet, _cv: CV, _cvAll: cvAll, setRoom, note, held, reloadIdle, setApp: (a) => { DS.app = a ? 1 : 0; dsWant(); swWrite(); }, dvRename, dvSave, dvKey, dvEdit: (v) => { DS.edit = v; },
    dev: () => ({ id: DS.id, name: DV.name, sc: DV.per ? Math.round(dvScore() * 10) / 10 : 0, mob: DV.mob, second: second() }),
    WIN_N, recs: all, quiet: dvQuiet,      // (U5, step 10: the morning quiz cuts Progress's window and waits for a quiet copy)
    rank: dvRank, LEAD_X, sole, second, soleState: () => SOLE.st, soleTake: (why) => soleTake(why === 'quiet' ? 'quiet' : 'user'), soleWhy: () => SOLE.why, _sole: SOLE, devs: dvDevs, need: dvNeed, engOk, roMs, recNow, recHas: (id) => TR.docs.has(id), scoreJob, look: paint, setX: dsSetX, setBusy: (on) => { DS.busy = !!on; }, poll: dvPoll,   // (2026-12-01, evening: for the Blunder Quiz)
    _ds: DS, _clk: CLK, _dvPeers: dvPeers, _dvBench: dvBench, _dsRec: dsRec, _dvRestart: dvRestart, _tick: tick, _dv: DV, _dvLeader: dvLeader, _dvMine: dvMine, _dvOther: dvOther, _state: TR, _ro: RO, _roJob: roJob, _roWants: roWants, _roKick: roKick, _agg: agg, _series: seriesOf, _metricOf: metricOf, _record: record, _fileGames: fileGames, _persist: persist, _roSave: roSave, _store: store, _flush: flush, _rs: () => RS, _give: give };
})();
