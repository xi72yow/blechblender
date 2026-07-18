#!/usr/bin/env python3
"""Fine-tune YOLOv8n-pose to predict a plate's 4 corner keypoints.

Transfer-learns from the COCO-pose backbone; the pose head is re-initialised for
our kpt_shape [4,3] (data.yaml). Good first results need roughly 50-100 labelled
samples; keep annotating and re-train to improve.

    podman build -f Containerfile -t bb-trainer .
    podman run --rm -v "$PWD":/work bb-trainer python train.py
    # GPU: add --device 0 and use a CUDA base image / --gpus all
"""
import os
from ultralytics import YOLO, settings

# resolve dataset paths relative to this folder, not ultralytics' global ~/datasets
settings.update({"datasets_dir": os.getcwd()})

EPOCHS = int(os.environ.get("EPOCHS", 100))
IMGSZ = int(os.environ.get("IMGSZ", 640))
BATCH = int(os.environ.get("BATCH", 16))
DEVICE = os.environ.get("DEVICE", "")   # "0" = first GPU (ROCm shows as cuda), "cpu", "" = auto

model = YOLO("yolov8n-pose.pt")   # COCO-pose weights; head adapts to 4 keypoints
model.train(
    data="dataset/data.yaml",
    epochs=EPOCHS,
    imgsz=IMGSZ,
    batch=BATCH,
    device=DEVICE or None,
    patience=30,
    project=os.path.join(os.getcwd(), "runs"),   # absolute -> lands in the mounted volume
    name="plate-pose",
    exist_ok=True,
)
print("done -> runs/plate-pose/weights/best.pt")
