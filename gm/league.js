// A league that runs itself, year after year: the season, then the offseason in the order the
// calendar runs it. Every decision a club makes goes through one function, so the page can put
// the user's club's decisions to the user and give everyone else's to their GMs.
import * as C from './cba.js';
import * as S from './season.js';
import * as V from './dev.js';
import * as D from './draft.js';
import * as M from './value.js';
import * as X from './trades.js';
import * as A from './awards.js';
import * as GM from './gm.js';
import * as ST from './staff.js';
import * as PL from './plan.js';
import * as MN from './minutes.js';

const clone = (x) => JSON.parse(JSON.stringify(x));
// a window's ceiling on deals, near the real league's count in it (2015-16 to 2024-25: the draft and
// the first two weeks of free agency 26 a year, 7 of them on draft night itself, made during the
// draft with no ceiling (tradeUp), the rest of the summer 5, the season to the week before the deadline 6, the
// deadline week 15); value decides how many happen under it
export const TRADES = { draft: 19, summer: 6, dec15: 7, deadline: 18 };

// ---- a new game ----------------------------------------------------------------------------
// L: data/gm_league.json; cal: data/gm_calibration.json; opts: { team, hidden, seed }
export function newGame(L, cal, opts) {
  const r = S.rng(opts.seed ?? Date.now() % 2 ** 31);
  const K = { ...L.const, ...cal };
  M.setDisc(K);
  const G = { season: L.season, phase: 'preseason', date: L.date, user: opts.team, hidden: !!opts.hidden,
    K, caps: { [L.season]: C.figures(L.season, 0).cap }, f: {}, teams: {}, players: {}, fa: [], picks: clone(L.picks), swaps: clone(L.swaps),
    history: [], log: [], lotteryHist: {}, seed: opts.seed };
  G.f[L.season] = C.figures(L.season, G.caps[L.season]);
  for (const [ab, t] of Object.entries(L.teams)) {
    G.teams[ab] = { ...t, roster: [], dead: [], holds: [], tpes: [], hardCap: null, cashSent: 0, cashRecv: 0, exc: null };
    G.teams[ab].exc = C.freshExceptions(G.teams[ab], G.f[L.season]);
  }
  for (const p0 of [...L.players, ...L.freeAgents]) {
    const p = { ...clone(p0) };
    p.av = S.availability(K, p, L.season);           // his health from his real seasons (_gm_availability.py)
    V.initTalent(p, K, r, G.hidden);
    G.players[p.id] = p;
    if (p.tm) G.teams[p.tm].roster.push(p.id); else G.fa.push(p.id);
  }
  // Plus-minus is against the average man on the floor, so the league's rating, weighted by the minutes
  // its clubs will play their men (the Trade Lab's, the opening season's roles), is 0: the site's recent
  // ratings drift above it (their box-score prior is not centred), and the replacement level, wins above
  // it and the market's prices all assume an average man is 0. Every man moves by the same amount.
  { let a = 0, w = 0;
    for (const T of Object.values(G.teams)) for (const id of T.roster) { const p = G.players[id]; if (!p.contract?.twoWay) { a += p.rate * p.mpg; w += p.mpg; } }
    G.centred = a / w;
    for (const p of Object.values(G.players)) { p.rate -= G.centred; p.talent -= G.centred; } }
  G.names = L.names; G.draftData = L.draft;
  GM.init(G, L, r);
  if (G.hidden) ST.init(G, r);                    // every club's scouts and analysts (staff.js)
  ST.initBench(G, L, r);                          // every club's head coach and head trainer (staff.js)
  setLeagueNet(G);                                // projected wins average 41 from the start
  G.rngState = r.state();
  return G;
}

// What club `ab` thinks a player is worth h seasons past next, $: his market value as its GM reads
// him. Every club sees how good he is now; where he is heading is another matter. His own club knows
// his trend (dev.js: what each season adds to his talent beyond the league's aging, keeping rho of
// itself a season) as far as it has seen him play (knows), so it sees that much of trend x (1 - rho^h)
// / (1 - rho) more by season h. Another club expects
// the trend of a man like him (a recent draftee's from the draft model, tp; else none) and, knowing
// his club knows better -- as much better as it has seen him (knows) -- and would part with him at the
// market only if it reads his trend below that, takes it at the expectation given that: less 0.8 x what
// his club knows of edge, the mean of a normal cut at its centre, edge the spread of trends about their
// expectation (lemons). A free agent has no club that knows better.
// A read strays by its GM's noise, more the less certain he is (M.uncertainty), and an outsider leans
// on the expectation by as much (weight 1 / (1 + u^2)); his own club's read strays half as far (an
// assumption).
const _edge = new WeakMap();
function edge(G) {                                          // the spread of trends about their expectation, by season
  const e = _edge.get(G);
  if (e?.s === G.season) return e.v;
  const d = Object.values(G.teams).flatMap((T) => T.roster).map((id) => G.players[id]).map((p) => p.trend - (p.tp ?? 0));
  const m = d.reduce((a, x) => a + x, 0) / d.length, v = Math.sqrt(d.reduce((a, x) => a + (x - m) ** 2, 0) / (d.length - 1));
  _edge.set(G, { s: G.season, v });
  return v;
}
// How much of a man's trend his club knows: what it has seen of him, n / (n + 1) of it after n seasons
// played for it (his log's last run with the club) -- none for a draftee or a man just arrived
const knows = (p, ab) => { let n = 0; for (let i = (p.log?.length ?? 0) - 1; i >= 0 && p.log[i].tm === ab; i--) n++; return n / (n + 1); };
const holder = (G, p) => p.tm || Object.keys(G.teams).find((ab) => G.teams[ab].rights?.includes(p.id));
// The trend club ab reads in p, a season's gain beyond the league's aging: its own man's, the
// expectation plus what it knows of his own; another club's, the expectation less the lemons'
// discount for what his club knows. known: the share of his trend his club has seen.
// With hidden talent its staff read the trend too (staff.js), against that read missing by the trend's
// spread less what the club has seen of its own man.
export function trendRead(G, ab, p) {
  const hb = holder(G, p), tp = p.tp ?? 0, known = hb ? knows(p, hb) : 0, own = hb === ab;
  const t0 = own ? tp + known * (p.trend - tp) : tp - 0.8 * known * edge(G);
  return { own, known, trend: ST.readTrend(G, p, ab, t0, (own ? 1 - known : 1) * edge(G)) };
}
// an outsider's read before its own noise is the same for every club: kept for the day, by holder
const _out = new WeakMap();
// his market value h seasons on, as a club reading that trend sees him, and his wins then: from his
// rating as the club reads it (rate: the league's read and its staff's) -- his talent itself, hidden, is no club's to see
const valueAt = (G, p, trend, h) => { const q = { ...p, rate: p.rate + trend * (1 - G.K.dev.rho ** h) / (1 - G.K.dev.rho) };
  return { mv: M.marketValue(q, h, capAt(G, G.season + 1 + h), G.K), w: M.war(q, h, G.K) }; };
function outside(G, ab, p, h) {
  let c = _out.get(G);
  if (c?.d !== `${G.season}|${G.date}`) _out.set(G, (c = { d: `${G.season}|${G.date}`, m: new Map() }));
  const key = `${p.id}|${h}|${holder(G, p)}|${G.hidden ? ab : ''}`;
  if (!c.m.has(key)) c.m.set(key, valueAt(G, p, trendRead(G, ab, p).trend, h));
  return c.m.get(key);
}
// his market value as the club reads him, and what his wins are worth to its chance of a title
export function teamValue(G, ab, p, h = 0) {
  const g = G.teams[ab].gm, u = M.uncertainty(p, h, G.K), z = g.noise * hashNoise(`${ab}|${p.id}|${G.season}`), t = trendRead(G, ab, p);
  const stray = z * u / (1 + u * u);                       // an outsider's; his own club's half as far
  if (G.hidden) p = { ...p, rate: ST.read(G, p, ab) };
  const v = t.own ? valueAt(G, p, t.trend, h) : outside(G, ab, p, h);
  return v.mv * (1 + (t.own ? stray / 2 : stray)) + winWorth(G, ab, h) * Math.max(v.w, 0);
}

// ---- what a win is worth to a club's GM: his job ---------------------------------------------------
// A GM values a win by what it does to his chance of keeping the job, in the exit model's own terms
// (K.gm.hazard, at the league's exit rate M.EXIT), each season kept worth K.jobValue. Two ways a win
// counts, h seasons past next:
//  - the season's record, once the season is under way and his expectation set (g.pre): a win beats
//    it, and moves his share of games won and its change on last season with it (that change shows
//    again, reversed, a season later). A win foreseen is in the expectation and counts only toward
//    the title: the model's small positive terms on share and change, left alone, would make it cost;
//  - the title: one more win raises club ab's chance of it by the title model's slope there (the Trade
//    Lab's logistic in its wins and its best man's mWAR, K.title.b), as a share of the whole league's
//    chances, and a title lowers his exit odds that season (champ) and in every season after, fading geometrically (title_d, decay).
// Its wins are expected to keep K.title.wins_carry of their distance from 41 a season, its best man's
// mWAR likewise from the league's typical, and to be the less certain the further off (8 wins now,
// widening toward the league's spread, K.title.wins_sd): a contender's next seasons are worth far more
// to it than to a rebuilder, and a season far off is worth the same to every club (winWorth with no club).
const GH = [[0, 0.53333], [1.35563, 0.22208], [-1.35563, 0.22208], [2.85697, 0.01126], [-2.85697, 0.01126]];
const lgt = (x) => 1 / (1 + Math.exp(-x));
const _ttl = new WeakMap();
function titleBase(G) {
  const d = `${G.season}|${G.date}|${G.phase}`, c = _ttl.get(G);
  if (c?.d === d) return c;
  const K = G.K, b = K.title.b, abs = Object.keys(G.teams), W = {}, B = {};
  for (const ab of abs) { W[ab] = G._wins?.[ab] ?? projWins(G, ab); B[ab] = Math.max(0, ...G.teams[ab].roster.map((id) => M.war(G.players[id], 0, K))); }
  const bs = Object.values(B).sort((x, y) => x - y), bm = (bs[14] + bs[15]) / 2;
  const P = (w, t) => 1 / (1 + Math.exp(-(b[0] + b[1] * w + b[2] * t)));
  const S = abs.reduce((a, ab) => a + GH.reduce((s, [z, q]) => s + q * P(W[ab] + 8 * z, B[ab]), 0), 0);
  // seasons kept, discounted: by surviving one exit decision (keep), and by a title (title)
  const h = K.gm.hazard, p = M.EXIT, l = Math.log(p / (1 - p)), keep = 1 / (M.DISC - 1 + p);
  const q = [lgt(l + h.champ), ...Array.from({ length: 30 }, (_, t) => lgt(l + h.title_d * h.decay ** t))];
  let s1 = 1, s0 = 1, title = 0;
  q.forEach((x, t) => { s1 *= 1 - x; s0 *= 1 - p; title += (s1 - s0) / M.DISC ** (t + 1); });
  title += (s1 - s0) * (1 - p) / M.DISC ** q.length / (M.DISC - 1 + p);
  const rec = -p * (1 - p) * keep * (h.pct + h.d_pct + h.vs_exp - h.d_pct * (1 - p) / M.DISC) / 82;
  const out = { d, W, B, bm, P, S, title, rec, m: new Map() };
  _ttl.set(G, out);
  return out;
}
export function winWorth(G, ab, h = Infinity) {
  const T = titleBase(G), key = `${ab}|${h}`;
  if (!T.m.has(key)) {
    const { wins_carry: k, wins_sd: sd } = G.K.title, f = ab && Number.isFinite(h) ? k ** h : 0, sig = Math.sqrt(64 + sd * sd * (1 - f * f));
    const mu = 41 + ((ab ? T.W[ab] : 41) - 41) * f, top = T.bm + ((ab ? T.B[ab] : T.bm) - T.bm) * f, b = G.K.title.b[1];
    const dP = GH.reduce((s, [z, q]) => { const x = T.P(mu + sig * z, top); return s + q * b * x * (1 - x); }, 0) / T.S;
    T.m.set(key, G.K.jobValue * (T.title * dP + (h === 0 && ['season', 'playoffs'].includes(G.phase) ? T.rec : 0)));
  }
  return T.m.get(key);
}
const hashNoise = V.hashNoise;
// A player's ask this summer, with his max-or-not draw fixed for the summer (hashed, so asking twice
// gives the same answer)
// an agent asks in round $10K (the offer form's step), down, though never under his minimum
export const askOf = (G, p, F, ext = 0, svc = p.yos) => { const a = M.ask(p, F, G.K, S.Phi(hashNoise(`ask|${p.id}|${G.season}`)), ext, svc);
  return { ...a, sal: Math.max(Math.floor(a.sal / 1e4) * 1e4, C.minSalary(p.yos, F.cap)) }; };
