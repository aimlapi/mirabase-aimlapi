import assert from "node:assert/strict"
import { after, before, beforeEach, test } from "node:test"
import { act, createElement, type ComponentType, type Context, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { Window } from "happy-dom"
import { createServer, type ViteDevServer } from "vite"

import { createApi, type Space } from "./api.ts"

// The Memory page and the memories no longer in effect. The engine lists candidates and confirmed memories unless a
// `status` is asked for, so the page has to ask for the closed and rejected ones: it used to count "Closed" and
// "Rejected" as 0, with their filters disabled, and "Replaced" without the memories an edit or a correction closed. The
// backend here answers `GET /v2/memories` by the engine's rule (`listDeveloperMemories`): the default list, a `status`,
// the Space, and pages by `(created_at, id)`, newest first, so a write moves no row to another page.
// Same environment as `board-states-dom.test.ts`.

type I18n = typeof import("./i18n.ts")
type Language = import("./i18n.ts").Language
type Props = Readonly<Record<string, unknown>>

const window = new Window({ url: "https://console.test/memory", width: 1280, height: 900 })
const DOM_GLOBALS = [
  "window", "document", "location", "history", "sessionStorage", "localStorage", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame",
  "Node", "Element", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLIFrameElement", "Text", "Event", "KeyboardEvent",
  "MouseEvent", "FocusEvent", "InputEvent", "MutationObserver", "PopStateEvent", "dispatchEvent", "addEventListener", "removeEventListener",
  "ResizeObserver", "matchMedia", "scrollTo",
] as const
for (const name of DOM_GLOBALS) {
  const value = (window as unknown as Record<string, unknown>)[name]
  Object.defineProperty(globalThis, name, { value: typeof value === "function" && !/^[A-Z]/u.test(name) ? value.bind(window) : value, configurable: true, writable: true })
}
Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true })
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let server: ViteDevServer
let resetSpaceStore: () => void = () => {}
let createRoot: typeof import("react-dom/client").createRoot
let i18n: I18n
let DataView: ComponentType<Props>
let useBoard: typeof import("./board.tsx").useBoard

before(async () => {
  ;({ createRoot } = await import("react-dom/client"))
  server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true }, cacheDir: "node_modules/.vite/test-memory-history-dom" })
  i18n = await server.ssrLoadModule("/src/i18n.ts") as I18n
  ;({ resetSpaceStore } = await server.ssrLoadModule("/src/space-store.ts") as typeof import("./space-store.ts"))
  ;({ DataView } = await server.ssrLoadModule("/src/pages/DataView.tsx") as { DataView: ComponentType<Props> })
  ;({ useBoard } = await server.ssrLoadModule("/src/board.tsx") as typeof import("./board.tsx"))
})
let root: Root | undefined
function unmount(): void {
  if (root !== undefined) act(() => { root?.unmount() })
  root = undefined
}
after(async () => {
  unmount()
  await new Promise((resolve) => setTimeout(resolve, 100))
  await server.close()
  await window.happyDOM.close()
})
beforeEach(() => {
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  resetSpaceStore()
})

function withLanguage(language: Language, node: ReactNode): ReactNode {
  const context = i18n.LanguageContext as Context<{ language: Language; t: import("./i18n.ts").Translate; setLanguage: (language: Language) => void }>
  return createElement(context.Provider, { value: { language, t: i18n.translator(language), setLanguage: () => undefined } }, node)
}
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) })
async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    if (check()) return
    await act(async () => { await pause(50) })
  }
  assert.fail(`timed out waiting for ${what}`)
}
async function click(target: Element): Promise<void> {
  await act(async () => { (target as HTMLElement).click() })
}

const SPACE: Space = { id: "spc_1", name: "Docs", is_default: true, access_role: "owner", created_at: "2026-11-01T00:00:00Z" }
const ENTRY = {
  id: "ent_a", space_id: SPACE.id, title: "plan.md", created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z",
  file: { path: "/plan.md", size: 1200, media_type: "text/markdown" }, knowledge: { state: "indexed" },
}
type Row = Readonly<Record<string, unknown>> & { readonly id: string; readonly status: string; readonly text: string }
/** One memory; `at` orders them, newest highest, as the engine lists them. */
const stampOf = (at: number): string => new Date(Date.parse("2026-11-01T00:00:00Z") + at * 60_000).toISOString()
/** The engine's cursor after a row: its `created_at` and its id. */
const cursorAt = (id: string, at: number): string => `${stampOf(at)}~${id}`
const row = (id: string, status: string, text: string, at: number, extra: Readonly<Record<string, unknown>> = {}): Row => {
  const stamp = stampOf(at)
  return { id, entry_id: ENTRY.id, space_id: SPACE.id, kind: "fact", status, text, pinned: false, created_at: stamp, updated_at: stamp, ...extra }
}
const many = (count: number, prefix: string, status: string, from = 0, extra: Readonly<Record<string, unknown>> = {}): readonly Row[] =>
  Array.from({ length: count }, (_unused, at) => row(`${prefix}${String(at)}`, status, `${prefix} number ${String(at)}`, from + at, extra))

type EngineOptions = {
  readonly failing?: Set<string>
  /** A read of the memories that fails, by its query (`failing` is by list only). */
  fails?: (query: URLSearchParams) => boolean
  /** Holds an answer back after it was made up, so it can arrive late with what was true when it was asked. */
  hold?: (query: URLSearchParams) => Promise<void> | undefined
  readonly spaces?: readonly Space[]
  /** This many files instead of one, listed a page at a time. */
  readonly files?: number
  /** Holds an answer of the file list back. */
  holdFiles?: () => Promise<void> | undefined
  /** The answer of `GET /v2/forget-requests` instead of an empty page. */
  readonly requests?: { readonly data: readonly unknown[]; readonly next_cursor?: string }
}

function engine(rows: readonly Row[], options: EngineOptions = {}) {
  const asked: string[] = []
  const memories = [...rows]
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const route = `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}`
    if (route === "GET /v2/spaces") return json({ data: options.spaces ?? [SPACE] })
    if (route === "GET /v2/forget-requests") return json(options.requests ?? { data: [] })
    if (route === "GET /v2/api-keys" || route === "GET /v2/audit/events") return json({ data: [] })
    if (route === "GET /v2/whoami") return json({ tenant_id: "t", principal: { id: "prn_me" }, effective_capabilities: ["knowledge:read", "knowledge:write", "memory:confirm"] })
    if (/^GET \/v2\/spaces\/[^/]+\/tree$/u.test(route)) return json({ data: [] })
    if (route === "GET /v2/entries") {
      const files = options.files === undefined ? [ENTRY] : Array.from({ length: options.files }, (_unused, at) => ({ ...ENTRY, id: `ent_${String(at)}`, file: { ...ENTRY.file, path: `/f${String(at)}.md` } }))
      const from = Number(url.searchParams.get("cursor") ?? 0)
      const to = from + Number(url.searchParams.get("limit") ?? 100)
      await options.holdFiles?.()
      return json({ data: files.slice(from, to), ...(to < files.length ? { next_cursor: String(to) } : {}) })
    }
    const review = /^POST \/v2\/memories\/([^/]+)\/review$/u.exec(route)
    if (review !== null) {
      const at = memories.findIndex((memory) => memory.id === decodeURIComponent(review[1] ?? ""))
      // A review is a change: the table lists by `updated_at`, the engine's lists by `created_at`.
      memories[at] = { ...memories[at]!, status: (JSON.parse(String(init?.body)) as { decision: string }).decision === "reject" ? "rejected" : "confirmed", updated_at: "2026-12-01T00:00:00.000Z" }
      return json(memories[at])
    }
    // A correction as the engine makes it: the old memory is closed, and only the new one names the link (`supersedes`).
    const correct = /^POST \/v2\/memories\/([^/]+)\/correct$/u.exec(route)
    if (correct !== null) {
      const at = memories.findIndex((memory) => memory.id === decodeURIComponent(correct[1] ?? ""))
      const old = memories[at]!
      memories[at] = { ...old, status: "superseded", valid_to: "2026-12-01T00:00:00Z" }
      const fixed = row(`fixed_${String(memories.length)}`, "confirmed", (JSON.parse(String(init?.body)) as { text: string }).text, 100_000 + memories.length, { supersedes: old.id })
      memories.push(fixed)
      return json(fixed)
    }
    const one = /^GET \/v2\/memories\/([^/]+)$/u.exec(route)
    if (one !== null) {
      const found = memories.find((memory) => memory.id === decodeURIComponent(one[1] ?? ""))
      return found === undefined ? json({ error: { code: "not_found", message: route } }, 404) : json(found)
    }
    if (route === "GET /v2/memories") {
      asked.push(url.search)
      const status = url.searchParams.get("status")
      if (options.failing?.has(status ?? "default") === true || options.fails?.(url.searchParams) === true) return json({ error: { code: "bad_gateway", message: "unexpected response" } }, 502)
      const q = url.searchParams.get("q")?.toLowerCase()
      const keyOf = (memory: Row): string => `${String(memory["created_at"])}~${memory.id}`
      const cursor = url.searchParams.get("cursor")
      const found = memories
        .filter((memory) => memory["space_id"] === url.searchParams.get("space_id"))
        .filter((memory) => (status === null ? memory.status === "candidate" || memory.status === "confirmed" : memory.status === status))
        .filter((memory) => q === undefined || memory.text.toLowerCase().includes(q))
        .filter((memory) => cursor === null || keyOf(memory) < cursor)
        .sort((a, b) => keyOf(b).localeCompare(keyOf(a)))
      const limit = Number(url.searchParams.get("limit"))
      const last = found[limit - 1]
      const body = { data: found.slice(0, limit), ...(found.length > limit && last !== undefined ? { next_cursor: keyOf(last) } : {}) }
      await options.hold?.(url.searchParams)
      return json(body)
    }
    return json({ error: { code: "not_found", message: route } }, 404)
  }
  return { api: createApi("https://api.test", fetchImpl), asked, rows: memories }
}

