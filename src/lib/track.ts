import { Capacitor, registerPlugin } from '@capacitor/core'
import type { Track, TrackMode, TrackPoint } from './types'
import { uid } from './utils'
import { saveTrack } from './repo'
import { reverseGeocode } from './cloud'
import { canonicalCountryCode } from './worldGeo'

export interface TrackRecorderNative {
  startTrack(options: { mode: string }): Promise<{ started: boolean }>
  pauseTrack(): Promise<{ paused: boolean }>
  resumeTrack(): Promise<{ resumed: boolean }>
  stopTrack(): Promise<{
    startedAt: number
    endedAt: number
    mode: string
    distanceMeters: number
    durationMs: number
    points: TrackPoint[]
  }>
  getActiveTrack(): Promise<{
    active: boolean
    paused: boolean
    mode: string
    startedAt: number
    durationMs: number
    distanceMeters: number
    pointCount: number
    lastFixAt: number
    points?: TrackPoint[]
  }>
}

const NativeTrack = registerPlugin<TrackRecorderNative>('TrackRecorder')

export const TRACK_MODE_LABEL: Record<TrackMode, string> = {
  walk: '徒步',
  run: '跑步',
  ride: '骑行',
  drive: '驾车',
}

export function isValidTrackMode(value: unknown): value is TrackMode {
  return value === 'walk' || value === 'run' || value === 'ride' || value === 'drive'
}

/* ---------------- 距离与几何计算 ---------------- */

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000
  const toRad = (v: number) => (v * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)))
}

export function computePathDistance(points: TrackPoint[]): number {
  let sum = 0
  for (let i = 1; i < points.length; i++) {
    sum += haversineMeters(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng)
  }
  return sum
}

function perpDistSq(p: TrackPoint, a: TrackPoint, b: TrackPoint): number {
  const x = p.lng
  const y = p.lat
  let x1 = a.lng
  let y1 = a.lat
  const x2 = b.lng
  const y2 = b.lat
  let dx = x2 - x1
  let dy = y2 - y1
  if (dx !== 0 || dy !== 0) {
    const t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)
    if (t > 1) {
      x1 = x2
      y1 = y2
    } else if (t > 0) {
      x1 += dx * t
      y1 += dy * t
    }
  }
  dx = x - x1
  dy = y - y1
  return dx * dx + dy * dy
}

function simplifySegment(pts: TrackPoint[], first: number, last: number, sqTol: number, keep: boolean[]): void {
  let maxDist = 0
  let index = -1
  for (let i = first + 1; i < last; i++) {
    const sq = perpDistSq(pts[i], pts[first], pts[last])
    if (sq > maxDist) {
      index = i
      maxDist = sq
    }
  }
  if (index > 0 && maxDist > sqTol) {
    keep[index] = true
    simplifySegment(pts, first, index, sqTol, keep)
    simplifySegment(pts, index, last, sqTol, keep)
  }
}

/** Douglas-Peucker 抽稀，并确保点数不超过 maxPoints（控制同步单行体积） */
export function simplifyTrackPoints(points: TrackPoint[], maxPoints = 2400): TrackPoint[] {
  const clean = points.filter(
    (p, idx) =>
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lng) &&
      (idx === 0 || Math.abs(p.lat - points[idx - 1].lat) > 1e-7 || Math.abs(p.lng - points[idx - 1].lng) > 1e-7),
  )
  if (clean.length <= maxPoints) return clean
  let tol = 0.00005
  let out: TrackPoint[] = clean
  for (let round = 0; round < 10; round++) {
    const keep = new Array<boolean>(clean.length).fill(false)
    keep[0] = true
    keep[clean.length - 1] = true
    simplifySegment(clean, 0, clean.length - 1, tol * tol, keep)
    out = clean.filter((_, i) => keep[i])
    if (out.length <= maxPoints) return out
    tol *= 2
  }
  const step = Math.ceil(out.length / maxPoints)
  return out.filter((_, i) => i % step === 0 || i === out.length - 1)
}

export function trackDurationMs(track: Pick<Track, 'startedAt' | 'endedAt' | 'durationMs'>): number {
  if (track.durationMs > 0) return track.durationMs
  return Math.max(0, track.endedAt - track.startedAt)
}

