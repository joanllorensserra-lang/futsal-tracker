# Futsal Tracker

Graba partidos de fútbol sala con el móvil y obtén un vídeo cuya cámara **sigue la jugada**, como
las cámaras con IA tipo Veo, pero **sin cámara especial, sin suscripción y sin servidor**: todo
pasa dentro del propio móvil.

**Abrir la app:** https://joanllorensserra-lang.github.io/futsal-tracker/ (en el iPhone, con Safari;
después *Compartir → Añadir a pantalla de inicio*).

## Cómo se usa

1. **Grabar:** pon el móvil en alto (trípode o grada), en la línea de medio campo y en horizontal.
   La app elige sola la cámara **ultra gran angular (0,5×)** para captar toda la pista. Pulsa grabar
   y no bloquees el móvil ni cambies de app hasta el final.
2. **Marcar la pista:** en el partido, *Marcar la pista* y toca sus 4 esquinas. Así la IA ignora al
   público y los banquillos. Se recuerda para el siguiente partido.
3. **Analizar:** *Analizar partido*. La IA (YOLO) busca el balón y a los jugadores en todo el vídeo
   **en el móvil**. Tarda más que el propio partido: déjalo cargando. Si se interrumpe, sigue donde
   se quedó.
4. **Ver y exportar:** *Sigue la jugada* muestra el partido con la cámara virtual; *Crear vídeo con
   seguimiento* genera el MP4 (el tramo que quieras) y *Guardar* lo manda a Fotos. El original con
   la pista completa se conserva siempre.

### Foto del balón

En **Foto del balón** (inicio, o ⚙️ en la pantalla de grabar) se hace una foto al balón que usáis
o se elige de la galería. La app lo busca en la foto (o lo marcas tocándolo) y aprende sus colores.
Al analizar, acepta candidatos más dudosos de la IA pero solo si tienen el color de vuestro balón.

Además, como el móvil no se mueve, la app aprende el **fondo** (suelo, líneas, focos) y descarta
"balones" que en realidad son parte del fondo: marcas del suelo, reflejos, focos.

Prueba con 20 s de un partido real (balón blanco): sin foto, 0 balones de verdad y 7 errores;
con foto y fondo, 5 balones de verdad y 1 error. Sigue sin ser un modelo entrenado: con un balón
de colores llamativos funcionará mejor que con uno blanco (que se parece a las líneas del suelo).

### Resumen de goles (como los highlights de Veo)

Después del análisis, la sección **Resumen: goles y ocasiones** lista los momentos del partido:

- **Ocasión:** la jugada llega a la zona de una portería.
- **Gol probable:** una ocasión seguida de un **saque de centro** (jugadores repartidos en su
  campo, quietos, y el juego en el medio). En fútbol sala solo se saca de centro tras un gol o al
  empezar cada parte. Si además hay un **grito del público** justo después, suma confianza.

El sonido se mide mientras se graba (y, en un vídeo importado, escuchándolo acelerado y sin que
suene, a la vez que el análisis). La pista hay que marcarla **empezando por las 2 esquinas de una
portería**: así la app sabe dónde están las porterías, esté donde esté el móvil.

Toca un momento para verlo; quita los que no sean, cambia *Gol* / *Ocasión* o añade jugadas a
mano. **Vídeo de los goles** crea un único vídeo con todos los goles seguidos (con la cámara que
sigue la jugada y un rótulo "GOL · minuto"); **Resumen con ocasiones** incluye también las
ocasiones.

Es una detección por reglas, no un modelo entrenado como el de Veo: hay que revisarla.

### Con 2 móviles (una sola cámara panorámica)

Un móvil solo no siempre capta toda la pista con buena calidad. Con dos, cada uno graba una mitad
y la app los une en una panorámica por la que se mueve la cámara virtual:

1. En el móvil principal: *Grabar* → **2 móviles**. Sale un código QR.
2. Con el otro móvil, abre la app Cámara, apunta al QR y toca el enlace: se abre la app como
   *cámara derecha* del mismo partido.
3. Pon los dos juntos en el medio campo: el principal mirando a la mitad izquierda y el otro a la
   derecha, con un poco de pista repetida en el centro. Graba en los dos.
4. Al acabar, en el móvil derecho pulsa **Enviar vídeo** → AirDrop al principal (o guárdalo en
   Archivos). No cambies el nombre del archivo: lleva la hora de inicio para sincronizar.
5. En el principal, abre el partido → **Añadir vídeo de la cámara derecha**. La app une las dos
   imágenes sola (busca dónde coinciden las líneas y los jugadores del centro); si algo no encaja,
   se corrige con los controles de solape, altura y desfase. Marca la pista y analiza: se analizan
   los dos vídeos y el seguimiento pasa de una imagen a la otra.

