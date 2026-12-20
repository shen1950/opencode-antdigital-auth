// 从探测结果生成 models.mjs（实测能对话的模型表）。
// 用法：node scripts/gen-models.mjs research/probe-<日期>.jsonl [research/probe-<日期>-补测.jsonl …]
// 多个文件按先后合并：同一模型，后面的文件里非空的字段覆盖前面的（补测只跑读图时就是这样用）。
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const files = process.argv.slice(2)
if (!files.length) { console.error("用法：node scripts/gen-models.mjs research/probe-<日期>.jsonl […]"); process.exit(2) }
const OUT = fileURLToPath(new URL("../models.mjs", import.meta.url))

// transient 是一次没问成的应答：平台繁忙（5xx）或没连上（0），不是模型不能用的证据
const transient = (r) => !r || r.status === 0 || r.status >= 500

const rows = new Map()
// merge 合并同一模型的两份记录：后面的非空字段覆盖前面的；chat / tools / vision 只在整个
// 应答不为空时才替换（补测文件的 {status: null} 只是占位）
const merge = (had, rec) => {
  const out = { ...had }
  for (const [k, v] of Object.entries(rec)) {
    if (v === null || v === undefined) continue
    if (k === "chat" || k === "tools" || k === "vision") {
      if (v?.status != null) out[k] = v
      continue
    }
    out[k] = v
  }
  return out
}
for (const f of files) {
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue
    const rec = JSON.parse(line)
    rows.set(rec.id, merge(rows.get(rec.id) ?? {}, rec))
  }
}

const out = []
const unconfirmed = []   // 对话没问成的
const toolsUnknown = []  // 没见到调工具的
const visionUnknown = [] // 读图没问出结果的
for (const r of rows.values()) {
  const chatOk = r.chat.status === 200 && !r.chat.error
  // 对话没问成但只是平台繁忙，而平台给了它对话模型的限额：照样列出，记为未证实
  if (!chatOk && !(transient(r.chat) && r.max_input_tokens > 0)) continue
  if (!chatOk) unconfirmed.push(r.id)
  const tools = r.tools.calls > 0 ? true : r.tools.status === 200 || r.tools.status === 400 ? false : true
  if (!(r.tools.calls > 0) && !(r.tools.status === 200 || r.tools.status === 400)) toolsUnknown.push(r.id)
  // 读图：答出红色才算看见；拒收（400）或答了却没看见都算不能；没问成记为未知，先当不能
  const vision = r.vision_saw_red === true
  if (!vision && transient(r.vision)) visionUnknown.push(r.id)
  out.push({
    id: r.id, name: r.display_name ?? r.id,
    context: r.max_input_tokens ?? 0, output: r.max_tokens ?? 0, tools, vision,
  })
}

const notes = [
  out.length ? `${out.length} 个：${out.filter((m) => m.vision).length} 个能读图，${out.filter((m) => !m.tools).length} 个不调工具。` : "",
  unconfirmed.length ? `对话未证实（探测时平台繁忙，按平台给的对话限额列出）：${unconfirmed.join(", ")}` : "",
  toolsUnknown.length ? `调工具未证实（先当能调）：${toolsUnknown.join(", ")}` : "",
  visionUnknown.length ? `读图未证实（先当不能读）：${visionUnknown.join(", ")}` : "",
].filter(Boolean)

const text = `// 蚂蚁 MaaS 上实测能对话的模型，由 scripts/gen-models.mjs 生成，不要手改；重测见 scripts/README.md。
//
// 来源：${files.join("、")}
// ${notes.join("\n// ")}
//
// context / output 是平台给的输入 / 输出上限（token），0 表示平台没给。
export const MODELS = {
${out.map((m) => `  ${JSON.stringify(m.id)}: { name: ${JSON.stringify(m.name)}, context: ${m.context}, output: ${m.output}, tools: ${m.tools}, vision: ${m.vision} },`).join("\n")}
}
`
writeFileSync(OUT, text)
console.log(`wrote ${OUT}: ${out.length} models`)
for (const n of notes) console.log("  " + n)
