#!/usr/bin/env python3
"""Reads the existing YOLO-pose labels and builds letterboxed 640x640 samples.

Label format (unchanged, reused as-is): one line per plate,
    cls  cx cy w h  x1 y1 v1  x2 y2 v2  x3 y3 v3  x4 y4 v4   (all normalized)
corner order tl,tr,br,bl. Visibility is ignored (always treated visible).

Split: deterministic 70/30 train/val via a stable md5(stem) hash, so the val set
stays identical across runs (comparable metrics, no train/val leak) and adding
images doesn't reshuffle the existing assignment. Pass split="train"|"val"|"all".

Augment (train only): per-tile hflip + scale/translate jitter + numpy color jitter,
plus mosaic (4-image 2x2 collage -> small/multi-plate context) and mixup (blend two
samples, union of labels). Perf: originals are decoded once into a RAM cache in
__init__ so forked workers share them copy-on-write. Returns
(img[3,640,640], {boxes:[n,4] xyxy px, kpts:[n,4,2] px}).
"""
import os, glob, random, hashlib, json
import numpy as np
import torch
from torch.utils.data import Dataset
from PIL import Image

PAD = 114
FLIP_IDX = [1, 0, 3, 2]   # hflip: tl<->tr, br<->bl


def _read_label(path):
    kpts = []
    for line in open(path):
        v = line.split()
        if len(v) < 17:
            continue
        k = list(map(float, v[5:]))
        kpts.append([(k[i * 3], k[i * 3 + 1]) for i in range(4)])   # normalized
    return kpts


def _load_clusters(root):
    # optional near-dup clusters from dedup.py: stem -> cluster representative,
    # so every near-dup cluster stays wholly on one split side (no train/val leak)
    try:
        return json.load(open(os.path.join(root, "clusters.json"))).get("map", {})
    except Exception:
        return {}


def _in_val(key, frac):
    # key is the cluster representative (falls back to the stem if unclustered)
    h = int(hashlib.md5(key.encode()).hexdigest()[:8], 16)
    return (h % 1000) < frac * 1000


class PlateDataset(Dataset):
    def __init__(self, root, size=640, split="train", val_frac=0.3,
                 mosaic_p=0.5, mixup_p=0.1):
        self.size = size
        self.train = split == "train"
        self.mosaic_p = mosaic_p if self.train else 0.0
        self.mixup_p = mixup_p if self.train else 0.0
        img_dir = os.path.join(root, "images")
        lbl_dir = os.path.join(root, "labels")
        clusters = _load_clusters(root)
        self.imgs, self.kpts = [], []   # cached uint8 HxWx3 + normalized corners
        for lp in sorted(glob.glob(os.path.join(lbl_dir, "*.txt"))):
            stem = os.path.splitext(os.path.basename(lp))[0]
            # match the image by stem across the extensions annotate.mjs saves
            ip = next((p for e in (".jpg", ".jpeg", ".png", ".webp")
                       if os.path.exists(p := os.path.join(img_dir, stem + e))), None)
            if not (ip and os.path.getsize(lp) > 0):
                continue
            if split != "all":
                v = _in_val(clusters.get(stem, stem), val_frac)
                if (split == "val") != v:
                    continue
            k = _read_label(lp)
            if not k:
                continue
            self.imgs.append(np.asarray(Image.open(ip).convert("RGB")))
            self.kpts.append(k)

    def __len__(self):
        return len(self.imgs)

    def _place(self, i, ow, oh):
        # letterbox image i into an ow x oh tile with train-time scale/translate
        # jitter + hflip; returns (uint8 tile, corners in tile px)
        arr = self.imgs[i]
        H, W = arr.shape[:2]
        kpts = [[(x * W, y * H) for (x, y) in c] for c in self.kpts[i]]
        if self.train and random.random() < 0.5:
            arr = arr[:, ::-1]
            kpts = [[(W - x, y) for (x, y) in c] for c in kpts]
            kpts = [[c[j] for j in FLIP_IDX] for c in kpts]
        base = min(ow / W, oh / H)
        z = random.uniform(0.7, 1.0) if self.train else 1.0
        scale = base * z
        nw, nh = max(1, round(W * scale)), max(1, round(H * scale))
        if self.train:
            dx, dy = random.randint(0, ow - nw), random.randint(0, oh - nh)
        else:
            dx, dy = (ow - nw) // 2, (oh - nh) // 2
        resized = np.asarray(Image.fromarray(arr).resize((nw, nh)))
        tile = np.full((oh, ow, 3), PAD, np.uint8)
        tile[dy:dy + nh, dx:dx + nw] = resized
        kpts = [[(x * scale + dx, y * scale + dy) for (x, y) in c] for c in kpts]
        return tile, kpts

    def _mosaic(self, i):
        # 2x2 collage around a jittered center; each quadrant is one image
        S = self.size
        cx = random.randint(int(0.35 * S), int(0.65 * S))
        cy = random.randint(int(0.35 * S), int(0.65 * S))
        idxs = [i] + [random.randrange(len(self)) for _ in range(3)]
        rects = [(0, 0, cx, cy), (cx, 0, S - cx, cy),
                 (0, cy, cx, S - cy), (cx, cy, S - cx, S - cy)]
        canvas = np.full((S, S, 3), PAD, np.uint8)
        allk = []
        for idx, (rx, ry, rw, rh) in zip(idxs, rects):
            tile, kp = self._place(idx, rw, rh)
            canvas[ry:ry + rh, rx:rx + rw] = tile
            allk += [[(x + rx, y + ry) for (x, y) in c] for c in kp]
        return canvas, allk

    def __getitem__(self, i):
        if self.train and random.random() < self.mosaic_p:
            canvas, kpts = self._mosaic(i)
        else:
            canvas, kpts = self._place(i, self.size, self.size)
        img = canvas.astype(np.float32) / 255.0
        if self.train and random.random() < self.mixup_p:
            c2, k2 = self._place(random.randrange(len(self)), self.size, self.size)
            lam = random.uniform(0.35, 0.65)
            img = img * lam + (c2.astype(np.float32) / 255.0) * (1 - lam)
            kpts = kpts + k2
        if self.train:
            img = _color_jitter(img)

        S = self.size
        kt = torch.from_numpy(np.asarray(kpts, np.float32)).reshape(-1, 4, 2) \
            if kpts else torch.zeros(0, 4, 2)
        if kt.numel():
            xs, ys = kt[..., 0], kt[..., 1]
            boxes = torch.stack([xs.min(1).values, ys.min(1).values,
                                 xs.max(1).values, ys.max(1).values], 1)
        else:
            boxes = torch.zeros(0, 4)
        img_t = torch.from_numpy(img).permute(2, 0, 1).contiguous()
        return img_t, {"boxes": boxes.clamp(0, S), "kpts": kt.clamp(0, S)}


def _color_jitter(img):
    # cheap numpy hsv-ish jitter: brightness, saturation, per-channel gain
    img = img * random.uniform(0.8, 1.2)                       # brightness
    gray = img.mean(2, keepdims=True)
    img = gray + (img - gray) * random.uniform(0.7, 1.3)       # saturation
    img = img * np.array([random.uniform(0.9, 1.1) for _ in range(3)], np.float32)
    return np.clip(img, 0, 1)


def collate(batch):
    imgs = torch.stack([b[0] for b in batch])
    targets = [b[1] for b in batch]
    return imgs, targets
