// 面板单测：用 mock host 的 requests 顶替 worker，验证渲染、生成分工、额度/评分/绑定写入、一键派活与失败保留。
import { assert, describe, hostError, mockHost, mount, test } from 'orca/testing'
import type { AssignmentResult } from '../contracts/assignment'
import type { DispatchResult } from '../contracts/protocol'
import type { FleetState } from '../contracts/types'
import * as panel from './panel'
import { emptyState, makeModelView, normalResult, readyState } from './test-support/fixtures'

type Stub = Record<string, (input?: unknown) => unknown>

async function mountPanel(initial: FleetState, extra: Stub = {}, errors: Record<string, unknown> = {}) {
  const state: { current: FleetState } = { current: initial }
  const calls: { name: string; input: unknown }[] = []
  const base: Stub = {
    'fleet.getState': () => state.current,
    'fleet.refreshCatalog': () => state.current,
    'fleet.refreshScores': () => state.current,
    'fleet.setQuotaWeight': (input) => {
      const { modelId, weight } = input as { modelId: string; weight: number | null }
      const quotaWeights = { ...state.current.quotaWeights }
      if (weight === null || weight === 100) delete quotaWeights[modelId]
      else quotaWeights[modelId] = weight
      state.current = {
        ...state.current,
        quotaWeights,
        models: state.current.models.map((m) =>
          m.modelId === modelId
            ? { ...m, quotaWeight: weight === null ? 100 : weight, quotaWeightIsDefault: weight === null || weight === 100 }
            : m
        ),
        catalog: state.current.catalog.map((m) =>
          m.modelId === modelId
            ? { ...m, quotaWeight: weight === null ? 100 : weight, quotaWeightIsDefault: weight === null || weight === 100 }
            : m
        )
      }
      return state.current
    },
    'fleet.setOverride': (input) => {
      const { modelId, scores } = input as { modelId: string; scores: FleetState['overrides'][string] }
      state.current = {
        ...state.current,
        overrides: { ...state.current.overrides, [modelId]: scores },
        models: state.current.models.map((m) =>
          m.modelId === modelId ? { ...m, scores, hasOverride: true, scoreOrigin: 'override' } : m
        ),
        catalog: state.current.catalog.map((m) =>
          m.modelId === modelId ? { ...m, scores, hasOverride: true, scoreOrigin: 'override' } : m
        )
      }
      return state.current
    },
    'fleet.clearOverride': (input) => {
      const { modelId } = input as { modelId: string }
      state.current = {
        ...state.current,
        models: state.current.models.map((m) => (m.modelId === modelId ? { ...m, hasOverride: false } : m))
      }
      return state.current
    },
    'fleet.setLockedPrimary': (input) => {
      const { modelId } = input as { modelId: string | null }
      state.current = { ...state.current, lockedPrimaryModelId: modelId }
      return state.current
    },
    'fleet.setAgentBinding': (input) => {
      const { agentKind, modelId } = input as { agentKind: string; modelId: string | null }
      const agentBindings = { ...state.current.agentBindings }
      if (modelId === null) delete agentBindings[agentKind]
      else agentBindings[agentKind] = modelId
      state.current = { ...state.current, agentBindings }
      return state.current
    },
    'fleet.recommend': () => normalResult(),
    'fleet.dispatch': () =>
      ({
        ok: true,
        terminalId: 'term-new',
        primaryModelId: 'anthropic/claude-opus-5-6',
        primaryAgent: 'claude',
        prompt: '你是本次任务的「主」Agent……',
        error: null,
        dispatchedAt: 1767150000200
      }) satisfies DispatchResult,
    ...extra,
    ...errors
  }
  const recorded: Stub = {}
  for (const name of Object.keys(base)) {
    const fn = base[name]
    recorded[name] = (input?: unknown) => {
      calls.push({ name, input })
      return fn(input)
    }
  }
  const host = mockHost({ requests: recorded })
  const view = await mount(panel, { host })
  return { view, state, calls, host }
}

