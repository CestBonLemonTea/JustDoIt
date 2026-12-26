import React, { useEffect, useRef, useState } from 'react'
import { useApp } from './data/store'
import type { DayPlan, Exercise, Session, Substitute, Weekday } from './domain/types'
import { WEEKDAY_LABEL, dayStatus } from './domain/types'
import { createSession, createSoloSession, createSubstituteSoloSession, createCustomSession, isTrainingNow } from './domain/session'
import type { CustomExerciseInput } from './domain/session'
import { weekKeyOf, trainingWeekdayOf, trainingDayKey } from './domain/week'
import { onStretchReminderTap, cancelStretchReminder } from './platform/notify'
import { TodayPage } from './ui/pages/TodayPage'
import { WeekPage } from './ui/pages/WeekPage'
import { SettingsPage } from './ui/pages/SettingsPage'
import { PersonalizePage } from './ui/pages/PersonalizePage'
import { EditorPage } from './ui/pages/EditorPage'
import { ImportPage } from './ui/pages/ImportPage'
import { PlansPage } from './ui/pages/PlansPage'
import { HistoryPage } from './ui/pages/HistoryPage'
import { TrainPage } from './ui/pages/TrainPage'
import { CustomTimerPage } from './ui/pages/CustomTimerPage'
import { Toast, Modal, AppSkeleton } from './ui/components'
import { setRootBackHandler, initHardwareBack, setExitRequestHandler } from './platform/backButton'
import { exitAppCompletely } from './platform/appExit'
import { useKeyboardInset } from './ui/useKeyboardInset'
import { useScrollMemory } from './ui/useScrollMemory'

type Tab = 'today' | 'week' | 'history' | 'settings'
type Route =
  | { name: Tab }
  | { name: 'editor'; weekday: Weekday }
  | { name: 'personalize' }
  | { name: 'plans' }
  | { name: 'import'; mode?: 'overwrite' | 'new' }
  | { name: 'custom' }
  | { name: 'train'; session: Session }

const TABS: Array<{ key: Tab; label: string; icon: string }> = [
  { key: 'today', label: '今日', icon: '◉' },
  { key: 'week', label: '周计划', icon: '▦' },
  { key: 'history', label: '历史', icon: '◷' },
  { key: 'settings', label: '设置', icon: '⚙' },
]

/**
 * 滚动记忆用的路由 key。
 * 每个 tab 各自一份（切走再切回来要回到原位）；编辑器按星期分开，
 * 否则从周一和周三进来会共用同一个位置；导入页带不带 mode 都算同一页。
 * 训练页返回 null：全屏页每次都应该从顶部开始。
 */
function scrollKeyOf(r: Route): string | null {
  if (r.name === 'train') return null
  if (r.name === 'editor') return `editor:${r.weekday}`
  return r.name
}

