import { useEffect, useRef, useState } from "react"

import { ConfirmPanel, useCapabilities, type Notice } from "./actions.tsx"
import type { Api, Space } from "./api.ts"
import type { Selection } from "./board.tsx"
import { permissionsFor } from "./deletion.ts"
import { useI18n, type MessageKey } from "./i18n.ts"
import type { Memory } from "./space-data.ts"
import { useErrorText } from "./ui.tsx"

/** An account memory (`mem_…`) is governed by `memory:confirm` and erased when forgotten; any other one by `knowledge:write`. */
const isAccountMemory = (id: string): boolean => id.startsWith("mem_")

/**
 * What can be done to a memory from its card: confirm or reject a candidate, correct the text, forget it (and take
 * that back from the notice). Each button follows what the session may do, as the file actions do; the engine decides.
 */
export function MemoryActions({ api, space, memory, onChanged, onSelect, notify }: {
  readonly api: Api
  readonly space: Space | undefined
  readonly memory: Memory
  /** The memory list is read again. */
  readonly onChanged: () => void
  readonly onSelect: (selection: Selection | undefined) => void
  readonly notify: (notice: Notice) => void
}) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const capabilities = useCapabilities(api)
  const [mode, setMode] = useState<"idle" | "correct" | "forget">("idle")
  const [text, setText] = useState(memory.text)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const field = useRef<HTMLTextAreaElement>(null)
  const forgetButton = useRef<HTMLButtonElement>(null)
  const actions = useRef<HTMLDivElement>(null)
  // The memory this card shows now (none once it is closed). An answer that arrives after the card moved on to another
  // memory, or was closed, changes no selection: the lists are still read again and the notice is still shown.
  const shown = useRef<string | undefined>(memory.id)
  useEffect(() => {
    shown.current = memory.id
    return () => { shown.current = undefined }
  }, [memory.id])
  const stillShown = () => shown.current === memory.id
  useEffect(() => {
    setMode("idle")
    setText(memory.text)
    setError("")
  }, [memory.id, memory.text])
  useEffect(() => { if (mode === "correct") field.current?.focus() }, [mode])

  const account = isAccountMemory(memory.id)
  const confirmReason: MessageKey | undefined = capabilities !== undefined && !capabilities.includes("memory:confirm") ? "perm.needConfirm" : undefined
  // Forgetting a memory of a file needs write access to the Space; say it about memories, not about files.
  const trashReason = permissionsFor(capabilities, space).trash
  const forgetReason: MessageKey | undefined = account ? confirmReason : trashReason === "perm.needWrite" ? "perm.needWriteMemory" : trashReason
  const live = memory.status === "candidate" || memory.status === "confirmed"

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError("")
    try {
      await work()
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }
  const review = (decision: "confirm" | "reject") => run(async () => {
    const card = actions.current?.closest("aside")
    const reviewed = await api.reviewMemory(memory.id, decision)
    // The card shows the memory as the review left it: the lists read again may stop short of it (a search, a later page).
    if (stillShown()) {
      onSelect({ kind: "memory", id: reviewed.id, memory: reviewed })
      // The button that was pressed is gone with the state it belonged to: focus stays in the card, on its heading.
      if (card?.contains(document.activeElement) === true || document.activeElement === document.body) card?.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true })
    }
    onChanged()
    notify({ text: t(`memory.done.${decision}`) })
  })
  const correct = () => run(async () => {
    const corrected = await api.correctMemory(memory.id, text.trim())
    setMode("idle")
    onChanged()
    if (stillShown()) onSelect({ kind: "memory", id: corrected.id, memory: corrected })
    notify({ text: t("memory.done.correct") })
  })
  const forget = async () => {
    const receipt = await api.forgetMemory(memory.id)
    setMode("idle")
    if (stillShown()) onSelect(undefined)
    onChanged()
    notify({
      text: t("memory.done.forget"),
      ...(receipt.restorable === false ? {} : { undo: async () => { await api.restoreMemory(memory.id); onChanged() } }),
    })
  }

  if (!live) return null
  const reasonId = `memory-perm-${memory.id}`
  return (
    <>
      <div ref={actions} className="detail-actions">
        {memory.status === "candidate" && (
          <>
            <button type="button" className="button button-small button-primary" disabled={busy || confirmReason !== undefined} aria-describedby={confirmReason === undefined ? undefined : reasonId} onClick={() => { void review("confirm") }}>{t("memory.confirm")}</button>
            <button type="button" className="button button-small button-quiet" disabled={busy || confirmReason !== undefined} aria-describedby={confirmReason === undefined ? undefined : reasonId} onClick={() => { void review("reject") }}>{t("memory.reject")}</button>
          </>
        )}
        <button type="button" className="button button-small button-quiet" disabled={busy || confirmReason !== undefined} aria-describedby={confirmReason === undefined ? undefined : reasonId} aria-expanded={mode === "correct"} onClick={() => { setMode("correct") }}>{t("memory.correct")}</button>
        <button ref={forgetButton} type="button" className="button button-small button-quiet" disabled={busy || forgetReason !== undefined} aria-describedby={forgetReason === undefined ? undefined : `${reasonId}-forget`} onClick={() => { setMode("forget") }}>{t("memory.forget")}</button>
        {confirmReason !== undefined && <p id={reasonId} className="muted small">{t(confirmReason)}</p>}
        {forgetReason !== undefined && forgetReason !== confirmReason && <p id={`${reasonId}-forget`} className="muted small">{t(forgetReason)}</p>}
      </div>
      {mode === "correct" && (
        <form
          className="stack" onSubmit={(event) => { event.preventDefault(); void correct() }}
          // Esc closes one layer: here the form. Marked handled so the card behind it stays open (`Detail`).
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setMode("idle"); setText(memory.text) } }}
        >
          <label className="field">
            <span className="visually-hidden">{t("memory.correct.label")}</span>
            <textarea ref={field} value={text} rows={4} disabled={busy} aria-label={t("memory.correct.label")} onChange={(event) => { setText(event.target.value) }} />
          </label>
          <div className="row">
            <button type="submit" className="button button-small button-primary" disabled={busy || text.trim() === "" || text.trim() === memory.text}>{t("memory.correct.save")}</button>
            <button type="button" className="button button-small button-quiet" disabled={busy} onClick={() => { setMode("idle"); setText(memory.text) }}>{t("common.cancel")}</button>
          </div>
        </form>
      )}
      {mode === "forget" && (
        <ConfirmPanel
          title={t("memory.forget.title")} confirmLabel={t("memory.forget")} danger returnTo={() => forgetButton.current}
          onConfirm={() => run(forget)} onCancel={() => { setMode("idle") }}
        >
          {t(account ? "memory.forget.final" : "memory.forget.body")}
        </ConfirmPanel>
      )}
      {error !== "" && <p className="note note-error small" role="alert">{error}</p>}
    </>
  )
}