function lastCall(calls: { name: string; input: unknown }[], name: string): unknown {
  for (let i = calls.length - 1; i >= 0; i -= 1) if (calls[i].name === name) return calls[i].input
  return undefined
}

describe('面板渲染', () => {
  test('已连接 Agent、绑定下拉、模型列表与状态徽章都能画出（含用量/评分/目录状态）', async () => {
    const { view } = await mountPanel(readyState())
    assert.equal(view.errors.length, 0)
    assert.equal(view.refusals.length, 0)
    const summary = view.summary().join('\n')
    assert.equal(summary.includes('AgentFleet'), true)
    // 三个 Agent 的下拉都在
    assert.ok(view.find({ label: '所用模型：claude' }) !== null)
    assert.ok(view.find({ label: '所用模型：codex' }) !== null)
    assert.ok(view.find({ label: '所用模型：gemini' }) !== null)
    assert.equal(view.valueOf(view.find({ label: '所用模型：claude' })!), 'anthropic/claude-opus-5-6')
    // 模型行四维分输入框存在
    assert.ok(view.find({ label: 'Claude Opus 5.6：推理' }) !== null)
    assert.ok(view.find({ label: 'Claude Opus 5.6：编码' }) !== null)
    assert.ok(view.find({ label: '额度权重：Claude Opus 5.6' }) !== null)
    // 状态徽章
    assert.equal(view.find({ text: /评分表：GitHub 最新/ }) !== null, true)
    assert.equal(view.find({ text: /模型目录：models\.dev 在线/ }) !== null, true)
    assert.equal(view.find({ text: /工作区：ws-1/ }) !== null, true)
    await view.unmount()
  })

  test('没有任何已连接 Agent：显示空状态，仍有目标输入框', async () => {
    const { view } = await mountPanel(emptyState())
    assert.equal(view.find({ text: /没有已连接的 Agent/ }) !== null, true)
    assert.ok(view.find({ label: '目标' }) !== null)
    assert.equal(view.find({ text: /还没有已绑定的模型/ }) !== null, true)
    assert.equal(view.errors.length, 0)
    await view.unmount()
  })

  test('离线缓存 / 内置兜底在面板上明确标注', async () => {
    const state = readyState({
      scoresStatus: { origin: 'builtin', offline: true, fetchedAt: null, updatedAt: '2026-12-31', error: 'fetch failed' },
      catalogStatus: { origin: 'cache', offline: true, fetchedAt: '2026-12-30T02:00:00.000Z', cacheDate: '2026-12-30', error: 'offline' }
    })
    const { view } = await mountPanel(state)
    assert.equal(view.find({ text: /评分表：内置版兜底/ }) !== null, true)
    assert.equal(view.find({ text: /拉取失败：fetch failed/ }) !== null, true)
    assert.equal(view.find({ text: /模型目录：离线缓存（缓存日期 2026-12-30/ }) !== null, true)
    await view.unmount()
  })

  test('估算分模型：显示「估算分」标注与估算来源', async () => {
    const state = readyState()
    state.models = [
      ...state.models,
      makeModelView('mystery/zzz-9', { estimated: true, agentKinds: ['droid'] })
    ]
    const { view } = await mountPanel(state)
    assert.equal(view.find({ text: /估算分/ }) !== null, true)
    assert.equal(view.find({ text: /估算自同系列\/全表已知模型的最低分/ }) !== null, true)
    await view.unmount()
  })

  test('首次读取状态失败：显示错误提示', async () => {
    const { view } = await mountPanel(readyState(), {}, { 'fleet.getState': () => Promise.reject(new Error('worker 未启动')) })
    assert.equal(view.find({ text: /读取状态失败/ }) !== null, true)
    assert.equal(view.find({ text: /worker 未启动/ }) !== null, true)
    await view.unmount()
  })
})

