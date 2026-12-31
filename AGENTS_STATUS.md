# AGENTS_STATUS — AgentFleet（Orca 插件版）

> 按任务书要求，官方指南与任务书冲突 / 有缺口的地方都记在这里向 lily 汇报；已拍板的事项标注结论。

## 当前进度：波次 0 / 1 / 2 全部完成

- [x] **波次 0**：`orca skills get orca-plugin-authoring` 拿官方指南（Orca 1.4.328，CLI 实际路径 `D:\Orac\resources\bin\orca.exe`，不在 PATH 上）；`worker-panel` 脚手架；核实网络权限；冻结 `contracts/`；提交 `main`（`3287a7c`）。
- [x] **用户拍板**（波次 1 前）：
  1. 冲突 1：采用「面板给每个已连接 Agent 一个『所用模型』下拉，绑定存 storage；未绑定不进候选池」方案（后续按真机反馈去掉了自动默认映射，见文末修订）。
  3. 冲突 3：批准方案 A，新增 `workspace:read`，共 **5 项能力**。
  4. 冲突 4：仓库为 `https://github.com/heyiwei-he/agentfleet`，`repository` / `homepage` / 默认 `scoresUrl` 已指向它。
- [x] **波次 1**（由主控代理在同一工作区一次完成，模块按 A / B / C 拆分，互不越界）：
  - A 能力层 `src/capability/`：`io.ts`、`catalog.ts`、`scores.ts`、`estimate.ts`、`table.ts`、`defaults.ts`、`builtin-scores.ts`（由脚本生成）+ 单元测试。
  - B 分工引擎 `src/engine/recommend.ts` + 单元测试。
  - C 面板 `src/panel.tsx`、`src/panel.test.tsx`、`src/panel.check.ts`（components 面板，无 DOM）。
- [x] **波次 2**：
  - 接线 `src/worker.ts`（`fleet.*` 全部请求 + `fleet.changed` 推送 + `agent.launch` 派活）、删除模板 `src/protocol.ts`；
  - 重写 `README.md`（安装、权限清单、评分维护、离线行为、冲突与决策）；
  - 添加 `.github/workflows/ci.yml`（评分表 schema 校验 + schema 副本一致 + 内置分数同步 diff；runner 有 orca CLI 时再跑 validate/test/check/tsc）。

## 用户已确认的决策（本轮）

| 事项 | 结论 |
| --- | --- |
| 冲突 1：Agent 模型来源 | 面板给每个已连接 Agent 一个「所用模型」下拉（`Select`），绑定存 storage `agent.bindings.v1`；未绑定不进候选池；不自动猜默认模型；另支持自定义模型 ID。 |
| 冲突 3：派活权限 | 方案 A：加入 `workspace:read`，最终能力共 5 项。 |
| 冲突 4：仓库地址 | `https://github.com/heyiwei-he/agentfleet`；`scoresUrl` 默认 `https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json`（设置留空 = 只用内置版）。 |
| 网络权限 | 不需要也无法声明（manifest 无网络能力项），所有远程请求在 `trusted-worker` 里用用户本机网络发起。 |

## 指南与任务书冲突 / 缺口（核实记录）

### 冲突 1：Orca host API 读不到 Agent 用的模型（已按用户决策解决）

- `agents.list` 只返回 `{ terminalId, title, agent, state, stateStartedAt, sessionId?, task? }`；`agent` 是 agent kind（`claude` / `codex` / `gemini` / …），整个插件 Host API 里没有任何字段返回模型名。
- 解决：面板给每个已连接 Agent 一个「所用模型」下拉，绑定存 `orca.storage` 的 `agent.bindings.v1`（`agentKind → modelId`）；未绑定不进候选池；**不自动套任何默认模型**（只有用户显式选择/填写的绑定才生效）；storage 里存空串 `''` 表示用户显式选择「未绑定」。下拉候选来自社区评分表（不代表用户已开通），并支持填自定义模型 ID。

