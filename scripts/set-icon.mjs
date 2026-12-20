// 把一张 PNG 写成插件的图标：package.json 的 magpie.icon（data URI），Magpie 读这里。
// 用法：node scripts/set-icon.mjs research/icon/antdigital-favicon.png
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const [file] = process.argv.slice(2)
if (!file) { console.error("用法：node scripts/set-icon.mjs <png>"); process.exit(2) }
const buf = readFileSync(file)
if (!buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
  console.error(`不是 PNG：${file}`)
  process.exit(1)
}
const icon = "data:image/png;base64," + buf.toString("base64")
// Magpie 的上限（plugin-host 的 iconOf）：data URI 不超过 3 << 19 个字符
if (icon.length > 3 << 19) {
  console.error(`太大：编码后 ${icon.length} 个字符，Magpie 最多 ${3 << 19} 个；先缩小图片`)
  process.exit(1)
}
const path = fileURLToPath(new URL("../package.json", import.meta.url))
const pkg = JSON.parse(readFileSync(path, "utf8"))
pkg.magpie = { ...pkg.magpie, icon }
writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n")
console.log(`wrote package.json: magpie.icon ← ${file}（${buf.length} 字节，编码后 ${icon.length} 个字符）`)
