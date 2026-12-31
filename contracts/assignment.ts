// AgentFleet 冻结共享契约 v1：分工推荐（纯函数引擎）的输入 / 输出类型与算法规范。
// 模块 B（src/engine/）按本文件的类型与规范实现 recommend(input): AssignmentResult；
// 模块 C（面板）与 worker 只依赖这里的类型。contracts/ 未经 lily 拍板不得修改。

import type { Difficulty, ModelScore } from './types'

/** 三个角色：主（规划+验收）、工（干活）、审（复核）。 */
export type RoleKey = 'primary' | 'worker' | 'reviewer'

/**
 * 分工模式：
 * - normal          三个角色由三个不同模型担任
 * - reviewer-shared 只有两个可用模型：主、工各一个，审由主兼任并标注
 * - single-model    只有一个可用模型：它同时当主 / 工 / 审，面板明说「单模型模式」
 * - no-candidate    没有可用模型：全池额度权重 < 5% 且任务难度 > 1（或候选池为空）
 */
export type AssignmentMode = 'normal' | 'reviewer-shared' | 'single-model' | 'no-candidate'

/** 进入算法的候选：一个已连接 Agent + 它绑定的模型 + 生效四维分 + 额度权重。 */
export interface AssignmentCandidate {
  /** "<provider>/<modelKey>" */
  modelId: string
  name: string
  providerId: string
  providerName: string
  /** 生效四维分（已合并 用户覆盖 > GitHub/内置 > 估算） */
  scores: ModelScore
  /** 是否为估算分（未知模型兜底） */
  estimated: boolean
  /** 手动估算的剩余额度百分比 0–100，未填按 100 */
  quotaWeight: number
  /** 承载该模型的已连接 Agent kind；没有绑定 Agent 时为 null */
  agentKind: string | null
  /** 该 Agent 的 Orca 终端 id（用于派活）；没有时为 null */
  terminalId: string | null
  /** 该 Agent 在 Orca 里的标题；没有时为 null */
  agentTitle: string | null
}

/** 分工引擎输入。 */
export interface AssignmentInput {
  /** 用户输入的目标一句话 */
  goal: string
  /** 任务难度 1–5 */
  difficulty: Difficulty
  /** 用户锁定的「主」模型 id；未锁定为 null */
  lockedPrimaryModelId: string | null
  /** 候选池（一个模型至多出现一次；由 worker 负责去重） */
  candidates: AssignmentCandidate[]
}

/** 某个角色最终落到哪个模型 + 人话理由。 */
export interface RoleAssignment {
  role: RoleKey
  modelId: string
  name: string
  providerId: string
  providerName: string
  scores: ModelScore
  estimated: boolean
  quotaWeight: number
  agentKind: string | null
  terminalId: string | null
  agentTitle: string | null
  /** 仅主角色可能为 true：这个主是用户锁定的 */
  locked: boolean
  /**
   * 兼任标注（描述该角色由谁兼任）：
   * - normal：三个角色均为 []
   * - reviewer-shared：primary.sharedWith = ['reviewer']，reviewer.sharedWith = ['primary']，worker = []
   * - single-model：三个角色对象同一模型，每个的 sharedWith 为另外两个角色
   * - no-candidate：无角色对象
   */
  sharedWith: RoleKey[]
  /** 人话理由，例如「推理 9 分，全池最高，负责拆解目标与最终验收」 */
  reason: string
}

/** 额度硬排除的原因码。 */
export type ExclusionCode = 'quota-below-threshold'

/** 被硬排除（不能进入任何角色）的候选。 */
export interface ExcludedCandidate {
  modelId: string
  name: string
  quotaWeight: number
  code: ExclusionCode
  /** 人话原因，例如「额度权重 3% 低于 5%，已排除」 */
  reason: string
}

/** 困难任务里不能当「工」的原因码。 */
export type WorkerIneligibleCode = 'coding-below-median'

/** 难度 ≥ 4 时 coding 低于全池中位数、因此不能当「工」的候选（仍可当主 / 审）。 */
export interface WorkerIneligibleCandidate {
  modelId: string
  name: string
  coding: number
  medianCoding: number
  code: WorkerIneligibleCode
  reason: string
}

export type NoticeTone = 'danger' | 'warning' | 'info'

