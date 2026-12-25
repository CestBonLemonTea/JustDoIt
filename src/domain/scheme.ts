/**
 * 「方案」自由文本解析 —— 决策二 / 附录 A
 * 优先级：组数（必须） > 休息（必须） > 动作类型（必须） > 时长型时长（必须） > 次数（尽力） > 每侧（尽力）
 * 解析结果永远可被用户覆盖；失败时按附录 A.4 兜底并标记待确认。
 */
import type { Metric, Substitute, Tag } from './types'

export interface ParsedScheme {
  metric: Metric
  value: number
  unitLabel: string
  sets: number
  perSide: boolean
  /** 需要用户确认的字段：'sets' | 'value' | 'scheme' */
  needsConfirm: string[]
}

const SETS_RE = /(\d+)\s*组/
const DURATION_RE = /(\d+(?:\.\d+)?)\s*(分钟|分|min|秒|s(?![a-zA-Z]))/
const REPS_RE = /(\d+(?:\.\d+)?)\s*(次|圈|个|米|m(?![a-zA-Z]))/
// 单侧动作的各种写法：每侧 / 每边 / 单侧 / 每腿 / 每只 / 单手…
const SIDE_WORDS = '每侧|每边|单侧|单边|每腿|每只|单手|单腿|单脚|单臂|左右各'
const PER_SIDE_RE = new RegExp(`[（(]\\s*(${SIDE_WORDS})\\s*[）)]|${SIDE_WORDS}`)
/**
 * 动作名里带这些词，本身就是单侧动作 —— 「单腿臀桥 10次×3组」
 * 方案里不会写「每侧」，但实际就是左右各做一遍。
 * 注意只认这几个搭配：「单杠」不是单侧动作，别误伤。
 */
const SINGLE_SIDE_NAME_RE = /单(边|侧|腿|手|脚|臂)/
const REST_RANGE_RE = /(\d+)\s*[-~～到至]\s*(\d+)/

/** 动作名是否暗示「左右各做一遍」 */
export function nameImpliesPerSide(name: string): boolean {
  return SINGLE_SIDE_NAME_RE.test(name || '')
}

const DURATION_UNITS: Record<string, string> = {
  分钟: '分钟',
  分: '分钟',
  min: '分钟',
  秒: '秒',
  s: '秒',
}

/** 解析 "15次×4组" / "保持35秒×2组（每侧）" / "2分钟" / "5次深慢呼吸×2组" */
export function parseScheme(raw: string): ParsedScheme {
  const text = (raw || '').replace(/\s+/g, ' ').trim()
  const needsConfirm: string[] = []

  let sets = 1
  const setsMatch = text.match(SETS_RE)
  if (setsMatch) {
    sets = parseInt(setsMatch[1], 10)
  } else {
    needsConfirm.push('sets')
  }

  const perSide = PER_SIDE_RE.test(text)

  const durMatch = text.match(DURATION_RE)
  if (durMatch) {
    let value = parseFloat(durMatch[1])
    const unit = DURATION_UNITS[durMatch[2].toLowerCase()] ?? durMatch[2]
    if (unit === '分钟') value = Math.round(value * 60)
    if (!value || value <= 0) {
      needsConfirm.push('value')
      value = 30
    }
    return { metric: 'duration', value, unitLabel: '秒', sets, perSide, needsConfirm }
  }

  const repsMatch = text.match(REPS_RE)
  if (repsMatch) {
    const value = parseFloat(repsMatch[1])
    return {
      metric: 'reps',
      value: Number.isFinite(value) && value > 0 ? value : 1,
      unitLabel: repsMatch[2] === 'm' ? '米' : repsMatch[2],
      sets,
      perSide,
      needsConfirm,
    }
  }

  // 完全无法解析：按 A.4 兜底
  needsConfirm.push('scheme')
  return { metric: 'reps', value: 1, unitLabel: '次', sets, perSide, needsConfirm }
}

export interface ParsedRest {
  restSec: number
  restSecRaw: string
  restNeedsConfirm: boolean
}

