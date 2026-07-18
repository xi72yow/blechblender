#!/usr/bin/env python3
"""Convert CCPD to YOLO-pose labels for pretraining the corner detector.

CCPD (https://github.com/detectRecog/CCPD, MIT) encodes its annotations in the
image filenames. The 4th dash-field holds the four plate vertices in the order
right-bottom _ left-bottom _ left-top _ right-top, each as "x&y" in pixels. We
re-order them to our convention (tl, tr, br, bl) and normalize.

    # inside the bb-trainer container (Pillow ships with ultralytics):
    podman run --rm -v "$PWD":/work -v /path/to/CCPD2019:/ccpd:ro \
      bb-trainer python prepare_ccpd.py /ccpd --limit 3000

Chinese plates — this only teaches the generic "find the 4 corners of a
rectangular plate" task. Fine-tune afterwards with your own EU photos.
"""
import os, argparse, random, shutil
from pathlib import Path
from PIL import Image

def parse_corners(name):
    parts = name.split("-")
    if len(parts) < 4:
        return None
    verts = parts[3].split("_")
    if len(verts) != 4:
        return None
    pts = []
    for v in verts:
        try:
            x, y = v.split("&"); pts.append((float(x), float(y)))
        except ValueError:
            return None
    rb, lb, lt, rt = pts
    return [lt, rt, rb, lb]   # our order: tl, tr, br, bl

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src", help="CCPD folder (searched recursively for .jpg)")
    ap.add_argument("--out", default="dataset")
    ap.add_argument("--limit", type=int, default=3000, help="0 = all")
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args()

    img_dir = Path(args.out) / "images"; lbl_dir = Path(args.out) / "labels"
    img_dir.mkdir(parents=True, exist_ok=True); lbl_dir.mkdir(parents=True, exist_ok=True)

    files = [p for p in Path(args.src).rglob("*.jpg")]
    random.seed(args.seed); random.shuffle(files)
    if args.limit:
        files = files[: args.limit]

    n = 0
    for p in files:
        corners = parse_corners(p.name)
        if not corners:
            continue
        try:
            with Image.open(p) as im:
                W, H = im.size
        except Exception:
            continue
        pts = [(x / W, y / H) for x, y in corners]
        xs = [x for x, _ in pts]; ys = [y for _, y in pts]
        x1, x2, y1, y2 = min(xs), max(xs), min(ys), max(ys)
        cx, cy, w, h = (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1
        kp = " ".join(f"{x:.6f} {y:.6f} 2" for x, y in pts)
        stem = f"ccpd_{n:06d}"
        shutil.copy(p, img_dir / f"{stem}.jpg")
        (lbl_dir / f"{stem}.txt").write_text(
            f"0 {cx:.6f} {cy:.6f} {w:.6f} {h:.6f} {kp}\n"
        )
        n += 1
    print(f"converted {n} CCPD samples -> {args.out}/")

if __name__ == "__main__":
    main()
