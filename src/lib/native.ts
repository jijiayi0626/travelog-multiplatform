import { Capacitor, registerPlugin } from '@capacitor/core'
import { App as CapacitorApp } from '@capacitor/app'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'

/**
 * 原生容器（Android / iOS）内的能力封装。
 * 浏览器 / PWA 走 Web API，调用方用 isNative() 判断走哪条分支。
 *
 * 定位使用自研插件 SystemLocation：基于 Android 系统 LocationManager，
 * 不依赖 Google Play 服务，因此在华为鸿蒙 / 无 GMS 设备上同样可用。
 */

interface NativeLocationResult {
  latitude: number
  longitude: number
  accuracy?: number
  altitude?: number
  speed?: number
  bearing?: number
  timestamp?: number
  elapsedRealtimeMs?: number
  provider?: string
}

export interface GnssGroupStat {
  visible: number
  used: number
}

export interface GnssSnapshot {
  satelliteCount: number
  usedInFixCount: number
  groups: Record<'beidou' | 'gps' | 'galileo' | 'glonass' | 'qzss' | 'sbas' | 'navic' | 'other', GnssGroupStat>
  timestamp: number
}

export interface LocationDiagnostics {
  locationEnabled: boolean
  gpsEnabled: boolean
  networkEnabled: boolean
  fineGranted: boolean
  coarseGranted: boolean
  backgroundGranted: boolean
  geocoderPresent: boolean
  gnssSupported: boolean
  providers: string[]
  sdkInt: number
}

interface SystemLocationPlugin {
  requestPermission(): Promise<{ granted: boolean }>
  getCurrent(options?: { maxAgeMs?: number; timeoutMs?: number }): Promise<NativeLocationResult>
  watch(options?: { minTimeMs?: number; minDistanceM?: number }): Promise<{ watching: boolean }>
  clearWatch(): Promise<void>
  getDiagnostics(): Promise<LocationDiagnostics>
  startGnss(): Promise<{ listening: boolean }>
  stopGnss(): Promise<void>
  addListener(
    event: 'locationChange',
    listener: (data: NativeLocationResult) => void,
  ): Promise<{ remove: () => void }>
  addListener(event: 'gnssStatus', listener: (data: GnssSnapshot) => void): Promise<{ remove: () => void }>
}

const SystemLocation = registerPlugin<SystemLocationPlugin>('SystemLocation')

export function isNative(): boolean {
  return Capacitor.isNativePlatform()
}

/* ---------------- 返回键 ---------------- */

export function initNative(): void {
  if (!Capacitor.isNativePlatform()) return
  void CapacitorApp.addListener('backButton', ({ canGoBack }) => {
    if (canGoBack || window.history.length > 1) window.history.back()
    else void CapacitorApp.exitApp()
  })
}

/* ---------------- 定位 ---------------- */

export interface Fix {
  latitude: number
  longitude: number
  accuracy?: number
  altitude?: number
  speed?: number
  bearing?: number
  timestamp?: number
  elapsedRealtimeMs?: number
  provider?: string
}

function toFix(data: NativeLocationResult): Fix {
  return {
    latitude: data.latitude,
    longitude: data.longitude,
    accuracy: data.accuracy !== undefined && data.accuracy >= 0 ? data.accuracy : undefined,
    altitude: data.altitude,
    speed: data.speed,
    bearing: data.bearing,
    timestamp: data.timestamp,
    elapsedRealtimeMs: data.elapsedRealtimeMs,
    provider: data.provider,
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('定位超时')), ms)),
  ])
}

export async function requestLocationPermission(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return true
  try {
    const result = await SystemLocation.requestPermission()
    return Boolean(result.granted)
  } catch {
    return false
  }
}

export async function getBestFix(): Promise<Fix | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const result = await withTimeout(SystemLocation.getCurrent(), 16000)
    return toFix(result)
  } catch {
    return null
  }
}

/** 定位诊断页用：返回完整 Fix 信息（失败抛错，便于展示原因） */
export async function getDetailedFix(options?: { maxAgeMs?: number; timeoutMs?: number }): Promise<Fix> {
  if (Capacitor.isNativePlatform()) {
    const timeoutMs = options?.timeoutMs ?? 15000
    const result = await withTimeout(SystemLocation.getCurrent({ ...options, timeoutMs }), timeoutMs + 2000)
    return toFix(result)
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) throw new Error('当前环境不支持定位')
  return new Promise<Fix>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          altitude: pos.coords.altitude ?? undefined,
          speed: pos.coords.speed ?? undefined,
          timestamp: pos.timestamp,
        }),
      (err) => reject(new Error(err.message || '定位失败')),
      { enableHighAccuracy: true, timeout: options?.timeoutMs ?? 15000, maximumAge: options?.maxAgeMs ?? 0 },
    )
  })
}

export async function getCurrentFix(): Promise<Fix | null> {
  return getBestFix()
}

export async function getLocationDiagnostics(): Promise<LocationDiagnostics | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    return await SystemLocation.getDiagnostics()
  } catch {
    return null
  }
}

