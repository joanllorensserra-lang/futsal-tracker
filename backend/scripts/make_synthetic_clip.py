"""Genera un clip sintético de "fútbol sala" para probar el pipeline sin un partido real.

Pista con líneas, "jugadores" que se mueven y un balón dibujado (blanco con pentágonos negros,
sombreado y desenfoque de movimiento) que recorre la pista, rebota y queda tapado por un jugador
durante unos fotogramas. Escribe además el ground truth (posición real del balón) en JSON para
medir el error del seguimiento.

    python scripts/make_synthetic_clip.py data/synthetic.mp4 --seconds 12
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
from pathlib import Path

import cv2
import numpy as np


def draw_court(w: int, h: int) -> np.ndarray:
    img = np.zeros((h, w, 3), np.uint8)
    img[:] = (60, 110, 200)  # parqué anaranjado (BGR)
    noise = np.random.default_rng(0).integers(-12, 12, (h, w, 1))
    img = np.clip(img.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    top, bottom = int(h * 0.22), int(h * 0.95)
    cv2.rectangle(img, (0, 0), (w, top - 40), (70, 60, 55), -1)  # grada / pared
    for x in range(40, w, 160):  # focos del techo (falsos positivos típicos)
        cv2.circle(img, (x, 30), 9, (250, 250, 250), -1)
    color = (240, 240, 240)
    cv2.line(img, (60, top), (w - 60, top), color, 3)
    cv2.line(img, (20, bottom), (w - 20, bottom), color, 3)
    cv2.line(img, (60, top), (20, bottom), color, 3)
    cv2.line(img, (w - 60, top), (w - 20, bottom), color, 3)
    cv2.line(img, (w // 2, top), (w // 2, bottom), color, 3)
    cv2.ellipse(img, (w // 2, (top + bottom) // 2), (90, 50), 0, 0, 360, color, 3)
    for side in (1, -1):
        cx = w // 2 - side * (w // 2 - 70)
        cv2.ellipse(img, (cx, (top + bottom) // 2), (110, 150), 0, -90 * side - 90, -90 * side + 90, color, 3)
    return img


def ball_sprite(r: int, angle: float) -> tuple[np.ndarray, np.ndarray]:
    s = 2 * r + 4
    img = np.zeros((s, s, 3), np.uint8)
    mask = np.zeros((s, s), np.uint8)
    c = (s // 2, s // 2)
    cv2.circle(img, c, r, (245, 245, 245), -1, cv2.LINE_AA)
    cv2.circle(mask, c, r, 255, -1, cv2.LINE_AA)
    for k in range(5):  # pentágonos que giran con el balón
        a = angle + k * 2 * math.pi / 5
        px, py = c[0] + 0.62 * r * math.cos(a), c[1] + 0.62 * r * math.sin(a)
        pts = np.array([[px + 0.2 * r * math.cos(b), py + 0.2 * r * math.sin(b)]
                        for b in np.linspace(0, 2 * math.pi, 6)[:-1] + a], np.int32)
        cv2.fillPoly(img, [pts], (25, 25, 25), cv2.LINE_AA)
    pts = np.array([[c[0] + 0.2 * r * math.cos(b), c[1] + 0.2 * r * math.sin(b)]
                    for b in np.linspace(0, 2 * math.pi, 6)[:-1] + angle], np.int32)
    cv2.fillPoly(img, [pts], (25, 25, 25), cv2.LINE_AA)
    yy, xx = np.mgrid[0:s, 0:s]
    shade = 1.0 - 0.3 * np.clip(((xx - c[0] + r * 0.4) ** 2 + (yy - c[1] + r * 0.4) ** 2) / (r * r * 2.2), 0, 1)
    img = (img * shade[..., None]).astype(np.uint8)
    return img, mask


def ball_path(t: float, w: int, h: int) -> tuple[float, float]:
    top, bottom = h * 0.3, h * 0.9
    # Recorre la pista de lado a lado con cambios de dirección (pases) y algún bote.
    x = w * (0.5 + 0.42 * math.sin(t * 0.55) * math.cos(t * 0.13))
    y = top + (bottom - top) * (0.5 + 0.35 * math.sin(t * 0.9 + 1.0))
    y -= abs(math.sin(t * 2.4)) * h * 0.06 * (1 if int(t) % 4 == 0 else 0)
    return x, y


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("out", type=Path)
    ap.add_argument("--seconds", type=float, default=12)
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--width", type=int, default=1280)
    ap.add_argument("--height", type=int, default=720)
    ap.add_argument("--ball-radius", type=int, default=14)
    args = ap.parse_args()

    w, h, fps = args.width, args.height, args.fps
    court = draw_court(w, h)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
         "-s", f"{w}x{h}", "-r", str(fps), "-i", "-", "-f", "lavfi", "-i", f"sine=frequency=440:duration={args.seconds}",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(args.out)],
        stdin=subprocess.PIPE,
    )
    rng = np.random.default_rng(1)
    players = [(rng.uniform(0.1, 0.9) * w, rng.uniform(0.35, 0.85) * h, rng.uniform(0, 6)) for _ in range(8)]
    truth = []
    n = int(args.seconds * fps)
    prev = None
    for i in range(n):
        t = i / fps
        frame = court.copy()
        bx, by = ball_path(t, w, h)
        r = int(args.ball_radius * (0.75 + 0.35 * (by / h)))  # más grande cerca de la cámara

        sprite, mask = ball_sprite(r, t * 6)
        if prev is not None:  # desenfoque de movimiento en la dirección del balón
            dx, dy = bx - prev[0], by - prev[1]
            ln = int(min(15, math.hypot(dx, dy)))
            if ln > 2:
                k = np.zeros((ln, ln), np.float32)
                cv2.line(k, (0, ln // 2), (ln - 1, ln // 2), 1.0, 1)
                M = cv2.getRotationMatrix2D((ln / 2, ln / 2), -math.degrees(math.atan2(dy, dx)), 1)
                k = cv2.warpAffine(k, M, (ln, ln))
                k /= max(k.sum(), 1e-6)
                sprite = cv2.filter2D(sprite, -1, k)
                mask = cv2.filter2D(mask, -1, k)
        prev = (bx, by)
        s = sprite.shape[0]
        x0, y0 = int(bx) - s // 2, int(by) - s // 2
        if 0 <= x0 and x0 + s < w and 0 <= y0 and y0 + s < h:
            roi = frame[y0:y0 + s, x0:x0 + s]
            a = (mask.astype(np.float32) / 255)[..., None]
            roi[:] = (sprite * a + roi * (1 - a)).astype(np.uint8)
            cv2.ellipse(frame, (int(bx), int(by + r + 3)), (r, r // 3), 0, 0, 360, (40, 70, 130), -1)

        occluded = False
        for k, (px, py, ph) in enumerate(players):
            px = px + math.sin(t * 0.7 + ph) * w * 0.08
            py = py + math.cos(t * 0.5 + ph) * h * 0.04
            # El jugador 0 persigue el balón y lo tapa de vez en cuando.
            if k == 0:
                px, py = bx + math.sin(t * 0.8) * 60, by + 10
            pw, phh = int(28 + py / h * 18), int(70 + py / h * 50)
            color = (180, 40, 40) if k % 2 else (30, 30, 200)
            cv2.rectangle(frame, (int(px - pw / 2), int(py - phh)), (int(px + pw / 2), int(py)), color, -1)
            cv2.circle(frame, (int(px), int(py - phh - 10)), 11, (120, 150, 190), -1)
            if k == 0 and abs(px - bx) < pw / 2 - 4 and py - phh < by < py:
                occluded = True
        truth.append({"x": round(bx, 1), "y": round(by, 1), "visible": not occluded})
        proc.stdin.write(frame.tobytes())
    proc.stdin.close()
    proc.wait()
    args.out.with_suffix(".truth.json").write_text(json.dumps({"fps": fps, "points": truth}))
    print(f"{args.out} ({n} fotogramas)")


if __name__ == "__main__":
    main()
