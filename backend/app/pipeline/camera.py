"""Cámara virtual: calcula, fotograma a fotograma, qué recorte de la imagen se muestra.

Los móviles no se mueven; el "movimiento de cámara" es un recorte que se desplaza dentro
del fotograma (y, en la fase 2, dentro de la panorámica de los dos móviles).

Al ser offline se aplica un suavizado de fase cero (gaussiano centrado): el encuadre
"anticipa" ligeramente los movimientos en lugar de ir siempre por detrás, como haría un
operador de cámara. Después se limita la velocidad y la aceleración para evitar tirones.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .tracker import LOST, TrackPoint


@dataclass
class CameraParams:
    zoom: float = 2.0             # 1 = encuadre más amplio posible; 2 = la mitad de alto
    aspect: float = 16 / 9        # relación de aspecto del vídeo de salida
    smoothing_s: float = 0.6      # sigma del suavizado (s). Más alto = más suave pero más lento
    max_speed: float = 1.2        # velocidad máx. del encuadre (anchos de recorte por segundo)
    max_accel: float = 3.0        # aceleración máx. (anchos de recorte por segundo²)
    vertical_follow: float = 0.4  # 0 = altura fija en el centro; 1 = sigue la altura del balón
    lead_s: float = 0.15          # anticipación extra en la dirección del movimiento
    hold_s: float = 2.0           # al perder el balón se mantiene el encuadre este tiempo...
    zoom_out_when_lost: bool = True  # ...y después se abre el plano hasta recuperarlo


@dataclass
class CropWindow:
    cx: float
    cy: float
    w: float
    h: float

    def rect(self) -> tuple[float, float, float, float]:
        return self.cx - self.w / 2, self.cy - self.h / 2, self.w, self.h


def crop_size(width: int, height: int, zoom: float, aspect: float) -> tuple[float, float]:
    ch = height / max(zoom, 1e-3)
    cw = ch * aspect
    if cw > width:  # el recorte no puede ser más ancho que la imagen
        cw = width
        ch = cw / aspect
    if ch > height:
        ch = height
        cw = ch * aspect
    return cw, ch


def gaussian_smooth(values: np.ndarray, sigma: float) -> np.ndarray:
    if sigma <= 0 or len(values) < 3:
        return values.copy()
    radius = int(3 * sigma)
    k = np.exp(-0.5 * (np.arange(-radius, radius + 1) / sigma) ** 2)
    k /= k.sum()
    padded = np.pad(values, radius, mode="edge")
    return np.convolve(padded, k, mode="valid")


def limit_motion(values: np.ndarray, max_step: float, max_accel_step: float) -> np.ndarray:
    """Sigue la señal con un "motor" de velocidad y aceleración limitadas (sin rebasar el objetivo)."""
    out = values.copy()
    if len(values) == 0:
        return out
    pos, vel = float(values[0]), 0.0
    for i in range(len(values)):
        target_vel = float(values[i] - values[i - 1]) if i else 0.0
        err = float(values[i]) - pos
        # Velocidad deseada: la máxima que aún permite frenar a tiempo (en pasos discretos:
        # v + (v - a) + ... <= distancia restante  ->  v = (-a + sqrt(a² + 8·a·d)) / 2).
        a = max_accel_step
        brake = (-a + np.sqrt(a * a + 8 * a * abs(err))) / 2
        desired = float(np.clip(target_vel + np.sign(err) * min(abs(err), brake), -max_step, max_step))
        dv = np.clip(desired - vel, -max_accel_step, max_accel_step)
        vel += dv
        pos += vel
        out[i] = pos
    return out


def compute_camera_path(points: list[TrackPoint], width: int, height: int, fps: float,
                        params: CameraParams | None = None) -> list[CropWindow]:
    p = params or CameraParams()
    n = len(points)
    if n == 0:
        return []
    hold_frames = int(round(p.hold_s * fps))

    # 1) Objetivo bruto: posición del balón; si no se ve, se mantiene la última conocida.
    tx = np.empty(n)
    ty = np.empty(n)
    tz = np.empty(n)
    first = next((pt for pt in points if pt.state != LOST), None)
    last_x = first.x if first else width / 2
    last_y = first.y if first else height / 2
    lost_for = 0
    for i, pt in enumerate(points):
        if pt.state != LOST:
            last_x, last_y, lost_for = pt.x, pt.y, 0
            tz[i] = p.zoom
        else:
            lost_for += 1
            tz[i] = 1.0 if (p.zoom_out_when_lost and lost_for > hold_frames) else p.zoom
        tx[i], ty[i] = last_x, last_y

    # 2) Anticipación en la dirección del movimiento.
    if p.lead_s > 0:
        lead = int(round(p.lead_s * fps))
        vx = np.gradient(gaussian_smooth(tx, max(1.0, fps * 0.2)))
        tx = tx + vx * lead

    # 3) Suavizado de fase cero.
    sigma = p.smoothing_s * fps
    sx = gaussian_smooth(tx, sigma)
    sy = gaussian_smooth(ty, sigma * 2)
    sz = gaussian_smooth(tz, max(sigma, fps * 0.8))

    # 4) Límite de velocidad/aceleración del encuadre.
    cw_ref, _ = crop_size(width, height, p.zoom, p.aspect)
    # Se limita el objetivo a la zona alcanzable ANTES del limitador; si se recortara después,
    # el encuadre frenaría en seco al llegar al borde de la imagen.
    # Un segundo suavizado tras el recorte redondea la "esquina" del límite (sigue dentro: es una media).
    sx = gaussian_smooth(np.clip(sx, cw_ref / 2, width - cw_ref / 2), max(1.0, sigma / 2))
    sx = limit_motion(sx, p.max_speed * cw_ref / fps, p.max_accel * cw_ref / fps**2)

    # 5) Recorte final dentro de los límites de la imagen.
    out: list[CropWindow] = []
    for i in range(n):
        cw, ch = crop_size(width, height, float(sz[i]), p.aspect)
        cy_target = height / 2 + p.vertical_follow * (sy[i] - height / 2)
        cx = float(np.clip(sx[i], cw / 2, width - cw / 2))
        cy = float(np.clip(cy_target, ch / 2, height - ch / 2))
        out.append(CropWindow(cx, cy, cw, ch))
    return out


def output_size(aspect: float, out_height: int) -> tuple[int, int]:
    oh = int(out_height) // 2 * 2
    return int(round(oh * aspect)) // 2 * 2, oh
