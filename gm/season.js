// One NBA season, straight to results: schedule, games, standings, play-in, playoffs.
//
// Team strength is the site's own team projection (team_proj.py): net rating is each
// available player's rating times his share of the 240 minutes (his demand, the night's shortfall
// shared by the room each man has left; no cap but the game's 48). A game's margin is netScale x the difference in nets plus the home edge,
// with the game-to-game spread measured from our games around it (12_gm_data.py); netScale
// makes a point of net worth team_proj's fitted wins over a season.

import * as MN from './minutes.js';

export function rng(seed, state) {               // mulberry32: small, fast, reproducible
  let a = (state ?? seed) >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.normal = () => { let u = 0; while (!u) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); };
  r.pick = (a) => a[Math.floor(r() * a.length)];
  r.state = () => a;                            // saved with the game, so a load resumes the stream
  r.shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  return r;
}
export const Phi = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
function erf(x) {                                 // Abramowitz-Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

// ---- schedule -------------------------------------------------------------------------------
// The NBA formula: 4 games against each division rival (16); against the other ten conference
// teams, 4 games with six and 3 with four (36), the four rotating by season; 2 against every
// team in the other conference (30). Each team plays 2 of its four 3-game series at home, so
// every team has 41 home games.
function formula(teams, season) {
  const conf = {};
  for (const t of Object.values(teams)) ((conf[t.conf] ??= {})[t.div] ??= []).push(t.abbr);
  const games = [];
  const add = (h, a, n) => { for (let i = 0; i < n; i++) games.push(i % 2 ? [a, h] : [h, a]); };
  const three = new Set();
  for (const divs of Object.values(conf)) {
    const D = Object.values(divs).map((d) => d.slice().sort());
    for (const d of D) for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) add(d[i], d[j], 4);
    for (const [x, y] of [[0, 1], [0, 2], [1, 2]]) {
      const s = (season + 2 * x + y) % 5;                      // rotates the 3-game pairs by season
      for (let i = 0; i < 5; i++) {
        const b1 = D[y][(i + s) % 5], b2 = D[y][(i + s + 1) % 5];
        three.add(D[x][i] + b1); three.add(b1 + D[x][i]); three.add(D[x][i] + b2); three.add(b2 + D[x][i]);
        games.push([D[x][i], b1], [b1, D[x][i]], [D[x][i], b1]);   // the extra home game to x
        games.push([D[x][i], b2], [b2, D[x][i]], [b2, D[x][i]]);   // ... and to y
      }
      for (const a of D[x]) for (const b of D[y]) if (!three.has(a + b)) add(a, b, 4);
    }
  }
  const [E, W] = Object.values(conf).map((c) => Object.values(c).flat());
  for (const a of E) for (const b of W) add(a, b, 2);
  return games;
}
// pack into dates, opening night to the last day: at most one game per team per day
function pack(games, r) {
  r.shuffle(games);
  const days = [], left = games.slice();
  while (left.length) {
    const busy = new Set(), today = [];
    for (let i = 0; i < left.length && today.length < 15; i++) {
      const [h, a] = left[i];
      if (!busy.has(h) && !busy.has(a)) { busy.add(h); busy.add(a); today.push(left.splice(i--, 1)[0]); }
    }
    days.push(today);
  }
  return days;                                   // days[i] = [[home, away], ...]
}

