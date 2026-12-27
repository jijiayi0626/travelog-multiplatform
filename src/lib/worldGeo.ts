import rawCountries from './worldGeo.json'
import type { PolyParts } from './geoPacks'
import { pointInPolyParts } from './geoPacks'

export interface WorldCountry {
  /** 中文名 */
  n: string
  /** ISO 3166-1 alpha-2 */
  c: string
  a3: string
  /** 中文大洲 */
  cont: string
  p: PolyParts
}

export const WORLD_COUNTRIES: WorldCountry[] = (rawCountries as WorldCountry[]).map((item) => ({
  ...item,
  cont: item.cont === 'Seven seas (open ocean)' ? '其他' : item.cont || '其他',
}))

const BY_CODE = new Map(WORLD_COUNTRIES.map((item) => [item.c, item]))

export function normalizeContinent(value: string): string {
  return value === 'Seven seas (open ocean)' ? '其他' : value || '其他'
}

/**
 * 国家代码归一：港澳台统一归入中国（CN），避免统计成多个国家。
 * 主权口径与地图展示保持一致。
 */
export function canonicalCountryCode(code?: string): string {
  const upper = String(code || '').trim().toUpperCase()
  if (upper === 'TW' || upper === 'HK' || upper === 'MO') return 'CN'
  return upper
}

export function countryInfoByCode(code?: string): WorldCountry | undefined {
  const canonical = canonicalCountryCode(code)
  if (!canonical) return undefined
  return BY_CODE.get(canonical)
}

export function countryNameFromCode(code?: string, fallback = ''): string {
  const info = countryInfoByCode(code)
  return info?.n || fallback || ''
}

/** 判断坐标属于哪个国家（用于境外足迹无 countryCode 时的兜底归属） */
export function locateWorldCountry(lng: number, lat: number): WorldCountry | undefined {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || (lng === 0 && lat === 0)) return undefined
  for (const country of WORLD_COUNTRIES) {
    if (pointInPolyParts(lng, lat, country.p)) return country
  }
  return undefined
}

/** 世界地图简单等距圆柱投影（纬度略微压缩，视觉更均衡） */
export const WORLD_WIDTH = 1000
export const WORLD_HEIGHT = 560

export function projectWorld(lng: number, lat: number): [number, number] {
  const x = ((lng + 180) / 360) * WORLD_WIDTH
  const clampedLat = Math.max(-58, Math.min(84, lat))
  const y = ((86 - clampedLat) / 150) * WORLD_HEIGHT
  return [x, y]
}