async function mount(api: unknown, address: string, language: Language = "en", lens = "memory"): Promise<HTMLElement> {
  history.replaceState(null, "", address)
  const host = document.getElementById("root") as unknown as HTMLElement
  root = createRoot(host)
  await act(async () => { root?.render(withLanguage(language, createElement(DataView, { api, lens }))) })
  return host
}
async function open(api: unknown, address: string, language: Language = "en"): Promise<HTMLElement> {
  const host = await mount(api, address, language)
  // "All states" is written once every list has answered; a single state can stay "–" after that (Closed, or a failed list).
  await until("the counts", () => chips(host).length === 7 && !(chips(host)[6]?.textContent ?? "").endsWith("–"))
  return host
}
const chips = (host: HTMLElement): readonly HTMLButtonElement[] => [...host.querySelectorAll(".memory-states button")] as unknown as HTMLButtonElement[]
const chip = (host: HTMLElement, name: string): HTMLButtonElement => {
  const found = chips(host).find((item) => (item.textContent ?? "").startsWith(name))
  assert.ok(found, `no filter "${name}"`)
  return found
}
/** Every state filter with its count, as the page writes it. */
const counts = (host: HTMLElement): Readonly<Record<string, string>> => Object.fromEntries(chips(host).map((item) => {
  const count = item.querySelector(".segments-count")?.textContent ?? ""
  return [(item.textContent ?? "").slice(0, -count.length), count]
}))
const listed = (host: HTMLElement): readonly string[] => [...host.querySelectorAll(".memory-table tbody tr")].map((line) => line.querySelector(".col-memory")?.textContent ?? "")
const loadMore = (host: HTMLElement): HTMLButtonElement | undefined =>
  [...host.querySelectorAll(".view-foot button")].find((item) => item.textContent?.trim() === "Load more") as unknown as HTMLButtonElement | undefined

/** An edit of the source closed two values (the engine names what took over), a correction one, a consolidation one. */
const HISTORY: readonly Row[] = [
  row("distill:ent_a:new", "confirmed", "The launch is on Friday", 50, { supersedes: "distill:ent_a:mid" }),
  row("ent_fixed", "confirmed", "The budget is 40,000", 51, { supersedes: "distill:ent_a:typo" }),
  row("distill:ent_a:plain", "confirmed", "The team has six people", 10),
  row("distill:ent_a:maybe", "candidate", "The venue may move", 11),
  row("distill:ent_a:old", "superseded", "The launch is on Monday", 1, { valid_to: "2026-11-03T00:00:00Z", replaced_by: { id: "distill:ent_a:new", text: "The launch is on Friday" } }),
  row("distill:ent_a:mid", "superseded", "The launch is on Wednesday", 2, { valid_to: "2026-11-04T00:00:00Z", replaced_by: { id: "distill:ent_a:new", text: "The launch is on Friday" }, supersedes: "distill:ent_a:old" }),
  row("distill:ent_a:typo", "superseded", "The budget is 4,000", 3, { valid_to: "2026-11-05T00:00:00Z" }),
  row("distill:ent_a:merged", "superseded", "Six people are on the team", 4, { valid_to: "2026-11-06T00:00:00Z" }),
  row("distill:ent_a:wrong", "rejected", "The venue is a boat", 5),
]

test("replaced, closed and rejected memories are counted, and All states includes them", async () => {
  const { api } = engine(HISTORY)
  const host = await open(api, "/memory?view=list")
  assert.deepEqual(counts(host), { "In effect": "3", Candidate: "1", Dormant: "0", Replaced: "3", Closed: "1", Rejected: "1", "All states": "9" })
  assert.equal(chip(host, "Replaced").disabled, false)
  assert.equal(chip(host, "Dormant").disabled, true, "a state with no memories is still disabled")
  // The default view is what holds now, as before.
  assert.deepEqual([...listed(host)].sort(), ["The budget is 40,000", "The launch is on Friday", "The team has six people"])
  await click(chip(host, "All states"))
  assert.equal(listed(host).length, 9)
})

test("the Replaced filter opens them, and each card shows what took over and leads to it", async () => {
  const { api } = engine(HISTORY)
  const host = await open(api, "/memory?view=list")
  await click(chip(host, "Replaced"))
  assert.deepEqual([...listed(host)].sort(), ["The budget is 4,000", "The launch is on Monday", "The launch is on Wednesday"])
  assert.match(location.search, /status=replaced/u)
  const successors: Readonly<Record<string, string>> = {
    "The launch is on Monday": "The launch is on Friday", "The launch is on Wednesday": "The launch is on Friday",
    // The engine names a correction's successor only on the new memory (`supersedes`).
    "The budget is 4,000": "The budget is 40,000",
  }
  for (const [old, current] of Object.entries(successors)) {
    const line = [...host.querySelectorAll(".memory-table tbody tr")].find((item) => item.querySelector(".col-memory")?.textContent === old)
    assert.ok(line, `no row "${old}"`)
    await click(line as unknown as Element)
    const card = host.querySelector("aside.detail") as unknown as HTMLElement
    assert.equal(card.querySelector("h3")?.textContent, old)
    const title = [...card.querySelectorAll("h4")].find((item) => item.textContent === "Current value")
    assert.ok(title, `the card of "${old}" does not say what replaced it`)
    const link = title.nextElementSibling?.querySelector("button")
    assert.ok(link?.textContent?.endsWith(current), `"${old}" should lead to "${current}"`)
    await click(link as unknown as Element)
    assert.equal(host.querySelector("aside.detail h3")?.textContent, current)
  }
})

test("Closed and Rejected open too; a closed memory with no named successor does not claim one is missing", async () => {
  const { api } = engine(HISTORY)
  const host = await open(api, "/memory?view=list")
  await click(chip(host, "Rejected"))
  assert.deepEqual(listed(host), ["The venue is a boat"])
  await click(chip(host, "Closed"))
  assert.deepEqual(listed(host), ["Six people are on the team"])
  await click(host.querySelector(".memory-table tbody tr") as unknown as Element)
  assert.equal(host.querySelector("aside.detail h3")?.textContent, "Six people are on the team")
  assert.doesNotMatch(host.querySelector("aside.detail")?.textContent ?? "", /Successor not loaded|Merged into/u)
})

test("the filter in the address opens the replaced memories, in every language", async () => {
  const names = { en: ["Replaced", "All states"], zh: ["已被取代", "全部状态"], es: ["Reemplazada", "Todos los estados"] } as const
  for (const language of ["en", "zh", "es"] as const) {
    const { api } = engine(HISTORY)
    const host = await open(api, "/memory?view=list&status=replaced", language)
    assert.equal(counts(host)[names[language][0]], "3")
    assert.equal(counts(host)[names[language][1]], "9")
    assert.equal(chip(host, names[language][0]).getAttribute("aria-checked"), "true")
    assert.equal(listed(host).length, 3)
    unmount()
    document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
    resetSpaceStore()
  }
})

