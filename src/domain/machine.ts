/**
 * 训练流程状态机 —— 第 5 节
 *
 * 设计要点：
 * 1. 纯函数 reducer：所有时间都从参数 `now` 传入，绝不内部读时钟，方便单测。
 * 2. 三种倒计时各自独立创建（7.4.1）：leadInEndAt / timingEndAt / restEndAt。
 * 3. 准备阶段不占用动作时长：timingEndAt 在准备归零的那一刻才创建。
 * 4. 只信时间戳，不做 tick 累减（7.4）。
 */
import type { Metric, SessionSnapshot, SetRecord, SetStatus, Substitute, Tag } from './types'

export type Phase =
  | 'SET_READY'
  | 'SET_LEADIN'
  | 'SET_ACTIVE'
  | 'SET_TIMING'
  | 'SET_TIMEUP'
  | 'REST'
  | 'TRANSITION_REST'
  | 'REST_ALARM'
  | 'SESSION_DONE'

export interface RTExercise {
  exerciseId: string
  name: string
  tag: Tag
  metric: Metric
  value: number
  unitLabel: string
  sets: number
  restSec: number
  leadInSec: number
  perSide: boolean
  rawScheme: string
  cues: string
  substitutes: Substitute[]
  usedSubstitute: string | null
  setStatus: SetStatus[]
  setExtra: number[]
  setStartedAt: Array<number | null>
  setCompletedAt: Array<number | null>
  /** 原始计划值，用于「还原」替换 */
  origin: { name: string; metric: Metric; value: number; unitLabel: string; sets: number; restSec: number }
}

export interface TrainState {
  phase: Phase
  exercises: RTExercise[]
  exIndex: number
  setIndex: number
  startedAt: number
  endedAt: number | null
  leadInEndAt: number | null
  leadInGoAt: number | null
  timingEndAt: number | null
  timingTotalMs: number
  /** 暂停时刻；非 null 表示计时已暂停（v0.8） */
  timingPausedAt: number | null
  /** 暂停时冻结的剩余毫秒 */
  pausedRemainingMs: number
  timeUpAt: number | null
  restEndAt: number | null
  restTotalMs: number
  restKind: 'set' | 'transition' | null
  transitionRestSec: number
  vibrateOnTimeUp: boolean
  soundOn: boolean
  weekKey: string
}

export const LEADIN_GO_MS = 600
export const VIBRATE_SAFETY_MS = 60_000

export function createTrainState(
  snapshot: SessionSnapshot,
  opts: {
    weekKey: string
    transitionRestSec: number
    vibrateOnTimeUp: boolean
    soundOn: boolean
    startedAt?: number
    records?: SetRecord[]
  },
): TrainState {
  const exercises: RTExercise[] = snapshot.exercises.map((e) => {
    const status: SetStatus[] = Array.from({ length: Math.max(1, e.sets) }, () => 'pending')
    const extra = Array.from({ length: Math.max(1, e.sets) }, () => 0)
    const startedAt: Array<number | null> = Array.from({ length: Math.max(1, e.sets) }, () => null)
    const completedAt: Array<number | null> = Array.from({ length: Math.max(1, e.sets) }, () => null)
    if (opts.records) {
      opts.records
        .filter((r) => r.exerciseId === e.exerciseId)
        .forEach((r) => {
          if (r.setIndex < status.length) {
            status[r.setIndex] = r.status
            extra[r.setIndex] = r.extraSec
            startedAt[r.setIndex] = r.startedAt
            completedAt[r.setIndex] = r.completedAt
          }
        })
    }
    return {
      exerciseId: e.exerciseId,
      name: e.name,
      tag: e.tag,
      metric: e.metric,
      value: e.value,
      unitLabel: e.unitLabel,
      sets: Math.max(1, e.sets),
      restSec: e.restSec,
      leadInSec: e.leadInSec,
      perSide: e.perSide,
      rawScheme: e.rawScheme,
      cues: e.cues,
      substitutes: e.substitutes ?? [],
      usedSubstitute: null,
      setStatus: status,
      setExtra: extra,
      setStartedAt: startedAt,
      setCompletedAt: completedAt,
      origin: { name: e.name, metric: e.metric, value: e.value, unitLabel: e.unitLabel, sets: Math.max(1, e.sets), restSec: e.restSec },
    }
  })

  const first = firstPending(exercises)
  return {
    phase: first ? 'SET_READY' : 'SESSION_DONE',
    exercises,
    exIndex: first?.ex ?? 0,
    setIndex: first?.set ?? 0,
    startedAt: opts.startedAt ?? Date.now(),
    endedAt: first ? null : Date.now(),
    leadInEndAt: null,
    leadInGoAt: null,
    timingEndAt: null,
    timingTotalMs: 0,
    timingPausedAt: null,
    pausedRemainingMs: 0,
    timeUpAt: null,
    restEndAt: null,
    restTotalMs: 0,
    restKind: null,
    transitionRestSec: opts.transitionRestSec,
    vibrateOnTimeUp: opts.vibrateOnTimeUp,
    soundOn: opts.soundOn,
    weekKey: opts.weekKey,
  }
}

