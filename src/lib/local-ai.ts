/**
 * 本地 AI 兜底：不依赖网络与账号，用规则模板完成常见的旅行数据任务。
 * 云端可用时仍以云端结果为准；这里只在离线 / 未登录 / 接口失败时接管。
 */

export interface LocalPlanItem {
  dayIndex: number
  time: string
  title: string
  place: string
  kind: 'transport' | 'stay' | 'food' | 'activity' | 'shopping'
  note: string
}

function unique(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const value = item.trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

export function localPackingList(input: {
  destination: string
  days: number
  month?: number
  note?: string
}): string[] {
  const text = `${input.destination} ${input.note || ''}`
  const month = input.month ?? new Date().getMonth() + 1
  const items = [
    '身份证 / 护照',
    '手机与充电器',
    '充电宝',
    '现金与银行卡',
    '常用药品',
    '换洗衣物',
    '洗漱用品',
    '纸巾湿巾',
    '水杯',
    '耳机',
  ]
  if (input.days > 2) items.push('洗衣袋', '备用鞋')
  if (month <= 2 || month >= 11) items.push('保暖外套', '围巾手套')
  if (month >= 6 && month <= 9) items.push('防晒霜', '驱蚊液')
  if (/海|岛|三亚|厦门|青岛|沙滩/.test(text)) items.push('泳衣', '沙滩鞋')
  if (/山|徒步|露营|森林/.test(text)) items.push('登山鞋', '轻便雨衣')
  if (/雪|滑雪|哈尔滨|东北/.test(text)) items.push('雪镜', '厚手套')
  if (input.days > 5) items.push('折叠衣架', '小瓶洗衣液')
  return unique(items).slice(0, 18)
}

export function localPlan(input: {
  destination: string
  days: number
}): LocalPlanItem[] {
  const days = Math.min(Math.max(Math.round(input.days) || 3, 1), 14)
  const place = input.destination || '目的地'
  const items: LocalPlanItem[] = []
  for (let day = 1; day <= days; day += 1) {
    if (day === 1) {
      items.push(
        { dayIndex: day, time: '09:00', title: `抵达${place}，办理入住`, place: '', kind: 'transport', note: '先放行李再出门' },
        { dayIndex: day, time: '12:00', title: '附近吃当地午饭', place: '', kind: 'food', note: '' },
        { dayIndex: day, time: '14:00', title: '中心街区随意走走', place: '', kind: 'activity', note: '熟悉周边交通' },
        { dayIndex: day, time: '18:30', title: '晚餐与夜景', place: '', kind: 'food', note: '' },
      )
      continue
    }
    if (day === days && days > 1) {
      items.push(
        { dayIndex: day, time: '09:00', title: '退房并寄存行李', place: '', kind: 'stay', note: '' },
        { dayIndex: day, time: '10:30', title: '买点伴手礼', place: '', kind: 'shopping', note: '' },
        { dayIndex: day, time: '14:00', title: '返程', place: '', kind: 'transport', note: '提前留出到站时间' },
      )
      continue
    }
    items.push(
      { dayIndex: day, time: '09:00', title: `上午逛${place}的代表景点`, place: '', kind: 'activity', note: '' },
      { dayIndex: day, time: '12:30', title: '当地特色午餐', place: '', kind: 'food', note: '' },
      { dayIndex: day, time: '14:00', title: '博物馆或公园慢逛', place: '', kind: 'activity', note: '' },
      { dayIndex: day, time: '18:30', title: '晚餐', place: '', kind: 'food', note: '' },
    )
  }
  return items
}

/** 从问答上下文里提取数字；取不到就返回 null */
function pickNumber(text: string, patterns: RegExp[]): number | null {
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match) {
      const value = Number(match[1])
      if (Number.isFinite(value)) return value
    }
  }
  return null
}

