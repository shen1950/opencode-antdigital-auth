// Which of the platform's endpoints can be read with an API key alone — no console cookie?
//
// The Token Plan's cookie expires after a while; an sk- key does not. If the platform has an
// endpoint that reports the plan's credits to a key, the usage card can be read from that key
// forever, instead of from the console's session.
//
// Run it with a key in the environment; the key is never printed and never written anywhere:
//
//   Git Bash:      KEY=sk-… node scripts/probe-usage-api.mjs
//   PowerShell:    $env:KEY = 'sk-…'; node scripts/probe-usage-api.mjs
//
// It only reads: GET requests. Nothing is created or changed. Paste the output back — it holds
// status codes and whatever the platform answers, not your key.
//
// Worth trying with the Token Plan's key (BY_CREDIT) and with a plain API key: they may differ.

const KEY = String(process.env.KEY ?? "").trim()
if (!KEY.startsWith("sk-")) {
  console.error("Set KEY to a platform API key first (it starts with sk-), e.g. KEY=sk-… node scripts/probe-usage-api.mjs")
  process.exit(2)
}
const show = (s) => String(s ?? "").replace(/\s+/g, " ").slice(0, 160)

const API = "https://maas-api.antdigital.com"
const CONSOLE = "https://maas.antdigital.com"

// paths under the OpenAI-compatible API, where a key is the usual credential
const apiPaths = [
  "/v1/models",
  "/v1/credits",
  "/v1/credit",
  "/v1/credits/balance",
  "/v1/usage",
  "/v1/usage/credits",
  "/v1/balance",
  "/v1/quota",
  "/v1/me",
  "/v1/user",
  "/v1/users/me",
  "/v1/users/me/balance",
  "/v1/dashboard/billing/credit_grants",
  "/v1/dashboard/billing/subscription",
  "/v1/credit/plan/packages",
  "/v1/plans",
  "/v1/plans/current",
  "/v1/subscription",
  "/v1/token-plan",
  "/v1/tenant",
  "/v1/tenants",
  "/v1/api-keys",
  "/v1/keys",
]

// the console's own endpoints, in case they also take a Bearer key
const consolePaths = [
  "/onexapi/common/spi/userInfo",
  "/api/v1/tenants/me/credit/plan/packages",
  "/api/v1/credit/plan/packages",
]

async function ask(url, headers) {
  try {
    const res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(15000) })
    const text = await res.text()
    return { status: res.status, body: show(text) }
  } catch (e) {
    return { status: 0, body: `(${e?.message ?? e})` }
  }
}

const rows = []
// 1) the key, as the API takes it
for (const path of apiPaths) {
  const r = await ask(API + path, { Authorization: `Bearer ${KEY}`, Accept: "application/json" })
  rows.push([path, r.status, r.body])
}
// 2) the key, as the console might take it
for (const path of consolePaths) {
  const r = await ask(CONSOLE + path, { Authorization: `Bearer ${KEY}`, Accept: "application/json" })
  rows.push([`(console) ${path}`, r.status, r.body])
}

const width = Math.max(...rows.map(([p]) => p.length))
for (const [path, status, body] of rows) {
  console.log(`${path.padEnd(width)}  ${String(status).padStart(3)}  ${body}`)
}
const useful = rows.filter(([p, status]) => p !== "/v1/models" && status === 200)
console.log(useful.length
  ? `\n${useful.length} endpoint(s) answered 200 with a key alone: ${useful.map(([p]) => p).join(", ")}`
  : "\nNo endpoint outside /v1/models answered 200 to a key alone.")