test("above 100 memories each list pages on its own: counts are lower bounds until it is read, then exact", async () => {
  const replaced = { valid_to: "2026-11-20T00:00:00Z", replaced_by: { id: "now0", text: "now number 0" } }
  const { api, asked } = engine([...many(130, "now", "confirmed", 1000), ...many(240, "old", "superseded", 0, replaced)])
  const host = await open(api, "/memory?view=list")
  assert.deepEqual([counts(host)["In effect"], counts(host)["Replaced"], counts(host)["Rejected"], counts(host)["All states"]], ["100+", "100+", "0", "200+"])
  await click(chip(host, "Replaced"))
  for (const [step, count] of [["second page", "200+"], ["last page", "240+"]] as const) {
    await click(loadMore(host)!)
    await until(step, () => counts(host)["Replaced"] === count)
  }
  // The default list can still hold replaced values (confirmed, with an end date), so it is read before the count is final.
  assert.equal(counts(host)["In effect"], "100+")
  await click(loadMore(host)!)
  await until("the exact counts", () => counts(host)["Replaced"] === "240")
  assert.deepEqual([counts(host)["In effect"], counts(host)["All states"]], ["130", "370"])
  assert.equal(loadMore(host), undefined, "nothing is left to load")
  assert.deepEqual(asked.map(decodeURIComponent), [
    "?space_id=spc_1&limit=100", "?space_id=spc_1&limit=100&status=superseded", "?space_id=spc_1&limit=100&status=rejected",
    `?space_id=spc_1&limit=100&status=superseded&cursor=${cursorAt("old140", 140)}`, `?space_id=spc_1&limit=100&status=superseded&cursor=${cursorAt("old40", 40)}`,
    `?space_id=spc_1&limit=100&cursor=${cursorAt("now30", 1030)}`,
  ])
})

test("a state not found on the pages read so far can still be opened, and is not said to be empty", async () => {
  // A value a newer statement replaced stays confirmed and is older than most: it is on a later page.
  const old = row("past", "confirmed", "Lives in Porto", 0, { valid_to: "2026-11-02T00:00:00Z", replaced_by: { id: "now1", text: "now number 1" } })
  const { api } = engine([...many(120, "now", "confirmed", 10), old])
  const host = await open(api, "/memory?view=list")
  assert.equal(counts(host)["Replaced"], "0+")
  assert.equal(chip(host, "Replaced").disabled, false)
  await click(chip(host, "Replaced"))
  assert.doesNotMatch(host.textContent ?? "", /No memories in this state/u)
  await click(loadMore(host)!)
  await until("the replaced value", () => listed(host).includes("Lives in Porto"))
  assert.equal(counts(host)["Replaced"], "1")
})

test("searching a Space that is not fully loaded finds replaced memories too", async () => {
  const { api } = engine([...many(130, "now", "confirmed", 1000), ...HISTORY])
  const host = await open(api, "/memory?view=list&status=replaced&q=launch")
  await until("the results", () => listed(host).length === 2)
  assert.deepEqual([...listed(host)].sort(), ["The launch is on Monday", "The launch is on Wednesday"])
  assert.equal(counts(host)["All states"], "3")
})

