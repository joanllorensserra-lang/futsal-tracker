# App nativa (Android e iOS) con Capacitor

La app nativa es la misma interfaz React empaquetada dentro de una app real con Capacitor.
Se instala en el móvil, tiene su icono y se conecta al ordenador que hace el análisis con IA.

```
 Móvil: app Futsal Tracker                       Ordenador: iniciar.bat / iniciar.command
┌──────────────────────────────┐   Wi-Fi local  ┌───────────────────────────────┐
│ Interfaz (dentro de la app)  │ ─────────────▶ │ Servidor + IA (YOLO, FFmpeg)  │
│ Cámara, grabación, QR        │  http://IP:8000│ Partidos en backend/data/     │
│ Guardar en Fotos / compartir │ ◀───────────── │                               │
└──────────────────────────────┘                └───────────────────────────────┘
```

## Qué aporta frente a la versión web

| | Web (navegador) | App nativa |
|---|---|---|
| Instalar | "Añadir a pantalla de inicio" | APK (Android) / Xcode o TestFlight (iPhone) |
| Certificado HTTPS y aviso de seguridad | Sí, hay que aceptarlo | No hace falta |
| Conectar con el ordenador | Escribir la dirección | Escanear el QR del ordenador |
| Pantalla encendida mientras graba | Según el navegador | Siempre (plugin nativo) |
| Guardar vídeos | Descarga del navegador | Menú del sistema: *Guardar vídeo* en Fotos/Galería, Archivos, WhatsApp... |

Lo que **sigue igual** (pendiente de un plugin de cámara nativo, ver el final): la grabación usa la
cámara a través de la WebView, así que la app debe estar en primer plano mientras se graba y no
hay control manual de exposición/enfoque.

## Usarla

1. En el ordenador, arranca Futsal Tracker (`iniciar.bat` o `iniciar.command`). En la ventana sale
   un **código QR** (también en `http://localhost:8000/conectar`).
2. Abre la app en el móvil. La primera vez pide conectar con el ordenador: **Escanear código QR**
   (o escribir la dirección, p. ej. `192.168.1.35:8000`).
3. Listo. Para cambiar de ordenador: en la pantalla de inicio, *Ordenador: … · cambiar*.

Si no conecta: mismo Wi-Fi en los dos, y en Windows permitir Python en el cortafuegos para redes
privadas. Algunas Wi-Fi de pabellones aíslan los dispositivos entre sí: en ese caso usa la zona
Wi-Fi del móvil y conecta el ordenador a ella.

## Android: conseguir el APK

### Opción A — GitHub Actions (sin instalar nada)

El workflow `.github/workflows/futsal-tracker-apps.yml` compila el APK cada vez que se sube un
cambio de `futsal-tracker/frontend/` a la rama `futsal-tracker` o `main` (o a mano con *Run workflow*).

1. GitHub → pestaña **Actions** → *Futsal Tracker - apps nativas* → el último run en verde.
2. Sección **Artifacts** → `futsal-tracker-apk` → descarga y descomprime: `FutsalTracker.apk`.
3. Pásalo al móvil Android y ábrelo. Android pedirá permitir *instalar apps de origen desconocido*
   para la app con la que lo abras (Archivos, Drive...).

### Opción B — Android Studio

```bash
cd futsal-tracker/frontend
npm install
npm run android        # compila la web, sincroniza y abre Android Studio
```
En Android Studio: conecta el móvil por USB (con *Depuración USB* activada) y pulsa ▶.

## iPhone

Apple no permite instalar apps sin firmarlas, así que hace falta un **Mac con Xcode**:

```bash
cd futsal-tracker/frontend
npm install
npm run ios            # compila la web, sincroniza y abre Xcode
```

En Xcode:
1. Proyecto *App* → pestaña **Signing & Capabilities** → *Team*: tu Apple ID (añádelo en
   Xcode → Settings → Accounts). Si el identificador `es.futsaltracker.app` está cogido, cámbialo
   por uno tuyo (p. ej. `com.tunombre.futsal`).
2. Conecta el iPhone por cable, elígelo arriba y pulsa ▶.
3. En el iPhone: *Ajustes → General → VPN y gestión de dispositivos* → confía en tu certificado
   de desarrollador; con iOS 16+ activa también *Ajustes → Privacidad → Modo desarrollador*.

- Con un **Apple ID gratuito** la app caduca a los **7 días** (se vuelve a instalar desde Xcode).
- Con el **Apple Developer Program** (99 €/año) dura 1 año y se puede repartir con **TestFlight**
  a otros (entrenadores, delegados) sin cables, o publicarla en la App Store.

La primera vez que se conecte, iOS pedirá permiso para *buscar dispositivos en la red local*:
hay que aceptarlo, si no la app no ve el ordenador.

## Publicar en las tiendas (cuando toque)

- **Google Play**: cuenta de desarrollador (25 $ una vez), APK/AAB firmado (`./gradlew bundleRelease`
  con una clave propia), ficha y política de privacidad.
- **App Store**: Apple Developer Program, *Archive* en Xcode y subida a App Store Connect.
- Ojo: una app que solo funciona con un servidor en el ordenador del usuario puede tener problemas
  en la revisión de Apple; para publicarla conviene alojar el servidor en la nube (fase posterior).

## Detalles técnicos

- `frontend/capacitor.config.json`: `appId`, `cleartext` y `allowMixedContent` (la app habla con el
  servidor local por HTTP: las apps no aceptan certificados autofirmados y en una red local no hay
  certificados válidos).
- Android (`android/app/src/main/AndroidManifest.xml`): permisos de cámara y micrófono,
  `usesCleartextTraffic`. Capacitor concede a la WebView la cámara tras pedir el permiso al usuario.
- iOS (`ios/App/App/Info.plist`): textos de permisos de cámara, micrófono y red local,
  `NSAllowsLocalNetworking` (HTTP solo hacia la red local).
- Plugins: `@capacitor/filesystem` + `@capacitor/file-transfer` (descargar vídeos al móvil),
  `@capacitor/share` (guardar/compartir), `@capacitor-community/keep-awake` (pantalla encendida).
- `src/lib/platform.ts` concentra las diferencias web/nativo; el resto de la interfaz es la misma.
- Tras cambiar la interfaz: `npm run cap:sync` (compila y copia a los proyectos nativos).
- Iconos y pantalla de arranque: se generan desde `frontend/assets/` con `npm run assets`.

## Siguiente mejora: cámara nativa

Para grabar con la pantalla bloqueada, fijar exposición/enfoque, elegir la gran angular siempre y
obtener la hora exacta de cada fotograma (imprescindible para sincronizar dos móviles en la fase 2),
el siguiente paso es un plugin propio de Capacitor que grabe con **AVFoundation** (iOS) y
**CameraX** (Android) y suba el archivo por trozos al mismo endpoint `/api/uploads` que ya existe.
