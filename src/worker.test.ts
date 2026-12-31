// worker 集成单测：挂载 src/worker.ts 的 activate(orca)，用 mockHost 顶替 Orca host，
// 用 globalThis.fetch 桩顶替网络（models.dev / GitHub scores），覆盖拉取、缓存回退、写入、推荐、派活。
import { afterEach, assert, beforeEach, describe, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { CatalogSnapshot, FleetState, ScoresFile } from '../contracts/types'
import type { AssignmentResult } from '../contracts/assignment'
import { STORAGE_KEYS } from '../contracts/constants'
import { BUILTIN_SCORES } from './capability/builtin-scores'
import { setCcSwitchLoader } from './capability/ccswitch'
import type { CcSwitchInfo } from './capability/ccswitch'
import type { ModelSpec } from '../contracts/types'
import * as main from './worker'

const realFetch = globalThis.fetch

const SAMPLE_API = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    models: {
      'claude-opus-5-6': { name: 'Claude Opus 5.6', family: 'claude-opus', reasoning: true, cost: { input: 15, output: 75 }, limit: { context: 200000 } },
      'claude-sonnet-5-6': { name: 'Claude Sonnet 5.6', family: 'claude-sonnet', reasoning: true, cost: { input: 2, output: 10 }, limit: { context: 1000000 } },
      'claude-haiku-5-5': { name: 'Claude Haiku 5.5', family: 'claude-haiku', reasoning: true, cost: { input: 0.2, output: 1 }, limit: { context: 200000 } }
    }
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    models: {
      'deepseek-v4-flash': { name: 'DeepSeek V4 Flash', family: 'deepseek-flash', cost: { input: 0.1, output: 0.2 }, limit: { context: 128000 } },
      'deepseek-v4-pro': { name: 'DeepSeek V4 Pro', family: 'deepseek-pro', reasoning: true, cost: { input: 0.5, output: 2 }, limit: { context: 128000 } }
    }
  },
  google: {
    id: 'google',
    name: 'Google',
    models: {
      'gemini-3.1-pro-preview': { name: 'Gemini 3.1 Pro', family: 'gemini-pro', reasoning: true, cost: { input: 1, output: 4 }, limit: { context: 1000000 } }
    }
  }
}

const CACHED_SPECS: ModelSpec[] = [
  { modelId: 'anthropic/claude-sonnet-5-6', name: 'Claude Sonnet 5.6', providerId: 'anthropic', providerName: 'Anthropic', reasoningFlag: true, costInput: 2, costOutput: 10, contextLimit: 1000000, family: 'claude-sonnet' },
  { modelId: 'openai/gpt-6.1-sol', name: 'GPT-6.1 Sol', providerId: 'openai', providerName: 'OpenAI', reasoningFlag: true, costInput: 1, costOutput: 4, contextLimit: 400000, family: 'gpt-sol' },
  { modelId: 'google/gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro', providerId: 'google', providerName: 'Google', reasoningFlag: true, costInput: 1, costOutput: 4, contextLimit: 1000000, family: 'gemini-pro' }
]

const CACHED_CATALOG: CatalogSnapshot = { fetchedAt: '2026-12-30T08:00:00.000Z', models: CACHED_SPECS }

const AGENTS_RESULT = {
  agents: [
    { terminalId: 'term-claude', title: 'Claude 面板', agent: 'claude', state: 'working', stateStartedAt: 1000, sessionId: 's1', task: null },
    { terminalId: 'term-codex', title: 'Codex 面板', agent: 'codex', state: 'done', stateStartedAt: 2000, sessionId: 's2', task: { title: '旧任务' } }
  ]
}

function offlineFetch(): void {
  globalThis.fetch = (async () => {
    throw new Error('offline')
  }) as typeof fetch
}

function stubFetch(handler: (url: string) => { ok?: boolean; status?: number; body?: unknown } | null): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const res = handler(url)
    if (!res) throw new Error(`未预期的请求：${url}`)
    return {
      ok: res.ok !== false,
      status: res.status ?? (res.ok === false ? 500 : 200),
      json: async () => res.body
    } as Response
  }) as typeof fetch
}

const DEFAULT_RESULTS: Record<string, unknown> = {
  'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'demo', terminals: [] },
  'agents.list': AGENTS_RESULT,
  'agent.launch': { terminalId: 'term-new' }
}

