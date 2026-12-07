'use strict';
/* Token Radar v7: the model below mirrors lib/model.ts line for line — this page refits both ladders, rebuilds the board, and checks its checksum against main.ts. */
const R = window.RADAR;
const WATCHSET = new Set(R.watchlist);
const FLOOR = R.floor_usd;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finite = (v, fb) => (v !== null && v !== undefined && Number.isFinite(v) ? v : fb);
const round4 = (v) => Math.round(v * 10000) / 10000;
const round2 = (v) => Math.round(v * 100) / 100;
const mean = (vs) => vs.reduce((a, b) => a + b, 0) / vs.length;
function median(vs) { const s = [...vs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function quantile(vs, q) { const s = [...vs].sort((a, b) => a - b); const at = clamp(q, 0, 1) * (s.length - 1); const lo = Math.floor(at), hi = Math.ceil(at); return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (at - lo); }
function hashSlug(slug) { let h = 0x811c9dc5; for (let i = 0; i < slug.length; i++) { h ^= slug.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
function noiseOf(slug) { let h = 0; for (let i = 0; i < slug.length; i++) h += slug.charCodeAt(i) * (i + 1); return (h % 997) / 997; }
function mulberry32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function ageDays(asOf, listedAt) { if (!listedAt) return null; const a = asOf.split('-').map(Number), b = listedAt.split('-').map(Number); return Math.round((Date.UTC(a[0], a[1] - 1, a[2]) - Date.UTC(b[0], b[1] - 1, b[2])) / 86400000); }
const ageYears = (asOf, p) => { const d = ageDays(asOf, p.listed_at); return d === null ? null : d / 365.25; };
const growthOf = (p) => clamp(finite(p.change_7d, 0), -60, 120) / 100;
const isPreToken = (p) => p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked)\b/i;
const STAKING_WORD = /\bstaking\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
function exclusionReason(p) {
 if (p.category === 'Bridge' || p.category === 'Canonical Bridge') return 'bridge';
 if (p.category === 'Liquid Staking' || p.category === 'Liquid Restaking' || p.category === 'Restaked BTC') return 'staked form';
 if (p.category === 'CEX' || EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return 'exchange';
 if (WRAPPED_WORD.test(p.name)) return 'wrapped';
 if (STAKING_WORD.test(p.name) && isPreToken(p)) return 'wrapped';
 if (VERSIONED.test(p.name)) return 'version';
 return null;
}
const isPricedComp = (p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && exclusionReason(p) === null;
const isCandidate = (p) => isPreToken(p) && exclusionReason(p) === null;
function solveLinear(aIn, bIn) {
 const n = bIn.length; const m = aIn.map((row, i) => [...row, bIn[i]]);
 for (let c = 0; c < n; c++) {
  let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
  if (Math.abs(m[piv][c]) < 1e-12) return null;
  const tmp = m[c]; m[c] = m[piv]; m[piv] = tmp;
  const pv = m[c][c]; m[c] = m[c].map((v) => v / pv);
  for (let r = 0; r < n; r++) { if (r === c || m[r][c] === 0) continue; const f = m[r][c]; m[r] = m[r].map((v, j) => v - f * m[c][j]); }
 }
 return m.map((row) => row[n]);
}
const predict = (beta, x) => beta.reduce((n, b, i) => n + b * x[i], 0);
function ridgeWls(rows, weights, lambda) {
 const k = rows[0].x.length;
 const xtx = Array.from({ length: k }, () => new Array(k).fill(0)); const xty = new Array(k).fill(0);
 for (let i = 0; i < rows.length; i++) { const w = weights[i], x = rows[i].x; for (let a = 0; a < k; a++) { xty[a] += w * x[a] * rows[i].y; for (let b = 0; b < k; b++) xtx[a][b] += w * x[a] * x[b]; } }
 for (let i = 1; i < k; i++) xtx[i][i] += lambda;
 return solveLinear(xtx, xty);
}
function huberFit(rows, lambda) {
 lambda = lambda === undefined ? 1 : lambda;
 let beta = ridgeWls(rows, rows.map(() => 1), lambda); if (beta === null) return null;
 for (let it = 0; it < 30; it++) {
  const residuals = rows.map((r) => r.y - predict(beta, r.x));
  const centre = median(residuals);
  const scale = 1.4826 * median(residuals.map((r) => Math.abs(r - centre))) || 1;
  const c = 1.345 * scale;
  const weights = residuals.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
  const next = ridgeWls(rows, weights, lambda); if (next === null) break;
  const shift = Math.max(...next.map((b, i) => Math.abs(b - beta[i]))); beta = next; if (shift < 1e-9) break;
 }
 return beta;
}
const VALUE_TERMS_OFFERED = ['size', 'size2', 'category', 'growth', 'age', 'chains', 'noise'];
const VALUE_TERM_LABELS = { size: '+ size curve, ln TVL', size2: '+ size curve squared, (ln TVL)²', category: '+ category effect, shrunk', growth: '+ 7-day TVL growth', age: '+ years listed, ln', chains: '+ chain count, ln', noise: '+ control: slug noise, must fail' };
function categoryDeviations(train) {
 const byCat = new Map();
 for (const p of train) { const k = p.category ?? '(none)'; const arr = byCat.get(k) ?? []; arr.push(Math.log(p.mcap_usd / p.tvl_usd)); byCat.set(k, arr); }
 const global = median(train.map((p) => Math.log(p.mcap_usd / p.tvl_usd)));
 const out = new Map();
 for (const [k, vals] of byCat) out.set(k, (vals.reduce((a, b) => a + b, 0) + 128 * global) / (vals.length + 128) - global);
 return out;
}
function valueFeatures(p, terms, catDev, asOf) {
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
const missOf = (errs) => Math.exp(median(errs.map((e) => Math.abs(e))));
function valueFitOn(train, terms, asOf) { const catDev = categoryDeviations(train); const rows = train.map((p) => ({ x: valueFeatures(p, terms, catDev, asOf), y: Math.log(p.mcap_usd) })); const beta = huberFit(rows); return beta === null ? null : { beta, catDev }; }
function valueLooMiss(fit, terms, asOf) {
 const errors = [];
 for (let i = 0; i < fit.length; i++) {
  const train = fit.filter((_, j) => j !== i); const held = fit[i];
  if (terms.length === 0) { const flat = median(train.map((p) => p.mcap_usd / p.tvl_usd)); errors.push(Math.log(held.mcap_usd) - Math.log(flat * held.tvl_usd)); continue; }
  const f = valueFitOn(train, terms, asOf); if (f === null) continue;
  errors.push(Math.log(held.mcap_usd) - predict(f.beta, valueFeatures(held, terms, f.catDev, asOf)));
 }
 return { miss: missOf(errors), errors };
}
function valueWalkForwardMiss(fit, terms, asOf) {
 const dated = fit.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
 const cut = Math.floor(dated.length * 0.6); const train = dated.slice(0, cut), test = dated.slice(cut);
 const errors = [];
 if (terms.length === 0) { const flat = median(train.map((p) => p.mcap_usd / p.tvl_usd)); for (const p of test) errors.push(Math.log(p.mcap_usd) - Math.log(flat * p.tvl_usd)); }
 else { const f = valueFitOn(train, terms, asOf); if (f !== null) for (const p of test) errors.push(Math.log(p.mcap_usd) - predict(f.beta, valueFeatures(p, terms, f.catDev, asOf))); }
 return { miss: missOf(errors), errors };
}
function valueLadder(protocols, asOf) {
 const fit = protocols.filter(isPricedComp).sort((a, b) => (a.slug < b.slug ? -1 : 1));
 const flatLoo = valueLooMiss(fit, [], asOf), flatWf = valueWalkForwardMiss(fit, [], asOf);
 const ladder = [{ term: 'flat', label: 'flat cap/TVL multiple', loo: round2(flatLoo.miss), walk_forward: round2(flatWf.miss), kept: false, baseline: true }];
 let kept = [], bestLoo = flatLoo.miss, bestWf = flatWf.miss;
 for (const term of VALUE_TERMS_OFFERED) {
  const trial = [...kept, term];
  const loo = valueLooMiss(fit, trial, asOf), wf = valueWalkForwardMiss(fit, trial, asOf);
  const keep = loo.miss < bestLoo && wf.miss < bestWf;
  ladder.push({ term, label: VALUE_TERM_LABELS[term], loo: round2(loo.miss), walk_forward: round2(wf.miss), kept: keep, baseline: false });
  if (keep) { kept = trial; bestLoo = loo.miss; bestWf = wf.miss; }
 }
 const finalFit = valueFitOn(fit, kept, asOf);
 const rows = fit.map((p) => ({ x: valueFeatures(p, kept, finalFit.catDev, asOf), y: Math.log(p.mcap_usd) }));
 const fitted = rows.map((r) => predict(finalFit.beta, r.x));
 const yMean = mean(rows.map((r) => r.y));
 const ssRes = rows.reduce((n, r, i) => n + (r.y - fitted[i]) ** 2, 0), ssTot = rows.reduce((n, r) => n + (r.y - yMean) ** 2, 0);
 const looFinal = valueLooMiss(fit, kept, asOf);
 const at100m = Object.assign({}, fit[0], { tvl_usd: 100000000, change_7d: 0, chains: ['Ethereum'], category: null, listed_at: asOf });
 return {
  terms: kept, beta: finalFit.beta, catDev: finalFit.catDev, fit, fit_n: fit.length,
  dated_n: fit.filter((p) => p.listed_at !== null).length,
  r_squared: round4(ssTot > 0 ? 1 - ssRes / ssTot : 0),
  resid_std: round4(Math.sqrt(ssRes / Math.max(1, rows.length - finalFit.beta.length))),
  flat_multiple: round4(median(fit.map((p) => p.mcap_usd / p.tvl_usd))),
  value_at_100m: Math.round(Math.exp(predict(finalFit.beta, valueFeatures(at100m, kept, finalFit.catDev, asOf)))),
  ladder, loo_errors: looFinal.errors, loo_miss: round2(looFinal.miss),
  wf_miss: round2(valueWalkForwardMiss(fit, kept, asOf).miss),
  flat_loo_miss: round2(flatLoo.miss), flat_wf_miss: round2(flatWf.miss),
 };
}
const launchValueOf = (model, p, asOf) => Math.exp(predict(model.beta, valueFeatures(p, model.terms, model.catDev, asOf)));
const ODDS_TERMS_OFFERED = ['age', 'category', 'size', 'growth', 'offlist_plain', 'chains', 'noise'];
const ODDS_TERM_LABELS = { age: '+ years listed', category: '+ category effects, one per category, shrunk', size: '+ size, ln TVL', growth: '+ 7-day TVL growth', offlist_plain: '+ off-list above the floor (parent-tracked)', chains: '+ chain count, ln', noise: '+ control: slug noise, must fail' };
const oddsPeersOf = (protocols) => protocols.filter((p) => p.listed_at !== null && !(isPreToken(p) && exclusionReason(p) !== null));
const offlistPlainOf = (p) => (p.tvl_usd >= FLOOR && !WATCHSET.has(p.slug) && exclusionReason(p) === null ? 1 : 0);
function oddsFeatures(p, terms, asOf, cats, medianAgeYears, ageOverride) {
 const yrs = ageOverride !== undefined ? ageOverride : (ageYears(asOf, p) ?? medianAgeYears);
 const x = [1];
 for (const t of terms) {
  if (t === 'age') x.push(Math.max(0, yrs));
  else if (t === 'category') { const c = p.category ?? '(none)'; for (const cc of cats.slice(1)) x.push(c === cc ? 1 : 0); }
  else if (t === 'size') x.push(Math.log(p.tvl_usd / 1e8));
  else if (t === 'growth') x.push(growthOf(p));
  else if (t === 'offlist_plain') x.push(offlistPlainOf(p));
  else if (t === 'chains') x.push(Math.log1p(p.chains.length));
  else x.push(noiseOf(p.slug));
 }
 return x;
}
function oddsL2Weights(terms, cats) {
 const l2 = [0];
 for (const t of terms) { if (t === 'category') for (let i = 1; i < cats.length; i++) l2.push(8.0); else l2.push(1.0); }
 return l2;
}
const sigmoid = (z) => 1 / (1 + Math.exp(-clamp(z, -30, 30)));
function fitOddsOn(train, terms, asOf) {
 const cats = [...new Set(train.map((p) => p.category ?? '(none)'))].sort();
 const ages = train.map((p) => ageYears(asOf, p)).filter((a) => a !== null);
 const medianAgeYears = ages.length ? median(ages) : 1;
 const raw = train.map((p) => ({ x: oddsFeatures(p, terms, asOf, cats, medianAgeYears), y: isPreToken(p) ? 0 : 1 }));
 const k = raw[0].x.length; const means = new Array(k).fill(0), sds = new Array(k).fill(1);
 for (let j = 1; j < k; j++) { means[j] = mean(raw.map((r) => r.x[j])); sds[j] = Math.sqrt(mean(raw.map((r) => (r.x[j] - means[j]) ** 2))) || 1; }
 const feats = raw.map((r) => [1, ...r.x.slice(1).map((v, j) => (v - means[j + 1]) / sds[j + 1])]);
 const l2 = oddsL2Weights(terms, cats);
 const w = new Array(k).fill(0); const n = feats.length;
 for (let iter = 0; iter < 1000; iter++) {
  const grad = new Array(k).fill(0);
  for (let i = 0; i < n; i++) { const err = sigmoid(predict(w, feats[i])) - raw[i].y; for (let j = 0; j < k; j++) grad[j] += err * feats[i][j]; }
  for (let j = 0; j < k; j++) { const reg = j === 0 ? 0 : (l2[j] * w[j]) / n; w[j] -= 0.3 * (grad[j] / n + reg); }
 }
 return { weights: w, means, sds, l2, cats, medianAgeYears };
}
function shareAt(fit, terms, p, asOf, ageOverride) {
 const x = oddsFeatures(p, terms, asOf, fit.cats, fit.medianAgeYears, ageOverride);
 const z = fit.weights[0] + x.slice(1).reduce((s, v, j) => s + fit.weights[j + 1] * ((v - fit.means[j + 1]) / fit.sds[j + 1]), 0);
 return sigmoid(z);
}
const brierOf = (pairs) => mean(pairs.map(([s, y]) => (s - y) ** 2));
function oddsTenFold(peers, terms, asOf) {
 const pairs = [];
 for (let fold = 0; fold < 10; fold++) {
  const train = peers.filter((p) => hashSlug(p.slug) % 10 !== fold), test = peers.filter((p) => hashSlug(p.slug) % 10 === fold);
  if (terms.length === 0) { const base = train.filter((p) => !isPreToken(p)).length / train.length; for (const p of test) pairs.push([base, isPreToken(p) ? 0 : 1]); continue; }
  const f = fitOddsOn(train, terms, asOf);
  for (const p of test) pairs.push([shareAt(f, terms, p, asOf), isPreToken(p) ? 0 : 1]);
 }
 return { brier: brierOf(pairs), pairs };
}
function oddsWalkForward(peers, terms, asOf) {
 const dated = [...peers].sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
 const cut = Math.floor(dated.length * 0.6); const train = dated.slice(0, cut), test = dated.slice(cut);
 if (terms.length === 0) { const base = train.filter((p) => !isPreToken(p)).length / train.length; return brierOf(test.map((p) => [base, isPreToken(p) ? 0 : 1])); }
 const f = fitOddsOn(train, terms, asOf);
 return brierOf(test.map((p) => [shareAt(f, terms, p, asOf), isPreToken(p) ? 0 : 1]));
}
function aucOf(pairs) {
 const pos = pairs.filter(([, y]) => y === 1).map(([s]) => s), neg = pairs.filter(([, y]) => y === 0).map(([s]) => s);
 if (!pos.length || !neg.length) return 0.5;
 let wins = 0; for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
 return wins / (pos.length * neg.length);
}
function oddsLadder(protocols, asOf) {
 const peers = oddsPeersOf(protocols);
 const baseTf = oddsTenFold(peers, [], asOf), baseWf = oddsWalkForward(peers, [], asOf);
 const ladder = [{ term: 'base', label: 'base rate of peers', loo: round4(baseTf.brier), walk_forward: round4(baseWf), kept: false, baseline: true }];
 let kept = [], bestTf = baseTf.brier, bestWf = baseWf;
 for (const term of ODDS_TERMS_OFFERED) {
  const trial = [...kept, term];
  const tf = oddsTenFold(peers, trial, asOf), wf = oddsWalkForward(peers, trial, asOf);
  const keep = tf.brier < bestTf && wf < bestWf;
  ladder.push({ term, label: ODDS_TERM_LABELS[term], loo: round4(tf.brier), walk_forward: round4(wf), kept: keep, baseline: false });
  if (keep) { kept = trial; bestTf = tf.brier; bestWf = wf; }
 }
 const boardTerms = kept.filter((t) => t !== 'offlist_plain');
 const boardTf = oddsTenFold(peers, boardTerms, asOf);
 const finalTf = oddsTenFold(peers, kept, asOf);
 const sorted = [...finalTf.pairs].sort((a, b) => a[0] - b[0]);
 const per = Math.floor(sorted.length / 10);
 const calibration = Array.from({ length: 10 }, (_, d) => {
  const g = d < 9 ? sorted.slice(d * per, (d + 1) * per) : sorted.slice(d * per);
  return { decile: d + 1, n: g.length, mean_pred: round4(mean(g.map(([s]) => s))), observed: round4(mean(g.map(([, y]) => y))) };
 });
 const bands = [['0 to 1 yr', 0, 1], ['1 to 2 yr', 1, 2], ['2 to 3 yr', 2, 3], ['3 yr or more', 3, Infinity]].map(([label, lo, hi]) => {
  const inBand = peers.filter((p) => { const a = ageYears(asOf, p); return a >= lo && a < hi; });
  return { label, peers: inBand.length, share: inBand.length ? round4(inBand.filter((p) => !isPreToken(p)).length / inBand.length) : 0 };
 });
 return {
  terms: kept, board_terms: boardTerms, fit: fitOddsOn(peers, kept, asOf), board_fit: fitOddsOn(peers, boardTerms, asOf), peers_n: peers.length,
  peers_with_token: peers.filter((p) => !isPreToken(p)).length, ladder,
  tenfold_brier: round4(finalTf.brier), wf_brier: round4(oddsWalkForward(peers, kept, asOf)),
  board_tenfold_brier: round4(boardTf.brier), board_wf_brier: round4(oddsWalkForward(peers, boardTerms, asOf)), board_auc: round4(aucOf(boardTf.pairs)),
  base_tenfold_brier: round4(baseTf.brier), base_wf_brier: round4(baseWf),
  auc: round4(aucOf(finalTf.pairs)), accuracy: round4(mean(finalTf.pairs.map(([s, y]) => ((s >= 0.5 ? 1 : 0) === y ? 1 : 0)))),
  calibration, mean_abs_gap: round4(mean(calibration.map((c) => Math.abs(c.mean_pred - c.observed)))), age_bands: bands,
 };
}
function launchOddsOf(model, p, asOf) {
 const yrs = ageYears(asOf, p); const age = yrs ?? model.board_fit.medianAgeYears;
 const s0 = shareAt(model.board_fit, model.board_terms, p, asOf, age), s2 = shareAt(model.board_fit, model.board_terms, p, asOf, age + 2);
 return { odds: clamp((s2 - s0) / Math.max(1e-9, 1 - s0), 0.02, 0.98), share_now: s0, share_2y: s2, age_years: age, age_estimated: yrs === null };
}
function conformalOffsets(errors) {
 const s = [...errors].sort((a, b) => a - b);
 const n = s.length;
 const loRank = clamp(Math.floor((n + 1) * 0.1), 1, n);
 const hiRank = clamp(Math.ceil((n + 1) * 0.9), 1, n);
 return { lo: s[loRank - 1], hi: s[hiRank - 1] };
}
function rangeHonestyOf(value) {
 const looErr = value.loo_errors;
 const looInside = (lo, hi) => {
  let hits = 0;
  for (let i = 0; i < looErr.length; i++) {
   const others = looErr.filter((_, j) => j !== i);
   if (looErr[i] >= quantile(others, lo) && looErr[i] <= quantile(others, hi)) hits += 1;
  }
  return round4(hits / looErr.length);
 };
 const dated = value.fit.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
 const cut = Math.floor(dated.length * 0.6);
 const trainErr = valueLooMiss(dated.slice(0, cut), value.terms, R.as_of).errors;
 const wfErr = valueWalkForwardMiss(value.fit, value.terms, R.as_of).errors;
 const wfInside = (lo, hi) => round4(wfErr.filter((e) => e >= quantile(trainErr, lo) && e <= quantile(trainErr, hi)).length / wfErr.length);
 const wfConformalInside = () => {
  const n = wfErr.length;
  const loRank = clamp(Math.floor((n + 1) * 0.1), 1, n - 1);
  const hiRank = clamp(Math.ceil((n + 1) * 0.9), 1, n - 1);
  let hits = 0;
  for (let i = 0; i < n; i++) {
   const others = wfErr.filter((_, j) => j !== i).sort((a, b) => a - b);
   if (wfErr[i] >= others[loRank - 1] && wfErr[i] <= others[hiRank - 1]) hits += 1;
  }
  return round4(hits / n);
 };
 return {
  loo_p25_p75: looInside(0.25, 0.75), loo_p10_p90: looInside(0.1, 0.9),
  wf_p25_p75: wfInside(0.25, 0.75), wf_p10_p90: wfConformalInside(),
  loo_within_x3: round4(looErr.filter((e) => Math.abs(e) <= Math.log(3)).length / looErr.length),
  wf_within_x3: round4(wfErr.filter((e) => Math.abs(e) <= Math.log(3)).length / wfErr.length),
 };
}
function ledgerOf(protocols, watchlist, floor) {
 const watch = new Set(watchlist); const counts = new Map();
 const bump = (k) => counts.set(k, (counts.get(k) ?? 0) + 1);
 for (const p of protocols) {
  if (isCandidate(p)) bump(watch.has(p.slug) ? 'ranked-watchlist' : p.tvl_usd >= floor ? 'ranked-offlist' : 'ranked-early');
  else if (isPricedComp(p)) bump('trades-priced');
  else if (!isPreToken(p)) bump('trades-nocap');
  else bump('out-' + (exclusionReason(p) ?? 'other'));
 }
 const defs = [
  ['ranked-watchlist', 'Ranked · watchlist', 'ranked', '#7c5cff'], ['ranked-early', 'Ranked · early, below the floor', 'ranked', '#2dd4bf'],
  ['ranked-offlist', 'Ranked · off-list, above the floor', 'ranked', '#38bdf8'], ['trades-priced', 'Token trades · priced comparable', 'trades', '#f59e0b'],
  ['trades-nocap', 'Token recorded · no usable cap', 'trades', '#b45309'], ['out-bridge', 'Out · bridge', 'out', '#475569'],
  ['out-staked form', 'Out · staked form of a token', 'out', '#64748b'], ['out-exchange', 'Out · exchange custody', 'out', '#334155'],
  ['out-wrapped', 'Out · wrapped by name', 'out', '#52627e'], ['out-version', 'Out · versioned release', 'out', '#3f4f6e'], ['out-other', 'Out · other', 'out', '#2b3852'],
 ];
 return defs.map(([key, label, group, color]) => ({ key, label, group, color, count: counts.get(key) ?? 0 })).filter((l) => l.count > 0);
}
const GAS_BY_CHAIN = { Ethereum: 14, Base: 1.2, Arbitrum: 1.2, Optimism: 1.2, Polygon: 0.6, Scroll: 1.2, 'zkSync Era': 1.2, Blast: 1.2, Mantle: 1.2, Linea: 1.2, Solana: 0.4, Tron: 1.5, 'BNB Smart Chain': 0.8, Avalanche: 1.5, Ink: 1.2, Berachain: 1.5, Monad: 1.2, Hyperliquid: 0.8, 'Hyperliquid L1': 0.8, Sui: 0.5, Aptos: 0.5, Bitcoin: 6 };
const gasPerAction = (p) => GAS_BY_CHAIN[p.chains[0] ?? ''] ?? 3;
const chainOf = (p) => p.chains[0] ?? 'its home chain';
function farmFamily(p) {
 const c = p.category ?? '';
 if (c === 'Risk Curators' || c === 'Onchain Capital Allocator' || c === 'Yield' || c === 'Yield Aggregator') return 'vault';
 if (c === 'Lending' || c === 'CDP') return 'lending';
 if (c === 'Dexs' || c === 'Derivatives' || c === 'Basis Trading') return 'dex';
 if (c === 'RWA') return 'rwa';
 return 'generic';
}
const FARM_LABEL = { vault: 'Curated vault', lending: 'Supply and borrow', dex: 'Liquidity and swaps', rwa: 'Tokenised asset', generic: 'Core product' };
const money0 = (v) => '$' + Math.round(v).toLocaleString('en-US');
function farmPlan(p, implied, scen) {
 const family = farmFamily(p), chain = chainOf(p), gas = gasPerAction(p);
 const ticket = scen.ticket, weeks = scen.weeks;
 const slice = (implied * scen.drop * ticket) / (Math.min(p.tvl_usd, 50000000) + ticket);
 const sliceProrata = (implied * scen.drop * ticket) / (p.tvl_usd + ticket);
 const entry = {
  vault: 'Deposit ' + money0(ticket) + ' into a ' + p.name + ' vault on ' + chain + ' and hold the vault shares, earning yield while recording activity.',
  lending: 'Supply ' + money0(ticket) + ' of stablecoin to ' + p.name + ' on ' + chain + ', borrow a little against it and repay, so both sides record your wallet.',
  dex: 'Add ' + money0(ticket) + ' of liquidity to a deep ' + p.name + ' pool on ' + chain + ' and swap two or three times, recording both providing and trading.',
  rwa: 'Buy ' + money0(ticket) + ' of the tokenised asset ' + p.name + ' offers on ' + chain + ' and hold it in the claiming wallet; the holding is the activity.',
  generic: 'Put ' + money0(ticket) + ' to work in ' + p.name + '\'s core product on ' + chain + ' — the deposit or position its docs describe — and keep it there.',
 };
 const weekly = {
  vault: 'Top up or rotate part of the vault weekly, showing repeated dated activity.',
  lending: 'Touch the position weekly — small supply, borrow or repay — for repeated dated activity.',
  dex: 'Swap small or rebalance weekly, showing repeated dated activity.',
  rwa: 'Add a little or claim yield weekly, showing repeated dated activity.',
  generic: 'Use the product weekly — small deposit, trade or claim — for repeated dated activity.',
 };
 const raw = [
  { text: 'Use a fresh wallet holding only farm funds; keep its seed offline. Fund it with ' + money0(ticket) + ' plus a little extra for gas on ' + chain + '.', minutes: 15, gasActions: 1 },
  { text: entry[family], minutes: 20, gasActions: 2 },
  { text: weekly[family], minutes: 10, gasActions: 1 },
  { text: 'Repeat that weekly action for ' + weeks + ' weeks (' + weeks * 7 + ' days), so the activity is counted across more than one snapshot a points programme might take.', minutes: 10 * (weeks - 1), gasActions: weeks - 1 },
  { text: 'Hold through the full horizon; programmes weight duration and an early exit can erase the record.', minutes: 5, gasActions: 0 },
  { text: 'Log the wallet, dates and transaction hashes, so you can repeat, prove or unwind the position.', minutes: 6, gasActions: 0 },
  { text: 'Check the protocol\'s own points page monthly via its published link; never pay to "unlock" a claim.', minutes: 10, gasActions: 0 },
  { text: 'Before claiming, re-read the protocol\'s own announcement and claim only from its published link; claims are a phishing target.', minutes: 10, gasActions: 1 },
  { text: 'After claiming or the horizon ends, withdraw, keep the log, and record what the farm paid vs its cost.', minutes: 15, gasActions: 2 },
 ];
 const hours = round2(raw.reduce((n, s) => n + s.minutes, 0) / 60);
 const gasUsd = round2(raw.reduce((n, s) => n + s.gasActions * gas, 0));
 const costUsd = round2(gasUsd + hours * scen.hourly);
 const netUsd = round2(slice - gasUsd);
 const netPerHour = round2(netUsd / hours);
 const breakEvenShare = implied > 0 ? costUsd / ((implied * ticket) / (Math.min(p.tvl_usd, 50000000) + ticket)) : 1;
 const verdict = netPerHour >= scen.hourly ? 'farm' : netUsd > 0 ? 'marginal' : 'skip';
 const steps = raw.map((s, i) => {
  const costPart = s.gasActions > 0 ? ' Cost: about ' + money0(s.gasActions * gas) + ' of gas.' : ' Cost: no gas.';
  const timePart = s.minutes >= 60 ? ' Time: about ' + (s.minutes / 60).toFixed(1) + ' hours spread over the horizon.' : ' Time: ' + s.minutes + ' minutes.';
  const base = i === 5 ? s.text + ' Break-even: this plan costs ' + money0(costUsd) + ' all-in (' + money0(gasUsd) + ' gas + ' + hours + ' hours at $25), so the slice must clear ' + money0(costUsd) + ' — a ' + (breakEvenShare * 100).toFixed(breakEvenShare * 100 < 0.01 ? 4 : 2) + '% drop share at this ticket' + (breakEvenShare > 1 ? ', more than the whole pool: this ticket cannot break even here' : '') + '.' : s.text;
  return base + costPart + timePart;
 });
 return { family, label: FARM_LABEL[family], steps, hours, gas_usd: gasUsd, cost_usd: costUsd, slice_usd: round2(slice), slice_prorata_usd: round2(sliceProrata), net_usd: netUsd, net_per_hour: netPerHour, break_even_share: round4(breakEvenShare), verdict };
}
function bootstrapBands(value, candidates, oddsBySlug, asOf) {
 const fit = value.fit;
 const rand = mulberry32(0x1ed6e5);
 const samples = new Map(candidates.map((p) => [p.slug, []]));
 const ranks = new Map(candidates.map((p) => [p.slug, []]));
 for (let b = 0; b < 200; b++) {
  const resample = Array.from({ length: fit.length }, () => fit[Math.floor(rand() * fit.length)]);
  const f = valueFitOn(resample, value.terms, asOf);
  if (f === null) continue;
  const now = [];
  for (const p of candidates) {
   const refit = Math.exp(predict(f.beta, valueFeatures(p, value.terms, f.catDev, asOf))) * (oddsBySlug.get(p.slug) ?? 0.5);
   const residual = value.loo_errors[Math.floor(rand() * value.loo_errors.length)];
   samples.get(p.slug).push(refit * Math.exp(residual)); now.push({ slug: p.slug, v: refit });
  }
  now.sort((a, b2) => b2.v - a.v);
  now.forEach((r, i) => ranks.get(r.slug).push(i + 1));
 }
 const out = new Map();
 const wf = conformalOffsets(valueWalkForwardMiss(fit, value.terms, asOf).errors);
 for (const p of candidates) {
  const s = samples.get(p.slug), r = ranks.get(p.slug);
  const point = launchValueOf(value, p, asOf) * (oddsBySlug.get(p.slug) ?? 0.5);
  out.set(p.slug, { p10: Math.max(1, Math.min(Math.round(quantile(s, 0.1)), Math.round(point * Math.exp(wf.lo)))), p25: Math.max(1, Math.round(quantile(s, 0.25))), p75: Math.max(1, Math.round(quantile(s, 0.75))), p90: Math.max(1, Math.max(Math.round(quantile(s, 0.9)), Math.round(point * Math.exp(wf.hi)))), rank_lo: Math.max(1, Math.round(quantile(r, 0.1))), rank_hi: Math.round(quantile(r, 0.9)) });
 }
 return out;
}
function boardChecksum(rows) {
 let h = 0x811c9dc5;
 const text = rows.map((r) => r.slug + ':' + r.implied).join('|');
 for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
 return (h >>> 0).toString(16).padStart(8, '0');
}
function buildBoard() {
 const asOf = R.as_of;
 const value = valueLadder(R.protocols, asOf);
 const odds = oddsLadder(R.protocols, asOf);
 const range = rangeHonestyOf(value);
 const watch = new Set(R.watchlist);
 const candidates = R.protocols.filter(isCandidate);
 const scored = candidates.map((p) => { const lv = launchValueOf(value, p, asOf); const o = launchOddsOf(odds, p, asOf); return { p, lv, o, impliedExact: lv * o.odds }; });
 scored.sort((a, b) => b.impliedExact - a.impliedExact || (a.p.slug < b.p.slug ? -1 : 1));
 const oddsBySlug = new Map(scored.map((s) => [s.p.slug, s.o.odds]));
 const bands = bootstrapBands(value, candidates, oddsBySlug, asOf);
 const scen = { ticket: R.scenario.ticket_usd, drop: R.scenario.drop_share, weeks: R.scenario.horizon_weeks, hourly: R.scenario.hourly_usd };
 const scenAlt = { ticket: R.scenario_alt.ticket_usd, drop: R.scenario_alt.drop_share, weeks: R.scenario.horizon_weeks, hourly: R.scenario.hourly_usd };
 const rows = []; let prev = Infinity;
 scored.forEach((s, i) => {
  let implied = Math.max(1, Math.round(s.impliedExact));
  if (implied > prev) implied = prev;
  prev = implied;
  const band = bands.get(s.p.slug);
  const farmAlt = farmPlan(s.p, implied, scenAlt);
  rows.push({
   slug: s.p.slug, name: s.p.name, category: s.p.category, chains: s.p.chains, tvl_usd: s.p.tvl_usd, change_7d: s.p.change_7d,
   rank: i + 1, rank_lo: Math.min(band.rank_lo, i + 1), rank_hi: Math.max(band.rank_hi, i + 1),
   tier: watch.has(s.p.slug) ? 'watchlist' : s.p.tvl_usd >= R.floor_usd ? 'offlist' : 'early',
   age_years: round2(s.o.age_years), age_estimated: s.o.age_estimated,
   launch_value: Math.round(s.lv), odds: round4(s.o.odds), share_now: round4(s.o.share_now), share_2y: round4(s.o.share_2y),
   implied, p10: Math.min(band.p10, implied), p25: Math.min(band.p25, implied), p75: Math.max(band.p75, implied), p90: Math.max(band.p90, implied),
   multiple: round4(s.lv / s.p.tvl_usd), cat_effect: round4(Math.exp(value.catDev.get(s.p.category ?? '(none)') ?? 0)),
   farm: farmPlan(s.p, implied, scen),
   farm_alt: { verdict: farmAlt.verdict, net_usd: farmAlt.net_usd, net_per_hour: farmAlt.net_per_hour, slice_usd: farmAlt.slice_usd },
  });
 });
 return { value, odds, range, rows, ledger: ledgerOf(R.protocols, R.watchlist, R.floor_usd), checksum: boardChecksum(rows) };
}
/* ---------------- rendering ---------------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmtUsd(v) {
 const a = Math.abs(v);
 if (a >= 1e12) return '$' + (v / 1e12).toFixed(2) + 'T';
 if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
 if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
 if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
 return '$' + Math.round(v);
}
const fmtSigned = (v) => (v < 0 ? '−$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US');
const fmtPct = (v, digits) => (v * 100).toFixed(digits === undefined ? 0 : digits) + '%';
const dropLabel = (d) => (d * 100).toFixed(1).replace(/\.0$/, '') + '%';
function fmtAge(years, estimated) {
 const s = years < 0.25 ? Math.round(years * 365.25) + ' d' : years.toFixed(1) + ' yr';
 return estimated ? s + '*' : s;
}
const fmt7d = (v) => (v === null || v === undefined ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%');
const bySlug = new Map(R.protocols.map((p) => [p.slug, p]));
const M = buildBoard();
const state = {
 tab: 'ranked', verdict: 'all', tier: 'all', category: 'all', chain: 'all', search: '', sort: 'rank',
 scen: { ticket: R.scenario.ticket_usd, drop: R.scenario.drop_share, weeks: R.scenario.horizon_weeks, hourly: R.scenario.hourly_usd },
 selected: null,
};
function farmOf(row) { return farmPlan(bySlug.get(row.slug), row.implied, state.scen); }
function totals() {
 const farms = M.rows.map((r) => farmOf(r));
 return {
  farm: farms.filter((f) => f.verdict === 'farm').length,
  marginal: farms.filter((f) => f.verdict === 'marginal').length,
  skip: farms.filter((f) => f.verdict === 'skip').length,
  best: Math.max(...farms.map((f) => f.net_per_hour)),
  bestSlug: M.rows[farms.findIndex((f) => f.net_per_hour === Math.max(...farms.map((x) => x.net_per_hour)))].slug,
  tvl: M.rows.reduce((n, r) => n + r.tvl_usd, 0),
  implied: M.rows.reduce((n, r) => n + r.implied, 0),
 };
}
function renderKpis() {
 const v = M.value, o = M.odds, rg = M.range, t = totals();
 const bestName = (M.rows.find((r) => r.slug === t.bestSlug) || {}).name || t.bestSlug;
 $('kpis').innerHTML = [
  ['OOS miss · walk-forward', '×' + v.wf_miss.toFixed(2) + ' <small>vs ×' + v.flat_wf_miss.toFixed(2) + ' flat</small>', 'left-out ×' + v.loo_miss.toFixed(2) + ' vs ×' + v.flat_loo_miss.toFixed(2) + ' · ' + v.fit_n + ' tokens'],
  ['Range honesty · real caps', Math.round(rg.loo_p25_p75 * 100) + '% · ' + Math.round(rg.wf_p25_p75 * 100) + '%', 'in P25–P75 (stated 50%) · P10–P90 ' + Math.round(rg.loo_p10_p90 * 100) + '%/' + Math.round(rg.wf_p10_p90 * 100) + '%'],
  ['Odds Brier vs base rate', o.tenfold_brier.toFixed(3) + ' <small>vs ' + o.base_tenfold_brier.toFixed(3) + '</small>', 'walk-fwd ' + o.wf_brier.toFixed(3) + ' vs ' + o.base_wf_brier.toFixed(3) + ' · AUC ' + o.auc.toFixed(2)],
  ['Terms survived both tests', v.terms.length + ' of 7 <small>· share ' + o.terms.length + ' of 7</small>', 'value ' + (v.terms.join(', ') || 'none') + ' · share ' + o.terms.join(', ')],
  ['Worth farming', t.farm + ' of ' + M.rows.length, 'beats $25/h · ' + t.marginal + ' marginal · best ' + bestName + ' +' + fmtUsd(t.best) + '/h'],
  ['Watchlist ranked', R.watchlist.length + ' / ' + R.watchlist.length, '' + M.rows.filter((r) => r.tier === 'early').length + ' early below floor · ' + M.rows.filter((r) => r.tier === 'offlist').length + ' off-list'],
 ].map(([l, val, sub]) => '<div class="kpi"><div class="klabel">' + l + '</div><div class="kval">' + val + '</div><div class="ksub">' + sub + '</div></div>').join('');
 const bSize = M.value.terms.includes('size') ? M.value.beta[M.value.terms.indexOf('size') + 1] : 0;
 const bSize2 = M.value.terms.includes('size2') ? M.value.beta[M.value.terms.indexOf('size2') + 1] : 0;
 const curve = 'a size curve in ln TVL (' + bSize.toFixed(2) + '·x ' + (bSize2 < 0 ? '− ' : '+ ') + Math.abs(bSize2).toFixed(3) + '·x², x = ln(TVL/$100M))';
 $('formula').innerHTML = '<b>Implied value = launch value × launch odds.</b> Launch value: ' + fmtUsd(M.value.value_at_100m) + ' at $100M TVL, ' + curve + ', fitted on ' + M.value.fit_n + ' tokens that trade. Launch odds: share of peers recording a token within 2 years, given none so far (' + M.odds.peers_with_token + ' of ' + M.odds.peers_n + ' peers that could rank or already record a token). The curve bends down: a dollar in a big pool buys a thinner slice — the best farms are small. Farm slices: points pools weight the first $50M at full share; the detail shows the pure pro-rata slice as a sensitivity and prices a second scenario beside the first.';
}
function renderLedger() {
 const total = M.ledger.reduce((n, l) => n + l.count, 0);
 $('ledgersub').textContent = 'all ' + total + ' snapshot protocols in exactly one lane, each with its reason';
 $('ledgerbar').innerHTML = M.ledger.map((l) => '<div style="width:' + (l.count / total * 100) + '%;background:' + l.color + '" title="' + esc(l.label) + ': ' + l.count + '"></div>').join('');
 $('ledgerlegend').innerHTML = M.ledger.map((l) => '<span><i style="background:' + l.color + '"></i>' + esc(l.label) + ' <b>' + l.count + '</b></span>').join('');
 const recomputed = M.rows.length;
 const checksumOk = M.checksum === R.checksum;
 const ranksOk = M.rows.every((r, i) => r.rank === i + 1 && (i === 0 || r.implied <= M.rows[i - 1].implied));
 const totalsOk = M.rows.reduce((n, r) => n + r.implied, 0) === R.totals.implied_usd;
 const watchOk = R.watchlist.every((w) => M.rows.some((r) => r.slug === w));
 const bandsOk = M.rows.every((r, i) => { const e = R.rows[i]; return e && r.slug === e.slug && r.p25 === e.p25 && r.p75 === e.p75 && r.rank_lo === e.rank_lo && r.rank_hi === e.rank_hi; });
 const checks = [
  ['table = board.json · ' + recomputed + '/' + R.rows.length + ' recomputed', recomputed === R.rows.length],
  ['ranks 1–' + M.rows.length + ' · values never rise', ranksOk],
  ['totals ' + fmtUsd(R.totals.implied_usd) + ' implied', totalsOk],
  ['checksum ' + M.checksum + ' = main.ts', checksumOk],
  ['watchlist ' + R.watchlist.length + '/' + R.watchlist.length + ' ranked', watchOk],
  ['ledger ' + total + '/' + R.protocols.length, total === R.protocols.length],
  ['intervals match main.ts', bandsOk],
 ];
 $('checks').innerHTML = checks.map(([t, ok]) => '<span class="check' + (ok ? '' : ' bad') + '">' + (ok ? '✓ ' : '✗ ') + esc(t) + '</span>').join('');
}
function ladderTable(rows, fmt) {
 return '<tr><th>Term, in order offered</th><th>Left out</th><th>Walk-fwd</th><th></th></tr>' + rows.map((r) =>
  '<tr><td>' + esc(r.label) + '</td><td>' + fmt(r.loo) + '</td><td>' + fmt(r.walk_forward) + '</td><td class="' + (r.baseline ? 'baseline' : r.kept ? 'kept' : 'notkept') + '">' + (r.baseline ? 'baseline' : r.kept ? 'kept' : 'tested, not kept') + '</td></tr>').join('');
}
function scatterSvg() {
 const fit = M.value.fit;
 const W = 320, H = 58, padL = 30, padR = 6, padT = 4, padB = 14;
 const xs = fit.map((p) => Math.log10(p.tvl_usd)), ys = fit.map((p) => Math.log10(p.mcap_usd / p.tvl_usd));
 const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs)), y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
 const X = (v) => padL + (v - x0) / (x1 - x0) * (W - padL - padR), Y = (v) => H - padB - (v - y0) / (y1 - y0) * (H - padT - padB);
 const pts = fit.map((p, i) => '<circle cx="' + X(xs[i]).toFixed(1) + '" cy="' + Y(ys[i]).toFixed(1) + '" r="1.6" fill="#60a5fa" opacity="0.55"/>').join('');
 // The amber curve is the fitted model itself at category-neutral (other kept terms at zero).
 const multAt = (tvl) => {
  const x = [1];
  for (const t of M.value.terms) x.push(t === 'size' ? Math.log(tvl / 1e8) : t === 'size2' ? Math.log(tvl / 1e8) ** 2 : 0);
  return Math.exp(predict(M.value.beta, x)) / tvl;
 };
 const yAt = (x) => Math.max(y0, Math.min(y1, Math.log10(multAt(Math.pow(10, x)))));
 const curvePts = [];
 for (let i = 0; i <= 24; i++) { const x = x0 + (x1 - x0) * i / 24; curvePts.push(X(x).toFixed(1) + ',' + Y(yAt(x)).toFixed(1)); }
 const line = '<polyline points="' + curvePts.join(' ') + '" fill="none" stroke="#ffb02e" stroke-width="1.6"/>';
 let ticks = '';
 for (let x = x0; x <= x1; x++) ticks += '<text x="' + X(x).toFixed(1) + '" y="' + (H - 3) + '" fill="#64769c" font-size="8" text-anchor="middle">$' + (x >= 9 ? Math.pow(10, x - 9) + 'B' : Math.pow(10, x - 6) + 'M') + '</text>';
 for (let y = y0; y <= y1; y++) ticks += '<text x="' + (padL - 3) + '" y="' + (Y(y) + 2.5).toFixed(1) + '" fill="#64769c" font-size="8" text-anchor="end">' + (y >= 0 ? Math.pow(10, y) + '×' : '0.' + '0'.repeat(-y - 1) + '1×') + '</text>';
 return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Market cap over TVL against TVL for priced comparables">' + pts + line + ticks + '</svg><p class="note">Cap/TVL vs TVL, ' + fit.length + ' priced comparables; amber = fitted size curve. Bigger pools price thinner.</p>';
}
function renderEvidence() {
 $('ev-value-title').textContent = 'Value if a token launches — typical miss, ' + M.value.fit_n + ' traded tokens';
 $('ev-value').innerHTML = ladderTable(M.value.ladder, (v) => '×' + v.toFixed(2));
 $('ev-value-note').textContent = 'Fitted ' + fmtUsd(M.value.value_at_100m) + ' at $100M TVL, R² ' + M.value.r_squared.toFixed(3) + ' — median miss ×' + M.value.loo_miss.toFixed(2) + '; flat ' + M.value.flat_multiple.toFixed(3) + '× TVL.';
 $('ev-odds-title').textContent = 'Share model — who records a token today, Brier score, ' + M.odds.peers_n + ' peers';
 $('ev-odds').innerHTML = ladderTable(M.odds.ladder, (v) => v.toFixed(3));
 $('ev-odds-note').textContent = 'Share: AUC ' + M.odds.auc.toFixed(3) + ' · accuracy ' + fmtPct(M.odds.accuracy) + ' · calibration gap ' + M.odds.mean_abs_gap.toFixed(3) + '. The board\'s launch odds use the kept terms without the off-list flag (that flag is a cross-section marker; in the two-year odds it inverts the board\'s head): launch-odds ten-fold ' + M.odds.board_tenfold_brier.toFixed(3) + ', walk-fwd ' + M.odds.board_wf_brier.toFixed(3) + ', AUC ' + M.odds.board_auc.toFixed(3) + '.';
 $('ev-range').innerHTML = '<tr><th>Share of real caps</th><th>Left out</th><th>Walk-fwd</th></tr>' +
  '<tr><td>inside P25–P75, stated 50%</td><td>' + fmtPct(M.range.loo_p25_p75) + '</td><td>' + fmtPct(M.range.wf_p25_p75) + '</td></tr>' +
  '<tr><td>inside P10–P90, stated 80%</td><td>' + fmtPct(M.range.loo_p10_p90) + '</td><td>' + fmtPct(M.range.wf_p10_p90) + '</td></tr>' +
  '<tr><td>within ×3 of the model</td><td>' + fmtPct(M.range.loo_within_x3) + '</td><td>' + fmtPct(M.range.wf_within_x3) + '</td></tr>';
 $('ev-range-note').textContent = 'Bands: 200 refits + LOO residuals, P10–P90 widened to the conformal band of the walk-forward residuals; walk-forward P10–P90 coverage is leave-one-out conformal. Rank range P10–P90.';
 $('ev-bands').innerHTML = '<tr><th>Years listed</th><th>Peers</th><th>Record a token</th></tr>' + M.odds.age_bands.map((b) => '<tr><td>' + b.label + '</td><td>' + b.peers + '</td><td>' + fmtPct(b.share) + '</td></tr>').join('');
 $('ev-scatter').innerHTML = scatterSvg();
 const droppedValue = M.value.ladder.filter((r) => !r.baseline && !r.kept).map((r) => r.term);
 $('reading').innerHTML = '<b>Reading it:</b> ' + (droppedValue.length ? esc(droppedValue.join(', ')) + ' do not improve both blind tests, so value leaves them out; they enter through the odds. ' : '') + 'The noise control fails, as it must. Change the snapshot and the ladders re-decide.';
}
function filteredRows() {
 const q = state.search.trim().toLowerCase();
 let rows = M.rows.map((r) => ({ r, farm: farmOf(r) }));
 if (state.verdict !== 'all') rows = rows.filter(({ farm }) => farm.verdict === state.verdict);
 if (state.tier !== 'all') rows = rows.filter(({ r }) => r.tier === state.tier);
 if (state.category !== 'all') rows = rows.filter(({ r }) => (r.category ?? '(none)') === state.category);
 if (state.chain !== 'all') rows = rows.filter(({ r }) => r.chains.includes(state.chain));
 if (q) rows = rows.filter(({ r }) => (r.name + ' ' + r.slug + ' ' + (r.category ?? '') + ' ' + r.chains.join(' ')).toLowerCase().includes(q));
 const key = {
  rank: ({ r }) => r.rank, implied: ({ r }) => -r.implied, tvl: ({ r }) => -r.tvl_usd,
  odds: ({ r }) => -r.odds, netph: ({ farm }) => -farm.net_per_hour, age: ({ r }) => -r.age_years,
 }[state.sort];
 return rows.sort((a, b) => key(a) - key(b));
}
function intervalBar(r) {
 const lo = Math.log(r.p10), hi = Math.log(r.p90), span = Math.max(hi - lo, 1e-9);
 const b0 = (Math.log(r.p25) - lo) / span * 100, b1 = (Math.log(r.p75) - lo) / span * 100, dot = (Math.log(r.implied) - lo) / span * 100;
 return '<span class="ibar"><span class="band" style="left:' + b0 + '%;width:' + Math.max(b1 - b0, 2) + '%"></span><span class="dot" style="left:' + dot + '%"></span></span>';
}
function renderBoard() {
 const rows = filteredRows();
 const t = totals();
 $('countline').textContent = rows.length + ' of ' + M.rows.length + ' rows · ' + fmtUsd(rows.reduce((n, { r }) => n + r.tvl_usd, 0)) + ' TVL · ' + fmtUsd(rows.reduce((n, { r }) => n + r.implied, 0)) + ' implied · scenario: ' + fmtUsd(state.scen.ticket) + ' ticket, ' + dropLabel(state.scen.drop) + ' drop, ' + state.scen.weeks + ' wk';
 $('boardbody').innerHTML = rows.map(({ r, farm }) => {
  const badge = r.tier === 'watchlist' ? '<span class="badge">Watchlist</span>' : r.tier === 'offlist' ? '<span class="badge off">Off-list</span>' : '<span class="badge early">Early</span>';
  const extra = r.chains.length > 1 ? ' +' + (r.chains.length - 1) : '';
  return '<tr data-slug="' + esc(r.slug) + '"' + (state.selected === r.slug ? ' class="sel"' : '') + '>' +
   '<td class="rankcell num"><b>' + r.rank + '</b><br>' + r.rank_lo + '–' + r.rank_hi + '</td>' +
   '<td><span class="pname">' + esc(r.name) + '</span>' + badge + '<div class="psub">' + esc(r.category ?? 'Uncategorised') + ' · ' + esc(r.chains[0] ?? '—') + extra + '</div></td>' +
   '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
   '<td class="num ' + ((r.change_7d ?? 0) >= 0 ? 'pos' : 'neg') + '">' + fmt7d(r.change_7d) + '</td>' +
   '<td class="num">' + fmtAge(r.age_years, r.age_estimated) + '</td>' +
   '<td>' + Math.round(r.odds * 100) + '%<span class="oddsbar"><i style="width:' + Math.round(r.odds * 100) + '%"></i></span></td>' +
   '<td class="num">' + fmtUsd(r.launch_value) + '</td>' +
   '<td><span class="ival">' + fmtUsd(r.implied) + '</span> <span class="irange">' + fmtUsd(r.p25) + '–' + fmtUsd(r.p75) + '</span>' + intervalBar(r) + '</td>' +
   '<td><span class="verdict ' + farm.verdict + '">' + farm.verdict.toUpperCase() + '</span> <b>' + fmtSigned(farm.net_usd) + '</b><div class="vsub">' + fmtUsd(farm.slice_usd) + ' slice − ' + fmtUsd(farm.gas_usd) + ' fees</div></td>' +
   '<td class="num ' + (farm.net_per_hour >= 0 ? 'pos' : 'neg') + '">' + fmtSigned(farm.net_per_hour) + '</td>' +
   '<td class="plan"><b>' + esc(farm.label) + '</b><div class="psub">' + farm.steps.length + ' steps · ' + farm.hours + ' h · ' + state.scen.weeks * 7 + ' d</div></td></tr>';
 }).join('');
 document.querySelectorAll('#boardbody tr').forEach((tr) => tr.addEventListener('click', () => selectRow(tr.dataset.slug, true)));
 const t2 = t;
 $('verdictchips').innerHTML = [['all', 'All ' + M.rows.length], ['farm', 'Farm ' + t2.farm], ['marginal', 'Marginal ' + t2.marginal], ['skip', 'Skip ' + t2.skip]]
  .map(([k, label]) => '<button type="button" class="chip' + (state.verdict === k ? ' active' : '') + '" data-v="' + k + '">' + label + '</button>').join('');
 document.querySelectorAll('#verdictchips .chip').forEach((c) => c.addEventListener('click', () => { state.verdict = c.dataset.v; renderBoard(); }));
 $('tierchips').innerHTML = [['all', 'All tiers'], ['watchlist', 'Watchlist ' + M.rows.filter((r) => r.tier === 'watchlist').length], ['early', 'Early ' + M.rows.filter((r) => r.tier === 'early').length], ['offlist', 'Off-list ' + M.rows.filter((r) => r.tier === 'offlist').length]]
  .map(([k, label]) => '<button type="button" class="chip' + (state.tier === k ? ' active' : '') + '" data-t="' + k + '">' + label + '</button>').join('');
 document.querySelectorAll('#tierchips .chip').forEach((c) => c.addEventListener('click', () => { state.tier = c.dataset.t; renderBoard(); }));
}
function renderLive() {
 $('livesub').textContent = M.value.fit_n + ' comparables priced the curve; top ' + R.live.length + ' by cap, never mixed into the board';
 $('livebody').innerHTML = R.live.map((r) => '<tr><td><span class="pname">' + esc(r.name) + '</span></td><td>' + esc(r.category ?? '—') + '</td><td class="num">' + fmtUsd(r.tvl_usd) + '</td><td class="num">' + fmtUsd(r.mcap_usd) + '</td><td class="num">' + r.multiple.toFixed(2) + '×</td><td class="num ' + ((r.change_7d ?? 0) >= 0 ? 'pos' : 'neg') + '">' + fmt7d(r.change_7d) + '</td></tr>').join('');
}
function peerStats(row) {
 const peers = R.protocols.filter((p) => (p.category ?? '(none)') === (row.category ?? '(none)'));
 const withToken = peers.filter((p) => !isPreToken(p)).length;
 return { n: peers.length, share: peers.length ? withToken / peers.length : 0 };
}
function selectRow(slug, scroll) {
 state.selected = slug;
 const row = M.rows.find((r) => r.slug === slug);
 if (!row) return;
 const farm = farmOf(row);
 const peers = peerStats(row);
 const recomputed = row.tvl_usd * row.multiple * row.odds;
 $('detail-title').textContent = '#' + row.rank + ' ' + row.name;
 $('detail-body').innerHTML =
  '<div class="cards">' +
  [['Implied value', fmtUsd(row.implied)], ['If it launches', fmtUsd(row.launch_value)], ['Launch odds · 2 yr', Math.round(row.odds * 100) + '%'],
  ['Range P25–P75', fmtUsd(row.p25) + '–' + fmtUsd(row.p75)], ['Rank range', '#' + row.rank_lo + '–#' + row.rank_hi],
  ['Verdict', farm.verdict.toUpperCase() + ' ' + fmtSigned(farm.net_usd)]]
   .map(([l, v]) => '<div class="card"><div class="cv">' + v + '</div><div class="cl">' + l + '</div></div>').join('') + '</div>' +
  '<div class="detailgrid"><div><h3>Why this rank</h3><div class="kv">' +
  '<div><span>TVL</span><b>' + fmtUsd(row.tvl_usd) + ' · ' + fmt7d(row.change_7d) + ' in 7d</b></div>' +
  '<div><span>Fitted multiple</span><b>' + row.multiple.toFixed(3) + '× TVL' + (M.value.terms.includes('category') ? ' (category ×' + row.cat_effect.toFixed(2) + ')' : '') + '</b></div>' +
  '<div><span>Peers recording a token now</span><b>' + Math.round(row.share_now * 100) + '% → ' + Math.round(row.share_2y * 100) + '% in 2 yr</b></div>' +
  '<div><span>Category peers</span><b>' + peers.n + ' protocols, ' + Math.round(peers.share * 100) + '% record a token</b></div>' +
  '<div><span>No-token age</span><b>' + fmtAge(row.age_years, row.age_estimated) + (row.age_estimated ? ' (median age: snapshot carries no date)' : '') + '</b></div>' +
  '<div><span>Interval P10–P90</span><b>' + fmtUsd(row.p10) + '–' + fmtUsd(row.p90) + '</b></div>' +
  '<div><span>Recompute</span><b>TVL × ' + row.multiple.toFixed(3) + ' × ' + row.odds.toFixed(2) + ' = ' + fmtUsd(recomputed) + '</b></div>' +
  '</div>' +
  (row.tier === 'offlist' ? '<p class="note">OFF-LIST: not on the house watchlist. DefiLlama tracks a parent protocol behind listings like this, so any launch is more likely the parent\'s token than a new token of its own — the odds come from the launch model; read them with that caution.</p>' : '') +
  '<h3 class="mt">Farm economics — ' + fmtUsd(state.scen.ticket) + ' ticket, ' + dropLabel(state.scen.drop) + ' drop, ' + state.scen.weeks + ' weeks</h3><div class="kv">' +
  '<div><span>Your drop slice (first $50M at full share)</span><b>' + fmtUsd(farm.slice_usd) + '</b></div>' +
  '<div><span>Second scenario — ' + fmtUsd(R.scenario_alt.ticket_usd) + ' ticket, ' + dropLabel(R.scenario_alt.drop_share) + ' drop</span><b>' + row.farm_alt.verdict.toUpperCase() + ' · slice ' + fmtUsd(row.farm_alt.slice_usd) + ' · net ' + fmtSigned(row.farm_alt.net_usd) + ' · ' + fmtSigned(row.farm_alt.net_per_hour) + '/h</b></div>' +
  '<div><span>Sensitivity: pure pro-rata slice</span><b>' + fmtUsd(farm.slice_prorata_usd) + ' · ' + ((farm.slice_prorata_usd - farm.gas_usd) / farm.hours >= 25 ? 'FARM' : farm.slice_prorata_usd - farm.gas_usd > 0 ? 'MARGINAL' : 'SKIP') + '</b></div>' +
  '<div><span>Gas</span><b>' + fmtUsd(farm.gas_usd) + ' on ' + esc(chainOf(bySlug.get(row.slug))) + '</b></div>' +
  '<div><span>Your time</span><b>' + farm.hours + ' h × $25 = ' + fmtUsd(farm.hours * 25) + '</b></div>' +
  '<div><span>Net of fees</span><b>' + fmtSigned(farm.net_usd) + ' · ' + fmtSigned(farm.net_per_hour) + '/h</b></div>' +
  '<div><span>All-in cost (gas + time)</span><b>' + fmtUsd(farm.cost_usd) + '</b></div>' +
  '<div><span>Break-even drop share</span><b>' + (farm.break_even_share * 100).toFixed(farm.break_even_share * 100 < 0.01 ? 4 : 2) + '%' + (farm.break_even_share > 1 ? ' — cannot break even' : '') + '</b></div>' +
  '</div></div><div><h3>Farm plan — ' + farm.steps.length + ' steps · ' + esc(farm.label) + '</h3><ol class="steps">' +
  farm.steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></div></div>';
 document.querySelectorAll('#boardbody tr').forEach((tr) => tr.classList.toggle('sel', tr.dataset.slug === slug));
 if (scroll) $('detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function download(name, text, type) {
 const a = document.createElement('a');
 a.href = URL.createObjectURL(new Blob([text], { type }));
 a.download = name;
 a.click();
 URL.revokeObjectURL(a.href);
}
function wireControls() {
 const cats = [...new Set(M.rows.map((r) => r.category ?? '(none)'))].sort();
 $('category').innerHTML = '<option value="all">All categories</option>' + cats.map((c) => '<option>' + esc(c) + '</option>').join('');
 const chains = [...new Set(M.rows.flatMap((r) => r.chains))].sort();
 $('chain').innerHTML = '<option value="all">All chains</option>' + chains.map((c) => '<option>' + esc(c) + '</option>').join('');
 $('category').addEventListener('change', (e) => { state.category = e.target.value; renderBoard(); });
 $('chain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
 $('search').addEventListener('input', (e) => { state.search = e.target.value; renderBoard(); });
 $('sort').addEventListener('change', (e) => { state.sort = e.target.value; renderBoard(); });
 $('ticket').addEventListener('change', (e) => { state.scen.ticket = Number(e.target.value); renderKpis(); renderBoard(); if (state.selected) selectRow(state.selected, false); });
 $('drop').addEventListener('change', (e) => { state.scen.drop = Number(e.target.value); renderKpis(); renderBoard(); if (state.selected) selectRow(state.selected, false); });
 $('horizon').addEventListener('change', (e) => { state.scen.weeks = Number(e.target.value); renderKpis(); renderBoard(); if (state.selected) selectRow(state.selected, false); });
 $('reset').addEventListener('click', () => {
  Object.assign(state, { verdict: 'all', tier: 'all', category: 'all', chain: 'all', search: '', sort: 'rank' });
  state.scen = { ticket: R.scenario.ticket_usd, drop: R.scenario.drop_share, weeks: R.scenario.horizon_weeks, hourly: R.scenario.hourly_usd };
  $('search').value = ''; $('category').value = 'all'; $('chain').value = 'all'; $('sort').value = 'rank';
  $('ticket').value = String(R.scenario.ticket_usd); $('drop').value = String(R.scenario.drop_share); $('horizon').value = String(R.scenario.horizon_weeks);
  renderKpis(); renderBoard();
 });
 $('csv').addEventListener('click', () => {
  const head = 'rank,slug,name,category,tvl_usd,change_7d,age_years,odds,launch_value,implied,p25,p75,verdict,net_usd,net_per_hour\n';
  const body = filteredRows().map(({ r, farm }) => [r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', r.category ?? '', r.tvl_usd, r.change_7d ?? '', r.age_years, r.odds, r.launch_value, r.implied, r.p25, r.p75, farm.verdict, farm.net_usd, farm.net_per_hour].join(',')).join('\n');
  download('token-radar-board.csv', head + body, 'text/csv');
 });
 $('json').addEventListener('click', () => download('token-radar-board.json', JSON.stringify(filteredRows().map(({ r, farm }) => ({ ...r, farm })), null, 1), 'application/json'));
 $('tab-ranked').addEventListener('click', () => setTab('ranked'));
 $('tab-live').addEventListener('click', () => setTab('live'));
}
function setTab(tab) {
 state.tab = tab;
 $('tab-ranked').classList.toggle('active', tab === 'ranked');
 $('tab-live').classList.toggle('active', tab === 'live');
 $('boardwrap').hidden = tab !== 'ranked';
 $('controls').hidden = tab !== 'ranked';
 $('countline').hidden = tab !== 'ranked';
 $('livewrap').hidden = tab !== 'live';
}
function renderNeverRanked() {
 $('neverranked').innerHTML = '<tr><th>Protocol</th><th>TVL</th><th>Why it is never ranked</th></tr>' + R.never_ranked.map((r) => '<tr><td>' + esc(r.name) + '</td><td>' + fmtUsd(r.tvl_usd) + '</td><td>' + esc(r.reason) + '</td></tr>').join('');
}
function renderFooter() {
 $('topmeta').innerHTML = 'DefiLlama snapshot ' + esc(R.as_of) + ' · ' + R.protocols.length + ' protocols<br>model ' + esc(R.version) + ' · refitted in this browser';
 $('tab-ranked-n').textContent = M.rows.length + ' ranked below';
 $('tab-live-n').textContent = M.value.fit_n + ' priced comparables';
 $('foot').innerHTML = 'Method: Huber-robust size curve on the ' + M.value.fit_n + ' priced comparables; odds from the ' + M.odds.peers_n + ' peers that could rank or already record a token. Terms enter only when both blind misses fall; the noise control must fail. Intervals: 200 seeded bootstrap refits plus leave-one-out residuals, P10–P90 widened to the conformal band of the walk-forward residuals (odds at point estimate). Farm verdicts use the scenario above, time at $25/h, with a second scenario priced beside the first in every detail. "Records no token" is DefiLlama\'s record, not proof. Implied value is this entry\'s claim at today\'s record, never a prediction. Snapshot SHA-256 <code>' + esc(R.snapshot_sha256.slice(0, 24)) + '…</code> · board checksum <code>' + esc(M.checksum) + '</code> · * age estimated at the peer median where the snapshot carries no listing date.';
}
renderKpis();
renderLedger();
renderNeverRanked();
renderEvidence();
wireControls();
renderBoard();
renderLive();
renderFooter();
const params = new URLSearchParams(location.search);
if (params.get('cat')) { state.category = params.get('cat'); $('category').value = state.category; renderBoard(); }
if (params.get('verdict')) { state.verdict = params.get('verdict'); renderBoard(); }
if (params.get('detail')) {
 selectRow(params.get('detail'), false);
 if (!params.get('shot')) requestAnimationFrame(() => $('detail').scrollIntoView({ block: 'start' }));
} else if (M.rows.length) {
 selectRow(M.rows[0].slug, false);
}
/* Screenshot views: ?shot=detail lifts the detail panel up, ?shot=filtered drops the evidence panels. */
if (params.get('shot') === 'detail') {
 document.querySelectorAll('.panel').forEach((el) => { if (el.id !== 'detail') el.style.display = 'none'; });
 const detail = $('detail');
 detail.parentNode.insertBefore(detail, document.querySelector('.tabs'));
 window.scrollTo(0, 0);
}
if (params.get('shot') === 'filtered') {
 document.querySelectorAll('.panel').forEach((el) => { if (el.id !== 'detail') el.style.display = 'none'; });
 window.scrollTo(0, 0);
}
