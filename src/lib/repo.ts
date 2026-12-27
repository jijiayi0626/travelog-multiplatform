import type {
  AppStats,
  CategoryStat,
  ChecklistItem,
  Comment,
  Currency,
  Expense,
  Footprint,
  Member,
  Moment,
  MonthStat,
  Plan,
  PlanKind,
  Poll,
  Profile,
  SearchResult,
  Track,
  Trip,
  TripTemplate,
  TripView,
} from './types'
import { clearStore, deleteOne, getAll, getOne, putOne, type StoreName } from './db'
import { LOCAL_PHOTO_PREFIX, isRemotePhoto, mergeMomentPhotos } from './photo-utils'
import {
  CATEGORY_ORDER,
  clockToMinutes,
  dayIndexOfDate,
  lastMonths,
  monthKey,
  monthLabel,
  normalizeClock,
  toCny,
  tripDayCount,
  uid,
} from './utils'
import { seedIfNeeded } from './seed'

/* ---------------- 删除墓碑（同步用） ---------------- */

async function tomb(kind: string, id: string): Promise<void> {
  await putOne('tombstones', { id: `${kind}:${id}`, kind, value: id, deletedAt: Date.now() })
}

/** 本地删除统一入口：先写墓碑再真删，保证下一次同步能把删除推给服务端 */
async function trackedDelete(store: StoreName, id: string): Promise<void> {
  await tomb(store, id)
  await deleteOne(store, id)
}

/* ---------------- 回收站（30 天内可恢复） ---------------- */

const TRASH_TTL = 30 * 24 * 60 * 60 * 1000

export interface TrashRow {
  store: StoreName
  row: { id: string }
}

export interface TrashEntry {
  id: string
  kind: 'trip' | 'moment'
  title: string
  deletedAt: number
  expiresAt: number
  rows: TrashRow[]
}

async function pushTrash(
  kind: TrashEntry['kind'],
  title: string,
  rows: TrashRow[],
): Promise<void> {
  if (rows.length === 0) return
  const now = Date.now()
  await putOne<TrashEntry>('trash', {
    id: uid(),
    kind,
    title: title.trim() || '未命名',
    deletedAt: now,
    expiresAt: now + TRASH_TTL,
    rows,
  })
}

export async function listTrash(): Promise<TrashEntry[]> {
  const all = await getAll<TrashEntry>('trash')
  return all.sort((a, b) => b.deletedAt - a.deletedAt)
}

export async function restoreTrashEntry(id: string): Promise<boolean> {
  const entry = await getOne<TrashEntry>('trash', id)
  if (!entry) return false
  const now = Date.now()
  let offset = 0
  for (const item of entry.rows) {
    await putOne(item.store, { ...item.row, updatedAt: now + offset, syncState: 1 })
    offset += 1
  }
  await deleteOne('trash', id)
  localStorage.setItem('travelog.syncDirty', '1')
  return true
}

export async function purgeTrashEntry(id: string): Promise<void> {
  await deleteOne('trash', id)
}

export async function purgeExpiredTrash(): Promise<void> {
  const now = Date.now()
  const all = await getAll<TrashEntry>('trash')
  await Promise.all(all.filter((entry) => entry.expiresAt <= now).map((entry) => deleteOne('trash', entry.id)))
}

/* ---------------- 归一化（兼容旧版本数据） ---------------- */

function normalizeTrip(raw: Trip): Trip {
  return {
    ...raw,
    note: raw.note ?? '',
    cover: raw.cover ?? 0,
    budget: raw.budget ?? 0,
    currency: raw.currency ?? 'CNY',
    template: raw.template ?? 'blank',
  }
}

function normalizeExpense(raw: Expense): Expense {
  const currency: Currency = raw.currency ?? 'CNY'
  return {
    ...raw,
    note: raw.note ?? '',
    currency,
    amountCny: raw.amountCny ?? toCny(raw.amount, currency),
  }
}

function normalizeMoment(raw: Moment): Moment {
  return {
    ...raw,
    photos: raw.photos ?? [],
    tags: raw.tags ?? [],
  }
}

function normalizePlan(raw: Plan): Plan {
  return {
    ...raw,
    time: raw.time ?? '',
    place: raw.place ?? '',
    note: raw.note ?? '',
    kind: raw.kind ?? 'activity',
    done: Boolean(raw.done),
    dayIndex: raw.dayIndex || 1,
    order: Number.isFinite(raw.order) ? raw.order : 0,
  }
}

export async function ensureReady(): Promise<void> {
  await seedIfNeeded()
  await purgeExpiredTrash()
}

/* ---------------- 旅行 ---------------- */

export async function listTrips(): Promise<TripView[]> {
  const [rawTrips, rawMoments, rawExpenses, rawPlans] = await Promise.all([
    getAll<Trip>('trips'),
    getAll<Moment>('moments'),
    getAll<Expense>('expenses'),
    getAll<Plan>('plans'),
  ])
  const trips = rawTrips.map(normalizeTrip)
  const moments = rawMoments.map(normalizeMoment)
  const expenses = rawExpenses.map(normalizeExpense)
  const plans = rawPlans.map(normalizePlan)
  const views = trips.map((trip) => {
    const tripMoments = moments.filter((item) => item.tripId === trip.id)
    const tripExpenses = expenses.filter((item) => item.tripId === trip.id)
    const tripPlans = plans.filter((item) => item.tripId === trip.id)
    return {
      ...trip,
      momentCount: tripMoments.length,
      expenseTotal: tripExpenses.reduce((sum, item) => sum + item.amount, 0),
      expenseTotalCny: tripExpenses.reduce((sum, item) => sum + (item.amountCny ?? 0), 0),
      planCount: tripPlans.length,
      planDoneCount: tripPlans.filter((item) => item.done).length,
    }
  })
  return views.sort((a, b) => (b.startDate || b.createdAt) - (a.startDate || a.createdAt))
}

export async function getTrip(id: string): Promise<Trip | undefined> {
  const raw = await getOne<Trip>('trips', id)
  return raw ? normalizeTrip(raw) : undefined
}

export async function saveTrip(trip: Trip): Promise<Trip> {
  const now = Date.now()
  const next: Trip = { ...trip }
  if (!next.id) {
    next.id = uid()
    next.createdAt = now
    next.ownerId = next.ownerId || 'local-user'
    next.inviteCode = next.inviteCode || next.id.slice(0, 6).toUpperCase()
  }
  next.updatedAt = now
  next.syncState = 1
  await putOne('trips', next)
  return next
}

