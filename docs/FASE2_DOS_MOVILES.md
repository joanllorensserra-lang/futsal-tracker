# Fase 2 — Dos móviles como una cámara panorámica

El pipeline de la fase 1 ya está preparado: el tracker y la cámara virtual trabajan sobre
"una imagen" de cualquier anchura. En la fase 2 esa imagen será la panorámica de los dos móviles
(p. ej. 3840×1080), y el recorte 16:9 se desplazará por ella (`crop_size` ya lo contempla).

## 1. Conexión (QR + Wi-Fi local)

- El móvil A ("maestro") muestra un QR con `{sesión, IP del servidor, token}`.
- El móvil B ("esclavo") lo escanea y ambos abren un WebSocket con el servidor.
- Se elige qué móvil es izquierdo y derecho en pantalla.

Es lo más sencillo y fiable: no depende de Bluetooth ni de emparejamientos del sistema, y funciona
entre iPhone y Android.

## 2. Sincronización

1. **Relojes:** cada móvil mide su desfase con el servidor (intercambio tipo NTP por WebSocket,
   20–50 muestras, se queda la de menor latencia) → precisión ~5–10 ms en Wi-Fi local.
2. **Arranque:** el servidor ordena "grabar en T+2 s"; cada móvil anota la hora real del primer fotograma.
3. **Ajuste fino en el servidor:** correlación cruzada del **audio** de ambas grabaciones (pitidos,
   golpeos y voces) → desfase con precisión de < 1 fotograma. Opcional: un destello/palmada al inicio.
4. Se recorta el inicio de una de las dos para alinearlas, y ambas se remuestrean a fps constante.

En navegador el paso 2 es impreciso (no hay timestamps fiables por fotograma), pero el paso 3 lo
compensa. En nativo (AVFoundation / CameraX) se obtienen timestamps de fotograma exactos.

## 3. Calibración

- Los móviles van en un soporte fijo con ~10–20 % de solape entre imágenes.
- Una vez por montaje: se detectan puntos clave en la zona común (SIFT/ORB + RANSAC) en un
  fotograma con buena luz → homografía de B respecto a A. Mejor aún, usar las **líneas de la
  pista** (conocidas: 40×20 m) para una calibración métrica.
- Se corrige la distorsión de la lente (sobre todo en gran angular) con los parámetros de cada modelo de móvil.
- La calibración se guarda y se reutiliza en todo el partido (la cámara no se mueve).

## 4. Unión (stitching)

- Proyección cilíndrica de ambas imágenes + homografía → panorámica.
- Fusión en la zona de solape con máscara de costura fija y degradado (multi-band blending).
- Igualación de exposición/color entre móviles (ganancia por canal estimada en el solape).
- 180° reales requieren gran angular en ambos (2 × ~120° con solape). Con lentes normales (~70°)
  se consiguen ~120–130°, suficiente para cubrir una pista desde la grada.

## 5. Detección y seguimiento en la panorámica

- Se detecta en cada imagen por separado (más resolución, igual que las teselas) y se proyectan las
  detecciones a la panorámica; las duplicadas en la zona de solape se fusionan con NMS.
- El tracker y la cámara virtual de la fase 1 se reutilizan sin cambios.
- El vídeo final solo renderiza la zona que se ve (no hace falta generar la panorámica completa
  salvo que se quiera descargar).

## 6. Plan de trabajo propuesto

1. Modelo propio de fútbol sala funcionando (fase 1 validada con partidos reales).
2. App con Capacitor + plugin nativo de cámara (timestamps, gran angular, pantalla apagada).
3. Sesión QR + WebSocket + sincronización de relojes.
4. Alineación por audio en el servidor.
5. Calibración y stitching offline sobre dos vídeos de prueba.
6. Integración en el pipeline de análisis y en la interfaz.
