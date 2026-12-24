export function isDarkColor(hex: string): boolean {
  const n = parseInt(hex.replace("#", ""), 16)
  return luminance(n >> 16, (n >> 8) & 255, n & 255) < 100
}

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/**
 * Deja en blanco y sin fondo un logo negro (sobre blanco o ya transparente), para que se vea
 * sobre un fondo oscuro. Modifica `data` (píxeles RGBA) y devuelve true si lo hizo.
 * No toca logos con color, claros o con otro fondo.
 * Lo usan el correo real (sharp) y la vista previa (canvas), así siempre coinciden.
 */
export function darkLogoToWhite(data: Uint8Array | Uint8ClampedArray, width: number, height: number): boolean {
  let border = 0
  let emptyBorder = 0
  let whiteBorder = 0
  let colored = 0
  let dark = 0
  let light = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]]
      const lum = luminance(r, g, b)
      if (a > 40 && Math.max(r, g, b) - Math.min(r, g, b) > 40) colored++
      if (a > 128 && lum < 100) dark++
      if (a > 128 && lum > 180) light++
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        border++
        if (a < 40) emptyBorder++
        else if (lum > 220) whiteBorder++
      }
    }
  }
  if (dark === 0 || emptyBorder + whiteBorder < border * 0.9 || colored > width * height * 0.01) return false
  // Sin fondo blanco, lo claro es parte del logo: si predomina, ya se ve sobre oscuro
  if (whiteBorder < border * 0.1 && light > dark) return false

  for (let i = 0; i < data.length; i += 4) {
    // Más oscuro = más opaco; los márgenes 40 y 220 limpian el ruido de la compresión
    const ink = Math.min(1, Math.max(0, (220 - luminance(data[i], data[i + 1], data[i + 2])) / 180))
    data[i + 3] = Math.round(ink * data[i + 3])
    data[i] = data[i + 1] = data[i + 2] = 255
  }
  return true
}
