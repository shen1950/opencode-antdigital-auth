// OpenCode provider plugin for 蚂蚁集团 数字科技·大模型服务平台 (Ant Group
// Digital Tech MaaS, https://maas-api.antdigital.com), as OpenCode 1.x and
// magpie's host load it. OpenCode 2.x loads opencode2.mjs, which runs this.
//
// The platform speaks the OpenAI protocol at /v1 behind an sk- API key. Its
// /v1/models takes limit 1-100 only (a bigger one is a 400, "limit must be
// between 1 and 100") and pages by has_more/last_id, so a client that asks
// for limit=1000 — magpie's own custom provider does — gets no list at all.
// This plugin asks a page at a time.
//
// The catalog mixes chat models with image, video, audio, embedding, rerank
// and decision ones, which refuse /chat/completions. Only the ones known to
// answer it are listed: models.mjs is that list, as scripts/chat-probe.mjs
// found it, and a live entry outside it when the platform gives it an input
// limit under an id from none of those families.
//
// Sign-in is the API key itself, sent as a Bearer token by
// @ai-sdk/openai-compatible, so the loader needs no fetch of its own.
//
// Two more ways sign in with the console's own session and take the
// account's Token Plan for Agent key from it — the plan's credits are what
// that key spends, and the same session tells how much of them is left, as
// the account's usage. The session is the console's cookies, either pasted
// or read off a window of the plugin's own the user signs in to
// (browser-login.mjs).

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DEFAULT_LOGIN_TIMEOUT_MS as BROWSER_LOGIN_TIMEOUT_MS, checkBrowserVersion, findBrowser, maySignIn, signInWithBrowser } from "./browser-login.mjs"
import { MODELS } from "./models.mjs"

const PROVIDER = "antdigital"
const NAME = "蚂蚁集团 数字科技·大模型服务平台"
const BASE = "https://maas-api.antdigital.com/v1"
const NPM = "@ai-sdk/openai-compatible"

// the console, where the account and its Token Plan live: it knows the
// account only by its session cookie
const CONSOLE = "https://maas.antdigital.com"
const COOKIE = "authorization"
const PLAN_PAGE = CONSOLE + "/console/token-plan-agent"

const PAGE = 100 // /v1/models' own most
const MAX_PAGES = 20
// a page's wait, and how long to wait before the one ask again: two stalled
// asks stay inside magpie's 20s budget for a model list
const ATTEMPT_MS = 8000
const PAUSE_MS = 300

// families that don't answer /chat/completions, whatever limits the
// platform gives their entries
const NON_CHAT = [
  /image/, /t2v/, /i2v/, /r2v/, /t2i/, /video/, /tts/, /asr/, /audio/,
  /embedding/, /rerank/, /decision/, /medguard/,
  /happywan/, /minimax-h3/, /agentar_/, /^wan\d/,
]
// a vision model's id, when the platform says nothing else about it
const VL = /(^|-)vl(-|$)/

// magpie's own marks on a model list a plugin hands back in place of the
// vendor's, and why
const FELL_BACK = Symbol.for("magpie.fellBack")
const FELL_BACK_WHY = Symbol.for("magpie.fellBackWhy")

// whether a catalog entry answers the chat protocol: probed as one
// (models.mjs), or one the platform gives an input limit, under an id from
// none of the families that don't
function chatCapable(m) {
  const id = typeof m?.id === "string" ? m.id.trim() : ""
  if (!id) return false
  if (Object.hasOwn(MODELS, id)) return true
  return m.max_input_tokens > 0 && !NON_CHAT.some((rx) => rx.test(id.toLowerCase()))
}

const visionOf = (m) => (Object.hasOwn(MODELS, m.id) ? MODELS[m.id].vision === true : VL.test(m.id.toLowerCase()))
const toolsOf = (m) => (Object.hasOwn(MODELS, m.id) ? MODELS[m.id].tools !== false : true)

// ---- model shapes ---------------------------------------------------------

// configModels is models.mjs in the config form: what the provider offers
// before a key is signed in, and what a live list is asked about an id.
function configModels() {
  return Object.fromEntries(Object.entries(MODELS).map(([id, m]) => [id, {
    name: m.name,
    reasoning: true,
    tool_call: m.tools !== false,
    attachment: m.vision === true,
    modalities: { input: m.vision ? ["text", "image"] : ["text"], output: ["text"] },
    limit: { context: m.context, output: m.output },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
  }]))
}

