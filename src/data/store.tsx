import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { AppData } from './storage'
import { loadAll, storage, saveAsset, loadAsset, deleteAsset } from './storage'
import type { AssetKind } from './storage'
import type { DayOff, DayPlan, Personalization, Plan, PlanBackup, Session, Settings } from '../domain/types'
import { DEFAULT_SETTINGS, emptyPlan } from '../domain/types'
import { uid } from '../import/raw'
import { applyBackgroundImage, applyTheme } from '../theme/theme'
import { trainingDayKey } from '../domain/week'
import { hasBegun, isTrainingNow } from '../domain/session'
import { forceGifLoop } from '../platform/gifLoop'
import { downscaleImage } from '../platform/image'
import { setSoundVolume, setSpeechVolume } from '../platform/sound'
import { buildBackup, backupFilename, parseBackup, mergeBackup } from './transfer'
import { downloadBlob } from '../import/template'
import { saveHint } from '../platform/saveFile'

export const MAX_BG_BYTES = 8 * 1024 * 1024
export const MAX_GIF_BYTES = 15 * 1024 * 1024

/** 字节 → 人类可读的 MB，避免提示文案和常量脱节 */
export function mbLabel(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)}MB`
}

/** 同名方案加序号，避免「切换」时认不出是哪一个 */
function uniqueName(name: string, plans: Plan[]): string {
  const base = name.trim() || '未命名方案'
  if (!plans.some((p) => p.name === base)) return base
  let i = 2
  while (plans.some((p) => p.name === `${base} ${i}`)) i++
  return `${base} ${i}`
}

/**
 * 提示语气。
 *
 * 之前所有提示都是同一副灰底白字，于是「已保存」和「保存失败」视觉同权，
 * 用户扫一眼分不出轻重，失败信息被当成普通通知划过去。
 * 这里把语气提成显式参数，让调用点必须表态：这条到底是成功了、出错了，还是中性通知。
 */
export type ToastTone = 'info' | 'success' | 'error'

interface AppContextValue {
  data: AppData
  ready: boolean
  toast: string | null
  /**
   * 与 toast 配对使用。
   * 拆成两个字段而不是一个对象，是为了不破坏已有调用点（页面只透传 message），
   * 由 App 负责把两者一起交给 Toast 组件。
   */
  toastTone: ToastTone
  showToast: (msg: string, tone?: ToastTone) => void
  refresh: () => Promise<void>
  savePlan: (plan: Plan) => Promise<void>
  /** 导入：overwrite 覆盖当前方案，new 另存为新方案 */
  importPlan: (plan: Plan, mode: 'overwrite' | 'new') => Promise<void>
  switchPlan: (planId: string) => Promise<void>
  createPlan: (name?: string) => Promise<string>
  duplicatePlan: (planId: string) => Promise<string>
  renamePlan: (planId: string, name: string) => Promise<void>
  deletePlan: (planId: string) => Promise<boolean>
  restoreBackup: (backupId: string) => Promise<boolean>
  updateSettings: (patch: Partial<Settings>) => Promise<void>
  updatePersonalization: (patch: Partial<Personalization>) => Promise<void>
  saveSession: (session: Session) => Promise<void>
  /** 丢掉一条会话（未开练就退出时用） */
  discardSession: (id: string) => Promise<void>
  activeSessionFor: (dayPlanId: string, weekKey: string) => Session | undefined
  /** 自定义底图 / 训练 GIF 的 object URL */
  bgUrl: string | null
  gifUrl: string | null
  uploadAsset: (kind: AssetKind, file: File) => Promise<boolean>
  clearAsset: (kind: AssetKind) => Promise<void>
  recoverAsset: (kind: AssetKind) => Promise<boolean>
  /** 把跨天的未结束会话收尾，返回最新列表（无变化时返回 null） */
  sweepStaleSessions: () => Promise<Session[] | null>
  /** 收尾进行中的自定义计时（开新训练前调用）：已开始的记为完成，没开始的丢弃，返回最新列表 */
  closeCustomSessions: () => Promise<Session[]>
  /**
   * 清除「最近用过」的自定义计时历史：删掉已结束/已放弃的自定义会话，
   * 正在进行的保留（不打断计时），返回清除的条数。
   */
  clearCustomHistory: () => Promise<number>
  /** 导出全部结构化数据为 JSON 文件 */
  exportData: () => Promise<void>
  /** 导入备份：merge 追加 / replace 覆盖 */
  importData: (text: string, mode: 'merge' | 'replace') => Promise<{ ok: boolean; message: string }>
  /** 当天临时休息（只影响本周这一天，不改方案） */
  markDayOff: (dayPlanId: string, weekKey: string) => Promise<void>
  /** 取消临时休息 */
  clearDayOff: (dayPlanId: string, weekKey: string) => Promise<void>
  /** 这一天本周是否被标成临时休息 */
  dayOffFor: (dayPlanId: string, weekKey: string) => DayOff | undefined
}

const Ctx = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<AppData>(() => {
    const p = emptyPlan()
    return {
      plans: [p],
      activePlanId: p.id,
      plan: p,
      sessions: [],
      settings: DEFAULT_SETTINGS,
      backups: [],
      dayOffs: [],
    }
  })
  const [ready, setReady] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [toastTone, setToastTone] = useState<ToastTone>('info')
  const [bgUrl, setBgUrl] = useState<string | null>(null)
  const [gifUrl, setGifUrl] = useState<string | null>(null)
  const urlsRef = useRef<{ bg: string | null; gif: string | null }>({ bg: null, gif: null })
  const toastTimer = useRef<number | null>(null)
  const dataRef = useRef(data)
  dataRef.current = data
  /** 已丢弃的会话 id，挡住迟到的异步写回 */
  const discardedRef = useRef<Set<string>>(new Set())

  const refresh = useCallback(async () => {
    const next = await loadAll()
    setData(next)
    dataRef.current = next
    // 启动时先把跨天的旧会话收尾
    void sweepStaleSessions()
    setReady(true)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  /* 首次加载素材，生成 object URL */
  useEffect(() => {
    let alive = true
    void (async () => {
      const [bg, gif] = await Promise.all([loadAsset('bg'), loadAsset('gif')])
      if (!alive) return
      if (bg) {
        const u = URL.createObjectURL(bg)
        urlsRef.current.bg = u
        setBgUrl(u)
      }
      if (gif) {
        const u = URL.createObjectURL(gif)
        urlsRef.current.gif = u
        setGifUrl(u)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  /* 提示音音量跟随设置 */
  useEffect(() => {
    setSoundVolume(data.settings.soundVolume)
  }, [data.settings.soundVolume])

  /* 语音播报音量跟随设置（和提示音分开，因为两者响度特性不同） */
  useEffect(() => {
    setSpeechVolume(data.settings.ttsVolume)
  }, [data.settings.ttsVolume])

  /* 主题 + 底图应用 */
  useEffect(() => {
    applyTheme(data.settings.personalization)
  }, [data.settings.personalization])

  useEffect(() => {
    applyBackgroundImage(bgUrl)
  }, [bgUrl])

  const showToast = useCallback((msg: string, tone: ToastTone = 'info') => {
    setToast(msg)
    setToastTone(tone)
    // 报错通常更长、更需要读完，多留 800ms；成功提示可以短一点，不挡视线
    const ms = tone === 'error' ? 3400 : 2400
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), ms)
  }, [])

  /** 编辑保存（不产生备份） */
  const savePlan = useCallback(async (plan: Plan) => {
    const current = dataRef.current
    const plans = current.plans.map((p) => (p.id === plan.id ? plan : p))
    const next = { ...current, plans, plan }
    await storage.savePlans(plans, current.activePlanId)
    setData(next)
  }, [])

  /** 导入：overwrite 覆盖当前方案（先备份），new 追加为新方案 */
  const importPlan = useCallback(async (plan: Plan, mode: 'overwrite' | 'new') => {
    const current = dataRef.current

    if (mode === 'new') {
      const named = { ...plan, name: uniqueName(plan.name, current.plans) }
      const plans = [...current.plans, named]
      await storage.savePlans(plans, named.id)
      setData({ ...current, plans, activePlanId: named.id, plan: named })
      return
    }

    const backups: PlanBackup[] = [
      {
        id: uid('bk'),
        planSnapshot: current.plan,
        planName: current.plan.name,
        backedUpAt: Date.now(),
        reason: 'import_overwrite',
      },
      ...current.backups,
    ].slice(0, 3)

    // 覆盖导入只换动作，不该顺手把训练模式重置回顺序型：
    // 导入结果本身没带模式时，沿用当前方案的模式。
    const nextPlan: Plan =
      plan.trainMode || !current.plan.trainMode ? plan : { ...plan, trainMode: current.plan.trainMode }

    const idx = current.plans.findIndex((p) => p.id === current.activePlanId)
    const plans =
      idx >= 0
        ? current.plans.map((p, i) => (i === idx ? nextPlan : p))
        : [...current.plans, nextPlan]

    // 方案被替换后，指向旧方案天数的进行中会话已经失效，标记为放弃，
    // 否则它会变成「幽灵会话」，既进不去也挡着新训练。
    const aliveDayIds = new Set(nextPlan.days.map((d) => d.id))
    const sessions = current.sessions.map((x) =>
      x.status === 'active' && !aliveDayIds.has(x.dayPlanId)
        ? { ...x, status: 'abandoned' as const, endedAt: Date.now() }
        : x,
    )
    const sessionsChanged = sessions.some((x, i) => x !== current.sessions[i])

    await storage.saveBackups(backups)
    await storage.savePlans(plans, nextPlan.id)
    if (sessionsChanged) await storage.saveSessions(sessions)
    setData({ ...current, plans, activePlanId: nextPlan.id, plan: nextPlan, backups, sessions })
  }, [])

  const switchPlan = useCallback(async (planId: string) => {
    const current = dataRef.current
    const plan = current.plans.find((p) => p.id === planId)
    if (!plan) return
    await storage.savePlans(current.plans, planId)
    setData({ ...current, activePlanId: planId, plan })
  }, [])

  const createPlan = useCallback(async (name?: string) => {
    const current = dataRef.current
    const plan = emptyPlan(uniqueName(name || `新方案 ${current.plans.length + 1}`, current.plans))
    const plans = [...current.plans, plan]
    await storage.savePlans(plans, plan.id)
    setData({ ...current, plans, activePlanId: plan.id, plan })
    return plan.id
  }, [])

  const duplicatePlan = useCallback(async (planId: string) => {
    const current = dataRef.current
    const source = current.plans.find((p) => p.id === planId)
    if (!source) return ''
    const copy: Plan = {
      ...JSON.parse(JSON.stringify(source)),
      id: uid('plan'),
      name: uniqueName(`${source.name} 副本`, current.plans),
      importedAt: Date.now(),
      isActive: true,
    }
    // 重新生成内部 id，避免与源方案的动作 id 冲突
    copy.days = copy.days.map((d) => ({
      ...d,
      id: uid('day'),
      exercises: d.exercises.map((e) => ({ ...e, id: uid('ex') })),
    }))
    const plans = [...current.plans, copy]
    await storage.savePlans(plans, copy.id)
    setData({ ...current, plans, activePlanId: copy.id, plan: copy })
    return copy.id
  }, [])

  const renamePlan = useCallback(async (planId: string, name: string) => {
    const current = dataRef.current
    const trimmed = name.trim()
    if (!trimmed) return
    const plans = current.plans.map((p) => (p.id === planId ? { ...p, name: trimmed } : p))
    const plan = plans.find((p) => p.id === current.activePlanId) ?? current.plan
    await storage.savePlans(plans, current.activePlanId)
    setData({ ...current, plans, plan })
  }, [])

  const deletePlan = useCallback(async (planId: string) => {
    const current = dataRef.current
    if (current.plans.length <= 1) return false
    const plans = current.plans.filter((p) => p.id !== planId)
    const activePlanId =
      current.activePlanId === planId ? plans[0].id : current.activePlanId
    const plan = plans.find((p) => p.id === activePlanId) ?? plans[0]
    await storage.savePlans(plans, activePlanId)
    setData({ ...current, plans, activePlanId, plan })
    return true
  }, [])

  /**
   * 跨天收尾：不是「今天」开的未结束会话，一律标记为已结束。
   * 否则昨天练到一半的会话会一直挂着，既拦着今天的新训练，进度也停在旧状态。
   */
  const sweepStaleSessions = useCallback(async (): Promise<Session[] | null> => {
    const cur = dataRef.current
    if (!cur) return null
    const now = Date.now()
    const hour = cur.settings.weekResetHour
    const todayKey = trainingDayKey(now, hour)
    const stale = cur.sessions.filter(
      (s) => s.status === 'active' && trainingDayKey(s.startedAt, hour) !== todayKey,
    )
    if (!stale.length) return null

    const ids = new Set(stale.map((s) => s.id))
    // 跨天还没点过【开始】的会话直接丢掉，别在历史里留一条 0 组的空记录；
    // 自定义计时同样保留已开始的记录（不进训练历史/统计，但可以继续或复用）
    const drop = new Set(stale.filter((s) => !hasBegun(s)).map((s) => s.id))
    const sessions = cur.sessions
      .filter((s) => !drop.has(s.id))
      .map((s) => (ids.has(s.id) ? { ...s, status: 'finished' as const, endedAt: now, runtime: null } : s))
    await storage.saveSessions(sessions)
    setData((d) => (d ? { ...d, sessions } : d))
    // 同步 ref：紧接着的 saveSession 会读 dataRef.current，别让它把刚收尾的结果覆盖掉
    dataRef.current = { ...cur, sessions }
    return sessions
  }, [])

  /**
   * 自定义计时是独立小工具：开新的训练 / 单练 / 自定义计时之前，把还没结束的
   * 临时会话收尾（已开始的保留为 finished 供以后复用，没开始的丢掉）。
   * 它不写周计划、不进训练历史与统计，也不占任何方案日。
   */
  const closeCustomSessions = useCallback(async (): Promise<Session[]> => {
    const cur = dataRef.current
    const active = cur.sessions.filter((s) => s.custom === true && s.status === 'active')
    if (!active.length) return cur.sessions
    const now = Date.now()
    const drop = new Set(active.filter((s) => !hasBegun(s)).map((s) => s.id))
    drop.forEach((id) => discardedRef.current.add(id))
    const sessions = cur.sessions
      .filter((s) => !drop.has(s.id))
      .map((s) =>
        s.custom === true && s.status === 'active'
          ? { ...s, status: 'finished' as const, endedAt: now, runtime: null }
          : s,
      )
    await storage.saveSessions(sessions)
    const next = { ...cur, sessions }
    setData(next)
    dataRef.current = next
    return sessions
  }, [])

  /**
   * 清除自定义计时的历史记录（配置页「最近用过 → 清除」）。
   * 只删已经结束/放弃的自定义会话；正在进行的那条留着，免得把正在跑的计时弄丢。
   * 它本来就不在训练历史/统计里，所以这里只影响本机的「最近用过」列表。
   */
  const clearCustomHistory = useCallback(async (): Promise<number> => {
    const cur = dataRef.current
    const kept = cur.sessions.filter((s) => !(s.custom === true && s.status !== 'active'))
    const removed = cur.sessions.length - kept.length
    if (!removed) return 0
    await storage.saveSessions(kept)
    const next = { ...cur, sessions: kept }
    setData(next)
    dataRef.current = next
    return removed
  }, [])

  const exportData = useCallback(async () => {
    const backup = buildBackup(dataRef.current)
    const res = await downloadBlob(JSON.stringify(backup, null, 2), backupFilename(), 'application/json')
    showToast(saveHint(res, backupFilename()), res.ok ? 'success' : 'error')
  }, [showToast])

  const importData = useCallback(async (text: string, mode: 'merge' | 'replace') => {
    const parsed = parseBackup(text)
    if (!parsed.ok) return { ok: false, message: parsed.error }

    const current = dataRef.current
    if (mode === 'replace') {
      const plans = parsed.data.plans
      const activePlanId = parsed.data.activePlanId
      const plan = plans.find((p) => p.id === activePlanId) ?? plans[0]
      const dayOffs = parsed.data.dayOffs ?? []
      await storage.savePlans(plans, activePlanId)
      await storage.saveSessions(parsed.data.sessions)
      await storage.saveSettings(parsed.data.settings)
      await storage.saveDayOffs(dayOffs)
      setData({
        ...current,
        plans,
        activePlanId,
        plan,
        sessions: parsed.data.sessions,
        settings: parsed.data.settings,
        dayOffs,
      })
      return { ok: true, message: `已恢复 ${plans.length} 个方案、${parsed.data.sessions.length} 条记录` }
    }

    const merged = mergeBackup(current, parsed.data)
    const plan = merged.plans.find((p) => p.id === merged.activePlanId) ?? merged.plans[0]
    await storage.savePlans(merged.plans, merged.activePlanId)
    await storage.saveSessions(merged.sessions)
    await storage.saveDayOffs(merged.dayOffs)
    setData({
      ...current,
      plans: merged.plans,
      sessions: merged.sessions,
      dayOffs: merged.dayOffs,
      activePlanId: merged.activePlanId,
      plan,
    })
    return {
      ok: true,
      message: `新增 ${merged.addedPlans} 个方案、${merged.addedSessions} 条记录`,
    }
  }, [])

  const restoreBackup = useCallback(async (backupId: string) => {
    const current = dataRef.current
    const target = current.backups.find((b) => b.id === backupId)
    if (!target) return false
    const backups: PlanBackup[] = [
      {
        id: uid('bk'),
        planSnapshot: current.plan,
        planName: current.plan.name,
        backedUpAt: Date.now(),
        reason: 'restore',
      },
      ...current.backups.filter((b) => b.id !== backupId),
    ].slice(0, 3)
    const restored: Plan = {
      ...target.planSnapshot,
      isActive: true,
      importedAt: target.planSnapshot.importedAt,
    }
    const plans = current.plans.map((p) => (p.id === current.activePlanId ? restored : p))
    await storage.saveBackups(backups)
    await storage.savePlans(plans, current.activePlanId)
    setData({ ...current, plans, plan: restored, backups })
    return true
  }, [])

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    const current = dataRef.current
    const settings = { ...current.settings, ...patch }
    await storage.saveSettings(settings)
    setData({ ...current, settings })
  }, [])

  const updatePersonalization = useCallback(async (patch: Partial<Personalization>) => {
    const current = dataRef.current
    const personalization = { ...current.settings.personalization, ...patch }
    const settings = { ...current.settings, personalization }
    await storage.saveSettings(settings)
    setData({ ...current, settings })
  }, [])

  const uploadAsset = useCallback(async (kind: AssetKind, file: File): Promise<boolean> => {
    const limit = kind === 'gif' ? MAX_GIF_BYTES : MAX_BG_BYTES
    if (file.size > limit) {
      showToast(`文件超过 ${mbLabel(limit)}，换个小一点的`, 'error')
      return false
    }
    if (kind === 'gif' && !/gif$/i.test(file.type) && !/\.gif$/i.test(file.name)) {
      showToast('GIF 模式只支持 .gif 动图', 'error')
      return false
    }
    // 底图只收静态图：动图会一直解码，滚动时掉帧明显
    if (kind === 'bg' && (/gif$/i.test(file.type) || /\.gif$/i.test(file.name))) {
      showToast('底图只支持静态图片（JPG / PNG / WebP）', 'error')
      return false
    }
    try {
      // 只播放一次的 GIF 强制改成无限循环，否则训练界面里放一遍就停
      // 底图先降采样：8MB 的原图直接铺成 background-image 会拖垮低端机
      const data = kind === 'gif' ? await forceGifLoop(file) : await downscaleImage(file)
      await saveAsset(kind, data)
      const shrunk = kind === 'bg' && data.size < file.size
      // 预览用的 URL 必须指向「真正存下去的那份」：
      // 原来用的是原始 file，GIF 被改成无限循环后预览仍然是只播一次的那版
      const url = URL.createObjectURL(data)
      const old = urlsRef.current[kind]
      urlsRef.current[kind] = url
      if (kind === 'bg') setBgUrl(url)
      else setGifUrl(url)
      if (old) URL.revokeObjectURL(old)
      showToast(
        kind === 'gif' ? 'GIF 已保存' : shrunk ? '底图已更新（已自动压缩）' : '底图已更新',
        'success',
      )
      return true
    } catch {
      showToast('保存失败：本机存储空间不足', 'error')
      return false
    }
  }, [showToast])

  const clearAsset = useCallback(async (kind: AssetKind) => {
    await deleteAsset(kind)
    const old = urlsRef.current[kind]
    urlsRef.current[kind] = null
    if (kind === 'bg') setBgUrl(null)
    else setGifUrl(null)
    if (old) URL.revokeObjectURL(old)
    if (kind === 'gif') {
      const current = dataRef.current
      const personalization = { ...current.settings.personalization, gifMode: false }
      const settings = { ...current.settings, personalization }
      await storage.saveSettings(settings)
      setData({ ...current, settings })
    }
    showToast(kind === 'gif' ? 'GIF 已移除' : '底图已移除', 'success')
  }, [showToast])

  /**
   * 息屏/切后台再回来时重刷素材。
   * 原因：Android WebView 在屏幕熄灭后可能丢失 GPU 上下文，
   * 带 filter/opacity 的底图层不会自动重新栅格化；重建一次 blob URL
   * 能强制样式变更 → 触发重绘。顺带覆盖 blob URL 失效的情况。
   */
  const reapplyAssets = useCallback(async () => {
    // 回前台时把两个 blob URL 都换成新的：
    // Android WebView 切后台/息屏后，渲染进程可能被回收，旧 blob URL 会变成「死链」，
    // 但 React 里还存着那个字符串，于是 <img> 直接裂开。
    // 关键：绝不 revoke 旧 URL —— objectURL 只是句柄，随文档销毁，
    // 提前回收反而可能干掉还在用的那个（上一版 GIF 丢失就是这么来的）。
    const [bg, gif] = await Promise.all([loadAsset('bg'), loadAsset('gif')])
    if (bg) {
      const url = URL.createObjectURL(bg)
      urlsRef.current.bg = url
      setBgUrl(url)
    }
    if (gif) {
      const url = URL.createObjectURL(gif)
      urlsRef.current.gif = url
      setGifUrl(url)
    }
    applyTheme(dataRef.current.settings.personalization)
  }, [])

  /** 图片加载失败时的自愈：重新从 IndexedDB 取 blob 换一个新 URL */
  const recoverAsset = useCallback(async (kind: AssetKind) => {
    const blob = await loadAsset(kind)
    if (!blob) return false
    const url = URL.createObjectURL(blob)
    urlsRef.current[kind] = url
    if (kind === 'bg') setBgUrl(url)
    else setGifUrl(url)
    return true
  }, [])

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reapplyAssets()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', onVisible)

    // 原生壳里再挂一层：切后台/回前台时 visibilitychange 不一定触发
    let detach: (() => void) | null = null
    void (async () => {
      const cap = (window as any).Capacitor
      if (!cap?.isNativePlatform?.()) return
      try {
        const { App } = await import('@capacitor/app')
        const handle = await App.addListener('appStateChange', ({ isActive }) => {
          if (isActive) void reapplyAssets()
        })
        detach = () => void handle.remove()
      } catch {
        /* 插件不可用则只靠 DOM 事件 */
      }
    })()

    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', onVisible)
      detach?.()
    }
  }, [reapplyAssets])

  const saveSession = useCallback(async (session: Session) => {
    // 已经被丢掉（未开练就退出）的会话，迟到的写回一律不认
    if (discardedRef.current.has(session.id)) return
    const current = dataRef.current
    const exists = current.sessions.some((s) => s.id === session.id)
    const sessions = exists
      ? current.sessions.map((s) => (s.id === session.id ? session : s))
      : [...current.sessions, session]
    await storage.saveSessions(sessions)
    setData({ ...current, sessions })
  }, [])

  /**
   * 丢掉一条会话。
   * 用在「进了训练页但没点【开始】就退出」的场景：这种会话不该留痕，
   * 更不该让今日页显示「继续训练」、或者挡住别的天。
   */
  const discardSession = useCallback(async (id: string) => {
    // 训练页在挂载/状态变化时会异步写回会话，和这里的删除是两条并发的写。
    // 用墓碑集合挡住迟到的写入，否则删掉的会话会被「复活」。
    discardedRef.current.add(id)
    const current = dataRef.current
    const sessions = current.sessions.filter((s) => s.id !== id)
    await storage.saveSessions(sessions)
    setData({ ...current, sessions })
  }, [])

  const markDayOff = useCallback(async (dayPlanId: string, weekKey: string) => {
    const current = dataRef.current
    if (current.dayOffs.some((d) => d.dayPlanId === dayPlanId && d.weekKey === weekKey)) return
    const dayOffs = [...current.dayOffs, { id: uid('off'), dayPlanId, weekKey, at: Date.now() }]
    await storage.saveDayOffs(dayOffs)
    setData({ ...current, dayOffs })
  }, [])

  const clearDayOff = useCallback(async (dayPlanId: string, weekKey: string) => {
    const current = dataRef.current
    const dayOffs = current.dayOffs.filter(
      (d) => !(d.dayPlanId === dayPlanId && d.weekKey === weekKey),
    )
    if (dayOffs.length === current.dayOffs.length) return
    await storage.saveDayOffs(dayOffs)
    setData({ ...current, dayOffs })
  }, [])

  const dayOffFor = useCallback(
    (dayPlanId: string, weekKey: string) =>
      dataRef.current.dayOffs.find((d) => d.dayPlanId === dayPlanId && d.weekKey === weekKey),
    [],
  )

  const activeSessionFor = useCallback(
    (dayPlanId: string, weekKey: string) =>
      dataRef.current.sessions
        // 只是点进去没开练的不算「进行中」，否则会显示「继续训练」
        .filter((s) => s.dayPlanId === dayPlanId && s.weekKey === weekKey && isTrainingNow(s))
        .sort((a, b) => b.startedAt - a.startedAt)[0],
    [],
  )

  const value = useMemo<AppContextValue>(
    () => ({
      data,
      ready,
      toast,
      toastTone,
      showToast,
      refresh,
      savePlan,
      importPlan,
      switchPlan,
      createPlan,
      duplicatePlan,
      renamePlan,
      deletePlan,
      restoreBackup,
      updateSettings,
      updatePersonalization,
      saveSession,
      discardSession,
      activeSessionFor,
      bgUrl,
      gifUrl,
      uploadAsset,
      clearAsset,
      recoverAsset,
      sweepStaleSessions,
      closeCustomSessions,
      clearCustomHistory,
      exportData,
      importData,
      markDayOff,
      clearDayOff,
      dayOffFor,
    }),
    [
      data,
      ready,
      toast,
      toastTone,
      showToast,
      refresh,
      savePlan,
      importPlan,
      switchPlan,
      createPlan,
      duplicatePlan,
      renamePlan,
      deletePlan,
      restoreBackup,
      updateSettings,
      updatePersonalization,
      saveSession,
      discardSession,
      activeSessionFor,
      bgUrl,
      gifUrl,
      uploadAsset,
      clearAsset,
      recoverAsset,
      sweepStaleSessions,
      closeCustomSessions,
      clearCustomHistory,
      exportData,
      importData,
      markDayOff,
      clearDayOff,
      dayOffFor,
    ],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useApp(): AppContextValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useApp must be used inside AppProvider')
  return v
}

export function useTodayDay(plan: Plan, weekday: number): DayPlan | undefined {
  return plan.days.find((d) => d.weekday === weekday)
}
