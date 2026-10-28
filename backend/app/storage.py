"""Almacenamiento de partidos en disco.

data/matches/<id>/
    meta.json         metadatos y estado del análisis
    original.<ext>    vídeo original, nunca se modifica
    thumb.jpg
    detections.json   caché de detecciones de YOLO
    track.json        trayectoria del balón + trayectoria del encuadre
    annotated.mp4     vídeo con el balón identificado
    tracked.mp4       vídeo con seguimiento automático
"""
from __future__ import annotations

import json
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

from . import config

_lock = threading.RLock()

MEDIA_FILES = {
    "annotated": "annotated.mp4",
    "tracked": "tracked.mp4",
    "thumb": "thumb.jpg",
}

ALLOWED_EXT = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp"}

_ID_RE = re.compile(r"^[a-f0-9]{12}$")


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def match_dir(match_id: str) -> Path:
    if not _ID_RE.match(match_id):
        raise KeyError(match_id)
    return config.MATCHES_DIR / match_id


def safe_ext(filename: str | None, mime: str | None = None) -> str:
    ext = Path(filename or "").suffix.lower()
    if ext in ALLOWED_EXT:
        return ext
    if mime:
        if "webm" in mime:
            return ".webm"
        if "quicktime" in mime:
            return ".mov"
        if "mp4" in mime:
            return ".mp4"
    return ".mp4"


def create(title: str, source: str, ext: str) -> dict:
    mid = new_id()
    d = match_dir(mid)
    d.mkdir(parents=True)
    meta = {
        "id": mid,
        "title": title.strip()[:120] or "Partido",
        "source": source,  # "recording" | "upload"
        "created_at": time.time(),
        "original": f"original{ext}",
        "status": "uploading",  # uploading | ready | queued | processing | done | error
        "progress": 0.0,
        "stage": "",
        "error": None,
        "video": None,
        "analysis": None,
        "upload": {"next_chunk": 0, "bytes": 0},
    }
    save(meta)
    return meta


def save(meta: dict) -> None:
    with _lock:
        d = match_dir(meta["id"])
        tmp = d / "meta.json.tmp"
        tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=1))
        tmp.replace(d / "meta.json")


def load(match_id: str) -> dict:
    with _lock:
        p = match_dir(match_id) / "meta.json"
        if not p.exists():
            raise KeyError(match_id)
        return json.loads(p.read_text())


def update(match_id: str, **fields) -> dict:
    with _lock:
        meta = load(match_id)
        meta.update(fields)
        save(meta)
        return meta


def list_all() -> list[dict]:
    out = []
    if not config.MATCHES_DIR.exists():
        return out
    for d in config.MATCHES_DIR.iterdir():
        if (d / "meta.json").exists():
            try:
                out.append(load(d.name))
            except (KeyError, json.JSONDecodeError):
                continue
    return sorted(out, key=lambda m: m["created_at"], reverse=True)


def delete(match_id: str) -> None:
    with _lock:
        d = match_dir(match_id)
        if not d.exists():
            raise KeyError(match_id)
        shutil.rmtree(d)


def original_path(meta: dict) -> Path:
    return match_dir(meta["id"]) / meta["original"]


def part_path(meta: dict) -> Path:
    return match_dir(meta["id"]) / (meta["original"] + ".part")


def recover_interrupted() -> None:
    """Al arrancar, los análisis que estaban en curso cuando se paró el servidor quedan en error."""
    for m in list_all():
        if m["status"] in ("queued", "processing"):
            update(m["id"], status="error", error="El servidor se reinició durante el análisis. Vuelve a lanzarlo.")
