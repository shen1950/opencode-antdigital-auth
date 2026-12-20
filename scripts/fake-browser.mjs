// A stand-in for the browser, for the smoke test: what the plugin needs of
// one over the DevTools protocol — /json/version, and a socket answering
// Storage.getCookies, Target.createTarget and Browser.close — and nothing
// else: no window, no profile, nothing from the network. It is started the
// way the plugin starts a browser (its arguments follow it), and "signs in"
// — puts the console's authorization cookie among the others — once it has
// been asked for cookies FAKE_BROWSER_LOGIN_AFTER times.
//
// What it is asked is appended to the file FAKE_BROWSER_NOTE names.
// FAKE_BROWSER_EXIT=now has it quit at once; FAKE_BROWSER_NO_PORT=1 has it
// start and never open its port.

import { createHash } from "node:crypto"
import { appendFileSync } from "node:fs"
import { createServer } from "node:http"

const argv = process.argv.slice(2)
const arg = (name) => argv.find((a) => a.startsWith(name))?.slice(name.length)
const port = Number(arg("--remote-debugging-port="))
const said = (what) => {
  if (process.env.FAKE_BROWSER_NOTE) {
    try {
      appendFileSync(process.env.FAKE_BROWSER_NOTE, JSON.stringify({ at: Date.now(), pid: process.pid, ...what }) + "\n")
    } catch {}
  }
}
said({ started: argv })

if (process.env.FAKE_BROWSER_EXIT === "now") process.exit(3)
if (process.env.FAKE_BROWSER_NO_PORT === "1") {
  setInterval(() => {}, 1000)
} else if (!port) {
  process.exit(2)
} else {
  const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
  const loginAfter = Number(process.env.FAKE_BROWSER_LOGIN_AFTER ?? 2)
  let asks = 0
  const cookies = () => {
    const held = [{ name: "locale", value: "zh-CN", domain: ".antdigital.com", path: "/" }]
    return ++asks > loginAfter ? [...held, { name: "authorization", value: `SESS-${process.pid}`, domain: ".antdigital.com", path: "/", httpOnly: true, secure: true, expires: Math.floor(Date.now() / 1000) + 3600 }] : held
  }
  const server = createServer((req, res) => {
    if (req.url !== "/json/version") {
      res.writeHead(404)
      res.end("{}")
      return
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({
      Browser: "StandIn/159.0",
      "User-Agent": "StandIn/159.0",
      webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/stand-in`,
    }))
  })
  server.on("upgrade", (req, socket) => {
    said({ upgrade: req.url, origin: req.headers.origin ?? null })
    if (req.url !== "/devtools/browser/stand-in") {
      socket.destroy()
      return
    }
    const accept = createHash("sha1").update(String(req.headers["sec-websocket-key"]) + GUID).digest("base64")
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "", ""].join("\r\n"))
    const send = (text) => {
      const payload = Buffer.from(text)
      const head = Buffer.alloc(payload.length < 126 ? 2 : 4)
      head[0] = 0x81
      if (payload.length < 126) head[1] = payload.length
      else {
        head[1] = 126
        head.writeUInt16BE(payload.length, 2)
      }
      socket.write(Buffer.concat([head, payload]))
    }
    let buffer = Buffer.alloc(0)
    socket.on("error", () => {})
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        if (buffer.length < 2) return
        const opcode = buffer[0] & 0x0f
        const masked = (buffer[1] & 0x80) !== 0
        let length = buffer[1] & 0x7f
        let at = 2
        if (length === 126) {
          if (buffer.length < 4) return
          length = buffer.readUInt16BE(2)
          at = 4
        } else if (length === 127) {
          if (buffer.length < 10) return
          length = Number(buffer.readBigUInt64BE(2))
          at = 10
        }
        const mask = masked ? buffer.subarray(at, at + 4) : null
        if (masked) at += 4
        if (buffer.length < at + length) return
        const payload = Buffer.from(buffer.subarray(at, at + length))
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
        buffer = buffer.subarray(at + length)
        if (opcode === 8) {
          socket.end()
          return
        }
        if (opcode !== 1) continue
        let msg
        try {
          msg = JSON.parse(payload.toString("utf8"))
        } catch {
          continue
        }
        said({ method: msg.method })
        if (msg.method === "Storage.getCookies") send(JSON.stringify({ id: msg.id, result: { cookies: cookies() } }))
        else if (msg.method === "Target.createTarget") send(JSON.stringify({ id: msg.id, result: { targetId: "t-stand-in" } }))
        else if (msg.method === "Browser.close") {
          send(JSON.stringify({ id: msg.id, result: {} }))
          socket.end()
          server.close()
          process.exit(0)
        } else send(JSON.stringify({ id: msg.id, error: { code: -32601, message: "the stand-in does not answer this one" } }))
      }
    })
  })
  server.listen(port, "127.0.0.1")
}