export function formatDuration(ms: number): string {
  const totalSec = Math.floor(Math.max(0, ms) / 1000)
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  if (h > 0) return `${h}小时${String(m).padStart(2, '0')}分`
  if (m > 0) return `${m}分${String(s).padStart(2, '0')}秒`
  return `${s}秒`
}

/** 轨迹缩略折线 SVG 点串（自动归一化到 viewBox） */
export function trackPolylinePoints(points: TrackPoint[], width = 120, height = 64, pad = 8): string {
  if (points.length < 2) return ''
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const p of points) {
    if (p.lng < minLng) minLng = p.lng
    if (p.lng > maxLng) maxLng = p.lng
    if (p.lat < minLat) minLat = p.lat
    if (p.lat > maxLat) maxLat = p.lat
  }
  const cosLat = Math.max(0.2, Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180))
  const spanX = Math.max(1e-5, (maxLng - minLng) * cosLat)
  const spanY = Math.max(1e-5, maxLat - minLat)
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY)
  const offX = (width - spanX * scale) / 2
  const offY = (height - spanY * scale) / 2
  return points
    .map((p) => `${(offX + (p.lng - minLng) * cosLat * scale).toFixed(1)},${(offY + (maxLat - p.lat) * scale).toFixed(1)}`)
    .join(' ')
}

/* ---------------- 记录状态机 ---------------- */

export interface LiveTrackState {
  active: boolean
  paused: boolean
  mode: TrackMode
  startedAt: number
  durationMs: number
  distanceMeters: number
  pointCount: number
  lastFixAt: number
  engine: 'native' | 'web' | null
}

const WEB_STATE_KEY = 'travelog.webActiveTrack'

let liveState: LiveTrackState = {
  active: false,
  paused: false,
  mode: 'walk',
  startedAt: 0,
  durationMs: 0,
  distanceMeters: 0,
  pointCount: 0,
  lastFixAt: 0,
  engine: null,
}

let webPoints: TrackPoint[] = []
let webWatchId: number | null = null
let webPauseStartedAt = 0
let webPausedAccum = 0

function emitLive(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('travelog:trackState', { detail: { ...liveState } }))
  }
}

export function subscribeLiveTrack(listener: (state: LiveTrackState) => void): () => void {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<LiveTrackState>).detail
    if (detail) listener({ ...detail })
  }
  window.addEventListener('travelog:trackState', handler)
  void refreshLiveTrack().then(listener)
  return () => window.removeEventListener('travelog:trackState', handler)
}

export async function refreshLiveTrack(): Promise<LiveTrackState> {
  if (Capacitor.isNativePlatform()) {
    try {
      const snap = await NativeTrack.getActiveTrack()
      if (snap && snap.active) {
        liveState = {
          active: true,
          paused: Boolean(snap.paused),
          mode: isValidTrackMode(snap.mode) ? snap.mode : 'walk',
          startedAt: snap.startedAt || Date.now(),
          durationMs: snap.durationMs || 0,
          distanceMeters: snap.distanceMeters || 0,
          pointCount: snap.pointCount || (snap.points?.length ?? 0),
          lastFixAt: snap.lastFixAt || 0,
          engine: 'native',
        }
        emitLive()
        return { ...liveState }
      }
      if (liveState.engine === 'native' && !snap?.active) {
        liveState = { ...liveState, active: false, paused: false, engine: null }
        emitLive()
      }
      return { ...liveState }
    } catch {
      return { ...liveState }
    }
  }

  // Web 端：恢复或刷新内存状态
  if (!liveState.active && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(WEB_STATE_KEY)
      if (raw) {
        const saved = JSON.parse(raw) as { mode: TrackMode; startedAt: number; points: TrackPoint[] }
        if (Array.isArray(saved.points) && saved.points.length > 0) {
          webPoints = saved.points
          webPausedAccum = Date.now() - saved.startedAt - 60_000
          webPauseStartedAt = Date.now()
          liveState = {
            active: true,
            paused: true,
            mode: isValidTrackMode(saved.mode) ? saved.mode : 'walk',
            startedAt: saved.startedAt,
            durationMs: Date.now() - saved.startedAt - webPausedAccum,
            distanceMeters: computePathDistance(webPoints),
            pointCount: webPoints.length,
            lastFixAt: webPoints[webPoints.length - 1]?.t || 0,
            engine: 'web',
          }
        }
      }
    } catch {
      /* 忽略 */
    }
  }
  if (liveState.active && liveState.engine === 'web') {
    const now = Date.now()
    liveState = {
      ...liveState,
      durationMs: Math.max(0, now - liveState.startedAt - webPausedAccum - (liveState.paused ? now - webPauseStartedAt : 0)),
    }
  }
  return { ...liveState }
}