// A club's net for the coming season: each man at his projection, at the minutes the minutes model
// expects him over the club's nights, each man out as often as his availability says and his minutes
// then going as they would on such a night (minutes.js project: to the men like him) -- a club built
// on stars who miss games loses more to their nights out than a deep one. adj: a man as he stands
// now, or null to leave him out.
const proj = (G) => (['offseason', 'draft'].includes(G.phase) ? G.season + 1 : G.season);
const SC = new WeakMap();
const scale = (G) => { const k = proj(G), c = SC.get(G); if (c?.k === k) return c.v; const v = MN.charScale(Object.values(G.teams).flatMap((T) => T.roster.map((id) => G.players[id]))); SC.set(G, { k, v }); return v; };
export function projMinutes(G, ab, ps = G.teams[ab].roster.map((id) => G.players[id])) {
  return MN.project(G.K.minutes, MN.club({ season: proj(G), K: G.K }, ab, G.teams[ab], ps, {}), scale(G));
}
export const teamNet = (G, ab, adj = (p) => p) => { const ps = G.teams[ab].roster.map((id) => G.players[id]).map(adj).filter(Boolean).map((p) => ({ ...p, play: p.rate })), em = projMinutes(G, ab, ps);
  return ps.reduce((a, p) => a + p.play * em.get(p.id) / 48, 0) + ST.scheme(G, ab)   // and his coach's scheme (staff.js)
    + S.fitBonus(G.fit !== false ? G.K.fit : null, ps, (p) => (em.get(p.id) || 0) / 48, fscale(G)); };   // and lineup fit, as the games play it
