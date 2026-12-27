import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  CalendarDots,
  ChartBar,
  Check,
  Compass,
  DotsThreeVertical,
  Flag,
  Footprints as FootprintsIcon,
  GlobeHemisphereWest,
  ImageSquare,
  ListBullets,
  MagnifyingGlass,
  MapPin,
  MapTrifold,
  Path,
  Plus,
  SlidersHorizontal,
  Stamp,
  Trash,
  X,
} from '@phosphor-icons/react'
import type { Footprint, Moment } from '../lib/types'
import {
  clearAllFootprints,
  clearAllTracks,
  deleteFootprint,
  deleteFootprints,
  listAllMoments,
  listFootprints,
  listTracks,
} from '../lib/repo'
import { getMeta, setMeta } from '../lib/db'
import { useLoader, useMediaQuery } from '../lib/hooks'
import { useI18n, useNav, useRefresh, useSearch, useToast } from '../lib/app-context'
import { summarizeVisits, type ProvinceVisit } from '../lib/province'
import {
  normalizeCityKey,
  summarizeCities,
  summarizeCountries,
  type CitySummary,
  type CountrySummary,
} from '../lib/footprint-stats'
import { importFootprintsFromPhotos } from '../lib/footprint-import'
import {
  cityCoverKey,
  getFootprintSettings,
  hasSeenFootprintGuide,
  markFootprintGuideSeen,
  setFootprintSettings,
  type FootprintSettings,
} from '../lib/footprint-settings'
import { distanceMeters, getAutoCheckinSettings, setAutoCheckinSettings } from '../lib/autocheckin'
import { requestLocationPermission } from '../lib/native'
import { refreshLiveTrack, subscribeLiveTrack, type LiveTrackState } from '../lib/track'
import { monthKey } from '../lib/utils'
import { cn } from '../lib/cn'
import { FootprintRow } from '../components/cards'
import { ChinaMap } from '../components/ChinaMap'
import { WorldMap } from '../components/WorldMap'
import { CornerPanel } from '../components/CornerPanel'
import { TrackListPanel } from '../components/TrackListPanel'
import { ConfirmDialog, EmptyState, IconButton, Sheet, SkeletonList } from '../components/ui'
import { EmptyArt } from '../components/EmptyArt'

type TabKey = 'map' | 'corners' | 'cities' | 'countries' | 'tracks' | 'timeline'

const VALID_TABS: TabKey[] = ['map', 'corners', 'cities', 'countries', 'tracks', 'timeline']

function normalizeTab(raw?: string): TabKey {
  if (!raw) return 'map'
  if ((VALID_TABS as string[]).includes(raw)) return raw as TabKey
  if (raw === 'corner') return 'corners'
  if (raw === 'city') return 'cities'
  if (raw === 'country') return 'countries'
  if (raw === 'track') return 'tracks'
  return 'map'
}

/** 页面加载时的年份：用作「今年新增」统计起点，避免渲染期调用 Date.now() */
const CURRENT_YEAR = new Date().getFullYear()

function monthTitle(key: string): string {
  const [year, month] = key.split('-')
  return year === String(CURRENT_YEAR) ? `${Number(month)} 月` : `${year} 年 ${Number(month)} 月`
}

function formatDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

/** 把封面图压缩为最长边 800px 的 JPEG dataURL，避免大原图撑爆 IndexedDB meta */
function fileToCoverDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const scale = Math.min(1, 800 / Math.max(img.width || 1, img.height || 1))
      const w = Math.max(1, Math.round(img.width * scale))
      const h = Math.max(1, Math.round(img.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        URL.revokeObjectURL(url)
        reject(new Error('无法处理图片'))
        return
      }
      ctx.drawImage(img, 0, 0, w, h)
      URL.revokeObjectURL(url)
      resolve(canvas.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片读取失败'))
    }
    img.src = url
  })
}

/** 为城市自动匹配封面：优先地点名含城市名的 Moment 首图，其次距该城足迹 40km 内有照片的 Moment */
function matchCityCovers(cities: CitySummary[], moments: Moment[]): Record<string, string> {
  const withPhotos = moments
    .filter((m) => m.photos.length > 0)
    .sort((a, b) => b.createdAt - a.createdAt)
  const result: Record<string, string> = {}
  for (const city of cities) {
    const short = normalizeCityKey(city.city)
    const named = withPhotos.find((m) => short.length >= 2 && m.locationName.includes(short))
    if (named) {
      result[city.key] = named.photos[0].src
      continue
    }
    const anchor = city.places[0]
    if (anchor && (anchor.latitude || anchor.longitude)) {
      const near = withPhotos.find(
        (m) =>
          (m.latitude || m.longitude) &&
          distanceMeters(anchor.latitude, anchor.longitude, m.latitude, m.longitude) <= 40_000,
      )
      if (near) result[city.key] = near.photos[0].src
    }
  }
  return result
}

/** 双环邮戳印章：内圈放文字代号，不放 emoji */
function StampSeal({ code, label, size = 68 }: { code: string; label?: string; size?: number }) {
  return (
    <div
      className="relative flex shrink-0 -rotate-6 flex-col items-center justify-center rounded-full border-2 border-accent/70 text-accent"
      style={{ width: size, height: size }}
    >
      <div className="absolute inset-[3px] rounded-full border border-dashed border-accent/55" />
      <span className="relative font-serif text-body-lg font-bold tracking-widest leading-none">
        {code.slice(0, 4)}
      </span>
      {label ? (
        <span className="relative mt-1 max-w-[80%] truncate text-[9px] tracking-wider opacity-80">{label}</span>
      ) : null}
    </div>
  )
}

function ToggleRow({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string
  desc?: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <p className="text-body-sm font-medium text-ink">{title}</p>
        {desc ? <p className="mt-0.5 text-caption leading-5 text-ink-3">{desc}</p> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative h-7 w-12 shrink-0 rounded-full transition-colors',
          checked ? 'bg-accent' : 'bg-line',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-[22px]' : 'translate-x-0.5',
          )}
        />
      </button>
    </div>
  )
}

