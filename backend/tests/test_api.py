"""Test de extremo a extremo de la API con un vídeo real (generado) y un detector sustituto.

El detector real (YOLO) se prueba con scripts/evaluate.py; aquí se sustituye por un detector
de círculos blancos para que el test sea rápido y no dependa de descargar pesos.
"""
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent


class WhiteBlobDetector:
    device = "cpu"

    def detect(self, frames):
        from app.pipeline.detector import Detection

        out = []
        for f in frames:
            mask = cv2.inRange(f, (170, 170, 170), (255, 255, 255))
            mask[: int(f.shape[0] * 0.2)] = 0
            n, _, stats, cents = cv2.connectedComponentsWithStats(mask)
            dets = [Detection(float(cx), float(cy), float(s[2]), float(s[3]), 0.6)
                    for s, (cx, cy) in zip(stats[1:], cents[1:]) if 40 < s[4] < 900 and 0.5 < s[2] / s[3] < 2.0]
            out.append(dets)
        return out


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("FUTSAL_DATA_DIR", str(tmp_path))
    for m in [m for m in sys.modules if m == "app" or m.startswith("app.")]:
        del sys.modules[m]
    from app import main
    from app.pipeline import analyze

    monkeypatch.setattr(analyze, "get_detector", lambda *a, **k: WhiteBlobDetector())
    return TestClient(main.app)


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    out = tmp_path_factory.mktemp("clip") / "clip.mp4"
    subprocess.run([sys.executable, str(ROOT / "scripts" / "make_synthetic_clip.py"), str(out), "--seconds", "4"],
                   check=True, cwd=ROOT)
    return out


def wait_done(client, mid, timeout=120):
    t0 = time.time()
    while time.time() - t0 < timeout:
        m = client.get(f"/api/matches/{mid}").json()
        if m["status"] in ("done", "error"):
            return m
        time.sleep(0.3)
    raise TimeoutError


def test_upload_analyze_download(client, clip):
    with open(clip, "rb") as f:
        r = client.post("/api/matches", files={"file": ("partido.mp4", f, "video/mp4")}, data={"title": "Prueba"})
    assert r.status_code == 200, r.text
    m = r.json()
    assert m["status"] == "ready" and m["video"]["width"] == 1280 and m["files"]["thumb"]

    r = client.post(f"/api/matches/{m['id']}/analyze", json={"zoom": 2.0})
    assert r.status_code == 200, r.text
    m = wait_done(client, m["id"])
    assert m["status"] == "done", m.get("error")
    assert m["analysis"]["stats"]["detected"] > 0.5
    assert m["files"]["annotated"] and m["files"]["tracked"]

    r = client.get(f"/api/matches/{m['id']}/media/tracked?download=true")
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"]
    r = client.get(f"/api/matches/{m['id']}/media/original", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100

    track = client.get(f"/api/matches/{m['id']}/track").json()
    assert len(track["points"]) == len(track["camera"]) == m["analysis"]["processing"]["frames"]

    # Reanálisis con otro zoom: reutiliza la detección.
    client.post(f"/api/matches/{m['id']}/analyze", json={"zoom": 3.0})
    m = wait_done(client, m["id"])
    assert m["analysis"]["timing"]["detection_cached"] is True


def test_chunked_upload(client, clip):
    data = clip.read_bytes()
    mid = client.post("/api/uploads", json={"title": "Grabado", "mime": "video/mp4"}).json()["id"]
    parts = [data[i:i + 50_000] for i in range(0, len(data), 50_000)]
    for i, p in enumerate(parts):
        assert client.put(f"/api/uploads/{mid}/chunks/{i}", content=p).status_code == 200
    # Reintento duplicado y trozo fuera de orden.
    assert client.put(f"/api/uploads/{mid}/chunks/0", content=parts[0]).json()["duplicate"]
    r = client.put(f"/api/uploads/{mid}/chunks/{len(parts) + 3}", content=b"x")
    assert r.status_code == 409 and r.json()["detail"]["next_chunk"] == len(parts)
    m = client.post(f"/api/uploads/{mid}/complete").json()
    assert m["status"] == "ready" and m["source"] == "recording"
    assert abs(m["video"]["duration"] - 4) < 0.5


def test_rejects_non_video(client):
    r = client.post("/api/matches", files={"file": ("x.mp4", b"not a video", "video/mp4")})
    assert r.status_code == 422
