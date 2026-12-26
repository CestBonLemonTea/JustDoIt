import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  parseScheme,
  parseRest,
  parseSubstitutes,
  parseWeekday,
  isOutOfRangeWeekday,
  buildScheme,
  canUseForm,
  nameImpliesPerSide,
} from '../scheme'
import { forceGifLoop } from '../../platform/gifLoop'
import { announcementFor, speechCues } from '../announce'
import { matchVoiceCommand, shouldCaptureKeys, shouldListenForVoice, voiceActionFor } from '../voice'
import { isNewer } from '../../platform/update'
import { weekKeyOf, trainingWeekdayOf, nextResetAt, trainingDayKey } from '../week'
import { dayStatus } from '../types'
import { hasBegun, isTrainingNow, sessionDurationMin } from '../session'
import { sessionMinutes } from '../stats'
import {
  begin,
  completeSet,
  createTrainState,
  currentCycle,
  doneSets,
  isTimingPaused,
  pauseTiming,
  plus15,
  resumeTiming,
  skipExercise,
  skipRest,
  skipSet,
  switchSide,
  switchSubstitute,
  tagProgress,
  skippedSets,
  tick,
  timingRemainingMs,
  totalCycles,
  totalSets,
  type TrainState,
} from '../machine'
import type { DayPlan, Plan, SessionSnapshot, Settings } from '../types'
import { DEFAULT_SETTINGS } from '../types'
import {
  createSession,
  createSoloSession,
  createSubstituteSoloSession,
  createCustomSession,
  normalizeCustomInput,
} from '../session'
import { latestSessionFor } from '../progress'
import { parseMarkdownPlan } from '../../import/markdown'
import { tableToDoc, type SheetTable } from '../../import/excel'
import { toPlan, buildExercise } from '../../import/raw'
import { progressOfSession } from '../progress'
import { overallStats, streakDays, recentWeeks } from '../stats'
import { sanitizePlan, sanitizeSession, sanitizeSettings } from '../sanitize'
import { DEFAULT_SETTINGS } from '../types'
import { gainForPeak } from '../../platform/sound'
import { keepNotifyOnLeave } from '../machine'
import { buildBackup, parseBackup, mergeBackup } from '../../data/transfer'

describe('方案解析（附录 A.2）', () => {
  const cases: Array<[string, string, number, string, number, boolean]> = [
    ['15次×4组', 'reps', 15, '次', 4, false],
    ['12次×4组（每侧）', 'reps', 12, '次', 4, true],
    ['保持35秒×2组（每侧）', 'duration', 35, '秒', 2, true],
    ['40秒×2组', 'duration', 40, '秒', 2, false],
    ['2分钟', 'duration', 120, '秒', 1, false],
    ['5次深慢呼吸×2组', 'reps', 5, '次', 2, false],
    ['正反各10圈×2组', 'reps', 10, '圈', 2, false],
    ['30秒×2组', 'duration', 30, '秒', 2, false],
    ['10次×3组', 'reps', 10, '次', 3, false],
  ]

  it.each(cases)('%s', (raw, metric, value, unit, sets, perSide) => {
    const p = parseScheme(raw)
    expect(p.metric).toBe(metric)
    expect(p.value).toBe(value)
    expect(p.unitLabel).toBe(unit)
    expect(p.sets).toBe(sets)
    expect(p.perSide).toBe(perSide)
    // 只有「2分钟」这类没写组数的会按 A.4 标红待确认，其余应零歧义
    expect(p.needsConfirm).toEqual(sets === 1 && !raw.includes('组') ? ['sets'] : [])
  })

  it('无法解析时兜底为 1 组并标红', () => {
    const p = parseScheme('随便做做')
    expect(p.sets).toBe(1)
    expect(p.needsConfirm).toContain('sets')
    expect(p.needsConfirm).toContain('scheme')
  })
})

describe('动作名里的「单」也算分侧', () => {
  it.each(['单腿臀桥', '单手哑铃划船', '单边硬拉', '单侧平板支撑', '单脚提踵', '单臂划船'])(
    '%s → 分左右',
    (name) => {
      expect(nameImpliesPerSide(name)).toBe(true)
    },
  )

  it.each(['深蹲', '平板支撑', '单杠悬垂', '简单拉伸', '双杠臂屈伸'])('%s → 不分左右', (name) => {
    expect(nameImpliesPerSide(name)).toBe(false)
  })

  it('替换方案：名字带「单腿」即使没写「每侧」也分侧', () => {
    const subs = parseSubstitutes('居家替换：单腿臀桥 12次×3组')
    expect(subs[0].perSide).toBe(true)
    expect(subs[0].name).toBe('单腿臀桥')
  })

  it('替换方案：普通名字仍按单侧处理', () => {
    const subs = parseSubstitutes('居家替换：平板支撑 30秒×3组')
    expect(subs[0].perSide).toBe(false)
  })

  it('导入动作：名字带「单」直接标分侧', () => {
    const ex = buildExercise({ name: '单腿臀桥', tag: '训练', scheme: '12次×3组', rest: '60', subs: [] }, 0)
    expect(ex.perSide).toBe(true)
  })

  it('导入动作：「单杠」不会被误判成分侧', () => {
    const ex = buildExercise({ name: '单杠悬垂', tag: '训练', scheme: '30秒×2组', rest: '60', subs: [] }, 0)
    expect(ex.perSide).toBe(false)
  })
})

describe('休息解析', () => {
  it('区间取下限并标需确认', () => {
    const r = parseRest('120-150')
    expect(r.restSec).toBe(120)
    expect(r.restNeedsConfirm).toBe(true)
    expect(r.restSecRaw).toBe('120-150')
  })
  it('空值默认 60', () => {
    expect(parseRest('').restSec).toBe(60)
  })
  it('0 表示不休息', () => {
    expect(parseRest('0').restSec).toBe(0)
  })
})

describe('替换方案解析（附录 B.3）', () => {
  it('自由格式单元格拆成多个替换', () => {
    const raw =
      '居家替换：垫子不够高就用瑜伽垫<br>15次×4组<br>出门替换：弹力绳夹胸（轻张力）<br>15次×3组'
    const subs = parseSubstitutes(raw)
    expect(subs).toHaveLength(2)
    expect(subs[0].label).toBe('居家')
    expect(subs[0].name).toContain('瑜伽垫')
    expect(subs[0].sets).toBe(4)
    expect(subs[1].label).toBe('出门')
    expect(subs[1].sets).toBe(3)
  })

  it('模板列格式 标签：动作名 方案', () => {
    const subs = parseSubstitutes('居家：跪姿宽距俯卧撑 15次×3组')
    expect(subs).toHaveLength(1)
    expect(subs[0].name).toBe('跪姿宽距俯卧撑')
    expect(subs[0].sets).toBe(3)
  })
})

describe('星期映射', () => {
  it('中文 / 英文 / 数字', () => {
    expect(parseWeekday('周一')).toBe(1)
    expect(parseWeekday('星期日')).toBe(7)
    expect(parseWeekday('周天')).toBe(7)
    expect(parseWeekday('Wed')).toBe(3)
    expect(parseWeekday('5')).toBe(5)
  })
})

describe('周键（决策四）', () => {
  it('周一 05:59 仍属上一周', () => {
    const d = new Date(2026, 11, 7, 5, 59, 0) // 2026-12-07 周一
    expect(weekKeyOf(d)).toBe('2026-11-30')
    expect(trainingWeekdayOf(d)).toBe(7)
  })
  it('周一 06:01 进入新一周', () => {
    const d = new Date(2026, 11, 7, 6, 1, 0)
    expect(weekKeyOf(d)).toBe('2026-12-07')
    expect(trainingWeekdayOf(d)).toBe(1)
  })
  it('周三 14:00 属本周', () => {
    const d = new Date(2026, 11, 9, 14, 0, 0)
    expect(weekKeyOf(d)).toBe('2026-12-07')
    expect(trainingWeekdayOf(d)).toBe(3)
  })

  it('自定义重置时刻：00:00 时周一凌晨即进新周', () => {
    const d = new Date(2026, 11, 7, 0, 30, 0) // 周一 00:30
    expect(weekKeyOf(d, 6)).toBe('2026-11-30')
    expect(weekKeyOf(d, 0)).toBe('2026-12-07')
    expect(trainingWeekdayOf(d, 0)).toBe(1)
  })

  it('自定义重置时刻：22:00 时周一晚上仍算上一周', () => {
    const d = new Date(2026, 11, 7, 21, 0, 0) // 周一 21:00
    expect(weekKeyOf(d, 22)).toBe('2026-11-30')
    expect(trainingWeekdayOf(d, 22)).toBe(7)
    const later = new Date(2026, 11, 7, 22, 30, 0)
    expect(weekKeyOf(later, 22)).toBe('2026-12-07')
    expect(trainingWeekdayOf(later, 22)).toBe(1)
  })

  it('nextResetAt 落在下一个重置时刻', () => {
    const d = new Date(2026, 11, 9, 14, 0, 0) // 周三
    const next = nextResetAt(d, 6)
    expect(next.getDay()).toBe(1) // 周一
    expect(next.getHours()).toBe(6)
  })
})

function makeSnapshot(sets = 3, metric: 'reps' | 'duration' = 'duration', value = 60): SessionSnapshot {
  return {
    planId: 'p',
    planName: '测试',
    dayTitle: '测试日',
    weekday: 1,
    exercises: [
      {
        exerciseId: 'e1',
        name: '平板支撑',
        tag: '训练',
        metric,
        value,
        unitLabel: metric === 'duration' ? '秒' : '次',
        sets,
        restSec: 60,
        leadInSec: 3,
        perSide: false,
        rawScheme: `${value}${metric === 'duration' ? '秒' : '次'}×${sets}组`,
        cues: '',
        substitutes: [],
      },
    ],
  }
}