### 冲突 2：manifest 没有「网络权限 / 域名白名单」（核实结论，无需变更）

- `capabilities[].kind` 枚举为 `workspace:read / workspace:write / agent:read / agent:launch / terminal:send / terminal:read / notifications:show / storage:own / secrets:own / settings:own / appearance:write / workspace:create / automation:read / automation:write / history:read`，没有 network / fetch / domain 类能力。
- 面板（sandboxed）不联网；`trusted-worker` 用用户账号的网络权限。所有远程请求（`https://models.dev/api.json` 与 `scoresUrl`）只在 `src/worker.ts` / `src/capability/` 里发起，面板只通过 `plugin.request` / `plugin.on` 与 worker 通信。

### 冲突 3：`agent.launch` 需要 `workspaceId`，任务书最小权限里没有 `workspace:read`（已按用户决策解决）

- `agent.launch({ workspaceId, agent, prompt })` 必填 `workspaceId`，只有 `workspace.readContext` / `workspace.list` 能拿到，均需 `workspace:read`。
- 用户批准方案 A：加 `workspace:read`（只读），共 5 项能力。`src/worker.ts` 用 `workspace.readContext` 取当前聚焦工作区的 `workspaceId`。

### 冲突 4：评分表 GitHub raw 地址 owner（已按用户决策解决）

- 默认 `scoresUrl = https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json`；用户可在设置里换成自己 fork 的 raw 地址，留空 = 只用内置版（`scoresStatus.origin = 'builtin'`，`offline = true`，`error = null`）。

### 其他与任务书不一致的小事实（不影响设计）

- 任务书 §0 的 `orca plugin create . --template worker-panel --name "AgentFleet"` 要求目标目录为空，本仓库已有 `.gitignore` 和任务书，实际做法是先在空目录生成再把文件拷进仓库根目录。
- 本机 1.4.328 官方指南里有 `orca plugin dev watch`，旧任务书（v2）说不要用；以官方指南为准。
- `engines.orca` 抬到 `>=1.4.248`（`agent:launch` 能力要求）。
- `data/scores.json` 的 23 个模型是初版种子，全部核对存在于当前 models.dev catalog；之后按 LMArena / SWE-bench 每周维护。
- **面板组件细节**（Orca components 运行时限制，非任务书冲突）：`Select` 的选项 `value` 不能为空串，否则会报 "ignored invalid options / missing required options" 并画成 Unsupported；面板因此用哨兵值 `'__none__'`（未绑定）与 `'__auto__'`（自动选择主模型）并在 `onChange` 里映射回空串。`Callout` 的 tone 只支持 `neutral / accent / success / warning / danger`。

## 最终权限清单（`orca plugin validate . --json` / `inspect` 的 grants，共 5 项）

| 能力 | 用途 | 官方描述 |
| --- | --- | --- |
| `agent:read` | `agents.list` 读出已连接 Agent | Get notified when agent status changes |
| `agent:launch` | 「一键派活」通过 `agent.launch` 启动主 Agent 并发送提示词 | Start and resume agents in your workspaces, local and SSH |
| `storage:own` | 存四维分覆盖、额度权重、Agent→模型绑定、主锁定、catalog / 评分表缓存 | Store data in the plugin's own storage folder |
| `settings:own` | 读 `scoresUrl` 设置项 | Read and change the plugin's own settings |
| `workspace:read` | `workspace.readContext` 取聚焦工作区的 `workspaceId`（`agent.launch` 必填，用户已批准） | Read your projects and workspaces (names, branches, paths and agent status) and the terminals in them, and get notified when they change |

- execution：`trusted-worker`；贡献点：1 个右侧栏面板 `agentfleet`（components / TSX），1 个设置项 `scoresUrl`。
- **未申请**：`terminal:*`、`secrets:own`、`notifications:show`、`workspace:write`、`workspace:create`、`appearance:write`、`automation:*`、`history:read`。任务书之外的权限只有经用户批准的 `workspace:read`。

