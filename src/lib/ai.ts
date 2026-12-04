import { aiComplete, isSignedIn } from './cloud'
import { runAIJob } from './ai-jobs'
import type { ExpenseCategory, PlanKind } from './types'
import { getAIPrefs, isLocalFirst, isLocalOnly } from './ai-prefs'
import {
  localAnswer,
  localCollabSummary,
  localPackingList,
  localPlan,
  localPlanAdvice,
  localPolish,
  localSpendingAnalysis,
  localTripNote,
  localYearSummary,
} from './local-ai'

/** 云端失败时是否允许回退到本地规则 */
function canFallback(): boolean {
  return getAIPrefs().localFallback
}

export class AIUnavailableError extends Error {
  constructor(message = 'AI 不可用：请先在「云同步」登录，并确认服务端已配置 AI 接口') {
    super(message)
  }
}

function ensureReady(): void {
  if (!isSignedIn()) throw new AIUnavailableError()
}

/** 润色一段游记文字，保留事实，只提升画面感 */
export async function polishMoment(
  content: string,
  context: { trip?: string; location?: string; date?: string },
): Promise<string> {
  if (content.trim().length < 4) throw new Error('文字太短，先写几句再润色')
  if (isLocalOnly() || isLocalFirst()) return localPolish(content)
  try {
    return await polishMomentCloud(content, context)
  } catch (error) {
    if (!canFallback()) throw error
    return localPolish(content)
  }
}

