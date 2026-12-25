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
/**
 * 本地模型推理运行时（ORT wasm）的候选地址：官方 Worker 主域名 + 备用域名。
 * Worker 只接受固定文件名，下载失败会在 Worker 里自动换下一个源。
 */
const OFFICIAL_SERVERS = [
  'https://travelog.mr-jijiayi.workers.dev',
  'https://travelog-api.inumc.dpdns.org',
]
function runtimeWasmUrls(): string[] {
  return OFFICIAL_SERVERS.map((server) => `${server}/runtime/ort-wasm-simd-threaded.jsep.wasm`)
}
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

type ProgressCallback = (item: ModelProgress) => void

type WorkerResponse =
  | { type: 'progress'; id: number; progress: ModelProgress }
  | { type: 'ready'; id: number }
  | { type: 'result'; id: number; text: string }
  | { type: 'disposed'; id: number }
  | { type: 'error'; id: number; message: string }

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  onProgress?: ProgressCallback
  timer?: ReturnType<typeof setTimeout>
}

/** 首次下载模型可能很慢；单次回答最多等 2 分钟，超时直接重启 Worker */
const LOAD_TIMEOUT_MS = 20 * 60_000
const GENERATE_TIMEOUT_MS = 120_000

let worker: Worker | null = null
let workerModelId = ''
let loadingPromise: Promise<void> | null = null
let loadingModelId = ''
let requestSeq = 0
const pending = new Map<number, PendingRequest>()

function pickOption(modelId: string): LocalModelOption {
  return LOCAL_MODELS.find((item) => item.id === modelId) || LOCAL_MODELS[0]
}

function rejectPending(message: string) {
  for (const item of pending.values()) item.reject(new Error(message))
  pending.clear()
}

/** Worker 被系统回收或推理卡死时不会有任何回调，这里强制重启，避免请求永远挂起 */
function restartWorker() {
  worker?.terminate()
  worker = null
  workerModelId = ''
  loadingPromise = null
  loadingModelId = ''
}

function ensureWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('../workers/local-model.worker.ts', import.meta.url), {
    type: 'module',
  })
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const data = event.data
    const item = pending.get(data.id)
    if (!item) return
    if (data.type === 'progress') {
      item.onProgress?.(data.progress)
      return
    }
    pending.delete(data.id)
    if (data.type === 'error') item.reject(new Error(data.message))
    else item.resolve(data)
  }
  worker.onerror = (event) => {
    event.preventDefault()
    rejectPending(event.message || '本地模型运行失败')
    restartWorker()
  }
  return worker
}

function request<T>(
  message: Record<string, unknown>,
  onProgress?: ProgressCallback,
  timeoutMs = GENERATE_TIMEOUT_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = ++requestSeq
    const timer = setTimeout(() => {
      if (!pending.has(id)) return
      pending.delete(id)
      reject(new Error('本地模型响应超时'))
      restartWorker()
    }, timeoutMs)
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer)
        resolve(value as T)
      },
      reject: (error) => {
        clearTimeout(timer)
        reject(error)
      },
      onProgress,
    })
    ensureWorker().postMessage({ ...message, id })
  })
}

/** 加载模型（首次会下载并缓存）；推理在 Worker 中进行，不阻塞界面 */
export async function loadLocalModel(
  modelId: string,
  onProgress?: ProgressCallback,
): Promise<void> {
  if (workerModelId === modelId) return
  if (loadingPromise && loadingModelId === modelId) return loadingPromise
  const option = pickOption(modelId)
  const prefs = getModelPrefs()
  const source = sourceOption(prefs.source)
  loadingModelId = modelId
  loadingPromise = request<void>(
    {
      type: 'load',
      repo: option.repo,
      dtype: option.dtype,
      host: source.host,
      path: source.path,
      runtimeUrls: runtimeWasmUrls(),
    },
    onProgress,
    LOAD_TIMEOUT_MS,
  )
    .then(() => {
      workerModelId = modelId
      markDownloaded(modelId)
    })
    .catch((error: unknown) => {
      restartWorker()
      throw error
    })
    .finally(() => {
      loadingPromise = null
      loadingModelId = ''
    })
  return loadingPromise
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
  await loadLocalModel(input.modelId, input.onProgress)
  const messages = [
    { role: 'system', content: input.system },
    ...(input.history || []).slice(-4),
    { role: 'user', content: input.question },
  ]
  const result = await request<{ text: string }>(
    {
      type: 'generate',
      prompt: formatChat(messages),
      options: {
        max_new_tokens: 320,
        temperature: 0.6,
        top_p: 0.9,
        do_sample: true,
        repetition_penalty: 1.1,
        return_full_text: false,
      },
    },
    undefined,
    GENERATE_TIMEOUT_MS,
  )
  return result.text
}

/** 立即停止生成并释放 Worker；下次使用会从缓存重新加载模型 */
export function cancelLocalModel(): void {
  rejectPending('已停止生成')
  restartWorker()
}

export async function deleteLocalModel(modelId: string): Promise<void> {
  cancelLocalModel()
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
