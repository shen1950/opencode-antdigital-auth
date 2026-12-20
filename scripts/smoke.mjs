// 冒烟测试：不经 Magpie，直接跑插件的各个钩子。给了 KEY 再加联网项（无效 Key、实时列表、一次对话）。
// 用法：KEY=sk-… node scripts/smoke.mjs
//       也可以用 Magpie 自带的运行时跑：…\magpie\bun\1.4.5\magpie-bun.exe scripts/smoke.mjs
import { readFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

const KEY = process.env.KEY
let failed = 0
const check = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`)
  if (!cond) failed++
}

const { AntDigitalAuthPlugin, _internal } = await import("../index.mjs")
const { MODELS } = await import("../models.mjs")
const { PROVIDER, BASE, NPM, FELL_BACK, FELL_BACK_WHY } = _internal

// ---- config 钩子 ------------------------------------------------------------
const hooks = await AntDigitalAuthPlugin({}, {})
const config = { provider: {} }
await hooks.config(config)
const p = config.provider[PROVIDER]
check(p?.name?.includes("蚂蚁") && p.npm === NPM && p.api === BASE, "config 钩子：provider 名字、npm、api")
check(Object.keys(p.models).length >= 30, `config 钩子：静态表 ${Object.keys(p.models).length} 个模型`)
const first = Object.keys(MODELS)[0]
const own = { provider: { [PROVIDER]: { models: { mine: { name: "Mine" } } } } }
await hooks.config(own)
check(own.provider[PROVIDER].models.mine?.name === "Mine" && own.provider[PROVIDER].models[first], "config 钩子：用户自己配的模型保留，静态表照给")
const twice = { provider: {} }
await hooks.config(twice)
await hooks.config(twice)
check(Object.keys(twice.provider[PROVIDER].models).length === Object.keys(MODELS).length, "config 钩子：跑两遍不会重复堆叠")

// ---- 过滤 -------------------------------------------------------------------
const capable = (id, limits) => _internal.chatCapable({ id, max_input_tokens: limits })
for (const bad of ["qwen-image-2.0", "wan2.7-t2v", "happyhorse-1.1-i2v", "wan3.0-video", "text-embedding-v4", "qwen3-rerank", "lingdt-decision-1.0", "lingsante-medguard-4b", "happywan", "minimax-h3-fast", "qwen3-tts-flash", "qwen3-asr-flash", "agentar_image_pro"])
  check(!capable(bad, 100000), `过滤：${bad} 不列出`)
check(capable(first, 0) && capable("some-new-chat-model", 128000), "过滤：实测过的列出；带输入限额的新模型列出")
check(!capable("some-unknown-model", 0) && !capable("", 1000) && !capable(undefined, 1000), "过滤：没限额又没实测过的、空 id 不列出")

// ---- loader 与登录方法 --------------------------------------------------------
const loader = hooks.auth.loader
const key = "sk-test-0000"
const loaded = await loader(async () => ({ type: "api", key }))
check(loaded.baseURL === BASE && loaded.apiKey === key, "loader：api 型登录 → baseURL + apiKey")
check(Object.keys(await loader(async () => undefined)).length === 0, "loader：没登录 → 空")
check(Object.keys(await loader(async () => ({ type: "oauth", access: "x" }))).length === 0, "loader：别的登录类型 → 空")
const method = hooks.auth.methods[0]
check(method?.type === "api" && !!method.placeholder && !!method.labels?.zh, "登录方法：api 型，带 placeholder 和中文 label")

// ---- models 钩子：不用网络的三条 ------------------------------------------------
const given = { id: PROVIDER, models: p.models }
check((await hooks.provider.models(given, { auth: undefined })) === given.models, "models 钩子：没密钥 → 原样返回静态表")

const realFetch = globalThis.fetch
let asks = 0
globalThis.fetch = async () => { asks++; throw new TypeError("fetch failed") }
const stalled = await hooks.provider.models(given, { auth: { type: "api", key } })
check(stalled[FELL_BACK] === true && /没拉到/.test(stalled[FELL_BACK_WHY]) && asks === 2, `models 钩子：连不上 → 问两次后退回静态表并说明（${stalled[FELL_BACK_WHY]}）`)
asks = 0
globalThis.fetch = async () => { asks++; return { ok: false, status: 503, text: async () => '{"error":{"message":"busy"}}' } }
const busy = await hooks.provider.models(given, { auth: { type: "api", key } })
check(busy[FELL_BACK] === true && /HTTP 503: busy/.test(busy[FELL_BACK_WHY]) && asks === 2, "models 钩子：5xx → 问两次后退回静态表，带上平台的话")
asks = 0
globalThis.fetch = async () => { asks++; return { ok: false, status: 400, text: async () => '{"error":{"message":"limit must be between 1 and 100"}}' } }
const refused = await hooks.provider.models(given, { auth: { type: "api", key } })
check(refused[FELL_BACK] === true && asks === 1, "models 钩子：400 不重试，退回静态表")
globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [{ id: "brand-new-chat", display_name: "New", max_input_tokens: 8000 }, { id: "wan9.9-t2v" }, { id: "no-limits-unknown" }], has_more: false }) })
const fresh = await hooks.provider.models(given, { auth: { type: "api", key } })
check(Object.keys(fresh).join() === "brand-new-chat" && fresh["brand-new-chat"].name === "New" && fresh["brand-new-chat"].limit.context === 8000, "models 钩子：实时列表替换静态表，只留能对话的")
globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [{ id: "wan9.9-t2v" }], has_more: false }) })
const none = await hooks.provider.models(given, { auth: { type: "api", key } })
check(none[FELL_BACK] === true && /没有能对话的/.test(none[FELL_BACK_WHY]), "models 钩子：平台一个能对话的都没给 → 退回并说明")
globalThis.fetch = realFetch

// ---- 包的入口 ------------------------------------------------------------------
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
check(pkg.exports["./server"] === "./magpie.mjs" && pkg.exports["."] === "./opencode2.mjs", "package.json：./server 与 . 两个入口")
check(pkg.files.every((f) => existsSync(fileURLToPath(new URL("../" + f, import.meta.url)))), "package.json：files 里的文件都在")
// Magpie 读 package.json 的 magpie.icon（https 地址或 data:image URI，不超过 3 << 19 个字符）
const icon = pkg.magpie?.icon ?? ""
const iconBytes = Buffer.from(icon.split(",")[1] ?? "", "base64")
check(icon.startsWith("data:image/png;base64,") && icon.length <= 3 << 19 && iconBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), `package.json：图标是 PNG data URI（${icon.length} 字符，${iconBytes.readUInt32BE(16)}×${iconBytes.readUInt32BE(20)}）`)
const face = await import("../opencode2.mjs")
check(face.default?.id === pkg.name && typeof face.default.setup === "function", "OpenCode 2.x 入口：{id, setup}")
check(face.pluginsOf(await import("../opencode.mjs")).length === 1, "OpenCode 2.x 入口：认出 1 个 1.x 插件")

// ---- Token 套餐：登录态登录与用量（模拟控制台） --------------------------------
const plan = hooks.auth.methods.find((m) => typeof m.authorize === "function")
check(plan?.type === "api" && plan.prompts?.[0]?.type === "password" && plan.prompts[0]?.key === "cookie", "登录方法：Token 套餐是带密码提问的 api 型")
const cookieOf = _internal.cookieOf
check(cookieOf("abc") === "abc" && cookieOf("authorization=abc") === "abc" && cookieOf("Cookie: a=1; Authorization=abc; b=2") === "abc", "Cookie 解析：原值、authorization=…、整条 Cookie 头")
check(cookieOf("") === "" && cookieOf("a=1; b=2") === "" && cookieOf(undefined) === "", "Cookie 解析：空的、没有 authorization 的，给空")

// 模拟控制台：按路径给应答（信封 { success, data, errorMessage }），并记下每次带的 Cookie
const consoleMock = (routes, log = []) => async (url, init) => {
  const u = new URL(url)
  const path = u.pathname + u.search
  log.push([path, init?.headers?.Cookie])
  const hit = routes.find(([re]) => re.test(path))
  if (!hit) return { ok: false, status: 404, text: async () => "{}" }
  const [, status, data, message] = hit
  return { ok: status === 200, status, text: async () => JSON.stringify({ success: status === 200, data, ...(message ? { errorMessage: message } : {}) }) }
}
const USER = { userId: "u-100", tenantId: "t-7" }
const KEYS = {
  list: [
    { tokenId: "k1", tokenName: "default", tokenValue: "sk-plan-default", status: 1, userEnable: "ENABLED", systemEnable: "ENABLED", isDefault: "Y" },
    { tokenId: "k2", tokenName: "spare", tokenValue: "sk-plan-spare", status: 1, userEnable: "ENABLED", systemEnable: "DISABLED" },
    { tokenId: "k3", tokenName: "off", tokenValue: "sk-plan-off", status: 2, userEnable: "ENABLED", systemEnable: "ENABLED" },
  ],
  total: 3,
}
const PACKS = {
  packages: [
    { instanceUniqueId: "p1", status: "ACTIVE", packageName: "free", packageDisplayName: "免费包", totalCredit: 1000, usedCredit: 250, remainingCredit: 750, expireTime: "2027-01-20 23:59:59" },
    { instanceUniqueId: "p2", status: "EXPIRED", packageName: "old", totalCredit: 500, usedCredit: 500, remainingCredit: 0, expireTime: "2026-12-01 00:00:00" },
  ],
}
const asked = []
globalThis.fetch = consoleMock([
  [/\/onexapi\/common\/spi\/userInfo$/, 200, USER],
  [/\/api\/v1\/user-tokens\/u-100\?tokenType=BY_CREDIT/, 200, KEYS],
  [/\/api\/v1\/tenants\/t-7\/credit\/plan\/packages$/, 200, PACKS],
], asked)
const planAccount = await plan.authorize({ cookie: "Cookie: authorization=SESS; lang=zh-CN" })
check(planAccount?.type === "success" && planAccount.key === "sk-plan-default" && planAccount.cookie === "SESS" && planAccount.userId === "u-100" && planAccount.tenantId === "t-7", "套餐登录：认出登录态，取到默认那把套餐 Key")
check(asked.length === 2 && asked.every(([, c]) => c === "authorization=SESS"), "套餐登录：Cookie 只以 authorization=… 发给控制台")
const { type: _won, ...kept } = planAccount
const asStored = { type: "api", ...kept }
const loadedPlan = await loader(async () => asStored)
check(loadedPlan.baseURL === BASE && loadedPlan.apiKey === "sk-plan-default", "套餐登录后：loader 用的就是套餐 Key")
const usage = await hooks.auth.usage(async () => asStored)
check(usage.plan === "Token Plan for Agent" && usage.user === "t-7" && usage.until === "2027-01-20T23:59:59", `用量：套餐名、账号、最早到期（${usage.until}）`)
check(usage.windows?.length === 1 && usage.windows[0].name === "免费包" && usage.windows[0].used === 25 && usage.windows[0].amount === 250 && usage.windows[0].limit === 1000 && usage.windows[0].unit === "credits" && usage.windows[0].runsOut === 750, "用量：生效中的包各成一个窗口，过期的不算")
check((await hooks.auth.usage(async () => ({ type: "api", key: "sk-plain" }))).notRead === true, "用量：普通 Key 账号没什么可读")
globalThis.fetch = consoleMock([[/userInfo$/, 403, null, "Forbidden"]])
const stale = await plan.authorize({ cookie: "old" })
check(stale?.type === "failed" && /不认这个登录态/.test(stale.error), `套餐登录：过期登录态 → 失败并说明（${stale.error}）`)
globalThis.fetch = consoleMock([[/./, 403, null, "Forbidden"]])
const expired = await hooks.auth.usage(async () => asStored)
check(expired.signIn === "expired" && /已失效/.test(expired.error), "用量：控制台拒收 Cookie → 报登录失效")
globalThis.fetch = consoleMock([[/userInfo$/, 200, USER], [/user-tokens/, 200, { list: [], total: 0 }]])
const keyless = await plan.authorize({ cookie: "ok" })
check(keyless?.type === "failed" && /没有可用的 Token 套餐 Key/.test(keyless.error), "套餐登录：账号没有套餐 Key → 失败并指路")
const noCookie = await plan.authorize({ cookie: "lang=zh-CN" })
check(noCookie?.type === "failed" && /没找到 authorization/.test(noCookie.error), "套餐登录：粘错了 Cookie → 失败并说明")
globalThis.fetch = realFetch

// ---- 联网项 -------------------------------------------------------------------
const finish = () => {
  console.log(failed ? `SMOKE FAILED（${failed} 项）` : "SMOKE OK")
  process.exit(failed ? 1 : 0)
}
if (!KEY) { console.log("(没给 KEY，跳过联网项)"); finish() }

let thrown
try {
  await hooks.provider.models(given, { auth: { type: "api", key: "sk-invalid-key-for-smoke-test-000000" } })
} catch (e) { thrown = e }
check(thrown?.signIn === "expired" && /拒绝/.test(thrown.message), `models 钩子：无效 Key → 报登录失效（${thrown?.message}）`)

const live = await hooks.provider.models(given, { auth: { type: "api", key: KEY } })
check(live[FELL_BACK] !== true, live[FELL_BACK] ? `models 钩子：实时列表没拉到，退回了静态表（${live[FELL_BACK_WHY]}）` : `models 钩子：实时列表 ${Object.keys(live).length} 个模型`)
const ids = Object.keys(live)
check(ids.length >= 30 && ids.every((i) => capable(i, live[i].limit.context)), "实时列表：每个都过了过滤")
const one = live[first] ?? live[ids[0]]
check(one?.providerID === PROVIDER && one.api?.url === BASE && one.api?.npm === NPM && typeof one.name === "string" && Number.isFinite(one.limit.context), "实时列表：模型对象形状")
check(typeof one.capabilities.toolcall === "boolean" && typeof one.capabilities.input.image === "boolean", "实时列表：能力标记是布尔值")

const { baseURL, apiKey } = await loader(async () => ({ type: "api", key: KEY }))
const res = await fetch(baseURL + "/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
  body: JSON.stringify({ model: one.id, messages: [{ role: "user", content: "Reply with exactly: ok" }], max_tokens: 512 }),
  signal: AbortSignal.timeout(90000),
})
const body = await res.json().catch(() => ({}))
check(res.ok && typeof body.choices?.[0]?.message?.content === "string", `对话：${one.id} → HTTP ${res.status}${body.error ? " " + (body.error.message ?? "") : ""}`)
finish()
