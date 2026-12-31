// AgentFleet worker（trusted-worker）：唯一能联网和调用 Orca host 的地方。
// 职责：拉 models.dev 目录与 GitHub 评分表（失败回退缓存/内置版）、读已连接 Agent、
// 合并用户覆盖层/额度权重/主锁定/Agent→模型绑定、调用分工引擎、一键派活（agent.launch）。
// 面板只通过 contracts/protocol.ts 声明过的 fleet.* 请求与 fleet.changed 事件通信。

import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { QUOTA_WEIGHT_RANGE, SCORE_RANGE, SETTINGS_KEYS, STORAGE_KEYS } from '../contracts/constants'
import type { AssignmentCandidate, AssignmentResult } from '../contracts/assignment'
import type { DispatchError, DispatchResult } from '../contracts/protocol'
import { buildDispatchPrompt } from '../contracts/prompt'
import type {
  CatalogStatus,
  ConnectedAgent,
  Difficulty,
  FleetState,
  ModelScore,
  ModelSpec,
  ScoresFile,
  ScoresStatus
} from '../contracts/types'
import { loadCcSwitchInfo } from './capability/ccswitch'
import type { FleetStateWithCcSwitch } from './capability/ccswitch'
import { BUILTIN_SCORES } from './capability/builtin-scores'
import { loadCatalog } from './capability/catalog'
import { isLaunchableAgentKind, normalizeModelId, resolveEffectiveBindings } from './capability/defaults'
import { defaultFetch } from './capability/io'
import type { FetchLike, KVStore } from './capability/io'
import { isScoreValue, isValidScore, loadScores } from './capability/scores'
import { buildModelView, buildViews } from './capability/table'
import type { TableContext } from './capability/table'
import { recommend as recommendAssignment } from './engine/recommend'

interface CodedError extends Error {
  code: string
}

