// Orca agent kind 与「所用模型」绑定的解析。
// Orca host API 不返回每个 Agent 实际使用的模型（见 AGENTS_STATUS.md 冲突 1），
// 也不暴露用户账号下真正可用的模型列表，所以这里**不做任何默认绑定猜测**：
// 只有用户在面板里显式选择/填写的绑定才算数，未绑定的 Agent 不进候选池。

/** Orca agent.launch 允许的 agent kind 全集（来自官方 host API 类型）。 */
export const LAUNCHABLE_AGENT_KINDS = [
  'claude',
  'codebuddy',
  'codex',
  'qoder',
  'qoder-cn',
  'qwen-code',
  'gemini',
  'antigravity',
  'opencode',
  'opencode2',
  'pi',
  'mimo-code',
  'droid',
  'grok',
  'devin',
  'omp',
  'prime-agent',
  'copilot',
  'cursor',
  'kimi',
  'muse',
  'zcode',
  'dsh',
  'jcode',
  'kiro',
  'hermes'
] as const

export type LaunchableAgentKind = (typeof LAUNCHABLE_AGENT_KINDS)[number]

export function isLaunchableAgentKind(value: string): value is LaunchableAgentKind {
  return (LAUNCHABLE_AGENT_KINDS as readonly string[]).includes(value)
}

/** 自定义模型 id 的基本形状：`provider/model`（允许 model 部分带 `/`），不能含空白。 */
export function normalizeModelId(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  if (!/^[^/]+\/.+$/.test(trimmed)) return null
  return trimmed
}

/**
 * 计算生效绑定：只认 storage 里显式存过的绑定。
 * - storage 里存了非空 modelId → 生效（不在评分表里也保留，评分走估算）；
 * - storage 里存了 ''（用户选了「未绑定」）或没存过 → 不进候选池，不猜默认模型。
 */
export function resolveEffectiveBindings(
  stored: Record<string, string>,
  connectedKinds: string[]
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const kind of connectedKinds) {
    if (!Object.prototype.hasOwnProperty.call(stored, kind)) continue
    const value = stored[kind]
    if (typeof value === 'string' && value.trim()) out[kind] = value.trim()
  }
  return out
}
