/**
 * 数据消毒 —— 从存储里读出来的东西一律不可信。
 * 缺字段、类型错、数组缺失都补成合法结构，宁可丢一点内容也不要白屏。
 */
import type {
  DayOff,
  DayPlan,
  Exercise,
  Metric,
  Plan,
  Session,
  SetRecord,
  Settings,
  Substitute,
  Tag,
  Weekday,
} from './types'
import { DEFAULT_PERSONALIZATION, DEFAULT_SETTINGS, TAGS } from './types'
import { uid } from './id'

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d)
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

const WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5, 6, 7]

function sanitizeSubstitute(raw: unknown): Substitute | null {
  if (!isObj(raw)) return null
  const name = str(raw.name).trim()
  if (!name) return null
  return {
    label: str(raw.label, '替换'),
    name,
    metric: (raw.metric === 'duration' ? 'duration' : 'reps') as Metric,
    value: Math.max(1, num(raw.value, 10)),
    unitLabel: str(raw.unitLabel, '次'),
    sets: Math.max(1, Math.round(num(raw.sets, 1))),
    restSec: Math.max(0, Math.round(num(raw.restSec, 60))),
    perSide: raw.perSide === true,
    rawText: str(raw.rawText, name),
  }
}

function sanitizeExercise(raw: unknown, order: number): Exercise | null {
  if (!isObj(raw)) return null
  const name = str(raw.name).trim()
  if (!name) return null
  const metric: Metric = raw.metric === 'duration' ? 'duration' : 'reps'
  const tag: Tag = TAGS.includes(raw.tag as Tag) ? (raw.tag as Tag) : '训练'
  return {
    id: str(raw.id) || uid('ex'),
    order: num(raw.order, order),
    name,
    tag,
    rawScheme: str(raw.rawScheme, `${num(raw.value, 10)}${metric === 'duration' ? '秒' : '次'}×${num(raw.sets, 1)}组`),
    metric,
    value: Math.max(1, num(raw.value, 10)),
    unitLabel: str(raw.unitLabel, metric === 'duration' ? '秒' : '次'),
    sets: Math.max(1, Math.round(num(raw.sets, 1))),
    perSide: raw.perSide === true,
    restSec: Math.max(0, Math.round(num(raw.restSec, 60))),
    restSecRaw: str(raw.restSecRaw),
    restNeedsConfirm: raw.restNeedsConfirm === true,
    leadInSec: clamp(Math.round(num(raw.leadInSec, 3)), 0, 10),
    cues: str(raw.cues),
    substitutes: Array.isArray(raw.substitutes)
      ? raw.substitutes.map(sanitizeSubstitute).filter((s): s is Substitute => !!s)
      : [],
    needsConfirm: Array.isArray(raw.needsConfirm) ? raw.needsConfirm.filter((x: unknown) => typeof x === 'string') : [],
  }
}

function sanitizeDay(raw: unknown, weekday: Weekday): DayPlan {
  const obj = isObj(raw) ? raw : {}
  const rawExercises = Array.isArray(obj.exercises) ? obj.exercises : []
  const exercises = rawExercises
    .map((e: unknown, i: number) => sanitizeExercise(e, i))
    .filter((e): e is Exercise => !!e)
  return {
    id: str(obj.id) || uid('day'),
    weekday,
    // 存过 isRestDay 标记就以它为准（休息日也可以有动作，只是选填）；
    // 老数据没有这个字段，沿用旧语义：没有动作就算休息日
    isRestDay: typeof obj.isRestDay === 'boolean' ? obj.isRestDay : exercises.length === 0,
    title: str(obj.title).trim() || (exercises.length ? `周${weekday}` : '休息日'),
    exercises,
  }
}

export function sanitizePlan(raw: unknown): Plan | null {
  if (!isObj(raw)) return null
  const rawDays = Array.isArray(raw.days) ? raw.days : []
  // 永远补齐 7 天，缺的当休息日
  const days = WEEKDAYS.map((w) => {
    const found = rawDays.find((d: unknown) => isObj(d) && Number(d.weekday) === w)
    return sanitizeDay(found, w)
  })
  return {
    id: str(raw.id) || uid('plan'),
    name: str(raw.name).trim() || '未命名方案',
    sourceType: raw.sourceType === 'excel' || raw.sourceType === 'markdown' ? raw.sourceType : 'manual',
    importedAt: num(raw.importedAt, Date.now()),
    isActive: true,
    days,
    // 老方案没有这个字段 → 保持 undefined，读取时按顺序训练处理
    ...(raw.trainMode === 'circuit' ? { trainMode: 'circuit' as const } : {}),
  }
}

