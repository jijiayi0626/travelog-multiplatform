import { useMemo, useState } from 'react'
import { ArrowLeft, CaretLeft, CaretRight, ShareNetwork } from '@phosphor-icons/react'
import type { Footprint, Moment, Track } from '../lib/types'
import { listFootprints, listTracks } from '../lib/repo'
import { listAllMoments } from '../lib/repo'
import { addDays, downloadText, startOfDay } from '../lib/utils'
import { getAutoCheckinSettings } from '../lib/autocheckin'
import { haversineMeters, formatDuration, TRACK_MODE_LABEL, trackPolylinePoints } from '../lib/track'
import { summarizeCities, summarizeCountries } from '../lib/footprint-stats'
import { findCityGeo } from '../lib/geoCities'
import { loadCityGeoPack, matchTownForPoint, type CityGeoPack } from '../lib/geoPacks'
import { useEffect } from 'react'
import { useLoader } from '../lib/hooks'
import { useNav, useToast } from '../lib/app-context'
import { IconButton, SegmentedTabs } from '../components/ui'
import { cn } from '../lib/cn'

type PeriodMode = 'week' | 'month'

function mondayOfWeek(ts: number): number {
  const day0 = startOfDay(ts)
  const d = new Date(day0).getDay()
  const diff = d === 0 ? -6 : 1 - d
  return addDays(day0, diff)
}

function dayRangeLabel(start: number, end: number): string {
  const fmt = (t: number) => new Date(t).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
  return `${fmt(start)} – ${fmt(end - 1)}`
}

