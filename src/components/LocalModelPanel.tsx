import { useState } from 'react'
import { DownloadSimple, Trash, WarningCircle } from '@phosphor-icons/react'
import { useI18n, useToast } from '../lib/app-context'
import { cn } from '../lib/cn'
import {
  LOCAL_MODELS,
  MODEL_SOURCES,
  deleteLocalModel,
  getModelPrefs,
  isModelDownloaded,
  loadLocalModel,
  requestPersistentStorage,
  setModelPrefs,
  type ModelPrefs,
  type ModelProgress,
} from '../lib/local-model'

/**
 * 本地 AI 小模型的下载与管理面板。
 * 与小票识别、离线语音模型放在同一个页面，统一管理所有需要下载的模型。
 */
export function LocalModelPanel({ onChange }: { onChange?: () => void }) {
  const { tr } = useI18n()
  const toast = useToast()
  const [prefs, setPrefs] = useState<ModelPrefs>(() => getModelPrefs())
  const [ready, setReady] = useState(() => isModelDownloaded(getModelPrefs().modelId))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<ModelProgress | null>(null)

  const savePrefs = (patch: Partial<ModelPrefs>) => {
    const next = setModelPrefs(patch)
    setPrefs(next)
    onChange?.()
    return next
  }

  const download = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    setProgress({ file: '', percent: 0, loaded: 0, total: 0 })
    try {
      await requestPersistentStorage()
      await loadLocalModel(prefs.modelId, setProgress)
      setReady(true)
      savePrefs({ useModel: true })
      toast(tr('本地小模型已就绪，断网也能回答'))
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('下载失败，请检查网络或切换下载源后重试'))
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  const remove = async () => {
    if (busy) return
    setBusy(true)
    try {
      await deleteLocalModel(prefs.modelId)
      setReady(false)
      savePrefs({ useModel: false })
      toast(tr('已删除本地模型缓存'))
    } finally {
      setBusy(false)
    }
  }

  const selected = LOCAL_MODELS.find((item) => item.id === prefs.modelId) || LOCAL_MODELS[0]

  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-body font-medium text-ink">{tr('本地 AI 小模型')}</p>
          <p className="mt-0.5 text-caption text-ink-3">
            {tr('用于「本地 AI」对话，{size}，只在需要时下载。', { size: selected.size })}
          </p>
        </div>
        <span
          className={
            ready
              ? 'shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-caption text-accent'
              : 'shrink-0 rounded-full bg-paper-2 px-2 py-0.5 text-caption text-ink-3'
          }
        >
          {ready ? tr('已下载') : tr('未下载')}
        </span>
      </div>

      <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
        {LOCAL_MODELS.map((model) => (
          <button
            key={model.id}
            type="button"
            disabled={busy}
            onClick={() => {
              savePrefs({ modelId: model.id })
              setReady(isModelDownloaded(model.id))
              setError('')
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
            <span className="mt-0.5 block text-caption leading-4 text-ink-3">{model.note}</span>
          </button>
        ))}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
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
        <div className="mt-3 flex items-center justify-between gap-2">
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
        <div className="mt-3 space-y-1">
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

      {error ? (
        <p className="mt-3 flex items-start gap-1.5 break-all text-caption leading-5 text-warn">
          <WarningCircle size={14} className="mt-0.5 shrink-0" />
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          className="btn-primary h-10 flex-1 text-note"
          disabled={busy}
          onClick={() => void download()}
        >
          <DownloadSimple size={15} />
          {busy ? tr('下载中…') : ready ? tr('重新加载模型') : tr('下载并加载')}
        </button>
        {ready ? (
          <button
            type="button"
            className="btn-ghost h-10 shrink-0 px-3 text-note"
            disabled={busy}
            onClick={() => void remove()}
          >
            <Trash size={14} />
            {tr('删除')}
          </button>
        ) : null}
      </div>

      <p className="mt-3 text-caption leading-5 text-ink-3">
        {tr('首次加载会额外下载约 21 MB 推理运行时，之后与模型一起缓存在本机；建议在 Wi-Fi 下进行。')}
      </p>
    </section>
  )
}
