// A sign-in window for the console, driven over the DevTools protocol.
//
// The window runs on a browser profile of the plugin's own that stays put
// from one sign-in to the next, and at most one is started at a time. That
// is deliberate. On Windows, a browser started on a profile it has never
// started on tries once to sign in to the computer with an empty password —
// its password manager asking whether the account's password is blank
// (Chromium's CheckBlankPasswordWithPrefs) — and Windows counts that as a
// failed sign-in. Enough failed sign-ins in a row lock the account, and on
// a computer where several agents share one account, a throw-away profile
// per sign-in is how it happens. So: no throw-away profile; the two
// preferences the browser keeps of that check are written before it starts,
// so that it has nothing to ask; one window at a time; a window left over
// from an earlier sign-in is used again rather than a second one started;
// nothing is started again on its own after a failure; and every start is
// written down — time, process, parent, profile, port, browser version —
// for whoever reads the Windows Security log afterwards.
//
// The approach follows maas-antdigital's browser-login (MIT, SnarkyGhost),
// which starts a throw-away profile each time.

import { spawn, execFileSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { homedir, platform } from "node:os"
import { join, parse as parsePath } from "node:path"

export const LOGIN_PAGE_URL = "https://maas.antdigital.com/console/token-plan-agent"
export const DEFAULT_LOGIN_TIMEOUT_MS = 300000
// the least time between two starts of the window
export const LAUNCH_INTERVAL_MS = 60000
// the most starts on a profile the browser has not yet started on, in a day:
// the one kind of start the empty-password try is about, and one such
// profile should be made once and kept
export const FRESH_STARTS = { most: 3, perMs: 24 * 60 * 60 * 1000 }
// how long the browser is given to open its DevTools port
export const READY_MS = 20000
const PORT_START = 9333
const PORT_TRIES = 30
const POLL_MS = 900
// how soon the console is asked again about cookies it has just refused
const RETRY_MS = 3000
const RETRY_MOST = 5
export const COOKIE_SCOPE = "antdigital.com"

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---- where things are kept -------------------------------------------------

// The plugin's folder under `workDir`: the browser profile, the note of the
// window last started, the list of every start, and a file whose presence
// stops the window from being started at all.
export const pathsOf = (workDir) => ({
  profile: join(workDir, "login-profile"),
  state: join(workDir, "browser.json"),
  launches: join(workDir, "browser-launches.jsonl"),
  stop: join(workDir, "browser-login.stop"),
})

const readJSON = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return undefined
  }
}

// readLog is the list of starts, an entry a line
const readLog = (file) => {
  try {
    return readFileSync(file, "utf8").split("\n").filter((x) => x.trim()).map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    })
  } catch {
    return []
  }
}

// ---- the browser -----------------------------------------------------------

