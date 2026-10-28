import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'

// La cámara del móvil (getUserMedia) solo funciona en contextos seguros: HTTPS o localhost.
// En desarrollo se sirve con un certificado autofirmado para poder abrirlo desde el móvil
// en https://<IP-del-ordenador>:5173 y se reenvía /api al backend Python.
const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react(), basicSsl()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: backend, changeOrigin: true, timeout: 0, proxyTimeout: 0 },
    },
  },
  preview: { host: true, port: 4173, proxy: { '/api': { target: backend, changeOrigin: true } } },
})
