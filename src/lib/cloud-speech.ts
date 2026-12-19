import { isSignedIn, transcribeAudio } from './cloud'
import { logVoiceError } from './speech'

/**
 * 云端语音识别：录音后上传到服务端 /api/ai/transcribe，
 * 由 Worker 用 PearAPI（星辰 ASR 优先，失败自动退到 Qwen3 / Whisper）转文字。
 */

export type AsrProvider = 'auto' | 'system' | 'offline'

export interface AsrModelOption {
  id: string
  label: string
  note: string
}

export const ASR_MODELS: AsrModelOption[] = [
  { id: 'auto', label: '自动（星辰优先）', note: '按星辰增强 → 星辰 → Qwen3 → Whisper 依次尝试' },
  { id: 'xingchenasr-v3.2-ultra', label: '星辰 ASR V3.2 增强版', note: '中文准确率更高，免费' },
  { id: 'xingchenasr-v3.2', label: '星辰 ASR V3.2', note: '中文识别，速度更快，免费' },
  { id: 'Qwen3-ASR-1.7B', label: 'Qwen3 ASR 1.7B', note: '通用兜底模型' },
  { id: 'whisper-large-v3-turbo', label: 'Whisper Large V3 Turbo', note: '多语种兜底' },
]

export const ASR_PROVIDERS: Array<{ id: AsrProvider; label: string; note: string }> = [
  { id: 'auto', label: '云端优先', note: '先云端识别，失败自动回退系统语音/离线模型' },
  { id: 'system', label: '系统语音', note: '使用手机自带语音识别' },
  { id: 'offline', label: '离线模型', note: '使用已下载的 Vosk 中文模型' },
]

export interface AsrPrefs {
  provider: AsrProvider
  model: string
}

const PREFS_KEY = 'travelog.asrPrefs'
const DEFAULT_PREFS: AsrPrefs = { provider: 'auto', model: 'auto' }
const MAX_RECORD_MS = 90_000

export function getAsrPrefs(): AsrPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return { ...DEFAULT_PREFS }
    const parsed = JSON.parse(raw) as Partial<AsrPrefs>
    const provider = ASR_PROVIDERS.some((item) => item.id === parsed.provider)
      ? (parsed.provider as AsrProvider)
      : 'auto'
    const model = ASR_MODELS.some((item) => item.id === parsed.model)
      ? String(parsed.model)
      : 'auto'
    return { provider, model }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function setAsrPrefs(patch: Partial<AsrPrefs>): AsrPrefs {
  const next = { ...getAsrPrefs(), ...patch }
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next))
  } catch {
    /* 隐私模式写不了就算了 */
  }
  return next
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

function micErrorMessage(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return '需要麦克风权限才能语音输入'
  if (name === 'NotFoundError') return '没有找到可用的麦克风'
  if (name === 'NotReadableError') return '麦克风被其他应用占用，请关闭后重试'
  return `无法使用麦克风：${errorText(error)}`
}

/** 当前环境能否使用云端语音识别 */
export function canUseCloudSpeech(): boolean {
  if (!isSignedIn()) return false
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return false
  return Boolean(navigator.mediaDevices?.getUserMedia)
}

export interface CloudListenOptions {
  model?: string
  /** 识别出文字后回调（云端是整段返回，isFinal 恒为 true） */
  onResult: (text: string, isFinal: boolean) => void
  onError: (message: string) => void
  /** 录音结束（包括 90 秒自动结束），用于让调用方收起「正在听」状态 */
  onEnd?: () => void
}

export interface CloudRecorder {
  /** 停止录音并上传识别；返回的 Promise 在识别结束或失败后 resolve */
  stop: () => Promise<void>
  /** 取消录音并丢弃，不上传 */
  cancel: () => void
  readonly state: 'recording' | 'transcribing' | 'done'
}

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return ''
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ]
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? ''
}

/**
 * 开始云端语音录音。返回控制对象：stop() 停止并识别，cancel() 丢弃。
 * 注意：必须先获得麦克风权限，否则直接抛错，由调用方决定是否回退。
 */
export async function startCloudListening(options: CloudListenOptions): Promise<CloudRecorder> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持录音')
  }
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('当前环境不支持录音编码（MediaRecorder 不可用）')
  }

  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (error) {
    throw new Error(micErrorMessage(error))
  }

  const mimeType = pickMimeType()
  let recorder: MediaRecorder
  try {
    recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop())
    throw new Error(`录音启动失败：${errorText(error)}`)
  }

  const chunks: Blob[] = []
  let state: CloudRecorder['state'] = 'recording'
  let cancelled = false
  let stopPromise: Promise<void> | null = null
  let timer = 0

  const releaseStream = () => {
    try {
      stream.getTracks().forEach((track) => track.stop())
    } catch {
      /* 忽略 */
    }
  }

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data)
  }

  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve()
    recorder.onerror = () => resolve()
  })

  const finish = async () => {
    if (timer) window.clearTimeout(timer)
    timer = 0
    releaseStream()
    options.onEnd?.()
    if (cancelled) {
      state = 'done'
      return
    }
    const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' })
    if (blob.size === 0) {
      state = 'done'
      options.onError('没有录到声音，请再试一次')
      return
    }
    state = 'transcribing'
    try {
      const result = await transcribeAudio(blob, options.model || 'auto')
      const text = (result.text || '').trim()
      if (text) {
        options.onResult(text, true)
      } else {
        options.onError('没听清，请再试一次')
      }
    } catch (error) {
      const message = errorText(error)
      logVoiceError(`cloud: ${message}`)
      options.onError(message)
    } finally {
      state = 'done'
    }
  }

  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise
    stopPromise = (async () => {
      try {
        if (recorder.state !== 'inactive') recorder.stop()
      } catch {
        /* 已经停了 */
      }
      await stopped
      await finish()
    })()
    return stopPromise
  }

  const cancel = () => {
    if (state === 'done' || state === 'transcribing') return
    cancelled = true
    if (timer) window.clearTimeout(timer)
    timer = 0
    try {
      if (recorder.state !== 'inactive') recorder.stop()
    } catch {
      /* 忽略 */
    }
    releaseStream()
  }

  try {
    recorder.start()
  } catch (error) {
    releaseStream()
    throw new Error(`录音启动失败：${errorText(error)}`)
  }

  // 超过 90 秒自动结束并识别，避免一次录音过大
  timer = window.setTimeout(() => {
    if (state === 'recording') void stop()
  }, MAX_RECORD_MS)

  return {
    stop,
    cancel,
    get state() {
      return state
    },
  }
}
