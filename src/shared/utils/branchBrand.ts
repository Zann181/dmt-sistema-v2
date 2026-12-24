/**
 * Sucursales con dominio público y cuenta de correo propios.
 * Las que no están aquí (DMT, TF) usan el dominio de la app y las variables SMTP_*.
 * La clave es el id de la sucursal: no cambia aunque se renombre.
 */
const BRANCH_BRANDS: Record<string, { origin: string; smtpEnvPrefix: string }> = {
  // VIBES GROUP
  cmy0fyjyk000007jv9olob4yv: {
    origin: "https://vibes-group.vercel.app",
    smtpEnvPrefix: "VIBES_SMTP",
  },
}

/**
 * Dominio para los enlaces públicos (QR, flyer) de una sucursal. No depende del dominio
 * desde el que trabaja el personal: abrir la app en el de Vibes no cambia los enlaces de DMT.
 * En desarrollo se usa siempre el origen actual.
 */
export function getPublicOrigin(branchId: string | null | undefined, currentOrigin: string): string {
  if (process.env.NODE_ENV !== "production") return currentOrigin
  const brand = branchId ? BRANCH_BRANDS[branchId] : undefined
  if (brand) return brand.origin
  const onBrandDomain = Object.values(BRANCH_BRANDS).some((b) => b.origin === currentOrigin)
  return (onBrandDomain && process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "")) || currentOrigin
}

/**
 * Cuenta SMTP de la sucursal (solo servidor). Si la sucursal no tiene cuenta propia, o le
 * falta usuario o contraseña, se usa la general para que los tickets sigan saliendo.
 */
export function getSmtpConfig(branchId: string | null | undefined, env: Record<string, string | undefined> = process.env) {
  const own = branchId ? BRANCH_BRANDS[branchId]?.smtpEnvPrefix : undefined
  const prefix = own && env[`${own}_USER`] && env[`${own}_PASSWORD`] ? own : "SMTP"
  if (own && prefix !== own) console.warn(`⚠️ ${own}_USER / ${own}_PASSWORD sin configurar: se usa la cuenta SMTP general.`)
  return {
    host: env[`${prefix}_HOST`] || "smtp.gmail.com",
    port: Number(env[`${prefix}_PORT`]) || 587,
    secure: env[`${prefix}_SECURE`] === "true",
    user: env[`${prefix}_USER`],
    pass: env[`${prefix}_PASSWORD`],
    from: env[`${prefix}_FROM`],
  }
}