function baseHostOptions(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    storage: {
      [STORAGE_KEYS.catalogCache]: CACHED_CATALOG,
      // 测试夹具：显式保存的绑定（插件不再自动猜默认模型）
      [STORAGE_KEYS.agentBindings]: { claude: 'anthropic/claude-sonnet-5-6', codex: 'openai/gpt-6.1-sol' }
    },
    settings: { scoresUrl: '' },
    results: DEFAULT_RESULTS,
    ...extra
  }
}

/** 建一个 mock host；extra 里的 results 与默认 results 逐方法合并，storage / settings 整体覆盖。 */
function hostOf(extra: Record<string, unknown> = {}) {
  const merged = { ...extra }
  if (extra.results && typeof extra.results === 'object') {
    merged.results = { ...DEFAULT_RESULTS, ...(extra.results as Record<string, unknown>) }
  }
  return mockHost(baseHostOptions(merged) as unknown as Parameters<typeof mockHost>[0])
}

const CC_FIXTURE: CcSwitchInfo = {
  status: 'available',
  detail: 'test-db',
  byAgentKind: {
    claude: [{ modelId: 'anthropic/claude-opus-5-6', name: 'Claude Opus 5.6', providerId: 'anthropic', providerName: 'Claude' }],
    codex: [],
    opencode2: [
      { modelId: 'qiniu/minimax/minimax-m4', name: 'minimax-m4', providerId: 'qiniu', providerName: 'Qiniu' },
      { modelId: 'zhipu/glm-5.4', name: 'GLM-5.4', providerId: 'zhipu', providerName: 'Zhipu GLM' }
    ]
  }
}

beforeEach(() => {
  offlineFetch()
  // 单测不读本机真实 CC Switch 数据库：默认给固定夹具，个别用例可覆盖
  setCcSwitchLoader(async () => CC_FIXTURE)
})

afterEach(() => {
  globalThis.fetch = realFetch
  setCcSwitchLoader(null)
})

