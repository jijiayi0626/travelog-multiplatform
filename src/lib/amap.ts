import { Capacitor } from '@capacitor/core'
import { wgs84ToGcj02 } from './coords'

/**
 * 高德地图跳转封装。
 *
 * 原生包：优先用 location.href 打开 androidamap:// scheme，直接拉起高德 App；
 * 鸿蒙 NEXT 兼容环境再尝试 amapuri://；都不行再回退 uri.amap.com 的 HTTPS 链接。
 * 网页端：直接用 HTTPS（callnative=1 让高德自己决定是否唤起 App）。
 *
 * 自定义 scheme 一律不使用 window.open，避免被浏览器当成普通链接接管。
 *
 * 超时取 2.5 秒：Android 打开自定义 scheme 时系统会弹出「选择打开方式」，
 * 需要用户手动点选，300ms 会在用户操作前就判定失败并回退网页，把弹框盖掉；
 * 2.5 秒足够完成选择，同时一旦页面隐藏 / 失焦 / pagehide 就立即判定成功并停止计时。
 */

const SRC = 'travelog'
const LAUNCH_TIMEOUT = 2500

function isNative(): boolean {
  return Capacitor.isNativePlatform()
}

function isHarmony(): boolean {
  if (typeof navigator === 'undefined') return false
  return /OpenHarmony|ArkWeb|HarmonyOS/i.test(navigator.userAgent)
}

function placeName(name: string): string {
  return encodeURIComponent(name.trim() || '目的地')
}

/** 高德 URI 的 coordinate=gaode 与 dev=0 均要求 GCJ-02：调用方传入 WGS-84，这里统一转换 */
function gcj(lat: number, lng: number): [number, number] {
  return wgs84ToGcj02(lng, lat).reverse() as [number, number]
}

/* ---------------- 跳转字符串 ---------------- */

/** 在地图上标注一个地点（HTTPS 回退链接），入参为 WGS-84 */
export function amapMarker(lat: number, lng: number, name: string): string {
  const [gLat, gLng] = gcj(lat, lng)
  return `https://uri.amap.com/marker?position=${gLng.toFixed(6)},${gLat.toFixed(6)}&name=${placeName(name)}&src=${SRC}&coordinate=gaode&callnative=1`
}

/** 以汽车模式导航到某个地点（HTTPS 回退链接），入参为 WGS-84 */
export function amapNav(lat: number, lng: number, name: string): string {
  const [gLat, gLng] = gcj(lat, lng)
  return `https://uri.amap.com/navigation?to=${gLng.toFixed(6)},${gLat.toFixed(6)},${placeName(name)}&mode=car&src=${SRC}&coordinate=gaode&callnative=1`
}

/** 用关键词搜索地点（适合只有文字、没有经纬度的地点） */
export function amapSearch(keyword: string): string {
  return `https://uri.amap.com/search?keyword=${placeName(keyword)}&src=${SRC}&callnative=1`
}

/* ---------------- scheme ---------------- */

function androidNavi(lat: number, lng: number, name: string): string {
  const [gLat, gLng] = gcj(lat, lng)
  return `androidamap://navi?sourceApplication=${SRC}&poiname=${placeName(name)}&lat=${gLat.toFixed(6)}&lon=${gLng.toFixed(6)}&dev=0&style=2`
}

function androidViewMap(lat: number, lng: number, name: string): string {
  const [gLat, gLng] = gcj(lat, lng)
  return `androidamap://viewMap?sourceApplication=${SRC}&poiname=${placeName(name)}&lat=${gLat.toFixed(6)}&lon=${gLng.toFixed(6)}&dev=0`
}

function harmonyNavi(lat: number, lng: number, name: string): string {
  const [gLat, gLng] = gcj(lat, lng)
  return `amapuri://navi?sourceApplication=${SRC}&poiname=${placeName(name)}&lat=${gLat.toFixed(6)}&lon=${gLng.toFixed(6)}&dev=0&style=2`
}

function harmonyViewMap(lat: number, lng: number, name: string): string {
  const [gLat, gLng] = gcj(lat, lng)
  return `amapuri://viewMap?sourceApplication=${SRC}&poiname=${placeName(name)}&lat=${gLat.toFixed(6)}&lon=${gLng.toFixed(6)}&dev=0`
}

function androidKeyword(keyword: string): string {
  return `androidamap://keywordNavi?sourceApplication=${SRC}&keyword=${placeName(keyword)}&style=2`
}

function harmonyKeyword(keyword: string): string {
  return `amapuri://keywordNavi?sourceApplication=${SRC}&keyword=${placeName(keyword)}&style=2`
}

/* ---------------- 打开逻辑 ---------------- */

