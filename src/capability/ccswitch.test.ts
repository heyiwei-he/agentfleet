// CC Switch 候选解析纯函数单测：不读本机数据库，用合成 providers 行验证映射、提取、脱敏与降级。
import { assert, describe, test } from 'orca/testing'
import {
  buildCcSwitchInfo,
  ccSwitchAppForAgentKind,
  emptyCcSwitchInfo,
  loadCcSwitchInfo,
  opencodeProviderIdsFromConfig,
  setCcSwitchLoader
} from './ccswitch'
import type { CcSwitchProviderRow } from './ccswitch'
import { normalizeModelId } from './defaults'

const MASKED_KEYS = 'sk-SUPER-SECRET-KEY-DO-NOT-LEAK'

function opencodeRow(id: string, name: string, models: string[]): CcSwitchProviderRow {
  return {
    id,
    app_type: 'opencode',
    name,
    is_current: 0,
    settings_config: JSON.stringify({
      npm: '@ai-sdk/openai-compatible',
      options: { baseURL: 'https://example.invalid/v1', apiKey: MASKED_KEYS },
      models: Object.fromEntries(models.map((m) => [m, { name: m.split('/').pop() }]))
    })
  }
}

describe('ccSwitchAppForAgentKind', () => {
  test('opencode 与 opencode2 都映射到 opencode；claude/codex/gemini/grok/dsh 各有对应；未知 kind 返回 null', () => {
    assert.equal(ccSwitchAppForAgentKind('opencode'), 'opencode')
    assert.equal(ccSwitchAppForAgentKind('opencode2'), 'opencode')
    assert.equal(ccSwitchAppForAgentKind('claude'), 'claude')
    assert.equal(ccSwitchAppForAgentKind('codex'), 'codex')
    assert.equal(ccSwitchAppForAgentKind('gemini'), 'gemini')
    assert.equal(ccSwitchAppForAgentKind('grok'), 'grokbuild')
    assert.equal(ccSwitchAppForAgentKind('dsh'), 'dsh')
    assert.equal(ccSwitchAppForAgentKind('muse'), null)
    assert.equal(ccSwitchAppForAgentKind('toString'), null)
  })
})

