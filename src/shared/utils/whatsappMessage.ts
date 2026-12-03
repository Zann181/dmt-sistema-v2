import { formatThousands } from "@/shared/utils/price"

export const DEFAULT_WHATSAPP_TEMPLATE =
  "¡Hola, {nombre_asistente}! 🎟️\n\n" +
  "Tu registro para *{nombre_evento}* ha sido confirmado.\n\n" +
  "*Detalles del Evento:*\n" +
  "📅 *Fecha:* {fecha_evento}\n" +
  "📍 *Lugar:* {lugar_evento}\n" +
  "🗺️ *Mapa:* {link_mapa}\n" +
  "🎫 *Categoría:* {nombre_categoria}\n" +
  "💵 *Valor de la entrada:* {valor_entrada}\n\n" +
  "📥 *Descarga tu Código QR de Acceso:* \n{link_qr}\n\n" +
  "🖼️ *Descarga el Flyer del Evento (.png):* \n{flyer_evento}\n\n" +
  "¡Te esperamos!"

export type WhatsAppMessageInput = {
  template?: string | null
  attendeeName: string
  categoryName?: string | null
  paidAmount?: number | null
  qrLink: string
  event: {
    id?: string | null
    name?: string | null
    startsAt?: string | Date | null
    endsAt?: string | Date | null
    venueName?: string | null
    mapsUrl?: string | null
    mapsLabel?: string | null
    branchName?: string | null
  }
  origin: string
}

const TZ = process.env.NEXT_PUBLIC_TIMEZONE || "America/Bogota"

function formatTimeRange(startsAt?: string | Date | null, endsAt?: string | Date | null) {
  if (!startsAt) return ""
  const opts = { hour: "2-digit", minute: "2-digit", timeZone: TZ } as const
  const start = new Date(startsAt).toLocaleTimeString("es-CO", opts)
  return endsAt ? `${start} - ${new Date(endsAt).toLocaleTimeString("es-CO", opts)}` : start
}

/**
 * Único constructor del mensaje de WhatsApp: lo usan el envío real y la
 * vista previa de la configuración del evento, así siempre coinciden.
 * Las líneas cuya variable quede vacía (sin mapa, sin flyer) se omiten.
 */
export function buildWhatsAppMessage(input: WhatsAppMessageInput): string {
  const { event, origin } = input
  let template = input.template?.trim() ? input.template : DEFAULT_WHATSAPP_TEMPLATE

  // Plantillas guardadas antes de existir {link_mapa} no lo incluyen: si el
  // evento tiene mapa, se inserta tras la línea del lugar (o al final).
  if (event.mapsUrl && !template.includes("{link_mapa}")) {
    const mapLine = `🗺️ *${event.mapsLabel || "Abrir en Google Maps"}:* {link_mapa}`
    const lines = template.split("\n")
    const idx = lines.findIndex((l) => l.includes("{lugar_evento}"))
    if (idx >= 0) lines.splice(idx + 1, 0, mapLine)
    else lines.push("", mapLine)
    template = lines.join("\n")
  }

  const eventDate = event.startsAt
    ? new Date(event.startsAt).toLocaleDateString("es-CO", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        timeZone: TZ,
      })
    : ""

  const values: Record<string, string> = {
    nombre_asistente: input.attendeeName,
    nombre_evento: event.name || "",
    nombre_sucursal: event.branchName || "",
    fecha_evento: eventDate,
    hora_evento: formatTimeRange(event.startsAt, event.endsAt),
    lugar_evento: event.venueName || "Venue principal",
    nombre_categoria: input.categoryName || "",
    link_qr: input.qrLink,
    flyer_evento: event.id ? `${origin}/api/events/${event.id}/flyer.png` : "",
    link_mapa: event.mapsUrl || "",
    valor_entrada: `$${formatThousands((input.paidAmount ?? 0).toString())}`,
  }

  return template
    .split("\n")
    .filter((line) => {
      const keys = [...line.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1])
      return !keys.some((k) => k in values && values[k] === "")
    })
    .join("\n")
    .replace(/\{([a-z_]+)\}/g, (match, key) => (key in values ? values[key] : match))
    .replace(/\n{3,}/g, "\n\n")
}
