import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'

// La app funciona entera en el móvil (sin servidor). Se publica en GitHub Pages bajo
// /futsal-tracker/ (VITE_BASE); la app nativa (Capacitor) usa la raíz.
const base = process.env.VITE_BASE ?? '/'

// GitHub Pages no sabe de rutas de la app: si se recarga /partidos/x, sirve 404.html.
const spaFallback = (): Plugin => ({
  name: 'spa-404',
  closeBundle() {
    const dist = resolve(__dirname, 'dist')
    if (existsSync(resolve(dist, 'index.html'))) copyFileSync(resolve(dist, 'index.html'), resolve(dist, '404.html'))
  },
})

// Modelo de IA por defecto: se copia del backend si está (en GitHub Actions se descarga).
const ensureModel = (): Plugin => ({
  name: 'ensure-model',
  buildStart() {
    const dst = resolve(__dirname, 'public/models/yolo11n.onnx')
    const src = resolve(__dirname, '../backend/models/yolo11n.onnx')
    if (!existsSync(dst) && existsSync(src)) {
      mkdirSync(resolve(__dirname, 'public/models'), { recursive: true })
      copyFileSync(src, dst)
    }
    if (!existsSync(dst)) this.warn('Falta public/models/yolo11n.onnx: la app no podrá analizar sin un modelo')
  },
})

export default defineConfig(({ isPreview }) => ({
  base,
  // HTTPS local solo en desarrollo (para abrirla desde el móvil); la vista previa va por http://localhost.
  plugins: [react(), ...(isPreview ? [] : [basicSsl()]), ensureModel(), spaFallback()],
  server: {
    host: true,
    port: 5173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  preview: {
    host: true,
    port: 4173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  build: {
    chunkSizeWarningLimit: 1500,
    // ONNX Runtime arranca sus hilos cargando su propio archivo: tiene que ir separado del resto.
    rollupOptions: { output: { manualChunks: { ort: ['onnxruntime-web'] } } },
  },
}))
