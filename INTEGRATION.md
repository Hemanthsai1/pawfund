# Integrating PawFund with PetFinder.my

PawFund needs **no new data collection, no server and no paid API**. Every input is a field PetFinder.my already stores for each listing.

## 1. Files to host

| File | Size | What it is |
|---|---|---|
| `web/models.js` | ~15 KB | Trained model weights (regenerate with `python train.py`) |
| `web/pawfund.js` | ~15 KB | Scoring engine, donation widget, appeal learner, translations (en, ms) |

Put both on PetFinder.my's CDN. They work in any modern browser and in Android/iOS web views.

## 2. Input: a listing record

Pass the listing using PetFinder.my's own column names and codes:

```js
const pet = {
  PetID: "de9f5bbd3", Name: "Milo", Type: 1, Age: 30, Breed1: 307, Breed2: 0, Gender: 1,
  Color1: 1, Color2: 2, Color3: 0, MaturitySize: 2, FurLength: 1,
  Vaccinated: 1, Dewormed: 1, Sterilized: 2, Health: 1, Quantity: 1, Fee: 0,
  State: 41326, VideoAmt: 0, PhotoAmt: 3, Description: "Friendly boy rescued from…",
  RescuerListings: 4,   // optional: number of listings by this rescuer
  Raised: 120           // optional: RM already donated to this pet
};
```

Missing optional fields get neutral defaults, so partial records still score.

## 3. Pet page: donation widget

```html
<div id="pawfund"></div>
<script src="https://cdn.petfinder.my/pawfund/models.js"></script>
<script src="https://cdn.petfinder.my/pawfund/pawfund.js"></script>
<script>
  PawFund.configure({
    lang: 'ms',                                   // or 'en'
    donateUrl: 'https://www.petfinder.my/donate?pet={PetID}&amount={amount}',
    // or: onDonateClick: (info) => openYourPaymentModal(info)
  });
  const widget = PawFund.mount('#pawfund', pet, { channel: 'listing_page' });
  // After your server has verified the gateway's signed confirmation for this payment:
  //   widget.confirmDonation(transactionId);   // each receipt id is counted once
</script>
```

The widget picks the appeal style and the ask amount, writes the message, and shows the progress bar toward the pet's care cost.

**Channels:** `listing_page`, `social_share`, `email`, `adoption_confirm`. Each channel learns separately.

## 4. Events (for analytics)

```js
addEventListener('pawfund:impression',  e => analytics.track('pf_impression', e.detail));
addEventListener('pawfund:donate_click', e => analytics.track('pf_click', e.detail));   // detail.ref = impression id
addEventListener('pawfund:rejected',     e => analytics.track('pf_abuse', e.detail));   // guard rejections
```

## 5. Shelter/rescuer tools (JavaScript API)

| Call | Returns |
|---|---|
| `PawFund.assess(pet)` | `risk` (0–1), `tier`, `days`, `need` (RM), `unmet`, `priority`, `drivers` (why) |
| `PawFund.fixes(pet)` | Listing improvements, each with its predicted drop in risk |
| `PawFund.recommend(pet, channel)` | Appeal style, ask amount, ready-to-use message, fixes |
| `PawFund.allocate(pets, rm)` | How to split a general fund across pets |

Show `fixes()` on the rescuer's "edit listing" screen. It is the cheapest way to get pets adopted faster.

## 6. Nightly batch scoring (Python)

```
python score.py active_listings.csv scored.csv
```

Export active listings with the columns above. The output has `PetID, risk, tier, expected_days, need_rm, priority, top_fix`, sorted by priority. Use it for:
- a "Pets who need you most" homepage strip or newsletter;
- emailing rescuers whose listings would gain most from a fix;
- choosing which pets to feature in paid social posts.

The Python and browser scores are identical (checked on sample listings).

## 7. Settings to agree with PetFinder.my

- **Care costs (RM):** `PawFund.configure({ dailyFood: {1:2.5, 2:4, 3:6.5, 4:9}, dailyVet: 1.2, dailyVetHealthIssue: 10, oneOff: {vaccination:80, deworming:20, sterilisation:180} })`. The same numbers are in `COST` in `score.py`. These defaults are estimates and should be replaced with real shelter costs.
- **Ask amounts:** `ASKS` in `train.py` (default RM 10, 20, 50, 100, 200).

## 8. Keeping the models current

1. **Monthly:** export listings with their final `AdoptionSpeed` to `data/train.csv` and run `python train.py`. This takes under a minute. Then redeploy `models.js`.
2. **Donation logs:** once donations flow, log `(PetID, channel, appeal, ask, donated)` per impression. Replacing `synth_donor_sessions()` in `train.py` with those logs turns the donor model from simulated into real.
3. **Learner state** is kept in each visitor's browser by default. To learn across all visitors, pass `storage` with a shared key-value store, for example `PawFund.configure({ storage: yourSharedStore })` with `getItem`/`setItem` methods.

## Payment flow

1. The donor clicks **Donate** in the widget, which fires `onDonateClick({ PetID, amount, appeal, channel, ref })`. `PetID` is `'general'` when the pet is already fully funded.
2. PetFinder.my opens its existing payment gateway (FPX online banking, card or e-wallet), passing `ref` as the order reference.
3. The gateway sends a signed confirmation to PetFinder.my's server. Only after verifying it does the page call `widget.confirmDonation(transactionId)`.
4. The money (minus the gateway fee) goes to the pet's care fund, held by the listing's shelter or rescuer and paid out monthly. The PawFund platform fee is RM 0.

In the public demo, steps 2–3 are **simulated**: a clearly labelled mock checkout creates a `SIM-…` receipt, and no money moves.

## Abuse protection (built in)

| Threat | Protection |
|---|---|
| Bots or competitors faking "no donation" visits to steer the learner | Only counted after 4+ s on the page **and** a real interaction; automated browsers ignored; at most 30 outcomes per browser per day |
| Faked or replayed successes | A success needs a receipt id; each id counts once (verify it server-side in production) |
| Click-spamming the donate button | 3 s cooldown; amounts limited to RM 5–5,000 |
| Bad or hostile listing data | All fields clamped to valid ranges; text length-limited; output HTML-escaped |

Adjust with `PawFund.configure({ guard: { minDwellMs, maxOutcomesPerDay, ... } })`. Tests: `node tests/engine.test.js`.

For learning shared across all visitors, send outcomes to a small serverless endpoint that applies the same rules and accepts successes only from verified gateway confirmations.

## Privacy

PawFund reads only listing data and stores only per-appeal counts. It does not collect personal data about donors.
