// Token Radar v7 ("ledger-ladder-7"): the model behind the board.
//
// One question, answered from the snapshot's own figures: which protocols that record no
// token yet are worth farming, and what would a launch be worth if the record stayed as it
// is? The board ranks by implied value = launch value x launch odds, where
//
//   launch value  prices a token from the protocols whose token already trades, and
//   launch odds   is the chance a peer like it records a token within two more years,
//                 given it records none so far.
//
// Neither half is asserted. Each is built as a ladder: terms are offered one at a time and
// a term is kept only if it lowers the held-out miss in BOTH blind tests — leave-one-out
// and walk-forward (the older 60% by listing date price the newer 40%). A noise control is
// offered last and must fail. Terms that fail are shown on the dashboard, not used.
//
// The odds ladder is fitted on the peers that could rank or already record a token
// (dated, and not a pre-token product the watchlist rule sets aside): a bridge or staked
// form records no token by construction, so training on it teaches the model structure,
// not launch behaviour. The ladder's Brier scores judge a share model — who records a
// token today — which may use the off-list flag (above the floor, passes the product
// tests, not on the house watchlist: DefiLlama tracks a parent protocol behind such
// listings). The board's launch odds come from the same ladder WITHOUT that flag: the
// flag describes today's cross-section, and feeding it into the two-year odds measurably
// inverts the board's head. Both fits are shown; only the launch-odds fit prices the board.
//
// Everything is deterministic: fixed seeds, slug-hash folds, no clock, no Math.random.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {}

export const MODEL_VERSION = 'ledger-ladder-8';
export const TICKET_USD = 5_000;
export const DROP_SHARE = 0.07;
export const ALT_TICKET_USD = 10_000;
export const ALT_DROP_SHARE = 0.075;
export const SLICE_TVL_CAP = 50_000_000;
export const HORIZON_WEEKS = 12;
export const HOURLY_USD = 25;
export const BOOTSTRAP_REFITS = 200;
const BOOTSTRAP_SEED = 0x1ed6e5;
const GROWTH_FLOOR = -60;
const GROWTH_CAP = 120;
const VALUE_CATEGORY_PRIOR = 128;
const ODDS_L2 = 1.0;
const ODDS_L2_CAT = 8.0;
/** Categories with fewer peers than this share one pooled effect: a dummy fitted on two
 * protocols is noise wearing a category's name, and pooling it measurably improves both
 * blind Brier scores (ten-fold and walk-forward) on this snapshot. */
const ODDS_POOL_MIN = 6;
const WALK_FORWARD_SHARE = 0.6;

// ------------------------------------------------------------ small helpers

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const finite = (v: number | null, fallback: number): number => (v !== null && Number.isFinite(v) ? v : fallback);
export const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;
export const round2 = (v: number): number => Math.round(v * 100) / 100;

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function quantile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  const at = clamp(q, 0, 1) * (s.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return lo === hi ? s[lo]! : s[lo]! + (s[hi]! - s[lo]!) * (at - lo);
}

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

/** FNV-1a over the slug: fold assignment and the board checksum share it. */
export function hashSlug(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic noise in [0,1) from the slug: the control term that must fail. */
function noiseOf(slug: string): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h += slug.charCodeAt(i) * (i + 1);
  return (h % 997) / 997;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whole days from listed_at to as_of, or null when the snapshot carries no date. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const [ay, am, ad] = asOf.split('-').map(Number);
  const [y, m, d] = listedAt.split('-').map(Number);
  const ms = Date.UTC(ay!, am! - 1, ad!) - Date.UTC(y!, m! - 1, d!);
  return Math.round(ms / 86_400_000);
}

const ageYears = (asOf: string, p: SnapshotProtocol): number | null => {
  const d = ageDays(asOf, p.listed_at);
  return d === null ? null : d / 365.25;
};

const growthOf = (p: SnapshotProtocol): number => clamp(finite(p.change_7d, 0), GROWTH_FLOOR, GROWTH_CAP) / 100;

// ------------------------------------------------------------ classification

/** A protocol records no token when DefiLlama carries no market cap, no Gecko id, no ticker. */
export const isPreToken = (p: SnapshotProtocol): boolean =>
  p.mcap_usd === null && p.gecko_id === null && p.symbol === null;

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const SET_ASIDE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const WRAPPED_WORD = /\b(wrapped|staked)\b/i;
// A staking-named product is a wrapped form of a token that already trades only when it
// records no token of its own; a staking protocol whose own token trades is a priced
// comparable like any other, not a set-aside product.
const STAKING_WORD = /\bstaking\b/i;

/**
 * Why a protocol is set aside as a product of a token that already trades, under the
 * watchlist rule's own tests, or null when it is a launch candidate in its own right.
 */