function firstPending(exercises: RTExercise[]): { ex: number; set: number } | null {
  for (let i = 0; i < exercises.length; i++) {
    const idx = exercises[i].setStatus.findIndex((s) => s === 'pending')
    if (idx >= 0) return { ex: i, set: idx }
  }
  return null
}

function pendingFrom(
  exercises: RTExercise[],
  fromEx: number,
  fromSet: number,
): { ex: number; set: number } | null {
  for (let i = fromEx; i < exercises.length; i++) {
    const start = i === fromEx ? fromSet : 0
    const st = exercises[i].setStatus
    for (let j = start; j < st.length; j++) {
      if (st[j] === 'pending') return { ex: i, set: j }
    }
  }
  return null
}

export function currentExercise(s: TrainState): RTExercise | undefined {
  return s.exercises[s.exIndex]
}

export function totalSets(s: TrainState): number {
  return s.exercises.reduce((n, e) => n + e.setStatus.length, 0)
}

export function doneSets(s: TrainState): number {
  return s.exercises.reduce((n, e) => n + e.setStatus.filter((x) => x === 'done').length, 0)
}

export function skippedSets(s: TrainState): number {
  return s.exercises.reduce((n, e) => n + e.setStatus.filter((x) => x === 'skipped').length, 0)
}

function clone(s: TrainState): TrainState {
  return {
    ...s,
    exercises: s.exercises.map((e) => ({
      ...e,
      setStatus: [...e.setStatus],
      setExtra: [...e.setExtra],
      setStartedAt: [...e.setStartedAt],
      setCompletedAt: [...e.setCompletedAt],
    })),
  }
}

/** 进入动作正式阶段：时长型创建 timingEndAt（此刻起算完整时长），次数型进 SET_ACTIVE */
function enterActive(s: TrainState, now: number): TrainState {
  const ex = s.exercises[s.exIndex]
  s.leadInEndAt = null
  s.leadInGoAt = null
  s.timingPausedAt = null
  s.pausedRemainingMs = 0
  if (ex.metric === 'duration') {
    s.phase = 'SET_TIMING'
    s.timingTotalMs = Math.max(1, ex.value) * 1000
    s.timingEndAt = now + s.timingTotalMs
    s.timeUpAt = null
  } else {
    s.phase = 'SET_ACTIVE'
    s.timingEndAt = null
    s.timingTotalMs = 0
  }
  return s
}

function goToNextPending(s: TrainState, now: number, fromEx: number, fromSet: number): TrainState {
  const next = pendingFrom(s.exercises, fromEx, fromSet)
  s.leadInEndAt = null
  s.leadInGoAt = null
  s.timingEndAt = null
  s.timingTotalMs = 0
  s.timingPausedAt = null
  s.pausedRemainingMs = 0
  s.timeUpAt = null
  s.restEndAt = null
  s.restTotalMs = 0
  s.restKind = null
  if (!next) {
    s.phase = 'SESSION_DONE'
    s.endedAt = now
    return s
  }
  s.exIndex = next.ex
  s.setIndex = next.set
  s.phase = 'SET_READY'
  return s
}

