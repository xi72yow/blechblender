# public/

Static assets served at the site root. The trained corner model goes here:

    plate-pose.onnx   ← bb-trainer/export_onnx.py copies it here

When present, src/detect.js loads it (4 corner keypoints directly). Until then
the app falls back to the bundled box detector + heuristic refine.
