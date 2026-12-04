/**
 * 可下载的本地小模型：使用 Transformers.js 在设备上跑 ONNX 推理。
 * 模型文件下载到浏览器 / WebView 的 Cache，可离线使用；不会上传对话。
 */

export interface LocalModelOption {
  id: string
  label: string
  repo: string
  size: string
  note: string
  dtype: 'q4' | 'q4f16' | 'fp16'
}

export const LOCAL_MODELS: LocalModelOption[] = [
  {
    id: 'qwen3-0.6b',
    label: 'Qwen3 0.6B',
    repo: 'onnx-community/Qwen3-0.6B-ONNX',
    size: '约 570 MB',
    note: '新一代模型，中文和推理更好，推荐',
    dtype: 'q4f16',
  },
  {
    id: 'qwen2.5-0.5b-q4f16',
    label: 'Qwen2.5 0.5B',
    repo: 'onnx-community/Qwen2.5-0.5B-Instruct',
    size: '约 480 MB',
    note: '更小更快，适合低配手机',
    dtype: 'q4f16',
  },
]

export type ModelSource = 'official' | 'modelscope'

export interface ModelSourceOption {
  id: ModelSource
  label: string
  host: string
  path: string
  note: string
}

/** 下载源：官方源排第一，魔搭 ModelScope 排第二并作为默认（国内更快） */
export const MODEL_SOURCES: ModelSourceOption[] = [
  {
    id: 'official',
    label: 'HF 官方',
    host: 'https://huggingface.co/',
    path: '{model}/resolve/{revision}/',
    note: '海外网络',
  },
  {
    id: 'modelscope',
    label: '魔搭 ModelScope',
    host: 'https://modelscope.cn/models/',
    path: '{model}/resolve/{revision}/',
    note: '国内更快',
  },
]

export interface ModelPrefs {
  modelId: string
  source: ModelSource
  useModel: boolean
}

const PREFS_KEY = 'travelog.localModelPrefs'
const DOWNLOADED_KEY = 'travelog.localModelDownloaded'
const RUNTIME_WASM_URL =
  'https://travelog.mr-jijiayi.workers.dev/runtime/ort-wasm-simd-threaded.jsep.wasm'
const DEFAULT_PREFS: ModelPrefs = {
  modelId: 'qwen3-0.6b',
  source: 'modelscope',
  useModel: false,
}

function sourceOption(id: ModelSource): ModelSourceOption {
  return MODEL_SOURCES.find((item) => item.id === id) || MODEL_SOURCES[1]
}

export function getModelPrefs(): ModelPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return { ...DEFAULT_PREFS }
    const parsed = JSON.parse(raw) as Partial<ModelPrefs>
    const legacySource = String(parsed.source || '')
    return {
      modelId: LOCAL_MODELS.some((item) => item.id === parsed.modelId)
        ? String(parsed.modelId)
        : DEFAULT_PREFS.modelId,
      source: MODEL_SOURCES.some((item) => item.id === parsed.source)
        ? (parsed.source as ModelSource)
        : legacySource === 'official'
          ? 'official'
          : DEFAULT_PREFS.source,
      useModel: Boolean(parsed.useModel),
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function setModelPrefs(patch: Partial<ModelPrefs>): ModelPrefs {
  const next = { ...getModelPrefs(), ...patch }
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next))
  } catch {
    /* 忽略 */
  }
  return next
}

