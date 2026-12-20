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

import { MODELS } from "./models.mjs"

const PROVIDER = "antdigital"
const NAME = "蚂蚁集团 数字科技·大模型服务平台"
const BASE = "https://maas-api.antdigital.com/v1"
const NPM = "@ai-sdk/openai-compatible"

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

// ---- the plugin -----------------------------------------------------------

export async function AntDigitalAuthPlugin() {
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
        if (auth?.type !== "api" || !auth.key) return provider.models
        let live
        try {
          live = await liveModels(auth.key, signal)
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
      async loader(getAuth) {
        const a = await getAuth()
        if (a?.type !== "api" || !a.key) return {}
        return { baseURL: BASE, apiKey: a.key }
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
      ],
    },
  }
}

// for tests
export const _internal = { PROVIDER, NAME, BASE, NPM, NON_CHAT, FELL_BACK, FELL_BACK_WHY, ListError, Refused, chatCapable, liveModels, modelOf }
