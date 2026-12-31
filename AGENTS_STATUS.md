# AGENTS_STATUS — AgentFleet（Orca 插件版）

> 按任务书要求，指南与实际核实结果和任务书冲突 / 有缺口的地方都记在这里，向 lily 汇报并等确认。

## 当前进度：波次 0 完成，等 lily 确认后进入波次 1

- [x] 第一步：`orca skills get orca-plugin-authoring` 拿官方指南（Orca 1.4.328，CLI 实际路径 `D:\Orac\resources\bin\orca.exe`，不在 PATH 上），并读了 `manifest` / `host-api` / `recipes` / `workflow` / `cli` / `components` / `testing` 参考。
- [x] 脚手架：`worker-panel` 模板（TSX components 面板 + Node worker），`orca-plugin.json` 在仓库根目录，id = `agentfleet`，无 `publisher`。
- [x] 网络权限核实（见冲突 2）。
- [x] 冻结共享契约：`contracts/`（见下）。
- [x] `orca plugin validate . --json` 通过（exit 0）。
- [x] 提交到 `main`。
- [ ] 波次 1（A / B / C）—— 等 lily 确认后开始。
- [ ] 波次 2（联调 + README + CI）—— 等波次 1 完成。

## ⚠️ 指南与任务书冲突 / 缺口（请 lily 拍板）

任务书要求"遇到指南与任务书冲突，停下来汇报，不要自己改设计"。以下 4 条是按本机 Orca 1.4.328 的官方指南核实出来的，**没有擅自扩大权限或改需求**，只把事实和建议列出来：

### 冲突 1：Orca host API 读不到 Agent 用的模型

- 任务书 §3 写"输入：Orca 已连接的 Agent 列表及其模型（host API 以指南为准，如 `agents.list`）"。
- 指南 `references/host-api.md` 与实际生成的类型（`.orca/types/orca-host/index.d.ts`）里，`agents.list` 只返回：
  `{ terminalId, title, agent, state, stateStartedAt, sessionId?, task? }`。`agent` 是 **agent kind**（`claude` / `codex` / `gemini` / `opencode` / …），**整个插件 Host API 里没有任何字段或方法返回模型名**（在全部 `orca-*.d.ts` 里 grep `model` 为 0 命中）。
- 影响：面板没法"自动读出每个已连接 Agent 用什么模型"。
- 契约里已经按最小改动预置了方案（**待你确认**）：面板给每个已连接 Agent 一个"所用模型"下拉（从评分表 / catalog 里选），绑定关系存 `orca.storage`（`agent.bindings.v1`，`agentKind → modelId`）；未绑定模型的 Agent 不进候选池，面板提示"请先为 Agent 选择模型"。模型可选列表 = GitHub/内置评分表里的模型 ∪ 已绑定模型。
- 备选方案：内置一张 `agentKind → 默认模型` 映射表（如 `claude → anthropic/claude-sonnet-5-6`），用户可改。但这仍是人工映射，不是 Orca 真实模型。**请拍板**：用哪种（我建议第一种，用户自己选，不猜）。

### 冲突 2：manifest 没有"网络权限 / 域名白名单"这一项

- 任务书 §5 要求核实"插件发起外部 fetch（models.dev catalog 和 GitHub scores.json）是否需要额外声明网络权限或域名白名单"。
- 核实结果：**不需要，也无法声明**。manifest 的 `capabilities[].kind` 枚举只有 `workspace:read / workspace:write / agent:read / agent:launch / terminal:send / terminal:read / notifications:show / storage:own / secrets:own / settings:own / appearance:write / workspace:create / automation:read / automation:write / history:read`，**没有 network / fetch / domain 类能力**。
- 网络边界由 surface 决定：指南 "Gotchas" 写明面板（sandboxed HTML / frame）"No network: requests outside the plugin's files fail"；而 `trusted-worker` 是"Runs its own code in a separate Node.js process on the Orca host, with your user account's access to that machine"，即 Node 进程用本机网络，不经过 capability。
- 因此：所有远程拉取（`https://models.dev/api.json` 和 `scoresUrl` 指向的 `raw.githubusercontent.com`）只在 worker 里做；面板只和 worker 通信，不发起任何网络请求。本机已验证 `https://models.dev/api.json` 可直连（HTTP 200，约 7.56 MB，330 个 provider）。
- 最终权限清单因此仍是任务书 §5 的四项（见下），**没有多申请任何一项**。

### 冲突 3：`agent.launch` 派活需要 `workspace:read`，但任务书的最小权限清单里没有它

