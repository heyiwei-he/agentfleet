// 模块 B 单测：分工引擎（contracts/assignment.ts 规范逐条覆盖）。
import { describe, test } from 'orca/testing'
import type { AssignmentCandidate } from '../../contracts/assignment'
import { median, recommend, workerEfficiency, workerRank, formatNumber } from './recommend'

function cand(
  modelId: string,
  s: { r: number; c: number; sp: number; t: number },
  extra: Partial<AssignmentCandidate> = {}
): AssignmentCandidate {
  const providerId = modelId.split('/')[0]
  return {
    modelId,
    name: extra.name ?? modelId,
    providerId,
    providerName: providerId,
    scores: { reasoning: s.r, coding: s.c, speed: s.sp, costTier: s.t },
    estimated: false,
    quotaWeight: 100,
    agentKind: null,
    terminalId: null,
    agentTitle: null,
    ...extra
  }
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`断言失败：${msg}`)
}

function eq<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) throw new Error(`断言失败：${msg}；期望 ${String(expected)}，实际 ${String(actual)}`)
}

const GOAL = '给项目加一个导出 CSV 的脚本'

describe('分工引擎：基础选择', () => {
  test('自动选主（推理最高）+ 性价比选工 + 剩余中档当审', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/opus', { r: 10, c: 9, sp: 5, t: 6 }, { name: 'Opus' }),
        cand('a/sonnet', { r: 8, c: 9, sp: 7, t: 5 }, { name: 'Sonnet' }),
        cand('d/flash', { r: 7, c: 7, sp: 9, t: 1 }, { name: 'Flash' })
      ]
    })
    eq(res.mode, 'normal', 'mode')
    eq(res.primary?.modelId, 'a/opus', '主应为推理最高')
    eq(res.worker?.modelId, 'd/flash', '工应为性价比最高（(7*2+9)/1=23）')
    eq(res.reviewer?.modelId, 'a/sonnet', '审应为剩余唯一模型')
    eq(res.primary?.locked, false, '未锁定')
    eq(res.primary?.sharedWith.length, 0, 'normal 无兼任')
    assert(res.primary?.reason.includes('推理 10 分'), '主理由含分数')
    assert(res.primary?.reason.includes('全池最高'), '主理由标注最高')
    assert(res.worker?.reason.includes('编码 7 分、速度 9 分、成本档位 1'), '工理由含编码/速度/成本档位')
    assert(res.worker?.reason.includes('性价比 23.00'), '工理由含性价比')
    eq(
      res.summary,
      '主：Opus（推理 10 分）负责拆解验收；工：Flash（编码 7 分、成本档位 1）负责实现；审：Sonnet（推理 8 分）复核',
      'summary 固定格式'
    )
    eq(typeof res.computedAt, 'number', 'computedAt 是数字')
  })

  test('主并列 tie-break：costTier 低 → coding 高 → speed 高 → modelId 升序', () => {
    // reasoning 都 9；costTier 低的赢
    let res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('p/high-cost', { r: 9, c: 9, sp: 9, t: 5 }),
        cand('p/low-cost', { r: 9, c: 5, sp: 5, t: 3 })
      ]
    })
    eq(res.primary?.modelId, 'p/low-cost', 'costTier 更低者当主')

    // costTier 也相同 → coding 高者
    res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('p/a', { r: 9, c: 6, sp: 9, t: 4 }),
        cand('p/b', { r: 9, c: 8, sp: 5, t: 4 })
      ]
    })
    eq(res.primary?.modelId, 'p/b', 'coding 更高者当主')

    // coding 同 → speed 高者
    res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('p/a', { r: 9, c: 8, sp: 5, t: 4 }),
        cand('p/b', { r: 9, c: 8, sp: 7, t: 4 })
      ]
    })
    eq(res.primary?.modelId, 'p/b', 'speed 更高者当主')

    // 全同 → modelId 升序
    res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [cand('p/z', { r: 9, c: 8, sp: 7, t: 4 }), cand('p/a', { r: 9, c: 8, sp: 7, t: 4 })]
    })
    eq(res.primary?.modelId, 'p/a', '全同取 modelId 字典序小者')
  })

  test('性价比计算：costTier=0 按 1 处理（防除零）', () => {
    eq(workerEfficiency({ reasoning: 1, coding: 8, speed: 7, costTier: 0 }), 23, 'costTier 0 按 1')
    eq(formatNumber(8.5), '8.5', 'formatNumber 半整数')
  })

  test('工并列 tie-break：未减半 score → coding → costTier 低 → reasoning → modelId', () => {
    // 两个性价比相同 20： (8*2+4)/1=20; (9*2+2)/1=20 → coding 9 的赢
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('p/boss', { r: 10, c: 5, sp: 5, t: 8 }),
        cand('w/one', { r: 6, c: 8, sp: 4, t: 1 }),
        cand('w/two', { r: 6, c: 9, sp: 2, t: 1 }),
        cand('p/rev', { r: 7, c: 6, sp: 6, t: 3 })
      ]
    })
    eq(res.primary?.modelId, 'p/boss', '主是推理 10 的 boss')
    eq(res.worker?.modelId, 'w/two', '性价比并列时 coding 高者当工')
  })
})

