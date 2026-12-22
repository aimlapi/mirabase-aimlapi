/**
 * The memory layer, made visible: what state each memory is in, how it got there, when an agent was last served it, the
 * values that replaced one another, what was marked down and what was forgotten. Third tab of the Memory page.
 *
 * Live, session-readable: states, `valid_from`/`valid_to`/`replaced_by`, `dormant` marks (where dreaming runs), forgotten
 * memories, and a count of forget requests (their list and undo are on the "Forget requests" tab, one place for them). Shown only where the API sends it: serving times (`served`, proposed) and
 * dreaming settings, runs and proposals (behind the proposed `memory_dreaming` feature).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import type { Notice } from "../actions.tsx"
import type { Api, ForgetRequest, Page, Space } from "../api.ts"
import { LIFE_HINT, LIFE_LABEL } from "../board.tsx"
import { localeOf, useI18n, type Language } from "../i18n.ts"
import type { Memory } from "../space-data.ts"
import { tallyOf, tallyText, type Tally } from "../tally.ts"
import { DocsLink, formatDate, formatDateTime, useErrorText } from "../ui.tsx"
import { DREAMING_FEATURE, layersApi, type DreamingState } from "./layers-api.ts"
import {
  axisTicks, DECAY_BANDS, DECAY_STYLE, endedAt, laneEnd, LIFE_GLYPH, LIFE_STATES, decayOf, extentOf, hasServing, laneOrder, lifeColor, lifeCounts,
  lifeEvents, lifeStateOf, maskSecrets, positionOf, stateTally, valueChains, type DecayBand, type Extent, type LifeState, type ListsRead, withLiveServing,
} from "./memory-life.ts"
import { Disclosure } from "./Disclosure.tsx"
import { useLayerText } from "./strings.ts"
import "./layers.css"

const LANES = 40
const CHAINS = 12

function Glyph({ state, band }: { readonly state: LifeState; readonly band?: DecayBand | undefined }) {
  const style = band === undefined ? undefined : DECAY_STYLE[band]
  return (
    <span
      className={`ml-glyph ml-glyph-${state}`} aria-hidden="true"
      style={{ color: lifeColor(state), ...(style === undefined ? {} : { opacity: style.opacity, borderStyle: style.ring === "none" ? "none" : style.ring }) }}
      data-ring={style?.ring}
    >
      {LIFE_GLYPH[state]}
    </span>
  )
}

function DecayLegend() {
  const { l } = useLayerText()
  return (
    <div className="ml-legend" role="group" aria-label={l("ml.decay")}>
      <span className="ml-legend-title">{l("ml.decay")}</span>
      {DECAY_BANDS.map((band) => (
        <span key={band} className="ml-legend-item"><Glyph state="in_effect" band={band} />{l(`ml.decay.${band}`)}</span>
      ))}
    </div>
  )
}

function Track({ memory, extent, now }: { readonly memory: Memory; readonly extent: Extent; readonly now: number }) {
  const state = lifeStateOf(memory, now)
  const start = positionOf(memory.valid_from ?? memory.created_at, extent)
  const replacedAt = memory.valid_to === undefined ? undefined : positionOf(memory.valid_to, extent)
  // An ended memory's line stops on the date its label names (`endedAt`), with its glyph there and nothing after it;
  // a memory still in effect runs to now.
  const ended = endedAt(memory, state)
  const effectEnd = Math.max(start, positionOf(laneEnd(memory, now), extent))
  const band = decayOf(memory, now, state)
  const served = memory.served?.last_served_at
  const pct = (value: number) => `${(value * 100).toFixed(2)}%`
  const lineClass = state === "dormant" ? "ml-line ml-line-dormant" : state === "candidate" ? "ml-line ml-line-candidate" : state === "rejected" || state === "superseded" ? "ml-line ml-line-closed" : "ml-line"
  return (
    <div className="ml-track" aria-hidden="true" style={band === undefined ? undefined : { opacity: DECAY_STYLE[band].opacity }}>
      <span className={lineClass} style={{ left: pct(start), width: pct(Math.max(0.004, effectEnd - start)) }} />
      <span className="ml-mark ml-mark-start" style={{ left: pct(start) }} />
      {/* A replacement still ahead (valid_to in the future) is marked on the line; one that happened is the end glyph. */}
      {replacedAt !== undefined && ended === undefined && <span className="ml-mark ml-mark-replaced" style={{ left: pct(replacedAt) }}>◐</span>}
      {served !== undefined && <span className="ml-mark ml-mark-served" style={{ left: pct(positionOf(served, extent)) }}>▲</span>}
      <span className="ml-end" style={{ left: pct(effectEnd) }}><Glyph state={state} band={band} /></span>
    </div>
  )
}

