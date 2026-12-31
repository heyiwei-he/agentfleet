// 测试/check 共用的 FleetState 与 AssignmentResult 夹具（不参与插件运行时）。
import type { AssignmentResult } from '../../contracts/assignment'
import type { CatalogStatus, ConnectedAgent, FleetState, ModelScore, ModelView, ScoresStatus } from '../../contracts/types'
import { BUILTIN_SCORES } from '../capability/builtin-scores'

export const MODEL_NAMES: Record<string, string> = {
  'anthropic/claude-opus-5-6': 'Claude Opus 5.6',
  'anthropic/claude-sonnet-5-6': 'Claude Sonnet 5.6',
  'deepseek/deepseek-v4-flash': 'DeepSeek V4 Flash',
  'openai/gpt-5.4-mini': 'GPT-5.4 mini'
}

export function scoreOf(modelId: string): ModelScore {
  const s = BUILTIN_SCORES.models[modelId]
  return s ? { ...s } : { reasoning: 5, coding: 5, speed: 5, costTier: 5 }
}

export function makeModelView(
  modelId: string,
  opts: { quotaWeight?: number; estimated?: boolean; agentKinds?: string[]; hasOverride?: boolean; scores?: ModelScore } = {}
): ModelView {
  const base = scoreOf(modelId)
  const providerId = modelId.split('/')[0]
  return {
    modelId,
    name: MODEL_NAMES[modelId] ?? modelId,
    providerId,
    providerName: providerId,
    family: null,
    spec: null,
    scores: opts.scores ?? base,
    baseScores: opts.estimated ? null : base,
    scoreOrigin: opts.hasOverride ? 'override' : opts.estimated ? 'estimate' : 'builtin',
    estimated: Boolean(opts.estimated),
    estimatedFrom: opts.estimated ? ['anthropic/claude-haiku-5-5'] : [],
    hasOverride: Boolean(opts.hasOverride),
    quotaWeight: opts.quotaWeight ?? 100,
    quotaWeightIsDefault: opts.quotaWeight === undefined,
    agentKinds: opts.agentKinds ?? []
  }
}

export const BUILTIN_SCORES_STATUS: ScoresStatus = {
  origin: 'builtin',
  offline: true,
  fetchedAt: null,
  updatedAt: BUILTIN_SCORES.updatedAt,
  error: null
}

export const REMOTE_CATALOG_STATUS: CatalogStatus = {
  origin: 'remote',
  offline: false,
  fetchedAt: '2026-12-31T02:00:00.000Z',
  cacheDate: '2026-12-31',
  error: null
}

export const CACHE_CATALOG_STATUS: CatalogStatus = {
  origin: 'cache',
  offline: true,
  fetchedAt: '2026-12-30T02:00:00.000Z',
  cacheDate: '2026-12-30',
  error: 'fetch failed'
}

export function claudeAgent(overrides: Partial<ConnectedAgent> = {}): ConnectedAgent {
  return {
    terminalId: 'term-claude',
    title: 'Claude 面板',
    agentKind: 'claude',
    state: 'working',
    stateStartedAt: 1767000000000,
    sessionId: 'sess-1',
    taskTitle: null,
    ...overrides
  }
}

/** 没有任何已连接 Agent 的初始状态。 */
export function emptyState(overrides: Partial<FleetState> = {}): FleetState {
  return {
    generatedAt: 1767150000000,
    workspaceId: 'ws-1',
    agents: [],
    agentBindings: {},
    models: [],
    catalog: Object.keys(BUILTIN_SCORES.models).map((id) => makeModelView(id)),
    overrides: {},
    quotaWeights: {},
    lockedPrimaryModelId: null,
    scoresStatus: BUILTIN_SCORES_STATUS,
    catalogStatus: REMOTE_CATALOG_STATUS,
    scoresUrl: null,
    ...overrides
  }
}

