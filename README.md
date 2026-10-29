# Futsal Tracker — Fase 1

Graba partidos de fútbol sala con el móvil y genera automáticamente un vídeo cuyo encuadre
**sigue el balón**, detectado con IA (YOLO). Los móviles no se mueven: el seguimiento es un
recorte digital que se desplaza dentro de la imagen.

Esta es la **fase 1** (un solo móvil). La fase 2 (dos móviles → panorámica) está diseñada en
[docs/FASE2_DOS_MOVILES.md](docs/FASE2_DOS_MOVILES.md).

## Arquitectura

```
 Móvil (iPhone / Android)                     Ordenador / servidor (Python)
┌─────────────────────────────┐   HTTPS   ┌──────────────────────────────────────────┐
│ PWA React + TypeScript      │ ────────▶ │ FastAPI                                  │
│ · getUserMedia (cámara)     │  trozos   │ · guarda el ORIGINAL intacto             │
│ · MediaRecorder (grabación) │  de 4 s   │ · cola de análisis (1 a la vez)          │
│ · copia local en IndexedDB  │           │                                          │
│ · subida de vídeos          │ ◀──────── │ Pipeline:                                │
│ · progreso, reproductor,    │  MP4      │  FFmpeg → YOLO (ONNX o PyTorch)          │
│   descargas                 │           │   → filtro de falsos positivos fijos     │
└─────────────────────────────┘           │   → Kalman + interpolación de huecos     │
                                          │   → cámara virtual suavizada             │
                                          │   → render H.264 + audio (FFmpeg)        │
                                          └──────────────────────────────────────────┘
```

**Por qué esta división:** la detección con YOLO de un partido entero (40 min × 30 fps = 72 000
fotogramas) necesita una GPU o, como mínimo, un ordenador; un navegador móvil no puede hacerlo y
en iPhone, además, Safari mata las pestañas que consumen mucha memoria. El móvil hace lo que hace
bien (grabar) y el servidor hace la IA. El análisis es *offline* (sobre el vídeo completo), lo que
permite cosas imposibles en directo: interpolar cuando un jugador tapa el balón y suavizar el
encuadre "mirando al futuro", como un operador de cámara.

### Qué hace cada pieza

| Archivo | Función |
|---|---|
| `backend/app/pipeline/detector.py` | YOLO real. Pesos COCO (clase 32 *sports ball*) o un modelo propio con clase *ball*. Backends PyTorch (`.pt`) y ONNX Runtime (`.onnx`, sin PyTorch). Inferencia por teselas opcional para balones pequeños. |
| `backend/app/pipeline/tracker.py` | Filtro de puntos estáticos (focos del techo, balones de reserva), filtro de Kalman con ventana de búsqueda creciente, re-adquisición con confirmación, interpolación de huecos ≤ 1,2 s y descarte de detecciones aisladas. |
| `backend/app/pipeline/camera.py` | Cámara virtual: mantiene el encuadre al perder el balón, abre el plano tras 2 s, suavizado gaussiano de fase cero, anticipación y límites de velocidad/aceleración (sin tirones). Zoom ajustable. |
| `backend/app/pipeline/render.py` | Vídeo anotado (balón, estela, estado, recuadro de la cámara virtual) y recorte subpíxel para el vídeo seguido. |
| `backend/app/pipeline/analyze.py` | Orquesta todo con progreso y cancelación. Cachea la detección: cambiar zoom/suavidad y reanalizar no repite YOLO. |
| `backend/app/main.py` | API: subida, subida por trozos durante la grabación, análisis, progreso, trayectoria, descargas (con `Range`, necesario en iPhone). |
| `frontend/src/lib/recorder.ts` | Grabación con MediaRecorder; cada trozo se guarda en IndexedDB **antes** de subirse, con reintentos. Si cae la Wi-Fi del pabellón el original no se pierde. |
| `training/` | Herramientas para entrenar un modelo específico de fútbol sala. Ver [docs/ENTRENAMIENTO.md](docs/ENTRENAMIENTO.md). |

## App nativa (Android / iPhone)

