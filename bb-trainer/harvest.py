#!/usr/bin/env python3
"""Harvest EU plate photos from a Roboflow YOLOv8 export into the inbox.

The Roboflow "European License Plates" export (1455 imgs, CC BY 4.0, all 640x640)
splits by filename family:
  d_license_plate + pl_license_plate = 922 static plate photos  -> KEEP (target domain)
  dayride/nightride  *-mp4-t-*        = 533 dashcam video frames -> DROP
    (ANPR domain, poor light, and sequential frames = heavy temporal near-dups)
Brightness / box-area are unreliable selectors here: roboflow letterboxes to a
square, and the black bars skew both metrics. So selection is by family, then a
dHash pass drops (a) roboflow images that near-duplicate something already in the
dataset (no reintroducing the cross-source dupes we just cleaned) and (b) internal
near-dups. Survivors copy to inbox/ as roboflow-<contenthash> for `npm run label`
(the box labels are ignored; corners are drawn by hand). d_license_plate is ordered
first (higher value: real cars/scenes/angles) so a MAX cap keeps the best.

env: SRC (export dir, default roboflow-eu), FAMILIES (default d+pl),
     HAMMING (dedup dist, 6), MAX (cap survivors, 0=all),
     WRITE (0 dry: report+contact sheet only; 1: copy into inbox)
"""
import os, glob, hashlib, shutil
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.environ.get("SRC", os.path.join(HERE, "roboflow-eu"))
INBOX = os.path.join(HERE, "inbox")
DS_IMG = os.path.join(HERE, "dataset", "images")
FAMILIES = [f for f in os.environ.get("FAMILIES", "d_license_plate,pl_license_plate").split(",") if f]
HAMMING = int(os.environ.get("HAMMING", 6))
MAX = int(os.environ.get("MAX", 0))
WRITE = os.environ.get("WRITE", "0") == "1"
REVIEW = os.path.join(HERE, "harvest-review.png")
EXTS = (".jpg", ".jpeg", ".png", ".webp")


def dhash(path, hw=8):
    px = list(Image.open(path).convert("L").resize((hw + 1, hw)).getdata())
    v = 0
    for r in range(hw):
        row = px[r * (hw + 1):(r + 1) * (hw + 1)]
        for c in range(hw):
            v = (v << 1) | (1 if row[c + 1] > row[c] else 0)
    return v


def ham(a, b):
    return bin(a ^ b).count("1")


def family(name):
    for f in ("pl_license_plate", "d_license_plate", "dayride", "nightride"):
        if name.startswith(f):
            return f
    return "other"


def main():
    # gather roboflow images in the selected families (across train/valid/test)
    src_imgs = []
    for sp in ("train", "valid", "test"):
        src_imgs += glob.glob(os.path.join(SRC, sp, "images", "*"))
    picked = [p for p in src_imgs if family(os.path.basename(p)) in FAMILIES]
    # order d_license_plate first, then the rest, so a MAX cap keeps the best
    picked.sort(key=lambda p: (0 if os.path.basename(p).startswith("d_license_plate") else 1,
                               os.path.basename(p)))
    print(f"roboflow images: {len(src_imgs)}  in families {FAMILIES}: {len(picked)}")

    # dhash existing dataset images (drop roboflow near-dups of anything we own)
    existing = [dhash(p) for p in glob.glob(os.path.join(DS_IMG, "*")) if os.path.splitext(p)[1].lower() in EXTS]
    print(f"existing dataset images hashed: {len(existing)}")

    kept, dropped_ext, dropped_int = [], 0, 0
    kept_hashes = []
    for p in picked:
        h = dhash(p)
        if any(ham(h, e) <= HAMMING for e in existing):
            dropped_ext += 1
            continue
        if any(ham(h, k) <= HAMMING for k in kept_hashes):
            dropped_int += 1
            continue
        kept.append(p)
        kept_hashes.append(h)

    print(f"dropped as near-dup of dataset: {dropped_ext}")
    print(f"dropped as internal near-dup:   {dropped_int}")
    print(f"survivors: {len(kept)}")
    by_fam = {}
    for p in kept:
        by_fam[family(os.path.basename(p))] = by_fam.get(family(os.path.basename(p)), 0) + 1
    print(f"  by family: {by_fam}")

    if MAX and len(kept) > MAX:
        kept = kept[:MAX]
        print(f"capped to MAX={MAX} (d_license_plate first)")

    _contact_sheet(kept)

    if not WRITE:
        print(f"\n(dry run: review {REVIEW}, then WRITE=1 to copy {len(kept)} into inbox/)")
        return

    os.makedirs(INBOX, exist_ok=True)
    n = 0
    for p in kept:
        ext = os.path.splitext(p)[1].lower()
        ch = hashlib.sha1(open(p, "rb").read()).hexdigest()[:12]
        dst = os.path.join(INBOX, f"roboflow-{ch}{ext}")
        if not os.path.exists(dst):
            shutil.copyfile(p, dst)
            n += 1
    _write_attribution(len(kept))
    print(f"\ncopied {n} images into {INBOX} as roboflow-<hash>")
    print(f"attribution note: {os.path.join(HERE, 'dataset', 'ATTRIBUTION.md')}")
    print("next: npm run label  (inbox is processed first; draw the 4 corners)")


def _contact_sheet(kept, cols=12, tw=150, th=110):
    if not kept:
        return
    step = max(1, len(kept) // 120)
    sample = kept[::step][:120]
    rows = (len(sample) + cols - 1) // cols
    canv = Image.new("RGB", (cols * (tw + 2), rows * (th + 2)), (15, 15, 15))
    d = ImageDraw.Draw(canv)
    for i, p in enumerate(sample):
        r, c = divmod(i, cols)
        try:
            im = Image.open(p).convert("RGB").resize((tw, th))
        except Exception:
            im = Image.new("RGB", (tw, th), (80, 0, 0))
        canv.paste(im, (c * (tw + 2), r * (th + 2)))
        tag = "d" if os.path.basename(p).startswith("d_") else "pl"
        d.text((c * (tw + 2) + 2, r * (th + 2) + 2), tag, fill=(0, 255, 120))
    canv.save(REVIEW)
    print(f"contact sheet ({len(sample)} of {len(kept)}): {REVIEW}")


def _write_attribution(n):
    path = os.path.join(HERE, "dataset", "ATTRIBUTION.md")
    with open(path, "w") as f:
        f.write("# Dataset image attribution\n\n"
                f"{n} images (stem prefix `roboflow-`) harvested from the Roboflow "
                "Universe dataset **European License Plates** (workspace e-hh49k, "
                "project european-license-plates-tjviy, v1), licensed **CC BY 4.0**.\n\n"
                "Only used to train the pose model; images are never shipped. Corner "
                "labels are our own. See https://universe.roboflow.com/e-hh49k/"
                "european-license-plates-tjviy\n")


if __name__ == "__main__":
    main()
