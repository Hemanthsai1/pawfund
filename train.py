"""PawFund model training pipeline (v2).

Models (numpy only; exported as small JSON that runs in any browser or in Python):
  1. adoption_risk   - logistic regression: P(pet NOT adopted within 100 days),
                       on PetFinder.my listing fields + 300 description words.
  2. days_in_care    - ridge regression on log days, same features -> funding need.
  3. donor_response  - logistic regression on simulated donation sessions (RM asks).

Feature choice was tested (see README): free listing fields and description words
raise AUC 0.718 -> ~0.76; Google NLP sentiment (paid API) added nothing, so it is
not used. Everything the models need is already stored in PetFinder.my's database.
"""
import json
import os
import re
from collections import Counter

import numpy as np
import pandas as pd

RNG = np.random.default_rng(42)
HERE = os.path.dirname(os.path.abspath(__file__))
# Competition data is not in the repo. Looks in ./data, then ../pawfund-data, or set PAWFUND_DATA.
_ROOT = os.environ.get("PAWFUND_DATA") or next(
    (r for r in (os.path.join(HERE, "data"), os.path.join(HERE, "..", "pawfund-data"))
     if os.path.isdir(os.path.join(r, "petfinder-ai-fur-good"))), os.path.join(HERE, "data"))
DATA = os.path.join(_ROOT, "petfinder-ai-fur-good", "petfinder-adoption-prediction")
N_WORDS = 300
STATES = {41326: "selangor", 41401: "kl", 41327: "penang", 41336: "johor", 41330: "perak"}

CORE = ["is_cat", "age_months_log", "age_baby", "is_mixed_breed", "pure_breed", "is_female",
        "size", "fur_length", "vaccinated", "dewormed", "sterilized", "health_issue",
        "fee_log", "photos_log", "has_video", "desc_words_log", "quantity_gt1", "n_colors",
        "has_name", "rescuer_listings_log"] + [f"state_{s}" for s in STATES.values()]
LABELS = {
    "is_cat": "Cat", "age_months_log": "Age", "age_baby": "Baby (3 months or under)",
    "is_mixed_breed": "Mixed breed", "pure_breed": "Pure breed", "is_female": "Female",
    "size": "Size", "fur_length": "Fur length", "vaccinated": "Vaccinated",
    "dewormed": "Dewormed", "sterilized": "Sterilised", "health_issue": "Health condition",
    "fee_log": "Adoption fee", "photos_log": "Photos", "has_video": "Video",
    "desc_words_log": "Description length", "quantity_gt1": "Listed as a group",
    "n_colors": "Number of colours", "has_name": "Has a name",
    "rescuer_listings_log": "Rescuer's listing count",
    **{f"state_{s}": f"Located in {s.upper() if s == 'kl' else s.title()}" for s in STATES.values()},
}
TOKEN = re.compile(r"[a-z]{3,}")


# ---------------------------------------------------------------- features
def tokens(text):
    return set(TOKEN.findall(str(text or "").lower()))


