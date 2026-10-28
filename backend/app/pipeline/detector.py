"""Detección real del balón con YOLO (Ultralytics), con PyTorch (.pt) u ONNX Runtime (.onnx).

- Con los pesos COCO oficiales (yolo11n/s/m/l/x.pt) se usa la clase 32 "sports ball".
- Con un modelo propio entrenado para fútbol sala se usan las clases cuyo nombre contiene "ball"
  (o "balon"/"pelota").

El balón en un plano general de pista ocupa muy pocos píxeles, así que el detector puede
trocear el fotograma en `tiles` ventanas horizontales solapadas (inferencia por teselas),
lo que multiplica la resolución efectiva que ve la red.
"""
from __future__ import annotations

import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .. import config

BALL_NAME_HINTS = ("sports ball", "ball", "balon", "balón", "pelota")


@dataclass
class Detection:
    x: float  # centro, píxeles
    y: float
    w: float
    h: float
    conf: float

    def to_list(self) -> list[float]:
        return [round(self.x, 1), round(self.y, 1), round(self.w, 1), round(self.h, 1), round(self.conf, 3)]

    @staticmethod
    def from_list(v: list[float]) -> "Detection":
        return Detection(*v)


def pick_device(preferred: str = "") -> str:
    if preferred:
        return preferred
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda:0"
        if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            return "mps"
    except Exception:  # pragma: no cover - torch siempre está con ultralytics
        pass
    return "cpu"


def runtime_description(model: str) -> str:
    if model.lower().endswith(".onnx"):
        try:
            import onnxruntime as ort

            prov = ort.get_available_providers()
            return "cuda" if "CUDAExecutionProvider" in prov else "coreml" if "CoreMLExecutionProvider" in prov else "cpu"
        except ImportError:
            return "sin onnxruntime"
    return pick_device(config.DEVICE)


def resolve_model_path(name: str) -> str:
    """Busca primero en la carpeta de modelos propios; si no, deja que Ultralytics lo descargue."""
    local = config.MODELS_DIR / name
    if local.exists():
        return str(local)
    if Path(name).exists():
        return name
    return name


def ball_class_ids(names: dict[int, str]) -> list[int]:
    exact = [i for i, n in names.items() if n.lower() == "sports ball"]
    if exact:
        return exact
    ids = [i for i, n in names.items() if any(h in n.lower() for h in BALL_NAME_HINTS)]
    if not ids:
        raise ValueError(f"El modelo no tiene ninguna clase de balón. Clases: {list(names.values())[:20]}")
    return ids


def tile_windows(width: int, height: int, tiles: int, overlap: float = 0.15) -> list[tuple[int, int, int, int]]:
    """Ventanas (x0, y0, x1, y1) que cubren el fotograma en `tiles` columnas solapadas."""
    if tiles <= 1:
        return [(0, 0, width, height)]
    tile_w = int(np.ceil(width / (tiles - (tiles - 1) * overlap)))
    step = (width - tile_w) / (tiles - 1)
    return [(int(round(i * step)), 0, min(width, int(round(i * step)) + tile_w), height) for i in range(tiles)]


def nms(dets: list[Detection], iou_thr: float = 0.4) -> list[Detection]:
    if len(dets) <= 1:
        return dets
    dets = sorted(dets, key=lambda d: d.conf, reverse=True)
    keep: list[Detection] = []
    for d in dets:
        ok = True
        for k in keep:
            ix = max(0.0, min(d.x + d.w / 2, k.x + k.w / 2) - max(d.x - d.w / 2, k.x - k.w / 2))
            iy = max(0.0, min(d.y + d.h / 2, k.y + k.h / 2) - max(d.y - d.h / 2, k.y - k.h / 2))
            inter = ix * iy
            union = d.w * d.h + k.w * k.h - inter
            if union > 0 and inter / union > iou_thr:
                ok = False
                break
        if ok:
            keep.append(d)
    return keep


class _UltralyticsBackend:
    """Modelos .pt con PyTorch (GPU NVIDIA/Apple o CPU). Necesario también para entrenar."""

    def __init__(self, model_path: str, device: str):
        from ultralytics import YOLO

        self.model = YOLO(model_path)
        self.names = dict(self.model.names)
        self.device = pick_device(device)

    def predict(self, crops: list[np.ndarray], imgsz: int, conf: float, classes: list[int]) -> list[np.ndarray]:
        results = self.model.predict(crops, imgsz=imgsz, conf=conf, classes=classes, device=self.device,
                                     verbose=False, half=self.device.startswith("cuda"))
        out = []
        for r in results:
            if r.boxes is None or len(r.boxes) == 0:
                out.append(np.zeros((0, 5), np.float32))
            else:
                out.append(np.concatenate([r.boxes.xywh.cpu().numpy(), r.boxes.conf.cpu().numpy()[:, None]], 1))
        return out