const GUIDE_PAGES = [
  {
    title: '六个维度回看足迹',
    body: '「地图」支持中国省份与世界国家切换；「城市」「国家/地区」用照片封面或邮戳卡片墙记录每次到达；「时间线」按月份整理所有打卡。点页头图标可随时查看本指南。',
  },
  {
    title: '角落点亮与百分比口径',
    body: '「角落」把一座城市划分为街镇边界：足迹落在哪个街镇多边形内，就点亮哪个角落。百分比 = 已点亮街镇数 ÷ 该市街镇总数；未收录街镇边界的城市（如港澳）自动使用区县级兜底并明确标注。边界数据首次加载后会缓存在本机。',
  },
  {
    title: '轨迹记录与 GPX / KML',
    body: '在「轨迹」维度可选择徒步、跑步、骑行或驾车开始记录：App 端使用前台定位服务持续记录，通知栏可暂停或结束；也支持直接导入 GPX / KML 文件。轨迹详情可导出 GPX，并自动关联沿途拍摄的照片。',
  },
  {
    title: '自动打卡、常驻地与同步',
    body: '开启自动打卡后，App 在前台定位到达新城市会自动记录；设置常驻地后，常驻地附近不会自动打卡，同一城市冷却期内也不会重复打卡。带 tripId 的足迹会随共享旅程同步，其余数据默认仅保存在本机并可在设置中清空。',
  },
]

