import { uid } from './id'
import type { SoundStyle } from '../platform/sound'

/**
 * 领域模型 —— 与规划方案 v0.7 第 3 节一一对应。
 * 纯类型 + 纯函数，不依赖任何 UI / 存储实现，方便单测与将来复用。
 */

export type Tag = '热身' | '训练' | '拉伸'
export type Metric = 'reps' | 'duration'
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7
export type SourceType = 'excel' | 'markdown' | 'manual'
export type SetStatus = 'pending' | 'done' | 'skipped'

/**
 * 训练模式（v1.12）
 * - sequence：顺序训练。一个动作把自己的组数全做完，再换下一个（原有行为）
 * - circuit：轮转训练。每个动作做 1 组就换下一个，全部动作轮完算 1 圈，
 *   圈数 = 各动作组数的最大值。总量不变，只是把顺序打散。
 */
export type TrainMode = 'sequence' | 'circuit'

export const TRAIN_MODES: Array<{ value: TrainMode; label: string; desc: string }> = [
  { value: 'sequence', label: '顺序训练', desc: '一个动作做完所有组，再换下一个' },
  { value: 'circuit', label: '轮转训练', desc: '每个动作做 1 组就换下一个，轮完一圈再从头' },
]

/** 老数据没有这个字段，一律当顺序训练 */
export function trainModeOf(plan?: Plan | null): TrainMode {
  return plan?.trainMode === 'circuit' ? 'circuit' : 'sequence'
}


export const TAGS: Tag[] = ['热身', '训练', '拉伸']

export const TAG_META: Record<Tag, { color: string; bg: string; emoji: string }> = {
  热身: { color: '#ffc53d', bg: 'rgba(255,197,61,.12)', emoji: '🔥' },
  训练: { color: '#ff8a3d', bg: 'rgba(255,138,61,.12)', emoji: '💪' },
  拉伸: { color: '#4ade80', bg: 'rgba(74,222,128,.12)', emoji: '🧘' },
}

export const WEEKDAY_LABEL: Record<Weekday, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
}

export interface Substitute {
  label: string
  name: string
  metric: Metric
  value: number
  unitLabel: string
  sets: number
  restSec: number
  /** 这个替换动作是否分左右侧（原动作分侧、替换成平板支撑这种就该是 false） */
  perSide: boolean
  rawText: string
}

export interface Exercise {
  id: string
  order: number
  name: string
  tag: Tag
  /** 原文，永久保留，UI 优先显示 */
  rawScheme: string
  metric: Metric
  value: number
  unitLabel: string
  sets: number
  perSide: boolean
  restSec: number
  restSecRaw: string
  restNeedsConfirm: boolean
  leadInSec: number
  cues: string
  substitutes: Substitute[]
  /** 需要用户确认的字段名（导入预览里标红） */
  needsConfirm: string[]
}

export interface DayPlan {
  id: string
  weekday: Weekday
  isRestDay: boolean
  title: string
  exercises: Exercise[]
}

/** 一天的状态：休息日 / 训练日但没排动作 / 正常训练日 */
export type DayStatus = 'rest' | 'train-empty' | 'train'

/**
 * 周计划、今日页、自选锻炼日列表都从这里取状态，避免三处各写一套判断。
 * 只有 isRestDay 能决定「是不是休息日」，动作数量只影响是不是空的。
 */
export function dayStatus(day?: DayPlan | null): DayStatus {
  if (!day || day.isRestDay) return 'rest'
  return day.exercises.length === 0 ? 'train-empty' : 'train'
}

export interface Plan {
  id: string
  name: string
  sourceType: SourceType
  importedAt: number
  isActive: boolean
  days: DayPlan[]
  /** 训练模式，缺省为顺序训练（老数据没有这个字段） */
  trainMode?: TrainMode
}

/**
 * 「今天临时休息」记录：只影响当周这一天，不改方案本身。
 * 按 weekKey 存，下一周自动失效，不需要清理。
 */
export interface DayOff {
  id: string
  dayPlanId: string
  weekKey: string
  at: number
}

export interface Settings {
  /** 动作到点持续震动，默认关 */
  vibrateOnTimeUp: boolean
  /** 动作间过渡休息 0/30/60/90 */
  transitionRestSec: number
  /** 准备倒计时 0/3/5 */
  leadInSec: number
  /** 提示音，默认关 */
  soundOn: boolean
  /** 提示音风格 */
  soundStyle: SoundStyle
  /** 提示音音量 0-100 */
  soundVolume: number
  /** 语音播报：到点 / 休息结束 / 换动作时用 TTS 念出来 */
  ttsOn: boolean
  /** 播报语速 0.7–1.3，默认 1 */
  ttsRate: number
  /** 播报音量 0-100，默认 65（映射到 0.5–5.0 倍增益） */
  ttsVolume: number
  /** 最后 3 秒用语音报数（三、二、一） */
  ttsCountdown: boolean
  /** 选中的音色（系统引擎的 voiceURI），空字符串 = 引擎默认 */
  ttsVoice: string
  /**
   * 每日 / 每周的切换时刻（0–23 点整）。
   * 0 = 自然日（00:00 换天）；设成 6 表示凌晨 6 点前仍算前一天。
   */
  weekResetHour: number
  /** 设置结构版本，用于把旧默认值迁移掉 */
  settingsVersion?: number
  /** 日界迁移标记：一次性把老的 6 点默认值改成 0 */
  resetHourMigrated?: boolean
  /** 训练中保持屏幕常亮，默认关 */
  keepAwakeOnTrain: boolean
  /** 离线语音控制：训练中说「换边」「下一组」推进，默认关（需麦克风权限） */
  voiceControlOn: boolean
  /** 按键控制：训练中音量上 = 下一组，音量下 = 换边，默认关（无需权限） */
  keyControlOn: boolean
  /** 误触保护：训练中点「跳过本组」「换边」先弹二次确认，默认关（「跳过动作」本来就有确认） */
  confirmSkipSwapOn: boolean
  /** 个性化外观 */
  personalization: Personalization
}

