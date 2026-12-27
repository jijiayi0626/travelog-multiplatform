import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Car,
  DownloadSimple,
  Footprints as WalkIcon,
  Bicycle,
  PersonSimpleRun,
  Play,
  Pause,
  Stop,
  UploadSimple,
  CaretRight,
} from '@phosphor-icons/react'
import type { Track, TrackMode } from '../lib/types'
import { listTracks } from '../lib/repo'
import {
  TRACK_MODE_LABEL,
  formatDuration,
  importTrackFile,
  pauseTrackRecording,
  refreshLiveTrack,
  resumeTrackRecording,
  startTrackRecording,
  stopTrackRecording,
  discardTrackRecording,
  subscribeLiveTrack,
  trackPolylinePoints,
  type LiveTrackState,
} from '../lib/track'
import { useLoader, useMediaQuery } from '../lib/hooks'
import { useNav, useRefresh, useToast } from '../lib/app-context'
import { ConfirmDialog, EmptyState } from './ui'
import { cn } from '../lib/cn'

const MODES: Array<{ value: TrackMode; label: string; icon: typeof WalkIcon }> = [
  { value: 'walk', label: '徒步', icon: WalkIcon },
  { value: 'run', label: '跑步', icon: PersonSimpleRun },
  { value: 'ride', label: '骑行', icon: Bicycle },
  { value: 'drive', label: '驾车', icon: Car },
]

export function modeIcon(mode: TrackMode, size = 14) {
  const item = MODES.find((m) => m.value === mode)
  const Icon = item?.icon ?? WalkIcon
  return <Icon size={size} weight="duotone" />
}

export function TrackThumbnail({ track, className }: { track: Track; className?: string }) {
  const points = trackPolylinePoints(track.points, 132, 88, 12)
  const parts = points.split(' ')
  const first = parts[0]?.split(',') ?? ['12', '44']
  const last = parts[parts.length - 1]?.split(',') ?? ['120', '44']
  return (
    <svg viewBox="0 0 132 88" className={cn('rounded-xl bg-paper-2/80', className)} aria-hidden="true">
      <path
        d="M16 44 H116 M66 10 V78"
        stroke="currentColor"
        className="text-line/60"
        strokeWidth="0.8"
        strokeDasharray="3 3"
      />
      {points ? (
        <>
          <polyline
            points={points}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx={first[0]} cy={first[1]} r="3.4" fill="#3b8b62" stroke="#fff" strokeWidth="1.2" />
          <circle cx={last[0]} cy={last[1]} r="3.4" fill="#b4432f" stroke="#fff" strokeWidth="1.2" />
        </>
      ) : null}
    </svg>
  )
}