/** 本组结束后：同动作有下一组 → 组间休息；跨动作 → 过渡休息 */
function advanceAfterSet(s: TrainState, now: number): TrainState {
  const cur = s.exercises[s.exIndex]
  const next = pendingFrom(s.exercises, s.exIndex, s.setIndex + 1)
  if (!next) {
    s.phase = 'SESSION_DONE'
    s.endedAt = now
    s.leadInEndAt = null
    s.timingEndAt = null
    s.restEndAt = null
    return s
  }
  const sameExercise = next.ex === s.exIndex
  const restSec = sameExercise ? cur.restSec : s.transitionRestSec
  s.leadInEndAt = null
  s.leadInGoAt = null
  s.timingEndAt = null
  s.timingTotalMs = 0
  s.timingPausedAt = null
  s.pausedRemainingMs = 0
  s.timeUpAt = null
  if (restSec > 0) {
    s.phase = sameExercise ? 'REST' : 'TRANSITION_REST'
    s.restKind = sameExercise ? 'set' : 'transition'
    s.restTotalMs = restSec * 1000
    s.restEndAt = now + restSec * 1000
    s.exIndex = next.ex
    s.setIndex = next.set
  } else {
    s.exIndex = next.ex
    s.setIndex = next.set
    s.phase = 'SET_READY'
    s.restEndAt = null
    s.restTotalMs = 0
    s.restKind = null
  }
  return s
}

/* --------------------------------- actions --------------------------------- */

export function begin(s: TrainState, now: number): TrainState {
  if (s.phase !== 'SET_READY') return s
  const n = clone(s)
  const ex = n.exercises[n.exIndex]
  ex.setStartedAt[n.setIndex] = now
  if (ex.leadInSec > 0) {
    n.phase = 'SET_LEADIN'
    n.leadInEndAt = now + ex.leadInSec * 1000
    n.leadInGoAt = null
    return n
  }
  return enterActive(n, now)
}

export function cancelLeadIn(s: TrainState): TrainState {
  if (s.phase !== 'SET_LEADIN') return s
  const n = clone(s)
  n.phase = 'SET_READY'
  n.leadInEndAt = null
  n.leadInGoAt = null
  return n
}

export function tick(s: TrainState, now: number): TrainState {
  if (s.phase === 'SET_LEADIN' && s.leadInEndAt !== null) {
    if (now >= s.leadInEndAt + LEADIN_GO_MS) {
      // 准备归零后才创建动作计时起点（v0.7 核心规则）
      return enterActive(clone(s), now)
    }
    if (now >= s.leadInEndAt && s.leadInGoAt === null) {
      const n = clone(s)
      n.leadInGoAt = s.leadInEndAt
      return n
    }
    return s
  }
  if (s.phase === 'SET_TIMING' && s.timingEndAt !== null && now >= s.timingEndAt) {
    // 暂停中不判到点
    if (s.timingPausedAt !== null) return s
    const n = clone(s)
    n.phase = 'SET_TIMEUP'
    n.timeUpAt = now
    return n
  }
  if ((s.phase === 'REST' || s.phase === 'TRANSITION_REST') && s.restEndAt !== null && now >= s.restEndAt) {
    const n = clone(s)
    n.phase = 'REST_ALARM'
    return n
  }
  return s
}

export function completeSet(s: TrainState, now: number): TrainState {
  if (!['SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP'].includes(s.phase)) return s
  const n = clone(s)
  const ex = n.exercises[n.exIndex]
  ex.setStatus[n.setIndex] = 'done'
  ex.setCompletedAt[n.setIndex] = now
  if (ex.setStartedAt[n.setIndex] == null) ex.setStartedAt[n.setIndex] = now
  return advanceAfterSet(n, now)
}

export function skipSet(s: TrainState, now: number): TrainState {
  const allowed: Phase[] = ['SET_READY', 'SET_LEADIN', 'SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP']
  if (!allowed.includes(s.phase)) return s
  const n = clone(s)
  const ex = n.exercises[n.exIndex]
  ex.setStatus[n.setIndex] = 'skipped'
  ex.setCompletedAt[n.setIndex] = now
  // 跳过即放弃这一组，直接进下一组就绪态，不安排休息
  return goToNextPending(n, now, n.exIndex, n.setIndex + 1)
}