export async function startTrackRecording(mode: TrackMode): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await NativeTrack.startTrack({ mode })
    liveState = {
      active: true,
      paused: false,
      mode,
      startedAt: Date.now(),
      durationMs: 0,
      distanceMeters: 0,
      pointCount: 0,
      lastFixAt: 0,
      engine: 'native',
    }
    emitLive()
    return
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('当前环境不支持定位，无法记录轨迹')
  }
  webPoints = []
  webPauseStartedAt = 0
  webPausedAccum = 0
  liveState = {
    active: true,
    paused: false,
    mode,
    startedAt: Date.now(),
    durationMs: 0,
    distanceMeters: 0,
    pointCount: 0,
    lastFixAt: 0,
    engine: 'web',
  }
  webWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (liveState.paused) return
      const pt: TrackPoint = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        t: pos.timestamp || Date.now(),
      }
      if (pos.coords.altitude != null) pt.alt = pos.coords.altitude
      if (pos.coords.speed != null) pt.speed = pos.coords.speed
      const prev = webPoints[webPoints.length - 1]
      if (prev && haversineMeters(prev.lat, prev.lng, pt.lat, pt.lng) < 4) return
      webPoints.push(pt)
      liveState = {
        ...liveState,
        pointCount: webPoints.length,
        distanceMeters: computePathDistance(webPoints),
        lastFixAt: pt.t,
      }
      emitLive()
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
  )
  try {
    localStorage.setItem(WEB_STATE_KEY, JSON.stringify({ mode, startedAt: liveState.startedAt, points: webPoints }))
  } catch {
    /* 忽略 */
  }
  emitLive()
}

export async function pauseTrackRecording(): Promise<void> {
  if (liveState.engine === 'native') {
    await NativeTrack.pauseTrack()
  } else if (liveState.active && !liveState.paused) {
    webPauseStartedAt = Date.now()
    liveState = { ...liveState, paused: true }
    emitLive()
  }
  await refreshLiveTrack()
}

export async function resumeTrackRecording(): Promise<void> {
  if (liveState.engine === 'native') {
    await NativeTrack.resumeTrack()
  } else if (liveState.active && liveState.paused) {
    webPausedAccum += Date.now() - webPauseStartedAt
    webPauseStartedAt = 0
    liveState = { ...liveState, paused: false }
    emitLive()
  }
  await refreshLiveTrack()
}

export interface SavedTrackMeta {
  name?: string
  tripId?: string
}

