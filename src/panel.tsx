// AgentFleet 面板（components 面板，无 DOM、无 hook、由 Orca 宿主按主题绘制）。
// 数据与动作全部走 contracts/protocol.ts 声明的 fleet.* 请求；状态通过 fleet.changed 推送同步。
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Heading,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Text,
  Textarea,
  update,
  type PanelContext
} from 'orca'
import type { AssignmentResult, RoleAssignment } from '../contracts/assignment'
import type { DispatchResult } from '../contracts/protocol'
import type { Difficulty, FleetState, ModelScore, ModelView, ScoreDimension } from '../contracts/types'
import type { CcSwitchCandidate, CcSwitchInfo, FleetStateWithCcSwitch } from './capability/ccswitch'

/** 评分表 / 目录 / 用户操作后的最新状态；null 表示首次加载还没回来。 */
const fleetState = atom<FleetState | null>(null)
/** 读取或写入状态的错误提示。 */
const loadError = atom<string | null>(null)
/** 目标一句话（持久化，跨面板保留）。 */
const goalAtom = atom<string>('agentfleet.goal', '', { persist: 'plugin' })
/** 任务难度（持久化为字符串，Select 用）。 */
const difficultyAtom = atom<string>('agentfleet.difficulty', '3', { persist: 'plugin' })
/** 最近一次生成的分工推荐（派活失败时必须保留）。 */
const recommendation = atom<AssignmentResult | null>(null)
const recommendError = atom<string | null>(null)
const recommending = atom(false)
const dispatching = atom(false)
const refreshKind = atom<'catalog' | 'scores' | null>(null)
type DispatchOutcome =
  | { kind: 'done'; result: DispatchResult }
  | { kind: 'rejected'; message: string }
const dispatchOutcome = atom<DispatchOutcome | null>(null)
/** 额度权重输入草稿：modelId → 字符串（提交成功后清掉）。 */
const quotaDrafts = atom<Record<string, string>>({})
/** 四维分输入草稿：`${modelId}:${dim}` → 字符串。 */
const scoreDrafts = atom<Record<string, string>>({})
/** 自定义模型 ID 输入草稿：agentKind → 字符串（绑定成功后清掉）。 */
const bindingDrafts = atom<Record<string, string>>({})

const SCORE_DIMS: { dim: ScoreDimension; label: string }[] = [
  { dim: 'reasoning', label: '推理' },
  { dim: 'coding', label: '编码' },
  { dim: 'speed', label: '速度' },
  { dim: 'costTier', label: '成本档位' }
]

/** Select 的选项值不能是空串（Orca 会判为非法选项），用哨兵值表示「未绑定 / 自动」。 */
const UNBOUND_OPTION = '__none__'
const AUTO_OPTION = '__auto__'

const DIFFICULTY_OPTIONS = [
  { value: '1', label: '1（很简单）' },
  { value: '2', label: '2（简单）' },
  { value: '3', label: '3（一般，默认）' },
  { value: '4', label: '4（困难）' },
  { value: '5', label: '5（很难）' }
]

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function originText(m: ModelView): string {
  if (m.hasOverride) return '已覆盖'
  if (m.estimated) return '估算'
  return m.scoreOrigin === 'github' ? 'GitHub 评分' : '内置评分'
}

function originTone(m: ModelView): 'neutral' | 'accent' | 'warning' {
  if (m.hasOverride) return 'accent'
  if (m.estimated) return 'warning'
  return 'neutral'
}