Hay app nativa hecha con Capacitor: se instala en el móvil, se conecta al ordenador escaneando un
QR y guarda los vídeos en la galería. El APK de Android se compila solo en GitHub Actions.
Instrucciones completas en [docs/APP_NATIVA.md](docs/APP_NATIVA.md).

## Instalación rápida (sin programar)

1. Instala **Python 3.10+** (https://www.python.org/downloads/ — en Windows marca *Add python.exe to PATH*)
   y **FFmpeg** (Windows: `winget install Gyan.FFmpeg` · Mac: `brew install ffmpeg`).
2. Descomprime `FutsalTracker.zip` y haz doble clic en:
   - Windows: `iniciar.bat`
   - Mac: `iniciar.command` (la primera vez: clic derecho → *Abrir*)
3. La primera vez instala lo necesario y descarga el modelo (unos minutos). Después aparece:
   ```
   En el MÓVIL (misma Wi-Fi):  https://192.168.1.35:8443
   ```
4. Abre esa dirección en el móvil, acepta el aviso del certificado y, en iPhone,
   *Compartir → Añadir a pantalla de inicio* para tenerla como una app.

El ordenador tiene que estar encendido y con la ventana abierta mientras usas la app: es quien hace
el análisis con IA y guarda los partidos (en `backend/data/`). Si Windows pregunta por el
cortafuegos, permite el acceso en redes privadas.

## Cómo ejecutarlo

Requisitos: Python 3.10+, Node 18+, FFmpeg (`brew install ffmpeg`, `sudo apt install ffmpeg`,
o `winget install ffmpeg`).

### 1. Backend (en el ordenador)

```bash
cd futsal-tracker/backend
python -m venv .venv
source .venv/bin/activate              # Windows: .venv\Scripts\activate

# Opción A — ligera, sin PyTorch (~100 MB). Usa YOLO11n en ONNX.
pip install -r requirements.txt
python scripts/download_models.py

# Opción B — con PyTorch (recomendada si tienes GPU NVIDIA o un Mac M1+, y necesaria para entrenar).
# Con GPU NVIDIA instala antes PyTorch con CUDA: https://pytorch.org/get-started/locally/
pip install -r requirements-torch.txt  # el modelo yolo11s.pt se descarga solo

uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 2. Frontend

**Desarrollo** (recarga en caliente):

```bash
cd futsal-tracker/frontend
npm install
npm run dev
```

Abre en el móvil `https://<IP-del-ordenador>:5173` (móvil y ordenador en la misma Wi-Fi; la IP se
ve con `ipconfig` / `ifconfig`). El certificado es autofirmado: acepta el aviso
(iPhone: *Mostrar detalles → visitar este sitio web*). **HTTPS es obligatorio**: los navegadores
solo permiten usar la cámara en páginas seguras.

**Producción** (un solo servidor): `npm run build`, y el backend sirve la app desde `frontend/dist`.
Para HTTPS genera un certificado y arranca uvicorn con él:

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=futsal" \
  -keyout certs/key.pem -out certs/cert.pem
