import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Brain,
  Cpu,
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
  cancelLocalModel,
  generateWithLocalModel,
  getModelPrefs,
  isModelDownloaded,
  type ModelPrefs,
} from '../lib/local-model'
import { useI18n, useNav } from '../lib/app-context'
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
  const [thinking, setThinking] = useState(0)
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

  // 模型在「离线模型」页下载/删除，回到本页时重新读取一次状态
  useEffect(() => {
    const refresh = () => {
      const next = getModelPrefs()
      setPrefs(next)
      setReady(isModelDownloaded(next.modelId))
    }
    refresh()
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [])

  // 离开页面时终止 Worker，避免推理在后台继续占用资源
  useEffect(() => {
    return () => {
      cancelLocalModel()
    }
  }, [])

  // 等待回答时每秒跳一次，让用户看到模型确实在跑
  useEffect(() => {
    if (!busy) {
      setThinking(0)
      return
    }
    const started = Date.now()
    const timer = window.setInterval(
      () => setThinking(Math.floor((Date.now() - started) / 1000)),
      1000,
    )
    return () => window.clearInterval(timer)
  }, [busy])

  const systemPrompt = `你是旅记的离线旅行助手，用简体中文回答，简洁、直接。只根据下面用户数据回答，不要编造没有的行程或花费。\n用户数据：${JSON.stringify(
    data,
  )}`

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
        .catch((error: unknown) => {
          if (cancelledRef.current || askId !== askIdRef.current) return
          const reason = error instanceof Error ? error.message : '未知错误'
          addReply(
            `${localAssistantReply(text, data)}\n\n（小模型暂时不可用：${reason}，已用本地规则回答）`,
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
            className="press mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-ink-2 hover:text-ink"
            aria-label={tr('返回')}
          >
            <ArrowLeft size={16} />
          </button>
          <div className="min-w-0">
            <p className="page-kicker">Local AI</p>
            <h1 className="mt-1 flex items-center gap-2 text-title font-semibold tracking-tight text-ink">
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
          className="press flex h-9 shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-caption text-ink-3 hover:text-ink"
        >
          <Trash size={12} />
          {tr('清空')}
        </button>
      </div>

      <section className="panel mt-3 flex items-center gap-2 px-3 py-2.5">
        <Cpu size={15} className="shrink-0 text-accent" />
        <span className="min-w-0 flex-1 truncate text-body-sm text-ink">
          {tr('本地小模型')}
          <span className="ml-1 text-caption text-ink-3">
            {ready ? `${selectedModel.label} · ${tr('已下载')}` : `${selectedModel.label} · ${tr('未下载')}`}
          </span>
        </span>
        <button
          type="button"
          onClick={() => nav.navigate({ name: 'ocrModel' })}
          className="press shrink-0 rounded-full border border-line px-2.5 py-1 text-caption text-ink-2 hover:text-ink"
        >
          {tr('管理模型')}
        </button>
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
            <div className="flex items-center gap-2 rounded-2xl rounded-bl-md border border-line bg-surface px-3.5 py-3">
              <span className="flex items-center gap-1.5">
                {[0, 1, 2].map((index) => (
                  <span
                    key={index}
                    className="local-ai-dot h-1.5 w-1.5 rounded-full bg-ink-3"
                    style={{ animationDelay: `${index * 0.15}s` }}
                  />
                ))}
              </span>
              <span className="tabular-nums text-caption text-ink-3">
                {prefs.useModel && ready
                  ? tr('小模型生成中… {n}s', { n: thinking })
                  : tr('思考中…')}
              </span>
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
