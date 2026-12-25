/// <reference lib="webworker" />
/**
 * 本地小模型推理 Worker：把 ONNX/WASM 推理放到后台线程，
 * 避免生成时卡住界面和返回按钮。
 */
import type { LocalModelOption, ModelProgress } from '../lib/local-model'

type LoadMessage = {
  type: 'load'
  id: number
  repo: string
  dtype: LocalModelOption['dtype']
  host: string
  path: string
  /** 自建运行时地址候选（主域名 + 备用域名），按顺序尝试 */
  runtimeUrls: string[]
}

type GenerateMessage = {
  type: 'generate'
  id: number
  prompt: string
  options: Record<string, unknown>
}

type DisposeMessage = { type: 'dispose'; id: number }

type IncomingMessage = LoadMessage | GenerateMessage | DisposeMessage

type OutgoingMessage =
  | { type: 'progress'; id: number; progress: ModelProgress }
  | { type: 'ready'; id: number }
  | { type: 'result'; id: number; text: string }
  | { type: 'disposed'; id: number }
  | { type: 'error'; id: number; message: string }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<IncomingMessage>) => void) | null
  postMessage: (message: OutgoingMessage) => void
}

type Generator = (prompt: string, options?: Record<string, unknown>) => Promise<unknown>

const RUNTIME_WASM_FILE = 'ort-wasm-simd-threaded.jsep.wasm'
// 与 package-lock 中 onnxruntime-web 的版本保持一致，确保 wasm 与推理胶水匹配
const ORT_WASM_VERSION = '1.22.0-dev.20250409-89f8206ba4'

let generator: Generator | null = null
let loadedRepo = ''

function post(message: OutgoingMessage) {
  scope.postMessage(message)
}

/**
 * 依次尝试多个源下载 ORT wasm，并校验 wasm 魔数。
 * ONNX Runtime 自己取 wasm 时，只要某个源返回空响应（例如被删掉的本地文件、404），
 * 就会把空 BufferSource 传给 WebAssembly.instantiate 而崩溃，所以这里先自己取并校验。
 */
async function loadWasmBinary(urls: string[]): Promise<ArrayBuffer | null> {
  for (const url of urls) {
    try {
      const response = await fetch(url)
      if (!response.ok) continue
      const buffer = await response.arrayBuffer()
      if (buffer.byteLength < 1024) continue
      const head = new Uint8Array(buffer, 0, 4)
      if (head[0] === 0x00 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d) {
        return buffer
      }
    } catch {
      /* 换下一个源 */
    }
  }
  return null
}

function cleanOutput(text: string): string {
  return text
    .replace(/<\|im_end\|>[\s\S]*$/, '')
    .replace(/<\|im_start\|>[\s\S]*$/, '')
    .replace(/^[\s\S]*?<\/think>\s*/i, '')
    .trim()
}

async function loadModel(message: LoadMessage) {
  try {
    if (generator && loadedRepo !== message.repo) {
      const old = generator as unknown as { dispose?: () => Promise<void> }
      if (old.dispose) await old.dispose().catch(() => {})
      generator = null
      loadedRepo = ''
    }
    if (generator && loadedRepo === message.repo) {
      post({ type: 'ready', id: message.id })
      return
    }

    const { pipeline, env } = await import('@huggingface/transformers')
    env.allowLocalModels = false
    env.useBrowserCache = true
    env.remoteHost = message.host
    env.remotePathTemplate = message.path
    try {
      const backends = env.backends as unknown as {
        onnx?: {
          wasm?: { numThreads?: number; wasmPaths?: unknown; wasmBinary?: ArrayBuffer }
        }
      }
      if (backends?.onnx) {
        backends.onnx.wasm = backends.onnx.wasm || {}
        const wasm = backends.onnx.wasm
        wasm.numThreads = 1
        // ORT 1.22 的 wasmPaths 是 { wasm, mjs }，不是文件名映射
        const runtimeUrls = message.runtimeUrls || []
        wasm.wasmPaths = { wasm: runtimeUrls[0] || '' }
        const binary = await loadWasmBinary([
          // 国内优先：魔搭镜像的 npm 文件服务，按版本固定
          `https://registry.npmmirror.com/onnxruntime-web/${ORT_WASM_VERSION}/files/dist/${RUNTIME_WASM_FILE}`,
          // 自建 R2（主域名 + 备用域名，谁通用谁）
          ...runtimeUrls,
          // 海外兜底
          `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_WASM_VERSION}/dist/${RUNTIME_WASM_FILE}`,
        ])
        if (binary) wasm.wasmBinary = binary
      }
    } catch {
      /* 不同版本结构不同，忽略 */
    }

    const files = new Map<string, { loaded: number; total: number }>()
    const next = await pipeline('text-generation', message.repo, {
      dtype: message.dtype,
      device: 'wasm',
      progress_callback: (event: unknown) => {
        const info = event as {
          status?: string
          file?: string
          progress?: number
          loaded?: number
          total?: number
        }
        const file = info.file || ''
        if (file && (info.status === 'progress' || info.status === 'done')) {
          files.set(file, { loaded: info.loaded || 0, total: info.total || 0 })
        }
        let loaded = 0
        let total = 0
        for (const item of files.values()) {
          loaded += item.loaded
          total += item.total
        }
        const percent =
          typeof info.progress === 'number'
            ? info.progress
            : total > 0
              ? (loaded / total) * 100
              : 0
        post({
          type: 'progress',
          id: message.id,
          progress: {
            file,
            percent: Math.max(0, Math.min(100, percent)),
            loaded,
            total,
          },
        })
      },
    })
    generator = next as unknown as Generator
    loadedRepo = message.repo
    post({ type: 'ready', id: message.id })
  } catch (error) {
    post({
      type: 'error',
      id: message.id,
      message: error instanceof Error ? error.message : '模型加载失败',
    })
  }
}

async function runGenerate(message: GenerateMessage) {
  try {
    if (!generator) throw new Error('模型尚未加载')
    const output = await generator(message.prompt, message.options)
    const first = Array.isArray(output) ? (output[0] as { generated_text?: string }) : null
    const text = first?.generated_text ?? (typeof output === 'string' ? output : '')
    post({ type: 'result', id: message.id, text: cleanOutput(String(text)) })
  } catch (error) {
    post({
      type: 'error',
      id: message.id,
      message: error instanceof Error ? error.message : '生成失败',
    })
  }
}

scope.onmessage = (event) => {
  const message = event.data
  if (message.type === 'load') {
    void loadModel(message)
    return
  }
  if (message.type === 'generate') {
    void runGenerate(message)
    return
  }
  if (message.type === 'dispose') {
    const old = generator as unknown as { dispose?: () => Promise<void> } | null
    generator = null
    loadedRepo = ''
    if (old?.dispose) void old.dispose().catch(() => {})
    post({ type: 'disposed', id: message.id })
  }
}