function scoresStatusText(s: FleetState): { text: string; tone: 'neutral' | 'success' | 'warning' | 'danger' } {
  const st = s.scoresStatus
  if (st.origin === 'github' && !st.offline) {
    return { text: `评分表：GitHub 最新（更新于 ${st.updatedAt ?? '未知'}）`, tone: 'success' }
  }
  if (st.origin === 'github' && st.offline) {
    return {
      text: `评分表：GitHub 缓存（更新于 ${st.updatedAt ?? '未知'}，离线：${st.error ?? '拉取失败'}）`,
      tone: 'warning'
    }
  }
  if (st.error) {
    return {
      text: `评分表：内置版兜底（更新于 ${st.updatedAt ?? '未知'}，拉取失败：${st.error}）`,
      tone: 'warning'
    }
  }
  return { text: `评分表：仓库内置版（更新于 ${st.updatedAt ?? '未知'}，未配置 scoresUrl）`, tone: 'neutral' }
}

function catalogStatusText(s: FleetState): { text: string; tone: 'neutral' | 'success' | 'warning' | 'danger' } {
  const st = s.catalogStatus
  if (st.origin === 'remote') {
    return { text: `模型目录：models.dev 在线（${st.cacheDate ?? '今天'}）`, tone: 'success' }
  }
  if (st.origin === 'cache') {
    return { text: `模型目录：离线缓存（缓存日期 ${st.cacheDate ?? '未知'}；${st.error ?? '拉取失败'}）`, tone: 'warning' }
  }
  return { text: `模型目录：暂无（${st.error ?? '未拉取'}）`, tone: 'danger' }
}

function sharedLabel(r: RoleAssignment): string {  if (r.role === 'primary' && r.sharedWith.length > 0) return '兼任工、审'
  if (r.sharedWith.includes('primary')) return '由主兼任'
  return '兼任'
}

function roleLabel(role: 'primary' | 'worker' | 'reviewer'): string {
  return role === 'primary' ? '主 · 规划验收' : role === 'worker' ? '工 · 干活' : '审 · 复核'
}

/** CC Switch 候选概况 → 顶部提示（undefined 表示旧版 worker 没带该字段，不显示）。 */
function ccSwitchStatusText(info: CcSwitchInfo | undefined): { text: string; tone: 'neutral' | 'success' | 'warning' } | null {
  if (!info) return null
  if (info.status === 'missing') return { text: 'CC Switch：未检测到（下拉改用评分表候选）', tone: 'warning' }
  if (info.status === 'error') return { text: `CC Switch：读取失败（下拉改用评分表候选）`, tone: 'warning' }
  const ids = new Set<string>()
  for (const list of Object.values(info.byAgentKind)) for (const c of list) ids.add(c.modelId)
  return ids.size > 0
    ? { text: `CC Switch：已读取 ${ids.size} 个已配置模型`, tone: 'success' }
    : { text: 'CC Switch：已读取，但当前 Agent 没有对应配置', tone: 'neutral' }
}

/** 单个 Agent kind 的候选模型与下拉选项：优先 CC Switch 实际配置，没有则退回评分表目录。 */
function bindingOptions(
  state: FleetState,
  info: CcSwitchInfo | undefined,
  kind: string,
  binding: string
): { useCc: boolean; count: number; options: { value: string; label: string }[] } {
  const ccList: CcSwitchCandidate[] = info && info.status === 'available' ? info.byAgentKind[kind] ?? [] : []
  const useCc = ccList.length > 0
  const modelOptions = useCc
    ? ccList.map((c) => ({
        value: c.modelId,
        label: c.name && c.name !== c.modelId ? `${c.name} · ${c.modelId}` : c.modelId
      }))
    : state.catalog.map((m) => ({
        value: m.modelId,
        label: `${m.name} · ${m.modelId}${m.estimated ? '（估算）' : ''}`
      }))
  // 已绑定但不在候选里的值（例如 CC Switch 里后来删了，或之前自定义填过）仍要出现在选项里，
  // 否则 Select 的 value 不在 options 中会被 Orca 判为非法选项。
  const extra =
    binding && !modelOptions.some((o) => o.value === binding)
      ? [{ value: binding, label: `当前绑定：${binding}` }]
      : []
  return {
    useCc,
    count: ccList.length,
    options: [{ value: UNBOUND_OPTION, label: '未绑定（不进入候选池）' }, ...modelOptions, ...extra]
  }
}