describe('buildCcSwitchInfo：opencode / dsh', () => {
  test('把 opencode 各供应商的 models 拼成 provider/model，并保留展示名', () => {
    const rows = [
      opencodeRow('qiniu', 'Qiniu', ['deepseek/deepseek-v4.1-flash-1214', 'minimax/minimax-m4']),
      opencodeRow('zhipu', 'Zhipu GLM', ['glm-5.4', 'glm-5.3-flash'])
    ]
    const info = buildCcSwitchInfo(rows, ['opencode2'])
    assert.equal(info.status, 'available')
    assert.deepEqual(
      info.byAgentKind.opencode2.map((c) => c.modelId),
      ['qiniu/deepseek/deepseek-v4.1-flash-1214', 'qiniu/minimax/minimax-m4', 'zhipu/glm-5.4', 'zhipu/glm-5.3-flash']
    )
    assert.equal(info.byAgentKind.opencode2[0].providerName, 'Qiniu')
    assert.equal(info.byAgentKind.opencode2[1].name, 'minimax-m4')
    // 所有候选都是合法绑定形状（provider/model，允许 model 段带 /）
    for (const c of info.byAgentKind.opencode2) assert.equal(normalizeModelId(c.modelId), c.modelId)
    // 脱敏：输出（会进面板状态）绝不包含 settings_config 里的 API Key
    assert.equal(JSON.stringify(info).includes(MASKED_KEYS), false)
  })

  test('只保留已连接且能映射到 CC Switch 应用的 agentKind；没有配置的应用返回空数组', () => {
    const rows = [opencodeRow('zhipu', 'Zhipu GLM', ['glm-5.4'])]
    const info = buildCcSwitchInfo(rows, ['opencode2', 'muse', 'claude', 'codex', 'gemini', 'grok', 'dsh'])
    assert.deepEqual(Object.keys(info.byAgentKind).sort(), ['claude', 'codex', 'dsh', 'gemini', 'grok', 'opencode2'])
    assert.deepEqual(info.byAgentKind.claude, [])
    assert.deepEqual(info.byAgentKind.dsh, [])
    assert.equal(info.byAgentKind.opencode2.length, 1)
  })

  test('opencode 只保留实际写进 opencode 配置的供应商（opencodeProviderIds 过滤）', () => {
    const rows = [
      opencodeRow('qiniu', 'Qiniu', ['minimax/minimax-m4']),
      opencodeRow('zhipu', 'Zhipu GLM', ['glm-5.4']),
      opencodeRow('amd', 'AMD', ['Qwen4-35B-A3B'])
    ]
    const filtered = buildCcSwitchInfo(rows, ['opencode2'], { opencodeProviderIds: ['qiniu', 'amd'] })
    assert.deepEqual(
      filtered.byAgentKind.opencode2.map((c) => c.modelId),
      ['qiniu/minimax/minimax-m4', 'amd/Qwen4-35B-A3B']
    )
    // 配置里一个供应商都没写 → 不列任何 opencode 模型（不再回退到全部 CC Switch 行）
    const none = buildCcSwitchInfo(rows, ['opencode2'], { opencodeProviderIds: [] })
    assert.deepEqual(none.byAgentKind.opencode2, [])
    // 没传（读不到 opencode 配置）→ 保持原有行为，用 CC Switch 全部 opencode 行
    const all = buildCcSwitchInfo(rows, ['opencode2'], {})
    assert.equal(all.byAgentKind.opencode2.length, 3)
    // 过滤只影响 opencode，不影响 dsh（dsh 仍取全部行）
    const dshRows: CcSwitchProviderRow[] = [
      { id: 'genesis', app_type: 'dsh', name: 'Genesis', is_current: 0, settings_config: JSON.stringify({ models: { 'kimi-k3.1-pro': { name: 'kimi-k3.1-pro' } } }) }
    ]
    const mixed = buildCcSwitchInfo([...rows, ...dshRows], ['opencode2', 'dsh'], { opencodeProviderIds: ['qiniu'] })
    assert.deepEqual(mixed.byAgentKind.opencode2.map((c) => c.modelId), ['qiniu/minimax/minimax-m4'])
    assert.deepEqual(mixed.byAgentKind.dsh.map((c) => c.modelId), ['genesis/kimi-k3.1-pro'])
  })

  test('opencodeProviderIdsFromConfig：只认顶层 provider 对象的键；缺文件/坏 JSON/无 provider 返回 null', () => {
    assert.deepEqual(
      opencodeProviderIdsFromConfig(JSON.stringify({ provider: { qiniu: {}, amd: {} }, model: 'x' })),
      ['qiniu', 'amd']
    )
    assert.deepEqual(opencodeProviderIdsFromConfig(JSON.stringify({ provider: {} })), [])
    assert.equal(opencodeProviderIdsFromConfig(JSON.stringify({ mcp: {} })), null)
    assert.equal(opencodeProviderIdsFromConfig(JSON.stringify({ provider: ['qiniu'] })), null)
    assert.equal(opencodeProviderIdsFromConfig(null), null)
    assert.equal(opencodeProviderIdsFromConfig('{not json'), null)
  })

  test('settings_config 不是合法 JSON 或 models 缺失时忽略该行，不抛错', () => {
    const rows: CcSwitchProviderRow[] = [
      { id: 'broken', app_type: 'opencode', name: 'Broken', settings_config: '{not json', is_current: 0 },
      { id: 'nomodels', app_type: 'opencode', name: 'NoModels', settings_config: '{"options":{}}', is_current: 0 }
    ]
    const info = buildCcSwitchInfo(rows, ['opencode'])
    assert.deepEqual(info.byAgentKind.opencode, [])
  })
})