uvicorn app.main:app --host 0.0.0.0 --port 8443 --ssl-keyfile certs/key.pem --ssl-certfile certs/cert.pem
```

En el iPhone, *Compartir → Añadir a pantalla de inicio* la instala como app.

### 3. Tests

```bash
cd backend && pytest                    # seguimiento, cámara virtual y API extremo a extremo
python scripts/make_synthetic_clip.py data/sintetico.mp4
python scripts/evaluate.py data/sintetico.mp4 --model yolo11n.onnx   # YOLO real + métricas
```

## Uso

1. **GRABAR PARTIDO**: coloca el móvil en horizontal en un trípode alto (grada), con toda la pista
   en el encuadre. Si el móvil tiene gran angular, elígela en ⚙. El vídeo se sube mientras grabas.
2. **ANALIZAR VÍDEO**: sube un vídeo ya grabado (con la app de cámara nativa se graba con mejor
   calidad y estabilidad que desde el navegador).
3. **MIS PARTIDOS**: progreso del análisis, reproductor con tres vistas, línea de tiempo de la
   detección (toca para saltar), reanálisis con otro zoom/suavidad, renombrar, borrar y descargar
   el **original**, el vídeo **con el balón identificado** y el vídeo **con seguimiento**.

Ajustes de análisis: *Rápido* (detecta 1 de cada 2 fotogramas), *Equilibrado*, *Máxima* (teselas,
para balones muy pequeños), zoom 1–4×, suavidad, seguimiento vertical, calidad 540p–1080p.

## Rendimiento orientativo (estimaciones, salvo la última línea)

| Equipo | Partido de 40 min (1080p, 30 fps, *Equilibrado*) |
|---|---|
| GPU NVIDIA (RTX 3060) con yolo11s | ~15–25 min |
| Mac M1/M2 (MPS/CoreML) | ~40–70 min |
| CPU de 4 núcleos con yolo11n ONNX | ~2–3 h (usa *Rápido* para la mitad) |

Medido en este entorno: CPU de 4 núcleos, yolo11n ONNX a 1280 px → ~9 fps de detección
(12 s de vídeo en 40 s, incluido el render).

## Estado real y limitaciones (léelo)

- **Precisión del modelo genérico:** los pesos COCO detectan bien un balón cuando se ve grande,
  pero en un plano general de pista el balón ocupa 10–20 px, va desenfocado por el movimiento y
  tiene muchos "parecidos" (cabezas, focos del techo). En las pruebas con vídeo sintético, YOLO11n
  detectó los focos (que el filtro de estáticos elimina correctamente) y alguna cabeza, pero casi
  nunca el balón dibujado. **Para calidad de producción hay que entrenar un modelo con vídeos de
  fútbol sala** — está todo preparado en `training/` y explicado en
  [docs/ENTRENAMIENTO.md](docs/ENTRENAMIENTO.md). Con 1 500–3 000 fotogramas etiquetados es
  habitual pasar de una detección pobre a > 85–90 % de fotogramas con balón.
- **No se ha probado todavía con un partido real** (este entorno no tiene acceso a vídeos de
  fútbol sala). Lo que sí está verificado: tests del seguimiento y de la cámara virtual, la API de
  extremo a extremo, la inferencia YOLO real (coordenadas correctas), y el flujo completo en
  Chromium móvil: grabar con cámara → subida por trozos → copia local → analizar → progreso →
  reproducir → descargar.
- **iPhone / Safari:** graba en MP4 (H.264) desde iOS 14.3. La pantalla debe quedarse encendida y
  la app en primer plano: si se bloquea el móvil, iOS corta la cámara (la app pide *wake lock*,
  disponible desde iOS 16.4). Para partidos completos en iPhone sin estas limitaciones, una app
  nativa es más fiable (ver abajo).
- **Android / Chrome:** graba MP4 desde Chrome 126; en versiones anteriores, WebM (VP8/VP9). Los
  vídeos generados son siempre MP4 H.264 + AAC, que se reproducen en cualquier dispositivo.
- **Licencia:** Ultralytics YOLO es AGPL-3.0. Para un producto comercial cerrado necesitas su
  licencia Enterprise o cambiar a un detector con licencia permisiva (p. ej. RT-DETR de PaddlePaddle
  o YOLOX, Apache-2.0); el resto del pipeline no cambia.

## ¿Cuándo hace falta desarrollo nativo?

| Funcionalidad | Navegador (PWA) | Nativo (Swift / Kotlin o React Native) |
|---|---|---|
| Grabar 1 móvil, subir, ver y descargar | ✅ (esta fase) | ✅ |
| Grabar con pantalla apagada / en segundo plano | ❌ | ✅ |
| Fijar exposición, enfoque, estabilización, 4K/60 | Limitado | ✅ (AVFoundation / CameraX) |
| Elegir gran angular 0,5× | Depende del navegador | ✅ |
| Sincronizar 2 móviles con precisión de ms (fase 2) | Aproximado | ✅ (relojes + timestamps de fotograma) |
| Detección en el propio móvil | ❌ (muy lenta) | ✅ (CoreML / TFLite) |

Recomendación: mantener este backend y, para la fase 2, envolver la app en **Capacitor** (como ya
hace el proyecto `app/` de este repositorio) con un plugin nativo de cámara. La API del servidor no
cambia.
