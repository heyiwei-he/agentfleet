// 模块 A：评分表（scores.json）拉取与校验 + GitHub 回退缓存 + 内置版兜底。
// GitHub 地址来自设置项 scoresUrl（settings:own），留空则只用仓库内置版。

import { STORAGE_KEYS } from '../../contracts/constants'
import type { ModelScore, ScoresFile, ScoresSnapshot, ScoresStatus } from '../../contracts/types'
import { SCORE_RANGE } from '../../contracts/constants'
import { fetchJsonWithTimeout } from './io'
import type { FetchLike, KVStore } from './io'

export const SCORES_TIMEOUT_MS = 10000

const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/
const DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function isScoreValue(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= SCORE_RANGE.min && v <= SCORE_RANGE.max
}

export function isValidScore(v: unknown): v is ModelScore {
  return (
    isRecord(v) &&
    isScoreValue(v.reasoning) &&
    isScoreValue(v.coding) &&
    isScoreValue(v.speed) &&
    isScoreValue(v.costTier) &&
    Object.keys(v).length === 4
  )
}

/** 按 contracts/scores.schema.json 的规则校验并规范化（只保留四维分字段）。返回错误信息或 null。 */
export function validateScoresFile(raw: unknown): { file: ScoresFile | null; error: string | null } {
  if (!isRecord(raw)) return { file: null, error: '评分表不是 JSON 对象' }
  for (const key of Object.keys(raw)) {
    if (key !== 'schemaVersion' && key !== 'updatedAt' && key !== 'models') {
      return { file: null, error: `评分表包含多余字段：${key}` }
    }
  }
  if (raw.schemaVersion !== 1) return { file: null, error: 'schemaVersion 必须为 1' }
  if (typeof raw.updatedAt !== 'string' || !DATE_PATTERN.test(raw.updatedAt)) {
    return { file: null, error: 'updatedAt 必须是 YYYY-MM-DD' }
  }
  if (!isRecord(raw.models)) return { file: null, error: 'models 必须是对象' }
  const ids = Object.keys(raw.models)
  if (ids.length === 0) return { file: null, error: 'models 不能为空' }
  const models: Record<string, ModelScore> = {}
  for (const id of ids) {
    if (!MODEL_ID_PATTERN.test(id)) return { file: null, error: `模型 id 不合法：${id}` }
    const score = raw.models[id]
    if (!isValidScore(score)) {
      return { file: null, error: `模型 ${id} 的四维分必须是 1–10 的整数` }
    }
    models[id] = {
      reasoning: score.reasoning,
      coding: score.coding,
      speed: score.speed,
      costTier: score.costTier
    }
  }
  return { file: { schemaVersion: 1, updatedAt: raw.updatedAt, models }, error: null }
}

/** 校验本地缓存里的 ScoresSnapshot。 */
export function readScoresSnapshot(value: unknown): ScoresSnapshot | null {
  if (!isRecord(value) || typeof value.fetchedAt !== 'string') return null
  const { file } = validateScoresFile(value.file)
  if (!file) return null
  return { fetchedAt: value.fetchedAt, file }
}

export interface LoadScoresResult {
  file: ScoresFile
  status: ScoresStatus
  snapshot: ScoresSnapshot | null
}

/**
 * 启动时调用：
 * - scoresUrl 非空：尝试拉取 GitHub raw；成功就写缓存并用最新版；
 *   失败则回退上次成功缓存（origin='github'、offline=true），没有缓存退回内置版（origin='builtin'、offline=true）。
 * - scoresUrl 为空：只用内置版（origin='builtin'、offline=true、error=null，面板标注「未配置 scoresUrl」）。
 */
export async function loadScores(opts: {
  kv: KVStore
  fetchImpl: FetchLike
  scoresUrl: string | null
  builtin: ScoresFile
  timeoutMs?: number
  now?: () => number
}): Promise<LoadScoresResult> {
  const { kv, fetchImpl, scoresUrl, builtin, timeoutMs = SCORES_TIMEOUT_MS, now = Date.now } = opts
  const url = scoresUrl && scoresUrl.trim() ? scoresUrl.trim() : null

  if (!url) {
    return {
      file: builtin,
      snapshot: null,
      status: {
        origin: 'builtin',
        offline: true,
        fetchedAt: null,
        updatedAt: builtin.updatedAt,
        error: null
      }
    }
  }

  try {
    const raw = await fetchJsonWithTimeout(fetchImpl, url, timeoutMs)
    const { file, error } = validateScoresFile(raw)
    if (!file) throw new Error(`评分表校验失败：${error}`)
    const snapshot: ScoresSnapshot = { fetchedAt: new Date(now()).toISOString(), file }
    try {
      await kv.set(STORAGE_KEYS.scoresCache, snapshot)
    } catch {
      // 缓存写失败不影响本次拉到的评分表
    }
    return {
      file,
      snapshot,
      status: {
        origin: 'github',
        offline: false,
        fetchedAt: snapshot.fetchedAt,
        updatedAt: file.updatedAt,
        error: null
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const cached = readScoresSnapshot(await kv.get(STORAGE_KEYS.scoresCache))
    if (cached) {
      return {
        file: cached.file,
        snapshot: cached,
        status: {
          origin: 'github',
          offline: true,
          fetchedAt: cached.fetchedAt,
          updatedAt: cached.file.updatedAt,
          error: message
        }
      }
    }
    return {
      file: builtin,
      snapshot: null,
      status: {
        origin: 'builtin',
        offline: true,
        fetchedAt: null,
        updatedAt: builtin.updatedAt,
        error: message
      }
    }
  }
}