/** 候选池/排序输入变了（绑定、额度权重、锁定、四维覆盖）：旧推荐已过期，清掉等用户重新生成。 */
function invalidateRecommendation(): void {
  set(recommendation, null)
  set(dispatchOutcome, null)
  set(recommendError, null)
}

async function loadState(refresh = false): Promise<void> {
  try {
    const state = await plugin.request('fleet.getState', refresh ? { refresh: true } : undefined)
    set(fleetState, state)
    set(loadError, null)
  } catch (err) {
    set(loadError, errorText(err))
  }
}

async function onRefresh(which: 'catalog' | 'scores'): Promise<void> {
  set(refreshKind, which)
  try {
    const state =
      which === 'catalog'
        ? await plugin.request('fleet.refreshCatalog', undefined)
        : await plugin.request('fleet.refreshScores', undefined)
    set(fleetState, state)
    set(loadError, null)
  } catch (err) {
    set(loadError, errorText(err))
  } finally {
    set(refreshKind, null)
  }
}

async function onRecommend(): Promise<void> {
  const goal = read(goalAtom).trim()
  if (!goal) {
    set(recommendError, '请先输入目标')
    return
  }
  const difficulty = Number(read(difficultyAtom)) as Difficulty
  set(recommending, true)
  set(recommendError, null)
  try {
    const result = await plugin.request('fleet.recommend', { goal, difficulty })
    set(recommendation, result)
    set(dispatchOutcome, null)
  } catch (err) {
    set(recommendError, errorText(err))
  } finally {
    set(recommending, false)
  }
}

async function onDispatch(): Promise<void> {
  const rec = read(recommendation)
  const goal = read(goalAtom).trim()
  const difficulty = Number(read(difficultyAtom)) as Difficulty
  if (!rec || !goal) return
  set(dispatching, true)
  try {
    const result = await plugin.request('fleet.dispatch', { goal, difficulty, result: rec })
    set(dispatchOutcome, { kind: 'done', result })
    // 失败也保留推荐结果：不修改 recommendation
  } catch (err) {
    set(dispatchOutcome, { kind: 'rejected', message: errorText(err) })
  } finally {
    set(dispatching, false)
  }
}

async function onLockChange(modelId: string): Promise<void> {
  try {
    const state = await plugin.request('fleet.setLockedPrimary', { modelId: modelId || null })
    set(fleetState, state)
    set(loadError, null)
    invalidateRecommendation()
  } catch (err) {
    set(loadError, errorText(err))
  }
}

async function onBindingChange(agentKind: string, modelId: string): Promise<boolean> {
  try {
    const state = await plugin.request('fleet.setAgentBinding', { agentKind, modelId: modelId || null })
    set(fleetState, state)
    set(loadError, null)
    invalidateRecommendation()
    return true
  } catch (err) {
    set(loadError, errorText(err))
    return false
  }
}

/** 校验并提交「自定义模型 ID」：形状 provider/model，不能含空格。 */
async function onCustomBindingSubmit(agentKind: string): Promise<void> {
  const raw = (read(bindingDrafts)[agentKind] ?? '').trim()
  if (!raw) {
    set(loadError, `请先为 ${agentKind} 输入自定义模型 ID（形如 provider/model）`)
    return
  }
  if (/\s/.test(raw) || !/^[^/]+\/.+$/.test(raw)) {
    set(loadError, '自定义模型 ID 需形如 provider/model（例如 openai/gpt-6.1-sol），且不能包含空格')
    return
  }
  const ok = await onBindingChange(agentKind, raw)
  if (ok) {
    update(bindingDrafts, (d) => {
      const next = { ...d }
      delete next[agentKind]
      return next
    })
  }
}