// ---- the NBA Cup -----------------------------------------------------------------------------
// The in-season tournament, as a competition only: its games are ordinary games, played as any other.
// DRAW: each conference's 15 clubs in five pots of three by last season's record (prev: club -> win
// share; none, a random order), one from each pot to each of its three groups. A club plays its four
// group-mates once, hosting two (around the group, club i hosts i+1 and i+2). Each group game is one
// of the meetings the 82-game formula already has.
// THE 82: as the NBA sets it, 80 games at the start and the last two after the group stage. Two of
// each club's formula games, one home and one away, are held back; the 22 clubs out of the
// knockouts then play two more, a quarterfinal loser one, a semifinalist none: the quarterfinals
// and semifinals count in the standings and the final does not, so every club plays 82.
// CALENDAR, as a share of the season (opening night Oct 21 to Apr 12, 173 days): group nights from
// Nov 1 to Nov 28; then the knockouts on the last four game days before the Dec 15 stop (day 56,
// league.js WINDOWS), so the update there can tell how the Cup went: the quarterfinals (the East's,
// then the West's, at the higher seed), the semifinals and the final, the last two at a neutral site
// with no home court. On a Cup night only Cup games are played.
export const CUP = { len: 173, groups: [11, 38], stop: 56 };
export function cupDraw(teams, prev, r) {
  const out = {};
  for (const c of ['East', 'West']) {
    const T = r.shuffle(Object.keys(teams).filter((ab) => teams[ab].conf === c));   // the lots, for ties and for no record
    if (prev) T.sort((a, b) => (prev[b] ?? 0) - (prev[a] ?? 0));
    const G = [[], [], []];
    for (let k = 0; k < 5; k++) r.shuffle(T.slice(3 * k, 3 * k + 3)).forEach((ab, i) => G[i].push(ab));
    out[c] = G.map((g) => r.shuffle(g));
  }
  return out;
}
// The season's schedule with the Cup in it: { days, cup }. cup.nights: the group nights; cup.ko: the
// knockout nights, empty until the groups (or the round before) are played (cupNight).
export function scheduleSeason(teams, season, r, prev = null) {
  const draw = cupDraw(teams, prev, r);
  let games = formula(teams, season);
  const take = (g, h, a) => { const i = g.findIndex(([x, y]) => x === h && y === a); return i < 0 ? null : g.splice(i, 1)[0]; };
  const cupGames = Object.values(draw).flat().flatMap((g) => g.flatMap((h, i) => [1, 2].map((k) => take(games, h, g[(i + k) % 5]))));
  // the held-back two: around a random order of all 30 clubs each hosts the next, so each holds back
  // one home and one away; an order whose meetings the formula lacks (a three-game pair already
  // used by the Cup) is drawn again
  for (;;) {
    const o = r.shuffle(Object.keys(teams)), g = games.slice();
    if (o.every((h, i) => take(g, h, o[(i + 1) % o.length]))) { games = g; break; }
  }
  const reg = pack(games, r), grp = pack(cupGames, r), n = reg.length + grp.length + 4;
  const e = Math.floor(n * CUP.stop / CUP.len), ko = { qf: [e - 4, e - 3], sf: e - 2, final: e - 1 };   // the stop plays days before e
  const used = new Set([e - 4, e - 3, e - 2, e - 1]), at = (f) => { let k = Math.round(f / CUP.len * n); while (used.has(k)) k++; used.add(k); return k; };
  const slot = new Map(grp.map((d, i) => [at(CUP.groups[0] + (CUP.groups[1] - CUP.groups[0]) * i / Math.max(grp.length - 1, 1)), d]));
  for (const k of [...ko.qf, ko.sf, ko.final]) slot.set(k, []);
  const days = [], nights = [];
  let i = 0;
  for (let d = 0; days.length < n; d++) {
    if (slot.has(d)) { if (grp.includes(slot.get(d))) nights.push(days.length); days.push(slot.get(d)); }
    else if (i < reg.length) days.push(reg[i++]);
    else days.push([]);
  }
  return { days, cup: { draw, nights, ko, games: [], qf: [], sf: [], final: null, champion: null } };
}
export function schedule(teams, season, r) { return scheduleSeason(teams, season, r).days; }
// A group's table: wins; among clubs level on wins, their wins in games between them, then point
// differential in the group games, then lots -- the NBA's order in its common branches.
export function cupTable(c, group, r) {
  const t = Object.fromEntries(group.map((ab) => [ab, { ab, w: 0, l: 0, pd: 0, lot: r() }]));
  const gs = c.games.filter((g) => t[g.h] && t[g.a]);
  for (const g of gs) { const [W, L] = g.m > 0 ? [g.h, g.a] : [g.a, g.h]; t[W].w++; t[L].l++; t[g.h].pd += g.m; t[g.a].pd -= g.m; }
  const h2h = (x) => gs.filter((g) => (g.m > 0 ? g.h : g.a) === x.ab && t[g.m > 0 ? g.a : g.h].w === x.w).length;
  return Object.values(t).sort((x, y) => y.w - x.w || h2h(y) - h2h(x) || y.pd - x.pd || y.lot - x.lot);
}
const tag = (d, h, a, round) => ({ d, h, a, round, w: null, m: null });
// The knockout nights filled when their turn comes: the quarterfinals (and the held-back games of the
// 22 out) once the groups are played, the semifinals (and a quarterfinal loser's last game) once the
// quarterfinals are, then the final.
function cupNight(st, r) {
  const c = st.cup, d = st.d, D = st.days[d];
  if (d === c.ko.qf[0] && !c.qf.length) {
    c.tables = {}; c.seeds = {};
    for (const conf of ['East', 'West']) {
      const T = c.draw[conf].map((g) => cupTable(c, g, r)), win = T.map((t) => t[0]);
      const wild = T.flatMap((t) => t.slice(1)).sort((x, y) => y.w - x.w || y.pd - x.pd || y.lot - x.lot)[0];
      c.tables[conf] = T.map((t) => t.map(({ ab, w, l, pd }) => ({ ab, w, l, pd })));
      const s = [...win.sort((x, y) => y.w - x.w || y.pd - x.pd || y.lot - x.lot), wild].map((x) => x.ab);
      c.seeds[conf] = s;
      const night = conf === 'East' ? c.ko.qf[0] : c.ko.qf[1];
      for (const [i, j] of [[0, 3], [1, 2]]) { st.days[night].push([s[i], s[j]]); c.qf.push(tag(night, s[i], s[j], 'qf')); }
    }
    // the 22 out: around a random order each hosts the next, one game a night on the two nights
    const ko = new Set([...c.seeds.East, ...c.seeds.West]), o = r.shuffle(Object.keys(st.record).filter((ab) => !ko.has(ab)));
    for (let i = 0; i < o.length; i += 2) { st.days[c.ko.qf[0]].push([o[i], o[i + 1]]); st.days[c.ko.qf[1]].push([o[i + 1], o[(i + 2) % o.length]]); }
  }
  if (d === c.ko.sf && !c.sf.length) {
    for (const conf of ['East', 'West']) {
      const q = c.qf.filter((g) => c.seeds[conf].includes(g.h)), [x, y] = q.map((g) => g.w);
      D.push([x, y]); c.sf.push(tag(d, x, y, 'sf'));
    }
    // a quarterfinal loser's last game, on the side he still owes: one who played the quarterfinal
    // on the road hosts, one who hosted it goes away (paired across, where the sides allow)
    const out = c.qf.map((g) => [g.w === g.h ? g.a : g.h, g.w === g.h ? 'home' : 'away']);
    const H = out.filter(([, s]) => s === 'home').map(([ab]) => ab), A = out.filter(([, s]) => s === 'away').map(([ab]) => ab);
    while (H.length && A.length) D.push([H.pop(), A.pop()]);
    const rest = [...H, ...A]; for (let i = 0; i < rest.length; i += 2) D.push([rest[i], rest[i + 1]]);
  }
  if (d === c.ko.final && !c.final) {
    const [x, y] = c.sf.map((g) => g.w);
    D.push([x, y]); c.final = tag(d, x, y, 'final');
  }
}
const koGame = (c, d, h, a) => [...c.qf, ...c.sf, c.final].find((g) => g && g.d === d && g.h === h && g.a === a);