/** A date on the axis: short (month and day), with the year on the first tick only. */
function tickLabel(tick: number, first: boolean, language: Language): string {
  return new Intl.DateTimeFormat(localeOf(language), { month: "short", day: "numeric", ...(first ? { year: "numeric" } : {}), timeZone: "UTC" }).format(tick)
}

function Lane({ memory, extent, now, open, onToggle }: {
  readonly memory: Memory
  readonly extent: Extent
  readonly now: number
  readonly open: boolean
  readonly onToggle: () => void
}) {
  const { l, language } = useLayerText()
  const { t } = useI18n()
  const [reveal, setReveal] = useState(false)
  const state = lifeStateOf(memory, now)
  const band = decayOf(memory, now, state)
  const ended = endedAt(memory, state)
  const events = lifeEvents(memory)
  const id = `ml-lane-${memory.id.replace(/[^a-zA-Z0-9_-]/gu, "_")}`
  // What a user asked to forget stays hidden until asked for, and then with credential-like spans masked.
  const hidden = state === "forgotten" && !reveal
  const text = state === "forgotten" ? maskSecrets(memory.text) : memory.text
  // An ended memory says when it ended; only an active one has a serving band.
  const note = ended !== undefined && state !== "in_effect" && state !== "candidate" && state !== "dormant"
    ? l(`ml.ended.${state as "replaced" | "superseded" | "rejected" | "forgotten"}`, { date: formatDate(ended, language) })
    : band === undefined ? "" : l(`ml.decay.${band}`)
  return (
    <li className="ml-lane" data-state={state} data-open={open || undefined}>
      <button type="button" className="ml-lane-head" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <Glyph state={state} band={band} />
        <span className={hidden ? "ml-lane-text muted is-hidden" : "ml-lane-text"}>{hidden ? l("ml.lane.hidden") : text}</span>
        {/* An ended lane's note names the state with its date ("Closed Nov 11"); an active one adds its serving band. */}
        <span className="ml-lane-state">{ended !== undefined && note !== "" ? note : `${t(LIFE_LABEL[state])}${note === "" ? "" : ` · ${note}`}`}</span>
      </button>
      <Track memory={memory} extent={extent} now={now} />
      <div id={id} className="ml-lane-detail" hidden={!open}>
        {state === "forgotten" && (
          <button type="button" className="button button-link" aria-pressed={reveal} onClick={() => { setReveal((current) => !current) }}>{l(reveal ? "ml.lane.hide" : "ml.lane.show")}</button>
        )}
        <ol className="ml-events">
          {events.map((event) => (
            <li key={`${event.kind}${event.at}`}><span className="ml-event-kind">{l(`ml.event.${event.kind}`)}</span><time dateTime={event.at}>{formatDateTime(event.at, language)}</time></li>
          ))}
        </ol>
        {memory.replaced_by !== undefined && <p className="small">{l("ml.replacedBy", { text: memory.replaced_by.text })}</p>}
        {memory.dormant !== undefined && <p className="small">{l(`ml.dormant.${memory.dormant.reason}`)}</p>}
        {memory.served !== undefined && <p className="small muted">{memory.served.last_served_at === undefined || memory.served.count === 0 ? l("ml.served.never") : memory.served.count === undefined ? l("ml.served.at", { at: formatDateTime(memory.served.last_served_at, language) }) : l("ml.served.count", { n: memory.served.count })}</p>}
      </div>
    </li>
  )
}

/** A count as the tab writes it (`stateTally`): exact, a lower bound ("100+"), or "–" where it is not known. */
function written(tally: Tally | undefined, language: Language): string {
  return tally === undefined ? "–" : tallyText(tally, language)
}

