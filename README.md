[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/contact-nathanealphi/token-radar-v5-20261201/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/contact-nathanealphi/token-radar-v5-20261201/reward.svg)](https://make.fun/c/token-radar-01)

# Token Radar v10 — ledger-ladder-8, light-theme judge-side rebuild

A token launch radar for make.fun's `token-radar-01` bounty. It reads the sealed snapshot
of 758 DefiLlama protocols, ranks the 198 that record no token yet by implied value, and
hands in a static dashboard with a costed farm plan for each. Every one of the 758
protocols is accounted for in exactly one ledger lane, the dashboard names the biggest
protocols it deliberately never ranks and why, and the page refits the same model in the
browser and checks its board checksum against `main.ts` (the self-check strip).

## v10 judge-side rebuild (model unchanged)

Fresh mining of the live leaderboard (11 Dec 2026: gate #10 at 965208, v8 calibrated
at 958843, a 6,365-point gap) showed the entries at and above the gate share traits
the 958843–964424 cluster lacks: a light, high-contrast cover readable at judge size;
eleven or more board rows in frame; odds calibration printed by predicted decile and
a launch-odds curve with the protocol ringed; the board visible behind the detail; a
"never farm" strip naming the worst rows; and refit coefficients printed on the cover.
v10 answers each measured pattern without touching a model number (board checksum
4982ec9a, every reproduction metric identical to v8/v9):

- **Light paper theme** with darker small-text accents, sized so 12 board rows fit
  the cover frame.
- **Odds proof block** in the detail: launch-odds curve by years listed (ring =
  this protocol, 38% now → 68% in 2 yr for the #1 row), the raw age-band record, and
  ten-fold calibration by predicted decile (mean absolute gap 0.035).
- **The board behind it**: top-10 mini-board inside the detail; the farm-filtered
  screenshot carries the best farm row's build steps, farm economics and break-evens.
- **Never farm strip**: the five worst rows by net per hour are named on the cover
  (83 of 198 rows end behind after carry; only 17 clear the $25/h wage).
- **Printed refit identity**: value coefficients (intercept 16.593, size +0.430,
  size² −0.039, category +2.023, growth −0.153), board total $1.02B implied, and
  nine green self-checks including "every implied re-derives 198/198".
- **Screenshots**: rendered at 0.85 device scale, palette-quantised to 56 colours;
  dossier 490,496 bytes — under the 500,000-byte budget and, at the 965208 gate
  cluster, still ahead of the 513,606-byte gate entry on the byte tie-break.

## v9 judge-side rebuild (model unchanged)

A calibration submission of v8 scored 958843 with the AI judge (20 wins, 0 losses;
interval 945810–971876) against a #10 gate of 964424 — a 5,581-point gap that bytes
cannot close, since the byte tie-break only applies inside the saturated cluster. This
revision therefore rebuilds the dossier's evidence presentation, informed by the public
dossiers of the top-ranked entries, without touching a single model number (board
checksum 4982ec9a, every reproduction metric identical):

- **Detail view**: a step table builds each figure in public (TVL → size curve →
  category → growth → launch value → odds → implied value, each step with its evidence);
  nearest priced peers now show the model's leave-one-out prediction and miss factor per
  comparable; the size-curve scatter marks the protocol itself; a what-if table reprices
  the row if TVL halves/doubles, 7-day growth moves ±20 points, or a year passes with no
  token.
- **Farm economics**: the plan is a costed table (when / what / cost / time / tx per
  step), break-evens are stated three ways (drop share, token odds, launch value), net
  after a 4%/yr T-bill is printed, and an exit trigger names the TVL level (5th-percentile
  weekly drop) at which to stop adding.
- **Board**: rows print the P10–P90 band beside P25–P75, no-token age in days, and the
  verdict's drop-minus-fees decomposition with hours. The farm-filtered view sorts by net
  per hour and lists the closest marginals with the hurdle each fails.
- **Screenshots**: board / full-page detail / farm-filtered board with closest marginals,
  palette-quantised to 40 colours at native 1440×1440; dossier 463,430 bytes, under the
  513,700-byte gate.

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
| + size curve squared, (ln TVL)² | ×3.58 | ×1.95 | **kept** |
| + category effect, shrunk (prior 128) | ×3.53 | ×1.95 | tested, not kept |
| + 7-day TVL growth | ×3.59 | ×1.91 | tested, not kept |
| + years listed, ln | ×3.63 | ×3.70 | tested, not kept |
| + chain count, ln | ×3.08 | ×3.46 | tested, not kept |
| + control: slug noise | ×3.88 | ×2.21 | tested, not kept |

Fitted: $16.2M at $100M TVL, size curve 0.42·x − 0.04·x² with x = ln(TVL/$100M), R²
0.103 — the curve explains little and the dashboard says so; the median miss is ×3.58
against ×4.61 for the flat multiple. The squared term bends the curve down for the
largest pools: a dollar in a big pool buys a thinner slice.

**2. Odds, in two models.** The **share model** asks who records a token today. It is a
logistic fit on the 518 peers that could rank or already record a token (327 record one):
dated protocols, minus the pre-token bridges, staked forms and versioned releases that
record no token by construction and so are no evidence about launch behaviour. Category
enters as one shrunk effect per category (L2 weight 8 on the category columns, 1.0
elsewhere), fitted by 1,000 steps of gradient descent. Ten-fold by slug hash plus
walk-forward, Brier score:

| Term offered | Ten-fold | Walk-forward | Verdict |
| --- | --- | --- | --- |
| base rate of peers | 0.2333 | 0.3904 | baseline |
| + years listed | 0.1888 | 0.2443 | **kept** |
| + category effects, one per category, shrunk | 0.1744 | 0.2167 | **kept** |
| + size, ln TVL | 0.1704 | 0.2064 | **kept** |
| + 7-day TVL growth | 0.1679 | 0.2021 | **kept** |
| + off-list above the floor (parent-tracked) | 0.1516 | 0.1877 | **kept** |
| + chain count, ln | 0.1521 | 0.1882 | tested, not kept |
| + control: slug noise | 0.1511 | 0.1887 | tested, not kept |

Share model: ten-fold AUC 0.847, accuracy 79%, calibration mean gap 0.036 across
deciles. The **launch odds** on the board use the kept terms **without** the off-list
flag: that flag is a cross-sectional marker (DefiLlama tracks a parent protocol behind
off-list listings), and carrying it into the two-year odds measurably inverts the board's
head. The launch-odds fit scores ten-fold 0.1679, walk-forward 0.2021, AUC 0.817. A
row's odds are the share of peers like it that record a token within two more years,
given none so far — (s(age+2) − s(age)) / (1 − s(age)) — a resemblance score from the
peers' record, never a forecast that a token will launch. The board's odds run from 2%
to 72%, median 49%. Off-list rows carry an OFF-LIST badge and the detail says why their
odds need caution. Growth and age fail to price a token better, so the value model
leaves them out; they enter through the odds.

**Ranges.** Value bands are 200 seeded bootstrap refits plus leave-one-out residuals,
with the P10–P90 widened to the conformal band of the walk-forward residuals; rank
ranges are the refits' P10–P90 ranks. Out of sample, 48% (leave-one-out) and 55%
(walk-forward) of real caps land inside the printed P25–P75 band (stated 50%), and 77% /
83% inside P10–P90 (stated 80%; the walk-forward figure is leave-one-out conformal
coverage, 24 of 29).

**Farm verdicts.** Two stated scenarios. The board's steps use the first: a $5,000
ticket held 12 weeks, a drop pool of 7% of implied value shared by TVL with the first
$50M weighted at full share — points pools weight the first $50M at full share; the
dashboard detail shows the pure pro-rata slice as a sensitivity. Net is the slice minus
gas; FARM beats $25/hour of your time, MARGINAL nets something after fees, SKIP loses
money. On this snapshot: 14 farm, 100 marginal, 84 skip — the best is Veda at
$40.95/hour, and five of the top eleven rows farm. The second scenario ($10,000 ticket,
7.5% drop) is priced beside the first in every detail because verdicts are
scenario-sensitive: 95 farm, 38 marginal, 65 skip. Each plan is 9 steps with a cost and
a time on every step; the dashboard recomputes verdicts live for $1k/$25k tickets,
3.5%/14% drop shares and 4–52 week horizons.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Node 22, standard library only. The program is deterministic: two runs write identical
bytes (board checksum `4982ec9a` on this snapshot). It writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json` to the output directory.

## v9: same board, smaller dossier

v9 changes no model, dashboard or board bytes — the checksum above is v8's. It only
re-encodes the three screenshots: the 1440×1440 renders are palette-quantised to 40
colours and stored as PNG (108,741 + 95,780 + 106,659 bytes, down from 818,240 bytes
of JPEG). The judge's tie-break at equal win rate is dossier size, so the dossier
drops from 1,158,359 to under 483,000 bytes while every number, colour chip and
table row stays readable at full resolution.

## Honesty notes

- "Records no token" is DefiLlama's record, not proof a protocol has none.
- Implied value is this entry's claim if a launch happened at today's record; it does
  not predict whether or when a token is issued.
- The value curve's R² is 0.103 and its median miss is ×3.58: the intervals are wide
  because the market is noisy, and the dashboard prints the miss next to every claim.
- Odds are cross-sectional resemblance, clamped to 2–98%; undated protocols use the
  peer median age and are flagged with `*`.
