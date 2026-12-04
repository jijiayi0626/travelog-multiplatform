import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { Camera } from '@capacitor/camera'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  BellSimple,
  Camera as CameraIcon,
  Check,
  Images,
  MapPinLine,
  MapTrifold,
  Microphone,
  ShieldCheck,
  Sparkle,
  Translate,
  Wallet,
  X,
} from '@phosphor-icons/react'
import { cn } from '../lib/cn'
import { useI18n, useNav } from '../lib/app-context'
import { isNative, requestLocationPermission } from '../lib/native'
import {
  ensureExactAlarmPermission,
  ensureNotificationPermission,
  hasNotificationPermission,
} from '../lib/reminder'
import { hasOnboarded, markOnboarded, subscribeOnboardingOpen } from '../lib/onboarding'
import { getAIPrefs, setAIPrefs, type AIOrder } from '../lib/ai-prefs'

const STEPS = [
  { key: 'welcome', Icon: MapTrifold },
  { key: 'language', Icon: Translate },
  { key: 'account', Icon: ShieldCheck },
  { key: 'model', Icon: Sparkle },
  { key: 'features', Icon: Images },
] as const

type PermissionState = 'idle' | 'granted' | 'denied' | 'unsupported' | 'busy'

/** 定位权限没有原生 check 接口，网页端 / WebView 支持时用 Permissions API 回显 */
async function checkLocationGranted(): Promise<boolean> {
  try {
    if (!navigator.permissions) return false
    const status = await navigator.permissions.query({ name: 'geolocation' })
    return status.state === 'granted'
  } catch {
    return false
  }
}

async function checkCameraPermission(): Promise<PermissionState> {
  try {
    const status = await Camera.checkPermissions()
    return status.camera === 'granted' ? 'granted' : status.camera === 'denied' ? 'denied' : 'idle'
  } catch {
    return 'unsupported'
  }
}

async function checkSpeechPermission(): Promise<PermissionState> {
  if (!isNative()) return 'unsupported'
  try {
    const { SpeechRecognition } = await import('@capacitor-community/speech-recognition')
    const available = await SpeechRecognition.available()
    if (!available.available) return 'unsupported'
    const permission = (await SpeechRecognition.checkPermissions()).speechRecognition
    return permission === 'granted' ? 'granted' : 'idle'
  } catch {
    return 'unsupported'
  }
}

