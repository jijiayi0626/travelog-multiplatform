import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowSquareOut,
  CheckCircle,
  Copy,
  Crosshair,
  Info,
  MapPin,
  MapTrifold,
  NavigationArrow,
  Planet,
  Radio,
  ShieldCheck,
  Warning,
} from '@phosphor-icons/react'
import {
  getDetailedFix,
  getLocationDiagnostics,
  isNative,
  requestLocationPermission,
  startGnssWatch,
  type Fix,
  type GnssGroupStat,
  type GnssSnapshot,
  type LocationDiagnostics,
} from '../lib/native'
import { reverseGeocode, type ReverseGeoResult } from '../lib/cloud'
import { wgs84ToGcj02 } from '../lib/coords'
import { findCityGeo } from '../lib/geoCities'
import { locateCity } from '../lib/chinaCities'
import {
  createCityProjector,
  findDistrictAt,
  loadCityGeoPack,
  matchTownForPoint,
  polyPartsToPath,
  type CityGeoPack,
} from '../lib/geoPacks'
import { openAmapMarker, openAmapNav } from '../lib/amap'
import { useNav, useToast } from '../lib/app-context'
import { IconButton, Sheet } from '../components/ui'
import { cn } from '../lib/cn'

const CONSTELLATIONS: Array<{ key: keyof GnssSnapshot['groups']; name: string; region: string; color: string; bg: string }> = [
  { key: 'beidou', name: '北斗', region: '中国', color: '#b4432f', bg: 'rgba(180,67,47,0.10)' },
  { key: 'gps', name: 'GPS', region: '美国', color: '#2f6eb4', bg: 'rgba(47,110,180,0.10)' },
  { key: 'galileo', name: 'Galileo', region: '欧盟', color: '#b8742a', bg: 'rgba(184,116,42,0.11)' },
  { key: 'glonass', name: 'GLONASS', region: '俄罗斯', color: '#3b8b62', bg: 'rgba(59,139,98,0.10)' },
  { key: 'qzss', name: 'QZSS', region: '日本', color: '#7651a8', bg: 'rgba(118,81,168,0.10)' },
  { key: 'sbas', name: 'SBAS', region: '增强', color: '#b34e7c', bg: 'rgba(179,78,124,0.10)' },
  { key: 'navic', name: 'NavIC', region: '印度', color: '#8a6a2f', bg: 'rgba(138,106,47,0.10)' },
]

function formatDeg(value: number, pos: string, neg: string): string {
  return `${Math.abs(value).toFixed(6)}° ${value >= 0 ? pos : neg}`
}

function accuracyTone(acc?: number): { color: string; label: string } {
  if (acc === undefined) return { color: 'text-ink-3', label: '未上报' }
  if (acc <= 10) return { color: 'text-emerald-600', label: '极好' }
  if (acc <= 30) return { color: 'text-teal-600', label: '良好' }
  if (acc <= 100) return { color: 'text-amber-600', label: '一般' }
  return { color: 'text-rose-600', label: '较差' }
}

function InfoRow({ label, value, hint, valueClass }: { label: string; value: string; hint?: string; valueClass?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <span className="shrink-0 text-body-sm text-ink-2">{label}</span>
      <div className="min-w-0 text-right">
        <p className={cn('break-words text-body-sm font-medium text-ink', valueClass)}>{value}</p>
        {hint ? <p className="mt-0.5 text-caption text-ink-3">{hint}</p> : null}
      </div>
    </div>
  )
}

