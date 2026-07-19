# Plan: own permissive plate-corner detector (replace Ultralytics)

Status: MILESTONES 1-3 DONE, SHIPPING. The clean-room detector is the model the
app serves; the ultralytics `train.py`/`Containerfile` still sit here but are no
longer the path. Only Milestone 4 (delete the ultralytics files once we are 100%
sure we never want them) is open.

## What ships now

Trained by `train_scratch.py`, exported to `public/plate-pose.onnx` (opset 12,
`[1,13,N]` = obj/box_ltrb/kpt_xy), decoded by `detect.js` (POSE_CONF=0.4; box
fallback stays 0.25). Default recipe (all env-overridable, see below):

- backbone: torchvision **MobileNetV3-large** (pretrained). `small` is faster /
  smaller but corners are visibly worse.
- neck/head: minimal top-down FPN + shared anchor-free head.
- assigner: **SimOTA** (dynamic YOLOX assignment), with a 20-epoch center-sampling
  warmup (dynamic-k ~1 on a random head starves obj, so warm up dense first).
- losses: sigmoid focal obj, CIoU box, and **OKS keypoints** (YOLO-Pose), with a
  20-epoch L1 warmup (OKS gradient vanishes while corners are far off).
- augment: mosaic (2x2) + mixup + hflip + numpy color jitter; RAM-cached loader.
- deterministic 70/30 train/val split by `md5(stem)` (stable across runs, no leak).
- best checkpoint picked by VAL corner error, early stopping (PATIENCE).

## Honest held-out numbers (260 samples, large + oks) + operating point

At the shipped **POSE_CONF=0.5**: `corner 3.9%, recall 95%, precision 85%,
fp/img 0.19` on the held-out val. Corner progression across recipes: small+l1
7.4% -> large+l1 6.2% -> large+oks 3.6-3.9%.

Key finding: precision is a **threshold choice**, not a model deficiency. The val
sweep (best model) shows the whole operating curve:

```
conf  corner recall prec fp/img
0.30   4.3%   100%   50%  1.09
0.40   4.0%    98%   70%  0.46
0.50   3.9%    95%   85%  0.19   <- shipped POSE_CONF
0.60   3.5%    89%   94%  0.07
0.70   3.1%    73%   98%  0.01
```

More data (187 -> 260) pushed RECALL to ~99% (at conf 0.4); that headroom is what
lets us raise the threshold to 0.5 and still keep 95% recall while getting 85%
precision. For a redaction tool high recall is the priority (a missed plate is a
privacy leak; a stray box is dismissed), so 0.5 is the sweet spot. corner ~3% only
at conf 0.7 (recall 73%, too low) -> real sub-3% corner needs the structural levers
(pretraining / DFL). The RUN SUMMARY prints this sweep every run; the annotate UI
has a live confidence slider (detect.js `refilter`, re-thresholds without re-infer).

## Next big lever (not built): CCPD pretraining

Ultralytics' edge is COCO-pose pretraining; our head is trained from scratch
(only the backbone is ImageNet-pretrained). The analogous, MORE on-task move:
pretrain the whole detector on **CCPD** (github detectRecog/CCPD, MIT, 250k images
with plate corners, Chinese plates but identical task) then fine-tune on the EU
samples. `prepare_ccpd.py` already converts CCPD -> YOLO-pose labels. Needs a
pretrain->finetune path in `train_scratch.py` and is a LONG run (hours, the user's
job). The Global License Plate Dataset (74 countries incl. EU, corner vertices)
would be EU-closer - verify licence/availability first. Roboflow EU/DE = boxes
only, no corners, unusable for pose. This is the biggest remaining push for corner
(toward 3%) and precision.

## Env knobs (train_scratch.py, all forwarded by the npm scripts)

EPOCHS(350) BATCH(16) WORKERS(6) LR(1e-3) PATIENCE(50) VAL_FRAC(0.3) AMP(1)
BACKBONE(large|small) PRETRAINED(1) ASSIGNER(simota|center) WARMUP_ASSIGN(20)
KPT_LOSS(oks|l1) WARMUP_KPT(20) OKS_SIGMA(0.1) W_KPT(5.0) NO_EXPORT(0).
`ASSIGNER=center` / `KPT_LOSS=l1` are the A/B baselines. Smoke runs set
NO_EXPORT=1 so they don't overwrite the shipped model.

