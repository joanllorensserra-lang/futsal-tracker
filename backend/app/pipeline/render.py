"""Dibujo del vídeo anotado y recorte del vídeo con seguimiento."""
from __future__ import annotations

import cv2
import numpy as np

from .camera import CropWindow
from .tracker import DETECTED, INTERPOLATED, LOST, PREDICTED, TrackPoint

COLORS = {  # BGR
    DETECTED: (80, 220, 60),
    INTERPOLATED: (0, 200, 255),
    PREDICTED: (0, 140, 255),
}
LABELS = {
    DETECTED: "DETECTADO",
    INTERPOLATED: "INTERPOLADO",
    PREDICTED: "PREDICHO",
    LOST: "BUSCANDO BALON",
}


def crop_frame(frame: np.ndarray, win: CropWindow, out_size: tuple[int, int]) -> np.ndarray:
    """Recorte con precisión subpíxel (warpAffine) para que los paneos lentos no "escalonen"."""
    ow, oh = out_size
    x0, y0, w, h = win.rect()
    sx, sy = ow / w, oh / h
    m = np.array([[sx, 0, -x0 * sx], [0, sy, -y0 * sy]], dtype=np.float32)
    interp = cv2.INTER_AREA if sx < 1 else cv2.INTER_LINEAR
    return cv2.warpAffine(frame, m, (ow, oh), flags=interp, borderMode=cv2.BORDER_REPLICATE)


def draw_annotations(frame: np.ndarray, t: int, points: list[TrackPoint], win: CropWindow | None,
                     fps: float) -> np.ndarray:
    img = frame.copy()
    h, w = img.shape[:2]
    scale = max(1.0, w / 1280)
    pt = points[min(t, len(points) - 1)] if points else TrackPoint(LOST)

    if win is not None:
        x0, y0, cw, ch = win.rect()
        cv2.rectangle(img, (int(x0), int(y0)), (int(x0 + cw), int(y0 + ch)), (255, 255, 255), max(1, int(scale)),
                      cv2.LINE_AA)

    # Estela del último segundo.
    trail = [points[k] for k in range(max(0, t - int(fps)), min(t + 1, len(points))) if points[k].state != LOST]
    for a, b in zip(trail, trail[1:]):
        cv2.line(img, (int(a.x), int(a.y)), (int(b.x), int(b.y)), COLORS.get(b.state, (200, 200, 200)),
                 max(1, int(2 * scale)), cv2.LINE_AA)

    if pt.state != LOST:
        color = COLORS[pt.state]
        r = int(max(10 * scale, pt.size * 0.9))
        cv2.circle(img, (int(pt.x), int(pt.y)), r, color, max(2, int(2 * scale)), cv2.LINE_AA)
        if pt.state == DETECTED:
            cv2.putText(img, f"{pt.conf:.2f}", (int(pt.x + r + 4), int(pt.y - r)), cv2.FONT_HERSHEY_SIMPLEX,
                        0.5 * scale, color, max(1, int(scale)), cv2.LINE_AA)

    label = LABELS[pt.state]
    color = COLORS.get(pt.state, (60, 60, 255))
    fs = 0.6 * scale
    (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, fs, max(1, int(2 * scale)))
    pad = int(8 * scale)
    cv2.rectangle(img, (pad, pad), (pad * 3 + tw, pad * 3 + th), (20, 20, 20), -1)
    cv2.putText(img, label, (pad * 2, pad * 2 + th), cv2.FONT_HERSHEY_SIMPLEX, fs, color, max(1, int(2 * scale)),
                cv2.LINE_AA)
    return img
