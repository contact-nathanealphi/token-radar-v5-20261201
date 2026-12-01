# Token Radar v5 — ledger-ladder-5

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

**1. Launch value** (Huber-robust regression of log market cap, on the 92 protocols whose
token trades with a usable cap and that are not a wrapped, staked, bridged or exchange
product):

| Term offered | Leave-one-out | Walk-forward | Verdict |
| --- | --- | --- | --- |
| flat cap/TVL multiple | ×4.65 | ×4.69 | baseline |
| + size curve, ln TVL | ×3.41 | ×2.26 | **kept** |
| + category effect, shrunk | ×3.41 | ×2.72 | tested, not kept |
| + 7-day TVL growth | ×3.49 | ×2.24 | tested, not kept |
| + years listed, ln | ×3.30 | ×2.77 | tested, not kept |
| + chain count, ln | ×3.23 | ×3.24 | tested, not kept |
| + control: slug noise | ×3.51 | ×2.33 | tested, not kept |

Fitted: $13.6M at $100M TVL, slope 0.42, R² 0.103 — the curve explains little and the
dashboard says so; the median miss is ×3.41 against ×4.65 for the flat multiple.

**2. Launch odds** (logistic model on the 645 dated peers, 327 of which record a token;
ten-fold by slug hash plus walk-forward, Brier score):

| Term offered | Ten-fold | Walk-forward | Verdict |
| --- | --- | --- | --- |
| base rate of peers | 0.251 | 0.314 | baseline |
| + years listed | 0.217 | 0.221 | **kept** |
| + category token share, shrunk | 0.204 | 0.210 | **kept** |
| + size, ln TVL | 0.203 | 0.206 | **kept** |
| + 7-day TVL growth | 0.202 | 0.202 | **kept** |
| + chain count, ln | 0.203 | 0.201 | tested, not kept |
| + control: slug noise | 0.203 | 0.202 | tested, not kept |

Ten-fold AUC 0.754, calibration mean gap 0.043 across deciles. A row's odds are the
share of peers like it that record a token within two more years, given none so far —
(s(age+2) − s(age)) / (1 − s(age)) — a resemblance score from the peers' record, never
a forecast that a token will launch. Growth and age fail to price a token better, so
the value model leaves them out; they enter through the odds.

**Ranges.** Value bands are 200 seeded bootstrap refits plus leave-one-out residuals;
rank ranges are the refits' P10–P90 ranks. Out of sample, 49% (leave-one-out) and 50%
(walk-forward) of real caps land inside the printed P25–P75 band (stated 50%), and 78%
/ 68% inside P10–P90 (stated 80%).

**Farm verdicts.** One stated scenario: a $5,000 ticket held 12 weeks, a drop pool of
7% of implied value shared pro-rata by TVL. Net is the slice minus gas; FARM beats
$25/hour of your time, MARGINAL nets something after fees, SKIP loses money. On this
snapshot: 7 farm, 78 marginal, 113 skip — the best farms are small, young pools where a
$5,000 deposit is a real share. Each plan is 9 steps with a cost and a time on every
step; the dashboard recomputes verdicts live for $1k/$25k tickets, 3.5%/14% drop shares
and 4–52 week horizons.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Node 22, standard library only. The program is deterministic: two runs write identical
bytes (board checksum `f3319ce4` on this snapshot). It writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json` to the output directory.

## Honesty notes

- "Records no token" is DefiLlama's record, not proof a protocol has none.
- Implied value is this entry's claim if a launch happened at today's record; it does
  not predict whether or when a token is issued.
- The value curve's R² is 0.103 and its median miss is ×3.41: the intervals are wide
  because the market is noisy, and the dashboard prints the miss next to every claim.
- Odds are cross-sectional resemblance, clamped to 2–98%; undated protocols use the
  peer median age and are flagged with `*`.
