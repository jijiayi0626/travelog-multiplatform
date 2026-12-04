import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Brain,
  CaretDown,
  Cpu,
  DownloadSimple,
  PaperPlaneTilt,
  Sparkle,
  Stop,
  Trash,
  WifiSlash,
} from '@phosphor-icons/react'
import type { Footprint, TripView } from '../lib/types'
import { listFootprints, listTrips, stats } from '../lib/repo'
import { useLoader } from '../lib/hooks'
import { localAssistantReply, type LocalAIData } from '../lib/local-ai'
import {
  LOCAL_MODELS,
  MODEL_SOURCES,
  cancelLocalModel,
  deleteLocalModel,
  generateWithLocalModel,
  getModelPrefs,
  isModelDownloaded,
  loadLocalModel,
  requestPersistentStorage,
  setModelPrefs,
  type ModelPrefs,
  type ModelProgress,
} from '../lib/local-model'
import { useI18n, useNav, useToast } from '../lib/app-context'
import { cn } from '../lib/cn'

interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  localModel?: boolean
}

const QUICK_PROMPTS = [
  '我的总花费是多少？',
  '下一趟行程怎么安排？',
  '帮我生成打包清单',
  '我去过哪些城市？',
  '最近拍了几张照片？',
]

let seq = 0