export async function deleteTrip(id: string): Promise<void> {
  const [trip, moments, expenses, checklist, footprints, members, plans, comments, polls] = await Promise.all([
    getOne<Trip>('trips', id),
    getAll<Moment>('moments'),
    getAll<Expense>('expenses'),
    getAll<ChecklistItem>('checklist'),
    getAll<Footprint>('footprints'),
    getAll<Member>('members'),
    getAll<Plan>('plans'),
    getAll<Comment>('comments'),
    getAll<Poll>('polls'),
  ])
  const tripMoments = moments.filter((item) => item.tripId === id)
  const tripExpenses = expenses.filter((item) => item.tripId === id)
  const tripChecklist = checklist.filter((item) => item.tripId === id)
  const tripFootprints = footprints.filter((item) => item.tripId === id)
  const tripMembers = members.filter((item) => item.tripId === id)
  const tripPlans = plans.filter((item) => item.tripId === id)
  const tripComments = comments.filter((item) => item.tripId === id)
  const tripPolls = polls.filter((item) => item.tripId === id)

  if (trip) {
    await pushTrash('trip', trip.title, [
      { store: 'trips', row: trip },
      ...tripMoments.map((row) => ({ store: 'moments' as const, row })),
      ...tripExpenses.map((row) => ({ store: 'expenses' as const, row })),
      ...tripChecklist.map((row) => ({ store: 'checklist' as const, row })),
      ...tripFootprints.map((row) => ({ store: 'footprints' as const, row })),
      ...tripMembers.map((row) => ({ store: 'members' as const, row })),
      ...tripPlans.map((row) => ({ store: 'plans' as const, row })),
      ...tripComments.map((row) => ({ store: 'comments' as const, row })),
      ...tripPolls.map((row) => ({ store: 'polls' as const, row })),
    ])
  }

  await Promise.all([
    trackedDelete('trips', id),
    ...tripMoments.map((item) => trackedDelete('moments', item.id)),
    ...tripExpenses.map((item) => trackedDelete('expenses', item.id)),
    ...tripChecklist.map((item) => trackedDelete('checklist', item.id)),
    ...tripFootprints.map((item) => trackedDelete('footprints', item.id)),
    ...tripMembers.map((item) => trackedDelete('members', item.id)),
    ...tripPlans.map((item) => trackedDelete('plans', item.id)),
    ...tripComments.map((item) => trackedDelete('comments', item.id)),
    ...tripPolls.map((item) => trackedDelete('polls', item.id)),
  ])
}

export async function duplicateTrip(id: string): Promise<Trip | undefined> {
  const source = await getTrip(id)
  if (!source) return undefined
  const now = Date.now()
  const copy: Trip = {
    ...source,
    id: uid(),
    title: `${source.title} 副本`,
    inviteCode: '',
    createdAt: now,
    updatedAt: now,
    syncState: 1,
  }
  await putOne('trips', copy)

  const checklist = await getAll<ChecklistItem>('checklist')
  for (const item of checklist.filter((entry) => entry.tripId === id)) {
    await putOne('checklist', { ...item, id: uid(), tripId: copy.id, done: false, createdAt: now + Math.random() })
  }

  const plans = await listPlans(id)
  for (const plan of plans) {
    await putOne('plans', { ...plan, id: uid(), tripId: copy.id, done: false, createdAt: now + Math.random() })
  }

  return copy
}

/* ---------------- 图文记录 ---------------- */

export async function listMoments(tripId: string): Promise<Moment[]> {
  const all = await getAll<Moment>('moments')
  return all
    .map(normalizeMoment)
    .filter((item) => item.tripId === tripId)
    .sort((a, b) => a.dayIndex - b.dayIndex || a.createdAt - b.createdAt)
}

export async function listAllMoments(): Promise<Moment[]> {
  const all = await getAll<Moment>('moments')
  return all.map(normalizeMoment).sort((a, b) => b.createdAt - a.createdAt)
}

export async function saveMoment(moment: Moment): Promise<Moment> {
  const now = Date.now()
  const next: Moment = { ...moment, photos: [...moment.photos], tags: [...(moment.tags ?? [])] }
  if (!next.id) {
    next.id = uid()
    next.createdAt = now
  }
  next.updatedAt = now
  next.syncState = 1
  await putOne('moments', next)
  return next
}

export async function deleteMoment(id: string): Promise<void> {
  const moment = await getOne<Moment>('moments', id)
  if (moment) {
    const title = moment.content.trim().slice(0, 30) || '一条记录'
    await pushTrash('moment', title, [{ store: 'moments', row: moment }])
  }
  await trackedDelete('moments', id)
}

/* ---------------- 记账 ---------------- */

export async function listExpenses(tripId?: string): Promise<Expense[]> {
  const all = await getAll<Expense>('expenses')
  return all
    .map(normalizeExpense)
    .filter((item) => (tripId ? item.tripId === tripId : true))
    .sort((a, b) => b.spentAt - a.spentAt || b.createdAt - a.createdAt)
}

export async function saveExpense(expense: Expense): Promise<Expense> {
  const next: Expense = { ...expense }
  if (!next.id) {
    next.id = uid()
    next.createdAt = Date.now()
  }
  next.currency = next.currency ?? 'CNY'
  next.amountCny = toCny(next.amount, next.currency)
  next.syncState = 1
  await putOne('expenses', next)
  return next
}

export async function deleteExpense(id: string): Promise<void> {
  await trackedDelete('expenses', id)
}

export function sumExpense(expenses: Expense[]): number {
  return expenses.reduce((sum, item) => sum + item.amount, 0)
}

export function sumExpenseCny(expenses: Expense[]): number {
  return expenses.reduce((sum, item) => sum + (item.amountCny ?? toCny(item.amount, item.currency)), 0)
}