async function polishMomentCloud(
  content: string,
  context: { trip?: string; location?: string; date?: string },
): Promise<string> {
  ensureReady()
  if (content.trim().length < 4) throw new Error('文字太短，先写几句再润色')

  const system =
    '你是一位克制的中文旅行写作者。把用户的一段旅行草稿改写成有画面感的短文：' +
    '保留全部真实细节与地名，不编造事实，不堆砌形容词，不用感叹号，不使用"绝美、治愈、封神"这类词。' +
    '长度控制在原文的 0.8–1.3 倍。只输出改写后的正文，不要任何解释或引号。'

  const prompt = [
    context.trip ? `旅程：${context.trip}` : '',
    context.location ? `地点：${context.location}` : '',
    context.date ? `时间：${context.date}` : '',
    '草稿：',
    content,
  ]
    .filter(Boolean)
    .join('\n')

  const job = await runAIJob({
    kind: 'polish',
    label: '润色游记',
    system,
    prompt,
    temperature: 0.7,
  })
  const text = job.result.replace(/^["“']|["”']$/g, '').trim()
  if (!text) throw new Error('AI 没有返回内容，稍后再试')
  return text
}

export interface GeneratedPlanItem {
  dayIndex: number
  time: string
  title: string
  place: string
  kind: PlanKind
  note: string
}

const VALID_KINDS: PlanKind[] = ['transport', 'stay', 'food', 'activity', 'shopping']

const PLAN_SYSTEM =
  '你是旅行行程规划师。只输出一个 JSON 对象，不要 Markdown、不要解释。' +
  '结构：{"items":[{"dayIndex":1,"time":"09:00","title":"...","place":"...","kind":"transport|stay|food|activity|shopping","note":""}]}。' +
  '要求：dayIndex 从 1 开始且不超过总天数；每天 3-5 条；时间按 08:00-21:00 递进；' +
  '同一天不要重复同一类型的活动；title 不超过 20 字，place 可留空，note 不超过 30 字。'

export async function generatePlan(input: {
  destination: string
  days: number
  style?: string
  budget?: string
}): Promise<GeneratedPlanItem[]> {
  if (isLocalOnly() || isLocalFirst()) return localPlan(input)
  try {
    return await generatePlanCloud(input)
  } catch (error) {
    if (!canFallback()) throw error
    return localPlan(input)
  }
}

async function generatePlanCloud(input: {
  destination: string
  days: number
  style?: string
  budget?: string
}): Promise<GeneratedPlanItem[]> {
  ensureReady()
  const days = Math.min(Math.max(Math.round(input.days) || 3, 1), 14)
  const prompt = [
    `目的地：${input.destination || '未指定'}`,
    `天数：${days} 天`,
    input.style ? `偏好：${input.style}` : '',
    input.budget ? `预算：${input.budget}` : '',
    '请给出逐日行程。',
  ]
    .filter(Boolean)
    .join('\n')

  const job = await runAIJob({
    kind: 'plan',
    label: '生成行程',
    system: PLAN_SYSTEM,
    prompt,
    temperature: 0.5,
  })
  const raw = job.result
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('AI 返回格式不正确，稍后再试')

  let parsed: { items?: unknown }
  try {
    parsed = JSON.parse(raw.slice(start, end + 1)) as { items?: unknown }
  } catch {
    throw new Error('AI 返回的不是合法 JSON，稍后再试')
  }

  const items = Array.isArray(parsed.items) ? parsed.items : []
  const cleaned: GeneratedPlanItem[] = []
  for (const item of items as Array<Record<string, unknown>>) {
    const title = String(item.title ?? '').trim()
    if (!title) continue
    const dayIndex = Number(item.dayIndex)
    const kind = String(item.kind ?? 'activity') as PlanKind
    cleaned.push({
      dayIndex: Number.isFinite(dayIndex) ? Math.min(Math.max(dayIndex, 1), days) : 1,
      time: /^\d{1,2}:\d{2}$/.test(String(item.time ?? '')) ? String(item.time) : '',
      title: title.slice(0, 40),
      place: String(item.place ?? '').slice(0, 40),
      kind: VALID_KINDS.includes(kind) ? kind : 'activity',
      note: String(item.note ?? '').slice(0, 60),
    })
  }
  if (cleaned.length === 0) throw new Error('AI 没有给出可用的行程')
  return cleaned.slice(0, days * 5)
}

const CATEGORY_SYSTEM =
  '你是记账分类助手。根据备注判断消费分类，只输出其中一个英文单词：' +
  'food, transport, stay, ticket, shopping, other。不要输出其他内容。'

const LOCAL_CATEGORY_RULES: Array<[RegExp, ExpenseCategory]> = [
  [/饭|餐|吃|咖啡|奶茶|早餐|午餐|晚餐|火锅|烧烤|小吃/, 'food'],
  [/地铁|公交|打车|出租|高铁|火车|机票|加油|停车|船票/, 'transport'],
  [/酒店|民宿|住宿|房费|客栈/, 'stay'],
  [/门票|景区|博物馆|演出|展览|滑雪/, 'ticket'],
  [/买|购物|超市|纪念品|礼物|商场|免税/, 'shopping'],
]

function localGuessCategory(note: string): ExpenseCategory | null {
  const text = note.trim()
  if (!text) return null
  const hit = LOCAL_CATEGORY_RULES.find(([pattern]) => pattern.test(text))
  return hit ? hit[1] : 'other'
}

export async function guessCategory(note: string, amount?: number): Promise<ExpenseCategory | null> {
  const local = localGuessCategory(note)
  if (isLocalOnly() || isLocalFirst()) return local
  try {
    const cloud = await guessCategoryCloud(note, amount)
    return cloud ?? (canFallback() ? local : null)
  } catch {
    return canFallback() ? local : null
  }
}

async function guessCategoryCloud(note: string, amount?: number): Promise<ExpenseCategory | null> {
  if (!isSignedIn() || !note.trim()) return null
  try {
    const result = await aiComplete(
      `备注：${note}${amount ? `\n金额：${amount}` : ''}`,
      CATEGORY_SYSTEM,
      0.1,
    )
    const value = result.text.trim().toLowerCase()
    const allowed: ExpenseCategory[] = ['food', 'transport', 'stay', 'ticket', 'shopping', 'other']
    const hit = allowed.find((item) => value.includes(item))
    return hit ?? null
  } catch {
    return null
  }
}

/** 给旅程写一段开场白（用于封面备注建议） */
export async function suggestTripNote(destination: string, days: number): Promise<string> {
  if (isLocalOnly() || isLocalFirst()) return localTripNote(destination, days)
  try {
    return await suggestTripNoteCloud(destination, days)
  } catch (error) {
    if (!canFallback()) throw error
    return localTripNote(destination, days)
  }
}

async function suggestTripNoteCloud(destination: string, days: number): Promise<string> {
  ensureReady()
  const system = '你是中文旅行编辑。写一句 20–36 字的旅程开场白，克制、有画面、不用感叹号。只输出这一句。'
  const job = await runAIJob({
    kind: 'trip_note',
    label: '生成旅程开场白',
    system,
    prompt: `目的地：${destination}\n天数：${days} 天`,
    temperature: 0.8,
  })
  return job.result.replace(/^["“']|["”']$/g, '').trim()
}

/* ---------------- 行李清单 ---------------- */

const PACKING_SYSTEM =
  '你是旅行打包助手。只输出一个 JSON 对象：{"items":["..."]}，不要 Markdown、不要解释。' +
  '要求 12–18 项，每项不超过 12 个字，按证件 / 衣物 / 电子 / 洗漱 / 药品 / 其他 的顺序排列，' +
  '不要重复，不要写"等""之类"，不要包含具体品牌。'

export async function generatePackingList(input: {
  destination: string
  days: number
  month?: number
  note?: string
}): Promise<string[]> {
  if (isLocalOnly() || isLocalFirst()) return localPackingList(input)
  try {
    return await generatePackingListCloud(input)
  } catch (error) {
    if (!canFallback()) throw error
    return localPackingList(input)
  }
}

async function generatePackingListCloud(input: {
  destination: string
  days: number
  month?: number
  note?: string
}): Promise<string[]> {
  ensureReady()
  const days = Math.min(Math.max(Math.round(input.days) || 3, 1), 30)
  const prompt = [
    `目的地：${input.destination || '未指定'}`,
    `天数：${days} 天`,
    input.month ? `出行月份：${input.month} 月` : '',
    input.note ? `补充：${input.note}` : '',
    '请给出这次旅行的打包清单。',
  ]
    .filter(Boolean)
    .join('\n')

  const job = await runAIJob({
    kind: 'packing',
    label: '生成打包清单',
    system: PACKING_SYSTEM,
    prompt,
    temperature: 0.4,
  })
  const raw = job.result
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')

  let list: unknown = null
  if (start >= 0 && end > start) {
    try {
      list = (JSON.parse(raw.slice(start, end + 1)) as { items?: unknown }).items
    } catch {
      list = null
    }
  }

  const items = Array.isArray(list)
    ? list
    : raw
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*[-*\d.、]+\s*/, '').trim())
        .filter(Boolean)

  const cleaned: string[] = []
  const seen = new Set<string>()
  for (const item of items as unknown[]) {
    const title = String(item ?? '').trim().replace(/^["“']|["”']$/g, '')
    if (!title || title.length > 24 || seen.has(title)) continue
    seen.add(title)
    cleaned.push(title.replace(/。$/, ''))
    if (cleaned.length >= 20) break
  }
  if (cleaned.length === 0) throw new Error('AI 没有给出可用的清单')
  return cleaned
}

/* ---------------- 旅行问答 ---------------- */

export async function answerTripQuestion(context: string, question: string): Promise<string> {
  if (!question.trim()) throw new Error('先写一个想问的问题')
  if (isLocalOnly() || isLocalFirst()) return localAnswer(context, question)
  try {
    return await answerTripQuestionCloud(context, question)
  } catch (error) {
    if (!canFallback()) throw error
    return localAnswer(context, question)
  }
}

async function answerTripQuestionCloud(context: string, question: string): Promise<string> {
  ensureReady()
  if (!question.trim()) throw new Error('先写一个想问的问题')
  const system =
    '你是旅行数据助理。只根据用户给出的旅程数据回答，数据里没有的信息就明确说"数据里没有这项信息"，不要编造。' +
    '用简体中文回答，两三句话，能带数字就带数字，不要用 Markdown 列表。'
  const job = await runAIJob({
    kind: 'qa',
    label: '旅行问答',
    system,
    prompt: `旅程数据：\n${context}\n\n问题：${question}`,
    temperature: 0.3,
  })
  const text = job.result.trim()
  if (!text) throw new Error('AI 没有返回内容，稍后再试')
  return text
}

/* ---------------- 行程调整建议 ---------------- */

export async function suggestPlanAdjustments(input: {
  destination: string
  days: number
  issues: string[]
}): Promise<string> {
  if (isLocalOnly() || isLocalFirst()) return localPlanAdvice(input.issues)
  try {
    return await suggestPlanAdjustmentsCloud(input)
  } catch (error) {
    if (!canFallback()) throw error
    return localPlanAdvice(input.issues)
  }
}

async function suggestPlanAdjustmentsCloud(input: {
  destination: string
  days: number
  issues: string[]
}): Promise<string> {
  ensureReady()
  const system =
    '你是行程编辑。根据给出的体检问题，给出 3 条具体可执行的调整建议：说明改哪一天、怎么改、为什么。' +
    '只依据给出的问题，不要编造行程里没有的地点。只输出 3 行，每行以「·」开头，每行不超过 36 字。'
  const prompt = [
    `目的地：${input.destination || '未填'}`,
    `天数：${input.days} 天`,
    '发现的问题：',
    ...input.issues.slice(0, 10).map((issue) => `- ${issue}`),
  ].join('\n')
  const job = await runAIJob({
    kind: 'custom',
    label: '行程建议',
    system,
    prompt,
    temperature: 0.4,
  })
  const text = job.result.trim()
  if (!text) throw new Error('AI 没有返回内容，稍后再试')
  return text
}

/* ---------------- 花费洞察 ---------------- */

export async function analyzeTripSpending(input: {
  title: string
  destination: string
  days: number
  total: number
  budget: number
  categories: string
  count: number
}): Promise<string> {
  if (isLocalOnly() || isLocalFirst()) return localSpendingAnalysis(input)
  try {
    return await analyzeTripSpendingCloud(input)
  } catch (error) {
    if (!canFallback()) throw error
    return localSpendingAnalysis(input)
  }
}

async function analyzeTripSpendingCloud(input: {
  title: string
  destination: string
  days: number
  total: number
  budget: number
  categories: string
  count: number
}): Promise<string> {
  ensureReady()
  const system =
    '你是旅行记账助手。根据给出的花费数据，指出 3 条最有用的观察：哪类花得最多、是否超预算、哪里可以省。' +
    '必须引用具体金额或比例，不要空泛建议，不要编造数据里没有的消费。' +
    '只输出 3 行，每行以「·」开头，每行不超过 32 字，不要 Markdown 标题。'
  const prompt = [
    `旅程：${input.title || input.destination || '未命名'}`,
    `天数：${input.days} 天`,
    `总花费：¥${input.total.toFixed(2)}，共 ${input.count} 笔`,
    input.budget > 0 ? `预算：¥${input.budget.toFixed(2)}` : '没有设置预算',
    `分类：${input.categories || '暂无分类数据'}`,
  ].join('\n')
  const job = await runAIJob({
    kind: 'custom',
    label: '花费分析',
    system,
    prompt,
    temperature: 0.3,
  })
  const text = job.result.trim()
  if (!text) throw new Error('AI 没有返回内容，稍后再试')
  return text
}

/* ---------------- 协作总结 ---------------- */

export async function summarizeCollaboration(input: {
  tripTitle: string
  comments: string[]
  polls: string[]
}): Promise<string> {
  if (isLocalOnly() || isLocalFirst()) return localCollabSummary(input)
  try {
    return await summarizeCollaborationCloud(input)
  } catch (error) {
    if (!canFallback()) throw error
    return localCollabSummary(input)
  }
}

async function summarizeCollaborationCloud(input: {
  tripTitle: string
  comments: string[]
  polls: string[]
}): Promise<string> {
  ensureReady()
  const system =
    '你是旅伴协作助理。阅读大家的评论和投票，用 3–5 行总结：已经形成的共识、还没决定的分歧、需要谁去做什么。' +
    '只根据给定内容，不确定就说不确定，不要编造。用简体中文，不要 Markdown 标题和列表符号。'
  const prompt = [
    `旅程：${input.tripTitle || '未命名旅程'}`,
    '评论：',
    ...(input.comments.length ? input.comments.slice(0, 40).map((item) => `- ${item}`) : ['（还没有评论）']),
    '投票：',
    ...(input.polls.length ? input.polls.slice(0, 20).map((item) => `- ${item}`) : ['（还没有投票）']),
  ].join('\n')
  const job = await runAIJob({
    kind: 'custom',
    label: '协作总结',
    system,
    prompt,
    temperature: 0.3,
  })
  const text = job.result.trim()
  if (!text) throw new Error('AI 没有返回内容，稍后再试')
  return text
}

/* ---------------- 年度回顾 ---------------- */

export async function summarizeYear(input: {
  year: number
  trips: number
  days: number
  cities: number
  photos: number
  totalCny: number
  topCategories: string
  longestTrip?: string
}): Promise<string> {
  if (isLocalOnly() || isLocalFirst()) return localYearSummary(input)
  try {
    return await summarizeYearCloud(input)
  } catch (error) {
    if (!canFallback()) throw error
    return localYearSummary(input)
  }
}

async function summarizeYearCloud(input: {
  year: number
  trips: number
  days: number
  cities: number
  photos: number
  totalCny: number
  topCategories: string
  longestTrip?: string
}): Promise<string> {
  ensureReady()
  const system =
    '你是中文旅行编辑。根据年度数据写一段 80–120 字的年度回顾：克制、有画面、不用感叹号、' +
    '不堆形容词、不编造数据里没有的事。只输出正文，不要标题。'
  const prompt = [
    `年份：${input.year}`,
    `旅程数：${input.trips} 段`,
    `总天数：${input.days} 天`,
    `城市数：${input.cities} 个`,
    `照片数：${input.photos} 张`,
    `总花费：${Math.round(input.totalCny)} 元人民币`,
    input.topCategories ? `主要开销：${input.topCategories}` : '',
    input.longestTrip ? `最长的一段：${input.longestTrip}` : '',
  ]
    .filter(Boolean)
    .join('\n')
  const job = await runAIJob({
    kind: 'recap',
    label: '生成年度回顾',
    system,
    prompt,
    temperature: 0.7,
  })
  const text = job.result.replace(/^["“']|["”']$/g, '').trim()
  if (!text) throw new Error('AI 没有返回内容，稍后再试')
  return text
}