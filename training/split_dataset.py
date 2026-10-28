"""Organiza imágenes + etiquetas YOLO en train/val y escribe futsal_ball.yaml.

Separa por PARTIDO (prefijo del nombre de archivo), no por fotograma: si fotogramas casi
iguales del mismo partido caen en train y val, la validación da resultados engañosamente buenos.

    python split_dataset.py --images dataset/raw --labels dataset/labels --out dataset/futsal --val 0.2
"""
from __future__ import annotations

import argparse
import random
import shutil
from collections import defaultdict
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", type=Path, required=True)
    ap.add_argument("--labels", type=Path, required=True)
    ap.add_argument("--out", type=Path, default=Path("dataset/futsal"))
    ap.add_argument("--val", type=float, default=0.2)
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()

    groups: dict[str, list[Path]] = defaultdict(list)
    for img in sorted(args.images.glob("*.jpg")):
        groups[img.stem.rsplit("_", 1)[0]].append(img)
    keys = sorted(groups)
    random.Random(args.seed).shuffle(keys)
    n_val = max(1, int(round(len(keys) * args.val))) if len(keys) > 1 else 0
    split = {k: ("val" if i < n_val else "train") for i, k in enumerate(keys)}
    if n_val == 0:
        print("Aviso: solo hay un partido; se separa por fotogramas (la validación será optimista).")

    counts = {"train": 0, "val": 0}
    for k, imgs in groups.items():
        for j, img in enumerate(imgs):
            s = split[k] if n_val else ("val" if j % 5 == 0 else "train")
            for sub in ("images", "labels"):
                (args.out / sub / s).mkdir(parents=True, exist_ok=True)
            shutil.copy2(img, args.out / "images" / s / img.name)
            lbl = args.labels / f"{img.stem}.txt"
            # Imagen sin .txt = sin balón visible (ejemplo negativo, también es útil).
            (args.out / "labels" / s / f"{img.stem}.txt").write_text(lbl.read_text() if lbl.exists() else "")
            counts[s] += 1

    yaml = args.out / "futsal_ball.yaml"
    yaml.write_text(f"path: {args.out.resolve()}\ntrain: images/train\nval: images/val\nnames:\n  0: ball\n")
    print(f"train={counts['train']} val={counts['val']} -> {yaml}")


if __name__ == "__main__":
    main()
