"""Tests del seguimiento y de la cámara virtual con detecciones sintéticas (sin YOLO)."""
import math

import numpy as np

from app.pipeline.camera import CameraParams, compute_camera_path, crop_size
from app.pipeline.detector import Detection, nms, tile_windows
from app.pipeline.tracker import DETECTED, INTERPOLATED, LOST, track_ball

W, H, FPS = 1280, 720, 30


def ball_at(t):
    return 640 + 450 * math.sin(t / 40), 400 + 100 * math.cos(t / 25)


def make_dets(n=300, gaps=(), noise_light=True, false_pos_every=0):
    frames = []
    for t in range(n):
        dets = []
        if not any(a <= t < b for a, b in gaps):
            x, y = ball_at(t)
            dets.append(Detection(x, y, 20, 20, 0.6))
        if noise_light:  # foco del techo detectado en todos los fotogramas
            dets.append(Detection(100, 30, 18, 18, 0.7))
        if false_pos_every and t % false_pos_every == 0:
            dets.append(Detection(1200, 650, 20, 20, 0.5))
        frames.append(dets)
    return frames


def test_follows_ball_and_ignores_static_light():
    res = track_ball(make_dets(), W, H, FPS)
    assert res.removed_static > 0
    errs = [math.hypot(p.x - ball_at(t)[0], p.y - ball_at(t)[1]) for t, p in enumerate(res.points) if p.state != LOST]
    assert len(errs) > 290
    assert max(errs) < 15


def test_interpolates_short_occlusion():
    res = track_ball(make_dets(gaps=[(100, 120)]), W, H, FPS)
    gap = res.points[100:120]
    assert all(p.state == INTERPOLATED for p in gap)
    for t, p in zip(range(100, 120), gap):
        assert math.hypot(p.x - ball_at(t)[0], p.y - ball_at(t)[1]) < 40


def test_long_gap_is_lost_then_reacquired():
    res = track_ball(make_dets(gaps=[(100, 200)]), W, H, FPS)
    assert any(p.state == LOST for p in res.points[130:200])
    assert all(p.state == DETECTED for p in res.points[205:300])


def test_isolated_false_positive_is_not_tracked():
    frames = [[] for _ in range(100)]
    frames[50] = [Detection(500, 500, 20, 20, 0.3)]
    res = track_ball(frames, W, H, FPS)
    assert all(p.state == LOST for p in res.points)


def test_stride_none_frames_are_not_misses():
    frames = make_dets(noise_light=False)
    strided = [f if t % 3 == 0 else None for t, f in enumerate(frames)]
    res = track_ball(strided, W, H, FPS)
    assert sum(p.state != LOST for p in res.points) > 290


def test_camera_path_is_smooth_and_inside_frame():
    res = track_ball(make_dets(gaps=[(100, 200)]), W, H, FPS)
    # Sin "abrir plano": al abrir el zoom el centro se desplaza a la vez que cambia la escala.
    path = compute_camera_path(res.points, W, H, FPS, CameraParams(zoom=2.0, zoom_out_when_lost=False))
    xs = np.array([c.cx for c in path])
    for c in path:
        assert c.cx - c.w / 2 >= -1e-6 and c.cx + c.w / 2 <= W + 1e-6
        assert c.cy - c.h / 2 >= -1e-6 and c.cy + c.h / 2 <= H + 1e-6
    cw, _ = crop_size(W, H, 2.0, 16 / 9)
    assert np.abs(np.diff(xs)).max() <= 1.2 * cw / FPS + 1e-6  # velocidad limitada
    assert np.abs(np.diff(xs, 2)).max() <= 3.0 * cw / FPS**2 + 1e-6  # sin tirones


def test_camera_zooms_out_when_lost_long():
    res = track_ball(make_dets(gaps=[(60, 260)], noise_light=False), W, H, FPS)
    path = compute_camera_path(res.points, W, H, FPS, CameraParams(zoom=2.0, hold_s=1.0))
    assert path[30].h < H * 0.6
    assert path[200].h > H * 0.95  # plano abierto mientras no se ve el balón


def test_crop_size_respects_aspect_and_bounds():
    assert crop_size(1280, 720, 1.0, 16 / 9) == (1280, 720)
    cw, ch = crop_size(3840, 1080, 1.0, 16 / 9)  # panorámica: el recorte es más estrecho que la imagen
    assert ch == 1080 and abs(cw - 1920) < 1e-6


def test_tiles_cover_frame_and_nms():
    wins = tile_windows(1920, 1080, 3)
    assert wins[0][0] == 0 and wins[-1][2] == 1920
    assert all(b[0] < a[2] for a, b in zip(wins, wins[1:]))  # se solapan
    merged = nms([Detection(100, 100, 20, 20, 0.9), Detection(102, 101, 20, 20, 0.5), Detection(400, 100, 20, 20, 0.4)])
    assert len(merged) == 2