describe('分工引擎：额度权重', () => {
  test('额度 < 5% 进入 excluded（按 modelId 升序），不参与任何角色', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('z/low', { r: 10, c: 10, sp: 10, t: 1 }, { quotaWeight: 3 }),
        cand('a/low2', { r: 10, c: 10, sp: 10, t: 1 }, { quotaWeight: 4.9 }),
        cand('m/ok', { r: 6, c: 6, sp: 6, t: 3 }, { quotaWeight: 5 }),
        cand('m/rev', { r: 7, c: 6, sp: 5, t: 4 }),
        cand('n/ok2', { r: 5, c: 5, sp: 9, t: 1 })
      ]
    })
    eq(res.excluded.length, 2, '两个被排除')
    eq(res.excluded[0].modelId, 'a/low2', 'excluded 按 modelId 升序（第一）')
    eq(res.excluded[1].modelId, 'z/low', 'excluded 按 modelId 升序（第二）')
    eq(res.excluded[0].code, 'quota-below-threshold', '排除原因码')
    assert(res.excluded[0].reason.includes('5%'), '排除理由含阈值')
    eq(res.primary?.modelId, 'm/rev', '主是可用池里推理最高的 m/rev')
    eq(res.worker?.modelId, 'n/ok2', '可当工的是 n/ok2（性价比最高）')
    eq(res.mode, 'normal', '三模型 normal')
    eq(res.notices.length, 0, '没有其他提示')
  })

  test('全池 < 5% 且难度 1：全部放行保底 + danger 提示', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 1,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/one', { r: 8, c: 8, sp: 7, t: 3 }, { quotaWeight: 2 }),
        cand('b/two', { r: 6, c: 7, sp: 9, t: 1 }, { quotaWeight: 1 }),
        cand('c/three', { r: 5, c: 6, sp: 8, t: 1 }, { quotaWeight: 1 })
      ]
    })
    eq(res.mode, 'normal', '难度 1 保底放行后正常分工')
    eq(res.excluded.length, 0, '保底放行不列 excluded')
    eq(res.primary?.modelId, 'a/one', '主是推理更高者')
    eq(res.worker?.modelId, 'b/two', '工时性价比最高者')
    eq(res.reviewer?.modelId, 'c/three', '审是剩余模型')
    eq(res.notices.length, 1, '一条 danger 提示')
    eq(res.notices[0].tone, 'danger', '额度提示是 danger 且排最前')
    eq(res.notices[0].code, 'all-below-quota-threshold', '提示码')
  })

  test('全池 < 5% 且难度 > 1：no-candidate，列出被排除者', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 2,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/one', { r: 8, c: 8, sp: 7, t: 3 }, { quotaWeight: 2 }),
        cand('b/two', { r: 6, c: 7, sp: 9, t: 1 }, { quotaWeight: 0 })
      ]
    })
    eq(res.mode, 'no-candidate', 'mode')
    eq(res.primary, null, '无主')
    eq(res.worker, null, '无工')
    eq(res.reviewer, null, '无审')
    eq(res.excluded.length, 2, 'excluded 列出全部')
    eq(res.notices[0].code, 'all-below-quota-threshold-blocked', '提示码')
    eq(res.notices[0].tone, 'danger', '提示是 danger')
    assert(res.summary.startsWith('无法分工：'), 'summary 给出原因')
  })

  test('空候选池：no-candidate + no-candidate 提示', () => {
    const res = recommend({ goal: GOAL, difficulty: 3, lockedPrimaryModelId: null, candidates: [] })
    eq(res.mode, 'no-candidate', 'mode')
    eq(res.notices[0].code, 'no-candidate', '提示码')
    eq(res.notices[0].tone, 'danger', 'danger')
  })

  test('额度 5%–20%（含两端）当工时排序权重减半', () => {
    // w/half: (9*2+9)/2=13.5，权重 15 → rank 6.75；w/full: (8*2+8)/2=12，权重 100 → rank 12
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('p/p', { r: 10, c: 5, sp: 5, t: 9 }),
        cand('w/half', { r: 7, c: 9, sp: 9, t: 2 }, { quotaWeight: 15 }),
        cand('w/full', { r: 7, c: 8, sp: 8, t: 2 }),
        cand('r/rev', { r: 6, c: 6, sp: 6, t: 3 })
      ]
    })
    eq(workerRank({ scores: { reasoning: 7, coding: 9, speed: 9, costTier: 2 }, quotaWeight: 15 }), 6.75, '15% 权重减半')
    eq(res.worker?.modelId, 'w/full', '减半后 w/full 胜出')
    assert(res.worker?.reason.includes('性价比 12.00') === true, '工理由含未减半性价比')
  })

  test('本应胜出的工权重在 5%–20% 区间时，理由补一句排序权重减半', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('p/p', { r: 10, c: 5, sp: 5, t: 9 }),
        cand('w/x', { r: 7, c: 9, sp: 9, t: 2 }, { quotaWeight: 20 }),
        cand('w/y', { r: 7, c: 8, sp: 8, t: 2 })
      ]
    })
    // w/x 原始 13.5 减半 6.75 < w/y 原始 12 → w/y 当工；但 w/x 未胜出
    eq(res.worker?.modelId, 'w/y', 'w/y 当工')
    // 把 w/y 改成权重更低使 w/x 胜出：新比值 w/x rank=(9*2+9)/1? 换 costTier 1 → 27/2=13.5，w/y 12 → w/x 胜
    const res2 = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('p/p', { r: 10, c: 5, sp: 5, t: 9 }),
        cand('w/x', { r: 7, c: 9, sp: 9, t: 1 }, { quotaWeight: 20 }),
        cand('w/y', { r: 7, c: 8, sp: 8, t: 2 })
      ]
    })
    // w/x 减半后 13.5 > w/y 12，仍胜出
    eq(res2.worker?.modelId, 'w/x', 'w/x 减半后仍胜出')
    assert(
      res2.worker?.reason.includes('额度权重 20% 在 5%–20% 区间，排序权重减半') === true,
      '理由补减半说明'
    )
  })
})

