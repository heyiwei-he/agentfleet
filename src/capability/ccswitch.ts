// 从本机 CC Switch（~/.cc-switch/cc-switch.db）只读地读取「用户实际配置过的供应商与模型」，
// 用作面板「所用模型」下拉的候选来源，替代评分表里用户并没有的公共模型目录。
//
// 安全约束：
// - 只读打开 SQLite（readOnly）；只 SELECT providers 表的 id/app_type/name/settings_config/is_current；
// - settings_config 里含有 API Key 等敏感信息，解析后只提取模型名/id，绝不把原文或密钥放进返回值、
//   storage、日志或面板状态；
// - 不写 CC Switch 数据库，不修改任何 CC Switch 配置。
//
// 说明：该能力不需要额外的 Orca manifest 权限——trusted-worker 本身是受信任的 Node 进程，
// 本模块用 Node 内置 node:fs / node:os / node:path / node:sqlite（动态 import，缺失时优雅降级）。

import { normalizeModelId } from './defaults'

/** 从 CC Switch 读到的一个候选模型（不含任何密钥）。 */
export interface CcSwitchCandidate {
  /** `provider/model`，与 OpenCode / 本插件绑定同一格式 */
  modelId: string
  /** 展示名 */
  name: string
  providerId: string
  providerName: string
}

/** 本机 CC Switch 配置的候选模型概况（只读，不含密钥）。 */
export interface CcSwitchInfo {
  /** available = 读到数据库；missing = 本机没有 CC Switch 数据库；error = 读取失败 */
  status: 'available' | 'missing' | 'error'
  /** 数据库路径或错误信息 */
  detail: string
  /** agentKind → 该应用在 CC Switch 里配置的模型候选（只包含已连接且有对应应用的 kind） */
  byAgentKind: Record<string, CcSwitchCandidate[]>
}

/** CC Switch 数据库 providers 表中我们关心的一行（不含任何密钥字段的原始输出）。 */
export interface CcSwitchProviderRow {
  id: string
  app_type: string
  name: string | null
  settings_config: string | null
  is_current?: number | null
}

/** Orca agentKind → CC Switch 的应用类型（app_type）。没有对应关系返回 null。 */
export const CCSWITCH_APP_BY_AGENT_KIND: Record<string, string> = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'gemini',
  grok: 'grokbuild',
  opencode: 'opencode',
  opencode2: 'opencode',
  dsh: 'dsh'
}

