// 模块 A 单测：catalog 解析/缓存、scores 校验/回退、估算分、覆盖层优先级、默认绑定。
import { describe, test } from 'orca/testing'
import { STORAGE_KEYS } from '../../contracts/constants'
import type { ModelSpec, ScoresFile } from '../../contracts/types'
import { BUILTIN_SCORES } from './builtin-scores'
import {
  CATALOG_STORAGE_BUDGET_BYTES,
  catalogChunkKey,
  loadCatalog,
  parseCatalog,
  readCatalogCache,
  readCatalogSnapshot,
  splitByUtf8Bytes,
  writeCatalogCache
} from './catalog'
import { normalizeModelId, resolveEffectiveBindings } from './defaults'
import { deriveFamily, estimateScores } from './estimate'
import type { FetchLike, KVStore } from './io'
import { loadScores, validateScoresFile } from './scores'
import { buildModelView, buildViews } from './table'
import type { TableContext } from './table'

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`断言失败：${msg}`)
}

function eq<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) throw new Error(`断言失败：${msg}；期望 ${String(expected)}，实际 ${String(actual)}`)
}

function memKv(initial: Record<string, unknown> = {}): KVStore & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = { ...initial }
  return {
    data,
    get: async (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    set: async (key, value) => {
      data[key] = value
    }
  }
}

function fetchSequence(responses: { url: string; ok?: boolean; status?: number; body?: unknown; throws?: string }[]): FetchLike {
  return async (url) => {
    const hit = responses.find((r) => url.startsWith(r.url))
    if (!hit) throw new Error(`未预期的请求：${url}`)
    if (hit.throws) throw new Error(hit.throws)
    return {
      ok: hit.ok !== false,
      status: hit.status ?? (hit.ok === false ? 500 : 200),
      json: async () => hit.body
    }
  }
}

const SAMPLE_API = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    models: {
      'claude-sonnet-5-6': {
        name: 'Claude Sonnet 5.6',
        family: 'claude-sonnet',
        reasoning: true,
        cost: { input: 2, output: 10 },
        limit: { context: 1000000, output: 128000 }
      },
      'claude-weird': { name: '', cost: {}, limit: {} }
    }
  },
  acme: {
    id: 'acme',
    models: {
      'no-name-model': { family: 'acme-x', cost: { input: 1 }, limit: { context: 8000 } }
    }
  }
}