describe('分工引擎：锁定主模型', () => {
  const base = () => [
    cand('a/top', { r: 10, c: 9, sp: 5, t: 6 }),
    cand('b/mid', { r: 8, c: 9, sp: 7, t: 5 }),
    cand('c/flash', { r: 7, c: 7, sp: 9, t: 1 })
  ]

  test('锁定在可用池里的模型：即使不是推理最高也当主，locked=true', () => {
    const res = recommend({ goal: GOAL, difficulty: 3, lockedPrimaryModelId: 'b/mid', candidates: base() })
    eq(res.primary?.modelId, 'b/mid', '锁定生效')
    eq(res.primary?.locked, true, 'locked 标记')
    assert(res.primary?.reason.includes('你锁定的主模型（推理 8 分）') === true, '锁定理由')
    eq(res.worker?.modelId, 'c/flash', '工仍是性价比最高的 c/flash')
    eq(res.worker?.locked, false, '工 locked=false')
    eq(res.reviewer?.modelId, 'a/top', '审是剩余唯一 a/top')
    eq(res.notices.length, 0, '无提示')
  })

  test('锁定的模型被额度排除：warning locked-model-excluded + 自动选择', () => {
    const candidates = base()
    candidates[0].quotaWeight = 2 // a/top 被排除
    const res = recommend({ goal: GOAL, difficulty: 3, lockedPrimaryModelId: 'a/top', candidates })
    eq(res.primary?.modelId, 'b/mid', '自动选择推理最高的 b/mid')
    eq(res.primary?.locked, false, 'locked=false')
    eq(res.notices[0].code, 'locked-model-excluded', '提示码')
    eq(res.notices[0].tone, 'warning', 'warning')
  })

  test('锁定的模型不在候选池：warning locked-model-not-found + 自动选择', () => {
    const res = recommend({ goal: GOAL, difficulty: 3, lockedPrimaryModelId: 'x/ghost', candidates: base() })
    eq(res.primary?.modelId, 'a/top', '自动选择')
    eq(res.notices[0].code, 'locked-model-not-found', '提示码')
    eq(res.notices[0].tone, 'warning', 'warning')
  })

  test('提示顺序：额度 → 锁定 → 难度 → 降级 → 估算', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 4,
      lockedPrimaryModelId: 'x/ghost',
      candidates: [
        cand('a/top', { r: 10, c: 9, sp: 5, t: 6 }, { estimated: true, name: 'Top' }),
        cand('b/low', { r: 6, c: 5, sp: 9, t: 1 }),
        cand('c/out', { r: 6, c: 9, sp: 9, t: 3 }, { quotaWeight: 1 })
      ]
    })
    const codes = res.notices.map((n) => n.code)
    eq(codes[0], 'locked-model-not-found', '锁定类在前')
    eq(codes[1], 'worker-coding-below-median', '难度类在锁定后')
    eq(codes[codes.length - 1], 'estimated-score-in-use', '估算类在最后')
    // 两个可用模型 a/top(9)、b/low(5)：中位数 7 → b/low 编码 5 < 7 不能当工 → 主兼任工和审
    eq(res.mode, 'reviewer-shared', '降级模式')
    eq(codes.indexOf('reviewer-shared-with-primary'), 2, '降级类在难度后')
  })
})