## Files

`model.py` (backbone + FPN + head, `[1,13,N]`, ONNX export), `dataset.py`
(split + RAM cache + mosaic/mixup + single-resize letterbox), `loss.py`
(center+simota assigners, focal obj, CIoU box, l1/oks kpts), `train_scratch.py`
(loop, warmups, val metric, early stop, summary, export), `export_scratch.py`,
`Containerfile.scratch`. Label QA lives in `annotate.mjs` (REVIEW mode).

## Key decisions / gotchas

- obj = FOCAL BCE normalized by #positives (plain mean BCE left positives below
  the 0.4 threshold -> recall 0).
- SimOTA and OKS both need a warmup from scratch (dynamic-k / OKS-gradient both
  vanish on a random head); center-sampling and L1 warm them up.
- SimOTA gave no clear win over center sampling on this small/noisy val - kept as
  default anyway, it should pull ahead with more data. OKS was the real corner win.
- GPU runs reuse the EXISTING `bb-trainer-rocm` image (has torch/torchvision/onnx;
  our code never imports ultralytics -> no AGPL in the product). `Containerfile.scratch`
  builds the lean ultralytics-free image for M4; override with `BB_SCRATCH_IMAGE`.
- Loader perf: naive PIL+HSV+double-resize pinned GPU at 23%; RAM cache + numpy
  jitter + single resize + sync-free stats -> ~75%. SimOTA later vectorized to kill
  per-GT host syncs.
- `dataset.py` reads jpg/jpeg/png/webp by stem (early versions only saw `.jpg` and
  silently dropped png labels).
- Dedup is exact-byte (sha1) at intake; cross-source re-encodes (openverse full-res
  vs wikimedia 1600px thumb of the same photo) slip through it. Now caught by a
  perceptual gate `dedup.py` (`npm run dedup`, runs before a PROD train): dHash
  (precise, catches re-encode/resize) + MobileNet cosine (recall, catches
  cross-angle/crop). Key insight: for a POSE model a near-dup is NOT garbage to
  delete (different angle = different corner geometry = signal); the only harm is a
  cluster straddling train/val. So dHash clusters are pinned into `dataset/clusters.json`
  (stem -> representative) and `dataset.py` splits on the representative, keeping each
  cluster wholly on one side (leak-free). CNN cosine cannot separate a true near-dup
  from same-category by threshold (a different-car FP can outscore a real pair), so
  CNN pairs are advisory-only in the review montage unless promoted with CONFIRM_CNN=1.
  Exact-identical frames are reported as delete candidates. The initial scan found +
  removed 3 identical cross-source pairs (all were split leaks).

## Milestone 4 (open): delete ultralytics

The ultralytics `train.py` / `export_onnx.py` / `Containerfile` are kept ON PURPOSE
as the **benchmark reference**: M3 still owes a held-out compare of a YOLOv8n-pose
trained on the CURRENT dataset vs our scratch model (same val split, same metric),
the honest "are we as good as ultralytics?" test we have not run yet. Running it
locally is zero AGPL exposure (we never ship the ultralytics model). The compare
needs a small decode adapter (ultralytics outputs `[1,17,8400]`, our `evaluate()`
expects `[1,13,N]`). Delete `train.py`/`export_onnx.py`/`Containerfile`, the
ultralytics dependency in the `bb-trainer-rocm` image, and the old README sections
ONCE that comparison is done and we are sure we never want them back.

--- original draft plan below (Phase-2 ideas: DFL box regression, keypoint
pretraining, a regular-conv/CSP backbone for even sharper corners + GPU speed) ---
NOTE: detect.js is now POSE-ONLY. The box-detector fallback / `refineCorners()` /
bundled ml-debi model referenced below were removed once a trained model always
ships (it was only a cold-start crutch); ignore those bits of the draft.

## Why

