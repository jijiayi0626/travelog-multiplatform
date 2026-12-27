import { useEffect, useMemo, useState } from 'react'
import { CaretDown, CaretRight, MapPin, Sparkle } from '@phosphor-icons/react'
import type { Footprint } from '../lib/types'
import { CITY_GEO_LIST, findCityGeo, type CityGeoMeta } from '../lib/geoCities'
import {
  createCityProjector,
  loadCityGeoPack,
  matchTownForPoint,
  pointInPolyParts,
  polyPartsToPath,
  type CityGeoPack,
  type DistrictShape,
  type TownShape,
  type PolyParts,
} from '../lib/geoPacks'
import { useMediaQuery } from '../lib/hooks'
import { cn } from '../lib/cn'

interface LitUnit {
  id: string
  name: string
  districtName: string
  areaKm2: number
  dates: number[]
  count: number
}

function yearMonthTitle(key: string): string {
  const [y, m] = key.split('-')
  return `${y} 年 ${Number(m)} 月`
}

function ymKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function shortDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

export function CornerPanel({
  footprints,
  selectedCityName,
  onCityChange,
}: {
  footprints: Footprint[]
  selectedCityName?: string
  onCityChange?: (name: string) => void
}) {
  const isDesktop = useMediaQuery('(min-width: 1024px)')
  // 默认优先选足迹最多的国内城市
  const defaultCity = useMemo(() => {
    const counts = new Map<string, number>()
    for (const fp of footprints) {
      if (fp.city) counts.set(fp.city, (counts.get(fp.city) || 0) + 1)
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])
    for (const [name] of sorted) {
      const meta = findCityGeo(name)
      if (meta) return meta.name
    }
    return CITY_GEO_LIST.find((m) => m.adcode === '510100')?.name || CITY_GEO_LIST[0]?.name || '成都市'
  }, [footprints])

  const [innerCityName, setInnerCityName] = useState(defaultCity)
  const cityName = selectedCityName ?? innerCityName
  const setCityName = (next: string) => {
    setInnerCityName(next)
    onCityChange?.(next)
  }

  const [pickerOpen, setPickerOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [pack, setPack] = useState<CityGeoPack | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [activeUnitId, setActiveUnitId] = useState<string | null>(null)

  const meta: CityGeoMeta | undefined = useMemo(() => findCityGeo(cityName), [cityName])

  useEffect(() => {
    let alive = true
    setPack(null)
    setLoadError('')
    setActiveUnitId(null)
    if (!meta) {
      setLoadError('该城市暂未收录街镇边界数据包')
      return
    }
    setLoading(true)
    void loadCityGeoPack(meta.adcode).then((result) => {
      if (!alive) return
      setPack(result)
      setLoading(false)
      if (!result) setLoadError('边界数据加载失败，请检查网络后重试（已缓存的城市可离线查看）')
    })
    return () => {
      alive = false
    }
  }, [meta?.adcode])

  // 匹配属于当前城市的足迹
  const cityFootprints = useMemo(() => {
    if (!meta) return []
    return footprints.filter((fp) => {
      const fpMeta = findCityGeo(fp.city || '', fp.province)
      if (fpMeta && meta.adcode === fpMeta.adcode) return true
      // 已存 city 为空但有 township 时，按坐标点测是否落在该包内
      if ((!fp.city || !meta.name.includes(fp.city.replace(/市$/, ''))) && pack && (fp.latitude || fp.longitude)) {
        return pack.districts.some((d) => pointInPolyParts(fp.longitude, fp.latitude, d.p))
      }
      return false
    })
  }, [footprints, meta, pack])

  // 点亮统计：优先街镇（townCount>0），否则区县级兜底并明确标注口径
  const { litUnits, districtFallback, totalUnits, shapes } = useMemo(() => {
    if (!pack) {
      return { litUnits: [] as LitUnit[], districtFallback: false, totalUnits: 0, shapes: [] as Array<{ id: string; name: string; p: PolyParts }> }
    }
    const map = new Map<string, LitUnit>()
    if (pack.townCount > 0 && pack.towns.length > 0) {
      const townLitDates = new Map<string, number[]>()
      for (const fp of cityFootprints) {
        const town: TownShape | undefined = matchTownForPoint(pack, fp.longitude, fp.latitude, fp.township)
        if (!town) continue
        const arr = townLitDates.get(town.n) || []
        arr.push(fp.visitedAt)
        townLitDates.set(town.n, arr)
      }
      for (const town of pack.towns) {
        const dates = townLitDates.get(town.n)
        if (!dates || dates.length === 0) continue
        map.set(town.n, {
          id: town.n,
          name: town.n,
          districtName: town.d,
          areaKm2: town.a,
          dates: dates.sort((a, b) => a - b),
          count: dates.length,
        })
      }
      return {
        litUnits: Array.from(map.values()).sort((a, b) => b.dates[0] - a.dates[0]),
        districtFallback: false,
        totalUnits: pack.townCount,
        shapes: pack.towns.map((t) => ({ id: t.n, name: t.n, p: t.p })),
      }
    }
    // 区级兜底
    const lit = new Map<string, number[]>()
    for (const fp of cityFootprints) {
      const dShape: DistrictShape | undefined =
        pack.districts.find((d) => pointInPolyParts(fp.longitude, fp.latitude, d.p)) ||
        pack.districts.find((d) => d.n === fp.district)
      if (!dShape) continue
      const arr = lit.get(dShape.n) || []
      arr.push(fp.visitedAt)
      lit.set(dShape.n, arr)
    }
    return {
      litUnits: pack.districts
        .filter((d) => lit.has(d.n))
        .map((d) => ({ id: d.n, name: d.n, districtName: pack.name, areaKm2: 0, dates: (lit.get(d.n) || []).sort((a, b) => a - b), count: (lit.get(d.n) || []).length }))
        .sort((a, b) => b.dates[0] - a.dates[0]),
      districtFallback: true,
      totalUnits: pack.districtCount,
      shapes: pack.districts.map((d) => ({ id: d.n, name: d.n, p: d.p })),
    }
  }, [pack, cityFootprints])

  const litIdSet = useMemo(() => new Set(litUnits.map((u) => u.id)), [litUnits])
  const unitById = useMemo(() => new Map(litUnits.map((u) => [u.id, u])), [litUnits])
  const projector = useMemo(() => createCityProjector(shapes, 380, 340, 18), [shapes])

  const litArea = litUnits.reduce((acc, u) => acc + u.areaKm2, 0)
  const percent = totalUnits > 0 ? (litUnits.length / totalUnits) * 100 : 0

  // 按首次点亮的年月分组
  const groups = useMemo(() => {
    const map = new Map<string, LitUnit[]>()
    for (const unit of litUnits) {
      const key = ymKey(unit.dates[0])
      const list = map.get(key)
      if (list) list.push(unit)
      else map.set(key, [unit])
    }
    return Array.from(map.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1))
  }, [litUnits])

  const candidateCities = useMemo(() => {
    const q = search.trim()
    const visitedMeta = new Set<string>()
    for (const fp of footprints) {
      const m = findCityGeo(fp.city || '', fp.province)
      if (m) visitedMeta.add(m.adcode)
    }
    const all = CITY_GEO_LIST.filter((item) => {
      if (!q) return true
      return item.name.includes(q) || item.short.includes(q) || item.adcode.includes(q)
    })
    const visited = all.filter((m) => visitedMeta.has(m.adcode))
    const rest = all.filter((m) => !visitedMeta.has(m.adcode))
    return { visited, rest: rest.slice(0, q ? 80 : 30) }
  }, [footprints, search])

  const activeUnit = activeUnitId ? unitById.get(activeUnitId) : undefined

  return (
    <div className="space-y-3">
      {/* 城市切换 + 总览 */}
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className="chip px-3 py-1.5 font-medium text-ink" onClick={() => setPickerOpen((v) => !v)}>
            <MapPin size={15} className="text-accent" />
            {meta ? meta.short : cityName}
            <CaretDown size={13} />
          </button>
          <span className="text-caption text-ink-3">{cityFootprints.length} 条足迹用于点亮</span>
        </div>

        <div>
          <p className="flex items-baseline gap-2 text-ink">
            <span className="text-3xl font-semibold tabular-nums">{loading ? '—' : litUnits.length}</span>
            <span className="text-note font-medium">个{districtFallback ? '区县角落' : '角落'}</span>
            <span className="ml-1 text-note text-accent">· {percent.toFixed(2)}% 已点亮</span>
          </p>
          <p className="mt-1 text-caption text-ink-3">
            {districtFallback
              ? `区县级点亮（共 ${totalUnits} 个区县，未收录街镇边界时的兜底口径）`
              : `全市共 ${totalUnits} 个街镇（按乡镇边界数据包口径统计）`}
            {!districtFallback && litArea > 0 ? ` · 点亮面积约 ${litArea.toFixed(1)} 平方公里` : ''}
          </p>
        </div>

        {pickerOpen ? (
          <div className="space-y-2 rounded-2xl border border-line bg-paper-2/40 p-3">
            <input
              className="input h-9 text-body-sm"
              placeholder="搜索城市名或区划代码（如 成都 / 510100）"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {candidateCities.visited.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-caption text-ink-3">已到访城市</p>
                <div className="flex flex-wrap gap-1.5">
                  {candidateCities.visited.map((m) => (
                    <button
                      key={m.adcode}
                      type="button"
                      className={cn('chip px-2.5 py-1 text-caption', m.name === meta?.name && 'chip-active')}
                      onClick={() => {
                        setCityName(m.name)
                        setPickerOpen(false)
                      }}
                    >
                      {m.short}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="max-h-48 space-y-1 overflow-y-auto">
              {candidateCities.rest.map((m) => (
                <button
                  key={m.adcode}
                  type="button"
                  className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-note hover:bg-paper-2"
                  onClick={() => {
                    setCityName(m.name)
                    setPickerOpen(false)
                  }}
                >
                  <span>{m.name}</span>
                  <span className="text-caption text-ink-3">{m.province} · {m.townCount} 街镇</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {loadError ? (
        <div className="panel p-4 text-note text-ink-3">{loadError}</div>
      ) : null}

      {isDesktop ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-4">
          <div className="space-y-2">{renderMapCard()}</div>
          <div className="space-y-2">{renderGroups()}</div>
        </div>
      ) : (
        <div className="space-y-3">
          {renderMapCard()}
          {renderGroups()}
        </div>
      )}
    </div>
  )

  function renderMapCard() {
    return (
      <div className="card overflow-hidden">
        {loading ? (
          <div className="flex h-64 items-center justify-center text-note text-ink-3">正在加载城市街镇边界…</div>
        ) : projector && shapes.length > 0 ? (
          <>
            <svg viewBox={`0 0 ${projector.width} ${projector.height}`} className="h-auto w-full bg-paper-2/35">
              {shapes.map((s) => {
                const lit = litIdSet.has(s.id)
                const active = activeUnitId === s.id
                return (
                  <path
                    key={s.id}
                    d={polyPartsToPath(s.p, projector)}
                    fill={lit ? (active ? 'var(--color-accent-2, #8f3524)' : 'var(--color-accent)') : 'rgba(150,138,120,0.08)'}
                    fillOpacity={lit ? (active ? 1 : 0.72) : 1}
                    stroke={active ? 'var(--color-ink, #2c2924)' : lit ? 'var(--color-accent)' : 'var(--color-line)'}
                    strokeWidth={active ? 1.8 : lit ? 1.1 : 0.5}
                    className="cursor-pointer transition-all hover:opacity-85"
                    onClick={() => setActiveUnitId(activeUnitId === s.id ? null : s.id)}
                  >
                    <title>{s.name}</title>
                  </path>
                )
              })}
            </svg>
            <div className="border-t border-line px-4 py-3 text-note">
              {activeUnit ? (
                <div>
                  <div className="flex items-center justify-between">
                    <p className="font-semibold text-ink">{activeUnit.name}</p>
                    <button type="button" className="text-caption text-accent" onClick={() => setActiveUnitId(null)}>取消选中</button>
                  </div>
                  <p className="mt-1 text-caption text-ink-3">
                    {activeUnit.districtName}
                    {activeUnit.areaKm2 ? ` · 约 ${activeUnit.areaKm2.toFixed(1)} km²` : ''} · 到访 {activeUnit.count} 次
                  </p>
                  <p className="mt-0.5 text-caption text-ink-3">
                    首次点亮 {shortDate(activeUnit.dates[0])} · 最近到访 {shortDate(activeUnit.dates[activeUnit.dates.length - 1])}
                  </p>
                </div>
              ) : (
                <div className="flex items-center justify-between text-caption text-ink-3">
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm bg-accent" /> 已点亮街镇
                    <span className="ml-2 inline-block h-2.5 w-2.5 rounded-sm border border-line bg-paper" /> 未点亮
                  </span>
                  <span>点击区块查看详情</span>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex h-40 items-center justify-center text-note text-ink-3">暂无边界多边形可绘制</div>
        )}
      </div>
    )
  }

  function renderGroups() {
    return (
      <div className="space-y-2.5">
        <div className="panel flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkle size={17} className="text-accent" weight="duotone" />
            <p className="text-body-sm font-semibold text-ink">
              {litUnits.length} 个角落 · {percent.toFixed(2)}% 已点亮
            </p>
          </div>
          <span className="text-caption text-ink-3">{districtFallback ? '区级口径' : '街镇口径'}</span>
        </div>

        {groups.length === 0 ? (
          <div className="panel px-4 py-8 text-center text-note text-ink-3">
            这座城市还没有匹配到角落的足迹。在城市边界内打卡或从照片导入 GPS 后会自动点亮街镇。
          </div>
        ) : (
          groups.map(([ym, items]) => {
            const isCollapsed = collapsed[ym]
            return (
              <div key={ym} className="panel overflow-hidden">
                <button
                  type="button"
                  className="flex w-full items-center justify-between px-4 py-3 text-left"
                  onClick={() => setCollapsed((prev) => ({ ...prev, [ym]: !prev[ym] }))}
                >
                  <span className="text-body-sm font-semibold text-ink">{yearMonthTitle(ym)}</span>
                  <span className="flex items-center gap-1.5 text-caption text-ink-3">
                    {items.length} 个新角落 · {isCollapsed ? '展开' : '收起'}
                    <CaretRight size={13} className={cn('transition-transform', !isCollapsed && 'rotate-90')} />
                  </span>
                </button>
                {!isCollapsed ? (
                  <div className="divide-y divide-line/60 border-t border-line/60">
                    {items.map((unit) => (
                      <div key={unit.id} className="flex items-center justify-between gap-2 px-4 py-2.5 text-note">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-ink">
                            <span className="mr-2 font-semibold tabular-nums text-accent">
                              +{totalUnits > 0 ? ((1 / totalUnits) * 100).toFixed(2) : '0.00'}%
                            </span>
                            {unit.name}
                          </p>
                          {unit.districtName && unit.districtName !== unit.name ? (
                            <p className="mt-0.5 text-caption text-ink-3">{unit.districtName}</p>
                          ) : null}
                        </div>
                        <span className="shrink-0 text-caption tabular-nums text-ink-3">{shortDate(unit.dates[0])}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })
        )}
      </div>
    )
  }
}