describe('分工引擎：难度 ≥ 4 的工人限制', () => {
  test('中位数计算：偶数个取中间两数平均（可为 x.5）', () => {
    eq(median([9, 8]), 8.5, '两个偶数')
    eq(median([9, 8, 5]), 8, '三个奇数')
    eq(median([5, 8, 9, 10]), 8.5, '四个偶数')
    eq(median([7]), 7, '单个')
  })

  test('难度 4：coding 低于中位数者不能当工，进 workerIneligible + info 提示', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 4,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/top', { r: 10, c: 9, sp: 5, t: 6 }),
        cand('b/mid', { r: 8, c: 8, sp: 7, t: 5 }),
        cand('c/weak', { r: 6, c: 5, sp: 10, t: 1 }, { name: 'Weak' }),
        cand('d/good', { r: 7, c: 9, sp: 6, t: 2 }, { name: 'Good' })
      ]
    })
    // coding 排序 [5, 8, 9, 9] → 中位数 8.5 → c/weak(5)、b/mid(8) 都不能当工
    eq(res.workerIneligible.length, 2, '两个不能当工')
    eq(res.workerIneligible[0].modelId, 'b/mid', '按 modelId 升序第一')
    eq(res.workerIneligible[0].medianCoding, 8.5, '中位数 8.5')
    eq(res.workerIneligible[0].code, 'coding-below-median', '原因码')
    assert(res.workerIneligible[0].reason.includes('中位数 8.5'), '理由含中位数')
    eq(res.primary?.modelId, 'a/top', '主仍是推理最高')
    eq(res.worker?.modelId, 'd/good', '工是唯一达标的 d/good')
    const notice = res.notices.find((n) => n.code === 'worker-coding-below-median')
    assert(notice && notice.tone === 'info', 'info 提示')
    eq(res.reviewer?.modelId, 'b/mid', '审从剩余 A（含不能当工的 b/mid）里按中档选')
  })

  test('难度 3 时不做中位数限制（workerIneligible 为空）', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/top', { r: 10, c: 9, sp: 5, t: 6 }),
        cand('c/weak', { r: 6, c: 5, sp: 10, t: 1 })
      ]
    })
    eq(res.workerIneligible.length, 0, '无限制')
    eq(res.worker?.modelId, 'c/weak', 'c/weak 可以当工')
  })
})