describe('生成分工', () => {
  test('填目标、选难度、点生成：发 fleet.recommend，渲染三角色、理由、摘要与提示', async () => {
    const rec: AssignmentResult = normalResult()
    rec.notices = [{ tone: 'info', code: 'reviewer-shared-with-primary', text: '测试提示文案' }]
    rec.excluded = [
      { modelId: 'x/low', name: 'LowModel', quotaWeight: 2, code: 'quota-below-threshold', reason: '额度权重 2% 低于 5%，已排除' }
    ]
    const { view, calls } = await mountPanel(readyState(), { 'fleet.recommend': () => rec })
    await view.type(view.find({ label: '目标' })!, '给项目加一个导出 CSV 的脚本')
    await view.select(view.find({ label: '任务难度' })!, '4')
    await view.press({ text: '生成分工' })
    assert.deepEqual(lastCall(calls, 'fleet.recommend'), {
      goal: '给项目加一个导出 CSV 的脚本',
      difficulty: 4
    })
    assert.ok(view.find({ text: /主 · 规划验收/ }) !== null)
    assert.ok(view.find({ text: /工 · 干活/ }) !== null)
    assert.ok(view.find({ text: /审 · 复核/ }) !== null)
    assert.ok(view.find({ text: /Claude Opus 5\.6/ }) !== null)
    assert.ok(view.find({ text: /性价比 23\.00/ }) !== null)
    assert.ok(view.find({ text: /测试提示文案/ }) !== null)
    assert.ok(view.find({ text: /LowModel（2%）/ }) !== null)
    // 分工表里有额度权重输入框
    assert.ok(view.find({ label: '主角色额度权重' }) !== null)
    assert.ok(view.find({ label: '工角色额度权重' }) !== null)
    assert.ok(view.find({ label: '审角色额度权重' }) !== null)
    assert.equal(view.errors.length, 0)
    await view.unmount()
  })

  test('目标为空：不请求，提示先输入目标', async () => {
    const { view, calls } = await mountPanel(readyState())
    await view.press({ text: '生成分工' })
    assert.equal(lastCall(calls, 'fleet.recommend'), undefined)
    assert.ok(view.find({ text: /请先输入目标/ }) !== null)
    await view.unmount()
  })

  test('worker 拒绝（例如输入非法）：显示生成分工失败', async () => {
    const { view } = await mountPanel(readyState(), {}, { 'fleet.recommend': () => Promise.reject(hostError('invalid_params', '请先输入目标')) })
    await view.type(view.find({ label: '目标' })!, 'x')
    await view.press({ text: '生成分工' })
    assert.ok(view.find({ text: /生成分工失败/ }) !== null)
    await view.unmount()
  })

  test('no-candidate 推荐：显示「无法分工」而不是三角色', async () => {
    const none: AssignmentResult = {
      goal: 'x',
      difficulty: 3,
      mode: 'no-candidate',
      primary: null,
      worker: null,
      reviewer: null,
      excluded: [],
      workerIneligible: [],
      notices: [{ tone: 'danger', code: 'no-candidate', text: '没有可用候选：当前没有已连接且绑定了模型的 Agent' }],
      summary: '无法分工：没有已连接且绑定了模型的 Agent',
      computedAt: 1
    }
    const { view } = await mountPanel(readyState(), { 'fleet.recommend': () => none })
    await view.type(view.find({ label: '目标' })!, 'x')
    await view.press({ text: '生成分工' })
    assert.equal(view.summary().join('\n').includes('无法分工'), true)
    assert.equal(view.find({ role: 'button', text: '一键派活' })?.disabled, true)
    await view.unmount()
  })

  test('已连接但未绑定模型：明确提示是哪些 Agent 没绑定，并隐藏引擎的「没有已连接…」误导提示', async () => {
    const none: AssignmentResult = {
      goal: 'x',
      difficulty: 3,
      mode: 'no-candidate',
      primary: null,
      worker: null,
      reviewer: null,
      excluded: [],
      workerIneligible: [],
      notices: [{ tone: 'danger', code: 'no-candidate', text: '没有可用候选：当前没有已连接且绑定了模型的 Agent' }],
      summary: '无法分工：没有已连接且绑定了模型的 Agent',
      computedAt: 1
    }
    const unbound = readyState({ agentBindings: {}, models: [] })
    const { view } = await mountPanel(unbound, { 'fleet.recommend': () => none })
    await view.type(view.find({ label: '目标' })!, 'x')
    await view.press({ text: '生成分工' })
    assert.ok(view.find({ text: /已连接的 Agent（claude、codex、gemini）还没有绑定「所用模型」/ }) !== null)
    assert.equal(view.summary().join('\n').includes('当前没有已连接且绑定了模型的 Agent'), false)
    await view.unmount()
  })

  test('绑定/额度等候选输入变化后：旧推荐自动清空，提示重新生成，不会停留在过期的「无法分工」', async () => {
    const { view } = await mountPanel(readyState())
    await view.type(view.find({ label: '目标' })!, '写脚本')
    await view.press({ text: '生成分工' })
    assert.ok(view.find({ text: /主 · 规划验收/ }) !== null)
    await view.select(view.find({ label: '所用模型：claude' })!, 'deepseek/deepseek-v4-flash')
    assert.ok(view.find({ text: /还没有推荐/ }) !== null)
    assert.equal(view.find({ text: /主 · 规划验收/ }), null)
    await view.unmount()
  })
})

