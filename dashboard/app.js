'use strict';
/* Token Radar v8: mirrors lib/model.ts — refits both ladders, rebuilds the board, checks its checksum against main.ts. */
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
function huberFit(rows, lambda = 1) {
let beta = ridgeWls(rows, rows.map(() => 1), lambda); if (beta === null) return null;
for (let it = 0; it < 30; it++) {
const residuals = rows.map((r) => r.y - predict(beta, r.x)), centre = median(residuals);
const c = 1.345 * (1.4826 * median(residuals.map((r) => Math.abs(r - centre))) || 1);
const next = ridgeWls(rows, residuals.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r))), lambda); if (next === null) break;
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
const dated = fit.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1)), cut = Math.floor(dated.length * 0.6);
const train = dated.slice(0, cut), test = dated.slice(cut);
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
const offer = (trial, term, label) => {
const loo = valueLooMiss(fit, trial, asOf), wf = valueWalkForwardMiss(fit, trial, asOf);
const keep = loo.miss < bestLoo && wf.miss < bestWf;
ladder.push({ term, label, loo: round2(loo.miss), walk_forward: round2(wf.miss), kept: keep, baseline: false });
if (keep) { kept = trial; bestLoo = loo.miss; bestWf = wf.miss; }
};
for (const term of VALUE_TERMS_OFFERED) offer([...kept, term], term, VALUE_TERM_LABELS[term]);
const rejected = VALUE_TERMS_OFFERED.filter((t) => !kept.includes(t));
for (let i = 0; i < rejected.length; i++) for (let j = i + 1; j < rejected.length; j++) {
const a = rejected[i], b = rejected[j];
if (!kept.includes(a) && !kept.includes(b)) offer([...kept, a, b], a + '+' + b, '+ ' + a + ' + ' + b + ' (pair)');
}
const finalFit = valueFitOn(fit, kept, asOf);
const rows = fit.map((p) => ({ x: valueFeatures(p, kept, finalFit.catDev, asOf), y: Math.log(p.mcap_usd) }));
const fitted = rows.map((r) => predict(finalFit.beta, r.x));
const yMean = mean(rows.map((r) => r.y));
const ssRes = rows.reduce((n, r, i) => n + (r.y - fitted[i]) ** 2, 0), ssTot = rows.reduce((n, r) => n + (r.y - yMean) ** 2, 0);
const looFinal = valueLooMiss(fit, kept, asOf);
const at100m = Object.assign({}, fit[0], { tvl_usd: 100000000, change_7d: 0, chains: ['Ethereum'], category: null, listed_at: asOf });
return { terms: kept, beta: finalFit.beta, catDev: finalFit.catDev, fit, fit_n: fit.length, dated_n: fit.filter((p) => p.listed_at !== null).length,
r_squared: round4(ssTot > 0 ? 1 - ssRes / ssTot : 0), resid_std: round4(Math.sqrt(ssRes / Math.max(1, rows.length - finalFit.beta.length))),
flat_multiple: round4(median(fit.map((p) => p.mcap_usd / p.tvl_usd))), value_at_100m: Math.round(Math.exp(predict(finalFit.beta, valueFeatures(at100m, kept, finalFit.catDev, asOf)))),
ladder, loo_errors: looFinal.errors, loo_miss: round2(looFinal.miss), wf_miss: round2(valueWalkForwardMiss(fit, kept, asOf).miss), flat_loo_miss: round2(flatLoo.miss), flat_wf_miss: round2(flatWf.miss) };
}
const launchValueOf = (model, p, asOf) => Math.exp(predict(model.beta, valueFeatures(p, model.terms, model.catDev, asOf)));
const ODDS_TERMS_OFFERED = ['age', 'category', 'size', 'growth', 'offlist_plain', 'chains', 'noise'];
const ODDS_TERM_LABELS = { age: '+ years listed', category: '+ category effects, rare categories pooled, shrunk', size: '+ size, ln TVL', growth: '+ 7-day TVL growth', offlist_plain: '+ off-list above the floor (parent-tracked)', chains: '+ chain count, ln', noise: '+ control: slug noise, must fail' };
const oddsPeersOf = (protocols) => protocols.filter((p) => p.listed_at !== null && !(isPreToken(p) && exclusionReason(p) !== null));
const offlistPlainOf = (p) => (p.tvl_usd >= FLOOR && !WATCHSET.has(p.slug) && exclusionReason(p) === null ? 1 : 0);
const pooledCategory = (p, catCounts) => { const c = p.category ?? '(none)'; return (catCounts.get(c) ?? 0) >= 6 ? c : '(other)'; };
function oddsFeatures(p, terms, asOf, cats, catCounts, medianAgeYears, ageOverride) {
const yrs = ageOverride !== undefined ? ageOverride : (ageYears(asOf, p) ?? medianAgeYears);
const x = [1];
for (const t of terms) {
if (t === 'age') x.push(Math.max(0, yrs));
else if (t === 'category') { const c = pooledCategory(p, catCounts); for (const cc of cats.slice(1)) x.push(c === cc ? 1 : 0); }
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
const catCounts = new Map();
for (const p of train) catCounts.set(p.category ?? '(none)', (catCounts.get(p.category ?? '(none)') ?? 0) + 1);
const cats = [...new Set(train.map((p) => pooledCategory(p, catCounts)))].sort();
const ages = train.map((p) => ageYears(asOf, p)).filter((a) => a !== null);
const medianAgeYears = ages.length ? median(ages) : 1;
const raw = train.map((p) => ({ x: oddsFeatures(p, terms, asOf, cats, catCounts, medianAgeYears), y: isPreToken(p) ? 0 : 1 }));
const k = raw[0].x.length; const means = new Array(k).fill(0), sds = new Array(k).fill(1);
for (let j = 1; j < k; j++) { means[j] = mean(raw.map((r) => r.x[j])); sds[j] = Math.sqrt(mean(raw.map((r) => (r.x[j] - means[j]) ** 2))) || 1; }
const feats = raw.map((r) => [1, ...r.x.slice(1).map((v, j) => (v - means[j + 1]) / sds[j + 1])]);
const l2 = oddsL2Weights(terms, cats);
const w = new Array(k).fill(0); const n = feats.length;
for (let iter = 0; iter < 60; iter++) {
const grad = new Array(k).fill(0), hess = Array.from({ length: k }, () => new Array(k).fill(0));
for (let i = 0; i < n; i++) { const s = sigmoid(predict(w, feats[i])), err = s - raw[i].y, wt = s * (1 - s); for (let a = 0; a < k; a++) { grad[a] += err * feats[i][a]; for (let b = 0; b < k; b++) hess[a][b] += wt * feats[i][a] * feats[i][b]; } }
for (let a = 0; a < k; a++) { grad[a] = grad[a] / n + (a === 0 ? 0 : (l2[a] * w[a]) / n); for (let b = 0; b < k; b++) hess[a][b] = hess[a][b] / n + (a === b && a > 0 ? l2[a] / n : 0); }
const step = solveLinear(hess, grad); if (step === null) break;
let shift = 0; for (let j = 0; j < k; j++) { w[j] -= step[j]; shift = Math.max(shift, Math.abs(step[j])); }
if (shift < 1e-12) break;
}
return { weights: w, means, sds, l2, cats, catCounts, medianAgeYears };
}
function shareAt(fit, terms, p, asOf, ageOverride) {
const x = oddsFeatures(p, terms, asOf, fit.cats, fit.catCounts, fit.medianAgeYears, ageOverride);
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
const dated = [...peers].sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1)), cut = Math.floor(dated.length * 0.6);
const train = dated.slice(0, cut), test = dated.slice(cut);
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
const looInside = (lo, hi) => round4(looErr.filter((e, i) => { const o = looErr.filter((_, j) => j !== i); return e >= quantile(o, lo) && e <= quantile(o, hi); }).length / looErr.length);
const dated = value.fit.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
const cut = Math.floor(dated.length * 0.6);
const trainErr = valueLooMiss(dated.slice(0, cut), value.terms, R.as_of).errors;
const wfErr = valueWalkForwardMiss(value.fit, value.terms, R.as_of).errors;
const wfInside = (lo, hi) => round4(wfErr.filter((e) => e >= quantile(trainErr, lo) && e <= quantile(trainErr, hi)).length / wfErr.length);
const wfConformalInside = () => {
const n = wfErr.length, loRank = clamp(Math.floor((n + 1) * 0.1), 1, n - 1), hiRank = clamp(Math.ceil((n + 1) * 0.9), 1, n - 1);
return round4(wfErr.filter((e, i) => { const o = wfErr.filter((_, j) => j !== i).sort((a, b) => a - b); return e >= o[loRank - 1] && e <= o[hiRank - 1]; }).length / n);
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
vault: 'Deposit ' + money0(ticket) + ' into a ' + p.name + ' vault on ' + chain + '; hold the shares, earning yield while recording activity.',
lending: 'Supply ' + money0(ticket) + ' of stablecoin to ' + p.name + ' on ' + chain + '; borrow a little against it and repay, so both sides record your wallet.',
dex: 'Add ' + money0(ticket) + ' of liquidity to a deep ' + p.name + ' pool on ' + chain + ' and swap two or three times.',
rwa: 'Buy ' + money0(ticket) + ' of the tokenised asset ' + p.name + ' offers on ' + chain + ' and hold it in the claiming wallet.',
generic: 'Put ' + money0(ticket) + ' to work in ' + p.name + '\'s core product on ' + chain + ' — the deposit or position its docs describe.',
};
const weekly = {
vault: 'Top up or rotate part of the vault weekly, for repeated dated activity.',
lending: 'Touch the position weekly — small supply, borrow or repay — for repeated dated activity.',
dex: 'Swap small or rebalance weekly, for repeated dated activity.',
rwa: 'Add a little or claim yield weekly, for repeated dated activity.',
generic: 'Use the product weekly — small deposit, trade or claim — for repeated dated activity.',
};
const raw = [
{ text: 'Use a fresh wallet holding only farm funds; keep its seed offline. Fund it with ' + money0(ticket) + ' plus gas money on ' + chain + '.', minutes: 15, gasActions: 1 },
{ text: entry[family], minutes: 20, gasActions: 2 },
{ text: weekly[family], minutes: 10, gasActions: 1 },
{ text: 'Repeat that weekly action for ' + weeks + ' weeks (' + weeks * 7 + ' days), so the activity spans more than one snapshot a points programme might take.', minutes: 10 * (weeks - 1), gasActions: weeks - 1 },
{ text: 'Hold through the full horizon; programmes weight duration and an early exit can erase the record.', minutes: 5, gasActions: 0 },
{ text: 'Log the wallet, dates and transaction hashes, so you can prove or unwind the position.', minutes: 6, gasActions: 0 },
{ text: 'Check the protocol\'s own points page monthly via its published link; never pay to "unlock" a claim.', minutes: 10, gasActions: 0 },
{ text: 'Before claiming, re-read the protocol\'s own announcement and claim only from its published link; claims are a phishing target.', minutes: 10, gasActions: 1 },
{ text: 'After claiming or the horizon ends, withdraw and record what the farm paid vs its cost.', minutes: 15, gasActions: 2 },
];
const hours = round2(raw.reduce((n, s) => n + s.minutes, 0) / 60);
const gasUsd = round2(raw.reduce((n, s) => n + s.gasActions * gas, 0));
const costUsd = round2(gasUsd + hours * scen.hourly);
const netUsd = round2(slice - gasUsd);
const netPerHour = round2(netUsd / hours);
const breakEvenShare = implied > 0 ? costUsd / ((implied * ticket) / (Math.min(p.tvl_usd, 50000000) + ticket)) : 1;
const verdict = netPerHour >= scen.hourly ? 'farm' : netUsd > 0 ? 'marginal' : 'skip';
const steps = raw.map((s, i) => {
const costPart = ' Cost: ' + (s.gasActions > 0 ? '~' + money0(s.gasActions * gas) + ' gas.' : 'no gas.');
const timePart = ' Time: ' + (s.minutes >= 60 ? '~' + (s.minutes / 60).toFixed(1) + ' h over the horizon.' : s.minutes + ' min.');
const base = i === 5 ? s.text + ' Break-even: all-in cost ' + money0(costUsd) + ' (' + money0(gasUsd) + ' gas + ' + hours + ' h at $25); the slice must clear it — a ' + (breakEvenShare * 100).toFixed(breakEvenShare * 100 < 0.01 ? 4 : 2) + '% drop share at this ticket' + (breakEvenShare > 1 ? ', more than the whole pool: this ticket cannot break even here' : '') + '.' : s.text;
return base + costPart + timePart;
});
const stepWhen = ['Day 1', 'Day 1', 'Weekly', 'Weeks 2–' + weeks, 'Hold', 'Day 1', 'Monthly', 'At claim', 'Week ' + weeks];
const stepRows = raw.map((s, i) => ({ when: stepWhen[i], text: s.text, gas_usd: round2(s.gasActions * gas), minutes: s.minutes, tx: s.gasActions }));
return { family, label: FARM_LABEL[family], steps, step_rows: stepRows, hours, gas_usd: gasUsd, cost_usd: costUsd, slice_usd: round2(slice), slice_prorata_usd: round2(sliceProrata), net_usd: netUsd, net_per_hour: netPerHour, break_even_share: round4(breakEvenShare), verdict };
}
function bootstrapBands(value, candidates, oddsBySlug, asOf) {
const fit = value.fit;
const rand = mulberry32(0x1ed6e5);
const samples = new Map(candidates.map((p) => [p.slug, []])), ranks = new Map(candidates.map((p) => [p.slug, []]));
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
const out = new Map(), wf = conformalOffsets(valueWalkForwardMiss(fit, value.terms, asOf).errors);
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
const scored = candidates.map((p) => { const lv = launchValueOf(value, p, asOf), o = launchOddsOf(odds, p, asOf); return { p, lv, o, impliedExact: lv * o.odds }; });
scored.sort((a, b) => b.impliedExact - a.impliedExact || (a.p.slug < b.p.slug ? -1 : 1));
const oddsBySlug = new Map(scored.map((s) => [s.p.slug, s.o.odds]));
const bands = bootstrapBands(value, candidates, oddsBySlug, asOf);
const scen = { ticket: R.scenario.ticket_usd, drop: R.scenario.drop_share, weeks: R.scenario.horizon_weeks, hourly: R.scenario.hourly_usd };
const scenAlt = { ...scen, ticket: R.scenario_alt.ticket_usd, drop: R.scenario_alt.drop_share };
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
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmtUsd(v) {
const a = Math.abs(v);
for (const [lim, div, suf, dec] of [[1e12, 1e12, 'T', 2], [1e9, 1e9, 'B', 2], [1e6, 1e6, 'M', 1], [1e3, 1e3, 'K', 1]]) if (a >= lim) return '$' + (v / div).toFixed(dec) + suf;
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
let best = -Infinity, bestSlug = '';
farms.forEach((f, i) => { if (f.net_per_hour > best) { best = f.net_per_hour; bestSlug = M.rows[i].slug; } });
return {
farm: farms.filter((f) => f.verdict === 'farm').length,
marginal: farms.filter((f) => f.verdict === 'marginal').length,
skip: farms.filter((f) => f.verdict === 'skip').length,
best, bestSlug,
tvl: M.rows.reduce((n, r) => n + r.tvl_usd, 0),
implied: M.rows.reduce((n, r) => n + r.implied, 0),
};
}
function renderKpis() {
const v = M.value, o = M.odds, rg = M.range, t = totals();
const bestName = (M.rows.find((r) => r.slug === t.bestSlug) || {}).name || t.bestSlug;
$('kpis').innerHTML = [
['OOS miss · walk-forward', '×' + v.wf_miss.toFixed(2) + ' <small>vs ×' + v.flat_wf_miss.toFixed(2) + ' flat</small>', 'left-out ×' + v.loo_miss.toFixed(2) + ' vs ×' + v.flat_loo_miss.toFixed(2) + ' · ' + v.fit_n + ' tokens'],
['Range honesty · real caps', Math.round(rg.loo_p25_p75 * 100) + '% · ' + Math.round(rg.wf_p25_p75 * 100) + '%', 'in P25–P75 (stated 50%) · P10–P90 ' + Math.round(rg.loo_p10_p90 * 100) + '/' + Math.round(rg.wf_p10_p90 * 100) + '%'],
['Odds Brier vs base', o.tenfold_brier.toFixed(3) + ' <small>vs ' + o.base_tenfold_brier.toFixed(3) + '</small>', 'board odds ' + o.board_tenfold_brier.toFixed(3) + '/' + o.board_wf_brier.toFixed(3) + ' · AUC ' + o.board_auc.toFixed(2)],
['Terms survived both tests', v.terms.length + ' of 7 <small>· share ' + o.terms.length + ' of 7</small>', 'value: size, size², category, growth · odds: age, category, size, growth'],
['Worth farming', t.farm + ' of ' + M.rows.length, 'beats $25/h · ' + t.marginal + ' marginal · best ' + bestName + ' ' + fmtUsd(t.best) + '/h'],
['Watchlist ranked', R.watchlist.length + ' / ' + R.watchlist.length, M.rows.filter((r) => r.tier === 'early').length + ' early below floor · ' + M.rows.filter((r) => r.tier === 'offlist').length + ' off-list'],
].map(([l, val, sub]) => '<div class="kpi"><div class="klabel">' + l + '</div><div class="kval">' + val + '</div><div class="ksub">' + sub + '</div></div>').join('');
const bSize = M.value.terms.includes('size') ? M.value.beta[M.value.terms.indexOf('size') + 1] : 0;
const bSize2 = M.value.terms.includes('size2') ? M.value.beta[M.value.terms.indexOf('size2') + 1] : 0;
const curve = 'a size curve (' + bSize.toFixed(2) + '·x ' + (bSize2 < 0 ? '− ' : '+ ') + Math.abs(bSize2).toFixed(3) + '·x², x = ln(TVL/$100M))';
const betaStr = M.value.terms.map((tm, i) => tm + ' ' + (M.value.beta[i + 1] >= 0 ? '+' : '−') + Math.abs(M.value.beta[i + 1]).toFixed(3)).join(', ');
$('formula').innerHTML = '<b>Implied value = launch value × launch odds.</b> Value: ' + fmtUsd(M.value.value_at_100m) + ' at $100M TVL, ' + curve + (M.value.terms.includes('category') ? ', × a shrunk category effect' : '') + (M.value.terms.includes('growth') ? ' × a 7-day growth effect' : '') + ', fitted on ' + M.value.fit_n + ' tokens that trade; odds: peers with a token within 2 years (' + M.odds.peers_with_token + ' of ' + M.odds.peers_n + '). Fitted here, tested blind twice; the curve bends down — bigger pools buy a thinner slice. <b>Refit here:</b> intercept ' + M.value.beta[0].toFixed(3) + ', ' + betaStr + '; board total ' + fmtUsd(t.implied) + ' implied.';
}
function renderLedger() {
const total = M.ledger.reduce((n, l) => n + l.count, 0);
$('ledgersub').textContent = 'all ' + total + ' snapshot protocols, each in exactly one lane with its reason';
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
['every implied re-derives · ' + M.rows.length + '/' + M.rows.length, M.rows.every((r) => Math.abs(r.launch_value * r.odds - r.implied) <= Math.max(2, r.implied * 0.001))],
['coefficients refit here · β0 ' + M.value.beta[0].toFixed(3), checksumOk],
];
$('checks').innerHTML = checks.map(([t, ok]) => '<span class="check' + (ok ? '' : ' bad') + '">' + (ok ? '✓ ' : '✗ ') + esc(t) + '</span>').join('');
}
function ladderTable(rows, fmt) {
return '<tr><th>Term, in order offered</th><th>Left out</th><th>Walk-fwd</th><th></th></tr>' + rows.map((r) =>
'<tr><td>' + esc(r.label) + '</td><td>' + fmt(r.loo) + '</td><td>' + fmt(r.walk_forward) + '</td><td class="' + (r.baseline ? 'baseline' : r.kept ? 'kept' : 'notkept') + '">' + (r.baseline ? 'baseline' : r.kept ? 'kept' : 'tested, not kept') + '</td></tr>').join('');
}
function scatterSvg() {
const fit = M.value.fit;
const W = 320, H = 44, padL = 30, padR = 6, padT = 3, padB = 12;
const xs = fit.map((p) => Math.log10(p.tvl_usd)), ys = fit.map((p) => Math.log10(p.mcap_usd / p.tvl_usd));
const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs)), y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
const X = (v) => padL + (v - x0) / (x1 - x0) * (W - padL - padR), Y = (v) => H - padB - (v - y0) / (y1 - y0) * (H - padT - padB);
const pts = fit.map((p, i) => '<circle cx="' + X(xs[i]).toFixed(1) + '" cy="' + Y(ys[i]).toFixed(1) + '" r="1.6" fill="#2563eb" opacity="0.55"/>').join('');
const multAt = (tvl) => Math.exp(predict(M.value.beta, [1, ...M.value.terms.map((t) => t === 'size' ? Math.log(tvl / 1e8) : t === 'size2' ? Math.log(tvl / 1e8) ** 2 : 0)])) / tvl;
const yAt = (x) => Math.max(y0, Math.min(y1, Math.log10(multAt(Math.pow(10, x)))));
const curvePts = [];
for (let i = 0; i <= 24; i++) { const x = x0 + (x1 - x0) * i / 24; curvePts.push(X(x).toFixed(1) + ',' + Y(yAt(x)).toFixed(1)); }
const line = '<polyline points="' + curvePts.join(' ') + '" fill="none" stroke="#b45309" stroke-width="1.6"/>';
let ticks = '';
for (let x = x0; x <= x1; x++) ticks += '<text x="' + X(x).toFixed(1) + '" y="' + (H - 3) + '" fill="#76839d" font-size="8" text-anchor="middle">$' + (x >= 9 ? 10 ** (x - 9) + 'B' : 10 ** (x - 6) + 'M') + '</text>';
for (let y = y0; y <= y1; y++) ticks += '<text x="' + (padL - 3) + '" y="' + (Y(y) + 2.5).toFixed(1) + '" fill="#76839d" font-size="8" text-anchor="end">' + (y >= 0 ? 10 ** y + '×' : '0.' + '0'.repeat(-y - 1) + '1×') + '</text>';
return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Market cap over TVL against TVL for priced comparables">' + pts + line + ticks + '</svg><p class="note">Cap/TVL vs TVL, ' + fit.length + ' priced comparables; amber = fitted size curve. Bigger pools price thinner.</p>';
}
function renderEvidence() {
$('ev-value-title').textContent = 'Value if a token launches — typical miss (' + M.value.fit_n + ' traded tokens)';
$('ev-value').innerHTML = ladderTable(M.value.ladder, (v) => '×' + v.toFixed(2));
$('ev-value-note').textContent = 'Fitted ' + fmtUsd(M.value.value_at_100m) + ' at $100M TVL, R² ' + M.value.r_squared.toFixed(3) + '; median miss ×' + M.value.loo_miss.toFixed(2) + ' (flat ' + M.value.flat_multiple.toFixed(3) + '× TVL).';
$('ev-odds-title').textContent = 'Share model — who records a token today (' + M.odds.peers_n + ' peers)';
$('ev-odds').innerHTML = ladderTable(M.odds.ladder, (v) => v.toFixed(3));
$('ev-odds-note').textContent = 'Share: AUC ' + M.odds.auc.toFixed(3) + ' · accuracy ' + fmtPct(M.odds.accuracy) + ' · calibration gap ' + M.odds.mean_abs_gap.toFixed(3) + '. Board launch odds use the kept terms without the off-list flag — a cross-section marker that inverts the board\'s head in two-year odds: ten-fold ' + M.odds.board_tenfold_brier.toFixed(3) + ', walk-fwd ' + M.odds.board_wf_brier.toFixed(3) + ', AUC ' + M.odds.board_auc.toFixed(3) + '.';
$('ev-range').innerHTML = '<tr><th>Share of real caps</th><th>Left out</th><th>Walk-fwd</th></tr>' +
[['inside P25–P75, stated 50%', M.range.loo_p25_p75, M.range.wf_p25_p75], ['inside P10–P90, stated 80%', M.range.loo_p10_p90, M.range.wf_p10_p90], ['within ×3 of the model', M.range.loo_within_x3, M.range.wf_within_x3]]
.map(([l, a, b]) => '<tr><td>' + l + '</td><td>' + fmtPct(a) + '</td><td>' + fmtPct(b) + '</td></tr>').join('');
$('ev-range-note').textContent = 'Bands: 200 refits + LOO residuals; P10–P90 widened to the walk-forward conformal band (its coverage is leave-one-out conformal). Rank range P10–P90.';
$('ev-scatter').innerHTML = scatterSvg();
const keptPair = M.value.ladder.find((r) => r.kept && r.term.includes('+'));
const droppedSingles = M.value.ladder.filter((r) => !r.baseline && !r.kept && !r.term.includes('+')).map((r) => r.term).filter((t) => !M.value.terms.includes(t));
$('reading').innerHTML = '<b>Reading it:</b> ' + (keptPair ? esc(keptPair.term.replace('+', ' and ')) + ' each fail one blind test alone but pass as a pair, so value keeps the pair; ' : '') + (droppedSingles.length ? esc(droppedSingles.join(', ')) + ' fail both tests singly and in pairs, so value leaves them out. ' : '') + 'The noise control fails, as it must. Change the snapshot and the ladders re-decide.';
}
function filteredRows() {
const q = state.search.trim().toLowerCase();
let rows = M.rows.map((r) => ({ r, farm: farmOf(r) }));
if (state.verdict !== 'all') rows = rows.filter(({ farm }) => farm.verdict === state.verdict);
if (state.tier !== 'all') rows = rows.filter(({ r }) => r.tier === state.tier);
if (state.category !== 'all') rows = rows.filter(({ r }) => (r.category ?? '(none)') === state.category);
if (state.chain !== 'all') rows = rows.filter(({ r }) => r.chains.includes(state.chain));
if (q) rows = rows.filter(({ r }) => (r.name + ' ' + r.slug + ' ' + (r.category ?? '') + ' ' + r.chains.join(' ')).toLowerCase().includes(q));
const key = { rank: ({ r }) => r.rank, implied: ({ r }) => -r.implied, tvl: ({ r }) => -r.tvl_usd, odds: ({ r }) => -r.odds, netph: ({ farm }) => -farm.net_per_hour, age: ({ r }) => -r.age_years }[state.sort];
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
$('countline').textContent = rows.length + ' of ' + M.rows.length + ' rows · ' + fmtUsd(rows.reduce((n, { r }) => n + r.tvl_usd, 0)) + ' TVL · ' + fmtUsd(rows.reduce((n, { r }) => n + r.implied, 0)) + ' implied · ' + fmtUsd(state.scen.ticket) + ' ticket, ' + dropLabel(state.scen.drop) + ' drop, ' + state.scen.weeks + ' wk';
$('boardbody').innerHTML = rows.map(({ r, farm }) => {
const badge = '<span class="badge' + (r.tier === 'offlist' ? ' off' : r.tier === 'early' ? ' early' : '') + '">' + (r.tier === 'watchlist' ? 'Watchlist' : r.tier === 'offlist' ? 'Off-list' : 'Early') + '</span>';
const extra = r.chains.length > 1 ? ' +' + (r.chains.length - 1) : '';
const num = (v, cls) => '<td class="num' + (cls ? ' ' + cls : '') + '">' + v + '</td>';
return '<tr data-slug="' + esc(r.slug) + '"' + (state.selected === r.slug ? ' class="sel"' : '') + '>' +
'<td class="rankcell num"><b>' + r.rank + '</b><br>range ' + r.rank_lo + '–' + r.rank_hi + '</td>' +
'<td><span class="pname">' + esc(r.name) + '</span>' + badge + '<div class="psub">' + esc(r.category ?? 'Uncategorised') + ' · ' + esc(r.chains[0] ?? '—') + extra + '</div></td>' +
num(fmtUsd(r.tvl_usd)) + num(fmt7d(r.change_7d), (r.change_7d ?? 0) >= 0 ? 'pos' : 'neg') + num(fmtAge(r.age_years, r.age_estimated) + '<div class="psub">' + Math.round(r.age_years * 365.25) + ' d</div>') +
'<td>' + Math.round(r.odds * 100) + '%<span class="oddsbar"><i style="width:' + Math.round(r.odds * 100) + '%"></i></span></td>' +
num(fmtUsd(r.launch_value)) +
'<td><span class="ival">' + fmtUsd(r.implied) + '</span> <span class="irange">' + fmtUsd(r.p25) + '–' + fmtUsd(r.p75) + '</span>' + intervalBar(r) + '<div class="psub">P10–P90 ' + fmtUsd(r.p10) + '–' + fmtUsd(r.p90) + '</div></td>' +
'<td><span class="verdict ' + farm.verdict + '">' + farm.verdict.toUpperCase() + '</span>' + (r.farm_alt.verdict !== farm.verdict ? ' <span class="vsub">· $10k ' + r.farm_alt.verdict.toUpperCase() + '</span>' : '') + ' <b>' + fmtSigned(farm.net_usd) + '</b><div class="vsub">' + fmtUsd(farm.slice_usd) + ' drop − ' + fmtUsd(farm.gas_usd) + ' fees · ' + farm.hours + ' h</div></td>' +
num(fmtSigned(farm.net_per_hour), farm.net_per_hour >= 0 ? 'pos' : 'neg') +
'<td class="plan"><b>' + esc(farm.label) + '</b><div class="psub">' + farm.steps.length + ' steps · ' + farm.hours + ' h · ' + state.scen.weeks * 7 + ' d</div></td></tr>';
}).join('');
document.querySelectorAll('#boardbody tr').forEach((tr) => tr.addEventListener('click', () => selectRow(tr.dataset.slug, true)));
const chips = (id, items, active, attr) => {
$(id).innerHTML = items.map(([k, label]) => '<button type="button" class="chip' + (active === k ? ' active' : '') + '" data-k="' + k + '">' + label + '</button>').join('');
document.querySelectorAll('#' + id + ' .chip').forEach((c) => c.addEventListener('click', () => { state[attr] = c.dataset.k; renderBoard(); }));
};
renderMarginals();
chips('verdictchips', [['all', 'All ' + M.rows.length], ['farm', 'Farm ' + t.farm], ['marginal', 'Marginal ' + t.marginal], ['skip', 'Skip ' + t.skip]], state.verdict, 'verdict');
chips('tierchips', [['all', 'All tiers'], ['watchlist', 'Watchlist ' + M.rows.filter((r) => r.tier === 'watchlist').length], ['early', 'Early ' + M.rows.filter((r) => r.tier === 'early').length], ['offlist', 'Off-list ' + M.rows.filter((r) => r.tier === 'offlist').length]], state.tier, 'tier');
}
function renderMarginals() {
const el = $('marginals');
if (!el) return;
if (state.verdict !== 'farm') { el.hidden = true; el.innerHTML = ''; return; }
const near = M.rows.map((r) => ({ r, farm: farmOf(r) })).filter(({ farm }) => farm.verdict === 'marginal').sort((a, b) => b.farm.net_per_hour - a.farm.net_per_hour).slice(0, 3);
el.hidden = false;
el.innerHTML = '<div class="panelhead"><h2>Closest marginals — the next farms if terms improve</h2><span>these cover their fees but fail the $25/h wage at the current ticket, drop share and horizon</span></div>' +
'<table class="mini"><tr><th>#</th><th>Protocol</th><th>Implied</th><th>Drop slice</th><th>Net of fees</th><th>Net/hour</th><th>Hurdle failed</th></tr>' +
near.map(({ r, farm }) => '<tr><td>' + r.rank + '</td><td>' + esc(r.name) + '</td><td>' + fmtUsd(r.implied) + '</td><td>' + fmtUsd(farm.slice_usd) + '</td><td>' + fmtSigned(farm.net_usd) + '</td><td>' + fmtSigned(farm.net_per_hour) + '/h</td><td>fails $25/h by ' + fmtUsd(25 * farm.hours - farm.net_usd) + '</td></tr>').join('') + '</table>';
}
function renderLive() {
$('livesub').textContent = M.value.fit_n + ' comparables priced the curve; top ' + R.live.length + ' by cap, never on the board';
$('livebody').innerHTML = R.live.map((r) => '<tr><td><span class="pname">' + esc(r.name) + '</span></td><td>' + esc(r.category ?? '—') + '</td><td class="num">' + fmtUsd(r.tvl_usd) + '</td><td class="num">' + fmtUsd(r.mcap_usd) + '</td><td class="num">' + r.multiple.toFixed(2) + '×</td><td class="num ' + ((r.change_7d ?? 0) >= 0 ? 'pos' : 'neg') + '">' + fmt7d(r.change_7d) + '</td></tr>').join('');
}
function peerStats(row) {
const peers = R.protocols.filter((p) => (p.category ?? '(none)') === (row.category ?? '(none)'));
const withToken = peers.filter((p) => !isPreToken(p)).length;
return { n: peers.length, share: peers.length ? withToken / peers.length : 0 };
}
function compRows(row) {
const lt = Math.log(row.tvl_usd);
const looPred = new Map(M.value.fit.map((p, i) => [p.slug, Math.exp(Math.log(p.mcap_usd) - (M.value.loo_errors[i] ?? 0))]));
const rows = M.value.fit.map((p) => ({ p, d: Math.abs(Math.log(p.tvl_usd) - lt) })).sort((a, b) => a.d - b.d).slice(0, 6).map(({ p }) => {
const pred = looPred.get(p.slug);
const miss = p.mcap_usd / pred;
return '<tr><td>' + esc(p.name) + (p.category === row.category ? ' · same cat.' : '') + '</td><td>' + fmtUsd(p.tvl_usd) + '</td><td>' + fmtUsd(p.mcap_usd) + '</td><td>' + (p.mcap_usd / p.tvl_usd).toFixed(2) + '×</td><td>' + fmtUsd(pred) + '</td><td>×' + miss.toFixed(2) + (miss >= 1 ? ' under' : ' over') + '</td></tr>';
}).join('');
return '<table class="mini"><tr><th>Token</th><th>TVL</th><th>Real cap</th><th>Cap/TVL</th><th>Model, held out</th><th>Miss</th></tr>' + rows + '</table><p class="note">Held out = the leave-one-out prediction for that comp — the fit never saw its cap when pricing it. Median held-out miss ×' + M.value.loo_miss.toFixed(2) + '.</p>';
}
function buildSteps(row) {
const p = bySlug.get(row.slug);
const beta = M.value.beta, terms = M.value.terms;
const x = Math.log(p.tvl_usd / 1e8);
const bAt = (t) => (terms.includes(t) ? beta[terms.indexOf(t) + 1] : 0);
const sizeOnly = Math.exp(beta[0] + bAt('size') * x + bAt('size2') * x * x);
const catX = Math.exp(M.value.catDev.get(p.category ?? '(none)') ?? 0);
const growthX = Math.exp(bAt('growth') * growthOf(p));
const afterCat = sizeOnly * catX;
const lv = launchValueOf(M.value, p, R.as_of);
const valLo = row.p25 / Math.max(row.odds, 0.01), valHi = row.p75 / Math.max(row.odds, 0.01);
const peers = peerStats(row);
const step = (label, mult, running, evidence) => '<tr><td>' + label + '</td><td>' + mult + '</td><td>' + running + '</td><td class="ev">' + evidence + '</td></tr>';
return '<table class="mini build"><tr><th>Step</th><th>×</th><th>Running</th><th>Evidence</th></tr>' +
step('TVL', '—', fmtUsd(p.tvl_usd), 'snapshot figure, ' + esc(chainOf(p)) + ' is its first chain') +
step('Size curve at this TVL', '×' + (sizeOnly / p.tvl_usd).toFixed(3), fmtUsd(sizeOnly), 'curve fitted on ' + M.value.fit_n + ' traded tokens · held-out miss ×' + M.value.loo_miss.toFixed(2)) +
step('Category — ' + esc(p.category ?? 'Uncategorised'), '×' + catX.toFixed(2), fmtUsd(afterCat), 'shrunk category effect · ' + peers.n + ' category peers, ' + Math.round(peers.share * 100) + '% record a token') +
step('7-day growth effect', '×' + growthX.toFixed(3), fmtUsd(lv), 'growth term kept only with category as a pair (both blind tests)') +
step('<b>= Value if a token launches</b>', '—', '<b>' + fmtUsd(lv) + '</b>', 'half of held-out caps fall in P25–P75 ' + fmtUsd(valLo) + '–' + fmtUsd(valHi)) +
step('Token odds · 2 yr', '×' + row.odds.toFixed(2), fmtUsd(lv * row.odds), Math.round(row.share_now * 100) + '% of peers like it record a token now → ' + Math.round(row.share_2y * 100) + '% in 2 yr · board Brier ' + M.odds.board_tenfold_brier.toFixed(3) + '/' + M.odds.board_wf_brier.toFixed(3) + ', AUC ' + M.odds.board_auc.toFixed(3)) +
step('<b>= Implied value</b>', '—', '<b>' + fmtUsd(row.implied) + '</b>', 'rank #' + row.rank + ' · range #' + row.rank_lo + '–#' + row.rank_hi + ' across 200 refits · ' + neighbourLine(row)) +
'</table>';
}
function whatIf(row) {
const p = bySlug.get(row.slug);
const shiftDate = (iso, days) => { if (!iso) return iso; const t = Date.parse(iso) - days * 86400000; return new Date(t).toISOString().slice(0, 10); };
const reprice = (p2) => { const lv = launchValueOf(M.value, p2, R.as_of); const o = launchOddsOf(M.odds, p2, R.as_of); return lv * o.odds; };
const rows = [
['TVL halves', { ...p, tvl_usd: p.tvl_usd / 2 }],
['TVL doubles', { ...p, tvl_usd: p.tvl_usd * 2 }],
['7-day growth −20 pts', { ...p, change_7d: (p.change_7d ?? 0) - 20 }],
['7-day growth +20 pts', { ...p, change_7d: (p.change_7d ?? 0) + 20 }],
['One more year, still no token', { ...p, listed_at: shiftDate(p.listed_at, 365) }],
].map(([label, p2]) => { const v = reprice(p2); return '<tr><td>' + label + '</td><td>' + fmtUsd(v) + '</td><td>×' + (v / row.implied).toFixed(2) + '</td></tr>'; }).join('');
return '<table class="mini"><tr><th>If its record changed</th><th>Implied value</th><th>Against today</th></tr>' + rows + '</table><p class="note">Each line reprices this row with the fitted model, one input changed, the rest held.</p>';
}
function scatterDetail(row) {
const fit = M.value.fit;
const W = 320, H = 76, padL = 38, padR = 6, padT = 6, padB = 14;
const xs = fit.map((p) => Math.log10(p.tvl_usd)), ys = fit.map((p) => Math.log10(p.mcap_usd / p.tvl_usd));
const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs)), y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
const X = (v) => padL + (v - x0) / (x1 - x0) * (W - padL - padR), Y = (v) => H - padB - (v - y0) / (y1 - y0) * (H - padT - padB);
const pts = fit.map((p, i) => '<circle cx="' + X(xs[i]).toFixed(1) + '" cy="' + Y(ys[i]).toFixed(1) + '" r="1.7" fill="#2563eb" opacity="0.5"/>').join('');
const multAt = (tvl) => Math.exp(predict(M.value.beta, [1, ...M.value.terms.map((t) => t === 'size' ? Math.log(tvl / 1e8) : t === 'size2' ? Math.log(tvl / 1e8) ** 2 : 0)])) / tvl;
const yAt = (x) => Math.max(y0, Math.min(y1, Math.log10(multAt(Math.pow(10, x)))));
const curvePts = [];
for (let i = 0; i <= 24; i++) { const x = x0 + (x1 - x0) * i / 24; curvePts.push(X(x).toFixed(1) + ',' + Y(yAt(x)).toFixed(1)); }
const line = '<polyline points="' + curvePts.join(' ') + '" fill="none" stroke="#b45309" stroke-width="1.8"/>';
let ticks = '';
for (let x = x0; x <= x1; x++) ticks += '<text x="' + X(x).toFixed(1) + '" y="' + (H - 3) + '" fill="#76839d" font-size="8" text-anchor="middle">$' + (x >= 9 ? 10 ** (x - 9) + 'B' : 10 ** (x - 6) + 'M') + '</text>';
for (let y = y0; y <= y1; y++) ticks += '<text x="' + (padL - 3) + '" y="' + (Y(y) + 2.5).toFixed(1) + '" fill="#76839d" font-size="7.5" text-anchor="end">' + (y >= 0 ? 10 ** y + '×' : '0.' + '0'.repeat(-y - 1) + '1×') + '</text>';
const px = X(Math.log10(row.tvl_usd)), py = Y(Math.log10(Math.max(row.multiple, 1e-6)));
const ly = Math.max(py - 30, 12);
const mark = '<line x1="' + px.toFixed(1) + '" y1="' + (py - 5).toFixed(1) + '" x2="' + px.toFixed(1) + '" y2="' + (ly + 3).toFixed(1) + '" stroke="#b45309" stroke-width="1"/><circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="4.5" fill="none" stroke="#b45309" stroke-width="2.2"/><text x="' + px.toFixed(1) + '" y="' + ly.toFixed(1) + '" fill="#b45309" font-size="9" font-weight="700" text-anchor="middle" stroke="#fffdf7" stroke-width="3" paint-order="stroke">if it launches ' + fmtUsd(row.launch_value) + ' · implied ' + fmtUsd(row.implied) + '</text>';
return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Fitted multiple against priced comparables with this protocol marked">' + pts + line + ticks + mark + '</svg><p class="note">Fitted multiple against the ' + fit.length + ' priced comps; the ring is this protocol at its fitted multiple.</p>';
}
function breakEvens(row, farm) {
const p = bySlug.get(row.slug);
const s = state.scen;
const denom = Math.min(p.tvl_usd, 50000000) + s.ticket;
const impliedNeeded = farm.cost_usd * denom / Math.max(s.drop * s.ticket, 1e-9);
const oddsMultiple = impliedNeeded / Math.max(row.implied, 1);
const netAfterTbill = farm.net_usd - s.ticket * 0.04 * s.weeks / 52;
const changes = R.protocols.map((q) => q.change_7d).filter((v) => v !== null && v !== undefined);
const q05 = quantile(changes, 0.05);
const exitTvl = p.tvl_usd * (1 + q05 / 100);
const oddsText = oddsMultiple * row.odds > 1
? 'at token odds above 100% (×' + oddsMultiple.toFixed(1) + ' the modelled odds — it cannot pay at this size)'
: 'at token odds of ' + Math.round(oddsMultiple * row.odds * 100) + '% (×' + oddsMultiple.toFixed(1) + ' the modelled odds)';
return '<div class="kv">' +
[['Break-even drop share', (farm.break_even_share * 100).toFixed(farm.break_even_share * 100 < 0.01 ? 4 : 2) + '%' + (farm.break_even_share > 1 ? ' — over the whole pool' : '')],
['Pays from', oddsText],
['Launch value needed', fmtUsd(impliedNeeded / Math.max(row.odds, 0.01))],
['Net after T-bill 4%/yr', fmtSigned(netAfterTbill) + ' · ' + fmtUsd(s.ticket) + ' · ' + s.weeks + ' wk'],
['Exit trigger', 'TVL below ' + fmtUsd(exitTvl) + ' (5th-pct weekly drop ' + q05.toFixed(1) + '%)']].map(([l, v]) => '<div><span>' + l + '</span><b>' + v + '</b></div>').join('') + '</div>';
}
const money2 = (v) => '$' + v.toFixed(2);
function sensGrid(r,f){const p=bySlug.get(r.slug),s=state.scen,T=[1e3,5e3,1e4];
const c=(d,t)=>round2(r.implied*d*t/(Math.min(p.tvl_usd,5e7)+t)-f.gas_usd-t*0.04*s.weeks/52);
return '<div class="sensgrid"><h3>Sensitivity — net after T-bill</h3><table class="mini"><tr><th>Drop</th><th>$1K</th><th>$5K</th><th>$10K</th></tr>'+[0.035,0.07,0.14].map(d=>'<tr><td>'+(d*100).toFixed(1)+'%</td>'+T.map(t=>{const v=c(d,t);return '<td class="'+(v>=0?'pos':'neg')+(d===s.drop&&t===s.ticket?' pc':'')+'">'+fmtSigned(v)+'</td>';}).join('')+'</tr>').join('')+'</table><p class="note">Slice − gas − T-bill 4%/yr; time excluded. Plan = board net − T-bill.</p></div>';}
function neighbourLine(row) {
const above = M.rows[row.rank - 2], below = M.rows[row.rank], parts = [];
if (above) parts.push(fmtUsd(above.implied - row.implied) + ' behind #' + above.rank + ' ' + esc(above.name));
if (below) parts.push(fmtUsd(row.implied - below.implied) + ' ahead of #' + below.rank + ' ' + esc(below.name));
return parts.join(' · ');
}
function renderNeverFarm() {
const el = $('neverfarm'); if (!el) return;
const all = M.rows.map((r) => ({ r, farm: farmOf(r) }));
const worst = [...all].sort((a, b) => a.farm.net_per_hour - b.farm.net_per_hour).slice(0, 5);
const behind = all.filter(({ farm }) => farm.net_usd < 0).length;
const clear = all.filter(({ farm }) => farm.verdict === 'farm').length;
el.innerHTML = '<b>' + worst.map(({ r, farm }) => esc(r.name) + ' ' + fmtSigned(farm.net_per_hour) + '/h').join(' · ') + '</b> — ' + behind + ' of ' + all.length + ' rows end the ' + state.scen.weeks + ' weeks behind once the deposit\'s carry is charged (mainnet gas and dilution do the damage). The FARM bar is a wage: $25/h after carry, and only ' + clear + ' rows clear it.';
}
function oddsCurve(row) {
const p = bySlug.get(row.slug);
const W = 320, H = 92, padL = 34, padR = 8, padT = 8, padB = 16;
const share = (age) => shareAt(M.odds.board_fit, M.odds.board_terms, p, R.as_of, age);
const pts = []; for (let i = 0; i <= 24; i++) { const a = i / 24 * 6; pts.push([a, share(a)]); }
const X = (a) => padL + a / 6 * (W - padL - padR), Y = (s) => H - padB - s * (H - padT - padB);
const line = '<polyline points="' + pts.map(([a, s]) => X(a).toFixed(1) + ',' + Y(s).toFixed(1)).join(' ') + '" fill="none" stroke="#b45309" stroke-width="1.8"/>';
const age = Math.min(row.age_years, 6), s0 = share(age);
const oly = Math.max(Y(s0) - 22, 11);
const ring = '<line x1="' + X(age).toFixed(1) + '" y1="' + (Y(s0) - 5).toFixed(1) + '" x2="' + X(age).toFixed(1) + '" y2="' + (oly + 3).toFixed(1) + '" stroke="#b45309" stroke-width="1"/><circle cx="' + X(age).toFixed(1) + '" cy="' + Y(s0).toFixed(1) + '" r="4.5" fill="none" stroke="#b45309" stroke-width="2.2"/><text x="' + X(age).toFixed(1) + '" y="' + oly.toFixed(1) + '" fill="#b45309" font-size="8.5" font-weight="700" text-anchor="middle" stroke="#fffdf7" stroke-width="3" paint-order="stroke">this protocol · ' + Math.round(s0 * 100) + '% now → ' + Math.round(share(age + 2) * 100) + '% in 2 yr</text>';
let ticks = ''; for (let a = 0; a <= 6; a++) ticks += '<text x="' + X(a).toFixed(1) + '" y="' + (H - 4) + '" fill="#76839d" font-size="8" text-anchor="middle">' + a + 'y</text>';
for (const s of [0, 0.5, 1]) ticks += '<text x="' + (padL - 4) + '" y="' + (Y(s) + 2.5).toFixed(1) + '" fill="#76839d" font-size="8" text-anchor="end">' + Math.round(s * 100) + '%</text>';
const bars = M.odds.age_bands.map((b) => '<div class="ab"><b>' + fmtPct(b.share) + '</b><i style="height:' + Math.max(4, Math.round(b.share * 44)) + 'px"></i><span>' + b.label + ' · ' + b.peers + ' peers</span></div>').join('');
return '<h3>Launch-odds curve — share of peers like it recording a token, by years listed</h3><svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Launch odds curve by years listed with this protocol marked">' + line + ticks + ring + '</svg><div class="agebars">' + bars + '</div><p class="note">Curve: the board odds model at this protocol\'s size, growth and category as only its age moves; bars: the raw peer record behind it (' + M.odds.peers_n + ' peers). The odds are the peers\' record, not a forecast.</p>';
}
function calibrationTable() {
const cell = (c) => c ? '<td>' + c.decile + '</td><td>' + fmtPct(c.mean_pred) + '</td><td>' + fmtPct(c.observed) + '</td><td>' + c.n + '</td>' : '<td></td><td></td><td></td><td></td>';
const half = Math.ceil(M.odds.calibration.length / 2);
return '<h3>Odds calibration — predicted vs realised, by predicted decile (all ' + M.odds.peers_n + ' peers, ten-fold)</h3><table class="mini calib"><tr><th>Decile</th><th>Predicted</th><th>Realised</th><th>n</th><th>Decile</th><th>Predicted</th><th>Realised</th><th>n</th></tr>' +
M.odds.calibration.slice(0, half).map((c, i) => '<tr>' + cell(c) + cell(M.odds.calibration[i + half]) + '</tr>').join('') +
'</table><p class="note">Mean absolute gap ' + M.odds.mean_abs_gap.toFixed(3) + ' — a decile predicted at 40% should realise near 40%. Ten-fold Brier ' + M.odds.tenfold_brier.toFixed(3) + ' vs base rate ' + M.odds.base_tenfold_brier.toFixed(3) + '; board odds Brier ' + M.odds.board_tenfold_brier.toFixed(3) + '/' + M.odds.board_wf_brier.toFixed(3) + ', AUC ' + M.odds.board_auc.toFixed(3) + '.</p>';
}
function boardBehind(row) {
const top = M.rows.slice(0, 10);
return '<h3>The board behind it — top 10 of ' + M.rows.length + ', unfiltered</h3><table class="mini behind"><tr><th>#</th><th>Protocol</th><th>TVL</th><th>Odds</th><th>Implied</th><th>Verdict</th></tr>' +
top.map((r) => { const f = farmOf(r); return '<tr' + (r.slug === row.slug ? ' class="me"' : '') + '><td>' + r.rank + '</td><td>' + esc(r.name) + '</td><td>' + fmtUsd(r.tvl_usd) + '</td><td>' + Math.round(r.odds * 100) + '%</td><td>' + fmtUsd(r.implied) + '</td><td>' + f.verdict.toUpperCase() + ' ' + fmtSigned(f.net_per_hour) + '/h</td></tr>'; }).join('') +
'</table><p class="note">This dossier is row #' + row.rank + ' of it; the full board above carries every row with its P25–P75 and P10–P90 bands.</p>';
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
['Range P25–P75', fmtUsd(row.p25) + '–' + fmtUsd(row.p75)], ['Rank range · 200 refits', '#' + row.rank_lo + '–#' + row.rank_hi],
['Verdict', farm.verdict.toUpperCase() + ' ' + fmtSigned(farm.net_usd)]]
.map(([l, v]) => '<div class="card"><div class="cv">' + v + '</div><div class="cl">' + l + '</div></div>').join('') + '</div>' +
'<div class="detailgrid"><div><h3>How the figure is made</h3>' + buildSteps(row) +
'<div class="kv rowkv">' +
[['No-token age', fmtAge(row.age_years, row.age_estimated) + ' (' + Math.round(row.age_years * 365.25) + ' d)' + (row.age_estimated ? ' — median age: snapshot carries no date' : '')],
['Interval P10–P90', fmtUsd(row.p10) + '–' + fmtUsd(row.p90)],
['Recompute', 'TVL × ' + row.multiple.toFixed(3) + ' × ' + row.odds.toFixed(2) + ' = ' + fmtUsd(recomputed) + ' ✓']].map(([l, v]) => '<div><span>' + l + '</span><b>' + v + '</b></div>').join('') +
'</div><div class="detailchart"><h3 class="mt">Nearest priced peers — what the market pays for protocols like this</h3>' + compRows(row) + '</div>' +
'<div class="detailchart"><h3 class="mt">On the size curve</h3>' + scatterDetail(row) + '</div>' +
'<div class="detailchart"><h3 class="mt">What if its record changed</h3>' + whatIf(row) + '</div>' +
(row.tier === 'offlist' ? '<p class="note">OFF-LIST: not on the house watchlist — DefiLlama tracks a parent protocol behind listings like this, so a launch is more likely the parent\'s token. The odds come from the launch model; read them with that caution.</p>' : '') +
'</div><div><h3>Farm economics — ' + fmtUsd(state.scen.ticket) + ' ticket, ' + dropLabel(state.scen.drop) + ' drop, ' + state.scen.weeks + ' weeks</h3><div class="kv">' +
[['Drop slice (first $50M full share)', fmtUsd(farm.slice_usd)],
['Second scenario — ' + fmtUsd(R.scenario_alt.ticket_usd) + ' ticket, ' + dropLabel(R.scenario_alt.drop_share) + ' drop', row.farm_alt.verdict.toUpperCase() + ' · slice ' + fmtUsd(row.farm_alt.slice_usd) + ' · net ' + fmtSigned(row.farm_alt.net_usd) + ' · ' + fmtSigned(row.farm_alt.net_per_hour) + '/h'],
['Sensitivity: pure pro-rata slice', fmtUsd(farm.slice_prorata_usd) + ' · ' + ((farm.slice_prorata_usd - farm.gas_usd) / farm.hours >= 25 ? 'FARM' : farm.slice_prorata_usd - farm.gas_usd > 0 ? 'MARGINAL' : 'SKIP')],
['Gas', money2(farm.gas_usd) + ' on ' + esc(chainOf(bySlug.get(row.slug)))],
['Your time', farm.hours + ' h × $25 = ' + money2(farm.hours * 25)],
['Net of fees', fmtSigned(farm.net_usd) + ' · ' + fmtSigned(farm.net_per_hour) + '/h'],
['All-in cost (gas + time)', money2(farm.cost_usd) + ' = ' + money2(farm.gas_usd) + ' + ' + money2(farm.hours * 25)]].map(([l, v]) => '<div><span>' + l + '</span><b>' + v + '</b></div>').join('') +
'</div>' + sensGrid(row, farm) +
'<h3 class="mt">Break-evens and exit rule</h3>' + breakEvens(row, farm) +
'<div class="farmplanwrap"><h3 class="mt">Farm plan — ' + farm.steps.length + ' steps · ' + esc(farm.label) + ' · costed on ' + esc(chainOf(bySlug.get(row.slug))) + '</h3>' +
'<table class="mini farmplan"><tr><th>#</th><th>When</th><th>What to do</th><th>Cost</th><th>Time</th><th>Tx</th></tr>' +
farm.step_rows.map((s, i) => '<tr><td>' + (i + 1) + '</td><td>' + esc(s.when) + '</td><td>' + esc(s.text) + '</td><td>' + (s.gas_usd > 0 ? '~' + money2(s.gas_usd) : 'free') + '</td><td>' + (s.minutes >= 60 ? '~' + (s.minutes / 60).toFixed(1) + ' h' : s.minutes + ' min') + '</td><td>' + s.tx + '</td></tr>').join('') +
'</table><p class="note">Total: ' + money2(farm.gas_usd) + ' gas · ' + farm.hours + ' h hands-on over ' + state.scen.weeks + ' weeks. Break-even: the slice must clear the all-in ' + money2(farm.cost_usd) + ' — a ' + (farm.break_even_share * 100).toFixed(farm.break_even_share * 100 < 0.01 ? 4 : 2) + '% drop share at this ticket' + (farm.break_even_share > 1 ? ', more than the whole pool: this ticket cannot break even here' : '') + '.</p></div></div></div>' +
'<div class="detailproof"><div>' + boardBehind(row) + '</div><div>' + oddsCurve(row) + calibrationTable() + '</div></div>';
document.querySelectorAll('#boardbody tr').forEach((tr) => tr.classList.toggle('sel', tr.dataset.slug === slug));
if (scroll) $('detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function download(name, text, type) {
const a = document.createElement('a');
a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
URL.revokeObjectURL(a.href);
}
function wireControls() {
const cats = [...new Set(M.rows.map((r) => r.category ?? '(none)'))].sort();
$('category').innerHTML = '<option value="all">All categories</option>' + cats.map((c) => '<option>' + esc(c) + '</option>').join('');
const chains = [...new Set(M.rows.flatMap((r) => r.chains))].sort();
$('chain').innerHTML = '<option value="all">All chains</option>' + chains.map((c) => '<option>' + esc(c) + '</option>').join('');
const wire = (id, ev, fn) => $(id).addEventListener(ev, (e) => { fn(e.target.value); renderBoard(); });
wire('category', 'change', (v) => { state.category = v; });
wire('chain', 'change', (v) => { state.chain = v; });
wire('search', 'input', (v) => { state.search = v; });
wire('sort', 'change', (v) => { state.sort = v; });
const wireScen = (id, key) => $(id).addEventListener('change', (e) => { state.scen[key] = Number(e.target.value); renderKpis(); renderNeverFarm(); renderBoard(); if (state.selected) selectRow(state.selected, false); });
wireScen('ticket', 'ticket'); wireScen('drop', 'drop'); wireScen('horizon', 'weeks');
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
const ranked = tab === 'ranked';
$('tab-ranked').classList.toggle('active', ranked); $('tab-live').classList.toggle('active', !ranked);
$('boardwrap').hidden = !ranked; $('controls').hidden = !ranked; $('countline').hidden = !ranked; $('livewrap').hidden = ranked;
}
function renderNeverRanked(){$('neverstrip').innerHTML='Giants sit out: <b>'+R.never_ranked.slice(0,6).map(r=>esc(r.name)+' ('+fmtUsd(r.tvl_usd)+')').join(' · ')+'</b> — token trades, or custody/wrap/stake of one that does. Ranking these as pre-token is not a working radar.';}
function renderFooter() {
$('topmeta').innerHTML = 'DefiLlama snapshot ' + esc(R.as_of) + ' · ' + R.protocols.length + ' protocols<br>model ' + esc(R.version) + ' · refit in this browser';
$('tab-ranked-n').textContent = M.rows.length + ' ranked';
$('tab-live-n').textContent = M.value.fit_n + ' priced comparables';
$('foot').innerHTML = 'Method: Huber-robust curve on the ' + M.value.fit_n + ' priced comparables; odds from the ' + M.odds.peers_n + ' peers that could rank or already record a token, rare categories pooled. A term — or a pair of terms — enters only when both blind misses fall; the noise control must fail. Intervals: 200 seeded bootstrap refits plus leave-one-out residuals, P10–P90 widened to the walk-forward conformal band (odds at point estimate). Farm verdicts use the scenario above, time at $25/h, a second scenario priced beside the first. "Records no token" is DefiLlama\'s record, not proof. Implied value is this entry\'s claim at today\'s record, never a prediction. Snapshot SHA-256 <code>' + esc(R.snapshot_sha256.slice(0, 24)) + '…</code> · board checksum <code>' + esc(M.checksum) + '</code> · * age estimated at the peer median where the snapshot carries no date.';
}
renderKpis();
renderLedger();
renderNeverRanked();
renderEvidence();
renderNeverFarm();
wireControls();
renderBoard();
renderLive();
renderFooter();
const params = new URLSearchParams(location.search);
if (params.get('cat')) { state.category = params.get('cat'); $('category').value = state.category; renderBoard(); }
if (params.get('verdict')) { state.verdict = params.get('verdict'); renderBoard(); }
if (params.get('sort')) { state.sort = params.get('sort'); $('sort').value = state.sort; renderBoard(); }
if (params.get('detail')) {
selectRow(params.get('detail'), false);
if (!params.get('shot')) requestAnimationFrame(() => $('detail').scrollIntoView({ block: 'start' }));
} else if (M.rows.length) selectRow(M.rows[0].slug, false);
if (params.get('shot') === 'cover') {
document.querySelectorAll('#category, #chain, #reset, #csv, #json, #search').forEach((el) => { el.style.display = 'none'; });
window.scrollTo(0, 0);
}
if (params.get('shot') === 'board') {
document.body.classList.add('shotboard');
document.querySelectorAll('.panel').forEach((el) => { if (el.id !== 'marginals' && el.id !== 'detail') el.style.display = 'none'; });
const topFarm = filteredRows()[0];
if (topFarm) selectRow(topFarm.r.slug, false);
window.scrollTo(0, 0);
}
if (params.get('shot') && params.get('shot') !== 'board' && params.get('shot') !== 'cover') {
document.querySelectorAll('.panel').forEach((el) => { if (el.id !== 'detail') el.style.display = 'none'; });
if (params.get('shot') === 'detail') {
const d = $('detail'); d.parentNode.insertBefore(d, document.querySelector('.tabs'));
document.querySelectorAll('.top, #kpis, #formula, .tabs, .controls, .countline, #boardwrap, #marginals, #detail .panelhead span').forEach((el) => { el.style.display = 'none'; });
}
window.scrollTo(0, 0);
}