export function TrackListPanel() {
  const nav = useNav()
  const toast = useToast()
  const { bump } = useRefresh()
  const isDesktop = useMediaQuery('(min-width: 1024px)')
  const { data: tracks } = useLoader(() => listTracks(), [] as Track[], 'tracks')

  const [selectedMode, setSelectedMode] = useState<TrackMode>('walk')
  const [filter, setFilter] = useState<'all' | TrackMode>('all')
  const [live, setLive] = useState<LiveTrackState | null>(null)
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [discardConfirm, setDiscardConfirm] = useState(false)
  const [importing, setImporting] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const unsub = subscribeLiveTrack((state) => setLive(state))
    void refreshLiveTrack().then(setLive)
    return unsub
  }, [])

  useEffect(() => {
    if (!live?.active) return
    const timer = window.setInterval(() => {
      setNowTick(Date.now())
      void refreshLiveTrack().then(setLive)
    }, 1500)
    return () => window.clearInterval(timer)
  }, [live?.active])

  const filtered = useMemo(
    () => (filter === 'all' ? tracks : tracks.filter((t) => t.mode === filter)),
    [tracks, filter],
  )

  const groupedByYear = useMemo(() => {
    const map = new Map<number, Track[]>()
    for (const track of filtered) {
      const y = new Date(track.startedAt).getFullYear()
      const list = map.get(y)
      if (list) list.push(track)
      else map.set(y, [track])
    }
    return Array.from(map.entries())
  }, [filtered])

  const totalKm = tracks.reduce((acc, t) => acc + t.distanceMeters, 0) / 1000
  const monthlyBars = useMemo(() => {
    const out: Array<{ label: string; km: number }> = []
    const now = new Date()
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const next = new Date(d.getFullYear(), d.getMonth() + 1, 1)
      const km =
        tracks
          .filter((t) => t.startedAt >= d.getTime() && t.startedAt < next.getTime())
          .reduce((acc, t) => acc + t.distanceMeters, 0) / 1000
      out.push({ label: `${d.getMonth() + 1}月`, km })
    }
    return out
  }, [tracks])
  const maxBarKm = Math.max(1, ...monthlyBars.map((b) => b.km))

  const onStart = async () => {
    setBusy(true)
    try {
      await startTrackRecording(selectedMode)
      toast('已开始记录轨迹，请允许定位权限')
      bump()
    } catch (err) {
      toast(err instanceof Error ? err.message : '无法启动轨迹记录')
    } finally {
      setBusy(false)
    }
  }

  const onStop = async () => {
    setBusy(true)
    try {
      const saved = await stopTrackRecording()
      bump()
      toast(saved.points.length >= 2 ? '轨迹已保存' : '轨迹已保存（点数较少，建议在室外开阔处记录）')
      nav.navigate({ name: 'trackDetail', id: saved.id })
    } catch (err) {
      toast(err instanceof Error ? err.message : '保存轨迹失败')
    } finally {
      setBusy(false)
    }
  }

  const onImportFiles = async (files: FileList) => {
    setImporting(true)
    let ok = 0
    const errors: string[] = []
    for (const file of Array.from(files)) {
      try {
        await importTrackFile(file)
        ok++
      } catch (err) {
        errors.push(`${file.name}：${err instanceof Error ? err.message : '解析失败'}`)
      }
    }
    setImporting(false)
    bump()
    if (ok > 0) toast(`成功导入 ${ok} 条轨迹${errors.length ? `，${errors.length} 条失败` : ''}`)
    else toast(errors[0] || '没有可导入的轨迹文件')
  }

  const liveElapsed = useMemo(() => {
    if (!live?.active) return 0
    return Math.max(live.durationMs, live.durationMs + (live.paused ? 0 : 0) + (nowTick - Date.now()))
  }, [live, nowTick])

  return (
    <div className={cn('space-y-4', isDesktop && 'grid grid-cols-1 gap-4 lg:grid-cols-[320px_minmax(0,1fr)] lg:space-y-0')}>
      <div className="space-y-4">
        {/* 记录控制卡 */}
        <section className="card space-y-3.5 p-4">
          <div className="flex items-center justify-between">
            <p className="section-label">{live?.active ? '正在记录轨迹' : '开始一段轨迹'}</p>
            <span className="text-caption text-ink-3">{live?.engine === 'web' ? '浏览器前台采集' : '原生后台采集'}</span>
          </div>

          {!live?.active ? (
            <>
              <div className="grid grid-cols-4 gap-2">
                {MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    className={cn('chip flex-col gap-1 px-2 py-2.5 text-note', selectedMode === m.value && 'chip-active')}
                    onClick={() => setSelectedMode(m.value)}
                  >
                    {modeIcon(m.value, 18)}
                    {m.label}
                  </button>
                ))}
              </div>
              <button type="button" className="btn-primary w-full" disabled={busy} onClick={() => void onStart()}>
                <Play size={16} weight="fill" /> 记录{TRACK_MODE_LABEL[selectedMode]}轨迹
              </button>
              <div className="rounded-xl bg-paper-2/60 px-3 py-2.5 text-caption leading-5 text-ink-3">
                {live?.engine !== 'web' && isDesktop ? '网页端记录期间请保持页面打开；' : ''}
                App 端使用前台服务在后台持续定位，锁屏也可记录。轨迹会与自动打卡独立统计。
              </div>
            </>
          ) : (
            <div className="space-y-3 rounded-2xl bg-paper-2/70 p-3.5">
              <div className="flex items-end justify-between">
                <div>
                  <p className="text-3xl font-semibold tabular-nums text-ink">
                    {(live.distanceMeters / 1000).toFixed(2)}
                    <span className="ml-1 text-note font-normal text-ink-3">km</span>
                  </p>
                  <p className="mt-1 text-caption text-ink-3">
                    {TRACK_MODE_LABEL[live.mode]} · {live.pointCount} 个轨迹点
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-body-lg font-semibold tabular-nums text-accent">
                    {formatDuration(liveElapsed)}
                  </p>
                  <p className="text-caption text-ink-3">{live.paused ? '已暂停' : '记录中'}</p>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  className="btn-ghost px-2 text-note"
                  disabled={busy}
                  onClick={async () => {
                    if (live.paused) await resumeTrackRecording()
                    else await pauseTrackRecording()
                    setLive(await refreshLiveTrack())
                  }}
                >
                  {live.paused ? <Play size={15} /> : <Pause size={15} />}
                  {live.paused ? '继续' : '暂停'}
                </button>
                <button type="button" className="btn-primary px-2 text-note" disabled={busy} onClick={() => void onStop()}>
                  <Stop size={15} weight="fill" /> 结束
                </button>
                <button type="button" className="btn-ghost px-2 text-note text-rose-600" disabled={busy} onClick={() => setDiscardConfirm(true)}>
                  放弃
                </button>
              </div>
            </div>
          )}

          <input
            ref={fileRef}
            type="file"
            accept=".gpx,.kml,application/gpx+xml,application/xml,text/xml"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void onImportFiles(e.target.files)
              e.target.value = ''
            }}
          />
          <button type="button" className="btn-ghost w-full" disabled={importing} onClick={() => fileRef.current?.click()}>
            <UploadSimple size={16} /> {importing ? '导入解析中…' : '导入 GPX / KML'}
          </button>
        </section>

        {/* 里程统计 */}
        {tracks.length > 0 ? (
          <section className="card space-y-3 p-4">
            <div className="flex items-baseline justify-between">
              <p className="section-label">累计轨迹里程</p>
              <p className="text-body-lg font-semibold tabular-nums text-ink">
                {totalKm.toFixed(1)} <span className="text-caption font-normal text-ink-3">km</span>
              </p>
            </div>
            <div className="flex h-24 items-end gap-2.5 pt-2">
              {monthlyBars.map((b) => (
                <div key={b.label} className="flex flex-1 flex-col items-center gap-1">
                  <span className="text-[10px] tabular-nums text-ink-3">{b.km > 0 ? b.km.toFixed(0) : ''}</span>
                  <div className="flex h-14 w-full items-end justify-center rounded-md bg-paper-2/50">
                    <div
                      className={cn('w-4 rounded-md', b.km > 0 ? 'bg-accent/80' : 'bg-transparent')}
                      style={{ height: `${Math.max(6, (b.km / maxBarKm) * 56)}px` }}
                    />
                  </div>
                  <span className="text-[10px] text-ink-3">{b.label}</span>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </div>

      {/* 轨迹列表 */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            className={cn('chip shrink-0 text-note', filter === 'all' && 'chip-active')}
            onClick={() => setFilter('all')}
          >
            全部 {tracks.length}
          </button>
          {MODES.map((m) => {
            const count = tracks.filter((t) => t.mode === m.value).length
            if (!count) return null
            return (
              <button
                key={m.value}
                type="button"
                className={cn('chip shrink-0 text-note', filter === m.value && 'chip-active')}
                onClick={() => setFilter(m.value)}
              >
                {m.label} {count}
              </button>
            )
          })}
        </div>

        {groupedByYear.length === 0 ? (
          <EmptyState
            icon={<DownloadSimple size={26} />}
            title="还没有轨迹记录"
            hint="点上方「开始记录」实时采集，或从手表/码表导出的 GPX、KML 文件直接导入。"
          />
        ) : (
          groupedByYear.map(([year, items]) => (
            <section key={year} className="space-y-2.5">
              <p className="section-label px-1">
                {year} 年 · {items.length} 条
              </p>
              {items.map((track) => (
                <button
                  key={track.id}
                  type="button"
                  className="card press flex w-full items-center gap-3.5 p-3 text-left"
                  onClick={() => nav.navigate({ name: 'trackDetail', id: track.id })}
                >
                  <TrackThumbnail track={track} className="h-[74px] w-[110px] shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-accent">{modeIcon(track.mode, 15)}</span>
                      <p className="truncate text-body font-semibold text-ink">{track.name}</p>
                    </div>
                    <p className="mt-1.5 text-note tabular-nums text-ink-2">
                      {(track.distanceMeters / 1000).toFixed(2)} km · {formatDuration(track.durationMs)}
                    </p>
                    <p className="mt-1 truncate text-caption text-ink-3">
                      {new Date(track.startedAt).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      {track.startName ? ` · ${track.startName}` : ''}
                    </p>
                  </div>
                  <CaretRight size={16} className="shrink-0 text-ink-3" />
                </button>
              ))}
            </section>
          ))
        )}
      </div>

      <ConfirmDialog
        open={discardConfirm}
        title="放弃当前轨迹？"
        message="当前正在采集的轨迹点将被丢弃且不会保存。"
        confirmText="放弃记录"
        onClose={() => setDiscardConfirm(false)}
        onConfirm={() => {
          setDiscardConfirm(false)
          void discardTrackRecording().then(() => {
            bump()
            toast('已放弃本次轨迹记录')
          })
        }}
      />
    </div>
  )
}