describe('fleet.getState 与离线回退', () => {
  test('断网启动：catalog 用缓存（标 offline + 缓存日期），scores 未配置 scoresUrl 用内置版，显式保存的绑定生效', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    const state = (await worker.request('fleet.getState')) as FleetState

    assert.equal(state.workspaceId, 'ws-1')
    assert.equal(state.agents.length, 2)
    assert.equal(state.agents[0].agentKind, 'claude')
    assert.equal(state.agents[1].taskTitle, '旧任务')
    assert.equal(state.catalogStatus.origin, 'cache')
    assert.equal(state.catalogStatus.offline, true)
    assert.equal(state.catalogStatus.cacheDate, '2026-12-30')
    assert.equal(state.scoresStatus.origin, 'builtin')
    assert.equal(state.scoresStatus.offline, true)
    assert.equal(state.scoresStatus.error, null)
    assert.equal(state.scoresUrl, null)
    // storage 里显式保存的绑定生效：claude → claude-sonnet-5-6，codex → gpt-6.1-sol
    assert.equal(state.agentBindings.claude, 'anthropic/claude-sonnet-5-6')
    assert.equal(state.agentBindings.codex, 'openai/gpt-6.1-sol')
    assert.equal(state.models.length, 2)
    const sonnet = state.models.find((m) => m.modelId === 'anthropic/claude-sonnet-5-6')!
    assert.equal(sonnet.name, 'Claude Sonnet 5.6')
    assert.equal(sonnet.scoreOrigin, 'builtin')
    assert.equal(sonnet.estimated, false)
    assert.equal(sonnet.quotaWeight, 100)
    assert.equal(sonnet.quotaWeightIsDefault, true)
    assert.deepEqual(sonnet.agentKinds, ['claude'])
    const gpt = state.models.find((m) => m.modelId === 'openai/gpt-6.1-sol')!
    assert.equal(gpt.name, 'GPT-6.1 Sol')
    // catalog = 内置评分表 23 个 ∪ 已绑定 2 个
    assert.equal(state.catalog.length, Object.keys(BUILTIN_SCORES.models).length)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('联网成功：拉 models.dev 写缓存，origin=remote；refresh 时重新拉取', async () => {
    const host = hostOf({
      storage: {
        [STORAGE_KEYS.agentBindings]: { claude: 'anthropic/claude-sonnet-5-6', codex: 'openai/gpt-6.1-sol' }
      }
    })
    let hits = 0
    stubFetch((url) => {
      if (url === 'https://models.dev/api.json') {
        hits += 1
        return { body: SAMPLE_API }
      }
      return null
    })
    const worker = await mountWorker(main, { host })
    const state = (await worker.request('fleet.getState')) as FleetState
    assert.equal(state.catalogStatus.origin, 'remote')
    assert.equal(state.catalogStatus.offline, false)
    assert.equal(state.catalogStatus.cacheDate !== null, true)
    assert.equal(hits, 1)
    const sonnet = state.models.find((m) => m.modelId === 'anthropic/claude-sonnet-5-6')!
    assert.equal(sonnet.providerName, 'Anthropic')
    assert.equal(sonnet.family, 'claude-sonnet')
    assert.equal(sonnet.spec?.costInput, 2)
    assert.equal(sonnet.scoreOrigin, 'builtin')
    // catalog 缓存已写入 storage
    const stored = host.data().storage[STORAGE_KEYS.catalogCache] as CatalogSnapshot
    assert.equal(stored.models.length, 6)
    // refreshCatalog 强制重拉
    const refreshed = (await worker.request('fleet.refreshCatalog')) as FleetState
    assert.equal(hits, 2)
    assert.equal(refreshed.catalogStatus.origin, 'remote')
    await worker.deactivate()
  })

  test('配置了 scoresUrl 且联网：评分表用 GitHub 最新版并缓存；之后断网 refreshScores 回退到该缓存', async () => {
    const githubScores: ScoresFile = {
      schemaVersion: 1,
      updatedAt: '2026-12-30',
      models: {
        'anthropic/claude-sonnet-5-6': { reasoning: 9, coding: 9, speed: 8, costTier: 4 },
        'openai/gpt-6.1-sol': { reasoning: 8, coding: 9, speed: 7, costTier: 3 }
      }
    }
    const host = hostOf(
      baseHostOptions({ settings: { scoresUrl: 'https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json' } })
    )
    let failScores = false
    stubFetch((url) => {
      if (url.startsWith('https://raw.githubusercontent.com/')) {
        if (failScores) throw new Error('network down')
        return { body: githubScores }
      }
      throw new Error(`未预期的请求：${url}`)
    })
    const worker = await mountWorker(main, { host })
    let state = (await worker.request('fleet.getState')) as FleetState
    assert.equal(state.scoresStatus.origin, 'github')
    assert.equal(state.scoresStatus.offline, false)
    assert.equal(state.scoresStatus.updatedAt, '2026-12-30')
    assert.equal(state.scoresUrl, 'https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json')
    let sonnet = state.models.find((m) => m.modelId === 'anthropic/claude-sonnet-5-6')!
    assert.equal(sonnet.scores.reasoning, 9)
    assert.equal(sonnet.scoreOrigin, 'github')

    failScores = true
    state = (await worker.request('fleet.refreshScores')) as FleetState
    assert.equal(state.scoresStatus.origin, 'github')
    assert.equal(state.scoresStatus.offline, true)
    assert.equal(state.scoresStatus.updatedAt, '2026-12-30')
    assert.equal(state.scoresStatus.error?.includes('network down'), true)
    sonnet = state.models.find((m) => m.modelId === 'anthropic/claude-sonnet-5-6')!
    assert.equal(sonnet.scores.reasoning, 9)
    // refreshScores 后推了一条 fleet.changed
    assert.equal(worker.posts.filter((p) => p.event === 'fleet.changed').length >= 1, true)
    await worker.deactivate()
  })

  test('catalog 缓存也没有且断网：origin=empty，仍能用内置评分表工作', async () => {
    const host = hostOf({
      storage: {
        [STORAGE_KEYS.agentBindings]: { claude: 'anthropic/claude-sonnet-5-6', codex: 'openai/gpt-6.1-sol' }
      }
    })
    const worker = await mountWorker(main, { host })
    const state = (await worker.request('fleet.getState')) as FleetState
    assert.equal(state.catalogStatus.origin, 'empty')
    assert.equal(state.catalogStatus.offline, true)
    assert.equal(state.models.length, 2)
    assert.equal(state.models[0].name, 'anthropic/claude-sonnet-5-6') // 没有 catalog 规格时名字回退 modelId
    await worker.deactivate()
  })

  test('没有在 storage 里绑定模型的 Agent 不自动套默认模型、不进候选池；绑定自定义模型 ID 后按估算参与', async () => {
    const host = hostOf({ storage: { [STORAGE_KEYS.catalogCache]: CACHED_CATALOG } })
    const worker = await mountWorker(main, { host })
    const state = (await worker.request('fleet.getState')) as FleetState
    // 已连接 claude / codex，但用户没选过模型 → 不猜默认
    assert.equal(state.agents.length, 2)
    assert.deepEqual(state.agentBindings, {})
    assert.equal(state.models.length, 0)
    assert.equal(host.data().storage[STORAGE_KEYS.agentBindings], undefined)
    let rec = (await worker.request('fleet.recommend', { goal: '写个脚本', difficulty: 3 })) as AssignmentResult
    assert.equal(rec.mode, 'no-candidate')

    // 用户显式绑定一个不在评分表里的自定义模型（opencode2 常用开放模型同理）
    const after = (await worker.request('fleet.setAgentBinding', {
      agentKind: 'codex',
      modelId: '  openai/custom-model  '
    })) as FleetState
    assert.equal(after.agentBindings.codex, 'openai/custom-model')
    assert.equal(after.models.length, 1)
    assert.equal(after.models[0].estimated, true)
    assert.deepEqual(after.models[0].agentKinds, ['codex'])
    rec = (await worker.request('fleet.recommend', { goal: '写个脚本', difficulty: 3 })) as AssignmentResult
    assert.equal(rec.mode, 'single-model')
    assert.equal(rec.primary?.modelId, 'openai/custom-model')

    // 形状不对的自定义模型 ID 被拒绝
    await assert.rejects(() => worker.request('fleet.setAgentBinding', { agentKind: 'codex', modelId: 'gpt-no-slash' }))
    await assert.rejects(() => worker.request('fleet.setAgentBinding', { agentKind: 'codex', modelId: 'openai/gpt 6' }))
    await worker.deactivate()
  })
})

describe('set* 写入 storage 并推送 fleet.changed', () => {
  test('setAgentBinding：改绑、取消绑定（显式空串 = 不绑定）、立即生效', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    await worker.request('fleet.getState')

    const changed = (await worker.request('fleet.setAgentBinding', {
      agentKind: 'claude',
      modelId: 'deepseek/deepseek-v4-pro'
    })) as FleetState
    assert.equal(changed.agentBindings.claude, 'deepseek/deepseek-v4-pro')
    assert.equal(changed.models.some((m) => m.modelId === 'deepseek/deepseek-v4-pro'), true)
    assert.equal(host.data().storage[STORAGE_KEYS.agentBindings] !== undefined, true)
    const lastPost = worker.posts[worker.posts.length - 1]
    assert.equal(lastPost.event, 'fleet.changed')
    assert.deepEqual((lastPost.payload as { state: FleetState }).state, changed)

    const unbound = (await worker.request('fleet.setAgentBinding', { agentKind: 'claude', modelId: null })) as FleetState
    assert.equal(Object.prototype.hasOwnProperty.call(unbound.agentBindings, 'claude'), false)
    assert.equal(unbound.models.some((m) => m.modelId === 'anthropic/claude-sonnet-5-6'), false)
    // codex 在夹具 storage 里显式保存的绑定不受影响
    assert.equal(unbound.agentBindings.codex, 'openai/gpt-6.1-sol')
    await worker.deactivate()
  })

  test('setQuotaWeight：3% 写入、100% 视作默认删除、越界拒绝、null 恢复默认', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    await worker.request('fleet.getState')

    let state = (await worker.request('fleet.setQuotaWeight', {
      modelId: 'anthropic/claude-sonnet-5-6',
      weight: 3
    })) as FleetState
    assert.equal(state.quotaWeights['anthropic/claude-sonnet-5-6'], 3)
    let row = state.models.find((m) => m.modelId === 'anthropic/claude-sonnet-5-6')!
    assert.equal(row.quotaWeight, 3)
    assert.equal(row.quotaWeightIsDefault, false)

    state = (await worker.request('fleet.setQuotaWeight', {
      modelId: 'anthropic/claude-sonnet-5-6',
      weight: 100
    })) as FleetState
    assert.equal(Object.prototype.hasOwnProperty.call(state.quotaWeights, 'anthropic/claude-sonnet-5-6'), false)
    row = state.models.find((m) => m.modelId === 'anthropic/claude-sonnet-5-6')!
    assert.equal(row.quotaWeight, 100)
    assert.equal(row.quotaWeightIsDefault, true)

    await worker.request('fleet.setQuotaWeight', { modelId: 'anthropic/claude-sonnet-5-6', weight: 12 })
    state = (await worker.request('fleet.setQuotaWeight', {
      modelId: 'anthropic/claude-sonnet-5-6',
      weight: null
    })) as FleetState
    assert.equal(Object.prototype.hasOwnProperty.call(state.quotaWeights, 'anthropic/claude-sonnet-5-6'), false)

    await assert.rejects(() =>
      worker.request('fleet.setQuotaWeight', { modelId: 'anthropic/claude-sonnet-5-6', weight: 150 })
    )
    await worker.deactivate()
  })

  test('setOverride / clearOverride：覆盖层优先于表分，清掉后回到表分', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    await worker.request('fleet.getState')

    let state = (await worker.request('fleet.setOverride', {
      modelId: 'anthropic/claude-sonnet-5-6',
      scores: { reasoning: 10, coding: 10, speed: 9, costTier: 2 }
    })) as FleetState
    let row = state.models.find((m) => m.modelId === 'anthropic/claude-sonnet-5-6')!
    assert.equal(row.scoreOrigin, 'override')
    assert.equal(row.hasOverride, true)
    assert.equal(row.scores.reasoning, 10)
    assert.equal(row.baseScores?.reasoning, 8)
    assert.deepEqual(state.overrides['anthropic/claude-sonnet-5-6'], { reasoning: 10, coding: 10, speed: 9, costTier: 2 })

    await assert.rejects(() =>
      worker.request('fleet.setOverride', {
        modelId: 'anthropic/claude-sonnet-5-6',
        scores: { reasoning: 11, coding: 1, speed: 1, costTier: 1 }
      })
    )

    state = (await worker.request('fleet.clearOverride', { modelId: 'anthropic/claude-sonnet-5-6' })) as FleetState
    row = state.models.find((m) => m.modelId === 'anthropic/claude-sonnet-5-6')!
    assert.equal(row.hasOverride, false)
    assert.equal(row.scoreOrigin, 'builtin')
    assert.equal(row.scores.reasoning, 8)
    await worker.deactivate()
  })

  test('setLockedPrimary：写入与取消', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    let state = (await worker.request('fleet.setLockedPrimary', { modelId: 'openai/gpt-6.1-sol' })) as FleetState
    assert.equal(state.lockedPrimaryModelId, 'openai/gpt-6.1-sol')
    assert.equal(host.data().storage[STORAGE_KEYS.lockedPrimary], 'openai/gpt-6.1-sol')
    state = (await worker.request('fleet.setLockedPrimary', { modelId: null })) as FleetState
    assert.equal(state.lockedPrimaryModelId, null)
    await worker.deactivate()
  })

  test('未绑定模型的 Agent 不进入候选池；同模型去重', async () => {
    const host = hostOf(
      baseHostOptions({
        results: {
          'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'demo', terminals: [] },
          'agents.list': {
            agents: [
              { terminalId: null, title: '无终端 claude', agent: 'claude', state: 'working', stateStartedAt: 1 },
              { terminalId: 'term-claude-2', title: 'Claude 2', agent: 'claude', state: 'done', stateStartedAt: 2 },
              { terminalId: 'term-codex', title: 'Codex', agent: 'codex', state: 'done', stateStartedAt: 3 },
              { terminalId: 'term-gemini', title: 'Gemini', agent: 'gemini', state: 'working', stateStartedAt: 4 }
            ]
          },
          'agent.launch': { terminalId: 'term-new' }
        },
        storage: {
          [STORAGE_KEYS.catalogCache]: CACHED_CATALOG,
          [STORAGE_KEYS.agentBindings]: { codex: 'anthropic/claude-sonnet-5-6', gemini: '' }
        }
      })
    )
    const worker = await mountWorker(main, { host })
    const res = (await worker.request('fleet.recommend', { goal: '写个脚本', difficulty: 3 })) as AssignmentResult
    assert.equal(res.mode, 'single-model') // 只有 claude 一个模型（两个 claude 终端去重）；gemini 显式不绑定；codex 与 claude 同模型
    assert.equal(res.primary?.modelId, 'anthropic/claude-sonnet-5-6')
    await worker.deactivate()
  })
})

