import React from 'react'
import { useApp } from '../../data/store'
import type { Plan, TrainMode, Weekday } from '../../domain/types'
import { TAG_META, TRAIN_MODES, WEEKDAY_LABEL, dayStatus, trainModeOf } from '../../domain/types'
import { Segmented } from '../components'
import { progressOfSession, latestSessionFor, tagDistribution, totalSetsOfDay } from '../../domain/progress'
import { formatDateCN, resetLabel, trainingWeekdayOf, weekKeyOf, weekRange } from '../../domain/week'

export function WeekPage({ onOpenDay, onImport }: { onOpenDay: (weekday: Weekday) => void; onImport: () => void }) {
  const { data, savePlan, dayOffFor, showToast } = useApp()
  const resetHour = data.settings.weekResetHour
  const now = new Date()
  const today = trainingWeekdayOf(now, resetHour)
  const weekKey = weekKeyOf(now, resetHour)
  const { start, end } = weekRange(weekKey, resetHour)

  const mode = trainModeOf(data.plan)
  const modeDesc = TRAIN_MODES.find((m) => m.value === mode)?.desc ?? ''

  const switchMode = (next: TrainMode) => {
    if (next === mode) return
    const updated: Plan = { ...data.plan, trainMode: next }
    void savePlan(updated)
    showToast(next === 'circuit' ? '已切换到轮转训练' : '已切换到顺序训练')
  }

  return (
    <div className="screen with-tabbar">
      <div className="topbar">
        <div>
          <div className="sub">当前方案</div>
          <h1>{data.plan.name}</h1>
        </div>
        <button className="icon-btn" onClick={onImport} aria-label="导入">
          ⤓
        </button>
      </div>

      <div className="week-period">
        <span>
          本周 {formatDateCN(start)} – {formatDateCN(new Date(end.getTime() - 1))}
        </span>
        <span className="reset-tag">{resetLabel(resetHour)} 重置</span>
      </div>

      <div className="mode-switch">
        <div className="ms-text">
          <div className="ms-label">训练模式</div>
          <div className="ms-desc">{modeDesc}</div>
        </div>
        <Segmented
          value={mode}
          options={TRAIN_MODES.map((m) => ({ value: m.value, label: m.label }))}
          onChange={switchMode}
        />
      </div>

      {data.plan.days.map((day) => {
        const dist = tagDistribution(day)
        const sets = totalSetsOfDay(day)
        const status = dayStatus(day)
        const isRest = status === 'rest'
        const noExercises = day.exercises.length === 0
        const session = latestSessionFor(data.sessions, day.id, weekKey)
        const progress = progressOfSession(session)
        const percent = progress.totalSets > 0 ? progress.percent : 0
        const off = dayOffFor(day.id, weekKey)
        return (
          <button
            key={day.id}
            className={`week-card ${isRest ? 'rest' : ''} ${day.weekday === today ? 'today' : ''}`}
            onClick={() => onOpenDay(day.weekday as Weekday)}
          >
            <div className="main">
              {/* 星期 + 训练日/休息日 收成标题上方的小字前缀，标题吃满整行 */}
              <div className="card-prefix">
                <span className={`pfx-day${day.weekday === today ? ' is-today' : ''}`}>
                  {WEEKDAY_LABEL[day.weekday as Weekday]}
                </span>
                <span className={`pfx-tag ${isRest ? 'is-rest' : 'is-train'}`}>{isRest ? '休息日' : '训练日'}</span>
                {off && <span className="pfx-tag is-off">临时休息</span>}
                {day.weekday === today && <span className="pfx-today">今天</span>}
              </div>
              <div className="title">{day.title}</div>

              {isRest ? (
                <div className="meta">
                  <span>{noExercises ? '无训练安排' : `${day.exercises.length} 个备选动作`}</span>
                </div>
              ) : noExercises ? (
                <div className="meta">
                  <span>还没加动作</span>
                </div>
              ) : (
                <>
                  <div className="meta">
                    <span>{day.exercises.length} 个动作</span>
                    <i className="dot" />
                    <span>{sets} 组</span>
                    {(Object.keys(TAG_META) as Array<keyof typeof TAG_META>)
                      .filter((t) => dist[t] > 0)
                      .map((t) => (
                        <span key={t} style={{ color: TAG_META[t].color }}>
                          {TAG_META[t].emoji} {dist[t]}
                        </span>
                      ))}
                  </div>
                  <div className="day-progress">
                    <div className="day-bar">
                      <i
                        style={{
                          width: `${percent}%`,
                          background: percent === 100 ? 'var(--green)' : undefined,
                        }}
                      />
                    </div>
                    <span className={`day-percent ${percent === 100 ? 'full' : ''}`}>
                      {percent === 100
                        ? '✓ 完成'
                        : `${progress.doneSets}/${progress.totalSets || sets} · ${percent}%`}
                    </span>
                  </div>
                </>
              )}
            </div>
            <span className="chev">›</span>
          </button>
        )
      })}

      <div className="hint" style={{ marginTop: 18 }}>
        点任意一天可查看与编辑动作
        <br />
        重置时间可在「设置 → 每周进度重置」修改
      </div>
    </div>
  )
}