describe('额度权重、四维覆盖、绑定与锁定', () => {
  test('改模型额度权重输入框为 3：发 fleet.setQuotaWeight({modelId, weight:3})，界面更新为 3%', async () => {
    const { view, calls } = await mountPanel(readyState())
    const input = view.find({ label: '额度权重：Claude Opus 5.6' })!
    await view.type(input, '3', { replace: true })
    assert.deepEqual(lastCall(calls, 'fleet.setQuotaWeight'), { modelId: 'anthropic/claude-opus-5-6', weight: 3 })
    assert.equal(view.valueOf(view.find({ label: '额度权重：Claude Opus 5.6' })!), '3')
    assert.ok(view.find({ text: /额度权重\s*3\s*%/ }) !== null)
    await view.unmount()
  })

  test('改四维分：发 fleet.setOverride，带完整四维（其余维度不变）', async () => {
    const { view, calls } = await mountPanel(readyState())
    const input = view.find({ label: 'Claude Sonnet 5.6：编码' })!
    await view.type(input, '10', { replace: true })
    assert.deepEqual(lastCall(calls, 'fleet.setOverride'), {
      modelId: 'anthropic/claude-sonnet-5-6',
      scores: { reasoning: 8, coding: 10, speed: 7, costTier: 5 }
    })
    assert.ok(view.find({ text: /恢复评分表/ }) !== null)
    await view.unmount()
  })

  test('改「所用模型」下拉：发 fleet.setAgentBinding', async () => {
    const { view, calls } = await mountPanel(readyState())
    await view.select(view.find({ label: '所用模型：claude' })!, 'deepseek/deepseek-v4-flash')
    assert.deepEqual(lastCall(calls, 'fleet.setAgentBinding'), {
      agentKind: 'claude',
      modelId: 'deepseek/deepseek-v4-flash'
    })
    await view.unmount()
  })

  test('未绑定 Agent 显示「未绑定」且不自动带入任何模型；候选列表注明来自评分表', async () => {
    const state = readyState({ agentBindings: { claude: 'anthropic/claude-opus-5-6', codex: 'anthropic/claude-sonnet-5-6' } })
    const { view } = await mountPanel(state)
    assert.equal(view.valueOf(view.find({ label: '所用模型：gemini' })!), '__none__')
    assert.ok(view.find({ text: /不代表你已开通或本机拥有/ }) !== null)
    assert.ok(view.find({ label: '自定义模型 ID：gemini' }) !== null)
    await view.unmount()
  })

  test('自定义模型 ID：合法形状发 fleet.setAgentBinding 并清空草稿；非法形状只提示不发请求', async () => {
    const { view, calls } = await mountPanel(readyState())
    const input = view.find({ label: '自定义模型 ID：claude' })!
    await view.type(input, 'openai/my-custom-model')
    await view.press({ text: '绑定自定义模型' })
    assert.deepEqual(lastCall(calls, 'fleet.setAgentBinding'), {
      agentKind: 'claude',
      modelId: 'openai/my-custom-model'
    })
    assert.equal(view.valueOf(view.find({ label: '自定义模型 ID：claude' })!), '')

    const before = calls.filter((c) => c.name === 'fleet.setAgentBinding').length
    await view.type(view.find({ label: '自定义模型 ID：codex' })!, 'bad id without slash', { submit: true })
    assert.equal(calls.filter((c) => c.name === 'fleet.setAgentBinding').length, before)
    assert.ok(view.find({ text: /需形如 provider\/model/ }) !== null)
    await view.unmount()
  })

  test('CC Switch 有配置时：下拉只列该应用配置的模型、标注来源，选定后发 fleet.setAgentBinding', async () => {
    const base = readyState({ agentBindings: {} })
    const state = {
      ...base,
      ccSwitch: {
        status: 'available',
        detail: 'C:/Users/he/.cc-switch/cc-switch.db',
        byAgentKind: {
          claude: [
            { modelId: 'zhipu/glm-5.4', name: 'GLM-5.4', providerId: 'zhipu', providerName: 'Zhipu GLM' },
            { modelId: 'qiniu/minimax/minimax-m4', name: 'minimax-m4', providerId: 'qiniu', providerName: 'Qiniu' }
          ],
          codex: [],
          gemini: []
        }
      }
    } as FleetState
    const { view, calls } = await mountPanel(state)
    assert.ok(view.find({ text: /CC Switch：已读取 2 个已配置模型/ }) !== null)
    assert.ok(view.find({ text: /候选来自 CC Switch 的 claude 对应应用配置（2 个模型）/ }) !== null)
    assert.ok(view.find({ text: /未在 CC Switch 里读到 codex 的模型配置/ }) !== null)
    await view.select(view.find({ label: '所用模型：claude' })!, 'qiniu/minimax/minimax-m4')
    assert.deepEqual(lastCall(calls, 'fleet.setAgentBinding'), {
      agentKind: 'claude',
      modelId: 'qiniu/minimax/minimax-m4'
    })
    await view.unmount()
  })

  test('CC Switch 不可用（未检测到 / 读取失败）时：提示原因并退回评分表候选', async () => {
    const missing = { ...readyState(), ccSwitch: { status: 'missing', detail: 'C:/Users/he/.cc-switch/cc-switch.db', byAgentKind: {} } } as FleetState
    const { view } = await mountPanel(missing)
    assert.ok(view.find({ text: /CC Switch：未检测到（下拉改用评分表候选）/ }) !== null)
    assert.ok(view.find({ text: /不代表你已开通或本机拥有/ }) !== null)
    await view.select(view.find({ label: '所用模型：claude' })!, 'deepseek/deepseek-v4-flash')
    await view.unmount()

    const errored = {
      ...readyState(),
      ccSwitch: { status: 'error', detail: '读取 CC Switch 数据库失败：database is locked', byAgentKind: {} }
    } as FleetState
    const second = await mountPanel(errored)
    assert.ok(second.view.find({ text: /CC Switch：读取失败（下拉改用评分表候选）/ }) !== null)
    await second.view.unmount()
  })

  test('改「锁定主模型」下拉：发 fleet.setLockedPrimary；自动选择时传 null', async () => {
    const { view, calls } = await mountPanel(readyState())
    await view.select(view.find({ label: '锁定主模型' })!, 'anthropic/claude-sonnet-5-6')
    assert.deepEqual(lastCall(calls, 'fleet.setLockedPrimary'), { modelId: 'anthropic/claude-sonnet-5-6' })
    await view.select(view.find({ label: '锁定主模型' })!, '__auto__')
    assert.deepEqual(lastCall(calls, 'fleet.setLockedPrimary'), { modelId: null })
    await view.unmount()
  })

  test('worker 推送 fleet.changed 时面板同步刷新', async () => {
    const { view } = await mountPanel(readyState())
    const next: FleetState = { ...readyState(), lockedPrimaryModelId: 'anthropic/claude-sonnet-5-6' }
    await view.post('fleet.changed', { state: next })
    assert.equal(view.valueOf(view.find({ label: '锁定主模型' })!), 'anthropic/claude-sonnet-5-6')
    await view.unmount()
  })
})