function downloadedSet(): string[] {
  try {
    const raw = localStorage.getItem(DOWNLOADED_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

export function isModelDownloaded(modelId: string): boolean {
  return downloadedSet().includes(modelId)
}

function markDownloaded(modelId: string): void {
  const next = Array.from(new Set([...downloadedSet(), modelId]))
  try {
    localStorage.setItem(DOWNLOADED_KEY, JSON.stringify(next))
  } catch {
    /* 忽略 */
  }
}

export interface ModelProgress {
  file: string
  percent: number
  loaded: number
  total: number
}

interface RuntimeState {
  modelId: string
  generator: unknown
}

let runtime: RuntimeState | null = null
let loadingPromise: Promise<unknown> | null = null
let loadingModelId = ''

type ProgressCallback = (item: ModelProgress) => void

function pickOption(modelId: string): LocalModelOption {
  return LOCAL_MODELS.find((item) => item.id === modelId) || LOCAL_MODELS[0]
}

/** 加载模型（首次会下载并缓存）；并发调用复用同一个 Promise */
export async function loadLocalModel(
  modelId: string,
  onProgress?: ProgressCallback,
): Promise<unknown> {
  if (runtime?.modelId === modelId) return runtime.generator
  if (loadingPromise && loadingModelId === modelId) return loadingPromise
  const option = pickOption(modelId)
  const prefs = getModelPrefs()
  loadingModelId = modelId
  loadingPromise = (async () => {
    const { pipeline, env } = await import('@huggingface/transformers')
    env.allowLocalModels = false
    env.useBrowserCache = true
    const source = sourceOption(prefs.source)
    env.remoteHost = source.host
    env.remotePathTemplate = source.path
    try {
      const backends = env.backends as unknown as {
        onnx?: { wasm?: { numThreads?: number; wasmPaths?: unknown } }
      }
      if (backends?.onnx) {
        backends.onnx.wasm = backends.onnx.wasm || {}
        backends.onnx.wasm.numThreads = 1
        // 运行时不打进 APK，首次使用本地模型时从旅记 CDN 拉取并缓存
        backends.onnx.wasm.wasmPaths = {
          'ort-wasm-simd-threaded.jsep.wasm': RUNTIME_WASM_URL,
        }
      }
    } catch {
      /* 不同版本结构不同，忽略 */
    }

    const files = new Map<string, { loaded: number; total: number }>()
    const generator = await pipeline('text-generation', option.repo, {
      dtype: option.dtype,
      device: 'wasm',
      progress_callback: (event: unknown) => {
        if (!onProgress) return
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
        onProgress({
          file,
          percent: Math.max(0, Math.min(100, percent)),
          loaded,
          total,
        })
      },
    })
    runtime = { modelId, generator }
    markDownloaded(modelId)
    return generator
  })()
  try {
    return await loadingPromise
  } finally {
    loadingPromise = null
    loadingModelId = ''
  }
}

function formatChat(messages: Array<{ role: string; content: string }>): string {
  const parts = messages.map((message) => {
    const role = message.role === 'assistant' ? 'assistant' : message.role === 'system' ? 'system' : 'user'
    return `<|im_start|>${role}\n${message.content}<|im_end|>`
  })
  parts.push('<|im_start|>assistant\n')
  return parts.join('\n')
}

/** 用本地小模型生成回答；未加载时会先加载（可能触发下载） */
export async function generateWithLocalModel(input: {
  modelId: string
  system: string
  question: string
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  onProgress?: ProgressCallback
}): Promise<string> {
  const generator = (await loadLocalModel(input.modelId, input.onProgress)) as (
    prompt: string,
    options?: Record<string, unknown>,
  ) => Promise<unknown>
  const messages = [
    { role: 'system', content: input.system },
    ...(input.history || []).slice(-4),
    { role: 'user', content: input.question },
  ]
  const output = await generator(formatChat(messages), {
    max_new_tokens: 320,
    temperature: 0.6,
    top_p: 0.9,
    do_sample: true,
    repetition_penalty: 1.1,
    return_full_text: false,
  })
  const first = Array.isArray(output) ? (output[0] as { generated_text?: string }) : null
  const text = first?.generated_text ?? (typeof output === 'string' ? output : '')
  return String(text)
    .replace(/<\|im_end\|>[\s\S]*$/, '')
    .replace(/<\|im_start\|>[\s\S]*$/, '')
    .replace(/^[\s\S]*?<\/think>\s*/i, '')
    .trim()
}

export async function deleteLocalModel(modelId: string): Promise<void> {
  try {
    const generator = runtime?.generator as { dispose?: () => Promise<void> } | undefined
    if (runtime?.modelId === modelId) {
      await generator?.dispose?.()
      runtime = null
    }
  } catch {
    /* 忽略 */
  }
  try {
    if (typeof caches !== 'undefined') {
      for (const key of await caches.keys()) {
        if (key.includes('transformers')) await caches.delete(key)
      }
    }
  } catch {
    /* 忽略 */
  }
  const next = downloadedSet().filter((id) => id !== modelId)
  try {
    localStorage.setItem(DOWNLOADED_KEY, JSON.stringify(next))
  } catch {
    /* 忽略 */
  }
  if (getModelPrefs().modelId === modelId) setModelPrefs({ useModel: false })
}

/** 请求持久化存储，避免系统把模型缓存清掉 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false
    return await navigator.storage.persist()
  } catch {
    return false
  }
}