def featurise(df, vocab=()):
    """PetFinder.my rows (native column codes) -> model features. Missing optional
    columns get neutral defaults so partial records still score."""
    g = lambda c, d: df[c] if c in df else pd.Series(d, index=df.index)
    desc = g("Description", "").fillna("").astype(str)
    breed2 = g("Breed2", 0)
    colors = sum((g(c, 0) > 0).astype(float) for c in ("Color1", "Color2", "Color3"))
    if "RescuerListings" in df:
        resc = df["RescuerListings"].astype(float)
    elif "RescuerID" in df:
        resc = df.groupby("RescuerID")["RescuerID"].transform("count").astype(float)
    else:
        resc = pd.Series(1.0, index=df.index)
    X = pd.DataFrame({
        "is_cat": (df["Type"] == 2).astype(float),
        "age_months_log": np.log1p(df["Age"].astype(float)),
        "age_baby": (df["Age"] <= 3).astype(float),
        "is_mixed_breed": (df["Breed1"] == 307).astype(float),
        "pure_breed": ((df["Breed1"] != 307) & ((breed2 == 0) | (breed2 == df["Breed1"]))).astype(float),
        "is_female": (df["Gender"] == 2).astype(float),
        "size": df["MaturitySize"].astype(float),
        "fur_length": df["FurLength"].astype(float),
        "vaccinated": (df["Vaccinated"] == 1).astype(float),
        "dewormed": (g("Dewormed", 2) == 1).astype(float),
        "sterilized": (df["Sterilized"] == 1).astype(float),
        "health_issue": (df["Health"] > 1).astype(float),
        "fee_log": np.log1p(df["Fee"].astype(float)),
        "photos_log": np.log1p(df["PhotoAmt"].astype(float)),
        "has_video": (df["VideoAmt"] > 0).astype(float),
        "desc_words_log": np.log1p(desc.str.split().str.len().fillna(0)),
        "quantity_gt1": (df["Quantity"] > 1).astype(float),
        "n_colors": colors.astype(float),
        "has_name": g("Name", "").fillna("").astype(str).str.len().gt(2).astype(float),
        "rescuer_listings_log": np.log1p(resc),
    })
    for sid, s in STATES.items():
        X[f"state_{s}"] = (g("State", 0) == sid).astype(float)
    if len(vocab):
        idx = {w: j for j, w in enumerate(vocab)}
        M = np.zeros((len(df), len(vocab)))
        for i, text in enumerate(desc.str.lower().values):
            for w in set(TOKEN.findall(text)):
                j = idx.get(w)
                if j is not None:
                    M[i, j] = 1.0
        X = pd.concat([X, pd.DataFrame(M, columns=[f"w_{w}" for w in vocab], index=df.index)], axis=1)
    return X


def build_vocab(desc):
    cnt = Counter(w for t in desc.apply(tokens) for w in t)
    return [w for w, c in cnt.most_common(N_WORDS)]


# ---------------------------------------------------------------- data
def synth_petfinder(n=15000):
    """Fallback only: synthetic rows in PetFinder.my format if the real data is absent."""
    df = pd.DataFrame({
        "Type": RNG.choice([1, 2], n, p=[.54, .46]),
        "Age": np.clip(RNG.gamma(1.0, 10.0, n).round(), 1, 180).astype(int),
        "Breed1": RNG.choice([307, 266, 265, 179, 299], n, p=[.45, .25, .1, .1, .1]),
        "Gender": RNG.choice([1, 2, 3], n, p=[.37, .48, .15]),
        "MaturitySize": RNG.choice([1, 2, 3, 4], n, p=[.22, .68, .09, .01]),
        "FurLength": RNG.choice([1, 2, 3], n, p=[.59, .35, .06]),
        "Vaccinated": RNG.choice([1, 2, 3], n, p=[.39, .48, .13]),
        "Sterilized": RNG.choice([1, 2, 3], n, p=[.21, .67, .12]),
        "Health": RNG.choice([1, 2, 3], n, p=[.96, .035, .005]),
        "Quantity": RNG.choice([1, 2, 3, 4], n, p=[.77, .1, .07, .06]),
        "Fee": np.where(RNG.random(n) < .85, 0, RNG.choice([50, 100, 200, 300], n)),
        "VideoAmt": (RNG.random(n) < .04).astype(int),
        "PhotoAmt": np.clip(RNG.poisson(3.9, n), 0, 30),
        "Description": "",
    })
    logit = (-2.4 + .55 * np.log1p(df.Age) + .55 * (df.Breed1 == 307) - .55 * np.log1p(df.PhotoAmt)
             + .45 * (df.Sterilized == 1) + .6 * (df.Health > 1) + RNG.normal(0, .6, n))
    df["AdoptionSpeed"] = np.where(RNG.random(n) < 1 / (1 + np.exp(-logit)), 4, RNG.integers(0, 4, n))
    return df, "synthetic (PetFinder.my schema)"


def load_pets():
    for path in (os.path.join(HERE, "data", "train.csv"), os.path.join(DATA, "train", "train.csv")):
        if os.path.exists(path):
            return pd.read_csv(path), "PetFinder.my adoption data (train.csv)"
    return synth_petfinder()


# Real data only records AdoptionSpeed buckets: use a typical day count for each.
BUCKET_DAYS = {0: 0.5, 1: 4, 2: 19, 3: 60, 4: 150}