/** 「今天临时休息」记录：字段缺失或类型不对的整条丢掉 */
export function sanitizeDayOff(raw: unknown): DayOff | null {
  if (!isObj(raw)) return null
  const dayPlanId = str(raw.dayPlanId)
  const weekKey = str(raw.weekKey)
  if (!dayPlanId || !weekKey) return null
  return {
    id: str(raw.id) || uid('off'),
    dayPlanId,
    weekKey,
    at: num(raw.at, Date.now()),
  }
}

function sanitizeRecord(raw: unknown, sessionId: string, i: number): SetRecord | null {
  if (!isObj(raw)) return null
  const status = raw.status === 'done' || raw.status === 'skipped' ? raw.status : 'pending'
  return {
    id: str(raw.id) || `${sessionId}-r${i}`,
    sessionId,
    exerciseId: str(raw.exerciseId),
    setIndex: Math.max(0, Math.round(num(raw.setIndex, i))),
    status,
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : null,
    completedAt: typeof raw.completedAt === 'number' ? raw.completedAt : null,
    plannedDurationSec: typeof raw.plannedDurationSec === 'number' ? raw.plannedDurationSec : null,
    extraSec: Math.max(0, num(raw.extraSec, 0)),
    usedSubstitute: typeof raw.usedSubstitute === 'string' ? raw.usedSubstitute : null,
  }
}

export function sanitizeSession(raw: unknown): Session | null {
  if (!isObj(raw)) return null
  const snap = isObj(raw.snapshot) ? raw.snapshot : null
  const weekday = snap ? Number(snap.weekday) : NaN
  // 没有快照就无法在 UI 上定位，直接丢弃
  if (!snap || !WEEKDAYS.includes(weekday as Weekday)) return null

  const id = str(raw.id) || uid('sess')
  const exercises = Array.isArray(snap.exercises) ? snap.exercises : []
  return {
    id,
    planId: str(raw.planId),
    dayPlanId: str(raw.dayPlanId),
    weekKey: str(raw.weekKey),
    startedAt: num(raw.startedAt, Date.now()),
    endedAt: typeof raw.endedAt === 'number' ? raw.endedAt : null,
    stretchRemindAt: typeof raw.stretchRemindAt === 'number' ? raw.stretchRemindAt : null,
    status: raw.status === 'finished' || raw.status === 'abandoned' ? raw.status : 'active',
    transitionRestSec: Math.max(0, num(raw.transitionRestSec, 60)),
    snapshot: {
      planId: str(snap.planId),
      planName: str(snap.planName, '未知方案'),
      dayTitle: str(snap.dayTitle, '训练'),
      weekday: weekday as Weekday,
      ...(snap.mode === 'circuit' ? { mode: 'circuit' as const } : {}),
      exercises: exercises.map((e: any) => ({
        exerciseId: str(e?.exerciseId),
        name: str(e?.name, '未命名动作'),
        tag: (TAGS.includes(e?.tag) ? e.tag : '训练') as Tag,
        metric: (e?.metric === 'duration' ? 'duration' : 'reps') as Metric,
        value: Math.max(1, num(e?.value, 10)),
        unitLabel: str(e?.unitLabel, '次'),
        sets: Math.max(1, num(e?.sets, 1)),
        restSec: Math.max(0, num(e?.restSec, 60)),
        leadInSec: clamp(Math.round(num(e?.leadInSec, 3)), 0, 10),
        perSide: e?.perSide === true,
        rawScheme: str(e?.rawScheme),
        cues: str(e?.cues),
        substitutes: Array.isArray(e?.substitutes)
          ? e.substitutes.map(sanitizeSubstitute).filter((s: Substitute | null): s is Substitute => !!s)
          : [],
      })),
    },
    records: Array.isArray(raw.records)
      ? raw.records.map((r: unknown, i: number) => sanitizeRecord(r, id, i)).filter((r): r is SetRecord => !!r)
      : [],
    runtime: null,
    ...(raw.solo === true ? { solo: true as const } : {}),
    ...(raw.custom === true ? { custom: true as const } : {}),
  }
}

