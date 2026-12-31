// 模块 B：分工推荐引擎（纯函数，按 contracts/assignment.ts 的规范实现）。
// 不读时钟以外的外部状态：输入相同 → 输出相同（computedAt 除外）。

import type {
  AssignmentCandidate,
  AssignmentInput,
  AssignmentMode,
  AssignmentNotice,
  AssignmentResult,
  ExcludedCandidate,
  NoticeCode,
  NoticeTone,
  RoleAssignment,
  RoleKey,
  WorkerIneligibleCandidate
} from '../../contracts/assignment'
import { DIFFICULTY_RULES, QUOTA, QUOTA_WEIGHT_RANGE, SCORE_RANGE } from '../../contracts/constants'
import type { Difficulty, ModelScore } from '../../contracts/types'

/** 中位数：升序后奇数取中间，偶数取中间两数平均（可为 x.5）。 */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** 额度权重归一：非数字或越界时按合法范围裁剪，非数字退回默认 100。 */
export function normalizeQuotaWeight(weight: number): number {
  if (typeof weight !== 'number' || !Number.isFinite(weight)) return QUOTA_WEIGHT_RANGE.default
  return Math.min(QUOTA_WEIGHT_RANGE.max, Math.max(QUOTA_WEIGHT_RANGE.min, weight))
}

/** 工的性价比： (coding × 2 + speed) / costTier；costTier 为 0 时按 1 处理（防除零）。 */
export function workerEfficiency(scores: ModelScore): number {
  const coding = scores.coding
  const speed = scores.speed
  const costTier = scores.costTier !== 0 ? scores.costTier : 1
  return (coding * 2 + speed) / costTier
}

/** 额度权重落在 5%–20%（含两端）时排序权重减半。 */
export function isHalfWeighted(quotaWeight: number): boolean {
  const w = normalizeQuotaWeight(quotaWeight)
  return w >= QUOTA.hardExcludeBelow && w <= QUOTA.halfWeightMax
}

/** 工的排序权重 rank(m)：性价比 score(m)，5%–20% 区间减半。 */
export function workerRank(candidate: Pick<AssignmentCandidate, 'scores' | 'quotaWeight'>): number {
  const base = workerEfficiency(candidate.scores)
  const w = normalizeQuotaWeight(candidate.quotaWeight)
  return isHalfWeighted(w) ? base / 2 : base
}

/** 数值格式化：整数不带小数，x.5 保留一位小数。 */
export function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10)
}

/** 保留两位小数的性价比（用于人话理由）。 */
export function formatScore2(n: number): string {
  return n.toFixed(2)
}

function cmpModelId(a: { modelId: string }, b: { modelId: string }): number {
  return a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0
}

/** 主自动选择排序：reasoning 降序 → costTier 升序 → coding 降序 → speed 降序 → modelId 升序。 */
function cmpPrimary(a: AssignmentCandidate, b: AssignmentCandidate): number {
  const as = a.scores
  const bs = b.scores
  return (
    bs.reasoning - as.reasoning ||
    as.costTier - bs.costTier ||
    bs.coding - as.coding ||
    bs.speed - as.speed ||
    cmpModelId(a, b)
  )
}

/** 工排序：rank 降序 → 未减半 score 降序 → coding 降序 → costTier 升序 → reasoning 降序 → modelId 升序。 */
function cmpWorker(a: AssignmentCandidate, b: AssignmentCandidate): number {
  const as = a.scores
  const bs = b.scores
  return (
    workerRank(b) - workerRank(a) ||
    workerEfficiency(bs) - workerEfficiency(as) ||
    bs.coding - as.coding ||
    as.costTier - bs.costTier ||
    bs.reasoning - as.reasoning ||
    cmpModelId(a, b)
  )
}

/** 审排序：reasoning 降序 → costTier 升序 → coding 降序 → modelId 升序。 */
function cmpReviewer(a: AssignmentCandidate, b: AssignmentCandidate): number {
  const as = a.scores
  const bs = b.scores
  return bs.reasoning - as.reasoning || as.costTier - bs.costTier || bs.coding - as.coding || cmpModelId(a, b)
}

