import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy, MapPinLine, NavigationArrow, X } from '@phosphor-icons/react'
import { useI18n } from '../lib/app-context'
import { copyText } from '../lib/utils'
import { openAmapMarker, openBaiduMarker, openSystemMap, openTencentMarker } from '../lib/amap'

export interface NavigationTarget {
  lat: number
  lng: number
  name: string
  address?: string
}

const EVENT = 'travelog:open-navigation'

/** 任意位置点击导航图标时调用：先打开地点介绍页，不直接进入导航 */
export function openNavigation(target: NavigationTarget): void {
  window.dispatchEvent(new CustomEvent<NavigationTarget>(EVENT, { detail: target }))
}

export function NavigationSheet() {
  const { tr } = useI18n()
  const [target, setTarget] = useState<NavigationTarget | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<NavigationTarget>).detail
      if (detail && Number.isFinite(detail.lat) && Number.isFinite(detail.lng)) {
        setCopied(false)
        setTarget(detail)
      }
    }
    window.addEventListener(EVENT, onOpen)
    return () => window.removeEventListener(EVENT, onOpen)
  }, [])

  useEffect(() => {
    if (!target) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTarget(null)
    }
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = ''
      window.removeEventListener('keydown', onKey)
    }
  }, [target])

  if (!target) return null

  const name = target.name || tr('目的地')
  const coord = `${target.lat.toFixed(5)}, ${target.lng.toFixed(5)}`
  const apps = [
    {
      key: 'amap',
      label: tr('高德地图'),
      hint: tr('打开地点页，可在应用内继续导航'),
      action: () => openAmapMarker(target.lat, target.lng, name),
    },
    {
      key: 'baidu',
      label: tr('百度地图'),
      hint: tr('打开地点页，可在应用内继续导航'),
      action: () => openBaiduMarker(target.lat, target.lng, name),
    },
    {
      key: 'tencent',
      label: tr('腾讯地图'),
      hint: tr('打开地点页，可在应用内继续导航'),
      action: () => openTencentMarker(target.lat, target.lng, name),
    },
    {
      key: 'system',
      label: tr('系统地图 / 其他地图'),
      hint: tr('由系统弹出选择窗口，装了什么地图都能选'),
      action: () => openSystemMap(target.lat, target.lng, name),
    },
  ]

  const copy = async () => {
    const text = `${name} ${coord}${target.address ? ` ${target.address}` : ''}`
    const ok = await copyText(text)
    setCopied(ok)
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-end justify-center sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label={tr('地点详情')}
    >
      <button
        type="button"
        aria-label={tr('关闭')}
        onClick={() => setTarget(null)}
        className="fade-in absolute inset-0 bg-[#0b0b0a]/55 backdrop-blur-[2px]"
      />
      <div className="fade-in relative w-full overflow-hidden rounded-t-[1.8rem] border border-line bg-paper sm:max-w-[520px] sm:rounded-[1.8rem]">
        <div className="flex items-start justify-between gap-3 px-5 pt-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <MapPinLine size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-title font-semibold tracking-tight text-ink">{name}</h2>
              <p className="mt-0.5 text-caption tabular-nums text-ink-3">{coord}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setTarget(null)}
            aria-label={tr('关闭')}
            className="press -mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-paper-2 hover:text-ink"
          >
            <X size={17} />
          </button>
        </div>

        <div className="px-5 pb-5 pt-4">
          {target.address ? (
            <p className="mb-3 rounded-xl bg-paper-2/60 px-3 py-2 text-body-sm leading-5 text-ink-2">
              {target.address}
            </p>
          ) : null}

          <div className="space-y-1.5">
            {apps.map((app) => (
              <div
                key={app.key}
                className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-body-sm font-medium text-ink">{app.label}</p>
                  <p className="mt-0.5 text-caption leading-4 text-ink-3">{app.hint}</p>
                </div>
                <button
                  type="button"
                  onClick={() => app.action()}
                  className="press flex h-8 shrink-0 items-center gap-1 rounded-full bg-accent-soft px-3 text-caption font-medium text-accent"
                >
                  <NavigationArrow size={12} />
                  {tr('打开')}
                </button>
              </div>
            ))}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <p className="text-caption leading-4 text-ink-3">
              {tr('先打开地点页，确认后再在地图应用里开始导航。')}
            </p>
            <button
              type="button"
              onClick={() => void copy()}
              className="press flex h-8 shrink-0 items-center gap-1 rounded-full border border-line px-2.5 text-caption text-ink-2 hover:text-ink"
            >
              <Copy size={12} />
              {copied ? tr('已复制') : tr('复制地点')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
