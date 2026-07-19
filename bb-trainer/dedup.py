#!/usr/bin/env python3
"""Perceptual dedup gate: cluster near-duplicates, drive a leak-free split.

Exact-byte dedup (seen.txt, sha1) is blind to re-encodes/resizes and to the same
car shot from another angle. Two detectors with complementary error profiles:
  dHash   -> high precision, catches re-encode/resize (identical frame)
  MobileNet cosine -> high recall, catches cross-angle/crop of the same scene
Near-dup pairs from either are unioned into clusters. For a POSE model, a cluster
is NOT garbage to delete (different angles = different corner geometry = signal);
the only harm is a cluster straddling the train/val split and inflating val. So we
write clusters.json (stem -> cluster representative) and dataset.py splits on the
representative, keeping every cluster wholly on one side. Reports old-vs-new leaks
and renders a review montage of multi-member clusters. Exact-identical frames are
reported as delete candidates (zero info lost by dropping one).

env: CNN_SIM (cosine to merge, default 0.93), HAMMING (dhash dist to merge, 6),
     VAL_FRAC (0.3), USE_CNN (1), WRITE (0 -> set 1 to write clusters.json),
     REVIEW (path for montage, default dedup-review.png), DEVICE (cpu),
     CONFIRM_CNN (0 -> CNN pairs are advisory only; 1 -> also pin them in the split)

CNN cosine cannot separate a true near-dup from same-category by threshold alone
(a different-car false positive can outscore a real cross-angle pair), so dHash
clusters are pinned automatically while CNN pairs are shown in the montage for the
human to confirm; set CONFIRM_CNN=1 to fold them into the split too.
"""
import os, glob, json, hashlib
import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(__file__), "dataset")
IMG_DIR = os.path.join(ROOT, "images")
LBL_DIR = os.path.join(ROOT, "labels")
CNN_SIM = float(os.environ.get("CNN_SIM", 0.93))
HAMMING = int(os.environ.get("HAMMING", 6))
VAL_FRAC = float(os.environ.get("VAL_FRAC", 0.3))
USE_CNN = os.environ.get("USE_CNN", "1") != "0"
CONFIRM_CNN = os.environ.get("CONFIRM_CNN", "0") == "1"
WRITE = os.environ.get("WRITE", "0") == "1"
REVIEW = os.environ.get("REVIEW", os.path.join(os.path.dirname(__file__), "dedup-review.png"))
DEVICE = os.environ.get("DEVICE", "cpu")
EXTS = (".jpg", ".jpeg", ".png", ".webp")


def _in_val(key):
    h = int(hashlib.md5(key.encode()).hexdigest()[:8], 16)
    return (h % 1000) < VAL_FRAC * 1000


def dhash(path, hw=8):
    a = np.asarray(Image.open(path).convert("L").resize((hw + 1, hw)), dtype=np.int16)
    bits = (a[:, 1:] > a[:, :-1]).flatten()
    v = 0
    for b in bits:
        v = (v << 1) | int(b)
    return v


def cnn_embeddings(paths):
    import torch
    from torchvision.models import mobilenet_v3_small, MobileNet_V3_Small_Weights
    w = MobileNet_V3_Small_Weights.DEFAULT
    net = mobilenet_v3_small(weights=w)
    net.classifier = torch.nn.Identity()   # -> 576-d pooled feature
    net.eval().to(DEVICE)
    prep = w.transforms()
    embs = []
    with torch.no_grad():
        for i in range(0, len(paths), 32):
            batch = torch.stack([prep(Image.open(p).convert("RGB")) for p in paths[i:i + 32]]).to(DEVICE)
            f = net(batch)
            f = torch.nn.functional.normalize(f, dim=1)
            embs.append(f.cpu().numpy())
    return np.concatenate(embs, 0)


class UF:
    def __init__(self, items):
        self.p = {x: x for x in items}

    def find(self, x):
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            lo, hi = sorted((ra, rb))
            self.p[hi] = lo   # keep lexicographically smallest as root


