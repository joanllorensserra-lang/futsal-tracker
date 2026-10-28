# Entrenar un modelo de balón para fútbol sala

El modelo genérico (COCO, clase *sports ball*) está entrenado con fotos donde el balón suele verse
grande y nítido. En un plano general de futsal el balón mide 10–20 px, está desenfocado y compite
con cabezas, focos y balones de reserva. Un modelo ajustado con **tus** vídeos (tu pabellón, tu
altura de cámara, tu balón) mejora drásticamente.

Necesitas `pip install -r backend/requirements-torch.txt` y, preferiblemente, una GPU
(Google Colab gratuito sirve).

## 1. Recoger vídeos

- 3–5 partidos o entrenamientos, grabados **como los grabarás después** (misma altura y posición).
- Mejor si incluyen distintos pabellones, luz, colores de balón y equipaciones.

## 2. Extraer fotogramas variados

```bash
cd training
python extract_frames.py ../backend/data/matches/*/original.* --out dataset/raw --every 1.5
```

Objetivo: **1 500–3 000 imágenes** (más es mejor). Incluye fotogramas sin balón visible: también
enseñan al modelo qué *no* es un balón.

## 3. Pre-etiquetar y corregir

```bash
python autolabel.py dataset/raw --model yolo11m.pt --conf 0.2   # propone cajas en dataset/labels_auto
```

Importa `dataset/raw` + `dataset/labels_auto` en una herramienta de etiquetado y corrige:

- **CVAT** (gratis, cvat.ai) o **Label Studio** (local): formato *YOLO 1.1*.
- **Roboflow** (web): sube imágenes y etiquetas, exporta en formato *YOLOv8/YOLO11*.

Reglas de etiquetado (consistencia > cantidad):
1. Una sola clase: `ball`. Caja ajustada al balón (incluido el desenfoque de movimiento).
2. Solo el balón **en juego**. Balones de reserva en la banda: sin etiquetar (así el modelo aprende a ignorarlos).
3. Balón parcialmente tapado: etiquétalo si se ve ≥ 30 %. Totalmente tapado: sin etiqueta.
4. Guarda las etiquetas corregidas en `dataset/labels/` (un `.txt` por imagen).

## 4. Separar entrenamiento / validación y entrenar

```bash
python split_dataset.py --images dataset/raw --labels dataset/labels --out dataset/futsal --val 0.2
python train.py --data dataset/futsal/futsal_ball.yaml --model yolo11s.pt --epochs 100 --imgsz 1280
```

- La separación es **por partido** para que la validación sea honesta.
- `imgsz 1280` es importante: a 640 el balón queda en 5–10 px y la red casi no lo ve.
- `train.py` copia el mejor modelo a `backend/models/futsal_ball.pt` y muestra el mAP50.
  Referencia: mAP50 > 0,8 es un buen modelo para seguimiento (el tracker rellena el resto).
- Al existir `backend/models/futsal*.pt`, pasa a ser el modelo por defecto. Para usarlo sin
  PyTorch en el servidor, expórtalo: `yolo export model=backend/models/futsal_ball.pt format=onnx dynamic=True`.

## 5. Iterar

1. Analiza partidos nuevos con el modelo propio.
2. En la línea de tiempo de la app, los tramos grises/naranjas indican dónde falla.
3. Extrae fotogramas de esos tramos, pre-etiquétalos **con tu modelo**, corrige y reentrena.

Dos o tres iteraciones suelen bastar.

## Alternativas y mejoras futuras

- **Modelo más grande** (`yolo11m.pt`) si tienes GPU: más preciso con objetos pequeños.
- **Entrada de varios fotogramas** (p. ej. TrackNet, usado en tenis/bádminton): ve el movimiento y
  detecta balones muy borrosos. Más complejo; solo si YOLO afinado no basta.
- Datasets públicos de balón (Roboflow Universe: "futsal ball", "soccer ball") para pre-entrenar,
  revisando siempre su licencia.
