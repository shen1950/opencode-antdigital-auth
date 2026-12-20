// 蚂蚁 MaaS 上实测能对话的模型，由 scripts/gen-models.mjs 生成，不要手改；重测见 scripts/README.md。
//
// 来源：research/probe-2026-12-20.jsonl、research/probe-2026-12-20-vision2.jsonl、research/probe-2026-12-20-vision3.jsonl
// 43 个：25 个能读图，0 个不调工具。
// 对话未证实（探测时平台繁忙，按平台给的对话限额列出）：qwen-coder-turbo
// 调工具未证实（先当能调）：qwen-coder-turbo
// 读图未证实（先当不能读）：ling-3.0-flash-vl, qwen-coder-turbo
//
// context / output 是平台给的输入 / 输出上限（token），0 表示平台没给。
export const MODELS = {
  "deepseek-v4.1-flash-1214": { name: "DeepSeek-V4.1-Flash-1214", context: 1000000, output: 384000, tools: true, vision: true },
  "minimax-m4": { name: "MiniMax-M4", context: 1000000, output: 512000, tools: true, vision: true },
  "ling-3.2-air": { name: "Ling-3.2-air", context: 1024000, output: 256000, tools: true, vision: true },
  "glm-5.4": { name: "GLM 5.4", context: 1000000, output: 128000, tools: true, vision: false },
  "ling-3.1-flash": { name: "Ling-3.1-Flash", context: 1000000, output: 256000, tools: true, vision: false },
  "qwen4-max": { name: "Qwen4-Max", context: 1000000, output: 128000, tools: true, vision: true },
  "lingsante-3.1-air-vl": { name: "LingSante-3.1-air-VL", context: 256000, output: 32000, tools: true, vision: true },
  "lingsante-3.1-flash": { name: "LingSante-3.1-flash", context: 1024000, output: 0, tools: true, vision: false },
  "ling-3.2-flash": { name: "Ling-3.2-flash", context: 1000000, output: 256000, tools: true, vision: true },
  "deepseek-v4.1-flash-1017": { name: "DeepSeek-V4.1-Flash-1017", context: 1000000, output: 384000, tools: true, vision: true },
  "kimi-k3.1-pro": { name: "Kimi K3.1 Pro", context: 1000000, output: 1000000, tools: true, vision: true },
  "minimax-m3.1-flash": { name: "MiniMax M3.1 Flash", context: 1000000, output: 528000, tools: true, vision: true },
  "ling-3.0-flash-sante": { name: "Ling-3.0-flash-Sante", context: 262000, output: 0, tools: true, vision: false },
  "ling-3.0-flash-vl": { name: "Ling-3.0-flash-VL", context: 0, output: 0, tools: true, vision: false },
  "deepseek-flash": { name: "DeepSeek-V4.1-Flash", context: 1000000, output: 384000, tools: true, vision: true },
  "kimi-k3": { name: "Kimi K3", context: 1000000, output: 1000000, tools: true, vision: true },
  "qwen3.8-flash": { name: "Qwen3.8-Flash", context: 1000000, output: 128000, tools: true, vision: true },
  "glm-5.3-flash": { name: "GLM-5.3-Flash", context: 1000000, output: 0, tools: true, vision: true },
  "deepseek-v4-pro-0813": { name: "DeepSeek-V4-Pro-0813", context: 1000000, output: 384000, tools: true, vision: false },
  "ling-3.0-flash-fin": { name: "Ling-3.0-flash-Fin", context: 256000, output: 256000, tools: true, vision: false },
  "deepseek-v4-flash-0731": { name: "DeepSeek-V4-Flash-0731", context: 1000000, output: 384000, tools: true, vision: false },
  "qwen3.8-max": { name: "Qwen3.8-Max", context: 1000000, output: 128000, tools: true, vision: true },
  "glm-5.3": { name: "GLM-5.3", context: 1000000, output: 128000, tools: true, vision: false },
  "lingdt-3.0-flash": { name: "LingDT-3.0-flash", context: 256000, output: 32000, tools: true, vision: false },
  "glm-5.2": { name: "GLM 5.2", context: 1000000, output: 128000, tools: true, vision: false },
  "minimax-m3": { name: "MiniMax M3", context: 512000, output: 512000, tools: true, vision: true },
  "kimi-k2.7-code": { name: "Kimi K2.7 Code", context: 256000, output: 16000, tools: true, vision: true },
  "deepseek-v4-pro": { name: "DeepSeek-V4-Pro", context: 1000000, output: 384000, tools: true, vision: false },
  "step-3.7-flash": { name: "Step 3.7 Flash", context: 256000, output: 256000, tools: true, vision: true },
  "qwen3.7-plus": { name: "Qwen3.7-Plus", context: 1000000, output: 64000, tools: true, vision: true },
  "minimax-m2.7": { name: "MiniMax M2.7", context: 200000, output: 131100, tools: true, vision: false },
  "qwen3.7-max": { name: "Qwen3.7-Max", context: 1000000, output: 64000, tools: true, vision: false },
  "glm-5.1": { name: "GLM 5.1", context: 128000, output: 200000, tools: true, vision: false },
  "kimi-k2.6": { name: "Kimi K2.6", context: 262000, output: 262000, tools: true, vision: true },
  "qwen3.6-plus": { name: "Qwen3.6-Plus", context: 1000000, output: 64000, tools: true, vision: true },
  "qwen-coder-turbo": { name: "Qwen-Coder-Turbo", context: 128000, output: 8000, tools: true, vision: false },
  "qwen3.5-27b": { name: "qwen3.5-27b", context: 256000, output: 64000, tools: true, vision: true },
  "qwen3.6-flash": { name: "qwen3.6-flash", context: 1000000, output: 65500, tools: true, vision: true },
  "qwen3-coder-flash": { name: "Qwen3-Coder-Flash", context: 1000000, output: 0, tools: true, vision: false },
  "qwen3.5-plus": { name: "Qwen3.5-Plus", context: 1000000, output: 64000, tools: true, vision: true },
  "MiniMax-M2.5": { name: "MiniMax-M2.5", context: 200000, output: 131000, tools: true, vision: false },
  "qwen3-vl-plus": { name: "Qwen3-VL-Plus", context: 128000, output: 32000, tools: true, vision: true },
  "qwen3.7-flash": { name: "Qwen3.7-Flash", context: 1000000, output: 128000, tools: true, vision: true },
}
