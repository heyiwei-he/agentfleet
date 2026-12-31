# AgentFleet（Orca 插件版）

给 Orca（[stablyai/orca](https://github.com/stablyai/orca)）做的模型分工插件：读出你在 Orca 里已连接的 Agent，用社区维护的模型能力表（`data/scores.json` + models.dev catalog）判断谁强谁便宜，按「**强模型规划验收、高性价比模型干活、中档模型复核**」推荐分工，点一下「一键派活」就通过 Orca 现有的 `agent.launch` 把任务交给主 Agent。依附 Orca 现有编排，不重复造调度中心。

仓库：<https://github.com/heyiwei-he/agentfleet> · 进度与冲突记录：[`AGENTS_STATUS.md`](./AGENTS_STATUS.md)

![AgentFleet 面板（Orca 深色主题真机截图）](./docs/panel.png)

## 功能概览

- **读取已连接 Agent**：通过 Orca host API `workspace.readContext` + `agents.list` 取当前聚焦工作区里的 Agent。
- **Agent → 模型绑定**：Orca 的 `agents.list` 不返回模型名，所以面板给每个已连接的 Agent 一个「所用模型」下拉（绑定存 `orca.storage` 的 `agent.bindings.v1`）；未绑定的 Agent 不进候选池，插件不会自动猜默认模型。下拉候选**优先来自本机 CC Switch 里你实际配置过的模型**（只读 `~/.cc-switch/cc-switch.db`，只取模型 id/名字，不读密钥）；没读到 CC Switch 时才退回社区评分表目录（只是可评估的模型清单，不代表你已开通）；两种情况都可以直接填自定义模型 ID（`provider/model`）。
- **能力表**：
  - catalog：启动时拉 `https://models.dev/api.json`（规格、价格、上下文长度），缓存到 `catalog.cache.v1`，失败时用上次缓存并标注「离线缓存 + 日期」。
  - 评分：仓库内 `data/scores.json`，每个模型四维分（1–10 整数）：`reasoning` 推理、`coding` 编码、`speed` 速度、`costTier` 成本档位（1=最便宜，10=最贵，用档位不用真实单价）。
  - 优先级：用户覆盖（storage）> GitHub 最新版（`scoresUrl`）> 仓库内置版。
  - 未知模型：按同系列已知模型最低分估算；无同系列取全表最低分；面板标「估算」。
- **分工推荐**（硬过滤 → 软排序，纯函数引擎 `src/engine/recommend.ts`）：
  - 额度权重 `< 5%` 硬排除；全池都 `< 5%` 时放行难度 1 兜底并红字提示。
  - 难度 ≥ 4 时，`coding` 低于全池中位数的模型不能当「工」。
  - 主 = `reasoning` 最高（可手动锁定）；工 = `(coding × 2 + speed) / costTier` 最高，额度权重 5%–20% 的减半；审 = 剩余模型里 `reasoning` 中档；只剩两个模型时审由主兼任，单模型降级为「单模型模式」。
  - 每条推荐都带人话理由。
- **一键派活**：把目标 + 分工拼成提示词（`contracts/prompt.ts`），调用 `agent.launch` 给主模型绑定的 Agent；失败时面板展示具体原因并保留推荐结果，429 限流只提示稍后重试，**不会自动换模型重发**。
- **轻量额度权重**：每个模型手填 0–100 的剩余额度百分比（默认 100），只用于硬排除与减半，标注「手动估算」，不接任何平台余额接口。
- **不做**：额度管家、模型擂台、成本账本（二期另做）。

## 安装

要求：Orca ≥ 1.4.248（`agent:launch` 能力的最低版本，manifest 已写 `engines.orca: ">=1.4.248"`）。

### 方式一：Orca 界面加载本地目录（开发 / 试用）

1. 克隆本仓库：`git clone https://github.com/heyiwei-he/agentfleet.git`
2. 在 Orca 打开 **Settings → Plugins → ⋯ → Development folders**，添加该目录；或命令行：

   ```powershell
   orca plugin dev load . --json
   ```

3. 首次加载会打印权限清单和指纹（fingerprint），核对下方「权限清单」后批准：

   ```powershell
   orca plugin dev load . --approve <fingerprint> --json
   ```

4. 在 Orca 右侧栏打开 **AgentFleet** 面板（或 `orca plugin open local.agentfleet --panel agentfleet`）。

### 方式二：从 Git 仓库安装

Orca 支持按 Git 仓库地址安装插件（`publisher` 由仓库 owner 决定，本仓库不写 `publisher` 字段）。在 Orca 的插件界面填入仓库地址 `https://github.com/heyiwei-he/agentfleet` 并确认权限即可。发布到社区目录（打 `v0.1.0` tag、加 `orca-plugin` topic）属于发布动作，待维护者确认后再做。

## 权限清单（共 5 项）

| 能力 | 用途 |
| --- | --- |
| `agent:read` | `agents.list` 读出当前工作区已连接的 Agent |
| `agent:launch` | 「一键派活」用 `agent.launch` 启动主 Agent 并发送提示词 |
| `storage:own` | 存用户覆盖的四维分、额度权重、Agent→模型绑定、主锁定、catalog / 评分表缓存 |
| `settings:own` | 读 `scoresUrl` 设置项 |
| `workspace:read` | `workspace.readContext` 取当前聚焦工作区的 `workspaceId`（`agent.launch` 必填） |

- 执行模式：`trusted-worker`（面板 `src/panel.tsx` 运行在沙箱里，不联网；worker `src/worker.ts` 在独立 Node 进程里运行）。
- **关于网络权限**：Orca 插件的 manifest 没有 network / 域名白名单这一能力项（能力枚举里不存在），网络访问由 `trusted-worker` 进程用本机网络发起。本插件所有远程请求只在 worker 里做，且只请求两处：`https://models.dev/api.json` 和 `scoresUrl`（默认 `https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json`）。面板不发起任何网络请求，插件不上传任何数据、不读取用户项目文件内容。
- **关于读取 CC Switch**：`trusted-worker` 是独立 Node 进程，用 Node 内置 `node:fs` / `node:sqlite` 以只读方式打开 `~/.cc-switch/cc-switch.db`（不存在就降级为「未检测到」）。这是本地文件读取，**不需要也不会新增 Orca 权限项**（manifest 里没有文件系统权限枚举，权限清单仍是上面 5 项）；不写 CC Switch 数据库、不改任何 CC Switch 配置，`settings_config` 里含 API Key，但只解析出模型 id/名字，密钥不进 `FleetState`、storage、日志或面板。
- 相比任务书原列的 4 项，多出的 `workspace:read` 是 `agent.launch` 获取 `workspaceId` 的必需项，已经用户确认（详见 `AGENTS_STATUS.md` 冲突 3）。

## 使用

1. 在 Orca 工作区里启动至少一个 Agent（Claude Code / Codex / Gemini 等），打开 AgentFleet 面板。
2. 在「已连接的 Agent」区给每个 Agent 选择它实际使用的模型（未绑定则不进候选池，插件不会自动猜默认模型）。如果本机装了 CC Switch，下拉只列出 CC Switch 里该应用实际配置的模型（如 `opencode2` → CC Switch 的 `opencode` 供应商，模型 id 形如 `zhipu/glm-5.4`、`qiniu/minimax/minimax-m4`），面板会标「CC Switch：已读取 N 个已配置模型」；没读到 CC Switch 时退回评分表候选并明确提示。也可直接填自定义模型 ID，如 `openai/gpt-6.1-sol`，不在评分表里的会标「估算」。
3. 输入目标一句话（例如「做一个贪吃蛇网页游戏」），选难度 1–5（默认 3），点「生成分工」。
4. 需要时在「分工推荐」里锁定主模型（下拉选具体模型；选「自动选择」解除锁定），或给某模型填额度权重（0–100，手动估算）。
5. 点「一键派活」把提示词发给主 Agent；失败会在面板显示原因并保留推荐结果。

## 评分表维护（`data/scores.json`）

`data/scores.json` 是评分的唯一事实来源，格式由 `data/scores.schema.json`（与 `contracts/scores.schema.json` 逐字节一致）约束：

```json
{
  "schemaVersion": 1,
  "updatedAt": "YYYY-MM-DD",
  "models": {
    "anthropic/claude-sonnet-5-6": {
      "reasoning": 8,
      "coding": 9,
      "speed": 6,
      "costTier": 5,
      "note": "可选备注"
    }
  }
}
```

- 四个维度都是 **1–10 的整数**；`costTier` 是档位（1=最便宜，10=最贵），不写真实单价。
- 约每周看一次 LMArena / SWE-bench，有变动改对应行并更新 `updatedAt`。
- 改完 `data/scores.json` 后**必须**重新生成内置副本并一起提交：

  ```bash
  node scripts/sync-builtin-scores.mjs   # 写 src/capability/builtin-scores.ts
  ```

- 提 PR 时 GitHub Actions（`.github/workflows/ci.yml`）会自动：
  1. 用 JSON Schema 校验 `data/scores.json`，并检查两份 schema 一致；
  2. 重跑同步脚本并检查 `src/capability/builtin-scores.ts` 是否有 diff（没同步直接红）。
- 插件运行时默认从 `scoresUrl`（`https://raw.githubusercontent.com/heyiwei-he/agentfleet/main/data/scores.json`）拉最新评分表；你可以在插件设置里把它换成自己 fork 的 raw 地址，或者留空只用内置版。拉取失败会回退上次成功的缓存（`scores.github.v1`），再不行就用内置版，面板会标注当前来源（GitHub 最新 / 缓存 / 内置版兜底 / 未配置）。

## 候选模型从哪来（CC Switch 只读，可选）

| 面板里的 Agent kind | 读 CC Switch 的 `app_type` | 怎么取模型 |
| --- | --- | --- |
| `opencode` / `opencode2` | `opencode` | 只保留 **opencode 实际写进配置** 的供应商（`~/.config/opencode/opencode.json` 的 `provider` 键），取其 `settings_config.models` 键拼成 `<providerId>/<modelKey>`（允许 modelKey 带 `/`）；opencode 配置文件读不到时才退回全部 CC Switch opencode 行 |
| `dsh` | `dsh` | 同上 |
| `codex` | `codex` | 当前供应商（`is_current=1`）配置里的 `model` + `model_catalog_json` 文件的 `slug` 列表，拼成 `<model_provider>/<slug>` |
| `claude` / `gemini` / `grok` | `claude` / `gemini` / `grokbuild` | 当前供应商 `env` 里的模型变量（如 `ANTHROPIC_MODEL`），缺 provider 前缀时补 `anthropic/`、`google/`、`xai/` |

- 没装 CC Switch / 数据库不存在 → 面板徽章「CC Switch：未检测到（下拉改用评分表候选）」；读取失败 → 「CC Switch：读取失败」，都自动退回评分表目录，插件其余功能不受影响。
- opencode 的候选会按 `~/.config/opencode/opencode.json` 的 `provider` 键过滤：CC Switch 里存着但当前 opencode 配置没写的供应商（例如本机 CC Switch 有 `zhipu`、但 `opencode.json` 只写了 8 个供应商）不会出现在下拉里；如果 `opencode.json` 里一个供应商都没有则下拉为空，不会回退到全部 CC Switch 行。
- 不在上面的 kind（如 `muse`）或 CC Switch 里没有该应用配置 → 该 Agent 的下拉退回评分表候选。
- 该字段 `ccSwitch?: CcSwitchInfo` 是 `FleetState` 的向后兼容可选扩展，定义在 `src/capability/ccswitch.ts`；冻结的 `contracts/` 目录未改动（是否回写进 contracts v2 待维护者确认）。

## 离线与缓存行为

- **catalog**：启动尝试拉 `https://models.dev/api.json`（约 7.5 MB，超时 15 秒），成功后写入 `catalog.cache.v1`；失败用上次缓存并在面板标注「离线缓存（日期）」；完全没有缓存则标「暂无」，但内置评分表仍可用，插件不会崩。Orca 插件 storage 单个值上限 256 KiB，而全量快照约 2.4 MB，所以大快照会自动拆成多块存到 `catalog.cache.v1.chunk.<i>`（主键存 manifest），启动时合并读取；缓存写入失败不影响本次拉到的结果。
- **评分表**：`scoresUrl` 拉取失败用 `scores.github.v1` 缓存，再失败用内置版（`origin=builtin`，`offline=true`），面板头部状态 Badge 会显示来源。
- 断网重启 Orca 后，面板用缓存能力表正常工作并明确标注离线（对应验收标准 6）。

## 与任务书 / 官方指南的冲突与决策

按任务书要求，所有冲突都记录在 [`AGENTS_STATUS.md`](./AGENTS_STATUS.md)，结论如下：

1. `agents.list` 不返回模型名 → 面板给每个已连接 Agent 一个「所用模型」下拉，绑定存 storage，未绑定不进候选池；只有用户显式选择/填写的绑定才生效，不自动猜默认模型。（用户已确认；后按真机试用反馈去掉自动默认）
2. manifest 没有网络权限枚举 → 远程拉取放 `trusted-worker`，无需也无法声明域名白名单。（核实结论）
3. `agent.launch` 需要 `workspaceId` → 新增 `workspace:read`，共 5 项能力。（用户已确认，方案 A）
4. 仓库 owner 未定 → 已确认仓库为 `https://github.com/heyiwei-he/agentfleet`，`repository` / `homepage` / `scoresUrl` 默认值已指向它。

## 目录结构

- `orca-plugin.json`：manifest（`trusted-worker`；面板 `agentfleet`；设置项 `scoresUrl`；5 项能力）。
- `contracts/`：冻结共享契约（类型、常量、算法规范、协议、提示词、schema）。子模块只读不改。
- `data/scores.json`、`data/scores.schema.json`：社区评分表与 schema。
- `scripts/sync-builtin-scores.mjs`：把 `data/scores.json` 同步为 `src/capability/builtin-scores.ts`。
- `src/engine/recommend.ts`：纯函数分工引擎 + 单元测试。
- `src/capability/`：catalog / 评分表拉取与缓存、覆盖层、估算兜底、Agent 绑定解析（不自动猜默认）与自定义模型 ID 校验、CC Switch 只读候选（`ccswitch.ts`）。
- `src/worker.ts`：`fleet.*` 请求处理、状态组装、一键派活。
- `src/panel.tsx`：Orca components 面板。
- `src/test-support/fixtures.ts`：测试夹具。
- `src/panel.check.ts`：`orca plugin check` 的渲染场景（fresh / ready / offline）。
- `.github/workflows/ci.yml`：评分表 schema 校验 + 内置同步检查（有 Orca CLI 时再跑插件校验）。

## 开发与验证

本机 Orca CLI 常见路径为 `D:\Orac\resources\bin\orca.exe`（不在 PATH 上），下文用 `ORCA` 代指。

```powershell
ORCA plugin validate . --json    # manifest 与目录校验
ORCA plugin test . --json        # 单元测试（node:test / orca/testing）
ORCA plugin check . --json       # 校验 + stand-in host 渲染面板场景
npx -y -p typescript@5.6 tsc -p .  # 类型检查（.orca/types 由 ORCA plugin types 生成，不入库）
ORCA plugin dev load . --json    # 加载为开发插件（首次需 --approve <fingerprint>）
```

没有构建步骤：Orca 加载时直接转译 `.ts` / `.tsx`。

> 截图：`docs/panel.png` 为 `orca plugin shot local.agentfleet --panel agentfleet` 在真机 Orca 生成的面板截图（深色主题，工作区已打开但尚未连接 Agent 的空态）。

## 二期（本期不做）

- 模型擂台：同一任务派多个模型，自动打分选最优。
- 成本账本：每次派活记账，月度报表。
- 额度管家：单独插件，实时余额 + 自动切换。
