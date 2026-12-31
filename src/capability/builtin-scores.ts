// 本文件由 scripts/sync-builtin-scores.mjs 从 data/scores.json 生成，请勿手改。
// 改评分请改 data/scores.json 后重新运行该脚本；builtin-scores.test.ts 会校验两者一致。
import type { ScoresFile } from '../../contracts/types'

export const BUILTIN_SCORES: ScoresFile = {
  "schemaVersion": 1,
  "updatedAt": "2026-12-31",
  "models": {
    "anthropic/claude-opus-5-6": {
      "reasoning": 10,
      "coding": 9,
      "speed": 5,
      "costTier": 6
    },
    "anthropic/claude-sonnet-5-6": {
      "reasoning": 8,
      "coding": 9,
      "speed": 7,
      "costTier": 5
    },
    "anthropic/claude-haiku-5-5": {
      "reasoning": 6,
      "coding": 6,
      "speed": 10,
      "costTier": 1
    },
    "openai/gpt-6.3-astra": {
      "reasoning": 10,
      "coding": 9,
      "speed": 5,
      "costTier": 8
    },
    "openai/gpt-6.1-sol": {
      "reasoning": 8,
      "coding": 9,
      "speed": 7,
      "costTier": 4
    },
    "openai/gpt-5.4-mini": {
      "reasoning": 7,
      "coding": 8,
      "speed": 8,
      "costTier": 2
    },
    "openai/gpt-6-luna": {
      "reasoning": 6,
      "coding": 6,
      "speed": 10,
      "costTier": 1
    },
    "openai/gpt-5.4-nano": {
      "reasoning": 5,
      "coding": 5,
      "speed": 9,
      "costTier": 1
    },
    "google/gemini-3.1-pro-preview": {
      "reasoning": 9,
      "coding": 8,
      "speed": 7,
      "costTier": 4
    },
    "google/gemini-4-argon": {
      "reasoning": 9,
      "coding": 8,
      "speed": 6,
      "costTier": 6
    },
    "google/gemini-3.8-flash": {
      "reasoning": 8,
      "coding": 8,
      "speed": 9,
      "costTier": 3
    },
    "google/gemini-3.5-flash-lite": {
      "reasoning": 6,
      "coding": 6,
      "speed": 9,
      "costTier": 2
    },
    "deepseek/deepseek-v4-pro": {
      "reasoning": 8,
      "coding": 8,
      "speed": 6,
      "costTier": 2
    },
    "deepseek/deepseek-v4-flash": {
      "reasoning": 7,
      "coding": 7,
      "speed": 9,
      "costTier": 1
    },
    "moonshotai/kimi-k3.1-pro": {
      "reasoning": 8,
      "coding": 8,
      "speed": 6,
      "costTier": 4
    },
    "moonshotai/kimi-k2.7-code": {
      "reasoning": 7,
      "coding": 8,
      "speed": 7,
      "costTier": 2
    },
    "zai/glm-5.4": {
      "reasoning": 8,
      "coding": 8,
      "speed": 7,
      "costTier": 3
    },
    "zai/glm-5.3-flash": {
      "reasoning": 6,
      "coding": 7,
      "speed": 9,
      "costTier": 1
    },
    "alibaba/qwen3.8-max": {
      "reasoning": 8,
      "coding": 8,
      "speed": 6,
      "costTier": 4
    },
    "alibaba/qwen3.8-flash": {
      "reasoning": 6,
      "coding": 7,
      "speed": 9,
      "costTier": 1
    },
    "minimax/MiniMax-M4": {
      "reasoning": 7,
      "coding": 8,
      "speed": 7,
      "costTier": 2
    },
    "minimax/MiniMax-M3.1-Flash": {
      "reasoning": 6,
      "coding": 7,
      "speed": 9,
      "costTier": 1
    },
    "xai/grok-4.7": {
      "reasoning": 8,
      "coding": 8,
      "speed": 7,
      "costTier": 4
    }
  }
}