// ---- lineup fit ------------------------------------------------------------------------------
// The effects the site's fit study kept (gm_fit.py, K.fit), beyond the ratings: the top usage share on
// the floor and the best shot-blocker's blocks per 36, each b points per 100 per unit above a typical
// lineup's (mid). The game has minutes, not lineups: each man is on for his share of the night (frac),
// independently, so the top man on the floor is the k-th best when he is on and the k-1 above him are
// off; with no one of note on, the lineup is typical. And two good defensive rebounders take each other's:
// the sum over pairs of their standardised defensive rebounding (fs: the league's mean and sd, fitScale),
// a pair counting while both are on, ((sum z f)^2 - sum (z f)^2) / 2; a man with no line counts as average.
// F null (fit turned off, or a league without it): 0.
export function fitScale(players) {
  const v = players.map((p) => MN.fitTraits(p).dreb).filter((x) => x != null), mu = v.reduce((a, x) => a + x, 0) / (v.length || 1);
  return { mu, sd: Math.sqrt(v.reduce((a, x) => a + (x - mu) ** 2, 0) / Math.max(v.length - 1, 1)) || 1 };
}
export function fitBonus(F, ps, frac, fs) {
  if (!F) return 0;
  let out = 0;
  if (F.dreb && fs) {
    const zf = ps.map((p) => { const d = MN.fitTraits(p).dreb; return (d == null ? 0 : (d - fs.mu) / fs.sd) * Math.min(frac(p), 1); });
    const s1 = zf.reduce((a, x) => a + x, 0), s2 = zf.reduce((a, x) => a + x * x, 0);
    out += F.dreb.b * ((s1 * s1 - s2) / 2 - F.dreb.mid);
  }
  for (const k of ['use', 'blk']) {
    if (!F[k]) continue;                                // a league whose constants carry only some of the terms
    const xs = ps.map((p) => [MN.fitTraits(p)[k], Math.min(frac(p), 1)]).filter(([v, f]) => v != null && f > 0).sort((a, b) => b[0] - a[0]);
    let off = 1, ev = 0;
    for (const [v, f] of xs) { ev += v * f * off; off *= 1 - f; }
    out += F[k].b * (ev + F[k].mid * off - F[k].mid);
  }
  return out;
}

