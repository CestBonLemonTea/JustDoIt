/** 历史统计 —— 纯函数，输入 sessions，输出可直接渲染的数字 */
import type { Session } from './types'
import { weekKeyOf } from './week'
import { progressOfSession } from './progress'
import { begunAt } from './session'

export interface OverallStats {
  /** 完成的训练次数 */
  sessions: number
  /** 训练过的天数（按自然日去重） */
  days: number
  /** 完成的总组数 */
  doneSets: number
  /** 总组数（含跳过） */
  totalSets: number
  /** 整体完成率 0-100（按组数加权，比平均值更诚实） */
  percent: number
  /** 连续训练天数（从今天/昨天往前数） */
  streak: number
  /** 累计训练时长（分钟） */
  minutes: number
}

export interface WeekStat {
  weekKey: string
  label: string
  percent: number
  sessions: number
  doneSets: number
  totalSets: number
}

function dateKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 只统计「已结束」的训练；中途退出但已有进度的算一次，避免白练 */
export function countableSessions(sessions: Session[]): Session[] {
  return sessions.filter((s) => {
    if (s.status === 'abandoned') return false
    // 自定义计时是独立小工具，不参与训练历史 / 统计
    if (s.custom === true) return false
    const p = progressOfSession(s)
    return s.status === 'finished' || p.doneSets > 0
  })
}

export function overallStats(sessions: Session[]): OverallStats {
  const list = countableSessions(sessions)
  let doneSets = 0
  let totalSets = 0
  let minutes = 0
  const days = new Set<string>()

  list.forEach((s) => {
    const p = progressOfSession(s)
    doneSets += p.doneSets
    totalSets += p.totalSets
    days.add(dateKey(s.startedAt))
    const end = s.endedAt ?? s.startedAt
    minutes += sessionMinutes(s)
  })

  return {
    sessions: list.length,
    days: days.size,
    doneSets,
    totalSets,
    percent: totalSets ? Math.round((doneSets / totalSets) * 100) : 0,
    streak: streakDays(days),
    minutes: Math.round(minutes),
  }
}

/** 连续训练天数：今天练了就从今天数，没练就看昨天能不能续上 */
export function streakDays(days: Set<string>, now: Date = new Date()): number {
  const cursor = new Date(now)
  cursor.setHours(0, 0, 0, 0)
  if (!days.has(dateKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1)
    if (!days.has(dateKey(cursor.getTime()))) return 0
  }
  let streak = 0
  while (days.has(dateKey(cursor.getTime()))) {
    streak++
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

/** 最近 n 个训练周（含当前周），按时间正序 */
export function recentWeeks(sessions: Session[], n = 4, resetHour = 6, now: Date = new Date()): WeekStat[] {
  const list = countableSessions(sessions)
  const currentKey = weekKeyOf(now, resetHour)
  const [y, m, d] = currentKey.split('-').map(Number)
  const weeks: WeekStat[] = []

  for (let i = n - 1; i >= 0; i--) {
    const monday = new Date(y, m - 1, d)
    monday.setDate(monday.getDate() - i * 7)
    const key = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(
      monday.getDate(),
    ).padStart(2, '0')}`
    const inWeek = list.filter((s) => s.weekKey === key)
    let done = 0
    let total = 0
    inWeek.forEach((s) => {
      const p = progressOfSession(s)
      done += p.doneSets
      total += p.totalSets
    })
    weeks.push({
      weekKey: key,
      label: i === 0 ? '本周' : `${monday.getMonth() + 1}/${monday.getDate()}`,
      percent: total ? Math.round((done / total) * 100) : 0,
      sessions: inWeek.length,
      doneSets: done,
      totalSets: total,
    })
  }
  return weeks
}

/** 按训练周分组，用于记录列表（新的在前） */
export function sessionsByWeek(sessions: Session[]): Array<{ weekKey: string; items: Session[] }> {
  const map = new Map<string, Session[]>()
  countableSessions(sessions)
    .slice()
    .sort((a, b) => b.startedAt - a.startedAt)
    .forEach((s) => {
      const list = map.get(s.weekKey) ?? []
      list.push(s)
      map.set(s.weekKey, list)
    })
  return Array.from(map.entries())
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([weekKey, items]) => ({ weekKey, items }))
}

export function sessionMinutes(s: Session): number {
  const start = begunAt(s) ?? s.startedAt
  const end = s.endedAt ?? start
  return Math.max(1, Math.round((end - start) / 60000))
}

export function formatSessionTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** "11/30 – 12/6"：训练周的起止日期 */
export function weekRangeLabel(weekKey: string): string {
  const [y, m, d] = weekKey.split('-').map(Number)
  const start = new Date(y, m - 1, d)
  const end = new Date(start)
  end.setDate(end.getDate() + 6)
  return `${m}/${d} – ${end.getMonth() + 1}/${end.getDate()}`
}