export function categoryStats(expenses: Expense[]): CategoryStat[] {
  const stats: CategoryStat[] = CATEGORY_ORDER.map((category) => ({
    category,
    amount: 0,
    count: 0,
    ratio: 0,
  }))
  for (const expense of expenses) {
    const stat = stats.find((item) => item.category === expense.category)
    if (stat) {
      stat.amount += expense.amountCny ?? toCny(expense.amount, expense.currency)
      stat.count += 1
    }
  }
  const max = stats.reduce((value, item) => Math.max(value, item.amount), 0)
  for (const stat of stats) {
    stat.ratio = max > 0 ? stat.amount / max : 0
  }
  return stats.filter((item) => item.amount > 0)
}

export function monthlyStats(expenses: Expense[], months = 6): MonthStat[] {
  const keys = lastMonths(months)
  const totals = new Map<string, number>()
  for (const key of keys) totals.set(key, 0)
  for (const expense of expenses) {
    const key = monthKey(expense.spentAt || expense.createdAt)
    if (totals.has(key)) {
      totals.set(key, (totals.get(key) ?? 0) + (expense.amountCny ?? toCny(expense.amount, expense.currency)))
    }
  }
  return keys.map((key) => ({ key, label: monthLabel(key), amount: totals.get(key) ?? 0 }))
}

/* ---------------- 同行分摊 ---------------- */

export interface SettlementRow {
  memberId: string
  name: string
  paid: number
  share: number
  net: number
}

export interface SettlementTransfer {
  fromName: string
  toName: string
  amount: number
}

export interface Settlement {
  total: number
  perPerson: number
  rows: SettlementRow[]
  transfers: SettlementTransfer[]
}

/** 只统计标注了「付款人」的账目，按旅伴人数平均分摊后给出转账建议 */
export function settleExpenses(expenses: Expense[], members: Member[]): Settlement | null {
  if (members.length === 0) return null
  const memberIds = new Set(members.map((member) => member.id))
  const paid = new Map<string, number>()
  let total = 0
  for (const expense of expenses) {
    if (!expense.payerId || !memberIds.has(expense.payerId)) continue
    const amount = expense.amountCny ?? toCny(expense.amount, expense.currency)
    total += amount
    paid.set(expense.payerId, (paid.get(expense.payerId) ?? 0) + amount)
  }
  if (total <= 0) return null

  const perPerson = total / members.length
  const rows: SettlementRow[] = members.map((member) => {
    const own = paid.get(member.id) ?? 0
    return { memberId: member.id, name: member.name, paid: own, share: perPerson, net: own - perPerson }
  })

  const debtors = rows.filter((row) => row.net < -0.005).sort((a, b) => a.net - b.net)
  const creditors = rows.filter((row) => row.net > 0.005).sort((a, b) => b.net - a.net)
  const transfers: SettlementTransfer[] = []
  const remaining = new Map([...debtors, ...creditors].map((row) => [row.memberId, row.net]))
  let i = 0
  let j = 0
  while (i < debtors.length && j < creditors.length) {
    const debt = -(remaining.get(debtors[i].memberId) ?? 0)
    const credit = remaining.get(creditors[j].memberId) ?? 0
    const amount = Math.min(debt, credit)
    if (amount > 0.005) {
      transfers.push({ fromName: debtors[i].name, toName: creditors[j].name, amount })
    }
    remaining.set(debtors[i].memberId, -debt + amount)
    remaining.set(creditors[j].memberId, credit - amount)
    if (-(remaining.get(debtors[i].memberId) ?? 0) < 0.005) i++
    if ((remaining.get(creditors[j].memberId) ?? 0) < 0.005) j++
  }
  return { total, perPerson, rows, transfers }
}

/* ---------------- 行程计划 ---------------- */

export async function listPlans(tripId: string): Promise<Plan[]> {
  const all = await getAll<Plan>('plans')
  return all
    .map(normalizePlan)
    .filter((item) => item.tripId === tripId)
    .sort(
      (a, b) =>
        a.dayIndex - b.dayIndex ||
        clockToMinutes(a.time) - clockToMinutes(b.time) ||
        a.order - b.order ||
        a.createdAt - b.createdAt,
    )
}

/** 全部计划（首页的今日 / 出发前提示用） */
export async function listAllPlans(): Promise<Plan[]> {
  const all = await getAll<Plan>('plans')
  return all.map(normalizePlan).sort((a, b) => a.dayIndex - b.dayIndex || clockToMinutes(a.time) - clockToMinutes(b.time))
}

export async function savePlan(plan: Plan): Promise<Plan> {
  const next: Plan = { ...plan, time: normalizeClock(plan.time) || plan.time.trim(), place: plan.place.trim() }
  if (!next.id) {
    next.id = uid()
    next.createdAt = Date.now()
    if (!Number.isFinite(next.order)) {
      const sameDay = (await listPlans(next.tripId)).filter((item) => item.dayIndex === next.dayIndex)
      next.order = sameDay.length
    }
  }
  await putOne('plans', next)
  return next
}

export async function deletePlan(id: string): Promise<void> {
  await trackedDelete('plans', id)
}

export async function togglePlan(plan: Plan, done: boolean): Promise<void> {
  await putOne('plans', { ...plan, done })
}

/** delta 为 -1 上移、1 下移：与同一天内相邻条目交换 order */
export async function movePlan(tripId: string, planId: string, delta: number): Promise<void> {
  const plans = await listPlans(tripId)
  const target = plans.find((item) => item.id === planId)
  if (!target) return
  const sameDay = plans.filter((item) => item.dayIndex === target.dayIndex)
  const index = sameDay.findIndex((item) => item.id === planId)
  const neighbor = sameDay[index + delta]
  if (!neighbor) return
  await Promise.all([
    putOne('plans', { ...target, order: neighbor.order }),
    putOne('plans', { ...neighbor, order: target.order }),
  ])
}

interface PlanTemplateItem {
  dayIndex: number
  time: string
  title: string
  place: string
  kind: PlanKind
  note?: string
}

export interface PlanTemplate {
  key: string
  label: string
  hint: string
  items: PlanTemplateItem[]
}

