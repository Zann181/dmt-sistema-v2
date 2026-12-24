"use client"

import { memo, useCallback, type ClipboardEvent, type Dispatch, type KeyboardEvent, type SetStateAction } from "react"
import { AlertTriangle, Plus, Trash2 } from "lucide-react"
import { blocksImport, getInvalidFields, type ImportField, type ImportRow } from "@/domains/attendee/importRow"

const COLUMNS: { field: ImportField; label: string; placeholder: string; width: string }[] = [
  { field: "name", label: "Nombre", placeholder: "Falta el nombre", width: "w-[32%]" },
  { field: "cc", label: "Cédula", placeholder: "Falta la cédula", width: "w-[18%]" },
  { field: "email", label: "Correo", placeholder: "Sin correo", width: "w-[32%]" },
  { field: "phone", label: "Celular", placeholder: "-", width: "w-[18%]" },
]

function newRow(rows: ImportRow[]): ImportRow {
  return { rowNumber: Math.max(0, ...rows.map((r) => r.rowNumber)) + 1, name: "", cc: "", email: "", phone: "" }
}

function focusCell(from: HTMLElement, row: number, col: number) {
  const input = from.closest("table")?.querySelector<HTMLInputElement>(`[data-cell="${row}-${col}"]`)
  input?.focus()
  input?.select()
  return !!input
}

/** Tabla de la importación, editable como hoja de cálculo: flechas/Enter para moverse y pegado de varias celdas. */
export function ImportRowsTable({ rows, setRows, fileName, readOnly }: { rows: ImportRow[]; setRows: Dispatch<SetStateAction<ImportRow[]>>; fileName: string; readOnly: boolean }) {
  const updateCell = useCallback((rowNumber: number, field: ImportField, value: string) => {
    setRows((prev) => prev.map((r) => (r.rowNumber === rowNumber ? { ...r, [field]: value } : r)))
  }, [setRows])

  const removeRow = useCallback((rowNumber: number) => {
    setRows((prev) => prev.filter((r) => r.rowNumber !== rowNumber))
  }, [setRows])

  // Pega un bloque copiado de Excel o Sheets desde la celda activa, agregando filas si faltan
  const pasteBlock = useCallback((index: number, col: number, block: string[][]) => {
    setRows((prev) => {
      const next = [...prev]
      block.forEach((cells, i) => {
        const row = { ...(next[index + i] ?? newRow(next)) }
        cells.forEach((cell, j) => {
          const column = COLUMNS[col + j]
          if (column) row[column.field] = cell.trim()
        })
        next[index + i] = row
      })
      return next
    })
  }, [setRows])

  const ccCount = new Map<string, number>()
  for (const r of rows) ccCount.set(r.cc.trim(), (ccCount.get(r.cc.trim()) ?? 0) + 1)

  const withoutEmail = rows.filter((r) => !r.email.trim()).length
  const invalidEmails = rows.filter((r) => getInvalidFields(r).includes("email")).length
  const blocked = rows.filter(blocksImport).length

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-emerald-500">
          <strong className="text-zinc-700 dark:text-zinc-300">{fileName}</strong> — {rows.length} registros
        </span>
        <span className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-semibold">
          <AlertTriangle size={14} /> {withoutEmail} sin correo
        </span>
      </div>

      {!readOnly && (
        <p className="text-xs text-zinc-500">
          Haz clic en una celda para editarla. Enter y las flechas cambian de fila, y puedes pegar varias celdas desde Excel. El archivo original no cambia.
        </p>
      )}
      {!readOnly && invalidEmails > 0 && (
        <p role="status" className="text-xs font-semibold text-red-600 dark:text-red-400">
          {invalidEmails} con correo inválido (en rojo). Corrígelos, o se registrarán sin correo y no recibirán el QR.
        </p>
      )}
      {!readOnly && blocked > 0 && (
        <p role="status" className="text-xs font-semibold text-red-600 dark:text-red-400">
          {blocked} con nombre, cédula o celular vacío o demasiado largo. Corrígelos para poder importar, o{" "}
          <button type="button" onClick={() => setRows((prev) => prev.filter((r) => !blocksImport(r)))} className="underline">
            quita esas filas
          </button>.
        </p>
      )}

      <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg max-h-[45vh] overflow-auto">
        <table className="w-full min-w-[640px] table-fixed text-xs text-left">
          <thead className="bg-zinc-50 dark:bg-zinc-900 sticky top-0 z-10 border-b border-zinc-200 dark:border-zinc-800">
            <tr>
              {COLUMNS.map((c) => (
                <th key={c.field} className={`px-3 py-2 font-medium text-emerald-500 ${c.width}`}>{c.label}</th>
              ))}
              <th className="w-10"><span className="sr-only">Quitar</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {rows.map((r, index) => (
              <ImportTableRow
                key={r.rowNumber}
                row={r}
                index={index}
                duplicated={!!r.cc.trim() && (ccCount.get(r.cc.trim()) ?? 0) > 1}
                readOnly={readOnly}
                updateCell={updateCell}
                removeRow={removeRow}
                pasteBlock={pasteBlock}
              />
            ))}
          </tbody>
        </table>
      </div>

      {!readOnly && (
        <button
          type="button"
          onClick={() => setRows((prev) => [...prev, newRow(prev)])}
          className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
        >
          <Plus size={14} /> Agregar fila
        </button>
      )}
    </div>
  )
}