## 冻结契约（`contracts/`，波次 0，之后未改）

- `contracts/scores.schema.json`（`data/scores.schema.json` 与之逐字节一致）。
- `contracts/types.ts`、`constants.ts`、`assignment.ts`（规范性算法说明）、`protocol.ts`、`prompt.ts`、`orca-protocol.ts`、`README.md`。

## 实现与偏差记录（波次 1 / 2）

- **引擎** `src/engine/recommend.ts`：按 `contracts/assignment.ts` 实现硬过滤（额度 <5% 排除、全池 <5% 且难度 1 保底）、难度 ≥4 工人 `coding` 中位数限制、主（推理最高，可锁定）/ 工（性价比最高，额度 5–20% 减半，并列 tie-break 按契约）/ 审（剩余模型 reasoning 中档；仅两个模型时主兼任 `reviewer-shared`；单模型 `single-model`）、人话理由、notices 分桶顺序（额度 → 锁定 → 难度 → 降级 → 估算）。
- **能力层**：
  - `catalog.ts`：启动尝试拉 `https://models.dev/api.json`（7.5 MB，超时 15s），失败回退 `catalog.cache.v1` 并标 offline + cacheDate；无缓存则 empty。
  - `scores.ts`：按 `contracts/scores.schema.json` 严格校验（`validateScoresFile`）；`scoresUrl` 为空直接内置版（offline=true，error=null）；拉取失败回退 `scores.github.v1` 缓存，再回退内置版。
  - `estimate.ts`：未知模型按同系列各维最低分估算，无同系列取全表最低，空表回退 1。
  - `table.ts`：`resolveModelScore` 优先级 override > github/builtin > estimate；`boundModelIds` / `buildViews` 组装 `ModelView[]`。
  - `defaults.ts`：`LAUNCHABLE_AGENT_KINDS`（26 种，与 host `agent.launch` 运行时校验一致）、`normalizeModelId`（自定义模型 ID 形状校验：`provider/model`、无空格）、`resolveEffectiveBindings`（只认 storage 里显式保存的非空绑定，空串/没存过都不绑定，不猜默认）。
- **worker** `src/worker.ts`：注册 `fleet.getState / refreshScores / refreshCatalog / setQuotaWeight / setOverride / clearOverride / setLockedPrimary / setAgentBinding / recommend / dispatch`；写操作后 post `fleet.changed`；`dispatch` 校验主模型绑定与 Agent 在线/可启动/有 `workspaceId`，失败映射 `code / retryable / retryAfterMs` 与中文 `hint`，不自动重试、不换模型重发。**偏差**：默认 `scoresUrl` 非空，首次 `getState` 会尝试拉 GitHub（离线自动回退缓存/内置版，面板标注离线）。
- **面板** `src/panel.tsx`：四个区块——① 目标 + 难度 + 锁定主模型 + 生成分工；② 分工推荐（主/工/审三行含四维分、理由、额度权重输入、一键派活、错误提示且保留推荐）；③ 已连接 Agent →「所用模型」下拉 + 状态；④ 模型列表（四维分输入、额度权重输入、恢复评分表、估算标注、绑定 Agent/提供方/系列）；头部 Badge 显示评分表来源（GitHub 最新 / 缓存 / 内置版兜底 / 未配置）与 catalog 状态（在线 / 离线缓存含日期 / 暂无）以及工作区。跟随宿主主题变量。
- **测试**：`src/engine/recommend.test.ts`、`src/capability/capability.test.ts`、`src/worker.test.ts`、`src/panel.test.tsx`（`orca/testing` 的 `mockHost` / `mountWorker` / `mount`）；`src/panel.check.ts` 提供 fresh / ready / offline 三个渲染场景（用固定 `requests` 顶替 worker，check 时不联网）。

## 验证记录（本机执行）

