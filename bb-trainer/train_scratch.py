#!/usr/bin/env python3
"""Train the clean-room plate-pose detector from scratch (no ultralytics).

Env knobs (mirrors the old train.py style):
    EPOCHS, BATCH, DEVICE ("0"/"cpu"/""=auto), LR, BACKBONE (small|large),
    PRETRAINED (1/0), AMP (1/0), OVERFIT (1 = sanity-overfit one batch), WORKERS,
    PATIENCE (early-stop epochs, 0=off), VAL_FRAC (held-out fraction).

Trains on a deterministic 70/30 split, picks the best checkpoint by VAL corner
error (not train loss, which overfits 122 samples), early-stops on PATIENCE.
Saves runs/plate-pose-scratch/best.pt and exports ONNX to ../public/plate-pose.onnx
(opset 12), the exact path detect.js loads.

    podman run --rm --shm-size=8g --device /dev/kfd --device /dev/dri ... \
      bb-trainer-scratch python train_scratch.py
"""
import os, math, shutil, time
import torch
from torch.utils.data import DataLoader
from torchvision.ops import nms
from model import PlatePose, export_onnx
from dataset import PlateDataset, collate
from loss import PoseLoss


def env_int(k, d): return int(os.environ.get(k, d))
def env_flt(k, d): return float(os.environ.get(k, d))
def env_flag(k, d): return os.environ.get(k, d) not in ("0", "false", "")


def pick_device():
    d = os.environ.get("DEVICE", "")
    if d == "cpu":
        return torch.device("cpu")
    if d == "" and not torch.cuda.is_available():
        return torch.device("cpu")
    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def make_loader(ds, batch, workers, dev, shuffle):
    return DataLoader(ds, batch_size=batch, shuffle=shuffle, num_workers=workers,
                      collate_fn=collate, drop_last=False, pin_memory=(dev.type == "cuda"),
                      persistent_workers=(workers > 0), prefetch_factor=4 if workers else None)


@torch.no_grad()
def evaluate(model, crit, dl, dev, conf=0.4, iou=0.4):
    # runs the real inference path (threshold + NMS, same conf/iou as detect.js),
    # then greedy-matches kept detections to GTs by center distance. reports val
    # loss, corner error on matches, recall, precision, and false-positives/image
    # so the "many boxes, one plate" precision problem is actually visible.
    model.eval()
    tot, nb, imgs_seen, errs = 0.0, 0, 0, []
    tp, fp, gts = 0, 0, 0
    for imgs, targets in dl:
        imgs = imgs.to(dev, non_blocking=True)
        pred = model(imgs)
        _, stats = crit(pred, targets)
        tot += stats[0].item(); nb += 1
        boxes, kpts = crit._decode(pred)             # [B,N,4],[B,N,4,2]
        score = pred[:, 0, :].sigmoid()
        for b in range(imgs.shape[0]):
            imgs_seen += 1
            gtk = targets[b]["kpts"].to(dev)
            gtb = targets[b]["boxes"].to(dev)
            M = gtk.shape[0]; gts += M
            keep = score[b] > conf
            if keep.sum() == 0:
                continue
            kb, ks, kk = boxes[b][keep], score[b][keep], kpts[b][keep]
            sel = nms(kb, ks, iou)
            kk = kk[sel]                             # kept detections [K,4,2]
            if M == 0:
                fp += kk.shape[0]; continue
            gc = gtk.mean(1)                         # [M,2]
            gw = (gtb[:, 2] - gtb[:, 0]).clamp(min=1)
            used = torch.zeros(M, dtype=torch.bool, device=dev)
            for k in range(kk.shape[0]):
                d = (gc - kk[k].mean(0)).pow(2).sum(1).sqrt()
                d = torch.where(used, torch.full_like(d, 1e9), d)
                j = d.argmin()
                if d[j] < gw[j]:                     # within one plate width -> hit
                    used[j] = True; tp += 1
                    errs.append(((kk[k] - gtk[j]).pow(2).sum(1).sqrt().mean() / gw[j]).item())
                else:
                    fp += 1
    model.train()
    me = sum(errs) / len(errs) if errs else float("nan")
    return {"loss": tot / max(1, nb), "corner": me,
            "recall": tp / max(1, gts), "prec": tp / max(1, tp + fp),
            "fp_img": fp / max(1, imgs_seen)}