describe('fleet.recommend', () => {
  test('用当前状态组装候选池并返回分工（goal 去首尾空白；空 goal 拒绝）', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    const res = (await worker.request('fleet.recommend', {
      goal: '  给项目加导出 CSV 的脚本  ',
      difficulty: 3
    })) as AssignmentResult
    assert.equal(res.goal, '给项目加导出 CSV 的脚本')
    assert.equal(res.difficulty, 3)
    // 只剩两个模型 → reviewer-shared
    assert.equal(res.mode, 'reviewer-shared')
    // 候选：claude → claude-sonnet-5-6（推理 8 编码 9 速度 7 成本 5），codex → gpt-6.1-sol（推理 8 编码 9 速度 7 成本 4）
    // 主：gpt-6.1-sol（reasoning 并列 8，costTier 4 < 5）；工：claude-sonnet-5-6；审：只有两个模型 → 主兼任
    assert.equal(res.primary?.modelId, 'openai/gpt-6.1-sol')
    assert.equal(res.worker?.modelId, 'anthropic/claude-sonnet-5-6')
    assert.equal(res.reviewer?.modelId, 'openai/gpt-6.1-sol')
    assert.equal(res.mode, 'reviewer-shared')
    // 候选池没写 storage
    assert.equal(host.data().storage[STORAGE_KEYS.overrides], undefined)

    await assert.rejects(() => worker.request('fleet.recommend', { goal: '   ', difficulty: 3 }))
    await assert.rejects(() => worker.request('fleet.recommend', { goal: 'x', difficulty: 9 as unknown as 3 }))
    await worker.deactivate()
  })

  test('额度权重改为 3% 后重新推荐：该模型被排除（验收 4）', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    await worker.request('fleet.getState')
    await worker.request('fleet.setQuotaWeight', { modelId: 'openai/gpt-6.1-sol', weight: 3 })
    const res = (await worker.request('fleet.recommend', { goal: '重构模块', difficulty: 3 })) as AssignmentResult
    assert.equal(res.excluded.length, 1)
    assert.equal(res.excluded[0].modelId, 'openai/gpt-6.1-sol')
    assert.equal(res.mode, 'single-model')
    assert.equal(res.primary?.modelId, 'anthropic/claude-sonnet-5-6')
    // 改回 100% 后恢复
    await worker.request('fleet.setQuotaWeight', { modelId: 'openai/gpt-6.1-sol', weight: 100 })
    const res2 = (await worker.request('fleet.recommend', { goal: '重构模块', difficulty: 3 })) as AssignmentResult
    assert.equal(res2.excluded.length, 0)
    assert.equal(res2.mode, 'reviewer-shared')
    await worker.deactivate()
  })

  test('锁定的主模型保持为主（验收 5）', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    await worker.request('fleet.setLockedPrimary', { modelId: 'anthropic/claude-sonnet-5-6' })
    const res = (await worker.request('fleet.recommend', { goal: '写个脚本', difficulty: 3 })) as AssignmentResult
    assert.equal(res.primary?.modelId, 'anthropic/claude-sonnet-5-6')
    assert.equal(res.primary?.locked, true)
    await worker.deactivate()
  })
})