export function skipExercise(s: TrainState, now: number): TrainState {
  const allowed: Phase[] = ['SET_READY', 'SET_LEADIN', 'SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP']
  if (!allowed.includes(s.phase)) return s
  const n = clone(s)
  const ex = n.exercises[n.exIndex]
  ex.setStatus = ex.setStatus.map((st, i) => {
    if (st === 'pending' || (i === n.setIndex && st !== 'done')) {
      ex.setCompletedAt[i] = now
      return 'skipped'
    }
    return st
  })
  return goToNextPending(n, now, n.exIndex + 1, 0)
}

export function plus15(s: TrainState, now: number): TrainState {
  if (s.phase !== 'SET_TIMEUP') return s
  const n = clone(s)
  const ex = n.exercises[n.exIndex]
  ex.setExtra[n.setIndex] = (ex.setExtra[n.setIndex] || 0) + 15
  n.phase = 'SET_TIMING'
  n.timingTotalMs = 15_000
  n.timingEndAt = now + 15_000
  n.timingPausedAt = null
  n.pausedRemainingMs = 0
  n.timeUpAt = null
  return n
}

/** 暂停计时（v0.8）：冻结剩余时间，不再判到点 */
export function pauseTiming(s: TrainState, now: number): TrainState {
  if (s.phase !== 'SET_TIMING' || s.timingEndAt === null || s.timingPausedAt !== null) return s
  const n = clone(s)
  n.timingPausedAt = now
  n.pausedRemainingMs = Math.max(0, s.timingEndAt - now)
  return n
}

/** 继续计时：用冻结的剩余时间重建结束时间戳，暂停时长不计入 */
export function resumeTiming(s: TrainState, now: number): TrainState {
  if (s.phase !== 'SET_TIMING' || s.timingPausedAt === null) return s
  const n = clone(s)
  n.timingEndAt = now + s.pausedRemainingMs
  n.timingPausedAt = null
  n.pausedRemainingMs = 0
  return n
}

export function isTimingPaused(s: TrainState): boolean {
  return s.phase === 'SET_TIMING' && s.timingPausedAt !== null
}

/** 当前应显示的剩余毫秒（暂停时用冻结值） */
export function timingRemainingMs(s: TrainState, now: number): number {
  if (s.phase !== 'SET_TIMING') return 0
  if (s.timingPausedAt !== null) return s.pausedRemainingMs
  return remainingMs(s.timingEndAt, now)
}

export function adjustRest(s: TrainState, deltaSec: number, now: number): TrainState {
  if (s.phase !== 'REST' && s.phase !== 'TRANSITION_REST') return s
  const n = clone(s)
  const base = n.restEndAt ?? now
  n.restEndAt = base + deltaSec * 1000
  n.restTotalMs = Math.max(1000, n.restTotalMs + deltaSec * 1000)
  if (n.restEndAt <= now) n.phase = 'REST_ALARM'
  return n
}

export function skipRest(s: TrainState, now: number): TrainState {
  if (s.phase !== 'REST' && s.phase !== 'TRANSITION_REST') return s
  return goToNextPending(clone(s), now, s.exIndex, s.setIndex)
}

export function closeAlarm(s: TrainState, now: number): TrainState {
  if (s.phase !== 'REST_ALARM') return s
  return goToNextPending(clone(s), now, s.exIndex, s.setIndex)
}

