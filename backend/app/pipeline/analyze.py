"""Orquestación del análisis completo de un partido.

  1. Detección (lo más costoso): YOLO sobre cada fotograma -> detections.json (caché).
  2. Seguimiento: Kalman + interpolación -> track.json.
  3. Cámara virtual: trayectoria del encuadre suavizada.
  4. Render: vídeo anotado + vídeo con seguimiento (MP4 H.264 con el audio original).

Si se vuelve a analizar cambiando solo zoom/suavizado, se reutiliza la caché de detección
y el reanálisis tarda una fracción del tiempo.
"""
from __future__ import annotations

import json
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Callable

from .. import config
from .camera import CameraParams, compute_camera_path, output_size
from .detector import Detection, get_detector
from .render import crop_frame, draw_annotations
from .tracker import TrackerParams, track_ball
from .video_io import VideoInfo, VideoWriter, processing_size, read_frames

ProgressFn = Callable[[str, float], None]


class Cancelled(Exception):
    pass


@dataclass
class AnalysisSettings:
    model: str = config.DEFAULT_MODEL
    imgsz: int = 1280            # resolución de entrada de YOLO (más alto = balones pequeños mejor)
    conf: float = 0.15           # confianza mínima de YOLO (el tracker filtra después)
    tiles: int = 1               # inferencia por teselas horizontales (2-3 en planos muy abiertos)
    detect_every: int = 1        # 2 = detectar 1 de cada 2 fotogramas (el doble de rápido)
    max_fps: float = 30.0
    max_width: int = 1920        # se reduce el 4K a esta anchura para procesar
    zoom: float = 2.0
    smoothing: float = 0.6
    vertical_follow: float = 0.4
    zoom_out_when_lost: bool = True
    output_height: int = 720
    aspect: float = 16 / 9

    @staticmethod
    def from_dict(d: dict | None) -> "AnalysisSettings":
        s = AnalysisSettings()
        for k, v in (d or {}).items():
            if not hasattr(s, k) or v is None:
                continue
            default = getattr(s, k)
            if isinstance(default, bool):
                v = v if isinstance(v, bool) else str(v).lower() in ("1", "true", "yes", "on")
            setattr(s, k, type(default)(v))
        return s

    def detection_key(self, fps: float, size: tuple[int, int]) -> dict:
        return {"model": self.model, "imgsz": self.imgsz, "conf": self.conf, "tiles": self.tiles,
                "detect_every": self.detect_every, "fps": fps, "size": list(size)}


def _check(cancel: threading.Event | None) -> None:
    if cancel is not None and cancel.is_set():
        raise Cancelled()


def run_detection(src: Path, size: tuple[int, int], fps: float, total: int, s: AnalysisSettings,
                  progress: ProgressFn, cancel: threading.Event | None) -> list[list[Detection] | None]:
    detector = get_detector(s.model, s.imgsz, s.conf, s.tiles)
    results: list[list[Detection] | None] = []
    batch: list = []
    batch_idx: list[int] = []
    batch_size = 8 if detector.device != "cpu" else 4

    def flush() -> None:
        for i, dets in zip(batch_idx, detector.detect(batch)):
            results[i] = dets
        batch.clear()
        batch_idx.clear()

    for t, frame in enumerate(read_frames(src, size, fps)):
        results.append(None)
        if t % max(1, s.detect_every) == 0:
            batch.append(frame)
            batch_idx.append(t)
            if len(batch) >= batch_size:
                flush()
                _check(cancel)
                progress("Detectando balón", min(1.0, (t + 1) / total))
    if batch:
        flush()
    return results


def run_analysis(match_dir: Path, original: Path, info: VideoInfo, settings: AnalysisSettings,
                 progress: ProgressFn, cancel: threading.Event | None = None) -> dict:
    t0 = time.time()
    fps = min(info.fps, settings.max_fps)
    size = processing_size(info, settings.max_width)
    total = max(1, int(info.duration * fps))
    width, height = size

    # --- 1. Detección (con caché) ---------------------------------------------------------
    det_path = match_dir / "detections.json"
    key = settings.detection_key(fps, size)
    dets: list[list[Detection] | None] | None = None
    if det_path.exists():
        cached = json.loads(det_path.read_text())
        if cached.get("key") == key:
            dets = [None if f is None else [Detection.from_list(d) for d in f] for f in cached["frames"]]
    det_weight = 0.0 if dets is not None else 0.7
    if dets is None:
        dets = run_detection(original, size, fps, total, settings,
                             lambda msg, f: progress(msg, f * det_weight), cancel)
        det_path.write_text(json.dumps({
            "key": key,
            "frames": [None if f is None else [d.to_list() for d in f] for f in dets],
        }))
    detect_s = time.time() - t0

    # --- 2. Seguimiento ---------------------------------------------------------------------
    progress("Siguiendo trayectoria", det_weight)
    track = track_ball(dets, width, height, fps, TrackerParams())

    # --- 3. Cámara virtual ------------------------------------------------------------------
    cam_params = CameraParams(zoom=settings.zoom, smoothing_s=settings.smoothing, aspect=settings.aspect,
                              vertical_follow=settings.vertical_follow,
                              zoom_out_when_lost=settings.zoom_out_when_lost)
    path = compute_camera_path(track.points, width, height, fps, cam_params)

    (match_dir / "track.json").write_text(json.dumps({
        "fps": fps, "width": width, "height": height,
        "points": [p.to_list() for p in track.points],
        "camera": [[round(c.cx, 1), round(c.cy, 1), round(c.w, 1), round(c.h, 1)] for c in path],
        "stats": track.stats,
    }))
    _check(cancel)

    # --- 4. Render ----------------------------------------------------------------------------
    out_size = output_size(settings.aspect, min(settings.output_height, height))
    annotated = VideoWriter(match_dir / "annotated.mp4", size, fps, audio_from=original if info.has_audio else None)
    tracked = VideoWriter(match_dir / "tracked.mp4", out_size, fps, audio_from=original if info.has_audio else None)
    n = len(track.points)
    try:
        for t, frame in enumerate(read_frames(original, size, fps)):
            if n == 0:
                break
            win = path[min(t, n - 1)]
            annotated.write(draw_annotations(frame, t, track.points, win, fps))
            tracked.write(crop_frame(frame, win, out_size))
            if t % 15 == 0:
                _check(cancel)
                progress("Generando vídeos", det_weight + (1 - det_weight) * min(1.0, (t + 1) / max(n, 1)))
        annotated.close()
        tracked.close()
    except BaseException:
        annotated.abort()
        tracked.abort()
        raise

    progress("Completado", 1.0)
    return {
        "settings": asdict(settings),
        "processing": {"fps": fps, "width": width, "height": height, "frames": n,
                       "output": list(out_size)},
        "stats": track.stats,
        "static_cells": track.static_cells,
        "removed_static_detections": track.removed_static,
        "timing": {"detection_s": round(detect_s, 1), "total_s": round(time.time() - t0, 1),
                   "detection_cached": det_weight == 0.0},
    }


def load_track(match_dir: Path) -> dict | None:
    p = match_dir / "track.json"
    return json.loads(p.read_text()) if p.exists() else None
