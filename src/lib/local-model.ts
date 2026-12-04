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
    id: 'qwen2.5-0.5b',
    label: 'Qwen2.5 0.5B',
    repo: 'onnx-community/Qwen2.5-0.5B-Instruct',
    size: '约 350 MB',
    note: '中文可用，速度较快，推荐大多数手机',
    dtype: 'q4',
  },
  {
    id: 'qwen2.5-1.5b',
    label: 'Qwen2.5 1.5B',
    repo: 'onnx-community/Qwen2.5-1.5B-Instruct',
    size: '约 1.1 GB',
    note: '回答更好，但更慢、更吃内存，建议 8GB 以上',
    dtype: 'q4',
  },
]

export type ModelSource = 'mirror' | 'official'

export interface ModelPrefs {
  modelId: string
  source: ModelSource
  useModel: boolean
}

const PREFS_KEY = 'travelog.localModelPrefs'
const DOWNLOADED_KEY = 'travelog.localModelDownloaded'
const DEFAULT_PREFS: ModelPrefs = {
  modelId: 'qwen2.5-0.5b',
  source: 'mirror',
  useModel: false,
}

export function getModelPrefs(): ModelPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return { ...DEFAULT_PREFS }
    const parsed = JSON.parse(raw) as Partial<ModelPrefs>
    return {
      modelId: LOCAL_MODELS.some((item) => item.id === parsed.modelId)
        ? String(parsed.modelId)
        : DEFAULT_PREFS.modelId,
      source: parsed.source === 'official' ? 'official' : 'mirror',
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
    env.remoteHost =
      prefs.source === 'mirror' ? 'https://hf-mirror.com/' : 'https://huggingface.co/'
    env.remotePathTemplate = '{model}/resolve/{revision}/'
    try {
      const wasm = (env.backends as unknown as { onnx?: { wasm?: { numThreads?: number } } })
        ?.onnx?.wasm
      if (wasm) wasm.numThreads = 1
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