describe('catalog 解析与缓存', () => {
  test('parseCatalog 抽出 ModelSpec 子集，缺字段按契约回退', () => {
    const specs = parseCatalog(SAMPLE_API)
    eq(specs.length, 3, '3 个模型')
    const sonnet = specs.find((s) => s.modelId === 'anthropic/claude-sonnet-5-6')!
    eq(sonnet.name, 'Claude Sonnet 5.6', 'name')
    eq(sonnet.providerId, 'anthropic', 'providerId')
    eq(sonnet.providerName, 'Anthropic', 'providerName')
    eq(sonnet.reasoningFlag, true, 'reasoningFlag')
    eq(sonnet.costInput, 2, 'costInput')
    eq(sonnet.costOutput, 10, 'costOutput')
    eq(sonnet.contextLimit, 1000000, 'contextLimit')
    eq(sonnet.family, 'claude-sonnet', 'family')

    const weird = specs.find((s) => s.modelId === 'anthropic/claude-weird')!
    eq(weird.name, 'anthropic/claude-weird', '空 name 回退 modelId')
    eq(weird.reasoningFlag, null, '缺 reasoning → null')
    eq(weird.costInput, null, '缺 cost.input → null')
    eq(weird.contextLimit, null, '缺 limit.context → null')
    eq(weird.family, null, '缺 family → null')

    const noname = specs.find((s) => s.modelId === 'acme/no-name-model')!
    eq(noname.name, 'acme/no-name-model', '缺 name → modelId')
    eq(noname.providerName, 'acme', '缺 provider.name → providerId')
    eq(noname.costOutput, null, '缺 cost.output → null')
    eq(parseCatalog(null).length, 0, '非对象 → []')
    eq(parseCatalog({ x: { models: 'oops' } }).length, 0, 'models 非对象 → 跳过')
  })

  test('loadCatalog 成功：origin=remote，写缓存快照', async () => {
    const kv = memKv()
    const res = await loadCatalog({
      kv,
      fetchImpl: fetchSequence([{ url: 'https://models.dev/api.json', body: SAMPLE_API }]),
      now: () => Date.parse('2026-12-31T03:00:00.000Z')
    })
    eq(res.status.origin, 'remote', 'origin')
    eq(res.status.offline, false, 'offline')
    eq(res.status.cacheDate, '2026-12-31', 'cacheDate')
    eq(res.specs.length, 3, 'specs 数量')
    const snap = readCatalogSnapshot(kv.data[STORAGE_KEYS.catalogCache])
    assert(snap && snap.models.length === 3, '缓存快照已写入')
  })

  test('loadCatalog 拉取失败但有缓存：origin=cache、offline=true、带缓存日期', async () => {
    const kv = memKv({
      [STORAGE_KEYS.catalogCache]: {
        fetchedAt: '2026-12-30T03:00:00.000Z',
        models: parseCatalog(SAMPLE_API)
      }
    })
    const res = await loadCatalog({ kv, fetchImpl: fetchSequence([{ url: 'https://models.dev', throws: 'getaddrinfo ENOTFOUND' }]) })
    eq(res.status.origin, 'cache', 'origin')
    eq(res.status.offline, true, 'offline')
    eq(res.status.cacheDate, '2026-12-30', '缓存日期')
    assert(res.status.error?.includes('ENOTFOUND') === true, 'error 带原因')
    eq(res.specs.length, 3, '用缓存 specs')
  })

  test('loadCatalog 拉取失败且无缓存：origin=empty', async () => {
    const res = await loadCatalog({ kv: memKv(), fetchImpl: fetchSequence([{ url: 'https://models.dev', throws: 'offline' }]) })
    eq(res.status.origin, 'empty', 'origin')
    eq(res.status.offline, true, 'offline')
    eq(res.specs.length, 0, '无 specs')
  })

  test('loadCatalog HTTP 非 200 或空目录视为失败', async () => {
    let res = await loadCatalog({
      kv: memKv(),
      fetchImpl: fetchSequence([{ url: 'https://models.dev', ok: false, status: 503 }])
    })
    eq(res.status.origin, 'empty', 'HTTP 503 → empty')
    assert(res.status.error?.includes('503') === true, 'error 含状态码')

    res = await loadCatalog({ kv: memKv(), fetchImpl: fetchSequence([{ url: 'https://models.dev', body: {} }]) })
    eq(res.status.origin, 'empty', '空目录 → empty')
    assert(res.status.error?.includes('为空') === true, 'error 说明为空')
  })

  test('splitByUtf8Bytes 按字节切块且不切坏多字节字符', () => {
    const text = '模型abc模型abc模型'
    const chunks = splitByUtf8Bytes(text, 8)
    assert(chunks.length > 1, '被切成多块')
    eq(chunks.join(''), text, '拼回原文')
    for (const c of chunks) assert(new TextEncoder().encode(c).length <= 8, '每块不超过字节预算')
  })

  test('大 catalog 快照自动分块写入（每块 ≤ 256 KiB），离线时可完整读回', async () => {
    const bigSpecs: ModelSpec[] = []
    for (let i = 0; i < 4000; i++) {
      bigSpecs.push({
        modelId: `acme/model-${i}`,
        name: `测试模型 ${i}`,
        providerId: 'acme',
        providerName: 'Acme 实验室',
        reasoningFlag: true,
        costInput: 1,
        costOutput: 2,
        contextLimit: 128000,
        family: 'acme-x'
      })
    }
    const snapshot = { fetchedAt: '2026-12-31T03:00:00.000Z', models: bigSpecs }
    const data: Record<string, unknown> = {}
    const limitedKv: KVStore & { data: Record<string, unknown> } = {
      data,
      get: async (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
      set: async (k, v) => {
        if (new TextEncoder().encode(JSON.stringify(v)).length > 262144) throw new Error('value exceeds 262144 bytes')
        data[k] = v
      }
    }
    await writeCatalogCache(limitedKv, snapshot)
    const manifest = data[STORAGE_KEYS.catalogCache] as { chunked?: boolean; chunkCount?: number }
    eq(manifest.chunked, true, '主键存 manifest')
    assert((manifest.chunkCount ?? 0) >= 2, '分成多块')
    for (let i = 0; i < (manifest.chunkCount ?? 0); i++) {
      const chunk = data[catalogChunkKey(i)]
      assert(typeof chunk === 'string', `chunk ${i} 是字符串`)
      const bytes = new TextEncoder().encode(chunk as string).length
      assert(bytes <= 262144, `chunk ${i} 不超过 256 KiB（实际 ${bytes}）`)
      assert((chunk as string).length > 0 && bytes <= CATALOG_STORAGE_BUDGET_BYTES, '不超过预算')
    }
    const back = await readCatalogCache(limitedKv)
    assert(back && back.models.length === 4000, '读回 4000 个模型')
    eq(back!.fetchedAt, snapshot.fetchedAt, 'fetchedAt 保留')

    // 模拟重启后离线：只靠分块缓存加载
    const offline = await loadCatalog({
      kv: limitedKv,
      fetchImpl: fetchSequence([{ url: 'https://models.dev', throws: 'offline' }])
    })
    eq(offline.status.origin, 'cache', '离线用缓存')
    eq(offline.status.offline, true, 'offline')
    eq(offline.status.cacheDate, '2026-12-31', '缓存日期')
    eq(offline.specs.length, 4000, '缓存里 4000 个模型')
  })

  test('分块缓存缺块视为不可用（不抛异常）', async () => {
    const data: Record<string, unknown> = {
      [STORAGE_KEYS.catalogCache]: { chunked: true, fetchedAt: '2026-12-31T00:00:00.000Z', chunkCount: 2 },
      [catalogChunkKey(0)]: '[{"modelId":"a' // 只有半块
    }
    const kv: KVStore = { get: async (k) => (k in data ? data[k] : null), set: async () => {} }
    eq(await readCatalogCache(kv), null, '缺块返回 null')
  })

  test('缓存写入失败（storage 配额）不丢弃本次拉到的目录', async () => {
    const kv: KVStore = {
      get: async () => null,
      set: async () => {
        throw new Error('value exceeds 262144 bytes')
      }
    }
    const res = await loadCatalog({
      kv,
      fetchImpl: fetchSequence([{ url: 'https://models.dev/api.json', body: SAMPLE_API }])
    })
    eq(res.status.origin, 'remote', '仍为 remote')
    eq(res.status.offline, false, 'offline=false')
    eq(res.status.error, null, '无错误')
    eq(res.specs.length, 3, '拿到 specs')
  })
})

describe('scores 校验与回退', () => {
  const valid: ScoresFile = {
    schemaVersion: 1,
    updatedAt: '2026-12-31',
    models: { 'acme/m1': { reasoning: 8, coding: 7, speed: 6, costTier: 2 } }
  }

  test('validateScoresFile 接受合法文件并按 schema 拒绝非法输入', () => {
    const ok = validateScoresFile(valid)
    assert(ok.file && ok.error === null, '合法文件通过')
    assert(validateScoresFile({ ...valid, schemaVersion: 2 }).error !== null, 'schemaVersion 必须为 1')
    assert(validateScoresFile({ ...valid, updatedAt: '2026/12/31' }).error !== null, 'updatedAt 格式')
    assert(validateScoresFile({ ...valid, extra: 1 }).error !== null, '多余字段拒绝')
    assert(validateScoresFile({ ...valid, models: {} }).error !== null, 'models 不能为空')
    assert(
      validateScoresFile({ ...valid, models: { 'Bad Id': { reasoning: 1, coding: 1, speed: 1, costTier: 1 } } }).error !== null,
      '非法模型 id'
    )
    assert(
      validateScoresFile({ ...valid, models: { 'acme/m1': { reasoning: 11, coding: 1, speed: 1, costTier: 1 } } }).error !== null,
      '分数越界'
    )
    assert(
      validateScoresFile({ ...valid, models: { 'acme/m1': { reasoning: 5.5, coding: 1, speed: 1, costTier: 1 } } }).error !== null,
      '分数必须整数'
    )
    assert(
      validateScoresFile({ ...valid, models: { 'acme/m1': { reasoning: 1, coding: 1, speed: 1, costTier: 1, x: 1 } } })
        .error !== null,
      '多余分数维度拒绝'
    )
  })

  test('loadScores 未配置 scoresUrl：只用内置版（offline=true、error=null）', async () => {
    const res = await loadScores({
      kv: memKv(),
      fetchImpl: () => {
        throw new Error('不该发网络请求')
      },
      scoresUrl: null,
      builtin: BUILTIN_SCORES
    })
    eq(res.status.origin, 'builtin', 'origin')
    eq(res.status.offline, true, 'offline（未配置）')
    eq(res.status.error, null, '未配置不算错误')
    eq(res.status.fetchedAt, null, '未拉取过')
    eq(res.file.updatedAt, BUILTIN_SCORES.updatedAt, '内置版')
  })

  test('loadScores 拉取成功：origin=github、写缓存', async () => {
    const kv = memKv()
    const res = await loadScores({
      kv,
      fetchImpl: fetchSequence([{ url: 'https://raw.githubusercontent.com/', body: valid }]),
      scoresUrl: 'https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json',
      builtin: BUILTIN_SCORES,
      now: () => Date.parse('2026-12-31T04:00:00.000Z')
    })
    eq(res.status.origin, 'github', 'origin')
    eq(res.status.offline, false, 'offline')
    eq(res.status.updatedAt, '2026-12-31', 'updatedAt 来自文件')
    eq(res.file.models['acme/m1'].coding, 7, '用 GitHub 文件')
    assert(kv.data[STORAGE_KEYS.scoresCache] !== undefined, '已缓存')
  })

  test('loadScores 拉取失败：优先回退上次成功缓存（origin=github、offline=true）', async () => {
    const kv = memKv({
      [STORAGE_KEYS.scoresCache]: { fetchedAt: '2026-12-29T04:00:00.000Z', file: valid }
    })
    const res = await loadScores({
      kv,
      fetchImpl: fetchSequence([{ url: 'https://raw.githubusercontent.com/', throws: 'network down' }]),
      scoresUrl: 'https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json',
      builtin: BUILTIN_SCORES
    })
    eq(res.status.origin, 'github', 'origin 仍是 github（缓存来自 github）')
    eq(res.status.offline, true, 'offline')
    eq(res.status.fetchedAt, '2026-12-29T04:00:00.000Z', '缓存拉取时间')
    eq(res.file.models['acme/m1'].reasoning, 8, '用缓存文件')
    assert(res.status.error?.includes('network down') === true, 'error 带原因')
  })

  test('loadScores 拉取失败且无缓存 / 文件非法：回退内置版并标 offline', async () => {
    let res = await loadScores({
      kv: memKv(),
      fetchImpl: fetchSequence([{ url: 'https://raw.githubusercontent.com/', throws: 'offline' }]),
      scoresUrl: 'https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json',
      builtin: BUILTIN_SCORES
    })
    eq(res.status.origin, 'builtin', 'origin')
    eq(res.status.offline, true, 'offline')
    eq(res.file.updatedAt, BUILTIN_SCORES.updatedAt, '内置版')

    res = await loadScores({
      kv: memKv(),
      fetchImpl: fetchSequence([{ url: 'https://raw.githubusercontent.com/', body: { schemaVersion: 9 } }]),
      scoresUrl: 'https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json',
      builtin: BUILTIN_SCORES
    })
    eq(res.status.origin, 'builtin', '非法文件也回退内置版')
    assert(res.status.error?.includes('校验失败') === true, 'error 说明校验失败')
  })
})

describe('估算分与生效分数优先级', () => {
  const specOfMap = new Map<string, ModelSpec>([
    [
      'anthropic/claude-sonnet-5-6',
      {
        modelId: 'anthropic/claude-sonnet-5-6',
        name: 'Claude Sonnet 5.6',
        providerId: 'anthropic',
        providerName: 'Anthropic',
        reasoningFlag: true,
        costInput: 2,
        costOutput: 10,
        contextLimit: 1000000,
        family: 'claude-sonnet'
      }
    ],
    [
      'anthropic/claude-new',
      {
        modelId: 'anthropic/claude-new',
        name: 'Claude New',
        providerId: 'anthropic',
        providerName: 'Anthropic',
        reasoningFlag: true,
        costInput: 1,
        costOutput: 2,
        contextLimit: 100000,
        family: 'claude-sonnet'
      }
    ]
  ])

  test('deriveFamily 从 modelId 推导系列名', () => {
    eq(deriveFamily('acme/foo-bar-3-1'), 'foo-bar', '数字段之前的部分')
    eq(deriveFamily('acme/Foo-Bar'), 'foo-bar', '小写')
    eq(deriveFamily('gpt-5-mini'), 'gpt', '无 provider 前缀')
    eq(deriveFamily('MiniMax-M4'), 'minimax', '首段含数字后的兜底')
  })

  test('estimateScores 优先同系列最低分，没有同系列取全表最低分', () => {
    const table = {
      'anthropic/claude-sonnet-5-6': { reasoning: 8, coding: 9, speed: 7, costTier: 5 },
      'anthropic/claude-haiku-5-5': { reasoning: 6, coding: 6, speed: 10, costTier: 1 },
      'openai/gpt-6': { reasoning: 10, coding: 9, speed: 5, costTier: 8 }
    }
    // claude-new 与 claude-sonnet-5-6 同为 family=claude-sonnet；claude-haiku 无 spec → deriveFamily('claude-haiku') 不同
    const est = estimateScores('anthropic/claude-new', specOfMap.get('anthropic/claude-new'), table, (id) => specOfMap.get(id))
    eq(est.fromSameSeries, true, '命中同系列')
    eq(est.scores.reasoning, 8, '同系列最低 reasoning')
    eq(est.scores.costTier, 5, '同系列最低 costTier')
    eq(est.estimatedFrom.join(','), 'anthropic/claude-sonnet-5-6', 'estimatedFrom')

    // 未知系列 → 全表最低分
    const est2 = estimateScores('mystery/zzz-1', null, table, (id) => specOfMap.get(id))
    eq(est2.fromSameSeries, false, '无同系列')
    eq(est2.scores.reasoning, 6, '全表最低 reasoning')
    eq(est2.scores.coding, 6, '全表最低 coding')
    eq(est2.scores.speed, 5, '全表最低 speed')
    eq(est2.scores.costTier, 1, '全表最低 costTier')
    eq(est2.estimatedFrom.length, 3, '全表 ids 升序')
  })

  function ctx(overrides: TableContext['overrides'] = {}, quotaWeights: Record<string, number> = {}): TableContext {
    const tableModels = { 'anthropic/claude-sonnet-5-6': { reasoning: 8, coding: 9, speed: 7, costTier: 5 } }
    const specs = new Map<string, ModelSpec>()
    specs.set('anthropic/claude-sonnet-5-6', specOfMap.get('anthropic/claude-sonnet-5-6')!)
    specs.set('anthropic/claude-new', specOfMap.get('anthropic/claude-new')!)
    return {
      tableOrigin: 'github',
      tableModels,
      overrides,
      quotaWeights,
      specs,
      bindingsByModel: new Map([['anthropic/claude-new', ['claude']]])
    }
  }

  test('buildModelView：评分表模型用 github 分，未覆盖 hasOverride=false、默认额度 100', () => {
    const v = buildModelView('anthropic/claude-sonnet-5-6', ctx())
    eq(v.scoreOrigin, 'github', 'origin')
    eq(v.name, 'Claude Sonnet 5.6', '名字取 catalog')
    eq(v.estimated, false, '不估算')
    eq(v.hasOverride, false, '无覆盖')
    eq(v.baseScores?.coding, 9, 'baseScores')
    eq(v.quotaWeight, 100, '默认 100')
    eq(v.quotaWeightIsDefault, true, '默认标记')
    eq(v.agentKinds.length, 0, '无绑定')
  })

  test('buildModelView：用户覆盖优先于 github 分，baseScores 保留表分数', () => {
    const override = { reasoning: 10, coding: 10, speed: 10, costTier: 1 }
    const v = buildModelView('anthropic/claude-sonnet-5-6', ctx({ 'anthropic/claude-sonnet-5-6': override }))
    eq(v.scoreOrigin, 'override', 'origin override')
    eq(v.hasOverride, true, 'hasOverride')
    eq(v.scores.reasoning, 10, '生效分是覆盖值')
    eq(v.baseScores?.reasoning, 8, 'baseScores 仍是表分')
    eq(v.estimated, false, '不是估算')
  })

  test('buildModelView：不在评分表里的模型按同系列最低分估算并标注', () => {
    const v = buildModelView('anthropic/claude-new', ctx())
    eq(v.scoreOrigin, 'estimate', 'origin estimate')
    eq(v.estimated, true, 'estimated=true')
    eq(v.baseScores, null, 'baseScores=null')
    eq(v.scores.reasoning, 8, '同系列最低分')
    eq(v.estimatedFrom.join(','), 'anthropic/claude-sonnet-5-6', 'estimatedFrom')
    eq(v.agentKinds.join(','), 'claude', 'agentKinds 来自绑定反查')
    eq(v.name, 'Claude New', '名字取 catalog')
  })

  test('buildModelView：额度权重来自 quotaWeights，越界裁剪且非默认', () => {
    const v = buildModelView('anthropic/claude-sonnet-5-6', ctx({}, { 'anthropic/claude-sonnet-5-6': 120 }))
    eq(v.quotaWeight, 100, '越界裁剪到 100')
    eq(v.quotaWeightIsDefault, false, '用户填过就不算默认')
    const v2 = buildModelView('anthropic/claude-sonnet-5-6', ctx({}, { 'anthropic/claude-sonnet-5-6': 3 }))
    eq(v2.quotaWeight, 3, '值保留')
  })

  test('buildViews：models 是已绑定模型，catalog = 评分表 ∪ 已绑定，均升序', () => {
    const c = ctx()
    c.tableModels['openai/gpt-6'] = { reasoning: 10, coding: 9, speed: 5, costTier: 8 }
    const views = buildViews(c, { claude: 'anthropic/claude-new', codex: 'anthropic/claude-sonnet-5-6' })
    eq(views.models.map((m) => m.modelId).join(','), 'anthropic/claude-new,anthropic/claude-sonnet-5-6', 'models 升序')
    eq(
      views.catalog.map((m) => m.modelId).join(','),
      'anthropic/claude-new,anthropic/claude-sonnet-5-6,openai/gpt-6',
      'catalog = 评分表 ∪ 已绑定'
    )
  })
})

describe('Agent 绑定解析（不自动套默认模型）', () => {
  test('normalizeModelId：接受 provider/model，拒绝空串、空格与缺少 / 的输入', () => {
    eq(normalizeModelId('  openai/gpt-6.1-sol  '), 'openai/gpt-6.1-sol', 'trim 后保留')
    eq(normalizeModelId('openrouter/anthropic/claude-sonnet-5-6'), 'openrouter/anthropic/claude-sonnet-5-6', '多段 / 允许')
    eq(normalizeModelId(''), null, '空串拒绝')
    eq(normalizeModelId('gpt-6.1-sol'), null, '缺 / 拒绝')
    eq(normalizeModelId('/gpt'), null, '缺 provider 拒绝')
    eq(normalizeModelId('openai/'), null, '缺 model 拒绝')
    eq(normalizeModelId('openai/gpt 6'), null, '含空格拒绝')
  })

  test('resolveEffectiveBindings：只认显式存过的非空绑定；没存过不猜默认；存空串 = 不绑定', () => {
    const eff = resolveEffectiveBindings(
      { claude: 'deepseek/deepseek-v4-pro', codex: '', opencode2: 'openai/custom-model' },
      ['claude', 'codex', 'gemini', 'opencode2']
    )
    eq(eff.claude, 'deepseek/deepseek-v4-pro', '用户选过的模型生效')
    eq(Object.prototype.hasOwnProperty.call(eff, 'codex'), false, '显式不绑定 → 不进候选池')
    eq(Object.prototype.hasOwnProperty.call(eff, 'gemini'), false, '没存过 → 不自动给默认模型')
    eq(eff.opencode2, 'openai/custom-model', '自定义模型 id 原样保留（走估算）')
    const eff2 = resolveEffectiveBindings({}, ['claude', 'codex'])
    eq(Object.keys(eff2).length, 0, 'storage 为空 → 没有任何绑定')
  })
})