function Lanes({ memories, count, now }: {
  readonly memories: readonly Memory[]
  /** How many memories there are in the state shown, of which `memories` are the loaded ones. */
  readonly count: Tally | undefined
  readonly now: number
}) {
  const { l, language } = useLayerText()
  const [open, setOpen] = useState<string | undefined>(undefined)
  const [limit, setLimit] = useState(LANES)
  const shown = useMemo(() => laneOrder(memories, limit, now), [memories, limit, now])
  const extent = useMemo(() => extentOf(shown, now), [shown, now])
  // The axis labels only the ticks that fit at its measured width.
  const axis = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  useLayoutEffect(() => {
    const node = axis.current
    if (node === null) return
    setWidth(node.clientWidth || 640)
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => { setWidth(node.clientWidth || 640) })
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [shown.length])
  const ticks = useMemo(() => axisTicks(extent, width, now), [extent, width, now])
  if (shown.length === 0) return <p className="muted small">{l("ml.lanes.empty")}</p>
  return (
    <>
      <div ref={axis} className="ml-axis" aria-hidden="true">
        {ticks.map((tick, index) => <span key={tick} style={{ left: `${(positionOf(tick, extent) * 100).toFixed(2)}%` }}>{tickLabel(tick, index === 0, language)}</span>)}
        <span className="ml-axis-now" style={{ left: `${(positionOf(now, extent) * 100).toFixed(2)}%` }}>{l("ml.lanes.now")}</span>
      </div>
      <ul className="ml-lanes">
        {shown.map((memory) => (
          <Lane
            key={memory.id} memory={memory} extent={extent} now={now} open={open === memory.id}
            onToggle={() => { setOpen((current) => (current === memory.id ? undefined : memory.id)) }}
          />
        ))}
      </ul>
      {memories.length > shown.length && (
        <div className="row ml-lanes-more">
          <span className="small muted">{l("ml.lanes.count", { shown: shown.length, n: written(count, language) })}</span>
          <button type="button" className="button button-small button-quiet" onClick={() => { setLimit((current) => current + LANES) }}>
            {l("ml.lanes.more", { n: Math.min(LANES, memories.length - shown.length) })}
          </button>
        </div>
      )}
    </>
  )
}

function Chains({ memories, complete, now }: {
  readonly memories: readonly Memory[]
  /** Every memory is loaded. Until then the number of chains is not known: a memory not loaded yet can join two of them. */
  readonly complete: boolean
  readonly now: number
}) {
  const { l, language } = useLayerText()
  const { t } = useI18n()
  const chains = useMemo(() => valueChains(memories, now), [memories, now])
  if (chains.length === 0) return <p className="muted small">{l("ml.chains.empty")}</p>
  return (
    <>
    <ol className="ml-chains">
      {chains.slice(0, CHAINS).map((chain) => (
        <li key={chain.steps[0]?.id} className="ml-chain">
          {chain.steps.map((step, index) => (
            <div key={step.id} className="ml-step" data-current={index === chain.steps.length - 1 || undefined}>
              {index > 0 && <span className="ml-arrow" aria-hidden="true">→</span>}
              <div>
                <p className="ml-step-text"><Glyph state={step.state} />{step.text}</p>
                <p className="small muted">
                  {step.from === undefined ? "" : formatDate(step.from, language)}
                  {step.to === undefined ? ` – ${l("ml.lanes.now")}` : ` – ${formatDate(step.to, language)}`}
                  <span className="visually-hidden"> {t(LIFE_LABEL[step.state])}</span>
                </p>
              </div>
            </div>
          ))}
        </li>
      ))}
    </ol>
    {chains.length > CHAINS && <p className="small muted">{l("ml.chains.count", { shown: CHAINS, n: complete ? chains.length : "–" })}</p>}
    </>
  )
}