export const PLAN_TEMPLATES: PlanTemplate[] = [
  {
    key: 'city',
    label: '城市漫步',
    hint: '博物馆、老街与夜市',
    items: [
      { dayIndex: 1, time: '10:00', title: '抵达并入住', place: '酒店', kind: 'transport', note: '先放下行李再出门' },
      { dayIndex: 1, time: '12:30', title: '街边小店午餐', place: '', kind: 'food' },
      { dayIndex: 1, time: '14:00', title: '老城区散步', place: '', kind: 'activity' },
      { dayIndex: 1, time: '18:30', title: '夜市小吃', place: '', kind: 'food' },
      { dayIndex: 2, time: '09:30', title: '博物馆 / 美术馆', place: '', kind: 'activity', note: '提前查好闭馆日' },
      { dayIndex: 2, time: '12:00', title: '咖啡馆休息', place: '', kind: 'food' },
      { dayIndex: 2, time: '15:00', title: '独立书店', place: '', kind: 'shopping' },
      { dayIndex: 2, time: '19:30', title: '看夜景', place: '', kind: 'activity' },
      { dayIndex: 3, time: '10:00', title: '早午餐', place: '', kind: 'food' },
      { dayIndex: 3, time: '13:00', title: '买伴手礼', place: '', kind: 'shopping' },
      { dayIndex: 3, time: '16:00', title: '返程', place: '', kind: 'transport' },
    ],
  },
  {
    key: 'beach',
    label: '海岛度假',
    hint: '浮潜、日落与慢早餐',
    items: [
      { dayIndex: 1, time: '11:00', title: '入住海景房', place: '', kind: 'stay' },
      { dayIndex: 1, time: '15:00', title: '沙滩漫步', place: '', kind: 'activity' },
      { dayIndex: 1, time: '18:30', title: '看一场落日', place: '', kind: 'activity' },
      { dayIndex: 2, time: '09:00', title: '浮潜', place: '', kind: 'activity', note: '带防水手机袋' },
      { dayIndex: 2, time: '13:00', title: '海鲜午餐', place: '', kind: 'food' },
      { dayIndex: 2, time: '17:00', title: '港口闲逛', place: '', kind: 'shopping' },
      { dayIndex: 3, time: '10:00', title: '慢早餐', place: '', kind: 'food' },
      { dayIndex: 3, time: '14:00', title: '退房返程', place: '', kind: 'transport' },
    ],
  },
  {
    key: 'road',
    label: '自驾公路',
    hint: '加油、观景台与夜路',
    items: [
      { dayIndex: 1, time: '08:00', title: '取车', place: '租车门店', kind: 'transport', note: '检查轮胎与油量' },
      { dayIndex: 1, time: '11:00', title: '沿海公路', place: '', kind: 'activity' },
      { dayIndex: 1, time: '13:00', title: '路边简餐', place: '', kind: 'food' },
      { dayIndex: 1, time: '17:30', title: '入住中途小镇', place: '', kind: 'stay' },
      { dayIndex: 2, time: '07:30', title: '出发看日出', place: '', kind: 'activity' },
      { dayIndex: 2, time: '12:00', title: '观景台午餐', place: '', kind: 'food' },
      { dayIndex: 2, time: '16:00', title: '加满油', place: '加油站', kind: 'transport' },
      { dayIndex: 3, time: '09:00', title: '还车', place: '', kind: 'transport' },
    ],
  },
  {
    key: 'ski',
    label: '滑雪',
    hint: '雪票、缆车与温泉',
    items: [
      { dayIndex: 1, time: '12:00', title: '入住雪场酒店', place: '', kind: 'stay' },
      { dayIndex: 1, time: '15:00', title: '租装备', place: '雪具店', kind: 'shopping' },
      { dayIndex: 1, time: '18:30', title: '温泉与晚餐', place: '', kind: 'food' },
      { dayIndex: 2, time: '08:30', title: '上缆车', place: '', kind: 'transport' },
      { dayIndex: 2, time: '10:00', title: '初级道练习', place: '', kind: 'activity' },
      { dayIndex: 2, time: '13:00', title: '雪场餐厅', place: '', kind: 'food' },
      { dayIndex: 2, time: '15:30', title: '压轴一趟', place: '', kind: 'activity' },
      { dayIndex: 3, time: '10:00', title: '退房返程', place: '', kind: 'transport' },
    ],
  },
]

export async function applyPlanTemplate(tripId: string, templateKey: string, dayCount = 0): Promise<number> {
  const template = PLAN_TEMPLATES.find((item) => item.key === templateKey)
  if (!template) return 0
  const existing = await listPlans(tripId)
  const existingKeys = new Set(existing.map((item) => `${item.dayIndex}|${item.title}`))
  const limit = dayCount > 0 ? dayCount : Number.MAX_SAFE_INTEGER
  const base = Date.now()
  let added = 0
  for (const [index, item] of template.items.entries()) {
    if (item.dayIndex > limit) continue
    if (existingKeys.has(`${item.dayIndex}|${item.title}`)) continue
    await putOne('plans', {
      id: uid(),
      tripId,
      dayIndex: item.dayIndex,
      time: item.time,
      title: item.title,
      place: item.place,
      kind: item.kind,
      note: item.note ?? '',
      done: false,
      order: existing.filter((entry) => entry.dayIndex === item.dayIndex).length + index,
      createdAt: base + index,
    })
    added++
  }
  return added
}

export function planSummary(plans: Plan[]): { total: number; done: number } {
  return { total: plans.length, done: plans.filter((item) => item.done).length }
}

/** 找出旅程中「接下来」的一条计划：优先未完成且时间在未来的 */
export function nextPlanOf(plans: Plan[], tripStart: number, tripEnd: number): Plan | undefined {
  const pending = plans.filter((item) => !item.done)
  if (pending.length === 0) return undefined

  const todayIndex = tripStart > 0 ? dayIndexOfDate(tripStart) : 0
  const now = new Date()
  const nowMinutes = now.getHours() * 60 + now.getMinutes()

  const upcoming = pending.filter(
    (item) =>
      item.dayIndex > todayIndex ||
      (item.dayIndex === todayIndex && clockToMinutes(item.time) >= nowMinutes),
  )
  if (upcoming.length > 0) return upcoming[0]
  if (tripEnd > 0 && Date.now() < tripEnd) return pending[0]
  return pending[0]
}

export interface PlanGroup {
  dayIndex: number
  plans: Plan[]
}

export function groupPlans(plans: Plan[]): PlanGroup[] {
  const map = new Map<number, Plan[]>()
  for (const plan of plans) {
    const bucket = map.get(plan.dayIndex)
    if (bucket) bucket.push(plan)
    else map.set(plan.dayIndex, [plan])
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([dayIndex, items]) => ({ dayIndex, plans: items }))
}

/* ---------------- 清单 ---------------- */

