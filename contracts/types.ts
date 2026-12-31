// AgentFleet 冻结共享契约 v1（波次 0，2026-12-31）。
// contracts/ 目录未经 lily 拍板不得修改；任何子代理只能读，不能改。

/** 四维评分维度。 */
export type ScoreDimension = 'reasoning' | 'coding' | 'speed' | 'costTier'

/** 单个模型的四维分，全部为 1–10 的整数（与 contracts/scores.schema.json 一致）。 */
export interface ModelScore {
  /** 推理：1–10 */
  reasoning: number
  /** 编码：1–10 */
  coding: number
  /** 速度：1–10 */
  speed: number
  /** 成本档位：1 = 最便宜，10 = 最贵（用档位，不用真实单价） */
  costTier: number
}

/** data/scores.json 的完整形状（见 contracts/scores.schema.json）。 */
export interface ScoresFile {
  schemaVersion: 1
  /** YYYY-MM-DD */
  updatedAt: string
  /** key 为 models.dev catalog 的 "<provider>/<modelKey>"，如 "anthropic/claude-opus-5-6" */
  models: Record<string, ModelScore>
}

/** 任务难度：1（很简单）–5（很难），默认 3。 */
export type Difficulty = 1 | 2 | 3 | 4 | 5

/** 从 models.dev catalog 抽出的模型规格子集。 */
export interface ModelSpec {
  /** "<providerId>/<modelKey>"，如 "anthropic/claude-opus-5-6" */
  modelId: string
  /** catalog 的 display name，缺失时回退为 modelId */
  name: string
  providerId: string
  providerName: string
  /** catalog 的 reasoning 布尔标记；catalog 没写时为 null */
  reasoningFlag: boolean | null
  /** 输入价格，USD / 1M tokens；catalog 没写时为 null */
  costInput: number | null
  /** 输出价格，USD / 1M tokens；catalog 没写时为 null */
  costOutput: number | null
  /** 上下文长度（tokens）；catalog 没写时为 null */
  contextLimit: number | null
  /** catalog 的 family 字段；缺失时为 null */
  family: string | null
}

/** 评分来源优先级：用户覆盖 > GitHub 最新版 > 仓库内置版 > 估算兜底。 */
export type ScoreOrigin = 'override' | 'github' | 'builtin' | 'estimate'

/**
 * Orca host `agents.list` 的一条记录（字段与官方 host API 1.11 对齐）。
 * 注意：host API 不返回模型名，模型由面板里用户为 agentKind 绑定的 modelId 决定。
 */
export interface ConnectedAgent {
  terminalId: string | null
  title: string | null
  /** Orca 的 agent kind，如 "claude"、"codex"、"gemini" */
  agentKind: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  stateStartedAt: number
  sessionId: string | null
  taskTitle: string | null
}

/** 面板里的一行模型（四维分可改、估算标注、额度权重）。 */
export interface ModelView {
  /** "<provider>/<modelKey>" */
  modelId: string
  /** 展示名：优先 catalog 的 name，其次 scores 表 key，最后 modelId */
  name: string
  providerId: string
  providerName: string
  family: string | null
  /** catalog 中的规格；catalog 未收录该模型时为 null */
  spec: ModelSpec | null
  /** 生效的四维分：用户覆盖 > GitHub 最新版 > 仓库内置版 > 同系列最低分估算 */
  scores: ModelScore
  /** 未计用户覆盖时的表分数（github/builtin）；不在评分表里（纯估算）时为 null */
  baseScores: ModelScore | null
  scoreOrigin: ScoreOrigin
  /** true = 模型不在评分表里，四维分是按同系列已知模型最低分（或全表最低分）估算的 */
  estimated: boolean
  /** 估算时用到的同系列已知模型 id；非估算时为空数组 */
  estimatedFrom: string[]
  /** 用户是否覆盖过该模型的四维分 */
  hasOverride: boolean
  /** 手动估算的剩余额度百分比，0–100，默认 100 */
  quotaWeight: number
  /** true = 用户没填，当前 100 是默认值 */
  quotaWeightIsDefault: boolean
  /** 绑定了该模型的已连接 Agent kind（去重） */
  agentKinds: string[]
}

/** 评分表（scores.json）来源状态。 */
export interface ScoresStatus {
  /** 当前生效评分表来自 GitHub 最新版还是仓库内置版 */
  origin: 'github' | 'builtin'
  /** true = 拉取 GitHub 失败或未配置 scoresUrl，正在用兜底版本 */
  offline: boolean
  /** 成功从 GitHub 拉取的时间（ISO 8601）；未拉取过为 null */
  fetchedAt: string | null
  /** 当前使用的评分表文件里的 updatedAt（YYYY-MM-DD） */
  updatedAt: string | null
  /** 拉取失败的原因；没有失败为 null */
  error: string | null
}

/** models.dev catalog 来源状态。 */
export interface CatalogStatus {
  /** remote = 本次启动成功拉取；cache = 用上次本地缓存；empty = 无任何数据 */
  origin: 'remote' | 'cache' | 'empty'
  /** true = 拉取失败，正在用上次缓存（面板要标注「离线缓存」和缓存日期） */
  offline: boolean
  /** 该快照从 models.dev 拉取到的时间（ISO 8601） */
  fetchedAt: string | null
  /** 缓存快照的日期（YYYY-MM-DD，取自 fetchedAt） */
  cacheDate: string | null
  /** 拉取失败的原因；没有失败为 null */
  error: string | null
}

/**
 * 面板 ↔ worker 消息里传递的完整状态快照（fleet.getState 及所有 set* 请求的返回值，
 * 也是 fleet.changed 帖子的负载）。
 */
export interface FleetState {
  /** 生成该快照的时间戳（ms） */
  generatedAt: number
  /** 当前聚焦 workspace 的 id（若可取得），用于派活；取不到为 null */
  workspaceId: string | null
  /** Orca host agents.list 返回的已连接 Agent（当前聚焦 workspace） */
  agents: ConnectedAgent[]
  /** agentKind → modelId 的绑定（用户手动为每类 Agent 指定所用模型） */
  agentBindings: Record<string, string>
  /** 已连接 Agent 绑定到的模型去重列表 = 面板「模型列表区」的行 */
  models: ModelView[]
  /** 可选模型目录 = GitHub/内置评分表里的模型 ∪ 已绑定的模型，已合并 catalog 规格与生效分数；用于面板下拉选择 */
  catalog: ModelView[]
  /** 用户覆盖的四维分：modelId → ModelScore */
  overrides: Record<string, ModelScore>
  /** 用户填写的额度权重（只存非默认值）：modelId → 0–100 */
  quotaWeights: Record<string, number>
  /** 用户锁定的「主」模型 id；未锁定为 null */
  lockedPrimaryModelId: string | null
  scoresStatus: ScoresStatus
  catalogStatus: CatalogStatus
  /** 当前生效的 scoresUrl（来自 settings）；未配置为 null */
  scoresUrl: string | null
}

/** worker 持久化到 orca.storage 的 catalog 缓存快照。 */
export interface CatalogSnapshot {
  /** 拉取时间（ISO 8601） */
  fetchedAt: string
  models: ModelSpec[]
}

/** worker 持久化到 orca.storage 的 GitHub 评分表成功快照。 */
export interface ScoresSnapshot {
  /** 成功拉取时间（ISO 8601） */
  fetchedAt: string
  file: ScoresFile
}