/** 训练中切换替换动作：已完成组保留原记录，剩余组按替换动作执行（5.4） */
export function switchSubstitute(
  s: TrainState,
  label: string | null,
  now: number,
): { state: TrainState; message?: string } {
  if (!['SET_READY', 'SET_LEADIN', 'SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP'].includes(s.phase)) {
    return { state: s }
  }
  const n = clone(s)
  const ex = n.exercises[n.exIndex]
  const sub = label ? ex.substitutes.find((x) => x.label === label) : null
  const processed = ex.setStatus.filter((x) => x !== 'pending').length
  const before = ex.sets

  if (sub) {
    ex.name = sub.name
    ex.metric = sub.metric
    ex.value = sub.value
    ex.unitLabel = sub.unitLabel
    ex.sets = Math.max(processed, sub.sets)
    ex.restSec = sub.restSec
    ex.usedSubstitute = sub.label
  } else {
    ex.name = ex.origin.name
    ex.metric = ex.origin.metric
    ex.value = ex.origin.value
    ex.unitLabel = ex.origin.unitLabel
    ex.sets = Math.max(processed, ex.origin.sets)
    ex.restSec = ex.origin.restSec
    ex.usedSubstitute = null
  }

  while (ex.setStatus.length < ex.sets) {
    ex.setStatus.push('pending')
    ex.setExtra.push(0)
    ex.setStartedAt.push(null)
    ex.setCompletedAt.push(null)
  }
  if (ex.setStatus.length > ex.sets) {
    ex.setStatus.length = ex.sets
    ex.setExtra.length = ex.sets
    ex.setStartedAt.length = ex.sets
    ex.setCompletedAt.length = ex.sets
  }

  // 当前组被裁掉了 → 跳到下一个待办
  if (ex.setStatus[n.setIndex] !== 'pending') {
    const next = pendingFrom(n.exercises, n.exIndex, n.setIndex + 1)
    if (next) {
      n.exIndex = next.ex
      n.setIndex = next.set
      n.phase = 'SET_READY'
      n.leadInEndAt = null
      n.timingEndAt = null
      n.timeUpAt = null
    }
  } else if (n.phase === 'SET_TIMING' || n.phase === 'SET_TIMEUP' || n.phase === 'SET_ACTIVE' || n.phase === 'SET_LEADIN') {
    // 进行中切换 → 回到就绪态重新开始这一组
    n.phase = 'SET_READY'
    n.leadInEndAt = null
    n.leadInGoAt = null
    n.timingEndAt = null
    n.timingTotalMs = 0
    n.timeUpAt = null
  }

  const message =
    before !== ex.sets ? `组数 ${before}→${ex.sets}，进度将重算` : undefined
  return { state: n, message }
}

/* ------------------------------ 中断恢复（5.5） ------------------------------ */

export function restorePhase(s: TrainState, now: number): TrainState {
  switch (s.phase) {
    case 'SET_LEADIN':
      return { ...s, phase: 'SET_READY', leadInEndAt: null, leadInGoAt: null }
    case 'SET_TIMING':
      // 暂停中的计时保持暂停，剩余时间已冻结
      if (s.timingPausedAt !== null) return s
      if (s.timingEndAt !== null && now >= s.timingEndAt) {
        return { ...s, phase: 'SET_TIMEUP', timeUpAt: s.timingEndAt }
      }
      return s
    case 'REST':
    case 'TRANSITION_REST':
      if (s.restEndAt !== null && now >= s.restEndAt) return { ...s, phase: 'REST_ALARM' }
      return s
    default:
      return s
  }
}

/* --------------------------------- 导出记录 --------------------------------- */

export function toRecords(s: TrainState, sessionId: string): SetRecord[] {
  const out: SetRecord[] = []
  s.exercises.forEach((ex) => {
    ex.setStatus.forEach((st, i) => {
      out.push({
        id: `${sessionId}-${ex.exerciseId}-${i}`,
        sessionId,
        exerciseId: ex.exerciseId,
        setIndex: i,
        status: st,
        startedAt: ex.setStartedAt[i] ?? null,
        completedAt: ex.setCompletedAt[i] ?? null,
        plannedDurationSec: ex.metric === 'duration' ? ex.value : null,
        extraSec: ex.setExtra[i] || 0,
        usedSubstitute: ex.usedSubstitute,
      })
    })
  })
  return out
}

/** 剩余时间（毫秒），只从时间戳推导 */
export function remainingMs(endAt: number | null, now: number): number {
  if (endAt === null) return 0
  return Math.max(0, endAt - now)
}

export function formatClock(ms: number): string {
  const total = Math.ceil(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function formatMMSS(ms: number): string {
  return formatClock(ms)
}

/**
 * 退出训练页时，要不要保留已经排好的「到点通知」？
 *
 * 休息中退出 → 保留。用户退出去看视频/干别的，正是靠这条通知知道休息结束。
 *   之前无条件撤销，结果「休息 90 秒，最后只听到语音，通知没响」。
 * 其他阶段退出 → 撤掉。那是「本组到点」的提醒，人都不练了没意义。
 */
export function keepNotifyOnLeave(phase: Phase, finished: boolean): boolean {
  if (finished) return false
  return phase === 'REST' || phase === 'TRANSITION_REST'
}
