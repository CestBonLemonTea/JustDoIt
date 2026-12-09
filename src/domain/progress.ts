/** 进度口径 —— 决策三：跳过不计入完成率 */
import type { DayPlan, Session, Tag, Weekday } from './types'

export interface Progress {
  totalSets: number
  doneSets: number
  skippedSets: number
  /** 0..1 */
  ratio: number
  percent: number
  finished: boolean
  /** 全部组都完成（100%） */
  full: boolean
}

export function emptyProgress(): Progress {
  return { totalSets: 0, doneSets: 0, skippedSets: 0, ratio: 0, percent: 0, finished: false, full: false }
}

export function progressOfSession(session: Session | null | undefined): Progress {
  if (!session) return emptyProgress()
  const records = session.records
  const totalSets = records.length
  const doneSets = records.filter((r) => r.status === 'done').length
  const skippedSets = records.filter((r) => r.status === 'skipped').length
  const percent = totalSets === 0 ? 0 : Math.round((doneSets / totalSets) * 100)
  return {
    totalSets,
    doneSets,
    skippedSets,
    ratio: totalSets === 0 ? 0 : doneSets / totalSets,
    percent,
    finished: totalSets > 0 && doneSets + skippedSets === totalSets,
    full: totalSets > 0 && doneSets === totalSets,
  }
}

export function tagDistribution(day: DayPlan | undefined): Record<Tag, number> {
  const dist: Record<Tag, number> = { 热身: 0, 训练: 0, 拉伸: 0 }
  day?.exercises.forEach((e) => {
    dist[e.tag] = (dist[e.tag] || 0) + 1
  })
  return dist
}

export function totalSetsOfDay(day: DayPlan | undefined): number {
  return day?.exercises.reduce((sum, e) => sum + e.sets, 0) ?? 0
}

/**
 * 取某天最新一次训练（一周内多次训练同一天，进度取最新一次，见 8.3）。
 *
 * 单练（solo）不参与：只练了一个动作不该让当天显示 100%，
 * 日进度只认「整套训练」的会话。
 */
export function latestSessionFor(
  sessions: Session[],
  dayPlanId: string,
  weekKey: string,
): Session | undefined {
  return sessions
    .filter(
      (s) => s.dayPlanId === dayPlanId && s.weekKey === weekKey && s.status !== 'abandoned' && !s.solo,
    )
    .sort((a, b) => b.startedAt - a.startedAt)[0]
}

export function weekSessions(sessions: Session[], weekKey: string): Session[] {
  return sessions.filter((s) => s.weekKey === weekKey && s.status !== 'abandoned')
}

export function weekdayOfSession(s: Session): Weekday {
  return s.snapshot.weekday
}
