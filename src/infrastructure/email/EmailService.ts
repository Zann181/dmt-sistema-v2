import { Resend } from "resend"
import nodemailer from "nodemailer"
import sharp from "sharp"
import { formatThousands } from "@/shared/utils/price"
import { buildSender } from "@/shared/utils/emailSender"
import { getEmailFont, getSmtpConfig } from "@/shared/utils/branchBrand"
import { renderEmailLinks } from "@/shared/utils/emailLinks"
import { isDarkColor, darkLogoToWhite } from "@/shared/utils/logoBackground"

type EmailAttachment = {
  content: Buffer
  filename: string
  cid: string
  contentId: string
  contentType: string
}

type EventMedia = {
  attachments: EmailAttachment[]
  logoHtml: string
  branchLogoWatermarkUrl: string
  flyerHtml: string
}

// Caché por instancia (Fluid compute reutiliza instancias): clave = evento + última
// edición, así un cambio en el evento invalida la entrada automáticamente.
const eventMediaCache = new Map<string, Promise<EventMedia>>()

// Una conexión SMTP reutilizable por cuenta (pool): en una importación o una tanda
// de la cola se evita repetir el handshake TLS + login por cada correo.
const transporterCache = new Map<string, nodemailer.Transporter>()

function getTransporter(cfg: { host: string; port: number; secure: boolean; user: string; pass: string }) {
  const key = `${cfg.host}:${cfg.port}:${cfg.user}:${cfg.pass}`
  let transporter = transporterCache.get(key)
  if (!transporter) {
    transporter = nodemailer.createTransport({
      pool: true,
      maxConnections: 1,
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: { user: cfg.user, pass: cfg.pass },
    })
    transporterCache.set(key, transporter)
  }
  return transporter
}

function getEventMedia(event: any, build: () => Promise<EventMedia>): Promise<EventMedia> {
  const updatedAt = event.updatedAt ? new Date(event.updatedAt).getTime() : 0
  const branchUpdatedAt = event.branch?.updatedAt ? new Date(event.branch.updatedAt).getTime() : 0
  const key = `${event.id ?? "preview"}:${updatedAt}:${branchUpdatedAt}`
  if (!event.id) return build() // vista previa sin guardar: no cachear
  let cached = eventMediaCache.get(key)
  if (!cached) {
    if (eventMediaCache.size >= 20) eventMediaCache.delete(eventMediaCache.keys().next().value!)
    cached = build().catch((err) => { eventMediaCache.delete(key); throw err })
    eventMediaCache.set(key, cached)
  }
  return cached
}

export class EmailService {
  private static getClient() {
    const apiKey = process.env.RESEND_API_KEY
    if (!apiKey) {
      console.warn("⚠️ RESEND_API_KEY no configurada. Los correos se imprimirán en consola.")
      return null
    }
    return new Resend(apiKey)
  }