/**
 * 用 location.href 打开自定义 scheme。
 *
 * 成功判定：页面进入后台（document.hidden）、窗口失焦（blur）或触发 pagehide，
 * 任一发生即视为已交给系统处理，立刻停止计时并返回 true，不再回退网页。
 * 只有 2.5 秒后页面仍然可见且未失焦，才判定失败，交给下一个 scheme。
 */
function launchScheme(url: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    let timer: number | undefined
    const finish = (opened: boolean) => {
      if (settled) return
      settled = true
      if (timer !== undefined) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pagehide', onPageHide)
      resolve(opened)
    }
    const onVisibility = () => {
      if (document.hidden) finish(true)
    }
    const onBlur = () => finish(true)
    const onPageHide = () => finish(true)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pagehide', onPageHide)
    timer = window.setTimeout(() => finish(false), LAUNCH_TIMEOUT)
    try {
      window.location.href = url
    } catch {
      finish(false)
    }
  })
}

function orderedSchemes(android: string, harmony: string): string[] {
  return isHarmony() ? [harmony, android] : [android, harmony]
}

/** 打开 HTTPS 链接：优先新开页；网页端被拦截时退回当前页，原生端不把 App 导航走。 */
function openWeb(url: string): void {
  let opened: Window | null = null
  try {
    opened = window.open(url, '_blank')
    if (opened) opened.opener = null
  } catch {
    opened = null
  }
  if (opened) return
  // Capacitor 会接管 window.open 并交给系统浏览器；这里再 location.href 会把 App 本身导航到网页
  if (isNative()) return
  try {
    window.location.href = url
  } catch {
    /* 最终回退也失败时保持静默，不向调用方抛错 */
  }
}

async function launch(schemes: string[], httpsUrl: string): Promise<void> {
  if (!isNative()) {
    openWeb(httpsUrl)
    return
  }
  for (const scheme of schemes) {
    if (await launchScheme(scheme)) return
  }
  openWeb(httpsUrl)
}

export function openAmapMarker(lat: number, lng: number, name: string): void {
  void launch(
    orderedSchemes(androidViewMap(lat, lng, name), harmonyViewMap(lat, lng, name)),
    amapMarker(lat, lng, name),
  )
}

export function openAmapNav(lat: number, lng: number, name: string): void {
  void launch(
    orderedSchemes(androidNavi(lat, lng, name), harmonyNavi(lat, lng, name)),
    amapNav(lat, lng, name),
  )
}

export function openAmapSearch(keyword: string): void {
  const trimmed = keyword.trim()
  if (!trimmed) return
  void launch(
    orderedSchemes(androidKeyword(trimmed), harmonyKeyword(trimmed)),
    amapSearch(trimmed),
  )
}

/* ---------------- 其他地图：地点页 ---------------- */

/** 百度地图地点页（不直接进入导航） */
export function openBaiduMarker(lat: number, lng: number, name: string): void {
  const [gLat, gLng] = gcj(lat, lng)
  const title = placeName(name)
  const https = `https://api.map.baidu.com/marker?location=${gLat.toFixed(6)},${gLng.toFixed(6)}&title=${title}&content=${title}&output=html&src=${SRC}`
  const scheme = `baidumap://map/marker?location=${gLat.toFixed(6)},${gLng.toFixed(6)}&title=${title}&content=${title}&coord_type=gcj02&src=${SRC}`
  void launch([scheme], https)
}

/** 腾讯地图地点页 */
export function openTencentMarker(lat: number, lng: number, name: string): void {
  const [gLat, gLng] = gcj(lat, lng)
  const title = placeName(name)
  const https = `https://apis.map.qq.com/uri/v1/marker?marker=coord:${gLat.toFixed(6)},${gLng.toFixed(6)};title:${title}&referer=${SRC}`
  const scheme = `qqmap://map/marker?marker=coord:${gLat.toFixed(6)},${gLng.toFixed(6)};title:${title};addr:${title}&referer=${SRC}`
  void launch([scheme], https)
}

/**
 * 系统地图：geo: 由 Android 弹出「选择打开方式」，装了什么地图就能选什么，
 * 不限于高德 / 华为，其他品牌与第三方地图也能接管。
 */
export function openSystemMap(lat: number, lng: number, name: string): void {
  const label = placeName(name)
  const geo = `geo:${lat},${lng}?q=${lat},${lng}(${label})`
  if (isNative()) {
    void launch([geo], amapMarker(lat, lng, name))
    return
  }
  openWeb(`https://uri.amap.com/marker?position=${lng},${lat}&name=${label}&src=${SRC}&coordinate=gaode&callnative=1`)
}