def main():
    epochs = env_int("EPOCHS", 350)
    batch = env_int("BATCH", 16)
    lr = env_flt("LR", 1e-3)
    workers = env_int("WORKERS", 6)
    patience = env_int("PATIENCE", 50)
    val_frac = env_flt("VAL_FRAC", 0.3)
    ship_conf = env_flt("POSE_CONF", 0.5)   # shipped detect.js threshold; metrics report here
    overfit = env_flag("OVERFIT", "0")
    dev = pick_device()
    print(f"device={dev} epochs={epochs} batch={batch} lr={lr} overfit={overfit}")

    variant = os.environ.get("BACKBONE", "large")   # large backbone: sharper corners
    model = PlatePose(variant=variant, pretrained=env_flag("PRETRAINED", "1")).to(dev)
    crit = PoseLoss(
        assigner=os.environ.get("ASSIGNER", "simota"),
        kpt_loss=os.environ.get("KPT_LOSS", "oks"),   # oks = scale-normalized corner loss (best)
        oks_sigma=env_flt("OKS_SIGMA", 0.1),
        w_kpt=env_flt("W_KPT", 5.0),
    ).to(dev)
    # simota needs sane boxes first (dynamic-k ~1 on a random head starves obj),
    # so warm up with dense center sampling, then switch to simota to refine
    target_assign = crit.assigner
    warmup_assign = env_int("WARMUP_ASSIGN", 20) if target_assign == "simota" else 0
    # oks vanishes when corners are still far off, so warm up on dense L1 first
    target_kpt = crit.kpt_loss
    warmup_kpt = env_int("WARMUP_KPT", 20) if target_kpt == "oks" else 0
    print(f"assigner={target_assign}"
          + (f" (center warmup {warmup_assign} ep)" if warmup_assign else "")
          + f"  kpt_loss={target_kpt}"
          + (f" (l1 warmup {warmup_kpt} ep)" if warmup_kpt else "")
          + f"  w_kpt={crit.w_kpt}")
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=5e-4)

    if overfit:
        ds = PlateDataset("dataset", split="all", mosaic_p=0, mixup_p=0)
        ds.train = False   # deterministic single batch
        return _overfit(model, crit, opt, make_loader(ds, batch, workers, dev, True), dev)

    ds_tr = PlateDataset("dataset", split="train", val_frac=val_frac)
    ds_va = PlateDataset("dataset", split="val", val_frac=val_frac)
    print(f"dataset: {len(ds_tr)} train / {len(ds_va)} val")
    dl_tr = make_loader(ds_tr, batch, workers, dev, True)
    dl_va = make_loader(ds_va, batch, workers, dev, False)

    warmup = max(1, epochs // 20)
    def lr_at(e):
        if e < warmup:
            return (e + 1) / warmup
        t = (e - warmup) / max(1, epochs - warmup)
        return 0.01 + 0.5 * (1 - 0.01) * (1 + math.cos(math.pi * t))
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_at)

    use_amp = env_flag("AMP", "1") and dev.type == "cuda"   # fp16 on gpu, no-op on cpu
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

    os.makedirs("runs/plate-pose-scratch", exist_ok=True)
    best_err, best_ep, stale, best_m, mlog = float("inf"), 0, 0, None, []
    t0 = time.time()
    for e in range(epochs):
        crit.assigner = "center" if e < warmup_assign else target_assign
        crit.kpt_loss = "l1" if e < warmup_kpt else target_kpt
        model.train()
        agg = torch.zeros(5, device=dev)   # total,obj,box,kpt,pos accumulated on gpu
        n = 0
        for imgs, targets in dl_tr:
            imgs = imgs.to(dev, non_blocking=True)
            opt.zero_grad()
            with torch.amp.autocast("cuda", enabled=use_amp):
                pred = model(imgs)
                loss, stats = crit(pred, targets)
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 10.0)
            scaler.step(opt)
            scaler.update()
            agg += stats; n += 1
        sched.step()
        a = (agg / max(1, n)).tolist()
        m = evaluate(model, crit, dl_va, dev, conf=ship_conf)
        print(f"epoch {e+1}/{epochs} lr={sched.get_last_lr()[0]:.2e} "
              f"train={a[0]:.4f} val={m['loss']:.4f} corner={100*m['corner']:.1f}% "
              f"recall={100*m['recall']:.0f}% prec={100*m['prec']:.0f}% "
              f"fp/img={m['fp_img']:.1f}")
        mlog.append(m)
        if m["corner"] < best_err:
            best_err, best_ep, stale, best_m = m["corner"], e + 1, 0, m
            torch.save({"model": model.state_dict(), "cfg": model.cfg},
                       "runs/plate-pose-scratch/best.pt")
        else:
            stale += 1
            if patience and stale >= patience:
                print(f"early stop: no val improvement for {patience} epochs")
                break

    print(f"done -> best val_corner {100*best_err:.1f}% at epoch {best_ep}")
    if not env_flag("NO_EXPORT", "0"):   # smoke runs set NO_EXPORT=1 to not ship
        # export the best weights
        ckpt = torch.load("runs/plate-pose-scratch/best.pt", map_location="cpu",
                          weights_only=False)   # our own checkpoint, carries cfg dict
        model = PlatePose(pretrained=False, variant=ckpt["cfg"]["variant"])
        model.load_state_dict(ckpt["model"])
        out = "../public/plate-pose.onnx"
        os.makedirs(os.path.dirname(out), exist_ok=True)
        export_onnx(model, out)
        print(f"exported -> {out}")

    # ---- copy-paste summary block: best + noise-robust tail + operating-point sweep ----
    wall = time.time() - t0
    k = min(30, len(mlog)); tail = mlog[-k:]
    avg = lambda key: sum(x[key] for x in tail) / max(1, len(tail))
    bm = best_m or {"loss": float("nan"), "corner": float("nan"), "recall": 0, "prec": 0, "fp_img": 0}
    cfg = (f"backbone={variant} assigner={target_assign}"
           + (f"+{warmup_assign}wu" if warmup_assign else "")
           + f" kpt={target_kpt}" + (f"+{warmup_kpt}wu" if warmup_kpt else "")
           + f" w_kpt={crit.w_kpt} epochs={epochs} batch={batch} lr={lr} amp={'on' if use_amp else 'off'}")
    # threshold sweep on the best checkpoint: how POSE_CONF trades recall <-> precision
    ck = torch.load("runs/plate-pose-scratch/best.pt", map_location=dev, weights_only=False)
    bmdl = PlatePose(pretrained=False, variant=ck["cfg"]["variant"]).to(dev)
    bmdl.load_state_dict(ck["model"])
    confs = sorted({0.3, 0.4, 0.5, 0.6, 0.7, round(ship_conf, 2)})
    sweep = [(c, evaluate(bmdl, crit, dl_va, dev, conf=c)) for c in confs]
    print("\n===================== RUN SUMMARY =====================")
    print(f"config : {cfg}")
    print(f"data   : {len(ds_tr)} train / {len(ds_va)} val   (ran {len(mlog)} ep, wall {wall:.0f}s)")
    print(f"BEST   : ep {best_ep}  val={bm['loss']:.3f}  corner={100*bm['corner']:.1f}%  "
          f"recall={100*bm['recall']:.0f}%  prec={100*bm['prec']:.0f}%  fp/img={bm['fp_img']:.2f}   @conf {ship_conf:.2f}")
    print(f"LAST-{k}: corner={100*avg('corner'):.1f}%  recall={100*avg('recall'):.0f}%  "
          f"prec={100*avg('prec'):.0f}%  fp/img={avg('fp_img'):.2f}   <- noise-robust, trust this")
    print(f"sweep  : operating point on held-out val, * = shipped POSE_CONF")
    print(f"         {'conf':>4} {'corner':>7} {'recall':>7} {'prec':>6} {'fp/img':>7}")
    for c, r in sweep:
        star = "*" if abs(c - ship_conf) < 1e-6 else " "
        print(f"        {star}{c:>4.2f} {100*r['corner']:>6.1f}% {100*r['recall']:>6.0f}% "
              f"{100*r['prec']:>5.0f}% {r['fp_img']:>7.2f}")
    print("=======================================================")


def _overfit(model, crit, opt, dl, dev):
    imgs, targets = next(iter(dl))
    imgs = imgs.to(dev)
    model.train()
    for step in range(400):
        opt.zero_grad()
        loss, stats = crit(model(imgs), targets)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 10.0)
        opt.step()
        if step % 20 == 0:
            s = stats.tolist()
            print(f"step {step} loss={s[0]:.4f} obj={s[1]:.4f} "
                  f"box={s[2]:.4f} kpt={s[3]:.4f} pos={int(s[4])}")
    print("overfit done (loss should be near zero)")


if __name__ == "__main__":
    main()
