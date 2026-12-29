# bb-trainer

Active-learning pipeline for the license-plate corner detector. The web app
proposes corners, you correct them, and every correction becomes a training
sample. Over time the model needs less correcting.

```
inbox/               optional: drop your own photos here (labelled first)
sources.mjs          rotating online image sources (openverse, wikimedia, pexels, unsplash)
annotate.mjs         puppeteer harness: photo -> app -> you drag corners -> S saves
                     (also REVIEW mode: re-load stored labels to correct them)
dataset/
  images/            saved photos (jpg/png/…)
  labels/            YOLO-pose labels (class cx cy w h  x1 y1 2 … x4 y4 2)
model.py             clean-room detector: MobileNetV3 backbone + FPN + anchor-free head
dataset.py           split + RAM cache + mosaic/mixup + letterbox, builds targets
loss.py              center/simota assigners, focal obj, CIoU box, l1/oks keypoints
train_scratch.py     training loop, warmups, val metric, early stop, ONNX export
export_scratch.py    best.pt -> ../public/plate-pose.onnx
Containerfile.scratch  torch(rocm) + torchvision + onnx, NO ultralytics
MODEL-PLAN.md        architecture, env knobs, results, decisions
--- superseded (ultralytics, kept until Milestone 4) ---
prepare_ccpd.py  CCPD cold-start   train.py  YOLOv8n-pose   export_onnx.py   Containerfile
```

## Commands (npm)

Run everything **from the repo root** (the ML scripts delegate into `bb-trainer/`).
The podman flags are wrapped in the scripts; GPU flags/GIDs resolve automatically
and the ROCm image is built once. One-time first: `cd bb-trainer && npm install`
(puppeteer for the labelling harness), then always from the root:

```bash
npm run app            # build + serve the app on http://localhost:3000
npm run app:stop       # stop the server
npm run image          # ONE-TIME: build the ROCm training image (~2-3 GB download)
npm run inbox          # viewer portal: browse, Ctrl+Click images -> inbox/ (anonymized)
npm run label          # annotate: inbox first, then online sources; drag corners, S/D/Q
npm run retrain:scratch  # train (clean-room) + export + rebuild the app, all in one
npm run train:scratch  # just train on the AMD GPU | npm run train:scratch:cpu for CPU
npm run export:scratch # re-export best.pt -> public/plate-pose.onnx
```

Label QA (fix mislabels without re-annotating from scratch):

```bash
npm run review:flagged   # corner-order errors (wrong winding / self-intersection)
npm run review:suspect   # broader geometric sweep (catches rotations, noisier)
FILES="stem1,stem2" npm run review   # specific files (comma list or a text-file path)
SAMPLE=25 npm run review             # 25 random spot-checks
```

Backup — dataset (photos, labels, ratings, seen) + the shipped pose model live in
Google Drive, not git (retrains would bloat history). Own node tool in `tools/`,
run from the repo root; consent once in the browser, the refresh token then sits
in the OS keyring:

```bash
npm run backup         # snapshot zip (dataset + ratings + seen + model), keeps the newest 7
npm run backup:model   # model only: same drive id, no snapshot, no rotation
npm run restore        # pull the newest snapshot back (fresh clone / before a deploy build)
npm run restore:list   # show the snapshots, newest first
```

`npm run backup:model` keeps the model's drive id stable, so the `MODEL_URL`
build arg picks up every retrain without a change. Detection is pose-only:
without a restored model the app just has no auto-suggest (mark corners by hand).

Typical loop: `npm run label` until you have more samples, occasionally
`npm run review:flagged`, then `npm run retrain:scratch`, and the app serves the
improved model. Training config is via env (BACKBONE, KPT_LOSS, ASSIGNER, EPOCHS,
…); good defaults are baked in, see `MODEL-PLAN.md`. Each run prints per-epoch
progress and a copy-paste RUN SUMMARY block at the end.

## 0. Cold start with CCPD (optional but recommended)

No own data yet? Pretrain on [CCPD](https://github.com/detectRecog/CCPD) (MIT,
250k images, corner vertices in the filenames). Chinese plates, but the "find 4
corners of a rectangular plate" task transfers to EU plates; fine-tune later.

```bash
# download + extract CCPD somewhere, then convert a few thousand into dataset/
podman build -f Containerfile -t bb-trainer .
podman run --rm -v "$PWD":/work -v /path/to/CCPD2019:/ccpd:ro \
  bb-trainer python prepare_ccpd.py /ccpd --limit 3000
```

Then train (step 2), and improve with your own EU photos (steps 1 + 2 again).

## 1. Annotate