// modelOf is a live /v1/models entry in OpenCode's internal model form. What
// the platform says of it now (its name, limits, release) is what counts;
// what the provider's own config says about the id (variants, headers,
// options) is kept, as the user may have set it.
function modelOf(provider, m) {
  const said = Object.hasOwn(MODELS, m.id) ? MODELS[m.id] : undefined
  const known = provider.models?.[m.id]
  const vision = visionOf(m)
  return {
    id: m.id,
    providerID: provider.id,
    name: m.display_name ?? said?.name ?? m.id,
    api: { id: m.id, url: BASE, npm: NPM },
    status: "active",
    headers: known?.headers ?? {},
    options: known?.options ?? {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: m.max_input_tokens || said?.context || 0, output: m.max_tokens || said?.output || 0 },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: vision,
      toolcall: toolsOf(m),
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: known?.release_date || m.created_at || "",
    variants: known?.variants ?? {},
  }
}

// ---- the live catalog -----------------------------------------------------

class ListError extends Error {}

// Refused is the key refused: the sign-in no longer holds.
class Refused extends ListError {}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
})

// ask is one GET of a /v1/models page, asked once more when what went wrong
// may not the second time (a stall, a 5xx) — never once the caller gave up.
async function ask(key, url, signal) {
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(ATTEMPT_MS)
    let res
    try {
      res = await fetch(url, {
        headers: { Accept: "application/json", Authorization: "Bearer " + key },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: "error",
      })
    } catch (e) {
      if (signal?.aborted || attempt > 0) throw e
      continue
    }
    if (res.ok) return res
    const text = await res.text().catch(() => "")
    let said = ""
    try {
      said = JSON.parse(text)?.error?.message ?? ""
    } catch {}
    said = typeof said === "string" && said.trim() ? `: ${said.trim().slice(0, 160)}` : ""
    if (res.status === 401) throw new Refused(`HTTP 401${said || ": Invalid API key"}`)
    if (attempt === 0 && res.status >= 500 && !signal?.aborted) {
      await pause(PAUSE_MS, signal)
      continue
    }
    throw new ListError(`HTTP ${res.status}${said}`)
  }
}

// page is one /v1/models page's body.
async function page(key, url, signal) {
  const res = await ask(key, url, signal)
  let body
  try {
    body = await res.json()
  } catch (e) {
    if (signal?.aborted) throw e
    throw new ListError("应答不是 JSON")
  }
  if (!Array.isArray(body?.data)) throw new ListError("应答里没有 data")
  return body
}

// liveModels is the platform's whole catalog, a page at a time the way it
// asks (limit 1-100, the cursor after_id), kept to the chat models. A list
// it couldn't get throws; the caller decides what that means.
async function liveModels(key, signal) {
  const catalog = new Map()
  let cursor
  for (let i = 0; i < MAX_PAGES; i++) {
    const url = new URL(BASE + "/models")
    url.searchParams.set("limit", String(PAGE))
    if (cursor) url.searchParams.set("after_id", cursor)
    const body = await page(key, url, signal)
    for (const m of body.data) if (typeof m?.id === "string" && m.id.trim()) catalog.set(m.id, m)
    if (!body.has_more || !body.last_id || body.last_id === cursor) break
    cursor = body.last_id
  }
  const all = [...catalog.values()]
  const chat = all.filter(chatCapable)
  if (!chat.length) {
    throw new ListError(all.length
      ? `平台的 ${all.length} 个模型里没有能对话的`
      : "平台给这个 Key 的模型列表是空的")
  }
  return chat
}

// ---- the console: the sign-in state and the Token Plan ----------------------

// workDirOf is the plugin's own folder, for the sign-in window's browser
// profile and its record of starts: under the cache folder the user chose
// (XDG_CACHE_HOME, else ~/.cache). Not under magpie's config folder, which
// is magpie's and which a browser profile grows out of. ANTDIGITAL_PLUGIN_DIR
// names another.
function workDirOf() {
  const named = String(process.env.ANTDIGITAL_PLUGIN_DIR ?? "").trim()
  if (named) return named
  const cache = String(process.env.XDG_CACHE_HOME ?? "").trim() || join(homedir(), ".cache")
  return join(cache, "opencode-antdigital-auth")
}

