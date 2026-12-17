// Fondo de la imagen (lo que no se mueve: suelo, líneas, porterías, focos), para una cámara fija.
//
// Se guarda una versión pequeña en gris que se va actualizando poco a poco con cada fotograma
// analizado. Un "balón" que es idéntico al fondo en ese sitio (una marca del suelo, un reflejo, un
// foco) no es el balón: el balón de verdad se mueve y cambia la imagen. Si el balón se queda
// quieto mucho rato, acaba formando parte del fondo, pero entonces da igual perderlo.

const SCALE = 2 // el fondo se guarda a 1/2 de la resolución de análisis

export class Background {
  private bg: Float32Array
  private cur: Float32Array
  private small: CanvasRenderingContext2D
  private updates = 0
  readonly w: number
  readonly h: number

  constructor(width: number, height: number) {
    this.w = Math.ceil(width / SCALE)
    this.h = Math.ceil(height / SCALE)
    const c = document.createElement('canvas')
    c.width = this.w
    c.height = this.h
    this.small = c.getContext('2d', { willReadFrequently: true })!
    this.bg = new Float32Array(this.w * this.h)
    this.cur = new Float32Array(this.w * this.h)
  }

  /** Mete el fotograma actual (el del lienzo de análisis). */
  update(source: CanvasImageSource) {
    this.small.drawImage(source, 0, 0, this.w, this.h)
    const px = this.small.getImageData(0, 0, this.w, this.h).data
    // Al principio aprende rápido; después, despacio (memoria de unos 10-20 s de partido).
    const a = this.updates === 0 ? 1 : Math.max(0.03, 1 / (this.updates + 1))
    for (let i = 0; i < this.cur.length; i++) {
      const g = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11
      this.cur[i] = g
      this.bg[i] += a * (g - this.bg[i])
    }
    this.updates++
  }

  /** ¿Lo que hay en esta caja (coordenadas de análisis) es igual que el fondo? */
  isBackground(d: { x: number; y: number; w: number; h: number }, threshold = 9): boolean {
    if (this.updates < 15) return false // aún no sabe cuál es el fondo
    // Solo el interior del balón: el borde se mezcla con el suelo y rebajaría la diferencia.
    const r = Math.max(1, Math.round((Math.min(d.w, d.h) * 0.35) / SCALE))
    const cx = Math.round(d.x / SCALE)
    const cy = Math.round(d.y / SCALE)
    let sum = 0
    let n = 0
    for (let y = cy - r; y <= cy + r; y++) {
      if (y < 0 || y >= this.h) continue
      for (let x = cx - r; x <= cx + r; x++) {
        if (x < 0 || x >= this.w) continue
        const i = y * this.w + x
        sum += Math.abs(this.cur[i] - this.bg[i])
        n++
      }
    }
    return n > 0 && sum / n < threshold
  }
}
