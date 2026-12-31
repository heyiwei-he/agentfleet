// 模块 A：models.dev catalog 拉取、解析与本地缓存。
// 只发 1 个固定端点请求（ENDPOINTS.catalog），在 trusted-worker 的 Node 进程里用全局 fetch。

import { ENDPOINTS, STORAGE_KEYS } from '../../contracts/constants'
import type { CatalogSnapshot, CatalogStatus, ModelSpec } from '../../contracts/types'
import { fetchJsonWithTimeout, isoDate } from './io'
import type { FetchLike, KVStore } from './io'

/** catalog 拉取超时：models.dev api.json 约 7.5 MB。 */
export const CATALOG_TIMEOUT_MS = 15000

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * 解析 models.dev/api.json → ModelSpec[]。
 * 结构：{ [providerId]: { id, name, models: { [modelKey]: { name, family, reasoning, cost:{input,output}, limit:{context} } } } }
 * 缺字段按契约回退（name→modelId，providerName→providerId，缺的数值/标记→null）。非对象返回 []。
 */
export function parseCatalog(raw: unknown): ModelSpec[] {
  if (!isRecord(raw)) return []
  const out: ModelSpec[] = []
  for (const providerId of Object.keys(raw)) {
    const provider = raw[providerId]
    if (!isRecord(provider) || !isRecord(provider.models)) continue
    const providerName =
      typeof provider.name === 'string' && provider.name.trim() ? provider.name.trim() : providerId
    const models = provider.models
    for (const modelKey of Object.keys(models)) {
      const m = models[modelKey]
      const modelId = `${providerId}/${modelKey}`
      if (!isRecord(m)) {
        out.push({
          modelId,
          name: modelId,
          providerId,
          providerName,
          reasoningFlag: null,
          costInput: null,
          costOutput: null,
          contextLimit: null,
          family: null
        })
        continue
      }
      const cost = isRecord(m.cost) ? m.cost : null
      const limit = isRecord(m.limit) ? m.limit : null
      out.push({
        modelId,
        name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : modelId,
        providerId,
        providerName,
        reasoningFlag: typeof m.reasoning === 'boolean' ? m.reasoning : null,
        costInput: cost ? numOrNull(cost.input) : null,
        costOutput: cost ? numOrNull(cost.output) : null,
        contextLimit: limit ? numOrNull(limit.context) : null,
        family: typeof m.family === 'string' && m.family.trim() ? m.family.trim() : null
      })
    }
  }
  return out
}

/** 校验本地缓存里的 CatalogSnapshot（宽松但必须形状正确）。 */
export function readCatalogSnapshot(value: unknown): CatalogSnapshot | null {
  if (!isRecord(value)) return null
  if (typeof value.fetchedAt !== 'string' || !Array.isArray(value.models)) return null
  const models: ModelSpec[] = []
  for (const row of value.models) {
    if (!isRecord(row)) continue
    if (typeof row.modelId !== 'string' || !row.modelId) continue
    models.push({
      modelId: row.modelId,
      name: typeof row.name === 'string' && row.name ? row.name : row.modelId,
      providerId: typeof row.providerId === 'string' ? row.providerId : row.modelId.split('/')[0],
      providerName:
        typeof row.providerName === 'string' && row.providerName
          ? row.providerName
          : row.modelId.split('/')[0],
      reasoningFlag: typeof row.reasoningFlag === 'boolean' ? row.reasoningFlag : null,
      costInput: numOrNull(row.costInput),
      costOutput: numOrNull(row.costOutput),
      contextLimit: numOrNull(row.contextLimit),
      family: typeof row.family === 'string' && row.family ? row.family : null
    })
  }
  return { fetchedAt: value.fetchedAt, models }
}

export interface LoadCatalogResult {
  specs: ModelSpec[]
  status: CatalogStatus
  snapshot: CatalogSnapshot | null
}

/**
 * Orca 插件 storage 单个值上限 256 KiB（超了会报 `value exceeds 262144 bytes`）。
 * models.dev 全量快照约 2.4 MB，所以超过预算时拆成多个块，块键为 `<catalog.cache.v1>.chunk.<i>`，
 * 主键 `catalog.cache.v1` 存一个 chunked manifest。小快照（测试/精简目录）仍直接存单个对象。
 */
export const CATALOG_STORAGE_BUDGET_BYTES = 200_000
const CHUNK_KEY_PREFIX = `${STORAGE_KEYS.catalogCache}.chunk.`

