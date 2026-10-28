"""Extrae fotogramas de tus vídeos de partidos para etiquetarlos.

Toma 1 fotograma cada `--every` segundos, saltándose los casi idénticos (balón parado,
descansos) para que el dataset sea variado.

    python extract_frames.py ../backend/data/matches/*/original.* --out dataset/raw --every 1.5
"""
from __future__ import annotations

import argparse
from pathlib import Path

import cv2
import numpy as np


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("videos", nargs="+", type=Path)
    ap.add_argument("--out", type=Path, default=Path("dataset/raw"))
    ap.add_argument("--every", type=float, default=1.5, help="segundos entre fotogramas")
    ap.add_argument("--min-diff", type=float, default=6.0, help="diferencia media mínima con el anterior")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    total = 0
    for video in args.videos:
        cap = cv2.VideoCapture(str(video))
        fps = cap.get(cv2.CAP_PROP_FPS) or 30
        step = max(1, int(round(fps * args.every)))
        prev_small = None
        idx = 0
        while True:
            ok = cap.grab()
            if not ok:
                break
            if idx % step == 0:
                ok, frame = cap.retrieve()
                if ok:
                    small = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (160, 90)).astype(np.float32)
                    if prev_small is None or np.abs(small - prev_small).mean() >= args.min_diff:
                        name = f"{video.parent.name}_{video.stem}_{idx:07d}.jpg"
                        cv2.imwrite(str(args.out / name), frame, [cv2.IMWRITE_JPEG_QUALITY, 92])
                        total += 1
                        prev_small = small
            idx += 1
        cap.release()
        print(f"{video}: {total} fotogramas acumulados")
    print(f"Listo: {total} imágenes en {args.out}")


if __name__ == "__main__":
    main()