# ---------------------------------------------------------------- fitting
def standardise(X):
    mu, sd = X.mean(0), X.std(0)
    sd[sd == 0] = 1
    return (X - mu) / sd, mu, sd


def fit_logistic(X, y, l2=1.0, iters=25, lr=None, tol=1e-6):
    """L2-regularised logistic regression by Newton's method (IRLS).
    Minimises mean log-loss + l2/(2n)*||w||^2 (bias unpenalised); converges in ~6 steps.
    `lr` is accepted for backward compatibility and ignored."""
    n, d = X.shape
    Xb = np.empty((n, d + 1)); Xb[:, :d] = X; Xb[:, d] = 1.0
    beta = np.zeros(d + 1); beta[-1] = np.log(y.mean() / (1 - y.mean()))
    reg = np.full(d + 1, float(l2)); reg[-1] = 1e-9
    for _ in range(iters):
        p = 1 / (1 + np.exp(-(Xb @ beta)))
        g = Xb.T @ (p - y) + reg * beta
        Xw = Xb * np.sqrt(p * (1 - p))[:, None]
        H = Xw.T @ Xw
        H[np.diag_indices_from(H)] += reg
        step = np.linalg.solve(H, g)
        beta -= step
        if np.abs(step).max() < tol:
            break
    return beta[:-1], beta[-1]


def fit_ridge(X, y, l2=1.0):
    Xb = np.hstack([X, np.ones((len(X), 1))])
    reg = l2 * np.eye(Xb.shape[1]); reg[-1, -1] = 0
    beta = np.linalg.solve(Xb.T @ Xb + reg, Xb.T @ y)
    return beta[:-1], beta[-1]


def auc(y, s):
    order = np.argsort(s)
    ranks = np.empty(len(s)); ranks[order] = np.arange(1, len(s) + 1)
    pos = y == 1
    return (ranks[pos].sum() - pos.sum() * (pos.sum() + 1) / 2) / (pos.sum() * (~pos).sum())


def split(n, frac=0.8):
    idx = RNG.permutation(n)
    k = int(n * frac)
    return idx[:k], idx[k:]


def denormalise(w, b, mu, sd):
    """Fold the scaling into the weights so callers can use raw features."""
    w_raw = w / sd
    return w_raw, b - (w_raw * mu).sum()


# ---------------------------------------------------------------- donor data
APPEALS = ["urgent", "story", "milestone", "sponsor"]
CHANNELS = ["listing_page", "social_share", "email", "adoption_confirm"]
ASKS = [10, 20, 50, 100, 200]  # RM


def synth_donor_sessions(n=40000):
    """Simulated visitor sessions on pet pages. Patterns follow the charity-giving
    literature: urgency helps for at-risk animals, larger asks lower conversion,
    warm channels (email, post-adoption) convert better. Replace with real logs
    once PetFinder.my records donation outcomes."""
    risk = RNG.beta(2, 4, n)
    appeal = RNG.integers(0, 4, n)
    channel = RNG.integers(0, 4, n)
    ask = RNG.choice(ASKS, n)
    photos = RNG.poisson(3.5, n)
    a = np.log(ask / 4.5)  # in USD-equivalent terms
    logit = (-3.6 + np.array([-.1, .15, .05, -.2])[appeal] + np.array([0, -.3, .5, .9])[channel]
             + (appeal == 0) * risk * 1.6 + .35 * np.log1p(photos) - .2 * a - .16 * a ** 2 + .8 * risk)
    y = (RNG.random(n) < 1 / (1 + np.exp(-logit))).astype(float)
    return pd.DataFrame({"risk": risk, "appeal": appeal, "channel": channel,
                         "ask": ask, "photos": photos, "donated": y})


def donor_features(d):
    cols = {"risk": d["risk"], "log_ask": np.log(d["ask"]), "log_ask_sq": np.log(d["ask"]) ** 2,
            "photos_log": np.log1p(d["photos"])}
    for i, a in enumerate(APPEALS[1:], 1):
        cols[f"appeal_{a}"] = (d["appeal"] == i).astype(float)
    for i, c in enumerate(CHANNELS[1:], 1):
        cols[f"channel_{c}"] = (d["channel"] == i).astype(float)
    cols["urgent_x_risk"] = (d["appeal"] == 0) * d["risk"]
    return pd.DataFrame(cols)