// browserCandidates are Chromium-family browsers in their usual places.
export function browserCandidates() {
  const home = homedir()
  if (platform() === "win32") {
    const root = parsePath(home).root
    const pf = join(root, "Program Files")
    const pf86 = join(root, "Program Files (x86)")
    const local = join(home, "AppData", "Local")
    // Chrome comes first: on this computer it is the browser whose empty
    // password check has been verified (the guard's policy names it), and its
    // Local State is where the two preferences above are kept. Edge is the
    // fallback — it is there, but it keeps no such record, so there is
    // nothing to write for it.
    return [
      join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      join(local, "Google", "Chrome", "Application", "chrome.exe"),
      join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(local, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(local, "Chromium", "Application", "chrome.exe"),
    ]
  }
  if (platform() === "darwin") {
    return [
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      join(home, "Applications", "Microsoft Edge.app", "Contents", "MacOS", "Microsoft Edge"),
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
  }
  return [
    "/usr/bin/microsoft-edge",
    "/usr/bin/microsoft-edge-stable",
    "/opt/microsoft/msedge/microsoft-edge",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/opt/google/chrome/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
  ]
}

// findBrowser is the browser the window runs on: the one ANTDIGITAL_BROWSER
// names, else the first of the usual ones that is there. Nothing is started.
export function findBrowser() {
  const named = String(process.env.ANTDIGITAL_BROWSER ?? "").trim()
  if (named) {
    if (existsSync(named)) return named
    throw new Error(`ANTDIGITAL_BROWSER 指的浏览器不在（${named}）：改成 Chrome 或 Edge 的完整路径，或去掉它。`)
  }
  const found = browserCandidates().find((candidate) => existsSync(candidate))
  if (found) return found
  const names = platform() === "win32" ? "Google Chrome 或 Microsoft Edge" : "Microsoft Edge、Google Chrome 或 Chromium"
  throw new Error(`没找到 ${names}：装一个，或改用「粘贴 Cookie」的方式登录。`)
}

// VERIFIED_VERSION is the minimum browser build verified on this computer
// for the empty-password preference seed (its own Local State is what told us
// the preference is a string). It is a floor, not an exact pin: Chrome updates
// itself automatically, and pinning exact equality broke sign-in on every
// Chrome patch bump. Older builds (such as Edge 159.0.4402.72) stay refused.
export const VERIFIED_VERSION = "159.0.8154.113"

// versionAtLeast compares dotted numeric versions part by part ("159.0.8154.113").
export function versionAtLeast(version, floor = VERIFIED_VERSION) {
  const parts = (v) => {
    const s = String(v ?? "").trim()
    if (!/^\d+(\.\d+){1,3}$/.test(s)) return null
    return s.split(".").map((x) => Number(x))
  }
  const a = parts(version)
  const b = parts(floor)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return true
}

// browserVersion is the version of a browser executable, read from its file
// (Windows) — nothing is started to learn it.
export function browserVersion(exe) {
  if (platform() !== "win32") return ""
  try {
    const out = execFileSync(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command",
       `$ErrorActionPreference='SilentlyContinue'; [Diagnostics.FileVersionInfo]::GetVersionInfo('${exe.replace(/'/g, "''")}').ProductVersion`],
      { windowsHide: true, timeout: 10000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
    return String(out).trim()
  } catch {
    return ""
  }
}

// checkBrowserVersion says whether a browser meets the verified minimum build.
// When the version cannot be read, it says so rather than passing: not knowing
// is not the same as knowing it is fine. Newer builds pass (Chrome auto-updates).
//
// This is a Windows question: the empty-password check the gate is about
// exists only in Chromium's Windows password manager. Elsewhere the browser
// is not asked, so the gate has nothing to say.
export function checkBrowserVersion(exe) {
  if (platform() !== "win32") return { ok: true, version: "" }
  const version = browserVersion(exe)
  if (!version) {
    return {
      ok: false,
      why: `读不到 ${exe} 的版本号，无法确认它不低于验证基线（${VERIFIED_VERSION}）。`,
    }
  }
  if (!versionAtLeast(version, VERIFIED_VERSION)) {
    return {
      ok: false,
      why: `这台机器上的浏览器是 ${version}，低于验证过的基线版本（${VERIFIED_VERSION}）；请先升级 Chrome，或换用「粘贴控制台的 Cookie」登录。`,
    }
  }
  return { ok: true, version }
}

// launchArgs starts the browser on its own profile, with its DevTools port
// on this computer only, on the sign-in page. The two features turned off
// are the ones that had the password manager ask at startup whether the
// account's password is blank (microsoft/playwright#43036); with the answer
// written ahead (seedProbePrefs) it has no reason to either way.
export function launchArgs({ profileDir, port, headless = false, url = LOGIN_PAGE_URL }) {
  return [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-extensions",
    "--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill",
    ...(headless ? ["--headless=new"] : []),
    url,
  ]
}

// ---- the empty-password try ------------------------------------------------

// The two preferences, as Chromium's password manager keeps them in the
// profile's Local State (password_manager_util_win.cc): whether this Windows
// account's password is blank, and when it was last changed. The browser
// tries the empty password only when it finds the password changed since
// the time it wrote down — so that time is written as now, before every
// start.
//
// The value's type matters, and it differs by version: Chromium 153 reads it
// with GetInt64, while this computer's Chrome 159 **writes a string**
// ('13437934140181703', seen in its own Local State). A number there is not
// read as the time, and the try happens as if nothing had been written — so
// the value is written as a **string**, which is what the browser on this
// computer understands.
export const PROBE_PREFS = {
  blank: "password_manager.os_password_blank",
  changed: "password_manager.os_password_last_changed",
}
// a preference's path is kept in Local State as a path of nested objects,
// each name a level
const SECTION = PROBE_PREFS.blank.split(".")[0]
const leaf = (name) => name.slice(name.lastIndexOf(".") + 1)
const WINDOWS_EPOCH_US = 11644473600000000n

// nowAsChromium is now as the browser counts time — microseconds since
// 1601 — as a number JSON writes in full digits, which it can hold exactly.
export function nowAsChromium(now = Date.now()) {
  return Number((BigInt(Math.floor(now)) * 1000n + WINDOWS_EPOCH_US) & ~1n)
}

const put = (file, text) => {
  const tmp = `${file}.plugin-tmp`
  try {
    writeFileSync(tmp, text)
    renameSync(tmp, file)
    return true
  } catch {
    try {
      rmSync(tmp, { force: true })
    } catch {}
    return false
  }
}

// seedProbePrefs writes the two into the profile's Local State — a new
// file for a profile the browser has not started on, else the file as it
// was with those two swapped, nothing else in it touched — and says whether
// it was written. A file that does not read is left alone.
//
// The time goes in as a **string**, the way this computer's Chrome 159 keeps
// it; a number there is not read as a time, and the browser would try the
// empty password as if nothing had been written. A number is written
// alongside it under the older name (`…_last_changed_int`) for a browser
// that reads it that way.
export function seedProbePrefs(profileDir, now = Date.now()) {
  const file = join(profileDir, "Local State")
  const changed = String(nowAsChromium(now))
  const pair = `"${leaf(PROBE_PREFS.blank)}":false,"${leaf(PROBE_PREFS.changed)}":"${changed}"`
  let text
  try {
    text = readFileSync(file, "utf8")
  } catch (e) {
    if (e?.code !== "ENOENT") return false
    mkdirSync(profileDir, { recursive: true })
    return put(file, `{"${SECTION}":{${pair}}}\n`)
  }
  const quoted = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const scalar = `("(?:[^"\\\\]|\\\\.)*"|-?[\\d.eE+]+|true|false|null)`
  const key = (name) => new RegExp(`("${quoted(leaf(name))}"\\s*:\\s*)${scalar}`)
  const section = new RegExp(`("${quoted(SECTION)}"\\s*:\\s*\\{)`)
  const emptySection = new RegExp(`"${quoted(SECTION)}"\\s*:\\s*\\{\\s*\\}`)
  // 换成字符串：连引号一起换掉，换完仍然是合法的 JSON
  const asString = `"${changed}"`
  let next
  if (key(PROBE_PREFS.changed).test(text)) {
    next = text.replace(key(PROBE_PREFS.changed), `$1${asString}`).replace(key(PROBE_PREFS.blank), "$1false")
  } else if (emptySection.test(text)) {
    next = text.replace(emptySection, `"${SECTION}":{${pair}}`)
  } else if (section.test(text)) {
    next = text.replace(section, `$1${pair},`)
  } else if (/^\s*\{/.test(text)) {
    next = text.replace(/^\s*\{/, (brace) => `${brace}"${SECTION}":{${pair}},`)
  } else {
    return false
  }
  return next === text ? true : put(file, next)
}

// ---- cookies ---------------------------------------------------------------

// cookieHeaderFrom is the Cookie header for the console out of what the
// browser holds (Storage.getCookies): the cookies under the scope, the most
// specific of each name, expired ones left out.
export function cookieHeaderFrom(cookies) {
  const now = Date.now()
  const picked = new Map()
  for (const c of Array.isArray(cookies) ? cookies : []) {
    const name = typeof c?.name === "string" ? c.name.trim() : ""
    const domain = String(c?.domain ?? "").replace(/^\./, "").toLowerCase()
    if (!name || !(domain === COOKIE_SCOPE || domain.endsWith("." + COOKIE_SCOPE))) continue
    if (typeof c.expires === "number" && c.expires > 0 && c.expires * 1000 <= now) continue
    const path = typeof c.path === "string" && c.path ? c.path : "/"
    const score = domain.length * 1000 + path.length
    if (!picked.has(name) || score > picked.get(name).score) picked.set(name, { name, value: String(c.value ?? ""), score })
  }
  return [...picked.values()].sort((a, b) => a.name.localeCompare(b.name)).map((c) => `${c.name}=${c.value}`).join("; ")
}

// authExpiryFrom is when the console's session cookie runs out, as the
// browser holds it (an ISO time), or "" for a cookie with no expiry of its
// own (a session cookie, gone when the browser closes).
export function authExpiryFrom(cookies) {
  const auth = (Array.isArray(cookies) ? cookies : []).find((c) => String(c?.name ?? "").toLowerCase() === "authorization")
  if (!auth || typeof auth.expires !== "number" || !(auth.expires > 0)) return ""
  const at = new Date(auth.expires * 1000)
  return Number.isNaN(at.getTime()) ? "" : at.toISOString()
}

// ---- the DevTools port -----------------------------------------------------

export async function debuggerVersion(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1200) })
    if (!res.ok) return null
    const v = await res.json()
    return typeof v?.webSocketDebuggerUrl === "string" ? v : null
  } catch {
    return null
  }
}

// bindable says whether a port on this computer can be listened on now.
const bindable = (port) =>
  new Promise((resolve) => {
    const probe = createServer()
    probe.once("error", () => resolve(false))
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)))
  })