/** 个性化：主题 / 底图 / 透明度 / 训练 GIF（v0.8 新增） */
export interface Personalization {
  /** 预设主题 id，custom 表示只用自定义主色 */
  themeId: string
  /** 主色 hex */
  accent: string
  /** 底色 hex */
  bgColor: string
  /** 背景底图不透明度 0-100 */
  bgOpacity: number
  /** 底图显示区域：0=左/上，100=右/下，50=居中 */
  bgPosX: number
  bgPosY: number
  /** GIF 显示区域 */
  gifPosX: number
  gifPosY: number
  /** 缩放倍数：1 = 铺满，最大 3 */
  bgZoom: number
  gifZoom: number
  /** 背景底图模糊 0-24px */
  bgBlur: number
  /** 卡片/面板不透明度 30-100 */
  surfaceOpacity: number
  /** 主按钮不透明度 40-100 */
  buttonOpacity: number
  /** 训练页启用 GIF 背景 */
  gifMode: boolean
  /** GIF 不透明度 30-100 */
  gifOpacity: number
  /**
   * 次要文字亮度 0-100（默认 50，0 = 原来的颜色）。
   * 底图较花时，把「当前方案」、日期范围、底部提示与链接、训练页「已完成 X 组」这类弱化小字
   * 统一调亮并加暗影，更容易看清。
   */
  mutedBrightness: number
}

export const DEFAULT_PERSONALIZATION: Personalization = {
  themeId: 'lava',
  accent: '#ff6a2b',
  bgColor: '#0b0b0d',
  bgOpacity: 35,
  bgPosX: 50,
  bgPosY: 50,
  gifPosX: 50,
  gifPosY: 50,
  bgZoom: 1,
  gifZoom: 1,
  bgBlur: 0,
  surfaceOpacity: 100,
  buttonOpacity: 100,
  gifMode: false,
  gifOpacity: 100,
  mutedBrightness: 50,
}

export const DEFAULT_SETTINGS: Settings = {
  vibrateOnTimeUp: false,
  transitionRestSec: 60,
  leadInSec: 3,
  soundOn: false,
  soundStyle: 'beep',
  soundVolume: 80,
  ttsOn: true,
  ttsRate: 1,
  ttsVolume: 70,
  ttsCountdown: true,
  ttsVoice: '',
  weekResetHour: 0,
  settingsVersion: 2,
  resetHourMigrated: true,
  keepAwakeOnTrain: false,
  voiceControlOn: false,
  keyControlOn: false,
  confirmSkipSwapOn: false,
  personalization: DEFAULT_PERSONALIZATION,
}

/** 训练会话开始时锁定的计划快照（见 3. 数据模型 / 6.5.3） */
export interface SessionSnapshot {
  planId: string
  planName: string
  dayTitle: string
  weekday: Weekday
  /** 开练时锁定的训练模式；老会话没有这个字段，按顺序训练处理 */
  mode?: TrainMode
  exercises: Array<{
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
  }>
}

export interface SetRecord {
  id: string
  sessionId: string
  exerciseId: string
  setIndex: number
  status: SetStatus
  startedAt: number | null
  completedAt: number | null
  plannedDurationSec: number | null
  extraSec: number
  usedSubstitute: string | null
}

export type SessionStatus = 'active' | 'finished' | 'abandoned'

export interface Session {
  id: string
  planId: string
  dayPlanId: string
  weekKey: string
  startedAt: number
  endedAt: number | null
  /** 训练段结束后「稍后拉伸」的提醒时间戳；null 表示没有挂起的提醒 */
  stretchRemindAt?: number | null
  status: SessionStatus
  transitionRestSec: number
  snapshot: SessionSnapshot
  records: SetRecord[]
  /** 运行时状态（用于中断恢复，见 5.5） */
  runtime: unknown | null
  /** 单练：只练了某一个动作，不参与「当天进度」的计算 */
  solo?: boolean
  /** 自定义计时：临时练一个表外动作，不属于任何方案日，同样不参与当天进度 */
  custom?: boolean
}

export interface PlanBackup {
  id: string
  planSnapshot: Plan
  planName: string
  backedUpAt: number
  reason: string
}

export function emptyPlan(name = '未命名方案'): Plan {
  return {
    id: uid('plan'),
    name,
    sourceType: 'manual',
    importedAt: Date.now(),
    isActive: true,
    days: ([1, 2, 3, 4, 5, 6, 7] as Weekday[]).map((w) => ({
      id: uid('day'),
      weekday: w,
      isRestDay: true,
      title: '休息日',
      exercises: [],
    })),
  }
}
