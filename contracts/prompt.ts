// AgentFleet 冻结共享契约 v1：一键派活提示词的拼装规则（纯函数，无依赖）。
// worker 的 fleet.dispatch 用它在发请求前拼好 prompt；面板不需要调用它。

import type { AssignmentResult } from './assignment'
import type { Difficulty } from './types'

export interface DispatchPromptInput {
  goal: string
  difficulty: Difficulty
  /** 分工推荐结果（fleet.recommend 的输出） */
  result: AssignmentResult
}

function roleLine(label: string, role: NonNullable<AssignmentResult['primary']>, extra?: string): string {
  const agent = role.agentKind ? `，Agent：${role.agentKind}` : '，未绑定 Agent'
  const est = role.estimated ? '，分数为估算' : ''
  const tail = extra ? `（${extra}）` : ''
  return `- ${label}：${role.name}（${role.modelId}${agent}${est}）${tail} — ${role.reason}`
}

/**
 * 把目标 + 分工说明拼成发给「主」Agent 的提示词。
 * 输出稳定可测试：相同输入必须得到相同字符串。
 */
export function buildDispatchPrompt(input: DispatchPromptInput): string {
  const { goal, difficulty, result } = input
  const lines: string[] = []

  lines.push('你是本次任务的「主」Agent，请按下面的模型分工完成目标。')
  lines.push('')
  lines.push(`目标：${goal}`)
  lines.push(`任务难度：${difficulty}/5`)
  lines.push('')

  if (result.primary) {
    lines.push('模型分工：')
    lines.push(roleLine('主（规划+验收）', result.primary, result.primary.locked ? '你锁定的主模型' : undefined))
    if (result.worker) {
      const shared = result.worker.sharedWith.includes('primary')
      lines.push(roleLine('工（干活）', result.worker, shared ? '由主兼任' : undefined))
    }
    if (result.reviewer) {
      const shared = result.reviewer.sharedWith.includes('primary')
      lines.push(roleLine('审（复核）', result.reviewer, shared ? '由主兼任' : undefined))
    }
    lines.push('')
    if (result.mode === 'single-model') {
      lines.push('当前是单模型模式：只有一个可用模型，主、工、审都由你承担，请在回复里明确标注。')
    } else if (result.worker?.sharedWith.includes('primary') || result.reviewer?.sharedWith.includes('primary')) {
      lines.push('说明：可用模型不足，兼任的角色由主自行完成，请在回复里明确标注。')
    }
    lines.push('')
    lines.push('执行方式：')
    lines.push('1. 先在回复开头给出任务拆解与验收清单；')
    lines.push('2. 把具体的实现子任务派给「工」Agent（通过 Orca 现有编排 / 子任务），由它实现并自测；')
    lines.push('3. 实现完成后交给「审」Agent 复核；')
    lines.push('4. 最后由你对照验收清单验收并汇总结果。')
  } else {
    lines.push('当前没有可用的模型分工（见下方提示），请先按普通方式处理目标：')
    for (const notice of result.notices) {
      if (notice.tone === 'danger' || notice.tone === 'warning') lines.push(`- ${notice.text}`)
    }
  }

  return lines.join('\n')
}
