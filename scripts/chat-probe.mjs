// 探测蚂蚁 MaaS 上哪些模型真的能对话 / 调工具 / 读图，每模型三条极小请求。
// 只探对话候选（按名字排除图像、视频、语音、向量、重排、决策类，避免误触发付费生成）。
// 用法：KEY=sk-… node scripts/chat-probe.mjs research/probe-<日期>.jsonl [--only <id 正则>] [--vision-only]
//   --only        只探 id 匹配的模型
//   --vision-only 只跑读图一条（补测用；其余字段为 null）
import { deflateSync } from "node:zlib"
import { appendFileSync, writeFileSync } from "node:fs"

const BASE = "https://maas-api.antdigital.com/v1"
const K = process.env.KEY
const args = process.argv.slice(2)
const flag = (name) => {
  const i = args.indexOf(name)
  return i < 0 ? undefined : args.splice(i, 2)[1]
}
const ONLY = flag("--only")
const VISION_ONLY = args.includes("--vision-only")
const OUT = args[0]
if (!K || !OUT) { console.error("用法：KEY=sk-… node scripts/chat-probe.mjs <out.jsonl> [--only <id 正则>] [--vision-only]"); process.exit(2) }
const only = ONLY ? new RegExp(ONLY) : undefined

const SKIP = [/image/, /t2v/, /i2v/, /r2v/, /t2i/, /video/, /tts/, /asr/, /audio/, /embedding/, /rerank/, /decision/, /happywan/, /minimax-h3/, /agentar_/, /^wan\d/, /medguard/]
const id = (m) => String(m?.id ?? "")
const skip = (i) => SKIP.some((rx) => rx.test(i.toLowerCase()))

async function list() {
  const out = []
  let cursor
  for (let page = 0; page < 20; page++) {
    const url = new URL(BASE + "/models")
    url.searchParams.set("limit", "100")
    if (cursor) url.searchParams.set("after_id", cursor)
    const r = await fetch(url, { headers: { Authorization: "Bearer " + K }, signal: AbortSignal.timeout(30000) })
    if (!r.ok) throw new Error("models: HTTP " + r.status)
    const b = await r.json()
    out.push(...b.data)
    if (!b.has_more || !b.last_id || b.last_id === cursor) break
    cursor = b.last_id
  }
  return out
}

// 一张 64×64 的纯红 PNG，问颜色来验证模型真的看见了图
function redPng() {
  const w = 64, h = 64
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 255 }
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return "data:image/png;base64," + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64")
}

async function ask(body) {
  const t = Date.now()
  try {
    const r = await fetch(BASE + "/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + K },
      body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
    })
    const text = await r.text()
    let j = null
    try { j = JSON.parse(text) } catch {}
    const msg = j?.choices?.[0]?.message
    return { status: r.status, ms: Date.now() - t, finish: j?.choices?.[0]?.finish_reason ?? null, content: String(msg?.content ?? "").slice(0, 240), calls: msg?.tool_calls?.length ?? 0, error: r.ok ? undefined : (j?.error?.message ?? j?.base_resp?.status_msg ?? text.slice(0, 160)) }
  } catch (e) {
    return { status: 0, ms: Date.now() - t, error: `${e.name}: ${e.message}` }
  }
}

const all = await list()
const candidates = all.filter((m) => !skip(id(m)) && (!only || only.test(id(m))))
console.log(`${all.length} models on the platform, probing ${candidates.length} chat candidates${VISION_ONLY ? " (vision only)" : ""}`)
writeFileSync(OUT, "")
for (const m of candidates) {
  const i = id(m)
  const none = VISION_ONLY ? { status: null } : undefined
  const rec = {
    id: i, display_name: m.display_name ?? null, max_input_tokens: m.max_input_tokens ?? null, max_tokens: m.max_tokens ?? null,
    // 推理模型先思考再作答：额度给小了会被截断在思考里，答案为空
    chat: none ?? await ask({ model: i, messages: [{ role: "user", content: "Reply with exactly: ok" }], max_tokens: 64 }),
    tools: none ?? await ask({
      model: i, max_tokens: 512, tool_choice: "auto",
      tools: [{ type: "function", function: { name: "get_weather", description: "Get the current weather of a city", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } }],
      messages: [{ role: "user", content: "What is the weather in Beijing right now? Use the tool." }],
    }),
    vision: await ask({
      model: i, max_tokens: 2048,
      messages: [{ role: "user", content: [{ type: "text", text: "What is the dominant color of this image? Answer with one word." }, { type: "image_url", image_url: { url: redPng() } }] }],
    }),
  }
  rec.vision_saw_red = /red|红/i.test(rec.vision.content ?? "")
  appendFileSync(OUT, JSON.stringify(rec) + "\n")
  const c = rec.chat, tl = rec.tools, v = rec.vision
  const chatSaid = VISION_ONLY ? "-" : `chat=${c.status}${c.error ? "!" : ""}(${c.ms}ms)`
  const toolsSaid = VISION_ONLY ? "-" : `tools=${tl.calls ? "call" : tl.status}${tl.error ? "!" : ""}`
  console.log(`${i.padEnd(26)} ${chatSaid} ${toolsSaid} vision=${rec.vision_saw_red ? "saw" : v.status}${v.error ? "!" : ""} (${v.ms}ms)`)
}