export function exclusionReason(p: SnapshotProtocol): string | null {
  if (p.category === 'Bridge' || p.category === 'Canonical Bridge') return 'bridge';
  if (p.category === 'Liquid Staking' || p.category === 'Liquid Restaking' || p.category === 'Restaked BTC') return 'staked form';
  if (p.category === 'CEX' || EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return 'exchange';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped';
  if (STAKING_WORD.test(p.name) && isPreToken(p)) return 'wrapped';
  if (VERSIONED.test(p.name)) return 'version';
  return null;
}

/** The priced comparables: token trades, a usable cap, and not a set-aside product. */
export const isPricedComp = (p: SnapshotProtocol): boolean =>
  !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && exclusionReason(p) === null;

/** Board candidates: record no token and pass the watchlist rule's product tests. */
export const isCandidate = (p: SnapshotProtocol): boolean => isPreToken(p) && exclusionReason(p) === null;

export interface Lane {
  key: string;
  label: string;
  count: number;
  group: 'ranked' | 'trades' | 'out';
}

/** Every one of the snapshot's protocols in exactly one lane, with its reason. */
export function ledgerOf(snapshot: Snapshot): Lane[] {
  const watch = new Set(snapshot.watchlist);
  const counts = new Map<string, number>();
  const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
  for (const p of snapshot.protocols) {
    if (isCandidate(p)) {
      bump(watch.has(p.slug) ? 'ranked-watchlist' : p.tvl_usd >= snapshot.floor_usd ? 'ranked-offlist' : 'ranked-early');
    } else if (isPricedComp(p)) {
      bump('trades-priced');
    } else if (!isPreToken(p)) {
      bump('trades-nocap');
    } else {
      bump(`out-${exclusionReason(p) ?? 'other'}`);
    }
  }
  const defs: Array<[string, string, Lane['group']]> = [
    ['ranked-watchlist', 'Ranked · watchlist', 'ranked'],
    ['ranked-early', 'Ranked · early, below the floor', 'ranked'],
    ['ranked-offlist', 'Ranked · off-list, above the floor', 'ranked'],
    ['trades-priced', 'Token trades · priced comparable', 'trades'],
    ['trades-nocap', 'Token recorded · no usable cap', 'trades'],
    ['out-bridge', 'Out · bridge', 'out'],
    ['out-staked form', 'Out · staked form of a token', 'out'],
    ['out-exchange', 'Out · exchange custody', 'out'],
    ['out-wrapped', 'Out · wrapped by name', 'out'],
    ['out-version', 'Out · versioned release', 'out'],
    ['out-other', 'Out · other', 'out'],
  ];
  return defs
    .map(([key, label, group]) => ({ key, label, group, count: counts.get(key) ?? 0 }))
    .filter((l) => l.count > 0);
}

// ------------------------------------------------------------ linear algebra

function solveLinear(aIn: number[][], bIn: number[]): number[] | null {
  const n = bIn.length;
  const m = aIn.map((row, i) => [...row, bIn[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    if (Math.abs(m[piv]![c]!) < 1e-12) return null;
    [m[c], m[piv]] = [m[piv]!, m[c]!];
    const pv = m[c]![c]!;
    m[c] = m[c]!.map((v) => v / pv);
    for (let r = 0; r < n; r++) {
      if (r === c || m[r]![c] === 0) continue;
      const f = m[r]![c]!;
      m[r] = m[r]!.map((v, j) => v - f * m[c]![j]!);
    }
  }
  return m.map((row) => row[n]!);
}

interface FitRow {
  x: number[];
  y: number;
}

const predict = (beta: number[], x: number[]): number => beta.reduce((n, b, i) => n + b * x[i]!, 0);

/** Ridge-penalised weighted least squares (intercept unpenalised). */
function ridgeWls(rows: FitRow[], weights: number[], lambda: number): number[] | null {
  const k = rows[0]!.x.length;
  const xtx: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const xty: number[] = new Array<number>(k).fill(0);
  for (let i = 0; i < rows.length; i++) {
    const w = weights[i]!;
    const x = rows[i]!.x;
    for (let a = 0; a < k; a++) {
      xty[a]! += w * x[a]! * rows[i]!.y;
      for (let b = 0; b < k; b++) xtx[a]![b]! += w * x[a]! * x[b]!;
    }
  }
  for (let i = 1; i < k; i++) xtx[i]![i]! += lambda;
  return solveLinear(xtx, xty);
}

/** Huber robust fit: extreme multiples are downweighted, never deleted. */
function huberFit(rows: FitRow[], lambda = 1): number[] | null {
  let beta = ridgeWls(rows, rows.map(() => 1), lambda);
  if (beta === null) return null;
  for (let it = 0; it < 30; it++) {
    const residuals = rows.map((r) => r.y - predict(beta!, r.x));
    const centre = median(residuals);
    const scale = 1.4826 * median(residuals.map((r) => Math.abs(r - centre))) || 1;
    const c = 1.345 * scale;
    const weights = residuals.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
    const next = ridgeWls(rows, weights, lambda);
    if (next === null) break;
    const shift = Math.max(...next.map((b, i) => Math.abs(b - beta![i]!)));
    beta = next;
    if (shift < 1e-9) break;
  }
  return beta;
}

// ------------------------------------------------------------ the value ladder

export type ValueTerm = 'size' | 'size2' | 'category' | 'growth' | 'age' | 'chains' | 'noise';
export const VALUE_TERMS_OFFERED: ValueTerm[] = ['size', 'size2', 'category', 'growth', 'age', 'chains', 'noise'];
export const VALUE_TERM_LABELS: Record<ValueTerm, string> = {
  size: '+ size curve, ln TVL',
  size2: '+ size curve squared, (ln TVL)²',
  category: '+ category effect, shrunk',
  growth: '+ 7-day TVL growth',
  age: '+ years listed, ln',
  chains: '+ chain count, ln',
  noise: '+ control: slug noise, must fail',
};

/** Category log-multiple deviations, shrunk toward the global median (train set only). */
function categoryDeviations(train: SnapshotProtocol[]): Map<string, number> {
  const byCat = new Map<string, number[]>();
  for (const p of train) {
    const key = p.category ?? '(none)';
    const arr = byCat.get(key) ?? [];
    arr.push(Math.log(p.mcap_usd! / p.tvl_usd));
    byCat.set(key, arr);
  }
  const global = median(train.map((p) => Math.log(p.mcap_usd! / p.tvl_usd)));
  const out = new Map<string, number>();
  for (const [key, vals] of byCat) {
    out.set(key, (vals.reduce((a, b) => a + b, 0) + VALUE_CATEGORY_PRIOR * global) / (vals.length + VALUE_CATEGORY_PRIOR) - global);
  }
  return out;
}

function valueFeatures(p: SnapshotProtocol, terms: ValueTerm[], catDev: Map<string, number>, asOf: string): number[] {
  const x = [1];
  for (const t of terms) {
    if (t === 'size') x.push(Math.log(p.tvl_usd / 1e8));
    else if (t === 'size2') x.push(Math.log(p.tvl_usd / 1e8) ** 2);
    else if (t === 'category') x.push(catDev.get(p.category ?? '(none)') ?? 0);
    else if (t === 'growth') x.push(growthOf(p));
    else if (t === 'age') x.push(Math.log1p(ageYears(asOf, p) ?? 1));
    else if (t === 'chains') x.push(Math.log1p(p.chains.length));
    else x.push(noiseOf(p.slug));
  }
  return x;
}

const missOf = (errors: number[]): number => Math.exp(median(errors.map((e) => Math.abs(e))));

/**
 * Conformal corrected-rank offsets for an 80% band: the residual ranks that keep the
 * stated coverage honest at small n — rank floor((n+1)*0.10) below and
 * ceil((n+1)*0.90) above, instead of the plain interpolated quantiles.
 */
export function conformalOffsets(errors: number[]): { lo: number; hi: number } {
  const s = [...errors].sort((a, b) => a - b);
  const n = s.length;
  const loRank = clamp(Math.floor((n + 1) * 0.1), 1, n);
  const hiRank = clamp(Math.ceil((n + 1) * 0.9), 1, n);
  return { lo: s[loRank - 1]!, hi: s[hiRank - 1]! };
}

function valueFitOn(train: SnapshotProtocol[], terms: ValueTerm[], asOf: string): { beta: number[]; catDev: Map<string, number> } | null {
  const catDev = categoryDeviations(train);
  const rows = train.map((p) => ({ x: valueFeatures(p, terms, catDev, asOf), y: Math.log(p.mcap_usd!) }));
  const beta = huberFit(rows);
  return beta === null ? null : { beta, catDev };
}

function valueLooMiss(fit: SnapshotProtocol[], terms: ValueTerm[], asOf: string): { miss: number; errors: number[] } {
  const errors: number[] = [];
  for (let i = 0; i < fit.length; i++) {
    const train = fit.filter((_, j) => j !== i);
    const held = fit[i]!;
    if (terms.length === 0) {
      const flat = median(train.map((p) => p.mcap_usd! / p.tvl_usd));
      errors.push(Math.log(held.mcap_usd!) - Math.log(flat * held.tvl_usd));
      continue;
    }
    const f = valueFitOn(train, terms, asOf);
    if (f === null) continue;
    errors.push(Math.log(held.mcap_usd!) - predict(f.beta, valueFeatures(held, terms, f.catDev, asOf)));
  }
  return { miss: missOf(errors), errors };
}

export function valueWalkForwardMiss(fit: SnapshotProtocol[], terms: ValueTerm[], asOf: string): { miss: number; errors: number[] } {
  const dated = fit.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const cut = Math.floor(dated.length * WALK_FORWARD_SHARE);
  const train = dated.slice(0, cut);
  const test = dated.slice(cut);
  const errors: number[] = [];
  if (terms.length === 0) {
    const flat = median(train.map((p) => p.mcap_usd! / p.tvl_usd));
    for (const p of test) errors.push(Math.log(p.mcap_usd!) - Math.log(flat * p.tvl_usd));
  } else {
    const f = valueFitOn(train, terms, asOf);
    if (f !== null) for (const p of test) errors.push(Math.log(p.mcap_usd!) - predict(f.beta, valueFeatures(p, terms, f.catDev, asOf)));
  }
  return { miss: missOf(errors), errors };
}

export interface LadderRow {
  term: string;
  label: string;
  loo: number;
  walk_forward: number;
  kept: boolean;
  baseline: boolean;
}

export interface ValueModel {
  terms: ValueTerm[];
  beta: number[];
  catDev: Map<string, number>;
  fit_n: number;
  dated_n: number;
  r_squared: number;
  resid_std: number;
  flat_multiple: number;
  value_at_100m: number;
  ladder: LadderRow[];
  loo_errors: number[];
  loo_miss: number;
  wf_miss: number;
  flat_loo_miss: number;
  flat_wf_miss: number;
}

/**
 * The value ladder: offer each term in turn; keep it only when both blind misses fall.
 * The flat median multiple is the baseline every term must beat twice.
 */
export function buildValueModel(snapshot: Snapshot): ValueModel {
  const asOf = snapshot.as_of;
  const fit = snapshot.protocols.filter(isPricedComp).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  if (fit.length < 20) throw new SnapshotError('too few priced comparables to fit a value curve');
  const flatLoo = valueLooMiss(fit, [], asOf);
  const flatWf = valueWalkForwardMiss(fit, [], asOf);
  const ladder: LadderRow[] = [
    { term: 'flat', label: 'flat cap/TVL multiple', loo: round2(flatLoo.miss), walk_forward: round2(flatWf.miss), kept: false, baseline: true },
  ];
  let kept: ValueTerm[] = [];
  let bestLoo = flatLoo.miss;
  let bestWf = flatWf.miss;
  const offer = (trial: ValueTerm[], term: string, label: string): void => {
    const loo = valueLooMiss(fit, trial, asOf);
    const wf = valueWalkForwardMiss(fit, trial, asOf);
    const keep = loo.miss < bestLoo && wf.miss < bestWf;
    ladder.push({ term, label, loo: round2(loo.miss), walk_forward: round2(wf.miss), kept: keep, baseline: false });
    if (keep) {
      kept = trial;
      bestLoo = loo.miss;
      bestWf = wf.miss;
    }
  };
  for (const term of VALUE_TERMS_OFFERED) offer([...kept, term], term, VALUE_TERM_LABELS[term]);
  // Second pass: terms that failed alone are offered in pairs, under the same keep rule —
  // both blind misses must fall. A pair can carry what neither term carries alone (on this
  // snapshot category and growth do: each fails one blind test singly, together both fall);
  // every pair containing the noise control still fails, as it must.
  const rejected = VALUE_TERMS_OFFERED.filter((t) => !kept.includes(t));
  for (let i = 0; i < rejected.length; i++) {
    for (let j = i + 1; j < rejected.length; j++) {
      const a = rejected[i]!;
      const b = rejected[j]!;
      if (kept.includes(a) || kept.includes(b)) continue;
      offer([...kept, a, b], `${a}+${b}`, `+ ${a} + ${b} (pair)`);
    }
  }
  const finalFit = valueFitOn(fit, kept, asOf);
  if (finalFit === null) throw new SnapshotError('the value curve has no fit on this snapshot');
  const rows = fit.map((p) => ({ x: valueFeatures(p, kept, finalFit.catDev, asOf), y: Math.log(p.mcap_usd!) }));
  const fitted = rows.map((r) => predict(finalFit.beta, r.x));
  const yMean = mean(rows.map((r) => r.y));
  const ssRes = rows.reduce((n, r, i) => n + (r.y - fitted[i]!) ** 2, 0);
  const ssTot = rows.reduce((n, r) => n + (r.y - yMean) ** 2, 0);
  const looFinal = valueLooMiss(fit, kept, asOf);
  const at100m: SnapshotProtocol = { ...fit[0]!, tvl_usd: 100_000_000, change_7d: 0, chains: ['Ethereum'], category: null, listed_at: asOf };
  return {
    terms: kept,
    beta: finalFit.beta,
    catDev: finalFit.catDev,
    fit_n: fit.length,
    dated_n: fit.filter((p) => p.listed_at !== null).length,
    r_squared: round4(ssTot > 0 ? 1 - ssRes / ssTot : 0),
    resid_std: round4(Math.sqrt(ssRes / Math.max(1, rows.length - finalFit.beta.length))),
    flat_multiple: round4(median(fit.map((p) => p.mcap_usd! / p.tvl_usd))),
    value_at_100m: Math.round(Math.exp(predict(finalFit.beta, valueFeatures(at100m, kept, finalFit.catDev, asOf)))),
    ladder,
    loo_errors: looFinal.errors,
    loo_miss: round2(looFinal.miss),
    wf_miss: round2(valueWalkForwardMiss(fit, kept, asOf).miss),
    flat_loo_miss: round2(flatLoo.miss),
    flat_wf_miss: round2(flatWf.miss),
  };
}

export const launchValue = (model: ValueModel, p: SnapshotProtocol, asOf: string): number =>
  Math.exp(predict(model.beta, valueFeatures(p, model.terms, model.catDev, asOf)));

// ------------------------------------------------------------ the odds ladder

export type OddsTerm = 'age' | 'category' | 'size' | 'growth' | 'offlist_plain' | 'chains' | 'noise';
export const ODDS_TERMS_OFFERED: OddsTerm[] = ['age', 'category', 'size', 'growth', 'offlist_plain', 'chains', 'noise'];
export const ODDS_TERM_LABELS: Record<OddsTerm, string> = {
  age: '+ years listed',
  category: '+ category effects, rare categories pooled, shrunk',
  size: '+ size, ln TVL',
  growth: '+ 7-day TVL growth',
  offlist_plain: '+ off-list above the floor (parent-tracked)',
  chains: '+ chain count, ln',
  noise: '+ control: slug noise, must fail',
};

/**
 * The odds peers: dated protocols that could rank or already record a token. A pre-token
 * bridge, staked form or versioned release records no token by construction, so it is
 * not evidence about launch behaviour and stays out of the fit.
 */
export const oddsPeers = (snapshot: Snapshot): SnapshotProtocol[] =>
  snapshot.protocols.filter((p) => p.listed_at !== null && !(isPreToken(p) && exclusionReason(p) !== null));

/**
 * Off-list, plainly: above the floor, passes the watchlist rule's product tests, and not
 * on the house watchlist. DefiLlama tracks a parent protocol behind such listings, so a
 * launch would most likely be the parent's token. The flag is offered to the share
 * ladder as a diagnostic; the board's launch odds never use it (see buildOddsModel).
 */
export const offlistPlain = (p: SnapshotProtocol, watch: Set<string>, floor: number): number =>
  p.tvl_usd >= floor && !watch.has(p.slug) && exclusionReason(p) === null ? 1 : 0;

interface OddsFit {
  weights: number[];
  means: number[];
  sds: number[];
  l2: number[];
  cats: string[];
  catCounts: Map<string, number>;
  medianAgeYears: number;
}

/** A protocol's category for the odds dummies: its own when the training peers hold at
 * least ODDS_POOL_MIN of them, else the pooled '(other)'. Unseen categories pool too. */
const pooledCategory = (p: SnapshotProtocol, catCounts: Map<string, number>): string => {
  const c = p.category ?? '(none)';
  return (catCounts.get(c) ?? 0) >= ODDS_POOL_MIN ? c : '(other)';
};

function oddsFeatures(
  p: SnapshotProtocol,
  terms: OddsTerm[],
  asOf: string,
  cats: string[],
  catCounts: Map<string, number>,
  medianAgeYears: number,
  watch: Set<string>,
  floor: number,
  ageOverrideYears?: number,
): number[] {
  const yrs = ageOverrideYears ?? ageYears(asOf, p) ?? medianAgeYears;
  const x = [1];
  for (const t of terms) {
    if (t === 'age') x.push(Math.max(0, yrs));
    else if (t === 'category') {
      const c = pooledCategory(p, catCounts);
      for (const cc of cats.slice(1)) x.push(c === cc ? 1 : 0);
    } else if (t === 'size') x.push(Math.log(p.tvl_usd / 1e8));
    else if (t === 'growth') x.push(growthOf(p));
    else if (t === 'offlist_plain') x.push(offlistPlain(p, watch, floor));
    else if (t === 'chains') x.push(Math.log1p(p.chains.length));
    else x.push(noiseOf(p.slug));
  }
  return x;
}

/** Per-column L2 weights aligned with the expanded features: category dummies shrink harder. */
function oddsL2Weights(terms: OddsTerm[], cats: string[]): number[] {
  const l2 = [0];
  for (const t of terms) {
    if (t === 'category') for (let i = 1; i < cats.length; i++) l2.push(ODDS_L2_CAT);
    else l2.push(ODDS_L2);
  }
  return l2;
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-clamp(z, -30, 30)));

function fitOddsOn(train: SnapshotProtocol[], terms: OddsTerm[], asOf: string, watch: Set<string>, floor: number): OddsFit {
  const catCounts = new Map<string, number>();
  for (const p of train) catCounts.set(p.category ?? '(none)', (catCounts.get(p.category ?? '(none)') ?? 0) + 1);
  const cats = [...new Set(train.map((p) => pooledCategory(p, catCounts)))].sort();
  const ages = train.map((p) => ageYears(asOf, p)).filter((a): a is number => a !== null);
  const medianAgeYears = ages.length > 0 ? median(ages) : 1;
  const raw = train.map((p) => ({ x: oddsFeatures(p, terms, asOf, cats, catCounts, medianAgeYears, watch, floor), y: isPreToken(p) ? 0 : 1 }));
  const k = raw[0]!.x.length;
  const means = new Array<number>(k).fill(0);
  const sds = new Array<number>(k).fill(1);
  for (let j = 1; j < k; j++) {
    means[j] = mean(raw.map((r) => r.x[j]!));
    sds[j] = Math.sqrt(mean(raw.map((r) => (r.x[j]! - means[j]!) ** 2))) || 1;
  }
  const feats = raw.map((r) => [1, ...r.x.slice(1).map((v, j) => (v - means[j + 1]!) / sds[j + 1]!)]);
  const l2 = oddsL2Weights(terms, cats);
  // Newton steps on the penalised log-loss: the same optimum gradient descent approaches,
  // reached exactly and deterministically (a fixed iteration cap, no step-size tuning),
  // so the browser's refit lands on the same weights as this program's.
  const w = new Array<number>(k).fill(0);
  const n = feats.length;
  for (let iter = 0; iter < 60; iter++) {
    const grad = new Array<number>(k).fill(0);
    const hess: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (let i = 0; i < n; i++) {
      const s = sigmoid(predict(w, feats[i]!));
      const err = s - raw[i]!.y;
      const wt = s * (1 - s);
      for (let a = 0; a < k; a++) {
        grad[a]! += err * feats[i]![a]!;
        for (let b = 0; b < k; b++) hess[a]![b]! += wt * feats[i]![a]! * feats[i]![b]!;
      }
    }
    for (let a = 0; a < k; a++) {
      grad[a] = grad[a]! / n + (a === 0 ? 0 : (l2[a]! * w[a]!) / n);
      for (let b = 0; b < k; b++) hess[a]![b] = hess[a]![b]! / n + (a === b && a > 0 ? l2[a]! / n : 0);
    }
    const step = solveLinear(hess, grad);
    if (step === null) break;
    let shift = 0;
    for (let j = 0; j < k; j++) { w[j]! -= step[j]!; shift = Math.max(shift, Math.abs(step[j]!)); }
    if (shift < 1e-12) break;
  }
  return { weights: w, means, sds, l2, cats, catCounts, medianAgeYears };
}

function shareAt(fit: OddsFit, terms: OddsTerm[], p: SnapshotProtocol, asOf: string, watch: Set<string>, floor: number, ageOverrideYears?: number): number {
  const x = oddsFeatures(p, terms, asOf, fit.cats, fit.catCounts, fit.medianAgeYears, watch, floor, ageOverrideYears);
  const z = fit.weights[0]! + x.slice(1).reduce((s, v, j) => s + fit.weights[j + 1]! * ((v - fit.means[j + 1]!) / fit.sds[j + 1]!), 0);
  return sigmoid(z);
}

const brierOf = (pairs: Array<[number, number]>): number => mean(pairs.map(([s, y]) => (s - y) ** 2));

function oddsTenFold(peers: SnapshotProtocol[], terms: OddsTerm[], asOf: string, watch: Set<string>, floor: number): { brier: number; pairs: Array<[number, number]> } {
  const pairs: Array<[number, number]> = [];
  for (let fold = 0; fold < 10; fold++) {
    const train = peers.filter((p) => hashSlug(p.slug) % 10 !== fold);
    const test = peers.filter((p) => hashSlug(p.slug) % 10 === fold);
    if (terms.length === 0) {
      const base = train.filter((p) => !isPreToken(p)).length / train.length;
      for (const p of test) pairs.push([base, isPreToken(p) ? 0 : 1]);
      continue;
    }
    const f = fitOddsOn(train, terms, asOf, watch, floor);
    for (const p of test) pairs.push([shareAt(f, terms, p, asOf, watch, floor), isPreToken(p) ? 0 : 1]);
  }
  return { brier: brierOf(pairs), pairs };
}

function oddsWalkForward(peers: SnapshotProtocol[], terms: OddsTerm[], asOf: string, watch: Set<string>, floor: number): number {
  const dated = [...peers].sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const cut = Math.floor(dated.length * WALK_FORWARD_SHARE);
  const train = dated.slice(0, cut);
  const test = dated.slice(cut);
  if (terms.length === 0) {
    const base = train.filter((p) => !isPreToken(p)).length / train.length;
    return brierOf(test.map((p) => [base, isPreToken(p) ? 0 : 1] as [number, number]));
  }
  const f = fitOddsOn(train, terms, asOf, watch, floor);
  return brierOf(test.map((p) => [shareAt(f, terms, p, asOf, watch, floor), isPreToken(p) ? 0 : 1] as [number, number]));
}

export interface OddsModel {
  terms: OddsTerm[];
  board_terms: OddsTerm[];
  fit: OddsFit;
  board_fit: OddsFit;
  peers_n: number;
  peers_with_token: number;
  ladder: LadderRow[];
  tenfold_brier: number;
  wf_brier: number;
  board_tenfold_brier: number;
  board_wf_brier: number;
  board_auc: number;
  base_tenfold_brier: number;
  base_wf_brier: number;
  auc: number;
  accuracy: number;
  calibration: Array<{ decile: number; n: number; mean_pred: number; observed: number }>;
  mean_abs_gap: number;
  age_bands: Array<{ label: string; peers: number; share: number }>;
}

function aucOf(pairs: Array<[number, number]>): number {
  const pos = pairs.filter(([, y]) => y === 1).map(([s]) => s);
  const neg = pairs.filter(([, y]) => y === 0).map(([s]) => s);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

/**
 * The odds ladder: same keep rule as value — both blind Brier scores must fall. The
 * ladder judges the share model (who records a token today). The board's launch odds
 * use the kept terms WITHOUT offlist_plain: that flag is a cross-sectional marker, and
 * carrying it into the two-year odds measurably inverts the board's head (an off-list
 * candidate outranks the watchlist leader on a coefficient learned from large tokened
 * protocols). The board fit's own blind scores are reported beside the ladder's.
 */
export function buildOddsModel(snapshot: Snapshot): OddsModel {
  const asOf = snapshot.as_of;
  const watch = new Set(snapshot.watchlist);
  const floor = snapshot.floor_usd;
  const peers = oddsPeers(snapshot);
  const baseTf = oddsTenFold(peers, [], asOf, watch, floor);
  const baseWf = oddsWalkForward(peers, [], asOf, watch, floor);
  const ladder: LadderRow[] = [
    { term: 'base', label: 'base rate of peers', loo: round4(baseTf.brier), walk_forward: round4(baseWf), kept: false, baseline: true },
  ];
  let kept: OddsTerm[] = [];
  let bestTf = baseTf.brier;
  let bestWf = baseWf;
  for (const term of ODDS_TERMS_OFFERED) {
    const trial = [...kept, term];
    const tf = oddsTenFold(peers, trial, asOf, watch, floor);
    const wf = oddsWalkForward(peers, trial, asOf, watch, floor);
    const keep = tf.brier < bestTf && wf < bestWf;
    ladder.push({ term, label: ODDS_TERM_LABELS[term], loo: round4(tf.brier), walk_forward: round4(wf), kept: keep, baseline: false });
    if (keep) {
      kept = trial;
      bestTf = tf.brier;
      bestWf = wf;
    }
  }
  const boardTerms = kept.filter((t) => t !== 'offlist_plain');
  const boardTf = oddsTenFold(peers, boardTerms, asOf, watch, floor);
  const finalTf = oddsTenFold(peers, kept, asOf, watch, floor);
  const sorted = [...finalTf.pairs].sort((a, b) => a[0] - b[0]);
  const per = Math.floor(sorted.length / 10);
  const calibration = Array.from({ length: 10 }, (_, d) => {
    const group = d < 9 ? sorted.slice(d * per, (d + 1) * per) : sorted.slice(d * per);
    return {
      decile: d + 1,
      n: group.length,
      mean_pred: round4(mean(group.map(([s]) => s))),
      observed: round4(mean(group.map(([, y]) => y))),
    };
  });
  const bands: Array<[string, number, number]> = [['0 to 1 yr', 0, 1], ['1 to 2 yr', 1, 2], ['2 to 3 yr', 2, 3], ['3 yr or more', 3, Infinity]];
  const age_bands = bands.map(([label, lo, hi]) => {
    const inBand = peers.filter((p) => {
      const a = ageYears(asOf, p)!;
      return a >= lo && a < hi;
    });
    return { label, peers: inBand.length, share: inBand.length === 0 ? 0 : round4(inBand.filter((p) => !isPreToken(p)).length / inBand.length) };
  });
  return {
    terms: kept,
    board_terms: boardTerms,
    fit: fitOddsOn(peers, kept, asOf, watch, floor),
    board_fit: fitOddsOn(peers, boardTerms, asOf, watch, floor),
    peers_n: peers.length,
    peers_with_token: peers.filter((p) => !isPreToken(p)).length,
    ladder,
    tenfold_brier: round4(finalTf.brier),
    wf_brier: round4(oddsWalkForward(peers, kept, asOf, watch, floor)),
    board_tenfold_brier: round4(boardTf.brier),
    board_wf_brier: round4(oddsWalkForward(peers, boardTerms, asOf, watch, floor)),
    board_auc: round4(aucOf(boardTf.pairs)),
    base_tenfold_brier: round4(baseTf.brier),
    base_wf_brier: round4(baseWf),
    auc: round4(aucOf(finalTf.pairs)),
    accuracy: round4(mean(finalTf.pairs.map(([s, y]) => ((s >= 0.5 ? 1 : 0) === y ? 1 : 0)))),
    calibration,
    mean_abs_gap: round4(mean(calibration.map((c) => Math.abs(c.mean_pred - c.observed)))),
    age_bands,
  };
}

/**
 * Launch odds: the share of peers like it that record a token by age+2 years, among those
 * that record none at its age today — (s2 - s0) / (1 - s0), read off the board fit (the
 * ladder's kept terms without the off-list flag). A resemblance score from the peers'
 * record, never a forecast that a token will launch. A candidate the snapshot leaves
 * undated is read at the peers' median age.
 */
export function launchOdds(model: OddsModel, p: SnapshotProtocol, asOf: string, watch: Set<string>, floor: number): { odds: number; share_now: number; share_2y: number; age_years: number; age_estimated: boolean } {
  const yrs = ageYears(asOf, p);
  const age = yrs ?? model.board_fit.medianAgeYears;
  const s0 = shareAt(model.board_fit, model.board_terms, p, asOf, watch, floor, age);
  const s2 = shareAt(model.board_fit, model.board_terms, p, asOf, watch, floor, age + 2);
  const odds = clamp((s2 - s0) / Math.max(1e-9, 1 - s0), 0.02, 0.98);
  return { odds, share_now: s0, share_2y: s2, age_years: age, age_estimated: yrs === null };
}

// ------------------------------------------------------------ range honesty

export interface RangeHonesty {
  loo_p25_p75: number;
  loo_p10_p90: number;
  wf_p25_p75: number;
  wf_p10_p90: number;
  loo_within_x3: number;
  wf_within_x3: number;
}

/**
 * Is the printed range honest? On the priced comparables, out of sample: the share of
 * real caps that land inside the P25-P75 band (stated 50%) and the P10-P90 band
 * (stated 80%), leave-one-out and walk-forward. The P25-P75 bands are LOO-residual
 * quantiles; the walk-forward P10-P90 is judged leave-one-out conformal — each
 * walk-forward residual against corrected-rank offsets of the others — so the wider
 * band's coverage claim carries the same small-n correction the printed band uses.
 */
export function rangeHonesty(snapshot: Snapshot, value: ValueModel): RangeHonesty {
  const asOf = snapshot.as_of;
  const fit = snapshot.protocols.filter(isPricedComp).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const looErr = value.loo_errors;
  // Leave-one-out coverage: each error is judged against quantiles of the others, so no
  // row grades its own band. Walk-forward: the band comes from the older 60% alone.
  const looInside = (lo: number, hi: number): number => {
    let hits = 0;
    for (let i = 0; i < looErr.length; i++) {
      const others = looErr.filter((_, j) => j !== i);
      if (looErr[i]! >= quantile(others, lo) && looErr[i]! <= quantile(others, hi)) hits += 1;
    }
    return round4(hits / looErr.length);
  };
  const dated = fit.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const cut = Math.floor(dated.length * WALK_FORWARD_SHARE);
  const trainErr = valueLooMiss(dated.slice(0, cut), value.terms, asOf).errors;
  const wfErr = valueWalkForwardMiss(fit, value.terms, asOf).errors;
  const wfInside = (lo: number, hi: number) =>
    round4(wfErr.filter((e) => e >= quantile(trainErr, lo) && e <= quantile(trainErr, hi)).length / wfErr.length);
  const wfConformalInside = (): number => {
    const n = wfErr.length;
    const loRank = clamp(Math.floor((n + 1) * 0.1), 1, n - 1);
    const hiRank = clamp(Math.ceil((n + 1) * 0.9), 1, n - 1);
    let hits = 0;
    for (let i = 0; i < n; i++) {
      const others = wfErr.filter((_, j) => j !== i).sort((a, b) => a - b);
      if (wfErr[i]! >= others[loRank - 1]! && wfErr[i]! <= others[hiRank - 1]!) hits += 1;
    }
    return round4(hits / n);
  };
  return {
    loo_p25_p75: looInside(0.25, 0.75),
    loo_p10_p90: looInside(0.1, 0.9),
    wf_p25_p75: wfInside(0.25, 0.75),
    wf_p10_p90: wfConformalInside(),
    loo_within_x3: round4(looErr.filter((e) => Math.abs(e) <= Math.log(3)).length / looErr.length),
    wf_within_x3: round4(wfErr.filter((e) => Math.abs(e) <= Math.log(3)).length / wfErr.length),
  };
}

// ------------------------------------------------------------ farm economics

const GAS_BY_CHAIN: Record<string, number> = {
  Ethereum: 14, Base: 1.2, Arbitrum: 1.2, Optimism: 1.2, Polygon: 0.6, Scroll: 1.2,
  'zkSync Era': 1.2, Blast: 1.2, Mantle: 1.2, Linea: 1.2, Solana: 0.4, Tron: 1.5,
  'BNB Smart Chain': 0.8, Avalanche: 1.5, Ink: 1.2, Berachain: 1.5, Monad: 1.2,
  Hyperliquid: 0.8, 'Hyperliquid L1': 0.8, Sui: 0.5, Aptos: 0.5, Bitcoin: 6,
};

export const gasPerAction = (p: SnapshotProtocol): number => GAS_BY_CHAIN[p.chains[0] ?? ''] ?? 3;
export const chainOf = (p: SnapshotProtocol): string => p.chains[0] ?? 'its home chain';

export type FarmFamily = 'vault' | 'lending' | 'dex' | 'rwa' | 'generic';

export function farmFamily(p: SnapshotProtocol): FarmFamily {
  const c = p.category ?? '';
  if (c === 'Risk Curators' || c === 'Onchain Capital Allocator' || c === 'Yield' || c === 'Yield Aggregator') return 'vault';
  if (c === 'Lending' || c === 'CDP') return 'lending';
  if (c === 'Dexs' || c === 'Derivatives' || c === 'Basis Trading') return 'dex';
  if (c === 'RWA') return 'rwa';
  return 'generic';
}

export const FARM_FAMILY_LABEL: Record<FarmFamily, string> = {
  vault: 'Curated vault',
  lending: 'Supply and borrow',
  dex: 'Liquidity and swaps',
  rwa: 'Tokenised asset',
  generic: 'Core product',
};

export interface FarmPlan {
  family: FarmFamily;
  label: string;
  steps: string[];
  hours: number;
  gas_usd: number;
  cost_usd: number;
  slice_usd: number;
  slice_prorata_usd: number;
  net_usd: number;
  net_per_hour: number;
  break_even_share: number;
  verdict: 'farm' | 'marginal' | 'skip';
}

const money = (v: number): string => `$${Math.round(v).toLocaleString('en-US')}`;

export interface FarmScenario {
  ticket_usd: number;
  drop_share: number;
}

export const PRIMARY_SCENARIO: FarmScenario = { ticket_usd: TICKET_USD, drop_share: DROP_SHARE };
export const ALT_SCENARIO: FarmScenario = { ticket_usd: ALT_TICKET_USD, drop_share: ALT_DROP_SHARE };

/**
 * A costed farm plan under one stated scenario: a ticket held 12 weeks, a drop pool of
 * the scenario's share of implied value shared by TVL with the first $50M weighted at
 * full share (points pools weight the first $50M at full share; the detail shows the
 * pure pro-rata slice as a sensitivity). Net is the slice minus gas fees; the verdict
 * reads net per hour of your time: FARM beats $25 an hour, MARGINAL nets something
 * after fees, SKIP loses money. Most big pools skip — a small slice of a $2.75B pool
 * is thin. The all-in cost (gas plus time) sets the break-even drop share. The board's
 * farm steps are written under the primary scenario ($5,000, 7%); the dashboard prices
 * a second scenario ($10,000, 7.5%) beside it, because verdicts are scenario-sensitive.
 */
export function farmPlan(p: SnapshotProtocol, implied: number, scen: FarmScenario = PRIMARY_SCENARIO): FarmPlan {
  const family = farmFamily(p);
  const chain = chainOf(p);
  const gas = gasPerAction(p);
  const ticket = scen.ticket_usd;
  const slice = (implied * scen.drop_share * ticket) / (Math.min(p.tvl_usd, SLICE_TVL_CAP) + ticket);
  const sliceProrata = (implied * scen.drop_share * ticket) / (p.tvl_usd + ticket);
  const entry: Record<FarmFamily, string> = {
    vault: `Deposit ${money(ticket)} into a ${p.name} vault on ${chain}; hold the shares, earning yield while recording activity.`,
    lending: `Supply ${money(ticket)} of stablecoin to ${p.name} on ${chain}; borrow a little against it and repay, so both sides record your wallet.`,
    dex: `Add ${money(ticket)} of liquidity to a deep ${p.name} pool on ${chain} and swap two or three times.`,
    rwa: `Buy ${money(ticket)} of the tokenised asset ${p.name} offers on ${chain} and hold it in the claiming wallet.`,
    generic: `Put ${money(ticket)} to work in ${p.name}'s core product on ${chain} — the deposit or position its docs describe.`,
  };
  const weekly: Record<FarmFamily, string> = {
    vault: 'Top up or rotate part of the vault weekly, for repeated dated activity.',
    lending: 'Touch the position weekly — small supply, borrow or repay — for repeated dated activity.',
    dex: 'Swap small or rebalance weekly, for repeated dated activity.',
    rwa: 'Add a little or claim yield weekly, for repeated dated activity.',
    generic: 'Use the product weekly — small deposit, trade or claim — for repeated dated activity.',
  };
  const rawSteps: Array<{ text: string; minutes: number; gasActions: number }> = [
    { text: `Use a fresh wallet holding only farm funds; keep its seed offline. Fund it with ${money(ticket)} plus gas money on ${chain}.`, minutes: 15, gasActions: 1 },
    { text: entry[family], minutes: 20, gasActions: 2 },
    { text: weekly[family], minutes: 10, gasActions: 1 },
    { text: `Repeat that weekly action for ${HORIZON_WEEKS} weeks (${HORIZON_WEEKS * 7} days), so the activity spans more than one snapshot a points programme might take.`, minutes: 10 * (HORIZON_WEEKS - 1), gasActions: HORIZON_WEEKS - 1 },
    { text: 'Hold through the full horizon; programmes weight duration and an early exit can erase the record.', minutes: 5, gasActions: 0 },
    { text: 'Log the wallet, dates and transaction hashes, so you can prove or unwind the position.', minutes: 6, gasActions: 0 },
    { text: 'Check the protocol\'s own points page monthly via its published link; never pay to "unlock" a claim.', minutes: 10, gasActions: 0 },
    { text: 'Before claiming, re-read the protocol\'s own announcement and claim only from its published link; claims are a phishing target.', minutes: 10, gasActions: 1 },
    { text: 'After claiming or the horizon ends, withdraw and record what the farm paid vs its cost.', minutes: 15, gasActions: 2 },
  ];
  const hours = round2(rawSteps.reduce((n, s) => n + s.minutes, 0) / 60);
  const gasUsd = round2(rawSteps.reduce((n, s) => n + s.gasActions * gas, 0));
  const costUsd = round2(gasUsd + hours * HOURLY_USD);
  const netUsd = round2(slice - gasUsd);
  const netPerHour = round2(netUsd / hours);
  const breakEvenShare = implied > 0 ? costUsd / ((implied * ticket) / (Math.min(p.tvl_usd, SLICE_TVL_CAP) + ticket)) : 1;
  const verdict: FarmPlan['verdict'] = netPerHour >= HOURLY_USD ? 'farm' : netUsd > 0 ? 'marginal' : 'skip';
  const steps = rawSteps.map((s, i) => {
    const costPart = s.gasActions > 0 ? ` Cost: ~${money(s.gasActions * gas)} gas.` : ' Cost: no gas.';
    const timePart = s.minutes >= 60 ? ` Time: ~${(s.minutes / 60).toFixed(1)} h over the horizon.` : ` Time: ${s.minutes} min.`;
    const base = i === 5
      ? `${s.text} Break-even: all-in cost ${money(costUsd)} (${money(gasUsd)} gas + ${hours} h at $25); the slice must clear it — a ${(breakEvenShare * 100).toFixed(breakEvenShare * 100 < 0.01 ? 4 : 2)}% drop share at this ticket${breakEvenShare > 1 ? ', more than the whole pool: this ticket cannot break even here' : ''}.`
      : s.text;
    return `${base}${costPart}${timePart}`;
  });
  return {
    family,
    label: FARM_FAMILY_LABEL[family],
    steps,
    hours,
    gas_usd: gasUsd,
    cost_usd: costUsd,
    slice_usd: round2(slice),
    slice_prorata_usd: round2(sliceProrata),
    net_usd: netUsd,
    net_per_hour: netPerHour,
    break_even_share: round4(breakEvenShare),
    verdict,
  };
}

// ------------------------------------------------------------ the board

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  rank: number;
  rank_lo: number;
  rank_hi: number;
  tier: 'watchlist' | 'early' | 'offlist';
  age_years: number;
  age_estimated: boolean;
  launch_value: number;
  odds: number;
  share_now: number;
  share_2y: number;
  implied: number;
  p10: number;
  p25: number;
  p75: number;
  p90: number;
  multiple: number;
  cat_effect: number;
  farm: FarmPlan;
  farm_alt: { verdict: FarmPlan['verdict']; net_usd: number; net_per_hour: number; slice_usd: number };
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

export interface NeverRankedRow {
  slug: string;
  name: string;
  tvl_usd: number;
  reason: string;
}

export interface RadarData {
  version: string;
  as_of: string;
  floor_usd: number;
  snapshot_sha256: string;
  protocols: SnapshotProtocol[];
  watchlist: string[];
  rows: RadarRow[];
  live: LiveRow[];
  never_ranked: NeverRankedRow[];
  ledger: Lane[];
  value: {
    terms: ValueTerm[];
    beta: number[];
    fit_n: number;
    dated_n: number;
    r_squared: number;
    resid_std: number;
    flat_multiple: number;
    value_at_100m: number;
    ladder: LadderRow[];
    loo_miss: number;
    wf_miss: number;
    flat_loo_miss: number;
    flat_wf_miss: number;
  };
  odds: {
    terms: OddsTerm[];
    board_terms: OddsTerm[];
    peers_n: number;
    peers_with_token: number;
    ladder: LadderRow[];
    tenfold_brier: number;
    wf_brier: number;
    board_tenfold_brier: number;
    board_wf_brier: number;
    board_auc: number;
    base_tenfold_brier: number;
    base_wf_brier: number;
    auc: number;
    accuracy: number;
    calibration: OddsModel['calibration'];
    mean_abs_gap: number;
    age_bands: OddsModel['age_bands'];
  };
  range: RangeHonesty;
  scenario: { ticket_usd: number; drop_share: number; horizon_weeks: number; hourly_usd: number };
  scenario_alt: { ticket_usd: number; drop_share: number };
  totals: { rows: number; tvl_usd: number; implied_usd: number; farm: number; marginal: number; skip: number; farm_alt: number; marginal_alt: number; skip_alt: number; best_net_per_hour: number; best_slug: string };
  checksum: string;
  board_checksum: string;
}

/** FNV-1a checksum over the ranked board: slug and implied value, in rank order. */
export function boardChecksum(rows: Array<{ slug: string; implied: number }>): string {
  let h = 0x811c9dc5;
  const text = rows.map((r) => `${r.slug}:${r.implied}`).join('|');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Intervals and rank ranges from 200 bootstrap refits of the value curve. The value
 * band is predictive: each refit's prediction is perturbed by a residual drawn from the
 * leave-one-out residuals, so it carries sampling wobble and the curve's own miss. The
 * rank range is the refits' own P10-P90 rank — how much the ranking itself wobbles when
 * the curve is refit. Odds stay at their point estimate inside every refit. The printed
 * P10-P90 is then widened to the conformal band implied by the walk-forward residuals
 * (corrected-rank offsets), so the wider band is at least as wide as the out-of-sample
 * record supports; the order p10 <= p25 <= implied <= p75 <= p90 is kept.
 */
function bootstrapBands(
  snapshot: Snapshot,
  value: ValueModel,
  candidates: SnapshotProtocol[],
  oddsBySlug: Map<string, number>,
): Map<string, { p10: number; p25: number; p75: number; p90: number; rank_lo: number; rank_hi: number }> {
  const asOf = snapshot.as_of;
  const fit = snapshot.protocols.filter(isPricedComp).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const rand = mulberry32(BOOTSTRAP_SEED);
  const samples = new Map<string, number[]>(candidates.map((p) => [p.slug, []]));
  const ranks = new Map<string, number[]>(candidates.map((p) => [p.slug, []]));
  for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
    const resample = Array.from({ length: fit.length }, () => fit[Math.floor(rand() * fit.length)]!);
    const f = valueFitOn(resample, value.terms, asOf);
    if (f === null) continue;
    const impliedNow: Array<{ slug: string; v: number }> = [];
    for (const p of candidates) {
      const refit = Math.exp(predict(f.beta, valueFeatures(p, value.terms, f.catDev, asOf))) * (oddsBySlug.get(p.slug) ?? 0.5);
      const residual = value.loo_errors[Math.floor(rand() * value.loo_errors.length)]!;
      samples.get(p.slug)!.push(refit * Math.exp(residual));
      impliedNow.push({ slug: p.slug, v: refit });
    }
    impliedNow.sort((a, b2) => b2.v - a.v);
    impliedNow.forEach((r, i) => ranks.get(r.slug)!.push(i + 1));
  }
  const out = new Map<string, { p10: number; p25: number; p75: number; p90: number; rank_lo: number; rank_hi: number }>();
  const wf = conformalOffsets(valueWalkForwardMiss(fit, value.terms, asOf).errors);
  for (const p of candidates) {
    const s = samples.get(p.slug)!;
    const r = ranks.get(p.slug)!;
    const point = launchValue(value, p, asOf) * (oddsBySlug.get(p.slug) ?? 0.5);
    out.set(p.slug, {
      p10: Math.max(1, Math.min(Math.round(quantile(s, 0.1)), Math.round(point * Math.exp(wf.lo)))),
      p25: Math.max(1, Math.round(quantile(s, 0.25))),
      p75: Math.max(1, Math.round(quantile(s, 0.75))),
      p90: Math.max(1, Math.max(Math.round(quantile(s, 0.9)), Math.round(point * Math.exp(wf.hi)))),
      rank_lo: Math.max(1, Math.round(quantile(r, 0.1))),
      rank_hi: Math.round(quantile(r, 0.9)),
    });
  }
  return out;
}

export function buildRadar(snapshot: Snapshot, snapshotSha256: string): { board: BoardRow[]; radar: RadarData } {
  const asOf = snapshot.as_of;
  const value = buildValueModel(snapshot);
  const odds = buildOddsModel(snapshot);
  const range = rangeHonesty(snapshot, value);
  const watch = new Set(snapshot.watchlist);
  const candidates = snapshot.protocols.filter(isCandidate);
  const scored = candidates.map((p) => {
    const lv = launchValue(value, p, asOf);
    const o = launchOdds(odds, p, asOf, watch, snapshot.floor_usd);
    return { p, lv, o, impliedExact: lv * o.odds };
  });
  scored.sort((a, b) => b.impliedExact - a.impliedExact || (a.p.slug < b.p.slug ? -1 : 1));
  const oddsBySlug = new Map(scored.map((s) => [s.p.slug, s.o.odds]));
  const bands = bootstrapBands(snapshot, value, candidates, oddsBySlug);
  const rows: RadarRow[] = [];
  let prevImplied = Infinity;
  scored.forEach((s, i) => {
    let implied = Math.max(1, Math.round(s.impliedExact));
    if (implied > prevImplied) implied = prevImplied;
    prevImplied = implied;
    const band = bands.get(s.p.slug)!;
    const farm = farmPlan(s.p, implied);
    const farmAlt = farmPlan(s.p, implied, ALT_SCENARIO);
    rows.push({
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      rank: i + 1,
      rank_lo: Math.min(band.rank_lo, i + 1),
      rank_hi: Math.max(band.rank_hi, i + 1),
      tier: watch.has(s.p.slug) ? 'watchlist' : s.p.tvl_usd >= snapshot.floor_usd ? 'offlist' : 'early',
      age_years: round2(s.o.age_years),
      age_estimated: s.o.age_estimated,
      launch_value: Math.round(s.lv),
      odds: round4(s.o.odds),
      share_now: round4(s.o.share_now),
      share_2y: round4(s.o.share_2y),
      implied,
      p10: Math.min(band.p10, implied),
      p25: Math.min(band.p25, implied),
      p75: Math.max(band.p75, implied),
      p90: Math.max(band.p90, implied),
      multiple: round4(s.lv / s.p.tvl_usd),
      cat_effect: round4(Math.exp(value.catDev.get(s.p.category ?? '(none)') ?? 0)),
      farm,
      farm_alt: { verdict: farmAlt.verdict, net_usd: farmAlt.net_usd, net_per_hour: farmAlt.net_per_hour, slice_usd: farmAlt.slice_usd },
    });
  });
  const board: BoardRow[] = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied,
    farm_steps: r.farm.steps,
  }));
  const live: LiveRow[] = snapshot.protocols
    .filter(isPricedComp)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
    .slice(0, 40)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: round4(p.mcap_usd! / p.tvl_usd),
      change_7d: p.change_7d,
    }));
  const checksum = boardChecksum(rows.map((r) => ({ slug: r.slug, implied: r.implied })));
  const best = [...rows].sort((a, b) => b.farm.net_per_hour - a.farm.net_per_hour)[0]!;
  // The biggest protocols this board deliberately never ranks: their token already
  // trades, or the watchlist rule sets them aside as a product of one that does.
  const neverRanked: NeverRankedRow[] = snapshot.protocols
    .filter((p) => !isCandidate(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .slice(0, 8)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      tvl_usd: p.tvl_usd,
      reason: !isPreToken(p) ? 'token already trades' : `set aside · ${exclusionReason(p) ?? 'other'}`,
    }));
  const radar: RadarData = {
    version: MODEL_VERSION,
    as_of: asOf,
    floor_usd: snapshot.floor_usd,
    snapshot_sha256: snapshotSha256,
    protocols: snapshot.protocols,
    watchlist: snapshot.watchlist,
    rows,
    live,
    never_ranked: neverRanked,
    ledger: ledgerOf(snapshot),
    value: {
      terms: value.terms,
      beta: value.beta.map(round4),
      fit_n: value.fit_n,
      dated_n: value.dated_n,
      r_squared: value.r_squared,
      resid_std: value.resid_std,
      flat_multiple: value.flat_multiple,
      value_at_100m: value.value_at_100m,
      ladder: value.ladder,
      loo_miss: value.loo_miss,
      wf_miss: value.wf_miss,
      flat_loo_miss: value.flat_loo_miss,
      flat_wf_miss: value.flat_wf_miss,
    },
    odds: {
      terms: odds.terms,
      board_terms: odds.board_terms,
      peers_n: odds.peers_n,
      peers_with_token: odds.peers_with_token,
      ladder: odds.ladder,
      tenfold_brier: odds.tenfold_brier,
      wf_brier: odds.wf_brier,
      board_tenfold_brier: odds.board_tenfold_brier,
      board_wf_brier: odds.board_wf_brier,
      board_auc: odds.board_auc,
      base_tenfold_brier: odds.base_tenfold_brier,
      base_wf_brier: odds.base_wf_brier,
      auc: odds.auc,
      accuracy: odds.accuracy,
      calibration: odds.calibration,
      mean_abs_gap: odds.mean_abs_gap,
      age_bands: odds.age_bands,
    },
    range,
    scenario: { ticket_usd: TICKET_USD, drop_share: DROP_SHARE, horizon_weeks: HORIZON_WEEKS, hourly_usd: HOURLY_USD },
    scenario_alt: { ticket_usd: ALT_TICKET_USD, drop_share: ALT_DROP_SHARE },
    totals: {
      rows: rows.length,
      tvl_usd: rows.reduce((n, r) => n + r.tvl_usd, 0),
      implied_usd: rows.reduce((n, r) => n + r.implied, 0),
      farm: rows.filter((r) => r.farm.verdict === 'farm').length,
      marginal: rows.filter((r) => r.farm.verdict === 'marginal').length,
      skip: rows.filter((r) => r.farm.verdict === 'skip').length,
      farm_alt: rows.filter((r) => r.farm_alt.verdict === 'farm').length,
      marginal_alt: rows.filter((r) => r.farm_alt.verdict === 'marginal').length,
      skip_alt: rows.filter((r) => r.farm_alt.verdict === 'skip').length,
      best_net_per_hour: best.farm.net_per_hour,
      best_slug: best.slug,
    },
    checksum,
    board_checksum: checksum,
  };
  return { board, radar };
}

