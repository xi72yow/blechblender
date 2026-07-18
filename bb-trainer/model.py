#!/usr/bin/env python3
"""Clean-room anchor-free plate-corner pose detector (PyTorch + torchvision, BSD).

Architecture is the published FCOS/YOLOX/YOLOv8-pose lineage (see MODEL-PLAN.md);
NONE of the code is copied or adapted from Ultralytics. A torchvision MobileNetV3
backbone feeds a tiny top-down FPN and a shared anchor-free head. The head emits,
per grid cell across strides 8/16/32, a 13-channel vector:

    [ obj(1), box_ltrb(4), kpt_xy(8) ]

Raw training output is [B, 13, N] with N = 80*80 + 40*40 + 20*20 = 8400, laid out
channels-first and scale order P3,P4,P5 so detect.js can reconstruct the grid.
The export path bakes sigmoid(obj) and exp(box) into the graph; keypoints stay raw
offsets in stride units (center + offset*stride happens in JS).
"""
import torch
import torch.nn as nn
import torch.nn.functional as F
from torchvision.models import (
    mobilenet_v3_small, MobileNet_V3_Small_Weights,
    mobilenet_v3_large, MobileNet_V3_Large_Weights,
)

STRIDES = (8, 16, 32)


def make_anchors(size=640, strides=STRIDES, device="cpu"):
    """grid cell centers (px) and per-anchor stride, flattened row-major then
    concatenated in stride order. must match detect.js buildAnchors() exactly."""
    pts, strd = [], []
    for s in strides:
        n = size // s
        gy, gx = torch.meshgrid(
            torch.arange(n, device=device), torch.arange(n, device=device),
            indexing="ij",
        )
        cx = (gx.reshape(-1) + 0.5) * s
        cy = (gy.reshape(-1) + 0.5) * s
        pts.append(torch.stack([cx, cy], -1))
        strd.append(torch.full((n * n,), float(s), device=device))
    return torch.cat(pts), torch.cat(strd)   # [N,2], [N]


class ConvBNAct(nn.Module):
    def __init__(self, cin, cout, k=3, s=1):
        super().__init__()
        self.conv = nn.Conv2d(cin, cout, k, s, k // 2, bias=False)
        self.bn = nn.BatchNorm2d(cout)
        self.act = nn.SiLU(inplace=True)

    def forward(self, x):
        return self.act(self.bn(self.conv(x)))


class MobileBackbone(nn.Module):
    """torchvision MobileNetV3 features, tapped at strides 8/16/32. block indices
    are probed at build time so the code survives model/variant changes."""
    def __init__(self, variant="small", pretrained=True):
        super().__init__()
        if variant == "large":
            w = MobileNet_V3_Large_Weights.DEFAULT if pretrained else None
            net = mobilenet_v3_large(weights=w)
        else:
            w = MobileNet_V3_Small_Weights.DEFAULT if pretrained else None
            net = mobilenet_v3_small(weights=w)
        self.features = net.features
        self.idx, self.chs = self._probe()

    def _probe(self):
        x = torch.zeros(1, 3, 640, 640)
        last = {}
        with torch.no_grad():
            for i, b in enumerate(self.features):
                x = b(x)
                last[640 // x.shape[-1]] = (i, x.shape[1])   # keep last block per stride
        idx = tuple(last[s][0] for s in STRIDES)
        chs = tuple(last[s][1] for s in STRIDES)
        return idx, chs

    def forward(self, x):
        outs = []
        for i, b in enumerate(self.features):
            x = b(x)
            if i in self.idx:
                outs.append(x)
        # probe guarantees exactly the 3 tapped maps, in stride order
        return outs[0], outs[1], outs[2]


class FPN(nn.Module):
    """minimal top-down FPN: lateral 1x1 -> add upsampled -> 3x3 smooth."""
    def __init__(self, chs, out=64):
        super().__init__()
        self.l3 = nn.Conv2d(chs[0], out, 1)
        self.l4 = nn.Conv2d(chs[1], out, 1)
        self.l5 = nn.Conv2d(chs[2], out, 1)
        self.s3 = ConvBNAct(out, out)
        self.s4 = ConvBNAct(out, out)
        self.s5 = ConvBNAct(out, out)

    def forward(self, c3, c4, c5):
        p5 = self.l5(c5)
        p4 = self.l4(c4) + F.interpolate(p5, scale_factor=2, mode="nearest")
        p3 = self.l3(c3) + F.interpolate(p4, scale_factor=2, mode="nearest")
        return self.s3(p3), self.s4(p4), self.s5(p5)


class Head(nn.Module):
    """anchor-free head, shared across scales (FCOS-style)."""
    def __init__(self, ch=64):
        super().__init__()
        self.stem = nn.Sequential(ConvBNAct(ch, ch), ConvBNAct(ch, ch))
        self.obj = nn.Conv2d(ch, 1, 1)
        self.box = nn.Conv2d(ch, 4, 1)
        self.kpt = nn.Conv2d(ch, 8, 1)
        nn.init.constant_(self.obj.bias, -4.0)   # few positives -> low prior

    def forward(self, x):
        x = self.stem(x)
        return torch.cat([self.obj(x), self.box(x), self.kpt(x)], 1)  # [B,13,H,W]


class PlatePose(nn.Module):
    def __init__(self, variant="small", pretrained=True, width=64):
        super().__init__()
        self.cfg = {"variant": variant, "width": width}
        self.backbone = MobileBackbone(variant, pretrained)
        self.fpn = FPN(self.backbone.chs, width)
        self.head = Head(width)
        self.export = False

    def forward(self, x):
        feats = self.fpn(*self.backbone(x))
        p = torch.cat([self.head(f).flatten(2) for f in feats], 2)  # [B,13,N]
        if self.export:
            obj = p[:, 0:1].sigmoid()
            box = p[:, 1:5].clamp(-4, 4).exp()   # distances in stride units
            kpt = p[:, 5:13]                      # raw offsets in stride units
            p = torch.cat([obj, box, kpt], 1)
        return p


def export_onnx(model, path, size=640):
    """write an opset-12 ONNX with baked obj/box activations, static shapes."""
    model.eval()
    prev, model.export = model.export, True
    dummy = torch.zeros(1, 3, size, size)
    torch.onnx.export(
        model, dummy, path, opset_version=12,
        input_names=["images"], output_names=["output"], dynamic_axes=None,
    )
    model.export = prev