| 命令 | 结果 |
| --- | --- |
| `orca plugin validate . --json` | `ok: true`，exit 0，`valid: true`，`errors: []`，grants 5 项 |
| `orca plugin test . --json` | `ok: true`，exit 0，4 个测试文件 87 个用例全过 |
| `orca plugin check . --json` | `ok: true`，exit 0，fresh / ready / offline 三个面板场景渲染通过 |
| `npx -y -p typescript@5.6 tsc -p . --noEmit` | exit 0，无类型错误 |
| `node scripts/sync-builtin-scores.mjs` | 写入 `src/capability/builtin-scores.ts`（23 个模型），与 `data/scores.json` 一致 |
| `data/scores.json` schema 校验 | 通过（`data/scores.schema.json` 与 `contracts/scores.schema.json` 哈希一致） |

未做：`orca plugin dev load`（需批准插件权限指纹，由 lily 在真机确认 5 项权限后执行）；GitHub 发布动作（打 `v0.1.0` tag、加 `orca-plugin` topic）按要求等 lily 确认；面板真机截图待加载后补充。

## 真机加载实测（2026-12-31，Orca 1.4.328）

- `orca plugin dev load . --json` → 返回 `approval_required` + 指纹 `ap1-bfac3d574ab13c62af205a143eda0389`，权限清单与上表 5 项一致；经用户「装上这个插件试一下」指令后 `--approve` 加载成功，插件状态 `running`。
- 首次 `fleet.getState`（无工作区）暴露并修复一个真机问题：models.dev 全量快照约 2.45 MB，`orca.storage.set` 单值上限 262144 字节，报 `value exceeds 262144 bytes`，旧代码把缓存写失败当成拉取失败导致 `catalogStatus.origin=empty`。已改为：超过 200,000 字节预算时按 UTF-8 字节自动分块（`catalog.cache.v1.chunk.<i>` + 主键 manifest），缓存写失败不再丢弃本次远程结果；补了分块/缺块/写失败 4 个单测。
- 重载后真实状态：`catalogStatus = { origin: 'remote', offline: false, cacheDate: '2026-12-31' }`，`catalog` 23 个模型带上了 models.dev 规格（如 `anthropic/claude-opus-5-6` → Anthropic / 1,000,000 上下文 / Claude Opus 5.6）；`scoresStatus = { origin: 'builtin', offline: true, updatedAt: '2026-12-31', error: '请求超时（10s）' }`——本机直连 `raw.githubusercontent.com` 不通，按设计回退内置版并在面板标注；`workspaceId` 在通过 `orca repo add` + `orca worktree activate` 打开本仓库工作区后能正确读到。
- 真机 `fleet.recommend`（目标「做一个贪吃蛇网页游戏」，难度 3，0 个已连接 Agent）→ `mode: 'no-candidate'` + 可读提示「没有可用候选：当前没有已连接且绑定了模型的 Agent」，没有崩溃；`fleet.setQuotaWeight` 设 3 后 `quotaWeights` 正确落库，改回 `null` 后清空。
- `orca plugin open local.agentfleet --panel agentfleet` 可在侧边栏打开面板，`orca plugin shot` 生成真机截图 `docs/panel.png`（深色主题、读屏完整、无渲染错误）。
- 未验证项：本机没有安装任何 Agent CLI（claude / codex / gemini / opencode 均不在 PATH，Orca 账号列表也为空），所以「已连接 Agent → 绑定模型 → 生成推荐 → 一键派活」这条真实链路没法在真机上走完，目前由 87 个单测 + `orca plugin check` 的 mock 场景覆盖。

## 后续修订：真机试用反馈（2026-12-31）

用户反馈「所用模型」下拉里出现了实际上自己并没有的模型（截图为 GPT-5.4 mini / GPT-6 Luna / GPT-6.1 Sol / GLM 等），经核实：

