"""Seguimiento del balón a partir de las detecciones por fotograma.

Como el análisis es offline (sobre el vídeo completo) se puede hacer mejor que en directo:

1. Filtro de puntos estáticos: focos del techo, balones de reserva, etc. que YOLO confunde con
   el balón aparecen siempre en el mismo sitio. Se eliminan las detecciones en celdas que
   tienen detecciones en gran parte del vídeo.
2. Filtro de Kalman (velocidad constante) con ventana de búsqueda que crece mientras el balón
   no se ve, y re-adquisición con confirmación cuando se pierde.
3. Interpolación de huecos cortos (balón tapado por un jugador) entre dos detecciones.
4. Eliminación de "apariciones" aisladas de un solo fotograma (falsos positivos).
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .detector import Detection

DETECTED, PREDICTED, INTERPOLATED, LOST = "detected", "predicted", "interpolated", "lost"


@dataclass
class TrackerParams:
    base_gate: float = 0.05        # radio de búsqueda base (fracción del ancho)
    gate_growth: float = 0.015     # crecimiento del radio por fotograma sin ver el balón
    max_gate: float = 0.35
    coast_s: float = 0.6           # segundos que se predice la posición antes de darlo por perdido
    acquire_conf: float = 0.2      # confianza mínima para empezar a seguir
    strong_conf: float = 0.45      # con esta confianza se adquiere sin confirmación
    confirm_hits: int = 2          # detecciones consecutivas coherentes para confirmar
    interp_s: float = 1.2          # huecos más cortos que esto se interpolan
    static_ratio: float = 0.25     # una celda con detecciones en >25% del vídeo es estática
    static_min_s: float = 4.0
    static_cell: float = 0.015     # tamaño de celda del filtro estático (fracción del ancho)


@dataclass
class TrackPoint:
    state: str
    x: float | None = None
    y: float | None = None
    conf: float = 0.0
    size: float = 0.0

    def to_list(self) -> list:
        if self.x is None:
            return [self.state]
        return [self.state, round(self.x, 1), round(self.y, 1), round(self.conf, 3), round(self.size, 1)]

    @staticmethod
    def from_list(v: list) -> "TrackPoint":
        if len(v) == 1:
            return TrackPoint(v[0])
        return TrackPoint(v[0], v[1], v[2], v[3], v[4])


@dataclass
class TrackResult:
    points: list[TrackPoint]
    static_cells: int = 0
    removed_static: int = 0
    stats: dict = field(default_factory=dict)


class Kalman2D:
    """Filtro de Kalman de velocidad constante en (x, y)."""

    def __init__(self, x: float, y: float, pos_noise: float, accel_noise: float):
        self.s = np.array([x, y, 0.0, 0.0])
        self.P = np.diag([pos_noise**2, pos_noise**2, (20 * pos_noise) ** 2, (20 * pos_noise) ** 2])
        self.R = np.eye(2) * pos_noise**2
        self.q = accel_noise
        self.H = np.array([[1, 0, 0, 0], [0, 1, 0, 0]], dtype=float)

    def predict(self, dt: float = 1.0) -> None:
        F = np.array([[1, 0, dt, 0], [0, 1, 0, dt], [0, 0, 1, 0], [0, 0, 0, 1]], dtype=float)
        g = np.array([[0.5 * dt * dt, 0], [0, 0.5 * dt * dt], [dt, 0], [0, dt]])
        self.s = F @ self.s
        self.P = F @ self.P @ F.T + g @ g.T * self.q**2

    def update(self, x: float, y: float) -> None:
        z = np.array([x, y])
        S = self.H @ self.P @ self.H.T + self.R
        K = self.P @ self.H.T @ np.linalg.inv(S)
        self.s = self.s + K @ (z - self.H @ self.s)
        self.P = (np.eye(4) - K @ self.H) @ self.P

    @property
    def pos(self) -> tuple[float, float]:
        return float(self.s[0]), float(self.s[1])


def filter_static(dets: list[list[Detection] | None], width: int, height: int, fps: float,
                  p: TrackerParams) -> tuple[list[list[Detection] | None], int, int]:
    cell = max(4.0, p.static_cell * width)
    gw, gh = int(np.ceil(width / cell)) + 1, int(np.ceil(height / cell)) + 1
    counts = np.zeros((gh, gw), dtype=np.int32)
    evaluated = 0
    for frame in dets:
        if frame is None:
            continue
        evaluated += 1
        seen = {(min(gh - 1, int(d.y / cell)), min(gw - 1, int(d.x / cell))) for d in frame}
        for cy, cx in seen:
            counts[cy, cx] += 1
    if evaluated == 0:
        return dets, 0, 0
    # Suma en vecindad 3x3 para que un foco que "tiembla" entre celdas también cuente.
    padded = np.pad(counts, 1)
    neigh = sum(padded[dy:dy + gh, dx:dx + gw] for dy in range(3) for dx in range(3))
    sampled_fps = fps * evaluated / max(1, len(dets))
    threshold = max(p.static_ratio * evaluated, p.static_min_s * sampled_fps)
    static = neigh >= threshold
    removed = 0
    out: list[list[Detection] | None] = []
    for frame in dets:
        if frame is None:
            out.append(None)
            continue
        kept = [d for d in frame if not static[min(gh - 1, int(d.y / cell)), min(gw - 1, int(d.x / cell))]]
        removed += len(frame) - len(kept)
        out.append(kept)
    return out, int(static.sum()), removed


def track_ball(dets: list[list[Detection] | None], width: int, height: int, fps: float,
               params: TrackerParams | None = None) -> TrackResult:
    p = params or TrackerParams()
    dets, static_cells, removed = filter_static(dets, width, height, fps, p)

    coast_frames = max(1, int(round(p.coast_s * fps)))
    base_gate, growth, max_gate = p.base_gate * width, p.gate_growth * width, p.max_gate * width
    points: list[TrackPoint] = []

    kf: Kalman2D | None = None
    since_seen = 0
    last_size = 0.0
    tentative: tuple[float, float, int, int] | None = None  # x, y, hits, frame

    for t, frame in enumerate(dets):
        if kf is not None:
            kf.predict()
            since_seen += 1
            if frame:
                px, py = kf.pos
                gate = min(max_gate, base_gate + growth * since_seen)
                best, best_cost = None, float("inf")
                for d in frame:
                    dist = float(np.hypot(d.x - px, d.y - py))
                    if dist > gate:
                        continue
                    cost = dist / gate - 0.3 * d.conf
                    if cost < best_cost:
                        best, best_cost = d, cost
                if best is not None:
                    kf.update(best.x, best.y)
                    since_seen = 0
                    last_size = (best.w + best.h) / 2
                    points.append(TrackPoint(DETECTED, best.x, best.y, best.conf, last_size))
                    continue
            if since_seen <= coast_frames:
                x, y = kf.pos
                points.append(TrackPoint(PREDICTED, min(max(x, 0), width - 1), min(max(y, 0), height - 1), 0, last_size))
                continue
            kf = None
            tentative = None

        # Sin seguimiento activo: intentar (re)adquirir el balón.
        cands = [d for d in (frame or []) if d.conf >= p.acquire_conf]
        if not cands:
            points.append(TrackPoint(LOST))
            continue
        d = max(cands, key=lambda c: c.conf)
        hits = 1
        if tentative is not None:
            tx, ty, th, tt = tentative
            gap = t - tt
            if gap <= coast_frames and np.hypot(d.x - tx, d.y - ty) <= base_gate + growth * gap:
                hits = th + 1
        tentative = (d.x, d.y, hits, t)
        if d.conf >= p.strong_conf or hits >= p.confirm_hits:
            kf = Kalman2D(d.x, d.y, pos_noise=max(2.0, 0.003 * width), accel_noise=0.004 * width)
            since_seen = 0
            last_size = (d.w + d.h) / 2
            tentative = None
            points.append(TrackPoint(DETECTED, d.x, d.y, d.conf, last_size))
        else:
            points.append(TrackPoint(LOST))

    _remove_isolated(points)
    _interpolate_gaps(points, max_gap=int(round(p.interp_s * fps)), max_jump=max_gate)

    n = max(1, len(points))
    stats = {s: round(sum(pt.state == s for pt in points) / n, 4) for s in (DETECTED, INTERPOLATED, PREDICTED, LOST)}
    stats["frames_with_detection"] = round(sum(1 for f in dets if f) / n, 4)
    return TrackResult(points, static_cells=int(static_cells), removed_static=removed, stats=stats)


def _remove_isolated(points: list[TrackPoint]) -> None:
    """Un tramo seguido con una sola detección real (y el resto predicción) es casi siempre ruido."""
    i, n = 0, len(points)
    while i < n:
        if points[i].state == LOST:
            i += 1
            continue
        j = i
        while j < n and points[j].state != LOST:
            j += 1
        if sum(points[k].state == DETECTED for k in range(i, j)) < 2:
            for k in range(i, j):
                points[k] = TrackPoint(LOST)
        i = j


def _interpolate_gaps(points: list[TrackPoint], max_gap: int, max_jump: float) -> None:
    """Rellena con interpolación lineal los huecos cortos entre dos detecciones reales."""
    last = None
    for t, pt in enumerate(points):
        if pt.state != DETECTED:
            continue
        if last is not None and 1 < t - last <= max_gap + 1:
            a, b = points[last], pt
            if np.hypot(b.x - a.x, b.y - a.y) <= max_jump * 2:
                for k in range(last + 1, t):
                    f = (k - last) / (t - last)
                    points[k] = TrackPoint(INTERPOLATED, a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, 0,
                                           a.size + (b.size - a.size) * f)
        last = t
