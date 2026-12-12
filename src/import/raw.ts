/**
 * 导入中间层：所有来源（Markdown / Excel / 手动）先归一成 ParsedDay[]，再统一构建 Plan。
 * 这样解析器只关心"怎么读表"，业务规则（标签、组数、休息、替换）只写一遍。
 */
import { parseRest, parseScheme, parseSubstitutes, normalizeTag, nameImpliesPerSide } from '../domain/scheme'
import type { DayPlan, Exercise, Plan, SourceType, Weekday } from '../domain/types'
import { WEEKDAY_LABEL } from '../domain/types'

export interface RawRow {
  tag?: string
  name: string
  scheme: string
  rest: string
  cues: string
  /** 多个替换方案原文（模板两列 / 自由格式一列） */
  subs: string[]
}

export interface ParsedDay {
  weekday: number
  title: string
  rows: RawRow[]
}

export interface ParsedDoc {
  name: string
  days: ParsedDay[]
  warnings: string[]
}

import { uid } from '../domain/id'

export { uid }

export function normalizeText(s: string): string {
  return String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .trim()
}

export function buildExercise(row: RawRow, order: number, defaultLeadIn = 3): Exercise {
  const schemeText = normalizeText(row.scheme)
  const parsed = parseScheme(schemeText)
  const rest = parseRest(row.rest)
  const subs = row.subs
    .map((s) => normalizeText(s))
    .filter(Boolean)
    .flatMap((s) => parseSubstitutes(s))

  const needsConfirm = [...parsed.needsConfirm]
  if (rest.restNeedsConfirm) needsConfirm.push('restSec')
  if (!row.name?.trim()) needsConfirm.push('name')
  const name = normalizeText(row.name) || '未命名动作'

  return {
    id: uid('ex'),
    order,
    name,
    tag: normalizeTag(row.tag),
    rawScheme: schemeText,
    metric: parsed.metric,
    value: parsed.value,
    unitLabel: parsed.unitLabel,
    sets: Math.max(1, parsed.sets),
    // 名字里带「单腿/单手/单边」的，方案里不写「每侧」也算左右各做一遍
    perSide: parsed.perSide || nameImpliesPerSide(name),
    restSec: rest.restSec,
    restSecRaw: rest.restSecRaw,
    restNeedsConfirm: rest.restNeedsConfirm,
    leadInSec: defaultLeadIn,
    cues: normalizeText(row.cues),
    substitutes: subs,
    needsConfirm,
  }
}

/** ParsedDay[] → Plan（缺失的星期补成休息日） */
export function toPlan(doc: ParsedDoc, sourceType: SourceType, planName?: string): Plan {
  const byWeekday = new Map<number, ParsedDay>()
  doc.days.forEach((d) => {
    if (d.weekday >= 1 && d.weekday <= 7) byWeekday.set(d.weekday, d)
  })

  const days: DayPlan[] = ([1, 2, 3, 4, 5, 6, 7] as Weekday[]).map((w) => {
    const src = byWeekday.get(w)
    const rows = src?.rows ?? []
    const exercises = rows.map((r, i) => buildExercise(r, i))
    const isRestDay = exercises.length === 0
    return {
      id: uid('day'),
      weekday: w,
      isRestDay,
      title: src?.title?.trim() || (isRestDay ? '休息日' : WEEKDAY_LABEL[w]),
      exercises,
    }
  })

  return {
    id: uid('plan'),
    name: planName || doc.name || '导入方案',
    sourceType,
    importedAt: Date.now(),
    isActive: true,
    days,
  }
}

/* ------------------------------ 表头字段映射 ------------------------------ */

export type FieldKey = 'weekday' | 'tag' | 'name' | 'scheme' | 'rest' | 'cues' | 'sub1' | 'sub2' | 'sub3'

export const FIELD_LABEL: Record<FieldKey, string> = {
  weekday: '星期',
  tag: '标签',
  name: '动作名称',
  scheme: '方案',
  rest: '休息(s)',
  cues: '动作要领',
  sub1: '替换方案1',
  sub2: '替换方案2',
  sub3: '替换方案(合并列)',
}

/** 附录 B.1：按优先级的关键词 */
const KEYWORDS: Record<FieldKey, string[]> = {
  weekday: ['星期', '周几', 'day', 'weekday'],
  tag: ['标签', '分类', '类型', '阶段'],
  name: ['动作名称', '动作', '名称', '项目', '训练动作'],
  scheme: ['方案', '次数', '组次', '训练量', '次数×组数', '次数*组数'],
  rest: ['休息', '组间休息', '间歇', '休息时间'],
  cues: ['动作要领与注意事项', '动作要领', '要领', '注意事项', '说明', '要点'],
  sub1: ['临时替换方案', '替换方案', '临时替换', '替代方案', '备选'],
  sub2: ['替换方案2', '备选方案2'],
  sub3: ['替换方案3'],
}

function editDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > 2) return 99
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)])
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
  }
  return dp[m][n]
}

/** 单列表头 → 目标字段（精确 → 最长包含 → 编辑距离） */
export function matchField(header: string): FieldKey | null {
  const h = normalizeText(header).replace(/[（(].*?[）)]/g, '').trim()
  if (!h) return null
  const entries = Object.entries(KEYWORDS) as Array<[FieldKey, string[]]>

  for (const [key, words] of entries) {
    if (words.some((w) => h === w)) return key
  }

  // 包含匹配时取「命中的关键词最长」的那个，避免「替换方案1」被「方案」抢走
  let best: { key: FieldKey; len: number } | null = null
  for (const [key, words] of entries) {
    for (const w of words) {
      if (h.includes(w) || w.includes(h)) {
        if (!best || w.length > best.len) best = { key, len: w.length }
      }
    }
  }
  if (best) return best.key

  for (const [key, words] of entries) {
    if (words.some((w) => editDistance(h, w) <= 2)) return key
  }
  return null
}

/** 一组表头 → 字段到列下标的映射 */
export function detectColumns(headers: string[]): Partial<Record<FieldKey, number>> {
  const map: Partial<Record<FieldKey, number>> = {}
  const used = new Set<number>()
  headers.forEach((h, idx) => {
    const key = matchField(h)
    if (key && map[key] === undefined && !used.has(idx)) {
      map[key] = idx
      used.add(idx)
    }
  })
  return map
}

export function isSkippableTable(headers: string[]): boolean {
  const joined = headers.join('|')
  return /进阶表现|降阶表现|进阶方案|降阶方案/.test(joined)
}

export function rowsFromTable(
  headers: string[],
  rows: string[][],
  mapping: Partial<Record<FieldKey, number>>,
  fallbackTag?: string,
): RawRow[] {
  const pick = (row: string[], key: FieldKey): string => {
    const idx = mapping[key]
    if (idx === undefined) return ''
    return normalizeText(row[idx] ?? '')
  }

  return rows
    .map((row) => {
      const name = pick(row, 'name')
      const scheme = pick(row, 'scheme')
      if (!name && !scheme) return null
      const subs = [pick(row, 'sub1'), pick(row, 'sub2'), pick(row, 'sub3')].filter(Boolean)
      const tag = pick(row, 'tag') || fallbackTag || ''
      return {
        tag,
        name,
        scheme,
        rest: pick(row, 'rest'),
        cues: pick(row, 'cues'),
        subs,
      } as RawRow
    })
    .filter((r): r is RawRow => r !== null)
}

/** 方案里是否已经出现某个动作（用于去重提示） */
export function countExercises(plan: Plan): number {
  return plan.days.reduce((n, d) => n + d.exercises.length, 0)
}
