import { useMemo, useRef, useState } from 'react'
import {
  CalendarDots,
  ImageSquare,
  ListBullets,
  MagnifyingGlass,
  MapPin,
  MapTrifold,
  Plus,
  X,
} from '@phosphor-icons/react'
import type { Footprint } from '../lib/types'
import { deleteFootprint, listFootprints, saveFootprint } from '../lib/repo'
import { readFileGps } from '../lib/exif'
import { useLoader } from '../lib/hooks'
import { useI18n, useNav, useRefresh, useSearch, useToast } from '../lib/app-context'
import { summarizeVisits, type ProvinceVisit } from '../lib/province'
import { monthKey } from '../lib/utils'
import { cn } from '../lib/cn'
import { FootprintRow } from '../components/cards'
import { ChinaMap } from '../components/ChinaMap'
import { ConfirmDialog, EmptyState, IconButton, SegmentedTabs, Sheet, SkeletonList } from '../components/ui'
import { EmptyArt } from '../components/EmptyArt'

type Mode = 'map' | 'timeline'

/** 页面加载时的年份：用作「今年新增」统计的起点，避免在渲染期间调用 new Date() */
const CURRENT_YEAR = new Date().getFullYear()

function monthTitle(key: string): string {
  const [year, month] = key.split('-')
  const currentYear = String(CURRENT_YEAR)
  return year === currentYear ? `${Number(month)} 月` : `${year} 年 ${Number(month)} 月`
}

