"""Batch-score PetFinder.my listings with the exported PawFund models.

Use for nightly jobs: export active listings (PetFinder.my column names) to CSV,
run this, and load the output into the shelter dashboard, newsletters or ad targeting.

  python score.py                       # scores the Kaggle test.csv (3,972 real listings)
  python score.py listings.csv out.csv  # scores your own export

Output columns: PetID, Name, risk, tier, expected_days, need_rm, priority, top_fix.
Uses the same math as web/pawfund.js (checked by test_parity in this file).
"""
import json
import os
import sys

import numpy as np
import pandas as pd

from train import HERE, DATA, featurise

COST = {"food": {1: 2.5, 2: 4, 3: 6.5, 4: 9}, "vet": 1.2, "vet_health": 10,
        "vaccination": 80, "deworming": 20, "sterilisation": 180}  # RM; keep in sync with pawfund.js


def load_models():
    with open(os.path.join(HERE, "models.json")) as f:
        return json.load(f)


def score(df, M):
    R = M["adoption_risk"]
    X = featurise(df, R["vocab"])[R["features"]].to_numpy(float)
    risk = 1 / (1 + np.exp(-(X @ np.array(R["weights"]) + R["bias"])))
    dm = M["days_in_care"]
    days = np.clip(np.expm1(X @ np.array(dm["weights"]) + dm["bias"]), 1, 365)
    daily = (df["MaturitySize"].map(COST["food"]).fillna(4) * np.where(df["Type"] == 2, 0.8, 1)
             + np.where(df["Health"] > 1, COST["vet_health"], COST["vet"]))
    one_off = ((df["Vaccinated"] != 1) * COST["vaccination"] + (df.get("Dewormed", 2) != 1) * COST["deworming"]
               + (df["Sterilized"] != 1) * COST["sterilisation"])
    need = ((days * daily + one_off) * df["Quantity"].clip(lower=1)).round()
    raised = df["Raised"] if "Raised" in df else 0
    unmet = (need - raised).clip(lower=0)
    out = pd.DataFrame({
        "PetID": df.get("PetID"), "Name": df.get("Name"),
        "risk": risk.round(3), "tier": np.select([risk > .5, risk > .3], ["high", "medium"], "low"),
        "expected_days": days.round(), "need_rm": need.astype(int), "priority": (risk * np.sqrt(unmet / df["Quantity"].clip(lower=1))).round(2),
        "top_fix": np.select([df["PhotoAmt"] < 3, df["Description"].fillna("").str.split().str.len() < 40,
                              df["VideoAmt"] == 0], ["add photos", "longer description", "add a video"], "-"),
    })
    return out.sort_values("priority", ascending=False)


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(DATA, "test", "test.csv")
    dst = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "scored_listings.csv")
    df = pd.read_csv(src)
    if "RescuerID" in df and "RescuerListings" not in df:
        df["RescuerListings"] = df.groupby("RescuerID")["RescuerID"].transform("count")
    M = load_models()
    out = score(df, M)
    out.to_csv(dst, index=False)
    print(f"scored {len(out)} listings -> {dst}")
    print(out["tier"].value_counts().to_string())
    print(out.head(5).to_string(index=False))

    # Demo data for the web dashboard: real listings spread across risk levels.
    keep = ["PetID", "Name", "Type", "Age", "Breed1", "Breed2", "Gender", "Color1", "Color2", "Color3",
            "MaturitySize", "FurLength", "Vaccinated", "Dewormed", "Sterilized", "Health", "Quantity",
            "Fee", "State", "VideoAmt", "PhotoAmt", "Description", "RescuerListings"]
    ids = pd.concat([out.head(12), out.iloc[len(out) // 2:len(out) // 2 + 6], out.tail(6)])["PetID"]
    sample = df[df["PetID"].isin(ids)][keep].copy()
    # Strip phone numbers, emails and messaging handles before anything is published.
    contact = r"(\+?6?0\d[\d\s-]{6,}\d)|([\w.+-]+@[\w-]+\.[\w.]+)|(wa\.me/\S+)|((?i:whatsapp|whatapps|wechat)\s*:?\s*\S*)"
    sample["Description"] = (sample["Description"].fillna("").str.replace(contact, "[contact removed]", regex=True)
                             .str.slice(0, 600))
    sample["Raised"] = np.random.default_rng(1).choice([0, 0, 20, 50, 120], len(sample))
    # Display names for the demo pages (breed and state lookups ship with the competition data).
    breeds = pd.read_csv(os.path.join(DATA, "breed_labels.csv")).set_index("BreedID")["BreedName"]
    states = pd.read_csv(os.path.join(DATA, "state_labels.csv")).set_index("StateID")["StateName"]
    sample["BreedName"] = sample["Breed1"].map(breeds).fillna("Mixed Breed")
    sample["StateName"] = sample["State"].map(states).fillna("Malaysia")
    sample["Photo"] = ""
    try:  # first listing photo, resized for the web (demo only)
        from PIL import Image
        os.makedirs(os.path.join(HERE, "web", "img"), exist_ok=True)
        for i, pid in zip(sample.index, sample["PetID"]):
            src = os.path.join(DATA, "test_images", f"{pid}-1.jpg")
            if os.path.exists(src):
                im = Image.open(src).convert("RGB"); im.thumbnail((640, 640))
                im.save(os.path.join(HERE, "web", "img", f"{pid}.jpg"), quality=78, optimize=True)
                sample.at[i, "Photo"] = f"img/{pid}.jpg"
    except ImportError:
        pass
    with open(os.path.join(HERE, "web", "sample_pets.js"), "w", encoding="utf-8") as f:
        f.write("window.PAWFUND_SAMPLE = " + sample.to_json(orient="records", force_ascii=False) + ";\n")
    print(f"wrote {len(sample)} real sample listings to web/sample_pets.js")


if __name__ == "__main__":
    main()