export type NoticeCode =
  /** 全池额度权重都 < 5%：难度 1 任务保底放行（danger 红字） */
  | 'all-below-quota-threshold'
  /** 全池额度权重都 < 5% 且难度 > 1：无法分工（danger 红字） */
  | 'all-below-quota-threshold-blocked'
  /** 用户锁定的主被额度硬排除，已改用自动选择（warning） */
  | 'locked-model-excluded'
  /** 用户锁定的主不在候选池里，已改用自动选择（warning） */
  | 'locked-model-not-found'
  /** 只有两个可用模型：审由主兼任（info） */
  | 'reviewer-shared-with-primary'
  /** 只有一个可用模型：单模型模式（warning） */
  | 'single-model-mode'
  /** 难度 ≥ 4 时有模型因 coding 低于中位数不能当工（info） */
  | 'worker-coding-below-median'
  /** 候选池为空：没有已连接且绑定了模型的 Agent（danger） */
  | 'no-candidate'
  /** 某个参与分工的模型是估算分（warning） */
  | 'estimated-score-in-use'

/** 面板红字 / 提示区用的一条提示。 */
export interface AssignmentNotice {
  tone: NoticeTone
  code: NoticeCode
  text: string
}

/** 分工推荐结果（fleet.recommend 的输出，也是 fleet.dispatch 的输入之一）。 */
export interface AssignmentResult {
  goal: string
  difficulty: Difficulty
  mode: AssignmentMode
  primary: RoleAssignment | null
  worker: RoleAssignment | null
  reviewer: RoleAssignment | null
  /** 被额度权重硬排除的候选（按 modelId 升序） */
  excluded: ExcludedCandidate[]
  /** 难度 ≥ 4 时 coding 低于全池中位数、不能当工的候选（按 modelId 升序）；否则为 [] */
  workerIneligible: WorkerIneligibleCandidate[]
  notices: AssignmentNotice[]
  /** 人话总结，固定格式示例：「主：X（推理 9 分）负责拆解验收；工：Y（编码 8 分、成本档位 2）负责实现；审：Z 复核」 */
  summary: string
  /** 计算时间戳（ms） */
  computedAt: number
}

