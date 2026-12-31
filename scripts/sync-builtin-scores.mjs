// 由 data/scores.json 生成 src/capability/builtin-scores.ts（内置评分表副本）。
// 用法：node scripts/sync-builtin-scores.mjs
// data/scores.json 是唯一事实来源；CI 会重跑本脚本并检查 builtin-scores.ts 是否有 diff。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dataPath = resolve(root, 'data/scores.json')
const outPath = resolve(root, 'src/capability/builtin-scores.ts')

const file = JSON.parse(readFileSync(dataPath, 'utf8'))
const lines = []
lines.push('// 本文件由 scripts/sync-builtin-scores.mjs 从 data/scores.json 生成，请勿手改。')
lines.push("// 改评分请改 data/scores.json 后重新运行该脚本；builtin-scores.test.ts 会校验两者一致。")
lines.push("import type { ScoresFile } from '../../contracts/types'")
lines.push('')
lines.push('export const BUILTIN_SCORES: ScoresFile = ' + JSON.stringify(file, null, 2))
lines.push('')

mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, lines.join('\n'), 'utf8')
console.log(`wrote ${outPath} (${Object.keys(file.models).length} models)`)
