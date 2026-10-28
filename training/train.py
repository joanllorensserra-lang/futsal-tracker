"""Entrena (ajuste fino) un detector de balón de fútbol sala a partir de pesos COCO.

    python train.py --data dataset/futsal/futsal_ball.yaml --model yolo11s.pt --epochs 100 --imgsz 1280

Al terminar copia best.pt a backend/models/futsal_ball.pt, y aparece en la app en
"Opciones avanzadas > Modelo de IA".
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

from ultralytics import YOLO


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--model", default="yolo11s.pt")
    ap.add_argument("--epochs", type=int, default=100)
    ap.add_argument("--imgsz", type=int, default=1280)
    ap.add_argument("--batch", type=int, default=-1, help="-1 = automático según la memoria de la GPU")
    ap.add_argument("--device", default=None)
    ap.add_argument("--name", default="futsal_ball")
    args = ap.parse_args()

    model = YOLO(args.model)
    model.train(
        data=args.data,
        epochs=args.epochs,
        imgsz=args.imgsz,       # el balón es pequeño: entrenar a alta resolución es clave
        batch=args.batch,
        device=args.device,
        name=args.name,
        patience=25,
        # Aumentos de datos adecuados para un balón: sin volteo vertical (el suelo siempre está abajo),
        # mosaico para ver más balones por imagen y algo de desenfoque/escala.
        fliplr=0.5,
        flipud=0.0,
        mosaic=1.0,
        close_mosaic=15,
        scale=0.5,
        degrees=0.0,
        hsv_v=0.4,
    )
    best = Path(model.trainer.best)
    dest = Path(__file__).resolve().parent.parent / "backend" / "models" / f"{args.name}.pt"
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(best, dest)
    print(f"Modelo copiado a {dest}")
    metrics = YOLO(dest).val(data=args.data, imgsz=args.imgsz)
    print(f"mAP50 = {metrics.box.map50:.3f}  mAP50-95 = {metrics.box.map:.3f}")


if __name__ == "__main__":
    main()
