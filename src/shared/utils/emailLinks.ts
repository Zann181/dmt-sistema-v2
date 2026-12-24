export type EmailTextPart = { text: string; url?: string }

// [Nombre](https://...) o un perfil de Instagram suelto. El perfil no se toca si ya va
// dentro de HTML (href="..." o <a>...</a>). Publicaciones y otras URL quedan como están.
const LINK =
  /\[([^\[\]\n]+)\]\((https?:\/\/[^\s"'<>]+?)\)(?!\))|(?<!["'>=(])(https?:\/\/(?:www\.)?instagram\.com\/(?!(?:p|reel|reels|stories|explore|tv)\/)([A-Za-z0-9_.]*[A-Za-z0-9_])\/?(?:\?[^\s"'<>]*)?)(?![^\s.,;:!?)<])/g

/**
 * Separa un texto de la plantilla de email en texto normal y enlaces con nombre:
 * `[Nombre](https://...)` muestra "Nombre" y `https://instagram.com/usuario` muestra "@usuario".
 * Lo usan el correo real y la vista previa, así siempre coinciden.
 */
export function splitEmailLinks(text: string): EmailTextPart[] {
  const parts: EmailTextPart[] = []
  let last = 0
  for (const m of text.matchAll(LINK)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) })
    parts.push(m[1] ? { text: m[1], url: m[2] } : { text: `@${m[4]}`, url: m[3] })
    last = m.index + m[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

export function renderEmailLinks(text: string, color: string): string {
  return splitEmailLinks(text)
    .map((p) => (p.url ? `<a href="${p.url}" target="_blank" style="color: ${color}; font-weight: bold; text-decoration: none;">${p.text}</a>` : p.text))
    .join("")
}