describe('一键派活', () => {
  async function withRecommendation(dispatch: DispatchResult) {
    const ctx = await mountPanel(readyState(), { 'fleet.dispatch': () => dispatch })
    await ctx.view.type(ctx.view.find({ label: '目标' })!, '给项目加一个导出 CSV 的脚本')
    await ctx.view.press({ text: '生成分工' })
    return ctx
  }

  test('成功：发 fleet.dispatch({goal, difficulty, result})，显示「已派活」与新终端', async () => {
    const { view, calls } = await withRecommendation({
      ok: true,
      terminalId: 'term-new',
      primaryModelId: 'anthropic/claude-opus-5-6',
      primaryAgent: 'claude',
      prompt: 'prompt',
      error: null,
      dispatchedAt: 1
    })
    await view.press({ text: '一键派活' })
    const input = lastCall(calls, 'fleet.dispatch') as { goal: string; difficulty: number; result: AssignmentResult }
    assert.equal(input.goal, '给项目加一个导出 CSV 的脚本')
    assert.equal(input.difficulty, 3)
    assert.equal(input.result.primary?.modelId, 'anthropic/claude-opus-5-6')
    assert.equal(view.summary().join('\n').includes('已派活'), true)
    assert.ok(view.find({ text: /term-new/ }) !== null)
    await view.unmount()
  })

  test('失败（429）：显示具体原因与「推荐结果已保留」，三角色分工仍在', async () => {
    const { view } = await withRecommendation({
      ok: false,
      terminalId: null,
      primaryModelId: 'anthropic/claude-opus-5-6',
      primaryAgent: 'claude',
      prompt: 'prompt',
      error: {
        code: 'rate_limited',
        message: 'too many requests',
        retryable: true,
        retryAfterMs: 2000,
        hint: '请求被限流（429），请稍后重试；不会自动换模型重发'
      },
      dispatchedAt: 1
    })
    await view.press({ text: '一键派活' })
    const summary = view.summary().join('\n')
    assert.equal(summary.includes('派活失败（推荐结果已保留）'), true)
    assert.ok(view.find({ text: /请求被限流（429）/ }) !== null)
    assert.ok(view.find({ text: /错误码 rate_limited/ }) !== null)
    // 推荐仍在
    assert.ok(view.find({ role: 'button', text: '一键派活' }) !== null)
    assert.ok(view.find({ text: /主 · 规划验收/ }) !== null)
    await view.unmount()
  })

  test('派活请求本身被拒：显示「派活请求失败（推荐结果已保留）」', async () => {
    const { view } = await mountPanel(readyState(), {
      'fleet.dispatch': () => Promise.reject(new Error('worker 崩了'))
    })
    await view.type(view.find({ label: '目标' })!, '写脚本')
    await view.press({ text: '生成分工' })
    await view.press({ text: '一键派活' })
    assert.equal(view.summary().join('\n').includes('派活请求失败（推荐结果已保留）'), true)
    assert.ok(view.find({ text: /worker 崩了/ }) !== null)
    assert.ok(view.find({ text: /主 · 规划验收/ }) !== null)
    await view.unmount()
  })
})