test("a failed read of one history list leaves the rest of the page, with its states at – and one line with Retry, not a count of 0", async () => {
  const failing = new Set(["superseded"])
  const { api } = engine(HISTORY, { failing })
  const host = await open(api, "/memory?view=list")
  // What was read is shown and counted; the states that need the failed list are unknown, and every state together is a lower bound.
  assert.deepEqual(counts(host), { "In effect": "3", Candidate: "1", Dormant: "0", Replaced: "–", Closed: "–", Rejected: "1", "All states": "5+" })
  assert.deepEqual([chip(host, "Replaced").disabled, chip(host, "Closed").disabled, chip(host, "Rejected").disabled, chip(host, "All states").disabled], [true, true, false, false])
  assert.equal(listed(host).length, 3, "the memories in effect are listed")
  const alerts = [...host.querySelectorAll('[role="alert"]')]
  assert.equal(alerts.length, 1, "the failure is said once")
  assert.match(alerts[0]?.textContent ?? "", /Some memories could not be read/u)
  failing.clear()
  await click([...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Retry") as unknown as Element)
  await until("the counts", () => counts(host)["Replaced"] === "3" && counts(host)["All states"] === "9")
  assert.equal(host.querySelector('[role="alert"]'), null)
})

test("a failed read of the default list is the page's error with Retry, as before", async () => {
  const failing = new Set(["default"])
  const { api } = engine(HISTORY, { failing })
  const host = await mount(api, "/memory?view=list")
  await until("the error", () => host.querySelector('[role="alert"]') !== null)
  assert.equal(host.querySelector(".memory-states"), null)
  failing.clear()
  await click([...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Retry") as unknown as Element)
  await until("the counts", () => chips(host).length === 7 && counts(host)["Replaced"] === "3")
})

test("while a page that could not be read is asked for again, no count is an exact 0", async () => {
  const options: EngineOptions = { fails: (query) => query.get("status") === null }
  const { api } = engine(HISTORY, options)
  const host = await mount(api, "/memory?view=list")
  await until("the error", () => host.querySelector('[role="alert"]') !== null)
  const again = gate()
  delete options.fails
  options.hold = () => again.wait
  await click([...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Retry") as unknown as Element)
  await act(async () => { await pause(50) })
  for (const [name, count] of Object.entries(counts(host))) assert.ok(count === "–" || count.endsWith("+"), `${name} ${count}`)
  again.open()
  await until("the counts", () => counts(host)["All states"] === "9")
})

test("a page read that fails leaves no count exact, and a list that a refresh has read meanwhile stays as it was read", async () => {
  const options: EngineOptions = {}
  const { api } = engine(HISTORY, options)
  await probe(api, true)
  const exact = [board?.memoryTally, board?.inEffectTally, board?.candidateTally]
  assert.ok(exact.every((tally) => tally?.exact === true))
  options.fails = (query) => query.get("status") === null
  await act(async () => { board?.reload() })
  await until("the error", () => board?.error !== "" && board?.loading === false)
  assert.deepEqual([...(board?.snapshot.unread ?? [])].sort(), ["memories", "rejected", "superseded"])
  assert.deepEqual([board?.memoryTally, board?.inEffectTally, board?.candidateTally], exact.map((tally) => ({ n: tally?.n, exact: false })))

  // The page's read fails after a refresh that began later has read every list.
  const late = gate()
  delete options.fails
  options.holdFiles = async () => { await late.wait; throw new Error("the connection was lost") }
  await act(async () => { board?.reload() })
  await act(async () => { board?.refreshMemories() })
  await until("the refresh", () => board?.snapshot.unread === undefined)
  assert.equal(board?.error, "", "the page's own read is still on its way")
  late.open()
  await until("the error", () => board?.error !== "")
  assert.equal(board?.snapshot.unread, undefined)
  assert.ok(board?.memoryTally.exact)
})

test("rejecting a candidate moves it to Rejected at once", async () => {
  const { api } = engine(HISTORY)
  const host = await open(api, "/memory?view=list&status=candidate")
  await click(host.querySelector(".memory-table tbody tr") as unknown as Element)
  const reject = () => [...host.querySelectorAll("aside.detail button")].find((item) => item.textContent?.trim() === "Reject") as unknown as HTMLButtonElement | undefined
  await until("the actions", () => reject()?.disabled === false)
  await click(reject()!)
  await until("the new counts", () => counts(host)["Rejected"] === "2")
  assert.equal(counts(host)["Candidate"], "0")
  assert.equal(counts(host)["All states"], "9")
})

test("opened from a page that does not read the history, the counts wait for it instead of showing 0", async () => {
  const { api, asked } = engine(HISTORY)
  const files = await mount(api, "/files", "en", "files")
  await until("the Files page", () => files.querySelector('[role="tab"]') !== null && asked.length > 0 && files.querySelector("[aria-busy='true']") === null)
  assert.deepEqual(asked, ["?space_id=spc_1&limit=100"], "the Files page does not ask for the history")
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => { release = resolve })
  const slow = createApi("https://api.test", async (input, init) => {
    if (String(input).includes("status=")) await held
    return await api.fetch(input, init)
  })
  const host = await mount(slow, "/memory?view=list&status=replaced")
  await until("the kept copy", () => counts(host)["In effect"] === "3")
  assert.deepEqual([counts(host)["Replaced"], counts(host)["Closed"], counts(host)["Rejected"], counts(host)["All states"]], ["–", "–", "–", "–"])
  assert.doesNotMatch(host.textContent ?? "", /No memories in this state/u)
  release()
  await until("the history", () => counts(host)["Replaced"] === "3" && listed(host).length === 3)
})

test("opened from a page that does not read the history, a failed read of it leaves the Lifecycle counts unknown, not 0", async () => {
  const failing = new Set(["superseded"])
  const { api, asked } = engine(HISTORY, { failing })
  const files = await mount(api, "/files", "en", "files")
  await until("the Files page", () => files.querySelector('[role="tab"]') !== null && asked.length > 0 && files.querySelector("[aria-busy='true']") === null)
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  const host = await mount(api, "/memory?tab=lifecycle")
  await until("the error", () => host.querySelector('[role="alert"]') !== null)
  assert.equal(host.querySelectorAll('[role="alert"]').length, 1, "the error is said once")
  assert.match(host.querySelector("#memory-panel")?.textContent ?? "", /Replaced\s*–/u)
  failing.clear()
  await click([...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Retry") as unknown as Element)
  await until("the states", () => /Replaced\s*3/u.test(host.querySelector("#memory-panel")?.textContent ?? ""))
})

// ---- after an action, and where a list cannot be read ----

const cardButton = (host: HTMLElement, name: string): HTMLButtonElement | undefined =>
  [...host.querySelectorAll("aside.detail button")].find((item) => item.textContent?.trim() === name) as unknown as HTMLButtonElement | undefined
const lineOf = (host: HTMLElement, text: string): Element => {
  const line = [...host.querySelectorAll(".memory-table tbody tr")].find((item) => item.querySelector(".col-memory")?.textContent === text)
  assert.ok(line, `no row "${text}"`)
  return line as unknown as Element
}
/** Opens the card of the row and presses one of its actions once it is offered. */
async function act_(host: HTMLElement, text: string, action: string): Promise<void> {
  await click(lineOf(host, text))
  await until(`"${action}"`, () => cardButton(host, action)?.disabled === false)
  await click(cardButton(host, action)!)
}
async function correct(host: HTMLElement, text: string, to: string): Promise<void> {
  await act_(host, text, "Correct")
  const field = host.querySelector("aside.detail textarea") as unknown as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set?.call(field, to)
    field.dispatchEvent(new Event("input", { bubbles: true }) as unknown as Event)
  })
  await click(host.querySelector('aside.detail form button[type="submit"]') as unknown as Element)
}
const OLDEST = row("first", "candidate", "The venue may move", -5)

test("rejecting an old candidate with 150 rejected loaded counts 151 and lists it: each list is read again from its start", async () => {
  const { api } = engine([...many(3, "now", "confirmed", 1000), OLDEST, ...many(150, "no", "rejected", 0)])
  const host = await open(api, "/memory?view=list&status=rejected")
  await click(loadMore(host)!)
  await until("every rejected one", () => counts(host)["Rejected"] === "150")
  await click(chip(host, "Candidate"))
  await act_(host, "The venue may move", "Reject")
  // The memory is the oldest of its new list: a first page merged into the rest would leave it out.
  await until("the new counts", () => counts(host)["Candidate"] === "0")
  assert.deepEqual([counts(host)["Rejected"], counts(host)["All states"]], ["151", "154"])
  await click(chip(host, "Rejected"))
  assert.equal(listed(host)[0], "The venue may move")
})

test("a list read to its end that grows past a page after an action has more to load again, from the new cursor", async () => {
  const { api } = engine([...many(3, "now", "confirmed", 1000), OLDEST, ...many(100, "no", "rejected", 0)])
  const host = await open(api, "/memory?view=list&status=candidate")
  assert.equal(counts(host)["Rejected"], "100")
  await act_(host, "The venue may move", "Reject")
  await until("the new counts", () => counts(host)["Candidate"] === "0")
  assert.equal(counts(host)["Rejected"], "100+", "one page was held, one is read: the 101st is behind the new cursor")
  // No list read again holds the memory: the card shows it as the review answered.
  assert.match(host.querySelector("aside.detail dl")?.textContent ?? "", /Status\W*Rejected/u)
  assert.equal(cardButton(host, "Reject"), undefined, "a rejected memory is not offered Reject again")
  await click(chip(host, "Rejected"))
  await click(loadMore(host)!)
  await until("the rest", () => counts(host)["Rejected"] === "101")
  assert.equal(listed(host)[0], "The venue may move")
})

test("correcting an old memory with 150 closed ones loaded counts it as replaced, and the new card names what it replaces", async () => {
  const target = row("first", "confirmed", "The budget is 4,000", -5)
  const { api } = engine([...many(3, "now", "confirmed", 1000), target, ...many(150, "gone", "superseded", 0)])
  const host = await open(api, "/memory?view=list&status=closed")
  await click(loadMore(host)!)
  await until("every closed one", () => counts(host)["Closed"] === "150")
  await click(chip(host, "In effect"))
  await correct(host, "The budget is 4,000", "The budget is 40,000")
  await until("the new counts", () => counts(host)["Replaced"] === "1")
  assert.deepEqual([counts(host)["Closed"], counts(host)["In effect"], counts(host)["All states"]], ["150", "4", "155"])
  const card = host.querySelector("aside.detail") as unknown as HTMLElement
  assert.equal(card.querySelector("h3")?.textContent, "The budget is 40,000")
  const replaces = [...card.querySelectorAll("h4")].find((item) => item.textContent === "Replaces")
  assert.ok(replaces, "the new memory's card does not name the one it replaced")
  assert.ok(replaces.nextElementSibling?.textContent?.endsWith("The budget is 4,000"))
})

test("after an action, a history list that cannot be read does not keep the default list from being read again, and is said", async () => {
  const options: EngineOptions = {}
  const { api } = engine(HISTORY, options)
  const host = await open(api, "/memory?view=list&status=candidate")
  options.fails = (query) => query.get("status") === "rejected"
  await act_(host, "The venue may move", "Reject")
  await until("the default list", () => counts(host)["Candidate"] === "0")
  assert.equal(counts(host)["Rejected"], "–", "what is held of the rejected list is not current")
  assert.equal(counts(host)["All states"], "–", "a row held of the rejected list may be gone since: the sum is not even a lower bound")
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Some memories could not be read/u)
  delete options.fails
  await click([...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Retry") as unknown as Element)
  await until("the counts", () => counts(host)["Rejected"] === "2" && counts(host)["All states"] === "9")
})

test("the Lifecycle tab writes a count it has not read to the end as a lower bound, and Closed as unknown", async () => {
  const replaced = { valid_to: "2026-11-20T00:00:00Z", replaced_by: { id: "now0", text: "now number 0" } }
  const { api } = engine([...many(3, "now", "confirmed", 1000), ...many(240, "old", "superseded", 0, replaced), row("merged", "superseded", "Six people", -1)])
  const host = await mount(api, "/memory?tab=lifecycle")
  const panel = () => host.querySelector("#memory-panel")?.textContent ?? ""
  await until("the states", () => /In effect\s*3/u.test(panel()))
  assert.match(panel(), /Replaced\s*100\+/u)
  assert.match(panel(), /Closed\s*–/u)
  assert.match(panel(), /Rejected\s*0/u)
  assert.match(panel(), /including forgotten\s*103\+/u)
})

test("Closed is unknown, not a lower bound, until the memories that may have taken over are read; then both counts are exact", async () => {
  // A correction's successor is an old confirmed memory here: on the second page of the default list.
  const rows = [
    ...many(120, "now", "confirmed", 1000), row("fixed", "confirmed", "The budget is 40,000", 5, { supersedes: "typo" }),
    row("typo", "superseded", "The budget is 4,000", 3, { valid_to: "2026-11-05T00:00:00Z" }), row("merged", "superseded", "Six people are on the team", 4),
  ]
  const { api } = engine(rows)
  const host = await open(api, "/memory?view=list")
  assert.deepEqual([counts(host)["Replaced"], counts(host)["Closed"]], ["0+", "–"])
  assert.equal(chip(host, "Closed").disabled, false, "its rows can be shown")
  await click(chip(host, "Closed"))
  assert.deepEqual([...listed(host)].sort(), ["Six people are on the team", "The budget is 4,000"])
  await click(loadMore(host)!)
  await until("the exact counts", () => counts(host)["Closed"] === "1")
  assert.equal(counts(host)["Replaced"], "1")
  assert.deepEqual(listed(host), ["Six people are on the team"])
})

test("a search on the server does not call Replaced empty while a successor may be unread", async () => {
  const rows = [
    ...many(120, "now", "confirmed", 1000), row("fixed", "confirmed", "The budget is 40,000", 5, { supersedes: "typo" }),
    row("typo", "superseded", "The cost is 4,000", 3, { valid_to: "2026-11-05T00:00:00Z" }),
  ]
  const { api } = engine(rows)
  const host = await open(api, "/memory?view=list&status=replaced&q=cost")
  await until("the search", () => counts(host)["All states"] === "1")
  assert.deepEqual([counts(host)["Replaced"], counts(host)["Closed"]], ["0+", "–"])
  assert.doesNotMatch(host.textContent ?? "", /No memories match|No memories in this state/u)
})

test("a search on the server links a corrected memory to its successor among the loaded ones", async () => {
  const rows = [
    row("fixed", "confirmed", "The budget is 40,000", 2000, { supersedes: "typo" }), ...many(120, "now", "confirmed", 1000),
    row("typo", "superseded", "The cost is 4,000", 3, { valid_to: "2026-11-05T00:00:00Z" }),
  ]
  const { api } = engine(rows)
  const host = await open(api, "/memory?view=list&status=replaced&q=cost")
  await until("the result", () => listed(host).length === 1)
  assert.deepEqual(listed(host), ["The cost is 4,000"])
  // The search is read to its end and every closed memory it found names what took over: none can still change state.
  assert.equal(counts(host)["Replaced"], "1")
})

test("a link to a corrected memory beyond the loaded pages opens it as replaced, with what took over", async () => {
  const rows = [
    row("fixed", "confirmed", "The budget is 40,000", 2000, { supersedes: "typo" }),
    ...many(120, "gone", "superseded", 100), row("typo", "superseded", "The budget is 4,000", 3, { valid_to: "2026-11-05T00:00:00Z" }),
  ]
  const { api } = engine(rows)
  const host = await mount(api, "/memory?view=list&select=memory:typo")
  await until("the card", () => host.querySelector("aside.detail h3")?.textContent === "The budget is 4,000")
  const card = host.querySelector("aside.detail") as unknown as HTMLElement
  assert.match(card.querySelector("dl")?.textContent ?? "", /Replaced/u)
  const title = [...card.querySelectorAll("h4")].find((item) => item.textContent === "Current value")
  assert.ok(title, "the card does not say what replaced it")
  assert.ok(title.nextElementSibling?.textContent?.endsWith("The budget is 40,000"))
})

/** 6 current and 150 closed: not everything is loaded, so a search asks the server. */
const SEARCHED = [...many(5, "now", "confirmed", 1000), row("maybe", "candidate", "The venue may move", 900), ...many(150, "gone", "superseded", 0)]

test("a search on the server is read again after an action: a rejected candidate leaves Candidate", async () => {
  const { api } = engine(SEARCHED)
  const host = await open(api, "/memory?view=list&status=candidate&q=venue")
  await until("the result", () => listed(host).length === 1)
  await act_(host, "The venue may move", "Reject")
  await until("the search read again", () => counts(host)["Rejected"] === "1")
  assert.equal(counts(host)["Candidate"], "0")
  assert.deepEqual(listed(host), [])
})

test("a search on the server counts a memory once when it moved to another list between two pages, in the filters and the foot", async () => {
  // The newest 100 of each list are the first page; "now149" is on it, and older than every closed memory.
  const { api, rows } = engine([...many(150, "now", "confirmed", 0), ...many(120, "gone", "superseded", 1000)])
  const host = await open(api, "/memory?view=list&status=all&q=number")
  await until("the first page", () => counts(host)["All states"] === "200+")
  // Another client closes it: it is now on the next page of the closed list, and stays among the rows already read.
  const at = rows.findIndex((memory) => memory.id === "now149")
  rows[at] = { ...rows[at]!, status: "superseded" }
  await click(loadMore(host)!)
  await until("the next page", () => counts(host)["All states"] !== "200+")
  assert.deepEqual([counts(host)["In effect"], counts(host)["All states"]], ["149", "270"], "149 in effect and 121 closed, each once")
  assert.match(host.querySelector('.view-foot[role="status"]')?.textContent ?? "", /^270 found/u, "the foot counts what the filters count")
})

test("in a search, a list that cannot be read leaves the others' results, not called complete, and it is said", async () => {
  const options: EngineOptions = {}
  const { api } = engine(SEARCHED, options)
  options.fails = (query) => query.get("q") !== null && query.get("status") === "superseded"
  const host = await open(api, "/memory?view=list&status=all&q=number")
  await until("the results", () => listed(host).length === 5)
  assert.equal(counts(host)["All states"], "5+")
  const foot = host.querySelector(".view-foot")?.textContent ?? ""
  assert.match(foot, /5\+ found/u)
  assert.match(foot, /Some memories could not be read/u)
  // "Load more" asks the list that failed again.
  delete options.fails
  await click(loadMore(host)!)
  await until("the rest", () => counts(host)["All states"] === "105+")
  assert.doesNotMatch(host.querySelector(".view-foot")?.textContent ?? "", /could not be read/u)
})

test("a file's card counts candidates and confirmed memories only when the read by file fails", async () => {
  const options: EngineOptions = { fails: (query) => query.get("entry_id") !== null }
  const { api } = engine(HISTORY, options)
  const host = await mount(api, "/memory?view=list&select=file:ent_a")
  await until("the card", () => host.querySelector("aside.detail h3")?.textContent === "plan.md" && counts(host)["All states"] === "9")
  const title = [...host.querySelectorAll("aside.detail h4")].find((item) => item.textContent?.startsWith("Memories extracted"))
  assert.equal(title?.textContent, "Memories extracted (4)")
})

test("a Space with nothing in effect is not called empty while its history is still being read", async () => {
  const { api } = engine([row("wrong", "rejected", "The venue is a boat", 5)])
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => { release = resolve })
  const slow = createApi("https://api.test", async (input, init) => {
    if (String(input).includes("status=")) await held
    return await api.fetch(input, init)
  })
  // A copy kept from the Files page: the lists are shown at once, and the history is on its way.
  const files = await mount(api, "/files", "en", "files")
  await until("the Files page", () => files.querySelector('[role="tab"]') !== null && files.querySelector("[aria-busy='true']") === null)
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  const host = await mount(slow, "/memory?view=list")
  await until("the page", () => chips(host).length === 7 && counts(host)["In effect"] === "0")
  assert.doesNotMatch(host.textContent ?? "", /No memories in this Space/u)
  assert.equal(counts(host)["Rejected"], "–")
  release()
  await until("the history", () => counts(host)["Rejected"] === "1")
})

// ---- the board itself: what a page that does not ask for the history sees, and reads that cross ----

type Board = import("./board.tsx").Board
let board: Board | undefined
function Probe({ api, history }: { readonly api: unknown; readonly history: boolean }): null {
  board = useBoard(api as import("./api.ts").Api, { history })
  return null
}
/** Draws the probe's first frame. */
async function draw(api: unknown, history: boolean): Promise<void> {
  const host = document.getElementById("root") as unknown as HTMLElement
  root = createRoot(host)
  board = undefined
  await act(async () => { root?.render(withLanguage("en", createElement(Probe, { api, history }))) })
}
async function probe(api: unknown, history: boolean): Promise<void> {
  await draw(api, history)
  await until("the board", () => board?.loading === false && board.space !== undefined)
}
/** A gate an answer waits behind until it is opened. */
function gate(): { readonly wait: Promise<void>; readonly open: () => void } {
  let open: () => void = () => undefined
  const wait = new Promise<void>((resolve) => { open = resolve })
  return { wait, open }
}

test("a board that does not ask for the history leaves it out of a copy kept from the Memory page", async () => {
  const options: EngineOptions = {}
  const { api } = engine(HISTORY, options)
  await open(api, "/memory?view=list")
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  // The kept copy holds the history lists; it is what the board shows until its own read answers, which is held back here.
  const late = gate()
  options.hold = () => late.wait
  await draw(api, false)
  assert.equal(board?.snapshot.memories.length, 4)
  assert.deepEqual([board?.memoryTally.n, board?.historyUnread], [4, false])
  late.open()
  await until("the read", () => board?.loading === false && board.snapshot.superseded === undefined)
})

test("a refresh drops a load more that was on its way, and the list can be loaded further again", async () => {
  const options: EngineOptions = {}
  const { api } = engine([...many(3, "now", "confirmed", 1000), ...many(250, "no", "rejected", 0)], options)
  await probe(api, true)
  const late = gate()
  options.hold = (query) => (query.get("cursor") === null ? undefined : late.wait)
  await act(async () => { board?.loadMore("rejected") })
  assert.equal(board?.loadingMore, "rejected")
  delete options.hold
  await act(async () => { board?.refreshMemories() })
  await until("the refresh", () => board?.loadingMore === undefined)
  await act(async () => { late.open(); await pause(50) })
  assert.equal(board?.snapshot.rejected?.length, 100, "the page asked for before the refresh is not added to the lists it replaced")
  assert.equal(board?.snapshot.more.rejected, cursorAt("no150", 150))
  await act(async () => { board?.loadMore("rejected") })
  await until("the next page", () => board?.snapshot.rejected?.length === 200 && board.loadingMore === undefined)
})

test("of two refreshes the one asked for later wins, whichever answers first", async () => {
  const options: EngineOptions = {}
  const { api, rows } = engine([...many(3, "now", "confirmed", 1000), ...many(5, "no", "rejected", 0)], options)
  await probe(api, true)
  const late = gate()
  options.hold = () => late.wait
  await act(async () => { board?.refreshMemories() })
  delete options.hold
  rows.push(row("no_new", "rejected", "The venue is a boat", 50))
  await act(async () => { board?.refreshMemories() })
  await until("the second refresh", () => board?.snapshot.rejected?.length === 6)
  await act(async () => { late.open(); await pause(50) })
  assert.equal(board?.snapshot.rejected?.length, 6, "the earlier refresh answered later and put its older lists back")
})

test("switching the Space while a page is loading leaves load more usable in the new Space", async () => {
  const other: Space = { ...SPACE, id: "spc_2", name: "Notes", is_default: false }
  const options: EngineOptions = { spaces: [SPACE, other] }
  const { api } = engine([...many(3, "now", "confirmed", 1000), ...many(250, "no", "rejected", 0)], options)
  await probe(api, true)
  const never = gate()
  options.hold = (query) => (query.get("cursor") === null ? undefined : never.wait)
  await act(async () => { board?.loadMore("rejected") })
  assert.equal(board?.loadingMore, "rejected")
  await act(async () => { board?.setSpace(other.id) })
  await until("the other Space", () => board?.space?.id === other.id && board.loading === false)
  assert.equal(board?.loadingMore, undefined)
  never.open()
})

// ---- the card after a review, and answers that cross a Space switch or the page's own read ----

test("after Confirm or Reject in a search the card shows the new state and no longer offers the review", async () => {
  for (const [action, state] of [["Confirm", "In effect"], ["Reject", "Rejected"]] as const) {
    // 130 current ones: the candidate is past the first page, so no list the board reads again holds it.
    const { api } = engine([...many(130, "now", "confirmed", 1000), row("maybe", "candidate", "The venue may move", 5)])
    const host = await open(api, "/memory?view=list&status=candidate&q=venue")
    await until("the result", () => listed(host).length === 1)
    await act_(host, "The venue may move", action)
    await until("the search read again", () => counts(host)["Candidate"] === "0" && counts(host)[state] === "1")
    assert.match(host.querySelector("aside.detail dl")?.textContent ?? "", new RegExp(`Status\\W*${state}`, "u"), `the card after ${action}`)
    assert.deepEqual([cardButton(host, "Confirm"), cardButton(host, "Reject")], [undefined, undefined])
    unmount()
    document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
    resetSpaceStore()
  }
})

test("after a review the focus is on the card's heading, not lost with the button that was pressed", async () => {
  const { api } = engine(HISTORY)
  const host = await open(api, "/memory?view=list&status=candidate")
  await click(lineOf(host, "The venue may move"))
  await until("the actions", () => cardButton(host, "Reject")?.disabled === false)
  cardButton(host, "Reject")!.focus()
  await click(cardButton(host, "Reject")!)
  await until("the new state", () => cardButton(host, "Reject") === undefined)
  // Compared by name: a failed comparison of two DOM nodes prints both trees.
  assert.deepEqual([document.activeElement?.tagName, document.activeElement?.textContent], ["H3", "The venue may move"])
})

test("a Space whose last candidate was rejected is not called empty when the rejected list cannot be read", async () => {
  const options: EngineOptions = {}
  const { api } = engine([row("maybe", "candidate", "The venue may move", 5)], options)
  const host = await open(api, "/memory?view=list&status=candidate")
  options.fails = (query) => query.get("status") === "rejected"
  await act_(host, "The venue may move", "Reject")
  await until("the failure", () => /Some memories could not be read/u.test(host.querySelector('[role="alert"]')?.textContent ?? ""))
  assert.doesNotMatch(host.textContent ?? "", /No memories in this Space/u)
  assert.deepEqual([chips(host).length, counts(host)["Candidate"], counts(host)["Rejected"]], [7, "0", "–"])
})

test("a search on the server that finds nothing says so under the Replaced filter, with Clear search", async () => {
  const { api } = engine(many(130, "now", "confirmed", 1000))
  const host = await open(api, "/memory?view=list&status=replaced&q=zzzz")
  await until("the search", () => counts(host)["All states"] === "0")
  assert.deepEqual([counts(host)["Replaced"], counts(host)["Closed"]], ["0", "0"])
  assert.match(host.textContent ?? "", /No memories match “zzzz”/u)
  assert.ok([...host.querySelectorAll("button")].some((item) => item.textContent?.trim() === "Clear search"))
})

const NOTES: Space = { ...SPACE, id: "spc_2", name: "Notes", is_default: false }
const inNotes = { space_id: NOTES.id }

test("a refresh asked from a card or an Undo of another Space, after a switch, leaves the new Space's lists alone", async () => {
  const options: EngineOptions = { spaces: [SPACE, NOTES] }
  const { api, asked } = engine([...HISTORY, row("n_now", "confirmed", "Notes are short", 1, inNotes), ...many(2, "n_no", "rejected", 2, inNotes)], options)
  await probe(api, true)
  // What a card of Docs, or the Undo of a notice from it, calls when its request answers.
  const fromDocs = board!.refreshMemories
  await act(async () => { board?.setSpace(NOTES.id) })
  await until("Notes", () => board?.space?.id === NOTES.id && board.loading === false && board.snapshot.rejected?.length === 2)
  const before = asked.length
  await act(async () => { fromDocs(); await pause(50) })
  assert.deepEqual([board?.snapshot.memories.length, board?.snapshot.rejected?.length, board?.snapshot.superseded?.length], [3, 2, 0])
  assert.equal(asked.length, before, "nothing is read for a Space that is not shown")
  // Notes' own refresh still works.
  await act(async () => { board?.refreshMemories() })
  await until("the refresh", () => asked.length === before + 3)
  assert.ok(asked.slice(before).every((query) => query.includes("space_id=spc_2")))
})

test("a refresh asked for while the page's own read is on its way keeps the later word when that read answers", async () => {
  const options: EngineOptions = {}
  const { api, rows } = engine(HISTORY, options)
  await probe(api, true)
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  // The kept copy is drawn at once; the page's own read of the lists is made up now and answers late.
  const late = gate()
  options.hold = () => late.wait
  await draw(api, true)
  await act(async () => { await pause(50) })
  delete options.hold
  // A candidate is rejected, and the lists are read again.
  const at = rows.findIndex((memory) => memory.id === "distill:ent_a:maybe")
  rows[at] = { ...rows[at]!, status: "rejected" }
  await act(async () => { board?.refreshMemories() })
  await until("the refresh", () => board?.snapshot.rejected?.length === 2)
  await act(async () => { late.open(); await pause(100) })
  assert.equal(board?.snapshot.rejected?.length, 2, "the page's older read put the memory back under Candidate")
  assert.equal(board?.snapshot.memories.filter((memory) => memory.status === "candidate").length, 0)
  assert.equal(board?.snapshot.entries.length, 1, "the files are the page's own read")
})

test("a load more asked for on a kept copy is dropped when the page's own read replaces the lists: no page is skipped", async () => {
  const options: EngineOptions = {}
  const { api } = engine([...many(3, "now", "confirmed", 1000), ...many(450, "no", "rejected", 0)], options)
  await probe(api, true)
  await act(async () => { board?.loadMore("rejected") })
  await until("200 loaded", () => board?.snapshot.rejected?.length === 200 && board.loadingMore === undefined)
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  const own = gate()
  const more = gate()
  options.hold = (query) => (query.get("cursor") === null ? own.wait : more.wait)
  await draw(api, true)
  assert.equal(board?.snapshot.rejected?.length, 200, "the kept copy")
  await act(async () => { board?.loadMore("rejected") })
  await act(async () => { own.open(); await pause(100) })
  assert.deepEqual([board?.snapshot.rejected?.length, board?.loadingMore], [100, undefined])
  await act(async () => { more.open(); await pause(100) })
  assert.equal(board?.snapshot.rejected?.length, 100, "rows 201 to 300 were added after the first 100")
  assert.equal(board?.snapshot.more.rejected, cursorAt("no350", 350))
})

test("a refresh reads what the board asks for, as far as it was held and five pages at most, and settles cursors and failures", async () => {
  const options: EngineOptions = {}
  const { api, asked, rows } = engine([...many(3, "now", "confirmed", 1000), ...many(700, "no", "rejected", 0)], options)
  // A board without the history (the Overview) reads the default list only.
  await probe(api, false)
  asked.length = 0
  await act(async () => { board?.refreshMemories(); await pause(100) })
  assert.deepEqual(asked, ["?space_id=spc_1&limit=100"])
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  await probe(api, true)
  for (let pages = 2; pages <= 7; pages += 1) {
    await act(async () => { board?.loadMore("rejected") })
    await until(`page ${String(pages)}`, () => board?.snapshot.rejected?.length === pages * 100 && board.loadingMore === undefined)
  }
  assert.equal(board?.snapshot.more.rejected, undefined, "read to the end")
  // A failed list is named; the next refresh that reads it clears that.
  options.fails = (query) => query.get("status") === "rejected"
  await act(async () => { board?.refreshMemories() })
  await until("the failure", () => board?.snapshot.unread?.includes("rejected") === true)
  delete options.fails
  await act(async () => { board?.refreshMemories() })
  await until("the refresh", () => board?.snapshot.unread === undefined)
  assert.equal(board?.snapshot.rejected?.length, 500, "seven pages were held: five are read")
  assert.equal(board?.snapshot.more.rejected, cursorAt("no200", 200))
  // A list that shrank to one page is read to its end again: its cursor goes.
  rows.splice(0, rows.length, ...many(3, "now", "confirmed", 1000), ...many(40, "no", "rejected", 0))
  await act(async () => { board?.refreshMemories() })
  await until("the short list", () => board?.snapshot.rejected?.length === 40)
  assert.equal(board?.snapshot.more.rejected, undefined)
})

// ---- each list on its own: a read replaces the lists it read, and a count is written from what was read ----

test("a refresh that fails while the page's own read is on its way does not discard the memories that read gives", async () => {
  const options: EngineOptions = {}
  const { api, asked } = engine(HISTORY, options)
  // The Overview's board: its own read has the memories and waits for the files.
  const files = gate()
  options.holdFiles = () => files.wait
  await draw(api, false)
  await until("the page's read of the memories", () => board?.space !== undefined && asked.length === 1)
  options.fails = () => true
  await act(async () => { board?.refreshMemories() })
  await until("the failed refresh", () => board?.snapshot.unread?.includes("memories") === true)
  delete options.fails
  await act(async () => { files.open(); await pause(100) })
  await until("the page's read", () => board?.loading === false)
  assert.deepEqual([board?.snapshot.memories.length, board?.snapshot.unread, board?.memoryTally], [4, undefined, { n: 4, exact: true }])
})

test("a refresh that reads some lists and fails on another, while the page's own read is on its way, leaves that one to the page's read", async () => {
  const options: EngineOptions = {}
  const { api } = engine(HISTORY, options)
  await probe(api, true)
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  const late = gate()
  options.hold = () => late.wait
  await draw(api, true)
  await act(async () => { await pause(50) })
  delete options.hold
  options.fails = (query) => query.get("status") === "rejected"
  await act(async () => { board?.refreshMemories() })
  await until("the failed list", () => board?.snapshot.unread?.includes("rejected") === true)
  delete options.fails
  await act(async () => { late.open(); await pause(100) })
  await until("the page's read", () => board?.loading === false)
  assert.deepEqual([board?.snapshot.unread, board?.snapshot.rejected?.length], [undefined, 1], "the page's own read of the list that failed was not taken")
})

test("a refresh of the default list that fails makes the board's three counts lower bounds until it is read again", async () => {
  const options: EngineOptions = {}
  const { api } = engine(HISTORY, options)
  await probe(api, false)
  const exact = [board?.memoryTally, board?.inEffectTally, board?.candidateTally]
  assert.ok(exact.every((tally) => tally?.exact === true))
  options.fails = () => true
  await act(async () => { board?.refreshMemories() })
  await until("the failure", () => board?.snapshot.unread?.includes("memories") === true)
  assert.deepEqual([board?.memoryTally, board?.inEffectTally, board?.candidateTally], exact.map((tally) => ({ n: tally?.n, exact: false })))
  delete options.fails
  await act(async () => { board?.refreshMemories() })
  await until("the refresh", () => board?.snapshot.unread === undefined)
  assert.deepEqual([board?.memoryTally, board?.inEffectTally, board?.candidateTally], exact)
})

test("a file's card does not call its memories complete when they come from a list whose refresh failed", async () => {
  const options: EngineOptions = {}
  const { api } = engine(HISTORY, options)
  await probe(api, true)
  options.fails = () => true
  await act(async () => { board?.refreshMemories() })
  await until("the failure", () => board?.snapshot.unread?.includes("memories") === true)
  await act(async () => { await pause(0) })
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  // The copy kept from the board above is shown; the page's own read is held back, and the read by file fails.
  const own = gate()
  options.fails = (query) => query.get("entry_id") !== null
  options.hold = () => own.wait
  const host = await mount(api, "/memory?view=list&select=file:ent_a")
  const title = () => [...host.querySelectorAll("aside.detail h4")].find((item) => item.textContent?.startsWith("Memories extracted"))?.textContent
  await until("the card", () => title() !== undefined)
  assert.equal(title(), "Memories extracted (4+)")
  own.open()
  await until("the page's own read", () => title() === "Memories extracted (4)")
})

test("a poll of the files leaves the board's memories as they are: nothing that reads from them is asked again", async () => {
  const { api } = engine(HISTORY)
  await probe(api, true)
  const before = board?.snapshot.memories
  assert.equal(before?.length, 9, "the history is among them")
  await act(async () => { board?.mergeEntries([{ ...ENTRY, title: "plan two" }] as never, true) })
  assert.equal(board?.snapshot.entries[0]?.title, "plan two")
  assert.equal(board?.snapshot.memories, before)
})

test("a refresh that answers while a first read is on its way keeps the later word, where no Space was remembered either", async () => {
  const options: EngineOptions = {}
  const { api, asked, rows } = engine(HISTORY, options)
  const files = gate()
  options.holdFiles = () => files.wait
  await draw(api, false)
  await until("the page's read of the memories", () => board?.space !== undefined && asked.length === 1)
  const at = rows.findIndex((memory) => memory.id === "distill:ent_a:maybe")
  rows[at] = { ...rows[at]!, status: "rejected" }
  await act(async () => { board?.refreshMemories() })
  await until("the refresh", () => board?.snapshot.memories.length === 3)
  await act(async () => { files.open(); await pause(100) })
  await until("the page's read", () => board?.loading === false)
  assert.deepEqual([board?.snapshot.memories.length, board?.snapshot.entries.length], [3, 1], "the page's older read put the candidate back")
})

test("a refresh leaves a load more of the files on its way: it replaces the memory lists only", async () => {
  const options: EngineOptions = { files: 450 }
  const { api } = engine(HISTORY, options)
  await probe(api, false)
  assert.equal(board?.snapshot.entries.length, 300)
  const late = gate()
  options.holdFiles = () => late.wait
  await act(async () => { board?.loadMore("entries") })
  await act(async () => { board?.refreshMemories(); await pause(100) })
  assert.equal(board?.loadingMore, "entries")
  await act(async () => { late.open(); await pause(100) })
  assert.deepEqual([board?.snapshot.entries.length, board?.loadingMore, board?.snapshot.more.entries], [450, undefined, undefined])
})

const foot = (host: HTMLElement): string => host.querySelector('.view-foot[role="status"]')?.textContent ?? ""

test("a search on the server that cannot be read is not shown as nothing found: the error is said and it can be asked again", async () => {
  const options: EngineOptions = { fails: (query) => query.get("q") !== null }
  const { api } = engine([...many(130, "now", "confirmed", 1000), row("maybe", "candidate", "The venue may move", 5)], options)
  // The first search, with every list failing.
  const host = await open(api, "/memory?view=list&status=all&q=number")
  await until("the error", () => host.querySelector(".view-foot .note-error") !== null)
  assert.doesNotMatch(host.textContent ?? "", /No memories match/u)
  assert.deepEqual([counts(host)["In effect"], counts(host)["Closed"], counts(host)["All states"]], ["0+", "–", "0+"])
  assert.match(foot(host), /^0\+ found/u)
  delete options.fails
  await click(loadMore(host)!)
  await until("the search asked again", () => counts(host)["All states"] === "100+")
  assert.equal(host.querySelector(".view-foot .note-error"), null)
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  resetSpaceStore()
  // A search read again after an action, which fails then.
  const again = await open(api, "/memory?view=list&status=candidate&q=venue")
  await until("the result", () => listed(again).length === 1)
  options.fails = (query) => query.get("q") !== null
  await act_(again, "The venue may move", "Reject")
  await until("the error", () => again.querySelector(".view-foot .note-error") !== null)
  assert.doesNotMatch(again.textContent ?? "", /No memories match/u)
  assert.equal(counts(again)["Candidate"], "0+")
  delete options.fails
  await click(loadMore(again)!)
  await until("the search asked again", () => counts(again)["Rejected"] === "1")
  assert.equal(counts(again)["Candidate"], "0")
  assert.match(again.textContent ?? "", /No memories match “venue”/u)
})

test("in a search, a list that neither the board nor the search could read is said once, above the tabs", async () => {
  const options: EngineOptions = {}
  const { api } = engine([...many(130, "now", "confirmed", 1000), row("maybe", "candidate", "The venue may move", 5)], options)
  const host = await open(api, "/memory?view=list&status=candidate&q=venue")
  await until("the result", () => listed(host).length === 1)
  options.fails = (query) => query.get("status") === "rejected"
  await act_(host, "The venue may move", "Reject")
  await until("the search read again", () => host.querySelector('[role="alert"]') !== null && counts(host)["Candidate"] === "0+" && /found/u.test(foot(host)))
  assert.equal((host.textContent ?? "").split("Some memories could not be read").length - 1, 1)
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Some memories could not be read/u)
})

test("a state whose list could not be read still opens the memories of it that another list gave", async () => {
  // A value with an end date is replaced and still confirmed: the default list has it.
  const { api } = engine([...HISTORY, row("was", "confirmed", "The office is in Berlin", 6, { valid_to: "2026-11-02T00:00:00Z" })], { failing: new Set(["superseded"]) })
  const host = await open(api, "/memory?view=list")
  assert.deepEqual([counts(host)["Replaced"], counts(host)["Closed"]], ["–", "–"])
  assert.deepEqual([chip(host, "Replaced").disabled, chip(host, "Closed").disabled], [false, true])
  await click(chip(host, "Replaced"))
  assert.deepEqual(listed(host), ["The office is in Berlin"])
})

const panelOf = (host: HTMLElement): string => host.querySelector("#memory-panel")?.textContent ?? ""
const stateButton = (host: HTMLElement, name: string): HTMLButtonElement | undefined =>
  [...host.querySelectorAll("#memory-panel .ml-state")].find((item) => (item.textContent ?? "").includes(name)) as unknown as HTMLButtonElement | undefined

test("the Lifecycle tab writes its other counts by the same rule: the lanes' total, the dormant marks and the value changes", async () => {
  const replaced = { valid_to: "2026-11-20T00:00:00Z", replaced_by: { id: "now0", text: "now number 0" } }
  const { api } = engine([...many(240, "idle", "confirmed", 1000, { dormant: { reason: "unused", since: "2026-11-20T00:00:00Z" } }), ...many(240, "old", "superseded", 0, replaced)])
  const host = await mount(api, "/memory?tab=lifecycle")
  await until("the states", () => /Dormant\s*100\+/u.test(panelOf(host)))
  assert.match(panelOf(host), /Replaced\s*100\+/u)
  assert.match(panelOf(host), /Marked dormant\s*100\+/u)
  assert.match(panelOf(host), /Source text removed\s*0\+/u)
  assert.match(panelOf(host), /Not served for 90 days\s*100\+/u)
  assert.match(panelOf(host), /40 of 200\+ shown/u)
  assert.match(panelOf(host), /12 of –/u, "how many values changed is not known before every memory is read")
  // One state: its own count.
  await click(stateButton(host, "Replaced")!)
  assert.match(panelOf(host), /40 of 100\+ shown/u)
})

test("a closed memory that still carries a dormant mark is not counted among the dormant ones", async () => {
  const mark = { dormant: { reason: "unused", since: "2026-11-20T00:00:00Z" } }
  const { api } = engine([row("idle", "confirmed", "The office is in Bern", 5, mark), row("past", "superseded", "The office was in Basel", 4, mark)])
  const host = await mount(api, "/memory?tab=lifecycle")
  await until("the states", () => /Dormant\s*1/u.test(panelOf(host)) && /Closed\s*1/u.test(panelOf(host)))
  assert.match(panelOf(host), /Marked dormant\s*1(?!\d|\+)/u)
  assert.match(panelOf(host), /Not served for 90 days\s*1(?!\d|\+)/u)
})

test("the Lifecycle tab writes exact counts once every list is read to its end", async () => {
  const replaced = { valid_to: "2026-11-20T00:00:00Z", replaced_by: { id: "now0", text: "now number 0" } }
  const { api } = engine([...many(45, "idle", "confirmed", 1000, { dormant: { reason: "unused", since: "2026-11-20T00:00:00Z" } }), ...many(20, "old", "superseded", 0, replaced)])
  const host = await mount(api, "/memory?tab=lifecycle")
  await until("the states", () => /Dormant\s*45/u.test(panelOf(host)))
  assert.match(panelOf(host), /Marked dormant\s*45(?!\+)/u)
  assert.match(panelOf(host), /40 of 65 shown/u)
  assert.match(panelOf(host), /12 of 20/u)
})

test("a full page of forgotten memories is a lower bound in the Lifecycle tab, and so is every state together", async () => {
  const { api } = engine([...many(3, "now", "confirmed", 1000), ...many(100, "gone", "forgotten", 0, { forgotten_at: "2026-11-20T00:00:00Z" })])
  const host = await mount(api, "/memory?tab=lifecycle")
  await until("the states", () => /In effect\s*3/u.test(panelOf(host)))
  assert.match(panelOf(host), /Forgotten\s*100\+/u)
  assert.match(panelOf(host), /including forgotten\s*103\+/u)
})

test("the forget requests are counted by the same rule: forgotten without a request is a lower bound after a full page", async () => {
  const forgotten = many(240, "gone", "forgotten", 0, { forgotten_at: "2026-11-20T00:00:00Z" })
  const { api } = engine([...many(3, "now", "confirmed", 1000), ...forgotten])
  const host = await mount(api, "/memory?tab=lifecycle")
  await until("the states", () => /Forgotten\s*100\+/u.test(panelOf(host)))
  assert.match(panelOf(host), /100\+ forgotten without a request/u)
})

test("a full page of forget requests is counted as a lower bound, and what was forgotten without one is not guessed", async () => {
  const forgotten = many(5, "gone", "forgotten", 0, { forgotten_at: "2026-11-20T00:00:00Z" })
  const request = { id: "frq_1", space_id: SPACE.id, entry_id: "ent_a", text: "forget the venue", keywords: [], requested_at: "2026-11-20T00:00:00Z", memories: [{ id: forgotten[0]!.id, entry_id: "ent_a", kind: "fact", text: "gone", forgotten_at: "2026-11-20T00:00:00Z" }] }
  const rows = [...many(3, "now", "confirmed", 1000), ...forgotten]
  const whole = engine(rows, { requests: { data: [request] } })
  const host = await mount(whole.api, "/memory?tab=lifecycle")
  await until("the states", () => /Forgotten\s*5/u.test(panelOf(host)))
  assert.match(panelOf(host), /1 request · 1 memory forgotten/u)
  assert.match(panelOf(host), /4 forgotten without a request/u)
  unmount()
  document.body.innerHTML = '<main id="main" tabindex="-1"><div id="root"></div></main>'
  const partial = engine(rows, { requests: { data: [request], next_cursor: "next" } })
  const again = await mount(partial.api, "/memory?tab=lifecycle")
  await until("the states", () => /Forgotten\s*5/u.test(panelOf(again)))
  assert.match(panelOf(again), /1\+ requests · 1\+ memories forgotten/u)
  assert.doesNotMatch(panelOf(again), /forgotten without a request/u)
})

test("a member who may not read the forgotten memories gets – for them, with the reason as the button's title", async () => {
  const { api } = engine([...many(3, "now", "confirmed", 1000)], { fails: (query) => query.get("status") === "forgotten" })
  const host = await mount(api, "/memory?tab=lifecycle")
  await until("the states", () => /In effect\s*3/u.test(panelOf(host)))
  const forgotten = stateButton(host, "Forgotten")
  assert.match(forgotten?.textContent ?? "", /Forgotten–$/u)
  assert.deepEqual([forgotten?.title, stateButton(host, "Rejected")?.title], ["Not available to your role", "Judged wrong, kept for history."])
  assert.match(panelOf(host), /including forgotten\s*3\+/u)
})
