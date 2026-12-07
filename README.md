[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/contact-nathanealphi/token-radar-v5-20261201/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/contact-nathanealphi/token-radar-v5-20261201/reward.svg)](https://make.fun/c/token-radar-01)

# Token Radar v6 — ledger-ladder-6

A token launch radar for make.fun's `token-radar-01` bounty. It reads the sealed snapshot
of 758 DefiLlama protocols, ranks the 198 that record no token yet by implied value, and
hands in a static dashboard with a costed farm plan for each. Every one of the 758
protocols is accounted for in exactly one ledger lane, and the dashboard refits the same
model in the browser and checks its board checksum against `main.ts`.

## The model

**Implied value = launch value × launch odds.** Each half is a ladder: terms are offered
one at a time and a term is kept only if it lowers the held-out miss in **both** blind
tests — leave-one-out and walk-forward (the older 60% by listing date price the newer
40%). A slug-noise control is offered last and must fail. Terms that fail are printed on
the dashboard, not used.

**1. Launch value** (Huber-robust regression of log market cap, on the 93 protocols whose
token trades with a usable cap and that are not a wrapped, staked, bridged or exchange
product; a staking-named product is set aside only when it records no token of its own —
a staking protocol whose own token trades is a priced comparable like any other):

| Term offered | Leave-one-out | Walk-forward | Verdict |
| --- | --- | --- | --- |
| flat cap/TVL multiple | ×4.61 | ×4.71 | baseline |
| + size curve, ln TVL | ×3.60 | ×2.01 | **kept** |
| + category effect, shrunk | ×3.47 | ×2.55 | tested, not kept |
| + 7-day TVL growth | ×3.64 | ×2.07 | tested, not kept |
| + years listed, ln | ×3.68 | ×3.60 | tested, not kept |
| + chain count, ln | ×3.34 | ×3.17 | tested, not kept |
| + control: slug noise | ×3.77 | ×2.19 | tested, not kept |

Fitted: $13.7M at $100M TVL, slope 0.41, R² 0.100 — the curve explains little and the
dashboard says so; the median miss is ×3.60 against ×4.61 for the flat multiple.

**2. Launch odds** (logistic model on the 645 dated peers, 327 of which record a token;
ten-fold by slug hash plus walk-forward, Brier score; the category share is shrunk
toward the global rate with a prior of 40 peers):

| Term offered | Ten-fold | Walk-forward | Verdict |
| --- | --- | --- | --- |
| base rate of peers | 0.2505 | 0.3136 | baseline |
| + years listed | 0.2171 | 0.2212 | **kept** |
| + category token share, shrunk | 0.2013 | 0.2096 | **kept** |
| + size, ln TVL | 0.2006 | 0.2060 | **kept** |
| + 7-day TVL growth | 0.2000 | 0.2023 | **kept** |
| + chain count, ln | 0.2004 | 0.2018 | tested, not kept |
| + control: slug noise | 0.2002 | 0.2025 | tested, not kept |

Ten-fold AUC 0.760, calibration mean gap 0.039 across deciles. A row's odds are the
share of peers like it that record a token within two more years, given none so far —
(s(age+2) − s(age)) / (1 − s(age)) — a resemblance score from the peers' record, never
a forecast that a token will launch. The board's odds run from 2% to 66%, median 42%.
Growth and age fail to price a token better, so the value model leaves them out; they
enter through the odds.

**Ranges.** Value bands are 200 seeded bootstrap refits plus leave-one-out residuals,
with the P10–P90 widened to the conformal band of the walk-forward residuals
(corrected-rank offsets −1.78 / +3.41 in log terms); rank ranges are the refits'
P10–P90 ranks. Out of sample, 48% (leave-one-out) and 55% (walk-forward) of real caps
land inside the printed P25–P75 band (stated 50%), and 77% / 83% inside P10–P90
(stated 80%; the walk-forward figure is leave-one-out conformal coverage, 24 of 29).

**Farm verdicts.** One stated scenario: a $5,000 ticket held 12 weeks, a drop pool of
7% of implied value shared by TVL with the first $50M weighted at full share — points
pools weight the first $50M at full share; the dashboard detail shows the pure
pro-rata slice as a sensitivity. Net is the slice minus gas; FARM beats $25/hour of
your time, MARGINAL nets something after fees, SKIP loses money. On this snapshot:
13 farm, 91 marginal, 94 skip — the best is SyncSwap at $35.96/hour, and three of the
top eleven rows farm. Each plan is 9 steps with a cost and a time on every step; the
dashboard recomputes verdicts live for $1k/$25k tickets, 3.5%/14% drop shares and
4–52 week horizons.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Node 22, standard library only. The program is deterministic: two runs write identical
bytes (board checksum `13cdc78b` on this snapshot). It writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json` to the output directory.

## Honesty notes

- "Records no token" is DefiLlama's record, not proof a protocol has none.
- Implied value is this entry's claim if a launch happened at today's record; it does
  not predict whether or when a token is issued.
- The value curve's R² is 0.100 and its median miss is ×3.60: the intervals are wide
  because the market is noisy, and the dashboard prints the miss next to every claim.
- Odds are cross-sectional resemblance, clamped to 2–98%; undated protocols use the
  peer median age and are flagged with `*`.