#### Veo Go y esta app

[Veo Go](https://www.veo.com/es/product/veo-go) es la versión de Veo con dos iPhone en lugar de su
cámara. Lo que hace Veo Go y cómo lo hace esta app:

| | Veo Go | Futsal Tracker |
|---|---|---|
| Móviles | 2 iPhone con gran angular (iPhone 11 o posterior, no SE ni 16e), iOS 17+ | 2 móviles con cámara 0,5× (iPhone 11+; también Android) |
| Emparejar | Escanear un QR | Escanear un QR con la cámara del otro móvil |
| Montaje | Soporte para los 2 iPhone + trípode con bolsa de agua; cada uno graba media pista | Igual: los dos juntos en un trípode, cada uno media pista y un poco de solape |
| Consejos | Que se vea toda la pista; no mover el trípode; no hacen falta las líneas | Los mismos (salen en la pantalla de grabar) |
| Espacio | ~6 GB por móvil y hora | ~2,7 GB por móvil y hora (6 Mbps; se cambia en Ajustes). Avisa si no caben 2 h |
| Unir las imágenes | En la nube, tras subir los dos vídeos | En el móvil principal, automático (AirDrop del segundo vídeo) |
| Seguimiento | La IA de Veo sigue la jugada en la nube | La IA sigue la jugada en el móvil (balón o jugadores) |
| Resultado | Partido panorámico + cámara que sigue; resúmenes automáticos; el partido completo solo se comparte por enlace | MP4 con la cámara que sigue (el tramo que quieras), guardado en Fotos |
| Precio | Suscripción obligatoria (20 h de grabación al mes, 6 meses de almacenamiento) | Gratis, sin límite de horas, los vídeos son tuyos |
| No incluye | Estadísticas, Player Spotlight, directo | Resúmenes automáticos de goles, estadísticas, directo |

## Cómo funciona (igual que Veo, pero en el móvil)

Veo graba **toda la pista** con dos lentes gran angular y, después del partido, una IA localiza el
balón en cada fotograma y mueve una **cámara virtual** (un recorte) por la imagen. Aquí se hace lo
mismo con la ultra gran angular del móvil:

- **Detección** (`frontend/src/lib/detector.ts`): YOLO11n con ONNX Runtime Web (GPU con WebGPU o
  CPU con WebAssembly multihilo, se elige la más rápida). La imagen se divide en teselas de 640 px
  para no perder el balón, que ocupa pocos píxeles; mientras se sigue el balón solo se analiza una
  tesela a su alrededor.
- **Seguimiento** (`tracker.ts`): filtro de puntos fijos (focos), Kalman, re-adquisición e
  interpolación de huecos.
- **Jugada** (`action.ts`): si no se ve el balón, la cámara sigue el centro de los jugadores que
  están dentro de la pista.
- **Cámara virtual** (`camera.ts`): suavizado de fase cero (anticipa la jugada), límites de
  velocidad y aceleración, zoom ajustable y plano abierto cuando no se sabe dónde está la jugada.
- **Exportación** (`exporter.ts`): reproduce el original, recorta cada fotograma en un lienzo y lo
  graba con su audio.

**Límite actual:** el modelo genérico (COCO) reconoce muy bien a las personas pero apenas ve el
balón de fútbol sala en un plano de toda la pista. Por eso hoy la cámara sigue sobre todo a los
jugadores. Para seguir el balón de verdad hay que entrenar un modelo con fotogramas de tus
partidos ([docs/ENTRENAMIENTO.md](docs/ENTRENAMIENTO.md)) y cargarlo en *Ajustes → Modelo de IA*.

## Desarrollo

```bash
cd frontend
npm install
npm run dev        # https://<IP-del-ordenador>:5173 (abrir desde el móvil en la misma Wi-Fi)
```

El workflow `.github/workflows/web.yml` publica la app en GitHub Pages en cada cambio de
`frontend/` y `.github/workflows/apps.yml` compila el APK de Android.

---

# Modo servidor (opcional)

La primera versión analizaba los vídeos en un ordenador con Python. Sigue en `backend/` y es útil
para entrenar el modelo propio y para analizar en un PC potente. La app web ya no lo necesita.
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
cd backend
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
cd frontend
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

La app ya está empaquetada con **Capacitor** (ver [docs/APP_NATIVA.md](docs/APP_NATIVA.md)); el siguiente paso es un plugin nativo de cámara. La API del servidor no cambia.