// cookieHeaderOf is the Cookie header for the console in what the user
// pasted: "authorization=<value>", the value alone, or a whole Cookie header
// with other cookies in it (the console is asked with all of them, as a
// browser would). "" when there is no authorization cookie in it: that is
// the one the console knows the account by.
function cookieHeaderOf(said) {
  let s = String(said ?? "").trim()
  if (/^cookie\s*:/i.test(s)) s = s.replace(/^cookie\s*:/i, "").trim()
  if (!s) return ""
  const pairs = s.split(/;\s*/).map((x) => x.trim()).filter(Boolean).map((x) => {
    const i = x.indexOf("=")
    return i < 0 ? ["", x] : [x.slice(0, i).trim(), x.slice(i + 1).trim()]
  })
  const named = pairs.filter(([k]) => k)
  if (!named.length) return pairs.length === 1 && pairs[0][1] ? `${COOKIE}=${pairs[0][1]}` : ""
  if (!named.some(([k]) => k.toLowerCase() === COOKIE)) return ""
  return named.map(([k, v]) => `${k}=${v}`).join("; ")
}

// hasAuthorization says whether a Cookie header carries the cookie the
// console knows the account by.
const hasAuthorization = (cookie) => /(^|;\s*)authorization=/i.test(String(cookie ?? ""))

// refused is the console's envelope turning a cookie away, as it does for
// one it doesn't know; it answers HTTP 403 then too.
const refused = (body) =>
  body?.success === false &&
  (Number(body.errorCode) === 10002 || /^forbidden$/i.test(String(body.errorMsg ?? "").trim()) || /verifyUserSession failed/i.test(String(body.errorDetail ?? "")))
const saidOf = (body) => String(body.errorMessage || body.message || body.errorMsg || body.errorDetail || "请求失败")

// cookieJarOf is a Cookie header as a map, so a response's cookies can be
// put over it and the header written back.
function cookieJarOf(header) {
  const jar = new Map()
  for (const part of String(header ?? "").split(/;\s*/)) {
    if (!part) continue
    const i = part.indexOf("=")
    if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim())
  }
  return jar
}
const headerOfJar = (jar) => [...jar].map(([k, v]) => `${k}=${v}`).join("; ")

// absorbSetCookies puts what a response sets over the session's cookies, in
// place, and says whether anything changed. A server that replaces its
// session cookie on a request would otherwise leave the next one holding a
// cookie it has just retired.
function absorbSetCookies(headers, session) {
  const list = typeof headers?.getSetCookie === "function" ? headers.getSetCookie() : []
  if (!list.length || !session || typeof session !== "object") return false
  const jar = cookieJarOf(session.cookie)
  let changed = false
  for (const raw of list) {
    const pair = String(raw).split(";")[0]
    const i = pair.indexOf("=")
    if (i <= 0) continue
    const name = pair.slice(0, i).trim()
    const value = pair.slice(i + 1).trim()
    if (!name) continue
    if (value === "") {
      changed = jar.delete(name) || changed
    } else if (jar.get(name) !== value) {
      jar.set(name, value)
      changed = true
    }
  }
  if (changed) session.cookie = headerOfJar(jar)
  return changed
}

