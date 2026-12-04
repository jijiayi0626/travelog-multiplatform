import { readdir, unlink } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// ONNX Runtime 的 WASM 会由 Vite 自动复制进 dist；这里删掉，
// 改成首次使用本地模型时从 Worker/R2 下载，避免 APK 多出约 21 MB。
const assetsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'assets')
let removed = 0
for (const name of await readdir(assetsDir)) {
  if (/^ort-wasm-.*\.wasm$/.test(name)) {
    await unlink(path.join(assetsDir, name))
    removed += 1
  }
}
console.log(`[strip-runtime-wasm] removed ${removed} wasm file(s)`)
