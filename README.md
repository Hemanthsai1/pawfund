# PawFund: ML-powered fundraising for PetFinder.my, shelters and rescuers

PawFund turns PetFinder.my listings into targeted fundraising. It works out **which animals need money most, how much they need, how to fix their listings, and how to ask donors**. It's two static files that run in the browser, so it costs about **RM 0/month** to run.

## Models

| # | Model | Data | Result | Used for |
|---|-------|------|--------|----------|
| 1 | Adoption risk (logistic regression, 325 features) | 14,993 real PetFinder.my listings | **AUC 0.772** on held-out listings | Risk tier, explanations, listing fixes |
| 2 | Days in care (ridge regression) | Same | Mean error 45 days* | Care cost to adoption (RM) |
| 3 | Donor response (logistic regression) | 40k **simulated** sessions | AUC 0.77 | Ask amount with the highest expected RM per visitor |
| 4 | Thompson-sampling learner | Prior from model 3, then live outcomes | n/a | Appeal style per channel; corrects model 3 over time |
| 5 | Pool allocator | Models 1 and 2 | n/a | Splits general donations by risk × √(unmet need per animal) |

\* The real data records adoption speed as ranges, not days.

### What was tested (adoption-risk AUC, same splits)

| Features | AUC |
|---|---|
| 14 basic listing fields | 0.718 |
| + state, deworming, breed purity, colours, name, rescuer history | 0.754 |
| + 300 most common description words | **0.763–0.772** |
| + Google NLP sentiment (paid API) | no gain, so not used |
| Pawpularity photo tags (separate model) | no better than guessing the average, so not used |

## Run

```
python train.py        # trains on data/petfinder-ai-fur-good/, writes models.json + web/models.js
python score.py        # scores the 3,972 real test listings -> scored_listings.csv, web/sample_pets.js (contacts redacted)
python -m http.server 8765 -d web     # open http://localhost:8765
```

Needs Python 3 with numpy and pandas.

## Tests and safety

- `node tests/engine.test.js`: 13 tests covering edge cases (empty, junk and hostile input; fully funded pets), the abuse guard (receipts, replays, bots, rate limits) and fund allocation.
- Notebook §12 simulates a bot attack on the learner: with the guard off, donations fall from 251 to 169; with it on, they recover to 263.
- Sample listings shipped with the demo have phone numbers, emails and messaging handles removed.

## Money flow and cost

The donor pays through PetFinder.my's gateway (FPX, card or e-wallet). The money goes to the pet's care fund, held by the shelter or rescuer. The PawFund platform fee is RM 0. In the demo, the checkout is **simulated** (no money moves).

Per 1,000 monthly users (notebook §13): **RM 505–2,021 raised** at 0.25–1% conversion, against **about RM 0.07 for hosting and inference** (RM 0 on free static hosting). The gateway charges about RM 1 per donation.

## Live demo

GitHub Pages serves `web/`; `.github/workflows/pages.yml` runs the tests and then deploys.

## Integrate

See **[INTEGRATION.md](INTEGRATION.md)**: a widget in a few lines of code, a JavaScript API, events, nightly batch scoring and the retraining loop.

## Limitations
- The donor-response model is simulated, because no donation records exist in the data. The learner and the logging plan in INTEGRATION.md replace it with real behaviour.
- RM care costs are estimates and should be set to real shelter figures.
- Model 1 finds associations, not causes. For example, sterilised pets wait longer mainly because they tend to be older.