const FS = new WeakMap();                             // the league's defensive-rebounding scale for fit, per season, as scale()
const fscale = (G) => { const k = proj(G), c = FS.get(G); if (c?.k === k) return c.v; const v = S.fitScale(Object.values(G.teams).flatMap((T) => T.roster.map((id) => G.players[id]))); FS.set(G, { k, v }); return v; };
// Wins at net n against the league (its clubs' nets, G.nets): each game's chance as the season engine
// plays it, half of them at home, so projections are what the games produce
export function winsAt(G, n, self) {
  const K = G.K, o = Object.entries(G.nets).filter(([ab]) => ab !== self).map(([, v]) => v);
  return 82 * o.reduce((a, v) => a + (S.Phi((K.netScale * (n - v) + K.hca) / K.sigma) + S.Phi((K.netScale * (n - v) - K.hca) / K.sigma)) / 2, 0) / o.length;
}
// the net that wins w games (winsAt rises with n)
export function netAt(G, w, self) {
  let lo = Math.min(...Object.values(G.nets)) - 40, hi = Math.max(...Object.values(G.nets)) + 40;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (winsAt(G, m, self) < w) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
// A club's projected wins for the coming season
export function projWins(G, ab) {
  if (!G.nets) setLeagueNet(G);
  return winsAt(G, teamNet(G, ab), ab);
}
// Each club's chance of the title: what is left of the season and the playoffs, n times over, each
// club at its strength as its projection and its record so far put it, give or take what remains
// unknown of it; in the playoffs, the series from where they stand. Fixed draws, so the odds hold
// still between looks.
export function titleOdds(G, n = 200) {
  const T = G.teams, K = G.K, r = S.rng(13), cur = G.phase === 'season' ? G.cur : null, po = G.phase === 'playoffs' ? G.po : null;
  const days = po ? [] : (cur ? cur.days.slice(cur.d) : S.schedule(T, G.season, r)).filter((_, i) => cur?.cup?.ko.final !== (cur?.d ?? 0) + i);   // the Cup final is outside the 82
  // a man out hurt now is out for the games his injury still costs him (the report's timeline); the
  // rest at their usual availability
  const avail = (ab, p) => { const h = cur?.hurt[p.id], g = cur?.played[ab]; if (!h?.[g]) return p;
    const a = h.slice(g).filter((x) => !x).length / (82 - g); return a ? { ...p, av: a, mpg: p.mpg * a / (p.av ?? 1) } : null; };
  if (!G.nets) setLeagueNet(G);
  const base = Object.fromEntries(Object.keys(T).map((ab) => [ab, teamNet(G, ab, (p) => avail(ab, p))]));
  // a club's true strength, a share of games won: its projection (prior, missing a season by
  // K.pickSim.miss wins) updated by its record so far (each game a coin with that chance), then as a
  // net (netAt), its spread through the slope of wins at that net
  const post = Object.fromEntries(Object.entries(base).map(([ab, v]) => {
    const g = cur ? cur.record[ab].w + cur.record[ab].l : 0, v0 = (K.pickSim.miss / 82) ** 2, q = winsAt(G, v, ab) / 82;
    const w = g ? v0 * g / (v0 * g + q * (1 - q)) : 0, th = q + w * (cur?.record[ab].w / g - q || 0), m = netAt(G, 82 * th, ab);
    const slope = (winsAt(G, m + 0.05, ab) - winsAt(G, m - 0.05, ab)) / 0.1 / 82;
    return [ab, [m, Math.sqrt(v0 * (1 - w)) / slope]];
  }));
  const out = Object.fromEntries(Object.keys(T).map((ab) => [ab, 0]));
  for (let k = 0; k < n; k++) {
    if (po) { const p = structuredClone(po); while (!p.champion) { for (const x of p.series) while (S.seriesGame(x, p.nets, K, r)); S.nextRound(p, r); } out[p.champion] += 1 / n; continue; }
    const nets = Object.fromEntries(Object.entries(post).map(([ab, [m, sd]]) => [ab, m + sd * r.normal()]));
    const rec = cur ? structuredClone(cur.record) : Object.fromEntries(Object.keys(T).map((ab) => [ab, { w: 0, l: 0, h2h: {}, confW: 0, confL: 0, divW: 0, divL: 0 }]));
    for (const day of days) for (const [h, a] of day) S.tally(T, rec, h, a, r() < S.winP(h, a, nets, K));
    out[S.postseason(T, rec, S.standings(T, rec, r), nets, K, r).champion] += 1 / n;
  }
  return out;
}
export function setLeagueNet(G) {
  G.nets = Object.fromEntries(Object.keys(G.teams).map((ab) => [ab, teamNet(G, ab)]));
}
// The cap for a future season: the draws already made, else the expected path.
export function capAt(G, s) {
  if (G.caps[s]) return G.caps[s];
  const last = Math.max(...Object.keys(G.caps).map(Number));
  return G.caps[last] * (1 + G.K.capGrowth.mean) ** (s - last);
}
const fig = (G, s) => (G.f[s] ??= C.figures(s, capAt(G, s)));
// whether a club's hard cap (if it has one) leaves room for sal more this season: the paths that sign
// without validateSigning (matching an offer sheet, a qualifying offer taken, the in-season fill) check it here
export const underHardCap = (G, ab, sal) => { const T = G.teams[ab]; return !T.hardCap || C.teamSalary(T, G, G.season) + sal <= fig(G, G.season)[T.hardCap]; };

// ---- preseason: cut to 15 standard contracts and 3 two-way ---------------------------------
// The rule the cutdown predictor uses: keep = value next season less non-guaranteed salary (a
// draftee's, between the draft and the new league year, is his first season's).
export function cutdown(G, r, ab, choose) {
  const T = G.teams[ab], P = G.players, s = G.season;
  const std = () => T.roster.filter((id) => !P[id].contract?.twoWay);
  while (std().length > 15) {
    const ranked = std().map((id) => { const y = C.yearOf(P[id].contract, s) || C.yearOf(P[id].contract, s + 1); return [id, M.marketValue(P[id], 0, fig(G, s).cap, G.K) - (y.sal - y.gtd)]; })
      .sort((a, b) => a[1] - b[1]);
    const id = choose ? choose(ranked.map((x) => x[0])) : ranked[0][0];
    release(G, ab, id, G.date, false);
  }
  const tw = T.roster.filter((id) => P[id].contract?.twoWay);
  for (const id of tw.slice(3)) release(G, ab, id, G.date, false);
}
export function release(G, ab, id, date, stretch) {
  const T = G.teams[ab], p = G.players[id];
  const s = C.seasonOf(date), F = fig(G, s), dead = [...T.dead, ...C.waive(p, date, stretch, F.cap).map((x) => ({ ...x, pid: id }))];
  const max = (xs) => Math.max(...xs.map((x) => xs.reduce((a, y) => a + (y.stretched && y.s === x.s ? y.amt : 0), 0)));
  if (stretch && max(dead) > F.stretchCap) throw new Error(`Stretched money may not pass 15% of the cap in a season ($${(F.stretchCap / 1e6).toFixed(1)}M).`);
  T.dead = dead;
  T.roster = T.roster.filter((x) => x !== id);
  p.waived = { s: G.season, sal: C.yearOf(p.contract, G.season)?.sal || 0, team: ab, date };
  p.sent = C.barred(p.contract);
  p.contract = null; p.tm = null; G.fa.push(id);
  G.log.push({ date, type: 'waive', team: ab, pid: id });
}

// ---- the season ----------------------------------------------------------------------------
// Roles: each club's coach sets every man's minutes when he plays (rotation, below).
export function assignRoles(G) {
  for (const ab of Object.keys(G.teams)) for (const [p, m] of rotation(G, ab)) p.mpg = m * (p.av ?? 0.9);
  G.rolesSet = true;
}
// A club's rotation as its coach sees it: [player, minutes he can expect on a night he is healthy],
// most first -- the minutes model (minutes.js) on the healthy roster, as the Trade Lab applies it:
// his share of the club's minutes so far this season and lately, last season's minutes (all a new
// season has to go on), a rookie's draft slot, his starts, usage, age and fouls. The coach (staff.js
// coachPull: toward true talent, or away) and a rebuilding club playing its young (K.tankYouth) lean
// on it; both are kept on the club for the nights themselves (season.js).
export function rotation(G, ab) {
  const T = G.teams[ab], ps = T.roster.map((id) => G.players[id]);
  const s = ['offseason', 'draft'].includes(G.phase) ? G.season + 1 : G.season, st = G.cur?.season === s ? (G.cur.ms ||= {}) : {};
  T.pull = ST.coachPull(G, ab); T.tank = X.mode(projWins(G, ab)) === 'rebuild';
  return MN.expected(G.K.minutes, MN.club({ season: s, K: G.K }, ab, T, ps, st))
    .map(({ p, m }) => { p.role = { s: G.season, tm: ab, m }; return [p, m]; }).sort((a, b) => b[1] - a[1]);
}
// The season in steps, so the page can stop at the trade windows and a save can fall anywhere:
// seasonStart, seasonTo(frac) as often as wanted, then postseason.
// Rookie-scale team options for next season are decided by October 31 (Art. XI §2(b)), a season ahead of
// the year they cover: picked up, the year is guaranteed; declined, the deal ends with this season.
// decide.teamOption(p) is the user's call for his own club.
export function rookieOptions(G, decide = {}) {
  const s = G.season + 1;
  for (const [ab, T] of Object.entries(G.teams)) for (const id of T.roster) {
    const p = G.players[id], c = p.contract, y = C.yearOf(c, s);
    if (!c?.rookie || y?.opt !== 'tm') continue;
    if ((ab === G.user && decide.teamOption) ? decide.teamOption(p) : teamValue(G, ab, p) >= y.sal) { y.opt = null; y.gtd = y.sal; }
    else c.years = c.years.filter((x) => x.s < s);
  }
}
export function seasonStart(G, r, decide = {}) {
  rookieOptions(G, decide);
  // the first season keeps every club's real 2026-27 roles (the Trade Lab's minutes); after
  // that, coaches assign them
  assignRoles(G);                                   // the minutes model's roles, which the nights use (minutes.js)
  V.seasonForm(G.teams, G.players, G.K, r);
  setLeagueNet(G);
  for (const [ab, T] of Object.entries(G.teams)) T.gm.pre = projWins(G, ab) / 82;   // what each GM's season is judged against
  // the Cup's pots: last season's records; the first season, the projections
  const prev = Object.fromEntries(Object.entries(G.teams).map(([ab, T]) => { const x = G.lastRecord?.[ab]; return [ab, x ? x.w / (x.w + x.l) : T.gm.pre]; }));
  G.cur = S.startSeason(lg(G), G.season, r, prev); G.seasonOver = false;
  grantDPE(G);
  G.phase = 'season'; G.date = C.seasonDates(G.season).opening;
}
// a week at a time, so clubs short of bodies can sign help between weeks (shorthanded)
export const simTo = (G, r, to) => { while (G.cur.d < to) { S.simDays(lg(G), G.cur, r, Math.min(G.cur.d + 7, to)); shorthanded(G, r); seasonMarket(G); } };
export const seasonTo = (G, r, frac) => {
  simTo(G, r, Math.floor(G.cur.days.length * frac));
  if (frac <= WINDOWS[0].frac) grantDPE(G);                         // applications close Jan 15: by the Dec 15 stop
};
// In-season help, as real clubs sign it: a club down to fewer than 13 healthy men on standard deals
// signs the best young free agent it can (under three seasons in, as real 10-day men mostly come up
// from the G League) on a 10-day contract (about five games, the minimum prorated), from Jan 5,
// past 15 under the hardship exception once four or more are out (which also allows one earlier). A
// 10-day runs out and the man is a free agent again; a club still short signs again, him or another,
// but a man only twice: after two it signs him, or another, for the rest of the season, as it does
// before Jan 5 without a hardship (CBA_REFERENCE.md). The fringe players this
// brings in for a handful of games are a sixth of a real league's player-seasons. The user's
// staff does it for him unless he turns it off (G.staffSigns).
const TEN = 5;
// the calendar day of game day d: the schedule's days spread evenly from opening night to the season's end
export const dayDate = (G, d) => { const { opening, seasonEnd } = C.seasonDates(G.season), a = Date.parse(opening), b = Date.parse(seasonEnd);
  return new Date(a + Math.round((d / G.cur.days.length) * (b - a) / 864e5) * 864e5).toISOString().slice(0, 10); };
export function shorthanded(G, r) {
  const st = G.cur, s = G.season, F = fig(G, s), P = G.players, date = dayDate(G, st.d);
  for (const [ab, T] of Object.entries(G.teams)) {
    const g = st.played[ab];
    for (const id of T.roster.slice()) if (P[id].contract?.tenDay && g >= P[id].contract.tenDay) {
      T.roster = T.roster.filter((x) => x !== id); P[id].contract = null; P[id].tm = null; G.fa.push(id);
    }
    const noHelp = ab === G.user && !G.autoUser && G.staffSigns === false;
    const std = () => T.roster.filter((id) => !P[id].contract?.twoWay), out = std().filter((id) => [0, 1, 2].every((k) => st.hurt[id]?.[g + k])).length;   // out the next three games, as the hardship exception counts them
    // a 10-day from Jan 5, or before it under the hardship exception, and two per man with a club
    const tens = (id) => (P[id].tens?.s === s ? P[id].tens[ab] || 0 : 0), canTen = (id) => (date >= `${s + 1}-01-05` || out >= 4) && tens(id) < 2;
    // and 14 on the roster whatever the staff is told (By-Laws §6.03; the two weeks' grace is not modelled)
    while (std().length < 14 || (!noHelp && std().length - out < 13 && std().length < 15 + (out >= 4))) {
      const young = G.fa.filter((x) => P[x].yos < 3), id = (young.length ? young : G.fa).slice().sort((a, b) => v3(G, P[b]) - v3(G, P[a]))
        .find((x) => canTen(x) || std().length < 15); if (!id) break;
      const p = P[id];
      if (!underHardCap(G, ab, Math.ceil(C.minSalary(p.yos, F.cap) * (canTen(id) ? TEN / 82 : C.seasonLeft(date))))) break;
      if (canTen(id)) {
        sign(G, ab, p, 'min', Math.round(C.minSalary(p.yos, F.cap) * TEN / 82), 1, date, 0);
        p.contract.tenDay = g + TEN; p.contract.how = G.log.at(-1).how = 'tenDay'; p.tens = { ...(p.tens?.s === s ? p.tens : { s }), [ab]: tens(id) + 1 };
      } else sign(G, ab, p, 'min', Math.ceil(C.minSalary(p.yos, F.cap) * C.seasonLeft(date)), 1, date, 0);   // the rest of the season
    }
  }
}
// The season's market. Once the summer's closes (faEnd), a man still unsigned takes the minimum for the
// rest of the season (the game's: what real ones signed in season is not in the data): each week a
// computer club signs the free agent it gains most from, his worth to it over the games left less his
// pay and the tax it brings -- after the deadline a full club waiving its least valuable man on a minimum deal to make room -- never a man it let go this season
// (Art. VII §7(d)(5)). The few good men the summer leaves unsigned go here, and the bought out.
export function seasonMarket(G, human = G.autoUser ? null : G.user) {
  const st = G.cur, s = G.season, F = fig(G, s), P = G.players, date = dayDate(G, st.d);
  const pool = G.fa.slice().sort((a, b) => v3(G, P[b]) - v3(G, P[a])).slice(0, 20);
  for (const [ab, T] of Object.entries(G.teams)) {
    if (ab === human) continue;
    const left = C.seasonLeft(date), std = T.roster.filter((id) => !P[id].contract?.twoWay);
    // after the deadline, the buyout market, a full roster opens a spot by waiving its least valuable
    // man on a minimum deal, who is paid anyway; before it a club signs only into an open spot
    const cut = std.length < 15 || date <= C.seasonDates(s).deadline ? null : std.filter((id) => (C.yearOf(P[id].contract, s)?.sal ?? Infinity) <= 0.024 * F.cap && !P[id].contract.tenDay)
      .map((id) => [id, teamValue(G, ab, P[id])]).sort((a, b) => a[1] - b[1])[0];
    if (std.length >= 15 && !cut) continue;
    const dead = T.dead;
    if (cut) { T.roster = T.roster.filter((x) => x !== cut[0]); T.dead = [...dead, ...C.waive(P[cut[0]], date, false, F.cap)]; }    // the signing checked with his spot open and his pay on the books
    let best = null;
    for (const id of pool) {
      const p = P[id], sal = Math.ceil(C.minSalary(p.yos, F.cap) * left);
      if (!G.fa.includes(id) || (p.waived?.s === s && p.waived.team === ab)) continue;
      if (!C.validateSigning(G, { team: ab, pid: id, how: 'min', date, years: years5(sal, 1, 0), prior: (p.prior || 0) * 1e6 }).ok) continue;
      const gain = left * (teamValue(G, ab, p) - (cut ? cut[1] : 0)) - sal - today(G).tax(ab, [sal]);
      if (gain > 0 && (!best || gain > best.gain)) best = { id, sal, gain };
    }
    if (cut) { T.roster.push(cut[0]); T.dead = dead; }
    if (!best) continue;
    if (cut) release(G, ab, cut[0], date, false);
    const p = P[best.id]; sign(G, ab, p, 'min', best.sal, 1, date, 0);
  }
}
// The buyout market (_gm_buyout.py, K.buyout): just after the trade deadline, by March 1, a computer club
// waives a man whose deal runs out that summer and pays more than the minimum, at the fitted odds -- on
// his age, rating, salary and its record: older, worse, better paid men on losing clubs -- two or three
// a season; he is paid the rest of his deal less what he gives back, and goes to the season's market, where a contender's title odds make him worth
// more to it than to anyone (seasonMarket).
export function buyouts(G, r, human = G.autoUser ? null : G.user) {
  const K = G.K.buyout, s = G.season, F = fig(G, s), P = G.players;
  for (const [ab, T] of Object.entries(G.teams)) {
    if (ab === human) continue;
    const { w, l } = G.cur.record[ab], wp = w / Math.max(w + l, 1);
    for (const id of T.roster.slice()) {
      const p = P[id], y = C.yearOf(p.contract, s);
      if (!y || p.contract.twoWay || p.contract.tenDay || C.yearOf(p.contract, s + 1) || y.sal <= 0.024 * F.cap) continue;   // above the minimum (_gm_buyout.py)
      const z = K.const + K.age_30 * (p.age - 30) + K.rating * p.rate + K.sal_cap * y.sal / F.cap + K.wpct * wp;
      if (r() < 1 / (1 + Math.exp(-z))) {
        // he gives back the minimum for the games left, about what he will earn elsewhere: his old
        // club's charge falls by as much (the size is the game's; the give-backs are not in the data)
        const back = Math.round(C.minSalary(p.yos, F.cap) * C.seasonLeft(G.date));
        release(G, ab, id, G.date, false); G.log.at(-1).buyout = true;
        const x = T.dead.find((e) => e.pid === id && e.s === s); if (x) x.amt -= Math.min(back, x.amt);
      }
    }
  }
}
// A disabled player exception (CBA_REFERENCE.md): a man out for the rest of the season, as the league's
// physician would rule by Jan 15, gives his club the lesser of half his salary or the mid-level for a
// one-season signing until March 10 (trades into one are not modelled). One per man.
function grantDPE(G) {
  const s = G.season, F = fig(G, s), st = G.cur;
  for (const [ab, T] of Object.entries(G.teams)) for (const id of T.roster) {
    const p = G.players[id], g = st.played[ab], h = st.hurt[id], sal = C.yearOf(p.contract, s)?.sal || 0;
    if (!h || p.dpe === s || !sal || p.contract.twoWay || g >= 82 || !h.slice(g).every(Boolean)) continue;
    p.dpe = s;
    T.tpes.push({ dpe: true, amt: Math.round(Math.min(sal / 2, F.ntmle)), season: s, expires: `${s + 1}-03-10`, from: id });
  }
}
const lg = (G) => ({ teams: G.teams, players: G.players, const: G.K, fit: G.fit !== false });   // lineup fit: on unless the game turned it off
// trade windows in the season: Dec 15, when summer signings become tradable (56 of 173 days in),
// and the deadline (114 of 173)
export const WINDOWS = [{ frac: 56 / 173, date: 'dec15' }, { frac: 114 / 173, date: 'deadline' }];
// each club at full strength for the postseason, without two-way men or men waived after March 1 (By-Laws §6.05)
const postNets = (G) => Object.fromEntries(Object.keys(G.teams).map((ab) => { const ps = G.teams[ab].roster.map((id) => G.players[id]).filter((p) => !p.contract?.twoWay && !(p.waived?.date > C.seasonDates(G.season).mar1)), m = S.minutes(ps);
  return [ab, S.net(ps) + ST.scheme(G, ab) + S.fitBonus(G.fit !== false ? G.K.fit : null, ps, (p) => m[ps.indexOf(p)] / 48, fscale(G))]; }));
// a game saved before sign() gave a man his form: give it now, and the playoffs' strengths with it
export function mend(G) {
  for (const T of Object.values(G.teams)) for (const id of T.roster) { const p = G.players[id]; if (!Number.isFinite(p.play) && Number.isFinite(p.talent)) p.play = p.talent; }
  if (G.po?.nets && Object.values(G.po.nets).some((v) => !Number.isFinite(v))) G.po.nets = postNets(G);
  return G;
}
// The postseason in steps for the page: postseasonStart, then games (S.seriesGame on G.po.series)
// and S.nextRound until there is a champion, then postseasonEnd.
export function postseasonStart(G, r) {
  const K = G.K, res = G.cur;
  const stand = S.standings(G.teams, res.record, r);
  G.po = S.postseasonStart(G.teams, res.record, stand, postNets(G), K, r);
  G.po.stand = stand;
  G.phase = 'playoffs'; G.date = `${G.season + 1}-04-18`;
}
// Play every game left in the round, then move to the next.
export function playRound(G, r) { for (const x of G.po.series) while (S.seriesGame(x, G.po.nets, G.K, r)); S.nextRound(G.po, r); }
export function postseasonEnd(G) {
  const s = G.season, res = G.cur, po = G.po;
  G.history.push({ season: s, record: Object.fromEntries(Object.entries(res.record).map(([k, v]) => [k, [v.w, v.l]])),
    standings: po.stand, playin: po.playin, seeds: po.seeds, rounds: po.rounds.map((rd) => Object.fromEntries(Object.entries(rd).map(([k, v]) => [k, { winner: v.winner, games: v.games }]))), champion: po.champion });
  G.lastMins = res.mins; G.lastGp = res.gp; G.lastRecord = res.record; G.lastPlayin = po.playin; G.lastStand = po.stand;
  // the season's leaders and awards, on its lines and the regular season's record
  Object.assign(G.history.at(-1), { leaders: A.leaders(G, s), awards: A.awards(G, s) });
  // the NBA Cup: its groups, seeds, knockouts and champion
  const c = res.cup; if (c?.champion) G.history.at(-1).cup = { tables: c.tables, seeds: c.seeds, champion: c.champion,
    bracket: [...c.qf, ...c.sf, c.final].map(({ round, h, a, w, m }) => ({ round, h, a, w, by: Math.abs(m) })) };
  A.induct(G);                                      // the Hall of Fame's class, of men retired four seasons
  // each man's realised role this season (minutes.js), what next season's grows from: over 10+ nights, as fit
  for (const [id, [a, n]] of Object.entries(res.ar || {})) if (n >= 10 && G.players[id]) G.players[id].alphaReal = { ...G.players[id].alphaReal, [s]: +(a / n).toFixed(4) };
  // and his health: games on a roster, fit, minutes a fit night (season.availability reads them each summer)
  for (const [id, [h, t, mm]] of Object.entries(res.hl || {})) if (G.players[id]) G.players[id].health = { ...G.players[id].health, [s]: [h, t, h ? +(mm / h).toFixed(2) : 0] };
  delete G.cur; delete G.po;
  G.phase = 'offseason'; G.date = `${s + 1}-06-15`;
  return G.history.at(-1);
}
export function postseason(G, r) { postseasonStart(G, r); while (!G.po.champion) playRound(G, r); return postseasonEnd(G); }
export function playSeason(G, r, window = (date, k) => X.tradeWindow(G, r, date, TRADES[k], null)) {
  seasonStart(G, r);
  const d = C.seasonDates(G.season);
  for (const w of WINDOWS) { seasonTo(G, r, w.frac); G.date = d[w.date]; window(G.date, w.date); if (w.date === 'deadline') buyouts(G, r); assignRoles(G); }
  seasonTo(G, r, 1);
  return postseason(G, r);
}

// ---- end of season: the tax, service and Bird years, development, retirements --------------
export function endSeason(G, r) {
  const s = G.season, f = fig(G, s), P = G.players, pays = {};
  for (const [ab, T] of Object.entries(G.teams)) {
    const pay = pays[ab] = C.teamSalary(T, G, s), rep = [1, 2, 3, 4].filter((k) => T.taxpaid?.[s - k]).length >= 3;
    T.tax = T.tax || {}; T.tax[s] = C.taxBill(pay, f, rep);
    (T.taxpaid ||= {})[s] = pay > f.tax;
    (T.short ||= {})[s] = Math.max(0, f.minTeam - pay);   // below the floor, a club pays its players the shortfall (Art. VII §2(b))
    (T.over2 ||= {})[s] = pay > f.apron2;
    if (pay > f.apron2) freezePick(G, ab, s);
    settleFrozen(G, ab, s);
    for (const id of T.roster) { P[id].yos += 1; if (P[id].bird?.team === ab) P[id].bird.n += 1; else P[id].bird = { team: ab, n: 1 }; }
  }
  // each man's line for the season just played, kept for the page: club, games, minutes, and the
  // rating the season showed (the board's read pulled toward how he played, by his minutes, as a
  // real season's rating is estimated from that season); a man let go before it ended has his with
  // the last club he was on, and the year of service
  const gone = Object.keys(G.lastGp || {}).filter((id) => G.lastGp[id] && P[id].contract === null && !P[id].retired);
  for (const id of gone) P[id].yos += 1;
  for (const [ab, id] of [...Object.entries(G.teams).flatMap(([t, T]) => T.roster.map((id) => [t, id])), ...gone.map((id) => [G.log.findLast((x) => x.pid === id && ['sign', 'waive'].includes(x.type)).team, id])]) {
    const p = P[id], gp = G.lastGp?.[id] || 0, m = G.lastMins?.[id] || 0;
    const rate = V.seasonRate(p, m, G.K, G.hidden);
    (p.log ||= []).push({ s, tm: ab, tw: p.contract?.twoWay ? 1 : undefined, gp, mpg: gp ? +(m / gp).toFixed(1) : 0, rate: +rate.toFixed(2), lean: +(p.lean ?? 0).toFixed(2), p100: V.boxLine(p, gp && m / gp, G.K, s, gp) ?? undefined });
  }
  V.endSeason(P, G.lastMins || {}, G.K, r, G.hidden);
  // Ratings are relative -- points per 100 against an average player -- so the league's
  // minutes-weighted average stays where it began; entries, aging and exits would otherwise let
  // the whole league drift.
  const rostered = Object.values(G.teams).flatMap((t) => t.roster.map((id) => P[id]));
  const wmean = (k) => { let a = 0, w = 0; for (const p of rostered) { const m = G.lastMins?.[p.id] || 0; a += m * p[k]; w += m; } return a / w; };
  G.leagueLevel ??= wmean('talent');
  const shift = wmean('talent') - G.leagueLevel;
  for (const p of Object.values(P)) { p.talent -= shift; p.rate -= shift; }

  for (const p of Object.values(P)) if (p.contract === null && G.lastMins?.[p.id] === undefined) p.idle = (p.idle || 0) + 1;
  // each GM's season on the books; the computer clubs' GMs who lose their jobs, and who replaces them (gm.js)
  GM.closeSeason(G, G.history.at(-1), pays);
  const rec = Object.fromEntries(Object.entries(G.teams).map(([ab, T]) => [ab, T.gm.rec.at(-1)])), gm0 = Object.fromEntries(Object.entries(G.teams).map(([ab, T]) => [ab, T.gm.id]));
  GM.summer(G, r);
  // the staffs: some hired away, a computer club's seats refilled, the user's market (staff.js)
  ST.benchSummer(G, r, rec, Object.fromEntries(Object.entries(G.teams).map(([ab, T]) => [ab, T.gm.id !== gm0[ab]])));                           // head coaches and trainers changing clubs (staff.js)
  if (G.hidden) { const gone = ST.summer(G, G.history.at(-1), r); G.staffSay = gone.map((h) => `${h.nm} (${ST.KINDS[h.t].label.toLowerCase()}) was hired away.`).join(' '); }
  G.seasonOver = true;                              // trades reopen once the season's books are closed
}
// a second-apron team's first-round pick seven drafts out is frozen (Art. VII §2(f))
function freezePick(G, ab, s) { const k = `${ab}|${s + 8}|1`; G.picks[k] = { ...(G.picks[k] || { t: 'clear' }), frozen: true }; }
// over the four seasons after the freeze, three below the second apron thaw the pick; two above it
// freeze it for good and send it to the end of the first round
export function settleFrozen(G, ab, s) {
  const T = G.teams[ab];
  for (let fs = s - 4; fs < s; fs++) {
    const k = `${ab}|${fs + 8}|1`, e = G.picks[k];
    if (!e?.frozen || e.end) continue;
    const after = [1, 2, 3, 4].map((j) => fs + j).filter((t) => t <= s && t in (T.over2 || {})), over = after.filter((t) => T.over2[t]).length;
    if (over >= 2) e.end = true;
    else if (after.length - over >= 3) { delete e.frozen; if (e.t === 'clear' && Object.keys(e).length === 1) delete G.picks[k]; }
  }
}

// ---- the draft ---------------------------------------------------------------------------------
// Lottery balls from the play-in: 2 for the three worst, 3 for the rest who missed it, 2 for the
// 9/10 teams, 1 for the 7/8 losers who then lost again. Then 17-30 by record, round 2 by record.
// In steps for the page: draftStart (lottery, order, the class), draftNext (picks until the user's
// club is on the clock, or with `choice` makes its pick and goes on), draftEnd.
export function draftStart(G, r) {
  const s = G.season, year = s + 1, rec = G.lastRecord, pin = G.lastPlayin;
  const playoff = new Set([...G.history.at(-1).seeds.East, ...G.history.at(-1).seeds.West]);
  const byRec = Object.keys(G.teams).sort((a, b) => rec[a].w - rec[b].w || r() - 0.5);
  const lotteryTeams = byRec.filter((ab) => !playoff.has(ab));
  // balls: 1 for a 7/8 loser who then lost the 8th-seed game, 2 for the 9/10 teams, 2 for the
  // three worst records, 3 for everyone else out of the playoffs
  const one = new Set(), two = new Set();
  for (const c of ['East', 'West']) {
    const p = pin[c];
    if (p.eighth !== p.l78) one.add(p.l78);
    two.add(p.l910); if (p.eighth !== p.w910) two.add(p.w910);
  }
  const balls = lotteryTeams.map((ab, i) => ({ ab, balls: one.has(ab) ? 1 : i < 3 || two.has(ab) ? 2 : 3 }));
  const lot = D.lottery(balls, r, G.lotteryHist);
  for (const ab of Object.keys(G.teams)) {
    const h = G.lotteryHist[ab] ||= { top5: [] };
    const slot = lot.indexOf(ab);
    h.no1 = slot === 0; h.top5.push(slot >= 0 && slot < 5); h.top5 = h.top5.slice(-2); h.top5x2 = h.top5.length === 2 && h.top5.every(Boolean);
  }
  const first = [...lot, ...byRec.filter((ab) => playoff.has(ab))];
  const { order, created } = D.resolvePicks([D.frozenLast(first, year, G.picks), byRec], year, G.picks, G.swaps);
  Object.assign(G.picks, created);
  const cls = D.generateClass({ names: G.names, draft: G.draftData }, s, r), pool = cls.filter((p) => !p.undrafted);
  // the rest of the class, the next 30 on the model's board, the draft usually passes over: on the
  // board too, and whoever goes unpicked joins the summer's market (draftEnd)
  const rest = cls.filter((q) => q.undrafted);
  for (const p of rest) { p.rate = G.hidden ? shrinkBoard(p, cls) : p.talent; p.se = 1.0; p.prior = 0; p.seen = G.K.priorMinutes; p.trend = (G.hidden ? G.K.trendHidden : G.K.dev.trend) * V.tsc(G.K, p.talent) * r.normal(); p.mpg = M.mpgFor(p.rate, G.K) * p.av; G.players[p.id] = p; }
  for (const p of pool) {
    // hidden talent: the league sees the model's board, shrunk to what it predicts of talent over the
    // whole class (the undrafted too: they are on the board); else the truth
    p.rate = G.hidden ? shrinkBoard(p, cls) : p.talent;
    // the growth the league expects by where the class had him (the slot his talent was drawn for)
    // and his talent; his own is his donor's
    Object.assign(p, V.growth(G.K, +p.id.split('-')[1], p.talent));
    p.se = 1.0; p.prior = 0; p.seen = G.K.priorMinutes; p.trend = p.g / (1 + G.K.dev.rho);   // his own early growth (D.generateClass), as growth() turns two seasons into a trend
    p.mpg = M.mpgFor(p.rate, G.K) * p.av;
    G.players[p.id] = p;
  }
  // what the board misses: each prospect's talent less the league's read of him, over the class
  const resid = G.hidden ? cls.map((p) => +(p.talent - p.rate).toFixed(3)) : [0];
  G.draft = { year, order, avail: [...pool, ...rest].map((p) => p.id), picks: [], lottery: lot, resid, hold: Math.sqrt(resid.reduce((a, x) => a + x * x, 0) / resid.length) };
  settleDraft(G);
  G.phase = 'draft'; G.date = `${year}-06-24`;
}
// The draft settles its picks: the ledger shows who holds each slot, protections and swaps spent,
// so a pick trades from the club the order says holds it. Idempotent (trades keep the two in step).
export function settleDraft(G) {
  const y = G.draft.year;
  for (const e of G.draft.order) {
    const id = `${e.origin}|${y}|${e.slot <= 30 ? 1 : 2}`, fr = G.picks[id]?.frozen;
    if (e.holder === e.origin && !fr) delete G.picks[id]; else G.picks[id] = { t: 'gone', h: e.holder, ...(fr ? { frozen: true } : {}) };
  }
  if (G.swaps) { delete G.swaps[`${y}|1`]; delete G.swaps[`${y}|2`]; }
}
// A prospect as the draft board draws him (9_board.py), from the game's own development: n careers
// of 20 seasons, his talent the league's read plus a miss drawn from this class's (busts and all),
// then each year the age curve, his fading personal trend and a random walk, and his offense-minus-
// defense lean drifting as the league's do. A season's quality is his wins at full health in the
// minutes the game gives a man of that rating, its value his wins at his availability. The board's
// fans, at its eight levels: value over his first four seasons; quality as a rookie, over four
// seasons and at his peak (seasons 1-7); offense and defense over four; each season's value. His
// worth to the club that drafts him, at the draft's cap as the board prices a class, on the board's
// contract model (K.boardMkt, its viewer's clubPath): the rookie deal at market while the club holds
// him (four seasons from the first round, two from the second, by where the league's read would have
// him go), then at each deal's end it keeps him or not and pays him the max or a non-max share of
// the cap, value less pay. And his chance of being in the league in
// seasons 1-6, as the game's own leagues have kept such men (K.stick).
export const QL = [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99];
const FANS = new Map();
// k: the share of the board's miss left in the read (0: yours, shown the truth, G.reveal; below 1 with a staff, staff.js)
export function fans(G, p, k = 1, n = 400) {
  const key = `${G.seed}|${G.draft.year}|${p.id}|${k}`;
  if (FANS.has(key)) return FANS.get(key);
  const K = G.K, sd = G.hidden ? K.trendHidden : K.dev.trend, rho = K.dev.rho, res = G.draft.resid.map((x) => k * x), cap = capAt(G, G.draft.year);
  const r = S.rng([...p.id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7));
  const mins = (x) => K.beta * 82 * M.mpgFor(x, K) / 48;
  // the board's contract model at a season's wins w (its keepP, holdP, dealMax)
  const B = K.boardMkt, lg = (z) => 1 / (1 + Math.exp(-z)), sw = (w) => Math.sqrt(Math.max(w, 0));
  G.draft.proj ??= Object.fromEntries(G.draft.avail.map((id) => G.players[id]).sort((a, b) => b.rate - a.rate).map((q, i) => [q.id, i + 1]));
  const pick = G.draft.proj[p.id] ?? 61, Lr = pick <= 30 ? 4 : 2;
  const holdP = (w, k) => { const c = B.rookie, r2 = +(pick > 30); return lg(c.a + c.war * w + c.sqrt_war * sw(w) + c.round2 * r2 + c.ln_pick * Math.log(Math.min(pick, 61)) + c.k3 * (k === 3) + c.k4 * (k === 4) + c.r2_k3 * r2 * (k === 3) + c.r2_k4 * r2 * (k === 4)); };
  const keepP = (first, w, age) => M.keepP(K, first, w, age), deal = (first, w, svc, age) => M.redeal(K, first, w, svc, age);
  const fan = (a) => { a.sort((x, y) => x - y); return QL.map((u) => +a[Math.floor(u * (a.length - 1))].toFixed(2)); };
  const A_ = { v: [], r: [], q: [], k: [], o: [], d: [], V: [], vs: Array.from({ length: 20 }, () => []), kept: Array(20).fill(0), mkt: Array(20).fill(0) };
  let star = 0;
  for (let t = 0; t < n; t++) {
    let x = p.rate + res[Math.floor(r() * res.length)], gr = V.growth(K, Math.min(pick, 60), x), tr = gr.tp + sd * gr.dsd * V.tsc(K, x) * r.normal(), lean = p.lean ?? 0, sum = 0, sq = 0, so = 0, sdf = 0, pk = -Infinity, val = 0, st = false;
    let surv = 1, wp = 0, mx = 0, pmax = 0, nm = 0;
    for (let k = 1; k <= 20; k++) {
      const age = p.age + k - 1, m = mins(x), q = m * (x - K.repl), w = q * p.av, pr = M.price(w, cap, K) / 1e6;
      if (k <= 4) { sum += w; sq += q; so += m * ((x + lean) / 2 - K.repl / 2); sdf += m * ((x - lean) / 2 - K.repl / 2); }
      if (k === 1) A_.r.push(q);
      if (k <= 7) { pk = Math.max(pk, q); st ||= x >= 3; }
      A_.vs[k - 1].push(w);
      // the club's season: held through the rookie deal, then kept or not at each deal's end
      if (k <= Lr) { if (k >= 2) surv *= holdP(wp, k); }
      else if ((k - 1 - Lr) % 4 === 0) { const first = k - 1 === Lr; surv *= keepP(first, wp, age - 0.4); ({ mx, pmax, nm } = deal(first, wp, k - 1, age - 0.4)); }
      const keep = surv * (k <= Lr ? pr : pmax * (pr - mx * cap / 1e6) + (1 - pmax) * (pr - nm * cap / 1e6));
      val += keep; A_.kept[k - 1] += keep / n; A_.mkt[k - 1] += pr / n; wp = w;
      const u = V.tsc(K, x); x += V.agingStep(K, age, x) + tr + K.dev.walk * u * r.normal();
      tr = rho * tr + Math.sqrt(1 - rho * rho) * sd * gr.dsd * u * r.normal();
      lean += V.interp(K.od.drift, age) + K.od.rho * lean + K.od.sd * r.normal();
    }
    A_.v.push(sum / 4); A_.q.push(sq / 4); A_.k.push(pk); A_.o.push(so / 4); A_.d.push(sdf / 4); A_.V.push(val); star += st / n;
  }
  const stay = Object.values(K.stick).map((c) => 1 / (1 + Math.exp(-(c.const + c.rate * p.rate + c.av * p.av + c.age * p.age))));
  const Vs = A_.V.slice().sort((a, b) => a - b), out = { v: fan(A_.v), r: fan(A_.r), q: fan(A_.q), k: fan(A_.k), o: fan(A_.o), d: fan(A_.d), vs: A_.vs.map(fan),
    EV: A_.V.reduce((a, b) => a + b) / n, V10: Vs[Math.floor(0.1 * n)], V90: Vs[Math.floor(0.9 * n)], kept: A_.kept, mkt: A_.mkt, star, stay, pp: stay[0] };
  FANS.set(key, out);
  return out;
}
// The pick on the clock, or null when the draft is done.
export const onClock = (G) => G.draft.order[G.draft.picks.length] || null;
// Make picks: the user's (choice) when he is on the clock, then the computer clubs', stopping at
// the user's next pick or after n of theirs (so the user can trade between picks).
export function draftNext(G, r, choice, human = G.user, n = Infinity) {
  const it = draftSteps(G, r, choice, human, n);
  let x = it.next(); while (!x.done) x = it.next();
  return x.value;
}
// the same, a pick at a time: yields each pick as it is made ({ slot, team, pid }), so the page can draw
// between them (app.js); returns what draftNext does
export function* draftSteps(G, r, choice, human = G.user, n = Infinity) {
  const D_ = G.draft, s = G.season, year = D_.year;
  let made = 0;
  while (D_.picks.length < D_.order.length) {
    if (D_.order[D_.picks.length].holder !== human) tradeUp(G, D_.picks.length, human);
    const { slot, holder } = D_.order[D_.picks.length];
    if (holder === human && choice == null) return { slot, holder };          // on the clock
    if (holder !== human && made++ >= n) return { slot, holder };
    const avail = D_.avail.map((id) => G.players[id]);
    // a computer club takes the man worth most on its estimate (gm.js: the board, its own read, the draft so far)
    const cap = capAt(G, year), p = holder === human ? G.players[choice] : avail.reduce((a, q) => (prospectWorth(G, holder, q, cap) > prospectWorth(G, holder, a, cap) ? q : a));
    choice = null;
    GM.draftLeft(G, holder, p, avail, capAt(G, year), (q) => fans(G, q).EV * 1e6);   // the board's worth, $M
    D_.avail = D_.avail.filter((id) => id !== p.id);
    GM.learn(G, holder, p, D_.avail.map((id) => G.players[id]), (q, rate) => worthAt(G, q, rate, cap));   // every club sees the pick
    p.draft = { year, round: slot <= 30 ? 1 : 2, pick: slot, team: holder };
    // a first-rounder signs his scale deal; a second-rounder's club holds his rights, to sign him
    // when the league year opens or leave him abroad (newLeagueYear)
    if (slot > 30) (G.teams[holder].rights ||= []).push(p.id);
    else {
      p.tm = holder; p.contract = { ...D.rookieContract(slot, s, capAt(G, year)), signed: `${year}-07-07` };
      p.bird = { team: holder, n: 0 };
      G.teams[holder].roster.push(p.id);
    }
    D_.picks.push({ slot, team: holder, pid: p.id });
    yield D_.picks.at(-1);
  }
  return null;
}
// A prospect's worth at a rating, $: his market value over four seasons; to club c, at its estimate
// of him (gm.js)
export const worthAt = (G, q, rate, cap) => [0, 1, 2, 3].reduce((a, h) => a + M.marketValue({ ...q, rate, mpg: undefined }, h, cap, G.K) / M.DISC ** h, 0);
export const prospectWorth = (G, c, q, cap) => worthAt(G, q, GM.estimate(G, c, q), cap);
// The league's view of a class: each prospect's worth on the board, and how fast it rises with his
// rating -- so another club's pick, its estimate straying from the board by GM.pickSd, can be drawn
// in worth (simPick)
function publicView(G, pool, cap) {
  const v = {}, s = {};
  for (const q of pool) { v[q.id] = worthAt(G, q, q.rate, cap); s[q.id] = (worthAt(G, q, q.rate + 0.1, cap) - v[q.id]) / 0.1; }
  return { v, s };
}
const simPick = (pool, r, sd, view) => { let b = null, bv = -Infinity; for (const q of pool) { const x = view.v[q.id] + view.s[q.id] * sd * r.normal(); if (x > bv) { bv = x; b = q; } } return b; };
// Draft night: before a computer club picks, a club with a later pick may trade up for it. The
// climber gets the man it values most now, on its estimate (gm.js: the board, its private read, and
// what the picks so far have shown); staying put it gets the best of those left at its own pick,
// which it weighs over the draft played out NIGHT times from here, each club picking on the board's
// worth with the spread its estimates have from outside (GM.pickSd, simPick) -- the man it wants, or one as good, may well fall to
// it. The club moving down gets the best of those left at the later pick instead of the best now.
// Each side must come out ahead by what it needs (X.need), the climber adding picks as needed
// (X.payIn): the price of moving up, the chance of not needing to, and how far each club trusts its
// own read set how often it happens; a man's worth is less his scale salary. The user's club trades
// on draft night through the trade page.
const NIGHT = 20;
// the market drawn once for the night, again after each trade (between, only rookies' scale deals
// change); the picks still in play, every pick
const NIGHTX = new WeakMap();
function tradeUp(G, k, human) {
  if (NIGHTX.get(G)?.n !== G.log.length || NIGHTX.get(G).k > k) NIGHTX.set(G, { n: G.log.length, k, x: { ...X.market(G), memo: new Map() }, worth: {} });   // its worths kept all night
  NIGHTX.get(G).k = k;
  G._worth = NIGHTX.get(G).worth;                              // and each man's worth to each club (trades.js playerWorth), until a trade
  try { tradeUpAt(G, k, human); } finally { delete G._worth; }
}
function tradeUpAt(G, k, human) {
  const D_ = G.draft, e = D_.order[k], H = e.holder;
  const x0 = NIGHTX.get(G).x, used = new Set(D_.order.slice(0, D_.picks.length).map((o) => `${o.origin}|${D_.year}|${o.slot <= 30 ? 1 : 2}`));
  const x = { ...x0, pv: Object.fromEntries(Object.entries(x0.pv).filter(([id]) => !used.has(id))) }, cap = capAt(G, D_.year), league = { ...G, picks: x.pv, ledger: G.picks };
  const avail = D_.avail.map((id) => G.players[id]), memo = new Map();
  const mv = (c, q) => { const key = `${c}|${q.id}`; if (!memo.has(key)) memo.set(key, prospectWorth(G, c, q, cap)); return memo.get(key); };
  const scale = (slot) => D.rookieContract(slot, G.season, cap).years.reduce((a, y, i) => a + y.sal / M.DISC ** i, 0);
  const W = (c, v, i) => v - scale(D_.order[i].slot);
  // the draft played out from here: in each run, the pick at which each man goes
  const rr = S.rng(D_.year * 100 + k), runs = [], view = publicView(G, avail, cap);
  for (let n = 0; n < NIGHT; n++) {
    let pool = avail.slice(); const at = new Map();
    for (let i = k; i < D_.order.length && pool.length; i++) {
      const q = simPick(pool, rr, GM.pickSd(G, G.teams[D_.order[i].holder].gm), view); at.set(q.id, i); pool = pool.filter((y) => y !== q);
    }
    runs.push(at);
  }
  const sorted = {}, by = (c) => (sorted[c] ||= avail.slice().sort((a, b) => mv(c, b) - mv(c, a)));
  // what club c expects at pick i: the best man, on its estimate, still there in each run (left: who
  // is there, by the run; none left, nothing)
  const expect = (c, i, left = (q, at) => (at.get(q.id) ?? Infinity) >= i) => runs.reduce((a, at) => { const q = by(c).find((y) => left(y, at)); return a + (q ? mv(c, q) : 0); }, 0) / runs.length;
  const id = (o) => `${o.origin}|${D_.year}|${o.slot <= 30 ? 1 : 2}`;
  let top = null;
  for (const B of Object.keys(G.teams)) {
    const j = D_.order.findIndex((o, i) => i > k && o.holder === B);
    if (B === H || B === human || j < 0) continue;
    const want = by(B)[0], mine = by(H)[0];
    // moving down, H finds at j those the run leaves there, and the man it would have taken at k, but not want, B's now
    const eB = expect(B, j), eH = expect(H, j, (q, at) => q !== want && ((at.get(q.id) ?? Infinity) >= j || at.get(q.id) === k));
    const slots = { [B]: W(B, mv(B, want), k) - W(B, eB, j), [H]: W(H, eH, j) - W(H, mv(H, mine), k) };
    const size = { [B]: Math.abs(W(B, mv(B, want), k)) + Math.abs(W(B, eB, j)), [H]: Math.abs(W(H, eH, j)) + Math.abs(W(H, mv(H, mine), k)) };
    const trade = { date: G.date, moves: [], picks: [{ id: id(e), from: H, to: B }, { id: id(D_.order[j]), from: B, to: H }], swaps: [], cash: [] };
    const g = (c) => X.gain(G, x, c, { ...trade, picks: trade.picks.slice(2) }) + (slots[c] ?? 0);
    const need = (c) => X.need(G, x, c, { ...trade, picks: trade.picks.slice(2) }, size[c]);   // the slots sized by what the club makes of them
    if (g(B) <= need(B)) continue;
    X.payIn(G, x, trade, g, league, B, H, () => need(H));
    const res = C.validateTrade(league, trade);
    const score = Math.min(g(B) / need(B), g(H) / need(H));
    if (res.ok && score > 1 && (!top || score > top.score)) top = { trade, res, score };
  }
  if (!top) return;
  X.complete(G, top);
}
// The chance each prospect is still on the board at the user's next pick: the clubs ahead pick
// by the same rule as draftNext, n times over (a fixed seed, so the page doesn't flicker).
export function there(G, n = 400) {
  const D_ = G.draft, k = D_.order.findIndex((e, i) => i >= D_.picks.length && e.holder === G.user), r = S.rng(D_.year), c = {};
  if (k < 0) return null;
  const view = publicView(G, D_.avail.map((id) => G.players[id]), capAt(G, D_.year));
  for (let t = 0; t < n; t++) {
    let pool = D_.avail.map((id) => G.players[id]);
    for (let i = D_.picks.length; i < k; i++) { const p = simPick(pool, r, GM.pickSd(G, G.teams[D_.order[i].holder].gm), view); pool = pool.filter((x) => x !== p); }
    for (const p of pool) c[p.id] = (c[p.id] || 0) + 1 / n;
  }
  return { slot: D_.order[k].slot, p: c };
}
// The chance each prospect goes with the pick on the clock: the club on it picks by its own rule,
// n times over (a fixed seed per pick, so the page doesn't flicker).
export function takenNow(G, n = 400) {
  const D_ = G.draft, c = onClock(G), r = S.rng(D_.year * 100 + D_.picks.length), pool = D_.avail.map((id) => G.players[id]), out = {};
  const view = publicView(G, pool, capAt(G, D_.year));
  for (let t = 0; t < n; t++) { const p = simPick(pool, r, GM.pickSd(G, G.teams[c.holder].gm), view); out[p.id] = (out[p.id] || 0) + 1 / n; }
  return out;
}
// Draft and stash: a club leaves a first-round pick abroad before his rookie deal begins, keeping his
// rights; he signs the scale for his slot whenever it brings him over (newLeagueYear's rights).
export function stash(G, ab, id) {
  const T = G.teams[ab], p = G.players[id];
  T.roster = T.roster.filter((x) => x !== id); p.contract = null; p.tm = null; p.abroad = G.season + 1;
  (T.rights ||= []).push(id);
}
export function draftEnd(G) {
  for (const id of G.draft.avail) { const p = G.players[id]; p.tm = null; p.contract = null; G.fa.push(id); }
  G.history.at(-1).draft = G.draft.picks; G.lastDraft = G.draft.year;
  delete G.draft;
  G.phase = 'offseason';
}
export function runDraft(G, r) { draftStart(G, r); draftNext(G, r, null, null); const p = G.draft.picks; draftEnd(G); return p; }
function shrinkBoard(p, pool) {
  const t = pool.map((x) => x.talent), b = pool.map((x) => x.board);
  const mean = (a) => a.reduce((x, y) => x + y) / a.length, mt = mean(t), mb = mean(b);
  const cov = t.reduce((a, x, i) => a + (x - mt) * (b[i] - mb), 0) / t.length, vb = b.reduce((a, x) => a + (x - mb) ** 2, 0) / b.length;
  return mt + cov / vb * (p.board - mb);
}

// ---- options, qualifying offers, free agents -----------------------------------------------------
// Into the new league year: options are decided on value, expiring deals end, qualifying offers go
// to rookie-scale players worth them, and every expiring man's club keeps a cap hold on him.
export function newLeagueYear(G, r, decide = {}) {
  const s = G.season + 1, f = fig(G, s), P = G.players;
  for (const p of Object.values(P)) p.av = S.availability(G.K, p, s);   // each man's health for the new season, from his seasons so far
  G.caps[s] = G.caps[s] ?? G.caps[G.season] * (1 + Math.min(G.K.capGrowth.max, Math.max(0, G.K.capGrowth.mean + G.K.capGrowth.sd * r.normal())));
  for (const k in G.f) if (k > s) delete G.f[k];                 // later seasons' figures projected again from the new cap
  G.f[s] = C.figures(s, G.caps[s]);
  const F = G.f[s];
  for (const [ab, T] of Object.entries(G.teams)) {
    T.holds = []; T.rfa = [];
    for (const id of T.roster.slice()) {
      const p = P[id], c = p.contract, y = C.yearOf(c, s);
      if (y?.opt === 'pl') {                                   // player option: in if the market won't beat it
        const inn = (decide.playerOption || ((pp) => y.sal >= askOf(G, pp, F).sal))(p);
        if (!inn) c.years = c.years.filter((x) => x.s < s);
        else { y.opt = null; y.gtd = y.sal; }                 // an option taken up is guaranteed
      } else if (y?.opt === 'tm') {
        const keep = (ab === G.user && decide.teamOption) ? decide.teamOption(p) : teamValue(G, ab, p) >= y.sal;
        if (!keep) c.years = c.years.filter((x) => x.s < s);
        else { y.opt = null; y.gtd = y.sal; }
      }
      if (!C.yearOf(c, s)) {                                   // expiring: a free agent
        const prior = (C.yearOf(c, s - 1)?.sal || 0);
        p.prior = prior / 1e6; p.freeFrom = ab;
        if (c.rookie && p.draft?.round === 1) {                // a qualifying offer makes him restricted
          const qo = C.rookieQO(p.draft.pick, capAt(G, p.draft.year), (G.lastMins?.[id] || 0) / 82 >= 2000 / 82);
          const tender = (ab === G.user && decide.qo) ? decide.qo(p, qo) : teamValue(G, ab, p) >= qo;
          if (tender) { p.qo = qo; T.rfa.push(id); }
        }
        if (!c.twoWay) T.holds.push({ pid: id, amt: C.capHold(p, prior, C.avgSalary(capAt(G, s - 1)), F) });
        T.roster = T.roster.filter((x) => x !== id);
        p.contract = null; p.tm = null; G.fa.push(id);
      }
    }
    T.dead = T.dead.filter((x) => x.s >= s);
    T.tpes = T.tpes.filter((e) => e.expires >= `${s}-07-01`);
    T.hardCap = T.hardCapNext || null; delete T.hardCapNext; T.cashSent = 0; T.cashRecv = 0;   // a hard cap carried from after last season holds
    T.exc = C.freshExceptions(T, F);
  }
  // second-round picks and the men a club keeps abroad, once every club's free agents are on the
  // market: a two-year deal for a man worth more over three seasons than the marginal free agent
  // (the one the league's last open roster spot would go to), else a two-way deal for one worth more
  // than the marginal young man for the open two-way spots, else he plays abroad another season,
  // his club holding his rights, for up to four summers, as he does when the two-way deal he would
  // take finds his club's three two-way spots full (decide.second for the user: 'deal', 'twoWay' or null)
  const R = Object.values(G.teams).flatMap((T) => T.rights ?? []), all = Object.values(G.teams), v = (id) => v3(G, P[id]);
  const std = all.reduce((a, T) => a + 15 - T.roster.filter((x) => !P[x].contract?.twoWay).length, 0), tw = all.reduce((a, T) => a + 3 - T.roster.filter((x) => P[x].contract?.twoWay).length, 0);
  const bar = (ids, n) => ids.map(v).sort((a, b) => b - a)[Math.max(n - 1, 0)] ?? -Infinity;
  const barStd = bar([...G.fa, ...R], std), barTw = bar([...G.fa.filter((x) => P[x].yos < 4), ...R], tw);
  for (const [ab, T] of Object.entries(G.teams)) {
    T.rights = (T.rights ?? []).filter((id) => {
      const p = P[id], want = ab === G.user && decide.second ? decide.second(p) : v(id) > barStd ? 'deal' : v(id) > barTw ? 'twoWay' : null;
      const how = want === 'twoWay' && T.roster.filter((x) => P[x].contract?.twoWay).length >= 3 ? null : want;   // his club's three two-way spots full: abroad
      if (!how) { if (s - p.draft.year >= 3) p.retired = G.season; else p.abroad = s; return !p.retired; }
      delete p.abroad; delete p.idle;
      p.contract = { ...(how === 'deal' ? D.rookieContract(p.draft.pick, s - 1, F.cap) : D.twoWayContract(s - 1, F.cap)), signed: `${s}-07-07` };
      p.tm = ab; p.bird = { team: ab, n: 0 }; T.roster.push(id);
      return false;
    });
  }
  G.season = s; G.date = `${s}-07-01`; G.phase = 'freeagency';
  retire(G, r);
}
// Retirements, each summer before free agency: every man draws his chance of walking away from the
// fitted model (K.retire, _gm_retire.py: age, rating, last season's minutes per game played, log and linear), and a
// man under contract who retires forfeits the rest of it -- but not a man under 30 with guaranteed
// money still to come: the model reads every exit from the league, and a young one is a fringe man
// going overseas, which a guaranteed deal keeps him from (he is waived first, then goes unsigned). A
// free agent who has gone a season unsigned is out of the league too: the market passed on him.
function retire(G, r) {
  const K = G.K.retire, P = G.players;
  const pRet = (p) => { const l = p.log?.at(-1); if (!l?.mpg || (p.age < 30 && C.yearOf(p.contract, G.season)?.gtd > 0)) return 0;
    return 1 / (1 + Math.exp(-(K.const + K.age_27 * (p.age - 27) + K.rating * p.rate + K.log_mpg * Math.log(l.mpg) + K.mpg * l.mpg))); };
  // his cap hold and qualifying-offer rights go with him: newLeagueYear set them before this runs, and a
  // retired man's hold went on cutting into his old club's room
  const out = (p, ab) => { p.retired = G.season; delete p.tm; p.contract = null; G.log.push({ date: G.date, type: 'retire', team: ab, pid: p.id });
    for (const T of Object.values(G.teams)) { T.holds = (T.holds || []).filter((h) => h.pid !== p.id); T.rfa = (T.rfa || []).filter((id) => id !== p.id); } };
  for (const [ab, T] of Object.entries(G.teams)) T.roster = T.roster.filter((id) => { const p = P[id]; if (r() < pRet(p)) { out(p, ab); return false; } return true; });
  G.fa = G.fa.filter((id) => { const p = P[id]; if ((p.idle || 0) >= 1 || r() < pRet(p)) { out(p, p.freeFrom || null); return false; } return true; });
}

// ---- free agency -------------------------------------------------------------------------------
// Day 0: clubs re-sign their own on Bird rights, as often as the re-signing model says players stay.
// Then rounds: each club bids for the free agent its GM values most above the price, through
// whatever the rules leave it (room, an exception, the minimum); each player takes the best offer
// that meets an ask that falls as the summer goes; restricted players' clubs may match.
// In steps for the page: faStart (re-signings), faDay as often as wanted, faEnd. human is the
// user's club (null: computer GMs run every club). user: { resign(p, ask) } for faStart and
// { offers: [{ pid, ab, how, sal, years }], match: { pid: bool } } for faDay -- an offer sheet to the
// user's restricted free agent waits a day for the user's answer.
export const FA_DAYS = 30;                                     // the market's last day
const faDate = (s, d) => new Date(Date.UTC(s, 6, 6 + d)).toISOString().slice(0, 10);   // day 0 = July 6
export function faStart(G, r, user = {}, human = G.user) {
  const s = G.season, F = fig(G, s), P = G.players, K = G.K;
  setLeagueNet(G);
  for (const [ab, T] of Object.entries(G.teams)) {
    for (const h of T.holds.slice()) {
      const p = P[h.pid];
      if (!G.fa.includes(p.id)) continue;
      const a = askOf(G, p, F), lvl = C.birdLevel(p, ab);
      // an owner weighs the tax a re-signing brings as far as his tolerance for it lets him
      const pay = C.teamSalary(T, G, s), taxUp = C.taxCost(T, pay, a.sal, F, s, C.taxShare(G, s));
      const wants = ab === human ? user.resign?.(p, a)
        : (teamValue(G, ab, p) >= 0.85 * a.sal + (1 - T.gm.taxTol) * taxUp && r() < M.pResign(p, K));
      if (!wants) continue;
      const o = resignTerms(G, ab, p, a);
      if (C.validateSigning(G, { team: ab, pid: p.id, how: o.how, date: faDate(s, 0), years: years5(o.sal, o.years, o.raise), prior: (p.prior || 0) * 1e6 }).ok)
        sign(G, ab, p, o.how, o.sal, o.years, faDate(s, 0), o.raise);
    }
    // computer GMs renounce the holds they will not use, keeping their restricted free agents
    if (ab !== human) T.holds = T.holds.filter((h) => T.rfa.includes(h.pid));
  }
  G.fa_ = { day: 1, sheets: {}, calls: {}, resp: {} };
  G.phase = 'freeagency'; G.date = faDate(s, 1);
}
// What a club's own free agent takes to stay: his ask, within what his Bird level allows.
export function resignTerms(G, ab, p, a = askOf(G, p, fig(G, G.season))) {
  const F = fig(G, G.season), lvl = C.birdLevel(p, ab), prior = (p.prior || 0) * 1e6;
  const years = Math.max(Math.min(a.years + (lvl === 'full' ? 1 : 0), lvl === 'full' ? 5 : 4), lvl === 'early' ? 2 : 1);
  const how = lvl === 'full' ? 'bird' : lvl === 'early' ? 'earlyBird' : 'nonBird';
  const lim = how === 'bird' ? Infinity : how === 'earlyBird' ? Math.max(1.75 * prior, 1.05 * C.avgSalary(F.cap))
    : Math.max(1.2 * prior, 1.2 * C.minSalary(p.yos, F.cap), p.qo || 0);
  return { how, years, sal: Math.round(Math.min(a.sal, lim)), raise: how === 'nonBird' ? 0.05 : 0.08 };
}
// A sign-and-trade: club ab re-signs its free agent on his Bird rights, 3 or 4 seasons at 5% raises,
// to trade him on the spot (the trade itself goes through trades.judge / complete).
export function satTerms(G, ab, p) { const o = resignTerms(G, ab, p); return { ...o, years: Math.min(Math.max(o.years, 3), 4), raise: 0.05 }; }
export function satSign(G, ab, p) {
  const o = satTerms(G, ab, p);
  sign(G, ab, p, o.how, o.sal, o.years, G.date, o.raise);
  p.contract.how = 'sat';
}
// One day of the market; returns true when the market has gone quiet or the month is out.
export function faDay(G, r, user = {}, human = G.user) {
  const s = G.season, F = fig(G, s), P = G.players, st = G.fa_, day = st.day++;
  G.date = faDate(s, day);
  const rfaClub = (pid) => Object.entries(G.teams).find(([, T]) => T.rfa?.includes(pid))?.[0];
  const legal = (pid, o) => C.validateSigning(G, { team: o.ab, pid, how: o.how, date: G.date, years: years5(o.sal, o.years, o.how === 'twoWay' ? 0 : 0.05), prior: (P[pid].prior || 0) * 1e6 }).ok;
  const matchSign = (ab, p, o) => sign(G, ab, p, C.birdLevel(p, ab) === 'full' ? 'bird' : 'earlyBird', o.sal, o.years, G.date, 0.05);
  for (const [pid, o] of Object.entries(st.sheets)) {                  // the user's answers to yesterday's sheets
    const ab = rfaClub(pid);
    if (user.match?.[pid] && underHardCap(G, ab, o.sal)) matchSign(ab, P[pid], o); else if (legal(pid, o)) sign(G, o.ab, P[pid], o.how, o.sal, o.years, G.date, 0.05);
  }
  st.sheets = {};
  const offers = {};
  for (const ab of Object.keys(G.teams)) {
    if (ab === human) continue;
    const best = bestTarget(G, ab, day);
    if (best) (offers[best.pid] ||= []).push({ ab, ...best });
  }
  for (const o of user.offers || []) if (G.fa.includes(o.pid)) (offers[o.pid] ||= []).push(o);
  // a rival's offer that the user was told of yesterday still stands, if the rules still allow it
  const calls = st.calls ?? {}; st.calls = {}; st.resp = {};
  for (const [pid, o] of Object.entries(calls))
    if (G.fa.includes(pid) && legal(pid, o)) (offers[pid] ||= []).push(o);
  // a free agent weighs an offer by its money and the club: each point of its strength worth a share
  // of the cap a season to him, more the better he is (K.faWin, _gm_fa_choice.py: what real free agents
  // gave up to join better clubs; a fringe man leans the other way, toward minutes); paid by money
  // alone, the game's stars went to the weak clubs with room
  // -- and he takes less from a better club than his ask, more from a worse one: an offer stands if
  // its money less that price meets the ask
  const cn = {}, netOf = (ab) => (cn[ab] ??= teamNet(G, ab)), per = (p, o) => o.sal - winPrice(G, p, F, netOf(o.ab)), worth = (p, o) => per(p, o) * o.years;
  for (const [pid, os] of Object.entries(offers)) {
    const p = P[pid], need = askOf(G, p, F).sal * (1 - 0.025 * day);
    // checked again as each man signs: a club's earlier signing today may have used the exception or room
    const top = os.filter((o) => per(p, o) >= need && legal(pid, o)).sort((a, b) => worth(p, b) - worth(p, a))[0];
    const mineShort = os.find((o) => o.ab === human && per(p, o) < need);
    const mine = os.find((o) => o.ab === human);
    // the agent answers the user: short of the ask he counters; topped by a rival, he waits a day
    // for the user to beat it (once), then signs with the best
    if (mineShort) st.resp[pid] = { status: 'short', need: Math.ceil((need + winPrice(G, p, F, netOf(human))) / 1e5) * 1e5 };
    if (!top) continue;
    if (mine && top.ab !== human && !mineShort && !calls[pid] && day <= FA_DAYS) { st.calls[pid] = top; st.resp[pid] = { status: 'outbid', top }; continue; }
    if (mine) st.resp[pid] = { status: top.ab === human ? 'signed' : 'lost', top };
    const club = p.qo && rfaClub(pid);
    if (club && club !== top.ab) {                                     // an offer sheet: does the club match?
      if (club === human) { st.sheets[pid] = top; continue; }
      if (teamValue(G, club, p) >= top.sal && underHardCap(G, club, top.sal)) { matchSign(club, p, top); continue; }
    }
    sign(G, top.ab, p, top.how, top.sal, top.years, G.date, 0.05);
  }
  const quiet = !Object.keys(offers).length && day > 5;
  // the market waits for the user's answers: a day more for a sheet to match or a rival's offer to beat
  return (quiet || day >= FA_DAYS) && !Object.keys(st.sheets).length && !Object.keys(st.calls).length;
}
export function faEnd(G, r, human = G.user) {
  const s = G.season, P = G.players;
  // restricted free agents nobody signed take their qualifying offer
  for (const [ab, T] of Object.entries(G.teams)) for (const pid of T.rfa || []) {
    if (G.fa.includes(pid) && underHardCap(G, ab, P[pid].qo)) sign(G, ab, P[pid], 'rfaQO', P[pid].qo, 1, faDate(s, FA_DAYS), 0);
  }
  fillRosters(G, Object.keys(G.teams).filter((ab) => ab !== human));
  extensions(G, r, `${s}-09-30`, human);
  delete G.fa_;
  G.phase = 'preseason'; G.date = `${s}-10-13`;
}
// What joining a club at strength net costs a free agent a season, against an average club (K.faWin,
// _gm_fa_choice.py): negative for a better club, more so the better he is
export const winPrice = (G, p, F, net) => { const n = Object.values(G.nets); return (G.K.faWin.a + G.K.faWin.b * p.rate) * F.cap * (net - n.reduce((x, y) => x + y, 0) / n.length); };
export function freeAgency(G, r) { faStart(G, r, {}, null); while (!faDay(G, r, {}, null)); faEnd(G, r, null); }
// The free agent a club's GM most wants, at a salary its rules allow.
// where every club stands as free agency stands today (X.market: the tax forward, next summer's
// market), the same for every club in a day
const _today = new WeakMap();                    // kept off the game, which a save writes out whole
function today(G) {
  if (_today.get(G)?.date !== G.date) _today.set(G, { date: G.date, x: X.market(G) });
  return _today.get(G).x;
}
function bestTarget(G, ab, day) {
  const s = G.season, F = fig(G, s), T = G.teams[ab], P = G.players, K = G.K;
  const std = T.roster.filter((id) => !P[id].contract?.twoWay).length;
  if (std >= 15) return null;
  const pay = C.teamSalary(T, G, s), capPay = C.teamSalary(T, G, s, { holds: true, offseason: true }), net = teamNet(G, ab);
  let best = null;
  for (const id of G.fa) {
    const p = P[id];
    if (p.qo && T.rfa?.includes(id)) continue;
    // his ask from this club: less the better it is (winPrice)
    const a0 = askOf(G, p, F), c = winPrice(G, p, F, net), a = { ...a0, sal: a0.sal + c }, v = teamValue(G, ab, p) + GM.signPremium(T.gm, p, F.cap, K);
    if (v < a0.sal * (1 - 0.025 * day) + c) continue;
    // the most this club can offer him, and under which rule
    const room = F.cap - capPay;
    const ways = [['room', room], ['ntmle', T.exc.ntmle], ['bae', T.exc.bae], ['tpmle', T.exc.tpmle], ['roomMle', T.exc.roomMle], ['min', C.minSalary(p.yos, F.cap)]];
    for (const [how, lim] of ways) {
      if (lim <= 0) continue;
      const sal = Math.min(a.sal, v, lim, how === 'min' ? lim : Infinity);
      if (how === 'min' && a.sal > lim * 1.2) continue;
      if (how !== 'min' && sal < a0.sal * (1 - 0.025 * day) + c) continue;   // short of what he takes today (faDay): he would say no
      const o = { pid: id, how, sal: how === 'min' ? C.minSalary(p.yos, F.cap) : Math.round(sal), years: how === 'min' ? 1 : Math.min(a.years, how === 'bae' || how === 'tpmle' ? 2 : how === 'roomMle' ? 3 : 4) };
      // a club this signing takes into the tax uses the taxpayer MLE: the non-taxpayer MLE and the
      // bi-annual would hard-cap it at the first apron, a taxpayer's ceiling it would not choose
      if ((how === 'ntmle' || how === 'bae') && pay + o.sal > F.tax) continue;
      const ok = C.validateSigning(G, { team: ab, pid: id, how, date: `${s}-07-10`, years: years5(o.sal, o.years, 0.05), prior: p.prior * 1e6 }).ok;
      if (!ok) continue;
      // what he is worth to it less his salary, the tax he brings over the seasons ahead, as far as its
      // owner minds, and what his salary the season after does to its room next summer (plan.js)
      const x = today(G), path = Array.from({ length: PL.TAX_H }, (_, k) => (k < o.years ? o.sal * 1.05 ** k : 0));
      const gain = v - o.sal - x.tax(ab, path) + (o.years > 1 ? PL.change(x.plan, ab, o.sal * 1.05) : 0);
      if (gain <= 0) continue;
      if (!best || gain > best.gain) best = { ...o, gain };
      break;
    }
  }
  return best;
}
export const years5 = (sal, n, raise) => Array.from({ length: n }, (_, i) => ({ sal: Math.round(sal * (1 + raise * i)), gtd: Math.round(sal * (1 + raise * i)) }));
export function sign(G, ab, p, how, sal, years, date, raise) {
  const s = G.season, T = G.teams[ab];
  // his form, for the games he plays: seasonForm gives it to the men on a roster at opening night only.
  // Without one his club's strength is not a number and the road side wins all its games (2026-12-19)
  if (G.phase === 'season' || !Number.isFinite(p.play)) p.play = p.talent;
  p.contract = { years: years5(sal, years, raise).map((y, i) => ({ ...y, s: s + i, opt: null })), signed: date, how,
    oneYearMin: how === 'min' && years === 1 && p.yos >= 3, raise120: how === 'bird' && sal > 1.2 * (p.prior || 0) * 1e6 };
  if (how === 'twoWay') { p.contract.twoWay = true; p.contract.years.forEach((y) => { y.gtd = 0; y.sal = sal; }); }
  if (how === 'ntmle' || how === 'tpmle' || how === 'bae' || how === 'roomMle') T.exc[how] -= sal;
  if (how === 'bae') T.exc.baeUsed = [...T.exc.baeUsed, s];
  if (how === 'ntmle' || how === 'bae') T.hardCap = 'apron1';
  if (how === 'tpmle') T.hardCap = T.hardCap || 'apron2';
  if (how === 'room') { T.exc.usedRoom = true; T.holds = []; }
  if (how === 'dpe') T.tpes.splice(T.tpes.findIndex((x) => x.dpe && x.expires >= date), 1);
  for (const X of Object.values(G.teams)) { X.holds = X.holds.filter((h) => h.pid !== p.id); X.rfa = (X.rfa || []).filter((x) => x !== p.id); }   // his old club's too
  G.fa = G.fa.filter((x) => x !== p.id);
  p.tm = ab; delete p.qo; delete p.freeFrom; delete p.sent;
  if (p.bird?.team !== ab) p.bird = { team: ab, n: 0 };
  T.roster.push(p.id);
  G.log.push({ date, type: 'sign', team: ab, pid: p.id, how, sal, years });
}
// Extend p's deal with club ab: `years` more seasons from `sal`, 8% raises. Returns the errors, if any.
export function extend(G, ab, p, sal, years, date) {
  const c = p.contract, start = c.years.at(-1).s + 1, t = C.extensionTerms(p, date, fig(G, start)), e = [...t.errors];
  if (years < 1 || years > t.maxNew) e.push(`between 1 and ${t.maxNew} more seasons`);
  if (sal > t.maxY1) e.push(`year one at most $${(t.maxY1 / 1e6).toFixed(1)}M`);
  if (sal < C.minSalary(p.yos, fig(G, start).cap)) e.push('below his minimum salary');
  if (e.length) return e;
  const last = c.years.at(-1).sal, big = years > 4 || sal > 1.2 * Math.max(last, C.avgSalary(fig(G, start).cap));
  c.years.push(...years5(sal, years, 0.08).map((y, i) => ({ ...y, s: start + i, opt: null })));
  Object.assign(c, { signed: date, how: big ? 'ext_big' : 'ext', rookie: false, oneYearMin: false });
  G.log.push({ date, type: 'extend', team: ab, pid: p.id, sal, years });
  return [];
}
// What p asks to extend: the ask in the first new season, as an extension (they pay more than
// free agency at a rating: the club chose him), his maximum by his service when the new deal starts.
export const extensionAsk = (G, p) => askOf(G, p, fig(G, p.contract.years.at(-1).s + 1), 1, p.yos + p.contract.years.filter((y) => y.s >= G.season).length);
// Computer GMs extend the players they value at their ask (a contender more, a rebuilder less), as
// often as such players re-sign.
export function extensions(G, r, date, human = G.user) {
  for (const [ab, T] of Object.entries(G.teams)) {
    if (ab === human) continue;
    for (const id of T.roster) {
      const p = G.players[id], c = p.contract;
      if (!c || c.twoWay) continue;
      const start = c.years.at(-1).s + 1, t = C.extensionTerms(p, date, fig(G, start));
      if (t.errors.length) continue;
      const a = extensionAsk(G, p), sal = Math.min(a.sal, t.maxY1);
      if (teamValue(G, ab, p, start - G.season) >= sal && r() < M.pResign(p, G.K)) extend(G, ab, p, sal, Math.min(a.years, t.maxNew), date);
    }
  }
}
// Every club reaches 14 standard contracts and 3 two-ways with the best men left -- best over the
// next three seasons, so a club filling its bench takes the 22-year-old with a future over the
// 35-year-old with a past: minimum deals, and two-ways for players with under four years of service.
// a man's value to a club over the next three seasons, in wins
const v3 = (G, p) => [0, 1, 2].reduce((a, h) => a + M.war(p, h, G.K), 0);
export function fillRosters(G, clubs = Object.keys(G.teams), date = G.phase === 'season' ? G.date : `${G.season}-09-25`) {
  const s = G.season, F = fig(G, s), P = G.players, K = G.K;
  const byRate = () => G.fa.slice().sort((a, b) => v3(G, P[b]) - v3(G, P[a]));
  for (const ab of clubs) {
    const T = G.teams[ab];
    while (T.roster.filter((id) => !P[id].contract?.twoWay).length < 14) {
      // the best man a minimum deal can bring in: a hard-capped club can't pass its apron even for him
      const mn = (x) => Math.ceil(C.minSalary(P[x].yos, F.cap) * C.seasonLeft(date));     // prorated in season
      const id = byRate().find((x) => C.validateSigning(G, { team: ab, pid: x, how: 'min', date, years: years5(mn(x), 1, 0), prior: (P[x].prior || 0) * 1e6 }).ok); if (!id) break;
      sign(G, ab, P[id], 'min', mn(id), 1, date, 0);
    }
    // its own two-way men first, whose deals ran out: a two-way qualifying offer keeps them restricted
    // (up to three seasons on two-ways with one club)
    const own = (x) => P[x].freeFrom === ab && P[x].log?.at(-1)?.tw && P[x].log.filter((l) => l.tw && l.tm === ab).length < 3;
    while (T.roster.filter((id) => P[id].contract?.twoWay).length < 3) {
      const young = byRate().filter((x) => P[x].yos < 4), id = young.find(own) ?? young[0]; if (!id) break;
      sign(G, ab, P[id], 'twoWay', C.twoWaySalary(F.cap), 1, date, 0);
    }
  }
}

// ---- a whole year, untouched by the user (computer GMs decide for every club) --------------------
// The user out of work, waiting a year: the league plays on without him, from the draft under way to
// the next one, where the clubs that changed GMs that summer may call (gm.js offers)
// win(date, window): a trade window, its deals drawn up as the caller likes (app.js: over workers)
export async function toNextDraft(G, r, win = (date, k) => X.tradeWindow(G, r, date, TRADES[k], null)) {
  G.autoUser = true;
  if (G.draft) { draftNext(G, r, null, null); draftEnd(G); }      // over already when he walks away in the summer
  newLeagueYear(G, r);
  freeAgency(G, r);
  await win(`${G.season}-09-20`, 'summer');
  fillRosters(G);
  for (const ab of Object.keys(G.teams)) cutdown(G, r, ab);
  seasonStart(G, r);                                // the season (playSeason), its windows awaited
  const d = C.seasonDates(G.season);
  for (const w of WINDOWS) { seasonTo(G, r, w.frac); G.date = d[w.date]; await win(G.date, w.date); if (w.date === 'deadline') buyouts(G, r); assignRoles(G); }
  seasonTo(G, r, 1);
  postseason(G, r);
  endSeason(G, r);
  await win(`${G.season + 1}-06-20`, 'draft');
  draftStart(G, r);
  delete G.autoUser;
}
export function simYear(G, r) {
  G.autoUser = true;                                // no one at the controls: the user's club is a computer GM's too
  fillRosters(G);                                   // offseason trades can leave a club short
  for (const ab of Object.keys(G.teams)) cutdown(G, r, ab);
  const h = playSeason(G, r);
  endSeason(G, r);
  X.tradeWindow(G, r, `${G.season + 1}-06-20`, TRADES.draft, null);    // around the draft
  runDraft(G, r);
  newLeagueYear(G, r);
  freeAgency(G, r);
  X.tradeWindow(G, r, `${G.season}-09-20`, TRADES.summer, null);
  delete G.autoUser;
  return h;
}
