"""Lectura y escritura de vídeo mediante FFmpeg.

Se usa FFmpeg (y no cv2.VideoCapture) porque los vídeos grabados desde el navegador
(WebM de Android, MP4 de iPhone) suelen tener frame rate variable, rotación en metadatos
o duración ausente. FFmpeg normaliza todo a fotogramas BGR a frame rate constante.
"""
from __future__ import annotations

import json
import re
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterator

import numpy as np

from .. import config


@dataclass
class VideoInfo:
    width: int
    height: int
    fps: float
    duration: float
    codec: str
    has_audio: bool

    @property
    def frame_count(self) -> int:
        return max(1, int(round(self.duration * self.fps)))

    def to_dict(self) -> dict:
        d = asdict(self)
        d["frame_count"] = self.frame_count
        return d


def _parse_rate(rate: str | None) -> float:
    if not rate or rate in ("0/0", "N/A"):
        return 0.0
    if "/" in rate:
        num, den = rate.split("/", 1)
        try:
            return float(num) / float(den) if float(den) else 0.0
        except ValueError:
            return 0.0
    try:
        return float(rate)
    except ValueError:
        return 0.0


def _rotation(stream: dict) -> int:
    rot = stream.get("tags", {}).get("rotate")
    if rot is not None:
        try:
            return int(float(rot))
        except ValueError:
            pass
    for sd in stream.get("side_data_list", []) or []:
        if "rotation" in sd:
            try:
                return int(float(sd["rotation"]))
            except (TypeError, ValueError):
                pass
    return 0


def _scan_duration(path: Path) -> float:
    """Duración recorriendo los paquetes sin decodificar (WebM de MediaRecorder no la guarda)."""
    proc = subprocess.run(
        [config.FFMPEG, "-hide_banner", "-nostdin", "-i", str(path), "-map", "0:v:0", "-c", "copy", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    times = re.findall(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr)
    if not times:
        return 0.0
    h, m, s = times[-1]
    return int(h) * 3600 + int(m) * 60 + float(s)


def probe(path: Path) -> VideoInfo:
    proc = subprocess.run(
        [config.FFPROBE, "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(path)],
        capture_output=True, text=True,
    )
    if proc.returncode != 0:
        raise ValueError(f"No se puede leer el vídeo: {proc.stderr.strip()[:300]}")
    data = json.loads(proc.stdout or "{}")
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if video is None:
        raise ValueError("El archivo no contiene ninguna pista de vídeo")

    width, height = int(video["width"]), int(video["height"])
    # FFmpeg aplica la rotación al decodificar, así que las dimensiones reales se intercambian.
    if abs(_rotation(video)) % 180 == 90:
        width, height = height, width

    fps = _parse_rate(video.get("avg_frame_rate"))
    if not 1 <= fps <= 240:
        fps = _parse_rate(video.get("r_frame_rate"))
    if not 1 <= fps <= 240:
        fps = 30.0

    duration = _parse_rate(data.get("format", {}).get("duration")) or _parse_rate(video.get("duration"))
    if duration <= 0:
        duration = _scan_duration(path)

    return VideoInfo(
        width=width,
        height=height,
        fps=round(fps, 3),
        duration=round(duration, 3),
        codec=video.get("codec_name", "?"),
        has_audio=any(s.get("codec_type") == "audio" for s in streams),
    )


def processing_size(info: VideoInfo, max_width: int) -> tuple[int, int]:
    """Tamaño (par) al que se procesa el vídeo: se reduce si supera max_width."""
    w, h = info.width, info.height
    if max_width and w > max_width:
        h = h * max_width / w
        w = max_width
    return int(w) // 2 * 2, int(round(h)) // 2 * 2


def read_frames(path: Path, size: tuple[int, int], fps: float) -> Iterator[np.ndarray]:
    """Genera fotogramas BGR de tamaño `size` a frame rate constante `fps`."""
    w, h = size
    cmd = [
        config.FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path),
        "-map", "0:v:0", "-vf", f"fps={fps},scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=w * h * 3 * 4)
    frame_bytes = w * h * 3
    try:
        assert proc.stdout is not None
        while True:
            buf = proc.stdout.read(frame_bytes)
            if len(buf) < frame_bytes:
                break
            yield np.frombuffer(buf, np.uint8).reshape(h, w, 3)
    finally:
        if proc.stdout:
            proc.stdout.close()
        proc.kill()
        proc.wait()


class VideoWriter:
    """Codifica fotogramas BGR a MP4 H.264 (reproducible en iPhone, Android y navegador).

    Si se indica `audio_from`, al cerrar se añade el audio del original en un segundo paso (sin
    recodificar el vídeo). Hacerlo en el mismo proceso con -shortest corta la entrada de vídeo
    en cuanto termina el audio, y el audio de los móviles a veces dura unos ms menos que el vídeo.
    """

    def __init__(self, out_path: Path, size: tuple[int, int], fps: float, audio_from: Path | None = None,
                 crf: int = 20, preset: str = "veryfast"):
        w, h = size
        self.out_path = out_path
        self.audio_from = audio_from
        self.tmp_path = out_path.with_name(out_path.stem + ".tmp.mp4")
        cmd = [
            config.FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
            "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", str(self.tmp_path),
        ]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)

    def write(self, frame: np.ndarray) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(np.ascontiguousarray(frame).tobytes())

    def close(self) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.close()
        err = self.proc.stderr.read().decode(errors="replace") if self.proc.stderr else ""
        if self.proc.wait() != 0:
            self.tmp_path.unlink(missing_ok=True)
            raise RuntimeError(f"FFmpeg falló al codificar {self.out_path.name}: {err[:500]}")
        if self.audio_from is None:
            self.tmp_path.replace(self.out_path)
            return
        muxed = self.out_path.with_name(self.out_path.stem + ".mux.mp4")
        proc = subprocess.run(
            [config.FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
             "-i", str(self.tmp_path), "-i", str(self.audio_from),
             "-map", "0:v:0", "-map", "1:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k",
             "-shortest", "-movflags", "+faststart", str(muxed)],
            capture_output=True, text=True,
        )
        if proc.returncode == 0:
            muxed.replace(self.out_path)
            self.tmp_path.unlink(missing_ok=True)
        else:  # el audio no es imprescindible: se entrega el vídeo sin sonido
            muxed.unlink(missing_ok=True)
            self.tmp_path.replace(self.out_path)

    def abort(self) -> None:
        self.proc.kill()
        self.proc.wait()
        self.tmp_path.unlink(missing_ok=True)


def make_thumbnail(path: Path, out: Path, at: float = 1.0) -> bool:
    proc = subprocess.run(
        [config.FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-ss", str(at), "-i", str(path),
         "-frames:v", "1", "-vf", "scale=480:-2", str(out)],
        capture_output=True,
    )
    if proc.returncode != 0 or not out.exists():
        # Vídeos de menos de `at` segundos: usa el primer fotograma.
        proc = subprocess.run(
            [config.FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", str(path),
             "-frames:v", "1", "-vf", "scale=480:-2", str(out)],
            capture_output=True,
        )
    return out.exists()
