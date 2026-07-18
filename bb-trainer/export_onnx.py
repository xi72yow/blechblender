#!/usr/bin/env python3
"""Export a trained pose model to ONNX and drop it into the web app's assets.

    podman run --rm -v "$PWD":/work bb-trainer python export_onnx.py
    # optional: pass a specific weights path
    python export_onnx.py runs/plate-pose/weights/best.pt
"""
import os, sys, shutil
from ultralytics import YOLO

weights = sys.argv[1] if len(sys.argv) > 1 else "runs/plate-pose/weights/best.pt"
out = "../public/plate-pose.onnx"   # served at /plate-pose.onnx, loaded by detect.js

os.makedirs(os.path.dirname(out), exist_ok=True)
model = YOLO(weights)
path = model.export(format="onnx", opset=12, imgsz=640, dynamic=False, simplify=True)
shutil.copy(path, out)
print(f"exported {path} -> {out}")
