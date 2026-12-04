export type AIOrder = 'cloud-first' | 'local-first' | 'local-only'

export interface AIPrefs {
  /** 响应顺序：云端优先 → 本地兜底；本地优先；仅本地 */
  order: AIOrder
  /** 云端失败时是否自动使用本地规则 */
  localFallback: boolean
}

const KEY = 'travelog.aiPrefs'
const DEFAULT: AIPrefs = { order: 'cloud-first', localFallback: true }

export function getAIPrefs(): AIPrefs {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULT }
    const parsed = JSON.parse(raw) as Partial<AIPrefs>
    return {
      order:
        parsed.order === 'local-first' || parsed.order === 'local-only'
          ? parsed.order
          : 'cloud-first',
      localFallback: parsed.localFallback !== false,
    }
  } catch {
    return { ...DEFAULT }
  }
}

export function setAIPrefs(patch: Partial<AIPrefs>): AIPrefs {
  const next = { ...getAIPrefs(), ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* 隐私模式忽略 */
  }
  return next
}

/** 仅本地：不再请求云端 */
export function isLocalOnly(): boolean {
  return getAIPrefs().order === 'local-only'
}

/** 本地优先：先给出规则结果，不再等待云端 */
export function isLocalFirst(): boolean {
  return getAIPrefs().order === 'local-first'
}

export function orderLabel(order: AIOrder): string {
  if (order === 'local-first') return '本地优先'
  if (order === 'local-only') return '仅本地'
  return '云端优先'
}