export function FootprintReportPage() {
  const nav = useNav()
  const toast = useToast()
  const { data: footprints } = useLoader(() => listFootprints(), [] as Footprint[], 'footprints')
  const { data: tracks } = useLoader(() => listTracks(), [] as Track[], 'tracks')
  const { data: moments } = useLoader(() => listAllMoments(), [] as Moment[], 'moments')

  const [mode, setMode] = useState<PeriodMode>('week')
  const [anchor, setAnchor] = useState(() => Date.now())
  const [townSet, setTownSet] = useState<Set<string>>(new Set())
  const [townNote, setTownNote] = useState('')

  const period = useMemo(() => {
    const now = Date.now()
    let start: number
    let end: number
    if (mode === 'week') {
      start = mondayOfWeek(anchor)
      end = addDays(start, 7)
    } else {
      const d = new Date(anchor)
      start = new Date(d.getFullYear(), d.getMonth(), 1).getTime()
      end = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()
    }
    const days: number[] = []
    for (let t = start; t < end; t = addDays(t, 1)) days.push(t)
    const isCurrent = now >= start && now < end
    const canNext = now >= end
    return { start, end: Math.min(end, now + 1), fullEnd: end, days, isCurrent, canNext, label: mode === 'week' ? `${new Date(start).getFullYear()}年 ${dayRangeLabel(start, end)}` : `${new Date(start).getFullYear()} 年 ${new Date(start).getMonth() + 1} 月` }
  }, [mode, anchor])

  const periodFootprints = useMemo(
    () => footprints.filter((f) => f.visitedAt >= period.start && f.visitedAt < period.end),
    [footprints, period],
  )
  const periodTracks = useMemo(
    () => tracks.filter((t) => t.startedAt < period.end && t.endedAt >= period.start),
    [tracks, period],
  )

  // 角落口径：加载本期涉及城市的边界包，点测出覆盖的行政街镇集合
  useEffect(() => {
    let alive = true
    const run = async () => {
      const names = new Set<string>()
      const keysToLoad = new Set<string>()
      for (const fp of periodFootprints) {
        if (fp.township) names.add(`${fp.district || ''}:${fp.township}`)
      }
      const cityKeys = new Map<string, { name: string; province?: string }>()
      for (const fp of periodFootprints) {
        if (!fp.city) continue
        const meta = findCityGeo(fp.city, fp.province)
        if (meta) {
          keysToLoad.add(meta.adcode)
          cityKeys.set(meta.adcode, { name: meta.name })
        }
      }
      if (keysToLoad.size === 0) {
        if (alive) {
          setTownSet(names)
          setTownNote('')
        }
        return
      }
      const packs = new Map<string, CityGeoPack | null>()
      for (const ad of Array.from(keysToLoad).slice(0, 6)) {
        packs.set(ad, await loadCityGeoPack(ad))
      }
      if (!alive) return
      let polygonMatched = names.size
      for (const fp of periodFootprints) {
        for (const [, pack] of packs) {
          if (!pack) continue
          const town = matchTownForPoint(pack, fp.longitude, fp.latitude, fp.township)
          if (town) {
            names.add(`${town.d}:${town.n}`)
            polygonMatched++
          }
          break
        }
      }
      setTownSet(names)
      setTownNote(polygonMatched > 0 ? '按街镇边界点测去重' : '按已记录的街镇字段去重')
    }
    void run()
    return () => {
      alive = false
    }
  }, [periodFootprints])

  const cities = useMemo(() => summarizeCities(periodFootprints), [periodFootprints])
  const countries = useMemo(() => summarizeCountries(periodFootprints), [periodFootprints])

  const dailyKm = useMemo(() => {
    return period.days.map((day) => {
      const next = addDays(day, 1)
      let meters = 0
      for (const tr of periodTracks) {
        if (tr.durationMs <= 0) {
          if (tr.startedAt >= day && tr.startedAt < next) meters += tr.distanceMeters
          continue
        }
        const overlapStart = Math.max(day, tr.startedAt)
        const overlapEnd = Math.min(next, tr.endedAt)
        if (overlapEnd > overlapStart) meters += tr.distanceMeters * ((overlapEnd - overlapStart) / tr.durationMs)
      }
      return { day, km: meters / 1000 }
    })
  }, [period, periodTracks])
  const maxKm = Math.max(0.5, ...dailyKm.map((d) => d.km))
  const totalKm = periodTracks.reduce((acc, t) => acc + t.distanceMeters, 0) / 1000

  const longestTrack = useMemo(
    () => periodTracks.slice().sort((a, b) => b.distanceMeters - a.distanceMeters)[0],
    [periodTracks],
  )

  // 日历：周一开头，包含周首补位
  const calendar = useMemo(() => {
    const days: Array<{ date: number; inPeriod: boolean }> = []
    if (mode === 'week') {
      return period.days.map((d) => ({ date: d, inPeriod: true }))
    }
    const firstDay = period.days[0]
    const firstDow = new Date(firstDay).getDay()
    const lead = firstDow === 0 ? 6 : firstDow - 1
    for (let i = lead; i > 0; i--) days.push({ date: addDays(firstDay, -i), inPeriod: false })
    for (const d of period.days) days.push({ date: d, inPeriod: true })
    while (days.length % 7 !== 0) days.push({ date: addDays(days[days.length - 1].date, 1), inPeriod: false })
    return days
  }, [mode, period.days])

  const activeDaySet = useMemo(() => {
    const set = new Set<number>()
    for (const fp of periodFootprints) set.add(startOfDay(fp.visitedAt))
    for (const tr of periodTracks) set.add(startOfDay(tr.startedAt))
    for (const m of moments) {
      if ((m.photos?.length || 0) > 0 || m.latitude !== 0) set.add(startOfDay(m.createdAt))
    }
    return set
  }, [periodFootprints, periodTracks, moments])

  const photoByDay = useMemo(() => {
    const map = new Map<number, string>()
    for (const m of moments) {
      if (!m.photos?.length) continue
      const day = startOfDay(m.createdAt)
      if (!map.has(day)) map.set(day, m.photos[0].src)
    }
    return map
  }, [moments])

  const exploreDays = period.days.filter((d) => activeDaySet.has(d)).length

  // 极值统计：最远相对常驻地（无则相对本期首个坐标点）
  const anchorPoint = useMemo(() => {
    const s = getAutoCheckinSettings()
    if (s.homeLat !== undefined && s.homeLng !== undefined) return { lat: s.homeLat, lng: s.homeLng, label: '常驻地' }
    const first = periodFootprints[periodFootprints.length - 1] || footprints[footprints.length - 1]
    if (first && (first.latitude !== 0 || first.longitude !== 0)) return { lat: first.latitude, lng: first.longitude, label: first.city || '首个地点' }
    return null
  }, [periodFootprints, footprints])

  const farthestCountry = useMemo(() => {
    if (!anchorPoint) return null
    let best: { name: string; km: number } | null = null
    for (const c of countries) {
      const withCoord = c.places.filter((p) => p.latitude !== 0 || p.longitude !== 0)
      if (!withCoord.length) continue
      const lat = withCoord.reduce((acc, p) => acc + p.latitude, 0) / withCoord.length
      const lng = withCoord.reduce((acc, p) => acc + p.longitude, 0) / withCoord.length
      const km = haversineMeters(anchorPoint.lat, anchorPoint.lng, lat, lng) / 1000
      if (!best || km > best.km) best = { name: c.name, km }
    }
    return best
  }, [countries, anchorPoint])

  const farthestCity = useMemo(() => {
    if (!anchorPoint) return null
    let best: { name: string; km: number } | null = null
    for (const c of cities) {
      const p = c.places.find((item) => item.latitude !== 0 || item.longitude !== 0)
      if (!p) continue
      const km = haversineMeters(anchorPoint.lat, anchorPoint.lng, p.latitude, p.longitude) / 1000
      if (!best || km > best.km) best = { name: c.city, km }
    }
    return best
  }, [cities, anchorPoint])

  const latestOuting = useMemo(() => {
    let best: { label: string; text: string } | null = null
    for (const fp of periodFootprints) {
      const d = new Date(fp.visitedAt)
      const secOfDay = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()
      if (secOfDay < 300) continue // 排除手动打卡默认的零点 00:00
      const text = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      if (!best || text > best.text) best = { label: fp.placeName || fp.city, text }
    }
    return best
  }, [periodFootprints])

  const shareSummary = () => {
    const lines = [
      `【旅记足迹报告】${period.label}`,
      `国家/地区 ${countries.length} · 城市 ${cities.length} · 街镇角落 ${townSet.size} · 地点 ${periodFootprints.length}`,
      `轨迹里程 ${totalKm.toFixed(1)} km · 探索 ${exploreDays} 天`,
      farthestCountry ? `最远国家：${farthestCountry.name}（约 ${farthestCountry.km.toFixed(0)} km）` : '',
      farthestCity ? `最远城市：${farthestCity.name}（约 ${farthestCity.km.toFixed(0)} km）` : '',
      latestOuting ? `最晚出行：${latestOuting.text}（${latestOuting.label}）` : '',
    ].filter(Boolean)
    const text = lines.join('\n')
    void navigator.clipboard?.writeText(text).then(
      () => toast('报告摘要已复制，可粘贴分享'),
      () => downloadText('footprint-report.txt', text),
    )
  }

  return (
    <div className="mx-auto w-full max-w-[860px] space-y-4 pb-10">
      <div className="flex items-center justify-between gap-2.5 pt-3">
        <div className="flex items-center gap-2.5">
          <IconButton label="返回" onClick={() => nav.back()}>
            <ArrowLeft size={18} />
          </IconButton>
          <span className="text-note text-ink-3">足迹 / <span className="text-ink-2">足迹报告</span></span>
        </div>
        <button type="button" className="btn-ghost h-9 px-3 text-note" onClick={shareSummary}>
          <ShareNetwork size={15} /> 复制摘要
        </button>
      </div>

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="page-kicker">Footprint report</p>
          <h1 className="page-title mt-1">足迹报告</h1>
        </div>
        <SegmentedTabs
          value={mode}
          onChange={(v) => {
            setMode(v)
            setAnchor(Date.now())
          }}
          options={[
            { value: 'week', label: '周报' },
            { value: 'month', label: '月报' },
          ]}
        />
      </header>

      {/* 周期步进 */}
      <div className="card flex items-center justify-between px-3 py-2.5">
        <IconButton label="上一周期" onClick={() => setAnchor(addDays(period.start, mode === 'week' ? -3 : -12))}>
          <CaretLeft size={18} />
        </IconButton>
        <div className="text-center">
          <p className="text-body font-semibold text-ink">{period.label}</p>
          {period.isCurrent ? <p className="text-caption text-accent">本{mode === 'week' ? '周' : '月'}进行中</p> : null}
        </div>
        <IconButton label="下一周期" onClick={() => period.canNext && setAnchor(addDays(period.start, mode === 'week' ? 7 : 28))}>
          <span className={period.canNext ? '' : 'opacity-30'}>
            <CaretRight size={18} />
          </span>
        </IconButton>
      </div>

      {/* 四宫格 KPI */}
      <section className="cover-0 relative overflow-hidden rounded-[1.6rem] p-5 text-white">
        <div className="cover-texture pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="relative">
          <p className="text-caption uppercase tracking-[0.2em] text-[var(--on-cover-muted)]">
            {mode === 'week' ? 'Weekly footprints' : 'Monthly footprints'}
          </p>
          <div className="mt-4 grid grid-cols-4 gap-3 text-center">
            <div>
              <p className="text-3xl font-semibold tabular-nums">{countries.length}</p>
              <p className="mt-1 text-caption text-[var(--on-cover-muted)]">国家/地区</p>
            </div>
            <div>
              <p className="text-3xl font-semibold tabular-nums">{cities.length}</p>
              <p className="mt-1 text-caption text-[var(--on-cover-muted)]">城市</p>
            </div>
            <div>
              <p className="text-3xl font-semibold tabular-nums">{townSet.size}</p>
              <p className="mt-1 text-caption text-[var(--on-cover-muted)]">角落</p>
            </div>
            <div>
              <p className="text-3xl font-semibold tabular-nums">{periodFootprints.length}</p>
              <p className="mt-1 text-caption text-[var(--on-cover-muted)]">地点</p>
            </div>
          </div>
          <p className="mt-3 text-caption text-[var(--on-cover-muted)]">
            {townNote || '角落指足迹覆盖的街道/乡镇数量'} · 里程 {totalKm.toFixed(1)} km
          </p>
        </div>
      </section>

      {/* 里程与柱图 */}
      <section className="card space-y-3 p-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-body-lg font-semibold text-ink">里程与探索</h2>
          <p className="text-note text-ink-2">
            轨迹里程 <strong className="tabular-nums text-ink">{totalKm.toFixed(1)}</strong> km · 探索 <strong className="tabular-nums text-ink">{exploreDays}</strong> 天
          </p>
        </div>
        {totalKm > 0 ? (
          <div className="flex h-24 items-end gap-[3px] pt-2">
            {dailyKm.map((d) => (
              <div key={d.day} className="flex h-full flex-1 flex-col items-center justify-end" title={`${new Date(d.day).getMonth() + 1}/${new Date(d.day).getDate()}：${d.km.toFixed(1)} km`}>
                <div className="flex h-20 w-full items-end justify-center">
                  <div
                    className={cn('w-full max-w-5 rounded-t-sm', d.km > 0 ? 'bg-accent' : 'bg-paper-2')}
                    style={{ height: d.km > 0 ? `${Math.max(10, (d.km / maxKm) * 80)}px` : '4px' }}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="py-3 text-note text-ink-3">本期还没有轨迹里程。去「足迹 → 轨迹」开始记录或导入 GPX/KML。</p>
        )}

        {longestTrack ? (
          <button
            type="button"
            className="press flex w-full items-center gap-3 rounded-2xl bg-paper-2/70 p-3 text-left"
            onClick={() => nav.navigate({ name: 'trackDetail', id: longestTrack.id })}
          >
            <svg viewBox="0 0 120 64" className="h-14 w-24 shrink-0 rounded-lg bg-paper">
              <polyline
                points={trackPolylinePoints(longestTrack.points, 120, 64, 8)}
                fill="none"
                stroke="var(--color-accent)"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            </svg>
            <div className="min-w-0 flex-1">
              <p className="text-caption text-ink-3">本期最长轨迹</p>
              <p className="mt-0.5 truncate text-body font-semibold text-ink">{longestTrack.name}</p>
              <p className="mt-0.5 text-note tabular-nums text-ink-2">
                {(longestTrack.distanceMeters / 1000).toFixed(2)} km · {formatDuration(longestTrack.durationMs)} · {TRACK_MODE_LABEL[longestTrack.mode]}
              </p>
            </div>
          </button>
        ) : null}
      </section>

      {/* 探索日历 */}
      <section className="card p-4">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-body-lg font-semibold text-ink">{exploreDays} 天探索新世界</h2>
          <span className="text-caption text-ink-3">含足迹、轨迹或带图记录的日子</span>
        </div>
        <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] text-ink-3">
          {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
            <span key={w} className="py-1">{w}</span>
          ))}
          {calendar.map((cell) => {
            const active = cell.inPeriod && activeDaySet.has(startOfDay(cell.date))
            const photo = cell.inPeriod ? photoByDay.get(startOfDay(cell.date)) : undefined
            const future = cell.date > Date.now()
            return (
              <div
                key={cell.date}
                className={cn(
                  'relative aspect-square overflow-hidden rounded-lg border text-[11px]',
                  !cell.inPeriod && 'border-transparent opacity-25',
                  cell.inPeriod && (active ? 'border-accent/40' : 'border-line/60'),
                )}
              >
                {photo ? <img src={photo} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" /> : null}
                <span
                  className={cn(
                    'absolute inset-0 flex items-start justify-start p-1 font-semibold tabular-nums',
                    photo ? 'bg-gradient-to-b from-black/55 to-transparent text-white' : active ? 'bg-accent-soft/60 text-accent' : 'text-ink-3',
                    future && cell.inPeriod && 'text-ink-3/50',
                  )}
                >
                  {new Date(cell.date).getDate()}
                </span>
              </div>
            )
          })}
        </div>
      </section>

      {/* 三格极值 */}
      <section className="grid grid-cols-3 gap-2.5">
        <div className="card p-3.5">
          <p className="text-caption text-ink-3">最远国家</p>
          <p className="mt-1.5 truncate text-body font-semibold text-ink" title={farthestCountry?.name}>{farthestCountry?.name || '—'}</p>
          <p className="mt-1 text-caption tabular-nums text-ink-3">
            {farthestCountry ? `约 ${farthestCountry.km.toFixed(0)} km` : '本期暂无'}
          </p>
        </div>
        <div className="card p-3.5">
          <p className="text-caption text-ink-3">最远城市</p>
          <p className="mt-1.5 truncate text-body font-semibold text-ink" title={farthestCity?.name}>{farthestCity?.name || '—'}</p>
          <p className="mt-1 text-caption tabular-nums text-ink-3">
            {farthestCity ? `约 ${farthestCity.km.toFixed(0)} km` : '本期暂无'}
          </p>
        </div>
        <div className="card p-3.5">
          <p className="text-caption text-ink-3">最晚出行</p>
          <p className="mt-1.5 truncate text-body font-semibold tabular-nums text-ink">{latestOuting?.text || '—'}</p>
          <p className="mt-1 truncate text-caption text-ink-3" title={latestOuting?.label}>{latestOuting?.label || '本期暂无'}</p>
        </div>
      </section>
      <p className="px-1 text-caption leading-5 text-ink-3">
        口径说明：最远国家/城市以{anchorPoint ? `「${anchorPoint.label}」` : '本期中心点'}为基准，按代表点球面距离计算；最晚出行排除手动打卡默认的 00:00 整点记录。
      </p>
    </div>
  )
}