- `references/host-api.md`：`agent.launch({ workspaceId, agent, prompt })` **必填 `workspaceId`**。
- 能拿到 `workspaceId` 的方法只有 `workspace.readContext`（返回 `workspaceId`）或 `workspace.list`，两者都需要 **`workspace:read`** 能力。`agents.list` 不返回 `workspaceId`。
- 任务书 §5 写明"基础权限只申请必需的：`agent:read`、`agent:launch`、`storage:own`、`settings:own`（以官方指南的实际权限名为准，多一个都不申请）"，并且 §7 验收 3 要求"点一键派活后，主 Agent 真收到任务并开始拆解"——两者在当前权限下**无法同时满足**。
- 现状：manifest 里按任务书只放了四项，**没有擅自加 `workspace:read`**。后果是波次 2 的 `fleet.dispatch` 拿不到 `workspaceId`，一键派活只能失败（面板会报具体原因，不会静默失败）。
- 请你拍板二选一：
  - **A（推荐）**：加 `workspace:read`（官方描述："Read your projects and workspaces (names, branches, paths and agent status)…"，只读），变成五项能力，派活可用；
  - **B**：坚持四项，则一键派活无法真实调用 `agent.launch`，只能把拼好的提示词展示给用户手动复制（验收 3 无法通过）。

### 冲突 4：评分表 GitHub raw 地址的 owner 还不知道

- 任务书 §2 要求"插件启动时从 GitHub 拉最新 `scores.json`"，§9 写"lily 明天在 GitHub 新建空仓库 `agentfleet`（公开）"——目前仓库还没建，GitHub owner 未定，我无法编一个默认地址。
- 现状：manifest 的 `contributes.settings` 里加了一个 `scoresUrl`（string，默认 `""`），留空 = 只用仓库内置 `data/scores.json`（并在面板标注来源是"内置版"）；填入 raw 地址后 worker 启动就拉 GitHub 最新版，拉不到退回上次成功缓存 / 内置版。
- 请把仓库地址（`https://github.com/<owner>/agentfleet`）给我，我把默认 `scoresUrl` 填成 `https://raw.githubusercontent.com/<owner>/agentfleet/main/data/scores.json`，并在 `orca-plugin.json` 补 `repository` 字段。

### 其他与任务书不一致的小事实（不影响设计）

- 任务书 §0 写的 `orca plugin create . --template worker-panel --name "AgentFleet"`：模板要求目标目录**为空**，本仓库已有 `.gitignore` 和任务书，直接跑报 `invalid_argument: ... is not empty`。实际做法：先在空目录 `orca plugin create`，再把生成的文件（含 `.orca/`、`.gitattributes`、`src/`、`tsconfig.json`、`orca-plugin.json`）拷进仓库根目录，`.gitignore` 保留我们自己的更全版本。
- 任务书 §0 说"旧版任务书里写的 `orca plugin dev watch .` 未经官方文档证实，不要用"；本机 1.4.328 的官方指南 **The loop 第 2 步就是 `orca plugin dev watch`**，且有 `dev load / dev reload / dev inspect / dev emit / dev request` 等命令（见 `references/workflow.md`）。后续按指南的 `dev watch` 走，不按旧说法。
- `engines.orca` 从模板的 `>=1.4.246` 抬到 `>=1.4.248`：因为 `agent:launch` 能力要求 `>=1.4.248`（validate 会报错提示），这是指南规定的"取所用字段最新的 Since"。
- 评分表种子 `data/scores.json`（23 个主流模型，全部核对存在于当前 models.dev catalog）是我先按公开价格档位与常见认知打的初版，**请 lily 之后按 LMArena / SWE-bench 每周维护**；`data/scores.schema.json` 是 `contracts/scores.schema.json` 的逐字节副本，已用 jsonschema 校验通过。

## 最终权限清单（`orca plugin inspect . --json` 的 grants）

| 能力 | 用途 | 官方描述 |
| --- | --- | --- |
| `agent:read` | `agents.list` 读出已连接的 Agent（当前聚焦 workspace） | Get notified when agent status changes |
| `agent:launch` | 「一键派活」通过 `agent.launch` 启动主 Agent 并发送提示词 | Start and resume agents in your workspaces, local and SSH |
| `storage:own` | 存用户覆盖的四维分、额度权重、Agent→模型绑定、主锁定、catalog / GitHub 评分表缓存 | Store data in the plugin's own storage folder |
| `settings:own` | 读 `scoresUrl` 设置（contributes.settings） | Read and change the plugin's own settings |

execution：`trusted-worker`（模板要求：面板 + Node worker）。贡献点：1 个右侧栏面板 `agentfleet`（components / TSX，`src/panel.tsx`），1 个设置项 `scoresUrl`。**未申请**：`workspace:read`（见冲突 3）、`terminal:*`、`secrets:own`、`notifications:show` 等。

