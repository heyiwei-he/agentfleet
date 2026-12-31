# AgentFleet（Orca 插件版）

给 Orca（[stablyai/orca](https://github.com/stablyai/orca)）做的模型分工插件：读出用户在 Orca 里已连接的 Agent，用社区维护的模型能力表（`data/scores.json` + models.dev catalog）判断谁强谁便宜，按「强模型规划验收、高性价比模型干活、中档模型复核」推荐分工，用户点一下就派活。依附 Orca 现有编排，不重复造调度中心。

> 当前处于**波次 0**：脚手架 + 冻结契约（`contracts/`）。功能模块在波次 1 / 波次 2 实现，进度与冲突汇报见 [`AGENTS_STATUS.md`](./AGENTS_STATUS.md)。

## 结构

- `orca-plugin.json`：插件 manifest（`trusted-worker`，面板 `agentfleet` + worker `src/worker.ts`，设置项 `scoresUrl`，四项能力）。
- `contracts/`：**冻结共享契约**（`scores.schema.json`、`types.ts`、`constants.ts`、`assignment.ts`、`protocol.ts`、`prompt.ts`），详见 `contracts/README.md`。
- `data/scores.json`：社区维护的模型四维评分表（schema 在 `data/scores.schema.json`，与 `contracts/scores.schema.json` 一致）。
- `src/`：面板（`panel.tsx`，components/TSX）、worker（`worker.ts`）、模块与测试。

## 开发

本机 Orca CLI 在 `D:\Orac\resources\bin\orca.exe`（不在 PATH 上），以下用 `ORCA` 代指。

```powershell
ORCA plugin validate . --json     # 校验 manifest 与目录
ORCA plugin test . --json         # 跑 *.test.ts(x)（node:test / orca/testing）
ORCA plugin check . --json        # 校验 + 用 stand-in host 渲染面板
npx -p typescript@5.6 tsc -p .    # 类型检查（.orca/types 由 orca plugin types 生成，不入库）
ORCA plugin dev load . --json     # 加载为开发插件（需 lily 用 --approve <fingerprint> 批准）
```

没有构建步骤：Orca 加载时直接转译 `.ts` / `.tsx`。

维护评分表：改 `data/scores.json`（四维分均为 1–10 整数，`costTier` 1=最便宜、10=最贵，用档位不用真实单价），更新 `updatedAt`，提 PR；schema 在 `data/scores.schema.json`。

插件 publisher 由安装来源决定（GitHub / GitLab 仓库 owner，或本地目录为 `local`）。