// ---- team strength -------------------------------------------------------------------------
// Minutes: each available player's demand (the minutes his role gives him when he plays), handed
// out down the rotation until the night's 240 are gone -- the end of the bench gets a coach's DNP.
// If injuries leave the demands short of 240, the healthy men take the rest in proportion to the room
// each has left in the game (48 less his demand), so the deep bench takes most of it, as real absent
// men's minutes mostly go (_who_absorbs.py: the rotation absorbs about 37%). No cap on a man's minutes
// but the game itself. The Trade Lab's mpg is per TEAM game, availability already netted out; a man
// who is suiting up plays mpg / av, or injuries would be charged twice.
// A box score's minutes: the night's allocation (who plays is the rotation's), each man's varied by
// a mean-one lognormal draw with real game minutes' spread around a season's average at his role
// (K.nightCv, _gm_minutes.py), then scaled so the club's still sum to 240; none past 48.
export function boxMinutes(m, r, cv) {
  const v = m.map((x) => { if (!x) return 0; const s = Math.sqrt(Math.log(1 + cvAt(cv, x) ** 2)); return x * Math.exp(s * r.normal() - s * s / 2); });
  const k = 240 / v.reduce((a, x) => a + x, 0);
  return v.map((x) => Math.min(x * k, 48));
}
const cvAt = (t, x) => { const i = t.findIndex((c) => c[0] >= x);
  return i < 0 ? t.at(-1)[1] : i === 0 ? t[0][1] : t[i - 1][1] + (t[i][1] - t[i - 1][1]) * (x - t[i - 1][0]) / (t[i][0] - t[i - 1][0]); };
