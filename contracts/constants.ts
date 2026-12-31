// AgentFleet 冻结共享契约 v1：常量、storage key、settings key、端点与阈值。
// contracts/ 目录未经 lily 拍板不得修改。

/** orca.storage 中使用的 key（storage:own）。 */
export const STORAGE_KEYS = {
  /** CatalogSnapshot：models.dev catalog 的本地缓存 */
  catalogCache: 'catalog.cache.v1',
  /** ScoresSnapshot：最近一次从 GitHub 成功拉取的 scores.json */
  scoresCache: 'scores.github.v1',
  /** Record<modelId, ModelScore>：用户覆盖层 */
  overrides: 'scores.overrides.v1',
  /** Record<modelId, number>：用户手动填写的额度权重（0–100），不存默认 100 */
  quotaWeights: 'quota.weights.v1',
  /** Record<agentKind, modelId>：已连接 Agent → 模型绑定 */
  agentBindings: 'agent.bindings.v1',
  /** string：用户锁定的「主」模型 id */
  lockedPrimary: 'primary.locked.v1'
} as const

/** 插件设置（contributes.settings，settings:own）的 key。 */
export const SETTINGS_KEYS = {
  /** GitHub 上 scores.json 的 raw 地址；留空表示只用仓库内置版 */
  scoresUrl: 'scoresUrl'
} as const

/** worker 允许发起网络请求的固定端点（唯一网络请求来源）。 */
export const ENDPOINTS = {
  /** models.dev catalog */
  catalog: 'https://models.dev/api.json'
} as const

/** 额度权重阈值（单位：百分比）。 */
export const QUOTA = {
  /** 低于 5% 硬排除；全池都低于 5% 时仅放行难度 1 任务保底并红字提示 */
  hardExcludeBelow: 5,
  /** 5%–20%（含两端）的模型当「工」时排序权重减半 */
  halfWeightMax: 20
} as const

/** 分工算法阈值。 */
export const DIFFICULTY_RULES = {
  /** 难度 ≥ 4 时，coding 低于全池中位数的模型不能当「工」 */
  hardCodingMedianFrom: 4
} as const

/** 额度权重硬排除下限（含阈值）与取值范围。 */
export const QUOTA_WEIGHT_RANGE = {
  min: 0,
  max: 100,
  default: 100
} as const

/** 四维分取值范围。 */
export const SCORE_RANGE = {
  min: 1,
  max: 10
} as const