export function FootprintsPage({ initialTab }: { initialTab?: string }) {
  const nav = useNav()
  const toast = useToast()
  const openSearch = useSearch()
  const { bump } = useRefresh()
  const { t, tr } = useI18n()
  const isDesktop = useMediaQuery('(min-width: 1024px)')
  const photoInputRef = useRef<HTMLInputElement>(null)
  const coverInputRef = useRef<HTMLInputElement>(null)
  const coverTargetKeyRef = useRef<string>('')

  const [tab, setTab] = useState<TabKey>(() => normalizeTab(initialTab))
  const [mapScope, setMapScope] = useState<'china' | 'world'>('china')
  const [selectedProvince, setSelectedProvince] = useState<ProvinceVisit | null>(null)
  const [selectedCountry, setSelectedCountry] = useState<CountrySummary | null>(null)
  const [selectedCity, setSelectedCity] = useState<CitySummary | null>(null)
  const [cityMenu, setCityMenu] = useState<CitySummary | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Footprint | null>(null)

  const [query, setQuery] = useState('')
  const [cityFilter, setCityFilter] = useState('')
  const [selectMode, setSelectMode] = useState(false)
  const [checkedCities, setCheckedCities] = useState<Set<string>>(new Set())
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false)
  const [cornerCity, setCornerCity] = useState<string | undefined>(undefined)

  const [settings, setSettings] = useState<FootprintSettings>(() => getFootprintSettings())
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [autoEnabled, setAutoEnabled] = useState(() => getAutoCheckinSettings().enabled)
  const [guideOpen, setGuideOpen] = useState(false)
  const [guidePage, setGuidePage] = useState(0)
  const [confirmClearTracks, setConfirmClearTracks] = useState(false)
  const [confirmClearFootprints, setConfirmClearFootprints] = useState(false)

  const [importing, setImporting] = useState<{ done: number; total: number } | null>(null)
  const [customCovers, setCustomCovers] = useState<Record<string, string>>({})
  const [liveTrack, setLiveTrack] = useState<LiveTrackState | null>(null)

  useEffect(() => {
    setTab(normalizeTab(initialTab))
  }, [initialTab])

  useEffect(() => {
    if (!hasSeenFootprintGuide()) setGuideOpen(true)
  }, [])

  useEffect(() => {
    void refreshLiveTrack().then(setLiveTrack).catch(() => undefined)
    return subscribeLiveTrack(setLiveTrack)
  }, [])

  const { data: footprints, loading } = useLoader(() => listFootprints(), [] as Footprint[], 'footprints')
  const { data: tracks } = useLoader(() => listTracks(), [], 'footprint-tracks')
  const { data: moments } = useLoader(() => listAllMoments(), [] as Moment[], 'footprint-moments')

  const visits = useMemo(() => summarizeVisits(footprints), [footprints])
  const cities = useMemo(() => summarizeCities(footprints), [footprints])
  const countries = useMemo(() => summarizeCountries(footprints), [footprints])
  const autoCovers = useMemo(() => matchCityCovers(cities, moments), [cities, moments])

  useEffect(() => {
    let alive = true
    void Promise.all(
      cities.map(async (city) => {
        const value = await getMeta(cityCoverKey(city.key)).catch(() => null)
        return value ? ([city.key, value] as const) : null
      }),
    ).then((entries) => {
      if (!alive) return
      const map: Record<string, string> = {}
      for (const entry of entries) if (entry) map[entry[0]] = entry[1]
      setCustomCovers(map)
    })
    return () => {
      alive = false
    }
  }, [cities])

  const cityGroups = useMemo(() => {
    const groups = new Map<string, CitySummary[]>()
    for (const city of cities) {
      const list = groups.get(city.countryName) ?? []
      list.push(city)
      groups.set(city.countryName, list)
    }
    return [...groups.entries()]
      .map(([countryName, list]) => ({ countryName, list }))
      .sort((a, b) => (a.countryName === '中国' ? -1 : b.countryName === '中国' ? 1 : b.list.length - a.list.length))
  }, [cities])

  const countryYearGroups = useMemo(() => {
    const map = new Map<number, CountrySummary[]>()
    for (const item of countries) {
      const year = new Date(item.firstVisitedAt).getFullYear()
      const list = map.get(year) ?? []
      list.push(item)
      map.set(year, list)
    }
    return [...map.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([year, list]) => ({
        year,
        list: [...list].sort((a, b) => a.firstVisitedAt - b.firstVisitedAt),
      }))
  }, [countries])

  const sorted = useMemo(() => [...footprints].sort((a, b) => b.visitedAt - a.visitedAt), [footprints])

  const cityFilterOptions = useMemo(() => {
    const counter = new Map<string, number>()
    for (const item of footprints) {
      const label = (item.city || '').trim()
      if (!label) continue
      counter.set(label, (counter.get(label) ?? 0) + 1)
    }
    return [...counter.entries()].sort((a, b) => b[1] - a[1])
  }, [footprints])

  const timeline = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const filterKey = cityFilter ? normalizeCityKey(cityFilter) : ''
    const matched = sorted.filter((item) => {
      if (cityFilter && item.city !== cityFilter && normalizeCityKey(item.city) !== filterKey) return false
      if (!keyword) return true
      return `${item.placeName} ${item.city} ${item.note} ${item.township ?? ''}`.toLowerCase().includes(keyword)
    })
    const groups = new Map<string, Footprint[]>()
    for (const item of matched) {
      const key = monthKey(item.visitedAt)
      const list = groups.get(key)
      if (list) list.push(item)
      else groups.set(key, [item])
    }
    return [...groups.entries()].map(([key, list]) => ({ key, list }))
  }, [sorted, query, cityFilter])

  const thisYearCount = useMemo(() => {
    const yearStart = new Date(CURRENT_YEAR, 0, 1).getTime()
    return footprints.filter((item) => item.visitedAt >= yearStart).length
  }, [footprints])

  const totalTrackKm = useMemo(
    () => tracks.reduce((sum, track) => sum + (track.distanceMeters || 0), 0) / 1000,
    [tracks],
  )

  const visitedCodes = useMemo(() => new Set(countries.map((c) => c.code).filter((c) => c.length === 2)), [countries])
  const overseasDots = useMemo(
    () =>
      footprints
        .filter((fp) => fp.countryCode && fp.countryCode !== 'CN' && (fp.latitude || fp.longitude))
        .map((fp) => ({ id: fp.id, lng: fp.longitude, lat: fp.latitude, title: fp.placeName })),
    [footprints],
  )

  const openGuide = () => {
    setGuidePage(0)
    setGuideOpen(true)
  }

  const closeGuide = () => {
    markFootprintGuideSeen()
    setGuideOpen(false)
  }

  const jumpToTimelineCity = (city: CitySummary) => {
    setSelectedCity(null)
    if (!settings.timelineVisible) {
      setSettings(setFootprintSettings({ timelineVisible: true }))
    }
    setCityFilter(city.city)
    setTab('timeline')
  }

  const importFromPhotos = async (files: FileList) => {
    setImporting({ done: 0, total: files.length })
    try {
      const result = await importFootprintsFromPhotos(Array.from(files), (done, total) =>
        setImporting({ done, total }),
      )
      bump()
      const parts = [`导入 ${result.imported} 个足迹`]
      if (result.skippedDuplicate) parts.push(`去重 ${result.skippedDuplicate}`)
      if (result.skippedNoGps) parts.push(`无位置 ${result.skippedNoGps}`)
      if (result.failed) parts.push(`失败 ${result.failed}`)
      toast(parts.join(' · '))
    } catch (error) {
      toast(error instanceof Error ? error.message : '导入失败')
    } finally {
      setImporting(null)
    }
  }

  const toggleSelectCity = (key: string) => {
    setCheckedCities((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const deleteSelectedCities = async () => {
    const ids = cities.filter((c) => checkedCities.has(c.key)).flatMap((c) => c.places.map((p) => p.id))
    if (!ids.length) return
    await deleteFootprints(ids)
    setCheckedCities(new Set())
    setSelectMode(false)
    bump()
    toast(`已删除 ${ids.length} 条足迹`)
  }

  const changeAutoCheckin = async (next: boolean) => {
    if (next) {
      const granted = await requestLocationPermission().catch(() => false)
      if (!granted) {
        toast('未获得定位权限，无法开启自动打卡')
        return
      }
    }
    setAutoCheckinSettings({ enabled: next })
    setAutoEnabled(next)
    window.dispatchEvent(new CustomEvent('travelog:autocheckin-settings'))
  }

  if (loading) {
    return (
      <div className="space-y-4 pt-4">
        <div className="skeleton h-[188px] w-full rounded-[1.6rem]" />
        <SkeletonList rows={2} />
      </div>
    )
  }

  const tabs: Array<{ key: TabKey; label: string; icon: typeof MapPin }> = [
    { key: 'map', label: tr('地图'), icon: MapPin },
    { key: 'corners', label: tr('角落'), icon: Compass },
    { key: 'cities', label: tr('城市'), icon: FootprintsIcon },
    { key: 'countries', label: tr('国家/地区'), icon: GlobeHemisphereWest },
    { key: 'tracks', label: tr('轨迹'), icon: Path },
    { key: 'timeline', label: tr('时间线'), icon: ListBullets },
  ]

  return (
    <div className="space-y-4">
      <header className="page-head pt-3">
        <div className="min-w-0">
          <p className="page-kicker">Footprints</p>
          <h1 className="page-title mt-1.5">{t('footprints.title')}</h1>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <IconButton label={tr('城市护照')} onClick={() => nav.navigate({ name: 'passport' })}>
            <MapTrifold size={17} />
          </IconButton>
          <IconButton label={tr('足迹报告')} onClick={() => nav.navigate({ name: 'footprintReport' })}>
            <ChartBar size={17} />
          </IconButton>
          <IconButton label={tr('使用指南')} onClick={openGuide}>
            <BookOpen size={17} />
          </IconButton>
          <IconButton label={tr('足迹设置')} onClick={() => setSettingsOpen(true)}>
            <SlidersHorizontal size={17} />
          </IconButton>
          <IconButton label={tr('从照片导入位置')} onClick={() => photoInputRef.current?.click()}>
            <ImageSquare size={17} />
          </IconButton>
          <IconButton label={tr('搜索')} onClick={openSearch}>
            <MagnifyingGlass size={17} />
          </IconButton>
          <button
            type="button"
            className="btn-primary px-3.5 sm:px-5"
            onClick={() => nav.navigate({ name: 'footprintEditor' })}
          >
            <Plus size={16} weight="bold" />
            <span className="hidden sm:inline">{t('footprints.checkin')}</span>
          </button>
        </div>
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(event) => {
            if (event.target.files?.length) void importFromPhotos(event.target.files)
            event.target.value = ''
          }}
        />
        <input
          ref={coverInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0]
            const key = coverTargetKeyRef.current
            event.target.value = ''
            if (!file || !key) return
            void fileToCoverDataUrl(file)
              .then(async (dataUrl) => {
                await setMeta(cityCoverKey(key), dataUrl)
                setCustomCovers((prev) => ({ ...prev, [key]: dataUrl }))
                toast('城市封面已更新')
              })
              .catch((error: unknown) => toast(error instanceof Error ? error.message : '封面设置失败'))
          }}
        />
      </header>

      <div className="flex flex-wrap items-center gap-2 text-note">
        <button
          type="button"
          onClick={() => nav.navigate({ name: 'passport' })}
          className="press inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2"
        >
          <Stamp size={14} className="text-accent" />
          {tr('城市护照')}
        </button>
        <button
          type="button"
          onClick={() => nav.navigate({ name: 'footprintReport' })}
          className="press inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2"
        >
          <ChartBar size={14} className="text-accent" />
          {tr('足迹报告（周报 / 月报）')}
        </button>
        {importing ? (
          <span className="rounded-full bg-paper-2 px-3 py-1.5 text-caption text-ink-2">
            正在解析照片 {importing.done}/{importing.total}…
          </span>
        ) : null}
      </div>

      <section className="cover-0 relative overflow-hidden rounded-[1.6rem] px-5 py-5 text-white">
        <div className="cover-texture pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="relative">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-caption uppercase tracking-[0.2em] text-[var(--on-cover-muted)]">
                {tr('足迹总览')}
              </p>
              <p className="mt-2 flex items-baseline gap-1.5">
                <span className="text-display font-semibold leading-none tabular-nums">{countries.length}</span>
                <span className="text-note text-[var(--on-cover-muted)]">{tr('个国家 / 地区')}</span>
              </p>
              <p className="mt-2 truncate text-note text-[var(--on-cover-strong)]">
                {sorted[0]
                  ? tr('最近打卡 · {name}', { name: sorted[0].placeName })
                  : tr('还没有打卡记录')}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-heading-sm font-semibold leading-none tabular-nums">{cities.length}</p>
              <p className="mt-1 text-caption text-[var(--on-cover-muted)]">{tr('座城市')}</p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-4 gap-2 border-t border-white/15 pt-3">
            <div>
              <p className="text-caption text-[var(--on-cover-muted)]">{tr('省级地区')}</p>
              <p className="mt-0.5 text-body-lg font-semibold tabular-nums">{visits.visited.size}</p>
            </div>
            <div>
              <p className="text-caption text-[var(--on-cover-muted)]">{tr('今年新增')}</p>
              <p className="mt-0.5 text-body-lg font-semibold tabular-nums">{thisYearCount}</p>
            </div>
            <div>
              <p className="text-caption text-[var(--on-cover-muted)]">{tr('打卡地点')}</p>
              <p className="mt-0.5 text-body-lg font-semibold tabular-nums">{footprints.length}</p>
            </div>
            <div>
              <p className="text-caption text-[var(--on-cover-muted)]">{tr('轨迹里程')}</p>
              <p className="mt-0.5 text-body-lg font-semibold tabular-nums">
                {totalTrackKm >= 100 ? Math.round(totalTrackKm) : totalTrackKm.toFixed(1)}
                <span className="ml-0.5 text-caption font-normal text-[var(--on-cover-muted)]">km</span>
              </p>
            </div>
          </div>
        </div>
      </section>

      {liveTrack?.active ? (
        <button
          type="button"
          onClick={() => setTab('tracks')}
          className="flex w-full items-center justify-between rounded-2xl border border-accent/35 bg-accent/10 px-4 py-3 text-left"
        >
          <span className="flex items-center gap-2 text-body-sm text-ink">
            <span className={cn('h-2 w-2 rounded-full bg-accent', !liveTrack.paused && 'animate-pulse')} />
            {liveTrack.paused ? '轨迹已暂停' : '正在记录轨迹'} · {(liveTrack.distanceMeters / 1000).toFixed(2)} km
          </span>
          <span className="text-caption text-accent">去控制 →</span>
        </button>
      ) : null}

      <div className="hide-scrollbar sticky top-0 z-20 -mx-1 flex gap-1.5 overflow-x-auto bg-paper/90 px-1 py-1.5 backdrop-blur">
        {tabs.map((item) => {
          const Icon = item.icon
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={cn(
                'chip press flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-note',
                tab === item.key && 'chip-active',
              )}
            >
              <Icon size={13} />
              {item.label}
            </button>
          )
        })}
      </div>

      {tab === 'map' ? (
        <div className={cn(isDesktop ? 'grid grid-cols-[1.2fr_1fr] items-start gap-4' : 'space-y-3')}>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setMapScope('china')}
                  className={cn('chip px-3 py-1 text-caption', mapScope === 'china' && 'chip-active')}
                >
                  {tr('中国')}
                </button>
                <button
                  type="button"
                  onClick={() => setMapScope('world')}
                  className={cn('chip px-3 py-1 text-caption', mapScope === 'world' && 'chip-active')}
                >
                  {tr('世界')}
                </button>
              </div>
              <span className="text-caption text-ink-3">
                {mapScope === 'china'
                  ? tr('{n} 个省级地区已点亮', { n: visits.visited.size })
                  : `${visitedCodes.size} 个国家 / 地区已点亮`}
              </span>
            </div>

            {mapScope === 'china' ? (
              <ChinaMap visits={visits.visited} onSelect={setSelectedProvince} />
            ) : (
              <WorldMap
                visitedCodes={visitedCodes}
                dots={overseasDots}
                onSelectCode={(code) => {
                  const hit = countries.find((c) => c.code === code)
                  if (hit) setSelectedCountry(hit)
                  else {
                    const fallback = countries.find((c) => c.code === 'CN' && code === 'CN')
                    if (fallback) setSelectedCountry(fallback)
                  }
                }}
              />
            )}

            {mapScope === 'china' && visits.visited.size > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {[...visits.visited.values()]
                  .sort((a, b) => b.places.length - a.places.length)
                  .map((visit) => (
                    <button
                      key={visit.short}
                      type="button"
                      onClick={() => setSelectedProvince(visit)}
                      className="press chip px-2.5 py-1 text-note"
                    >
                      {visit.short}
                      <span className="ml-0.5 tabular-nums text-ink-3">
                        {visit.cities.length > 0 ? tr('{n} 市', { n: visit.cities.length }) : visit.places.length}
                      </span>
                    </button>
                  ))}
              </div>
            ) : null}

            {mapScope === 'china' && footprints.length === 0 ? (
              <EmptyState
                icon={<EmptyArt variant="pin" />}
                title={tr('还没有足迹')}
                hint={tr('到过一个地方，就打卡留个坐标。之后可以在地图上回看。')}
                action={
                  <button
                    type="button"
                    className="btn-primary mt-1"
                    onClick={() => nav.navigate({ name: 'footprintEditor' })}
                  >
                    <Plus size={15} weight="bold" />
                    {tr('打卡第一个地点')}
                  </button>
                }
              />
            ) : null}
          </div>

          <div className="space-y-3">
            {mapScope === 'china' ? (
              <section className="panel p-4">
                <div className="mb-3 flex items-baseline justify-between">
                  <h2 className="text-body font-medium text-ink">{tr('城市卡片速览')}</h2>
                  <button
                    type="button"
                    onClick={() => setTab('cities')}
                    className="text-caption text-accent"
                  >
                    全部 {cities.length} 座 →
                  </button>
                </div>
                {cities.length === 0 ? (
                  <p className="text-note text-ink-3">给足迹补上城市或坐标后，这里会出现城市卡片。</p>
                ) : (
                  <div className="space-y-2.5">
                    {cities.slice(0, 6).map((city) => {
                      const cover = customCovers[city.key] || autoCovers[city.key]
                      return (
                        <button
                          key={city.key}
                          type="button"
                          onClick={() => setSelectedCity(city)}
                          className="flex w-full items-center gap-3 rounded-xl border border-line p-2 text-left"
                        >
                          {cover ? (
                            <img src={cover} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                          ) : (
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-paper-2 text-accent">
                              <Stamp size={18} />
                            </span>
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-body-sm font-medium text-ink">{city.city}</span>
                            <span className="block truncate text-caption text-ink-3">
                              {city.countryName} · {city.count} 次记录
                            </span>
                          </span>
                          <span className="text-caption tabular-nums text-ink-3">
                            {formatDate(city.firstVisitedAt)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </section>
            ) : (
              <section className="panel p-4">
                <div className="mb-3 flex items-baseline justify-between">
                  <h2 className="text-body font-medium text-ink">已到访国家 / 地区</h2>
                  <button type="button" onClick={() => setTab('countries')} className="text-caption text-accent">
                    卡片墙 →
                  </button>
                </div>
                {countries.length === 0 ? (
                  <p className="text-note text-ink-3">还没有国家或地区记录。</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {countries.map((c) => (
                      <button
                        key={c.code}
                        type="button"
                        onClick={() => setSelectedCountry(c)}
                        className="chip px-2.5 py-1 text-note"
                      >
                        {c.name}
                        <span className="ml-1 tabular-nums text-ink-3">{c.cityCount} 城</span>
                      </button>
                    ))}
                  </div>
                )}
                {visits.unknown.length > 0 ? (
                  <p className="mt-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-note leading-5 text-ink-3">
                    {tr('另有 {unknown} 个地点待归类，不计入地图点亮。', { unknown: visits.unknown.length })}
                  </p>
                ) : null}
              </section>
            )}
          </div>
        </div>
      ) : null}

      {tab === 'corners' ? (
        <CornerPanel
          footprints={footprints}
          selectedCityName={cornerCity}
          onCityChange={setCornerCity}
        />
      ) : null}

      {tab === 'cities' ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-note text-ink-3">
              共 {cities.length} 座城市 · 按首次到访聚合
            </p>
            <div className="flex items-center gap-2">
              {selectMode ? (
                <>
                  <button
                    type="button"
                    className="btn-ghost h-8 px-3 text-caption text-danger"
                    disabled={checkedCities.size === 0}
                    onClick={() => setConfirmBatchDelete(true)}
                  >
                    <Trash size={13} />
                    删除所选（{checkedCities.size}）
                  </button>
                  <button
                    type="button"
                    className="chip px-3 py-1 text-caption"
                    onClick={() => {
                      setSelectMode(false)
                      setCheckedCities(new Set())
                    }}
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="chip px-3 py-1 text-caption"
                  onClick={() => setSelectMode(true)}
                  disabled={cities.length === 0}
                >
                  多选管理
                </button>
              )}
            </div>
          </div>

          {cities.length === 0 ? (
            <EmptyState
              icon={<Stamp size={20} />}
              title="还没有城市卡片"
              hint="打卡或从照片导入带定位的城市后，会自动生成城市封面卡与邮戳。"
            />
          ) : (
            cityGroups.map((group) => (
              <section key={group.countryName} className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <Flag size={14} className="text-ink-3" />
                  <h2 className="section-label">{group.countryName}</h2>
                  <span className="text-caption tabular-nums text-ink-3">{group.list.length}</span>
                  <span className="h-px flex-1 bg-line" />
                </div>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                  {group.list.map((city) => {
                    const cover = customCovers[city.key] || autoCovers[city.key]
                    const usePhoto = settings.coverStyle === 'photo' && cover
                    const checked = checkedCities.has(city.key)
                    return (
                      <div
                        key={city.key}
                        className={cn(
                          'card relative overflow-hidden p-0 transition-shadow',
                          selectMode && checked && 'ring-2 ring-accent',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (selectMode) toggleSelectCity(city.key)
                            else setSelectedCity(city)
                          }}
                          className="block w-full text-left"
                        >
                          {usePhoto ? (
                            <div className="relative h-28 w-full overflow-hidden bg-paper-2">
                              <img src={cover} alt={city.city} className="h-full w-full object-cover" />
                              <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/15 to-transparent" />
                              <div className="absolute bottom-2.5 left-3 right-3 text-white">
                                <p className="truncate text-body font-semibold">{city.city}</p>
                                <p className="text-caption text-white/80">
                                  {city.countryName !== '中国' ? `${city.countryName} · ` : ''}
                                  {city.count} 次记录
                                </p>
                              </div>
                            </div>
                          ) : (
                            <div className="flex h-28 items-center gap-3 bg-paper-2/60 px-3">
                              <StampSeal code={city.city.slice(0, 2)} label={city.countryCode || 'CN'} />
                              <div className="min-w-0">
                                <p className="truncate text-body font-semibold text-ink">{city.city}</p>
                                <p className="mt-0.5 text-caption text-ink-3">{city.province || city.countryName}</p>
                                <p className="mt-1 text-caption tabular-nums text-accent">{city.count} 次记录</p>
                              </div>
                            </div>
                          )}
                          <div className="flex items-center justify-between px-3 py-2 text-caption text-ink-3">
                            <span>首次到访</span>
                            <span className="tabular-nums">{formatDate(city.firstVisitedAt)}</span>
                          </div>
                        </button>

                        {!selectMode ? (
                          <button
                            type="button"
                            aria-label={`${city.city} 更多操作`}
                            onClick={() => setCityMenu(city)}
                            className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/35 text-white backdrop-blur"
                            style={usePhoto ? undefined : { background: 'var(--color-surface)', color: 'var(--color-ink-2)' }}
                          >
                            <DotsThreeVertical size={15} />
                          </button>
                        ) : (
                          <span
                            className={cn(
                              'pointer-events-none absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-md border',
                              checked ? 'border-accent bg-accent text-white' : 'border-line bg-surface',
                            )}
                          >
                            {checked ? <Check size={14} weight="bold" /> : null}
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      ) : null}

      {tab === 'countries' ? (
        <div className="space-y-5">
          <div className="space-y-3 lg:grid lg:grid-cols-[1.2fr_1fr] lg:gap-4 lg:space-y-0">
            <WorldMap visitedCodes={visitedCodes} dots={overseasDots} />
            <div className="panel flex flex-col justify-center p-4">
              <p className="section-label">国家与地区</p>
              <p className="mt-2 text-body-sm leading-6 text-ink-2">
                已点亮 {visitedCodes.size} 个国家 / 地区（含港澳台并入中国口径），足迹覆盖 {cities.length} 座城市。
                点击地图上的国家或下方邮票卡可查看该国家/地区的城市与足迹明细。
              </p>
            </div>
          </div>
          {countryYearGroups.length === 0 ? (
            <EmptyState icon={<GlobeHemisphereWest size={20} />} title="还没有国家记录" hint="打卡后会按首次到访年份生成年份邮票。" />
          ) : (
            countryYearGroups.map((group) => (
              <section key={group.year} className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <h2 className="text-body-sm font-semibold text-ink">{group.year} 年首次到达</h2>
                  <span className="text-caption tabular-nums text-ink-3">{group.list.length}</span>
                  <span className="h-px flex-1 bg-line" />
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {group.list.map((c) => (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() => setSelectedCountry(c)}
                      className="card press flex flex-col items-center p-4 text-center"
                    >
                      <StampSeal code={c.code.length === 2 ? c.code : c.name.slice(0, 2)} label={c.continent || 'TRAVEL'} size={74} />
                      <p className="mt-3 line-clamp-1 text-body-sm font-semibold text-ink">{c.name}</p>
                      <p className="mt-1 text-caption text-ink-3">
                        {c.code === 'CN'
                          ? `${c.provinceCount} 个省级地区 · ${c.cityCount} 城`
                          : `${c.cityCount} 座城市`}
                      </p>
                      <p className="mt-1 text-caption tabular-nums text-ink-3">{formatDate(c.firstVisitedAt)}</p>
                    </button>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      ) : null}

      {tab === 'tracks' ? <TrackListPanel /> : null}

      {tab === 'timeline' ? (
        !settings.timelineVisible ? (
          <EmptyState
            icon={<ListBullets size={20} />}
            title="时间线展示已关闭"
            hint="关闭后这里不再展示往年与历史时间轴记录，城市、地图与统计不受影响。"
            action={
              <button type="button" className="btn-primary mt-1" onClick={() => setSettingsOpen(true)}>
                打开足迹设置
              </button>
            }
          />
        ) : (
          <div className="space-y-3">
            <label className="relative block">
              <MagnifyingGlass
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
              />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={tr('搜索地点、城市或备注')}
                className="input h-10 pl-8 pr-8 text-body-sm"
              />
              {query ? (
                <button
                  type="button"
                  aria-label={tr('清除')}
                  onClick={() => setQuery('')}
                  className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-ink-3 hover:text-ink"
                >
                  <X size={12} />
                </button>
              ) : null}
            </label>

            {cityFilterOptions.length > 0 ? (
              <div className="hide-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1">
                <button
                  type="button"
                  onClick={() => setCityFilter('')}
                  className={cn('chip shrink-0 px-2.5 py-1 text-caption', !cityFilter && 'chip-active')}
                >
                  {tr('全部')}
                </button>
                {cityFilterOptions.slice(0, 16).map(([city, count]) => (
                  <button
                    key={city}
                    type="button"
                    onClick={() => setCityFilter(cityFilter === city ? '' : city)}
                    className={cn(
                      'chip shrink-0 px-2.5 py-1 text-caption',
                      (cityFilter === city || (cityFilter && normalizeCityKey(cityFilter) === normalizeCityKey(city))) &&
                        'chip-active',
                    )}
                  >
                    {city}
                    <span className="ml-1 tabular-nums opacity-70">{count}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {timeline.length === 0 ? (
              <EmptyState
                icon={<MagnifyingGlass size={20} />}
                title={tr('没有匹配的足迹')}
                hint={tr('换个关键词，或清空筛选再看。')}
                action={
                  <button
                    type="button"
                    className="btn-ghost mt-1"
                    onClick={() => {
                      setQuery('')
                      setCityFilter('')
                    }}
                  >
                    {tr('清空筛选')}
                  </button>
                }
              />
            ) : (
              <div className="space-y-5">
                {timeline.map((group) => (
                  <section key={group.key}>
                    <header className="mb-2 flex items-center gap-2">
                      <CalendarDots size={14} className="text-ink-3" />
                      <h2 className="text-body-sm font-semibold text-ink">{monthTitle(group.key)}</h2>
                      <span className="text-caption tabular-nums text-ink-3">{group.list.length}</span>
                      <span className="h-px flex-1 bg-line" />
                    </header>
                    <div className="space-y-2.5">
                      {group.list.map((footprint) => (
                        <div key={footprint.id} className="timeline-item">
                          <span className="timeline-dot" aria-hidden="true" />
                          <FootprintRow footprint={footprint} onDelete={() => setPendingDelete(footprint)} />
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        )
      ) : null}

      {/* 省份明细 */}
      <Sheet
        open={selectedProvince !== null}
        title={
          selectedProvince
            ? tr('{place} · {n} 个地点', { place: selectedProvince.name, n: selectedProvince.places.length })
            : ''
        }
        onClose={() => setSelectedProvince(null)}
      >
        <div className="space-y-3">
          {selectedProvince && selectedProvince.cities.length > 0
            ? selectedProvince.cities.map((cityVisit) => (
                <section key={cityVisit.city.name} className="rounded-2xl border border-line p-3">
                  <header className="flex items-baseline justify-between gap-2">
                    <p className="min-w-0 truncate text-body font-medium text-ink">{cityVisit.city.name}</p>
                    <span className="shrink-0 text-caption text-ink-3">
                      {tr('{n} 个地点', { n: cityVisit.places.length })}
                    </span>
                  </header>
                  {cityVisit.districts.size > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {[...cityVisit.districts.entries()].map(([name, list]) => (
                        <span key={name} className="rounded-full bg-paper-2 px-2 py-0.5 text-caption text-ink-2">
                          {name} · {list.length}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-2 space-y-1.5">
                    {cityVisit.places.map((footprint) => (
                      <FootprintRow
                        key={footprint.id}
                        footprint={footprint}
                        onDelete={() => {
                          setSelectedProvince(null)
                          setPendingDelete(footprint)
                        }}
                      />
                    ))}
                  </div>
                </section>
              ))
            : selectedProvince?.places.map((footprint) => (
                <FootprintRow
                  key={footprint.id}
                  footprint={footprint}
                  onDelete={() => {
                    setSelectedProvince(null)
                    setPendingDelete(footprint)
                  }}
                />
              ))}
        </div>
      </Sheet>

      {/* 国家明细 */}
      <Sheet
        open={selectedCountry !== null}
        title={selectedCountry ? `${selectedCountry.name} · ${selectedCountry.cityCount} 城` : ''}
        onClose={() => setSelectedCountry(null)}
      >
        {selectedCountry ? (
          <div className="space-y-4">
            {selectedCountry.code.length === 2 ? (
              <WorldMap singleCode={selectedCountry.code} />
            ) : null}
            <p className="text-note text-ink-3">
              {selectedCountry.continent ? `${selectedCountry.continent} · ` : ''}首次到访{' '}
              {formatDate(selectedCountry.firstVisitedAt)} · 共 {selectedCountry.count} 个打卡地点
            </p>
            <section className="space-y-2">
              <h3 className="section-label">城市</h3>
              <div className="space-y-2">
                {selectedCountry.cities.map((city) => (
                  <button
                    key={city.key}
                    type="button"
                    onClick={() => {
                      setSelectedCountry(null)
                      setSelectedCity(city)
                    }}
                    className="flex w-full items-center justify-between rounded-xl border border-line px-3 py-2.5 text-left"
                  >
                    <span className="text-body-sm text-ink">{city.city}</span>
                    <span className="text-caption text-ink-3">{city.count} 次 · 看详情 →</span>
                  </button>
                ))}
              </div>
            </section>
            <section className="space-y-2">
              <h3 className="section-label">足迹明细</h3>
              <div className="space-y-2">
                {selectedCountry.places.map((fp) => (
                  <FootprintRow
                    key={fp.id}
                    footprint={fp}
                    onDelete={() => {
                      setSelectedCountry(null)
                      setPendingDelete(fp)
                    }}
                  />
                ))}
              </div>
            </section>
          </div>
        ) : null}
      </Sheet>

      {/* 城市明细 */}
      <Sheet
        open={selectedCity !== null}
        title={selectedCity ? `${selectedCity.city} · ${selectedCity.count} 次记录` : ''}
        onClose={() => setSelectedCity(null)}
      >
        {selectedCity ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <button type="button" className="chip px-3 py-1.5 text-caption" onClick={() => jumpToTimelineCity(selectedCity)}>
                查看该城时间线
              </button>
              <button
                type="button"
                className="chip px-3 py-1.5 text-caption"
                onClick={() => {
                  coverTargetKeyRef.current = selectedCity.key
                  coverInputRef.current?.click()
                }}
              >
                更换封面
              </button>
              {customCovers[selectedCity.key] ? (
                <button
                  type="button"
                  className="chip px-3 py-1.5 text-caption"
                  onClick={() => {
                    void setMeta(cityCoverKey(selectedCity.key), '').then(() => {
                      setCustomCovers((prev) => {
                        const next = { ...prev }
                        delete next[selectedCity.key]
                        return next
                      })
                      toast('已恢复自动匹配封面')
                    })
                  }}
                >
                  恢复默认封面
                </button>
              ) : null}
            </div>
            <div className="space-y-2">
              {selectedCity.places.map((fp) => (
                <FootprintRow
                  key={fp.id}
                  footprint={fp}
                  onDelete={() => {
                    setSelectedCity(null)
                    setPendingDelete(fp)
                  }}
                />
              ))}
            </div>
          </div>
        ) : null}
      </Sheet>

      {/* 城市 ⋮ 菜单 */}
      <Sheet open={cityMenu !== null} title={cityMenu?.city || ''} onClose={() => setCityMenu(null)}>
        {cityMenu ? (
          <div className="space-y-2">
            <button
              type="button"
              className="btn-ghost w-full justify-start"
              onClick={() => {
                const target = cityMenu
                setCityMenu(null)
                setSelectedCity(target)
              }}
            >
              查看该城足迹（{cityMenu.count}）
            </button>
            <button
              type="button"
              className="btn-ghost w-full justify-start"
              onClick={() => {
                coverTargetKeyRef.current = cityMenu.key
                setCityMenu(null)
                coverInputRef.current?.click()
              }}
            >
              从本地照片更换封面
            </button>
            {customCovers[cityMenu.key] ? (
              <button
                type="button"
                className="btn-ghost w-full justify-start"
                onClick={() => {
                  const key = cityMenu.key
                  setCityMenu(null)
                  void setMeta(cityCoverKey(key), '').then(() => {
                    setCustomCovers((prev) => {
                      const next = { ...prev }
                      delete next[key]
                      return next
                    })
                    toast('已恢复自动匹配封面')
                  })
                }}
              >
                恢复自动匹配封面
              </button>
            ) : null}
            <button
              type="button"
              className="btn-ghost w-full justify-start text-danger"
              onClick={() => {
                setCheckedCities(new Set([cityMenu.key]))
                setCityMenu(null)
                setConfirmBatchDelete(true)
              }}
            >
              <Trash size={15} />
              删除该城市的 {cityMenu.count} 条足迹
            </button>
          </div>
        ) : null}
      </Sheet>

      {/* 4 页使用指南 */}
      <Sheet
        open={guideOpen}
        title="足迹使用指南"
        onClose={closeGuide}
        footer={
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              {GUIDE_PAGES.map((_, index) => (
                <span
                  key={index}
                  className={cn('h-1.5 rounded-full transition-all', index === guidePage ? 'w-5 bg-accent' : 'w-1.5 bg-line')}
                />
              ))}
            </div>
            <div className="flex items-center gap-2">
              {guidePage > 0 ? (
                <button type="button" className="btn-ghost px-3" onClick={() => setGuidePage(guidePage - 1)}>
                  上一页
                </button>
              ) : null}
              {guidePage < GUIDE_PAGES.length - 1 ? (
                <button type="button" className="btn-primary px-5" onClick={() => setGuidePage(guidePage + 1)}>
                  下一页
                </button>
              ) : (
                <button type="button" className="btn-primary px-5" onClick={closeGuide}>
                  知道了
                </button>
              )}
            </div>
          </div>
        }
      >
        <div className="space-y-3 py-2">
          <p className="page-kicker">Guide {guidePage + 1} / {GUIDE_PAGES.length}</p>
          <h3 className="text-title font-semibold text-ink">{GUIDE_PAGES[guidePage].title}</h3>
          <p className="text-body-sm leading-7 text-ink-2">{GUIDE_PAGES[guidePage].body}</p>
        </div>
      </Sheet>

      {/* 足迹设置 */}
      <Sheet open={settingsOpen} title="足迹设置" onClose={() => setSettingsOpen(false)}>
        <div className="space-y-5">
          <section className="card p-4">
            <h3 className="section-label mb-2">记录开关</h3>
            <ToggleRow
              title="自动打卡"
              desc="定位到新城市时自动记录足迹；常驻地与冷却期内不打卡。可在「我的」页设置常驻地。"
              checked={autoEnabled}
              onChange={(next) => void changeAutoCheckin(next)}
            />
            <div className="h-px bg-line" />
            <ToggleRow
              title="时间轴展示"
              desc="关闭后「时间线」页不展示往年与历史时间轴记录。"
              checked={settings.timelineVisible}
              onChange={(next) => setSettings(setFootprintSettings({ timelineVisible: next }))}
            />
          </section>

          <section className="card p-4">
            <h3 className="section-label mb-3">展示与地图样式</h3>
            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  { value: 'photo', title: '照片封面', desc: '自动匹配城市照片，也可手动更换' },
                  { value: 'stamp', title: '邮戳印章', desc: '纸感邮戳卡片，更克制清爽' },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setSettings(setFootprintSettings({ coverStyle: option.value }))}
                  className={cn(
                    'rounded-2xl border p-3 text-left transition-colors',
                    settings.coverStyle === option.value
                      ? 'border-accent bg-accent/5'
                      : 'border-line bg-surface',
                  )}
                >
                  <div className="mb-2 flex h-14 items-center justify-center rounded-xl bg-paper-2">
                    {option.value === 'photo' ? (
                      <ImageSquare size={24} className="text-accent" />
                    ) : (
                      <StampSeal code="旅" size={44} />
                    )}
                  </div>
                  <p className="text-body-sm font-medium text-ink">{option.title}</p>
                  <p className="mt-0.5 text-caption leading-4 text-ink-3">{option.desc}</p>
                </button>
              ))}
            </div>
          </section>

          <section className="card p-4">
            <h3 className="section-label mb-2">隐私说明</h3>
            <p className="text-note leading-6 text-ink-2">
              足迹默认仅自己可见并保存在本机；关联了共享旅程（带 tripId）的足迹会随旅程同步给同行成员。
              「定位与位置诊断」页仅将坐标保存在内存中用于当次展示，不写入磁盘、不上传云端（你主动点逆地理或高德跳转时除外）。
            </p>
          </section>

          <section className="card space-y-2 p-4">
            <h3 className="section-label mb-2 text-danger">清除数据</h3>
            <button
              type="button"
              className="btn-ghost w-full justify-between text-danger"
              onClick={() => setConfirmClearTracks(true)}
            >
              <span>清除所有轨迹</span>
              <span className="text-caption">{tracks.length} 条</span>
            </button>
            <button
              type="button"
              className="btn-ghost w-full justify-between text-danger"
              onClick={() => setConfirmClearFootprints(true)}
            >
              <span>清空所有足迹</span>
              <span className="text-caption">{footprints.length} 条</span>
            </button>
          </section>
        </div>
      </Sheet>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={tr('删除这个足迹？')}
        message={pendingDelete ? tr('「{name}」会从足迹中移除。', { name: pendingDelete.placeName }) : ''}
        onClose={() => setPendingDelete(null)}
        onConfirm={async () => {
          if (!pendingDelete) return
          await deleteFootprint(pendingDelete.id)
          bump()
          toast(tr('足迹已删除'))
        }}
      />

      <ConfirmDialog
        open={confirmBatchDelete}
        title="删除所选城市的足迹？"
        message={`将从足迹中移除 ${checkedCities.size} 个城市的全部打卡记录（仅删除足迹，不影响关联照片本身）。`}
        confirmText="确认删除"
        onClose={() => setConfirmBatchDelete(false)}
        onConfirm={async () => {
          await deleteSelectedCities()
        }}
      />

      <ConfirmDialog
        open={confirmClearTracks}
        title="清除所有轨迹？"
        message={`将删除本机及同步范围内的全部 ${tracks.length} 条轨迹记录，此操作不可撤销。`}
        confirmText="清除所有轨迹"
        onClose={() => setConfirmClearTracks(false)}
        onConfirm={async () => {
          await clearAllTracks()
          setConfirmClearTracks(false)
          bump()
          toast('已清除所有轨迹')
        }}
      />

      <ConfirmDialog
        open={confirmClearFootprints}
        title="清空所有足迹？"
        message={`将删除全部 ${footprints.length} 条足迹打卡记录，此操作不可撤销。`}
        confirmText="清空所有足迹"
        onClose={() => setConfirmClearFootprints(false)}
        onConfirm={async () => {
          await clearAllFootprints()
          setConfirmClearFootprints(false)
          bump()
          toast('已清空所有足迹')
        }}
      />
    </div>
  )
}