export function minutes(players) {
  const dem = players.map((p) => Math.min(Math.max((p.mpg || 0) / (p.av ?? 1), 1), 48));
  const tot = dem.reduce((a, x) => a + x, 0);
  if (tot >= 240) {
    const m = dem.map(() => 0);
    let left = 240;
    for (const i of dem.map((x, i) => i).sort((a, b) => dem[b] - dem[a])) { m[i] = Math.min(dem[i], left); left -= m[i]; }
    return m;
  }
  const room = dem.reduce((a, x) => a + 48 - x, 0);
  return dem.map((x) => (room > 0 ? x + (240 - tot) * (48 - x) / room : 48));
}
export const net = (players) => {
  const m = minutes(players);
  return players.reduce((a, p, i) => a + p.play * m[i] / 48, 0);
};

// Injury: a two-state chain of short spells averaging K.spell games (balance.js: with K.longInj, so
// regulars miss 20, 41 and 60 games as often as real ones), and now and then (K.longInj a
// season, calibrate.js) one long injury of 20-82 games from a random night, so a season's games
// missed have real seasons' long tail; the short spells make up the rest, so the share of games
// missed is 1 - av (the Trade Lab's availability) on average either way, moved by his club's head
// trainer (tr: the share of games his men lose beyond expected, against the league's trainers; staff.js).
const trainer = (league, ab) => (league.teams[ab].trainer ? league.teams[ab].trainer.q - league.const.bench.trainer.mean : 0);
const LONG = [20, 82];
const LONG_SHARE = (() => { let a = 0, n = 0; for (let st = 0; st < 82; st++) for (let l = LONG[0]; l <= LONG[1]; l++) { a += Math.min(l, 82 - st); n++; } return a / n / 82; })();
// His health for season T (av: the share of his club's games on its roster he is fit for), from his
// seasons before it (K.avail, _gm_availability.py): his healthy games and games on a roster, the
// recent counting more (lam a season back), pulled by n0 games toward the health of men in his role
// (minutes a healthy night last season, in bands), less a little a year past age_from. A man with no
// season behind him keeps the health he came with (the draft's, or the real data's).
export function availability(K, p, T) {
  const A = K.avail, H = p.health, last = H?.[T - 1];
  if (!A || !last) return p.av;
  let hv = 0, tv = 0;
  for (let k = 0; k < A.lookback; k++) { const x = H[T - 1 - k]; if (x) { hv += A.lam ** k * x[0]; tv += A.lam ** k * x[1]; } }
  if (tv <= 0) return p.av;
  const b = Math.min(Math.max(A.bands.findLastIndex((e) => e <= last[2]), 0), A.mu.length - 1);
  return Math.min(Math.max((hv + A.n0 * A.mu[b]) / (tv + A.n0) + A.age_slope * Math.max(p.age - A.age_from, 0), 0), 1);
}
function injuries(p, n, r, q = 0, tr = 0, K = null) {
  const out = new Array(n).fill(false), miss = Math.min(Math.max(1 - (p.av ?? 0.9) + tr, 0), 0.95);   // av is his health (workload.py): the night's selection is the coach's alone
  if (r() < q) { const st = Math.floor(r() * n), l = LONG[0] + Math.floor(r() * (LONG[1] - LONG[0] + 1)); for (let g = st; g < Math.min(st + l, n); g++) out[g] = true; }
  const ms = Math.max((miss - q * LONG_SHARE) / (1 - q * LONG_SHARE), 0);
  const sp = K?.spell ?? 8, toHurt = ms / ((1 - ms) * sp), heal = 1 / sp;
  let hurt = r() < ms;
  for (let g = 0; g < n; g++) { out[g] ||= hurt; hurt = hurt ? r() >= heal : r() < toHurt; }
  return out;
}