describe('状态机：准备阶段不占用动作时长（v0.7 核心）', () => {
  it('3-2-1 结束后才起算完整 60 秒', () => {
    let s = createTrainState(makeSnapshot(), {
      weekKey: '2026-11-30',
      transitionRestSec: 60,
      vibrateOnTimeUp: false,
      soundOn: false,
      startedAt: 0,
    })
    expect(s.phase).toBe('SET_READY')

    s = begin(s, 1000)
    expect(s.phase).toBe('SET_LEADIN')
    expect(s.leadInEndAt).toBe(4000)

    s = tick(s, 4000)
    expect(s.phase).toBe('SET_LEADIN') // 显示「开始！」
    expect(s.leadInGoAt).toBe(4000)

    s = tick(s, 4600)
    expect(s.phase).toBe('SET_TIMING')
    // 从此刻起算完整 60 秒，不是 57 秒
    expect(s.timingTotalMs).toBe(60000)
    expect((s.timingEndAt ?? 0) - 4600).toBe(60000)
  })

  it('计时归零 → 时间到；+15s 可多次累计', () => {
    let s = createTrainState(makeSnapshot(2), {
      weekKey: '2026-11-30',
      transitionRestSec: 0,
      vibrateOnTimeUp: true,
      soundOn: false,
      startedAt: 0,
    })
    s = begin(s, 0)
    s = tick(s, 3000)
    s = tick(s, 3600)
    expect(s.phase).toBe('SET_TIMING')
    s = tick(s, 3600 + 60000)
    expect(s.phase).toBe('SET_TIMEUP')

    s = plus15(s, 70000)
    expect(s.phase).toBe('SET_TIMING')
    expect(s.exercises[0].setExtra[0]).toBe(15)
    expect(s.timingTotalMs).toBe(15000)

    s = tick(s, 85000)
    expect(s.phase).toBe('SET_TIMEUP')
    s = plus15(s, 86000)
    expect(s.exercises[0].setExtra[0]).toBe(30)
  })

  it('次数型走同样的准备倒计时，之后进入 SET_ACTIVE', () => {
    let s = createTrainState(makeSnapshot(2, 'reps', 10), {
      weekKey: '2026-11-30',
      transitionRestSec: 0,
      vibrateOnTimeUp: false,
      soundOn: false,
      startedAt: 0,
    })
    s = begin(s, 0)
    expect(s.phase).toBe('SET_LEADIN')
    s = tick(s, 3600)
    expect(s.phase).toBe('SET_ACTIVE')
    expect(s.timingEndAt).toBeNull()
  })

  it('leadInSec = 0 时直接进入正式状态', () => {
    const snap = makeSnapshot(1, 'reps', 10)
    snap.exercises[0].leadInSec = 0
    let s = createTrainState(snap, {
      weekKey: '2026-11-30',
      transitionRestSec: 0,
      vibrateOnTimeUp: false,
      soundOn: false,
      startedAt: 0,
    })
    s = begin(s, 0)
    expect(s.phase).toBe('SET_ACTIVE')
  })

  it('完成一组后进组间休息，休息归零 → 休息结束', () => {
    let s = createTrainState(makeSnapshot(2, 'reps', 10), {
      weekKey: '2026-11-30',
      transitionRestSec: 60,
      vibrateOnTimeUp: false,
      soundOn: false,
      startedAt: 0,
    })
    s = begin(s, 0)
    s = tick(s, 3600)
    s = completeSet(s, 10000)
    expect(s.phase).toBe('REST')
    expect(s.setIndex).toBe(1)
    expect(s.restEndAt).toBe(70000)
    s = tick(s, 70000)
    expect(s.phase).toBe('REST_ALARM')
  })

  it('跳过不计入完成率', () => {    let s = createTrainState(makeSnapshot(3, 'reps', 10), {
      weekKey: '2026-11-30',
      transitionRestSec: 0,
      vibrateOnTimeUp: false,
      soundOn: false,
      startedAt: 0,
    })
    s = begin(s, 0)
    s = tick(s, 3600)
    s = completeSet(s, 5000)
    expect(totalSets(s)).toBe(3)
    expect(doneSets(s)).toBe(1)
    expect(skippedSets(s)).toBe(0)
  })
})