The harness pulls random car photos from several online sources (Openverse +
Wikimedia need no key; Pexels + Unsplash use a free API key from env when set),
plus any local files you dropped in `inbox/`. Everything is target-domain
oriented (dealership / enthusiast presentation shots), but you are the filter:
reject anything that does not fit.

The target is the **EU plate** itself (blue band + stars), any make. So the
queries in `sources.mjs` are generic, multilingual car / used-car terms (not
makes), which pull all makes across EU-country metadata and thus EU plates.
Wikimedia + Openverse are the EU-strong sources; Pexels/Unsplash lean
US/international and often plate-less, so you can leave their keys unset.

```bash
# terminal A (repo root): build + serve the app
npm run app                              # http://localhost:3000

# terminal B (repo root): run the harness (needs a display for the window)
# optional extra sources:  export PEXELS_KEY=…  UNSPLASH_KEY=…
npm run label
```

Each photo opens with the suggestion. The pose model finds ALL plates above the
confidence threshold (NMS drops duplicates): the best one is active (draggable
corners), the rest are staged. Correct the corners, then:

- **A** stage the active quad and start another plate on the same image
  (multiple plates per photo become one YOLO-pose line each)
- **click a staged plate** to reselect it (make it active) and edit its corners
- **Entf/Delete** remove the active plate (reselect a staged one first to delete it)
- **Backspace** same as Delete, else drops the last staged plate
- **x / y / r** reorder the active quad's corners: swap 2<->4, swap 1<->3, rotate
  (fix a mislabel without redragging; buttons in the bar do the same)
- **S** save all marked plates and load the next photo
- **D** reject this photo (off-domain, blurry, no clear plate) and load the next
- **Q** quit

In **REVIEW mode** (`npm run review:*`) the photo opens with its *stored* label
(not a fresh suggestion); correct it and **S** overwrites the label in place,
**D** leaves it untouched.

Queries are ranked from an **optional** per-image slider (bad .. good): move it
only when a photo is clearly great or clearly off, otherwise leave it alone and
no rating is recorded. Each rating updates that query's average score (persisted
in `ratings.json`), better queries get drawn more often, and the live ranking
shows top-right in the app (and prints in the terminal at start / quit).

**Label rules — keep them consistent, it matters more than volume:**

- only clearly visible plates in the target domain (frontal / slightly angled,
  plate large and centred; dealership or enthusiast car-presentation shots)
- the **plate only**, never the holder / frame around it
- reject blurry, angled-away, tiny, or off-domain shots (just press **D**)

Labels + image copies land in `dataset/` (a `.json` provenance sidecar per image
records source, author and licence). Already-labelled images are skipped on
re-runs. Nothing under `dataset/images|labels/` or `inbox/` is committed
(`.gitignore`), so the raw photos never leave your machine; only the trained
model ships.

## 2. Train + export

The clean-room detector (no ultralytics). `npm run train:scratch` wraps all the
ROCm podman flags (`--shm-size=8g`, `/dev/kfd`+`/dev/dri`, render/video GIDs via
`getent`, `HSA_OVERRIDE_GFX_VERSION=11.0.0`) and runs on the AMD GPU; it exports
`best.pt` to `../public/plate-pose.onnx` at the end. Use `npm run retrain:scratch`
to also rebuild the app so vite copies the onnx into `dist/`.

Architecture, the full env-knob list (BACKBONE, KPT_LOSS, ASSIGNER, EPOCHS, …) and
the current held-out numbers live in `MODEL-PLAN.md`. Defaults are good; override
only to experiment (e.g. `ASSIGNER=center` / `KPT_LOSS=l1` are the A/B baselines).
Each run prints per-epoch progress and a copy-paste RUN SUMMARY at the end (BEST =
shipped model, LAST-30 = noise-robust average). Best checkpoint is picked by a
held-out val corner metric with early stopping, so you don't have to guess epochs.

`train_scratch.py` runs on the same `bb-trainer-rocm` image (it has
torch/torchvision/onnx and our code never imports ultralytics). The lean
`Containerfile.scratch` (no ultralytics) exists for the Milestone-4 cut over;
build it with `npm run image:scratch` and select via `BB_SCRATCH_IMAGE`.

Once `public/plate-pose.onnx` exists, `detect.js` uses the pose model as the
preselector (4 corners directly, `POSE_CONF=0.5` = ~85% precision at ~95% recall,
the val-sweep sweet spot; the annotate UI has a live slider to explore it).
Pose-only: if the file is missing there is no auto-suggest and you mark corners
by hand.

## The loop

Better model -> better suggestions -> less dragging -> more/cleaner samples ->
retrain. Repeat until the corners land right without correction. More labels is
also the current lever for detection precision (the corner accuracy is already
good; false-positives are data-limited, not architecture-limited).