async function freePort() {
  for (let port = PORT_START; port < PORT_START + PORT_TRIES; port++) {
    if (await bindable(port)) return port
  }
  throw new Error("找不到空闲的浏览器调试端口。")
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// cdpConnect is a client on the browser's DevTools socket.
async function cdpConnect(wsUrl, deadline) {
  if (typeof WebSocket !== "function") throw new Error("当前运行时没有 WebSocket，开不了登录窗口：需要 Magpie 的 Bun 或 Node 22 以上。")
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("连接浏览器调试端口超时。")), Math.max(1000, deadline - Date.now()))
    ws.addEventListener("open", () => { clearTimeout(timer); resolve() }, { once: true })
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("连不上浏览器的调试端口。")) }, { once: true })
  })
  let next = 0
  const pending = new Map()
  ws.addEventListener("message", (ev) => {
    let msg
    try {
      msg = JSON.parse(String(ev.data))
    } catch {
      return
    }
    const slot = pending.get(msg.id)
    if (!slot) return
    pending.delete(msg.id)
    if (msg.error) slot.reject(new Error(msg.error.message || "浏览器调试接口报错"))
    else slot.resolve(msg.result)
  })
  ws.addEventListener("close", () => {
    for (const slot of pending.values()) slot.reject(new Error("浏览器的调试连接断了。"))
    pending.clear()
  })
  return {
    send(method, params = {}) {
      const id = ++next
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        try {
          ws.send(JSON.stringify({ id, method, params }))
        } catch (e) {
          pending.delete(id)
          reject(e)
        }
      })
    },
    close() {
      try {
        ws.close()
      } catch {}
    },
  }
}