export function ccSwitchAppForAgentKind(agentKind: string): string | null {
  return Object.prototype.hasOwnProperty.call(CCSWITCH_APP_BY_AGENT_KIND, agentKind)
    ? CCSWITCH_APP_BY_AGENT_KIND[agentKind]
    : null
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function safeParseJson(raw: string | null): unknown {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

function pushCandidate(
  list: CcSwitchCandidate[],
  seen: Set<string>,
  candidate: { modelId: string; name?: string; providerId: string; providerName: string }
): void {
  const modelId = normalizeModelId(candidate.modelId)
  if (!modelId || seen.has(modelId)) return
  seen.add(modelId)
  list.push({
    modelId,
    name: candidate.name && candidate.name.trim() ? candidate.name.trim() : modelId,
    providerId: candidate.providerId,
    providerName: candidate.providerName
  })
}

/** opencode / dsh：settings_config.models 是 { modelKey: { name, ... } }，模型 id 为 `<providerId>/<modelKey>`。 */
function candidatesFromModelsDict(row: CcSwitchProviderRow, cfg: Record<string, unknown>): CcSwitchCandidate[] {
  const out: CcSwitchCandidate[] = []
  const seen = new Set<string>()
  const models = cfg.models
  if (!isRecord(models)) return out
  const providerId = row.id
  const providerName = typeof cfg.name === 'string' && cfg.name.trim() ? cfg.name.trim() : row.name || providerId
  for (const key of Object.keys(models)) {
    const entry = models[key]
    const display =
      isRecord(entry) && typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : key
    pushCandidate(out, seen, {
      modelId: `${providerId}/${key}`,
      name: display,
      providerId,
      providerName
    })
  }
  return out
}

/** 从 settings_config.env 里挑出模型相关变量（不碰任何 key/token/secret 键）。 */
function modelsFromEnv(
  cfg: Record<string, unknown>,
  envKeys: string[],
  defaultProvider: string,
  providerName: string
): CcSwitchCandidate[] {
  const out: CcSwitchCandidate[] = []
  const seen = new Set<string>()
  const env = cfg.env
  if (!isRecord(env)) return out
  for (const envKey of envKeys) {
    const raw = env[envKey]
    if (typeof raw !== 'string' || !raw.trim()) continue
    const value = raw.trim()
    const modelId = value.includes('/') ? value : `${defaultProvider}/${value}`
    pushCandidate(out, seen, {
      modelId,
      name: value,
      providerId: modelId.split('/')[0],
      providerName
    })
  }
  return out
}

function lineValue(toml: string, key: string): string | null {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm')
  const m = re.exec(toml)
  return m && m[1] && m[1].trim() ? m[1].trim() : null
}

/** codex：settings_config.config 是 TOML 文本，取 model / model_provider / model_catalog_json。 */
function candidatesFromCodex(
  row: CcSwitchProviderRow,
  cfg: Record<string, unknown>,
  readTextFile?: (path: string) => string | null
): CcSwitchCandidate[] {
  const out: CcSwitchCandidate[] = []
  const seen = new Set<string>()
  const toml = typeof cfg.config === 'string' ? cfg.config : ''
  const providerId = lineValue(toml, 'model_provider') || 'codex'
  const providerName = row.name || providerId
  const currentModel = lineValue(toml, 'model')
  if (currentModel) {
    pushCandidate(out, seen, {
      modelId: `${providerId}/${currentModel}`,
      name: currentModel,
      providerId,
      providerName
    })
  }
  // 可选：CC Switch 为 codex 配置了本地模型目录（model_catalog_json），里面列出实际可选的全部模型 slug。
  const catalogPath = lineValue(toml, 'model_catalog_json')
  if (catalogPath && readTextFile) {
    let text: string | null = null
    try {
      text = readTextFile(catalogPath)
    } catch {
      text = null
    }
    const parsed = safeParseJson(text)
    const models = isRecord(parsed) ? parsed.models : null
    if (Array.isArray(models)) {
      for (const m of models) {
        if (!isRecord(m) || typeof m.slug !== 'string' || !m.slug.trim()) continue
        const slug = m.slug.trim()
        const display = typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : slug
        pushCandidate(out, seen, {
          modelId: `${providerId}/${slug}`,
          name: display,
          providerId,
          providerName
        })
      }
    }
  }
  return out
}

function candidatesForRow(
  row: CcSwitchProviderRow,
  readTextFile?: (path: string) => string | null
): CcSwitchCandidate[] {
  const cfg = safeParseJson(row.settings_config)
  const rec = isRecord(cfg) ? cfg : {}
  const providerName = row.name || row.id
  switch (row.app_type) {
    case 'opencode':
    case 'dsh':
      return candidatesFromModelsDict(row, rec)
    case 'codex':
      return candidatesFromCodex(row, rec, readTextFile)
    case 'claude':
      return modelsFromEnv(
        rec,
        [
          'ANTHROPIC_MODEL',
          'ANTHROPIC_DEFAULT_OPUS_MODEL',
          'ANTHROPIC_DEFAULT_SONNET_MODEL',
          'ANTHROPIC_DEFAULT_HAIKU_MODEL',
          'ANTHROPIC_SMALL_FAST_MODEL'
        ],
        'anthropic',
        providerName
      )
    case 'gemini':
      return modelsFromEnv(rec, ['GEMINI_MODEL', 'GEMINI_DEFAULT_MODEL'], 'google', providerName)
    case 'grokbuild':
      return modelsFromEnv(rec, ['GROK_MODEL'], 'xai', providerName)
    default:
      return []
  }
}

/** 解析 opencode 实际生效的配置（~/.config/opencode/opencode.json），返回其中写着的 provider id 列表；解析不到返回 null。 */
export function opencodeProviderIdsFromConfig(text: string | null): string[] | null {
  const parsed = safeParseJson(text)
  if (!isRecord(parsed) || !isRecord(parsed.provider)) return null
  return Object.keys(parsed.provider)
}

/**
 * 纯函数：把 CC Switch 的 providers 行按已连接的 agentKind 归类成候选模型。
 * - opencode：取 CC Switch 里配置过的供应商，但只保留 opencode 实际写进配置的供应商
 *   （opts.opencodeProviderIds 为 null/未传时不过滤，兼容读不到 opencode 配置的情况）；
 * - dsh：取该应用下所有供应商的 models；
 * - 其他应用：只取 is_current=1 的当前供应商（没有则取全部）。
 */
export function buildCcSwitchInfo(
  rows: CcSwitchProviderRow[],
  agentKinds: string[],
  opts: { readTextFile?: (path: string) => string | null; opencodeProviderIds?: string[] | null } = {}
): CcSwitchInfo {
  const byAgentKind: Record<string, CcSwitchCandidate[]> = {}
  const wantedApps = new Map<string, string[]>()
  for (const kind of agentKinds) {
    const app = ccSwitchAppForAgentKind(kind)
    if (!app) continue
    const list = wantedApps.get(app) ?? []
    if (!list.includes(kind)) list.push(kind)
    wantedApps.set(app, list)
  }
  for (const [app, kinds] of wantedApps) {
    for (const kind of kinds) byAgentKind[kind] = []
    let appRows = rows.filter((r) => r.app_type === app)
    if (app === 'opencode' && Array.isArray(opts.opencodeProviderIds)) {
      const allowed = new Set(opts.opencodeProviderIds)
      appRows = appRows.filter((r) => allowed.has(r.id))
    }
    if (appRows.length === 0) continue
    const useAll = app === 'opencode' || app === 'dsh'
    const currentRows = appRows.filter((r) => Number(r.is_current) === 1)
    const picked = useAll ? appRows : currentRows.length > 0 ? currentRows : appRows
    const merged: CcSwitchCandidate[] = []
    const seen = new Set<string>()
    for (const row of picked) {
      for (const c of candidatesForRow(row, opts.readTextFile)) {
        if (seen.has(c.modelId)) continue
        seen.add(c.modelId)
        merged.push(c)
      }
    }
    for (const kind of kinds) byAgentKind[kind] = merged
  }
  return { status: 'available', detail: '', byAgentKind }
}

/** 测试注入点：默认实现读取本机 ~/.cc-switch/cc-switch.db；单测里可替换为固定数据的假实现。 */
export type CcSwitchLoader = (agentKinds: string[]) => Promise<CcSwitchInfo>

export function emptyCcSwitchInfo(status: CcSwitchInfo['status'], detail: string, agentKinds: string[]): CcSwitchInfo {
  const byAgentKind: Record<string, CcSwitchCandidate[]> = {}
  for (const kind of agentKinds) {
    if (ccSwitchAppForAgentKind(kind)) byAgentKind[kind] = []
  }
  return { status, detail, byAgentKind }
}

/** 真实实现：只读打开 ~/.cc-switch/cc-switch.db，读 providers 表并抽取模型候选。 */
export async function readCcSwitchCatalog(agentKinds: string[]): Promise<CcSwitchInfo> {
  let dbPath = ''
  try {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    dbPath = path.join(os.homedir(), '.cc-switch', 'cc-switch.db')
    if (!fs.existsSync(dbPath)) return emptyCcSwitchInfo('missing', dbPath, agentKinds)

    let rows: CcSwitchProviderRow[] = []
    try {
      const sqlite = await import('node:sqlite')
      const db = new sqlite.DatabaseSync(dbPath, { readOnly: true })
      try {
        rows = db
          .prepare(
            'SELECT id, app_type, name, settings_config, is_current FROM providers ORDER BY app_type, COALESCE(sort_index, 1000000), name'
          )
          .all() as unknown as CcSwitchProviderRow[]
      } finally {
        db.close()
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return emptyCcSwitchInfo('error', `读取 CC Switch 数据库失败：${message}`, agentKinds)
    }

    // opencode 的 CC Switch 候选只保留实际写进 opencode 生效配置的供应商（如 opencode.json 的 provider 键），
    // 避免列出 CC Switch 里存着但当前 opencode 配置并未启用的供应商。
    let opencodeProviderIds: string[] | null = null
    try {
      const livePath = path.join(os.homedir(), '.config', 'opencode', 'opencode.json')
      opencodeProviderIds = opencodeProviderIdsFromConfig(
        fs.existsSync(livePath) ? fs.readFileSync(livePath, 'utf8') : null
      )
    } catch {
      opencodeProviderIds = null
    }

    const info = buildCcSwitchInfo(rows, agentKinds, {
      readTextFile: (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null),
      opencodeProviderIds
    })
    return { ...info, detail: dbPath }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return emptyCcSwitchInfo('error', `读取 CC Switch 失败：${message}`, agentKinds)
  }
}

let currentLoader: CcSwitchLoader = readCcSwitchCatalog

/** 单测用：替换 CC Switch 读取器；传 null 恢复真实实现。 */
export function setCcSwitchLoader(loader: CcSwitchLoader | null): void {
  currentLoader = loader ?? readCcSwitchCatalog
}

/** worker 调用的入口（带按连接 kind 过滤与统一错误兜底）。 */
export async function loadCcSwitchInfo(agentKinds: string[]): Promise<CcSwitchInfo> {
  try {
    return await currentLoader(agentKinds)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return emptyCcSwitchInfo('error', `读取 CC Switch 失败：${message}`, agentKinds)
  }
}

// 说明：FleetState 的可选扩展字段 `ccSwitch?: CcSwitchInfo`（向后兼容，不改冻结的 contracts/）。
export type FleetStateWithCcSwitch = import('../../contracts/types').FleetState & { ccSwitch?: CcSwitchInfo }