// consoleGet asks the console's API, which knows the account only by its
// session cookies. Its answers are { success, data, errorMessage }. cookie
// is the header, or a session ({ cookie }) the response's cookies are put
// into; session.onRotate is told when they changed.
async function consoleGet(path, cookie, signal) {
  const session = cookie && typeof cookie === "object" ? cookie : { cookie }
  const timeout = AbortSignal.timeout(ATTEMPT_MS)
  let res
  try {
    res = await fetch(CONSOLE + path, {
      headers: { Accept: "application/json", Cookie: session.cookie },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
    })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new Error(`没连上控制台（${e?.message ?? e}）`)
  }
  // a new session cookie is kept even when the answer is a refusal: the
  // request was still made under the session it belongs to
  let changed = false
  try {
    changed = absorbSetCookies(res.headers, session)
  } catch {}
  if (changed && typeof session.onRotate === "function") {
    try {
      session.onRotate(session.cookie)
    } catch {}
  }
  const text = await res.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  if (res.status === 401 || res.status === 403 || refused(body)) throw new Refused(`HTTP ${res.status}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  if (body === undefined) throw new Error("应答不是 JSON")
  if (body?.success === false) throw new Error(saidOf(body))
  return body && typeof body === "object" && "data" in body ? body.data : body
}

// findIn is the first value under a key (whatever its case) in what the
// console answered, a few levels deep: where the console puts a field has
// moved between its versions.
function findIn(v, key, depth = 0) {
  if (v === null || typeof v !== "object" || depth > 4) return undefined
  for (const [k, x] of Object.entries(v)) {
    if (k.toLowerCase() === key && (typeof x === "string" || typeof x === "number") && String(x).trim()) return String(x).trim()
  }
  for (const x of Object.values(v)) {
    const got = findIn(x, key, depth + 1)
    if (got !== undefined) return got
  }
  return undefined
}

// signedInAs is who the cookie is, as the console names it: a userId, and
// the tenantId its plan is read under. Refused when the console won't say.
async function signedInAs(cookie, signal) {
  const who = await consoleGet("/onexapi/common/spi/userInfo", cookie, signal)
  const userId = who?.userId ?? who?.uid ?? who?.id ?? findIn(who, "userid")
  if (userId === undefined || userId === null || String(userId).trim() === "") throw new Refused("控制台没有认这个登录态")
  const tenantId = who?.tenantId ?? findIn(who, "tenantid")
  return {
    userId: String(userId).trim(),
    tenantId: tenantId === undefined || tenantId === null ? "" : String(tenantId).trim(),
    user: findIn(who, "nickname") ?? findIn(who, "displayname") ?? "",
  }
}

// planKeyOf is the account's Token Plan API key among its keys: a BY_CREDIT
// one (the console's own name for the type) that is switched on, its default
// first. null when it has none. The console lists a key's status as 1 on,
// 2 off, 3 expired, 4 spent, and its switches as ENABLED / DISABLED; a field
// it leaves out counts as fine, as some of its answers do.
//
// The list comes back under `data.items` (`{items, total}`), which is what the
// console's own key page reads; reading only `data.list` made a real account
// with two BY_CREDIT keys look like it had none (2026-12-24, an actual one).
function keysOf(data) {
  if (Array.isArray(data)) return data
  for (const name of ["list", "items", "records", "data"]) {
    if (Array.isArray(data?.[name])) return data[name]
  }
  return []
}
function planKeyOf(data) {
  const off = (v) => v != null && ["DISABLED", "FALSE", "0", "OFF", "N", "NO"].includes(String(v).toUpperCase())
  const offStatus = (s) => ["2", "3", "4", "DISABLED", "EXPIRED", "EXHAUSTED", "STOPPED", "OFF"].includes(String(s ?? "").toUpperCase())
  const kind = (k) => String(k?.tokenType ?? k?.type ?? "").toUpperCase()
  const yes = (v) => v === true || v === 1 || ["1", "Y", "YES", "TRUE"].includes(String(v).toUpperCase())
  const keys = keysOf(data)
    .filter((k) => typeof k?.tokenValue === "string" && k.tokenValue.trim())
    .filter((k) => !offStatus(k.status) && !off(k.userEnable) && !off(k.systemEnable))
  // a list that names types holds both kinds: only BY_CREDIT spends the plan.
  // One that names none is the answer to a BY_CREDIT query — all of it does.
  const typed = keys.some((k) => kind(k))
  const list = (typed ? keys.filter((k) => kind(k) === "BY_CREDIT") : keys)
    .sort((a, b) => Number(yes(b.isDefault)) - Number(yes(a.isDefault)))
  return list[0] ?? null
}

// planAccountFrom is the sign-in kept for an account: the plan's key, and in
// its metadata — the one other place magpie keeps of what a sign-in gives —
// the cookie and who it is, for reading the plan. An account with no plan key
// signs in all the same: the Cookie still reads the plan, and the account is
// marked plan-only, so nothing pretends to chat with a key that isn't there.
async function planAccountFrom(cookie, who, signal, extra = {}) {
  const tenant = who.tenantId || who.userId
  // the console's own pages ask for the keys under the user (its API Key page)
  // and under the tenant (its spaces); which one answers depends on the
  // account, so both are asked, the user's first
  const query = "?tokenType=BY_CREDIT&pageNum=1&pageSize=50"
  let own = null
  for (const id of [...new Set([who.userId, who.tenantId].filter(Boolean))]) {
    try {
      own = planKeyOf(await consoleGet(`/api/v1/user-tokens/${encodeURIComponent(id)}${query}`, cookie, signal))
      if (own) break
    } catch (e) {
      if (e instanceof Refused || signal?.aborted) throw e
      // a list that this id has none under: the other id may
    }
  }
  const base = { cookie, userId: who.userId, tenantId: who.tenantId, ...(who.user ? { user: who.user } : {}), ...extra }
  return own
    ? { type: "success", key: own.tokenValue.trim(), metadata: base }
    : {
        type: "success",
        key: "",
        metadata: {
          ...base,
          planOnly: true,
          note: `账号 ${tenant} 没有 Token 套餐 Key（BY_CREDIT），这个账号只显示额度，不用于对话：控制台 → API Key → 创建 API Key，类型选「Token Plan for Agent」。`,
        },
      }
}

// planOf is what a Token Plan sign-in kept for an account — or null for an
// account signed in with a plain key.
function planOf(a) {
  if (!a || typeof a !== "object") return null
  const m = a.metadata && typeof a.metadata === "object" ? a.metadata : {}
  const cookie = typeof m.cookie === "string" && m.cookie ? m.cookie : ""
  if (!cookie) return null
  return {
    key: typeof a.key === "string" ? a.key : "",
    cookie,
    userId: m.userId,
    tenantId: m.tenantId,
    user: m.user,
    authUntil: typeof m.authUntil === "string" ? m.authUntil : "",
    planOnly: m.planOnly === true,
    note: typeof m.note === "string" ? m.note : "",
  }
}

// sessionFile is where the plugin keeps each account's latest console
// cookies. The console may replace them on a request, and the next run
// should start from what it last gave, not from what the sign-in gave.
const SESSION_FILE = "console-sessions.json"
const accountId = (p) => `${p.tenantId ?? ""}|${p.userId ?? ""}`
function readSessions(workDir) {
  try {
    const all = JSON.parse(readFileSync(join(workDir, SESSION_FILE), "utf8"))
    return all && typeof all === "object" && !Array.isArray(all) ? all : {}
  } catch {
    return {}
  }
}
// newestCookie is the account's latest cookie: the one this plugin last saw
// the console hand out, else the one the sign-in kept.
function newestCookie(p, workDir) {
  const kept = readSessions(workDir)[accountId(p)]
  return typeof kept?.cookie === "string" && kept.cookie ? kept.cookie : p.cookie
}
// rememberCookie keeps the cookie a response brought, where the next run
// finds it. It holds a session secret, so it is written for this user only
// where the system takes that.
function rememberCookie(p, workDir, cookie) {
  if (!cookie || cookie === p.cookie) return
  try {
    mkdirSync(workDir, { recursive: true })
    const all = readSessions(workDir)
    all[accountId(p)] = { cookie, at: new Date().toISOString(), authUntil: p.authUntil || "" }
    const file = join(workDir, SESSION_FILE)
    writeFileSync(file, JSON.stringify(all, null, 1) + "\n")
    try {
      chmodSync(file, 0o600)
    } catch {}
  } catch {}
}

// planSignIn signs in with the console's own session as the user pastes it.
// forgetSession is a fresh sign-in taking over from what was kept: the
// newest cookies are the ones the sign-in just brought.
function forgetSession(workDir, found) {
  if (!workDir || !found?.userId && !found?.tenantId) return
  const id = `${found.tenantId ?? ""}|${found.userId ?? ""}`
  try {
    const all = readSessions(workDir)
    if (!(id in all)) return
    delete all[id]
    writeFileSync(join(workDir, SESSION_FILE), JSON.stringify(all, null, 1) + "\n")
  } catch {}
}

async function planSignIn(inputs, { signal } = {}, workDir) {
  const cookie = cookieHeaderOf(inputs?.cookie)
  if (!cookie) {
    return { type: "failed", error: `没找到 ${COOKIE} 这个 Cookie：在浏览器登录 maas.antdigital.com 后，从开发者工具的 Cookies 里复制它的值` }
  }
  try {
    const who = await signedInAs(cookie, signal)
    const kept = await planAccountFrom(cookie, who, signal)
    if (kept.type === "success") forgetSession(workDir, who)
    return kept
  } catch (e) {
    if (signal?.aborted) throw e
    if (e instanceof Refused) return { type: "failed", error: "控制台不认这个登录态：它可能已过期，请在浏览器重新登录后再复制" }
    return { type: "failed", error: `${NAME} 的控制台没答：${e?.message ?? e}` }
  }
}

// browserSignIn is the same sign-in in a window of the plugin's own: the
// user signs in to the console there, and the plugin takes the console's
// cookies off the window as soon as the console accepts them. magpie is
// told the window is the plugin's to open, so it opens none of its own —
// and is told so only once it is certain there is a way forward: whether
// there is is looked at first, and nothing is started by that. `open` is
// what opens the window, for a stand-in to take the place of the browser.
async function browserSignIn({ workDir, signal, open } = {}) {
  try {
    const way = maySignIn(workDir)
    if (!way.ok) return { type: "failed", error: way.why }
    // The version gate applies to a browser this package starts itself.
    // A stand-in that opens the window instead (a test, or another program
    // doing the opening) is that program's business, not this one's.
    if (!open) {
      const exe = findBrowser()
      const checked = checkBrowserVersion(exe)
      if (!checked.ok) {
        return { type: "failed", error: `${checked.why} 想继续就用「粘贴控制台的 Cookie」那种登录方式。` }
      }
    }
  } catch (e) {
    return { type: "failed", error: e?.message ?? String(e) }
  }
  const minutes = Math.max(1, Math.round(BROWSER_LOGIN_TIMEOUT_MS / 60000))
  return {
    url: "",
    opened: true,
    method: "auto",
    instructions:
      `插件会打开一个自己的浏览器窗口并进入蚂蚁 MaaS 控制台，请在那个窗口里登录（扫码 / 账号密码 / 短信都行）。登录后插件读取该站点的 Cookie、校验、取套餐 Key，然后自动关闭窗口；不读取也不保存密码。窗口最多等 ${minutes} 分钟。\n` +
      `A window of the plugin's own opens on the Ant Digital MaaS console: sign in there. The plugin reads the site's cookies, takes the plan key and closes the window. No password is read or kept. It waits up to ${minutes} minutes.`,
    async callback(_code, ctx = {}) {
      const stop = ctx?.signal ?? signal
      try {
        const got = await signInWithBrowser({
          workDir,
          signal: stop,
          timeoutMs: BROWSER_LOGIN_TIMEOUT_MS,
          openSession: open,
          validate: async (cookie) => {
            if (!hasAuthorization(cookie)) return { ok: false }
            try {
              return { ok: true, who: await signedInAs(cookie, stop) }
            } catch {
              // the console may not have the session together the moment its cookie shows
              return { ok: false, again: true }
            }
          },
        })
        const kept = await planAccountFrom(got.cookie, got.who, stop, got.expiresAt ? { authUntil: got.expiresAt } : {})
        if (kept.type === "success") forgetSession(workDir, got.who)
        return kept
      } catch (e) {
        if (stop?.aborted) throw e
        return { type: "failed", error: e?.message ?? String(e) }
      }
    },
  }
}

// when is a time the console gives — ISO, or "YYYY-MM-DD HH:mm:ss" in its
// own zone — as magpie takes one, or undefined.
function when(v) {
  if (v === undefined || v === null || v === "") return undefined
  const s = typeof v === "string" ? v.trim().replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2})?)$/, "$1T$2") : v
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? undefined : s
}

// balanceWindow is the pay-as-you-go balance, when the account has one on
// top of its plan: aside, as spending it doesn't stop the account.
function balanceWindow(b) {
  const amount = typeof b?.balance === "number" && Number.isFinite(b.balance) ? b.balance : Number(b?.balance) || 0
  if (!(amount > 0)) return null
  const code = String(b?.currencyValue ?? "").toUpperCase()
  const sign = code === "CNY" ? "¥" : code === "USD" ? "$" : ""
  return {
    name: "按量余额",
    balance: amount,
    balanceText: sign ? sign + amount.toFixed(2) : `${amount.toFixed(2)} ${code}`.trim(),
    ...(code ? { unit: code } : {}),
    aside: true,
  }
}

// planUsage is the Token Plan's credit packs as magpie's usage windows: one
// a pack, each with how much of it is used and when what is left is lost.
// The plan has no reset: a pack runs from effectiveTime to expireTime, and
// what is left at the end is gone.
function planUsage(a, packs, balance) {
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0)
  const live = (Array.isArray(packs?.packages) ? packs.packages : [])
    .filter((p) => p && ["ACTIVE", "PENDING"].includes(String(p.status ?? "").toUpperCase()))
  const windows = live.map((p) => {
    const total = num(p.totalCredit)
    const used = num(p.usedCredit)
    const left = num(p.remainingCredit)
    const at = when(p.expireTime)
    const pending = String(p.status ?? "").toUpperCase() === "PENDING"
    return {
      name: String(p.packageDisplayName || p.packageName || "Token 套餐") + (pending ? "（待生效）" : ""),
      used: total > 0 ? Math.round((used / total) * 1000) / 10 : 0,
      amount: used,
      limit: total,
      unit: "credits",
      ...(at === undefined ? {} : { runsOutAt: at }),
      ...(left > 0 ? { runsOut: left } : {}),
    }
  })
  const paid = balanceWindow(balance)
  if (paid) windows.push(paid)
  const ends = windows.map((w) => w.runsOutAt).filter((x) => x !== undefined).sort()
  return {
    plan: a.planOnly ? "Token Plan for Agent · 仅额度（未找到 Token 套餐 Key）" : "Token Plan for Agent",
    user: String(a.user || a.tenantId || a.userId || ""),
    ...(ends.length ? { until: ends[0] } : {}),
    windows,
    ...(windows.length ? {} : { error: `这个账号没有生效中的 Token 套餐资源包：在 ${PLAN_PAGE} 领取或购买` }),
  }
}

// ---- the plugin -----------------------------------------------------------

export async function AntDigitalAuthPlugin() {
  const workDir = workDirOf()
  return {
    config: async (config) => {
      config.provider ??= {}
      const p = (config.provider[PROVIDER] ??= {})
      p.name ??= NAME
      p.npm ??= NPM
      p.api ??= BASE
      // what the user configured for an id wins over the list above
      p.models = { ...configModels(), ...(p.models ?? {}) }
    },
    provider: {
      id: PROVIDER,
      // the key's own catalog, in place of the list above; when the platform
      // can't be asked, that list, saying so
      async models(provider, { auth, signal } = {}) {
        const key = planOf(auth)?.key || (auth?.type === "api" && typeof auth.key === "string" ? auth.key : "")
        // 目录页不带账号（auth undefined）时给静态兜底表；已登录但无 Key 的
        // 纯额度账号（早期 planOnly 记录，key 为空）不暴露对话模型——选了也调不通。
        if (!key) return auth ? {} : provider.models
        let live
        try {
          live = await liveModels(key, signal)
        } catch (e) {
          if (signal?.aborted) throw e
          if (e instanceof Refused) throw Object.assign(new Error(`${NAME} 拒绝了这个 Key（${e.message}）`), { signIn: "expired" })
          return {
            ...provider.models,
            [FELL_BACK]: true,
            [FELL_BACK_WHY]: `${NAME} 的模型列表没拉到（${e?.message ?? e}），先用上次的`,
          }
        }
        return Object.fromEntries(live.map((m) => [m.id, modelOf(provider, m)]))
      },
    },
    auth: {
      provider: PROVIDER,
      // what the plan has left, for the account's usage card. An account
      // signed in with a plain key has none to read; one whose cookie the
      // console refuses is said to be signed out.
      async usage(getAuth, _provider, options = {}) {
        const a = await getAuth()
        const p = planOf(a)
        if (!p) return a?.type === "api" && a.key ? { notRead: true } : {}
        if (!(p.tenantId || p.userId)) return { error: "这个登录态没记下账号：请用「Token 套餐」方式重新登录" }
        const base = `/api/v1/tenants/${encodeURIComponent(p.tenantId || p.userId)}`
        // the latest cookies: what the console last gave, else what the sign-in kept
        const session = { cookie: newestCookie(p, workDir) }
        session.onRotate = (cookie) => rememberCookie(p, workDir, cookie)
        const optional = (e) => {
          if (e instanceof Refused || options.signal?.aborted) throw e
          return null
        }
        try {
          const packs = await consoleGet(`${base}/credit/plan/packages`, session, options.signal)
          const balance = await consoleGet(`${base}/balance`, session, options.signal).catch(optional)
          let planOnly = p.planOnly
          if (planOnly) {
            // 自愈旧记录：0.2.3–0.2.6 只读 data.list 误标 planOnly 的账号，重登前
            // metadata 里一直留着旧标记；额度刷新时顺手核一次真 Key 列表，找得到
            // 套餐 Key 就不再挂「未找到 Token 套餐 Key」的标签（不改账号存储）。
            const query = "?tokenType=BY_CREDIT&pageNum=1&pageSize=50"
            for (const id of [...new Set([p.userId, p.tenantId].filter(Boolean))]) {
              try {
                const found = planKeyOf(await consoleGet(`/api/v1/user-tokens/${encodeURIComponent(id)}${query}`, session, options.signal))
                if (found) { planOnly = false; break }
              } catch (e) {
                if (e instanceof Refused || options.signal?.aborted) throw e
              }
            }
          }
          return planUsage({ ...p, planOnly }, packs, balance)
        } catch (e) {
          if (options.signal?.aborted) throw e
          if (e instanceof Refused) {
            const ended = p.authUntil ? `（记录的有效期到 ${p.authUntil.replace("T", " ").slice(0, 16)}）` : ""
            return {
              signIn: "expired",
              error: `${NAME} 的登录态已失效${ended}：控制台的会话有期限，到期只能重新登录。「Token 套餐：打开浏览器窗口登录」不用重新输入密码——窗口里的配置还留着的话，它会自己带着已登录的会话回来。`,
            }
          }
          return { error: `${NAME} 的套餐额度没读到（${e?.message ?? e}）` }
        }
      },
      async loader(getAuth) {
        const a = await getAuth()
        const key = planOf(a)?.key || (a?.type === "api" && typeof a.key === "string" ? a.key : "")
        return key ? { baseURL: BASE, apiKey: key } : {}
      },
      methods: [
        {
          type: "api",
          label: "Ant Group MaaS API key (sk-…)",
          labels: {
            zh: "蚂蚁 MaaS API Key（sk-…）",
            "zh-TW": "螞蟻 MaaS API Key（sk-…）",
            ja: "Ant Group MaaS API キー（sk-…）",
            de: "Ant-Group-MaaS-API-Key (sk-…)",
          },
          placeholder: "sk-…",
        },
        {
          type: "api",
          label: "Token Plan for Agent: the console's cookie, pasted",
          labels: {
            zh: "Token 套餐：粘贴控制台的 Cookie",
            "zh-TW": "Token 套餐：貼上控制台的 Cookie",
            ja: "Token プラン：コンソールの Cookie を貼り付け",
            de: "Token-Plan: das Cookie der Konsole eingefügt",
          },
          prompts: [
            {
              type: "password",
              key: "cookie",
              message: `The console's ${COOKIE} cookie (maas.antdigital.com)`,
              labels: {
                zh: `控制台的 ${COOKIE} Cookie（maas.antdigital.com）`,
                "zh-TW": `控制台的 ${COOKIE} Cookie（maas.antdigital.com）`,
                ja: `コンソールの ${COOKIE} クッキー（maas.antdigital.com）`,
                de: `Das ${COOKIE}-Cookie der Konsole (maas.antdigital.com)`,
              },
              placeholder: `${COOKIE}=…`,
            },
          ],
          authorize: (inputs, ctx) => planSignIn(inputs, ctx, workDir),
        },
        {
          type: "oauth",
          label: "Token Plan for Agent: sign in within a browser window",
          labels: {
            zh: "Token 套餐：打开浏览器窗口登录",
            "zh-TW": "Token 套餐：開啟瀏覽器視窗登入",
            ja: "Token プラン：ブラウザのウィンドウでサインイン",
            de: "Token-Plan: in einem Browserfenster anmelden",
          },
          authorize: (_inputs, { signal } = {}) => browserSignIn({ workDir, signal }),
        },
      ],
    },
  }
}
// for tests
export const _internal = { PROVIDER, NAME, BASE, NPM, CONSOLE, COOKIE, PLAN_PAGE, NON_CHAT, FELL_BACK, FELL_BACK_WHY, ListError, Refused, chatCapable, liveModels, modelOf, workDirOf, cookieHeaderOf, hasAuthorization, refused, cookieJarOf, absorbSetCookies, consoleGet, findIn, signedInAs, planKeyOf, planAccountFrom, planOf, newestCookie, rememberCookie, forgetSession, SESSION_FILE, planSignIn, browserSignIn, balanceWindow, planUsage, when }