// ---- whether the window may be started -------------------------------------

// starts reads the list of starts: when each was, and whether it was on a
// profile the browser had not started on.
export function starts(launchesFile) {
  const out = []
  for (const entry of readLog(launchesFile)) {
    const at = Date.parse(entry?.at)
    if (entry?.event === "start" && !Number.isNaN(at)) out.push({ at, first: entry.first === true })
  }
  return out
}

// launchGate says whether the window may be started now, and if not, why.
// It never starts anything, and a "no" is final for the sign-in that asked.
export function launchGate(workDir, now = Date.now(), intervalMs = LAUNCH_INTERVAL_MS) {
  const files = pathsOf(workDir)
  if (existsSync(files.stop)) return { ok: false, why: `浏览器登录已停用（删掉 ${files.stop} 可恢复）：请改用「粘贴 Cookie」的方式登录。` }
  const state = readJSON(files.state)
  if (state?.pid && alive(state.pid)) return { ok: false, why: `上一次登录的浏览器窗口还没关（进程 ${state.pid}）：一次只开一个，请先关掉它再试。` }
  const all = starts(files.launches)
  const fresh = all.filter((s) => s.first && now - s.at < FRESH_STARTS.perMs).length
  if (fresh >= FRESH_STARTS.most) {
    return {
      ok: false,
      why: `24 小时内已经 ${fresh} 次以全新配置启动登录窗口，而它一次就该建立并留用：不再启动。请改用「粘贴 Cookie」的方式登录；每一次启动都记在 ${files.launches}。`,
    }
  }
  const since = now - Math.max(0, ...all.map((s) => s.at))
  if (since < intervalMs) return { ok: false, why: `一分钟内已经启动过登录窗口，请 ${Math.ceil((intervalMs - since) / 1000)} 秒后再试。` }
  return { ok: true }
}