The current pose model is YOLOv8n-pose via Ultralytics, which is **AGPL-3.0**.
Ultralytics reads that license expansively (they claim even weights trained on
your own data are a derivative work; this is contested and untested in court, but
they enforce it to sell Enterprise licenses). blechblender runs a commercial
Premium detection feature, so we want zero AGPL exposure and no framework we
depend on going unmaintained.

Rejected alternatives:
- MMPose (Apache-2.0): unmaintained (no PyPI release since mid-2024, Snyk
  "inactive", OpenMMLab moved to LLM tooling).
- YOLOv12 / other YOLO forks: use the Ultralytics API (AGPL again), and mostly
  detection-only, no keypoints.

Decision: **clean-room reimplementation** of an anchor-free YOLO-pose-style
detector on **PyTorch + torchvision (both BSD-3, well maintained)**. The
architecture/ideas are published (free to reuse); we write our own code and do
NOT copy or adapt any Ultralytics source. Legal basis: copyright protects the
expression (code), not the algorithm/architecture.

## Source papers (implement from THESE, not from Ultralytics code)

Every algorithm YOLOv8-pose uses is published open-access on arXiv (no paywall).
Working from the papers keeps the clean-room clean and is better documented than
the code. All the concepts we need:

- FCOS, anchor-free one-stage detection, center-ness: arXiv 1904.01355 (verify id)
- YOLOX, anchor-free YOLO + decoupled head + SimOTA: arXiv 2107.08430
- TOOD, the Task-Aligned Assigner (TAL) that YOLOv8 actually uses: arXiv 2108.07755
- Generalized Focal Loss / Distribution Focal Loss (box regression): arXiv 2006.04388 (verify id)
- YOLO-Pose, OKS keypoint loss + keypoints-relative-to-anchor: arXiv 2204.06806

Lineage: FCOS gave the anchor-free/decoupled head, YOLOX brought it to YOLO,
TOOD supplied the assigner, DFL the distributional box loss, YOLO-Pose the OKS
keypoint objective. Phase 1 uses only the simplest pieces (center sampling,
CIoU + L1); DFL/TAL/OKS are Phase-2 quality upgrades. The two ids marked
"verify" are from memory; confirm on arxiv.org before citing.

## Target

One model that, given a photo, returns multiple plates, each with 4 corner
keypoints in order tl, tr, br, bl. Small enough for onnxruntime-web in the
browser. Exported to ONNX (opset 12), loaded by `src/detect.js` exactly as today.

## What is reused (do NOT rebuild)

- `dataset/` labels are already in YOLO-pose format
  (`class cx cy w h  x1 y1 v1 … x4 y4 v4`, one line per plate). Keep the format.
- The whole labelling pipeline: `annotate.mjs`, `sources.mjs`, `ratings.json`,
  `seen.txt`, the app's `/?annotate` mode (multi-plate, reselect, remove, red
  arrows, slider rating). Untouched.
- `src/detect.js` scaffolding: `preprocess()` letterbox to 640, the `nms()`
  helper, the heuristic `refineCorners()` box fallback. Only the pose-decode
  changes to the new output layout.
- The ROCm run setup (device flags, `--shm-size=8g`, GIDs). Just a new image
  without ultralytics.
- The app (`main.js`) is model-agnostic; no changes needed.

## Architecture (anchor-free, single-stage, YOLOv8/FCOS-style)

