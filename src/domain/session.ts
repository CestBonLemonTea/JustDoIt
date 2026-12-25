/** 会话构建：训练开始时锁定 weekKey + 计划快照（决策四 / 3. 数据模型） */
import type {
  DayPlan,
  Exercise,
  Metric,
  Plan,
  Session,
  SessionSnapshot,
  SetRecord,
  Settings,
  Substitute,
  Tag,
  Weekday,
} from './types'
import { TAGS, trainModeOf } from './types'
import { buildScheme } from './scheme'
import { trainingWeekdayOf } from './week'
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

/* ------------------------------ 自定义计时 ------------------------------ */

/** 自定义计时的输入：一个表外动作，量级和计划里的动作一致（组数 × 次数/时长 × 每侧 + 组间休息） */
export interface CustomExerciseInput {
  name: string
  tag: Tag
  metric: Metric
  value: number
  sets: number
  perSide: boolean
  restSec: number
}

const clampNum = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(Number.isFinite(v) ? v : min)))

/**
 * 把表单 / 草稿里的输入收敛到合法范围。
 * 名称留空时给一个兜底名，避免训练页标题空白。
 */
export function normalizeCustomInput(input: CustomExerciseInput): CustomExerciseInput {
  const metric: Metric = input.metric === 'duration' ? 'duration' : 'reps'
  return {
    name: (input.name || '').trim() || '自定义动作',
    tag: TAGS.includes(input.tag) ? input.tag : '训练',
    metric,
    value: clampNum(input.value, 1, metric === 'duration' ? 3600 : 999),
    sets: clampNum(input.sets, 1, 99),
    perSide: input.perSide === true,
    restSec: clampNum(input.restSec, 0, 600),
  }
}

/**
 * 自定义计时会话。
 *
 * 复用整套训练流程（状态机、语音、通知、历史），只是快照里只有一个表外动作：
 * - `solo: true` 让它不参与当天计划进度（和单练同一口径）；
 * - `custom: true` 让今日页 / 历史页能认出它，不占用任何方案日；
 * - `planId` 用固定值 'custom'，`dayPlanId` 每条会话唯一，互不干扰。
 */
export function createCustomSession(
  rawInput: CustomExerciseInput,
  settings: Settings,
  weekKey: string,
  now = Date.now(),
): Session {
  const input = normalizeCustomInput(rawInput)
  const id = uid('sess')
  const unitLabel = input.metric === 'duration' ? '秒' : '次'
  const rawScheme = buildScheme({
    metric: input.metric,
    value: input.value,
    unitLabel,
    sets: input.sets,
    perSide: input.perSide,
  })
  const snapshot: SessionSnapshot = {
    planId: 'custom',
    planName: '自定义计时',
    dayTitle: input.name,
    weekday: trainingWeekdayOf(new Date(now), settings.weekResetHour) as Weekday,
    mode: 'sequence',
    exercises: [
      {
        exerciseId: uid('ex'),
        name: input.name,
        tag: input.tag,
        metric: input.metric,
        value: input.value,
        unitLabel,
        sets: input.sets,
        restSec: input.restSec,
        leadInSec: settings.leadInSec,
        perSide: input.perSide,
        rawScheme,
        cues: '',
        substitutes: [],
      },
    ],
  }
  return {
    id,
    planId: 'custom',
    dayPlanId: `custom-${id}`,
    weekKey,
    startedAt: now,
    endedAt: null,
    status: 'active',
    transitionRestSec: settings.transitionRestSec,
    snapshot,
    records: buildRecords(id, snapshot.exercises),
    runtime: null,
    solo: true,
    custom: true,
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