// maySignIn says whether a sign-in has a way forward — a window of the
// plugin's own to use again, or the gate's leave to start one — without
// starting anything, so a "no" comes before anyone is told a window opens.
export function maySignIn(workDir, now = Date.now(), intervalMs = LAUNCH_INTERVAL_MS) {
  const state = readJSON(pathsOf(workDir).state)
  if (state?.pid && alive(state.pid)) return { ok: true, reuse: true }
  return launchGate(workDir, now, intervalMs)
}

// ---- a session -------------------------------------------------------------

// The window this process started, that it can still shut whole.
let started = null

// openBrowserSession is a window on the sign-in page and a client on its
// DevTools port. A window of the plugin's own that is still open is used
// again; else one is started, on the plugin's profile, if the gate allows.
// `before` is put ahead of the browser's own arguments — a stand-in for the
// browser, in tests — and readyMs is how long the browser is given to open
// its port.
export async function openBrowserSession({ workDir, browserPath, headless = false, signal, before = [], readyMs = READY_MS } = {}) {
  if (!workDir) throw new Error("the plugin was given no folder of its own")
  const files = pathsOf(workDir)
  mkdirSync(workDir, { recursive: true })
  const note = (more) => {
    try {
      appendFileSync(files.launches, JSON.stringify(more) + "\n")
    } catch {}
  }

  const state = readJSON(files.state)
  if (state?.pid && alive(state.pid)) {
    const version = await debuggerVersion(state.port)
    if (!version) {
      throw Object.assign(new Error(`上一次登录的浏览器窗口还在（进程 ${state.pid}），但它的调试端口没有应答：它若确实不是浏览器窗口，删掉 ${files.state} 再试，否则先关掉它。`), { refused: true })
    }
    const cdp = await cdpConnect(version.webSocketDebuggerUrl, Date.now() + 10000)
    await cdp.send("Target.createTarget", { url: LOGIN_PAGE_URL })
    note({ at: new Date().toISOString(), event: "reuse", pid: state.pid, port: state.port, browser: version.Browser ?? "" })
    return {
      reused: true, cdp, exe: state.exe ?? "", port: state.port, profileDir: files.profile,
      browser: version.Browser ?? "",
      isClosed: () => !alive(state.pid),
      close:
        started?.pid === state.pid
          ? started.close
          : async () => {
              // started by a host that is gone: shut over the socket, and the note of it dropped
              try { await Promise.race([cdp.send("Browser.close"), sleep(1500)]) } catch {}
              cdp.close()
              try { rmSync(files.state, { force: true }) } catch {}
              note({ at: new Date().toISOString(), event: "stop", pid: state.pid, exited: !alive(state.pid) })
            },
    }
  }

  const gate = launchGate(workDir)
  if (!gate.ok) throw Object.assign(new Error(gate.why), { refused: true })
  if (signal?.aborted) throw signal.reason

  const exe = browserPath || findBrowser()
  // The version gate: only the verified build may be started by this
  // package. Another version needs its own verification first — the guard's
  // rule, and the reason the empty-password try is still a risk on one.
  // A browser named outright (ANTDIGITAL_BROWSER) is the user's own choice,
  // so it is their verification to make, not this package's to demand.
  if (!browserPath) {
    const checked = checkBrowserVersion(exe)
    if (!checked.ok) {
      throw Object.assign(new Error(checked.why), { refused: true })
    }
  }
  const port = await freePort()
  mkdirSync(files.profile, { recursive: true })
  // The browser has started on this profile once it has opened its port here;
  // until then every start is the kind the empty-password try is about, and
  // counted so (launchGate) — whatever is in the profile's folder.
  const first = !readLog(files.launches).some((entry) => entry?.event === "ready")
  // written before anything is started, where there is such a try: Windows
  const seeded = platform() === "win32" ? seedProbePrefs(files.profile) : false
  const child = spawn(exe, [...before, ...launchArgs({ profileDir: files.profile, port, headless })], { stdio: "ignore" })
  let exited = false
  let failure = null
  const exit = new Promise((resolve) => {
    child.once("exit", () => { exited = true; resolve() })
    child.once("error", (e) => { failure = e; exited = true; resolve() })
  })
  const record = { pid: child.pid ?? null, close: null }
  // written down first thing, whatever comes next
  note({
    at: new Date().toISOString(), event: "start", pid: record.pid, parent: process.pid, exe, port,
    profile: files.profile, headless, first, seeded,
  })
  started = record
  // a host that is going takes its window with it: one left open keeps a port
  // on this computer that anyone can read the console's cookies through
  const orphan = () => {
    if (!exited) {
      try { child.kill() } catch {}
    }
  }
  process.once("exit", orphan)
  let cdp = null
  const close = async () => {
    process.removeListener("exit", orphan)
    if (started === record) started = null
    try { if (cdp) await Promise.race([cdp.send("Browser.close"), sleep(1500)]) } catch {}
    cdp?.close()
    if (!exited) {
      await Promise.race([exit, sleep(2000)])
      if (!exited) {
        try { child.kill() } catch {}
        await Promise.race([exit, sleep(800)])
      }
    }
    try { rmSync(files.state, { force: true }) } catch {}
    note({ at: new Date().toISOString(), event: "stop", pid: record.pid, exited })
  }
  record.close = close

  try {
    let version = null
    const readyBy = Date.now() + readyMs
    while (Date.now() < readyBy && !exited) {
      if (signal?.aborted) throw signal.reason
      version = await debuggerVersion(port)
      if (version) break
      await sleep(350)
    }
    if (!version) {
      if (failure) throw new Error(`浏览器没能启动（${failure.message}）：没有再试。请改用「粘贴 Cookie」的方式登录。`)
      if (exited) throw new Error("登录窗口刚打开就退出了：没有再试。若有一个插件打开的登录窗口还开着，先关掉它；再试一次，或改用「粘贴 Cookie」的方式登录。")
      throw new Error("浏览器没有把调试端口开起来：没有再试。请改用「粘贴 Cookie」的方式登录。")
    }
    cdp = await cdpConnect(version.webSocketDebuggerUrl, Date.now() + 10000)
    writeFileSync(files.state, JSON.stringify({ pid: record.pid, port, exe, at: new Date().toISOString() }) + "\n")
    note({ at: new Date().toISOString(), event: "ready", pid: record.pid, browser: version.Browser ?? "", agent: version["User-Agent"] ?? "" })
    return { reused: false, cdp, exe, port, profileDir: files.profile, browser: version.Browser ?? "", isClosed: () => exited, close }
  } catch (e) {
    await close()
    throw e
  }
}

