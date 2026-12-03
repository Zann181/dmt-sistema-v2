import { NextResponse, after } from "next/server"
import { randomBytes } from "node:crypto"
import { auth } from "@/lib/auth"
import { prisma } from "@/infrastructure/database/prisma"
import { z } from "zod"
import { apiError } from "@/shared/errors/apiError"
import { requireBranchPermission } from "@/shared/guards/branchAccess"
import { countPendingTicketEmails, kickEmailWorker } from "@/domains/attendee/services/TicketEmailQueue"

const importRowSchema = z.object({
  name: z.string().min(1).max(120),
  cc: z.string().min(1).max(32),
  phone: z.string().max(30).optional().nullable(),
  email: z.string().email().optional().nullable().or(z.literal("")),
})

const importSchema = z.object({
  branchId: z.string().min(1),
  eventId: z.string().min(1),
  categoryId: z.string().min(1),
  rows: z.array(importRowSchema).min(1).max(2000),
})

// Los correos NO se envían aquí: quedan en cola (emailSentAt vacío) y el navegador los
// despacha de a uno, lento, con /api/attendees/email-queue.
export const maxDuration = 60

export async function POST(req: Request) {
  const session = await auth()
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  let body: any
  let parsed: z.infer<typeof importSchema>
  try {
    body = await req.json()
    parsed = importSchema.parse(body)
  } catch (err: any) {
    return apiError(err)
  }

  const access = await requireBranchPermission(session, parsed.branchId, "accessAttendees", parsed.eventId)
  if (access instanceof NextResponse) return access

  // Con la importación ya respondida, el worker del servidor arranca solo la cola de correos.
  after(() => kickEmailWorker())

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (obj: any) => controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"))

      try {
        await runImport(parsed, session.user.id, emit)
      } catch (err: any) {
        emit({ type: "error", message: err.message || "Error al importar" })
      } finally {
        controller.close()
      }
    }
  })

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8" }
  })
}

async function runImport(
  parsed: z.infer<typeof importSchema>,
  sessionUserId: string | undefined,
  emit: (obj: any) => void
) {
  const category = await prisma.attendeeCategory.findUnique({ where: { id: parsed.categoryId } })
  if (!category || category.branchId !== parsed.branchId) { emit({ type: "error", message: "Categoría no encontrada" }); return }

  const [branch, event] = await Promise.all([
    prisma.branch.findUnique({ where: { id: parsed.branchId }, select: { codePrefix: true } }),
    prisma.event.findUnique({ where: { id: parsed.eventId }, select: { slug: true } }),
  ])
  if (!branch || !event) { emit({ type: "error", message: "Error de contexto" }); return }

  const total = parsed.rows.length

  // 1) Registrar a todos en lote: una consulta para saber quién ya existe y una
  //    inserción para los nuevos (antes eran 2 consultas por fila).
  const rows = parsed.rows
    .map((r) => ({ cc: r.cc.trim(), name: r.name.trim(), email: r.email?.trim() || null, phone: r.phone?.trim() || null }))
    .filter((r) => r.cc && r.name)
  const found = await prisma.attendee.findMany({
    where: { eventId: parsed.eventId, cc: { in: rows.map((r) => r.cc) } },
    select: { id: true, cc: true, inactiveAt: true },
  })
  const existing = new Set(found.filter((a) => !a.inactiveAt).map((a) => a.cc))
  const inactiveIdByCc = new Map(found.filter((a) => a.inactiveAt).map((a) => [a.cc, a.id]))

  const toCreate: typeof rows = []
  const toRevive: (typeof rows[number] & { id: string })[] = []
  for (const r of rows) {
    if (existing.has(r.cc)) continue // ya registrado: se ignora, no se reenvía nada
    existing.add(r.cc)               // cédula repetida dentro del mismo archivo
    const inactiveId = inactiveIdByCc.get(r.cc)
    if (inactiveId) toRevive.push({ ...r, id: inactiveId }) // eliminado antes: se reutiliza
    else toCreate.push(r)
  }
  const skipped = total - toCreate.length - toRevive.length

  const prefix = `${branch.codePrefix}-${event.slug.substring(0, 5).toUpperCase()}`

  // Asistentes eliminados (inactivos) que vuelven a ingresar: mismo registro, datos y QR nuevos
  if (toRevive.length) {
    await prisma.$transaction(
      toRevive.map((r) =>
        prisma.attendee.update({
          where: { id: r.id },
          data: {
            name: r.name,
            phone: r.phone,
            email: r.email,
            categoryId: parsed.categoryId,
            createdById: sessionUserId ?? null,
            origin: "MANUAL",
            qrCode: `${prefix}-${randomBytes(5).toString("hex")}`,
            qrImageUrl: null,
            includedBalance: category.includedConsumptions,
            hasCheckedIn: false,
            checkedInAt: null,
            checkedInById: null,
            paidAmount: category.price,
            emailSentAt: null,
            qrDeliveredManuallyAt: null,
            inactiveAt: null,
          },
        })
      )
    )
  }
  await prisma.attendee.createMany({
    data: toCreate.map((r) => ({
      name: r.name,
      cc: r.cc,
      phone: r.phone,
      email: r.email,
      branchId: parsed.branchId,
      eventId: parsed.eventId,
      categoryId: parsed.categoryId,
      createdById: sessionUserId ?? null,
      origin: "MANUAL" as const,
      // Aleatoriedad criptográfica: el código QR da acceso a la tarjeta pública del asistente
      qrCode: `${prefix}-${randomBytes(5).toString("hex")}`,
      includedBalance: category.includedConsumptions,
      hasCheckedIn: false,
      paidAmount: category.price,
    })),
  })

  let processed = 0
  let noEmailCount = 0
  for (const r of [...toRevive, ...toCreate]) {
    processed++
    if (!r.email) noEmailCount++
    emit({ type: "progress", processed, total, cc: r.cc, name: r.name, email: r.email, status: "created", emailStatus: r.email ? "queued" : "no_email" })
  }

  // 2) Correos: solo se encolan. El envío lo hace /api/attendees/email-queue, uno a uno.
  const pendingEmails = await countPendingTicketEmails(parsed.branchId, parsed.eventId)

  emit({
    type: "summary",
    summary: {
      created: toCreate.length + toRevive.length,
      skipped,
      emailsSent: 0,
      noEmailCount,
      emailFailedCount: 0,
      failedIds: [],
      pendingEmails,
      total,
    }
  })
}
