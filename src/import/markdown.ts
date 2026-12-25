/**
 * Markdown 表格解析 —— 6.2 / 附录 B
 * 规则：
 * 1. `# 周一：xxx` / `## 周一` → DayPlan
 * 2. `### 热身` / `### 训练` / `### 拉伸` → 动作 tag（不是结构层级）
 * 3. 连续 `|` 行为表格，第二行为分隔行
 * 4. 单元格 `<br>` → 换行
 * 5. 表头含"进阶表现/降阶表现"的表格跳过
 * 6. 表头模糊匹配，失败时按位置兜底
 */
import { parseWeekday, isOutOfRangeWeekday } from '../domain/scheme'
import type { ParsedDay, ParsedDoc, RawRow } from './raw'
import { detectColumns, isSkippableTable, rowsFromTable, normalizeText } from './raw'

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((c) => normalizeText(c))
}

function isSeparator(line: string): boolean {
  return /^\|?[\s:|-]+\|?$/.test(line.trim()) && line.includes('-')
}

const DAY_HEADING = /^#{1,2}\s*(周[一二三四五六七八九十日天]|星期[一二三四五六七八九十日天])\s*[：:]?\s*(.*)$/
const DAY_HEADING_LIKE = /^#{1,2}\s*(周[一二三四五六七八九十日天]|星期[一二三四五六七八九十日天])/
const TAG_HEADING = /^#{2,4}\s*(热身|训练|拉伸|恢复|放松)[^\n]*$/

export function parseMarkdownPlan(md: string, fallbackName = '导入方案'): ParsedDoc {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const days: ParsedDay[] = []
  const warnings: string[] = []
  let planName = fallbackName
  let currentDay: ParsedDay | null = null
  let currentTag = ''
  let titleTaken = false

  const ensureDay = (weekday: number, title: string): ParsedDay => {
    let day = days.find((d) => d.weekday === weekday)
    if (!day) {
      day = { weekday, title, rows: [] }
      days.push(day)
    } else if (title && (!day.title || day.title === `周${weekday}`)) {
      day.title = title
    }
    return day
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) continue

    // 一级标题：可能是计划名，也可能是「周一：xxx」
    const dayMatch = trimmed.match(DAY_HEADING)
    if (dayMatch) {
      const weekday = parseWeekday(dayMatch[1])
      const title = (dayMatch[2] || '').trim()
      if (isOutOfRangeWeekday(weekday)) {
        // 周八/九/十：一周只有 7 天，明确告诉用户这段内容被忽略了，
        // 不要让它落进上一天或悄悄消失
        currentDay = null
        currentTag = ''
        const msg = `「${dayMatch[1]}」超出每周 7 天（周一~周日），该天内容已忽略`
        if (!warnings.includes(msg)) warnings.push(msg)
        continue
      }
      if (weekday) {
        currentDay = ensureDay(weekday, title)
        currentTag = ''
        continue
      }
    }

    if (/^#{1,2}\s+/.test(trimmed)) {
      if (!titleTaken && !currentDay) {
        const t = trimmed.replace(/^#{1,2}\s+/, '').trim()
        if (t && !/^附|改动|说明/.test(t)) {
          planName = t
          titleTaken = true
        }
      }
      // 非星期标题 → 结束当前日的表格归属
      if (!DAY_HEADING_LIKE.test(trimmed)) {
        currentDay = null
        currentTag = ''
      }
      continue
    }

    if (/^#{2,4}\s+/.test(trimmed)) {
      const tm = trimmed.match(TAG_HEADING)
      if (tm) {
        currentTag = tm[1]
        continue
      }
      continue
    }

    // 表格
    if (trimmed.startsWith('|')) {
      const block: string[] = []
      let j = i
      while (j < lines.length && lines[j].trim().startsWith('|')) {
        block.push(lines[j].trim())
        j++
      }
      i = j - 1

      if (block.length < 2 || !isSeparator(block[1])) {
        continue
      }
      const headers = splitRow(block[0])
      if (isSkippableTable(headers)) {
        const msg = `跳过非训练表格：${headers.slice(0, 3).join(' / ')}`
        if (!warnings.includes(msg)) warnings.push(msg)
        continue
      }
      if (!currentDay) continue

      const bodyRows = block.slice(2).map(splitRow)
      let mapping = detectColumns(headers)
      if (mapping.name === undefined || mapping.scheme === undefined) {
        // 位置兜底：动作名称 / 方案 / 休息 / 要领 / 替换
        mapping = { name: 0, scheme: 1, rest: 2, cues: 3, sub1: 4, ...mapping }
        const msg = `表头未完全识别，已按列顺序兜底：${headers.join(' | ')}`
        if (!warnings.includes(msg)) warnings.push(msg)
      }
      const rows = rowsFromTable(headers, bodyRows, mapping, currentTag)
      currentDay.rows.push(...rows)
    }
  }

  return { name: planName, days: days.filter((d) => d.weekday >= 1 && d.weekday <= 7), warnings }
}