function notice(tone: NoticeTone, code: NoticeCode, text: string): AssignmentNotice {
  return { tone, code, text }
}

function toRole(
  candidate: AssignmentCandidate,
  role: RoleKey,
  extra: { locked?: boolean; sharedWith?: RoleKey[]; reason: string }
): RoleAssignment {
  return {
    role,
    modelId: candidate.modelId,
    name: candidate.name,
    providerId: candidate.providerId,
    providerName: candidate.providerName,
    scores: { ...candidate.scores },
    estimated: candidate.estimated,
    quotaWeight: normalizeQuotaWeight(candidate.quotaWeight),
    agentKind: candidate.agentKind,
    terminalId: candidate.terminalId,
    agentTitle: candidate.agentTitle,
    locked: role === 'primary' ? Boolean(extra.locked) : false,
    sharedWith: extra.sharedWith ?? [],
    reason: extra.reason
  }
}

function dedupeCandidates(candidates: AssignmentCandidate[]): AssignmentCandidate[] {
  const seen = new Set<string>()
  const out: AssignmentCandidate[] = []
  for (const c of candidates) {
    if (seen.has(c.modelId)) continue
    seen.add(c.modelId)
    out.push(c)
  }
  return out
}

/** 按规范拼接 summary；兼任/单模型时在对应角色后加标注。 */
function buildSummary(
  mode: AssignmentMode,
  primary: RoleAssignment | null,
  worker: RoleAssignment | null,
  reviewer: RoleAssignment | null,
  reason: string
): string {
  if (mode === 'no-candidate' || !primary || !worker || !reviewer) {
    return `无法分工：${reason}`
  }
  const p = `主：${primary.name}（推理 ${formatNumber(primary.scores.reasoning)} 分）负责拆解验收${primary.sharedWith.length > 0 ? '（兼任）' : ''}`
  const w = `工：${worker.name}（编码 ${formatNumber(worker.scores.coding)} 分、成本档位 ${formatNumber(worker.scores.costTier)}）负责实现${worker.sharedWith.includes('primary') ? '（兼任）' : ''}`
  const r = `审：${reviewer.name}（推理 ${formatNumber(reviewer.scores.reasoning)} 分）复核${reviewer.sharedWith.includes('primary') ? '（兼任）' : ''}`
  if (mode === 'single-model') {
    return `单模型模式 —— ${p}；${w}；${r}`
  }
  return `${p}；${w}；${r}`
}

/**
 * 分工推荐核心函数。
 * 规范见 contracts/assignment.ts 的「算法规范（规范性）」注释。
 */