/** 休息字段必须是单一数字；区间取下限并标「需确认」 */
export function parseRest(raw: string | number | undefined | null): ParsedRest {
  const rawText = raw === undefined || raw === null ? '' : String(raw).trim()
  if (rawText === '') return { restSec: 60, restSecRaw: '', restNeedsConfirm: false }

  const range = rawText.match(REST_RANGE_RE)
  if (range) {
    const lower = parseInt(range[1], 10)
    return { restSec: lower, restSecRaw: rawText, restNeedsConfirm: true }
  }

  const num = rawText.match(/\d+/)
  if (num) {
    const v = parseInt(num[0], 10)
    const clean = /^\d+$/.test(rawText)
    return { restSec: v, restSecRaw: rawText, restNeedsConfirm: !clean }
  }

  return { restSec: 60, restSecRaw: rawText, restNeedsConfirm: true }
}

/** 标签三选一，识别失败归入「训练」（附录 B.2） */
export function normalizeTag(raw: string | undefined | null): Tag {
  const t = (raw || '').trim()
  if (t.includes('热身') || t.includes('准备活动')) return '热身'
  if (t.includes('拉伸') || t.includes('放松') || t.includes('恢复')) return '拉伸'
  if (t.includes('训练')) return '训练'
  return '训练'
}

/**
 * 附录 B.4 星期映射。
 *
 * 除周一~周日外，也把「周八/周九/周十」和数字 8~10 解析出来（返回 8/9/10），
 * 交给导入层去报「超出每周 7 天」的警告——否则这些单元格会被静默忽略，
 * 行内容被合并进上一天或周一，比直接报错更难发现。
 */
export function parseWeekday(raw: string | undefined | null): number | null {
  const t = (raw || '').trim()
  if (!t) return null
  const cn = t.match(/周([一二三四五六七八九十日天])|星期([一二三四五六七八九十日天])/)
  if (cn) {
    const ch = cn[1] || cn[2]
    const map: Record<string, number> = {
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      日: 7,
      天: 7,
      八: 8,
      九: 9,
      十: 10,
    }
    return map[ch] ?? null
  }
  const en = t.match(/\b(mon|tue|wed|thu|fri|sat|sun)/i)
  if (en) {
    const map: Record<string, number> = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 }
    return map[en[1].toLowerCase()] ?? null
  }
  const n = t.match(/^(?:[1-9]|10)$/)
  if (n) return parseInt(n[0], 10)
  return null
}

/** 一周只有 7 天，超过 7 的星期（周八/九/十）导入时只警告不落地 */
export function isOutOfRangeWeekday(weekday: number | null | undefined): boolean {
  return typeof weekday === 'number' && weekday > 7
}

/* ---------------------------- 替换方案解析（附录 B.3） ---------------------------- */

const LABELS = ['居家', '出门', '办公室', '旅行', '健身房']

function splitNameAndScheme(text: string): { name: string; scheme: string } {
  const lines = text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  if (lines.length === 0) return { name: '', scheme: '' }
  if (lines.length === 1) {
    const line = lines[0]
    // "跪姿宽距俯卧撑 15次×3组" → 在数字前断开
    const m = line.match(/^(.*?)\s+((?:\d.*(?:次|秒|分钟|圈|个|米)).*)$/)
    if (m) return { name: m[1].trim(), scheme: m[2].trim() }
    return { name: line, scheme: '' }
  }
  // 多行：末尾形如 "15次×3组" 的行作为方案，其余作为动作名
  const schemeRe = /^\d+(?:\.\d+)?\s*(次|秒|分钟|圈|个|米)?/
  const last = lines[lines.length - 1]
  if (schemeRe.test(last)) {
    return { name: lines.slice(0, -1).join(' '), scheme: last }
  }
  return { name: lines.join(' '), scheme: '' }
}

function makeSubstitute(label: string, body: string): Substitute | null {
  const { name, scheme } = splitNameAndScheme(body)
  if (!name) return null
  const p = parseScheme(scheme || body)
  const rest = parseRest('')
  return {
    label,
    name,
    metric: p.metric,
    value: p.value,
    unitLabel: p.unitLabel,
    sets: p.sets,
    restSec: rest.restSec,
    /**
     * 替换动作自己写没写「每侧」，决定换过去之后还要不要分左右。
     * 名字里带「单腿/单手/单边」的也算 —— 这类动作方案里通常不会重复写「每侧」。
     */
    perSide: p.perSide || nameImpliesPerSide(name),
    rawText: `${label}替换：${body}`.replace(/\n/g, ' '),
  }
}

