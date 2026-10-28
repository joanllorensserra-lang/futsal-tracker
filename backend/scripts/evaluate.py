"""Ejecuta la detección REAL (YOLO) + seguimiento sobre un vídeo y, si existe un ground truth
(<video>.truth.json, p. ej. el que genera make_synthetic_clip.py), mide el error.

    python scripts/evaluate.py data/synthetic.mp4 --model yolo11s.pt --imgsz 1280
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.pipeline.analyze import AnalysisSettings, run_analysis  # noqa: E402
from app.pipeline.video_io import probe  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("video", type=Path)
    ap.add_argument("--out", type=Path, default=None, help="carpeta de salida (por defecto junto al vídeo)")
    for k, v in vars(AnalysisSettings()).items():
        ap.add_argument(f"--{k.replace('_', '-')}", type=type(v) if not isinstance(v, bool) else str, default=None)
    args = ap.parse_args()

    out = args.out or args.video.with_suffix("")
    out.mkdir(parents=True, exist_ok=True)
    settings = AnalysisSettings.from_dict({k: getattr(args, k) for k in vars(AnalysisSettings())})
    info = probe(args.video)
    print(f"Vídeo: {info.width}x{info.height} {info.fps} fps {info.duration:.1f} s")
    t0 = time.time()

    def progress(stage, frac):
        print(f"\r{stage:<25} {frac * 100:5.1f}%", end="", flush=True)

    result = run_analysis(out, args.video, info, settings, progress, threading.Event())
    print(f"\nTiempo: {time.time() - t0:.1f} s  ->  {out}")
    print(json.dumps(result["stats"], indent=1))

    truth_path = args.video.with_suffix(".truth.json")
    if truth_path.exists():
        truth = json.loads(truth_path.read_text())["points"]
        track = json.loads((out / "track.json").read_text())
        sx = track["width"] / info.width
        errs, found, visible = [], 0, 0
        for gt, p in zip(truth, track["points"]):
            if not gt["visible"]:
                continue
            visible += 1
            if p[0] != "lost":
                found += 1
                errs.append(math.hypot(p[1] / sx - gt["x"], p[2] / sx - gt["y"]))
        errs.sort()
        print(f"Balón visible en {visible} fotogramas; seguido en {found} ({found / max(visible, 1):.1%})")
        if errs:
            print(f"Error medio {sum(errs) / len(errs):.1f}px · mediana {errs[len(errs) // 2]:.1f}px · "
                  f"p95 {errs[int(len(errs) * 0.95)]:.1f}px")


if __name__ == "__main__":
    main()