/*
 * ============================ 算法规范（规范性） ============================
 *
 * 记候选池为 P（input.candidates 去重后）。
 *
 * 1. 硬过滤（先过滤，再排序）——只针对额度：
 *    - quotaWeight < 5（QUOTA.hardExcludeBelow）的候选进入 excluded，原因码 quota-below-threshold。
 *    - 若 P 中全部候选都被排除（即全池都 < 5）：
 *        · difficulty === 1：全部放行保底，并追加 danger 提示 all-below-quota-threshold；
 *        · difficulty > 1 ：可用池为空，追加 danger 提示 all-below-quota-threshold-blocked，
 *          返回 mode = 'no-candidate'，三个角色为 null；excluded 仍列出被排除者。
 *    - P 为空：追加 danger 提示 no-candidate，返回 mode = 'no-candidate'。
 *    记通过额度过滤后的可用池为 A。
 *
 * 2. 难度 ≥ 4 的工人限制（不影响主 / 审）：
 *    - 中位数 medianCoding = A 中所有候选 coding 的中位数（升序后偶数个取中间两数平均，
 *      可为 x.5；若 A 为空不计算）。
 *    - 对 A 中 coding < medianCoding 的候选，不能当「工」：记录到 workerIneligible
 *      （原因码 coding-below-median，reason 形如「编码 6 分低于全池中位数 8，难度 4 时不能当工」），
 *      并追加 info 提示 worker-coding-below-median。
 *    - coding >= medianCoding 的候选才进入「工」的候选集 W。
 *    - difficulty < 4 时 W = A，workerIneligible = []。
 *
 * 3. 主（primary）：
 *    - 若 lockedPrimaryModelId 非空且它在 A 中：直接选它当主，locked = true，
 *      不再自动更换（即使它不是 reasoning 最高）。
 *    - 若 lockedPrimaryModelId 非空但它在 excluded 里：忽略锁定，走自动选择，
 *      追加 warning 提示 locked-model-excluded。
 *    - 若 lockedPrimaryModelId 非空但不在 P 中：忽略锁定，走自动选择，
 *      追加 warning 提示 locked-model-not-found。
 *    - 自动选择：A 中 reasoning 最高者；并列时依次比较：costTier 更低 → coding 更高
 *      → speed 更高 → modelId 字典序升序。
 *
 * 4. 工（worker）：
 *    - 候选集 W' = W 中排除已选为主的那个模型（同一模型不能同时占工和审，主也不兼任工）。
 *    - 性价比 score(m) = (coding × 2 + speed) / costTier；costTier 为 0 时按 1 处理（防除零）。
 *    - 排序权重 rank(m) = score(m)，若 5 <= quotaWeight <= 20（QUOTA.halfWeightMax）则 rank 减半。
 *    - 在 W' 中取 rank 最高者；并列时依次比较：未减半的 score 更高 → coding 更高
 *      → costTier 更低 → reasoning 更高 → modelId 字典序升序。
 *    - 若 W' 为空（例如唯一的可当工模型已被选为主，或难度 ≥ 4 时其他模型 coding 都低于中位数）：
 *      规则 6 的降级处理。
 *
 * 5. 审（reviewer）：
 *    - 候选集 R = A 中排除主和工之后的剩余模型。
 *    - R 为空：审由主兼任（reviewer = 主模型的 RoleAssignment，role 为 'reviewer'，
 *      sharedWith = ['primary']，primary.sharedWith = ['reviewer']，reviewer.locked = false），
 *      mode = 'reviewer-shared'，追加 info 提示 reviewer-shared-with-primary。
 *    - R 非空：按 reasoning 降序、costTier 升序、coding 降序、modelId 升序排序，
 *      取「中间档」= 排序后下标 floor((n - 1) / 2) 的那个（n=1 取唯一；n=2 取 reasoning 较高者；
 *      n=3 取中间；n=4 取第 2 个），mode = 'normal'。
 *
 * 6. 降级：
 *    - 可用池 A 只有 1 个模型：mode = 'single-model'。该模型同时生成 primary、worker、reviewer
 *      三个 RoleAssignment（role 各自正确，sharedWith 为另外两个角色，locked 仅在 primary 上按规则 3，
 *      其余 false），追加 warning 提示 single-model-mode，文案须包含「单模型模式」。
 *    - 可用池 A 恰有 2 个模型：primary 按规则 3，worker 在剩余那个里选（唯一候选，直接选它，
 *      无需比性价比，但仍需满足规则 2：难度 ≥ 4 且它 coding 低于中位数时它已在 workerIneligible 里，
 *      此时走下面「W' 为空」的兜底）；若它是合法工人，则 R 为空 → 按规则 5 审由主兼任，
 *      mode = 'reviewer-shared'。
 *    - 可用池 A ≥ 2 但 W' 为空（没有可当工的模型，或唯一可当工的模型已被选为主）：
 *      退化为「主兼任工和审」：worker 与 reviewer 都用主模型的 RoleAssignment
 *      （role 各自正确，sharedWith 均为 ['primary']；primary.sharedWith = ['worker','reviewer']），
 *      mode = 'reviewer-shared'，追加 warning 提示 reviewer-shared-with-primary
 *      （文案说明没有合格工人，主兼任工和审）。
 *
 * 7. 估算分提示：若参与分工（主/工/审任一）的模型 estimated = true，追加 warning 提示
 *    estimated-score-in-use（文案列出模型名），不阻断分工。
 *
 * 8. 顺序与确定性：所有并列都必须用上面的确定性 tie-break；excluded / workerIneligible 按
 *    modelId 升序；notices 顺序固定为：额度类 → 锁定类 → 难度类 → 降级类 → 估算类。
 *    纯函数：不得读时钟以外的东西（computedAt 可用 Date.now()，测试可只校验其为数字）。
 *
 * 9. 人话理由（reason）必须包含分数的具体数字依据，例如：
 *    - 主：「推理 9 分（全池最高），负责拆解目标与最终验收」；
 *        锁定时：「你锁定的主模型（推理 8 分），固定负责拆解目标与最终验收」。
 *    - 工：「编码 8 分、速度 7 分、成本档位 2，性价比 6.50（全池最高），负责实现与自测」；
 *        权重 5%–20% 时补一句「额度权重 12% 在 5%–20% 区间，排序权重减半」。
 *    - 审：「剩余模型里推理 7 分处于中档，负责复核实现与验收清单」；
 *        兼任时：「只有两个可用模型，审由主兼任，复核实现与验收清单」。
 * 10. summary 固定格式：
 *    「主：<主名>（推理 X 分）负责拆解验收；工：<工名>（编码 Y 分、成本档位 Z）负责实现；审：<审名>（推理 W 分）复核」
 *    兼任/单模型时在对应角色后加「（兼任）」/「（单模型模式）」标注；no-candidate 时给出原因。
 */