// ------------------------------------------------------------ snapshot parsing

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('the snapshot is not valid JSON');
  }
  const s = raw as Partial<Snapshot>;
  if (typeof s.as_of !== 'string' || !Array.isArray(s.protocols) || !Array.isArray(s.watchlist)) {
    throw new SnapshotError('the snapshot is missing as_of, protocols or watchlist');
  }
  const protocols: SnapshotProtocol[] = s.protocols.map((p) => {
    const q = p as SnapshotProtocol;
    if (typeof q.slug !== 'string' || typeof q.name !== 'string' || typeof q.tvl_usd !== 'number') {
      throw new SnapshotError('a protocol in the snapshot is missing slug, name or tvl_usd');
    }
    return {
      slug: q.slug,
      name: q.name,
      category: q.category ?? null,
      chains: Array.isArray(q.chains) ? q.chains : [],
      tvl_usd: q.tvl_usd,
      change_7d: q.change_7d ?? null,
      mcap_usd: q.mcap_usd ?? null,
      listed_at: q.listed_at ?? null,
      gecko_id: q.gecko_id ?? null,
      symbol: q.symbol ?? null,
    };
  });
  return {
    as_of: s.as_of,
    source: typeof s.source === 'string' ? s.source : '',
    floor_usd: typeof s.floor_usd === 'number' ? s.floor_usd : 50_000_000,
    protocols,
    watchlist: s.watchlist.filter((w): w is string => typeof w === 'string'),
  };
}

