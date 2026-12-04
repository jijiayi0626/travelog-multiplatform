import { useCallback, useRef, useState } from 'react'
import {
  ArrowLeft,
  Cpu,
  PaperPlaneTilt,
  Sparkle,
  Trash,
  WifiSlash,
} from '@phosphor-icons/react'
import type { Footprint, TripView } from '../lib/types'
import { listFootprints, listTrips, stats } from '../lib/repo'
import { useLoader } from '../lib/hooks'
import { localAssistantReply, type LocalAIData } from '../lib/local-ai'
import { useI18n, useNav } from '../lib/app-context'
import { cn } from '../lib/cn'

interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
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
  const timerRef = useRef<number | null>(null)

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

  const ask = (question: string) => {
    const text = question.trim()
    if (!text || busy) return
    const userMessage: Message = { id: `u-${(seq += 1)}`, role: 'user', text }
    setMessages((list) => [...list, userMessage])
    setInput('')
    setBusy(true)
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      const reply = localAssistantReply(text, data)
      setMessages((list) => [...list, { id: `a-${(seq += 1)}`, role: 'assistant', text: reply }])
      setBusy(false)
    }, 320)
  }

  const reset = () => {
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        text: '对话已清空。我仍然只在本地读取你的行程数据。',
      },
    ])
  }

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-120px)] w-full max-w-[760px] flex-col">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <button
            type="button"
            onClick={() => nav.back()}
            className="press mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line text-ink-2 hover:text-ink"
            aria-label={tr('返回')}
          >
            <ArrowLeft size={16} />
          </button>
          <div className="min-w-0">
            <h1 className="flex items-center gap-1.5 text-title font-semibold tracking-tight text-ink">
              <Cpu size={18} className="text-accent" />
              {tr('本地 AI')}
            </h1>
            <p className="mt-0.5 flex items-center gap-1 text-caption text-ink-3">
              <WifiSlash size={12} />
              {tr('完全离线 · 只读取本机数据')}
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

      <div className="mt-4 flex-1 space-y-3 overflow-y-auto pb-2">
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
                  <Sparkle size={11} weight="fill" />
                  {tr('本地 AI')}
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
          <button
            type="submit"
            className="btn-primary h-10 w-10 shrink-0 p-0"
            disabled={busy || !input.trim()}
            aria-label={tr('发送')}
          >
            <PaperPlaneTilt size={15} weight="fill" />
          </button>
        </form>
        <p className="text-caption leading-4 text-ink-3">
          {tr('本地 AI 使用规则与你的本地数据，不会上传内容；离线也能用。')}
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