export function recommend(input: AssignmentInput): AssignmentResult {
  const goal = input.goal
  const difficulty: Difficulty = input.difficulty
  const computedAt = Date.now()

  const quotaNotices: AssignmentNotice[] = []
  const lockNotices: AssignmentNotice[] = []
  const difficultyNotices: AssignmentNotice[] = []
  const degradeNotices: AssignmentNotice[] = []
  const estimateNotices: AssignmentNotice[] = []

  const finish = (
    mode: AssignmentMode,
    primary: RoleAssignment | null,
    worker: RoleAssignment | null,
    reviewer: RoleAssignment | null,
    excluded: ExcludedCandidate[],
    workerIneligible: WorkerIneligibleCandidate[],
    summaryReason: string
  ): AssignmentResult => {
    // 估算分提示：参与分工的模型里只要有估算的，就追加 warning（去重，按 modelId 升序）
    const estimatedParticipants = new Map<string, AssignmentCandidate>()
    for (const role of [primary, worker, reviewer]) {
      if (!role || !role.estimated) continue
      const cand = poolById.get(role.modelId)
      if (cand) estimatedParticipants.set(cand.modelId, cand)
    }
    if (estimatedParticipants.size > 0) {
      const names = [...estimatedParticipants.values()]
        .sort(cmpModelId)
        .map((c) => c.name)
        .join('、')
      estimateNotices.push(
        notice('warning', 'estimated-score-in-use', `以下模型不在评分表里，使用估算分参与分工：${names}`)
      )
    }
    const notices = [
      ...quotaNotices,
      ...lockNotices,
      ...difficultyNotices,
      ...degradeNotices,
      ...estimateNotices
    ]
    return {
      goal,
      difficulty,
      mode,
      primary,
      worker,
      reviewer,
      excluded: [...excluded].sort(cmpModelId),
      workerIneligible: [...workerIneligible].sort(cmpModelId),
      notices,
      summary: buildSummary(mode, primary, worker, reviewer, summaryReason),
      computedAt
    }
  }

  // ===== 候选池 =====
  const P = dedupeCandidates(input.candidates)
  const poolById = new Map<string, AssignmentCandidate>(P.map((c) => [c.modelId, c]))

  if (P.length === 0) {
    quotaNotices.push(notice('danger', 'no-candidate', '没有可用候选：当前没有已连接且绑定了模型的 Agent'))
    return finish('no-candidate', null, null, null, [], [], '没有已连接且绑定了模型的 Agent')
  }

  // ===== 1. 额度硬过滤 =====
  const belowThreshold = P.filter((c) => normalizeQuotaWeight(c.quotaWeight) < QUOTA.hardExcludeBelow)
  const excluded: ExcludedCandidate[] = belowThreshold
    .map((c) => ({
      modelId: c.modelId,
      name: c.name,
      quotaWeight: normalizeQuotaWeight(c.quotaWeight),
      code: 'quota-below-threshold' as const,
      reason: `额度权重 ${formatNumber(normalizeQuotaWeight(c.quotaWeight))}% 低于 ${QUOTA.hardExcludeBelow}%，已排除`
    }))
    .sort(cmpModelId)

  let A: AssignmentCandidate[] = P.filter((c) => normalizeQuotaWeight(c.quotaWeight) >= QUOTA.hardExcludeBelow)

  if (A.length === 0) {
    // 全池都低于阈值
    if (difficulty === 1) {
      A = P
      quotaNotices.push(
        notice(
          'danger',
          'all-below-quota-threshold',
          `全池 ${P.length} 个模型的额度权重都低于 ${QUOTA.hardExcludeBelow}%（最高 ${formatNumber(
            Math.max(...P.map((c) => normalizeQuotaWeight(c.quotaWeight)))
          )}%），仅因任务难度 1 保底放行，请尽快补充额度`
        )
      )
      // 难度 1 保底放行时，不被排除
      excluded.length = 0
    } else {
      const blockedReason = `全池 ${P.length} 个模型的额度权重都低于 ${QUOTA.hardExcludeBelow}%，无法分工；请调高至少 3 个模型的额度权重`
      quotaNotices.push(notice('danger', 'all-below-quota-threshold-blocked', blockedReason))
      return finish('no-candidate', null, null, null, excluded, [], blockedReason)
    }
  }

  // ===== 2. 难度 ≥ 4 的工人限制 =====
  let W: AssignmentCandidate[] = A
  let workerIneligible: WorkerIneligibleCandidate[] = []
  if (difficulty >= DIFFICULTY_RULES.hardCodingMedianFrom) {
    const mid = median(A.map((c) => c.scores.coding))
    const ineligible = A.filter((c) => c.scores.coding < mid)
    workerIneligible = ineligible.map((c) => ({
      modelId: c.modelId,
      name: c.name,
      coding: c.scores.coding,
      medianCoding: mid,
      code: 'coding-below-median' as const,
      reason: `编码 ${formatNumber(c.scores.coding)} 分低于全池中位数 ${formatNumber(mid)}，难度 ${difficulty} 时不能当工`
    }))
    W = A.filter((c) => c.scores.coding >= mid)
    if (workerIneligible.length > 0) {
      difficultyNotices.push(
        notice(
          'info',
          'worker-coding-below-median',
          `难度 ${difficulty}（≥ ${DIFFICULTY_RULES.hardCodingMedianFrom}），编码低于全池中位数 ${formatNumber(mid)} 的模型不能当工：${workerIneligible
            .map((c) => c.name)
            .join('、')}`
        )
      )
    }
  }

  // ===== 3. 主 =====
  const lockedId = input.lockedPrimaryModelId
  let primaryCand: AssignmentCandidate | null = null
  let lockedApplied = false
  if (lockedId) {
    const inA = A.find((c) => c.modelId === lockedId)
    if (inA) {
      primaryCand = inA
      lockedApplied = true
    } else if (excluded.some((e) => e.modelId === lockedId)) {
      const ex = excluded.find((e) => e.modelId === lockedId)!
      lockNotices.push(
        notice(
          'warning',
          'locked-model-excluded',
          `你锁定的主模型 ${ex.name} 已被额度硬排除（${ex.reason}），改用自动选择`
        )
      )
    } else {
      lockNotices.push(
        notice('warning', 'locked-model-not-found', `你锁定的主模型 ${lockedId} 不在当前候选池里，改用自动选择`)
      )
    }
  }
  if (!primaryCand) {
    primaryCand = [...A].sort(cmpPrimary)[0] ?? null
  }
  if (!primaryCand) {
    // 理论上到不了这里（A 非空），兜底防御
    quotaNotices.push(notice('danger', 'no-candidate', '没有可用候选模型'))
    return finish('no-candidate', null, null, null, excluded, workerIneligible, '没有可用候选模型')
  }

  // ===== 6a. 单模型模式 =====
  if (A.length === 1) {
    const c = A[0]
    const locked = lockedApplied && lockedId === c.modelId
    primaryCand = c
    degradeNotices.push(notice('warning', 'single-model-mode', `单模型模式：可用模型只有 ${c.name}，主、工、审都由它兼任`))
    const primary = toRole(c, 'primary', {
      locked,
      sharedWith: ['worker', 'reviewer'],
      reason: `唯一可用模型（推理 ${formatNumber(c.scores.reasoning)} 分、编码 ${formatNumber(
        c.scores.coding
      )} 分），单模型模式下同时担任主、工、审`
    })
    const worker = toRole(c, 'worker', {
      sharedWith: ['primary', 'reviewer'],
      reason: `单模型模式：编码 ${formatNumber(c.scores.coding)} 分、成本档位 ${formatNumber(
        c.scores.costTier
      )}，同时承担实现与自测`
    })
    const reviewer = toRole(c, 'reviewer', {
      sharedWith: ['primary', 'worker'],
      reason: `单模型模式：推理 ${formatNumber(c.scores.reasoning)} 分，同时负责自审与验收清单核对`
    })
    const result = finish('single-model', primary, worker, reviewer, excluded, workerIneligible, '')
    result.summary = `单模型模式：主：${primary.name}（推理 ${formatNumber(primary.scores.reasoning)} 分）负责拆解验收（单模型模式）；工：${worker.name}（编码 ${formatNumber(
      worker.scores.coding
    )} 分、成本档位 ${formatNumber(worker.scores.costTier)}）负责实现（单模型模式）；审：${reviewer.name}（推理 ${formatNumber(
      reviewer.scores.reasoning
    )} 分）复核（单模型模式）`
    return result
  }

  // ===== 4. 工（先算 W' 和 workerCand，再判断降级） =====
  const Wprime = W.filter((c) => c.modelId !== primaryCand!.modelId)
  const workerScoresAll = Wprime.map((c) => workerRank(c))
  const bestRank = workerScoresAll.length > 0 ? Math.max(...workerScoresAll) : 0
  const workerCand = Wprime.length > 0 ? [...Wprime].sort(cmpWorker)[0] : null

  const primaryIsMaxReasoning = A.every((c) => c.scores.reasoning <= primaryCand!.scores.reasoning)
  const primaryReason = lockedApplied
    ? `你锁定的主模型（推理 ${formatNumber(primaryCand.scores.reasoning)} 分），固定负责拆解目标与最终验收`
    : `推理 ${formatNumber(primaryCand.scores.reasoning)} 分${primaryIsMaxReasoning ? '（全池最高）' : ''}，负责拆解目标与最终验收`

  // ===== 6c. A ≥ 2 但 W' 为空：主兼任工和审 =====
  if (!workerCand) {
    degradeNotices.push(
      notice('warning', 'reviewer-shared-with-primary', `没有可当工的模型（难度 ${difficulty} 下其余模型编码均低于中位数），主兼任工和审`)
    )
    const primary = toRole(primaryCand, 'primary', {
      locked: lockedApplied,
      sharedWith: ['worker', 'reviewer'],
      reason: primaryReason
    })
    const worker = toRole(primaryCand, 'worker', {
      sharedWith: ['primary'],
      reason: `没有合格工人，工由主兼任：编码 ${formatNumber(primaryCand.scores.coding)} 分、成本档位 ${formatNumber(
        primaryCand.scores.costTier
      )}`
    })
    const reviewer = toRole(primaryCand, 'reviewer', {
      sharedWith: ['primary'],
      reason: `没有合格工人，审由主兼任，复核实现与验收清单`
    })
    return finish('reviewer-shared', primary, worker, reviewer, excluded, workerIneligible, '')
  }

  // ===== 工的人话理由 =====
  const ws = workerCand.scores
  const eff = workerEfficiency(ws)
  const half = isHalfWeighted(workerCand.quotaWeight)
  const isBest = workerEfficiency(ws) >= Math.max(...Wprime.map((c) => workerEfficiency(c.scores))) && workerRank(workerCand) >= bestRank
  const workerReasonParts: string[] = []
  workerReasonParts.push(
    `编码 ${formatNumber(ws.coding)} 分、速度 ${formatNumber(ws.speed)} 分、成本档位 ${formatNumber(ws.costTier)}，性价比 ${formatScore2(eff)}${
      Wprime.length === 1 ? '（唯一可当工的模型）' : isBest ? '（全池最高）' : ''
    }，负责实现与自测`
  )
  if (half) {
    workerReasonParts.push(
      `额度权重 ${formatNumber(normalizeQuotaWeight(workerCand.quotaWeight))}% 在 ${QUOTA.hardExcludeBelow}%–${QUOTA.halfWeightMax}% 区间，排序权重减半`
    )
  }
  const workerReason = workerReasonParts.join('；')
  const worker = toRole(workerCand, 'worker', { sharedWith: [], reason: workerReason })
  const primaryWithReason = toRole(primaryCand, 'primary', { locked: lockedApplied, sharedWith: [], reason: primaryReason })

  // ===== 5. 审 =====
  const R = A.filter((c) => c.modelId !== primaryCand!.modelId && c.modelId !== workerCand.modelId)
  if (R.length === 0) {
    degradeNotices.push(notice('info', 'reviewer-shared-with-primary', '只有两个可用模型，审由主兼任'))
    primaryWithReason.sharedWith = ['reviewer']
    const reviewer = toRole(primaryCand, 'reviewer', {
      sharedWith: ['primary'],
      reason: '只有两个可用模型，审由主兼任，复核实现与验收清单'
    })
    return finish('reviewer-shared', primaryWithReason, worker, reviewer, excluded, workerIneligible, '')
  }

  const sortedR = [...R].sort(cmpReviewer)
  const reviewerCand = sortedR[Math.floor((sortedR.length - 1) / 2)]
  const reviewer = toRole(reviewerCand, 'reviewer', {
    sharedWith: [],
    reason: `剩余模型里推理 ${formatNumber(reviewerCand.scores.reasoning)} 分处于中档，负责复核实现与验收清单`
  })

  return finish('normal', primaryWithReason, worker, reviewer, excluded, workerIneligible, '')
}