// ---- the regular season ----------------------------------------------------------------------
// league: { teams, players, const }, each player with `play` (his rating this season) and mpg.
// The season is a plain object, so a saved game can stop anywhere in it: startSeason draws the
// schedule and every rostered man's injury spells; simDays plays days up to (not including) `to`,
// reading rosters afresh, so trades and signings between calls take effect.
// record: { team: { w, l, h2h, confW, confL, divW, divL } }; results: [{ d, h, a, m }]
export function startSeason(league, season, r, prev = null) {
  const { teams, players } = league, { days, cup } = scheduleSeason(teams, season, r, prev), hurt = {}, played = {}, rec = {};
  for (const ab in teams) {
    played[ab] = 0;
    for (const id of teams[ab].roster) hurt[id] = injuries(players[id], 82, r, league.const.longInj, trainer(league, ab), league.const);
    rec[ab] = { w: 0, l: 0, h2h: {}, confW: 0, confL: 0, divW: 0, divL: 0 };
  }
  // the minutes model's state by man and club, and the season's scale for its characteristics (minutes.js)
  const sc = MN.charScale(Object.values(teams).flatMap((T) => T.roster.map((id) => players[id])));
  return { season, days, d: 0, hurt, played, record: rec, results: [], gp: {}, mins: {}, ms: {}, sc, cup };
}
export function simDays(league, st, r, to = st.days.length) {
  const { teams, players, const: K } = league;
  // count: false for the Cup final, which is outside the 82 -- his minutes, games and health this
  // season, the minutes model's memory and a two-way man's nights are not charged with it
  const strength = (ab, count = true) => {
    const g = count ? st.played[ab]++ : st.played[ab];
    const ps = teams[ab].roster.map((id) => players[id]), hurt = (p) => (st.hurt[p.id] ??= injuries(p, 82, r, K.longInj, trainer(league, ab), K))[g];
    // the night's minutes as the minutes model splits them (minutes.js): who gets on the floor, and
    // each one's share, varied night to night; the club's strength is the night's expected shares, as
    // the night's swings (blowouts, fouls) mostly follow the score rather than set it
    st.ms ||= {}; st.sc ||= MN.charScale(ps);
    // a two-way man can be active 50 of the season's games (CBA Art. II §11), his nights spread over it:
    // active tonight only while under the pace of 50 in 82
    const tw = (st.tw ||= {}), off = (p) => hurt(p) || (!!p.contract?.twoWay && (tw[p.id] || 0) >= 50 * (g + 1) / 82);
    if (count) for (const p of ps) if (p.contract?.twoWay && !off(p)) tw[p.id] = (tw[p.id] || 0) + 1;
    const men = MN.club({ season: st.season, K }, ab, teams[ab], ps, st.ms), { m, e } = MN.night(K.minutes, men, off, st.sc, r, count ? (st.ar ||= {}) : {});
    st.fsc ||= fitScale(Object.values(teams).flatMap((T) => T.roster.map((id) => players[id])));
    const fit = fitBonus(league.fit ? K.fit : null, ps, (p) => (e.get(p.id) || 0) / 48, st.fsc);      // lineup fit, unless turned off
    if (!count) return ps.reduce((a, p) => a + p.play * (e.get(p.id) || 0) / 48, 0) + (teams[ab].coach?.s ?? 0) / K.netScale + fit;
    MN.record(K.minutes, men, m);
    // his health this season (availability, next summer): games on the roster, fit, and minutes when fit
    for (const p of ps) { const x = ((st.hl ||= {})[p.id] ||= [0, 0, 0]); x[1] += 1; if (!hurt(p)) { x[0] += 1; x[2] += m.get(p.id) || 0; } }
    for (const [id, v] of m) if (v > 0) { st.gp[id] = (st.gp[id] || 0) + 1; st.mins[id] = (st.mins[id] || 0) + v; }
    return ps.reduce((a, p) => a + p.play * (e.get(p.id) || 0) / 48, 0) + (teams[ab].coach?.s ?? 0) / K.netScale + fit;   // and his coach's scheme, about s a game (staff.js scheme)
  };
  for (; st.d < Math.min(to, st.days.length); st.d++) {
    const c = st.cup;
    if (c) cupNight(st, r);
    for (const [h, a] of st.days[st.d]) {
      // a Cup knockout game is an ordinary game but for the place: the semifinals and the final are at
      // a neutral site, with no home court; the final counts nowhere but in the Cup
      const k = c && koGame(c, st.d, h, a), fin = k?.round === 'final', lv = k && k.round !== 'qf';
      const margin = K.netScale * (strength(h, !fin) - strength(a, !fin)) + (lv ? 0 : K.hca) + K.sigma * r.normal();
      const m = Math.round(margin) || (margin > 0 ? 1 : -1);
      if (!fin) { tally(teams, st.record, h, a, margin > 0); st.results.push({ d: st.d, h, a, m }); }
      if (k) { k.w = m > 0 ? h : a; k.m = m; if (fin) c.champion = k.w; }
      else if (c?.nights.includes(st.d)) c.games.push({ h, a, m });
    }
  }
  return st;
}
// a game into the standings: wins, losses, head to head, conference and division
export function tally(teams, rec, h, a, homeWon) {
  const [W, L] = homeWon ? [h, a] : [a, h];
  rec[W].w++; rec[L].l++;
  rec[W].h2h[L] = (rec[W].h2h[L] || 0) + 1;
  if (teams[h].conf === teams[a].conf) { rec[W].confW++; rec[L].confL++; }
  if (teams[h].div === teams[a].div) { rec[W].divW++; rec[L].divL++; }
}
// The whole season at once. hook: { frac, fn } or a list -- fn() runs before the day that share of
// the schedule in (the trade deadline falls about two-thirds through).
export function regularSeason(league, season, r, hook) {
  const st = startSeason(league, season, r);
  for (const hk of [].concat(hook || [])) { simDays(league, st, r, Math.floor(st.days.length * hk.frac)); hk.fn(); }
  return simDays(league, st, r);
}

