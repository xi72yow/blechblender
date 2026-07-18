#!/usr/bin/env python3
"""Re-export a trained scratch checkpoint to ONNX for the web app.

    python export_scratch.py [runs/plate-pose-scratch/best.pt]
"""
import os, sys, torch
from model import PlatePose, export_onnx

weights = sys.argv[1] if len(sys.argv) > 1 else "runs/plate-pose-scratch/best.pt"
out = "../public/plate-pose.onnx"   # served at /plate-pose.onnx, loaded by detect.js

ckpt = torch.load(weights, map_location="cpu", weights_only=False)
model = PlatePose(pretrained=False, variant=ckpt["cfg"]["variant"])
model.load_state_dict(ckpt["model"])
os.makedirs(os.path.dirname(out), exist_ok=True)
export_onnx(model, out)
print(f"exported {weights} -> {out}")
