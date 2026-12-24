import { z } from "zod"

/** Fila de la importación desde Excel. La usan la tabla editable y /api/attendees/import. */
export const importRowSchema = z.object({
  name: z.string().trim().min(1).max(120),
  cc: z.string().trim().min(1).max(32),
  phone: z.string().max(30).optional().nullable(),
  email: z.string().email().optional().nullable().or(z.literal("")),
})

export type ImportField = "name" | "cc" | "email" | "phone"
export type ImportRow = { rowNumber: number } & Record<ImportField, string>

/** Quita espacios (también los invisibles que deja Excel) y el "mailto:" de un correo copiado. */
export function cleanEmail(email: string): string {
  return email.replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, "").replace(/^mailto:/i, "")
}

/** Campos de la fila que el servidor rechazaría, tal como se enviarían. */
export function getInvalidFields(row: ImportRow): ImportField[] {
  const result = importRowSchema.safeParse({ ...row, email: cleanEmail(row.email) })
  return result.success ? [] : result.error.issues.map((i) => i.path[0] as ImportField)
}

/** Un correo inválido no impide importar (se registra sin correo); lo demás hay que corregirlo. */
export function blocksImport(row: ImportRow): boolean {
  return getInvalidFields(row).some((f) => f !== "email")
}