export async function listChecklist(tripId: string): Promise<ChecklistItem[]> {
  const all = await getAll<ChecklistItem>('checklist')
  return all.filter((item) => item.tripId === tripId).sort((a, b) => a.createdAt - b.createdAt)
}

/** 全部清单项（首页出发前提醒用） */
export async function listAllChecklist(): Promise<ChecklistItem[]> {
  const all = await getAll<ChecklistItem>('checklist')
  return all.sort((a, b) => a.createdAt - b.createdAt)
}

export async function saveChecklistItem(item: ChecklistItem): Promise<ChecklistItem> {
  const next: ChecklistItem = { ...item }
  if (!next.id) {
    next.id = uid()
    next.createdAt = Date.now()
  }
  await putOne('checklist', next)
  return next
}

export async function deleteChecklistItem(id: string): Promise<void> {
  await trackedDelete('checklist', id)
}

export const CHECKLIST_TEMPLATES: Array<{ key: string; label: string; items: string[] }> = [
  { key: 'city', label: '城市漫步', items: ['舒适的鞋', '折叠雨伞', '交通卡 / 一日券', '充电宝', '离线地图'] },
  { key: 'beach', label: '海岛度假', items: ['泳衣', '防晒霜', '浮潜装备', '防水手机袋', '晕船药'] },
  { key: 'road', label: '自驾公路', items: ['驾驶证与翻译件', '离线地图', '车载充电器', '零食与水', '备胎工具'] },
  { key: 'ski', label: '滑雪', items: ['雪镜', '保暖内衣', '雪票', '护具', '润唇膏'] },
  { key: 'photo', label: '摄影之旅', items: ['备用电池', '存储卡', '三脚架', '清洁布', '渐变灰镜'] },
]

export async function applyChecklistTemplate(tripId: string, templateKey: string): Promise<number> {
  const template = CHECKLIST_TEMPLATES.find((item) => item.key === templateKey)
  if (!template) return 0
  const existing = await listChecklist(tripId)
  const existingTitles = new Set(existing.map((item) => item.title))
  let added = 0
  for (const title of template.items) {
    if (existingTitles.has(title)) continue
    await putOne('checklist', { id: uid(), tripId, title, done: false, createdAt: Date.now() + added })
    added++
  }
  return added
}

/* ---------------- 足迹 ---------------- */

export async function listFootprints(): Promise<Footprint[]> {
  const all = await getAll<Footprint>('footprints')
  return all.sort((a, b) => b.visitedAt - a.visitedAt || b.createdAt - a.createdAt)
}

export async function saveFootprint(item: Footprint): Promise<Footprint> {
  const now = Date.now()
  const next: Footprint = { ...item, updatedAt: now }
  if (!next.id) {
    next.id = uid()
    next.createdAt = now
  }
  await putOne('footprints', next)
  return next
}

export async function deleteFootprint(id: string): Promise<void> {
  await trackedDelete('footprints', id)
}

export async function deleteFootprints(ids: string[]): Promise<void> {
  for (const id of ids) await trackedDelete('footprints', id)
}

/* ---------------- 轨迹 ---------------- */

export async function listTracks(): Promise<Track[]> {
  const all = await getAll<Track>('tracks')
  return all.sort((a, b) => b.startedAt - a.startedAt)
}

export async function getTrack(id: string): Promise<Track | undefined> {
  return getOne<Track>('tracks', id)
}

export async function saveTrack(item: Track): Promise<Track> {
  const now = Date.now()
  const next: Track = { ...item, updatedAt: now }
  if (!next.id) next.id = uid()
  if (!next.createdAt) next.createdAt = now
  await putOne('tracks', next)
  return next
}

export async function deleteTrack(id: string): Promise<void> {
  await trackedDelete('tracks', id)
}

/* ---------------- 旅伴 ---------------- */

export async function listMembers(tripId: string): Promise<Member[]> {
  const all = await getAll<Member>('members')
  return all.filter((item) => item.tripId === tripId).sort((a, b) => a.joinedAt - b.joinedAt)
}

export async function addMember(
  tripId: string,
  name: string,
  role: Member['role'] = 'member',
  extra: { contact?: string; note?: string } = {},
): Promise<Member> {
  const member: Member = {
    id: uid(),
    tripId,
    userId: 'local-' + uid().slice(0, 8),
    name,
    role,
    joinedAt: Date.now(),
    emojiSeed: Math.floor(Math.random() * 1000),
    contact: extra.contact?.trim() || undefined,
    note: extra.note?.trim() || undefined,
  }
  await putOne('members', member)
  return member
}

export async function removeMember(id: string): Promise<void> {
  await trackedDelete('members', id)
}

/* ---------------- 旅伴协作：评论 / 投票 ---------------- */

export async function listComments(tripId: string): Promise<Comment[]> {
  const all = await getAll<Comment>('comments')
  return all.filter((item) => item.tripId === tripId).sort((a, b) => b.createdAt - a.createdAt)
}

export async function saveComment(comment: Comment): Promise<Comment> {
  const now = Date.now()
  const next: Comment = { ...comment, text: comment.text.trim() }
  if (!next.id) {
    next.id = uid()
    next.createdAt = now
  }
  next.updatedAt = now
  next.syncState = 1
  await putOne('comments', next)
  return next
}

export async function deleteComment(id: string): Promise<void> {
  await trackedDelete('comments', id)
}

export async function listPolls(tripId: string): Promise<Poll[]> {
  const all = await getAll<Poll>('polls')
  return all.filter((item) => item.tripId === tripId).sort((a, b) => b.createdAt - a.createdAt)
}

export async function savePoll(poll: Poll): Promise<Poll> {
  const now = Date.now()
  const next: Poll = {
    ...poll,
    question: poll.question.trim(),
    options: poll.options.map((option) => ({ ...option, text: option.text.trim(), votes: [...option.votes] })),
  }
  if (!next.id) {
    next.id = uid()
    next.createdAt = now
  }
  next.updatedAt = now
  next.syncState = 1
  await putOne('polls', next)
  return next
}

export async function deletePoll(id: string): Promise<void> {
  await trackedDelete('polls', id)
}

