"""Cola de análisis en segundo plano (un análisis a la vez: la GPU/CPU es el cuello de botella)."""
from __future__ import annotations

import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

from . import storage
from .pipeline.analyze import AnalysisSettings, Cancelled, run_analysis
from .pipeline.video_io import VideoInfo

_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="analysis")
_cancel: dict[str, threading.Event] = {}
_lock = threading.Lock()


def submit(match_id: str, settings: AnalysisSettings) -> None:
    with _lock:
        if match_id in _cancel:
            raise RuntimeError("Este partido ya se está analizando")
        _cancel[match_id] = threading.Event()
    storage.update(match_id, status="queued", progress=0.0, stage="En cola", error=None)
    _executor.submit(_run, match_id, settings)


def cancel(match_id: str) -> bool:
    with _lock:
        ev = _cancel.get(match_id)
    if ev is None:
        return False
    ev.set()
    return True


def is_running(match_id: str) -> bool:
    with _lock:
        return match_id in _cancel


def _run(match_id: str, settings: AnalysisSettings) -> None:
    ev = _cancel[match_id]
    last_write = [0.0]

    def progress(stage: str, frac: float) -> None:
        now = time.time()
        if now - last_write[0] >= 0.5 or frac >= 1.0:
            last_write[0] = now
            storage.update(match_id, progress=round(frac, 4), stage=stage)

    try:
        meta = storage.update(match_id, status="processing", stage="Cargando modelo", progress=0.0)
        info = VideoInfo(**{k: v for k, v in meta["video"].items() if k != "frame_count"})
        result = run_analysis(storage.match_dir(match_id), storage.original_path(meta), info, settings, progress, ev)
        storage.update(match_id, status="done", progress=1.0, stage="Completado", analysis=result,
                       analyzed_at=time.time())
    except Cancelled:
        prev = storage.load(match_id).get("analysis")
        storage.update(match_id, status="done" if prev else "ready", progress=0.0, stage="Cancelado")
    except Exception as e:  # noqa: BLE001 - se informa al usuario
        traceback.print_exc()
        storage.update(match_id, status="error", error=str(e)[:500], stage="Error")
    finally:
        with _lock:
            _cancel.pop(match_id, None)