const ImportTableRow = memo(function ImportTableRow({ row, index, duplicated, readOnly, updateCell, removeRow, pasteBlock }: { row: ImportRow; index: number; duplicated: boolean; readOnly: boolean; updateCell: (rowNumber: number, field: ImportField, value: string) => void; removeRow: (rowNumber: number) => void; pasteBlock: (index: number, col: number, block: string[][]) => void }) {
  const invalid = getInvalidFields(row)

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>, col: number) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey) ? -1 : 1
      e.preventDefault()
      focusCell(e.currentTarget, index + step, col)
    }
  }

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>, col: number) => {
    const text = e.clipboardData.getData("text/plain").replace(/\r?\n$/, "")
    if (!/[\t\n]/.test(text)) return // una sola celda: pegado normal
    e.preventDefault()
    pasteBlock(index, col, text.split(/\r?\n/).map((line) => line.split("\t")))
  }

  return (
    <tr className={!row.email.trim() ? "bg-amber-100 dark:bg-amber-900/30" : ""}>
      {COLUMNS.map((c, col) => {
        const isInvalid = invalid.includes(c.field)
        const warning = isInvalid ? `${c.label}: valor inválido` : c.field === "cc" && duplicated ? "Cédula repetida: solo se importa la primera" : undefined
        return (
          <td key={c.field} className="p-0">
            <input
              type="text"
              data-cell={`${index}-${col}`}
              aria-label={`${c.label}, fila ${index + 1}`}
              aria-invalid={isInvalid}
              title={warning}
              value={row[c.field]}
              placeholder={c.placeholder}
              readOnly={readOnly}
              onChange={(e) => updateCell(row.rowNumber, c.field, e.target.value)}
              onKeyDown={(e) => handleKeyDown(e, col)}
              onPaste={readOnly ? undefined : (e) => handlePaste(e, col)}
              className={`w-full bg-transparent px-3 py-1.5 outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500 ${
                isInvalid
                  ? "bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 font-semibold placeholder:text-red-500"
                  : warning
                    ? "text-amber-700 dark:text-amber-400 font-semibold"
                    : c.field === "email"
                      ? "placeholder:text-amber-700 dark:placeholder:text-amber-400 placeholder:font-semibold"
                      : ""
              }`}
            />
          </td>
        )
      })}
      <td className="text-center">
        {!readOnly && (
          <button
            type="button"
            aria-label={`Quitar fila ${index + 1}`}
            onClick={() => removeRow(row.rowNumber)}
            className="p-1 text-zinc-500 hover:text-red-500 transition-colors"
          >
            <Trash2 size={14} />
          </button>
        )}
      </td>
    </tr>
  )
})