def main():
    items = []
    for lp in sorted(glob.glob(os.path.join(LBL_DIR, "*.txt"))):
        stem = os.path.splitext(os.path.basename(lp))[0]
        ip = next((p for e in EXTS
                   if os.path.exists(p := os.path.join(IMG_DIR, stem + e))), None)
        if ip and os.path.getsize(lp) > 0:
            items.append((stem, ip))
    stems = [s for s, _ in items]
    paths = {s: p for s, p in items}
    print(f"labelled images: {len(items)}  (cnn_sim>={CNN_SIM}, hamming<={HAMMING}, "
          f"cnn={'on' if USE_CNN else 'off'})\n")

    dh = {s: dhash(p) for s, p in items}
    uf = UF(stems)
    exact = []
    # dhash pairs
    for i in range(len(stems)):
        for j in range(i + 1, len(stems)):
            d = bin(dh[stems[i]] ^ dh[stems[j]]).count("1")
            if d == 0:
                exact.append((stems[i], stems[j]))
            if d <= HAMMING:
                uf.union(stems[i], stems[j])
    # cnn pairs: advisory by default (cosine can't separate true dup from category),
    # only folded into the split when CONFIRM_CNN=1
    cnn_pairs = []
    if USE_CNN:
        emb = cnn_embeddings([paths[s] for s in stems])
        sim = emb @ emb.T
        for i in range(len(stems)):
            for j in range(i + 1, len(stems)):
                if sim[i, j] >= CNN_SIM:
                    cnn_pairs.append((float(sim[i, j]), stems[i], stems[j]))
                    if CONFIRM_CNN:
                        uf.union(stems[i], stems[j])
        cnn_pairs.sort(reverse=True)

    # clusters
    comp = {}
    for s in stems:
        comp.setdefault(uf.find(s), []).append(s)
    rep = {s: uf.find(s) for s in stems}
    multi = {r: m for r, m in comp.items() if len(m) > 1}
    sizes = sorted((len(m) for m in comp.values()), reverse=True)

    print(f"clusters: {len(comp)}  (multi-member: {len(multi)}, largest: {sizes[0]})")
    print(f"cluster size histogram (top): {sizes[:10]}\n")

    # leak comparison: old split hashed per-stem vs new split hashed per-cluster-rep
    old_leaks = new_leaks = 0
    for m in multi.values():
        sides_old = {_in_val(s) for s in m}
        if len(sides_old) > 1:
            old_leaks += 1
        sides_new = {_in_val(rep[m[0]]) for _ in [0]}   # all share rep -> one side by construction
        # (new can never straddle; kept for clarity)
    print(f"OLD stem-split: {old_leaks} clusters straddle train/val (leaks)")
    print(f"NEW cluster-split: 0 by construction (whole cluster -> one side)\n")

    if exact:
        print(f"== EXACT-IDENTICAL frames (delete one, zero info lost): {len(exact)} ==")
        for a, b in exact:
            print(f"  {a}  ==  {b}")
        print()

    src = "dHash + CNN" if CONFIRM_CNN else "dHash"
    if multi:
        print(f"== PINNED CLUSTERS ({src}, co-located on one split side) ==")
        for r in sorted(multi):
            side = "val" if _in_val(r) else "trn"
            print(f"  [{side}] {r}: {', '.join(multi[r])}")
    else:
        print(f"no {src} clusters to pin: split unchanged from per-stem")

    if cnn_pairs and not CONFIRM_CNN:
        print(f"\n== CNN ADVISORY pairs (review only, NOT in split): {len(cnn_pairs)} ==")
        for sim_v, a, b in cnn_pairs:
            print(f"  sim={sim_v:.3f}  {a}  |  {b}")
        print("  (confirm real ones with CONFIRM_CNN=1 to pin them)")

    if WRITE and multi:
        out = {"version": 1, "cnn_sim": CNN_SIM if CONFIRM_CNN else None,
               "hamming": HAMMING, "map": {s: rep[s] for s in stems if rep[s] != s or
                                           len(comp[rep[s]]) > 1}}
        with open(os.path.join(ROOT, "clusters.json"), "w") as f:
            json.dump(out, f, indent=0)
        print(f"\nwrote {os.path.join(ROOT, 'clusters.json')} ({len(multi)} clusters)")
    elif WRITE:
        print("\nnothing to pin -> no clusters.json written (split stays per-stem)")
    else:
        print("\n(dry run: set WRITE=1 to emit dataset/clusters.json)")

    # review montage: pinned clusters + cnn advisory pairs
    adv = [] if CONFIRM_CNN else [(b1, b2) for _, b1, b2 in cnn_pairs]
    if multi or adv:
        _montage(multi, adv, paths)


def _montage(multi, adv, paths):
    # each row: a pinned cluster (green) or a cnn advisory pair (orange)
    TW, TH, GUT, GAP = 240, 160, 260, 4
    rows = [("pin", sorted(multi[r]), r) for r in sorted(multi)] + \
           [("adv", [a, b], None) for a, b in adv]
    maxcols = max((len(m) for _, m, _ in rows), default=2)
    W = GUT + maxcols * (TW + GAP)
    H = max(len(rows), 1) * (TH + GAP)
    canv = Image.new("RGB", (max(W, 600), H), (18, 18, 18))
    d = ImageDraw.Draw(canv)
    for ri, (kind, members, r) in enumerate(rows):
        y = ri * (TH + GAP)
        if kind == "pin":
            side = "val" if _in_val(r) else "trn"
            d.text((6, y + 6), f"PIN [{side}] {len(members)}x", fill=(0, 255, 120))
        else:
            d.text((6, y + 6), "CNN advisory", fill=(255, 140, 0))
        for ci, s in enumerate(members):
            x = GUT + ci * (TW + GAP)
            try:
                im = Image.open(paths[s]).convert("RGB").resize((TW, TH))
            except Exception:
                im = Image.new("RGB", (TW, TH), (80, 0, 0))
            canv.paste(im, (x, y))
            d.text((x + 2, y + 2), s[:22], fill=(255, 255, 0))
    canv.save(REVIEW)
    print(f"review montage: {REVIEW}  ({canv.size})")


if __name__ == "__main__":
    main()
