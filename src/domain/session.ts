/** 会话构建：训练开始时锁定 weekKey + 计划快照（决策四 / 3. 数据模型） */
import type { DayPlan, Exercise, Plan, Session, SessionSnapshot, SetRecord, Settings, Substitute } from './types'
import { buildScheme } from './scheme'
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

/** 按快照里的动作铺一遍待办组记录 */
function buildRecords(sessionId: string, exercises: SessionSnapshot['exercises']): SetRecord[] {
  return exercises.flatMap((e) =>
    Array.from({ length: Math.max(1, e.sets) }, (_, i) => ({
      id: `${sessionId}-${e.exerciseId}-${i}`,
      sessionId,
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
    records: buildRecords(id, snapshot.exercises),
    runtime: null,
  }
}

/**
 * 单练：只练这一个动作，跳过当天其余动作（也自然没有热身和拉伸）。
 *
 * 记 `solo: true` 的目的不是给训练页看的，而是让「当天进度」不被它带偏：
 * 练一个 5 组俯卧撑就显示今天 100% 显然不对，日进度仍按完整训练算。
 * dayPlanId 仍指向原计划日，历史里才能看出这是哪天练的。
 */
export function createSoloSession(
  plan: Plan,
  day: DayPlan,
  exercise: Exercise,
  settings: Settings,
  weekKey: string,
  now = Date.now(),
): Session {
  const id = uid('sess')
  const snapshot = buildSnapshot(plan, { ...day, title: exercise.name, isRestDay: false, exercises: [exercise] }, settings)
  // 只有一个动作，轮转和顺序完全等价；固定成顺序型，免得界面显示「第 1/5 圈」
  snapshot.mode = 'sequence'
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
    records: buildRecords(id, snapshot.exercises),
    runtime: null,
    solo: true,
  }
}

/**
 * 单练某个替换方案。
 *
 * 替换方案（居家/出门/办公室…）本质上就是另一个动作，同样值得单独练。
 * 这里把它摊成一个 Exercise 再走 createSoloSession：
 * 名字、量、组数、休息都取替换方案自己的，标签沿用原动作（保留颜色/分组）。
 * 要领留空 —— 原动作的要领对替换动作不适用，留着反而误导。
 */
export function createSubstituteSoloSession(
  plan: Plan,
  day: DayPlan,
  exercise: Exercise,
  sub: Substitute,
  settings: Settings,
  weekKey: string,
  now = Date.now(),
): Session {
  const asExercise: Exercise = {
    ...exercise,
    name: sub.name,
    metric: sub.metric,
    value: sub.value,
    unitLabel: sub.unitLabel,
    sets: Math.max(1, sub.sets),
    restSec: sub.restSec,
    /**
     * 侧别跟替换动作走，别写死 false ——
     * 「扶墙单腿RDL」这种替换方案单练时，原来不分左右，只有整组替换进去才分。
     */
    perSide: sub.perSide,
    rawScheme: buildScheme({
      metric: sub.metric,
      value: sub.value,
      unitLabel: sub.unitLabel,
      sets: Math.max(1, sub.sets),
      perSide: sub.perSide,
    }),
    cues: '',
    substitutes: [],
  }
  return createSoloSession(plan, day, asExercise, settings, weekKey, now)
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
