// 极简存储与网络适配接口：让 capability 层可测试（worker 里注入 orca.storage 与全局 fetch）。

/** 只读写的键值存储（worker 里用 orca.storage 适配）。 */
export interface KVStore {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

/** 最小 fetch 形状：真实 fetch 与测试桩都满足。 */
export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

/** 把真实 fetch 包成 FetchLike（worker 用）。 */
export function defaultFetch(): FetchLike {
  const g = globalThis as unknown as { fetch: FetchLike }
  return (url, init) => g.fetch(url, init)
}

/** 带超时的 fetch；失败或超时抛出可读错误。 */
export async function fetchJsonWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  timeoutMs: number
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: 'application/json' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } catch (err) {
    const e = err as { name?: string; message?: string }
    if (e && e.name === 'AbortError') throw new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）`)
    throw new Error(e && e.message ? e.message : String(err))
  } finally {
    clearTimeout(timer)
  }
}

/** 日期部分 YYYY-MM-DD。 */
export function isoDate(iso: string | null): string | null {
  if (!iso) return null
  return iso.slice(0, 10)
}