describe('分工引擎：降级与兼任', () => {
  test('单模型：single-model，三角色同模型，sharedWith 各含另两角色，文案含「单模型模式」', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 2,
      lockedPrimaryModelId: null,
      candidates: [cand('a/only', { r: 8, c: 7, sp: 6, t: 4 }, { name: 'Only' })]
    })
    eq(res.mode, 'single-model', 'mode')
    eq(res.primary?.modelId, 'a/only', '主')
    eq(res.worker?.modelId, 'a/only', '工')
    eq(res.reviewer?.modelId, 'a/only', '审')
    eq(res.primary?.role, 'primary', 'primary.role')
    eq(res.worker?.role, 'worker', 'worker.role')
    eq(res.reviewer?.role, 'reviewer', 'reviewer.role')
    eq(res.primary?.sharedWith.join(','), 'worker,reviewer', 'primary.sharedWith')
    eq(res.worker?.sharedWith.join(','), 'primary,reviewer', 'worker.sharedWith')
    eq(res.reviewer?.sharedWith.join(','), 'primary,worker', 'reviewer.sharedWith')
    eq(res.primary?.locked, false, 'locked false')
    eq(res.worker?.locked, false, 'worker.locked false')
    eq(res.reviewer?.locked, false, 'reviewer.locked false')
    const notice = res.notices.find((n) => n.code === 'single-model-mode')
    assert(notice && notice.tone === 'warning' && notice.text.includes('单模型模式'), '单模型模式 warning')
    assert(res.summary.includes('单模型模式'), 'summary 含「单模型模式」')
  })

  test('单模型且用户锁定它：primary.locked = true', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 2,
      lockedPrimaryModelId: 'a/only',
      candidates: [cand('a/only', { r: 8, c: 7, sp: 6, t: 4 })]
    })
    eq(res.mode, 'single-model', 'mode')
    eq(res.primary?.locked, true, '锁定标记保留')
    eq(res.reviewer?.locked, false, '其他角色 locked false')
  })

  test('恰有两个可用模型：主 + 工，审由主兼任，mode=reviewer-shared + info 提示', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/top', { r: 9, c: 9, sp: 5, t: 6 }),
        cand('b/flash', { r: 7, c: 7, sp: 9, t: 1 })
      ]
    })
    eq(res.mode, 'reviewer-shared', 'mode')
    eq(res.primary?.modelId, 'a/top', '主')
    eq(res.worker?.modelId, 'b/flash', '工')
    eq(res.reviewer?.modelId, 'a/top', '审由主兼任')
    eq(res.primary?.sharedWith.join(','), 'reviewer', 'primary.sharedWith')
    eq(res.reviewer?.sharedWith.join(','), 'primary', 'reviewer.sharedWith')
    eq(res.worker?.sharedWith.length, 0, 'worker 无兼任')
    eq(res.reviewer?.locked, false, '审 locked=false')
    const notice = res.notices.find((n) => n.code === 'reviewer-shared-with-primary')
    assert(notice && notice.tone === 'info', 'info 提示')
    assert(res.reviewer?.reason.includes('只有两个可用模型，审由主兼任') === true, '审兼任理由')
    assert(res.summary.includes('审：') && res.summary.includes('复核（兼任）'), 'summary 标注兼任')
  })

  test('A ≥ 2 但 W\' 为空（难度 4 其他模型都不达标）：主兼任工和审，mode=reviewer-shared + warning', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 5,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/top', { r: 10, c: 9, sp: 5, t: 6 }),
        cand('b/weak', { r: 8, c: 6, sp: 9, t: 1 })
      ]
    })
    // 中位数 7.5 → b/weak(6) 不能当工；唯一能当工的是主 → W' 为空
    eq(res.workerIneligible.length, 1, 'b/weak 不能当工')
    eq(res.mode, 'reviewer-shared', 'mode')
    eq(res.primary?.modelId, 'a/top', '主')
    eq(res.worker?.modelId, 'a/top', '工由主兼任')
    eq(res.reviewer?.modelId, 'a/top', '审由主兼任')
    eq(res.primary?.sharedWith.join(','), 'worker,reviewer', 'primary.sharedWith')
    eq(res.worker?.sharedWith.join(','), 'primary', 'worker.sharedWith')
    eq(res.reviewer?.sharedWith.join(','), 'primary', 'reviewer.sharedWith')
    eq(res.worker?.locked, false, 'worker locked=false')
    eq(res.reviewer?.locked, false, 'reviewer locked=false')
    const notice = res.notices.find((n) => n.code === 'reviewer-shared-with-primary')
    assert(notice && notice.tone === 'warning', 'warning 提示')
  })

  test('两个模型且难度 4 另一个不达标：主兼任工和审（不走规则 5 的 info）', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 4,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/top', { r: 10, c: 9, sp: 5, t: 6 }),
        cand('b/weak', { r: 8, c: 6, sp: 9, t: 1 })
      ]
    })
    eq(res.mode, 'reviewer-shared', 'mode')
    eq(res.worker?.modelId, 'a/top', '主兼任工')
    const notice = res.notices.find((n) => n.code === 'reviewer-shared-with-primary')
    assert(notice && notice.tone === 'warning', 'warning')
  })
})