describe('fleet.dispatch 一键派活', () => {
  async function prepared() {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    const result = (await worker.request('fleet.recommend', { goal: '给项目加导出 CSV', difficulty: 3 })) as AssignmentResult
    return { host, worker, result }
  }

  test('成功：调用 agent.launch({ workspaceId, agent: 主模型绑定的 agentKind, prompt })，返回终端 id', async () => {
    const { host, worker, result } = await prepared()
    const out = await worker.request('fleet.dispatch', { goal: '给项目加导出 CSV', difficulty: 3, result })
    assert.equal(out.ok, true)
    assert.equal(out.terminalId, 'term-new')
    assert.equal(out.primaryModelId, 'openai/gpt-6.1-sol')
    assert.equal(out.primaryAgent, 'codex')
    assert.equal(out.error, null)
    assert.equal(out.prompt.includes('目标：给项目加导出 CSV'), true)
    assert.equal(out.prompt.includes('主（规划+验收）'), true)
    const launches = host.callsOf('agent.launch')
    assert.equal(launches.length, 1)
    assert.deepEqual(launches[0], { workspaceId: 'ws-1', agent: 'codex', prompt: out.prompt })
    await worker.deactivate()
  })

  test('429 限流：返回 ok=false + 可读 hint，保留 prompt，不自动换模型重发', async () => {
    const host = hostOf({ results: { 'agent.launch': () => { throw hostError('rate_limited', 'too many requests', 1500) } } })
    const worker = await mountWorker(main, { host })
    const result = (await worker.request('fleet.recommend', { goal: '写个脚本', difficulty: 3 })) as AssignmentResult
    const out = await worker.request('fleet.dispatch', { goal: '写个脚本', difficulty: 3, result })
    assert.equal(out.ok, false)
    assert.equal(out.terminalId, null)
    assert.equal(out.primaryModelId, 'openai/gpt-6.1-sol')
    assert.equal(out.error?.code, 'rate_limited')
    assert.equal(out.error?.retryable, true)
    assert.equal(out.error?.retryAfterMs, 1500)
    assert.equal(out.error?.hint.includes('限流'), true)
    assert.equal(out.error?.hint.includes('不会自动换模型重发'), true)
    assert.equal(out.prompt.includes('写个脚本'), true)
    assert.equal(host.callsOf('agent.launch').length, 1)
    await worker.deactivate()
  })

  test('其他失败（unavailable）：retryable 取自 host 错误，仍返回 prompt', async () => {
    const host = hostOf({ results: { 'agent.launch': () => { throw hostError('unavailable', 'agent not ready') } } })
    const worker = await mountWorker(main, { host })
    const result = (await worker.request('fleet.recommend', { goal: '写个脚本', difficulty: 3 })) as AssignmentResult
    const out = await worker.request('fleet.dispatch', { goal: '写个脚本', difficulty: 3, result })
    assert.equal(out.ok, false)
    assert.equal(out.error?.code, 'unavailable')
    assert.equal(out.error?.retryable, true)
    assert.equal(out.error?.hint.includes('不可用'), true)
    await worker.deactivate()
  })

  test('没有聚焦工作区：不调用 agent.launch，返回 no_workspace', async () => {
    const host = hostOf({ results: { 'workspace.readContext': null } })
    const worker = await mountWorker(main, { host })
    const result = (await worker.request('fleet.recommend', { goal: '写个脚本', difficulty: 3 })) as AssignmentResult
    const out = await worker.request('fleet.dispatch', { goal: '写个脚本', difficulty: 3, result })
    assert.equal(out.ok, false)
    assert.equal(out.error?.code, 'no_workspace')
    assert.equal(out.error?.retryable, false)
    assert.equal(host.callsOf('agent.launch').length, 0)
    await worker.deactivate()
  })

  test('主模型绑定的 Agent 已离线：返回 no_primary_agent，不调用 agent.launch', async () => {
    const host = hostOf({
      results: {
        'agents.list': {
          agents: [{ terminalId: 'term-claude', title: 'Claude', agent: 'claude', state: 'done', stateStartedAt: 1 }]
        }
      }
    })
    const worker = await mountWorker(main, { host })
    // 用 codex 当主的推荐结果（构造：锁 codex 模型不现实，直接手工 result）
    const fake: AssignmentResult = {
      goal: '写脚本',
      difficulty: 3,
      mode: 'single-model',
      primary: {
        role: 'primary',
        modelId: 'openai/gpt-6.1-sol',
        name: 'GPT-6.1 Sol',
        providerId: 'openai',
        providerName: 'OpenAI',
        scores: { reasoning: 8, coding: 9, speed: 7, costTier: 4 },
        estimated: false,
        quotaWeight: 100,
        agentKind: 'codex',
        terminalId: 'term-codex',
        agentTitle: 'Codex',
        locked: false,
        sharedWith: ['worker', 'reviewer'],
        reason: '测试'
      },
      worker: null,
      reviewer: null,
      excluded: [],
      workerIneligible: [],
      notices: [],
      summary: '测试',
      computedAt: 1
    }
    const out = await worker.request('fleet.dispatch', { goal: '写脚本', difficulty: 3, result: fake })
    assert.equal(out.ok, false)
    assert.equal(out.error?.code, 'no_primary_agent')
    assert.equal(out.error?.hint.includes('codex'), true)
    assert.equal(out.primaryModelId, 'openai/gpt-6.1-sol')
    assert.equal(out.primaryAgent, 'codex')
    assert.equal(out.prompt.includes('写脚本'), true)
    assert.equal(host.callsOf('agent.launch').length, 0)
    await worker.deactivate()
  })

  test('结果里没有主模型：no_primary_agent', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    const empty: AssignmentResult = {
      goal: 'x',
      difficulty: 3,
      mode: 'no-candidate',
      primary: null,
      worker: null,
      reviewer: null,
      excluded: [],
      workerIneligible: [],
      notices: [{ tone: 'danger', code: 'no-candidate', text: '没有候选' }],
      summary: '无法分工：没有候选',
      computedAt: 1
    }
    const out = await worker.request('fleet.dispatch', { goal: 'x', difficulty: 3, result: empty })
    assert.equal(out.ok, false)
    assert.equal(out.error?.code, 'no_primary_agent')
    assert.equal(out.prompt.includes('没有候选'), true)
    await worker.deactivate()
  })

  test('goal 为空 / 缺 result：拒绝（invalid input）', async () => {
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    await assert.rejects(() => worker.request('fleet.dispatch', { goal: '  ', difficulty: 3, result: {} as AssignmentResult }))
    await worker.deactivate()
  })
})