export interface CatalogCacheManifest {
  chunked: true
  fetchedAt: string
  chunkCount: number
}

export function catalogChunkKey(index: number): string {
  return `${CHUNK_KEY_PREFIX}${index}`
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/** 按 UTF-8 字节预算把字符串切成块（不会把多字节字符切坏，因为按 JS 字符遍历后再测字节）。 */
export function splitByUtf8Bytes(text: string, maxBytes: number): string[] {
  const chunks: string[] = []
  let current = ''
  let currentBytes = 0
  for (const ch of text) {
    const size = utf8Bytes(ch)
    if (current && currentBytes + size > maxBytes) {
      chunks.push(current)
      current = ''
      currentBytes = 0
    }
    current += ch
    currentBytes += size
  }
  if (current) chunks.push(current)
  return chunks
}

/** 写 catalog 缓存（自动分块）。写失败由调用方决定是否忽略。 */
export async function writeCatalogCache(kv: KVStore, snapshot: CatalogSnapshot): Promise<void> {
  const serialized = JSON.stringify(snapshot)
  if (utf8Bytes(serialized) <= CATALOG_STORAGE_BUDGET_BYTES) {
    await kv.set(STORAGE_KEYS.catalogCache, snapshot)
    return
  }
  const chunks = splitByUtf8Bytes(serialized, CATALOG_STORAGE_BUDGET_BYTES)
  for (let i = 0; i < chunks.length; i++) {
    await kv.set(catalogChunkKey(i), chunks[i])
  }
  const manifest: CatalogCacheManifest = {
    chunked: true,
    fetchedAt: snapshot.fetchedAt,
    chunkCount: chunks.length
  }
  // manifest 最后写：写一半失败时不会留下指向缺失块的 manifest
  await kv.set(STORAGE_KEYS.catalogCache, manifest)
}

/** 读 catalog 缓存：兼容单对象快照与分块 manifest；损坏/缺块返回 null。 */
export async function readCatalogCache(kv: KVStore): Promise<CatalogSnapshot | null> {
  const raw = await kv.get(STORAGE_KEYS.catalogCache)
  if (!isRecord(raw)) return null
  if (raw.chunked === true) {
    const chunkCount = raw.chunkCount
    if (typeof chunkCount !== 'number' || !Number.isInteger(chunkCount) || chunkCount < 1) return null
    try {
      let serialized = ''
      for (let i = 0; i < chunkCount; i++) {
        const chunk = await kv.get(catalogChunkKey(i))
        if (typeof chunk !== 'string') return null
        serialized += chunk
      }
      return readCatalogSnapshot(JSON.parse(serialized))
    } catch {
      return null
    }
  }
  return readCatalogSnapshot(raw)
}

/**
 * 启动时调用：总是尝试拉取 models.dev（启动即刷新）；失败则回退本地缓存并在 status 里标 offline。
 * 缓存也没有 → origin='empty'，面板提示目录为空。
 */
export async function loadCatalog(opts: {
  kv: KVStore
  fetchImpl: FetchLike
  timeoutMs?: number
  now?: () => number
}): Promise<LoadCatalogResult> {
  const { kv, fetchImpl, timeoutMs = CATALOG_TIMEOUT_MS, now = Date.now } = opts
  const cached = await readCatalogCache(kv)

  try {
    const raw = await fetchJsonWithTimeout(fetchImpl, ENDPOINTS.catalog, timeoutMs)
    const specs = parseCatalog(raw)
    if (specs.length === 0) throw new Error('catalog 内容为空或格式不对')
    const snapshot: CatalogSnapshot = { fetchedAt: new Date(now()).toISOString(), models: specs }
    try {
      await writeCatalogCache(kv, snapshot)
    } catch {
      // 缓存写失败（例如超出 storage 配额）不影响本次拉到的目录结果
    }
    const fetchedAt = snapshot.fetchedAt
    return {
      specs,
      snapshot,
      status: { origin: 'remote', offline: false, fetchedAt, cacheDate: isoDate(fetchedAt), error: null }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (cached && cached.models.length > 0) {
      return {
        specs: cached.models,
        snapshot: cached,
        status: {
          origin: 'cache',
          offline: true,
          fetchedAt: cached.fetchedAt,
          cacheDate: isoDate(cached.fetchedAt),
          error: message
        }
      }
    }
    return {
      specs: [],
      snapshot: null,
      status: { origin: 'empty', offline: true, fetchedAt: null, cacheDate: null, error: message }
    }
  }
}