# ---------------------------------------------------------------- main
def main():
    global RNG
    RNG = np.random.default_rng(42)   # same splits every run, whatever ran before
    pets, source = load_pets()
    desc = pets["Description"].fillna("")
    vocab = build_vocab(desc) if desc.str.len().sum() > 0 else []
    F = featurise(pets, vocab)
    feats = list(F.columns)
    X = F.to_numpy(float)
    y = (pets["AdoptionSpeed"] == 4).to_numpy(float)
    tr, te = split(len(X))
    Xs, mu, sd = standardise(X[tr])

    w, b = fit_logistic(Xs, y[tr], l2=30.0)
    risk_auc = auc(y[te], ((X[te] - mu) / sd) @ w + b)
    core_idx = [feats.index(f) for f in CORE]
    wc, bc = fit_logistic(Xs[:, core_idx], y[tr], l2=30.0)
    core_auc = auc(y[te], ((X[te][:, core_idx] - mu[core_idx]) / sd[core_idx]) @ wc + bc)
    w_raw, b_raw = denormalise(w, b, mu, sd)

    days = pets["AdoptionSpeed"].map(BUCKET_DAYS).to_numpy(float)
    wd, bd = fit_ridge(Xs, np.log1p(days[tr]), l2=50.0)
    mae_days = np.abs(np.expm1(((X[te] - mu) / sd) @ wd + bd) - days[te]).mean()
    wd_raw, bd_raw = denormalise(wd, bd, mu, sd)

    donors = synth_donor_sessions()
    D = donor_features(donors)
    dX, dy = D.to_numpy(float), donors["donated"].to_numpy()
    dtr, dte = split(len(dX))
    dXs, dmu, dsd = standardise(dX[dtr])
    dw, db = fit_logistic(dXs, dy[dtr])
    donor_auc = auc(dy[dte], ((dX[dte] - dmu) / dsd) @ dw + db)
    dw_raw, db_raw = denormalise(dw, db, dmu, dsd)

    words = sorted(zip(vocab, w_raw[len(CORE):]), key=lambda t: t[1])
    model = {
        "version": 2,
        "currency": "RM",
        "trained_on": source,
        "n_pets": int(len(pets)),
        "n_donor_sessions": int(len(donors)),
        "adoption_risk": {
            "features": feats, "labels": LABELS, "vocab": vocab,
            "weights": w_raw.round(5).tolist(), "bias": round(float(b_raw), 5),
            "means": mu.round(5).tolist(), "test_auc": round(float(risk_auc), 3),
            "test_auc_without_words": round(float(core_auc), 3),
            "base_rate": round(float(y.mean()), 3),
        },
        "days_in_care": {"weights": wd_raw.round(5).tolist(), "bias": round(float(bd_raw), 5),
                         "test_mae_days": round(float(mae_days), 1)},
        "donor_response": {"features": list(D.columns), "weights": dw_raw.round(5).tolist(),
                           "bias": round(float(db_raw), 5), "test_auc": round(float(donor_auc), 3),
                           "appeals": APPEALS, "channels": CHANNELS, "asks": ASKS},
    }
    js = json.dumps(model, separators=(",", ":"))
    with open(os.path.join(HERE, "models.json"), "w") as f:
        f.write(js)
    with open(os.path.join(HERE, "web", "models.js"), "w") as f:
        f.write("window.PAWFUND_MODELS = " + js + ";\n")
    print(f"data: {source}, {len(pets)} pets, {len(feats)} features ({len(vocab)} words)")
    print(f"adoption-risk AUC {risk_auc:.3f} (without words {core_auc:.3f}) | "
          f"days MAE {mae_days:.1f} | donor AUC {donor_auc:.3f}")
    print("words that lower risk:", [w for w, _ in words[:8]])
    print("words that raise risk:", [w for w, _ in words[-8:]])


if __name__ == "__main__":
    main()
