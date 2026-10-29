"""API del servidor de análisis de partidos de fútbol sala."""
from __future__ import annotations

import shutil
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import config, jobs, net, storage
from .pipeline.analyze import AnalysisSettings, load_track
from .pipeline.detector import runtime_description
from .pipeline.video_io import make_thumbnail, probe

config.ensure_dirs()
storage.recover_interrupted()

app = FastAPI(title="Futsal Tracker", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def _get(match_id: str) -> dict:
    try:
        return storage.load(match_id)
    except KeyError:
        raise HTTPException(404, "Partido no encontrado")


def _public(meta: dict) -> dict:
    d = storage.match_dir(meta["id"])
    m = {k: v for k, v in meta.items() if k != "upload"}
    m["files"] = {
        "original": (d / meta["original"]).exists(),
        **{k: (d / f).exists() for k, f in storage.MEDIA_FILES.items()},
    }
    return m


def _finalize(meta: dict) -> dict:
    """Valida el vídeo recién subido, extrae metadatos y miniatura."""
    path = storage.original_path(meta)
    try:
        info = probe(path)
    except ValueError as e:
        storage.update(meta["id"], status="error", error=str(e))
        raise HTTPException(422, str(e))
    make_thumbnail(path, storage.match_dir(meta["id"]) / "thumb.jpg", at=min(1.0, info.duration / 2))
    return storage.update(meta["id"], status="ready", video=info.to_dict(), error=None)


# --- Estado ------------------------------------------------------------------------------------

@app.get("/api/health")
def health():
    patterns = ("*.pt", "*.onnx") if config.HAS_TORCH else ("*.onnx",)
    models = sorted({p.name for pat in patterns for p in config.MODELS_DIR.glob(pat)} - {config.DEFAULT_MODEL})
    return {"ok": True, "device": runtime_description(config.DEFAULT_MODEL), "default_model": config.DEFAULT_MODEL,
            "custom_models": models}


@app.get("/conectar", response_class=HTMLResponse)
def connect_page():
    """Página para el ordenador: QR que escanea la app del móvil para conectarse."""
    url = net.app_url()
    return f"""<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Conectar Futsal Tracker</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f14;color:#eef2f6;
font-family:system-ui,sans-serif;text-align:center}}.qr{{background:#fff;padding:16px;border-radius:16px;
width:min(320px,80vw);margin:24px auto}}.qr svg{{width:100%;height:auto;display:block}}
code{{font-size:22px;color:#c8f560}}p{{color:#8a97a8;max-width:420px;margin:8px auto}}</style></head>
<body><main><h1>Futsal Tracker</h1><p>En la app del móvil: <b>Conectar con el ordenador → Escanear código QR</b></p>
<div class="qr">{net.qr_svg(url)}</div><p>o escribe la dirección:</p><code>{url}</code>
<p>El móvil y este ordenador deben estar en la misma Wi-Fi.</p></main></body></html>"""


# --- Partidos ----------------------------------------------------------------------------------

@app.get("/api/matches")
def list_matches():
    return [_public(m) for m in storage.list_all() if m["status"] != "uploading"]


@app.get("/api/matches/{match_id}")
def get_match(match_id: str):
    return _public(_get(match_id))


@app.post("/api/matches")
def upload_match(file: UploadFile = File(...), title: str = Form("")):
    """Subida de un vídeo ya grabado (desde la galería del móvil o el ordenador)."""
    ext = storage.safe_ext(file.filename, file.content_type)
    meta = storage.create(title or Path(file.filename or "Partido").stem, "upload", ext)
    try:
        with open(storage.original_path(meta), "wb") as out:
            shutil.copyfileobj(file.file, out, length=4 * 1024 * 1024)
    except Exception:
        storage.delete(meta["id"])
        raise
    return _public(_finalize(meta))


class PatchBody(BaseModel):
    title: str | None = Field(default=None, max_length=120)


@app.patch("/api/matches/{match_id}")
def patch_match(match_id: str, body: PatchBody):
    _get(match_id)
    fields = {}
    if body.title is not None and body.title.strip():
        fields["title"] = body.title.strip()
    return _public(storage.update(match_id, **fields))


@app.delete("/api/matches/{match_id}")
def delete_match(match_id: str):
    _get(match_id)
    if jobs.is_running(match_id):
        raise HTTPException(409, "Cancela el análisis antes de borrar el partido")
    storage.delete(match_id)
    return {"ok": True}


# --- Subida por trozos durante la grabación ------------------------------------------------------
# El móvil envía el vídeo en trozos mientras graba (MediaRecorder con timeslice). Así un partido de
# 40 minutos no tiene que caber entero en la memoria del navegador y llega al servidor casi a la vez
# que termina la grabación.

class UploadStart(BaseModel):
    title: str = ""
    mime: str = "video/mp4"


@app.post("/api/uploads")
def start_upload(body: UploadStart):
    meta = storage.create(body.title or "Partido grabado", "recording", storage.safe_ext(None, body.mime))
    storage.part_path(meta).touch()
    return {"id": meta["id"]}


@app.put("/api/uploads/{match_id}/chunks/{index}")
async def upload_chunk(match_id: str, index: int, request: Request):
    meta = _get(match_id)
    if meta["status"] != "uploading":
        raise HTTPException(409, {"message": "La subida ya está cerrada", "closed": True})
    expected = meta["upload"]["next_chunk"]
    if index < expected:
        return {"ok": True, "next_chunk": expected, "duplicate": True}  # reintento de un trozo ya guardado
    if index > expected:
        raise HTTPException(409, {"message": f"Falta el trozo {expected}", "next_chunk": expected})
    data = await request.body()
    with open(storage.part_path(meta), "ab") as f:
        f.write(data)
    up = {"next_chunk": expected + 1, "bytes": meta["upload"]["bytes"] + len(data)}
    storage.update(match_id, upload=up)
    return {"ok": True, **up}


@app.post("/api/uploads/{match_id}/complete")
def complete_upload(match_id: str):
    meta = _get(match_id)
    if meta["status"] != "uploading":
        return _public(meta)
    part = storage.part_path(meta)
    if not part.exists() or part.stat().st_size == 0:
        raise HTTPException(400, "No se ha recibido ningún dato de vídeo")
    part.replace(storage.original_path(meta))
    return _public(_finalize(meta))


# --- Análisis ----------------------------------------------------------------------------------

class AnalyzeBody(BaseModel):
    model: str | None = None
    imgsz: int | None = Field(default=None, ge=320, le=1920)
    conf: float | None = Field(default=None, ge=0.01, le=0.9)
    tiles: int | None = Field(default=None, ge=1, le=4)
    detect_every: int | None = Field(default=None, ge=1, le=6)
    zoom: float | None = Field(default=None, ge=1.0, le=4.0)
    smoothing: float | None = Field(default=None, ge=0.1, le=3.0)
    vertical_follow: float | None = Field(default=None, ge=0.0, le=1.0)
    zoom_out_when_lost: bool | None = None
    output_height: int | None = Field(default=None, ge=360, le=1080)


@app.post("/api/matches/{match_id}/analyze")
def analyze(match_id: str, body: AnalyzeBody):
    meta = _get(match_id)
    if meta["status"] in ("uploading",) or not meta.get("video"):
        raise HTTPException(409, "El vídeo todavía no está listo")
    if jobs.is_running(match_id):
        raise HTTPException(409, "Este partido ya se está analizando")
    settings = AnalysisSettings.from_dict(body.model_dump(exclude_none=True))
    jobs.submit(match_id, settings)
    return _public(storage.load(match_id))


@app.post("/api/matches/{match_id}/cancel")
def cancel(match_id: str):
    _get(match_id)
    return {"ok": jobs.cancel(match_id)}


@app.get("/api/matches/{match_id}/track")
def track(match_id: str):
    _get(match_id)
    data = load_track(storage.match_dir(match_id))
    if data is None:
        raise HTTPException(404, "Este partido todavía no se ha analizado")
    return data


@app.get("/api/matches/{match_id}/media/{kind}")
def media(match_id: str, kind: str, download: bool = False):
    meta = _get(match_id)
    d = storage.match_dir(match_id)
    if kind == "original":
        path = d / meta["original"]
    elif kind in storage.MEDIA_FILES:
        path = d / storage.MEDIA_FILES[kind]
    else:
        raise HTTPException(404, "Tipo de archivo desconocido")
    if not path.exists():
        raise HTTPException(404, "Archivo no disponible")
    safe_title = "".join(c if c.isalnum() or c in "-_ " else "_" for c in meta["title"]).strip() or "partido"
    suffix = {"original": "original", "annotated": "balon", "tracked": "seguimiento", "thumb": "miniatura"}[kind]
    filename = f"{safe_title} - {suffix}{path.suffix}"
    # FileResponse admite peticiones Range, necesarias para avanzar en el vídeo en iPhone.
    return FileResponse(path, filename=filename if download else None,
                        content_disposition_type="attachment" if download else "inline")


# --- Frontend compilado ------------------------------------------------------------------------

class SPAStaticFiles(StaticFiles):
    async def get_response(self, path, scope):
        try:
            return await super().get_response(path, scope)
        except Exception:
            return await super().get_response("index.html", scope)


if config.FRONTEND_DIST.exists():
    app.mount("/", SPAStaticFiles(directory=config.FRONTEND_DIST, html=True), name="frontend")
