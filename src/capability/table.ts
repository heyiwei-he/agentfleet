// 模块 A：评分表的「生效分数」解析与 FleetState 里的 ModelView 组装。
// 优先级：用户覆盖 > GitHub 最新版 > 仓库内置版 > 同系列最低分估算。

import { QUOTA_WEIGHT_RANGE } from '../../contracts/constants'
import type { ModelScore, ModelSpec, ModelView, ScoreOrigin } from '../../contracts/types'
import { estimateScores } from './estimate'

export interface TableContext {
  /** 当前生效评分表来源（github 拉取成功 / 内置版兜底） */
  tableOrigin: 'github' | 'builtin'
  /** 当前生效评分表的模型分数（gb 或内置版） */
  tableModels: Record<string, ModelScore>
  /** 用户覆盖层（storage: scores.overrides.v1） */
  overrides: Record<string, ModelScore>
  /** 用户额度权重（storage: quota.weights.v1，只存非默认值） */
  quotaWeights: Record<string, number>
  /** catalog 规格表：modelId → ModelSpec */
  specs: Map<string, ModelSpec>
  /** 已连接 Agent 的绑定反查：modelId → agentKind 列表（去重） */
  bindingsByModel: Map<string, string[]>
}

export interface ResolvedScore {
  scores: ModelScore
  baseScores: ModelScore | null
  scoreOrigin: ScoreOrigin
  estimated: boolean
  estimatedFrom: string[]
  hasOverride: boolean
}

/** 按优先级解析某模型的生效四维分。 */
export function resolveModelScore(modelId: string, ctx: TableContext): ResolvedScore {
  const specOf = (id: string): ModelSpec | null | undefined => ctx.specs.get(id)
  const table = ctx.tableModels[modelId]
  const override = ctx.overrides[modelId]

  if (table) {
    const base: ModelScore = { ...table }
    if (override) {
      return {
        scores: { ...override },
        baseScores: base,
        scoreOrigin: 'override',
        estimated: false,
        estimatedFrom: [],
        hasOverride: true
      }
    }
    return {
      scores: base,
      baseScores: base,
      scoreOrigin: ctx.tableOrigin,
      estimated: false,
      estimatedFrom: [],
      hasOverride: false
    }
  }

  // 不在评分表里 → 估算
  const est = estimateScores(modelId, specOf(modelId), ctx.tableModels, specOf)
  if (override) {
    return {
      scores: { ...override },
      baseScores: null,
      scoreOrigin: 'override',
      estimated: true,
      estimatedFrom: est.estimatedFrom,
      hasOverride: true
    }
  }
  return {
    scores: est.scores,
    baseScores: null,
    scoreOrigin: 'estimate',
    estimated: true,
    estimatedFrom: est.estimatedFrom,
    hasOverride: false
  }
}

function clampQuota(weight: number): number {
  if (typeof weight !== 'number' || !Number.isFinite(weight)) return QUOTA_WEIGHT_RANGE.default
  return Math.min(QUOTA_WEIGHT_RANGE.max, Math.max(QUOTA_WEIGHT_RANGE.min, weight))
}

/** 组装一行 ModelView。 */
export function buildModelView(modelId: string, ctx: TableContext): ModelView {
  const spec = ctx.specs.get(modelId) ?? null
  const resolved = resolveModelScore(modelId, ctx)
  const hasQuota = Object.prototype.hasOwnProperty.call(ctx.quotaWeights, modelId)
  const rawQuota = ctx.quotaWeights[modelId]
  const quotaWeight = hasQuota ? clampQuota(rawQuota) : QUOTA_WEIGHT_RANGE.default

  return {
    modelId,
    name: spec?.name ?? modelId,
    providerId: spec?.providerId ?? modelId.split('/')[0],
    providerName: spec?.providerName ?? spec?.providerId ?? modelId.split('/')[0],
    family: spec?.family ?? null,
    spec,
    scores: resolved.scores,
    baseScores: resolved.baseScores,
    scoreOrigin: resolved.scoreOrigin,
    estimated: resolved.estimated,
    estimatedFrom: resolved.estimatedFrom,
    hasOverride: resolved.hasOverride,
    quotaWeight,
    quotaWeightIsDefault: !hasQuota,
    agentKinds: ctx.bindingsByModel.get(modelId) ?? []
  }
}

/** 已连接 Agent 的绑定里出现的 modelId（去重、升序）。 */
export function boundModelIds(bindings: Record<string, string>): string[] {
  const set = new Set<string>()
  for (const kind of Object.keys(bindings)) {
    const id = bindings[kind]
    if (id) set.add(id)
  }
  return [...set].sort()
}

/** 模型列表区（已绑定模型）与可选目录（评分表 ∪ 已绑定），都按 modelId 升序。 */
export function buildViews(
  ctx: TableContext,
  bindings: Record<string, string>
): { models: ModelView[]; catalog: ModelView[] } {
  const bound = boundModelIds(bindings)
  const allIds = new Set<string>(Object.keys(ctx.tableModels))
  for (const id of bound) allIds.add(id)
  const catalogIds = [...allIds].sort()
  return {
    models: bound.map((id) => buildModelView(id, ctx)),
    catalog: catalogIds.map((id) => buildModelView(id, ctx))
  }
}