/** 同一用户只能投一个选项：先从所有选项移除，再加入目标；已结束的投票不再变化 */
export async function votePoll(pollId: string, optionId: string, userId: string): Promise<Poll | undefined> {
  const poll = await getOne<Poll>('polls', pollId)
  if (!poll) return undefined
  if (poll.closed) return poll
  if (!poll.options.some((option) => option.id === optionId)) return poll
  const options = poll.options.map((option) => ({
    ...option,
    votes: option.votes.filter((id) => id !== userId),
  }))
  const target = options.find((option) => option.id === optionId)
  if (!target) return poll
  target.votes.push(userId)
  return savePoll({ ...poll, options })
}

export async function closePoll(pollId: string): Promise<Poll | undefined> {
  const poll = await getOne<Poll>('polls', pollId)
  if (!poll || poll.closed) return poll
  return savePoll({ ...poll, closed: true })
}

/* ---------------- 账号 ---------------- */

export async function getProfile(): Promise<Profile> {
  const existing = await getOne<Profile>('profile', 'local-user')
  if (existing) return existing
  const now = Date.now()
  const profile: Profile = {
    id: 'local-user',
    nickname: '陈行舟',
    avatar: '',
    createdAt: now,
    updatedAt: now,
  }
  await putOne('profile', profile)
  return profile
}

export async function saveProfile(profile: Profile): Promise<Profile> {
  const next: Profile = {
    ...profile,
    id: profile.id || 'local-user',
    updatedAt: Date.now(),
    syncState: 1,
  }
  await putOne('profile', next)
  return next
}

/* ---------------- 统计 ---------------- */

export async function stats(): Promise<AppStats> {
  const [rawTrips, rawMoments, footprints, rawExpenses, rawPlans] = await Promise.all([
    getAll<Trip>('trips'),
    getAll<Moment>('moments'),
    getAll<Footprint>('footprints'),
    getAll<Expense>('expenses'),
    getAll<Plan>('plans'),
  ])
  const trips = rawTrips.map(normalizeTrip)
  const moments = rawMoments.map(normalizeMoment)
  const expenses = rawExpenses.map(normalizeExpense)
  const plans = rawPlans.map(normalizePlan)
  const cities = new Set(footprints.map((item) => item.city).filter(Boolean))
  const pending =
    trips.filter((item) => item.syncState === 1).length +
    moments.filter((item) => item.syncState === 1).length +
    expenses.filter((item) => item.syncState === 1).length
  return {
    tripCount: trips.length,
    momentCount: moments.length,
    footprintCount: footprints.length,
    expenseCount: expenses.length,
    cityCount: cities.size,
    pendingSync: pending,
    totalCny: expenses.reduce((sum, item) => sum + (item.amountCny ?? 0), 0),
    totalDays: trips.reduce((sum, trip) => sum + tripDayCount(trip.startDate, trip.endDate), 0),
    photoCount: moments.reduce((sum, item) => sum + item.photos.length, 0),
    planCount: plans.length,
    planDoneCount: plans.filter((item) => item.done).length,
  }
}

/* ---------------- 组合视图 ---------------- */

export interface MomentGroup {
  dayIndex: number
  moments: Moment[]
}

export function groupMoments(moments: Moment[]): MomentGroup[] {
  const groups: MomentGroup[] = []
  for (const moment of moments) {
    let group = groups.find((item) => item.dayIndex === moment.dayIndex)
    if (!group) {
      group = { dayIndex: moment.dayIndex, moments: [] }
      groups.push(group)
    }
    group.moments.push(moment)
  }
  return groups
}

export function checklistProgress(items: ChecklistItem[]): { done: number; total: number } {
  return { done: items.filter((item) => item.done).length, total: items.length }
}

/* ---------------- 记忆 / 往年今日 ---------------- */

export interface MemoryItem {
  moment: Moment
  trip: TripView | undefined
  yearsAgo: number
}

/** 找出与今天同月同日、但不同年份的记录；不足时回退到最近 30 天的记录 */
export function memoriesOf(moments: Moment[], trips: TripView[]): MemoryItem[] {
  const today = new Date()
  const tripMap = new Map(trips.map((trip) => [trip.id, trip]))
  const sameDay: MemoryItem[] = []
  const recent: MemoryItem[] = []

  for (const moment of moments) {
    const date = new Date(moment.createdAt)
    const yearsAgo = today.getFullYear() - date.getFullYear()
    if (yearsAgo > 0 && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()) {
      sameDay.push({ moment, trip: tripMap.get(moment.tripId), yearsAgo })
      continue
    }
    const diffDays = Math.floor((Date.now() - moment.createdAt) / 864e5)
    if (diffDays >= 0 && diffDays <= 30) {
      recent.push({ moment, trip: tripMap.get(moment.tripId), yearsAgo: 0 })
    }
  }

  if (sameDay.length > 0) {
    // 往年今日优先；不足 3 张时用最近一个月的记录补齐，避免横滑区留白
    const seen = new Set(sameDay.map((item) => item.moment.id))
    const filler = recent.filter((item) => !seen.has(item.moment.id))
    return [...sameDay.sort((a, b) => b.yearsAgo - a.yearsAgo), ...filler].slice(0, 6)
  }
  return recent.slice(0, 6)
}

/* ---------------- 全局搜索 ---------------- */

function scoreOf(text: string, query: string): number {
  if (!text) return 0
  const lower = text.toLowerCase()
  if (lower === query) return 120
  if (lower.startsWith(query)) return 90
  if (lower.includes(query)) return 60
  return 0
}

