// `orca plugin check` 渲染场景：每个场景用 requests 顶替 worker，避免 check 时真的联网。
// 覆盖：无 Agent 的空状态、就绪（三角色/目录/评分在线）、离线缓存 + 内置评分兜底。
import { defineCheck } from 'orca/testing'
import { emptyState, readyState } from './test-support/fixtures'

export default defineCheck({
  fresh: {
    requests: {
      'fleet.getState': emptyState()
    }
  },
  ready: {
    requests: {
      'fleet.getState': readyState()
    }
  },
  offline: {
    requests: {
      'fleet.getState': readyState({
        scoresStatus: { origin: 'builtin', offline: true, fetchedAt: null, updatedAt: '2026-12-31', error: 'fetch failed' },
        catalogStatus: {
          origin: 'cache',
          offline: true,
          fetchedAt: '2026-12-30T02:00:00.000Z',
          cacheDate: '2026-12-30',
          error: 'offline'
        },
        agents: [
          {
            terminalId: 'term-claude',
            title: 'Claude 面板',
            agentKind: 'claude',
            state: 'working',
            stateStartedAt: 1767000000000,
            sessionId: 'sess-1',
            taskTitle: null
          }
        ],
        agentBindings: { claude: 'anthropic/claude-opus-5-6' },
        models: readyState().models.filter((m) => m.modelId === 'anthropic/claude-opus-5-6')
      })
    }
  }
})
