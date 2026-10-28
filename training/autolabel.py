"""Pre-etiquetado automático: usa el modelo actual para proponer cajas del balón.

Genera etiquetas en formato YOLO (una .txt por imagen) que luego REVISAS y corriges en
CVAT / Label Studio / Roboflow. Corregir es 5-10 veces más rápido que dibujar desde cero.
Cada iteración (entrenar -> pre-etiquetar más fotogramas -> corregir) mejora el modelo.

    python autolabel.py dataset/raw --model yolo11m.pt --conf 0.2
"""
from __future__ import annotations

import argparse
from pathlib import Path

from ultralytics import YOLO


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("images", type=Path)
    ap.add_argument("--model", default="yolo11m.pt")
    ap.add_argument("--conf", type=float, default=0.2)
    ap.add_argument("--imgsz", type=int, default=1280)
    args = ap.parse_args()

    model = YOLO(args.model)
    names = {i: n.lower() for i, n in model.names.items()}
    ball_ids = [i for i, n in names.items() if n == "sports ball" or "ball" in n]
    labels_dir = args.images.parent / "labels_auto"
    labels_dir.mkdir(exist_ok=True)
    images = sorted(p for p in args.images.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
    with_ball = 0
    for i in range(0, len(images), 16):
        batch = images[i:i + 16]
        for img, r in zip(batch, model.predict([str(p) for p in batch], imgsz=args.imgsz, conf=args.conf,
                                               classes=ball_ids, verbose=False)):
            lines = []
            for (x, y, w, h), c in zip(r.boxes.xywhn.tolist(), r.boxes.conf.tolist()):
                # Clase 0 = "ball" en el dataset propio. Solo la caja más probable: hay un balón en juego.
                lines.append((c, f"0 {x:.6f} {y:.6f} {w:.6f} {h:.6f}"))
            lines.sort(reverse=True)
            (labels_dir / f"{img.stem}.txt").write_text("\n".join(l for _, l in lines[:1]))
            with_ball += bool(lines)
        print(f"{min(i + 16, len(images))}/{len(images)}")
    print(f"Etiquetas propuestas en {labels_dir} ({with_ball} imágenes con balón). ¡Revísalas antes de entrenar!")


if __name__ == "__main__":
    main()