export async function searchAll(query: string): Promise<SearchResult[]> {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const [trips, moments, expenses, footprints, plans, comments, polls] = await Promise.all([
    listTrips(),
    listAllMoments(),
    listExpenses(),
    listFootprints(),
    getAll<Plan>('plans'),
    getAll<Comment>('comments'),
    getAll<Poll>('polls'),
  ])
  const tripTitle = new Map(trips.map((trip) => [trip.id, trip.title]))
  const results: SearchResult[] = []

  for (const trip of trips) {
    const titleScore = scoreOf(trip.title, q)
    const score = Math.max(
      titleScore > 0 ? titleScore + 20 : 0,
      scoreOf(trip.destination, q),
      scoreOf(trip.note, q),
    )
    if (score > 0) {
      results.push({
        kind: 'trip',
        id: trip.id,
        title: trip.title,
        subtitle: `${trip.destination || '目的地待定'} · ${trip.momentCount} 条记录`,
        score,
      })
    }
  }

  for (const moment of moments) {
    const contentScore = scoreOf(moment.content, q)
    const score = Math.max(
      contentScore > 0 ? contentScore + 10 : 0,
      scoreOf(moment.locationName, q),
      scoreOf((moment.tags ?? []).join(' '), q),
    )
    if (score > 0) {
      results.push({
        kind: 'moment',
        id: moment.id,
        tripId: moment.tripId,
        title: moment.locationName || moment.content.slice(0, 24) || '未命名记录',
        subtitle: tripTitle.get(moment.tripId) ?? '记录',
        score,
      })
    }
  }

  for (const expense of expenses) {
    const score = Math.max(scoreOf(expense.note, q), scoreOf(expense.category, q))
    if (score > 0) {
      results.push({
        kind: 'expense',
        id: expense.id,
        tripId: expense.tripId,
        title: expense.note || '未备注账目',
        subtitle: `${tripTitle.get(expense.tripId) ?? '未关联旅程'} · ${expense.amount}`,
        score,
      })
    }
  }

  for (const footprint of footprints) {
    const placeScore = scoreOf(footprint.placeName, q)
    const score = Math.max(
      placeScore > 0 ? placeScore + 10 : 0,
      scoreOf(footprint.city, q),
      scoreOf(footprint.note, q),
    )
    if (score > 0) {
      results.push({
        kind: 'footprint',
        id: footprint.id,
        title: footprint.placeName,
        subtitle: footprint.city || '足迹',
        score,
      })
    }
  }

  for (const plan of plans.map(normalizePlan)) {
    const titleScore = scoreOf(plan.title, q)
    const score = Math.max(
      titleScore > 0 ? titleScore + 8 : 0,
      scoreOf(plan.place, q),
      scoreOf(plan.note, q),
    )
    if (score > 0) {
      results.push({
        kind: 'plan',
        id: plan.id,
        tripId: plan.tripId,
        title: plan.title,
        subtitle: `第 ${plan.dayIndex} 天${plan.time ? ` · ${plan.time}` : ''} · ${
          tripTitle.get(plan.tripId) ?? '计划'
        }`,
        score,
      })
    }
  }

  for (const comment of comments) {
    const text = comment.text || ''
    const score = scoreOf(text, q)
    if (score > 0) {
      results.push({
        kind: 'comment',
        id: comment.id,
        tripId: comment.tripId,
        title: text.slice(0, 32),
        subtitle: `${tripTitle.get(comment.tripId) ?? '旅程'} · 旅伴评论`,
        score,
      })
    }
  }

  for (const poll of polls) {
    const options = poll.options || []
    const score = Math.max(
      scoreOf(poll.question, q),
      scoreOf(options.map((option) => option.text).join(' '), q),
    )
    if (score > 0) {
      results.push({
        kind: 'poll',
        id: poll.id,
        tripId: poll.tripId,
        title: poll.question,
        subtitle: `${tripTitle.get(poll.tripId) ?? '旅程'} · 投票`,
        score,
      })
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, 24)
}

/* ---------------- 备份与恢复 ---------------- */

export const EXPORT_VERSION = 3

interface BackupPayload {
  app: string
  version: number
  exportedAt: number
  trips: Trip[]
  moments: Moment[]
  expenses: Expense[]
  checklist: ChecklistItem[]
  footprints: Footprint[]
  tracks?: Track[]
  members: Member[]
  plans?: Plan[]
  profile?: Profile
}

export async function exportAll(): Promise<string> {
  const [trips, moments, expenses, checklist, footprints, tracks, members, plans, profile] = await Promise.all([
    getAll<Trip>('trips'),
    getAll<Moment>('moments'),
    getAll<Expense>('expenses'),
    getAll<ChecklistItem>('checklist'),
    getAll<Footprint>('footprints'),
    getAll<Track>('tracks'),
    getAll<Member>('members'),
    getAll<Plan>('plans'),
    getProfile(),
  ])
  const payload: BackupPayload = {
    app: 'travelog',
    version: EXPORT_VERSION,
    exportedAt: Date.now(),
    trips,
    moments,
    expenses,
    checklist,
    footprints,
    tracks,
    members,
    plans,
    profile,
  }
  return JSON.stringify(payload, null, 2)
}

export interface ImportSummary {
  trips: number
  moments: number
  expenses: number
  checklist: number
  footprints: number
  tracks: number
  plans: number
}

export async function importAll(json: string): Promise<ImportSummary> {
  const parsed = JSON.parse(json) as Partial<BackupPayload>
  if (parsed.app !== 'travelog' || !Array.isArray(parsed.trips)) {
    throw new Error('不是有效的旅记备份文件')
  }
  await Promise.all([
    clearStore('trips'),
    clearStore('moments'),
    clearStore('expenses'),
    clearStore('checklist'),
    clearStore('footprints'),
    clearStore('tracks'),
    clearStore('members'),
    clearStore('plans'),
  ])
  const summary: ImportSummary = {
    trips: 0,
    moments: 0,
    expenses: 0,
    checklist: 0,
    footprints: 0,
    tracks: 0,
    plans: 0,
  }
  for (const row of parsed.trips ?? []) {
    await putOne('trips', normalizeTrip(row))
    summary.trips++
  }
  for (const row of parsed.moments ?? []) {
    await putOne('moments', normalizeMoment(row))
    summary.moments++
  }
  for (const row of parsed.expenses ?? []) {
    await putOne('expenses', normalizeExpense(row))
    summary.expenses++
  }
  for (const row of parsed.checklist ?? []) {
    await putOne('checklist', row)
    summary.checklist++
  }
  for (const row of parsed.footprints ?? []) {
    await putOne('footprints', row)
    summary.footprints++
  }
  for (const row of parsed.tracks ?? []) {
    if (row && Array.isArray(row.points) && row.points.length >= 2) {
      await putOne('tracks', row)
      summary.tracks++
    }
  }
  for (const row of parsed.members ?? []) {
    await putOne('members', row)
  }
  for (const row of parsed.plans ?? []) {
    await putOne('plans', normalizePlan(row))
    summary.plans++
  }
  if (parsed.profile) {
    await putOne('profile', parsed.profile)
  }
  return summary
}

export async function resetAll(): Promise<void> {
  await Promise.all(
    (['trips', 'moments', 'expenses', 'checklist', 'footprints', 'tracks', 'members', 'plans', 'profile'] as const).map(
      (store) => clearStore(store),
    ),
  )
  await seedIfNeeded(true)
}

/** 清空轨迹数据（含云端同步删除） */
export async function clearAllTracks(): Promise<void> {
  const all = await getAll<{ id: string }>('tracks')
  for (const row of all) await tomb('tracks', row.id)
  await clearStore('tracks')
}

/** 清空全部足迹数据（含云端同步删除） */
export async function clearAllFootprints(): Promise<void> {
  const all = await getAll<{ id: string }>('footprints')
  for (const row of all) await tomb('footprints', row.id)
  await clearStore('footprints')
}

export type { TripTemplate }
/* ---------------- 云同步 ---------------- */

// profile 也纳入同步：昵称/头像随账号走到别的设备
export const SYNC_KINDS = [
  'trips',
  'moments',
  'expenses',
  'checklist',
  'footprints',
  'tracks',
  'members',
  'plans',
  'comments',
  'polls',
  'profile',
] as const
export type SyncKind = (typeof SYNC_KINDS)[number]

export interface SyncEntity {
  kind: SyncKind
  id: string
  data: unknown
  updatedAt: number
  deleted?: boolean
}

/** 云端只同步 R2 地址；本地 data URL 照片上传完成前不写入 D1（避免撑爆单行 2MB 限制） */
function isLocalSrc(value: unknown): boolean {
  return typeof value === 'string' && LOCAL_PHOTO_PREFIX.test(value)
}

/**
 * 推送前剔除只属于本机的 data URL：
 * - 记录里还没上传的照片
 * - 旅行封面 / 头像（体积大，D1 单行上限 2MB，上传失败会拖垮整次同步）
 * 上传成功后这些字段会被替换成 R2 地址，下次同步自然带上。
 */
function stripLocalOnly(kind: SyncKind, data: unknown): unknown {
  if (!data || typeof data !== 'object') return data
  const row = data as Record<string, unknown>
  if (kind === 'moments') {
    if (!Array.isArray(row.photos)) return data
    return { ...row, photos: row.photos.filter(isRemotePhoto) }
  }
  if (kind === 'trips' && isLocalSrc(row.coverImage)) {
    return { ...row, coverImage: '' }
  }
  if (kind === 'profile' && isLocalSrc(row.avatar)) {
    return { ...row, avatar: '' }
  }
  return data
}

/**
 * 以云端为准全量覆盖本地（登录后首次同步用）。
 * 不做 LWW 比较，直接清空后写入；调用方需保证 entities 非空。
 */
export async function replaceAllWithRemote(entities: SyncEntity[]): Promise<number> {
  // 本机还没上传的照片：清空前记下，覆盖后合并回去（data URL 继续保留，等待上传）
  const localPhotos = new Map<string, unknown>()
  const localMoments = await getAll<{ id: string; photos?: unknown }>('moments')
  for (const moment of localMoments) {
    if (Array.isArray(moment.photos) && moment.photos.length > 0) {
      localPhotos.set(moment.id, moment.photos)
    }
  }
  for (const kind of SYNC_KINDS) await clearStore(kind)
  await clearStore('tombstones')
  let applied = 0
  for (const entity of entities) {
    if (entity.deleted || !entity.data || typeof entity.data !== 'object') continue
    let data = entity.data as { id: string; photos?: unknown }
    if (entity.kind === 'moments') {
      data = { ...data, photos: mergeMomentPhotos(data.photos, localPhotos.get(data.id)) }
    }
    await putOne(entity.kind, data)
    applied += 1
  }
  return applied
}

/** 导出本次需要推送的全部实体（含墓碑） */
export async function exportAllEntities(): Promise<SyncEntity[]> {
  const out: SyncEntity[] = []
  for (const kind of SYNC_KINDS) {
    const rows = await getAll<{ id: string; updatedAt?: number; createdAt?: number }>(kind)
    for (const row of rows) {
      out.push({
        kind,
        id: row.id,
        data: stripLocalOnly(kind, row),
        updatedAt: row.updatedAt ?? row.createdAt ?? Date.now(),
      })
    }
  }
  const tombs = await getAll<{ id: string; kind: SyncKind; value: string; deletedAt: number }>('tombstones')
  for (const item of tombs) {
    if (!SYNC_KINDS.includes(item.kind)) continue
    out.push({ kind: item.kind, id: item.value, data: null, updatedAt: item.deletedAt, deleted: true })
  }
  return out
}

/** 应用服务端下发的实体；删除不再写墓碑，避免被回推 */
export async function applyRemoteEntities(
  entities: SyncEntity[],
): Promise<{ applied: number; removed: number }> {
  let applied = 0
  let removed = 0
  for (const entity of entities) {
    if (!SYNC_KINDS.includes(entity.kind)) continue

    // 本地优先：本地更新时间更新时不接受远程版本，避免刚编辑/AI 生成的内容被旧数据覆盖
    const local = await getOne<{ updatedAt?: number; photos?: unknown }>(entity.kind, entity.id)
    const localAt = local?.updatedAt ?? 0

    if (entity.deleted) {
      if (!local || localAt <= entity.updatedAt) {
        await deleteOne(entity.kind, entity.id)
        removed++
      }
      continue
    }
    if (entity.data && typeof entity.data === 'object') {
      if (local && localAt > entity.updatedAt) continue
      let data = entity.data as { id: string; photos?: unknown }
      if (entity.kind === 'moments') {
        // 云端照片优先，同时保留本机尚未上传的 data URL
        data = { ...data, photos: mergeMomentPhotos(data.photos, local?.photos) }
      }
      await putOne(entity.kind, data)
      applied++
    }
  }
  return { applied, removed }
}

export async function clearTombstones(): Promise<void> {
  await clearStore('tombstones')
}

/** 只清理在指定时间点之前产生的墓碑，避免误删推送期间新产生的删除记录 */
export async function clearTombstonesBefore(ts: number): Promise<void> {
  const tombs = await getAll<{ id: string; deletedAt: number }>('tombstones')
  for (const tomb of tombs) {
    // 严格小于：推送开始后（含同一毫秒）新产生的删除记录必须保留
    if (tomb.deletedAt < ts) await deleteOne('tombstones', tomb.id)
  }
}