// ---- standings and tiebreakers ---------------------------------------------------------------
// The NBA's two-team order, simplified to its common branches: head-to-head, division winner,
// division record (same division), conference record, then a draw of lots.
export function standings(teams, rec, r) {
  const out = {};
  for (const conf of ['East', 'West']) {
    const T = Object.keys(teams).filter((ab) => teams[ab].conf === conf);
    const pct = (ab) => rec[ab].w / (rec[ab].w + rec[ab].l);
    const lots = Object.fromEntries(T.map((ab) => [ab, r()]));
    // a division's leader by the same tiebreaks as below (it went to whoever came first in the list on a tie)
    const divLead = new Set(Object.values(Object.groupBy(T, (ab) => teams[ab].div))
      .map((d) => d.slice().sort((x, y) => pct(y) - pct(x) || (rec[y].h2h[x] || 0) - (rec[x].h2h[y] || 0)
        || rec[y].divW - rec[x].divW || rec[y].confW - rec[x].confW || lots[y] - lots[x])[0]));
    out[conf] = T.sort((x, y) => pct(y) - pct(x)
      || (rec[y].h2h[x] || 0) - (rec[x].h2h[y] || 0)
      || divLead.has(y) - divLead.has(x)
      || (teams[x].div === teams[y].div ? rec[y].divW - rec[x].divW : 0)
      || rec[y].confW - rec[x].confW
      || lots[y] - lots[x]);
  }
  return out;
}