describe('Markdown 解析（验收用例 1）', () => {
  const md = readFileSync(resolve(__dirname, '../../samples/week-plan.md'), 'utf-8')
  const doc = parseMarkdownPlan(md, '示例')

  it('识别出 7 天', () => {
    expect(doc.days).toHaveLength(7)
    expect(doc.days.map((d) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('周一有热身/训练/拉伸三类动作，且跳过进阶表', () => {
    const monday = doc.days.find((d) => d.weekday === 1)!
    expect(monday.rows.length).toBeGreaterThanOrEqual(10)
    const tags = new Set(monday.rows.map((r) => r.tag))
    expect(tags.has('热身')).toBe(true)
    expect(tags.has('训练')).toBe(true)
    expect(tags.has('拉伸')).toBe(true)
    // 进阶/降阶表不能被导入
    expect(monday.rows.some((r) => /进阶表现|降阶/.test(r.name))).toBe(false)
  })

  it('周日只有放松类动作，没有「训练」', () => {
    const sunday = doc.days.find((d) => d.weekday === 7)!
    expect(sunday.rows.length).toBeGreaterThan(0)
    expect(sunday.rows.every((r) => r.tag !== '训练')).toBe(true)
  })

  it('构建出的 Plan 字段正确：休息区间 / 时长型 / 替换', () => {
    const plan = toPlan(doc, 'markdown', '示例')
    const tuesday = plan.days.find((d) => d.weekday === 2)!
    const pullup = tuesday.exercises.find((e) => e.name.includes('引体向上'))!
    expect(pullup.restSec).toBe(120)
    expect(pullup.restNeedsConfirm).toBe(true)
    expect(pullup.substitutes.length).toBe(2)

    const monday = plan.days.find((d) => d.weekday === 1)!
    const plank = monday.exercises.find((e) => e.name.includes('平板支撑触肩'))!
    expect(plank.metric).toBe('duration')
    expect(plank.value).toBe(30)
    expect(plank.sets).toBe(2)
  })
})

describe('计时暂停（v0.8）', () => {
  const opts = {
    weekKey: '2026-11-30',
    transitionRestSec: 0,
    vibrateOnTimeUp: false,
    soundOn: false,
    startedAt: 0,
  }

  it('暂停后剩余时间冻结，且不会触发到点', () => {
    let s = createTrainState(makeSnapshot(1), opts)
    s = begin(s, 0)
    s = tick(s, 3000)
    s = tick(s, 3600) // 进入 SET_TIMING，60 秒
    expect(s.phase).toBe('SET_TIMING')

    s = tick(s, 13600) // 过了 10 秒
    expect(timingRemainingMs(s, 13600)).toBe(50000)

    s = pauseTiming(s, 13600)
    expect(isTimingPaused(s)).toBe(true)
    expect(timingRemainingMs(s, 13600)).toBe(50000)

    // 暂停 2 分钟后时间仍在原处
    s = tick(s, 13600 + 120000)
    expect(s.phase).toBe('SET_TIMING')
    expect(timingRemainingMs(s, 13600 + 120000)).toBe(50000)
  })

  it('继续后从冻结值接着走，暂停时长不计入', () => {
    let s = createTrainState(makeSnapshot(1), opts)
    s = begin(s, 0)
    s = tick(s, 3000)
    s = tick(s, 3600)
    s = tick(s, 13600)
    s = pauseTiming(s, 13600)
    s = resumeTiming(s, 13600 + 60000)
    expect(isTimingPaused(s)).toBe(false)
    expect(timingRemainingMs(s, 13600 + 60000)).toBe(50000)
    // 再走 50 秒才到点
    s = tick(s, 13600 + 60000 + 49000)
    expect(s.phase).toBe('SET_TIMING')
    s = tick(s, 13600 + 60000 + 50000)
    expect(s.phase).toBe('SET_TIMEUP')
  })

  it('暂停中完成本组不会留下脏状态', () => {
    let s = createTrainState(makeSnapshot(2), opts)
    s = begin(s, 0)
    s = tick(s, 3000)
    s = tick(s, 3600)
    s = pauseTiming(s, 5000)
    s = completeSet(s, 6000)
    expect(s.phase).toBe('REST') // 还有第 2 组 → 组间休息
    expect(s.timingPausedAt).toBeNull()
    expect(doneSets(s)).toBe(1)
  })
})

describe('历史统计', () => {
  const mk = (startedAt: number, done: number, skipped: number, endedAt?: number): any => ({
    id: `s${startedAt}`,
    weekKey: weekKeyOf(new Date(startedAt)),
    startedAt,
    endedAt: endedAt ?? startedAt + 30 * 60000,
    status: 'finished',
    snapshot: { weekday: 1, dayTitle: '推日', planName: '测试' },
    records: [
      ...Array.from({ length: done }, () => ({ status: 'done' })),
      ...Array.from({ length: skipped }, () => ({ status: 'skipped' })),
    ],
  })

  it('整体完成率按组数加权，跳过拉低完成率', () => {
    const sessions = [mk(new Date(2026, 11, 1, 20).getTime(), 8, 2), mk(new Date(2026, 11, 2, 20).getTime(), 4, 0)]
    const s = overallStats(sessions)
    expect(s.sessions).toBe(2)
    expect(s.doneSets).toBe(12)
    expect(s.totalSets).toBe(14)
    expect(s.percent).toBe(86)
    expect(s.days).toBe(2)
  })

  it('连续天数从今天或昨天起算', () => {
    const today = new Date(2026, 11, 9, 12)
    const d = (offset: number) => {
      const x = new Date(today)
      x.setDate(x.getDate() - offset)
      return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
    }
    expect(streakDays(new Set([d(0), d(1), d(2)]), today)).toBe(3)
    // 今天没练，昨天练了 → 仍然算连击
    expect(streakDays(new Set([d(1), d(2)]), today)).toBe(2)
    // 断了
    expect(streakDays(new Set([d(2)]), today)).toBe(0)
  })

  it('近 4 周趋势按 weekKey 聚合', () => {
    const weeks = recentWeeks([mk(new Date(2026, 11, 9, 20).getTime(), 6, 0)], 4, 6, new Date(2026, 11, 9, 22))
    expect(weeks).toHaveLength(4)
    expect(weeks[3].label).toBe('本周')
    expect(weeks[3].percent).toBe(100)
    expect(weeks[0].percent).toBe(0)
  })
})

describe('进度口径（决策三）', () => {
  it('跳过组计入已处理但不计入完成率', () => {
    const session: any = {
      id: 's',
      records: [
        { status: 'done' },
        { status: 'done' },
        { status: 'skipped' },
        { status: 'skipped' },
      ],
    }
    const p = progressOfSession(session)
    expect(p.totalSets).toBe(4)
    expect(p.doneSets).toBe(2)
    expect(p.percent).toBe(50)
    expect(p.finished).toBe(true)
    expect(p.full).toBe(false)
  })
})

describe('数据消毒（异常数据兜底）', () => {
  it('方案缺 days → 补成 7 天休息日', () => {
    const p = sanitizePlan({ id: 'p1', name: '坏方案' })!
    expect(p.days).toHaveLength(7)
    expect(p.days.every((d) => d.isRestDay)).toBe(true)
    expect(p.name).toBe('坏方案')
  })

  it('动作缺字段 → 用安全默认值补齐', () => {
    const p = sanitizePlan({
      id: 'p2',
      name: 'x',
      days: [{ weekday: 1, exercises: [{ name: '深蹲' }] }],
    })!
    const ex = p.days[0].exercises[0]
    expect(ex.metric).toBe('reps')
    expect(ex.sets).toBe(1)
    expect(ex.restSec).toBe(60)
    expect(ex.tag).toBe('训练')
    expect(ex.substitutes).toEqual([])
  })

  it('非法 tag / weekday 归一化', () => {
    const p = sanitizePlan({ days: [{ weekday: 1, exercises: [{ name: 'x', tag: '乱写' }] }] })!
    expect(p.days).toHaveLength(7)
    expect(p.days[0].exercises[0].tag).toBe('训练')
  })

  it('完全不是对象 → 返回 null', () => {
    expect(sanitizePlan(null)).toBeNull()
    expect(sanitizePlan('abc')).toBeNull()
    expect(sanitizePlan([])).toBeNull()
  })

  it('没有快照的训练记录被丢弃', () => {
    expect(sanitizeSession({ id: 's1', startedAt: 1 })).toBeNull()
    const ok = sanitizeSession({ id: 's2', snapshot: { weekday: 3, exercises: [] }, records: [] })
    expect(ok?.snapshot.weekday).toBe(3)
  })

  it('设置越界值被夹回合法范围', () => {
    const s = sanitizeSettings({
      weekResetHour: 99,
      transitionRestSec: 45,
      leadInSec: 7,
      personalization: { bgOpacity: 300, mutedBrightness: 250 },
    })
    expect(s.weekResetHour).toBe(23)
    expect(s.transitionRestSec).toBe(60)
    expect(s.leadInSec).toBe(3)
    expect(s.personalization.bgOpacity).toBe(100)
    expect(s.personalization.mutedBrightness).toBe(100)
    // 老数据没有这个字段时用新默认（50，比原色亮一档）；显式设为 0 的保持原色
    expect(sanitizeSettings({}).personalization.mutedBrightness).toBe(50)
    expect(sanitizeSettings({ personalization: { mutedBrightness: 0 } }).personalization.mutedBrightness).toBe(0)
  })
})

describe('备份导出 / 导入', () => {
  const data: any = {
    plans: [
      { id: 'p1', name: '方案A', sourceType: 'manual', importedAt: 1, isActive: true, days: [] },
    ],
    activePlanId: 'p1',
    sessions: [],
    settings: { weekResetHour: 6 },
    backups: [],
  }

  it('导出结构带 app / version', () => {
    const b = buildBackup(data)
    expect(b.app).toBe('justdoit')
    expect(b.version).toBe(1)
    expect(b.plans).toHaveLength(1)
  })

  it('非 JSON / 非本应用 / 版本过新 都被拒绝', () => {
    expect(parseBackup('not json').ok).toBe(false)
    expect(parseBackup(JSON.stringify({ app: 'other' })).ok).toBe(false)
    expect(parseBackup(JSON.stringify({ app: 'justdoit', version: 99, plans: [] })).ok).toBe(false)
    expect(parseBackup(JSON.stringify({ app: 'justdoit', version: 1 })).ok).toBe(false)
  })

  it('合法备份解析后方案被补齐 7 天', () => {
    const r = parseBackup(JSON.stringify({ app: 'justdoit', version: 1, plans: [{ id: 'p9', name: '旧备份' }] }))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.data.plans[0].days).toHaveLength(7)
      expect(r.data.activePlanId).toBe('p9')
    }
  })

  it('合并时同名方案自动改名、重复 id 跳过', () => {
    const incoming: any = {
      app: 'justdoit',
      version: 1,
      exportedAt: '',
      plans: [
        { id: 'p1', name: '方案A', days: [] },
        { id: 'p2', name: '方案A', days: [] },
      ],
      activePlanId: 'p1',
      sessions: [],
      settings: data.settings,
    }
    const m = mergeBackup(data, incoming)
    expect(m.addedPlans).toBe(1) // p1 已存在且同名 → 跳过
    expect(m.plans.some((p) => p.name === '方案A 2')).toBe(true)
  })
})

describe('单侧写法的兼容（每边 / 单侧 / 每腿）', () => {
  it.each([
    ['每侧20秒×3组', 'duration', 20, 3, true],
    ['每边10个×3组', 'reps', 10, 3, true],
    ['单侧15次×4组', 'reps', 15, 4, true],
    ['每腿12次×3组', 'reps', 12, 3, true],
    ['每只手保持30秒×2组', 'duration', 30, 2, true],
    ['15次×4组', 'reps', 15, 4, false],
  ])('%s', (raw, metric, value, sets, perSide) => {
    const p = parseScheme(raw as string)
    expect(p.metric).toBe(metric)
    expect(p.value).toBe(value)
    expect(p.sets).toBe(sets)
    expect(p.perSide).toBe(perSide)
  })
})

describe('日界：默认自然日（0 点换天）', () => {
  it('周四凌晨 1:36 应该算周四，不是周三', () => {
    const d = new Date(2026, 11, 3, 1, 36, 0) // 2026-12-03 周四 01:36
    expect(trainingWeekdayOf(d, 0)).toBe(4)
    expect(weekKeyOf(d, 0)).toBe('2026-11-30')
  })

  it('设成 6 点时，凌晨 1:36 仍算前一天（旧行为，可手动开）', () => {
    const d = new Date(2026, 11, 3, 1, 36, 0)
    expect(trainingWeekdayOf(d, 6)).toBe(3)
  })

  it('老数据里没标记的 6 点会被迁移成 0', () => {
    const s = sanitizeSettings({ weekResetHour: 6 })
    expect(s.weekResetHour).toBe(0)
  })

  it('已经迁移过的（有 resetHourMigrated 标记）不再改动', () => {
    const s = sanitizeSettings({ weekResetHour: 6, resetHourMigrated: true })
    expect(s.weekResetHour).toBe(6)
  })

  it('已经存成「版本2 + 6点」的老数据也会被修（真实用户场景）', () => {
    const s = sanitizeSettings({ weekResetHour: 6, settingsVersion: 2 })
    expect(s.weekResetHour).toBe(0)
  })
})

describe('训练日归属（跨天收尾用）', () => {
  it('周三 22:00 与周四 00:01 属于不同的训练日', () => {
    const wed = new Date(2026, 11, 2, 22, 0, 0)
    const thu = new Date(2026, 11, 3, 0, 1, 0)
    expect(trainingDayKey(wed, 0)).not.toBe(trainingDayKey(thu, 0))
  })

  it('同一天内的不同时刻属于同一训练日', () => {
    const a = new Date(2026, 11, 3, 0, 1, 0)
    const b = new Date(2026, 11, 3, 23, 59, 0)
    expect(trainingDayKey(a, 0)).toBe(trainingDayKey(b, 0))
  })

  it('设了 6 点时，凌晨 3 点仍算前一天', () => {
    const d = new Date(2026, 11, 3, 3, 0, 0)
    expect(trainingDayKey(d, 6)).toBe(trainingDayKey(new Date(2026, 11, 2, 20, 0, 0), 6))
  })
})

describe('GIF 循环次数修正', () => {
  const makeGif = (loop: number) => {
    const head = [
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
      0x01, 0x00, 0x01, 0x00, // 1x1
      0x80, 0x00, 0x00, // GCT flag，2 色
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff, // 调色板
    ]
    const ext = [
      0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
      0x03, 0x01, loop & 0xff, (loop >> 8) & 0xff, 0x00,
    ]
    return new Uint8Array([...head, ...ext, 0x3b])
  }

  it('loop=1 会被改成 0（无限）', async () => {
    const out = await forceGifLoop(new Blob([makeGif(1)], { type: 'image/gif' }))
    const buf = new Uint8Array(await out.arrayBuffer())
    const i = buf.indexOf(0x4e) // 'N'
    expect(buf[i + 14]).toBe(0)
    expect(buf[i + 15]).toBe(0)
  })

  it('本来就是 0 的不重复处理', async () => {
    const src = makeGif(0)
    const out = await forceGifLoop(new Blob([src], { type: 'image/gif' }))
    expect(out.size).toBe(src.length)
  })

  it('非 GIF 原样返回', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const out = await forceGifLoop(new Blob([png], { type: 'image/png' }))
    expect(out.size).toBe(png.length)
  })
})

describe('结构化方案生成与表单可用性', () => {
  it('次数型生成', () => {
    expect(buildScheme({ metric: 'reps', value: 15, unitLabel: '次', sets: 4, perSide: false })).toBe('15次×4组')
  })
  it('计时型生成', () => {
    expect(buildScheme({ metric: 'duration', value: 35, sets: 2, perSide: true })).toBe('35秒×2组（每侧）')
  })
  it.each([
    ['15次×4组', true],
    ['保持35秒×2组', true],
    ['每侧20秒×3组', true],
    ['10圈×2组', true],
    ['正反各10圈×2组', false],
    ['力竭', false],
  ])('%s 能否用表单表示 → %s', (raw, expected) => {
    expect(canUseForm(raw as string)).toBe(expected)
  })

  // 回归：次数 ⇄ 计时 来回切换必须都能落地（曾因 unitLabel 残留「秒」而卡死在计时）
  it('计时切回次数时不吃残留的「秒」单位', () => {
    // 切到计时后，unitLabel 已被解析成「秒」，此时再生成次数型方案
    const back = buildScheme({ metric: 'reps', value: 15, unitLabel: '秒', sets: 3, perSide: false })
    expect(back).toBe('15次×3组')
    expect(parseScheme(back).metric).toBe('reps')
  })

  it('次数 ⇄ 计时 连续来回切换 4 次，每次都能落地', () => {
    let metric: 'reps' | 'duration' = 'reps'
    let value = 15
    let unitLabel = '次'
    let sets = 3
    for (let i = 0; i < 4; i++) {
      const next: 'reps' | 'duration' = metric === 'reps' ? 'duration' : 'reps'
      const unit = next === 'duration' ? '秒' : '次'
      const raw = buildScheme({ metric: next, value, unitLabel: unit, sets, perSide: false })
      const p = parseScheme(raw)
      expect(p.metric).toBe(next)
      metric = p.metric
      value = p.value
      unitLabel = p.unitLabel
      sets = p.sets
    }
  })

  it('次数型不会因为外部传入时长单位而生成计时文本', () => {
    expect(buildScheme({ metric: 'reps', value: 20, unitLabel: '分钟', sets: 2, perSide: false })).toBe('20次×2组')
  })
})

describe('语音播报文案（阶段变化推导）', () => {
  const mk = (sets = 3, metric: 'reps' | 'duration' = 'duration', value = 60) =>
    createTrainState(makeSnapshot(sets, metric, value), {
      weekKey: '2026-11-30',
      transitionRestSec: 60,
      vibrateOnTimeUp: false,
      soundOn: false,
      startedAt: 0,
    })

  it('进入某组时报「动作 + 第几组 + 量」', () => {
    const s = mk()
    expect(announcementFor('SET_READY', begin(s, 0))).toBe('平板支撑，第 1 组，60秒')
  })

  it('次数型用「次」，计时型用「秒」', () => {
    const s = mk(3, 'reps', 10)
    expect(announcementFor('SET_READY', begin(s, 0))).toBe('平板支撑，第 1 组，10次')
  })

  it('计时开始只报「开始」，不重复动作名', () => {
    let s = begin(mk(), 0)
    s = tick(s, 3000)
    s = tick(s, 3600)
    expect(s.phase).toBe('SET_TIMING')
    expect(announcementFor('SET_LEADIN', s)).toBe('开始')
  })

  it('时间到 / 休息 / 休息结束', () => {
    let s = begin(mk(3, 'duration', 5), 0)
    s = tick(s, 3000)
    s = tick(s, 3600)
    s = tick(s, 9000)
    expect(s.phase).toBe('SET_TIMEUP')
    expect(announcementFor('SET_TIMING', s)).toBe('时间到')

    const rested = completeSet(s, 9000)
    expect(rested.phase).toBe('REST')
    expect(announcementFor('SET_TIMEUP', rested)).toBe('休息 60 秒')

    const alarm = tick(rested, 69000)
    expect(alarm.phase).toBe('REST_ALARM')
    expect(announcementFor('REST', alarm)).toBe('休息结束，准备平板支撑，第 2 组')
  })

  it('休息结束之后进入准备，不再重复报动作', () => {
    let s = begin(mk(3, 'duration', 5), 0)
    s = tick(s, 3000)
    s = tick(s, 3600)
    s = tick(s, 9000)
    s = completeSet(s, 9000)
    s = tick(s, 69000)
    const next = begin(s, 70000)
    expect(announcementFor('REST_ALARM', next)).toBeNull()
  })

  it('阶段没变就不说话', () => {
    const s = mk()
    expect(announcementFor('SET_READY', s)).toBeNull()
  })
})

describe('版本比较（在线升级）', () => {
  it.each([
    ['1.10.0', '1.9.2', true],
    ['1.9.2', '1.10.0', false],
    ['v1.10.0', '1.9.9', true],
    ['2.0.0', '1.99.99', true],
    ['1.9.2', '1.9.2', false],
    ['1.9.3', '1.9.2', true],
  ])('%s 比 %s 新？%s', (a, b, expected) => {
    expect(isNewer(a as string, b as string)).toBe(expected)
  })
})

describe('语音播报：换动作时念要领', () => {
  it('把多行要领压成一句', () => {
    expect(speechCues('· 收紧核心\n· 膝盖不超过脚尖\n- 下蹲到大腿平行')).toBe(
      '收紧核心。膝盖不超过脚尖。下蹲到大腿平行',
    )
    expect(speechCues('')).toBe('')
    expect(speechCues('   \n  ')).toBe('')
  })

  it('热身 / 训练 / 拉伸 都念要领', () => {
    const ex = {
      name: '深蹲',
      tag: '训练' as const,
      cues: '收紧核心\n膝盖不超过脚尖',
    }
    const state = {
      phase: 'TRANSITION_REST' as const,
      exercises: [ex],
      exIndex: 0,
      setIndex: 0,
      restTotalMs: 30000,
    } as any
    expect(announcementFor('SET_TIMEUP', state)).toBe(
      '休息 30 秒，下一个：深蹲。要领：收紧核心。膝盖不超过脚尖',
    )

    // 拉伸动作同样念
    const stretch = { ...ex, name: '胸部拉伸', tag: '拉伸' as const, cues: '肩胛下沉\n不要憋气' }
    const s2 = { ...state, exercises: [stretch] } as any
    expect(announcementFor('SET_TIMEUP', s2)).toBe(
      '休息 30 秒，下一个：胸部拉伸。要领：肩胛下沉。不要憋气',
    )

    // 热身动作同样念
    const warm = { ...ex, name: '开合跳', tag: '热身' as const, cues: '前脚掌落地' }
    const s3 = { ...state, exercises: [warm] } as any
    expect(announcementFor('SET_TIMEUP', s3)).toBe('休息 30 秒，下一个：开合跳。要领：前脚掌落地')
  })

  it('进入动作第一组时也补念要领（首个动作前面没有过渡休息）', () => {
    const ex = {
      name: '肩部环绕',
      tag: '热身' as const,
      cues: '幅度由小到大\n不要耸肩',
      metric: 'duration' as const,
      value: 30,
      unitLabel: '秒',
      perSide: false,
    }
    const base = {
      exercises: [ex],
      exIndex: 0,
      restTotalMs: 0,
    }

    // 准备阶段进来（leadIn > 0）
    expect(announcementFor('SET_READY', { ...base, phase: 'SET_LEADIN', setIndex: 0 } as any)).toBe(
      '肩部环绕，第 1 组，30秒。要领：幅度由小到大。不要耸肩',
    )

    // 准备设为 0，直接进 SET_ACTIVE
    expect(announcementFor('SET_READY', { ...base, phase: 'SET_ACTIVE', setIndex: 0 } as any)).toBe(
      '肩部环绕，第 1 组，30秒。要领：幅度由小到大。不要耸肩',
    )

    // 第 2 组不再重复念要领
    expect(announcementFor('SET_READY', { ...base, phase: 'SET_LEADIN', setIndex: 1 } as any)).toBe(
      '肩部环绕，第 2 组，30秒',
    )

    // 从过渡休息过来时已经念过，不重复
    expect(
      announcementFor('REST_ALARM', { ...base, phase: 'SET_ACTIVE', setIndex: 0 } as any),
    ).toBe('肩部环绕，第 1 组，30秒')
  })

  it('要领为空时只报名字', () => {
    const ex = { name: '深蹲', tag: '训练' as const, cues: '' }
    const state = {
      phase: 'TRANSITION_REST' as const,
      exercises: [ex],
      exIndex: 0,
      setIndex: 0,
      restTotalMs: 60000,
    } as any
    expect(announcementFor('SET_TIMEUP', state)).toBe('休息 60 秒，下一个：深蹲')
  })
})

describe('休息日开关', () => {
  it('休息日可以带动作（动作选填），不会被清洗成训练日', () => {
    const p = sanitizePlan({
      id: 'p2',
      name: '带休息日动作',
      days: [
        {
          id: 'd1',
          weekday: 1,
          isRestDay: true,
          title: '周一',
          exercises: [{ name: '深蹲', scheme: '10次×2组', rest: '60' }],
        },
      ],
    })!
    const d = p.days.find((x) => x.weekday === 1)!
    expect(d.isRestDay).toBe(true)
    expect(d.exercises).toHaveLength(1)
  })

  it('显式标成训练日、暂时没动作 → 刷新后仍是训练日（开关说了算）', () => {
    const p = sanitizePlan({
      id: 'p3',
      name: '空训练日',
      days: [{ id: 'd1', weekday: 2, isRestDay: false, title: '周二', exercises: [] }],
    })!
    expect(p.days.find((x) => x.weekday === 2)!.isRestDay).toBe(false)
  })

  it('老数据没有 isRestDay 字段 → 没有动作就算休息日', () => {
    const p = sanitizePlan({
      id: 'p4',
      name: '老数据',
      days: [{ id: 'd1', weekday: 3, title: '周三', exercises: [] }],
    })!
    expect(p.days.find((x) => x.weekday === 3)!.isRestDay).toBe(true)
  })
})

describe('dayStatus：三个列表共用同一套判断', () => {
  const mk = (isRestDay: boolean, n: number) => ({
    id: 'd',
    weekday: 1 as const,
    isRestDay,
    title: '周一',
    exercises: Array.from({ length: n }, (_, i) => ({
      id: 'e' + i,
      order: i,
      name: '深蹲',
      scheme: '10次×1组',
      restSec: 60,
      restSecRaw: '60',
      cues: '',
      substitutes: [],
      needsConfirm: [],
    })),
  })

  it('休息日 + 无动作 → rest', () => {
    expect(dayStatus(mk(true, 0))).toBe('rest')
  })
  it('休息日 + 有备选动作 → 仍是 rest（不因为有动作就变训练日）', () => {
    expect(dayStatus(mk(true, 2))).toBe('rest')
  })
  it('训练日 + 无动作 → train-empty', () => {
    expect(dayStatus(mk(false, 0))).toBe('train-empty')
  })
  it('训练日 + 有动作 → train', () => {
    expect(dayStatus(mk(false, 3))).toBe('train')
  })
  it('没有这一天 → rest', () => {
    expect(dayStatus(undefined)).toBe('rest')
    expect(dayStatus(null)).toBe('rest')
  })
})

describe('未实际开始不算训练中', () => {
  const mkSession = (startedAtList: Array<number | null>, startedAt = 1000) =>
    ({
      id: 's1',
      planId: 'p',
      dayPlanId: 'd1',
      weekKey: 'w',
      startedAt,
      endedAt: null,
      status: 'active' as const,
      transitionRestSec: 60,
      snapshot: {} as never,
      records: startedAtList.map((t, i) => ({
        id: 'r' + i,
        sessionId: 's1',
        exerciseId: 'e1',
        setIndex: i,
        status: t == null ? ('pending' as const) : ('done' as const),
        startedAt: t,
        completedAt: null,
        plannedDurationSec: null,
        extraSec: 0,
        usedSubstitute: null,
      })),
      runtime: null,
    }) as never

  it('进了训练页但一组都没开始 → hasBegun=false, 不算训练中', () => {
    const s = mkSession([null, null, null])
    expect(hasBegun(s)).toBe(false)
    expect(isTrainingNow(s)).toBe(false)
  })

  it('点过【开始】→ 算训练中', () => {
    const s = mkSession([5000, null, null])
    expect(hasBegun(s)).toBe(true)
    expect(isTrainingNow(s)).toBe(true)
  })

  it('已结束的会话即使开始过也不算训练中', () => {
    const s = { ...(mkSession([5000]) as object), status: 'finished' } as never
    expect(isTrainingNow(s)).toBe(false)
  })

  it('时长从第一组真正开始算，不含选完天干等的时间', () => {
    // 1000 选中，60000 才点开始，180000 结束 → 2 分钟，不是 3 分钟
    const s = { ...(mkSession([60000], 1000) as object), endedAt: 180000 } as never
    expect(sessionDurationMin(s)).toBe(2)
    expect(sessionMinutes(s)).toBe(2)
  })
})

describe('语音峰值归一化', () => {
  it('峰值不足时放大到 0.95', () => {
    expect(gainForPeak(0.5)).toBeCloseTo(1.9, 2)
    expect(gainForPeak(0.6)).toBeCloseTo(1.583, 2)
  })
  it('本来就够响的不再放大（避免削波）', () => {
    expect(gainForPeak(0.95)).toBe(1)
    expect(gainForPeak(1)).toBe(1)
  })
  it('放大倍数有上限，防止把噪声底抬起来', () => {
    expect(gainForPeak(0.01)).toBe(8)
  })
  it('静音或非法值不动', () => {
    expect(gainForPeak(0)).toBe(1)
    expect(gainForPeak(NaN)).toBe(1)
  })
})

describe('播报音量默认值', () => {
  it('默认 65，比提示音默认 80 的映射更高（语音能量密度低，需要更多增益）', () => {
    expect(DEFAULT_SETTINGS.ttsVolume).toBe(70)
    expect(DEFAULT_SETTINGS.ttsVolume).toBeGreaterThan(0)
  })
  it('老数据缺 ttsVolume 时补默认值', () => {
    const s = sanitizeSettings({ soundVolume: 80, ttsOn: true } as never)
    expect(s.ttsVolume).toBe(70)
  })
  it('越界值被夹到 0-100', () => {
    expect(sanitizeSettings({ ttsVolume: 999 } as never).ttsVolume).toBe(100)
    expect(sanitizeSettings({ ttsVolume: -5 } as never).ttsVolume).toBe(0)
  })
})

describe('休息中退出训练页，通知要留着', () => {
  it('REST 阶段中途退出 → 保留通知（用户正靠它知道休息结束）', () => {
    expect(keepNotifyOnLeave('REST', false)).toBe(true)
  })
  it('过渡休息退出 → 保留', () => {
    expect(keepNotifyOnLeave('TRANSITION_REST', false)).toBe(true)
  })
  it('训练组内退出 → 撤掉（人都不练了，本组到点没意义）', () => {
    expect(keepNotifyOnLeave('SET_ACTIVE', false)).toBe(false)
    expect(keepNotifyOnLeave('SET_TIMING', false)).toBe(false)
    expect(keepNotifyOnLeave('SET_TIMEUP', false)).toBe(false)
  })
  it('结束训练 → 一律撤掉', () => {
    expect(keepNotifyOnLeave('REST', true)).toBe(false)
    expect(keepNotifyOnLeave('SESSION_DONE', true)).toBe(false)
  })
  it('准备阶段退出 → 撤掉', () => {
    expect(keepNotifyOnLeave('SET_READY', false)).toBe(false)
    expect(keepNotifyOnLeave('SET_LEADIN', false)).toBe(false)
  })
  it('用户显式选「不提醒」→ 任何阶段都撤掉（含休息中）', () => {
    expect(keepNotifyOnLeave('TRANSITION_REST', false, true)).toBe(false)
    expect(keepNotifyOnLeave('REST', false, true)).toBe(false)
    expect(keepNotifyOnLeave('SET_ACTIVE', false, true)).toBe(false)
  })
})

/* ------------------------------ 轮转训练（v1.12） ------------------------------ */

describe('轮转训练：顺序、圈数与休息归属', () => {
  const mkEx = (id: string, name: string, sets: number, restSec = 0) => ({
    exerciseId: id,
    name,
    tag: '训练' as const,
    metric: 'reps' as const,
    value: 10,
    unitLabel: '次',
    sets,
    restSec,
    leadInSec: 0,
    perSide: false,
    rawScheme: `10次×${sets}组`,
    cues: '',
    substitutes: [],
  })

  const snap = (mode: 'sequence' | 'circuit', exercises: ReturnType<typeof mkEx>[]): SessionSnapshot => ({
    planId: 'p',
    planName: '轮转',
    dayTitle: '轮转日',
    weekday: 1,
    mode,
    exercises,
  })

  const OPTS = {
    weekKey: '2026-11-30',
    transitionRestSec: 90,
    vibrateOnTimeUp: false,
    soundOn: false,
    startedAt: 0,
  }

  /** 依次做完 n 组，记录每组的 (动作序号:组序号) */
  function orderOf(start: TrainState, n: number): string[] {
    const out: string[] = []
    let st = begin(start, 0)
    for (let i = 0; i < n; i++) {
      out.push(`${st.exIndex}:${st.setIndex}`)
      st = completeSet(st, (i + 1) * 1000)
      if (st.phase === 'SET_READY') st = begin(st, (i + 1) * 1000 + 1)
      else if (st.phase === 'REST' || st.phase === 'TRANSITION_REST') {
        st = begin(skipRest(st, (i + 1) * 1000 + 1), (i + 1) * 1000 + 2)
      }
    }
    return out
  }

  // A 2 组 / B 2 组 / C 1 组
  const three = () => [mkEx('a', 'A', 2), mkEx('b', 'B', 2), mkEx('c', 'C', 1)]

  it('轮转：每个动作做 1 组就换下一个，走完一圈再从头', () => {
    expect(orderOf(createTrainState(snap('circuit', three()), OPTS), 5)).toEqual([
      '0:0',
      '1:0',
      '2:0',
      '0:1',
      '1:1',
    ])
  })

  it('顺序：一个动作做完所有组再换下一个（原有行为不变）', () => {
    expect(orderOf(createTrainState(snap('sequence', three()), OPTS), 5)).toEqual([
      '0:0',
      '0:1',
      '1:0',
      '1:1',
      '2:0',
    ])
  })

  it('总圈数 = 组数最多的动作的组数，组数少的动作后面几圈自然缺席', () => {
    const s = createTrainState(snap('circuit', three()), OPTS)
    expect(totalCycles(s)).toBe(2)
    expect(currentCycle(s)).toBe(1)
    // C 只有 1 组，第 2 圈就不该再有它
    expect(orderOf(s, 5)).not.toContain('2:1')
  })

  it('圈内换站用刚做完动作自己的休息，跨圈才用过渡休息', () => {
    const s = createTrainState(
      snap('circuit', [mkEx('a', 'A', 2, 30), mkEx('b', 'B', 2, 45)]),
      OPTS,
    )
    // A0 做完 → 换到 B0，属于圈内换站
    let st = completeSet(begin(s, 0), 1000)
    expect(st.phase).toBe('REST')
    expect(st.restTotalMs).toBe(30_000)
    expect(st.restKind).toBe('set')

    // B0 做完 → 回到 A1，跨圈
    st = completeSet(begin(skipRest(st, 2000), 2000), 3000)
    expect(st.phase).toBe('TRANSITION_REST')
    expect(st.restTotalMs).toBe(90_000)
    expect(st.restKind).toBe('transition')
    expect(currentCycle(st)).toBe(2)
  })

  it('最后一组的休息用该动作自己的时长，不被过渡休息缩短', () => {
    // A 组间 90s、B 组间 30s、过渡 60s
    const s = createTrainState(snap('sequence', [mkEx('a', 'A', 2, 90), mkEx('b', 'B', 1, 30)]), {
      ...OPTS,
      transitionRestSec: 60,
    })
    // A0 做完 → 同动作下一组，90s
    let st = completeSet(begin(s, 0), 1000)
    expect(st.restTotalMs).toBe(90_000)
    // A1（A 的最后一组）做完 → 换 B，仍应是 90s，而不是被过渡休息压成 60s
    st = completeSet(begin(skipRest(st, 2000), 2000), 3000)
    expect(st.phase).toBe('TRANSITION_REST')
    expect(st.restTotalMs).toBe(90_000)
  })

  it('过渡休息只作为换动作时的下限：比组间短就忽略，比组长才生效', () => {
    const s = createTrainState(
      snap('sequence', [mkEx('a', 'A', 1, 90), mkEx('b', 'B', 1, 30), mkEx('c', 'C', 1, 10)]),
      { ...OPTS, transitionRestSec: 60 },
    )
    // A(90) → 换 B：max(90,60)=90
    let st = completeSet(begin(s, 0), 1000)
    expect(st.restTotalMs).toBe(90_000)
    // B(30) → 换 C：max(30,60)=60
    st = completeSet(begin(skipRest(st, 2000), 2000), 3000)
    expect(st.restTotalMs).toBe(60_000)
  })

  it('轮转模式下跳过整个动作，接着走下一个动作而不是跳到下一圈', () => {
    const s = createTrainState(snap('circuit', three()), OPTS)
    const st = skipExercise(begin(s, 0), 1000)
    expect([st.exIndex, st.setIndex]).toEqual([1, 0])
  })

  it('快照没写模式时按顺序训练处理（老会话兼容）', () => {
    const legacy = snap('sequence', three())
    delete (legacy as { mode?: string }).mode
    expect(createTrainState(legacy, OPTS).mode).toBe('sequence')
  })
})

/* ------------------------------ 单练（v1.13） ------------------------------ */

describe('单练：只练一个动作', () => {
  const settings: Settings = { ...DEFAULT_SETTINGS }

  const mkEx = (id: string, name: string, sets: number) => ({
    id,
    order: 0,
    name,
    tag: '训练' as const,
    rawScheme: `10次×${sets}组`,
    metric: 'reps' as const,
    value: 10,
    unitLabel: '次',
    sets,
    perSide: false,
    restSec: 60,
    restSecRaw: '60',
    restNeedsConfirm: false,
    leadInSec: 3,
    cues: '',
    substitutes: [],
    needsConfirm: [],
  })

  const makeDay = (): DayPlan => ({
    id: 'day-1',
    weekday: 1,
    isRestDay: false,
    title: '腿日',
    exercises: [mkEx('e1', '深蹲', 3), mkEx('e2', '腿举', 2)],
  })

  const makePlan = (trainMode?: 'circuit'): Plan => ({
    id: 'p1',
    name: '计划',
    sourceType: 'manual',
    importedAt: 0,
    isActive: true,
    days: [],
    ...(trainMode ? { trainMode } : {}),
  })

  it('快照只含这一个动作，组数与它对齐，dayPlanId 仍指向原计划日', () => {
    const day = makeDay()
    const s = createSoloSession(makePlan(), day, day.exercises[0], settings, '2026-11-30', 1000)
    expect(s.solo).toBe(true)
    expect(s.snapshot.exercises).toHaveLength(1)
    expect(s.snapshot.exercises[0].name).toBe('深蹲')
    expect(s.records).toHaveLength(3)
    expect(s.dayPlanId).toBe('day-1')
    expect(s.snapshot.dayTitle).toBe('深蹲')
  })

  it('轮转方案下单练也固定走顺序型，避免显示「第 1/3 圈」', () => {
    const day = makeDay()
    const s = createSoloSession(makePlan('circuit'), day, day.exercises[1], settings, '2026-11-30', 1000)
    expect(s.snapshot.mode).toBe('sequence')
  })

  it('单练替换方案：名字/量/组数/休息取替换方案的，标签沿用原动作', () => {
    const day = makeDay()
    const base = day.exercises[0]
    const sub = {
      label: '居家',
      name: '跪姿宽距俯卧撑',
      metric: 'reps' as const,
      value: 15,
      unitLabel: '次',
      sets: 4,
      restSec: 45,
      perSide: false,
      rawText: '居家替换：跪姿宽距俯卧撑 15次×4组',
    }
    const s = createSubstituteSoloSession(makePlan(), day, base, sub, settings, 'w', 1000)
    expect(s.solo).toBe(true)
    expect(s.snapshot.exercises).toHaveLength(1)
    expect(s.snapshot.exercises[0].name).toBe('跪姿宽距俯卧撑')
    expect(s.snapshot.exercises[0].sets).toBe(4)
    expect(s.snapshot.exercises[0].restSec).toBe(45)
    expect(s.snapshot.exercises[0].tag).toBe(base.tag)
    expect(s.snapshot.exercises[0].cues).toBe('')
    expect(s.records).toHaveLength(4)
    expect(s.snapshot.dayTitle).toBe('跪姿宽距俯卧撑')
  })

  it('单练替换方案：分侧动作要分左右（原来写死成不分侧）', () => {
    const day = makeDay()
    const base = day.exercises[0]
    const sub = {
      label: '居家',
      name: '扶墙单腿RDL',
      metric: 'reps' as const,
      value: 12,
      unitLabel: '次',
      sets: 3,
      restSec: 60,
      perSide: true,
      rawText: '居家替换：扶墙单腿RDL 12次×3组',
    }
    const s = createSubstituteSoloSession(makePlan(), day, base, sub, settings, 'w', 1000)
    expect(s.snapshot.exercises[0].perSide).toBe(true)
    // 方案文本也要带上「每侧」，否则编辑器再打开时会丢掉这个信息
    expect(s.snapshot.exercises[0].rawScheme).toContain('每侧')
  })

  it('单练不参与当天进度：latestSessionFor 只认整套训练', () => {
    const day = makeDay()
    const full = { ...createSession(makePlan(), day, settings, 'w', 1000), status: 'finished' as const }
    const solo = {
      ...createSoloSession(makePlan(), day, day.exercises[0], settings, 'w', 2000),
      status: 'finished' as const,
    }
    // 单练更晚，但日进度仍取整套训练那次
    expect(latestSessionFor([full, solo], 'day-1', 'w')?.id).toBe(full.id)
    // 只有单练时，当天没有可展示的整套进度
    expect(latestSessionFor([solo], 'day-1', 'w')).toBeUndefined()
  })
})

/* ------------------------------ 跳过时的收尾提示 ------------------------------ */

describe('跳过训练段最后一步，仍要保留「训练完成」的过渡', () => {
  const OPTS = {
    weekKey: '2026-12-07',
    transitionRestSec: 60,
    vibrateOnTimeUp: false,
    soundOn: false,
    startedAt: 0,
  }

  const ex = (id: string, name: string, tag: '热身' | '训练' | '拉伸', sets = 2) => ({
    exerciseId: id,
    name,
    tag,
    metric: 'reps' as const,
    value: 10,
    unitLabel: '次',
    sets,
    restSec: 60,
    leadInSec: 0,
    perSide: false,
    rawScheme: `10次×${sets}组`,
    cues: '',
    substitutes: [],
  })

  const snap = (list: ReturnType<typeof ex>[]): SessionSnapshot => ({
    planId: 'p',
    planName: '收尾',
    dayTitle: '收尾',
    weekday: 1,
    mode: 'sequence',
    exercises: list,
  })

  it('跳过训练段的最后一组 → 进过渡休息，拉伸提示不会消失', () => {
    let st = createTrainState(snap([ex('e1', '深蹲', '训练'), ex('e2', '胸部拉伸', '拉伸')]), OPTS)
    st = begin(st, 0)
    st = completeSet(st, 1000) // 第 1 组做完 → 组间休息
    expect(st.phase).toBe('REST')
    st = skipRest(st, 2000) // 第 2 组就绪
    expect(st.setIndex).toBe(1)
    st = skipSet(st, 3000) // 跳过最后一组
    expect(st.phase).toBe('TRANSITION_REST')
    expect(st.exIndex).toBe(1)
    expect(st.restKind).toBe('transition')
  })

  it('跳过整个训练动作 → 同样进过渡休息', () => {
    let st = createTrainState(snap([ex('e1', '深蹲', '训练'), ex('e2', '胸部拉伸', '拉伸')]), OPTS)
    st = begin(st, 0)
    st = skipExercise(st, 1000)
    expect(st.phase).toBe('TRANSITION_REST')
    expect(st.exIndex).toBe(1)
  })

  it('跳过中间的训练动作（下一个还是训练）→ 不插休息，直接到就绪态', () => {
    const s = snap([ex('e1', '深蹲', '训练'), ex('e2', '卧推', '训练'), ex('e3', '胸部拉伸', '拉伸')])
    let st = createTrainState(s, OPTS)
    st = begin(st, 0)
    st = skipExercise(st, 1000)
    expect(st.phase).toBe('SET_READY')
    expect(st.exIndex).toBe(1)
  })

  it('同动作还有下一组时，跳过本组仍不插休息', () => {
    let st = createTrainState(snap([ex('e1', '深蹲', '训练', 3), ex('e2', '胸部拉伸', '拉伸')]), OPTS)
    st = begin(st, 0)
    st = skipSet(st, 1000)
    expect(st.phase).toBe('SET_READY')
    expect(st.exIndex).toBe(0)
    expect(st.setIndex).toBe(1)
  })
})

/* ------------------------------ 每侧动作（v1.15） ------------------------------ */

describe('每侧动作：换边', () => {
  const OPTS = {
    weekKey: '2026-11-30',
    transitionRestSec: 60,
    vibrateOnTimeUp: false,
    soundOn: false,
    startedAt: 0,
  }

  const sideSnap = (metric: 'duration' | 'reps', value: number, sets = 2): SessionSnapshot => ({
    planId: 'p',
    planName: '每侧',
    dayTitle: '每侧',
    weekday: 1,
    mode: 'sequence',
    exercises: [
      {
        exerciseId: 'e1',
        name: '侧平板支撑',
        tag: '训练',
        metric,
        value,
        unitLabel: metric === 'duration' ? '秒' : '次',
        sets,
        restSec: 0,
        leadInSec: 0,
        perSide: true,
        rawScheme: `${value}${metric === 'duration' ? '秒' : '次'}×${sets}组`,
        cues: '',
        substitutes: [],
      },
    ],
  })

  it('左侧做完只换边：不推进组数，也不算这组完成，并直接起跑右侧', () => {
    let st = begin(createTrainState(sideSnap('reps', 10), OPTS), 0)
    expect(st.phase).toBe('SET_ACTIVE')
    st = completeSet(st, 1000)
    expect(st.side).toBe(1)
    expect(st.setIndex).toBe(0)
    // 换边后不用再点「开始」：leadInSec=0 的次数型直接进右侧进行中
    expect(st.phase).toBe('SET_ACTIVE')
    expect(st.exercises[0].setStatus[0]).toBe('pending')
  })

  it('换边直接进 3-2-1：不用点第二次开始', () => {
    const snap = sideSnap('duration', 30)
    snap.exercises[0].leadInSec = 3
    let st = begin(createTrainState(snap, OPTS), 0)
    st = tick(st, 3600) // 左侧 3-2-1 走完，进入计时
    expect(st.phase).toBe('SET_TIMING')
    st = completeSet(st, 4000)
    expect(st.side).toBe(1)
    expect(st.phase).toBe('SET_LEADIN')
    expect(st.leadInEndAt).toBe(7000)
  })

  it('换边不覆盖这一组的开始时刻（时长不该只算右半边）', () => {
    const snap = sideSnap('duration', 30)
    snap.exercises[0].leadInSec = 0
    let st = begin(createTrainState(snap, OPTS), 0)
    expect(st.exercises[0].setStartedAt[0]).toBe(0)
    st = tick(st, 30_000) // 左侧到点
    st = completeSet(st, 31_000) // 用户点完成 → 换边并起跑右侧
    expect(st.side).toBe(1)
    expect(st.exercises[0].setStartedAt[0]).toBe(0)
  })

  it('右侧做完才算一组完成，下一组回到左侧', () => {
    let st = begin(createTrainState(sideSnap('reps', 10), OPTS), 0)
    st = completeSet(st, 1000) // 左侧
    st = completeSet(begin(st, 2000), 3000) // 右侧
    expect(st.exercises[0].setStatus[0]).toBe('done')
    expect(st.setIndex).toBe(1)
    expect(st.side).toBe(0)
  })

  it('计时到点后停在左侧等「完成」，不自动换边', () => {
    let st = begin(createTrainState(sideSnap('duration', 30), OPTS), 0)
    expect(st.phase).toBe('SET_TIMING')
    st = tick(st, 30_000)
    expect(st.phase).toBe('SET_TIMEUP')
    expect(st.side).toBe(0)
    // 以前这里 2.5 秒后会自己换边，现在必须等用户点完成
    st = tick(st, 60_000)
    expect(st.side).toBe(0)
    expect(st.phase).toBe('SET_TIMEUP')
    expect(st.setIndex).toBe(0)
    // 点了完成才换到右侧，并直接起跑
    st = completeSet(st, 61_000)
    expect(st.side).toBe(1)
    expect(st.phase).toBe('SET_TIMING')
    expect(st.setIndex).toBe(0)
  })

  it('手动换边：随时可换，重复点不会出错', () => {
    let st = begin(createTrainState(sideSnap('duration', 30), OPTS), 0)
    st = switchSide(st, 5000)
    expect(st.side).toBe(1)
    expect(st.phase).toBe('SET_READY')
    // 已经是右侧，再点无效
    expect(switchSide(st, 6000).side).toBe(1)
  })

  it('左侧时跳过本组：整组跳过（不是只跳过左半边），下一组仍从左侧开始', () => {
    let st = begin(createTrainState(sideSnap('reps', 10), OPTS), 0)
    expect(st.side).toBe(0)
    st = skipSet(st, 1000)
    expect(st.exercises[0].setStatus[0]).toBe('skipped')
    expect(st.setIndex).toBe(1)
    expect(st.side).toBe(0)
  })

  it('右侧时跳过本组：同样整组跳过，且不会把左半边算成完成', () => {
    let st = begin(createTrainState(sideSnap('reps', 10), OPTS), 0)
    st = switchSide(st, 500) // 先换到右侧
    expect(st.side).toBe(1)
    st = skipSet(begin(st, 1000), 2000)
    expect(st.exercises[0].setStatus[0]).toBe('skipped')
    expect(st.setIndex).toBe(1)
    expect(st.side).toBe(0)
  })

  it('跳过动作：整组全跳过，下一个动作从左侧开始', () => {
    const two = sideSnap('reps', 10)
    const snap2: SessionSnapshot = {
      ...two,
      exercises: [
        { ...two.exercises[0], sets: 2 },
        { ...two.exercises[0], exerciseId: 'e2', name: '单腿臀桥', sets: 2 },
      ],
    }
    let st = begin(createTrainState(snap2, OPTS), 0)
    st = switchSide(st, 500) // 做到右侧再跳过
    st = skipExercise(st, 1000)
    expect(st.exercises[0].setStatus).toEqual(['skipped', 'skipped'])
    expect(st.exIndex).toBe(1)
    expect(st.setIndex).toBe(0)
    expect(st.side).toBe(0)
  })

  it('非每侧动作不受影响：一次完成直接推进', () => {
    const plain: SessionSnapshot = {
      ...sideSnap('reps', 10),
      exercises: [{ ...sideSnap('reps', 10).exercises[0], perSide: false }],
    }
    let st = begin(createTrainState(plain, OPTS), 0)
    st = completeSet(st, 1000)
    expect(st.setIndex).toBe(1)
    expect(st.exercises[0].setStatus[0]).toBe('done')
  })

  it('替换成不分侧的动作：侧别关掉，当前右侧退回左侧', () => {
    const snap = sideSnap('reps', 10)
    snap.exercises[0].substitutes = [
      {
        label: '居家',
        name: '平板支撑',
        metric: 'duration',
        value: 30,
        unitLabel: '秒',
        sets: 2,
        restSec: 30,
        perSide: false,
        rawText: '居家替换：平板支撑 30秒×2组',
      },
    ]
    let st = begin(createTrainState(snap, OPTS), 0)
    st = switchSide(st, 500) // 先换到右侧
    expect(st.side).toBe(1)
    const r = switchSubstitute(st, '居家', 1000)
    expect(r.state.exercises[0].name).toBe('平板支撑')
    expect(r.state.exercises[0].perSide).toBe(false)
    expect(r.state.side).toBe(0)
  })

  it('替换成同样分侧的动作：继续分左右', () => {
    const snap = sideSnap('reps', 10)
    snap.exercises[0].substitutes = [
      {
        label: '居家',
        name: '单臂划船',
        metric: 'reps',
        value: 12,
        unitLabel: '次',
        sets: 2,
        restSec: 30,
        perSide: true,
        rawText: '居家替换：单臂划船 12次×2组（每侧）',
      },
    ]
    const st = createTrainState(snap, OPTS)
    const r = switchSubstitute(st, '居家', 1000)
    expect(r.state.exercises[0].perSide).toBe(true)
  })

  it('换回原动作：侧别恢复成原动作的', () => {
    const snap = sideSnap('reps', 10)
    snap.exercises[0].substitutes = [
      {
        label: '居家',
        name: '平板支撑',
        metric: 'duration',
        value: 30,
        unitLabel: '秒',
        sets: 2,
        restSec: 30,
        perSide: false,
        rawText: '居家替换：平板支撑 30秒×2组',
      },
    ]
    let st = switchSubstitute(createTrainState(snap, OPTS), '居家', 1000).state
    expect(st.exercises[0].perSide).toBe(false)
    st = switchSubstitute(st, null, 2000).state
    expect(st.exercises[0].name).toBe('侧平板支撑')
    expect(st.exercises[0].perSide).toBe(true)
  })
})

/* ---------------------- 热身 / 拉伸段内部的切换休息（v1.15.12） ---------------------- */

describe('热身段 / 拉伸段内部切换固定休息 15 秒', () => {
  const OPTS = {
    weekKey: '2026-12-14',
    transitionRestSec: 60,
    vibrateOnTimeUp: false,
    soundOn: false,
    startedAt: 0,
  }

  const ex = (id: string, tag: '热身' | '训练' | '拉伸', sets = 1, restSec = 90) => ({
    exerciseId: id,
    name: id,
    tag,
    metric: 'reps' as const,
    value: 10,
    unitLabel: '次',
    sets,
    restSec,
    leadInSec: 0,
    perSide: false,
    rawScheme: `10次×${sets}组`,
    cues: '',
    substitutes: [],
  })

  const snap = (list: ReturnType<typeof ex>[]): SessionSnapshot => ({
    planId: 'p',
    planName: '分段',
    dayTitle: '分段',
    weekday: 1,
    mode: 'sequence',
    exercises: list,
  })

  /** 做完当前这一组（只适用于 1 组的动作） */
  function finish(st: TrainState, now: number): TrainState {
    return completeSet(begin(st, now), now + 1000)
  }

  it('热身1 → 热身2：固定 15 秒，不遵循切换动作间隔也不看动作自身休息', () => {
    const s = createTrainState(snap([ex('热身1', '热身'), ex('热身2', '热身'), ex('深蹲', '训练')]), OPTS)
    const st = finish(s, 0)
    expect(st.phase).toBe('TRANSITION_REST')
    expect(st.restTotalMs).toBe(15_000)
    expect(st.exIndex).toBe(1)
  })

  it('最后一个热身 → 训练1：仍遵循切换动作间隔（max(动作休息, 过渡休息)）', () => {
    const s = createTrainState(
      snap([ex('热身1', '热身'), ex('热身2', '热身', 1, 30), ex('深蹲', '训练')]),
      OPTS,
    )
    let st = finish(s, 0) // 热身1 → 热身2，15s
    st = skipRest(st, 20_000)
    st = finish(st, 30_000) // 热身2 → 训练1
    expect(st.phase).toBe('TRANSITION_REST')
    expect(st.exIndex).toBe(2)
    // max(30, 60) = 60
    expect(st.restTotalMs).toBe(60_000)
  })

  it('最后一个训练 → 拉伸1：遵循切换动作间隔，且仍进过渡休息（保留「休息一下再拉伸」入口）', () => {
    const s = createTrainState(
      snap([ex('深蹲', '训练', 1, 30), ex('拉伸1', '拉伸')]),
      OPTS,
    )
    const st = finish(s, 0)
    expect(st.phase).toBe('TRANSITION_REST')
    expect(st.restKind).toBe('transition')
    expect(st.exIndex).toBe(1)
    expect(st.restTotalMs).toBe(60_000)
  })

  it('拉伸1 → 拉伸2：固定 15 秒', () => {
    const s = createTrainState(
      snap([ex('深蹲', '训练'), ex('拉伸1', '拉伸'), ex('拉伸2', '拉伸')]),
      OPTS,
    )
    let st = finish(s, 0)
    st = skipRest(st, 100_000)
    st = finish(st, 110_000) // 拉伸1 → 拉伸2
    expect(st.phase).toBe('TRANSITION_REST')
    expect(st.restTotalMs).toBe(15_000)
    expect(st.exIndex).toBe(2)
  })

  it('同一热身动作的多组之间仍用动作自身的组间休息，不套 15 秒', () => {
    const s = createTrainState(snap([ex('热身1', '热身', 2, 40), ex('热身2', '热身')]), OPTS)
    const st = finish(s, 0)
    expect(st.phase).toBe('REST')
    expect(st.restTotalMs).toBe(40_000)
    expect(st.setIndex).toBe(1)
  })
})

/* ------------------------------ 分段进度（v1.15.13） ------------------------------ */

describe('tagProgress：按热身 / 训练 / 拉伸分段汇总组进度', () => {
  const OPTS = {
    weekKey: '2026-12-21',
    transitionRestSec: 60,
    vibrateOnTimeUp: false,
    soundOn: false,
    startedAt: 0,
  }
  const ex = (id: string, tag: '热身' | '训练' | '拉伸', sets: number) => ({
    exerciseId: id,
    name: id,
    tag,
    metric: 'reps' as const,
    value: 10,
    unitLabel: '次',
    sets,
    restSec: 0,
    leadInSec: 0,
    perSide: false,
    rawScheme: `10次×${sets}组`,
    cues: '',
    substitutes: [],
  })
  const snap = (list: ReturnType<typeof ex>[]): SessionSnapshot => ({
    planId: 'p',
    planName: '分段',
    dayTitle: '分段',
    weekday: 1,
    mode: 'sequence',
    exercises: list,
  })

  it('只返回实际出现的标签，按热身→训练→拉伸顺序', () => {
    const s = createTrainState(snap([ex('w1', '热身', 1), ex('t1', '训练', 2), ex('s1', '拉伸', 1)]), OPTS)
    expect(tagProgress(s).map((x) => x.tag)).toEqual(['热身', '训练', '拉伸'])
    expect(tagProgress(s).map((x) => x.total)).toEqual([1, 2, 1])
  })

  it('done / skipped 分别统计，跳过不计入 done', () => {
    let st = createTrainState(snap([ex('t1', '训练', 2), ex('t2', '训练', 1)]), OPTS)
    st = completeSet(begin(st, 0), 1000) // 第 1 组完成
    st = skipRest(st, 2000)
    st = skipSet(st, 3000) // 第 2 组跳过
    st = skipRest(st, 4000)
    st = completeSet(begin(st, 5000), 6000) // t2 完成
    const p = tagProgress(st)[0]
    expect(p.total).toBe(3)
    expect(p.done).toBe(2)
    expect(p.skipped).toBe(1)
  })
})

/* ------------------------------ 语音控制（v1.16） ------------------------------ */

describe('语音控制：关键词匹配与阶段门控', () => {
  it('「换边」的各种说法都能识别', () => {
    expect(matchVoiceCommand('换边')).toBe('swap')
    expect(matchVoiceCommand('换一边')).toBe('swap')
    expect(matchVoiceCommand('换到另一边')).toBe('swap')
    expect(matchVoiceCommand('换 边')).toBe('swap')
    expect(matchVoiceCommand('换边！')).toBe('swap')
  })

  it('「下一组 / 完成」能识别，「换边」优先于「完成」', () => {
    expect(matchVoiceCommand('下一组')).toBe('next')
    expect(matchVoiceCommand('开始下一组')).toBe('next')
    expect(matchVoiceCommand('完成')).toBe('next')
    expect(matchVoiceCommand('下一个')).toBe('next')
    expect(matchVoiceCommand('换边完成')).toBe('swap')
  })

  it('按钮文案「开始 / 跳过休息 / 暂停 / 继续」都能识别', () => {
    expect(matchVoiceCommand('开始')).toBe('begin')
    expect(matchVoiceCommand('开始吧')).toBe('begin')
    expect(matchVoiceCommand('开始正式训练')).toBe('skip-rest')
    expect(matchVoiceCommand('跳过休息')).toBe('skip-rest')
    expect(matchVoiceCommand('跳过休息吧')).toBe('skip-rest')
    expect(matchVoiceCommand('继续拉伸')).toBe('skip-rest')
    expect(matchVoiceCommand('暂停')).toBe('pause')
    expect(matchVoiceCommand('先暂停一下')).toBe('pause')
    expect(matchVoiceCommand('继续')).toBe('resume')
  })

  it('无关的话不误触发', () => {
    expect(matchVoiceCommand('')).toBeNull()
    expect(matchVoiceCommand('下')).toBeNull()
    expect(matchVoiceCommand('下一')).toBeNull()
    expect(matchVoiceCommand('休息一下')).toBeNull()
    expect(matchVoiceCommand('今天天气不错')).toBeNull()
  })

  it('换边只在每侧动作的左侧、且已经开始做之后生效', () => {
    expect(voiceActionFor('swap', 'SET_ACTIVE', { perSide: true, side: 0 })).toBe('switch-side')
    expect(voiceActionFor('swap', 'SET_TIMING', { perSide: true, side: 0 })).toBe('switch-side')
    expect(voiceActionFor('swap', 'SET_TIMEUP', { perSide: true, side: 0 })).toBe('switch-side')
    // 就绪态还没做左侧，不响应
    expect(voiceActionFor('swap', 'SET_READY', { perSide: true, side: 0 })).toBeNull()
    // 已经在右侧 / 不分侧动作，不响应
    expect(voiceActionFor('swap', 'SET_ACTIVE', { perSide: true, side: 1 })).toBeNull()
    expect(voiceActionFor('swap', 'SET_ACTIVE', { perSide: false, side: 0 })).toBeNull()
  })

  it('下一组：就绪→开始，进行中/时间到→完成，休息结束页→开始下一组', () => {
    expect(voiceActionFor('next', 'SET_READY', { perSide: false, side: 0 })).toBe('begin')
    expect(voiceActionFor('next', 'SET_ACTIVE', { perSide: false, side: 0 })).toBe('complete')
    expect(voiceActionFor('next', 'SET_TIMING', { perSide: false, side: 0 })).toBe('complete')
    expect(voiceActionFor('next', 'SET_TIMEUP', { perSide: false, side: 0 })).toBe('complete')
    expect(voiceActionFor('next', 'REST_ALARM', { perSide: false, side: 0 })).toBe('close-alarm')
    // 休息倒计时进行中不响应，避免误跳休息
    expect(voiceActionFor('next', 'REST', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('next', 'TRANSITION_REST', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('next', 'SET_LEADIN', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('next', 'SESSION_DONE', { perSide: false, side: 0 })).toBeNull()
  })

  it('「开始」：就绪→开始，休息结束页→开始下一组，过渡休息页→跳过过渡，其他阶段不响应', () => {
    expect(voiceActionFor('begin', 'SET_READY', { perSide: false, side: 0 })).toBe('begin')
    expect(voiceActionFor('begin', 'REST_ALARM', { perSide: false, side: 0 })).toBe('close-alarm')
    expect(voiceActionFor('begin', 'TRANSITION_REST', { perSide: false, side: 0 })).toBe('skip-rest')
    // 普通组间休息按钮写的是「跳过休息」，光说「开始」不响应，避免音乐里误跳休息
    expect(voiceActionFor('begin', 'REST', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('begin', 'SET_ACTIVE', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('begin', 'SET_LEADIN', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('begin', 'SESSION_DONE', { perSide: false, side: 0 })).toBeNull()
  })

  it('「跳过休息」：只在休息 / 过渡休息阶段生效', () => {
    expect(voiceActionFor('skip-rest', 'REST', { perSide: false, side: 0 })).toBe('skip-rest')
    expect(voiceActionFor('skip-rest', 'TRANSITION_REST', { perSide: false, side: 0 })).toBe('skip-rest')
    expect(voiceActionFor('skip-rest', 'SET_READY', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('skip-rest', 'SET_ACTIVE', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('skip-rest', 'REST_ALARM', { perSide: false, side: 0 })).toBeNull()
  })

  it('「暂停 / 继续」：只在计时动作里按当前暂停状态响应', () => {
    expect(voiceActionFor('pause', 'SET_TIMING', { perSide: false, side: 0, paused: false })).toBe('pause')
    expect(voiceActionFor('pause', 'SET_TIMING', { perSide: false, side: 0, paused: true })).toBeNull()
    expect(voiceActionFor('resume', 'SET_TIMING', { perSide: false, side: 0, paused: true })).toBe('resume')
    expect(voiceActionFor('resume', 'SET_TIMING', { perSide: false, side: 0, paused: false })).toBeNull()
    // 非计时阶段不响应
    expect(voiceActionFor('pause', 'SET_ACTIVE', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('pause', 'SET_READY', { perSide: false, side: 0 })).toBeNull()
    expect(voiceActionFor('resume', 'SET_ACTIVE', { perSide: false, side: 0 })).toBeNull()
    // 过渡休息页按钮写「继续拉伸」，说「继续」等同跳过过渡
    expect(voiceActionFor('resume', 'TRANSITION_REST', { perSide: false, side: 0 })).toBe('skip-rest')
    expect(voiceActionFor('resume', 'REST', { perSide: false, side: 0 })).toBeNull()
  })

  it('语音在可推进阶段和休息阶段都监听；音量键只在动作推进阶段接管', () => {
    expect(shouldListenForVoice('SET_READY')).toBe(true)
    expect(shouldListenForVoice('SET_ACTIVE')).toBe(true)
    expect(shouldListenForVoice('SET_TIMING')).toBe(true)
    expect(shouldListenForVoice('SET_TIMEUP')).toBe(true)
    expect(shouldListenForVoice('REST')).toBe(true)
    expect(shouldListenForVoice('TRANSITION_REST')).toBe(true)
    expect(shouldListenForVoice('REST_ALARM')).toBe(true)
    expect(shouldListenForVoice('SET_LEADIN')).toBe(false)
    expect(shouldListenForVoice('SESSION_DONE')).toBe(false)

    expect(shouldCaptureKeys('SET_READY')).toBe(true)
    expect(shouldCaptureKeys('SET_ACTIVE')).toBe(true)
    expect(shouldCaptureKeys('SET_TIMING')).toBe(true)
    expect(shouldCaptureKeys('SET_TIMEUP')).toBe(true)
    expect(shouldCaptureKeys('REST_ALARM')).toBe(true)
    // 休息时音量键留给系统调音量
    expect(shouldCaptureKeys('REST')).toBe(false)
    expect(shouldCaptureKeys('TRANSITION_REST')).toBe(false)
    expect(shouldCaptureKeys('SET_LEADIN')).toBe(false)
    expect(shouldCaptureKeys('SESSION_DONE')).toBe(false)
  })

  it('免手控制与二次确认开关默认关闭，只认布尔 true', () => {
    const def = sanitizeSettings({} as never)
    expect(def.voiceControlOn).toBe(false)
    expect(def.keyControlOn).toBe(false)
    expect(def.confirmSkipSwapOn).toBe(false)
    expect(sanitizeSettings({ keyControlOn: true } as never).keyControlOn).toBe(true)
    expect(sanitizeSettings({ keyControlOn: 'true' } as never).keyControlOn).toBe(false)
    expect(sanitizeSettings({ voiceControlOn: 1 } as never).voiceControlOn).toBe(false)
    expect(sanitizeSettings({ confirmSkipSwapOn: true } as never).confirmSkipSwapOn).toBe(true)
    expect(sanitizeSettings({ confirmSkipSwapOn: 'yes' } as never).confirmSkipSwapOn).toBe(false)
  })
})

describe('导入：周八 / 周九 / 周十（超出每周 7 天）', () => {
  it('parseWeekday 能识别 8~10 并标记为超范围', () => {
    expect(parseWeekday('周八')).toBe(8)
    expect(parseWeekday('周九')).toBe(9)
    expect(parseWeekday('周十')).toBe(10)
    expect(parseWeekday('星期十')).toBe(10)
    expect(parseWeekday('8')).toBe(8)
    expect(isOutOfRangeWeekday(8)).toBe(true)
    expect(isOutOfRangeWeekday(10)).toBe(true)
    expect(isOutOfRangeWeekday(7)).toBe(false)
    expect(isOutOfRangeWeekday(null)).toBe(false)
  })

  it('Markdown 里周八/九/十不静默归入上一天，而是给出警告并忽略该天', () => {
    const md = [
      '# 周一：推日',
      '### 训练',
      '| 动作名称 | 方案 | 休息（s） |',
      '|---|---|---|',
      '| 卧推 | 10次×3组 | 60 |',
      '# 周八：加练',
      '### 训练',
      '| 动作名称 | 方案 | 休息（s） |',
      '|---|---|---|',
      '| 周八动作 | 10次×2组 | 60 |',
      '# 周九：加练',
      '### 训练',
      '| 动作名称 | 方案 | 休息（s） |',
      '|---|---|---|',
      '| 周九动作 | 10次×2组 | 60 |',
      '# 周十：加练',
      '### 训练',
      '| 动作名称 | 方案 | 休息（s） |',
      '|---|---|---|',
      '| 周十动作 | 10次×2组 | 60 |',
      '# 周二：拉日',
      '### 训练',
      '| 动作名称 | 方案 | 休息（s） |',
      '|---|---|---|',
      '| 划船 | 10次×3组 | 60 |',
    ].join('\n')
    const doc = parseMarkdownPlan(md, '测试')
    expect(doc.days.map((d) => d.weekday)).toEqual([1, 2])
    expect(doc.days[0].rows.map((r) => r.name)).toEqual(['卧推'])
    expect(doc.days[1].rows.map((r) => r.name)).toEqual(['划船'])
    expect(doc.warnings.some((w) => /周八.*超出每周 7 天/.test(w))).toBe(true)
    expect(doc.warnings.some((w) => /周九.*超出每周 7 天/.test(w))).toBe(true)
    expect(doc.warnings.some((w) => /周十.*超出每周 7 天/.test(w))).toBe(true)
    expect(doc.days[0].rows.some((r) => r.name === '周八动作')).toBe(false)
  })

  it('Excel 里周八/九/十行被跳过并警告，合法行照常导入', () => {
    const table: SheetTable = {
      sheetName: '训练计划',
      headerRow: 0,
      headers: ['星期', '标签', '动作名称', '方案', '休息(s)'],
      rows: [
        ['周一', '训练', '卧推', '10次×3组', '60'],
        ['周八', '训练', '周八动作', '10次×2组', '60'],
        ['周九', '训练', '周九动作', '10次×2组', '60'],
        ['周十', '训练', '周十动作', '10次×2组', '60'],
        ['周二', '训练', '划船', '10次×3组', '60'],
      ],
      weekdayFromName: null,
      mapping: { weekday: 0, tag: 1, name: 2, scheme: 3, rest: 4 },
    }
    const doc = tableToDoc([table], '测试')
    expect(doc.days.map((d) => d.weekday)).toEqual([1, 2])
    expect(doc.days[0].rows.map((r) => r.name)).toEqual(['卧推'])
    expect(doc.days[1].rows.map((r) => r.name)).toEqual(['划船'])
    expect(doc.warnings.some((w) => /周八.*超出每周 7 天/.test(w))).toBe(true)
    expect(doc.warnings.some((w) => /周九.*超出每周 7 天/.test(w))).toBe(true)
    expect(doc.warnings.some((w) => /周十.*超出每周 7 天/.test(w))).toBe(true)
  })

  it('Excel 整张表叫周八且没有星期列：整表忽略并提示，不并进周一', () => {
    const table: SheetTable = {
      sheetName: '周八',
      headerRow: 0,
      headers: ['标签', '动作名称', '方案', '休息(s)'],
      rows: [['训练', '周八动作', '10次×2组', '60']],
      weekdayFromName: null,
      mapping: { tag: 0, name: 1, scheme: 2, rest: 3 },
    }
    const doc = tableToDoc([table], '测试')
    expect(doc.days).toHaveLength(0)
    expect(doc.warnings.some((w) => /周八.*超出每周 7 天/.test(w))).toBe(true)
    expect(doc.warnings.some((w) => /没有星期信息/.test(w))).toBe(false)
  })
})

describe('自定义计时（临时表外动作）', () => {
  const now = new Date(2026, 11, 26, 10, 0, 0).getTime() // 周六
  const base = {
    name: '腿部拉伸',
    tag: '拉伸' as const,
    metric: 'duration' as const,
    value: 30,
    sets: 2,
    perSide: true,
    restSec: 10,
  }

  it('createCustomSession 复用会话结构：单动作、单练、自定义标记、记录铺好', () => {
    const s = createCustomSession(base, DEFAULT_SETTINGS, '2026-12-21', now)
    expect(s.custom).toBe(true)
    expect(s.solo).toBe(true)
    expect(s.planId).toBe('custom')
    expect(s.dayPlanId.startsWith('custom-')).toBe(true)
    expect(s.snapshot.planName).toBe('自定义计时')
    expect(s.snapshot.dayTitle).toBe('腿部拉伸')
    expect(s.snapshot.weekday).toBe(6)
    expect(s.snapshot.mode).toBe('sequence')
    expect(s.snapshot.exercises).toHaveLength(1)
    expect(s.snapshot.exercises[0]).toMatchObject({
      name: '腿部拉伸',
      tag: '拉伸',
      metric: 'duration',
      value: 30,
      unitLabel: '秒',
      sets: 2,
      perSide: true,
      restSec: 10,
      rawScheme: '30秒×2组（每侧）',
    })
    expect(s.records).toHaveLength(2)
    expect(s.records.every((r) => r.status === 'pending')).toBe(true)
    // 快照能直接喂给现有状态机
    const st = createTrainState(s.snapshot, {
      weekKey: s.weekKey,
      transitionRestSec: 0,
      vibrateOnTimeUp: false,
      soundOn: false,
      startedAt: now,
    })
    expect(st.phase).toBe('SET_READY')
    expect(totalSets(st)).toBe(2)
    // 不参与当天计划进度
    expect(latestSessionFor([s], s.dayPlanId, '2026-12-21')).toBeUndefined()
  })

  it('normalizeCustomInput 兜底与限幅', () => {
    expect(
      normalizeCustomInput({
        name: '  ',
        tag: '拉伸',
        metric: 'duration',
        value: 0,
        sets: -3,
        perSide: 'x' as never,
        restSec: -5,
      }),
    ).toEqual({
      name: '自定义动作',
      tag: '拉伸',
      metric: 'duration',
      value: 1,
      sets: 1,
      perSide: false,
      restSec: 0,
    })
    expect(
      normalizeCustomInput({
        name: '俯卧撑',
        tag: '训练',
        metric: 'reps',
        value: 9999,
        sets: 1000,
        perSide: true,
        restSec: 9999,
      }),
    ).toMatchObject({ value: 999, sets: 99, restSec: 600, perSide: true })
  })

  it('sanitizeSession 保留 custom 标记', () => {
    const s = createCustomSession(base, DEFAULT_SETTINGS, '2026-12-21', now)
    const back = sanitizeSession(JSON.parse(JSON.stringify(s)))
    expect(back?.custom).toBe(true)
    expect(back?.solo).toBe(true)
    expect(back?.snapshot.exercises[0].name).toBe('腿部拉伸')
  })

  it('完成后不计入训练历史 / 统计，也不影响当天计划进度', () => {
    const s = createCustomSession(base, DEFAULT_SETTINGS, '2026-12-21', now)
    const done = {
      ...s,
      status: 'finished' as const,
      endedAt: now + 60_000,
      records: s.records.map((r) => ({
        ...r,
        status: 'done' as const,
        startedAt: now,
        completedAt: now + 1000,
      })),
    }
    // 结果页自己仍能算完成率，但训练统计 / 历史里不计入
    expect(progressOfSession(done).percent).toBe(100)
    expect(overallStats([done]).sessions).toBe(0)
    expect(overallStats([done]).doneSets).toBe(0)
    expect(recentWeeks([done], 4, 0, new Date(now)).every((w) => w.sessions === 0)).toBe(true)
    expect(latestSessionFor([done], done.dayPlanId, '2026-12-21')).toBeUndefined()
  })
})