describe('分工引擎：审（reviewer）的中间档取值', () => {
  test('R 按 reasoning 降序、costTier 升序、coding 降序、modelId 升序排序后取 floor((n-1)/2)', () => {
    // 主固定锁定 a/primary（排除出 R），工固定为 w/worker（性价比最高），剩余 3 个候选当 R
    const res = recommend({
      goal: GOAL,
      difficulty: 1,
      lockedPrimaryModelId: 'a/primary',
      candidates: [
        cand('a/primary', { r: 5, c: 6, sp: 5, t: 9 }, { quotaWeight: 100 }),
        cand('w/worker', { r: 5, c: 10, sp: 10, t: 1 }),
        cand('r/high', { r: 9, c: 5, sp: 5, t: 5 }),
        cand('r/mid', { r: 8, c: 5, sp: 5, t: 5 }),
        cand('r/low', { r: 7, c: 5, sp: 5, t: 5 })
      ]
    })
    eq(res.worker?.modelId, 'w/worker', '工是 w/worker')
    eq(res.reviewer?.modelId, 'r/mid', '3 个剩余取中间（下标 1）')
    eq(res.mode, 'normal', 'normal')

    // n = 2：取 reasoning 较高者（下标 floor(1/2)=0）
    const res2 = recommend({
      goal: GOAL,
      difficulty: 1,
      lockedPrimaryModelId: 'a/primary',
      candidates: [
        cand('a/primary', { r: 5, c: 6, sp: 5, t: 9 }),
        cand('w/worker', { r: 5, c: 10, sp: 10, t: 1 }),
        cand('r/high', { r: 9, c: 5, sp: 5, t: 5 }),
        cand('r/low', { r: 7, c: 5, sp: 5, t: 5 })
      ]
    })
    eq(res2.reviewer?.modelId, 'r/high', '剩两个取推理较高者')

    // n = 4：排序后取下标 floor(3/2)=1（第二个）
    const res3 = recommend({
      goal: GOAL,
      difficulty: 1,
      lockedPrimaryModelId: 'a/primary',
      candidates: [
        cand('a/primary', { r: 5, c: 6, sp: 5, t: 9 }),
        cand('w/worker', { r: 5, c: 10, sp: 10, t: 1 }),
        cand('r/1', { r: 10, c: 5, sp: 5, t: 5 }),
        cand('r/2', { r: 9, c: 5, sp: 5, t: 5 }),
        cand('r/3', { r: 8, c: 5, sp: 5, t: 5 }),
        cand('r/4', { r: 7, c: 5, sp: 5, t: 5 })
      ]
    })
    eq(res3.reviewer?.modelId, 'r/2', '剩四个取第二个')
  })

  test('审排序并列时：reasoning 相同 → costTier 低 → coding 高 → modelId 升序', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 1,
      lockedPrimaryModelId: 'a/primary',
      candidates: [
        cand('a/primary', { r: 4, c: 5, sp: 5, t: 9 }),
        cand('w/worker', { r: 4, c: 10, sp: 10, t: 1 }),
        cand('r/expensive', { r: 8, c: 5, sp: 5, t: 8 }),
        cand('r/cheap', { r: 8, c: 5, sp: 5, t: 2 }),
        cand('r/third', { r: 7, c: 5, sp: 5, t: 5 })
      ]
    })
    // 排序：r/cheap(8,2) → r/expensive(8,8) → r/third(7,5)；取中间下标 1 = r/expensive（8 分, 成本 8）
    eq(res.reviewer?.modelId, 'r/expensive', 'r/expensive 排第 2 当审')
  })
})

