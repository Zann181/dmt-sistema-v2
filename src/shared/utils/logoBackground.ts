export function isDarkColor(hex: string): boolean {
  const n = parseInt(hex.replace("#", ""), 16)
  return luminance(n >> 16, (n >> 8) & 255, n & 255) < 100
}

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/**
 * Quita el fondo blanco de un logo negro sobre blanco y deja el trazo en blanco, para que
 * se vea sobre una cabecera oscura. Modifica `data` (píxeles RGBA) y devuelve true si lo hizo.
 * No toca logos con color, ya transparentes o con fondo que no sea blanco.
 * Lo usan el correo real (sharp) y la vista previa (canvas), así siempre coinciden.
 */
export function whiteBackgroundToTransparent(data: Uint8Array | Uint8ClampedArray, width: number, height: number): boolean {
  let border = 0
  let whiteBorder = 0
  let colored = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]]
      if (a > 40 && Math.max(r, g, b) - Math.min(r, g, b) > 40) colored++
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        border++
        if (a > 200 && luminance(r, g, b) > 230) whiteBorder++
      }
    }
  }
  if (whiteBorder < border * 0.9 || colored > width * height * 0.01) return false

  for (let i = 0; i < data.length; i += 4) {
    // Más oscuro = más opaco; los márgenes 40 y 235 limpian el ruido de la compresión
    const ink = Math.min(1, Math.max(0, (235 - luminance(data[i], data[i + 1], data[i + 2])) / 195))
    data[i + 3] = Math.round(ink * data[i + 3])
    data[i] = data[i + 1] = data[i + 2] = 255
  }
  return true
}