- Input: 640x640 RGB, letterboxed (match `detect.js` preprocess exactly:
  scale=min(640/w,640/h), pad to center, gray #727272).
- Backbone: start with a torchvision `mobilenet_v3_large` (or small) feature
  extractor for a tiny ONNX; can swap to a hand-written CSP block later. Take
  feature maps at strides 8, 16, 32 (P3/P4/P5).
- Neck: minimal top-down FPN (upsample + lateral 1x1 + 3x3), 3 scales.
- Head (shared conv stem per scale, anchor-free, one class "plate"):
  - obj/cls: 1 channel, sigmoid.
  - box: 4 channels = distances (l, t, r, b) from the cell center (FCOS/DFL-free
    to start; direct regression). Decode to xyxy with the cell's stride.
  - kpts: 8 channels = 4 corners * (x, y), predicted as offsets from the cell
    center in stride units. (drop visibility, always 2/visible.)
  - per cell: 1 + 4 + 8 = 13 values.
- Raw output tensor: `[1, 13, sum_over_scales(H*W)]` (channels-first like YOLOv8
  so `detect.js` decode stays close to the current `detectPose`). Decode + NMS
  can run in JS (the `nms()` helper already exists) OR be baked in; prefer JS-side
  to keep the graph simple.

## Label assignment

- Phase 1 (MVP): center sampling. A cell is positive if its center falls inside
  the GT box (optionally within a small center radius). Simple, trains, good
  enough to validate the pipeline end to end.
- Phase 2 (quality): SimOTA or a task-aligned dynamic top-k assigner. This is the
  single biggest quality lever, worth doing once the MVP works.

## Loss

- obj: BCE over all cells (positives = 1).
- box: CIoU loss on decoded boxes, positive cells only.
- kpts: smooth-L1 on the 4 corners, normalized by box size, positive cells only.
  Consider OKS loss in Phase 2.
- Weighted sum; tune weights (start obj 1.0, box 5.0, kpt 5.0 and adjust).

## Augmentation

- Phase 1: horizontal flip (MUST swap corners tl<->tr and bl<->br, same idea as
  the old `flip_idx: [1,0,3,2]`), HSV jitter, random scale + translate.
- Phase 2: mosaic (4-image tile), mixup. Big accuracy gain, but implement after
  the basic loop is stable.
- Note: many samples are motorcycle plates (square) and small/angled plates,
  those are IN-domain (see memory `plate-dataset-labelling`). Do not filter by
  aspect.

## Files to create in `bb-trainer/`

- `model.py`     backbone + FPN + head, forward returns the raw tensor.
- `dataset.py`   reads `dataset/labels/*.txt` + images, letterbox, augment,
                 builds targets.
- `loss.py`      assignment + the three loss terms.
- `train_scratch.py`  loop, AdamW/SGD, cosine LR + warmup, AMP, checkpoint
                 best.pt, ONNX export at the end. Reads EPOCHS/BATCH/DEVICE env
                 like the current `train.py`.
- `Containerfile.scratch`  python + torch(rocm) + torchvision + onnx + pillow,
                 NO ultralytics (much smaller image).
- update `package.json` scripts (`image`, `train`, `export`) to the new image /
  entrypoints; keep the old ultralytics ones until parity is reached.

## detect.js change

- `detectPose()` currently parses `[1, 4+1+4*3, 8400]`. New layout is
  `[1, 13, N]` = `[obj(1), box_ltrb(4), kpt_xy(8)]`. Rewrite the per-anchor
  decode: score = channel 0; box distances -> xyxy via the anchor grid stride
  (we must pass the per-anchor cell centers + strides, so either bake a small
  meta table or reconstruct it in JS from the known scale sizes at 640);
  keypoints = center + offset*stride. Then the existing `nms()` dedups. Keep
  `refineCorners()` box fallback for when no pose model is present.

## Milestones

1. Skeleton runs: `model.py` + `dataset.py` + `train_scratch.py` overfit a single
   batch to near-zero loss (sanity check the head + loss + decode).
2. First real train on the current ~110 samples on the GPU, ONNX export,
   `detect.js` shows suggestions in `/?annotate` (rough is fine).
3. Quality pass: dynamic assigner, mosaic, loss tuning. Compare corner accuracy
   against the old Ultralytics ONNX on a held-out handful.
4. Cut over: once parity, delete the ultralytics `train.py` + `Containerfile` and
   the AGPL dependency is gone.

## Fallback

If the single-stage from-scratch model is too hard to get accurate, drop to
top-down: the bundled MIT `ml-debi` box detector finds plates (multi-object), and
a tiny own keypoint regressor (crop -> 4 corners, trivial to train) refines the
corners. Fully permissive, much simpler, but corner quality is capped by the box
detector.

## Risks

- From-scratch needs tuning; the Phase-1 MVP will be worse than Ultralytics. The
  hard part is the training recipe (assigner, augmentation, schedule), not the
  architecture. Budget several iterations.
- Keep the old ultralytics model shipped until the new one reaches parity, so the
  app never regresses.
