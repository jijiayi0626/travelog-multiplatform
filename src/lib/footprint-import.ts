import type { Footprint } from './types'
import { readFileDate, readFileGps } from './exif'
import { reverseGeocode, type ReverseGeoResult } from './cloud'
import { listFootprints, saveFootprint } from './repo'
import { distanceMeters } from './autocheckin'
import { canonicalCityName } from './footprint-stats'
import { canonicalCountryCode, countryInfoByCode, locateWorldCountry } from './worldGeo'
import { locateCity } from './chinaCities'
import { locateProvince } from './province'

export interface PhotoImportResult {
  imported: number
  skippedNoGps: number
  skippedDuplicate: number
  failed: number
}

interface Candidate {
  file: File
  lat: number
  lng: number
  takenAt: number
  placeName: string
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || '照片地点'
}

/** 并发上限执行器，避免批量照片反查触发服务端限流 */
async function runPool<T, R>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

async function safeReverse(lat: number, lng: number): Promise<ReverseGeoResult | null> {
  try {
    return await reverseGeocode(lat, lng, 5000)
  } catch {
    return null
  }
}

/** 从照片批量导入足迹：使用 EXIF 拍摄日期、反查补全归属、同日近距去重 */
export async function importFootprintsFromPhotos(
  files: File[],
  onProgress?: (done: number, total: number) => void,
): Promise<PhotoImportResult> {
  const result: PhotoImportResult = { imported: 0, skippedNoGps: 0, skippedDuplicate: 0, failed: 0 }
  const existing = await listFootprints()
  const candidates: Candidate[] = []
  let processed = 0

  await runPool(files, 4, async (file) => {
    try {
      const gps = await readFileGps(file)
      if (!gps || (gps.latitude === 0 && gps.longitude === 0)) {
        result.skippedNoGps++
      } else {
        const date = await readFileDate(file)
        const takenAt = date && date > 0 ? date : file.lastModified || Date.now()
        candidates.push({
          file,
          lat: gps.latitude,
          lng: gps.longitude,
          takenAt,
          placeName: baseName(file.name),
        })
      }
    } catch {
      result.failed++
    } finally {
      processed++
      onProgress?.(processed, files.length)
    }
  })

  candidates.sort((a, b) => a.takenAt - b.takenAt)
  const deduped: Candidate[] = []
  for (const c of candidates) {
    const dupLocal = deduped.some(
      (other) =>
        Math.abs(other.takenAt - c.takenAt) < 20 * 60 * 1000 &&
        distanceMeters(other.lat, other.lng, c.lat, c.lng) < 300,
    )
    const dupExisting = existing.some(
      (fp) =>
        fp.latitude !== 0 &&
        Math.abs(fp.visitedAt - c.takenAt) < 20 * 60 * 1000 &&
        distanceMeters(fp.latitude, fp.longitude, c.lat, c.lng) < 300,
    )
    if (dupLocal || dupExisting) result.skippedDuplicate++
    else deduped.push(c)
  }

  // 反查并发 2，单张 5 秒超时；失败时用本地几何归属兜底，保证足迹可导入
  const geos = await runPool(deduped, 2, (c) => safeReverse(c.lat, c.lng))

  for (let i = 0; i < deduped.length; i++) {
    const c = deduped[i]
    const info = geos[i]
    try {
      const countryCode = canonicalCountryCode(info?.countryCode)
      const provinceHit = locateProvince(c.lat, c.lng)
      const provShort = provinceHit?.short || ''
      let country = info?.country || ''
      let code = countryCode || (provinceHit ? 'CN' : '')
      if (!code) {
        const wc = locateWorldCountry(c.lng, c.lat)
        if (wc) {
          code = canonicalCountryCode(wc.c)
          country = wc.n
        }
      }
      if (code === 'CN') country = country || '中国'
      const countryMeta = countryInfoByCode(code)
      if (countryMeta) country = countryMeta.n || country
      const localHit = !code || code === 'CN' ? locateCity(c.lat, c.lng, provShort || undefined) : undefined
      const city = info?.city
        ? code === 'CN' || !code
          ? canonicalCityName(info.city, localHit?.city.name || info.city)
          : info.city
        : localHit?.city.name || (code === 'CN' ? '' : baseName(c.file.name))
      const district = info?.district || localHit?.district?.name || ''
      const township = info?.township || ''
      const placeName =
        (township && township !== district ? township : '') ||
        (info?.name && info.name !== city ? info.name : '') ||
        district ||
        city ||
        c.placeName
      const now = Date.now()
      const row: Footprint = {
        id: '',
        tripId: '',
        placeName,
        city,
        latitude: c.lat,
        longitude: c.lng,
        note: `从照片导入：${c.file.name}`,
        visitedAt: c.takenAt,
        createdAt: now,
        country: country || undefined,
        countryCode: code || undefined,
        province: info?.province || (provShort ? provinceName(provShort) : undefined),
        district: district || undefined,
        township: township || undefined,
        source: 'photo',
      }
      await saveFootprint(row)
      existing.push({ ...row, id: `local-${i}`, createdAt: now })
      result.imported++
    } catch {
      result.failed++
    }
    onProgress?.(processed, files.length)
  }
  return result
}

function provinceName(short: string): string {
  if (['北京', '天津', '上海', '重庆'].includes(short)) return `${short}市`
  if (short === '香港' || short === '澳门') return `${short}特别行政区`
  if (short === '台湾') return '台湾省'
  if (['内蒙古', '广西', '西藏', '宁夏', '新疆'].includes(short)) {
    return { 内蒙古: '内蒙古自治区', 广西: '广西壮族自治区', 西藏: '西藏自治区', 宁夏: '宁夏回族自治区', 新疆: '新疆维吾尔自治区' }[short] || short
  }
  return `${short}省`
}
