"""Configuración del servidor (variables de entorno con valores por defecto razonables)."""
from __future__ import annotations

import importlib.util
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

# Carpeta donde se guardan los partidos (vídeo original + resultados).
DATA_DIR = Path(os.environ.get("FUTSAL_DATA_DIR", BASE_DIR / "data")).resolve()
MATCHES_DIR = DATA_DIR / "matches"

# Carpeta de modelos propios (.pt entrenados para fútbol sala).
MODELS_DIR = Path(os.environ.get("FUTSAL_MODELS_DIR", BASE_DIR / "models")).resolve()

HAS_TORCH = importlib.util.find_spec("ultralytics") is not None


def _default_model() -> str:
    """Modelo por defecto.

    - Con PyTorch/Ultralytics instalado: yolo11s.pt (se descarga solo; pesos COCO, clase 32 "sports ball").
    - Sin PyTorch: el primer .onnx de la carpeta de modelos (scripts/download_models.py descarga yolo11n.onnx).
    Un modelo entrenado con vídeos de fútbol sala (ver training/) funciona mucho mejor que los genéricos.
    """
    if os.environ.get("FUTSAL_MODEL"):
        return os.environ["FUTSAL_MODEL"]
    custom = sorted(MODELS_DIR.glob("futsal*.pt" if HAS_TORCH else "futsal*.onnx"))
    if custom:
        return custom[0].name
    if HAS_TORCH:
        return "yolo11s.pt"
    onnx = sorted(MODELS_DIR.glob("*.onnx"))
    return onnx[0].name if onnx else "yolo11n.onnx"


DEFAULT_MODEL = _default_model()

# "cuda", "mps", "cpu" o vacío para autodetectar.
DEVICE = os.environ.get("FUTSAL_DEVICE", "")

# Frontend compilado (npm run build) que sirve el propio backend en producción.
FRONTEND_DIST = Path(os.environ.get("FUTSAL_FRONTEND_DIST", BASE_DIR.parent / "frontend" / "dist")).resolve()

FFMPEG = os.environ.get("FFMPEG_BIN", "ffmpeg")
FFPROBE = os.environ.get("FFPROBE_BIN", "ffprobe")


def ensure_dirs() -> None:
    MATCHES_DIR.mkdir(parents=True, exist_ok=True)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