  static async sendTicketEmail(
    to: string,
    subject: string,
    htmlContent: string,
    qrAttachmentBuffer?: Buffer,
    qrFileName?: string,
    senderName?: string | null,
    extraAttachments?: Array<{
      content: Buffer
      filename: string
      cid: string
      contentId: string
      contentType: string
    }>,
    branchId?: string | null
  ): Promise<any> {
    // Cuenta general (SMTP_*) o la propia de la sucursal (p. ej. VIBES_SMTP_*).
    // Del evento solo se toma el nombre visible del remitente (senderName).
    const smtp = getSmtpConfig(branchId)

    // Si hay credenciales SMTP, enviar vía nodemailer
    if (smtp.user && smtp.pass) {
      try {
        const transporter = getTransporter({
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          user: smtp.user,
          pass: smtp.pass,
        })

        const mailOptions = {
          from: buildSender(smtp.from || smtp.user, senderName),
          to,
          subject,
          html: htmlContent,
          attachments: [
            ...(qrAttachmentBuffer
              ? [
                  {
                    filename: qrFileName || "acceso_qr.png",
                    content: qrAttachmentBuffer,
                    cid: "acceso_qr.png", // Para incrustar como imagen inline en el HTML
                  },
                ]
              : []),
            ...(extraAttachments
              ? extraAttachments.map((att) => ({
                  filename: att.filename,
                  content: att.content,
                  cid: att.cid,
                }))
              : []),
          ],
        }

        const info = await transporter.sendMail(mailOptions)
        console.log("✅ Correo enviado via SMTP:", info.messageId)
        return info
      } catch (error: any) {
        console.error("❌ Error al enviar correo via SMTP:", error)
        // Incluir la cuenta usada para saber qué credenciales rechazó el servidor
        if (error?.message) error.message = `[${smtp.user}] ${error.message}`
        throw error
      }
    }
    const resend = this.getClient()
    const fromEmail = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev"

    if (!resend) {
      console.log(`[EMAIL MOCK] Enviando correo a ${to}`)
      console.log(`Asunto: ${subject}`)
      console.log(`HTML: ${htmlContent.substring(0, 100)}...`)
      if (qrAttachmentBuffer) {
        console.log(`Adjunto: ${qrFileName || "qr.png"} (${qrAttachmentBuffer.length} bytes)`)
      }
      if (extraAttachments && extraAttachments.length > 0) {
        console.log(`Adjuntos extra: ${extraAttachments.map(a => a.filename).join(", ")}`)
      }
      return { id: "mock_email_id" }
    }

    const attachments = [
      ...(qrAttachmentBuffer
        ? [
            {
              content: qrAttachmentBuffer.toString("base64"),
              filename: qrFileName || "acceso_qr.png",
              contentId: "acceso_qr.png",
              contentType: "image/png",
              encoding: "base64"
            },
          ]
        : []),
      ...(extraAttachments
        ? extraAttachments.map((att) => ({
            content: att.content.toString("base64"),
            filename: att.filename,
            contentId: att.contentId,
          }))
        : []),
    ]

    try {
      const response = await resend.emails.send({
        from: fromEmail,
        to,
        subject,
        html: htmlContent,
        attachments,
      })
      console.log("✅ Correo enviado via Resend:", response.data?.id)
      return response.data
    } catch (error) {
      console.error("❌ Error al enviar correo via Resend:", error)
      throw error
    }
  }

