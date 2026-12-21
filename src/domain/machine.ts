/**
 * 训练流程状态机 —— 第 5 节
 *
 * 设计要点：
 * 1. 纯函数 reducer：所有时间都从参数 `now` 传入，绝不内部读时钟，方便单测。
 * 2. 三种倒计时各自独立创建（7.4.1）：leadInEndAt / timingEndAt / restEndAt。
 * 3. 准备阶段不占用动作时长：timingEndAt 在准备归零的那一刻才创建。
 * 4. 只信时间戳，不做 tick 累减（7.4）。
 */
import type { Metric, SessionSnapshot, SetRecord, SetStatus, Substitute, Tag, TrainMode } from './types'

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
  origin: {
    name: string
    metric: Metric
    value: number
    unitLabel: string
    sets: number
    restSec: number
    perSide: boolean
  }
}

export interface TrainState {
  phase: Phase
  /** 训练模式：顺序型一个动作做完全部组，轮转型每个动作做 1 组就换下一个 */
  mode: TrainMode
  exercises: RTExercise[]
  exIndex: number
  setIndex: number
  /**
   * 每侧动作做到哪一侧：0 = 左侧，1 = 右侧。
   * 一组 = 左侧 + 右侧，只有右侧做完才算这组完成（进度仍按组算，不会翻倍）。
   */
  side: 0 | 1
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

/**
 * 热身段 / 拉伸段内部，动作之间的切换休息固定 15 秒。
 *
 * 热身和拉伸本来就是连贯的一串动作，中间不需要按「切换动作间隔」歇那么久；
 * 但「最后一个热身 → 训练」「最后一个训练 → 拉伸」这两个跨段切换仍按设置来。
 */
export const INTRA_SEGMENT_GAP_SEC = 15

export function createTrainState(
  snapshot: SessionSnapshot,
  opts: {
    weekKey: string
    transitionRestSec: number
    vibrateOnTimeUp: boolean
    soundOn: boolean
    startedAt?: number
    records?: SetRecord[]
    mode?: TrainMode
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
      origin: {
        name: e.name,
        metric: e.metric,
        value: e.value,
        unitLabel: e.unitLabel,
        sets: Math.max(1, e.sets),
        restSec: e.restSec,
        perSide: e.perSide,
      },
    }
  })

  const mode: TrainMode = opts.mode ?? snapshot.mode ?? 'sequence'
  const first = pendingFrom(mode, exercises, 0, 0)
  return {
    phase: first ? 'SET_READY' : 'SESSION_DONE',
    mode,
    exercises,
    exIndex: first?.ex ?? 0,
    setIndex: first?.set ?? 0,
    side: 0,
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

/** 所有动作里最多的组数；轮转模式下它就等于总圈数 */
function maxSetsOf(exercises: RTExercise[]): number {
  return exercises.reduce((m, e) => Math.max(m, e.setStatus.length), 0)
}

/**
 * 某个坐标在训练顺序里的「下一个位置」，不考虑那一组是否已完成。
 * - 顺序型：同一个动作往下一组走，走完再换下一个动作
 * - 轮转型：往下一个动作走，走到队尾就进下一圈的第 1 个动作
 *
 * 这里只负责「往哪走」，具体落到哪一组由 pendingFrom 找。
 */
function successorOf(
  mode: TrainMode,
  exercises: RTExercise[],
  ex: number,
  set: number,
): { ex: number; set: number } {
  if (mode === 'circuit' && exercises.length > 0) {
    if (ex + 1 < exercises.length) return { ex: ex + 1, set }
    return { ex: 0, set: set + 1 }
  }
  return { ex, set: set + 1 }
}

/**
 * 从 (fromEx, fromSet) 起找第一个待办的组。
 * - 顺序型：动作优先（把一个动作的剩余组走完再换下一个）
 * - 轮转型：圈优先（先把这一圈剩下的动作走完，再进下一圈）
 */
function pendingFrom(
  mode: TrainMode,
  exercises: RTExercise[],
  fromEx: number,
  fromSet: number,
): { ex: number; set: number } | null {
  if (mode === 'circuit') {
    const n = exercises.length
    if (n === 0) return null
    const maxSets = maxSetsOf(exercises)
    // 按「圈 → 动作」升序扫，第一个命中的就是顺序上的下一个
    for (let set = Math.max(0, fromSet); set < maxSets; set++) {
      for (let ex = 0; ex < n; ex++) {
        if (set === fromSet && ex < fromEx) continue
        const st = exercises[ex].setStatus
        if (set < st.length && st[set] === 'pending') return { ex, set }
      }
    }
    return null
  }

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

export interface TagProgress {
  tag: Tag
  total: number
  done: number
  skipped: number
}

/**
 * 按标签（热身 / 训练 / 拉伸）汇总组进度，只返回本次训练里实际出现的标签。
 *
 * 训练页顶部要分段展示，不能把热身、训练、拉伸混成一个分母 ——
 * 3 分钟的热身和一组力竭深蹲权重一样，数字涨得莫名其妙。
 */
export function tagProgress(s: TrainState): TagProgress[] {
  const order: Tag[] = ['热身', '训练', '拉伸']
  const map = new Map<Tag, TagProgress>()
  for (const e of s.exercises) {
    const p = map.get(e.tag) ?? { tag: e.tag, total: 0, done: 0, skipped: 0 }
    p.total += e.setStatus.length
    p.done += e.setStatus.filter((x) => x === 'done').length
    p.skipped += e.setStatus.filter((x) => x === 'skipped').length
    map.set(e.tag, p)
  }
  return order.filter((t) => map.has(t)).map((t) => map.get(t)!)
}

/** 轮转模式下的总圈数 = 各动作组数的最大值（组数最多的动作练完，圈就走完了） */
export function totalCycles(s: TrainState): number {
  return maxSetsOf(s.exercises)
}

/**
 * 当前第几圈（1 起）。
 * 轮转顺序里同一个 set 下标就属于同一圈，所以 setIndex 直接就是圈号 - 1。
 */
export function currentCycle(s: TrainState): number {
  const total = totalCycles(s)
  if (total <= 0) return 1
  return Math.min(s.setIndex + 1, total)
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
  const next = pendingFrom(s.mode, s.exercises, fromEx, fromSet)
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
  // 新的一组从左侧开始
  s.side = 0
  s.phase = 'SET_READY'
  return s
}

/** 本组结束后：同动作有下一组 → 组间休息；跨动作 → 过渡休息 */
function advanceAfterSet(s: TrainState, now: number): TrainState {
  const cur = s.exercises[s.exIndex]
  const succ = successorOf(s.mode, s.exercises, s.exIndex, s.setIndex)
  const next = pendingFrom(s.mode, s.exercises, succ.ex, succ.set)
  if (!next) {
    s.phase = 'SESSION_DONE'
    s.endedAt = now
    s.leadInEndAt = null
    s.timingEndAt = null
    s.restEndAt = null
    return s
  }
  const sameExercise = next.ex === s.exIndex
  /**
   * 休息归属：
   * - 顺序型：同动作的下一组用该动作的休息；换动作时用「该动作休息」与「过渡休息」的较大值
   * - 轮转型：圈内换站用刚做完这个动作自己的休息（站间短休），跨圈同理取较大值
   *
   * 早先是「换动作就直接用过渡休息」，于是俯卧撑组间 90s、做完最后一组却只休 60s ——
   * 刚做完一组力竭的训练，恢复时间不该因为「要换动作了」反而变短。
   * 过渡休息的定位改成「换动作时的最短休息」：只会加长，不会缩短。
   */
  // 新的一组永远从左侧开始（advanceAfterSet 直接改索引，不走 goToNextPending）
  s.side = 0
  const crossedCycle = s.mode === 'circuit' && next.set > s.setIndex
  const isTransition = s.mode === 'circuit' ? crossedCycle : !sameExercise
  /**
   * 顺序模式下，热身段内部（热身→热身）和拉伸段内部（拉伸→拉伸）的切换写死 15 秒；
   * 跨段切换（最后一个热身→训练、最后一个训练→拉伸）仍按过渡休息规则来。
   * 轮转模式每圈都会打散，不套用这条。
   */
  const nextEx = s.exercises[next.ex]
  const intraSegment =
    s.mode !== 'circuit' &&
    !sameExercise &&
    nextEx?.tag === cur.tag &&
    (cur.tag === '热身' || cur.tag === '拉伸')
  const restSec = intraSegment
    ? INTRA_SEGMENT_GAP_SEC
    : isTransition
      ? Math.max(cur.restSec, s.transitionRestSec)
      : cur.restSec
  s.leadInEndAt = null
  s.leadInGoAt = null
  s.timingEndAt = null
  s.timingTotalMs = 0
  s.timingPausedAt = null
  s.pausedRemainingMs = 0
  s.timeUpAt = null
  if (restSec > 0) {
    s.phase = isTransition ? 'TRANSITION_REST' : 'REST'
    s.restKind = isTransition ? 'transition' : 'set'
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
  /**
   * 只记「这一组第一次动起来」的时刻。
   * 每侧动作换边后会再 begin 一次，若覆盖就会把整组时长算成只剩右侧那一半。
   */
  if (ex.setStartedAt[n.setIndex] == null) ex.setStartedAt[n.setIndex] = now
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
  /**
   * 每侧动作到点后**不自动换边**。
   *
   * 用户明确要的流程是：左侧 30s → 时间到 → 自己点「完成」→ 右侧自动 3-2-1。
   * 自动换边会抢在用户确认之前就把计时重置，等于替他按了完成。
   */
  return s
}

/**
 * 换到另一侧（左侧 → 右侧）。
 *
 * 只在「每侧动作 + 当前还在左侧」时有效，其余情况原样返回，
 * 所以调用方不需要自己判断，直接绑到按钮上就行。
 */
export function switchSide(s: TrainState, now: number): TrainState {
  const ex = s.exercises[s.exIndex]
  if (!ex?.perSide || s.side === 1) return s
  const allowed: Phase[] = ['SET_READY', 'SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP']
  if (!allowed.includes(s.phase)) return s

  const n = clone(s)
  n.side = 1
  n.phase = 'SET_READY'
  n.leadInEndAt = null
  n.leadInGoAt = null
  n.timingEndAt = null
  n.timingTotalMs = 0
  n.timingPausedAt = null
  n.pausedRemainingMs = 0
  n.timeUpAt = null
  return n
}

/**
 * 换边并直接进入下一侧的准备倒计时。
 *
 * 换边这件事本身已经表达了「接着做另一侧」的意图，再让用户点一次「开始」
 * 就是纯多余的一步。左侧做完 → 右侧 3-2-1 自动起跑。
 */
export function switchSideAndBegin(s: TrainState, now: number): TrainState {
  const next = switchSide(s, now)
  return next === s ? s : begin(next, now)
}

export function completeSet(s: TrainState, now: number): TrainState {
  if (!['SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP'].includes(s.phase)) return s
  const n = clone(s)
  const ex = n.exercises[n.exIndex]
  /**
   * 每侧动作：左侧做完只算「这一侧完成」，整组还没结束 ——
   * 不写 done、不推进坐标，直接换到右侧并起跑准备倒计时。
   * 这样「每侧 3 组」仍然是 3 组，不会变成 6 组。
   */
  if (ex.perSide && n.side === 0) return switchSideAndBegin(n, now)
  ex.setStatus[n.setIndex] = 'done'
  ex.setCompletedAt[n.setIndex] = now
  if (ex.setStartedAt[n.setIndex] == null) ex.setStartedAt[n.setIndex] = now
  return advanceAfterSet(n, now)
}

/**
 * 跳过之后正好走到「训练段收尾 → 拉伸」这一步吗？
 *
 * 正常做完最后一组会进过渡休息，那里有「训练部分完成，可以先歇会儿再拉伸」的提示；
 * 而跳过最后一组 / 整个动作时原来直接跳到拉伸的就绪态，这个出口就没了 ——
 * 用户会以为「跳过了就不该休息」，其实是少了一个明确的提示和入口。
 *
 * 轮转模式每圈都会经过拉伸，不适用这套「收尾」语义，直接排除。
 */
function skipLandsOnStretch(s: TrainState): boolean {
  if (s.mode === 'circuit') return false
  if (s.exercises[s.exIndex]?.tag !== '训练') return false
  const succ = successorOf(s.mode, s.exercises, s.exIndex, s.setIndex)
  const next = pendingFrom(s.mode, s.exercises, succ.ex, succ.set)
  if (!next || next.ex === s.exIndex) return false
  return s.exercises[next.ex]?.tag === '拉伸'
}

export function skipSet(s: TrainState, now: number): TrainState {
  const allowed: Phase[] = ['SET_READY', 'SET_LEADIN', 'SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP']
  if (!allowed.includes(s.phase)) return s
  const n = clone(s)
  const ex = n.exercises[n.exIndex]
  ex.setStatus[n.setIndex] = 'skipped'
  ex.setCompletedAt[n.setIndex] = now
  // 训练段收尾那一下，按正常「动作结束」走，把过渡休息和拉伸提示留给用户
  if (skipLandsOnStretch(n)) return advanceAfterSet(n, now)
  // 其余情况跳过即放弃这一组，直接进下一组就绪态，不安排休息
  const succ = successorOf(n.mode, n.exercises, n.exIndex, n.setIndex)
  return goToNextPending(n, now, succ.ex, succ.set)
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
  // 同上：跳过整个训练动作、下一步就是拉伸时，别把收尾提示一起跳过
  if (skipLandsOnStretch(n)) return advanceAfterSet(n, now)
  const succ = successorOf(n.mode, n.exercises, n.exIndex, n.setIndex)
  return goToNextPending(n, now, succ.ex, succ.set)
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
    /**
     * 侧别跟着替换动作走。
     * 原来漏了这一句：把「侧平板支撑（每侧）」换成平板支撑后，
     * 界面还分左右、还要换边，等于白做两遍。
     */
    ex.perSide = sub.perSide
    ex.usedSubstitute = sub.label
  } else {
    ex.name = ex.origin.name
    ex.metric = ex.origin.metric
    ex.value = ex.origin.value
    ex.unitLabel = ex.origin.unitLabel
    ex.sets = Math.max(processed, ex.origin.sets)
    ex.restSec = ex.origin.restSec
    ex.perSide = ex.origin.perSide
    ex.usedSubstitute = null
  }

  /**
   * 换到不分侧的动作时，若当前停在「右侧」，要退回左侧。
   * 否则界面上会留下一个不存在的「右侧」，换边按钮也没了，只能一直卡在右边。
   */
  if (!ex.perSide) n.side = 0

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
    const succ = successorOf(n.mode, n.exercises, n.exIndex, n.setIndex)
    const next = pendingFrom(n.mode, n.exercises, succ.ex, succ.set)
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
 * 用户显式选了「不提醒」（silent）→ 一律撤掉。这是他的明示选择，
 *   不能被「休息中退出仍提醒」的默认策略覆盖，否则点了不提醒还会响。
 */
export function keepNotifyOnLeave(phase: Phase, finished: boolean, silent = false): boolean {
  if (finished) return false
  if (silent) return false
  return phase === 'REST' || phase === 'TRANSITION_REST'
}