- 下拉候选来自 `data/scores.json` 的 23 个社区评分表种子模型（`buildViews` 里 `catalog = 评分表模型 ∪ 已绑定模型`），只是 models.dev 公共目录里存在的型号，不代表用户已开通/本机可用；Orca host API 也不提供账号模型清单。
- 真机当时连接了 `opencode2`，`DEFAULT_AGENT_MODELS.opencode2 = 'openai/gpt-6.1-sol'` 被自动套用，导致它被默认勾选并进入候选池——与「未绑定不进候选池」的约定不符，是波次 1 多加默认映射的副作用。

修订内容：

- 删除 `DEFAULT_AGENT_MODELS` 自动默认绑定；`resolveEffectiveBindings(stored, connectedKinds)` 只认 storage 里显式保存的非空绑定，没存过/存空串都不绑定、不进候选池。
- 面板「3. 已连接 Agent → 所用模型」增加说明：候选来自社区评分表，不代表已开通或本机拥有；并新增「自定义模型 ID」输入框 + 「绑定自定义模型」按钮（形状 `provider/model`，不能含空格；不在评分表里的模型走估算并标注）。worker 端 `fleet.setAgentBinding` 同步做形状校验与 trim。
- 测试：更新 capability / worker / panel 单测（显式绑定夹具、无默认不猜、自定义模型 ID 合法/非法、面板未绑定显示与提示），共 90 个用例全过；`validate` / `check` / `tsc` 全过。
- 真机重载后：工作区 `测试插件` 里 `opencode2` 已显示「未绑定」，`agentBindings = {}`、`models = 0`；重拍 `docs/panel.png`。

## 后续修订：CC Switch 候选来源（2026-12-31）

用户问「可不可以通过 cc switch 来绑定」。核实与实现：

- 本机装有 CC Switch（`C:\Users\he\AppData\Local\Programs\CC Switch`），数据在 `~\.cc-switch\cc-switch.db`（SQLite）。`opencode` 应用下有 9 个供应商共 16 个模型（pirten/qiniu/zhipu/moi/sybil/scnet/amd/dots/maas）；`codex` 当前供应商有 `model = "deepseek-flash"` + `model_catalog_json`；claude/gemini/grokbuild 只有空官方模板。
- 真机 worker（trusted-worker，Node v26）实测可读该数据库与本地文件；`node:sqlite` 内置，只读打开即可，不需要新增 Orca 权限（manifest 仍是原来的 5 项）。
- 新增 `src/capability/ccswitch.ts`：只读 `providers` 表的 `id/app_type/name/settings_config/is_current`，按 `agentKind → app_type` 映射（opencode/opencode2→opencode、codex→codex、claude→claude、gemini→gemini、grok→grokbuild、dsh→dsh）抽取模型 id：opencode/dsh 用 `models` 键拼 `<providerId>/<modelKey>`；其中 opencode 只保留 **opencode 实际写进配置** 的供应商（读 `~/.config/opencode/opencode.json` 的 `provider` 键做过滤，配置里没有的供应商如本机 `zhipu` 不列出；配置读不到时才退回全部 opencode 行）；codex 取当前配置 `model` + `model_catalog_json` 的 slug；claude/gemini/grok 取当前 env 的模型变量。只输出模型 id/名字（`CcSwitchCandidate`），`settings_config` 里的 API Key 绝不进返回值/storage/日志/面板。
- worker `buildState` 把结果挂在 `FleetState` 的向后兼容可选扩展字段 `ccSwitch?: CcSwitchInfo` 上（定义在 `src/capability/ccswitch.ts`；**冻结的 `contracts/` 未改动**，是否回写进 contracts v2 待维护者确认）。读不到（未安装/报错）统一降级成 `missing`/`error`，不影响其余状态。
- 面板：顶部新增徽章（如「CC Switch：已读取 16 个已配置模型」/「未检测到（下拉改用评分表候选）」）；Card 3 每个 Agent 的下拉在有 CC Switch 候选时**只列该应用配置的模型**，并注明「候选来自 CC Switch 的 X 对应应用配置（N 个模型）」；无候选才退回评分表目录并提示；已绑定但不在候选里的值会补一条「当前绑定」选项避免 Select 非法值；自定义模型 ID 入口保留。新增 `src/node-builtins.d.ts` 收窄声明 node:fs/os/path/sqlite 类型（仓库不装 @types/node）。
- 测试：新增 `src/capability/ccswitch.test.ts`（映射、opencode/dsh 提取、codex 当前供应商+catalog、claude/gemini/grok env 提取、非法 JSON、脱敏不含 key、读取器抛错降级），`worker.test.ts` 加 ccSwitch 夹具与 3 个用例（含 opencode2 绑定 `qiniu/minimax/minimax-m4` 后以估算分进池）、`panel.test.tsx` 加 2 个用例（CC Switch 候选优先/选择发 setAgentBinding；missing/error 退回评分表）。共 **106 个用例全过**（含 opencode 供应商过滤、opencodeProviderIdsFromConfig 解析、dsh 不受过滤影响等用例），`orca plugin validate` / `check` / `tsc -p .` 全过。
- 真机重载后 `fleet.getState`：agents=`opencode2`，`agentBindings={}`、`models=0`、`catalog=23`，`ccSwitch.status=available`，`byAgentKind.opencode2` 16 个模型（amd/maas/qiniu/zhipu/dots/moi/pirten/scnet/sybil）；重拍 `docs/panel.png` 可见「CC Switch：已读取 16 个已配置模型」徽章与新说明。