export function Onboarding() {
  const { tr, lang, setLang } = useI18n()
  const nav = useNav()
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState(0)
  const [permissions, setPermissions] = useState<{
    location: PermissionState
    notification: PermissionState
    camera: PermissionState
    speech: PermissionState
  }>({ location: 'idle', notification: 'idle', camera: 'idle', speech: 'idle' })

  // 进入权限步骤时回显系统里已有的授权状态，已授权的直接显示「已开启」
  useEffect(() => {
    if (!open || STEPS[step].key !== 'account') return
    let alive = true
    void (async () => {
      const [location, notification, camera, speech] = await Promise.all([
        checkLocationGranted(),
        hasNotificationPermission(),
        checkCameraPermission(),
        checkSpeechPermission(),
      ])
      if (!alive) return
      const notificationDenied =
        !notification &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'denied'
      setPermissions({
        location: location ? 'granted' : 'idle',
        notification: notification ? 'granted' : notificationDenied ? 'denied' : 'idle',
        camera,
        speech,
      })
    })()
    return () => {
      alive = false
    }
  }, [open, step])

  useEffect(() => {
    const unsubscribe = subscribeOnboardingOpen(() => {
      setStep(0)
      setOpen(true)
    })
    let timer = 0
    // 只读分享页是给未安装的朋友看的，不弹新手引导
    const sharing = window.location.hash.startsWith('#/share/')
    if (!hasOnboarded() && !sharing) {
      timer = window.setTimeout(() => setOpen(true), 900)
    }
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (event: KeyboardEvent) => {
      // 捕获阶段截断，避免底层 App 的快捷键（n / ? / /）在引导层下面触发
      event.stopPropagation()
      if (event.key === 'Escape') finish()
      if (event.key === 'ArrowRight') next()
      if (event.key === 'ArrowLeft') setStep((value) => Math.max(0, value - 1))
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', onKey, true)
    }
  })

  // 引导期间的模型偏好：先同步到共享设置，下一步开始即可生效
  const [aiOrder, setAIOrder] = useState<AIOrder>(() => getAIPrefs().order)
  const [localFallback, setLocalFallback] = useState(() => getAIPrefs().localFallback)
  const chooseAIOrder = (order: AIOrder) => {
    setAIOrder(order)
    setAIPrefs({ order })
  }
  const chooseFallback = () => {
    const next = !localFallback
    setLocalFallback(next)
    setAIPrefs({ localFallback: next })
  }

  if (!open) return null

  const current = STEPS[step]
  const last = step === STEPS.length - 1

  function close() {
    markOnboarded()
    setOpen(false)
  }

  function finish() {
    markOnboarded()
    setOpen(false)
    nav.navigate({ name: 'trips' })
  }

  function next() {
    if (last) finish()
    else setStep((value) => Math.min(STEPS.length - 1, value + 1))
  }

  const requestLocation = async () => {
    setPermissions((prev) => ({ ...prev, location: 'busy' }))
    const granted = await requestLocationPermission()
    setPermissions((prev) => ({ ...prev, location: granted ? 'granted' : 'denied' }))
  }

  const requestNotification = async () => {
    setPermissions((prev) => ({ ...prev, notification: 'busy' }))
    const granted = await ensureNotificationPermission()
    setPermissions((prev) => ({ ...prev, notification: granted ? 'granted' : 'denied' }))
    // 精确闹钟只影响送达时间，仅 Android 需要，失败不阻塞通知授权
    if (granted && Capacitor.getPlatform() === 'android') void ensureExactAlarmPermission()
  }

  const requestCamera = async () => {
    setPermissions((prev) => ({ ...prev, camera: 'busy' }))
    try {
      const result = await Camera.requestPermissions({ permissions: ['camera'] })
      setPermissions((prev) => ({
        ...prev,
        camera: result.camera === 'granted' ? 'granted' : 'denied',
      }))
    } catch {
      setPermissions((prev) => ({ ...prev, camera: 'unsupported' }))
    }
  }

  const requestSpeech = async () => {
    if (!isNative()) {
      setPermissions((prev) => ({ ...prev, speech: 'unsupported' }))
      return
    }
    setPermissions((prev) => ({ ...prev, speech: 'busy' }))
    try {
      const { SpeechRecognition } = await import('@capacitor-community/speech-recognition')
      const available = await SpeechRecognition.available()
      if (!available.available) {
        setPermissions((prev) => ({ ...prev, speech: 'unsupported' }))
        return
      }
      const result = await SpeechRecognition.requestPermissions()
      setPermissions((prev) => ({
        ...prev,
        speech: result.speechRecognition === 'granted' ? 'granted' : 'denied',
      }))
    } catch {
      setPermissions((prev) => ({ ...prev, speech: 'unsupported' }))
    }
  }

  const permissionRows = [
    {
      key: 'location',
      Icon: MapPinLine,
      title: tr('位置权限'),
      description: tr('用于记录足迹、给照片归类。'),
      state: permissions.location,
      onRequest: requestLocation,
    },
    {
      key: 'notification',
      Icon: BellSimple,
      title: tr('通知权限'),
      description: tr('用于出发倒计时和日程提醒。'),
      state: permissions.notification,
      onRequest: requestNotification,
    },
    {
      key: 'camera',
      Icon: CameraIcon,
      title: tr('相机权限'),
      description: tr('拍摄小票自动识别，也能给记录配图。'),
      state: permissions.camera,
      onRequest: requestCamera,
    },
    {
      key: 'speech',
      Icon: Microphone,
      title: tr('录音权限（可选）'),
      description: tr('语音速记需要，部分设备不支持，可跳过。系统语音不可用时可下载离线语音模型。'),
      state: permissions.speech,
      onRequest: requestSpeech,
    },
  ]

  const copy = stepCopy(current.key, tr)

  return createPortal(
    <div className="fixed inset-0 z-[85] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={tr('新手引导')}>
      <button
        type="button"
        aria-label={tr('关闭')}
        onClick={close}
        className="fade-in absolute inset-0 bg-[#0b0b0a]/55 backdrop-blur-[2px]"
      />
      <div
        className="fade-in relative w-full overflow-hidden rounded-t-[1.8rem] border border-line bg-paper sm:max-w-[520px] sm:rounded-[1.8rem]"
        style={{ boxShadow: 'var(--shadow-float)' }}
      >
        <div className="flex items-center justify-between px-5 pt-4">
          <span className="text-caption uppercase tracking-[0.2em] text-ink-3">
            {tr('第 {n} / {total} 步', { n: step + 1, total: STEPS.length })}
          </span>
          <button
            type="button"
            onClick={close}
            aria-label={tr('关闭')}
            className="press -mr-1 flex h-8 w-8 items-center justify-center rounded-full text-ink-3 hover:bg-paper-2 hover:text-ink"
          >
            <X size={17} />
          </button>
        </div>

        <div className="px-5 pb-5 pt-3">
          <div className="flex items-start gap-4">
            <span
              className={cn(
                'flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl',
                step === STEPS.length - 1 ? 'bg-accent-soft text-accent' : 'bg-paper-2 text-ink-2',
              )}
            >
              <current.Icon size={26} weight={step === 0 ? 'fill' : 'regular'} />
            </span>
            <div className="min-w-0 pt-0.5">
              <h2 className="text-title font-semibold tracking-tight text-ink">{copy.title}</h2>
              <p className="mt-1.5 text-body-sm leading-6 text-ink-2">{copy.body}</p>
            </div>
          </div>

          {current.key === 'welcome' ? (
            <div className="mt-5 grid grid-cols-5 gap-1.5">
              {[
                { Icon: MapTrifold, label: tr('行程') },
                { Icon: Images, label: tr('相册') },
                { Icon: MapPinLine, label: tr('足迹') },
                { Icon: Wallet, label: tr('账本') },
                { Icon: Sparkle, label: tr('我的') },
              ].map(({ Icon, label }) => (
                <div key={label} className="rounded-xl border border-line bg-surface px-1 py-2.5 text-center">
                  <Icon size={17} className="mx-auto text-ink-2" />
                  <span className="mt-1 block text-caption text-ink-3">{label}</span>
                </div>
              ))}
            </div>
          ) : null}

          {current.key === 'language' ? (
            <div className="mt-5 grid grid-cols-2 gap-2">
              {(
                [
                  ['zh', '中文', '界面与 AI 回复使用中文'],
                  ['en', 'English', 'Use English for the interface'],
                ] as const
              ).map(([key, label, hint]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLang(key)}
                  className={cn(
                    'press rounded-xl border px-3 py-3 text-left transition-colors',
                    lang === key
                      ? 'border-accent bg-accent/10'
                      : 'border-line bg-surface hover:border-ink-3/40',
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-body font-medium text-ink">{label}</span>
                    {lang === key ? <Check size={15} className="text-accent" /> : null}
                  </span>
                  <span className="mt-1 block text-caption leading-4 text-ink-3">{hint}</span>
                </button>
              ))}
            </div>
          ) : null}

          {current.key === 'account' ? (
            <div className="mt-5 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className="btn-primary h-10 text-note"
                  onClick={() => {
                    close()
                    nav.navigate({ name: 'sync', mode: 'login' })
                  }}
                >
                  登录已有账号
                </button>
                <button
                  type="button"
                  className="btn-ghost h-10 text-note"
                  onClick={() => {
                    close()
                    nav.navigate({ name: 'sync', mode: 'register' })
                  }}
                >
                  注册新账号
                </button>
              </div>
              <p className="text-caption leading-4 text-ink-3">
                不登录也能先用本地功能；登录后手机、平板与网页会自动同步。
              </p>
              {permissionRows.map(({ key, Icon, title, description, state, onRequest }) => {
                const granted = state === 'granted'
                return (
                  <div
                    key={key}
                    className="flex items-start gap-3 rounded-xl border border-line bg-surface px-3 py-2.5"
                  >
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-paper-2 text-ink-2">
                      <Icon size={15} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-body-sm text-ink">{title}</p>
                      <p className="mt-0.5 text-caption leading-4 text-ink-3">{description}</p>
                      {state === 'unsupported' ? (
                        <p className="mt-1 text-caption text-ink-3">{tr('当前设备不支持，可跳过')}</p>
                      ) : state === 'denied' ? (
                        <p className="mt-1 text-caption text-ink-3">{tr('未开启，可稍后在系统设置里修改')}</p>
                      ) : null}
                    </div>
                    {granted ? (
                      <span className="flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-1 text-caption text-accent">
                        <Check size={12} />
                        {tr('已开启')}
                      </span>
                    ) : state === 'unsupported' ? null : (
                      <button
                        type="button"
                        className="chip shrink-0 px-2.5 py-1 text-caption"
                        disabled={state === 'busy'}
                        onClick={onRequest}
                      >
                        {state === 'busy' ? tr('请求中…') : tr('开启')}
                      </button>
                    )}
                  </div>
                )
              })}
              <p className="pt-0.5 text-caption leading-4 text-ink-3">
                {tr('都可以跳过，之后在系统设置里随时修改。')}
              </p>
            </div>
          ) : null}

          {current.key === 'model' ? (
            <div className="mt-5 space-y-2">
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['cloud-first', '云端优先'],
                    ['local-first', '本地优先'],
                    ['local-only', '仅本地'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => chooseAIOrder(key)}
                    className={cn(
                      'press rounded-lg border px-2 py-2 text-caption',
                      aiOrder === key
                        ? 'border-accent bg-accent/10 font-medium text-accent'
                        : 'border-line text-ink-2',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-body-sm text-ink">云端失败时用本地规则</p>
                  <p className="mt-0.5 text-caption leading-4 text-ink-3">
                    离线也能生成打包清单、行程草稿和花费统计，不需要下载大模型。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={chooseFallback}
                  aria-pressed={localFallback}
                  className={cn(
                    'press relative h-6 w-11 shrink-0 rounded-full transition-colors',
                    localFallback ? 'bg-accent' : 'bg-paper-2',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
                      localFallback ? 'left-[22px]' : 'left-0.5',
                    )}
                  />
                </button>
              </div>
              <p className="text-caption leading-4 text-ink-3">
                所有 AI 都会先尝试云端，再按这里的设置决定是否用本地规则；随时可在「我的 → 模型」修改。
              </p>
            </div>
          ) : null}

          {current.key === 'features' ? (
            <div className="mt-5 grid grid-cols-2 gap-1.5">
              {[
                ['行程', '按天排日程，冲突与体力提醒'],
                ['相册', '照片按旅程自动归类'],
                ['足迹', '点亮你去过的城市'],
                ['账本', '记账、预算与 AI 花费分析'],
                ['旅伴协作', '评论、投票与同步'],
                ['模型', '云端优先，离线本地兜底'],
              ].map(([title, hint]) => (
                <div key={title} className="rounded-xl border border-line bg-surface px-3 py-2.5">
                  <p className="text-body-sm font-medium text-ink">{title}</p>
                  <p className="mt-0.5 text-caption leading-4 text-ink-3">{hint}</p>
                </div>
              ))}
            </div>
          ) : null}

          <div className="mt-5 flex gap-1.5">
            {STEPS.map((item, index) => (
              <button
                key={item.key}
                type="button"
                aria-label={tr('第 {n} / {total} 步', { n: index + 1, total: STEPS.length })}
                onClick={() => setStep(index)}
                className={cn(
                  'h-1.5 flex-1 rounded-full transition-colors',
                  index <= step ? 'bg-accent' : 'bg-paper-2',
                )}
              />
            ))}
          </div>
        </div>

        <div className="safe-bottom flex items-center justify-between gap-3 border-t border-line px-5 py-3">
          <button type="button" className="btn-ghost h-10 px-2 text-ink-3" onClick={close}>
            {tr('跳过')}
          </button>
          <div className="flex items-center gap-2">
            {step > 0 ? (
              <button
                type="button"
                className="btn-ghost h-10"
                onClick={() => setStep((value) => Math.max(0, value - 1))}
              >
                {tr('上一步')}
              </button>
            ) : null}
            <button type="button" className="btn-primary h-10" onClick={next}>
              {last ? <Check size={16} /> : null}
              {last ? tr('开始记录') : tr('下一步')}
              {last ? null : <ArrowRight size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function stepCopy(
  key: (typeof STEPS)[number]['key'],
  tr: (zh: string, vars?: Record<string, string | number>) => string,
): { title: string; body: string } {
  switch (key) {
    case 'language':
      return {
        title: tr('先选首选语言'),
        body: tr('界面、日期格式和 AI 回复都会使用这个语言；之后在「我的 → 外观与语言」里可以随时切换。'),
      }
    case 'account':
      return {
        title: tr('账号与权限'),
        body: tr('登录后手机、平板和网页自动同步。位置用于足迹与照片归类，通知用于日程提醒，相机用于拍小票；都可以先跳过。'),
      }
    case 'model':
      return {
        title: tr('选择 AI 模型顺序'),
        body: tr('所有 AI 先尝试云端；云端不可用时可以用内置的本地规则兜底，离线也能生成清单、行程草稿和花费统计。'),
      }
    case 'features':
      return {
        title: tr('这些功能都在'),
        body: tr('行程、相册、足迹、账本、旅伴协作与 AI 助手都已就位；可以从底部导航或左侧栏逐个体验。'),
      }
    default:
      return {
        title: tr('欢迎来到旅记'),
        body: tr('把旅程、日程、照片与花费都收进一个地方。先花一分钟，看看从哪里开始。'),
      }
  }
}