export async function stopTrackRecording(meta: SavedTrackMeta = {}): Promise<Track> {
  let points: TrackPoint[] = []
  let startedAt = Date.now()
  let endedAt = Date.now()
  let mode: TrackMode = liveState.mode
  let distanceMeters = 0
  let durationMs = 0

  if (Capacitor.isNativePlatform() || liveState.engine === 'native') {
    const res = await NativeTrack.stopTrack()
    points = (res.points || []).filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng))
    startedAt = res.startedAt || Date.now()
    endedAt = res.endedAt || Date.now()
    mode = isValidTrackMode(res.mode) ? res.mode : mode
    distanceMeters = res.distanceMeters || computePathDistance(points)
    durationMs = res.durationMs || Math.max(0, endedAt - startedAt)
  } else {
    if (webWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(webWatchId)
    }
    webWatchId = null
    points = webPoints.slice()
    startedAt = liveState.startedAt || Date.now()
    endedAt = Date.now()
    durationMs = Math.max(0, endedAt - startedAt - webPausedAccum - (liveState.paused && webPauseStartedAt ? endedAt - webPauseStartedAt : 0))
    distanceMeters = computePathDistance(points)
  }

  webPoints = []
  try {
    localStorage.removeItem(WEB_STATE_KEY)
  } catch {
    /* 忽略 */
  }
  liveState = { active: false, paused: false, mode, startedAt: 0, durationMs: 0, distanceMeters: 0, pointCount: 0, lastFixAt: 0, engine: null }
  emitLive()

  const simplified = simplifyTrackPoints(points, 2400)
  const now = Date.now()
  const dateLabel = new Date(startedAt).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
  const track: Track = {
    id: uid(),
    tripId: meta.tripId || '',
    name: meta.name?.trim() || `${dateLabel}${TRACK_MODE_LABEL[mode]}轨迹`,
    mode,
    source: 'record',
    startedAt,
    endedAt,
    distanceMeters: Math.round(distanceMeters),
    durationMs: Math.round(durationMs),
    points: simplified,
    createdAt: now,
    updatedAt: now,
  }

  // 起点名反查（超时 5 秒，失败不阻塞保存）
  if (simplified.length > 0) {
    try {
      const info = await reverseGeocode(simplified[0].lat, simplified[0].lng, 5000)
      track.startName = info.township || info.name || info.district || info.city || undefined
      const cc = canonicalCountryCode(info.countryCode)
      track.city = info.city || undefined
      track.country = info.country || undefined
      if (cc === 'TW' || cc === 'HK' || cc === 'MO') track.country = '中国'
    } catch {
      /* 起点名可留空 */
    }
  }
  if (simplified.length > 1) {
    try {
      const info = await reverseGeocode(simplified[simplified.length - 1].lat, simplified[simplified.length - 1].lng, 5000)
      track.endName = info.township || info.name || info.district || info.city || undefined
    } catch {
      /* 忽略 */
    }
  }
  return saveTrack(track)
}

/** 放弃当前记录（不保存） */
export async function discardTrackRecording(): Promise<void> {
  if (Capacitor.isNativePlatform() || liveState.engine === 'native') {
    try {
      await NativeTrack.stopTrack()
    } catch {
      /* 忽略 */
    }
  }
  if (webWatchId !== null && typeof navigator !== 'undefined') {
    navigator.geolocation.clearWatch(webWatchId)
    webWatchId = null
  }
  webPoints = []
  try {
    localStorage.removeItem(WEB_STATE_KEY)
  } catch {
    /* 忽略 */
  }
  liveState = { active: false, paused: false, mode: 'walk', startedAt: 0, durationMs: 0, distanceMeters: 0, pointCount: 0, lastFixAt: 0, engine: null }
  emitLive()
}

/* ---------------- GPX / KML 导入导出 ---------------- */