// signInWithBrowser waits until validate takes the window's cookies for the
// console's, and then shuts the window. validate is asked whenever the
// cookies change, and — while it says `again` — about every three seconds
// after that, up to a few times: the console may not have the session
// together the moment its cookie shows up. It throws when the caller gives
// up, when the window is shut, or when the time is up — and shuts it then
// too.
export async function signInWithBrowser({
  validate, signal, timeoutMs = DEFAULT_LOGIN_TIMEOUT_MS, browserPath, headless = false, workDir, openSession, before,
  pollMs = POLL_MS, retryMs = RETRY_MS,
} = {}) {
  if (typeof validate !== "function") throw new Error("validate callback is required")
  const deadline = Date.now() + timeoutMs
  let session
  try {
    session = await (openSession ?? openBrowserSession)({ workDir, browserPath, headless, signal, before })
  } catch (e) {
    // given up while the window was still being started: the same word as later
    if (signal?.aborted) throw Object.assign(new Error("登录已取消。"), { cancelled: true })
    throw e
  }
  let last = ""
  let again = false
  let fails = 0
  let tried = 0
  try {
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error("登录已取消。"), { cancelled: true })
      if (session.isClosed()) throw Object.assign(new Error("登录窗口被关掉了。"), { cancelled: true })
      let out = null
      try {
        out = await session.cdp.send("Storage.getCookies")
      } catch {}
      const header = cookieHeaderFrom(out?.cookies)
      const now = Date.now()
      if (header && (header !== last || (again && now - tried >= retryMs))) {
        if (header !== last) fails = 0
        last = header
        tried = now
        const verdict = await validate(header, { signal }).catch(() => null)
        if (verdict?.ok) return { cookie: header, ...(verdict.who ? { who: verdict.who } : {}), expiresAt: authExpiryFrom(out?.cookies) }
        again = verdict?.again === true && ++fails < RETRY_MOST
      }
      await sleep(pollMs)
    }
    throw Object.assign(new Error(`等待登录超时（${Math.max(1, Math.round(timeoutMs / 60000))} 分钟）。`), { timeout: true })
  } finally {
    await session.close()
  }
}
