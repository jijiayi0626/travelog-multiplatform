import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, DownloadSimple, MapPin, PencilSimple, Trash } from '@phosphor-icons/react'
import type { Moment, Track, TrackMode } from '../lib/types'
import { deleteTrack, getTrack, listAllMoments, saveTrack } from '../lib/repo'
import {
  TRACK_MODE_LABEL,
  buildTrackGpx,
  formatDuration,
  haversineMeters,
  trackPolylinePoints,
} from '../lib/track'
import { downloadText } from '../lib/utils'
import { isNative, shareTextFile } from '../lib/native'
import { openAmapMarker } from '../lib/amap'
import { useNav, useRefresh, useToast } from '../lib/app-context'
import { useLoader } from '../lib/hooks'
import { ConfirmDialog, IconButton } from '../components/ui'
import { cn } from '../lib/cn'

const MODE_OPTIONS: TrackMode[] = ['walk', 'run', 'ride', 'drive']

export function TrackDetailPage({ id }: { id: string }) {
  const nav = useNav()
  const toast = useToast()
  const { bump } = useRefresh()
  const { data: track, loading } = useLoader(() => getTrack(id), undefined as Track | undefined, `track:${id}`)
  const { data: moments } = useLoader(() => listAllMoments(), [] as Moment[], 'moments')
  const [localTrack, setLocalTrack] = useState<Track | undefined>(track)
  const [editingName, setEditingName] = useState(false)
  const [nameInput, setNameInput] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [viewerSrc, setViewerSrc] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    setLocalTrack(track)
    if (track) setNameInput(track.name)
  }, [track])

  const t = localTrack

  // 沿途照片：时间落在轨迹起止 ±30 分钟内，且（无坐标时直接关联 / 有坐标时距轨迹任一点 ≤800m）
  const nearbyPhotos = useMemo(() => {
    if (!t) return [] as Array<{ key: string; src: string; caption: string; takenAt: number }>
    const start = t.startedAt - 30 * 60 * 1000
    const end = t.endedAt + 30 * 60 * 1000
    const samplePts = t.points.filter((_, idx) => idx % Math.max(1, Math.floor(t.points.length / 150)) === 0)
    const out: Array<{ key: string; src: string; caption: string; takenAt: number }> = []
    for (const m of moments) {
      if (!m.photos?.length) continue
      if (m.createdAt < start || m.createdAt > end) continue
      if (m.latitude !== 0 || m.longitude !== 0) {
        const near = samplePts.some(
          (p) => haversineMeters(p.lat, p.lng, m.latitude, m.longitude) <= 800,
        )
        if (!near) continue
      }
      for (const photo of m.photos) {
        out.push({
          key: `${m.id}:${photo.id}`,
          src: photo.src,
          caption: m.content || m.locationName || '',
          takenAt: m.createdAt,
        })
      }
    }
    return out.sort((a, b) => a.takenAt - b.takenAt)
  }, [t, moments])

  const elevGain = useMemo(() => {
    let gain = 0
    let prevAlt: number | undefined
    for (const p of t?.points ?? []) {
      if (p.alt === undefined) continue
      if (prevAlt !== undefined && p.alt - prevAlt > 1) gain += p.alt - prevAlt
      prevAlt = p.alt
    }
    return Math.round(gain)
  }, [t?.points])

  if (!t) {
    return (
      <div className="mx-auto w-full max-w-[760px] py-16 text-center text-note text-ink-3">
        {loading ? '正在加载轨迹…' : '轨迹不存在或已被删除'}
      </div>
    )
  }

  const polyline = trackPolylinePoints(t.points, 600, 400, 28)
  const parts = polyline.split(' ')
  const first = parts[0]?.split(',').map(Number) ?? [300, 200]
  const last = parts[parts.length - 1]?.split(',').map(Number) ?? [300, 200]
  const km = t.distanceMeters / 1000
  const hours = t.durationMs / 3600000
  const paceText =
    km >= 0.2
      ? t.mode === 'walk' || t.mode === 'run'
        ? `${Math.floor(t.durationMs / 60000 / km)}'${String(Math.round(((t.durationMs / 60000 / km) % 1) * 60)).padStart(2, '0')}" /km`
        : `${(km / Math.max(0.001, hours)).toFixed(1)} km/h`
      : '—'

  const update = async (patch: Partial<Track>) => {
    const next = { ...t, ...patch }
    setLocalTrack(next)
    await saveTrack(next)
    bump()
  }

  const onExportGpx = async () => {
    setExporting(true)
    try {
      const gpx = buildTrackGpx(t)
      const safeName = t.name.replace(/[\\/:*?"<>|\s]+/g, '-')
      const filename = `${safeName || 'travelog-track'}.gpx`
      if (isNative()) {
        const shared = await shareTextFile(filename, gpx)
        if (!shared) downloadText(filename, gpx, 'application/gpx+xml;charset=utf-8')
      } else {
        downloadText(filename, gpx, 'application/gpx+xml;charset=utf-8')
      }
      toast('GPX 已导出')
    } catch (err) {
      toast(err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-[860px] space-y-4 pb-10">
      <div className="flex items-center justify-between gap-2.5 pt-3">
        <div className="flex items-center gap-2.5">
          <IconButton label="返回" onClick={() => nav.back()}>
            <ArrowLeft size={18} />
          </IconButton>
          <span className="text-note text-ink-3">足迹 / <span className="text-ink-2">轨迹详情</span></span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-ghost h-9 px-3 text-note" onClick={() => void onExportGpx()} disabled={exporting}>
            <DownloadSimple size={15} /> 导出 GPX
          </button>
          <IconButton label="删除轨迹" onClick={() => setConfirmDelete(true)}>
            <Trash size={17} />
          </IconButton>
        </div>
      </div>

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="page-kicker">Track · {TRACK_MODE_LABEL[t.mode]}</p>
          {editingName ? (
            <form
              className="mt-1.5 flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (nameInput.trim()) void update({ name: nameInput.trim() })
                setEditingName(false)
              }}
            >
              <input className="input h-10 max-w-md" value={nameInput} onChange={(e) => setNameInput(e.target.value)} autoFocus />
              <button type="submit" className="btn-primary h-10 px-4 text-note">保存</button>
            </form>
          ) : (
            <h1 className="page-title mt-1 flex items-center gap-2">
              <span className="truncate">{t.name}</span>
              <button
                type="button"
                aria-label="重命名"
                className="shrink-0 rounded-full p-2 text-ink-3 hover:bg-paper-2 hover:text-ink"
                onClick={() => setEditingName(true)}
              >
                <PencilSimple size={18} />
              </button>
            </h1>
          )}
        </div>
        <div className="flex gap-1.5">
          {MODE_OPTIONS.map((m) => (
            <button
              key={m}
              type="button"
              className={cn('chip px-2.5 py-1 text-caption', t.mode === m && 'chip-active')}
              onClick={() => void update({ mode: m })}
            >
              {TRACK_MODE_LABEL[m]}
            </button>
          ))}
        </div>
      </header>

      {/* 大图轨迹 */}
      <section className="card overflow-hidden">
        <svg viewBox="0 0 600 400" className="h-[280px] w-full bg-paper sm:h-[340px]">
          <defs>
            <pattern id="track-grid" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M 40 0 L 0 0 0 40" fill="none" stroke="var(--color-line)" strokeWidth="0.6" opacity="0.5" />
            </pattern>
          </defs>
          <rect width="600" height="400" fill="url(#track-grid)" />
          {parts.length > 1 ? (
            <>
              <polyline
                points={polyline}
                fill="none"
                stroke="var(--color-accent)"
                strokeWidth="3.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx={first[0]} cy={first[1]} r="10" fill="#3b8b62" opacity="0.2" />
              <circle cx={first[0]} cy={first[1]} r="6.5" fill="#3b8b62" stroke="#fff" strokeWidth="2" />
              <circle cx={last[0]} cy={last[1]} r="10" fill="#b4432f" opacity="0.2" />
              <circle cx={last[0]} cy={last[1]} r="6.5" fill="#b4432f" stroke="#fff" strokeWidth="2" />
            </>
          ) : (
            <text x="300" y="200" textAnchor="middle" className="fill-current text-note text-ink-3">
              轨迹点不足 2 个，无法绘制线路
            </text>
          )}
        </svg>
        <div className="grid grid-cols-2 gap-3 border-t border-line px-4 py-3.5 sm:grid-cols-4">
          <div>
            <p className="text-caption text-ink-3">里程</p>
            <p className="mt-0.5 text-heading-sm font-semibold tabular-nums text-ink">
              {km.toFixed(2)} <span className="text-caption font-normal text-ink-3">km</span>
            </p>
          </div>
          <div>
            <p className="text-caption text-ink-3">运动时长</p>
            <p className="mt-0.5 text-body-lg font-semibold tabular-nums text-ink">{formatDuration(t.durationMs)}</p>
          </div>
          <div>
            <p className="text-caption text-ink-3">{t.mode === 'walk' || t.mode === 'run' ? '平均配速' : '平均速度'}</p>
            <p className="mt-0.5 text-body-lg font-semibold tabular-nums text-ink">{paceText}</p>
          </div>
          <div>
            <p className="text-caption text-ink-3">累计爬升</p>
            <p className="mt-0.5 text-body-lg font-semibold tabular-nums text-ink">
              {elevGain > 0 ? `${elevGain} m` : '—'}
            </p>
          </div>
        </div>
      </section>

      <section className="panel px-4 py-3 text-note text-ink-2">
        <p>
          起止时间：{new Date(t.startedAt).toLocaleString('zh-CN', { hour12: false })} —{' '}
          {new Date(t.endedAt).toLocaleTimeString('zh-CN', { hour12: false })}
        </p>
        <p className="mt-1 text-body-sm text-ink-3">
          来源：{t.source === 'record' ? '实时记录' : t.source === 'gpx' ? 'GPX 导入' : 'KML 导入'} · {t.points.length} 个轨迹点
        </p>
        {t.points.length > 0 ? (
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1 text-accent"
            onClick={() => openAmapMarker(t.points[0].lat, t.points[0].lng, t.startName || t.name)}
          >
            <MapPin size={15} /> 在高德查看起点 {t.startName ? `（${t.startName}）` : ''}
          </button>
        ) : null}
      </section>

      <section className="card p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-body-lg font-semibold text-ink">沿途照片</h2>
          <span className="text-caption text-ink-3">{nearbyPhotos.length} 张</span>
        </div>
        {nearbyPhotos.length > 0 ? (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {nearbyPhotos.map((photo) => (
              <button
                key={photo.key}
                type="button"
                className="group relative aspect-square overflow-hidden rounded-xl bg-paper-2"
                onClick={() => setViewerSrc(photo.src)}
                title={photo.caption}
              >
                <img src={photo.src} alt={photo.caption || '沿途照片'} loading="lazy" className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        ) : (
          <p className="py-4 text-note text-ink-3">
            没有找到拍摄时间与这段轨迹重合、且位置在 800 米范围内的照片。拍下的旅途照片会自动按时间窗关联到这里。
          </p>
        )}
      </section>

      <ConfirmDialog
        open={confirmDelete}
        title="删除这条轨迹？"
        message={`「${t.name}」的轨迹点数据将被删除（云端同步后其它设备也会移除），已导入的照片与足迹不受影响。`}
        confirmText="删除轨迹"
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          void deleteTrack(t.id).then(() => {
            bump()
            toast('轨迹已删除')
            nav.back()
          })
        }}
      />

      {viewerSrc ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/85 p-4"
          onClick={() => setViewerSrc(null)}
        >
          <img src={viewerSrc} alt="照片大图" className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      ) : null}
    </div>
  )
}