describe('buildCcSwitchInfo：codex / claude / gemini / grok', () => {
  test('codex：取 is_current 供应商的 model 与 model_provider，并读取 model_catalog_json 里的 slug；不读密钥行', () => {
    const rows: CcSwitchProviderRow[] = [
      { id: 'codex-official', app_type: 'codex', name: 'OpenAI Official', settings_config: '{"auth":"{}","config":""}', is_current: 0 },
      {
        id: 'default',
        app_type: 'codex',
        name: 'default',
        is_current: 1,
        settings_config: JSON.stringify({
          auth: MASKED_KEYS,
          config: [
            'model = "deepseek-flash"',
            'model_provider = "strata"',
            'model_catalog_json = "C:/Users/he/.codex/models.json"',
            'experimental_bearer_token = "sk-should-not-leak"'
          ].join('\n')
        })
      }
    ]
    const files: Record<string, string> = {
      'C:/Users/he/.codex/models.json': JSON.stringify({
        models: [
          { slug: 'deepseek-flash', display_name: 'DeepSeek-Flash' },
          { slug: 'gpt-9-codex', display_name: 'GPT-9 Codex' },
          { display_name: 'no slug' }
        ]
      })
    }
    const info = buildCcSwitchInfo(rows, ['codex'], { readTextFile: (p) => files[p] ?? null })
    assert.deepEqual(
      info.byAgentKind.codex.map((c) => c.modelId),
      ['strata/deepseek-flash', 'strata/gpt-9-codex']
    )
    assert.equal(info.byAgentKind.codex[0].name, 'deepseek-flash')
    assert.equal(info.byAgentKind.codex[1].name, 'GPT-9 Codex')
    const dumped = JSON.stringify(info)
    assert.equal(dumped.includes(MASKED_KEYS), false)
    assert.equal(dumped.includes('sk-should-not-leak'), false)
  })

  test('claude：只认模型相关 env 变量（补 anthropic/ 前缀），忽略 BASE_URL / TOKEN / KEY', () => {
    const rows: CcSwitchProviderRow[] = [
      {
        id: 'relay',
        app_type: 'claude',
        name: 'Relay',
        is_current: 1,
        settings_config: JSON.stringify({
          env: {
            ANTHROPIC_MODEL: 'claude-opus-5-6',
            ANTHROPIC_DEFAULT_SONNET_MODEL: 'anthropic/claude-sonnet-5-6',
            ANTHROPIC_DEFAULT_HAIKU_MODEL: '',
            ANTHROPIC_BASE_URL: 'https://relay.invalid',
            ANTHROPIC_AUTH_TOKEN: MASKED_KEYS
          }
        })
      }
    ]
    const info = buildCcSwitchInfo(rows, ['claude'])
    assert.deepEqual(
      info.byAgentKind.claude.map((c) => c.modelId),
      ['anthropic/claude-opus-5-6', 'anthropic/claude-sonnet-5-6']
    )
    const dumped = JSON.stringify(info)
    assert.equal(dumped.includes('relay.invalid'), false)
    assert.equal(dumped.includes(MASKED_KEYS), false)
  })

  test('gemini / grok 从 env 取模型并补默认 provider 前缀；没有当前行时回退取全部行', () => {
    const rows: CcSwitchProviderRow[] = [
      { id: 'g1', app_type: 'gemini', name: 'Google', is_current: 0, settings_config: JSON.stringify({ env: { GEMINI_MODEL: 'gemini-3.1-pro-preview' } }) },
      { id: 'k1', app_type: 'grokbuild', name: 'Grok', is_current: 0, settings_config: JSON.stringify({ env: { GROK_MODEL: 'grok-4.7' } }) }
    ]
    const info = buildCcSwitchInfo(rows, ['gemini', 'grok'])
    assert.deepEqual(info.byAgentKind.gemini.map((c) => c.modelId), ['google/gemini-3.1-pro-preview'])
    assert.deepEqual(info.byAgentKind.grok.map((c) => c.modelId), ['xai/grok-4.7'])
  })
})

describe('loadCcSwitchInfo 降级', () => {
  test('注入的读取器抛错时返回 status=error 的 info，不向上抛', async () => {
    setCcSwitchLoader(async () => {
      throw new Error('db locked')
    })
    try {
      const info = await loadCcSwitchInfo(['claude'])
      assert.equal(info.status, 'error')
      assert.equal(info.detail.includes('db locked'), true)
      assert.deepEqual(info.byAgentKind.claude, [])
    } finally {
      setCcSwitchLoader(null)
    }
  })

  test('emptyCcSwitchInfo 只给可映射的 kind 建空候选', () => {
    const info = emptyCcSwitchInfo('missing', 'no db', ['claude', 'muse'])
    assert.equal(info.status, 'missing')
    assert.deepEqual(Object.keys(info.byAgentKind), ['claude'])
  })
})
