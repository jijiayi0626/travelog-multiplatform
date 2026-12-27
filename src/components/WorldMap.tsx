import { useMemo } from 'react'
import { WORLD_COUNTRIES, projectWorld } from '../lib/worldGeo'
import type { PolyParts } from '../lib/geoPacks'
import { cn } from '../lib/cn'

function pathForParts(parts: PolyParts, project: (lng: number, lat: number) => [number, number]): string {
  const out: string[] = []
  for (const rings of parts) {
    for (const ring of rings) {
      if (ring.length < 3) continue
      // 排除跨 180° 经线的超宽线段，避免画成横贯全图的直线
      let prevX: number | null = null
      ring.forEach(([lng, lat], idx) => {
        const [x, y] = project(lng, lat)
        if (idx === 0 || prevX === null || Math.abs(x - prevX) > 180) out.push(`M${x.toFixed(1)} ${y.toFixed(1)}`)
        else out.push(`L${x.toFixed(1)} ${y.toFixed(1)}`)
        prevX = x
      })
      out.push('Z')
    }
  }
  return out.join('')
}

const WORLD_PATHS: Array<{ code: string; name: string; d: string }> = WORLD_COUNTRIES.filter(
  (c) => c.c !== 'AQ',
).map((c) => ({ code: c.c, name: c.n, d: pathForParts(c.p, projectWorld) }))

export function WorldMap({
  visitedCodes = new Set<string>(),
  singleCode,
  dots = [],
  onSelectCode,
  className,
}: {
  visitedCodes?: Set<string>
  /** 只高亮某一个国家（用于国家详情预览） */
  singleCode?: string
  /** 足迹坐标点（经纬度），用于在地图上标出位置 */
  dots?: Array<{ id: string; lng: number; lat: number; title?: string }>
  onSelectCode?: (code: string) => void
  className?: string
}) {
  const targetSet = useMemo(() => {
    if (singleCode) return new Set([singleCode])
    return visitedCodes
  }, [singleCode, visitedCodes])

  return (
    <div className={cn('overflow-hidden rounded-[1.4rem] border border-line bg-surface', className)}>
      <svg viewBox="0 0 1000 560" className="block h-auto w-full bg-paper-2/50" role="img" aria-label="世界足迹地图">
        {/* 经纬网格 */}
        {[200, 400, 600, 800].map((x) => (
          <line key={`x${x}`} x1={x} y1={0} x2={x} y2={560} stroke="var(--color-line)" strokeWidth="0.8" strokeDasharray="3 5" opacity="0.55" />
        ))}
        {[140, 280, 420].map((y) => (
          <line key={`y${y}`} x1={0} y1={y} x2={1000} y2={y} stroke="var(--color-line)" strokeWidth="0.8" strokeDasharray="3 5" opacity="0.55" />
        ))}
        {WORLD_PATHS.map((item) => {
          const lit = targetSet.has(item.code)
          return (
            <path
              key={item.code}
              d={item.d}
              fill={lit ? 'var(--color-accent)' : 'var(--color-surface, #fffdf9)'}
              fillOpacity={lit ? (singleCode ? 0.85 : 0.78) : 1}
              stroke={lit ? 'var(--color-accent)' : 'var(--color-line)'}
              strokeWidth={lit ? 1.1 : 0.6}
              className={onSelectCode ? 'cursor-pointer transition-opacity hover:opacity-85' : undefined}
              onClick={onSelectCode ? () => onSelectCode(item.code) : undefined}
            >
              <title>{item.name}</title>
            </path>
          )
        })}
        {dots.map((dot) => {
          const [x, y] = projectWorld(dot.lng, dot.lat)
          return <circle key={dot.id} cx={x} cy={y} r="3" fill="var(--color-accent)" stroke="#fff" strokeWidth="1" />
        })}
      </svg>
    </div>
  )
}