class _OnnxBackend:
    """Modelos .onnx exportados de YOLO (yolo export format=onnx dynamic=True) con ONNX Runtime.

    No necesita PyTorch: la instalación pesa ~50 MB en lugar de varios GB, y ONNX Runtime usa
    CUDA, CoreML (Mac) o CPU según lo disponible.
    """

    def __init__(self, model_path: str, device: str):
        import ast

        import onnxruntime as ort

        available = ort.get_available_providers()
        wanted = ["CUDAExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider"]
        if device == "cpu":
            wanted = ["CPUExecutionProvider"]
        providers = [p for p in wanted if p in available]
        self.session = ort.InferenceSession(model_path, providers=providers)
        meta = self.session.get_modelmeta().custom_metadata_map
        self.names = {int(k): v for k, v in ast.literal_eval(meta.get("names", "{}")).items()}
        if not self.names:
            raise ValueError("El modelo ONNX no incluye los nombres de clase (expórtalo con Ultralytics)")
        self.dynamic = "True" in meta.get("args", "") or not isinstance(self.session.get_inputs()[0].shape[2], int)
        self.fixed = ast.literal_eval(meta.get("imgsz", "[640, 640]"))
        self.input_name = self.session.get_inputs()[0].name
        p = self.session.get_providers()[0]
        self.device = {"CUDAExecutionProvider": "cuda (onnx)", "CoreMLExecutionProvider": "coreml (onnx)"}.get(p, "cpu")

    def _letterbox(self, img: np.ndarray, imgsz: int) -> tuple[np.ndarray, float, int, int]:
        import cv2

        h, w = img.shape[:2]
        if self.dynamic:
            r = imgsz / max(h, w)
            nw, nh = int(round(w * r)), int(round(h * r))
            tw, th = int(np.ceil(nw / 32) * 32), int(np.ceil(nh / 32) * 32)
        else:
            th, tw = self.fixed
            r = min(tw / w, th / h)
            nw, nh = int(round(w * r)), int(round(h * r))
        resized = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR if r > 1 else cv2.INTER_AREA)
        px, py = (tw - nw) // 2, (th - nh) // 2
        canvas = np.full((th, tw, 3), 114, np.uint8)
        canvas[py:py + nh, px:px + nw] = resized
        return canvas, r, px, py

    def predict(self, crops: list[np.ndarray], imgsz: int, conf: float, classes: list[int]) -> list[np.ndarray]:
        boxes = [self._letterbox(c, imgsz) for c in crops]
        # Todas las teselas de un lote tienen el mismo tamaño, así que se infieren juntas.
        batch = np.stack([b[0] for b in boxes])[..., ::-1].transpose(0, 3, 1, 2)
        batch = np.ascontiguousarray(batch, dtype=np.float32) / 255.0
        raw = self.session.run(None, {self.input_name: batch})[0]  # (B, 4 + nc, anclas)
        out = []
        for i, (_, r, px, py) in enumerate(boxes):
            pred = raw[i]
            scores = pred[4:][classes].max(axis=0)
            keep = scores >= conf
            if not keep.any():
                out.append(np.zeros((0, 5), np.float32))
                continue
            xywh = pred[:4, keep].T.copy()
            xywh[:, 0] = (xywh[:, 0] - px) / r
            xywh[:, 1] = (xywh[:, 1] - py) / r
            xywh[:, 2:] /= r
            out.append(np.concatenate([xywh, scores[keep][:, None]], 1))
        return out


class BallDetector:
    def __init__(self, model: str = config.DEFAULT_MODEL, device: str = config.DEVICE, imgsz: int = 1280,
                 conf: float = 0.15, tiles: int = 1, max_size_ratio: float = 0.08):
        path = resolve_model_path(model)
        self.model_name = model
        if path.lower().endswith(".onnx"):
            if not Path(path).exists():
                raise FileNotFoundError(f"No existe el modelo {model} en {config.MODELS_DIR}")
            self.backend = _OnnxBackend(path, device)
        else:
            self.backend = _UltralyticsBackend(path, device)
        self.device = self.backend.device
        self.imgsz = imgsz
        self.conf = conf
        self.tiles = tiles
        self.max_size_ratio = max_size_ratio
        self.class_ids = ball_class_ids(self.backend.names)
        self.class_names = [self.backend.names[i] for i in self.class_ids]

    def detect(self, frames: list[np.ndarray]) -> list[list[Detection]]:
        """Detecta balones en un lote de fotogramas. Devuelve una lista de detecciones por fotograma."""
        if not frames:
            return []
        h, w = frames[0].shape[:2]
        windows = tile_windows(w, h, self.tiles)
        crops = [f[y0:y1, x0:x1] for f in frames for (x0, y0, x1, y1) in windows]
        results = self.backend.predict(crops, self.imgsz, self.conf, self.class_ids)
        out: list[list[Detection]] = []
        max_side = self.max_size_ratio * max(w, h)
        for fi in range(len(frames)):
            dets: list[Detection] = []
            for ti, (x0, y0, _, _) in enumerate(windows):
                for bx, by, bw, bh, c in results[fi * len(windows) + ti]:
                    # Un balón es aproximadamente cuadrado y pequeño respecto a la imagen.
                    if bw > max_side or bh > max_side:
                        continue
                    if not 0.4 <= bw / max(bh, 1e-6) <= 2.5:
                        continue
                    dets.append(Detection(float(bx + x0), float(by + y0), float(bw), float(bh), float(c)))
            out.append(nms(dets))
        return out


_cache: dict[tuple, BallDetector] = {}
_cache_lock = threading.Lock()


def get_detector(model: str, imgsz: int, conf: float, tiles: int) -> BallDetector:
    """Reutiliza el modelo cargado entre análisis (cargarlo cuesta segundos)."""
    with _cache_lock:
        key = (model,)
        det = _cache.get(key)
        if det is None:
            det = BallDetector(model=model, imgsz=imgsz, conf=conf, tiles=tiles)
            _cache.clear()
            _cache[key] = det
        det.imgsz, det.conf, det.tiles = imgsz, conf, tiles
        return det
