import type { ReactNode } from 'react'
import { ArrowLeft } from '@phosphor-icons/react'
import { IconButton } from './ui'
import { useI18n } from '../lib/app-context'

export function EditorScreen({
  title,
  kicker,
  onBack,
  onSave,
  saving = false,
  saveDisabled = false,
  saveLabel,
  children,
  aside,
}: {
  title: string
  /** 页头小字（英文分区名），与一级页面 page-kicker 保持一致 */
  kicker?: string
  onBack: () => void
  onSave: () => void
  saving?: boolean
  saveDisabled?: boolean
  saveLabel?: string
  children: ReactNode
  aside?: ReactNode
}) {
  const { tr } = useI18n()
  return (
    <div className="fade-in min-h-[100dvh] pb-10">
      <header className="page-head sticky top-0 z-20 -mx-4 mb-5 border-b border-line bg-paper/85 px-4 pt-3 pb-3 backdrop-blur-xl sm:-mx-6 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <IconButton label={tr('返回')} onClick={onBack}>
            <ArrowLeft size={18} />
          </IconButton>
          <div className="min-w-0">
            {kicker ? <p className="page-kicker">{kicker}</p> : null}
            <h1 className="truncate text-title font-semibold tracking-tight text-ink">{title}</h1>
          </div>
        </div>
        <button
          type="button"
          className="btn-primary h-9 shrink-0 px-4 text-body-sm"
          disabled={saveDisabled || saving}
          onClick={onSave}
        >
          {saving ? tr('保存中…') : (saveLabel ?? tr('保存'))}
        </button>
      </header>

      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4">
        {children}
        {aside}
      </div>
    </div>
  )
}

export function FormBlock({
  title,
  children,
  hint,
}: {
  title?: string
  children: ReactNode
  hint?: string
}) {
  return (
    <section className="card space-y-3.5 p-4 sm:p-5">
      {title ? (
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-body-sm font-semibold tracking-tight text-ink">{title}</h2>
          {hint ? <span className="text-caption text-ink-3">{hint}</span> : null}
        </div>
      ) : null}
      {children}
    </section>
  )
}