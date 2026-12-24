/**
 * Nombre visible del remitente guardado en `event.emailFrom`.
 * Antes ese campo guardaba "Nombre <correo>" (o solo el correo) y quedó en desuso: esos valores
 * viejos cuentan como vacíos, así el evento usa el nombre por defecto (SMTP_FROM).
 */
export function getSenderName(emailFrom: string | null | undefined): string {
  const value = (emailFrom ?? "").replace(/[\r\n]+/g, " ").trim()
  return /<[^>]*@[^>]*>|^\S+@\S+\.\S+$/.test(value) ? "" : value
}

/** Cambia solo el nombre del remitente; la dirección siempre es la del servidor. */
export function buildSender(defaultFrom: string, senderName?: string | null) {
  const name = getSenderName(senderName)
  if (!name) return defaultFrom
  const address = defaultFrom.match(/<([^>]+)>/)?.[1] ?? defaultFrom
  return { name, address: address.trim() }
}