async function onQuotaInput(modelId: string, raw: string): Promise<void> {
  update(quotaDrafts, (d) => ({ ...d, [modelId]: raw }))
  const trimmed = raw.trim()
  if (trimmed === '') return
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n < 0 || n > 100) return
  try {
    const state = await plugin.request('fleet.setQuotaWeight', { modelId, weight: n })
    set(fleetState, state)
    invalidateRecommendation()
    update(quotaDrafts, (d) => {
      const next = { ...d }
      delete next[modelId]
      return next
    })
  } catch (err) {
    set(loadError, errorText(err))
  }
}

async function onQuotaSubmit(modelId: string, raw: string): Promise<void> {
  const trimmed = raw.trim()
  if (trimmed === '') {
    // 清空 = 恢复默认 100%
    try {
      const state = await plugin.request('fleet.setQuotaWeight', { modelId, weight: null })
      set(fleetState, state)
      invalidateRecommendation()
      update(quotaDrafts, (d) => {
        const next = { ...d }
        delete next[modelId]
        return next
      })
    } catch (err) {
      setLoadErrorFrom(err)
    }
    return
  }
  await onQuotaInput(modelId, raw)
}

function setLoadErrorFrom(err: unknown): void {
  set(loadError, errorText(err))
}

async function onScoreInput(model: ModelView, dim: ScoreDimension, raw: string): Promise<void> {
  const key = `${model.modelId}:${dim}`
  update(scoreDrafts, (d) => ({ ...d, [key]: raw }))
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return
  const n = Number(trimmed)
  if (n < 1 || n > 10) return
  const scores: ModelScore = { ...model.scores, [dim]: n }
  try {
    const state = await plugin.request('fleet.setOverride', { modelId: model.modelId, scores })
    set(fleetState, state)
    invalidateRecommendation()
    update(scoreDrafts, (d) => {
      const next = { ...d }
      delete next[key]
      return next
    })
  } catch (err) {
    set(loadError, errorText(err))
  }
}

async function onClearOverride(modelId: string): Promise<void> {
  try {
    const state = await plugin.request('fleet.clearOverride', { modelId })
    set(fleetState, state)
    invalidateRecommendation()
  } catch (err) {
    setLoadErrorFrom(err)
  }
}

function quotaValue(modelId: string, fallback: number): string {
  const drafts = read(quotaDrafts)
  return Object.prototype.hasOwnProperty.call(drafts, modelId) ? drafts[modelId] : String(fallback)
}

function scoreValue(model: ModelView, dim: ScoreDimension): string {
  const drafts = read(scoreDrafts)
  const key = `${model.modelId}:${dim}`
  return Object.prototype.hasOwnProperty.call(drafts, key) ? drafts[key] : String(model.scores[dim])
}

/** Runs once before the first render; 订阅 worker 推送并在关闭时释放。 */
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('fleet.changed', (payload) => {
      set(fleetState, payload.state)
    })
  )
  void loadState()
}