export default function App() {
  const {
    data,
    ready,
    toast,
    toastTone,
    saveSession,
    activeSessionFor,
    showToast,
    bgUrl,
    sweepStaleSessions,
    closeCustomSessions,
  } = useApp()
  const [stack, setStack] = useState<Route[]>([{ name: 'today' }])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [exitOpen, setExitOpen] = useState(false)
  const route = stack[stack.length - 1]
  /** 开练是异步的（要落库），连点会创建两条会话 —— 用一个同步锁挡住 */
  const startingRef = useRef(false)

  // 软键盘弹起时给页面留出空间，避免输入框被键盘盖住
  useKeyboardInset()

  // 按路由记住 / 恢复 .screen 的滚动位置（返回、切 tab 都不会跳回顶部）
  useScrollMemory(scrollKeyOf(route))

  /**
   * 让浏览器/读屏知道当前在哪个页面。
   * 单页应用里路由切换不会改 document.title，历史记录里全是同一个标题，
   * 读屏也不会主动播报页面变化。
   */
  useEffect(() => {
    const map: Record<string, string> = {
      today: '今日',
      week: '周计划',
      history: '历史',
      settings: '设置',
      personalize: '个性化',
      plans: '方案库',
      editor: '编辑训练日',
      import: '导入计划',
      custom: '自定义计时',
      train: '训练中',
    }
    document.title = `${map[route.name] ?? '训练记录'} · JustDoIt`
  }, [route.name])

  const push = (r: Route) => setStack((s) => [...s, r])
  const pop = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s))
  const switchTab = (tab: Tab) => setStack([{ name: tab }])

  /* 点「该拉伸了」通知进来：直接回到那次训练的拉伸部分 */
  useEffect(() => {
    let detach: (() => void) | null = null
    void onStretchReminderTap((sessionId) => {
      const target = data.sessions.find((s) => s.id === sessionId && isTrainingNow(s))
      if (!target) return
      void saveSession({ ...target, stretchRemindAt: null })
      setStack([{ name: 'today' }, { name: 'train', session: { ...target, stretchRemindAt: null } }])
    }).then((d) => {
      detach = d
    })
    return () => detach?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.sessions])

  const startTraining = async (day: DayPlan) => {
    if (!day.exercises.length) return
    // 连点保护：从点击到会话落库之间有一段 await，期间再点会生成两条会话
    if (startingRef.current) return
    startingRef.current = true
    try {
      const wk = weekKeyOf(new Date(), data.settings.weekResetHour)
      const existing = activeSessionFor(day.id, wk)
      if (existing) {
        // 继续训练时把「稍后拉伸」的提醒撤掉
        if (existing.stretchRemindAt) {
          await saveSession({ ...existing, stretchRemindAt: null })
          void cancelStretchReminder()
          setPickerOpen(false)
          push({ name: 'train', session: { ...existing, stretchRemindAt: null } })
          return
        }
        setPickerOpen(false)
        push({ name: 'train', session: existing })
        return
      }
      // 先把跨天的旧会话收尾、把临时自定义计时收尾，再判断是否还有「今天」的会话没结束。
      await sweepStaleSessions()
      const sessions = await closeCustomSessions()
      const todayKey = trainingDayKey(Date.now(), data.settings.weekResetHour)
      const aliveDayIds = new Set(data.plan.days.map((d) => d.id))
      const other = sessions.find(
        (s) =>
          s.status === 'active' &&
          s.dayPlanId !== day.id &&
          aliveDayIds.has(s.dayPlanId) &&
          // 只点进去看了一眼、没点【开始】的不算占着这天
          isTrainingNow(s) &&
          // 只有「今天开的」才算冲突；昨天的会话已经自动收尾了
          trainingDayKey(s.startedAt, data.settings.weekResetHour) === todayKey,
      )
      if (other) {
        setPickerOpen(false)
        showToast(`「${other.snapshot.dayTitle}」还没结束，先退出它再换`, 'error')
        return
      }
      const session = createSession(data.plan, day, data.settings, wk)
      await saveSession(session)
      setPickerOpen(false)
      push({ name: 'train', session })
    } finally {
      startingRef.current = false
    }
  }

  /**
   * 单练：只练一个动作，不带热身和拉伸。
   * 和整套训练共用同一条链路，区别只在快照里只有一个动作。
   */
  const startSolo = async (day: DayPlan, exercise: Exercise, substitute?: Substitute) => {
    if (startingRef.current) return
    startingRef.current = true
    try {
      // 先把跨天的旧会话收尾、把临时自定义计时收尾，否则会挡住今天的新训练
      await sweepStaleSessions()
      const sessions = await closeCustomSessions()
      const busy = sessions.find((s) => isTrainingNow(s))
      if (busy) {
        // 同一个动作的单练还没结束：直接回到那次单练接着练（而不是干拦着没法结束）
        const sameSolo =
          busy.solo === true &&
          busy.custom !== true &&
          busy.dayPlanId === day.id &&
          busy.snapshot.exercises[0]?.name === (substitute?.name ?? exercise.name)
        if (sameSolo) {
          push({ name: 'train', session: busy })
          return
        }
        showToast(`「${busy.snapshot.dayTitle}」还没结束，先退出再开新的`, 'error')
        return
      }
      const wk = weekKeyOf(new Date(), data.settings.weekResetHour)
      const session = substitute
        ? createSubstituteSoloSession(data.plan, day, exercise, substitute, data.settings, wk)
        : createSoloSession(data.plan, day, exercise, data.settings, wk)
      await saveSession(session)
      push({ name: 'train', session })
    } finally {
      startingRef.current = false
    }
  }

  /**
   * 自定义计时：临时练一个表外动作，复用整套训练页。
   * 不占用方案日、不参与当天进度；开新的之前先把旧的自定义计时收尾，避免同时挂两条。
   */
  const startCustom = async (input: CustomExerciseInput) => {
    if (startingRef.current) return
    startingRef.current = true
    try {
      await sweepStaleSessions()
      const sessions = await closeCustomSessions()
      const busy = sessions.find((s) => isTrainingNow(s) && !s.custom)
      if (busy) {
        showToast(`「${busy.snapshot.dayTitle}」还没结束，先退出再开新的`, 'error')
        return
      }
      const wk = weekKeyOf(new Date(), data.settings.weekResetHour)
      const session = createCustomSession(input, data.settings, wk)
      await saveSession(session)
      push({ name: 'train', session })
    } finally {
      startingRef.current = false
    }
  }

  const exitTraining = () => {
    setStack([{ name: 'today' }])
  }

  /* Android 物理返回键：能退栈就退栈，退到底就最小化 */
  useEffect(() => {
    void initHardwareBack()
  }, [])

  useEffect(() => {
    if (stack.length <= 1) return
    return setRootBackHandler(() => {
      if (stack.length > 1) {
        setStack((s) => s.slice(0, -1))
        return true
      }
      // 已在根页面：返回 false，交给「两次返回退出」的逻辑处理
      return false
    })
  }, [stack.length])

  /* 根页面按返回键 / 手势：弹「退出应用？」确认框，确认后彻底退出并结束进程 */
  useEffect(() => {
    return setExitRequestHandler(() => setExitOpen(true))
  }, [])

  if (!ready) {
    return <AppSkeleton />
  }

  const isTab =
    route.name === 'today' || route.name === 'week' || route.name === 'history' || route.name === 'settings'

  return (
    <div
      id="app-root"
      className={`app ${route.name === 'train' ? 'in-train' : isTab ? '' : 'no-tab'} ${
        bgUrl ? 'has-bg' : ''
      }`}
    >
      {route.name === 'today' && (
        <TodayPage
          onStart={(day) => void startTraining(day)}
          onPickDay={() => setPickerOpen(true)}
          onImport={() => push({ name: 'import' })}
          onSettings={() => switchTab('settings')}
          onOpenWeek={() => switchTab('week')}
          onCustom={() => push({ name: 'custom' })}
          onResumeCustom={(session) => push({ name: 'train', session })}
          onResumeOther={(session) => push({ name: 'train', session })}
        />
      )}

      {route.name === 'week' && (
        <WeekPage
          onOpenDay={(weekday) => push({ name: 'editor', weekday })}
          onImport={() => push({ name: 'import' })}
        />
      )}

      {route.name === 'history' && <HistoryPage />}

      {route.name === 'settings' && (
        <SettingsPage
          onImport={() => push({ name: 'import' })}
          onPersonalize={() => push({ name: 'personalize' })}
          onPlans={() => push({ name: 'plans' })}
        />
      )}

      {route.name === 'personalize' && <PersonalizePage onBack={pop} />}

      {route.name === 'plans' && (
        <PlansPage
          onBack={pop}
          onImportNew={() => push({ name: 'import', mode: 'new' })}
          onEdit={() => setStack([{ name: 'week' }])}
        />
      )}

      {route.name === 'editor' && (
        <EditorPage
          weekday={route.weekday}
          onBack={pop}
          onSolo={(day, ex, sub) => void startSolo(day, ex, sub)}
        />
      )}

      {route.name === 'import' && (
        <ImportPage
          initialMode={route.mode}
          onBack={pop}
          onDone={() => {
            setStack([{ name: 'week' }])
          }}
        />
      )}

      {route.name === 'custom' && (
        <CustomTimerPage onBack={pop} onStart={(input) => void startCustom(input)} />
      )}

      {route.name === 'train' && (
        <div className="screen fullscreen">
          <TrainPage session={route.session} onExit={exitTraining} />
        </div>
      )}

      {isTab && (
        <nav className="tabbar" aria-label="主导航">
          {TABS.map((t) => {
            const active = route.name === t.key
            return (
              <button
                key={t.key}
                className={active ? 'active' : ''}
                // 读屏靠 aria-current 知道「当前在哪个标签页」，光靠颜色不够
                aria-current={active ? 'page' : undefined}
                onClick={() => switchTab(t.key)}
              >
                <span className="ico" aria-hidden="true">
                  {t.icon}
                </span>
                {t.label}
              </button>
            )
          })}
        </nav>
      )}

      <Modal open={pickerOpen} title="选择今天练哪一天" onClose={() => setPickerOpen(false)}>
        <div className="day-pick-list">
          {data.plan.days.map((d) => {
            const today = d.weekday === trainingWeekdayOf(new Date(), data.settings.weekResetHour)
            const status = dayStatus(d)
            const rest = status === 'rest'
            const canStart = d.exercises.length > 0
            const running = data.sessions.some(
              (x) =>
                isTrainingNow(x) &&
                x.dayPlanId === d.id &&
                x.weekKey === weekKeyOf(new Date(), data.settings.weekResetHour),
            )
            const statusLabel = rest ? '休息日' : '训练日'
            // 标题本身就叫「训练/休息日」时不再重复一遍，交给右侧标签说
            const autoTitle = /^(训练日?|休息日?)$/.test(d.title.trim())
            return (
              <button
                key={d.id}
                className={`day-pick ${today ? 'current' : ''} ${rest ? 'is-rest' : 'is-train'}`}
                disabled={!canStart}
                onClick={() => void startTraining(d)}
              >
                <span className="dp-day">{WEEKDAY_LABEL[d.weekday]}</span>
                <span className="dp-title">{autoTitle ? '' : d.title}</span>
                <span className={`dp-tag ${rest ? 'is-rest' : 'is-train'}`}>{statusLabel}</span>
                <span className="dp-count">
                  {running ? '进行中' : canStart ? `${d.exercises.length} 个动作` : rest ? '—' : '没动作'}
                </span>
              </button>
            )
          })}
        </div>
        <div className="hint" style={{ marginTop: 10 }}>
          {data.plan.days.some((d) => d.exercises.length === 0)
            ? '标「休息日」的练不练都行，没动作的那几天不可选；训练记录会算在所选那天的名下'
            : '训练记录会算在所选那天的名下，不影响其他天的进度'}
        </div>
      </Modal>

      <Modal open={exitOpen} title="退出应用？" onClose={() => setExitOpen(false)}>
        <div className="body">
          确定退出 JustDoIt 吗？
          {'\n'}
          训练进度会保留，下次打开还能接着练；确认后应用会完全退出并结束进程。
        </div>
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setExitOpen(false)}>
            取消
          </button>
          <button
            className="btn danger"
            onClick={() => {
              setExitOpen(false)
              void exitAppCompletely()
            }}
          >
            确认退出
          </button>
        </div>
      </Modal>

      <Toast message={toast} tone={toastTone} />
    </div>
  )
}