### 补充：opencode 只列实际写进配置的供应商（2026-12-31）

用户要求「只列 opencode 实际写进配置的供应商」。`src/capability/ccswitch.ts` 新增 `opencodeProviderIdsFromConfig()`，真实读取时解析 `~/.config/opencode/opencode.json` 的顶层 `provider` 键，作为 `buildCcSwitchInfo` 的 `opencodeProviderIds` 过滤 opencode 行；`provider` 对象为空（`{}`） → opencode 下拉为空，不回退；缺文件/坏 JSON/无 `provider` 对象 → 不过滤（回退全部 opencode 行）。dsh 与其他应用不受影响。真机（验证期间 Orca 自动更新到 1.4.329 并重启）重载后 `fleet.getState`：`ccSwitch.byAgentKind.opencode2` 14 个模型（amd/maas/qiniu/dots/moi/pirten/scnet/sybil），不再含 `zhipu/glm-5.4`、`zhipu/glm-5.3-flash`；单测 106 全过，validate/check/tsc 全过，`docs/panel.png` 重拍。

### 补充：真机「无法分工：没有已连接且绑定了模型的 Agent」排查与提示修复（2026-12-31）

用户截图反馈点「生成分工」后提示「无法分工：没有已连接且绑定了模型的 Agent」。排查：真机 `opencode2` 已连接，但 storage `agent.bindings.v1 = {"opencode2":""}`（显式未绑定），候选池为空 → 引擎返回 no-candidate；用 `plugin shot --act` 真实选择 `amd/Qwen4-35B-A3B` 可正常写入并绑定，确认下拉绑定链路本身正常，问题在于用户尚未为 opencode2 选定模型 + 提示文案把「已连接但未绑定」说成「没有已连接」+ 绑定变更后旧推荐不刷新。

修复（`src/panel.tsx`）：① no-candidate 时若存在已连接但未绑定的 Agent，明确点名（如「已连接的 Agent（opencode2）还没有绑定『所用模型』：请到下方 3 节…」），并过滤掉引擎那条误导性的 no-candidate 提示；没有已连接 Agent 时单独提示先启动 Agent。② 候选/排序输入变化（绑定、额度权重、锁定主模型、四维覆盖）后自动清空旧推荐与派活结果，提示重新点「生成分工」，不再停留在过期的「无法分工」。新增 2 个面板单测，共 **108 个用例全过**，validate/check/tsc 全过；已把真机测试用的临时绑定恢复为未绑定（storage `{"opencode2":""}`），重载并重拍 `docs/panel.png`。
