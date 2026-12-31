# contracts/ — 冻结共享契约 v1（波次 0，2026-12-31）

本目录是 AgentFleet 各模块之间的唯一契约来源，**已经冻结**：波次 1 的 A / B / C 子代理只能读，不能改；要改动必须停下来找 lily 拍板。

| 文件 | 内容 | 主要使用方 |
| --- | --- | --- |
| `scores.schema.json` | `data/scores.json` 的 JSON Schema（draft 2020-12）；`data/scores.schema.json` 是它的逐字节副本，CI 校验 `data/scores.json` | A（能力表）、CI |
| `types.ts` | 四维分 `ModelScore`、`ScoresFile`、catalog 规格 `ModelSpec`、`ConnectedAgent`、`ModelView`、`FleetState`、来源状态、storage 缓存快照 | A / C / worker |
| `constants.ts` | storage key、settings key、端点（`https://models.dev/api.json`）、额度阈值（`<5` 硬排除、`5–20` 减半）、难度阈值（`≥4` 看 coding 中位数） | A / B / C / worker |
| `assignment.ts` | 分工引擎输入 `AssignmentInput` / 输出 `AssignmentResult` 及**规范性算法说明**（硬过滤 → 工人限制 → 主 → 工 → 审 → 降级 → 提示 → 理由格式） | B（引擎）、worker、C |
| `protocol.ts` | 面板 ↔ worker 的请求名、入参、返回值（`fleet.getState` / `fleet.refreshScores` / `fleet.refreshCatalog` / `fleet.setQuotaWeight` / `fleet.setOverride` / `fleet.clearOverride` / `fleet.setLockedPrimary` / `fleet.setAgentBinding` / `fleet.recommend` / `fleet.dispatch`）与推送事件 `fleet.changed` | C（面板）、worker |
| `prompt.ts` | 一键派活提示词拼装函数 `buildDispatchPrompt`（纯函数，输出确定） | worker |
| `orca-protocol.ts` | 把 `FleetRequests` / `FleetPanelEvents` 声明进 `orca` 模块（类型增强），`tsconfig.json` 已把 `contracts` 纳入 `include` | C / worker / A |

约定：

- 相对导入一律不带扩展名（`import type { FleetState } from '../contracts/types'`），`orca` 转译与 `npx tsc -p .` 都接受。
- 只有 `orca`、`orca/*` 和相对文件可被面板 / worker 导入；本目录不依赖任何 npm 包，也不做网络 / 文件 IO。
- `contracts/` 里的常量（`STORAGE_KEYS`、`SETTINGS_KEYS`、`ENDPOINTS`、`QUOTA`、`DIFFICULTY_RULES`）是所有模块共用的，不要在别处重复写一份字面量。