describe('CC Switch 候选（ccSwitch 扩展字段）', () => {
  test('getState 带上 ccSwitch；openCode2 绑定 CC Switch 里的模型后以估算分进入候选池', async () => {
    const host = hostOf({
      results: {
        'agents.list': {
          agents: [
            { terminalId: 'term-oc', title: 'OpenCode 面板', agent: 'opencode2', state: 'done', stateStartedAt: 1000, sessionId: 's3', task: null }
          ]
        }
      }
    })
    const worker = await mountWorker(main, { host })
    const before = (await worker.request('fleet.getState')) as FleetState & { ccSwitch?: CcSwitchInfo }
    assert.equal(before.ccSwitch?.status, 'available')
    assert.deepEqual(
      before.ccSwitch?.byAgentKind.opencode2.map((c) => c.modelId),
      ['qiniu/minimax/minimax-m4', 'zhipu/glm-5.4']
    )
    assert.equal(before.agentBindings.opencode2, undefined)
    assert.equal(before.models.length, 0)

    const after = (await worker.request('fleet.setAgentBinding', {
      agentKind: 'opencode2',
      modelId: 'qiniu/minimax/minimax-m4'
    })) as FleetState & { ccSwitch?: CcSwitchInfo }
    assert.equal(after.agentBindings.opencode2, 'qiniu/minimax/minimax-m4')
    assert.equal(after.models.length, 1)
    assert.equal(after.models[0].modelId, 'qiniu/minimax/minimax-m4')
    assert.equal(after.models[0].estimated, true)
    assert.equal(after.ccSwitch?.status, 'available')
    // ccSwitch 只含模型名/id，绝不带 CC Switch 配置里的密钥
    assert.equal(JSON.stringify(after.ccSwitch).includes('sk-'), false)
    await worker.deactivate()
  })

  test('CC Switch 读不到时：ccSwitch 标 missing，状态其余部分照常返回', async () => {
    setCcSwitchLoader(async (kinds) => ({
      status: 'missing',
      detail: 'C:/Users/he/.cc-switch/cc-switch.db',
      byAgentKind: Object.fromEntries(kinds.map((k) => [k, []]))
    }))
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    const state = (await worker.request('fleet.getState')) as FleetState & { ccSwitch?: CcSwitchInfo }
    assert.equal(state.ccSwitch?.status, 'missing')
    assert.equal(state.agents.length, 2)
    assert.equal(state.agentBindings.claude, 'anthropic/claude-sonnet-5-6')
    await worker.deactivate()
  })

  test('CC Switch 读取器抛错时：统一兜底成 error 状态，不影响 getState', async () => {
    setCcSwitchLoader(async () => {
      throw new Error('boom')
    })
    const host = hostOf()
    const worker = await mountWorker(main, { host })
    const state = (await worker.request('fleet.getState')) as FleetState & { ccSwitch?: CcSwitchInfo }
    assert.equal(state.ccSwitch?.status, 'error')
    assert.equal(state.ccSwitch?.detail.includes('boom'), true)
    await worker.deactivate()
  })
})