export function FootprintsPage() {
  const nav = useNav()
  const toast = useToast()
  const openSearch = useSearch()
  const { bump } = useRefresh()
  const { t, tr } = useI18n()
  const photoInputRef = useRef<HTMLInputElement>(null)

  const { data: footprints, loading } = useLoader(() => listFootprints(), [] as Footprint[], 'footprints')
  const [pendingDelete, setPendingDelete] = useState<Footprint | null>(null)
  const [mode, setMode] = useState<Mode>('map')
  const [selected, setSelected] = useState<ProvinceVisit | null>(null)
  const [query, setQuery] = useState('')
  const [cityFilter, setCityFilter] = useState('')

  // 批量读取照片 EXIF 里的 GPS，直接生成足迹
  const importFromPhotos = async (files: FileList) => {
    let added = 0
    try {
      for (const file of Array.from(files)) {
        const gps = await readFileGps(file)
        if (!gps) continue
        const name = file.name.replace(/\.[^.]+$/, '').slice(0, 40)
        await saveFootprint({
          id: '',
          tripId: '',
          placeName: name || '照片位置',
          city: '',
          latitude: gps.latitude,
          longitude: gps.longitude,
          note: '从照片导入',
          visitedAt: Date.now(),
          createdAt: 0,
        })
        added += 1
      }
      bump()
      toast(added > 0 ? `已导入 ${added} 个地点` : '这些照片没有 GPS 信息')
    } catch (error) {
      toast(error instanceof Error ? error.message : '导入失败')
    }
  }

  const visits = useMemo(() => summarizeVisits(footprints), [footprints])
  const visitedProvinceCount = visits.visited.size

  const sorted = useMemo(
    () => [...footprints].sort((a, b) => b.visitedAt - a.visitedAt),
    [footprints],
  )

  const cityStats = useMemo(() => {
    const counter = new Map<string, number>()
    for (const item of footprints) {
      if (!item.city) continue
      counter.set(item.city, (counter.get(item.city) ?? 0) + 1)
    }
    return [...counter.entries()].sort((a, b) => b[1] - a[1])
  }, [footprints])

  const thisYearCount = useMemo(() => {
    // 用模块级常量（页面加载时的年份）避免在渲染期间调用 new Date()，保证纯函数
    const yearStart = new Date(CURRENT_YEAR, 0, 1).getTime()
    return footprints.filter((item) => item.visitedAt >= yearStart).length
  }, [footprints])

  // 时间线按月份分组，过滤后仍保留月份标题，避免筛选后结构塌陷
  const timeline = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const matched = sorted.filter((item) => {
      if (cityFilter && item.city !== cityFilter) return false
      if (!keyword) return true
      return `${item.placeName} ${item.city} ${item.note}`.toLowerCase().includes(keyword)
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

  const filteredCount = timeline.reduce((sum, group) => sum + group.list.length, 0)
  const topCities = cityStats.slice(0, 6)
  const maxCityCount = topCities[0]?.[1] ?? 1

  if (loading) {
    return (
      <div className="space-y-4 pt-4">
        <div className="skeleton h-[188px] w-full rounded-[1.6rem]" />
        <SkeletonList rows={2} />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <header className="page-head pt-3">
        <div className="min-w-0">
          <p className="page-kicker">Footprints</p>
          <h1 className="page-title mt-1.5">{t('footprints.title')}</h1>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <IconButton label={tr('城市护照')} onClick={() => nav.navigate({ name: 'passport' })}>
            <MapTrifold size={17} />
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
      </header>

      {/* 概览：用一张深色卡片承载核心数字，替代原来平铺的三栏统计 */}
      <section className="cover-0 relative overflow-hidden rounded-[1.6rem] px-5 py-5 text-white">
        <div className="cover-texture pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="relative">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-caption uppercase tracking-[0.2em] text-[var(--on-cover-muted)]">
                {tr('足迹总览')}
              </p>
              <p className="mt-2 flex items-baseline gap-1.5">
                <span className="text-display font-semibold leading-none tabular-nums">
                  {visitedProvinceCount}
                </span>
                <span className="text-note text-[var(--on-cover-muted)]">{tr('个省级地区')}</span>
              </p>
              <p className="mt-2 truncate text-note text-[var(--on-cover-strong)]">
                {sorted[0]
                  ? tr('最近打卡 · {name}', { name: sorted[0].placeName })
                  : tr('还没有打卡记录')}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-heading-sm font-semibold leading-none tabular-nums">
                {cityStats.length}
              </p>
              <p className="mt-1 text-caption text-[var(--on-cover-muted)]">{tr('座城市')}</p>
            </div>
          </div>

          <div className="mt-4 flex items-end gap-4 border-t border-white/15 pt-3">
            <div className="flex-1">
              <p className="text-caption text-[var(--on-cover-muted)]">{tr('地点')}</p>
              <p className="mt-0.5 text-body-lg font-semibold tabular-nums">{footprints.length}</p>
            </div>
            <div className="flex-1">
              <p className="text-caption text-[var(--on-cover-muted)]">{tr('今年新增')}</p>
              <p className="mt-0.5 text-body-lg font-semibold tabular-nums">{thisYearCount}</p>
            </div>
            <div className="flex-1">
              <p className="text-caption text-[var(--on-cover-muted)]">{tr('去过城市')}</p>
              <p className="mt-0.5 truncate text-body-lg font-semibold">
                {cityStats[0]?.[0] ?? '—'}
              </p>
            </div>
          </div>
        </div>
      </section>

      {footprints.length === 0 ? (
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
      ) : (
        <>
          <div className="sticky top-0 z-20 -mx-1 flex items-center gap-2 bg-paper/85 px-1 py-1 backdrop-blur">
            <SegmentedTabs
              value={mode}
              onChange={(next) => setMode(next)}
              className="shrink-0"
              options={[
                { value: 'map', label: t('footprints.china'), icon: <MapPin size={13} /> },
                { value: 'timeline', label: t('footprints.list'), icon: <ListBullets size={13} /> },
              ]}
            />
            {mode === 'timeline' ? (
              <label className="relative min-w-0 flex-1">
                <MagnifyingGlass
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
                />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={tr('搜索地点、城市或备注')}
                  className="input h-9 pl-8 pr-8 text-body-sm"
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
            ) : null}
          </div>

          {mode === 'map' ? (
            <div className="space-y-3">
              <ChinaMap visits={visits.visited} onSelect={setSelected} />

              {visits.visited.size > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {[...visits.visited.values()]
                    .sort((a, b) => b.places.length - a.places.length)
                    .map((visit) => (
                      <button
                        key={visit.short}
                        type="button"
                        onClick={() => setSelected(visit)}
                        className="press chip px-2.5 py-1 text-note"
                      >
                        {visit.short}
                        <span className="ml-0.5 tabular-nums text-ink-3">
                          {visit.cities.length > 0
                            ? tr('{n} 市', { n: visit.cities.length })
                            : visit.places.length}
                        </span>
                      </button>
                    ))}
                </div>
              ) : (
                <p className="rounded-xl border border-dashed border-line px-3 py-3 text-center text-note text-ink-3">
                  {tr('给足迹补上城市或坐标，地图会自动点亮去过的省份')}
                </p>
              )}

              {topCities.length > 0 ? (
                <section className="panel p-4">
                  <div className="mb-3 flex items-baseline justify-between">
                    <h2 className="text-body font-medium text-ink">{tr('去得最多的城市')}</h2>
                    <button
                      type="button"
                      onClick={() => setMode('timeline')}
                      className="text-caption text-accent"
                    >
                      {tr('看时间线')}
                    </button>
                  </div>
                  <div className="space-y-2.5">
                    {topCities.map(([city, count], index) => (
                      <button
                        key={city}
                        type="button"
                        onClick={() => {
                          setCityFilter(city)
                          setMode('timeline')
                        }}
                        className="flex w-full items-center gap-3 text-left"
                      >
                        <span className="w-4 shrink-0 text-caption tabular-nums text-ink-3">
                          {index + 1}
                        </span>
                        <span className="w-16 shrink-0 truncate text-body-sm text-ink">{city}</span>
                        <span className="rank-track flex-1">
                          <span
                            className="rank-fill block"
                            style={{ width: `${Math.max(8, (count / maxCityCount) * 100)}%` }}
                          />
                        </span>
                        <span className="w-6 shrink-0 text-right text-caption tabular-nums text-ink-3">
                          {count}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {visits.overseas.length > 0 || visits.unknown.length > 0 ? (
                <p className="rounded-xl border border-line bg-surface px-3 py-2.5 text-note leading-5 text-ink-3">
                  {tr('另有 {overseas} 个境外地点、{unknown} 个待归类地点，不计入中国省份地图。', {
                    overseas: visits.overseas.length,
                    unknown: visits.unknown.length,
                  })}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-3">
              {cityStats.length > 0 ? (
                <div className="hide-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1">
                  <button
                    type="button"
                    onClick={() => setCityFilter('')}
                    className={cn('chip shrink-0 px-2.5 py-1 text-caption', !cityFilter && 'chip-active')}
                  >
                    {tr('全部')}
                  </button>
                  {cityStats.slice(0, 12).map(([city, count]) => (
                    <button
                      key={city}
                      type="button"
                      onClick={() => setCityFilter(cityFilter === city ? '' : city)}
                      className={cn(
                        'chip shrink-0 px-2.5 py-1 text-caption',
                        cityFilter === city && 'chip-active',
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
                <>
                  <p className="text-caption text-ink-3">
                    {tr('共 {n} 条记录', { n: filteredCount })}
                  </p>
                  <div className="space-y-5">
                    {timeline.map((group) => (
                      <section key={group.key}>
                        <header className="mb-2 flex items-center gap-2">
                          <CalendarDots size={14} className="text-ink-3" />
                          <h2 className="text-body-sm font-semibold text-ink">
                            {monthTitle(group.key)}
                          </h2>
                          <span className="text-caption tabular-nums text-ink-3">
                            {group.list.length}
                          </span>
                          <span className="h-px flex-1 bg-line" />
                        </header>
                        <div className="space-y-2.5">
                          {group.list.map((footprint) => (
                            <div key={footprint.id} className="timeline-item">
                              <span className="timeline-dot" aria-hidden="true" />
                              <FootprintRow
                                footprint={footprint}
                                onDelete={() => setPendingDelete(footprint)}
                              />
                            </div>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}

      <Sheet
        open={selected !== null}
        title={selected ? tr('{place} · {n} 个地点', { place: selected.name, n: selected.places.length }) : ''}
        onClose={() => setSelected(null)}
      >
        <div className="space-y-3">
          {selected && selected.cities.length > 0
            ? selected.cities.map((cityVisit) => (
                <section key={cityVisit.city.name} className="rounded-2xl border border-line p-3">
                  <header className="flex items-baseline justify-between gap-2">
                    <p className="min-w-0 truncate text-body font-medium text-ink">
                      {cityVisit.city.name}
                    </p>
                    <span className="shrink-0 text-caption text-ink-3">
                      {tr('{n} 个地点', { n: cityVisit.places.length })}
                    </span>
                  </header>
                  {cityVisit.districts.size > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {[...cityVisit.districts.entries()].map(([name, list]) => (
                        <span
                          key={name}
                          className="rounded-full bg-paper-2 px-2 py-0.5 text-caption text-ink-2"
                        >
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
                          setSelected(null)
                          setPendingDelete(footprint)
                        }}
                      />
                    ))}
                  </div>
                </section>
              ))
            : selected?.places.map((footprint) => (
                <FootprintRow
                  key={footprint.id}
                  footprint={footprint}
                  onDelete={() => {
                    setSelected(null)
                    setPendingDelete(footprint)
                  }}
                />
              ))}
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
    </div>
  )
}
