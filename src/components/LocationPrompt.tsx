import { useEffect, useState } from 'react'
import { MapPinLine, X } from '@phosphor-icons/react'
import { useI18n } from '../lib/app-context'
import { isNative } from '../lib/native'

const SNOOZE_KEY = 'travelog.locationPromptSnooze'
const SNOOZE_MS = 10 * 60_000

async function geolocationState(): Promise<PermissionState | 'unsupported'> {
  try {
    if (!navigator.permissions) return 'prompt'
    const status = await navigator.permissions.query({ name: 'geolocation' })
    return status.state
  } catch {
    return 'unsupported'
  }
}

/**
 * 网页端定位权限提示：没授权时反复出现，直到用户授权或每次选择稍后（10 分钟后再提醒）。
 * 原生端由系统权限弹窗处理，不再叠加横幅。
 */
export function LocationPrompt() {
  const { tr } = useI18n()
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [denied, setDenied] = useState(false)

  useEffect(() => {
    if (isNative()) return
    let alive = true
    const check = async () => {
      if (!alive || document.visibilityState !== 'visible') return
      const state = await geolocationState()
      if (!alive) return
      if (state === 'granted') {
        setVisible(false)
        return
      }
      setDenied(state === 'denied')
      const snoozeUntil = Number(sessionStorage.getItem(SNOOZE_KEY) || 0)
      setVisible(Date.now() >= snoozeUntil)
    }
    void check()
    const timer = window.setInterval(check, 45_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      alive = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [])

  if (isNative() || !visible) return null

  const request = () => {
    if (busy) return
    if (!navigator.geolocation) return
    setBusy(true)
    navigator.geolocation.getCurrentPosition(
      () => {
        setBusy(false)
        setVisible(false)
      },
      () => {
        setBusy(false)
        setDenied(true)
      },
      { enableHighAccuracy: true, timeout: 12000 },
    )
  }

  const snooze = () => {
    try {
      sessionStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS))
    } catch {
      /* 隐私模式忽略 */
    }
    setVisible(false)
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(76px+env(safe-area-inset-bottom))] z-[72] flex justify-center px-4 lg:bottom-6">
      <div className="pointer-events-auto flex w-full max-w-[520px] items-start gap-3 rounded-2xl border border-line bg-paper px-3.5 py-3 shadow-[var(--shadow-float)]">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <MapPinLine size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body-sm font-medium text-ink">{tr('开启定位，才能记录足迹')}</p>
          <p className="mt-0.5 text-caption leading-4 text-ink-3">
            {denied
              ? tr('定位权限被拒绝了，请在浏览器地址栏的权限设置里改为「允许」。')
              : tr('网页版需要你允许定位，才能自动识别城市与街道、给照片归类。')}
          </p>
          <div className="mt-2 flex gap-1.5">
            <button
              type="button"
              className="btn-primary h-8 px-3 text-caption"
              disabled={busy}
              onClick={request}
            >
              {busy ? tr('请求中…') : tr('开启定位')}
            </button>
            <button type="button" className="btn-ghost h-8 px-3 text-caption" onClick={snooze}>
              {tr('稍后再说')}
            </button>
          </div>
        </div>
        <button
          type="button"
          aria-label={tr('关闭')}
          onClick={snooze}
          className="press -mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-paper-2 hover:text-ink"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  )
}
