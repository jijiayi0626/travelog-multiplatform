import type { Footprint } from './types'
import { CHINA_CITIES } from './chinaCities'
import { provinceOfFootprint, locateCityOf } from './province'
import {
  canonicalCountryCode,
  countryInfoByCode,
  countryNameFromCode,
  locateWorldCountry,
} from './worldGeo'

export function normalizeCityKey(name: string): string {
  return String(name || '')
    .trim()
    .replace(/(特别行政区|自治州|地区|市|盟)$/g, '')
}

/** 对齐到本地城市库的规范名称（如「成都」→「成都市」），找不到库内城市时保留原名 */
export function canonicalCityName(raw: string, fallback = ''): string {
  const name = String(raw || '').trim()
  if (!name) return fallback
  const key = normalizeCityKey(name)
  if (!key) return fallback
  const hit = CHINA_CITIES.find(
    (item) =>
      item.name === name ||
      item.short === name ||
      (key.length >= 2 && normalizeCityKey(item.name) === key),
  )
  return hit ? hit.name : name
}

export function isOverseasFootprint(item: Footprint): boolean {
  const code = canonicalCountryCode(item.countryCode)
  if (code) return code !== 'CN'
  const country = String(item.country || '').trim()
  if (country && country !== '中国' && country !== 'China' && country !== '中国大陆') {
    // 港澳台中文名同样归入国内
    if (!/香港|澳门|台湾/.test(country)) return true
  }
  return false
}

export interface CountryAttribution {
  code: string
  name: string
  continent: string
}

/** 统一国家归属：优先国家代码 → 国内省份/坐标 → 世界多边形点测 */
export function countryOfFootprint(item: Footprint): CountryAttribution {
  const code = canonicalCountryCode(item.countryCode)
  if (code) {
    const info = countryInfoByCode(code)
    if (info) return { code: info.c, name: info.n, continent: info.cont }
  }

  if (!isOverseasFootprint(item)) {
    const prov = provinceOfFootprint(item)
    if (prov || item.city || item.province) {
      return { code: 'CN', name: '中国', continent: '亚洲' }
    }
  }

  const located = locateWorldCountry(item.longitude, item.latitude)
  if (located) {
    return {
      code: canonicalCountryCode(located.c),
      name: located.n,
      continent: located.cont,
    }
  }
  const rawCountry = (item.country || '').trim()
  if (rawCountry === 'China' || rawCountry === '中国') {
    return { code: 'CN', name: '中国', continent: '亚洲' }
  }
  return {
    code: code || '',
    name: rawCountry || (code ? countryNameFromCode(code) : '') || '未标注地区',
    continent: '',
  }
}

export interface CitySummary {
  /** 聚合键：国内为规范城市全名，国外为「国家代码:城市名」 */
  key: string
  city: string
  countryCode: string
  countryName: string
  continent: string
  province: string
  firstVisitedAt: number
  lastVisitedAt: number
  count: number
  places: Footprint[]
  coverMomentId?: string
  /** 封面图片地址（来自 Moment 首图或自定义封面） */
  coverImage?: string
}

export function citySummaryKey(item: Footprint): string {
  const country = countryOfFootprint(item)
  const located = locateCityOf(item, provinceOfFootprint(item)?.short)
  const rawCity =
    (item.city || '').trim() ||
    located?.city?.name ||
    (country.code === 'CN' ? '' : (item.placeName || '').trim()) ||
    item.district ||
    ''
  const canonical = country.code === 'CN' ? canonicalCityName(rawCity, rawCity) : rawCity
  const label = canonical || (country.code === 'CN' ? '未知城市' : item.placeName || '未知地点')
  return `${country.code}:${label}`
}

export function summarizeCities(footprints: Footprint[]): CitySummary[] {
  const map = new Map<string, CitySummary>()
  for (const item of footprints) {
    const country = countryOfFootprint(item)
    const prov = provinceOfFootprint(item)?.short || item.province || ''
    const located = country.code === 'CN' ? locateCityOf(item, prov) : undefined
    const rawCity =
      (item.city || '').trim() ||
      located?.city?.name ||
      item.district ||
      (item.placeName || '').trim()
    const label =
      country.code === 'CN' ? canonicalCityName(rawCity, rawCity) || '未知城市' : rawCity || '未知地点'
    const key = `${country.code}:${label}`
    let entry = map.get(key)
    if (!entry) {
      entry = {
        key,
        city: label,
        countryCode: country.code,
        countryName: country.name,
        continent: country.continent,
        province: prov,
        firstVisitedAt: item.visitedAt,
        lastVisitedAt: item.visitedAt,
        count: 0,
        places: [],
      }
      map.set(key, entry)
    }
    entry.count += 1
    entry.places.push(item)
    entry.firstVisitedAt = Math.min(entry.firstVisitedAt, item.visitedAt)
    entry.lastVisitedAt = Math.max(entry.lastVisitedAt, item.visitedAt)
    if (!entry.province && prov) entry.province = prov
  }
  return Array.from(map.values())
    .map((entry) => ({
      ...entry,
      places: entry.places.sort((a, b) => b.visitedAt - a.visitedAt),
    }))
    .sort((a, b) => b.count - a.count || b.lastVisitedAt - a.lastVisitedAt)
}

export interface CountrySummary {
  code: string
  name: string
  continent: string
  count: number
  cityCount: number
  provinceCount: number
  firstVisitedAt: number
  lastVisitedAt: number
  cities: CitySummary[]
  places: Footprint[]
}

export function summarizeCountries(footprints: Footprint[]): CountrySummary[] {
  const cities = summarizeCities(footprints)
  const map = new Map<string, CountrySummary>()
  for (const city of cities) {
    const code = city.countryCode || `NAME:${city.countryName}`
    let entry = map.get(code)
    if (!entry) {
      entry = {
        code,
        name: city.countryName,
        continent: city.continent,
        count: 0,
        cityCount: 0,
        provinceCount: 0,
        firstVisitedAt: city.firstVisitedAt,
        lastVisitedAt: city.lastVisitedAt,
        cities: [],
        places: [],
      }
      map.set(code, entry)
    }
    entry.cities.push(city)
    entry.cityCount += 1
    entry.count += city.count
    entry.places.push(...city.places)
    entry.firstVisitedAt = Math.min(entry.firstVisitedAt, city.firstVisitedAt)
    entry.lastVisitedAt = Math.max(entry.lastVisitedAt, city.lastVisitedAt)
    if (!entry.continent && city.continent) entry.continent = city.continent
  }
  for (const entry of map.values()) {
    const provs = new Set<string>()
    for (const fp of entry.places) {
      const p = provinceOfFootprint(fp)?.short || fp.province || ''
      if (entry.code === 'CN' && p) provs.add(p)
    }
    entry.provinceCount = provs.size
    entry.cities.sort((a, b) => a.firstVisitedAt - b.firstVisitedAt)
    entry.places.sort((a, b) => b.visitedAt - a.visitedAt)
  }
  return Array.from(map.values()).sort((a, b) => b.firstVisitedAt - a.firstVisitedAt)
}
