import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  ArrowsClockwise,
  BookOpen,
  CaretRight,
  CheckCircle,
  Copy,
  DownloadSimple,
  WarningCircle,
} from '@phosphor-icons/react'
import { useI18n, useNav, useToast } from '../lib/app-context'
import type { AppRelease } from '../lib/cloud'
import { cn } from '../lib/cn'
import {
  APK_MIRRORS,
  UPDATE_MODES,
  channelLabel,
  formatSize,
  isNewerRelease,
  loadLatestRelease,
  measureBases,
  mirrorUrl,
  pickApk,
  readCustomBase,
  readUpdateChannel,
  readUpdateMode,
  writeCustomBase,
  writeUpdateChannel,
  writeUpdateMode,
  downloadApk,
  type UpdateChannel,
  type UpdateMode,
} from '../lib/update'

interface SpeedRow {
  base: string
  label: string
  host: string
  ms: number
}

export function DownloadPage() {
  const nav = useNav()
  const toast = useToast()
  const { tr } = useI18n()
  const [release, setRelease] = useState<AppRelease | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<UpdateMode>(() => readUpdateMode())
  const [customBase, setCustomBase] = useState(() => readCustomBase())
  const [channel, setChannel] = useState<UpdateChannel>(() => readUpdateChannel())
  const [busy, setBusy] = useState(false)
  const [speedBusy, setSpeedBusy] = useState(false)
  const [speeds, setSpeeds] = useState<SpeedRow[]>([])

  const load = useCallback(
    async (force = false) => {
      setLoading(true)
      try {
        const data = await loadLatestRelease(force)
        setRelease(data)
        setError('')
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('检查更新失败'))
      } finally {
        setLoading(false)
      }
    },
    [tr],
  )

  useEffect(() => {
    void load()
    // 只在进入页面时查询一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const apk = useMemo(() => pickApk(release), [release])
  const hasNewer = release ? isNewerRelease(release) : false

  const chooseMode = (next: UpdateMode) => {
    setMode(next)
    writeUpdateMode(next)
  }

  const chooseChannel = (next: UpdateChannel) => {
    if (next === channel) return
    setChannel(next)
    writeUpdateChannel(next)
    void load(true)
  }

  const changeCustomBase = (value: string) => {
    setCustomBase(value)
    writeCustomBase(value)
  }

  const previewBase =
    mode === 'custom'
      ? customBase.trim()
      : mode === 'mirror1'
        ? APK_MIRRORS[0]
        : mode === 'mirror2'
          ? APK_MIRRORS[1]
          : ''
  const previewUrl = apk ? mirrorUrl(previewBase, apk.url) : ''

  const modeHint =
    mode === 'auto'
      ? tr('自动测速 {n} 条线路后选最快', { n: APK_MIRRORS.length })
      : mode === 'mirror1'
        ? 'v6.gh-proxy.org'
        : mode === 'mirror2'
          ? 'cdn.gh-proxy.com'
          : mode === 'github'
            ? 'github.com'
            : customBase.trim() || 'github.com'

  const runSpeedTest = async (force = false) => {
    if (!apk || speedBusy) return
    setSpeedBusy(true)
    try {
      const results = await measureBases(apk.url, force)
      setSpeeds(results.slice(0, 5))
    } catch {
      toast(tr('测速失败，请稍后重试'))
    } finally {
      setSpeedBusy(false)
    }
  }

  const applySpeed = (item: SpeedRow) => {
    if (!item.base) {
      chooseMode('github')
    } else if (item.base === APK_MIRRORS[0]) {
      chooseMode('mirror1')
    } else if (item.base === APK_MIRRORS[1]) {
      chooseMode('mirror2')
    } else {
      changeCustomBase(item.base)
      chooseMode('custom')
    }
    toast(tr('已选择线路 {label}', { label: tr(item.label) }))
  }

  const useFastest = () => {
    const best = speeds[0]
    if (!best || !Number.isFinite(best.ms)) return
    applySpeed(best)
    toast(tr('已选择最快线路 {label}', { label: tr(best.label) }))
  }

  const download = async () => {
    if (!apk || busy) return
    setBusy(true)
    try {
      const picked = await downloadApk(apk.url, mode, customBase)
      if (mode === 'auto' && picked.ms >= 0) {
        toast(
          tr('已选最快线路 {label}（{ms} ms），完成后到系统「下载」目录查看', {
            label: tr(picked.label),
            ms: Math.round(picked.ms),
          }),
        )
      } else {
        toast(
          tr('已开始下载 {name}，完成后到系统「下载」目录或通知栏查看', {
            name: apk.name,
          }),
        )
      }
    } catch {
      toast(tr('打开下载失败，请复制链接后手动下载'))
    } finally {
      setBusy(false)
    }
  }

  const copyUrl = async () => {
    if (!previewUrl) return
    try {
      await navigator.clipboard.writeText(previewUrl)
      toast(tr('下载链接已复制'))
    } catch {
      toast(tr('复制失败，请长按链接手动复制'))
    }
  }

  const bestMs = speeds[0]?.ms

  return (
    <div className="mx-auto w-full max-w-[760px] space-y-4 pb-10">
      <header className="page-head pt-4">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => nav.back()}
            aria-label={tr('返回')}
            className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-ink-2 hover:text-ink"
          >
            <ArrowLeft size={19} />
          </button>
          <div className="min-w-0">
            <p className="page-kicker">Download &amp; Update</p>
            <h1 className="page-title mt-1 truncate">{tr('下载与更新')}</h1>
          </div>
        </div>
        <div className="flex shrink-0 rounded-full border border-line bg-surface p-0.5">
          {(['stable', 'beta'] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => chooseChannel(item)}
              className={cn(
                'press rounded-full px-2.5 py-1 text-caption transition-colors',
                channel === item ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
              )}
            >
              {tr(channelLabel(item))}
            </button>
          ))}
        </div>
      </header>

      <section className={cn('card overflow-hidden', hasNewer && 'border-accent/45')}>
        <div className="p-4">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption',
                hasNewer
                  ? 'bg-accent-soft text-accent'
                  : 'bg-paper-2 text-ink-3',
              )}
            >
              {hasNewer ? '●' : '✓'} {hasNewer ? tr('有新版本') : tr('已是最新')}
            </span>
            {release ? (
              <span className="text-caption text-ink-3">v{release.version}</span>
            ) : null}
          </div>

          <p className="mt-2.5 text-heading font-semibold leading-tight text-ink">
            {tr('当前 v{current}', { current: __APP_VERSION__ })}
          </p>
          <p className="mt-1 text-caption leading-5 text-ink-3">
            {loading
              ? tr('正在检查更新…')
              : error
                ? tr('检查更新失败，可稍后重试')
                : release
                  ? `${tr('最新 v{latest}', { latest: release.version })}${
                      apk ? ` · ${formatSize(apk.size)}` : ''
                    } · ${new Date(release.publishedAt).toLocaleDateString('zh-CN')}`
                  : tr('暂时无法获取最新版本')}
          </p>
        </div>

        <div className="space-y-2 border-t border-line p-3">
          <button
            type="button"
            className="btn-primary h-11 w-full"
            disabled={!apk || busy}
            onClick={() => void download()}
          >
            <DownloadSimple size={16} />
            {busy
              ? mode === 'auto'
                ? tr('正在测速…')
                : tr('正在打开…')
              : apk
                ? hasNewer
                  ? tr('下载 v{version}', { version: release?.version || '' })
                  : tr('下载安装包')
                : tr('暂无安装包')}
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-ghost h-9 flex-1 text-note"
              disabled={loading}
              onClick={() => void load(true)}
            >
              <ArrowsClockwise size={14} className={loading ? 'animate-spin' : undefined} />
              {loading ? tr('检查中…') : tr('重新检查')}
            </button>
            <button
              type="button"
              className="btn-ghost h-9 flex-1 text-note"
              onClick={() => nav.navigate({ name: 'changelog' })}
            >
              <BookOpen size={14} />
              {tr('更新日志')}
            </button>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="flex items-start justify-between gap-2 px-4 pt-3.5">
          <div className="min-w-0">
            <p className="text-body font-medium text-ink">{tr('下载线路')}</p>
            <p className="mt-0.5 text-caption leading-4 text-ink-3">
              {tr('测的是响应延迟，自动选最快的一条，不会真的下载安装包。')}
            </p>
          </div>
          <button
            type="button"
            className="chip shrink-0 px-2.5 py-1 text-caption"
            disabled={!apk || speedBusy}
            onClick={() => void runSpeedTest(true)}
          >
            <ArrowsClockwise size={12} className={speedBusy ? 'animate-spin' : undefined} />
            {speedBusy ? tr('测速中…') : speeds.length > 0 ? tr('重新测速') : tr('测速')}
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5 px-4 pt-3">
          {UPDATE_MODES.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={mode === item.key}
              onClick={() => chooseMode(item.key)}
              className={cn(
                'press rounded-lg border px-2.5 py-1.5 text-caption transition-colors',
                mode === item.key
                  ? 'border-accent bg-accent/10 font-medium text-accent'
                  : 'border-line text-ink-2 hover:border-ink-3/40',
              )}
            >
              {tr(item.label)}
            </button>
          ))}
        </div>

        {mode === 'custom' ? (
          <input
            value={customBase}
            onChange={(event) => changeCustomBase(event.target.value)}
            placeholder="https://your-proxy.example/"
            className="mx-4 mt-2 w-[calc(100%-2rem)] rounded-lg border border-line bg-paper px-2.5 py-2 text-note text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
          />
        ) : null}

        <p className="px-4 pt-2.5 text-caption leading-4 text-ink-3">
          {tr('当前线路：')}
          <span className="text-ink-2">{modeHint}</span>
          <span className="ml-1 text-ink-3">· {tr('留空等同 GitHub 直连')}</span>
        </p>

        {speeds.length > 0 ? (
          <div className="mx-4 mt-2.5 space-y-1 rounded-xl border border-line bg-paper/60 p-2">
            <div className="flex items-center justify-between px-1 pb-0.5">
              <span className="text-caption text-ink-3">{tr('最快 5 条 · 点击切换')}</span>
              <span className="text-caption text-ink-3">{tr('响应延迟')}</span>
            </div>
            {speeds.map((item, index) => {
              const reachable = Number.isFinite(item.ms)
              const slowest = speeds.reduce(
                (max, row) => (Number.isFinite(row.ms) ? Math.max(max, row.ms) : max),
                0,
              )
              // 以最快的一条为 100%：延迟差越大条越短，最小保留 12%
              const width =
                reachable && Number.isFinite(bestMs) && slowest > 0
                  ? Math.max(12, 100 - ((item.ms - bestMs) / slowest) * 85)
                  : 0
              return (
                <button
                  key={item.base || 'direct'}
                  type="button"
                  disabled={!reachable}
                  onClick={() => applySpeed(item)}
                  className={cn(
                    'press w-full rounded-lg px-2 py-1.5 text-left text-caption transition-colors',
                    index === 0 && reachable ? 'bg-accent/10' : 'hover:bg-paper-2',
                    !reachable && 'opacity-50',
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-ink-2">
                      {tr(item.label)}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 tabular-nums',
                        index === 0 && reachable ? 'text-accent' : 'text-ink-3',
                      )}
                    >
                      {reachable ? `${Math.round(item.ms)} ms` : tr('不可用')}
                    </span>
                  </span>
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-paper-2">
                    <span
                      className={cn(
                        'block h-full rounded-full',
                        index === 0 && reachable ? 'bg-accent' : 'bg-ink-3/40',
                      )}
                      style={{ width: `${width}%` }}
                    />
                  </span>
                </button>
              )
            })}
            <button
              type="button"
              className="btn-primary mt-1 h-8 w-full text-caption"
              disabled={!Number.isFinite(bestMs)}
              onClick={useFastest}
            >
              {tr('使用最快线路 {label}', { label: tr(speeds[0]?.label || '') })}
            </button>
          </div>
        ) : null}

        <div className="mt-3 flex items-center gap-2 border-t border-line px-4 py-2.5">
          <span className="min-w-0 flex-1 truncate text-caption text-ink-3">
            {previewUrl || tr('暂无下载链接')}
          </span>
          <button
            type="button"
            className="press flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-caption text-ink-2 hover:bg-paper-2"
            onClick={() => void copyUrl()}
          >
            <Copy size={13} />
            {tr('复制')}
          </button>
        </div>
      </section>

      <section className="panel overflow-hidden">
        <button
          type="button"
          onClick={() => nav.navigate({ name: 'changelog' })}
          className="press flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-paper-2/60"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-2 text-ink-2">
            <BookOpen size={16} />
          </span>
          <span className="min-w-0 flex-1 text-body text-ink">{tr('更新日志')}</span>
          <span className="shrink-0 text-note text-ink-3">{tr('历史版本')}</span>
          <CaretRight size={14} className="shrink-0 text-ink-3" />
        </button>
      </section>

      <p className="px-1 text-caption leading-5 text-ink-3">
        {tr('APK 会保存到系统「文件管理 → Download」目录，也可以从通知栏点击；首次安装需允许「安装未知应用」。')}
      </p>

      {error ? (
        <p className="flex items-center gap-1.5 px-1 text-caption text-ink-3">
          <WarningCircle size={14} className="text-warn" />
          {tr('无法连接更新服务器，请检查网络后重试')}
        </p>
      ) : release && !hasNewer ? (
        <p className="flex items-center gap-1.5 px-1 text-caption text-ink-3">
          <CheckCircle size={14} className="text-accent" />
          {tr('当前已是最新版本')}
        </p>
      ) : null}
    </div>
  )
}