export function localAnswer(context: string, question: string): string {
  const q = question.trim()
  const total = pickNumber(context, [/总花费[：:]\s*¥?([\d.]+)/, /花费[：:]\s*¥?([\d.]+)/])
  const days = pickNumber(context, [/总天数[：:]\s*(\d+)/, /天数[：:]\s*(\d+)/])
  const cities = pickNumber(context, [/城市数[：:]\s*(\d+)/])
  const photos = pickNumber(context, [/照片数[：:]\s*(\d+)/])
  const count = pickNumber(context, [/共\s*(\d+)\s*笔/])

  if (/花|花费|预算|钱|开销/.test(q) && total !== null) {
    const perDay = days && days > 0 ? total / days : null
    return `数据里总花费是 ¥${total.toFixed(2)}${count ? `，共 ${count} 笔` : ''}。${
      perDay ? `按 ${days} 天算，平均每天约 ¥${perDay.toFixed(0)}。` : ''
    }（本地规则回答，未使用云端模型）`
  }
  if (/几天|天数|多久/.test(q) && days !== null) {
    return `这趟旅程共 ${days} 天。`
  }
  if (/城市|去过哪/.test(q) && cities !== null) {
    return `足迹覆盖 ${cities} 座城市。`
  }
  if (/照片|图片/.test(q) && photos !== null) {
    return `相册里记录 ${photos} 张照片。`
  }
  const trimmed = context.trim().slice(0, 180)
  return trimmed
    ? `本地模式只做数据统计，暂时无法理解这个问题。可用的数据摘要：${trimmed}`
    : '本地模式暂时没有可回答的数据，登录并连接云端模型后可以问得更细。'
}

export function localPlanAdvice(issues: string[]): string {
  if (issues.length === 0) {
    return '· 每天保留一段空白时间，避免行程排得过满\n· 把需要预约的景点集中到同一区域\n· 出发前确认交通与天气'
  }
  return issues
    .slice(0, 3)
    .map((issue) => `· ${issue.replace(/\s+/g, ' ').slice(0, 40)}，建议顺延或替换为附近地点`)
    .join('\n')
}

export function localSpendingAnalysis(input: {
  total: number
  budget: number
  categories: string
  count: number
}): string {
  const lines: string[] = []
  lines.push(`· 共 ${input.count} 笔，合计 ¥${input.total.toFixed(2)}`)
  if (input.budget > 0) {
    const left = input.budget - input.total
    lines.push(
      left >= 0
        ? `· 预算 ¥${input.budget.toFixed(0)}，还剩 ¥${left.toFixed(0)}`
        : `· 已超预算 ¥${Math.abs(left).toFixed(0)}，建议压缩非必要开销`,
    )
  } else {
    lines.push('· 还没设置预算，可以先填一个总额再比较')
  }
  const first = input.categories.split(/[·,，\n]/).map((item) => item.trim()).filter(Boolean)[0]
  lines.push(first ? `· 占比最高：${first}` : '· 暂无分类数据')
  return lines.join('\n')
}

export function localCollabSummary(input: {
  tripTitle: string
  comments: string[]
  polls: string[]
}): string {
  const lines: string[] = []
  lines.push(`评论 ${input.comments.length} 条，投票 ${input.polls.length} 个。`)
  const topPoll = input.polls.find((item) => item.includes('票'))
  if (topPoll) lines.push(`目前投票情况：${topPoll.slice(0, 80)}`)
  const latest = input.comments[input.comments.length - 1]
  if (latest) lines.push(`最近一条评论：${latest.slice(0, 80)}`)
  if (input.comments.length === 0 && input.polls.length === 0) {
    return '还没有评论和投票，先把集合时间和想去的店发出来吧。'
  }
  lines.push('以上为本地规则总结，登录后可让云端模型给出更细的共识与分歧。')
  return lines.join('\n')
}

export function localYearSummary(input: {
  year: number
  trips: number
  days: number
  cities: number
  photos: number
  totalCny: number
}): string {
  return `${input.year} 年走了 ${input.trips} 段旅程，共 ${input.days} 天，点亮 ${input.cities} 座城市，留下 ${input.photos} 张照片，花费约 ¥${Math.round(input.totalCny)}。`
}

/** 本地润色：只做排版与标点整理，不编造内容 */
export function localPolish(content: string): string {
  const text = content
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/。{2,}/g, '。')
    .replace(/，{2,}/g, '，')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
  return text || content
}

export function localTripNote(destination: string, days: number): string {
  const place = destination || '这里'
  return `${days} 天，去${place}走走，把日子过得慢一点。`
}
