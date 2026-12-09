/** 会话构建：训练开始时锁定 weekKey + 计划快照（决策四 / 3. 数据模型） */
import type { DayPlan, Plan, Session, SessionSnapshot, SetRecord, Settings } from './types'
import { trainModeOf } from './types'
import { uid } from '../import/raw'

export function buildSnapshot(plan: Plan, day: DayPlan, settings: Settings): SessionSnapshot {
  return {
    planId: plan.id,
    planName: plan.name,
    dayTitle: day.title,
    weekday: day.weekday,
    mode: trainModeOf(plan),
    exercises: day.exercises.map((e) => ({
      exerciseId: e.id,
      name: e.name,
      tag: e.tag,
      metric: e.metric,
      value: e.value,
      unitLabel: e.unitLabel,
      sets: e.sets,
      restSec: e.restSec,
      leadInSec: settings.leadInSec,
      perSide: e.perSide,
      rawScheme: e.rawScheme,
      cues: e.cues,
      substitutes: e.substitutes,
    })),
  }
}

export function createSession(
  plan: Plan,
  day: DayPlan,
  settings: Settings,
  weekKey: string,
  now = Date.now(),
): Session {
  const id = uid('sess')
  const snapshot = buildSnapshot(plan, day, settings)
  const records = snapshot.exercises.flatMap((e) =>
    Array.from({ length: Math.max(1, e.sets) }, (_, i) => ({
      id: `${id}-${e.exerciseId}-${i}`,
      sessionId: id,
      exerciseId: e.exerciseId,
      setIndex: i,
      status: 'pending' as const,
      startedAt: null,
      completedAt: null,
      plannedDurationSec: e.metric === 'duration' ? e.value : null,
      extraSec: 0,
      usedSubstitute: null,
    })),
  )
  return {
    id,
    planId: plan.id,
    dayPlanId: day.id,
    weekKey,
    startedAt: now,
    endedAt: null,
    status: 'active',
    transitionRestSec: settings.transitionRestSec,
    snapshot,
    records,
    runtime: null,
  }
}

export function sessionDurationMin(session: Session): number {
  const end = session.endedAt ?? Date.now()
  // 起点用「第一组真正开始」的时刻：只点选了某天、迟迟没开练的话，
  // 拿 session.startedAt 会把干等的时间也算进训练时长
  const begun = begunAt(session)
  return Math.max(1, Math.round((end - (begun ?? session.startedAt)) / 60000))
}

/** 第一组真正开始的时刻；没点过【开始】就是 null */
export function begunAt(session: Session): number | null {
  return earliestStart(session.records)
}

/** 一组记录里最早的开始时间 */
export function earliestStart(records: SetRecord[]): number | null {
  let min: number | null = null
  for (const r of records) {
    if (r.startedAt == null) continue
    if (min == null || r.startedAt < min) min = r.startedAt
  }
  return min
}

/**
 * 是否真的开练过。
 * `begin()` 是唯一写 record.startedAt 的地方，所以「有任一组开始过」精确等于
 * 「点过【开始】」；老数据也天然满足，不需要额外字段或迁移。
 */
export function hasBegun(session: Session): boolean {
  return session.records.some((r) => r.startedAt != null)
}

/**
 * 是否处于「训练中」。
 * 只是选中了某天、还没点【开始】的会话不算——它不该显示「进行中」，
 * 也不该拦住用户去练别的天。
 */
export function isTrainingNow(session: Session): boolean {
  return session.status === 'active' && hasBegun(session)
}