export function parseTrackXml(text: string, filename: string, lastModified = Date.now()): Omit<Track, 'id' | 'createdAt' | 'updatedAt'> {
  const cleanText = text.replace(/^\uFEFF/, '')
  const isKml = /\.kml$/i.test(filename) || /<kml[\s>]/i.test(cleanText)
  const doc = new DOMParser().parseFromString(cleanText, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('文件解析失败，请确认是有效的 GPX 或 KML 文件')
  }

  const points: TrackPoint[] = []
  let name = ''

  if (!isKml) {
    name =
      doc.querySelector('metadata > name')?.textContent?.trim() ||
      doc.querySelector('trk > name')?.textContent?.trim() ||
      ''
    const tag = doc.getElementsByTagName('trkpt').length > 0 ? 'trkpt' : doc.getElementsByTagName('rtept').length > 0 ? 'rtept' : 'wpt'
    for (const el of Array.from(doc.getElementsByTagName(tag))) {
      const lat = Number(el.getAttribute('lat'))
      const lng = Number(el.getAttribute('lon'))
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
      const t = Date.parse(el.querySelector('time')?.textContent || '') || 0
      const ele = Number(el.querySelector('ele')?.textContent)
      const p: TrackPoint = { lat, lng, t: t || 0 }
      if (Number.isFinite(ele)) p.alt = ele
      points.push(p)
    }
  } else {
    name = doc.querySelector('Document > name, name')?.textContent?.trim() || ''
    // 优先 gx:Track
    const gxTracks = Array.from(doc.getElementsByTagName('*')).filter((el) => el.localName === 'Track')
    if (gxTracks.length > 0) {
      const whens = Array.from(gxTracks[0].getElementsByTagName('*'))
        .filter((el) => el.localName === 'when')
        .map((el) => Date.parse(el.textContent || '') || 0)
      const coords = Array.from(gxTracks[0].getElementsByTagName('*'))
        .filter((el) => el.localName === 'coord')
        .flatMap((el) => (el.textContent || '').trim().split(/\s+/).map(Number))
      for (let i = 0; i < Math.floor(coords.length / 3); i++) {
        const lng = coords[i * 3]
        const lat = coords[i * 3 + 1]
        const alt = coords[i * 3 + 2]
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          const p: TrackPoint = { lat, lng, t: whens[i] || 0 }
          if (Number.isFinite(alt) && alt !== 0) p.alt = alt
          points.push(p)
        }
      }
    } else {
      const lineStrings = Array.from(doc.getElementsByTagName('*')).filter((el) => el.localName === 'LineString')
      for (const ls of lineStrings) {
        const coordEl = Array.from(ls.getElementsByTagName('*')).find((el) => el.localName === 'coordinates')
        if (!coordEl) continue
        for (const token of (coordEl.textContent || '').trim().split(/\s+/)) {
          const parts = token.split(',').map(Number)
          if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
            points.push({ lat: parts[1], lng: parts[0], t: 0, ...(Number.isFinite(parts[2]) ? { alt: parts[2] } : {}) })
          }
        }
      }
    }
  }

  // 过滤相邻完全重复点，补全时间戳
  const filtered: TrackPoint[] = []
  for (const p of points) {
    const prev = filtered[filtered.length - 1]
    if (prev && Math.abs(prev.lat - p.lat) < 1e-7 && Math.abs(prev.lng - p.lng) < 1e-7) continue
    filtered.push(p)
  }
  if (filtered.length < 2) {
    throw new Error('文件里没有足够的轨迹点（至少需要 2 个不同坐标点）')
  }

  const hasTimes = filtered.every((p) => p.t > 0) && filtered[filtered.length - 1].t > filtered[0].t
  const fallbackEnd = lastModified && Number.isFinite(lastModified) ? lastModified : Date.now()
  if (!hasTimes) {
    // 无时间戳时按约 12 km/h 估算时长并锚定到文件修改时间
    const estimatedSec = Math.max(60, (computePathDistance(filtered) / 3.3))
    const end = fallbackEnd
    const start = end - estimatedSec * 1000
    filtered.forEach((p, i) => {
      p.t = Math.round(start + ((end - start) * i) / (filtered.length - 1))
    })
  }

  const simplified = simplifyTrackPoints(filtered, 2400)
  const startedAt = simplified[0].t
  const endedAt = simplified[simplified.length - 1].t
  const distanceMeters = Math.round(computePathDistance(simplified))
  const avgSpeedMs = distanceMeters / Math.max(1, (endedAt - startedAt) / 1000)
  const mode: TrackMode = avgSpeedMs > 10 ? 'drive' : avgSpeedMs > 4.5 ? 'ride' : avgSpeedMs > 2.2 ? 'run' : 'walk'

  return {
    tripId: '',
    name: name || filename.replace(/\.[^.]+$/, '') || '导入轨迹',
    mode,
    source: isKml ? 'kml' : 'gpx',
    startedAt,
    endedAt,
    distanceMeters,
    durationMs: Math.max(0, endedAt - startedAt),
    points: simplified,
  }
}

export async function importTrackFile(file: File): Promise<Track> {
  const text = await file.text()
  const draft = parseTrackXml(text, file.name, file.lastModified)
  const now = Date.now()
  return saveTrack({ ...draft, id: uid(), createdAt: now, updatedAt: now })
}

export function buildTrackGpx(track: Track): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const trkpts = track.points
    .map((p) => {
      const ele = p.alt !== undefined ? `\n        <ele>${p.alt.toFixed(1)}</ele>` : ''
      const time = p.t ? `\n        <time>${new Date(p.t).toISOString()}</time>` : ''
      return `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lng.toFixed(6)}">${ele}${time}\n      </trkpt>`
    })
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Travelog" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${esc(track.name)}</name>
    <time>${new Date(track.startedAt).toISOString()}</time>
  </metadata>
  <trk>
    <name>${esc(track.name)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`
}