export function PositionFixPage() {
  const nav = useNav()
  const toast = useToast()
  const native = isNative()

  const [diag, setDiag] = useState<LocationDiagnostics | null>(null)
  const [gnss, setGnss] = useState<GnssSnapshot | null>(null)
  const [gnssActive, setGnssActive] = useState(false)
  const [webPerm, setWebPerm] = useState<string>('prompt')

  const [fix, setFix] = useState<Fix | null>(null)
  const [geo, setGeo] = useState<ReverseGeoResult | null>(null)
  const [localTown, setLocalTown] = useState<string>('')
  const [localDistrict, setLocalDistrict] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [geoLoading, setGeoLoading] = useState(false)

  const [mapOpen, setMapOpen] = useState(false)
  const [pack, setPack] = useState<CityGeoPack | null>(null)
  const packCacheRef = useRef<Map<string, CityGeoPack | null>>(new Map())

  useEffect(() => {
    let disposed = false
    void getLocationDiagnostics().then((d) => {
      if (!disposed) setDiag(d)
    })
    if (!native && typeof navigator !== 'undefined' && navigator.permissions) {
      navigator.permissions
        .query({ name: 'geolocation' as PermissionName })
        .then((status) => {
          if (!disposed) setWebPerm(status.state)
          status.onchange = () => setWebPerm(status.state)
        })
        .catch(() => {})
    }
    let stopGnss: (() => void) | null = null
    void startGnssWatch((snap) => {
      if (!disposed) {
        setGnss(snap)
        setGnssActive(true)
      }
    }).then((stop) => {
      if (disposed) stop()
      else stopGnss = stop
    })
    return () => {
      disposed = true
      if (stopGnss) stopGnss()
    }
  }, [native])

  const runFix = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      if (native) {
        const ok = await requestLocationPermission()
        if (!ok) {
          setError('未授予定位权限，请在系统设置中允许旅记访问位置信息')
          return
        }
        const d = await getLocationDiagnostics()
        setDiag(d)
      }
      const result = await getDetailedFix({ maxAgeMs: 30_000, timeoutMs: 15_000 })
      setFix(result)
      setGeo(null)
      setLocalTown('')
      setLocalDistrict('')
      // 异步反查与本地街镇包匹配，互不阻塞
      setGeoLoading(true)
      const matchLocal = (async () => {
        const dHit = findCityGeoForPoint(result)
        if (!dHit) return null
        let loaded = packCacheRef.current.get(dHit.adcode) ?? null
        if (!packCacheRef.current.has(dHit.adcode)) {
          loaded = await loadCityGeoPack(dHit.adcode)
          packCacheRef.current.set(dHit.adcode, loaded)
        }
        if (loaded) setPack(loaded)
        return loaded
      })()
      const reverseTask = reverseGeocode(result.latitude, result.longitude, 8000).catch(() => null)
      const [loadedPack, info] = await Promise.all([matchLocal, reverseTask])
      if (loadedPack) {
        const town = matchTownForPoint(loadedPack, result.longitude, result.latitude, info?.township)
        const dist = findDistrictAt(loadedPack, result.longitude, result.latitude)
        if (town) setLocalTown(town.n)
        if (dist) setLocalDistrict(dist.n)
      }
      if (info) setGeo(info)
      setGeoLoading(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '定位失败，请确认系统定位已开启')
      setGeoLoading(false)
    } finally {
      setLoading(false)
    }
  }, [native])

  // 进入页面自动做一次单次定位（不做持续追踪）
  useEffect(() => {
    void runFix()
  }, [runFix])

  const gcj = useMemo(() => (fix ? wgs84ToGcj02(fix.longitude, fix.latitude) : null), [fix])
  const townshipText = localTown || geo?.township || ''
  const districtText = localDistrict || geo?.district || ''
  const accTone = accuracyTone(fix?.accuracy)

  const copyText = (text: string, tip: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => toast(tip),
      () => toast('复制失败，请长按文本复制'),
    )
  }

  const mapShapes = useMemo(() => {
    if (!pack || !fix) return null
    const projector = createCityProjector(pack.districts.length ? pack.districts : pack.towns, 360, 300, 18)
    if (!projector) return null
    const [px, py] = projector(fix.longitude, fix.latitude)
    return { projector, px, py }
  }, [pack, fix])

  return (
    <div className="mx-auto w-full max-w-[860px] space-y-4 pb-10">
      <div className="flex items-center justify-between gap-2.5 pt-3">
        <div className="flex items-center gap-2.5">
          <IconButton label="返回" onClick={() => nav.back()}>
            <ArrowLeft size={18} />
          </IconButton>
          <span className="text-note text-ink-3">
            诊断工具 / <span className="text-ink-2">定位与位置</span>
          </span>
        </div>
        <IconButton label="地图预览" onClick={() => setMapOpen(true)}>
          <MapTrifold size={19} />
        </IconButton>
      </div>

      <header className="page-head">
        <div>
          <p className="page-kicker">Position fix</p>
          <h1 className="page-title mt-1">定位与位置</h1>
        </div>
        <button
          type="button"
          className="btn-ghost h-9 px-3 text-note"
          onClick={() => {
            if (fix) copyText(`${fix.longitude.toFixed(6)}, ${fix.latitude.toFixed(6)}`, '已复制经纬度')
          }}
          disabled={!fix}
        >
          <Copy size={15} /> 复制坐标
        </button>
      </header>

      {/* 顶部提示横幅 */}
      <div className="panel flex flex-wrap items-center justify-between gap-3 border-accent/20 bg-accent-soft/40 px-4 py-3">
        <div className="flex items-center gap-2.5 text-note text-ink-2">
          <ShieldCheck size={20} className="shrink-0 text-accent" />
          <div>
            <p className="font-medium text-ink">仅申请一次定位，不后台持续追踪</p>
            <p className="mt-0.5 text-caption text-ink-3">
              数据只在本页内存展示，不写磁盘、不上传服务器；离开页面即停止读取
            </p>
          </div>
        </div>
        <button type="button" className="btn-primary h-9 px-4 text-note" onClick={() => void runFix()} disabled={loading}>
          <Crosshair size={16} className={loading ? 'animate-spin' : ''} />
          {loading ? '定位中…' : '刷新定位'}
        </button>
      </div>

      {error ? (
        <div className="card flex items-start gap-2.5 border-rose-200 bg-rose-50/60 p-4 text-note text-rose-700">
          <Warning size={20} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-medium">定位未完成</p>
            <p className="mt-1 text-body-sm leading-6">{error}</p>
          </div>
        </div>
      ) : null}

      {/* 卫星定位 */}
      <section className="card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Planet size={19} className="text-accent" />
            <h2 className="text-body-lg font-semibold text-ink">卫星定位</h2>
          </div>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-caption',
              gnssActive ? 'bg-emerald-50 text-emerald-700' : 'bg-paper-2 text-ink-3',
            )}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', gnssActive ? 'bg-emerald-500' : 'bg-ink-3')} />
            {gnssActive ? '实时更新' : native ? '等待卫星数据' : '网页端不提供'}
          </span>
        </div>

        <div className="mt-4 flex items-end gap-6">
          <div>
            <p className="text-4xl font-semibold tabular-nums tracking-tight text-ink">
              {gnss ? gnss.satelliteCount : '—'}
            </p>
            <p className="mt-1 text-caption text-ink-3">可见卫星（颗）</p>
          </div>
          <div>
            <p className="text-4xl font-semibold tabular-nums tracking-tight text-accent">
              {gnss ? gnss.usedInFixCount : '—'}
            </p>
            <p className="mt-1 text-caption text-ink-3">参与定位</p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {CONSTELLATIONS.map((c) => {
            const stat: GnssGroupStat | undefined = gnss?.groups?.[c.key]
            return (
              <span
                key={c.key}
                className="inline-flex items-center gap-1.5 rounded-full border border-line/60 px-2.5 py-1.5 text-caption"
                style={{ backgroundColor: c.bg, color: c.color }}
              >
                <span className="font-semibold">{c.name}</span>
                <span className="opacity-75">· {c.region}</span>
                <span className="ml-0.5 font-semibold tabular-nums">
                  {stat ? `${stat.used}/${stat.visible}` : '—'}
                </span>
              </span>
            )
          })}
          {gnss && gnss.groups?.other && gnss.groups.other.visible > 0 ? (
            <span className="chip py-1 text-caption">其他 {gnss.groups.other.used}/{gnss.groups.other.visible}</span>
          ) : null}
        </div>
        <p className="mt-3 text-caption leading-5 text-ink-3">
          格式为「参与定位 / 可见星数」。GNSS 状态来自系统回调；部分机型只在系统定位请求活跃时才上报卫星列表，点击「刷新定位」可唤醒芯片刷新。
        </p>
      </section>

      {/* 定位服务 */}
      <section className="card px-4 py-3.5">
        <div className="mb-1 flex items-center gap-2">
          <Radio size={19} className="text-accent" />
          <h2 className="text-body-lg font-semibold text-ink">定位服务</h2>
        </div>
        <div className="divide-y divide-line/70">
          {native ? (
            <>
              <InfoRow
                label="定位开关"
                value={diag ? (diag.locationEnabled ? '已开启' : '已关闭') : '读取中…'}
                valueClass={diag && !diag.locationEnabled ? 'text-rose-600' : undefined}
                hint={diag && !diag.locationEnabled ? '请在系统下拉栏或设置里开启定位' : undefined}
              />
              <InfoRow
                label="系统授权"
                value={
                  diag
                    ? diag.fineGranted
                      ? '精确位置（已授权）'
                      : diag.coarseGranted
                        ? '仅模糊位置'
                        : '未授权'
                    : '读取中…'
                }
              />
              <InfoRow label="地理编码服务" value={diag ? (diag.geocoderPresent ? '系统服务可用' : '系统 Geocoder 缺失') : '读取中…'} hint="本应用逆地理优先走云端服务，不受国产 ROM 缺失 Geocoder 影响" />
              <InfoRow label="GNSS 能力" value={diag ? (diag.gnssSupported ? '支持卫星定位硬件' : '不支持 GNSS') : '读取中…'} />
              <InfoRow
                label="定位服务能力"
                value={diag ? `${diag.providers.includes('gps') ? 'GPS' : ''}${diag.providers.includes('gps') && diag.providers.includes('network') ? ' + ' : ''}${diag.providers.includes('network') ? '网络定位' : ''}` || '无可用 Provider' : '读取中…'}
                hint={diag ? `后台定位权限：${diag.backgroundGranted ? '已授予' : '未授予（不影响本页单次定位）'}` : undefined}
              />
              <InfoRow label="坐标系统" value="WGS-84（GPS 原始坐标）" />
            </>
          ) : (
            <>
              <InfoRow label="定位开关" value="浏览器环境（非系统直读）" />
              <InfoRow label="系统授权" value={webPerm === 'granted' ? '已授权' : webPerm === 'denied' ? '已拒绝' : '未请求 / 询问'} />
              <InfoRow label="地理编码服务" value="云端逆地理服务" />
              <InfoRow label="GNSS 能力" value="由浏览器底层决定" />
              <InfoRow label="定位服务能力" value={typeof navigator !== 'undefined' && navigator.geolocation ? '支持 Geolocation API' : '不支持'} />
              <InfoRow label="坐标系统" value="WGS-84" />
            </>
          )}
        </div>
      </section>

      {/* 当前位置 */}
      <section className="card px-4 py-3.5">
        <div className="mb-1 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <NavigationArrow size={19} className="text-accent" />
            <h2 className="text-body-lg font-semibold text-ink">当前位置</h2>
          </div>
          <span className="text-caption text-ink-3">一次性定位{fix?.provider ? ` · ${fix.provider}` : ''}</span>
        </div>
        {fix ? (
          <div className="divide-y divide-line/70">
            <InfoRow label="纬度" value={formatDeg(fix.latitude, 'N', 'S')} valueClass="tabular-nums font-mono" />
            <InfoRow label="经度" value={formatDeg(fix.longitude, 'E', 'W')} valueClass="tabular-nums font-mono" />
            <InfoRow
              label="水平精度"
              value={`${fix.accuracy !== undefined ? `±${fix.accuracy.toFixed(1)} m` : '未上报'}${fix.accuracy !== undefined ? ` · ${accTone.label}` : ''}`}
              valueClass={accTone.color}
              hint="约 68%（1σ）置信半径"
            />
            <InfoRow
              label="定位时间"
              value={fix.timestamp ? new Date(fix.timestamp).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}
              hint={fix.timestamp ? `距今 ${Math.max(0, (Date.now() - fix.timestamp) / 1000).toFixed(0)} 秒` : undefined}
            />
            <InfoRow
              label="距开机秒数"
              value={fix.elapsedRealtimeMs ? `${(fix.elapsedRealtimeMs / 1000).toFixed(1)} 秒` : '浏览器端不提供'}
              hint="取自单调时钟 elapsedRealtime，不受手动修改系统时间影响"
            />
            {fix.altitude !== undefined ? (
              <InfoRow label="海拔（椭球高）" value={`${fix.altitude.toFixed(1)} m`} hint="相对 WGS-84 椭球面，非气压高度" />
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-10 text-center text-note text-ink-3">
            <MapPin size={28} className="mb-2 text-ink-3" />
            {loading ? '正在获取卫星定位，室内首次定位可能需要十几秒…' : '尚未取得坐标，点击右上角「刷新定位」重试'}
          </div>
        )}
      </section>

      {/* 位置描述（逆地理编码） */}
      <section className="card px-4 py-3.5">
        <div className="mb-1 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MapPin size={19} className="text-accent" />
            <h2 className="text-body-lg font-semibold text-ink">位置描述（逆地理编码）</h2>
          </div>
          <span className="text-caption text-ink-3">{geoLoading ? '解析中…' : geo ? '已解析' : '未解析'}</span>
        </div>
        <div className="divide-y divide-line/70">
          <InfoRow label="国家" value={geo?.country || (geo?.countryCode === 'CN' ? '中国' : '—')} />
          <InfoRow label="省份 / 行政区" value={geo?.province || '—'} />
          <InfoRow label="城市" value={geo?.city || '—'} />
          <InfoRow label="区县" value={districtText || '—'} />
          <InfoRow
            label="街道 / 乡镇"
            value={townshipText || '—'}
            hint={localTown && localTown !== geo?.township ? '由本地乡镇边界多边形匹配得出' : '行政街镇，不是道路名'}
          />
          <InfoRow
            label="门牌 / 完整地址"
            value={geo?.fullAddress || geo?.street || (fix ? `${fix.longitude.toFixed(6)}, ${fix.latitude.toFixed(6)}` : '—')}
          />
        </div>
        {fix ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-ghost h-9 px-3 text-note" onClick={() => openAmapMarker(fix.latitude, fix.longitude, placeLabel(geo, fix))}>
              <MapTrifold size={15} /> 高德查看
            </button>
            <button type="button" className="btn-ghost h-9 px-3 text-note" onClick={() => openAmapNav(fix.latitude, fix.longitude, placeLabel(geo, fix))}>
              <ArrowSquareOut size={15} /> 高德导航到这里
            </button>
            <button type="button" className="btn-ghost h-9 px-3 text-note" onClick={() => setMapOpen(true)}>
              <Crosshair size={15} /> 边界核对预览
            </button>
          </div>
        ) : null}
      </section>

      {/* 坐标系说明 */}
      <section className="card px-4 py-4">
        <div className="mb-2 flex items-center gap-2">
          <Info size={19} className="text-accent" />
          <h2 className="text-body-lg font-semibold text-ink">坐标系说明</h2>
        </div>
        <div className="space-y-3 text-note leading-6 text-ink-2">
          <p>
            <strong className="text-ink">WGS-84：</strong>GPS 与北斗系统输出的原始坐标系。旅记存储的足迹坐标统一为 WGS-84，本页展示值即原始坐标（{fix ? `${fix.latitude.toFixed(6)}, ${fix.longitude.toFixed(6)}` : '待定位'}）。
          </p>
          <div className="rounded-2xl bg-paper-2 px-3.5 py-3">
            <p className="font-medium text-ink">
              <strong>GCJ-02（火星坐标）：</strong>国内高德、腾讯地图使用的加密坐标系，境内相对 WGS-84 偏移几十到几百米属正常现象。
            </p>
            {gcj ? (
              <button
                type="button"
                className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-body-sm font-semibold text-accent"
                onClick={() => copyText(`${gcj[1].toFixed(6)},${gcj[0].toFixed(6)}`, '已复制 GCJ-02 坐标')}
                title="点击复制 GCJ-02 经纬度"
              >
                {gcj[1].toFixed(6)}, {gcj[0].toFixed(6)} <Copy size={14} />
              </button>
            ) : (
              <p className="mt-1 text-caption text-ink-3">定位后自动给出本机 GCJ-02 换算值，可直接粘贴到高德核对。</p>
            )}
          </div>
          <p>
            <strong className="text-ink">精度含义：</strong>Android 返回的 `±xx m` 是水平精度的约 <strong>68%（1σ）置信半径</strong>，并非 95% 保证范围（部分说明页误写为 95%），也不代表高程精度。室外开阔天空下精度最好，楼宇间或室内会明显变大。
          </p>
          <p>
            <strong className="text-ink">海拔基准：</strong>定位附带的海拔为<strong>椭球高</strong>（相对 WGS-84 参考椭球面），与气压高度或黄海高程基准存在数十米级差异，不建议直接作为登山海拔使用。
          </p>
          <p className="flex items-start gap-2 text-caption text-ink-3">
            <CheckCircle size={16} className="mt-0.5 shrink-0 text-emerald-600" />
            <span>隐私：本页坐标与诊断数据只在页面内存中展示，不写入本地数据库、不上传业务服务器。逆地理编码与高德核对仅在你查看或点击时发送当前经纬度坐标。</span>
          </p>
        </div>
      </section>

      {/* 地图预览 Sheet */}
      <Sheet open={mapOpen} title="边界核对预览" onClose={() => setMapOpen(false)}>
        {fix && mapShapes ? (
          <div className="space-y-3">
            <p className="text-note text-ink-2">
              高亮区域为当前位置匹配到的乡镇/区县边界，墨点为你的实时位置。边界数据为 WGS-84 口径。
            </p>
            <svg
              viewBox={`0 0 ${mapShapes.projector.width} ${mapShapes.projector.height}`}
              className="w-full rounded-2xl border border-line bg-paper"
            >
              {(pack?.towns.length ? pack.towns : pack?.districts || []).map((item, idx) => (
                <path
                  key={`${item.n}-${idx}`}
                  d={polyPartsToPath(item.p, mapShapes.projector)}
                  fill={townshipText && item.n === townshipText ? 'var(--color-accent)' : 'rgba(120,110,95,0.12)'}
                  fillOpacity={townshipText && item.n === townshipText ? 0.35 : 1}
                  stroke="var(--color-line-strong, #a69b8c)"
                  strokeWidth={townshipText && item.n === townshipText ? 1.4 : 0.6}
                />
              ))}
              <circle cx={mapShapes.px} cy={mapShapes.py} r={9} fill="var(--color-accent)" opacity={0.2} />
              <circle cx={mapShapes.px} cy={mapShapes.py} r={4} fill="var(--color-accent)" stroke="#fff" strokeWidth={1.5} />
            </svg>
            <div className="panel p-3 text-caption text-ink-2">
              <p>匹配街镇：{townshipText || '未匹配'} · 区县：{districtText || '—'}</p>
              <p className="mt-1 font-mono text-ink-3">
                WGS-84：{fix.latitude.toFixed(6)}, {fix.longitude.toFixed(6)}
              </p>
              {gcj ? (
                <p className="mt-1 font-mono text-ink-3">
                  GCJ-02：{gcj[1].toFixed(6)}, {gcj[0].toFixed(6)}
                </p>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="py-10 text-center text-note text-ink-3">
            {fix ? '正在加载该城市的边界数据（首次需联网，之后会缓存到本机）…' : '请先完成定位'}
          </p>
        )}
      </Sheet>
    </div>
  )
}

function placeLabel(geo: ReverseGeoResult | null, fix: Fix): string {
  return geo?.name || geo?.township || geo?.district || `${fix.latitude.toFixed(4)}, ${fix.longitude.toFixed(4)}`
}

function findCityGeoForPoint(fix: Fix) {
  const hit = locateCity(fix.latitude, fix.longitude, undefined, 80)
  return hit ? findCityGeo(hit.city.name, hit.city.province) : undefined
}
