// 模块 A：Agent kind → 默认模型的猜测映射（仅用于「用户没在面板里选过」时的开箱默认值）。
// Orca host API 不返回每个 Agent 实际使用的模型（见 AGENTS_STATUS.md 冲突 1），
// 所以这里只是按常见用法给出的默认绑定：面板标注为「默认」，用户随时可以在下拉里改。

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

/** agentKind → 默认绑定的模型 id（都在 data/scores.json 里）。 */
export const DEFAULT_AGENT_MODELS: Record<string, string> = {
  claude: 'anthropic/claude-sonnet-5-6',
  codebuddy: 'anthropic/claude-sonnet-5-6',
  cursor: 'anthropic/claude-sonnet-5-6',
  droid: 'anthropic/claude-sonnet-5-6',
  jcode: 'anthropic/claude-sonnet-5-6',
  kiro: 'anthropic/claude-sonnet-5-6',
  codex: 'openai/gpt-6.1-sol',
  opencode2: 'openai/gpt-6.1-sol',
  pi: 'openai/gpt-6.1-sol',
  omp: 'openai/gpt-6.1-sol',
  'prime-agent': 'openai/gpt-6.1-sol',
  hermes: 'openai/gpt-6.1-sol',
  gemini: 'google/gemini-3.1-pro-preview',
  antigravity: 'google/gemini-3.1-pro-preview',
  opencode: 'deepseek/deepseek-v4-pro',
  'qwen-code': 'alibaba/qwen3.8-max',
  qoder: 'alibaba/qwen3.8-max',
  'qoder-cn': 'alibaba/qwen3.8-max',
  kimi: 'moonshotai/kimi-k3.1-pro',
  zcode: 'zai/glm-5.4',
  'mimo-code': 'minimax/MiniMax-M4',
  grok: 'xai/grok-4.7',
  copilot: 'openai/gpt-5.4-mini',
  devin: 'anthropic/claude-opus-5-6',
  muse: 'deepseek/deepseek-v4-flash',
  dsh: 'deepseek/deepseek-v4-flash'
}

/**
 * 计算生效绑定：
 * - storage 里显式存了 ''（用户选了「未绑定」）→ 不绑定；
 * - storage 里存了 modelId → 用它；
 * - storage 里没有该 kind → 用 DEFAULT_AGENT_MODELS 的默认模型（仅当它在当前可选目录里）。
 */
export function resolveEffectiveBindings(
  stored: Record<string, string>,
  connectedKinds: string[],
  availableModelIds: Set<string>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const kind of connectedKinds) {
    if (Object.prototype.hasOwnProperty.call(stored, kind)) {
      const v = stored[kind]
      if (typeof v === 'string' && v) out[kind] = v
      continue
    }
    const def = DEFAULT_AGENT_MODELS[kind]
    if (def && availableModelIds.has(def)) out[kind] = def
  }
  return out
}