// ---- play-in and playoffs ---------------------------------------------------------------------
// In steps, so the page can play the user's series a game at a time: postseasonStart (the play-in,
// then the first round's series), seriesGame, roundDone / nextRound; postseason runs it all.
// nets: each team's full-strength net for the postseason.
export const winP = (h, a, nets, K) => Phi((K.netScale * (nets[h] - nets[a]) + K.hca) / K.sigma);   // home side
function game(h, a, nets, K, r) { return K.netScale * (nets[h] - nets[a]) + K.hca + K.sigma * r.normal() > 0 ? h : a; }
const HOME = [0, 0, 1, 1, 0, 1, 0];                 // 2-2-1-1-1, home court to the higher seed (0)
export const seriesDone = (sr) => sr.w === 4 || sr.l === 4;
export function seriesGame(sr, nets, K, r) {
  if (seriesDone(sr)) return null;
  const n = sr.w + sr.l, h = HOME[n] ? sr.lo : sr.hi, a = h === sr.hi ? sr.lo : sr.hi;
  const m = K.netScale * (nets[h] - nets[a]) + K.hca + K.sigma * r.normal(), win = m > 0 ? h : a;
  (win === sr.hi ? sr.w++ : sr.l++);
  sr.g.push({ h, a, win, by: Math.max(Math.round(Math.abs(m)), 1) });
  return sr.g.at(-1);
}
// Best of seven, all at once.
export function series(hi, lo, nets, K, r) {
  const sr = { hi, lo, w: 0, l: 0, g: [] };
  while (!seriesDone(sr)) seriesGame(sr, nets, K, r);
  return { winner: sr.w === 4 ? hi : lo, games: `${sr.w}-${sr.l}` };
}
export function postseasonStart(teams, rec, stand, nets, K, r) {
  const playin = {}, seeds = {};
  for (const conf of ['East', 'West']) {
    const s = stand[conf];
    const w78 = game(s[6], s[7], nets, K, r), l78 = w78 === s[6] ? s[7] : s[6];
    const w910 = game(s[8], s[9], nets, K, r), l910 = w910 === s[8] ? s[9] : s[8];
    const eighth = game(l78, w910, nets, K, r);
    seeds[conf] = [...s.slice(0, 6), w78, eighth];
    playin[conf] = { w78, l78, w910, l910, eighth, out: [l910, eighth === l78 ? w910 : l78] };
  }
  const sr = (hi, lo, conf) => ({ hi, lo, conf, w: 0, l: 0, g: [] });
  const series = ['East', 'West'].flatMap((c) => { const S = seeds[c]; return [[0, 7], [3, 4], [2, 5], [1, 6]].map(([i, j]) => sr(S[i], S[j], c)); });
  return { playin, seeds, rec, nets, round: 0, series, rounds: [], champion: null };
}
export const roundDone = (po) => po.series.every(seriesDone);
// Record the finished round and pair its winners for the next (home court to the better record).
export function nextRound(po, r) {
  const res = {}, win = (x) => (x.w === 4 ? x.hi : x.lo);
  for (const x of po.series) res[`${x.hi}-${x.lo}`] = { winner: win(x), games: `${x.w}-${x.l}`, g: x.g };
  po.rounds.push(res);
  // on level records the better seed, across conferences a coin
  const seed = (ab) => Math.max(po.seeds.East.indexOf(ab), po.seeds.West.indexOf(ab)), tie = (x, y) => (po.round === 2 ? r() < 0.5 : seed(x) < seed(y));
  const better = (x, y) => (po.rec[x].w > po.rec[y].w || (po.rec[x].w === po.rec[y].w && tie(x, y)) ? [x, y] : [y, x]);
  if (po.round === 3) { po.champion = win(po.series[0]); po.series = []; return po; }
  const ws = po.series.map((x) => [win(x), x.conf]);
  po.series = po.round === 2 ? [better(ws[0][0], ws[1][0])].map(([hi, lo]) => ({ hi, lo, conf: 'Finals', w: 0, l: 0, g: [] }))
    : ws.filter((_, i) => i % 2 === 0).map(([x, c], i) => { const [hi, lo] = better(x, ws[2 * i + 1][0]); return { hi, lo, conf: c, w: 0, l: 0, g: [] }; });
  po.round++;
  return po;
}
export function postseason(teams, rec, stand, nets, K, r) {
  const po = postseasonStart(teams, rec, stand, nets, K, r);
  while (!po.champion) { for (const x of po.series) while (seriesGame(x, nets, K, r)); nextRound(po, r); }
  return po;
}