export async function startGnssWatch(onUpdate: (snapshot: GnssSnapshot) => void): Promise<() => void> {
  if (!Capacitor.isNativePlatform()) return () => {}
  let handle: { remove: () => void } | null = null
  try {
    handle = await SystemLocation.addListener('gnssStatus', onUpdate)
    await SystemLocation.startGnss()
  } catch {
    if (handle) handle.remove()
    return () => {}
  }
  return () => {
    if (handle) handle.remove()
    void SystemLocation.stopGnss().catch(() => {})
  }
}

interface WatchSubscriber {
  onFix: (fix: Fix) => void
  onError?: (message: string) => void
  minTimeMs: number
  minDistanceM: number
}

const watchSubscribers = new Map<string, WatchSubscriber>()
let watchSeq = 0
let sharedWatchHandle: { remove: () => void } | null = null

export async function watchNativeFix(
  onFix: (fix: Fix) => void,
  onError?: (message: string) => void,
  options?: { minTimeMs?: number; minDistanceM?: number },
): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) return null
  const id = `watch-${++watchSeq}`
  watchSubscribers.set(id, {
    onFix,
    onError,
    minTimeMs: options?.minTimeMs ?? 5000,
    minDistanceM: options?.minDistanceM ?? 10,
  })
  try {
    if (!sharedWatchHandle) {
      sharedWatchHandle = await SystemLocation.addListener('locationChange', (data) => {
        const fix = toFix(data)
        for (const sub of watchSubscribers.values()) sub.onFix(fix)
      })
    }
    const subs = Array.from(watchSubscribers.values())
    await SystemLocation.watch({
      minTimeMs: Math.min(...subs.map((s) => s.minTimeMs)),
      minDistanceM: Math.min(...subs.map((s) => s.minDistanceM)),
    })
    return id
  } catch (error) {
    watchSubscribers.delete(id)
    onError?.((error as Error).message || '定位失败')
    return null
  }
}

export async function clearNativeWatch(id: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  if (id) watchSubscribers.delete(id)
  else watchSubscribers.clear()
  if (watchSubscribers.size === 0) {
    try {
      await SystemLocation.clearWatch()
    } catch {
      /* 已停止时忽略 */
    }
    if (sharedWatchHandle) {
      try {
        sharedWatchHandle.remove()
      } catch {
        /* 忽略 */
      }
      sharedWatchHandle = null
    }
    return
  }
  try {
    const subs = Array.from(watchSubscribers.values())
    await SystemLocation.watch({
      minTimeMs: Math.min(...subs.map((s) => s.minTimeMs)),
      minDistanceM: Math.min(...subs.map((s) => s.minDistanceM)),
    })
  } catch {
    /* 忽略 */
  }
}

/* ---------------- 文件导出 ---------------- */

const SHARE_ERROR_KEY = 'travelog.lastShareError'

/** 串行化系统分享面板，避免连续点击时并发调用导致后续分享不弹出 */
let shareChain: Promise<void> = Promise.resolve()

function serializedShare<T>(task: () => Promise<T>): Promise<T> {
  const result = shareChain.then(task, task)
  shareChain = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

/** 每次分享使用唯一文件名，避免缓存文件被上一次分享占用或覆盖 */
function uniqueShareFilename(filename: string): string {
  const dot = filename.lastIndexOf('.')
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  if (dot > 0) return `${filename.slice(0, dot)}-${suffix}${filename.slice(dot)}`
  return `${filename}-${suffix}`
}

function recordShareError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  try {
    localStorage.setItem(SHARE_ERROR_KEY, message || '分享失败')
  } catch {
    /* 无 localStorage 时忽略 */
  }
}

/** 读取上一次原生分享失败的具体原因 */
export function getLastShareError(): string {
  try {
    return localStorage.getItem(SHARE_ERROR_KEY) ?? ''
  } catch {
    return ''
  }
}

/** 把 base64 文件写到缓存并打开系统分享面板（图片、PDF 等二进制文件） */
export async function shareBinaryFile(filename: string, base64: string): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  return serializedShare(async () => {
    try {
      const result = await Filesystem.writeFile({
        path: uniqueShareFilename(filename),
        data: base64,
        directory: Directory.Cache,
      })
      await Share.share({
        title: filename,
        url: result.uri,
        files: [result.uri],
        dialogTitle: '分享或保存文件',
      })
      return true
    } catch (error) {
      recordShareError(error)
      return false
    }
  })
}

export async function shareTextFile(filename: string, content: string): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  return serializedShare(async () => {
    try {
      const result = await Filesystem.writeFile({
        path: uniqueShareFilename(filename),
        data: content,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      })
      await Share.share({
        title: filename,
        text: `旅记备份 ${filename}`,
        url: result.uri,
        files: [result.uri],
        dialogTitle: '保存或分享备份',
      })
      return true
    } catch (error) {
      recordShareError(error)
      return false
    }
  })
}