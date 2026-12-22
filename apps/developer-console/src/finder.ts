/**
 * 在服务端搜：看板只加载了一部分时，搜索和筛选不能只在已加载的里面找，要问服务端（`GET /v2/entries?q=&state=`、
 * `GET /v2/memories?q=`），结果按游标翻页。
 *
 * 列表已经读完时不用它：在已加载的里面找就是全部，而且当场出结果。
 */
import { useCallback, useEffect, useRef, useState } from "react"

import type { Page } from "./api.ts"
import { tallyOf, type Tally } from "./tally.ts"
import { useErrorText } from "./ui.tsx"

export type Finder<T> = {
  readonly items: readonly T[]
  readonly loading: boolean
  readonly error: string
  /** There is a page still to read: the next one, or the one whose read failed (`error`), the first included. */
  readonly hasMore: boolean
  /** 找到了几个：还有下一页时只是下限。 */
  readonly found: Tally
  /** Reads the page still to read; after a failure that is the page that failed. */
  readonly loadMore: () => void
}

/** 输入停下这么久才发请求：一个字一个请求太多。 */
export const FIND_DEBOUNCE_MS = 300

/**
 * `load` 为 `undefined` 时不搜（返回 `undefined`）。`key` 写明这次搜什么（Space、关键词、状态）：它变了才重新搜，
 * `load` 本身每次渲染都是新的函数，不进依赖。
 */
export function useFinder<T>(load: ((cursor?: string) => Promise<Page<T>>) | undefined, key: string): Finder<T> | undefined {
  const errorText = useErrorText()
  const [items, setItems] = useState<readonly T[]>([])
  const [cursor, setCursor] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const generation = useRef(0)
  const latest = useRef(load)
  latest.current = load
  const active = load !== undefined

  const fetchPage = useCallback(async (from: string | undefined, mine: number) => {
    const run = latest.current
    if (run === undefined) return
    setLoading(true)
    setError("")
    try {
      const page = await run(from)
      if (mine !== generation.current) return
      setItems((current) => (from === undefined ? page.data : [...current, ...page.data]))
      setCursor(page.next_cursor)
    } catch (caught) {
      if (mine === generation.current) setError(errorText(caught))
    } finally {
      if (mine === generation.current) setLoading(false)
    }
  }, [errorText])

  useEffect(() => {
    generation.current += 1
    const mine = generation.current
    setItems([])
    setCursor(undefined)
    setError("")
    if (!active) {
      setLoading(false)
      return undefined
    }
    setLoading(true)
    const timer = setTimeout(() => { void fetchPage(undefined, mine) }, FIND_DEBOUNCE_MS)
    return () => { clearTimeout(timer) }
  }, [active, key, fetchPage])

  if (!active) return undefined
  // A page that could not be read is still to be read: the result is not all there is, and it can be asked for again.
  const open = cursor !== undefined || error !== ""
  return {
    items,
    loading,
    error,
    hasMore: open,
    found: tallyOf(items.length, !open && !loading),
    loadMore: () => { if (open && !loading) void fetchPage(cursor, generation.current) },
  }
}