## 冻结契约（`contracts/`，波次 0）

- `contracts/scores.schema.json` + `data/scores.schema.json`：`scores.json` JSON Schema（draft 2020-12）。
- `contracts/types.ts`：`ModelScore` / `ScoresFile` / `ModelSpec` / `ConnectedAgent` / `ModelView` / `FleetState` / `ScoresStatus` / `CatalogStatus` / 缓存快照类型。
- `contracts/constants.ts`：`STORAGE_KEYS`、`SETTINGS_KEYS`、`ENDPOINTS`（`https://models.dev/api.json`）、`QUOTA`（`<5` 硬排除、`5–20` 减半）、`DIFFICULTY_RULES`（`≥4` 看 coding 中位数）。
- `contracts/assignment.ts`：分工引擎输入 / 输出类型 + **规范性算法说明**（含并列 tie-break、中位数定义、降级路径、提示顺序、理由格式）。
- `contracts/protocol.ts`：面板 ↔ worker 请求清单（`fleet.getState` / `fleet.refreshScores` / `fleet.refreshCatalog` / `fleet.setQuotaWeight` / `fleet.setOverride` / `fleet.clearOverride` / `fleet.setLockedPrimary` / `fleet.setAgentBinding` / `fleet.recommend` / `fleet.dispatch`）与推送事件 `fleet.changed`。
- `contracts/prompt.ts`：`buildDispatchPrompt`（一键派活提示词）。
- `contracts/orca-protocol.ts`：把请求 / 事件类型声明进 `orca` 模块（`tsconfig.json` 的 `include` 已加 `contracts`）。
- `contracts/README.md`：契约目录说明。**波次 1 三个子代理只能读，不能改。**

## 波次 1 目录划分（确认后派发）

| 子代理 | 负责目录（只动自己的） | 交付 |
| --- | --- | --- |
| A | `src/capability/` | models.dev catalog 拉取 + 本地缓存 + 离线标注；GitHub `scores.json` 拉取 + 失败回退缓存/内置版；用户覆盖层合并；未知模型按同系列最低分（无同系列给全表最低分）估算；`ModelView` / `FleetState` 组装纯逻辑 + 单元测试。必须附自测结果。 |
| B | `src/engine/` | 纯函数分工引擎（硬过滤 → 难度≥4 工人限制 → 主 / 工 / 审 → 降级 → 提示与理由），按 `contracts/assignment.ts` 规范实现 + 单元测试（含冲突、并列、锁定、额度 3%、全池 <5%、单模型、两模型、升级难度等用例）。必须附自测结果。 |
| C | `src/panel.tsx`、`src/panel.check.ts`、`src/panel.test.tsx`（以及 `src/ui/` 如需拆分） | 中文 components 面板：目标输入 + 难度选择 + 生成分工；分工表（主 / 工 / 审：模型名、四维分、额度权重输入框、推荐理由）；一键派活 + 状态 / 错误提示区；模型列表区（已连接 Agent 的模型行、四维分可改、估算标注、额度权重、Agent→模型绑定下拉）。跟随 Orca 主题变量。用 Mock/`requests` 自检，不等 A / B。必须附自测结果。 |

说明：`src/worker.ts`、`src/protocol.ts`、`src/panel*.tsx` 目前仍是模板的 counter 示例（validate / test / check 全绿），波次 2 由主代理替换为真实 worker 并接线 A/B/C；C 在波次 1 直接重写 `src/panel.tsx` 等面板文件、按契约里的 `fleet.*` 请求名与 Mock 数据自检。

## 验证记录（波次 0，全部在本机执行）

| 命令 | 结果 |
| --- | --- |
| `orca plugin validate . --json` | `ok: true`，exit 0，`valid: true`，`errors: []` |
| `orca plugin inspect . --json` | `ok: true`，exit 0，contentHash `607f4ea6…`，fileCount 30 |
| `orca plugin test . --json` | `ok: true`，2/2 通过（模板自带的 counter 面板 / worker 测试） |
| `orca plugin check . --json` | `ok: true`，exit 0（模板面板 2 个场景渲染通过） |
| `npx -p typescript@5.6 tsc -p .` | exit 0，无类型错误（含 `contracts/`） |
| jsonschema 校验 `data/scores.json` | 通过，23 个模型；23 个 id 均在当前 models.dev catalog 中存在 |

未做：`dev load / dev watch`（需要批准插件权限指纹，按指南要 lily 确认权限清单后再做）；波次 1 / 波次 2 任何代码。
