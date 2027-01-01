// The user's owner, and his club's books (K.fin, _gm_fin.py). Revenue is the club's own (Forbes'
// 2024-25, net of revenue sharing), growing with the cap, plus a gate for each home playoff game:
// within a club, regular-season wins move revenue by nothing measurable, a home playoff game by about
// $6M. Other costs are 28% of a club's revenue (the clubs that paid no tax, 2023-25). Profit is
// revenue less payroll (never under the salary floor: a club below it pays its players the shortfall), luxury tax and other costs, the operating income Forbes reports.
// Projected books count the home playoff games the club can expect from its projected wins.
// An owner has a line, the least profit he will stand for a season: he blocks moves that take the
// projected season below it and orders payroll cut by the trade deadline when the season opens below
// it. When the club is sold (gm.js), a new owner of any kind takes over. Whether the user can lose the
// job is the new game's choice (G.fireMode): never, or realistic, by the model of real GMs fired
// (gm.js pFired) on his season against expectations, how far his club went, his years in the job, a
// recent title and a new owner.
import * as C from './cba.js';
import * as GM from './gm.js';
import * as ST from './staff.js';
import { capAt, projWins } from './league.js';

export const OWNERS = {
  cheap: { label: 'Cheap', line: 50, say: 'wants a profit of at least $50M a season (in 2024-25 dollars)' },
  average: { label: 'Average', line: 0, say: 'wants the club to break even' },
  spender: { label: 'Big spender', line: -100, say: 'will lose up to $100M a season (in 2024-25 dollars) to win' },
};
export function hire(G, type, r) {
  const t = type === 'random' ? Object.keys(OWNERS)[Math.floor(r() * 3)] : type;
  G.owner = { type: t, pick: type, books: [] };
}
const scale = (G, s) => capAt(G, s) / 140.588e6;                     // 2024-25 dollars to season s's