/**
 * 支持两种来源：
 * 1) 模板列：`居家：跪姿宽距俯卧撑 15次×3组`
 * 2) 自由文本单元格：`居家替换：xxx<br>15次×4组<br>出门替换：yyy<br>15次×3组`
 */
export function parseSubstitutes(raw: string | undefined | null): Substitute[] {
  if (!raw) return []
  const text = String(raw).replace(/<br\s*\/?>/gi, '\n').trim()
  if (!text) return []

  const markerRe = new RegExp(`(?:^|\\n)\\s*(${LABELS.join('|')})?\\s*替换\\s*[：:]`, 'g')
  const hits: Array<{ label: string; start: number; end: number }> = []
  let m: RegExpExecArray | null
  while ((m = markerRe.exec(text)) !== null) {
    hits.push({ label: m[1] || '替换', start: m.index, end: markerRe.lastIndex })
  }

  if (hits.length > 0) {
    const out: Substitute[] = []
    hits.forEach((hit, i) => {
      const bodyEnd = i + 1 < hits.length ? hits[i + 1].start : text.length
      const body = text.slice(hit.end, bodyEnd).replace(/^\n+/, '').trim()
      const sub = makeSubstitute(hit.label, body)
      if (sub) out.push(sub)
    })
    if (out.length) return out
  }

  // 模板列形态：`居家：xxx 15次×3组`
  const single = text.match(new RegExp(`^(${LABELS.join('|')})\\s*[：:]\\s*([\\s\\S]*)$`))
  if (single) {
    const sub = makeSubstitute(single[1], single[2].trim())
    return sub ? [sub] : []
  }

  const plain = makeSubstitute('替换', text)
  return plain ? [plain] : []
}

/** 目标值展示文案，如 "10圈" / "35秒" / "15次" */
export function schemeTargetLabel(ex: {
  metric: Metric
  value: number
  unitLabel: string
  perSide: boolean
}): string {
  const unit = ex.metric === 'duration' ? '秒' : ex.unitLabel || '次'
  return `${ex.value}${unit}${ex.perSide ? '（每侧）' : ''}`
}

/** 时长单位集合：次数型绝不能沿用它们，否则文本会被重新解析回计时型 */
const DURATION_UNITS_SET = new Set(['秒', '分钟', '分', 's', 'min'])

/** 次数型的单位：过滤掉残留的时长单位，兜底「次」 */
function repsUnitOf(unitLabel?: string): string {
  const u = (unitLabel || '').trim()
  return !u || DURATION_UNITS_SET.has(u) ? '次' : u
}

/** 由结构化字段生成规范文本，例如 15次×4组 / 35秒×2组（每侧） */
export function buildScheme(input: {
  metric: Metric
  value: number
  unitLabel?: string
  sets: number
  perSide: boolean
}): string {
  const v = Math.max(1, Math.round(input.value))
  const sets = Math.max(1, Math.round(input.sets))
  // 关键：切回次数型时 unitLabel 可能还是「秒」（上一步计时留下的），
  // 直接沿用会生成「15秒×3组」，解析回来又是 duration，导致切换卡死。
  const unit = input.metric === 'duration' ? '秒' : repsUnitOf(input.unitLabel)
  return `${v}${unit}×${sets}组${input.perSide ? '（每侧）' : ''}`
}

/**
 * 这句方案能不能用表单表示？
 * 判断标准：去掉空格、「（每侧）」这类修饰后，它是否就等于表单会生成的文本。
 * 像「正反各10圈×2组」去掉修饰仍是「正反各10圈×2组」，和「10圈×2组」不同 → 只能用文本框。
 */
export function canUseForm(raw: string): boolean {
  if (!raw.trim()) return true
  const parsed = parseScheme(raw)
  if (parsed.value <= 0 || parsed.sets <= 0) return false
  const strip = (t: string) =>
    t
      .replace(/\s/g, '')
      .replace(/（每侧）|每侧|每边|单侧|单边|每腿|每只|单手|单腿|单脚|单臂|左右各/g, '')
      .replace(/^保持/, '')
      .replace(/^做/, '')
  return strip(raw) === strip(buildScheme({ ...parsed, perSide: false }))
}
