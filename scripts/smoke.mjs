// 冒烟测试：不经 Magpie，直接跑插件的各个钩子。给了 KEY 再加联网项（无效 Key、实时列表、一次对话）。
// 浏览器窗口登录用替身浏览器（scripts/fake-browser.mjs）测，全程不启动真浏览器。
// 用法：KEY=sk-… node scripts/smoke.mjs
//       也可以用 Magpie 自带的运行时跑：…\magpie\bun\1.4.5\magpie-bun.exe scripts/smoke.mjs
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const KEY = process.env.KEY
// 测试全程不许启动真浏览器：插件要找浏览器时只会找到这个运行时自己（拿到浏览器的参数它会报错退出），
// 浏览器登录用到的目录都在缓存目录下的一个一次性文件夹里，跑完就删。
const cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache")
mkdirSync(cache, { recursive: true }) // a fresh CI machine has no ~/.cache
const scratch = mkdtempSync(join(cache, "opencode-antdigital-smoke-"))
process.env.ANTDIGITAL_BROWSER = process.execPath
process.env.ANTDIGITAL_PLUGIN_DIR = join(scratch, "plugin")
process.env.FAKE_BROWSER_NOTE = join(scratch, "stand-in.jsonl")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let failed = 0
const check = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`)
  if (!cond) failed++
}
// 崩了也留下一句读得到的：CI 把以 FAIL / UNCAUGHT 开头的行写成注解（不登录也看得到）
for (const what of ["uncaughtException", "unhandledRejection"]) {
  process.on(what, (e) => {
    console.log(`UNCAUGHT ${what}: ${e?.stack ?? e}`)
    try {
      rmSync(scratch, { recursive: true, force: true })
    } catch {}
    process.exit(1)
  })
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
check((await hooks.provider.models(given, { auth: undefined })) === given.models, "models 钩子：目录页无账号（auth undefined）→ 原样返回静态表")
const cookieOnlyModels = await hooks.provider.models(given, { auth: { type: "api", key: "", metadata: { cookie: "authorization=SESS", planOnly: true } } })
check(Object.keys(cookieOnlyModels).length === 0, "models 钩子：已登录的纯额度账号（无 Key）不暴露对话模型")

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
const pasted = hooks.auth.methods.find((m) => m.type === "api" && typeof m.authorize === "function")
const browser = hooks.auth.methods.find((m) => m.type === "oauth")
check(hooks.auth.methods.length === 3 && pasted?.prompts?.[0]?.type === "password" && pasted.prompts[0]?.key === "cookie", "登录方法：共三种，Token 套餐（粘贴）是带密码提问的 api 型")
check(typeof browser?.authorize === "function" && browser.labels?.zh?.includes("浏览器"), "登录方法：Token 套餐（浏览器窗口）是 oauth 型")
const headerOf = _internal.cookieHeaderOf
check(headerOf("abc") === "authorization=abc" && headerOf("authorization=abc") === "authorization=abc", "Cookie 解析：原值、authorization=…")
check(headerOf("Cookie: a=1; Authorization=abc; b=2") === "a=1; Authorization=abc; b=2", "Cookie 解析：整条 Cookie 头原样带上（控制台靠一整组 Cookie 认人）")
check(headerOf("") === "" && headerOf("a=1; b=2") === "" && headerOf(undefined) === "", "Cookie 解析：空的、没有 authorization 的，给空")

// 模拟控制台：按路径给应答（信封 { success, data, errorMessage }），并记下每次带的 Cookie。
// 发往本机回环的请求（替身浏览器的调试端口）不归它管，照常发出去。
const consoleMock = (routes, log = []) => async (url, init = {}) => {
  if (/^http:\/\/127\.0\.0\.1:/.test(String(url))) return realFetch(url, init)
  const u = new URL(url)
  const path = u.pathname + u.search
  log.push([path, init?.headers?.Cookie])
  const hit = routes.find(([re]) => re.test(path))
  if (!hit) return { ok: false, status: 404, text: async () => "{}" }
  const [, status, data, message, setCookies] = hit
  const headers = setCookies ? { getSetCookie: () => setCookies } : {}
  return { ok: status === 200, status, headers, text: async () => JSON.stringify({ success: status === 200, data, ...(message ? { errorMessage: message } : {}) }) }
}
const USER = { userId: "u-100", tenantId: "t-7", nickName: "张三" }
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
const SIGNED_IN = [
  [/\/onexapi\/common\/spi\/userInfo$/, 200, USER],
  [/\/api\/v1\/user-tokens\/t-7\?tokenType=BY_CREDIT/, 200, KEYS],
]
const asked = []
globalThis.fetch = consoleMock(SIGNED_IN, asked)
const signedIn = await pasted.authorize({ cookie: "Cookie: authorization=SESS; lang=zh-CN" })
check(signedIn?.type === "success" && signedIn.key === "sk-plan-default" && !("cookie" in signedIn) && signedIn.metadata?.cookie === "authorization=SESS; lang=zh-CN" && signedIn.metadata.userId === "u-100" && signedIn.metadata.tenantId === "t-7", "套餐登录：取到默认那把套餐 Key，登录态与账号在 metadata 里（宿主只留 key 与 metadata）")
check(asked.length === 3 && asked.every(([, c]) => c === "authorization=SESS; lang=zh-CN"), "套餐登录：整条 Cookie 头发给控制台（用户号、租户号两边都问了 Key 列表）")
// 照宿主 save() 的存法
const asStored = { type: "api", key: signedIn.key, metadata: signedIn.metadata }
const loadedPlan = await loader(async () => asStored)
check(loadedPlan.baseURL === BASE && loadedPlan.apiKey === "sk-plan-default", "套餐登录后：loader 用的就是套餐 Key")
const bearer = []
globalThis.fetch = async (url, init) => { bearer.push(init?.headers?.Authorization); return { ok: false, status: 400, text: async () => "{}" } }
await hooks.provider.models(given, { auth: asStored })
check(bearer[0] === "Bearer sk-plan-default", "套餐登录后：拉模型列表用的也是套餐 Key")
globalThis.fetch = consoleMock([
  [/\/api\/v1\/tenants\/t-7\/credit\/plan\/packages$/, 200, PACKS],
  [/\/api\/v1\/tenants\/t-7\/balance$/, 200, { balance: 12.5, currencyValue: "CNY" }],
])
const usage = await hooks.auth.usage(async () => asStored)
check(usage.plan === "Token Plan for Agent" && usage.user === "张三" && usage.until === "2027-01-20T23:59:59", `用量：套餐名、账号、最早到期（${usage.until}）`)
check(usage.windows?.length === 2 && usage.windows[0].name === "免费包" && usage.windows[0].used === 25 && usage.windows[0].amount === 250 && usage.windows[0].limit === 1000 && usage.windows[0].unit === "credits" && usage.windows[0].runsOut === 750, "用量：生效中的包各成一个窗口，过期的不算")
const paid = usage.windows?.[1]
check(paid?.name === "按量余额" && paid.balance === 12.5 && paid.balanceText === "¥12.50" && paid.unit === "CNY" && paid.aside === true, "用量：按量余额跟在资源包后面，标作旁项")
globalThis.fetch = consoleMock([[/\/credit\/plan\/packages$/, 200, PACKS], [/\/balance$/, 404, null]])
check((await hooks.auth.usage(async () => asStored)).windows?.length === 1, "用量：余额接口不给 → 没有余额窗口，资源包照读")

// 控制台在应答里换发会话 Cookie：接住它，下一次请求就用新的，并存到插件自己的目录
const jar = { cookie: "a=1; authorization=old; b=2" }
_internal.absorbSetCookies({ getSetCookie: () => ["authorization=new; Path=/", "b=; Max-Age=0"] }, jar)
check(jar.cookie === "a=1; authorization=new", "换发：响应里的新 Cookie 盖上去，被清掉的去掉")
const rotated = []
globalThis.fetch = consoleMock([
  [/\/credit\/plan\/packages$/, 200, PACKS, undefined, ["authorization=ROTATED; Path=/; HttpOnly"]],
  [/\/balance$/, 200, { balance: 0, currencyValue: "CNY" }],
], rotated)
await hooks.auth.usage(async () => asStored)
check(rotated.length === 2 && rotated[0][1].includes("authorization=SESS") && rotated[1][1].includes("authorization=ROTATED"), `换发：同一次读取里，后一个请求就用新 Cookie（${rotated[1]?.[1]}）`)
const sessionsFile = join(process.env.ANTDIGITAL_PLUGIN_DIR, "console-sessions.json")
const savedSession = JSON.parse(readFileSync(sessionsFile, "utf8"))["t-7|u-100"]
check(savedSession?.cookie.includes("authorization=ROTATED"), "换发：最新的 Cookie 记在插件自己的目录，下次启动也从它开始")
const againAsked = []
globalThis.fetch = consoleMock([[/\/credit\/plan\/packages$/, 200, PACKS], [/\/balance$/, 200, { balance: 0 }]], againAsked)
await hooks.auth.usage(async () => asStored)
check(againAsked[0][1].includes("authorization=ROTATED"), "换发：下一轮读取从最新的 Cookie 开始，不用登录态里那份旧的")
globalThis.fetch = consoleMock(SIGNED_IN)
const freshSignIn = await pasted.authorize({ cookie: "authorization=FRESH" })
check(freshSignIn?.type === "success" && !("t-7|u-100" in JSON.parse(readFileSync(sessionsFile, "utf8"))), "换发：重新登录一次，旧的最新记录让位给这次登录")
check((await hooks.auth.usage(async () => ({ type: "api", key: "sk-plain" }))).notRead === true, "用量：普通 Key 账号没什么可读")
// 旧版本误标的 planOnly 账号记录：usage 刷新时重核真 Key 列表，有套餐 Key 就不再挂「仅额度」标签
const legacyPlanOnly = { ...asStored, key: "", metadata: { ...asStored.metadata, planOnly: true, note: "旧误标" } }
globalThis.fetch = consoleMock([
  [/\/user-tokens\//, 200, { items: [{ tokenValue: "sk-plan-default", tokenType: "BY_CREDIT", userEnable: "ENABLED" }], total: 1 }],
  [/\/credit\/plan\/packages$/, 200, PACKS],
  [/\/balance$/, 200, { balance: 0 }],
])
const healedUsage = await hooks.auth.usage(async () => legacyPlanOnly)
check(healedUsage.plan === "Token Plan for Agent" && healedUsage.windows.length >= 1, `用量：旧 planOnly 标签自愈（找到真套餐 Key 后标题恢复为 ${healedUsage.plan}）`)
globalThis.fetch = consoleMock([
  [/\/user-tokens\//, 200, { items: [], total: 0 }],
  [/\/credit\/plan\/packages$/, 200, PACKS],
  [/\/balance$/, 200, { balance: 0 }],
])
const stillOnlyUsage = await hooks.auth.usage(async () => legacyPlanOnly)
check(/仅额度/.test(stillOnlyUsage.plan), "用量：账号确实没有套餐 Key 时仍如实显示仅额度")
// 控制台拒收一个登录态有两种说法：HTTP 403，或 HTTP 200 加信封里的 10002 / Forbidden
globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ success: false, data: null, errorCode: 10002, errorMsg: "Forbidden" }) })
const byBody = await hooks.auth.usage(async () => asStored)
check(byBody.signIn === "expired" && /已失效/.test(byBody.error), "用量：控制台在应答体里拒收 Cookie → 报登录失效")
const byBodySignIn = await pasted.authorize({ cookie: "authorization=old" })
check(byBodySignIn?.type === "failed" && /不认这个登录态/.test(byBodySignIn.error), "套餐登录：控制台在应答体里拒收 → 失败并说明")
check(_internal.refused({ success: false, errorCode: 10002 }) && _internal.refused({ success: false, errorMsg: "forbidden" }) && _internal.refused({ success: false, errorDetail: "verifyUserSession failed" }) && !_internal.refused({ success: false, errorCode: 500 }) && !_internal.refused({ success: true }) && !_internal.refused(null), "失效判断：认信封里的 10002 / Forbidden / verifyUserSession，不认别的错")
globalThis.fetch = consoleMock([[/userInfo$/, 403, null, "Forbidden"]])
const stale = await pasted.authorize({ cookie: "old" })
check(stale?.type === "failed" && /不认这个登录态/.test(stale.error), `套餐登录：过期登录态（HTTP 403）→ 失败并说明（${stale.error}）`)
globalThis.fetch = consoleMock([[/userInfo$/, 200, USER], [/user-tokens\/t-7/, 200, { list: [], total: 0 }]])
const keyless = await pasted.authorize({ cookie: "ok" })
check(keyless?.type === "success" && keyless.key === "" && keyless.metadata?.planOnly === true && /BY_CREDIT/.test(keyless.metadata?.note ?? ""), "套餐登录：账号还没有套餐 Key → 也登录成功，只显示额度，并说明去哪里建 Key")
// 控制台真实返回的列表在 data.items（{items,total}），不是 data.list：只读 list 会把
// 一个真有两把 BY_CREDIT 的账号看成“没有套餐 Key”（2026-12-24 实际踩到）。
const itemsShape = {
  items: [
    { tokenId: "78174", tokenName: "Magpie", tokenValue: "sk-j-magpie", status: 1, userEnable: "ENABLED", systemEnable: "ENABLED", isDefault: 0, tokenType: "BY_CREDIT" },
    { tokenId: "77859", tokenName: "Agent Credit Default", tokenValue: "sk-J-default", status: 1, userEnable: "ENABLED", systemEnable: "ENABLED", isDefault: 1, tokenType: "BY_CREDIT" },
  ],
  total: 2,
}
check(_internal.planKeyOf(itemsShape)?.tokenValue === "sk-J-default", "Key 列表：认 data.items（控制台真实形态），默认那把优先")
check(_internal.planKeyOf({ list: itemsShape.items })?.tokenValue === "sk-J-default", "Key 列表：data.list 的老形态也照认")
check(_internal.planKeyOf({ items: [], total: 0 }) === null, "Key 列表：真的空 → null")
// 有类型字段时只认 BY_CREDIT，哪怕按量那把是默认
const mixed = [
  { tokenId: "a", tokenValue: "sk-amount", status: 1, userEnable: "ENABLED", systemEnable: "ENABLED", isDefault: true, tokenType: "BY_AMOUNT" },
  { tokenId: "b", tokenValue: "sk-credit", status: "1", userEnable: "ENABLE", systemEnable: "ENABLE", isDefault: false, tokenType: "BY_CREDIT" },
]
globalThis.fetch = consoleMock([[/userInfo$/, 200, USER], [/user-tokens\/t-7/, 200, { list: mixed }]])
const picked = await pasted.authorize({ cookie: "ok" })
check(picked?.type === "success" && picked.key === "sk-credit", "套餐登录：列表里两种 Key 都有时，只取 BY_CREDIT 那把（默认的按量 Key 不算）")
const noCookie = await pasted.authorize({ cookie: "lang=zh-CN" })
check(noCookie?.type === "failed" && /没找到 authorization/.test(noCookie.error), "套餐登录：粘错了 Cookie → 失败并说明")
check(_internal.workDirOf() === join(scratch, "plugin"), `插件自己的目录：ANTDIGITAL_PLUGIN_DIR 指哪儿是哪儿（${_internal.workDirOf()}）`)
globalThis.fetch = realFetch

// ---- 浏览器窗口登录（替身浏览器：本机一个假的调试端口；不开真浏览器） -----------------
const B = await import("../browser-login.mjs")
const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])
const saidBy = () => lines(process.env.FAKE_BROWSER_NOTE)
// 替身浏览器顶替真浏览器，由插件真实的启动函数去启动
const open = (opts) => B.openBrowserSession({ ...opts, browserPath: process.execPath, before: [fileURLToPath(new URL("./fake-browser.mjs", import.meta.url))], readyMs: 8000 })
const args = B.launchArgs({ profileDir: join(scratch, "P"), port: 9333 })
check(args.includes(`--user-data-dir=${join(scratch, "P")}`) && args.includes("--remote-debugging-port=9333") && args.includes("--remote-debugging-address=127.0.0.1") && args.includes("--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill") && args.at(-1) === B.LOGIN_PAGE_URL && !args.some((a) => a.startsWith("--remote-allow-origins")), "启动参数：固定的专用配置、只听本机、进登录页；不放开调试端口的来源校验")
check(B.cookieHeaderFrom([
  { name: "authorization", value: "A", domain: ".antdigital.com", path: "/" },
  { name: "locale", value: "zh", domain: "antdigital.com", path: "/" },
  { name: "other", value: "x", domain: "example.com" },
  { name: "gone", value: "x", domain: ".antdigital.com", expires: 1 },
]) === "authorization=A; locale=zh", "Cookie 头：只取本站的，过期的不要")
const seedDir = join(scratch, "seed")
check(B.seedProbePrefs(seedDir, 0), "预填：新配置上写下了那两项")
const seededFresh = JSON.parse(readFileSync(join(seedDir, "Local State"), "utf8")).password_manager
check(seededFresh.os_password_blank === false && Number.isInteger(B.nowAsChromium()) && !/e\+/.test(JSON.stringify(B.nowAsChromium())), "预填：新配置写上“密码非空、某时改过”")
// 时间必须是**字符串**：本机 Chrome 159 自己的 Local State 里存的是 '13437934140181703'
// （153 的源码按 int64 读，159 改成字符串了）；写成数字的话浏览器读不到，这次空密码检查照做。
check(typeof seededFresh.os_password_last_changed === "string" && /^\d+$/.test(seededFresh.os_password_last_changed), `预填：时间是字符串（本机 Chrome 159 就是这么存的）：${JSON.stringify(seededFresh.os_password_last_changed)}`)
mkdirSync(join(seedDir, "later"), { recursive: true })
writeFileSync(join(seedDir, "later", "Local State"), '{"a":1.5,"password_manager":{"x":1},"z":"1.0"}')
const before = readFileSync(join(seedDir, "later", "Local State"), "utf8")
B.seedProbePrefs(join(seedDir, "later"), 0)
check(readFileSync(join(seedDir, "later", "Local State"), "utf8") === before.replace('"password_manager":{', `"password_manager":{"os_password_blank":false,"os_password_last_changed":"${B.nowAsChromium(0)}",`), "预填：已有的配置只动那两项，别处逐字不变")

// 版本闸门：验证过的最低基线（含）以上放行（兼容 Chrome 自动升级）；低于基线或读不到就拒绝。
// 这是 Windows 的事——那次空密码检查只在 Windows 的密码管理器里；别的平台上闸门不拦。
check(typeof B.VERIFIED_VERSION === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(B.VERIFIED_VERSION), `验证基线版本：${B.VERIFIED_VERSION}`)
check(B.versionAtLeast("159.0.4402.72", B.VERIFIED_VERSION) === false, "版本比较：旧 Edge 159.0.4402.72 低于基线拒绝")
check(B.versionAtLeast("159.0.8154.112", B.VERIFIED_VERSION) === false, "版本比较：同大版更低修订号低于基线拒绝")
check(B.versionAtLeast("159.0.8154.113", B.VERIFIED_VERSION) === true, "版本比较：基线本版放行")
check(B.versionAtLeast("159.0.8154.200", B.VERIFIED_VERSION) === true, "版本比较：Chrome 自动升级小版本放行")
check(B.versionAtLeast("160.0.1.1", B.VERIFIED_VERSION) === true, "版本比较：Chrome 大版本升级放行")
check(B.versionAtLeast("", B.VERIFIED_VERSION) === false && B.versionAtLeast("abc", B.VERIFIED_VERSION) === false, "版本比较：空串与非法串拒绝")
if (process.platform === "win32") {
  const chromeExe = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  const realVersion = B.browserVersion(chromeExe)
  const realCheck = B.checkBrowserVersion(chromeExe)
  check(B.versionAtLeast(realVersion, B.VERIFIED_VERSION), `本机 Chrome 的版本不低于基线：${realVersion || "读不到"}（基线 ${B.VERIFIED_VERSION}）`)
  check(realCheck.ok === true, `本机 Chrome 满足基线 → 放行：${realCheck.ok}（${realVersion}）`)
  check(B.checkBrowserVersion(chromeExe).version === realVersion, "版本闸门：返回实际读到的版本号")
} else {
  const anyExe = "/usr/bin/google-chrome"
  const other = B.checkBrowserVersion(anyExe)
  check(other.ok === true, `版本闸门：非 Windows 不拦（那次检查只存在于 Windows）：${other.why || "放行"}`)
}
{
  // 闸门是 Windows 的事：那次空密码检查只在 Windows 的密码管理器里，其它平台没有可拦的
  const missing = B.checkBrowserVersion(join(scratch, "no-such-browser.exe"))
  if (process.platform === "win32") {
    check(missing.ok === false && /读不到/.test(missing.why), `版本闸门：读不到版本就拒绝：${missing.why}`)
  } else {
    check(missing.ok === true, `版本闸门：非 Windows 不拦（那次检查只存在于 Windows）：${missing.why}`)
  }
}

if (typeof WebSocket !== "function") {
  console.log(`skip 浏览器窗口登录的联调项：Node ${process.version} 没有全局 WebSocket（Magpie 的 Bun、Node 22 以上有）`)
} else {
  const workA = join(scratch, "a")
  const windowAsked = []
  globalThis.fetch = consoleMock(SIGNED_IN, windowAsked)
  const descriptor = await _internal.browserSignIn({ workDir: workA, open })
  check(descriptor?.opened === true && descriptor.method === "auto" && descriptor.url === "" && /浏览器窗口/.test(descriptor.instructions) && typeof descriptor.callback === "function", "浏览器登录：先交待将开一个自己的窗口（宿主不必再开）")
  check(!existsSync(B.pathsOf(workA).launches), "浏览器登录：交待这一步不启动任何东西")
  const viaWindow = await descriptor.callback(undefined, { signal: new AbortController().signal })
  check(viaWindow?.type === "success" && viaWindow.key === "sk-plan-default" && viaWindow.metadata?.userId === "u-100" && viaWindow.metadata?.tenantId === "t-7", "浏览器登录：窗口里的 Cookie 被控制台认下 → 取到套餐 Key")
  check(/^authorization=SESS-\d+; locale=zh-CN$/.test(viaWindow.metadata?.cookie ?? ""), `浏览器登录：存下的登录态是窗口里本站的整组 Cookie（${viaWindow.metadata?.cookie}）`)
  check(typeof viaWindow.metadata?.authUntil === "string" && viaWindow.metadata.authUntil.endsWith("Z"), `浏览器登录：窗口里会话 Cookie 的到期时间记进 metadata（${viaWindow.metadata?.authUntil}）`)
  check(windowAsked.length === 3 && windowAsked.every(([, c]) => /^authorization=SESS-\d+; locale=zh-CN$/.test(c)), "浏览器登录：登录前的那几个 Cookie 不拿去问控制台，登录后才问")
  globalThis.fetch = realFetch
  const logA = lines(B.pathsOf(workA).launches)
  const onWindows = process.platform === "win32"
  check(logA[0]?.event === "start" && logA[0].first === true && logA[0].seeded === onWindows && logA[0].parent === process.pid && logA[0].port >= 9333 && logA[1]?.event === "ready" && logA[1].browser === "StandIn/159.0" && logA.at(-1)?.event === "stop" && logA.at(-1).exited === true, `浏览器登录：启动、就绪、关闭逐笔记账（进程、父进程、端口、配置目录、版本；${onWindows ? "Windows 上预填了" : "不是 Windows，不预填"}）`)
  check(!existsSync(B.pathsOf(workA).state), "浏览器登录：关窗后不留“窗口还在”的记录")
  if (onWindows) {
    const seeded = JSON.parse(readFileSync(join(B.pathsOf(workA).profile, "Local State"), "utf8")).password_manager
    check(seeded.os_password_blank === false && typeof seeded.os_password_last_changed === "string" && /^\d{16,}$/.test(seeded.os_password_last_changed), "浏览器登录：启动前就在专用配置里写好了“密码非空、刚改过”")
  } else {
    check(!existsSync(join(B.pathsOf(workA).profile, "Local State")), "浏览器登录：那次空密码检查只在 Windows 上有，别处不往浏览器配置里写")
  }
  const said = saidBy()
  const startedWith = said.find((x) => x.started)?.started ?? []
  check(startedWith.includes(`--user-data-dir=${B.pathsOf(workA).profile}`) && startedWith.at(-1) === B.LOGIN_PAGE_URL, "替身浏览器：收到的是插件的专用配置目录和登录页地址")
  const origin = said.find((x) => "origin" in x)?.origin
  check(origin === null || origin === undefined, `调试连接${origin ? `带了 Origin: ${origin}（真浏览器会拒绝，需要处理）` : "不带 Origin（真浏览器收这样的连接）"}`)
  const soon = await _internal.browserSignIn({ workDir: workA, open })
  check(soon?.type === "failed" && /一分钟内/.test(soon.error), "浏览器登录：一分钟内不再次启动")
  check(B.starts(B.pathsOf(workA).launches).length === 1 && lines(B.pathsOf(workA).launches).filter((x) => x.event === "start").length === 1, "浏览器登录：被拒的那次没有启动任何东西")

  const workB = join(scratch, "b")
  const firstWindow = await open({ workDir: workB })
  const second = await open({ workDir: workB })
  check(second.reused === true && second.port === firstWindow.port, "复用：还开着的窗口被再用一次，不另起一个")
  check(lines(process.env.FAKE_BROWSER_NOTE).some((x) => x.method === "Target.createTarget"), "复用：在旧窗口里开了一页登录页")
  await second.close()
  check(firstWindow.isClosed() === true && !existsSync(B.pathsOf(workB).state), "复用：从第二次拿到的窗口也能把整个浏览器关掉")
  await firstWindow.close()
  check(B.starts(B.pathsOf(workB).launches).length === 1, "复用：前后只启动过一次")

  // 窗口关干净了：账上最后一笔是关闭、进程已退出，且没有“窗口还在”的记录
  const shut = (workDir) => {
    const log = lines(B.pathsOf(workDir).launches)
    return log.at(-1)?.event === "stop" && log.at(-1).exited === true && !existsSync(B.pathsOf(workDir).state)
  }
  const workC = join(scratch, "c")
  let timedOut
  try {
    await B.signInWithBrowser({ workDir: workC, openSession: open, timeoutMs: 1500, pollMs: 200, validate: async () => ({ ok: false }) })
  } catch (e) { timedOut = e }
  check(timedOut?.timeout === true && /超时/.test(timedOut?.message ?? "") && shut(workC), `浏览器登录：等不到登录（${timedOut?.message ?? timedOut}）窗口关掉`)

  const ctl = new AbortController()
  const workD = join(scratch, "d")
  let cancelled
  const connected = () => saidBy().filter((x) => "upgrade" in x).length
  const before = connected()
  const waiting = B.signInWithBrowser({ workDir: workD, openSession: open, signal: ctl.signal, timeoutMs: 20000, pollMs: 200, validate: async () => ({ ok: false }) }).catch((e) => e)
  // 等窗口真的连上了再取消：机器慢时它 700 毫秒还没起来
  for (let i = 0; i < 150 && connected() === before; i++) await sleep(100)
  await sleep(300)
  ctl.abort()
  cancelled = await waiting
  check(cancelled?.cancelled === true && /取消/.test(cancelled?.message ?? "") && shut(workD), `浏览器登录：宿主取消（${cancelled?.message ?? cancelled}）窗口关掉`)

  let tries = 0
  const workE = join(scratch, "e")
  const again = await B.signInWithBrowser({
    workDir: workE, openSession: open, pollMs: 150, retryMs: 200,
    validate: async (cookie) => (cookie.includes("authorization=") ? (++tries < 3 ? { ok: false, again: true } : { ok: true, who: USER }) : { ok: false }),
  })
  check(again?.cookie?.includes("authorization=") && again.who === USER && tries === 3, "浏览器登录：控制台一时没认下 → 同一份 Cookie 隔一会儿再问")

  process.env.FAKE_BROWSER_EXIT = "now"
  const workF = join(scratch, "f")
  let quit
  try { await open({ workDir: workF }) } catch (e) { quit = e }
  delete process.env.FAKE_BROWSER_EXIT
  check(/刚打开就退出了/.test(quit?.message ?? "") && B.starts(B.pathsOf(workF).launches).length === 1, "窗口一打开就退出：说明，且没有再试")

  process.env.FAKE_BROWSER_NO_PORT = "1"
  const workG = join(scratch, "g")
  let noPort
  try { await open({ workDir: workG, readyMs: 1200 }) } catch (e) { noPort = e }
  delete process.env.FAKE_BROWSER_NO_PORT
  check(/没有把调试端口开起来/.test(noPort?.message ?? "") && shut(workG), `浏览器没开调试端口：${noPort?.message ?? noPort}`)

  const workH = join(scratch, "h")
  mkdirSync(workH, { recursive: true })
  writeFileSync(B.pathsOf(workH).stop, "")
  const stopped = await _internal.browserSignIn({ workDir: workH, open })
  check(stopped?.type === "failed" && /已停用/.test(stopped.error), "停用文件在 → 不启动，指回粘贴 Cookie 的方式")
  const workI = join(scratch, "i")
  mkdirSync(workI, { recursive: true })
  writeFileSync(B.pathsOf(workI).launches, [1, 2, 3].map((i) => JSON.stringify({ event: "start", at: new Date(Date.now() - 60000 * i).toISOString(), first: true })).join("\n") + "\n")
  const budget = await _internal.browserSignIn({ workDir: workI, open })
  check(budget?.type === "failed" && /不再启动/.test(budget.error), "一天里已三次以全新配置启动 → 不再启动")

  // 浏览器在这个配置上起来过一次，之后的启动就不算“全新”；起来过之前，每次都算
  const was = new Date(Date.now() - 120000).toISOString()
  const workJ = join(scratch, "j")
  mkdirSync(workJ, { recursive: true })
  writeFileSync(B.pathsOf(workJ).launches, [{ event: "start", at: was, first: true }, { event: "ready", at: was }, { event: "stop", at: was, exited: true }].map((x) => JSON.stringify(x)).join("\n") + "\n")
  const againJ = await open({ workDir: workJ })
  check(B.starts(B.pathsOf(workJ).launches).at(-1)?.first === false, "全新与否看浏览器起来过没有：起来过 → 不算全新")
  await againJ.close()
  const workK = join(scratch, "k")
  mkdirSync(workK, { recursive: true })
  writeFileSync(B.pathsOf(workK).launches, [{ event: "start", at: was, first: true }, { event: "stop", at: was, exited: false }].map((x) => JSON.stringify(x)).join("\n") + "\n")
  const againK = await open({ workDir: workK })
  check(B.starts(B.pathsOf(workK).launches).at(-1)?.first === true, "全新与否看浏览器起来过没有：没起来过（比如一启动就崩）→ 仍算全新，计入一天的预算")
  await againK.close()
}

// ---- 联网项 -------------------------------------------------------------------
const finish = () => {
  rmSync(scratch, { recursive: true, force: true })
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