/** 三个已连接 Agent（claude/codex/gemini）各绑定一个模型的就绪状态。 */
export function readyState(overrides: Partial<FleetState> = {}): FleetState {
  const agents: ConnectedAgent[] = [
    claudeAgent(),
    claudeAgent({ terminalId: 'term-codex', title: 'Codex 面板', agentKind: 'codex', sessionId: 'sess-2' }),
    claudeAgent({ terminalId: 'term-gemini', title: 'Gemini 面板', agentKind: 'gemini', state: 'done', sessionId: 'sess-3' })
  ]
  const agentBindings: Record<string, string> = {
    claude: 'anthropic/claude-opus-5-6',
    codex: 'anthropic/claude-sonnet-5-6',
    gemini: 'deepseek/deepseek-v4-flash'
  }
  const models: ModelView[] = [
    makeModelView('anthropic/claude-opus-5-6', { agentKinds: ['claude'] }),
    makeModelView('anthropic/claude-sonnet-5-6', { agentKinds: ['codex'] }),
    makeModelView('deepseek/deepseek-v4-flash', { agentKinds: ['gemini'] })
  ]
  const catalogIds = [...new Set([...Object.keys(BUILTIN_SCORES.models), ...Object.values(agentBindings)])].sort()
  return {
    generatedAt: 1767150000000,
    workspaceId: 'ws-1',
    agents,
    agentBindings,
    models,
    catalog: catalogIds.map((id) => makeModelView(id, { agentKinds: models.find((m) => m.modelId === id)?.agentKinds })),
    overrides: {},
    quotaWeights: {},
    lockedPrimaryModelId: null,
    scoresStatus: { origin: 'github', offline: false, fetchedAt: '2026-12-31T02:00:00.000Z', updatedAt: BUILTIN_SCORES.updatedAt, error: null },
    catalogStatus: REMOTE_CATALOG_STATUS,
    scoresUrl: 'https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json',
    ...overrides
  }
}

/** 一份正常的三角色分工结果（基于 readyState 的 3 个模型）。 */
export function normalResult(): AssignmentResult {
  const p = makeModelView('anthropic/claude-opus-5-6', { agentKinds: ['claude'] })
  const w = makeModelView('deepseek/deepseek-v4-flash', { agentKinds: ['gemini'] })
  const r = makeModelView('anthropic/claude-sonnet-5-6', { agentKinds: ['codex'] })
  const base = (
    role: 'primary' | 'worker' | 'reviewer',
    m: ModelView,
    extra: { locked?: boolean; sharedWith?: ('primary' | 'worker' | 'reviewer')[]; reason: string }
  ) => ({
    role,
    modelId: m.modelId,
    name: m.name,
    providerId: m.providerId,
    providerName: m.providerName,
    scores: m.scores,
    estimated: false,
    quotaWeight: 100,
    agentKind: m.agentKinds[0] ?? null,
    terminalId: m.agentKinds[0] ? `term-${m.agentKinds[0]}` : null,
    agentTitle: null,
    locked: role === 'primary' ? Boolean(extra.locked) : false,
    sharedWith: extra.sharedWith ?? [],
    reason: extra.reason
  })
  return {
    goal: '给项目加一个导出 CSV 的脚本并写测试',
    difficulty: 3,
    mode: 'normal',
    primary: base('primary', p, { reason: '推理 10 分（全池最高），负责拆解目标与最终验收' }),
    worker: base('worker', w, { reason: '编码 7 分、速度 9 分、成本档位 1，性价比 23.00（全池最高），负责实现与自测' }),
    reviewer: base('reviewer', r, { reason: '剩余模型里推理 8 分处于中档，负责复核实现与验收清单' }),
    excluded: [],
    workerIneligible: [],
    notices: [],
    summary:
      '主：Claude Opus 5.6（推理 10 分）负责拆解验收；工：DeepSeek V4 Flash（编码 7 分、成本档位 1）负责实现；审：Claude Sonnet 5.6（推理 8 分）复核',
    computedAt: 1767150000100
  }
}