// ---- his contract -------------------------------------------------------------------------------
// What a club offers him (data/_gm_pay_reported.json: the terms reported since 2000, thin and leaning to
// the top of the market): a first job about $2M a season, a GM with a record $3M, one who has reached a
// conference final $8M (the recent presidents' median), a champion $12M, two titles $15M (the top), in
// 2026 dollars grown with the cap; five seasons, as almost every reported deal runs four or five. Each
// club will go some way past its offer, how far it alone knows (limit: up to 30% more -- the game's,
// not measured). Club ab pays more the richer it is and the freer its owner spends (gm.js owner: his
// draw, spend): its revenue over the median to the 0.23 (the reported deals' slope on revenue, which
// they cannot tell from nothing: se 0.54) and exp(0.3 x spend) -- a color the game adds, not measured
// (the deals are too few and too famous to say)
export function terms(G, r, from, ab) {
  const c = G.career || [], titles = c.filter((x) => x.champ).length, R = G.K.fin.revenue, rv = Object.values(R).sort((a, b) => a - b);
  const base = titles >= 2 ? 15e6 : titles ? 12e6 : c.some((x) => x.won >= 2) ? 8e6 : c.length ? 3e6 : 2e6;
  const club = (R[ab] / ((rv[14] + rv[15]) / 2)) ** 0.23 * Math.exp(0.3 * G.teams[ab].spend);
  const sal = Math.round(base * club * capAt(G, from) / capAt(G, 2026) / 1e5) * 1e5;
  return { sal, years: 5, limit: sal * (1 + 0.3 * r()) };
}
// His counter (ask: { sal, years }, three to five seasons): within the club's limit it agrees; a little
// past it (15%) it meets him at its limit and goes no further; past that it may walk away (half the time)
// or stand on its offer. Returns what it said.
export function counter(o, ask, r) {
  o.years = Math.max(3, Math.min(5, ask.years));
  if (ask.sal <= o.limit) { o.sal = ask.sal; o.limit = ask.sal; return 'agreed'; }
  if (ask.sal <= 1.15 * o.limit) { o.sal = Math.round(o.limit / 1e5) * 1e5; o.limit = o.sal; return 'met you partway'; }
  if (r() < 0.5) { o.gone = true; return 'walked away'; }
  o.limit = o.sal; return 'stood on its offer';
}
export const line = (G, s) => OWNERS[G.owner.type].line * scale(G, s);
// the club's books for season s ($M): payroll and tax as given, revenue with n home playoff games
export function books(G, s, pay, tax, n = 0) {
  const F = G.K.fin, base = F.revenue[G.user] * scale(G, s), rev = base + F.po_gate * n * scale(G, s), other = F.other_share * base + ST.cost(G) / 1e6;   // his staff's pay (staff.js) with the other costs
  return { s, rev, pay, tax, other, profit: rev - pay - tax - other, n };
}
// the season the club is spending for: the coming one once the old season's books are closed
export const season = (G) => (['offseason', 'draft'].includes(G.phase) ? G.season + 1 : G.season);
// a club's payroll for the season it is spending for
export const payroll = (G, ab) => { const s = season(G); G.f[s] ??= C.figures(s, capAt(G, s)); return C.teamSalary(G.teams[ab], G, s); };
export function projected(G, extra = 0) {
  const s = season(G), T = G.teams[G.user], F = (G.f[s] ??= C.figures(s, capAt(G, s))), rep = [1, 2, 3, 4].filter((k) => T.taxpaid?.[s - k]).length >= 3;
  const pay = C.teamSalary(T, G, s) + extra;
  return books(G, s, Math.max(pay, F.minTeam) / 1e6, C.taxBill(pay, F, rep) / 1e6, homeGames(G, s));   // below the floor he pays the shortfall
}
// The home playoff games he counts on: a real club's at each win total (K.fin.poHome, 1996-2025),
// over what his club might win -- its record so far and its projection for the rest, which misses a
// season by K.pickSim.miss (eleven points of a normal, evenly spaced in probability)
const Z = [-1.69, -1.10, -0.75, -0.47, -0.23, 0, 0.23, 0.47, 0.75, 1.10, 1.69];
export function homeGames(G, s) {
  const cur = s === G.season && G.cur && !G.seasonOver ? G.cur : null, done = s === G.season && G.seasonOver;
  const left = done ? 0 : cur ? 1 - cur.played[G.user] / 82 : 1;
  const w0 = done ? G.lastRecord[G.user].w : (cur ? cur.record[G.user].w : 0) + left * projWins(G, G.user), sd = G.K.pickSim.miss * Math.sqrt(left);
  return Z.reduce((a, z) => a + G.K.fin.poHome[Math.round(Math.min(82, Math.max(0, w0 + sd * z)))], 0) / Z.length;
}
// null if the owner approves a move adding `extra` to this season's payroll, else his reason. In
// the season he pays only for the days left: the move's salary, and its tax, prorated.
const left = (G) => (G.phase === 'season' && G.cur ? 1 - G.cur.d / G.cur.days.length : 1);
export function veto(G, extra) {
  if (!G.owner || extra <= 0) return null;
  const b = projected(G, extra * left(G)), l = line(G, b.s);
  return b.profit >= l ? null : `The owner won't approve it: it would take this season to a ${$(b.profit)} profit, below his line of ${$(l)}.`;
}
const $ = (v) => `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(0)}M`;
// opening night: below his line, he orders payroll cut by the deadline to what gets the club there
export function opening(G) {
  const b = projected(G), l = line(G, b.s);
  if (b.profit >= l) return null;
  const T = G.teams[G.user], F = G.f[b.s], rep = [1, 2, 3, 4].filter((k) => T.taxpaid?.[b.s - k]).length >= 3;
  let target = C.teamSalary(T, G, b.s);
  while (target > F.minTeam && books(G, b.s, target / 1e6, C.taxBill(target, F, rep) / 1e6, b.n).profit < l) target -= 1e6;
  G.owner.order = { s: b.s, target };
  return `The owner projects a ${$(b.profit)} season against his line of ${$(l)}: get payroll down to ${$(target / 1e6)} by the trade deadline.`;
}
// the deadline: whether the order was met. Missed, it raises his odds of losing the job at the
// season's end as much as a new owner does (the exit model's new_owner; the size is the game's, as
// the real exits record no such order)
export function deadline(G) {
  const o = G.owner.order; if (!o) return null;
  delete G.owner.order;
  const pay = C.teamSalary(G.teams[G.user], G, o.s);
  if (pay <= o.target) return `You met the owner's order: payroll is ${$(pay / 1e6)}.`;
  G.owner.missed = o.s;
  return `You missed the owner's order to get payroll to ${$(o.target / 1e6)} (it is ${$(pay / 1e6)}). He won't forget it: your odds of losing the job at the season's end rise as much as a new owner's would make them.`;
}
// the season's review, once its books close (after endSeason): the books, and whether he keeps the job
export function review(G, h, r) {
  const s = h.season, T = G.teams[G.user], [w] = h.record[G.user];
  // his home games in each series, 2-2-1-1-1 from the higher seed's floor (the key's first club)
  const home = Object.entries(Object.assign({}, ...h.rounds)).filter(([k]) => k.split('-').includes(G.user)).map(([k, v]) => { const n = v.games.split('-').map(Number).reduce((a, b) => a + b); return k.startsWith(`${G.user}-`) ? Math.ceil(n / 2) : Math.floor(n / 2); });
  const won = Object.values(Object.assign({}, ...h.rounds)).filter((v) => v.winner === G.user).length;
  const b = books(G, s, (C.teamSalary(T, G, s) + (T.short?.[s] || 0)) / 1e6, (T.tax?.[s] || 0) / 1e6, home.reduce((a, n) => a + n, 0));
  G.owner.books.push({ ...b, w, won });
  const x = T.gm.rec.at(-1);                       // the season as the exit model reads it (gm.js)
  G.deal ||= { sal: terms(G, r, s, G.user).sal, from: s, to: s + 4 };                     // a save from before contracts
  G.earned = (G.earned || 0) + G.deal.sal;          // the season's pay
  (G.career ||= []).push({ ab: G.user, s, w, l: h.record[G.user][1], won, champ: h.champion === G.user, vs_exp: x.vs_exp, po_w: x.po_w, proc: x.trade_proc, left: x.draft_left });
  const ten = G.career.length - G.career.findLastIndex((c) => c.ab !== G.user) - 1, p0 = GM.pFired(G, x, ten, G.career.slice(-ten, -1));
  const p = G.owner.missed === s ? 1 / (1 + (1 - p0) / p0 * Math.exp(-G.K.gm.fired.new_owner)) : p0;   // a missed order (deadline)
  delete G.owner.missed;
  G.exitOdds = p;
  if (G.fireMode !== 'never' && r() < p) {
    const o = GM.offers(G, r);
    G.earned += G.deal.sal * Math.max(0, G.deal.to - s);   // the rest of his deal, paid out (as reported for those let go)
    delete G.deal;
    G.fired = { s, mode: G.fireMode, from: G.user, out: 1, offers: o.clubs.map((ab) => ({ ab, ...terms(G, r, s + 1, ab) })), h: o.h };
    GM.hire(G, G.user, r);                         // his old club hires a GM of its own
  } else if (T.sold === s + 1) {
    // the club is sold: a new owner, of any kind, who would rather have his own GM
    G.owner = { ...G.owner, type: Object.keys(OWNERS)[Math.floor(r() * 3)] };
    G.ownerSay = `The club has been sold. Your new owner: ${OWNERS[G.owner.type].label.toLowerCase()}. New owners often want their own GM: your odds of losing the job are higher this season and next.`;
  }
  // still in the job, other clubs may call: each club changing GMs this summer, at the chance the
  // re-entry model gives a GM with his record in his first season out -- the rate at which clubs offer
  // a man who will take the job, as an out-of-work GM all but always does; whether to take it is his
  // and his deal ending, his owner offers to renew it, on the terms his club would offer anyone with his record
  if (!G.fired) { G.calls = GM.offers(G, r, 1).clubs.map((ab) => ({ ab, ...terms(G, r, s + 1, ab) })); if (G.deal.to === s) G.renewal = terms(G, r, s + 1, G.user); }
  return b;
}
// Taking a job: the club is his, with a new owner of the kind he asked for; his career goes with him
export function move(G, ab, r, o) {
  if (!G.fired) GM.hire(G, G.user, r);              // leaving a job: his old club hires a GM of its own
  G.user = ab; hire(G, G.owner.pick, r); delete G.calls; delete G.renewal;
  G.deal = { sal: o.sal, from: G.season + 1, to: G.season + o.years };
  delete G.fired; G.offers = []; G.choices = {}; G.myOffers = [];
}
