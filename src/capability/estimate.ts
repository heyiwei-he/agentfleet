// 模块 A：未知模型（不在评分表里）的估算分。
// 规则（冻结契约）：优先取「同系列」已知模型四维各自最低分；完全没有同系列时取全表四维最低分；
// 结果必须带 estimated=true 和 estimatedFrom（用到了哪些已知模型）。

import type { ModelScore, ModelSpec } from '../../contracts/types'

/** 从 modelId 推导系列名：取 modelKey 里第一个含数字的段之前的段（小写）。 */
export function deriveFamily(modelId: string): string {
  const slash = modelId.indexOf('/')
  const key = (slash >= 0 ? modelId.slice(slash + 1) : modelId).toLowerCase()
  const cleaned = key.replace(/[:@].*$/, '')
  const tokens = cleaned.split(/[-_/]/).filter((t) => t.length > 0)
  const prefix: string[] = []
  for (const token of tokens) {
    if (/[0-9]/.test(token)) break
    prefix.push(token)
  }
  if (prefix.length > 0) return prefix.join('-')
  return tokens[0] ?? cleaned
}

/** 某个 modelId 的系列键：catalog 的 family 优先，否则从 modelId 推导。 */
export function familyOf(modelId: string, spec: ModelSpec | null | undefined): string {
  if (spec && spec.family && spec.family.trim()) return spec.family.trim().toLowerCase()
  return deriveFamily(modelId)
}

export interface EstimateResult {
  scores: ModelScore
  /** true = 用到了同系列已知模型；false = 退回全表最低分 */
  fromSameSeries: boolean
  /** 用到的已知模型 id（升序） */
  estimatedFrom: string[]
}

function minScores(entries: [string, ModelScore][]): ModelScore {
  const out: ModelScore = { reasoning: Infinity, coding: Infinity, speed: Infinity, costTier: Infinity }
  for (const [, s] of entries) {
    out.reasoning = Math.min(out.reasoning, s.reasoning)
    out.coding = Math.min(out.coding, s.coding)
    out.speed = Math.min(out.speed, s.speed)
    out.costTier = Math.min(out.costTier, s.costTier)
  }
  return out
}

/**
 * 估算未知模型的四维分。
 * @param modelId 要估算的模型
 * @param spec 该模型的 catalog 规格（可空）
 * @param tableModels 当前生效评分表（github 或内置版）的 models
 * @param specOf 查任意已知模型 catalog 规格的函数（可空 → 用 deriveFamily）
 */
export function estimateScores(
  modelId: string,
  spec: ModelSpec | null | undefined,
  tableModels: Record<string, ModelScore>,
  specOf?: (id: string) => ModelSpec | null | undefined
): EstimateResult {
  const family = familyOf(modelId, spec)
  const allEntries = Object.entries(tableModels)
  if (allEntries.length === 0) {
    return { scores: { reasoning: 1, coding: 1, speed: 1, costTier: 1 }, fromSameSeries: false, estimatedFrom: [] }
  }
  const sameSeries = allEntries.filter(([id]) => familyOf(id, specOf ? specOf(id) : null) === family)
  const used = sameSeries.length > 0 ? sameSeries : allEntries
  const ids = used.map(([id]) => id).sort()
  return { scores: minScores(used), fromSameSeries: sameSeries.length > 0, estimatedFrom: ids }
}