function DownWeighting({ memories, marked, dreaming, onUndoRun, undoingRun, byId }: {
  readonly memories: readonly Memory[]
  /** A number of dormant memories as it may be written: they are counted among the loaded ones. */
  readonly marked: (n: number) => string
  readonly dreaming: DreamingState | undefined
  readonly onUndoRun: (id: string) => void
  readonly undoingRun: string | undefined
  readonly byId: ReadonlyMap<string, Memory>
}) {
  const { l, language } = useLayerText()
  // A closed or replaced memory can still carry its mark: only the ones the Dormant state counts are counted here.
  const dormant = memories.filter((memory) => lifeStateOf(memory) === "dormant")
  const quote = dormant.filter((memory) => memory.dormant?.reason === "quote_missing").length
  const unused = dormant.filter((memory) => memory.dormant?.reason === "unused").length
  const run = dreaming?.runs.find((item) => item.view !== undefined)
  const view = run?.view
  const max = view === undefined ? 1 : Math.max(view.tokens_before, view.tokens_after, 1)
  return (
    <div className="ml-down">
      <p className="small muted ml-lead">{l("ml.down.lead")}</p>
      <dl className="ml-down-counts">
        <div><dt>{l("ml.down.marked")}</dt><dd className="num">{marked(quote + unused)}</dd></div>
        <div><dt><Glyph state="dormant" />{l("ml.down.quote")}</dt><dd className="num">{marked(quote)}</dd></div>
        <div><dt><Glyph state="dormant" />{l("ml.down.unused")}</dt><dd className="num">{marked(unused)}</dd></div>
        {dreaming !== undefined && (
          <div><dt>{l("ml.down.mode")}</dt><dd>{l(`ml.down.mode.${dreaming.settings.dormancy}`)}</dd></div>
        )}
      </dl>
      {run !== undefined && view !== undefined && (
        <figure className="ml-view">
          <figcaption className="ml-subtitle">{l("ml.down.view")} · {formatDateTime(run.finished_at ?? run.created_at, language)}</figcaption>
          {([["before", view.live_before, view.tokens_before], ["after", view.live_after, view.tokens_after]] as const).map(([which, count, tokens]) => (
            <div key={which} className="ml-view-row">
              <span className="ml-view-label">{l(`ml.down.${which}`)}</span>
              <span className="ml-view-bar" data-which={which}><span style={{ width: `${((tokens / max) * 100).toFixed(1)}%` }} /></span>
              <span className="small num">{l("ml.down.viewLine", { memories: count.toLocaleString(localeOf(language)), tokens: tokens.toLocaleString(localeOf(language)) })}</span>
            </div>
          ))}
          <div className="row ml-view-undo">
            {run.status === "undone"
              ? <span className="kn-tag kn-tag-quiet">{l("ml.down.runUndone")}</span>
              : run.undoable && (
                <>
                  <button type="button" className="button button-small button-quiet" disabled={undoingRun !== undefined} aria-busy={undoingRun === run.id} onClick={() => { onUndoRun(run.id) }}>
                    {l(undoingRun === run.id ? "ml.down.undoing" : "ml.down.undo")}
                  </button>
                  {run.undo_expires_at !== undefined && <span className="small muted">{l("ml.down.undoUntil", { time: formatDate(run.undo_expires_at, language) })}</span>}
                </>
              )}
          </div>
        </figure>
      )}
      {dreaming !== undefined && dreaming.proposals.length > 0 && (
        <>
          <h4 className="ml-subtitle">{l("ml.proposals")}</h4>
          {/* Deciding a proposal has no session route yet; the line says where it is decided. */}
          {dreaming.proposals.some((proposal) => proposal.status === "open") && (
            <p className="small muted">{l("ml.proposals.note")} <DocsLink path="/memory">{l("ml.proposals.docs")}</DocsLink></p>
          )}
          <ul className="ml-proposals">
            {dreaming.proposals.map((proposal) => (
              <li key={proposal.id} data-status={proposal.status}>
                <span className="kn-tag">{l(`ml.proposal.${proposal.kind}`)}</span>
                <span className={proposal.status === "open" ? "kn-tag kn-tag-current" : "kn-tag kn-tag-quiet"}>{l(`ml.proposal.${proposal.status}`)}</span>
                {proposal.plan !== undefined && (
                  <span className="ml-proposal-plan">
                    <span><span className="muted small">{l("ml.proposal.keep")} </span>{byId.get(proposal.plan.keep)?.text ?? <span className="muted">{l("ml.proposal.notLoaded")}</span>}</span>
                    {proposal.plan.close.map((id) => (
                      <span key={id} className="ml-proposal-close"><span className="muted small">{l("ml.proposal.close")} </span>{byId.has(id) ? <s>{byId.get(id)?.text}</s> : <span className="muted">{l("ml.proposal.notLoaded")}</span>}</span>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

/**
 * Forget requests in one line: how many, how many memories they forgot, and a named link to the "Forget requests" tab,
 * where they are listed and undone. The list is not repeated here.
 */
function Ledger({ requests, complete, direct, onOpen }: {
  /** The first page of the requests. */
  readonly requests: readonly ForgetRequest[] | undefined
  /** That page was all of them: its two counts are totals, not lower bounds. */
  readonly complete: boolean
  /** The memories forgotten without a request; `undefined` where that is not known. */
  readonly direct: Tally | undefined
  readonly onOpen: (() => void) | undefined
}) {
  const { l, language } = useLayerText()
  if (requests === undefined) return <p className="muted small">–</p>
  const forgotten = requests.reduce((sum, request) => sum + request.memories.length, 0)
  const count = (n: number) => tallyText(tallyOf(n, complete), language)
  return (
    <>
      {requests.length === 0
        ? <p className="muted small">{l("ml.ledger.empty")}</p>
        : <p className="small">{l("ml.ledger.summary", { n: count(requests.length), m: count(forgotten) })}</p>}
      {direct !== undefined && direct.n > 0 && <p className="small muted">{l("ml.ledger.direct", { n: tallyText(direct, language) })}</p>}
      {onOpen !== undefined && requests.length > 0 && (
        <button type="button" className="text-link next-link" onClick={onOpen}>{l("ml.ledger.view")}<span aria-hidden="true"> →</span></button>
      )}
    </>
  )
}

const ALL_READ: ListsRead = { more: {}, pending: [], failed: [], stale: [] }
/** The forgotten memories are read one page at a time: a full page may be the first of more. */
const FORGOTTEN_PAGE = 100

export function MemoryLife({ api, space, memories, loading = false, lists = ALL_READ, features, notify, onChanged, onOpenRequests }: {
  readonly api: Api
  readonly space: Space
  readonly memories: readonly Memory[]
  /** The Space's memories are still being read: every count is "–" until they are. */
  readonly loading?: boolean
  /** Where the memory lists stand (`listsRead`): a state whose lists are not read to their end is not counted as exact. */
  readonly lists?: ListsRead
  readonly features: ReadonlySet<string> | undefined
  readonly notify: (notice: Notice) => void
  readonly onChanged: () => void
  /** Switches to the "Forget requests" tab. */
  readonly onOpenRequests?: () => void
}) {
  const { l } = useLayerText()
  const { t, language } = useI18n()
  const errorText = useErrorText()
  const client = useMemo(() => layersApi(api), [api])
  const [forgotten, setForgotten] = useState<readonly Memory[] | undefined>(undefined)
  // Whether the forgotten memories were read: still loading, read, or refused (this session may not read them).
  const [forgottenRead, setForgottenRead] = useState<"loading" | "ok" | "refused">("loading")
  const [requests, setRequests] = useState<Page<ForgetRequest> | undefined>(undefined)
  const [dreaming, setDreaming] = useState<DreamingState | undefined>(undefined)
  const [filter, setFilter] = useState<LifeState | undefined>(undefined)
  const [undoingRun, setUndoingRun] = useState<string | undefined>(undefined)
  const [now] = useState(() => Date.now())
  const dreamingOn = features?.has(DREAMING_FEATURE) === true

  const load = useCallback(async () => {
    const [found, asked] = await Promise.allSettled([client.forgotten(space.id), api.listForgetRequests(space.id)])
    setForgotten(found.status === "fulfilled" ? found.value.data : undefined)
    setForgottenRead(found.status === "fulfilled" ? "ok" : "refused")
    setRequests(asked.status === "fulfilled" ? asked.value : undefined)
  }, [api, client, space.id])
  useEffect(() => { setForgottenRead("loading"); void load() }, [load])
  useEffect(() => {
    if (!dreamingOn) { setDreaming(undefined); return }
    client.dreaming(space.id).then(setDreaming, () => { setDreaming(undefined) })
  }, [client, space.id, dreamingOn])

  const all = useMemo(() => withLiveServing([...memories, ...(forgotten ?? [])], dreamingOn), [memories, forgotten, dreamingOn])
  const byId = useMemo(() => new Map(all.map((memory) => [memory.id, memory])), [all])
  const counts = useMemo(() => lifeCounts(all, now), [all, now])
  const shown = useMemo(() => (filter === undefined ? all : all.filter((memory) => lifeStateOf(memory, now) === filter)), [all, filter, now])
  const inRequests = new Set((requests?.data ?? []).flatMap((request) => request.memories.map((memory) => memory.id)))
  const requestsComplete = requests?.next_cursor === undefined
  // A session that cannot read forgotten memories gets "–" for them, not a 0 that reads as none. While
  // anything is still being read every count is "–" and the note is not shown, so a load never looks like a refusal.
  const restricted = forgottenRead === "refused"
  const pending = loading || forgottenRead === "loading"
  // The same rule as the Memory tab's chips (`stateTally`): exact, a lower bound ("100+"), or unknown ("–"). Every
  // count of this tab is written from it: the states, the lanes' total, the dormant marks, the value changes and the
  // forget requests.
  const forgottenTally = restricted ? undefined : tallyOf(counts.forgotten, (forgotten?.length ?? 0) < FORGOTTEN_PAGE)
  // Forgotten without a request: not known while a request not read yet may name one of them.
  const direct = requestsComplete ? tallyOf((forgotten ?? []).filter((memory) => !inRequests.has(memory.id)).length, forgottenTally?.exact === true) : undefined
  const tallyFor = (state: LifeState): Tally | undefined => (pending ? undefined : state === "forgotten" ? forgottenTally : stateTally(state, counts[state], lists))
  const loaded = stateTally(undefined, all.length, lists)
  const total = pending || loaded === undefined ? undefined : tallyOf(loaded.n, loaded.exact && forgottenTally?.exact === true)
  const undoRun = async (id: string) => {
    setUndoingRun(id)
    try {
      await client.undoDream(id)
      notify({ text: l("ml.down.undone") })
      onChanged()
      setDreaming(await client.dreaming(space.id))
    } catch (caught) {
      notify({ text: errorText(caught), tone: "error" })
    } finally {
      setUndoingRun(undefined)
    }
  }

  return (
    <div className="ml">
      <section className="ml-section" aria-labelledby="ml-states-title">
        <div className="lx-title-row">
          <h2 id="ml-states-title" className="section-title">{l("ml.states")}</h2>
          <Disclosure help label={l("ml.help")}>
            {/* One line per state: the same definitions as the chips' titles. */}
            <dl className="ml-defs">
              {LIFE_STATES.map((state) => (
                <div key={state}><dt><Glyph state={state} />{t(LIFE_LABEL[state])}</dt><dd>{t(LIFE_HINT[state])}</dd></div>
              ))}
            </dl>
            <p>{l("ml.down.effect")}</p>
            {!hasServing(all) && <p>{l("ml.decay.off")}</p>}
            <p>{l("ml.lanes.help")}</p>
          </Disclosure>
        </div>
        <div className="ml-states" role="group" aria-label={l("ml.states")}>
          <button type="button" className="ml-state" aria-pressed={filter === undefined} onClick={() => { setFilter(undefined) }}>
            <span>{l("ml.filter.all")}</span><span className="num">{written(total, language)}</span>
          </button>
          {LIFE_STATES.map((state) => {
            return (
              <button
                key={state} type="button" className="ml-state" aria-pressed={filter === state} disabled={pending || counts[state] === 0}
                title={state === "forgotten" && restricted && !pending ? t("status.unavailable") : t(LIFE_HINT[state])}
                onClick={() => { setFilter((current) => (current === state ? undefined : state)) }}
              >
                <Glyph state={state} /><span>{t(LIFE_LABEL[state])}</span><span className="num">{written(tallyFor(state), language)}</span>
              </button>
            )
          })}
        </div>
        {restricted && !pending && <p className="small muted">{l("ml.forgotten.restricted")}</p>}
        {hasServing(all) && <DecayLegend />}
      </section>
      <div className="ml-grid">
        <section className="ml-section ml-lanes-section" aria-labelledby="ml-lanes-title">
          <h2 id="ml-lanes-title" className="section-title">{l("ml.lanes")}</h2>
          <Lanes key={filter ?? "all"} memories={shown} count={filter === undefined ? total : tallyFor(filter)} now={now} />
        </section>
        <div className="ml-side">
          <section className="ml-section" aria-labelledby="ml-down-title">
            <h2 id="ml-down-title" className="section-title">{l("ml.down")}</h2>
            <DownWeighting memories={all} marked={(n) => written(pending ? undefined : stateTally("dormant", n, lists), language)} dreaming={dreaming} onUndoRun={(id) => { void undoRun(id) }} undoingRun={undoingRun} byId={byId} />
          </section>
          <section className="ml-section" aria-labelledby="ml-ledger-title">
            <h2 id="ml-ledger-title" className="section-title">{l("ml.ledger")}</h2>
            <Ledger requests={requests?.data} complete={requestsComplete} direct={direct} onOpen={onOpenRequests} />
          </section>
        </div>
      </div>
      <section className="ml-section" aria-labelledby="ml-chains-title">
        <h2 id="ml-chains-title" className="section-title">{l("ml.chains")}</h2>
        <Chains memories={all} complete={total?.exact === true} now={now} />
      </section>
    </div>
  )
}
