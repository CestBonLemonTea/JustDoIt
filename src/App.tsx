import React, { useEffect, useState } from 'react'
import { useApp } from './data/store'
import type { DayPlan, Exercise, Session, Substitute, Weekday } from './domain/types'
import { WEEKDAY_LABEL, dayStatus } from './domain/types'
import { createSession, createSoloSession, createSubstituteSoloSession, isTrainingNow } from './domain/session'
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
import { Toast, Modal } from './ui/components'
import { setRootBackHandler, initHardwareBack, setExitHintHandler } from './platform/backButton'

type Tab = 'today' | 'week' | 'history' | 'settings'
type Route =
  | { name: Tab }
  | { name: 'editor'; weekday: Weekday }
  | { name: 'personalize' }
  | { name: 'plans' }
  | { name: 'import'; mode?: 'overwrite' | 'new' }
  | { name: 'train'; session: Session }

const TABS: Array<{ key: Tab; label: string; icon: string }> = [
  { key: 'today', label: '今日', icon: '◉' },
  { key: 'week', label: '周计划', icon: '▦' },
  { key: 'history', label: '历史', icon: '◷' },
  { key: 'settings', label: '设置', icon: '⚙' },
]

export default function App() {
  const { data, ready, toast, saveSession, activeSessionFor, showToast, bgUrl, sweepStaleSessions } = useApp()
  const [stack, setStack] = useState<Route[]>([{ name: 'today' }])
  const [pickerOpen, setPickerOpen] = useState(false)
  const route = stack[stack.length - 1]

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
    // 先把跨天的旧会话收尾，再判断是否还有「今天」的会话没结束。
    const swept = await sweepStaleSessions()
    const sessions = swept ?? data.sessions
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
      showToast(`「${other.snapshot.dayTitle}」还没结束，先退出它再换`)
      return
    }
    const session = createSession(data.plan, day, data.settings, wk)
    await saveSession(session)
    setPickerOpen(false)
    push({ name: 'train', session })
  }

  /**
   * 单练：只练一个动作，不带热身和拉伸。
   * 和整套训练共用同一条链路，区别只在快照里只有一个动作。
   */
  const startSolo = async (day: DayPlan, exercise: Exercise, substitute?: Substitute) => {
    // 先把跨天的旧会话收尾，否则昨天没结束的会话会挡住今天
    const swept = await sweepStaleSessions()
    const sessions = swept ?? data.sessions
    const busy = sessions.find((s) => isTrainingNow(s))
    if (busy) {
      showToast(`「${busy.snapshot.dayTitle}」还没结束，先退出再开新的`)
      return
    }
    const wk = weekKeyOf(new Date(), data.settings.weekResetHour)
    const session = substitute
      ? createSubstituteSoloSession(data.plan, day, exercise, substitute, data.settings, wk)
      : createSoloSession(data.plan, day, exercise, data.settings, wk)
    await saveSession(session)
    push({ name: 'train', session })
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

  /* 根页面第一次返回时的提示（第二次会直接退出并杀进程） */
  useEffect(() => {
    return setExitHintHandler(() => showToast('再返回一次退出应用'))
  }, [showToast])

  if (!ready) {
    return (
      <div className="app">
        <div className="screen" style={{ display: 'grid', placeItems: 'center' }}>
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>加载中…</div>
        </div>
      </div>
    )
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

      {route.name === 'train' && (
        <div className="screen fullscreen">
          <TrainPage session={route.session} onExit={exitTraining} />
        </div>
      )}

      {isTab && (
        <nav className="tabbar">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={route.name === t.key ? 'active' : ''}
              onClick={() => switchTab(t.key)}
            >
              <span className="ico">{t.icon}</span>
              {t.label}
            </button>
          ))}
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

      <Toast message={toast} />
    </div>
  )
}