export function sanitizeSettings(raw: unknown): Settings {
  const obj = isObj(raw) ? raw : {}
  const p = isObj(obj.personalization) ? obj.personalization : {}
  return {
    vibrateOnTimeUp: obj.vibrateOnTimeUp === true,
    transitionRestSec: [0, 30, 60, 90].includes(Number(obj.transitionRestSec))
      ? Number(obj.transitionRestSec)
      : DEFAULT_SETTINGS.transitionRestSec,
    leadInSec: [0, 3, 5].includes(Number(obj.leadInSec)) ? Number(obj.leadInSec) : DEFAULT_SETTINGS.leadInSec,
    soundOn: obj.soundOn === true,
    soundStyle: ['beep', 'wood', 'bell', 'digital', 'soft'].includes(obj.soundStyle)
      ? obj.soundStyle
      : DEFAULT_SETTINGS.soundStyle,
    soundVolume: clamp(Math.round(num(obj.soundVolume, 80)), 0, 100),
    ttsOn: obj.ttsOn !== false,
    ttsRate: clamp(num(obj.ttsRate, 1), 0.7, 1.3),
    ttsVolume: clamp(Math.round(num(obj.ttsVolume, 70)), 0, 100),
    ttsCountdown: obj.ttsCountdown !== false,
    ttsVoice: typeof obj.ttsVoice === 'string' ? obj.ttsVoice : '',
    // 迁移：v1.1.x 的默认值是 6 点，把「日界」也带偏了。
    // 用独立标记保证只跑一次，不受 settingsVersion 是否已存在影响。
    weekResetHour: clamp(
      Math.round(
        num(
          obj.resetHourMigrated === true ? obj.weekResetHour : obj.weekResetHour === 6 ? 0 : obj.weekResetHour,
          0,
        ),
      ),
      0,
      23,
    ),
    settingsVersion: 2,
    resetHourMigrated: true,
    keepAwakeOnTrain: obj.keepAwakeOnTrain === true,
    voiceControlOn: obj.voiceControlOn === true,
    keyControlOn: obj.keyControlOn === true,
    confirmSkipSwapOn: obj.confirmSkipSwapOn === true,
    personalization: {
      themeId: str(p.themeId, DEFAULT_PERSONALIZATION.themeId),
      accent: /^#[0-9a-fA-F]{3,8}$/.test(str(p.accent)) ? str(p.accent) : DEFAULT_PERSONALIZATION.accent,
      bgColor: /^#[0-9a-fA-F]{3,8}$/.test(str(p.bgColor)) ? str(p.bgColor) : DEFAULT_PERSONALIZATION.bgColor,
      bgOpacity: clamp(Math.round(num(p.bgOpacity, 35)), 0, 100),
      bgPosX: clamp(Math.round(num(p.bgPosX, 50)), 0, 100),
      bgPosY: clamp(Math.round(num(p.bgPosY, 50)), 0, 100),
      gifPosX: clamp(Math.round(num(p.gifPosX, 50)), 0, 100),
      gifPosY: clamp(Math.round(num(p.gifPosY, 50)), 0, 100),
      bgZoom: clamp(num(p.bgZoom, 1), 1, 3),
      gifZoom: clamp(num(p.gifZoom, 1), 1, 3),
      bgBlur: clamp(Math.round(num(p.bgBlur, 0)), 0, 24),
      surfaceOpacity: clamp(Math.round(num(p.surfaceOpacity, 100)), 0, 100),
      buttonOpacity: clamp(Math.round(num(p.buttonOpacity, 100)), 40, 100),
      gifMode: p.gifMode === true,
      gifOpacity: clamp(Math.round(num(p.gifOpacity, 100)), 30, 100),
      mutedBrightness: clamp(
        Math.round(num(p.mutedBrightness, DEFAULT_PERSONALIZATION.mutedBrightness)),
        0,
        100,
      ),
    },
  }
}