export function LocalAIPage() {
  const nav = useNav()
  const { tr } = useI18n()
  const toast = useToast()
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: '我是本地 AI，完全在设备上运行，不会把你的行程发到云端。可以问我花费、下一趟安排、打包清单或足迹。',
    },
  ])
  const [prefs, setPrefs] = useState<ModelPrefs>(() => getModelPrefs())
  const [ready, setReady] = useState(() => isModelDownloaded(getModelPrefs().modelId))
  const [modelOpen, setModelOpen] = useState(false)
  const [modelBusy, setModelBusy] = useState(false)
  const [modelError, setModelError] = useState('')
  const [progress, setProgress] = useState<ModelProgress | null>(null)
  const timerRef = useRef<number | null>(null)
  const cancelledRef = useRef(false)
  const askIdRef = useRef(0)

  const loader = useCallback(async () => {
    const [trips, footprints, summary] = await Promise.all([listTrips(), listFootprints(), stats()])
    const data: LocalAIData = {
      trips: trips.map((trip: TripView) => ({
        title: trip.title,
        destination: trip.destination,
        startDate: trip.startDate,
        endDate: trip.endDate,
        budget: trip.budget ?? 0,
      })),
      stats: {
        trips: summary.tripCount,
        days: summary.totalDays,
        cities: summary.cityCount,
        photos: summary.photoCount,
        totalCny: summary.totalCny,
      },
      cities: uniqueCities(footprints),
    }
    return data
  }, [])

  const { data } = useLoader(loader, {
    trips: [],
    stats: { trips: 0, days: 0, cities: 0, photos: 0, totalCny: 0 },
    cities: [],
  })

  useEffect(() => {
    setReady(isModelDownloaded(prefs.modelId))
  }, [prefs.modelId])

  // 离开页面时终止 Worker，避免推理在后台继续占用资源
  useEffect(() => {
    return () => {
      cancelLocalModel()
    }
  }, [])

  const systemPrompt = `你是旅记的离线旅行助手，用简体中文回答，简洁、直接。只根据下面用户数据回答，不要编造没有的行程或花费。\n用户数据：${JSON.stringify(
    data,
  )}`

  const savePrefs = (patch: Partial<ModelPrefs>) => {
    const next = setModelPrefs(patch)
    setPrefs(next)
    return next
  }

  const downloadModel = async () => {
    if (modelBusy) return
    setModelBusy(true)
    setModelError('')
    setProgress({ file: '', percent: 0, loaded: 0, total: 0 })
    try {
      await requestPersistentStorage()
      await loadLocalModel(prefs.modelId, setProgress)
      setReady(true)
      savePrefs({ useModel: true })
      setModelOpen(false)
      toast('本地小模型已就绪，断网也能回答')
    } catch (error) {
      setModelError(
        error instanceof Error
          ? error.message
          : '下载失败，请检查网络或切换下载源后重试',
      )
    } finally {
      setModelBusy(false)
      setProgress(null)
    }
  }

  const removeModel = async () => {
    if (modelBusy) return
    setModelBusy(true)
    try {
      await deleteLocalModel(prefs.modelId)
      setReady(false)
      savePrefs({ useModel: false })
      toast('已删除本地模型缓存')
    } finally {
      setModelBusy(false)
    }
  }

  const addReply = (text: string, localModel = false) => {
    setMessages((list) => [
      ...list,
      { id: `a-${(seq += 1)}`, role: 'assistant', text, localModel },
    ])
    setBusy(false)
  }

  const ask = (question: string) => {
    const text = question.trim()
    if (!text || busy) return
    const history = messages
      .filter((message) => message.id !== 'welcome')
      .slice(-4)
      .map((message) => ({ role: message.role, content: message.text }))
    setMessages((list) => [...list, { id: `u-${(seq += 1)}`, role: 'user', text }])
    setInput('')
    setBusy(true)
    cancelledRef.current = false
    const askId = ++askIdRef.current

    if (prefs.useModel && ready) {
      void generateWithLocalModel({
        modelId: prefs.modelId,
        system: systemPrompt,
        question: text,
        history,
      })
        .then((reply) => {
          if (cancelledRef.current || askId !== askIdRef.current) return
          const clean = reply.trim()
          addReply(clean || localAssistantReply(text, data), Boolean(clean))
        })
        .catch(() => {
          if (cancelledRef.current || askId !== askIdRef.current) return
          addReply(
            `${localAssistantReply(text, data)}\n\n（小模型暂时不可用，已用本地规则回答）`,
          )
        })
      return
    }

    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      addReply(localAssistantReply(text, data))
    }, 320)
  }

  const stopGeneration = () => {
    cancelledRef.current = true
    askIdRef.current += 1
    if (timerRef.current) window.clearTimeout(timerRef.current)
    cancelLocalModel()
    addReply('已停止生成。')
  }

  const reset = () => {
    cancelLocalModel()
    cancelledRef.current = true
    askIdRef.current += 1
    setBusy(false)
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        text: '对话已清空。我仍然只在本地读取你的行程数据。',
      },
    ])
  }

  const selectedModel = LOCAL_MODELS.find((item) => item.id === prefs.modelId) || LOCAL_MODELS[0]

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-120px)] w-full max-w-[760px] flex-col">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <button
            type="button"
            onClick={() => {
              cancelLocalModel()
              nav.back()
            }}
            className="press mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line text-ink-2 hover:text-ink"
            aria-label={tr('返回')}
          >
            <ArrowLeft size={16} />
          </button>
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-title font-semibold tracking-tight text-ink">
              <Brain size={20} className="text-accent" />
              {tr('本地 AI')}
            </h1>
            <p className="mt-0.5 flex items-center gap-1 text-caption text-ink-3">
              <WifiSlash size={12} />
              {prefs.useModel && ready
                ? tr('小模型已下载 · 断网可用')
                : tr('完全离线 · 只读取本机数据')}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={reset}
          className="press flex h-9 shrink-0 items-center gap-1 rounded-full border border-line px-2.5 text-caption text-ink-3 hover:text-ink"
        >
          <Trash size={12} />
          {tr('清空')}
        </button>
      </div>

      <section className="mt-3 rounded-2xl border border-line bg-surface">
        <button
          type="button"
          onClick={() => setModelOpen((value) => !value)}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
        >
          <Cpu size={15} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-ink">
            {tr('本地小模型')}
            <span className="ml-1 text-caption font-normal text-ink-3">
              {ready
                ? `${selectedModel.label} · 已下载`
                : `${selectedModel.label} · ${selectedModel.size}`}
            </span>
          </span>
          <CaretDown
            size={14}
            className={cn('shrink-0 text-ink-3 transition-transform', modelOpen && 'rotate-180')}
          />
        </button>

        {modelOpen ? (
          <div className="space-y-2.5 border-t border-line px-3 py-3">
            <div className="grid gap-1.5 sm:grid-cols-2">
              {LOCAL_MODELS.map((model) => (
                <button
                  key={model.id}
                  type="button"
                  disabled={modelBusy}
                  onClick={() => {
                    savePrefs({ modelId: model.id })
                    setReady(isModelDownloaded(model.id))
                    setModelError('')
                  }}
                  className={cn(
                    'rounded-xl border px-2.5 py-2 text-left transition-colors',
                    prefs.modelId === model.id
                      ? 'border-accent bg-accent/10'
                      : 'border-line bg-paper/50',
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-body-sm font-medium text-ink">{model.label}</span>
                    <span className="text-caption text-ink-3">{model.size}</span>
                  </span>
                  <span className="mt-0.5 block text-caption leading-4 text-ink-3">
                    {model.note}
                  </span>
                </button>
              ))}
            </div>

            <p className="text-caption leading-4 text-ink-3">
              {tr('首次使用会额外下载约 21 MB 推理运行时，之后缓存在本机。')}
            </p>

            <div className="flex items-center justify-between gap-2">
              <span className="text-caption text-ink-3">{tr('下载源')}</span>
              <div className="flex gap-1">
                {MODEL_SOURCES.map((source) => (
                  <button
                    key={source.id}
                    type="button"
                    onClick={() => savePrefs({ source: source.id })}
                    className={cn(
                      'press rounded-full border px-2.5 py-1 text-caption',
                      prefs.source === source.id
                        ? 'border-accent bg-accent/10 text-accent'
                        : 'border-line text-ink-2',
                    )}
                    title={source.note}
                  >
                    {tr(source.label)}
                  </button>
                ))}
              </div>
            </div>

            {ready ? (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-body-sm text-ink">{tr('使用小模型回答')}</p>
                  <p className="text-caption leading-4 text-ink-3">
                    {tr('开启后优先用设备上的模型；关闭则用轻量规则。')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => savePrefs({ useModel: !prefs.useModel })}
                  aria-pressed={prefs.useModel}
                  className={cn(
                    'press relative h-6 w-11 shrink-0 rounded-full transition-colors',
                    prefs.useModel ? 'bg-accent' : 'bg-paper-2',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
                      prefs.useModel ? 'left-[22px]' : 'left-0.5',
                    )}
                  />
                </button>
              </div>
            ) : null}

            {progress ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-caption text-ink-3">
                  <span className="truncate">{progress.file || tr('准备下载…')}</span>
                  <span className="tabular-nums">
                    {progress.total > 0
                      ? `${Math.round(progress.loaded / 1048576)} / ${Math.round(progress.total / 1048576)} MB · `
                      : ''}
                    {Math.round(progress.percent)}%
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-paper-2">
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{ width: `${Math.max(2, progress.percent)}%` }}
                  />
                </div>
              </div>
            ) : null}

            {modelError ? (
              <p className="rounded-lg bg-danger/10 px-2.5 py-2 text-caption leading-4 text-danger">
                {modelError}
              </p>
            ) : null}

            <div className="flex gap-1.5">
              <button
                type="button"
                className="btn-primary h-9 flex-1 text-note"
                disabled={modelBusy}
                onClick={() => void downloadModel()}
              >
                <DownloadSimple size={16} />
                {modelBusy
                  ? tr('下载中…')
                  : ready
                    ? tr('重新加载模型')
                    : tr('下载并加载')}
              </button>
              {ready ? (
                <button
                  type="button"
                  className="btn-ghost h-9 shrink-0 px-3 text-caption"
                  disabled={modelBusy}
                  onClick={() => void removeModel()}
                >
                  {tr('删除')}
                </button>
              ) : null}
            </div>

            <p className="text-caption leading-4 text-ink-3">
              {tr('模型只下载一次并缓存到设备；下载量较大，建议在 Wi-Fi 下进行。')}
            </p>
          </div>
        ) : null}
      </section>

      <div className="mt-3 flex-1 space-y-3 overflow-y-auto pb-2">
        {messages.map((message) => (
          <div
            key={message.id}
            className={cn('flex', message.role === 'user' ? 'justify-end' : 'justify-start')}
          >
            <div
              className={cn(
                'max-w-[86%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-body-sm leading-5',
                message.role === 'user'
                  ? 'rounded-br-md bg-accent text-white'
                  : 'rounded-bl-md border border-line bg-surface text-ink-2',
              )}
            >
              {message.role === 'assistant' ? (
                <span className="mb-1 flex items-center gap-1 text-caption font-medium text-accent">
                  <Sparkle size={12} weight="fill" />
                  {message.localModel ? tr('本地小模型') : tr('本地 AI')}
                </span>
              ) : null}
              {message.text}
            </div>
          </div>
        ))}
        {busy ? (
          <div className="flex justify-start">
            <div className="flex items-center gap-1.5 rounded-2xl rounded-bl-md border border-line bg-surface px-3.5 py-3">
              {[0, 1, 2].map((index) => (
                <span
                  key={index}
                  className="local-ai-dot h-1.5 w-1.5 rounded-full bg-ink-3"
                  style={{ animationDelay: `${index * 0.15}s` }}
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div className="sticky bottom-0 space-y-2 bg-paper/95 pb-2 pt-2 backdrop-blur">
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => ask(prompt)}
              className="press shrink-0 rounded-full border border-line bg-surface px-2.5 py-1 text-caption text-ink-2 hover:text-ink"
            >
              {prompt}
            </button>
          ))}
        </div>
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            ask(input)
          }}
        >
          <textarea
            className="input-area min-h-[42px] flex-1 resize-none"
            rows={1}
            value={input}
            placeholder={tr('问花费、行程、打包或足迹…')}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                ask(input)
              }
            }}
          />
          {busy ? (
            <button
              type="button"
              className="btn-ghost h-10 w-10 shrink-0 p-0"
              onClick={stopGeneration}
              aria-label={tr('停止生成')}
              title={tr('停止生成')}
            >
              <Stop size={16} weight="fill" />
            </button>
          ) : (
            <button
              type="submit"
              className="btn-primary h-10 w-10 shrink-0 p-0"
              disabled={!input.trim()}
              aria-label={tr('发送')}
            >
              <PaperPlaneTilt size={15} weight="fill" />
            </button>
          )}
        </form>
        <p className="text-caption leading-4 text-ink-3">
          {prefs.useModel && ready
            ? tr('当前使用设备上的小模型，对话不会离开手机。')
            : tr('当前使用本地规则与你的本地数据，不会上传内容。')}
        </p>
      </div>
    </div>
  )
}

function uniqueCities(footprints: Footprint[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of footprints) {
    const city = item.city.trim()
    if (!city || seen.has(city)) continue
    seen.add(city)
    out.push(city)
  }
  return out
}