  private static getAbsoluteUrl(url: string | null | undefined): string {
    if (!url) return ""
    const trimmed = url.trim()
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("data:")) {
      return trimmed
    }
    const baseUrl = process.env.NEXT_PUBLIC_MEDIA_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"
    const cleanBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl
    const cleanPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`
    return `${cleanBase}${cleanPath}`
  }

  private static parseDataUri(dataUri: string): { buffer: Buffer; contentType: string; extension: string } | null {
    const matches = dataUri.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.*)$/)
    if (!matches || matches.length !== 3) {
      return null
    }
    const contentType = matches[1]
    const base64Data = matches[2]
    const buffer = Buffer.from(base64Data, "base64")
    const extension = contentType.split("/")[1] || "png"
    return { buffer, contentType, extension }
  }

  /** Logo negro pasado a blanco y sin fondo cuando va sobre un color oscuro. */
  private static async fitLogoToBackground(png: Buffer, background: string): Promise<Buffer> {
    if (!isDarkColor(background)) return png
    const { data, info } = await sharp(png).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    if (!darkLogoToWhite(data, info.width, info.height)) return png
    return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer()
  }

  static async compileTemplate(
    event: any,
    attendeeName: string,
    qrCode?: string,
    categoryName?: string,
    paidAmount?: number | string
  ): Promise<{
    html: string
    attachments: Array<{
      content: Buffer
      filename: string
      cid: string
      contentId: string
      contentType: string
    }>
  }> {
    const emailBg = event.emailBackgroundColor || "#0a0a0c"
    const cardBg = event.emailCardColor || "#111114"
    const headerBg = event.emailHeaderBackgroundColor || "#000000"
    const textColor = event.emailTextColor || "#f3f4f6"
    const titleColor = event.emailTitleColor || textColor
    const mutedColor = event.emailMutedTextColor || "#8e9296"
    const accentColor = event.emailAccentColor || "#00ffcc"
    const borderColor = event.emailBorderColor || "#1f1f26"
    const sectionBg = event.emailSectionBackgroundColor || "#060608"
    const warningBg = event.emailWarningBackgroundColor || "#1c0d0d"
    const font = getEmailFont(event.branchId)

    // Logo, marca de agua y flyer solo dependen del evento: se procesan con sharp una
    // vez y se reutilizan para cada asistente (antes se recalculaban en cada correo).
    const { attachments, logoHtml, branchLogoWatermarkUrl, flyerHtml } = await getEventMedia(event, async () => {
      const attachments: Array<{
        content: Buffer
        filename: string
        cid: string
        contentId: string
        contentType: string
      }> = []

      let logoHtml = ""
      // Manda el logo de la sucursal, igual que en la vista previa; el del evento no se puede editar
      const logoUrl = event.branch?.logoUrl || event.logoUrl || ""
      if (logoUrl) {
        const trimmed = logoUrl.trim()
        const size = event.emailLogoSize || 80
        if (trimmed.startsWith("data:")) {
          const parsed = this.parseDataUri(trimmed)
          if (parsed) {
            const cid = "logo_image"
            let logoBuffer = parsed.buffer
            let logoContentType = parsed.contentType
            let logoExtension = parsed.extension
            try {
              // Igual que con el logo envuelto en SVG: reescalar con buen
              // remuestreo evita que un logo subido en baja resolución se vea
              // pixelado al estirarlo por CSS en el cliente de correo.
              logoBuffer = await sharp(parsed.buffer)
                .resize({ height: size * 2, withoutEnlargement: false, kernel: "lanczos3" })
                .png()
                .toBuffer()
              logoBuffer = await this.fitLogoToBackground(logoBuffer, headerBg)
              logoContentType = "image/png"
              logoExtension = "png"
            } catch (e) {
              // Si sharp no puede procesarla (ej. SVG dentro de un data URI), se usa tal cual
            }
            attachments.push({
              content: logoBuffer,
              filename: `logo.${logoExtension}`,
              cid,
              contentId: cid,
              contentType: logoContentType,
            })
            logoHtml = `<img src="cid:${cid}" alt="Logo" style="height: ${size}px; max-width: 100%; object-fit: contain; display: block; margin: 0 auto;" />`
          } else {
            logoHtml = `<span style="color: #ffffff; font-weight: 900; font-size: 14px; letter-spacing: 2px; text-transform: uppercase;">${event.name}</span>`
          }
        } else if (trimmed.startsWith("http")) {
          logoHtml = `<img src="${trimmed}" alt="Logo" style="height: ${size}px; max-width: 100%; object-fit: contain; display: block; margin: 0 auto;" />`
        } else if (trimmed.startsWith("<svg") || trimmed.startsWith("<?xml")) {
          try {
            let cleanSvg = trimmed.replace(/^<\?xml[^>]*\?>/i, "").trim()
            if (!cleanSvg.includes("xmlns=")) {
              cleanSvg = cleanSvg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')
            }
            const match = cleanSvg.match(/<image\s+[^>]*href=["'](data:([^"';]+);base64,([^"']+))["']/i) || 
                          cleanSvg.match(/<image\s+[^>]*xlink:href=["'](data:([^"';]+);base64,([^"']+))["']/i)
            if (match && match[3]) {
              const base64 = match[3]
              const rawBuffer = Buffer.from(base64, "base64")
              // La imagen incrustada puede venir en baja resolución (recorte/preview
              // pequeño); se reescala con buen remuestreo al doble del tamaño de
              // visualización (retina) en vez de mandar los bytes crudos y dejar
              // que el cliente de correo la estire por CSS (eso pixela).
              const pngBuffer = await sharp(rawBuffer)
                .resize({ height: size * 2, withoutEnlargement: false, kernel: "lanczos3" })
                .png()
                .toBuffer()
              const cid = "logo_image"
              attachments.push({
                content: await this.fitLogoToBackground(pngBuffer, headerBg),
                filename: "logo.png",
                cid,
                contentId: cid,
                contentType: "image/png",
              })
              logoHtml = `<img src="cid:${cid}" alt="Logo" style="height: ${size}px; max-width: 100%; object-fit: contain; display: block; margin: 0 auto;" />`
            } else {
              const pngBuffer = await sharp(Buffer.from(cleanSvg))
                .resize({ height: size * 2 })
                .png()
                .toBuffer()
              const cid = "logo_image"
              attachments.push({
                content: await this.fitLogoToBackground(pngBuffer, headerBg),
                filename: "logo.png",
                cid,
                contentId: cid,
                contentType: "image/png",
              })
              logoHtml = `<img src="cid:${cid}" alt="Logo" style="height: ${size}px; max-width: 100%; object-fit: contain; display: block; margin: 0 auto;" />`
            }
          } catch (e) {
            logoHtml = `<span style="color: #ffffff; font-weight: 900; font-size: 14px; letter-spacing: 2px; text-transform: uppercase;">${event.name}</span>`
          }
        } else {
          const absoluteLogoUrl = this.getAbsoluteUrl(trimmed)
          logoHtml = `<img src="${absoluteLogoUrl}" alt="Logo" style="height: ${size}px; max-width: 100%; object-fit: contain; display: block; margin: 0 auto;" />`
        }
      } else {
        logoHtml = `<span style="color: #ffffff; font-weight: 900; font-size: 14px; letter-spacing: 2px; text-transform: uppercase;">${event.name}</span>`
      }

      // Branch watermark logo helper
      const branchLogoUrl = event.branch?.logoUrl || ""
      let branchLogoWatermarkUrl = ""
      if (branchLogoUrl) {
        const trimmed = branchLogoUrl.trim()
        if (trimmed.startsWith("data:")) {
          const parsed = this.parseDataUri(trimmed)
          if (parsed) {
            const cid = "watermark_image"
            // Si sharp no puede procesarla, se usa tal cual
            const png = await sharp(parsed.buffer).png().toBuffer().then((b) => this.fitLogoToBackground(b, cardBg)).catch(() => null)
            attachments.push({
              content: png ?? parsed.buffer,
              filename: png ? "watermark.png" : `watermark.${parsed.extension}`,
              cid,
              contentId: cid,
              contentType: png ? "image/png" : parsed.contentType,
            })
            branchLogoWatermarkUrl = `cid:${cid}`
          }
        } else if (trimmed.startsWith("http")) {
          branchLogoWatermarkUrl = trimmed
        } else if (trimmed.startsWith("<svg") || trimmed.startsWith("<?xml")) {
          try {
            let cleanSvg = trimmed.replace(/^<\?xml[^>]*\?>/i, "").trim()
            if (!cleanSvg.includes("xmlns=")) {
              cleanSvg = cleanSvg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')
            }
            const match = cleanSvg.match(/<image\s+[^>]*href=["'](data:([^"';]+);base64,([^"']+))["']/i) || 
                          cleanSvg.match(/<image\s+[^>]*xlink:href=["'](data:([^"';]+);base64,([^"']+))["']/i)
            if (match && match[3]) {
              const buffer = await sharp(Buffer.from(match[3], "base64")).png().toBuffer()
              const cid = "watermark_image"
              attachments.push({
                content: await this.fitLogoToBackground(buffer, cardBg),
                filename: "watermark.png",
                cid,
                contentId: cid,
                contentType: "image/png",
              })
              branchLogoWatermarkUrl = `cid:${cid}`
            } else {
              const pngBuffer = await sharp(Buffer.from(cleanSvg))
                .resize({ width: 400 })
                .png()
                .toBuffer()
              const cid = "watermark_image"
              attachments.push({
                content: await this.fitLogoToBackground(pngBuffer, cardBg),
                filename: "watermark.png",
                cid,
                contentId: cid,
                contentType: "image/png",
              })
              branchLogoWatermarkUrl = `cid:${cid}`
            }
          } catch (e) {
            branchLogoWatermarkUrl = ""
          }
        } else {
          branchLogoWatermarkUrl = this.getAbsoluteUrl(trimmed)
        }
      }

      let flyerHtml = ""
      if (event.flyerUrl) {
        const trimmedFlyer = event.flyerUrl.trim()
        if (trimmedFlyer.startsWith("data:")) {
          const parsed = this.parseDataUri(trimmedFlyer)
          if (parsed) {
            const cid = "flyer_image"
            attachments.push({
              content: parsed.buffer,
              filename: `flyer.${parsed.extension}`,
              cid,
              contentId: cid,
              contentType: parsed.contentType,
            })
            flyerHtml = `
              <div style="margin-top: 24px; margin-bottom: 24px; text-align: center;">
                <img src="cid:${cid}" alt="Flyer del Evento" style="max-width: 100%; height: auto; border-radius: 8px; border: 1px solid ${borderColor}; display: block; margin: 0 auto; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);" />
              </div>
            `
          }
        } else if (trimmedFlyer.startsWith("<svg") || trimmedFlyer.startsWith("<?xml")) {
          try {
            let cleanSvg = trimmedFlyer.replace(/^<\?xml[^>]*\?>/i, "").trim()
            if (!cleanSvg.includes("xmlns=")) {
              cleanSvg = cleanSvg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')
            }
            const match = cleanSvg.match(/<image\s+[^>]*href=["'](data:([^"';]+);base64,([^"']+))["']/i) || 
                          cleanSvg.match(/<image\s+[^>]*xlink:href=["'](data:([^"';]+);base64,([^"']+))["']/i)
            if (match && match[3]) {
              const contentType = match[2]
              const base64 = match[3]
              const buffer = Buffer.from(base64, "base64")
              const ext = contentType.split("/")[1] || "webp"
              const cid = "flyer_image"
              attachments.push({
                content: buffer,
                filename: `flyer.${ext}`,
                cid,
                contentId: cid,
                contentType,
              })
              flyerHtml = `
                <div style="margin-top: 24px; margin-bottom: 24px; text-align: center;">
                  <img src="cid:${cid}" alt="Flyer del Evento" style="max-width: 100%; height: auto; border-radius: 8px; border: 1px solid ${borderColor}; display: block; margin: 0 auto; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);" />
                </div>
              `
            } else {
              const pngBuffer = await sharp(Buffer.from(cleanSvg))
                .resize({ width: 600 })
                .png()
                .toBuffer()
              const cid = "flyer_image"
              attachments.push({
                content: pngBuffer,
                filename: "flyer.png",
                cid,
                contentId: cid,
                contentType: "image/png",
              })
              flyerHtml = `
                <div style="margin-top: 24px; margin-bottom: 24px; text-align: center;">
                  <img src="cid:${cid}" alt="Flyer del Evento" style="max-width: 100%; height: auto; border-radius: 8px; border: 1px solid ${borderColor}; display: block; margin: 0 auto; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);" />
                </div>
              `
            }
          } catch (e) {
            flyerHtml = ""
          }
        } else {
          const absoluteFlyerUrl = this.getAbsoluteUrl(trimmedFlyer)
          flyerHtml = `
            <div style="margin-top: 24px; margin-bottom: 24px; text-align: center;">
              <img src="${absoluteFlyerUrl}" alt="Flyer del Evento" style="max-width: 100%; height: auto; border-radius: 8px; border: 1px solid ${borderColor}; display: block; margin: 0 auto; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);" />
            </div>
          `
        }
      }

      return { attachments, logoHtml, branchLogoWatermarkUrl, flyerHtml }
    })

    const replaceTemplates = (text: string) => {
      if (!text) return ""
      
      const tzOptions = { timeZone: process.env.NEXT_PUBLIC_TIMEZONE || 'America/Bogota' }
      
      let result = text
        .replace(/{nombre_evento}/g, event.name)
        .replace(/{nombre_sucursal}/g, event.branch?.name || "")
        .replace(/{fecha_evento}/g, new Date(event.startsAt).toLocaleDateString('es-CO', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', ...tzOptions }))
        .replace(/{hora_evento}/g, `${new Date(event.startsAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', ...tzOptions })} - ${new Date(event.endsAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', ...tzOptions })}`)
        .replace(/{nombre_asistente}/g, attendeeName)

      if (qrCode) {
        result = result.replace(/{codigo_qr}/g, qrCode)
      }
      if (categoryName) {
        result = result.replace(/{nombre_categoria}/g, categoryName)
      }
      result = result.replace(/{link_mapa}/g, event.mapsUrl || "")
      if (paidAmount !== undefined && paidAmount !== null) {
        result = result.replace(/{valor_entrada}/g, `$${formatThousands(paidAmount.toString())}`)
      }
      return result
    }

    // Con <br> y no solo white-space: Outlook ignora pre-line
    const replaceMultiline = (text: string) => replaceTemplates(text).replace(/\r?\n/g, "<br>")

    const heading = replaceMultiline(event.emailHeading || "Hola {nombre_asistente}")
    const introText = event.emailIntro ? `<p style="white-space: pre-line; margin-top: 0; color: ${mutedColor}; font-size: 13px; line-height: 1.6; font-family: ${font.family};">${renderEmailLinks(replaceTemplates(event.emailIntro), accentColor)}</p>` : ""

    const dateText = replaceMultiline(event.emailDateText || "{fecha_evento}")
    const timeText = replaceMultiline(event.emailTimeText || "{hora_evento}")

    let bodyHtml = ""
    if (event.emailBody) {
      bodyHtml = `
        <div style="padding-top: 20px; border-top: 1px dashed ${borderColor}; margin-top: 20px; font-family: ${font.family};">
          ${event.emailMessageTitle ? `<p style="font-weight: bold; font-size: 11px; text-transform: uppercase; margin-bottom: 8px; color: ${accentColor}; letter-spacing: 1.5px;">// ${replaceMultiline(event.emailMessageTitle)}</p>` : ""}
          <p style="white-space: pre-line; margin-top: 0; color: ${textColor}; font-size: 13px; line-height: 1.6;">${renderEmailLinks(replaceTemplates(event.emailBody), accentColor)}</p>
        </div>
      `
    }

    let warningHtml = ""
    if (event.emailWarningText) {
      warningHtml = `
        <div style="padding: 14px; border-radius: 8px; background-color: ${warningBg}; border-left: 2px solid ${accentColor}; margin-top: 20px; font-family: ${font.family};">
          <p style="font-weight: bold; color: ${accentColor}; font-size: 10px; text-transform: uppercase; margin: 0 0 6px 0; letter-spacing: 1.5px;">
            ⚠️ ${replaceMultiline(event.emailWarningTitle || "Importante")}
          </p>
          <p style="white-space: pre-line; margin: 0; color: ${textColor}; font-size: 11px; line-height: 1.5;">${renderEmailLinks(replaceTemplates(event.emailWarningText), accentColor)}</p>
        </div>
      `
    }

    const qrTitle = replaceMultiline(event.emailQrTitle || "Tu código QR de acceso")
    const qrNote = replaceMultiline(event.emailQrNote || "Presenta este código en la entrada del evento.")

    const closingText = replaceMultiline(event.emailClosingText || "Nos vemos pronto!")
    const teamSignature = replaceMultiline(event.emailTeamSignature || "{nombre_sucursal}")

    const footerText = event.emailFooter ? `<p style="margin: 0 0 5px 0; color: ${mutedColor};">${replaceMultiline(event.emailFooter)}</p>` : ""
    const legalText = event.emailLegalNote ? `<p style="margin: 0; font-weight: 600; font-size: 8px; color: ${mutedColor};">${replaceMultiline(event.emailLegalNote)}</p>` : ""

    const template = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${event.name}</title>${font.stylesheet ? `
  <!--[if !mso]><!--><link rel="stylesheet" href="${font.stylesheet.replace(/&/g, "&amp;")}"><!--<![endif]-->` : ""}
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    @media (prefers-color-scheme: dark) {
      body, .email-body { background-color: ${emailBg} !important; color: ${textColor} !important; }
      .email-wrap { background-color: ${emailBg} !important; }
      .email-card { background-color: ${cardBg} !important; }
      .email-header { background-color: ${headerBg} !important; }
      .email-section { background-color: ${sectionBg} !important; }
      .email-text { color: ${textColor} !important; }
      .email-muted { color: ${mutedColor} !important; }
      .email-accent { color: ${accentColor} !important; }
      .email-title { color: ${titleColor} !important; }
    }
    /* Gmail app (iOS/Android) forces its own dark-mode color inversion and ignores
       color-scheme/media queries; it tags the message with [data-ogsc]/[data-ogsb]
       instead, which we override here to keep the intended dark palette. */
    [data-ogsc] body, [data-ogsc] .email-body { color: ${textColor} !important; }
    [data-ogsb] .email-body, [data-ogsb] .email-wrap { background-color: ${emailBg} !important; }
    [data-ogsb] .email-card { background-color: ${cardBg} !important; }
    [data-ogsb] .email-header { background-color: ${headerBg} !important; }
    [data-ogsb] .email-section { background-color: ${sectionBg} !important; }
    [data-ogsc] .email-text { color: ${textColor} !important; }
    [data-ogsc] .email-muted { color: ${mutedColor} !important; }
    [data-ogsc] .email-accent { color: ${accentColor} !important; }
    [data-ogsc] .email-title { color: ${titleColor} !important; }
  </style>
</head>
<body class="email-body" style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: ${emailBg}; color: ${textColor};">
  <table class="email-wrap" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: ${emailBg}; background-image: radial-gradient(circle at 15% 20%, ${accentColor}1a 0%, transparent 55%), radial-gradient(circle at 85% 80%, ${accentColor}15 0%, transparent 55%); padding: 40px 10px;">
    <tr>
      <td align="center">
        <table class="email-card" width="100%" max-width="450px" style="max-width: 450px; background-color: ${cardBg}; border: 1px solid ${borderColor}; border-radius: 12px; overflow: hidden; border-collapse: collapse; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3);">
          <!-- Header -->
          <tr>
            <td class="email-header" align="center" style="background-color: ${headerBg}; padding: 30px 20px 20px 20px; border-bottom: 1px solid ${borderColor};">
              ${logoHtml}
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td class="email-card email-text" style="padding: 30px 24px; color: ${textColor}; position: relative;">
              <!-- Watermark Logo -->
              ${branchLogoWatermarkUrl ? `
              <div style="position: absolute; top: 0; left: 0; right: 0; bottom: 0; z-index: 0; opacity: 0.035; background-image: url('${branchLogoWatermarkUrl}'); background-repeat: no-repeat; background-position: center; background-size: 260px; pointer-events: none;"></div>
              ` : ""}

              <div style="position: relative; z-index: 1;">
                <h1 class="email-title" style="font-size: 18px; font-weight: bold; margin-top: 0; margin-bottom: 14px; letter-spacing: -0.025em; color: ${titleColor}; font-family: ${font.family};">${heading}</h1>

                ${introText}

                <!-- Event Details -->
                <table class="email-section" width="100%" border="0" cellspacing="0" cellpadding="16" style="background-color: ${sectionBg}; border: 1px solid ${borderColor}; border-radius: 8px; color: ${textColor}; margin-top: 20px; font-family: ${font.family};">
                  <tr>
                    <td>
                      <p class="email-accent" style="font-size: 10px; font-weight: bold; text-transform: uppercase; color: ${accentColor}; margin: 0 0 8px 0; letter-spacing: 2px;">
                        // ${replaceMultiline(event.emailDetailsTitle || "Detalles del Evento")}
                      </p>
                      <p class="email-text" style="font-size: 14px; font-weight: bold; margin: 0 0 6px 0; color: ${textColor};">
                        ${dateText}
                      </p>
                      <p class="email-muted" style="font-size: 13px; color: ${mutedColor}; margin: 0 0 10px 0;">
                        ${timeText}
                      </p>
                      <p class="email-accent" style="font-size: 11px; color: ${accentColor}; margin: 0; font-weight: bold; letter-spacing: 0.5px;">
                        LOC_SYS: ${event.venueName || "Venue principal"}
                      </p>
                      ${event.mapsUrl ? `
                      <table border="0" cellspacing="0" cellpadding="0" style="margin-top: 12px;">
                        <tr>
                          <td align="center" bgcolor="${accentColor}" style="border-radius: 6px; background-color: ${accentColor};">
                            <a href="${event.mapsUrl}" target="_blank" style="display: inline-block; padding: 10px 18px; font-size: 11px; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px; color: ${emailBg}; text-decoration: none; border-radius: 6px; font-family: ${font.family};">📍 ${event.mapsLabel || "Abrir en Google Maps"}</a>
                          </td>
                        </tr>
                      </table>
                      ` : ""}
                    </td>
                  </tr>
                </table>

                ${flyerHtml}
                ${bodyHtml}
                ${warningHtml}

                <!-- QR Code -->
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin-top: 24px; border-top: 1px solid ${borderColor}; padding-top: 24px; text-align: center; font-family: ${font.family};">
                  <tr>
                    <td align="center">
                      <p class="email-text" style="font-weight: bold; font-size: 12px; margin-top: 0; margin-bottom: 16px; text-transform: uppercase; letter-spacing: 1.5px; color: ${textColor};">${qrTitle}</p>
                      <div style="display: inline-block; padding: 14px; background-color: #ffffff; border: 1px solid ${borderColor}; border-radius: 10px; box-shadow: 0 4px 10px rgba(0,0,0,0.15);">
                        <img src="cid:acceso_qr.png" alt="Código QR" width="260" height="260" style="display: block;" />
                      </div>
                      <p class="email-muted" style="font-size: 10px; color: ${mutedColor}; margin-top: 12px; margin-bottom: 0; max-width: 280px; line-height: 1.4;">${qrNote}</p>
                    </td>
                  </tr>
                </table>

              <!-- Closing -->
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin-top: 28px; text-align: center; font-family: ${font.family};">
                <tr>
                  <td>
                    <p class="email-text" style="font-weight: 500; font-size: 13px; margin: 0 0 6px 0; color: ${textColor};">${closingText}</p>
                    <p class="email-accent" style="font-weight: bold; font-size: 11px; text-transform: uppercase; color: ${accentColor}; margin: 0; letter-spacing: 2px;">
                      // ${teamSignature}
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          
          <!-- Footer -->
          ${footerText || legalText ? `
          <tr>
            <td class="email-wrap email-muted" align="center" style="background-color: ${emailBg}; padding: 20px 10px; border-top: 1px solid ${borderColor}; text-align: center; color: ${mutedColor}; font-size: 9px; line-height: 1.5; font-family: ${font.family};">
              ${footerText}
              ${legalText}
            </td>
          </tr>
          ` : ""}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `

    const html = font.scale === 1
      ? template
      : template.replace(/font-size: (\d+)px/g, (_, px) => `font-size: ${Math.round(Number(px) * font.scale)}px`)

    return { html, attachments }
  }
}
