export interface FootprintSettings {
  /** 时间轴展示开关：关闭后不展示历史时间轴列表 */
  timelineVisible: boolean
  /** 城市卡片封面样式 */
  coverStyle: 'photo' | 'stamp'
}

const SETTINGS_KEY = 'travelog.footprintSettings'
const GUIDE_KEY = 'travelog.footprintGuideSeen'

const DEFAULT_SETTINGS: FootprintSettings = {
  timelineVisible: true,
  coverStyle: 'photo',
}

export function getFootprintSettings(): FootprintSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    return raw ? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<FootprintSettings>) } : { ...DEFAULT_SETTINGS }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function setFootprintSettings(patch: Partial<FootprintSettings>): FootprintSettings {
  const next = { ...getFootprintSettings(), ...patch }
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
  } catch {
    /* 忽略 */
  }
  return next
}

export function hasSeenFootprintGuide(): boolean {
  try {
    return localStorage.getItem(GUIDE_KEY) === '1'
  } catch {
    return true
  }
}

export function markFootprintGuideSeen(): void {
  try {
    localStorage.setItem(GUIDE_KEY, '1')
  } catch {
    /* 忽略 */
  }
}

/** 城市自定义封面（存在 IndexedDB meta 表，避免 localStorage 5MB 上限） */
export function cityCoverKey(citySummaryKey: string): string {
  return `city-cover:${encodeURIComponent(citySummaryKey)}`
}
