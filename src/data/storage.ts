/**
 * 本地持久化层。
 * Web：IndexedDB（单个 kv store，按 key 存文档）。
 * Capacitor：把本文件替换成 @capacitor-community/sqlite 实现即可，上层 Repository 接口不变。
 */
import type { DayOff, Plan, PlanBackup, Session, Settings } from '../domain/types'
import { emptyPlan } from '../domain/types'
import { sanitizeDayOff, sanitizePlan, sanitizeSession, sanitizeSettings } from '../domain/sanitize'

const DB_NAME = 'justdoit'
const DB_VERSION = 2
const STORE = 'kv'
const ASSETS = 'assets'

const KEYS = {
  plan: 'plan', // 旧版单方案，仅用于迁移
  plans: 'plans',
  activePlanId: 'activePlanId',
  sessions: 'sessions',
  settings: 'settings',
  backups: 'backups',
  dayOffs: 'dayOffs',
} as const

let dbPromise: Promise<IDBDatabase> | null = null

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
      // v2：图片 / GIF 走独立 store，直接存 Blob（十几 MB 的 base64 塞不进 localStorage）
      if (!db.objectStoreNames.contains(ASSETS)) db.createObjectStore(ASSETS)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const req = tx.objectStore(STORE).get(key)
    req.onsuccess = () => resolve(req.result as T | undefined)
    req.onerror = () => reject(req.error)
  })
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

/* localStorage 兜底：IndexedDB 不可用（隐私模式等）时仍能跑 */
function lsGet<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(`justdoit:${key}`)
    return raw ? (JSON.parse(raw) as T) : undefined
  } catch {
    return undefined
  }
}

function lsSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(`justdoit:${key}`, JSON.stringify(value))
  } catch {
    /* 存储不足时静默失败，由 UI 层提示 */
  }
}

async function get<T>(key: string): Promise<T | undefined> {
  try {
    const v = await idbGet<T>(key)
    if (v !== undefined) return v
    return lsGet<T>(key)
  } catch {
    return lsGet<T>(key)
  }
}

async function set(key: string, value: unknown): Promise<void> {
  try {
    await idbSet(key, value)
  } catch {
    lsSet(key, value)
  }
}

export interface AppData {
  /** 全部方案 */
  plans: Plan[]
  activePlanId: string
  /** 当前方案（plans 里对应 activePlanId 的那一个，方便页面直接用） */
  plan: Plan
  sessions: Session[]
  settings: Settings
  backups: PlanBackup[]
  /** 「今天临时休息」标记，按 周 + 天 存 */
  dayOffs: DayOff[]
}

export async function loadAll(): Promise<AppData> {
  const [plansRaw, activeIdRaw, sessions, settings, backups, dayOffsRaw, legacyPlan] = await Promise.all([
    get<Plan[]>(KEYS.plans),
    get<string>(KEYS.activePlanId),
    get<Session[]>(KEYS.sessions),
    get<Settings>(KEYS.settings),
    get<PlanBackup[]>(KEYS.backups),
    get<DayOff[]>(KEYS.dayOffs),
    get<Plan>(KEYS.plan),
  ])

  // 迁移：老版本只有单个 plan
  const rawPlans = plansRaw && plansRaw.length > 0 ? plansRaw : legacyPlan ? [legacyPlan] : []
  // 消毒：坏数据补全，彻底不可用的丢掉
  let plans = rawPlans.map(sanitizePlan).filter((p): p is Plan => !!p)
  if (plans.length === 0) plans = [emptyPlan()]

  const activePlanId =
    activeIdRaw && plans.some((p) => p.id === activeIdRaw) ? activeIdRaw : plans[0].id
  const plan = plans.find((p) => p.id === activePlanId) ?? plans[0]

  return {
    plans,
    activePlanId,
    plan,
    sessions: (sessions ?? []).map(sanitizeSession).filter((s): s is Session => !!s),
    settings: sanitizeSettings(settings),
    backups: (backups ?? []).filter((b) => b && b.planSnapshot).slice(0, 3),
    dayOffs: (dayOffsRaw ?? []).map(sanitizeDayOff).filter((d): d is DayOff => !!d),
  }
}

export const storage = {
  savePlan: (plan: Plan) => set(KEYS.plan, plan),
  savePlans: (plans: Plan[], activePlanId: string) =>
    Promise.all([set(KEYS.plans, plans), set(KEYS.activePlanId, activePlanId)]),
  saveSessions: (sessions: Session[]) => set(KEYS.sessions, sessions),
  saveSettings: (settings: Settings) => set(KEYS.settings, settings),
  saveBackups: (backups: PlanBackup[]) => set(KEYS.backups, backups),
  saveDayOffs: (dayOffs: DayOff[]) => set(KEYS.dayOffs, dayOffs),
}

/* ------------------------------ 二进制素材 ------------------------------ */

export type AssetKind = 'bg' | 'gif'

export async function saveAsset(kind: AssetKind, blob: Blob): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSETS, 'readwrite')
    tx.objectStore(ASSETS).put(blob, kind)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function loadAsset(kind: AssetKind): Promise<Blob | undefined> {
  try {
    const db = await openDB()
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(ASSETS, 'readonly')
      const req = tx.objectStore(ASSETS).get(kind)
      req.onsuccess = () => resolve(req.result as Blob | undefined)
      req.onerror = () => reject(req.error)
    })
  } catch {
    return undefined
  }
}

export async function deleteAsset(kind: AssetKind): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ASSETS, 'readwrite')
      tx.objectStore(ASSETS).delete(kind)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    /* noop */
  }
}
