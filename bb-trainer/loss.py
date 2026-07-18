#!/usr/bin/env python3
"""Anchor-free label assignment + the three loss terms.

Two assigners, chosen at construction:
  - "simota" (default): the dynamic YOLOX assigner. Per step it scores each
    candidate cell against every GT by obj-confidence + IoU (+ a centre prior),
    then gives each GT its own dynamic-k best-cost cells. Positives correlate
    with prediction quality, so confidence sharpens and false positives drop.
  - "center": static FCOS centre sampling (a cell is positive if its centre lies
    in the GT box and within center_radius*stride). Kept for A/B comparison.
Both fall back to the nearest anchor for plates smaller than a cell.

Losses: sigmoid focal obj over all cells, CIoU box on positives (both torchvision,
BSD), smooth-L1 keypoints normalized by box size on positives. Decode mirrors
model/export/detect.js exactly: dist = exp(box_raw)*stride, kpt = center + off*stride.
"""
import torch
import torch.nn as nn
import torch.nn.functional as F
from torchvision.ops import complete_box_iou_loss, sigmoid_focal_loss, box_iou
from model import make_anchors


class PoseLoss(nn.Module):
    def __init__(self, size=640, center_radius=2.5, assigner="simota",
                 kpt_loss="l1", oks_sigma=0.1,
                 w_obj=1.0, w_box=5.0, w_kpt=5.0):
        super().__init__()
        self.size, self.radius, self.assigner = size, center_radius, assigner
        self.kpt_loss, self.oks_sigma = kpt_loss, oks_sigma
        self.w_obj, self.w_box, self.w_kpt = w_obj, w_box, w_kpt
        pts, strd = make_anchors(size)
        self.register_buffer("points", pts)     # [N,2]
        self.register_buffer("strides", strd)    # [N]

    def _kpt_loss(self, pk, gk, gb):
        # pk,gk [p,4,2] corners px; gb [p,4] gt box xyxy. summed over positives.
        if self.kpt_loss == "oks":
            # OKS loss (YOLO-Pose, arXiv 2204.06806): scale-normalized, bounded,
            # matches the eval metric better than raw L1. area = object scale s^2.
            d2 = (pk - gk).pow(2).sum(-1)                                  # [p,4]
            area = ((gb[:, 2] - gb[:, 0]) * (gb[:, 3] - gb[:, 1])).clamp(min=1)
            oks = torch.exp(-d2 / (2 * area[:, None] * self.oks_sigma ** 2 + 1e-9))
            return (1 - oks).sum()
        # default: smooth-L1 on corners normalized by box size
        wh = (gb[:, 2:4] - gb[:, 0:2]).clamp(min=1)                        # [p,2]
        err = (pk - gk) / wh[:, None, :]                                   # [p,4,2]
        return F.smooth_l1_loss(err, torch.zeros_like(err), reduction="sum")

    def _decode(self, pred):
        # pred [B,13,N] raw -> boxes [B,N,4] xyxy, kpts [B,N,4,2] (px)
        p = pred.permute(0, 2, 1)               # [B,N,13]
        pts, s = self.points, self.strides      # [N,2],[N]
        dist = p[..., 1:5].clamp(-4, 4).exp() * s[None, :, None]   # l,t,r,b
        cx, cy = pts[:, 0], pts[:, 1]
        x1 = cx - dist[..., 0]; y1 = cy - dist[..., 1]
        x2 = cx + dist[..., 2]; y2 = cy + dist[..., 3]
        boxes = torch.stack([x1, y1, x2, y2], -1)
        off = p[..., 5:13].reshape(*p.shape[:2], 4, 2)             # [B,N,4,2]
        kpts = pts[None, :, None, :] + off * s[None, :, None, None]
        return boxes, kpts

    @torch.no_grad()
    def _assign(self, gt_boxes):
        # gt_boxes [M,4] xyxy -> per-anchor gt index (-1 = negative), fully
        # vectorized over the [N,M] anchor x gt grid (no python loops)
        N = self.points.shape[0]
        M = gt_boxes.shape[0]
        if M == 0:
            return self.points.new_full((N,), -1, dtype=torch.long)
        cx = self.points[:, 0:1]                     # [N,1]
        cy = self.points[:, 1:2]
        x1, y1, x2, y2 = gt_boxes.unbind(1)          # each [M]
        gx, gy = (x1 + x2) / 2, (y1 + y2) / 2        # [M]
        r = (self.radius * self.strides)[:, None]    # [N,1]
        inside = (cx > x1) & (cx < x2) & (cy > y1) & (cy < y2)     # [N,M]
        near = ((cx - gx).abs() < r) & ((cy - gy).abs() < r)      # [N,M]
        cand = inside & near
        # tiny plates (smaller than a cell): force each empty GT's nearest anchor
        empty = ~cand.any(0)                                       # [M]
        if empty.any():
            d = (cx - gx).pow(2) + (cy - gy).pow(2)               # [N,M]
            ei = empty.nonzero(as_tuple=True)[0]
            cand[d[:, ei].argmin(0), ei] = True
        # ambiguity: a cell in several GTs takes the smallest-area one
        areas = (x2 - x1).clamp(min=1) * (y2 - y1).clamp(min=1)   # [M]
        cost = torch.where(cand, areas[None].expand(N, M),
                           areas.new_full((N, M), float("inf")))
        best = cost.argmin(1)                                      # [N]
        return torch.where(cand.any(1), best, torch.full_like(best, -1))

    @torch.no_grad()
    def _assign_simota(self, boxes, obj_logits, gt_boxes):
        # boxes [N,4] decoded, obj_logits [N], gt_boxes [M,4] -> per-anchor gt
        # index (-1 = negative). dynamic YOLOX/SimOTA assignment.
        N = self.points.shape[0]
        M = gt_boxes.shape[0]
        assigned = self.points.new_full((N,), -1, dtype=torch.long)
        if M == 0:
            return assigned
        cx = self.points[:, 0:1]; cy = self.points[:, 1:2]         # [N,1]
        x1, y1, x2, y2 = gt_boxes.unbind(1)                        # [M]
        gcx, gcy = (x1 + x2) / 2, (y1 + y2) / 2
        in_box = (cx > x1) & (cx < x2) & (cy > y1) & (cy < y2)     # [N,M]
        r = (self.radius * self.strides)[:, None]                  # [N,1]
        in_ctr = ((cx - gcx).abs() < r) & ((cy - gcy).abs() < r)   # [N,M]
        cand = in_box | in_ctr
        # tiny plates: force each candidate-less GT its nearest anchor
        empty = ~cand.any(0)
        if empty.any():
            d = (cx - gcx).pow(2) + (cy - gcy).pow(2)              # [N,M]
            ei = empty.nonzero(as_tuple=True)[0]
            cand[d[:, ei].argmin(0), ei] = True
        idx = cand.any(1).nonzero(as_tuple=True)[0]                # [P] candidates
        P = idx.shape[0]
        iou = box_iou(boxes[idx].float(), gt_boxes.float()).clamp(min=1e-8)  # [P,M]
        obj = obj_logits[idx].float()                             # [P] logits
        # cost of calling this cell a plate; logits form is autocast-safe
        obj_cost = F.binary_cross_entropy_with_logits(
            obj, torch.ones_like(obj), reduction="none")[:, None].expand(P, M)
        centre = (~(in_box & in_ctr)[idx]).float() * 1e5           # prefer central
        cost = obj_cost + 3.0 * (-torch.log(iou)) + centre         # [P,M]
        # dynamic-k, vectorized (no per-GT python loop / host syncs): each GT
        # claims its k lowest-cost cells, k = floor(sum of its top IoUs), >=1.
        mk = min(10, P)
        dyn_k = iou.topk(mk, dim=0).values.sum(0).clamp(min=1).floor()   # [M]
        order = cost.topk(mk, dim=0, largest=False).indices             # [mk,M] anchor idx
        rank = torch.arange(mk, device=cost.device)[:, None]            # [mk,1]
        take = rank < dyn_k[None, :]                                    # [mk,M] keep first k
        cols = torch.arange(M, device=cost.device)[None, :].expand(mk, M)
        match = torch.zeros(P, M, device=cost.device)
        match[order[take], cols[take]] = 1.0
        # a cell claimed by several GTs -> keep the lowest-cost one (branch-free)
        masked = torch.where(match > 0, cost, torch.full_like(cost, float("inf")))
        pos = match.sum(1) > 0                                          # [P]
        assigned[idx[pos]] = masked[pos].argmin(1)
        return assigned

    def forward(self, pred, targets):
        boxes, kpts = self._decode(pred)          # [B,N,4], [B,N,4,2]
        B, N = pred.shape[0], pred.shape[2]
        obj_logit = pred[:, 0, :]                  # [B,N]
        obj_t = torch.zeros_like(obj_logit)
        box_l = pred.new_zeros(())
        kpt_l = pred.new_zeros(())
        npos = pred.new_zeros(())   # tensor accumulator, no host sync in the loop
        for b in range(B):
            gtb = targets[b]["boxes"].to(pred.device)
            gtk = targets[b]["kpts"].to(pred.device)
            a = self._assign_simota(boxes[b], obj_logit[b], gtb) \
                if self.assigner == "simota" else self._assign(gtb)
            pos = a >= 0
            obj_t[b, pos] = 1.0
            if pos.any():
                gi = a[pos]
                pb, tb = boxes[b, pos], gtb[gi]
                box_l = box_l + complete_box_iou_loss(pb, tb, reduction="sum")
                kpt_l = kpt_l + self._kpt_loss(kpts[b, pos], gtk[gi], tb)
                npos = npos + pos.sum()
        denom = npos.clamp(min=1)
        # focal BCE (FCOS-style, torchvision BSD) so the ~8k easy negatives don't
        # drown the few positives; normalized by positive count like box/kpt
        obj_l = sigmoid_focal_loss(obj_logit, obj_t, alpha=0.25, gamma=2.0,
                                   reduction="sum") / denom
        box_l = box_l / denom
        kpt_l = kpt_l / denom
        total = self.w_obj * obj_l + self.w_box * box_l + self.w_kpt * kpt_l
        # detached stats stacked so the train loop can sync once per epoch
        stats = torch.stack([total.detach(), obj_l.detach(),
                             box_l.detach(), kpt_l.detach(), npos.detach()])
        return total, stats
