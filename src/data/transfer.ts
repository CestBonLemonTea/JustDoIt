/**
 * 训练数据导出 / 导入（P2）
 * 目的：换设备、清缓存、换浏览器时唯一的保命手段。
 * 只导结构化数据；底图与 GIF 是二进制大文件，不塞进 JSON。
 */
import type { AppData } from './storage'
import type { DayOff, Plan, Session } from '../domain/types'
import { sanitizeDayOff, sanitizePlan, sanitizeSession, sanitizeSettings } from '../domain/sanitize'

export const BACKUP_APP = 'justdoit'
export const BACKUP_VERSION = 1

export interface BackupFile {
  app: typeof BACKUP_APP
  version: number
  exportedAt: string
  plans: Plan[]
  activePlanId: string
  sessions: Session[]
  settings: AppData['settings']
  /** 可选：老备份没有这个字段 */
  dayOffs?: DayOff[]
}

export function buildBackup(data: AppData): BackupFile {
  return {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    plans: data.plans,
    activePlanId: data.activePlanId,
    sessions: data.sessions,
    settings: data.settings,
    dayOffs: data.dayOffs,
  }
}

export function backupFilename(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `justdoit-备份-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(
    now.getMinutes(),
  )}.json`
}

export type ValidateResult =
  | { ok: true; data: BackupFile }
  | { ok: false; error: string }

/** 严格校验 + 消毒：外部文件一律不可信 */
export function parseBackup(text: string): ValidateResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: '不是合法的 JSON 文件' }
  }
  if (!raw || typeof raw !== 'object') return { ok: false, error: '文件内容为空或格式不对' }

  const obj = raw as Record<string, any>
  if (obj.app !== BACKUP_APP) {
    return { ok: false, error: '这不是 JustDoIt 的备份文件' }
  }
  if (typeof obj.version === 'number' && obj.version > BACKUP_VERSION) {
    return { ok: false, error: `备份版本 v${obj.version} 比当前应用新，请先升级应用` }
  }
  if (!Array.isArray(obj.plans)) {
    return { ok: false, error: '备份里没有方案数据' }
  }

  const plans = obj.plans.map(sanitizePlan).filter((p): p is Plan => !!p)
  if (plans.length === 0) {
    return { ok: false, error: '方案数据全部无法识别' }
  }
  const sessions = Array.isArray(obj.sessions)
    ? obj.sessions.map(sanitizeSession).filter((s): s is Session => !!s)
    : []

  const activePlanId = plans.some((p) => p.id === obj.activePlanId) ? obj.activePlanId : plans[0].id

  return {
    ok: true,
    data: {
      app: BACKUP_APP,
      version: BACKUP_VERSION,
      exportedAt: String(obj.exportedAt ?? ''),
      plans,
      activePlanId,
      sessions,
      settings: sanitizeSettings(obj.settings),
      dayOffs: Array.isArray(obj.dayOffs)
        ? obj.dayOffs.map(sanitizeDayOff).filter((d: DayOff | null): d is DayOff => !!d)
        : [],
    },
  }
}

export interface MergeResult {
  plans: Plan[]
  activePlanId: string
  sessions: Session[]
  dayOffs: DayOff[]
  addedPlans: number
  addedSessions: number
  renamedPlans: number
}

function uniqueName(name: string, plans: Plan[]): string {
  const base = name.trim() || '未命名方案'
  if (!plans.some((p) => p.name === base)) return base
  let i = 2
  while (plans.some((p) => p.name === `${base} ${i}`)) i++
  return `${base} ${i}`
}

/** 合并：只追加不覆盖，id 冲突时换新 id 并给方案改名 */
export function mergeBackup(current: AppData, incoming: BackupFile): MergeResult {
  const plans = [...current.plans]
  const existingIds = new Set(plans.map((p) => p.id))
  let addedPlans = 0
  let renamedPlans = 0

  incoming.plans.forEach((p) => {
    const existing = plans.find((x) => x.id === p.id)
    // 同一份备份重复导入：id 与名字都一样，直接跳过，避免堆叠
    if (existing && existing.name === p.name) return

    const cloned: Plan = JSON.parse(JSON.stringify(p))
    if (existing) {
      // id 撞了但内容不同：换新 id，保留两份
      cloned.id = `plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
      cloned.days = cloned.days.map((d, i) => ({ ...d, id: `day-${cloned.id}-${i}` }))
    }
    const renamed = uniqueName(cloned.name, plans)
    if (renamed !== cloned.name) renamedPlans++
    cloned.name = renamed
    plans.push(cloned)
    addedPlans++
  })

  const sessionIds = new Set(current.sessions.map((s) => s.id))
  const sessions = [...current.sessions]
  let addedSessions = 0
  incoming.sessions.forEach((s) => {
    if (sessionIds.has(s.id)) return
    sessionIds.add(s.id)
    sessions.push(s)
    addedSessions++
  })

  // 「临时休息」按 周+天 去重，重复导入不会叠加
  // 老备份 / 老调用方可能压根没有 dayOffs 字段，这里必须兜底
  const offKey = (d: DayOff) => `${d.dayPlanId}@${d.weekKey}`
  const currentOffs = current.dayOffs ?? []
  const offSeen = new Set(currentOffs.map(offKey))
  const dayOffs = [...currentOffs]
  ;(incoming.dayOffs ?? []).forEach((d) => {
    const k = offKey(d)
    if (offSeen.has(k)) return
    offSeen.add(k)
    dayOffs.push(d)
  })

  return {
    plans,
    activePlanId: current.activePlanId,
    sessions,
    dayOffs,
    addedPlans,
    addedSessions,
    renamedPlans,
  }
}