describe('分工引擎：估算分提示与确定性', () => {
  test('参与分工的模型有估算分时追加 warning estimated-score-in-use（列出名字）', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/top', { r: 10, c: 9, sp: 5, t: 6 }),
        cand('b/est', { r: 7, c: 7, sp: 9, t: 1 }, { estimated: true, name: 'EstModel' }),
        cand('c/rev', { r: 8, c: 6, sp: 6, t: 3 })
      ]
    })
    const notice = res.notices.find((n) => n.code === 'estimated-score-in-use')
    assert(notice && notice.tone === 'warning', 'warning 提示')
    assert(notice!.text.includes('EstModel'), '列出估算模型名')
    eq(res.worker?.modelId, 'b/est', '估算模型可当工（不阻断）')
  })

  test('只有被排除或未参与分工的模型是估算分时不提示', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/top', { r: 10, c: 9, sp: 5, t: 6 }),
        cand('b/est', { r: 7, c: 7, sp: 9, t: 1 }, { estimated: true, quotaWeight: 1 })
      ]
    })
    eq(res.mode, 'single-model', '只剩一个可用模型')
    eq(res.notices.some((n) => n.code === 'estimated-score-in-use'), false, '未参与的估算不提示')
  })

  test('确定性：同一输入两次调用除 computedAt 外完全一致', () => {
    const input = {
      goal: GOAL,
      difficulty: 3 as const,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/opus', { r: 10, c: 9, sp: 5, t: 6 }),
        cand('a/sonnet', { r: 8, c: 9, sp: 7, t: 5 }),
        cand('d/flash', { r: 7, c: 7, sp: 9, t: 1 })
      ]
    }
    const a = recommend(input)
    const b = recommend(input)
    a.computedAt = 0
    b.computedAt = 0
    eq(JSON.stringify(a), JSON.stringify(b), '两次结果一致')
  })

  test('候选池重复 modelId 时去重（保留首条）', () => {
    const res = recommend({
      goal: GOAL,
      difficulty: 3,
      lockedPrimaryModelId: null,
      candidates: [
        cand('a/one', { r: 9, c: 9, sp: 7, t: 3 }, { agentKind: 'claude' }),
        cand('a/one', { r: 1, c: 1, sp: 1, t: 1 }, { agentKind: 'codex' })
      ]
    })
    eq(res.mode, 'single-model', '去重后仅一个模型')
    eq(res.primary?.scores.reasoning, 9, '保留首条分数')
  })
})
