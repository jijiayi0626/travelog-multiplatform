import { getOne, putOne } from './db'
import { activeServer, serverCandidates } from './cloud'
import { isNative } from './native'
import type { CityGeoMeta } from './geoCities'

export type Ring = Array<[number, number]>
/** 单个多边形：第一个环为外环，其余为内环（孔洞） */
export type PolygonRings = Ring[]
/** 一组多边形（MultiPolygon） */
export type PolyParts = PolygonRings[]

export interface TownShape {
  /** 街镇名 */
  n: string
  /** 所属区县名 */
  d: string
  /** 面积（平方公里） */
  a: number
  /** 代表点 [lng, lat]（WGS-84） */
  c?: [number, number]
  /** 边界多边形 */
  p: PolyParts
}

export interface DistrictShape {
  n: string
  p: PolyParts
}

export interface CityGeoPack {
  adcode: string
  name: string
  townCount: number
  districtCount: number
  towns: TownShape[]
  districts: DistrictShape[]
}

const memoryCache = new Map<string, CityGeoPack>()
const inflight = new Map<string, Promise<CityGeoPack | null>>()

function runtimeCandidates(key: string): string[] {
  const urls: string[] = []
  if (typeof window !== 'undefined' && !isNative() && window.location.protocol.startsWith('http')) {
    urls.push(`${window.location.origin}/runtime/${key}`)
  }
  const servers = serverCandidates()
  urls.push(...servers.map((server) => `${server}/runtime/${key}`))
  urls.push(`${activeServer()}/runtime/${key}`)
  return Array.from(new Set(urls))
}

/** 按需加载城市街镇边界包：内存 → IndexedDB 缓存 → R2（带备用域名回退） */
export async function loadCityGeoPack(adcode: string): Promise<CityGeoPack | null> {
  const cachedMem = memoryCache.get(adcode)
  if (cachedMem) return cachedMem
  const pending = inflight.get(adcode)
  if (pending) return pending

  const task = (async (): Promise<CityGeoPack | null> => {
    try {
      const local = await getOne<{ id: string; pack: CityGeoPack }>('geoCache', adcode)
      if (local?.pack && Array.isArray(local.pack.towns)) {
        memoryCache.set(adcode, local.pack)
        return local.pack
      }
    } catch {
      /* 缓存读取失败不阻塞网络加载 */
    }

    for (const url of runtimeCandidates(`geo/city/${adcode}.json`)) {
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 12000)
        const response = await fetch(url, { signal: controller.signal, cache: 'force-cache' })
        clearTimeout(timer)
        if (!response.ok) continue
        const pack = (await response.json()) as CityGeoPack
        if (!pack || !Array.isArray(pack.towns) || !Array.isArray(pack.districts)) continue
        memoryCache.set(adcode, pack)
        try {
          await putOne('geoCache', { id: adcode, pack })
        } catch {
          /* 存储空间不足时仅用内存缓存 */
        }
        return pack
      } catch {
        /* 换下一个源 */
      }
    }
    return null
  })()

  inflight.set(adcode, task)
  try {
    return await task
  } finally {
    inflight.delete(adcode)
  }
}

/* ---------------- 几何计算（WGS-84 经纬度直接运算） ---------------- */

export function pointInRing(lng: number, lat: number, ring: Ring): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0]
    const yi = ring[i][1]
    const xj = ring[j][0]
    const yj = ring[j][1]
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi) {
      inside = !inside
    }
  }
  return inside
}

export function pointInPolyParts(lng: number, lat: number, parts: PolyParts): boolean {
  for (const rings of parts) {
    if (!rings.length || rings[0].length < 3) continue
    if (!pointInRing(lng, lat, rings[0])) continue
    let inHole = false
    for (let k = 1; k < rings.length; k++) {
      if (pointInRing(lng, lat, rings[k])) {
        inHole = true
        break
      }
    }
    if (!inHole) return true
  }
  return false
}

export function findTownAt(pack: CityGeoPack, lng: number, lat: number): TownShape | undefined {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || (lng === 0 && lat === 0)) return undefined
  return pack.towns.find((town) => pointInPolyParts(lng, lat, town.p))
}

export function findDistrictAt(
  pack: CityGeoPack,
  lng: number,
  lat: number,
): DistrictShape | undefined {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || (lng === 0 && lat === 0)) return undefined
  return pack.districts.find((d) => pointInPolyParts(lng, lat, d.p))
}

/* ---------------- SVG 投影与路径 ---------------- */

export interface Projector {
  (lng: number, lat: number): [number, number]
  width: number
  height: number
  minLng: number
  maxLng: number
  minLat: number
  maxLat: number
}

export function createCityProjector(
  shapes: Array<{ p: PolyParts }>,
  width = 360,
  height = 320,
  padding = 16,
): Projector | null {
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const shape of shapes) {
    for (const rings of shape.p) {
      for (const ring of rings) {
        for (const [lng, lat] of ring) {
          if (lng < minLng) minLng = lng
          if (lng > maxLng) maxLng = lng
          if (lat < minLat) minLat = lat
          if (lat > maxLat) maxLat = lat
        }
      }
    }
  }
  if (!Number.isFinite(minLng) || maxLng <= minLng || maxLat <= minLat) return null
  const meanLat = ((minLat + maxLat) / 2) * (Math.PI / 180)
  const cosLat = Math.max(0.2, Math.cos(meanLat))
  const spanX = (maxLng - minLng) * cosLat
  const spanY = maxLat - minLat
  const scale = Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanY)
  const usedW = spanX * scale
  const usedH = spanY * scale
  const offsetX = (width - usedW) / 2
  const offsetY = (height - usedH) / 2

  const project = (lng: number, lat: number): [number, number] => [
    offsetX + (lng - minLng) * cosLat * scale,
    offsetY + (maxLat - lat) * scale,
  ]
  return Object.assign(project, {
    width,
    height,
    minLng,
    maxLng,
    minLat,
    maxLat,
  })
}

export function polyPartsToPath(parts: PolyParts, project: Projector): string {
  const chunks: string[] = []
  for (const rings of parts) {
    for (const ring of rings) {
      if (ring.length < 2) continue
      const [x0, y0] = project(ring[0][0], ring[0][1])
      chunks.push(`M${x0.toFixed(1)} ${y0.toFixed(1)}`)
      for (let i = 1; i < ring.length; i++) {
        const [x, y] = project(ring[i][0], ring[i][1])
        chunks.push(`L${x.toFixed(1)} ${y.toFixed(1)}`)
      }
      chunks.push('Z')
    }
  }
  return chunks.join('')
}

/** 足迹归属街镇：优先已加载的街镇多边形点测，其次已存 township 字段 */
export function matchTownForPoint(
  pack: CityGeoPack,
  lng: number,
  lat: number,
  savedTownship?: string,
): TownShape | undefined {
  const byPoly = findTownAt(pack, lng, lat)
  if (byPoly) return byPoly
  if (savedTownship) {
    return pack.towns.find((town) => town.n === savedTownship || town.n.startsWith(savedTownship))
  }
  return undefined
}

export type { CityGeoMeta }
