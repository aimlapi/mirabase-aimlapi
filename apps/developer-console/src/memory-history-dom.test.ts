import assert from "node:assert/strict"
import { after, before, beforeEach, test } from "node:test"
import { act, createElement, type ComponentType, type Context, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { Window } from "happy-dom"
import { createServer, type ViteDevServer } from "vite"

import { createApi, type Space } from "./api.ts"

// The Memory page and the memories no longer in effect. The engine lists candidates and confirmed memories unless a
// `status` is asked for, so the page has to ask for the replaced, closed and rejected ones: it used to count them as 0,
// with their filters disabled. The backend here answers `GET /v2/memories` by the engine's rule (`listDeveloperMemories`).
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

before(async () => {
  ;({ createRoot } = await import("react-dom/client"))
  server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true }, cacheDir: "node_modules/.vite/test-memory-history-dom" })
  i18n = await server.ssrLoadModule("/src/i18n.ts") as I18n
  ;({ resetSpaceStore } = await server.ssrLoadModule("/src/space-store.ts") as typeof import("./space-store.ts"))
  ;({ DataView } = await server.ssrLoadModule("/src/pages/DataView.tsx") as { DataView: ComponentType<Props> })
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
const row = (id: string, status: string, text: string, at: number, extra: Readonly<Record<string, unknown>> = {}): Row => {
  const stamp = new Date(Date.parse("2026-11-01T00:00:00Z") + at * 60_000).toISOString()
  return { id, entry_id: ENTRY.id, space_id: SPACE.id, kind: "fact", status, text, pinned: false, created_at: stamp, updated_at: stamp, ...extra }
}
const many = (count: number, prefix: string, status: string, from = 0, extra: Readonly<Record<string, unknown>> = {}): readonly Row[] =>
  Array.from({ length: count }, (_unused, at) => row(`${prefix}${String(at)}`, status, `${prefix} number ${String(at)}`, from + at, extra))

function engine(rows: readonly Row[], options: { readonly failing?: Set<string> } = {}) {
  const asked: string[] = []
  const memories = [...rows]
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const route = `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}`
    if (route === "GET /v2/spaces") return json({ data: [SPACE] })
    if (route === "GET /v2/api-keys" || route === "GET /v2/audit/events" || route === "GET /v2/forget-requests") return json({ data: [] })
    if (route === "GET /v2/whoami") return json({ tenant_id: "t", principal: { id: "prn_me" }, effective_capabilities: ["knowledge:read", "knowledge:write", "memory:confirm"] })
    if (route === `GET /v2/spaces/${SPACE.id}/tree`) return json({ data: [] })
    if (route === "GET /v2/entries") return json({ data: [ENTRY] })
    const review = /^POST \/v2\/memories\/([^/]+)\/review$/u.exec(route)
    if (review !== null) {
      const at = memories.findIndex((memory) => memory.id === decodeURIComponent(review[1] ?? ""))
      memories[at] = { ...memories[at]!, status: (JSON.parse(String(init?.body)) as { decision: string }).decision === "reject" ? "rejected" : "confirmed" }
      return json(memories[at])
    }
    if (route === "GET /v2/memories") {
      asked.push(url.search)
      const status = url.searchParams.get("status")
      if (options.failing?.has(status ?? "default") === true) return json({ error: { code: "bad_gateway", message: "unexpected response" } }, 502)
      const q = url.searchParams.get("q")?.toLowerCase()
      const found = memories
        .filter((memory) => (status === null ? memory.status === "candidate" || memory.status === "confirmed" : memory.status === status))
        .filter((memory) => q === undefined || memory.text.toLowerCase().includes(q))
        .sort((a, b) => String(b["created_at"]).localeCompare(String(a["created_at"])))
      const from = Number(url.searchParams.get("cursor") ?? "0")
      const limit = Number(url.searchParams.get("limit"))
      return json({ data: found.slice(from, from + limit), ...(from + limit < found.length ? { next_cursor: String(from + limit) } : {}) })
    }
    return json({ error: { code: "not_found", message: route } }, 404)
  }
  return { api: createApi("https://api.test", fetchImpl), asked }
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
  await until("the counts", () => chips(host).length === 7 && !chips(host).some((chip) => (chip.textContent ?? "").endsWith("–")))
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
  assert.deepEqual(asked, [
    "?space_id=spc_1&limit=100", "?space_id=spc_1&limit=100&status=superseded", "?space_id=spc_1&limit=100&status=rejected",
    "?space_id=spc_1&limit=100&status=superseded&cursor=100", "?space_id=spc_1&limit=100&status=superseded&cursor=200",
    "?space_id=spc_1&limit=100&cursor=100",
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

test("a failed read of the history is an error with Retry, not a count of 0", async () => {
  const failing = new Set(["superseded"])
  const { api } = engine(HISTORY, { failing })
  const host = await mount(api, "/memory?view=list")
  await until("the error", () => host.querySelector('[role="alert"]') !== null)
  assert.equal(host.querySelector(".memory-states"), null)
  failing.clear()
  await click([...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Retry") as unknown as Element)
  await until("the counts", () => chips(host).length === 7 && counts(host)["Replaced"] === "3")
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