function codedError(code: string, message: string): CodedError {
  const err = new Error(message) as CodedError
  err.code = code
  return err
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isDifficulty(v: unknown): v is Difficulty {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5
}

export default function activate(orca: OrcaWorkerApi): void {
  // ---- 适配：orca.storage → KVStore；全局 fetch → FetchLike（测试里可被 globalThis.fetch 桩替换）----
  const kv: KVStore = {
    get: async (key) => (await orca.storage.get(key)) as unknown,
    set: async (key, value) => {
      await orca.storage.set(key, value as JsonValue)
    }
  }

  let catalogState: { specs: ModelSpec[]; status: CatalogStatus } | null = null
  let scoresState: { file: ScoresFile; status: ScoresStatus } | null = null
  let scoresUrl: string | null = null

  async function readScoresUrl(): Promise<string | null> {
    const raw = (await orca.settings.get(SETTINGS_KEYS.scoresUrl)) as unknown
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null
  }

  /** 首次请求时加载（拉 catalog / scores，失败回退缓存或内置版）；force 指定强制重拉。 */
  async function ensureLoaded(force?: { catalog?: boolean; scores?: boolean }): Promise<void> {
    const tasks: Promise<void>[] = []
    if (!catalogState || force?.catalog) {
      const fetchImpl: FetchLike = defaultFetch()
      tasks.push(
        loadCatalog({ kv, fetchImpl }).then((r) => {
          catalogState = { specs: r.specs, status: r.status }
        })
      )
    }
    if (!scoresState || force?.scores) {
      const fetchImpl: FetchLike = defaultFetch()
      tasks.push(
        (async () => {
          scoresUrl = await readScoresUrl()
          const r = await loadScores({ kv, fetchImpl, scoresUrl, builtin: BUILTIN_SCORES })
          scoresState = { file: r.file, status: r.status }
        })()
      )
    }
    await Promise.all(tasks)
  }

  async function readOverrides(): Promise<Record<string, ModelScore>> {
    const raw = await orca.storage.get(STORAGE_KEYS.overrides)
    const out: Record<string, ModelScore> = {}
    if (!isRecord(raw)) return out
    for (const id of Object.keys(raw)) {
      const v = raw[id]
      if (isValidScore(v)) {
        out[id] = { reasoning: v.reasoning, coding: v.coding, speed: v.speed, costTier: v.costTier }
      }
    }
    return out
  }

  async function readQuotaWeights(): Promise<Record<string, number>> {
    const raw = await orca.storage.get(STORAGE_KEYS.quotaWeights)
    const out: Record<string, number> = {}
    if (!isRecord(raw)) return out
    for (const id of Object.keys(raw)) {
      const v = raw[id]
      if (
        typeof v === 'number' &&
        Number.isFinite(v) &&
        v >= QUOTA_WEIGHT_RANGE.min &&
        v <= QUOTA_WEIGHT_RANGE.max
      ) {
        out[id] = v
      }
    }
    return out
  }

  async function readStoredBindings(): Promise<Record<string, string>> {
    const raw = await orca.storage.get(STORAGE_KEYS.agentBindings)
    const out: Record<string, string> = {}
    if (!isRecord(raw)) return out
    for (const kind of Object.keys(raw)) {
      const v = raw[kind]
      if (typeof v === 'string') out[kind] = v
    }
    return out
  }

  async function readLockedPrimary(): Promise<string | null> {
    const raw = await orca.storage.get(STORAGE_KEYS.lockedPrimary)
    return typeof raw === 'string' && raw.trim() ? raw : null
  }

  /** 读当前聚焦工作区与已连接 Agent；workspaceIdOverride 仅当调用方显式指定时使用。 */
  async function readWorkspaceAndAgents(
    workspaceIdOverride?: string
  ): Promise<{ workspaceId: string | null; agents: ConnectedAgent[] }> {
    let workspaceId: string | null = workspaceIdOverride ?? null
    if (!workspaceId) {
      try {
        const ctx = await orca.host.call('workspace.readContext', undefined)
        workspaceId = ctx && typeof ctx.workspaceId === 'string' && ctx.workspaceId ? ctx.workspaceId : null
      } catch {
        workspaceId = null
      }
    }

    type AgentRow = {
      terminalId: string | null
      title: string | null
      agent: string | null
      state: 'working' | 'blocked' | 'waiting' | 'done'
      stateStartedAt: number
      sessionId?: string | null
      task?: { title: string } | null
    }
    let rawAgents: AgentRow[] = []
    try {
      const res = workspaceId
        ? await orca.host.call('agents.list', { workspaceId })
        : await orca.host.call('agents.list', undefined)
      rawAgents = res.agents
    } catch (err) {
      if (workspaceId && workspaceIdOverride) {
        // 调用方指定的 workspaceId 可能已失效：退回当前聚焦工作区
        const res = await orca.host.call('agents.list', undefined)
        rawAgents = res.agents
        workspaceId = null
        try {
          const ctx = await orca.host.call('workspace.readContext', undefined)
          workspaceId = ctx && typeof ctx.workspaceId === 'string' && ctx.workspaceId ? ctx.workspaceId : null
        } catch {
          workspaceId = null
        }
      } else {
        throw err
      }
    }

    const agents: ConnectedAgent[] = rawAgents.map((a) => ({
      terminalId: a.terminalId ?? null,
      title: a.title ?? null,
      agentKind: a.agent ?? null,
      state: a.state,
      stateStartedAt: typeof a.stateStartedAt === 'number' ? a.stateStartedAt : 0,
      sessionId: a.sessionId ?? null,
      taskTitle: a.task && typeof a.task.title === 'string' ? a.task.title : null
    }))
    return { workspaceId, agents }
  }

  interface BuiltState {
    state: FleetState
    ctx: TableContext
    effectiveBindings: Record<string, string>
  }

  /** 组装完整 FleetState：本次请求实时读 host 与 storage，不缓存用户数据。 */
  async function buildState(workspaceIdOverride?: string): Promise<BuiltState> {
    await ensureLoaded()
    if (!catalogState || !scoresState) throw codedError('internal', '数据尚未加载完成')

    const [overrides, quotaWeights, storedBindings, lockedPrimaryModelId, ws] = await Promise.all([
      readOverrides(),
      readQuotaWeights(),
      readStoredBindings(),
      readLockedPrimary(),
      readWorkspaceAndAgents(workspaceIdOverride)
    ])

    const specs = new Map<string, ModelSpec>()
    for (const spec of catalogState.specs) specs.set(spec.modelId, spec)

    const tableModels = scoresState.file.models
    const connectedKinds: string[] = []
    for (const a of ws.agents) {
      if (a.agentKind && !connectedKinds.includes(a.agentKind)) connectedKinds.push(a.agentKind)
    }
    const effectiveBindings = resolveEffectiveBindings(storedBindings, connectedKinds)
    // 候选来源：本机 CC Switch 里用户实际配置的模型（只读，不含密钥）；与冻结契约 FleetState 的
    // 向后兼容扩展字段 ccSwitch 一起返回，面板据此给每个 Agent 的「所用模型」下拉列真实候选项。
    const ccSwitch = await loadCcSwitchInfo(connectedKinds)

    const bindingsByModel = new Map<string, string[]>()
    for (const kind of Object.keys(effectiveBindings).sort()) {
      const modelId = effectiveBindings[kind]
      if (!modelId) continue
      const list = bindingsByModel.get(modelId) ?? []
      if (!list.includes(kind)) list.push(kind)
      bindingsByModel.set(modelId, list)
    }

    const ctx: TableContext = {
      tableOrigin: scoresState.status.origin,
      tableModels,
      overrides,
      quotaWeights,
      specs,
      bindingsByModel
    }
    const { models, catalog } = buildViews(ctx, effectiveBindings)

    const state: FleetStateWithCcSwitch = {
      generatedAt: Date.now(),
      workspaceId: ws.workspaceId,
      agents: ws.agents,
      agentBindings: effectiveBindings,
      models,
      catalog,
      overrides,
      quotaWeights,
      lockedPrimaryModelId,
      scoresStatus: scoresState.status,
      catalogStatus: catalogState.status,
      scoresUrl,
      ccSwitch
    }
    return { state, ctx, effectiveBindings }
  }

  function postChanged(state: FleetState): void {
    try {
      orca.panels.post('fleet.changed', { state })
    } catch {
      // 推送失败不影响请求返回；面板下次 getState 会拿到最新状态
    }
  }

  /** 候选池：每个「已连接且已绑定模型」的 Agent 一条；同 modelId 只留一条（terminalId 非空优先，再按 agentKind 字典序）。 */
  function buildCandidates(built: BuiltState): AssignmentCandidate[] {
    const { state, ctx, effectiveBindings } = built
    const rows: { agent: ConnectedAgent; agentKind: string; modelId: string }[] = []
    for (const agent of state.agents) {
      const kind = agent.agentKind
      if (!kind) continue
      const modelId = effectiveBindings[kind]
      if (!modelId) continue
      rows.push({ agent, agentKind: kind, modelId })
    }
    rows.sort((a, b) => {
      const at = a.agent.terminalId ? 0 : 1
      const bt = b.agent.terminalId ? 0 : 1
      if (at !== bt) return at - bt
      if (a.agentKind !== b.agentKind) return a.agentKind < b.agentKind ? -1 : 1
      return (a.agent.terminalId ?? '') < (b.agent.terminalId ?? '') ? -1 : 1
    })

    const seen = new Set<string>()
    const candidates: AssignmentCandidate[] = []
    for (const row of rows) {
      if (seen.has(row.modelId)) continue
      seen.add(row.modelId)
      const view = buildModelView(row.modelId, ctx)
      candidates.push({
        modelId: view.modelId,
        name: view.name,
        providerId: view.providerId,
        providerName: view.providerName,
        scores: { ...view.scores },
        estimated: view.estimated,
        quotaWeight: view.quotaWeight,
        agentKind: row.agentKind,
        terminalId: row.agent.terminalId,
        agentTitle: row.agent.title
      })
    }
    return candidates
  }

  // ============================ 请求处理 ============================

  orca.panels.handle('fleet.getState', async (input) => {
    if (input && input.refresh === true) await ensureLoaded({ catalog: true, scores: true })
    const built = await buildState(input && typeof input.workspaceId === 'string' ? input.workspaceId : undefined)
    return built.state
  })

  orca.panels.handle('fleet.refreshScores', async () => {
    await ensureLoaded({ scores: true })
    const built = await buildState()
    postChanged(built.state)
    return built.state
  })

  orca.panels.handle('fleet.refreshCatalog', async () => {
    await ensureLoaded({ catalog: true })
    const built = await buildState()
    postChanged(built.state)
    return built.state
  })

  orca.panels.handle('fleet.setQuotaWeight', async ({ modelId, weight }) => {
    if (typeof modelId !== 'string' || !modelId) throw codedError('invalid_input', 'modelId 不能为空')
    if (weight !== null) {
      if (
        typeof weight !== 'number' ||
        !Number.isFinite(weight) ||
        weight < QUOTA_WEIGHT_RANGE.min ||
        weight > QUOTA_WEIGHT_RANGE.max
      ) {
        throw codedError('invalid_input', `额度权重必须是 ${QUOTA_WEIGHT_RANGE.min}–${QUOTA_WEIGHT_RANGE.max} 的数字或 null`)
      }
    }
    const map = await readQuotaWeights()
    if (weight === null || weight === QUOTA_WEIGHT_RANGE.default) {
      delete map[modelId]
    } else {
      map[modelId] = weight
    }
    await kv.set(STORAGE_KEYS.quotaWeights, map as unknown as JsonValue)
    const built = await buildState()
    postChanged(built.state)
    return built.state
  })

  orca.panels.handle('fleet.setOverride', async ({ modelId, scores }) => {
    if (typeof modelId !== 'string' || !modelId) throw codedError('invalid_input', 'modelId 不能为空')
    if (
      !isRecord(scores) ||
      !isScoreValue(scores.reasoning) ||
      !isScoreValue(scores.coding) ||
      !isScoreValue(scores.speed) ||
      !isScoreValue(scores.costTier)
    ) {
      throw codedError('invalid_input', `四维分必须是 ${SCORE_RANGE.min}–${SCORE_RANGE.max} 的整数`)
    }
    const map = await readOverrides()
    map[modelId] = {
      reasoning: scores.reasoning,
      coding: scores.coding,
      speed: scores.speed,
      costTier: scores.costTier
    }
    await kv.set(STORAGE_KEYS.overrides, map as unknown as JsonValue)
    const built = await buildState()
    postChanged(built.state)
    return built.state
  })

  orca.panels.handle('fleet.clearOverride', async ({ modelId }) => {
    if (typeof modelId !== 'string' || !modelId) throw codedError('invalid_input', 'modelId 不能为空')
    const map = await readOverrides()
    if (Object.prototype.hasOwnProperty.call(map, modelId)) {
      delete map[modelId]
      await kv.set(STORAGE_KEYS.overrides, map as unknown as JsonValue)
    }
    const built = await buildState()
    postChanged(built.state)
    return built.state
  })

  orca.panels.handle('fleet.setLockedPrimary', async ({ modelId }) => {
    if (modelId !== null && (typeof modelId !== 'string' || !modelId)) {
      throw codedError('invalid_input', 'modelId 必须是非空字符串或 null')
    }
    if (modelId === null) {
      await kv.set(STORAGE_KEYS.lockedPrimary, null)
    } else {
      await kv.set(STORAGE_KEYS.lockedPrimary, modelId)
    }
    const built = await buildState()
    postChanged(built.state)
    return built.state
  })

  orca.panels.handle('fleet.setAgentBinding', async ({ agentKind, modelId }) => {
    if (typeof agentKind !== 'string' || !agentKind) throw codedError('invalid_input', 'agentKind 不能为空')
    if (modelId !== null && (typeof modelId !== 'string' || !modelId)) {
      throw codedError('invalid_input', 'modelId 必须是非空字符串或 null')
    }
    const normalized = modelId === null ? null : normalizeModelId(modelId)
    if (modelId !== null && !normalized) {
      throw codedError('invalid_input', 'modelId 需形如 provider/model（例如 openai/gpt-6.1-sol），且不能包含空格')
    }
    const map = await readStoredBindings()
    // 存 '' 表示用户显式选了「未绑定」；只有用户显式选择的非空绑定才会进候选池
    map[agentKind] = normalized === null ? '' : normalized
    await kv.set(STORAGE_KEYS.agentBindings, map as unknown as JsonValue)
    const built = await buildState()
    postChanged(built.state)
    return built.state
  })

  orca.panels.handle('fleet.recommend', async (input) => {
    const goal = input && typeof input.goal === 'string' ? input.goal.trim() : ''
    if (!goal) throw codedError('invalid_input', '请先输入目标')
    const difficulty = input ? input.difficulty : undefined
    if (!isDifficulty(difficulty)) throw codedError('invalid_input', '任务难度必须是 1–5 的整数')
    const built = await buildState()
    return recommendAssignment({
      goal,
      difficulty,
      lockedPrimaryModelId: built.state.lockedPrimaryModelId,
      candidates: buildCandidates(built)
    })
  })

  orca.panels.handle('fleet.dispatch', async (input) => {
    const goal = input && typeof input.goal === 'string' ? input.goal.trim() : ''
    if (!goal) throw codedError('invalid_input', '请先输入目标')
    const difficulty = input ? input.difficulty : undefined
    if (!isDifficulty(difficulty)) throw codedError('invalid_input', '任务难度必须是 1–5 的整数')
    const result: AssignmentResult | null = input && input.result ? input.result : null
    if (!result || !isRecord(result)) throw codedError('invalid_input', '缺少分工推荐结果，请先生成分工')

    const prompt = buildDispatchPrompt({ goal, difficulty, result })
    const primary = result.primary
    const primaryModelId = primary && typeof primary.modelId === 'string' ? primary.modelId : null
    const primaryKindRaw = primary && typeof primary.agentKind === 'string' && primary.agentKind ? primary.agentKind : null
    const fail = (error: DispatchError): DispatchResult => ({
      ok: false,
      terminalId: null,
      primaryModelId,
      primaryAgent: primaryKindRaw,
      prompt,
      error,
      dispatchedAt: Date.now()
    })

    if (!primary || !primaryModelId) {
      return fail({
        code: 'no_primary_agent',
        message: '推荐结果里没有主模型',
        retryable: false,
        retryAfterMs: null,
        hint: '请先点「生成分工」得到有效推荐后再派活；推荐结果已保留'
      })
    }
    if (!primaryKindRaw) {
      return fail({
        code: 'no_primary_agent',
        message: `主模型 ${primary.name} 没有绑定 Agent`,
        retryable: false,
        retryAfterMs: null,
        hint: '主模型没有绑定任何 Agent，无法派活；请在下方为已连接的 Agent 选择模型后重新生成分工'
      })
    }

    const built = await buildState()
    const live = built.state.agents.find((a) => a.agentKind === primaryKindRaw)
    if (!live) {
      return fail({
        code: 'no_primary_agent',
        message: `主模型绑定的 Agent（${primaryKindRaw}）当前不在已连接列表里`,
        retryable: false,
        retryAfterMs: null,
        hint: `主模型 ${primary.name} 绑定的 Agent（${primaryKindRaw}）当前不在线，请确认它已启动后重试；推荐结果已保留`
      })
    }
    if (!isLaunchableAgentKind(primaryKindRaw)) {
      return fail({
        code: 'no_primary_agent',
        message: `Orca 不支持派活给 Agent 类型 ${primaryKindRaw}`,
        retryable: false,
        retryAfterMs: null,
        hint: `Agent 类型 ${primaryKindRaw} 不在 Orca 可启动列表里，请换绑其他 Agent；推荐结果已保留`
      })
    }
    const workspaceId = built.state.workspaceId
    if (!workspaceId) {
      return fail({
        code: 'no_workspace',
        message: '没有聚焦的 Orca 工作区',
        retryable: false,
        retryAfterMs: null,
        hint: '当前没有聚焦的 Orca 工作区，请先打开一个工作区再派活；推荐结果已保留'
      })
    }

    try {
      const res = await orca.host.call('agent.launch', { workspaceId, agent: primaryKindRaw, prompt })
      return {
        ok: true,
        terminalId: res.terminalId,
        primaryModelId,
        primaryAgent: primaryKindRaw,
        prompt,
        error: null,
        dispatchedAt: Date.now()
      }
    } catch (err) {
      const e = err as { code?: string; message?: string; retryable?: boolean; retryAfterMs?: number }
      const code = typeof e?.code === 'string' && e.code ? e.code : 'action_failed'
      const message = typeof e?.message === 'string' && e.message ? e.message : String(err)
      const retryable =
        typeof e?.retryable === 'boolean' ? e.retryable : ['rate_limited', 'unavailable', 'timeout'].includes(code)
      const retryAfterMs = typeof e?.retryAfterMs === 'number' ? e.retryAfterMs : null
      let hint = `派活失败（${message}），推荐结果已保留，可稍后重试`
      if (code === 'rate_limited') {
        hint = '请求被限流（429），请稍后重试；不会自动换模型重发'
      } else if (code === 'unavailable') {
        hint = 'Agent 当前不可用或未就绪，请确认它在线后重试；不会自动换模型重发'
      } else if (code === 'timeout') {
        hint = '派活超时，请稍后重试；不会自动换模型重发'
      } else if (code === 'capability_denied' || code === 'consent_required' || code === 'not_permitted') {
        hint = `Orca 拒绝了派活权限（${code}），请检查插件权限里是否允许 agent:launch；推荐结果已保留`
      }
      return fail({ code, message, retryable, retryAfterMs, hint })
    }
  })
}