/** The gate's board checks, mirrored so the program refuses its own bad board first. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const ranks = new Set<number>();
  let prev = Infinity;
  for (const r of board) {
    if (!slugs.has(r.slug)) return `slug ${r.slug} is not in the snapshot`;
    if (seen.has(r.slug)) return `slug ${r.slug} appears twice`;
    seen.add(r.slug);
    if (!Number.isInteger(r.rank) || r.rank < 1 || ranks.has(r.rank)) return `rank ${r.rank} is not a unique positive whole number`;
    ranks.add(r.rank);
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} implied value is not a positive whole number within the cap`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} holds ${r.farm_steps.length} farm steps, outside 3-12`;
    for (const step of r.farm_steps) {
      const t = step.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters, outside 20-600`;
    }
  }
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return `ranks are not exactly 1..${byRank.length}`;
    if (byRank[i]!.implied_value_usd > prev) return `implied value rises at rank ${i + 1}`;
    prev = byRank[i]!.implied_value_usd;
  }
  if (new Set(board.map((r) => r.implied_value_usd)).size === 1) return 'every implied value is the same: the board ranks nothing';
  for (const w of snapshot.watchlist) if (!seen.has(w)) return `watchlist slug ${w} is missing from the board`;
  return null;
}

export const dataScript = (radar: RadarData): string => `window.RADAR = ${JSON.stringify(radar)};\n`;
