"""Descarga el modelo YOLO11n oficial en ONNX (COCO, incluye la clase "sports ball").

    python scripts/download_models.py

Para modelos mayores (más precisos con balones pequeños) instala requirements-torch.txt y exporta:
    yolo export model=yolo11s.pt format=onnx dynamic=True   # o yolo11m.pt
y copia el .onnx a backend/models/.
"""
from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import config  # noqa: E402

URL = "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.onnx"


def main() -> None:
    config.ensure_dirs()
    dest = config.MODELS_DIR / "yolo11n.onnx"
    if dest.exists():
        print(f"Ya existe {dest}")
        return
    print(f"Descargando {URL} ...")
    tmp = dest.with_suffix(".part")
    urllib.request.urlretrieve(URL, tmp)
    tmp.replace(dest)
    print(f"Guardado en {dest} ({dest.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