export default function Panel() {
  const state = read(fleetState)
  const rec = read(recommendation)
  const goal = read(goalAtom)
  const difficulty = read(difficultyAtom)
  const busy = read(recommending)
  const dispatchingNow = read(dispatching)
  const outcome = read(dispatchOutcome)
  const err = read(loadError)

  const header = (
    <Stack gap="xs">
      <Row justify="between" align="center" wrap gap="sm">
        <Heading>AgentFleet · 模型分工</Heading>
        <Row gap="xs" align="center" wrap>
          <Button
            variant="ghost"
            size="sm"
            icon="refresh"
            disabled={read(refreshKind) !== null}
            onPress={() => void onRefresh('catalog')}
          >
            {read(refreshKind) === 'catalog' ? '刷新目录中…' : '刷新目录'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon="refresh"
            disabled={read(refreshKind) !== null}
            onPress={() => void onRefresh('scores')}
          >
            {read(refreshKind) === 'scores' ? '刷新评分表中…' : '刷新评分表'}
          </Button>
        </Row>
      </Row>
      <Text muted size="xs">
        读取 Orca 里已连接的 Agent 与模型，按「强模型规划验收、高性价比模型干活、中档模型复核」推荐分工，点一下就把提示词派给主 Agent。调度仍由 Orca 现有编排负责。
      </Text>
    </Stack>
  )

  if (!state) {
    return (
      <Stack gap="md">
        {header}
        {err ? (
          <Callout tone="danger" title="读取状态失败">
            {err}
          </Callout>
        ) : (
          <Row gap="sm" align="center">
            <Spinner label="正在读取已连接 Agent、模型目录与评分表…" labelHidden />
            <Text muted size="sm">正在读取已连接 Agent、模型目录与评分表…</Text>
          </Row>
        )}
      </Stack>
    )
  }

  const scoresText = scoresStatusText(state)
  const catalogText = catalogStatusText(state)
  const ccText = ccSwitchStatusText((state as FleetStateWithCcSwitch).ccSwitch)
  const connectedKinds: string[] = []
  for (const a of state.agents) {
    if (a.agentKind && !connectedKinds.includes(a.agentKind)) connectedKinds.push(a.agentKind)
  }
  connectedKinds.sort()
  const unboundKinds = connectedKinds.filter((k) => !state.agentBindings[k])
  const visibleNotices = rec
    ? rec.notices.filter((n) => !(unboundKinds.length > 0 && n.code === 'no-candidate'))
    : []
  const lockedId = state.lockedPrimaryModelId ?? ''
  const lockOptions = [
    { value: AUTO_OPTION, label: '自动选择（推理最高）' },
    ...state.catalog.map((m) => ({
      value: m.modelId,
      label: `${m.name}（推理 ${m.scores.reasoning}${m.estimated ? '，估算' : ''}）`
    }))
  ]

  return (
    <Stack gap="md">
      {header}

      <Row gap="xs" wrap align="center">
        <Badge tone={scoresText.tone}>{scoresText.text}</Badge>
        <Badge tone={catalogText.tone}>{catalogText.text}</Badge>
        {ccText && <Badge tone={ccText.tone}>{ccText.text}</Badge>}
        <Badge tone={state.workspaceId ? 'neutral' : 'warning'}>
          {state.workspaceId ? `工作区：${state.workspaceId}` : '未获取到聚焦工作区（派活前需打开工作区）'}
        </Badge>
      </Row>

      {err && (
        <Callout tone="danger" title="操作失败">
          {err}
        </Callout>
      )}

      <Card title="1. 目标与分工">
        <Stack gap="sm">
          <Textarea
            label="目标"
            rows={2}
            value={goal}
            placeholder="一句话说清要做什么，例如：给项目加一个导出 CSV 的脚本并写单元测试"
            onChange={(v) => set(goalAtom, v)}
          />
          <Row gap="sm" wrap align="end">
            <Select
              label="任务难度"
              value={difficulty}
              options={DIFFICULTY_OPTIONS}
              onChange={(v) => set(difficultyAtom, v)}
            />
            <Select
              label="锁定主模型"
              value={lockedId || AUTO_OPTION}
              options={lockOptions}
              onChange={(v) => void onLockChange(v === AUTO_OPTION ? '' : v)}
            />
            <Button icon="zap" onPress={() => void onRecommend()} disabled={busy}>
              {busy ? '生成中…' : '生成分工'}
            </Button>
          </Row>
          {read(recommendError) && (
            <Callout tone="danger" title="生成分工失败">
              {read(recommendError)}
            </Callout>
          )}
        </Stack>
      </Card>

      <Card title="2. 分工推荐">
        {!rec ? (
          <Text muted size="sm">
            还没有推荐：填好目标并点「生成分工」，会按当前已连接的 Agent、绑定的模型、四维分与额度权重算出主 / 工 / 审。
          </Text>
        ) : (
          <Stack gap="sm">
            <Text size="sm" weight="medium">
              {rec.summary}
            </Text>

            {rec.primary && rec.worker && rec.reviewer ? (
              <Stack gap="sm">
                {(
                  [
                    ['primary', rec.primary],
                    ['worker', rec.worker],
                    ['reviewer', rec.reviewer]
                  ] as const
                ).map(([role, r]) => (
                  <Stack gap="xs">
                    <Row justify="between" align="center" wrap gap="sm">
                      <Row gap="xs" align="center" wrap>
                        <Badge tone={role === 'primary' ? 'accent' : role === 'worker' ? 'success' : 'warning'}>
                          {roleLabel(role)}
                        </Badge>
                        <Text weight="semibold">{r.name}</Text>
                        {r.sharedWith.length > 0 && <Badge tone="warning">{sharedLabel(r)}</Badge>}
                        {r.locked && <Badge tone="accent">已锁定</Badge>}
                        {r.estimated && <Badge tone="warning">估算分</Badge>}
                      </Row>
                      <Row gap="sm" align="center" wrap>
                        <Text size="xs" muted>
                          推理 {r.scores.reasoning} · 编码 {r.scores.coding} · 速度 {r.scores.speed} · 成本档位{' '}
                          {r.scores.costTier}
                        </Text>
                        <Input
                          label={role === 'primary' ? '主角色额度权重' : role === 'worker' ? '工角色额度权重' : '审角色额度权重'}
                          labelHidden
                          type="text"
                          value={quotaValue(r.modelId, r.quotaWeight)}
                          placeholder="0–100"
                          onChange={(v) => void onQuotaInput(r.modelId, v)}
                          onSubmit={(v) => void onQuotaSubmit(r.modelId, v)}
                        />
                        <Text size="xs" muted>
                          % 额度
                        </Text>
                      </Row>
                    </Row>
                    <Text size="sm">{r.reason}</Text>
                    <Text size="xs" muted>
                      {r.modelId} · Agent：{r.agentKind ?? '未绑定'}
                      {r.terminalId ? ` · 终端：${r.terminalId}` : ''}
                    </Text>
                  </Stack>
                ))}
              </Stack>
            ) : (
              <Callout tone="danger" title="无法分工">
                {unboundKinds.length > 0
                  ? `已连接的 Agent（${unboundKinds.join('、')}）还没有绑定「所用模型」：请到下方「3. 已连接 Agent → 所用模型」为它选择模型（或填自定义模型 ID），再回来点「生成分工」。未绑定的 Agent 不会进入候选池。`
                  : connectedKinds.length === 0
                    ? '当前工作区没有已连接的 Agent：请先在 Orca 中启动一个 Agent，再回来生成分工。'
                    : '没有可用候选：请确认已绑定的模型额度权重/难度允许分工（见下方提示）。'}
              </Callout>
            )}

            {rec.excluded.length > 0 && (
              <Text size="sm" tone="warning">
                额度硬排除（&lt; 5%）：{rec.excluded.map((e) => `${e.name}（${e.quotaWeight}%）`).join('、')}
              </Text>
            )}
            {rec.workerIneligible.length > 0 && (
              <Text size="sm" muted>
                难度 {rec.difficulty} 不能当工：{rec.workerIneligible
                  .map((e) => `${e.name}（编码 ${e.coding} 低于中位数 ${e.medianCoding}）`)
                  .join('、')}
              </Text>
            )}

            {visibleNotices.map((n) => (
              <Callout tone={n.tone === 'info' ? 'neutral' : n.tone}>{n.text}</Callout>
            ))}

            <Row gap="sm" align="center" wrap>
              <Button icon="play" onPress={() => void onDispatch()} disabled={dispatchingNow || !rec.primary}>
                {dispatchingNow ? '派活中…' : '一键派活'}
              </Button>
              <Text size="xs" muted>
                {rec.primary
                  ? `把目标与分工提示词发给主 Agent（${rec.primary.agentKind ?? '未绑定'} · ${rec.primary.name}），由它按分工继续编排。`
                  : '没有可派活的主 Agent。'}
              </Text>
            </Row>

            {outcome && outcome.kind === 'done' && outcome.result.ok && (
              <Callout tone="success" title="已派活">
                已派活给 {outcome.result.primaryAgent}（主模型 {outcome.result.primaryModelId}），新终端：
                {outcome.result.terminalId ?? '（未返回）'}。可在 Orca 终端查看主 Agent 的拆解与验收清单。
              </Callout>
            )}
            {outcome && outcome.kind === 'done' && !outcome.result.ok && outcome.result.error && (
              <Callout tone="danger" title="派活失败（推荐结果已保留）">
                {outcome.result.error.hint}（错误码 {outcome.result.error.code}：{outcome.result.error.message}
                {outcome.result.error.retryable ? '；可稍后重试' : ''}
                {outcome.result.error.retryAfterMs !== null
                  ? `；约 ${Math.ceil(outcome.result.error.retryAfterMs / 1000)} 秒后可重试`
                  : ''}
                ）
              </Callout>
            )}
            {outcome && outcome.kind === 'rejected' && (
              <Callout tone="danger" title="派活请求失败（推荐结果已保留）">
                {outcome.message}
              </Callout>
            )}
          </Stack>
        )}
      </Card>

      <Card title="3. 已连接 Agent → 所用模型">
        {state.agents.length === 0 ? (
          <EmptyState
            title="Orca 当前工作区没有已连接的 Agent"
            description="先在 Orca 里打开一个工作区并启动至少一个 Agent；再回到这里为它选择所用模型。"
            icon="agent"
          />
        ) : (
          <Stack gap="sm">
            <Text size="xs" muted>
              同一类型的 Agent 共用一条「所用模型」绑定；未绑定模型的 Agent 不会进入候选池，也不会自动猜默认模型。
              候选优先来自本机 CC Switch 里该类应用实际配置过的模型（只读模型名，不读密钥）；没读到 CC Switch 时才退回社区评分表目录（data/scores.json），那只是可评估的模型清单，不代表你已开通或本机拥有——也可以直接用下方自定义模型 ID 绑定任意 provider/model（不在评分表里的会标「估算」）。
            </Text>
            {connectedKinds.map((kind) => {
              const agents = state.agents.filter((a) => a.agentKind === kind)
              const titles = agents.map((a) => a.title || a.terminalId || '未命名').join('、')
              const states = agents.map((a) => a.state).join('、')
              const binding = state.agentBindings[kind] ?? ''
              const pick = bindingOptions(state, (state as FleetStateWithCcSwitch).ccSwitch, kind, binding)
              return (
                <Stack gap="xs">
                  <Text size="sm" weight="medium">
                    {kind} × {agents.length}
                  </Text>
                  <Text size="xs" muted>
                    {titles}（{states}）
                  </Text>
                  <Select
                    label={`所用模型：${kind}`}
                    value={binding || UNBOUND_OPTION}
                    options={pick.options}
                    onChange={(v) => void onBindingChange(kind, v === UNBOUND_OPTION ? '' : v)}
                  />
                  <Text size="xs" muted>
                    {pick.useCc
                      ? `候选来自 CC Switch 的 ${kind} 对应应用配置（${pick.count} 个模型），只列出你在 CC Switch 里配置过的模型。`
                      : `未在 CC Switch 里读到 ${kind} 的模型配置，下拉暂用社区评分表候选（不代表你已拥有，请按实际选择或填自定义模型 ID）。`}
                  </Text>
                  <Row gap="xs" align="end" wrap>
                    <Input
                      label={`自定义模型 ID：${kind}`}
                      value={read(bindingDrafts)[kind] ?? ''}
                      placeholder="provider/model，例如 openai/gpt-6.1-sol"
                      onChange={(v) => update(bindingDrafts, (d) => ({ ...d, [kind]: v }))}
                      onSubmit={() => void onCustomBindingSubmit(kind)}
                    />
                    <Button variant="outline" size="sm" onPress={() => void onCustomBindingSubmit(kind)}>
                      绑定自定义模型
                    </Button>
                  </Row>
                </Stack>
              )
            })}
            {state.agents.some((a) => !a.agentKind) && (
              <Text size="xs" muted>
                另有 {state.agents.filter((a) => !a.agentKind).length} 个终端不是可识别的 Agent，已忽略。
              </Text>
            )}
          </Stack>
        )}
      </Card>

      <Card title="4. 模型列表（已连接 Agent 绑定的模型）">
        {state.models.length === 0 ? (
          <Text muted size="sm">
            还没有已绑定的模型：在上方为已连接的 Agent 选择「所用模型」后，这里会出现它的四维分、额度权重与估算标注。
          </Text>
        ) : (
          <Stack gap="sm">
            {state.models.map((m) => (
              <Stack gap="xs">
                <Row justify="between" align="center" wrap gap="sm">
                  <Row gap="xs" align="center" wrap>
                    <Text weight="semibold">{m.name}</Text>
                    <Badge tone={originTone(m)}>{originText(m)}</Badge>
                    {m.estimated && <Badge tone="warning">估算分</Badge>}
                    <Text size="xs" muted>
                      {m.modelId}
                    </Text>
                  </Row>
                  <Row gap="xs" align="center" wrap>
                    {SCORE_DIMS.map((d) => (
                      <Input
                        label={`${m.name}：${d.label}`}
                        labelHidden
                        type="text"
                        value={scoreValue(m, d.dim)}
                        onChange={(v) => void onScoreInput(m, d.dim, v)}
                      />
                    ))}
                    <Text size="xs" muted>
                      推理 / 编码 / 速度 / 成本档位
                    </Text>
                    <Input
                      label={`额度权重：${m.name}`}
                      labelHidden
                      type="text"
                      value={quotaValue(m.modelId, m.quotaWeight)}
                      placeholder="0–100"
                      onChange={(v) => void onQuotaInput(m.modelId, v)}
                      onSubmit={(v) => void onQuotaSubmit(m.modelId, v)}
                    />
                    <Text size="xs" muted>
                      % 额度
                    </Text>
                    {m.hasOverride && (
                      <Button variant="ghost" size="sm" onPress={() => void onClearOverride(m.modelId)}>
                        恢复评分表
                      </Button>
                    )}
                  </Row>
                </Row>
                <Text size="xs" muted>
                  绑定 Agent：{m.agentKinds.length > 0 ? m.agentKinds.join('、') : '无'} · 额度权重 {m.quotaWeight}%
                  {m.quotaWeightIsDefault ? '（默认）' : ''}
                  {m.providerName ? ` · 提供方 ${m.providerName}` : ''}
                  {m.family ? ` · 系列 ${m.family}` : ''}
                </Text>
                {m.estimated && (
                  <Text size="xs" tone="warning">
                    {m.estimatedFrom.length > 0
                      ? `估算自同系列/全表已知模型的最低分：${m.estimatedFrom.join('、')}`
                      : '无同系列已知模型，按全表最低分估算'}
                  </Text>
                )}
              </Stack>
            ))}
            <Text size="xs" muted>
              四维分 1–10：推理、编码、速度越高越强；成本档位 1=最便宜、10=最贵。额度权重 &lt; 5% 会被硬排除，5%–20%
              当「工」时排序权重减半。改动会存进本插件的覆盖层/额度权重，不改 data/scores.json。
            </Text>
          </Stack>
        )}
      </Card>
    </Stack>
  )
}
