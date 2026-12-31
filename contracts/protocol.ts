// AgentFleet 冻结共享契约 v1：面板 ↔ worker 的消息格式（请求名、入参、返回值、事件）。
// 模块 C 只通过这里声明的名称与 worker 通信；worker 用 orca.panels.handle / orca.panels.post 实现。
// contracts/ 未经 lily 拍板不得修改。

import type { AssignmentResult } from './assignment'
import type { Difficulty, FleetState, ModelScore } from './types'

/** 派活失败的原因（面板在状态/错误提示区展示，必须给出具体原因并保留推荐结果）。 */
export interface DispatchError {
  /** Orca host 的错误码，如 rate_limited / unavailable / action_failed / no_workspace / no_primary_agent */
  code: string
  /** 原始可读信息（来自 host 或 worker） */
  message: string
  /** 是否值得稍后重试（rate_limited / unavailable / timeout 为 true） */
  retryable: boolean
  /** 限流时 host 给的等待毫秒数；没有为 null */
  retryAfterMs: number | null
  /** 给用户看的中文提示，例如「请求被限流（429），请稍后重试；不会自动换模型重发」 */
  hint: string
}

/** 一键派活的结果。ok=false 时也返回 prompt，面板据此保留推荐结果并显示 error。 */
export interface DispatchResult {
  ok: boolean
  /** host agent.launch 返回的新终端 id；失败为 null */
  terminalId: string | null
  /** 被派活的主模型 id；未派活为 null */
  primaryModelId: string | null
  /** 主 Agent 的 Orca agent kind（传给 host agent.launch 的 agent 字段）；未派活为 null */
  primaryAgent: string | null
  /** 拼出的派活提示词（无论成功失败都返回，便于面板核对/复制） */
  prompt: string
  error: DispatchError | null
  dispatchedAt: number
}

/**
 * 面板 → worker 的请求（plugin.request）。返回类型统一为 Promise<output>。
 * 约定的行为：
 * - fleet.getState：读取当前状态。worker 首次被请求时触发启动流程（拉 catalog / scores，失败用缓存或内置版）；
 *   input.refresh === true 时强制重新拉取远程数据。input.workspaceId 用于指定 workspace，省略则用当前聚焦 workspace。
 * - fleet.refreshScores / fleet.refreshCatalog：强制重新拉取对应远程数据并返回最新状态。
 * - fleet.set*：写入 storage 后返回最新 FleetState，并向所有打开的面板 post 'fleet.changed'。
 * - fleet.recommend：用当前状态（已连接 Agent + 绑定 + 生效分数 + 额度权重 + 主锁定）组装候选池，调用分工引擎返回结果；
 *   不写 storage。候选池 = 每个「已连接且已绑定模型」的 Agent 一条 AssignmentCandidate；
 *   同一个 modelId 只保留一条（优先保留 terminalId 非空、agentKind 按 agentKind 字典序最小的那条），
 *   并在 result 的 notices 之外由 worker 负责去重。若 goal 去掉首尾空白后为空，抛 code='invalid_input' 的 Error。
 * - fleet.dispatch：用 input.result 的 primary 找对应的已连接 Agent，调用 host agent.launch({ workspaceId, agent, prompt })
 *   派活。失败不抛错，返回 ok=false + error（保留 prompt）。429 / rate_limited 时 hint 必须提示稍后重试，
 *   且不得自动换模型重发。
 */
export interface FleetRequests {
  'fleet.getState': {
    input: { workspaceId?: string; refresh?: boolean } | undefined
    output: FleetState
  }
  'fleet.refreshScores': {
    input: Record<string, never> | undefined
    output: FleetState
  }
  'fleet.refreshCatalog': {
    input: Record<string, never> | undefined
    output: FleetState
  }
  'fleet.setQuotaWeight': {
    /** weight=null 表示恢复默认 100（删除用户值） */
    input: { modelId: string; weight: number | null }
    output: FleetState
  }
  'fleet.setOverride': {
    /** scores 必须是四维 1–10 整数；不合法抛 code='invalid_input' */
    input: { modelId: string; scores: ModelScore }
    output: FleetState
  }
  'fleet.clearOverride': {
    input: { modelId: string }
    output: FleetState
  }
  'fleet.setLockedPrimary': {
    /** modelId=null 取消锁定 */
    input: { modelId: string | null }
    output: FleetState
  }
  'fleet.setAgentBinding': {
    /** modelId=null 取消该 agentKind 的模型绑定 */
    input: { agentKind: string; modelId: string | null }
    output: FleetState
  }
  'fleet.recommend': {
    input: { goal: string; difficulty: Difficulty }
    output: AssignmentResult
  }
  'fleet.dispatch': {
    input: { goal: string; difficulty: Difficulty; result: AssignmentResult }
    output: DispatchResult
  }
}

/** worker → 面板 的推送（orca.panels.post）。 */
export interface FleetPanelEvents {
  /** 任何 set* 写入成功后推送最新完整状态 */
  'fleet.changed': { state: FleetState }
}

/** worker handler 抛出 Error 时使用的 code 约定。 */
export type FleetErrorCode = 'invalid_input' | 'not_ready' | 'internal'
