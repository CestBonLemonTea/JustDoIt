import React, { useMemo, useState } from 'react'
import { useApp } from '../../data/store'
import { WEEKDAY_LABEL } from '../../domain/types'
import {
  formatSessionTime,
  overallStats,
  recentWeeks,
  sessionMinutes,
  sessionsByWeek,
  weekRangeLabel,
} from '../../domain/stats'
import { progressOfSession } from '../../domain/progress'
import { weekKeyOf } from '../../domain/week'

export function HistoryPage() {
  const { data } = useApp()
  const resetHour = data.settings.weekResetHour
  const [openWeek, setOpenWeek] = useState<string | null>(null)

  const stats = useMemo(() => overallStats(data.sessions), [data.sessions])
  const weeks = useMemo(() => recentWeeks(data.sessions, 4, resetHour), [data.sessions, resetHour])
  const groups = useMemo(() => sessionsByWeek(data.sessions), [data.sessions])
  const currentWeek = weekKeyOf(new Date(), resetHour)
  const maxPercent = Math.max(100, ...weeks.map((w) => w.percent))

  if (stats.sessions === 0) {
    return (
      <div className="screen with-tabbar">
        <div className="topbar">
          <div>
            <div className="sub">训练记录</div>
            <h1>历史</h1>
          </div>
        </div>
        <div className="empty">
          <div className="big">📈</div>
          <p>
            还没有训练记录。
            <br />
            完成一次训练后，这里会出现趋势与明细。
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="screen with-tabbar">
      <div className="topbar">
        <div>
          <div className="sub">训练记录</div>
          <h1>历史</h1>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <b>{stats.sessions}</b>
          <span>训练次数</span>
        </div>
        <div className="stat-card">
          <b>{stats.days}</b>
          <span>训练天数</span>
        </div>
        <div className="stat-card">
          <b>{stats.doneSets}</b>
          <span>完成组数</span>
        </div>
        <div className="stat-card">
          <b>{stats.percent}%</b>
          <span>整体完成率</span>
        </div>
      </div>

      <div className="streak-line">
        {stats.streak > 0 ? (
          <>
            🔥 已连续训练 <b>{stats.streak}</b> 天
          </>
        ) : (
          <>今天还没练，练一次就能续上连击</>
        )}
        <span className="streak-min">累计 {stats.minutes} 分钟</span>
      </div>

      <div className="section-title">近 4 周完成率</div>
      <div className="week-chart">
        {weeks.map((w) => (
          <div className="chart-col" key={w.weekKey}>
            <div className="chart-value">{w.percent}%</div>
            <div className="chart-track">
              <i
                style={{
                  height: `${(w.percent / maxPercent) * 100}%`,
                  background: w.weekKey === currentWeek ? undefined : 'var(--muted-2)',
                }}
              />
            </div>
            <div className="chart-label">{w.label}</div>
          </div>
        ))}
      </div>

      <div className="section-title">训练记录</div>
      {groups.map((g) => {
        const open = openWeek === g.weekKey || (openWeek === null && g.weekKey === groups[0].weekKey)
        const weekDone = g.items.reduce((n, s) => n + progressOfSession(s).doneSets, 0)
        return (
          <div className="history-group" key={g.weekKey}>
            <button className="history-head" onClick={() => setOpenWeek(open ? '' : g.weekKey)}>
              <span>
                {weekRangeLabel(g.weekKey)}
                {g.weekKey === currentWeek && <i className="history-now">本周</i>}
              </span>
              <span className="history-head-right">
                {g.items.length} 次 · {weekDone} 组 {open ? '▲' : '▼'}
              </span>
            </button>
            {open && (
              <div className="history-list">
                {g.items.map((s) => {
                  const p = progressOfSession(s)
                  return (
                    <div className="history-item" key={s.id}>
                      <div className="hi-left">
                        <div className="hi-title">
                          {WEEKDAY_LABEL[s.snapshot.weekday]} · {s.snapshot.dayTitle}
                          {s.solo && <i className="hi-solo">单练</i>}
                        </div>
                        <div className="hi-sub">
                          {formatSessionTime(s.startedAt)} · {sessionMinutes(s)} 分钟 · {s.snapshot.planName}
                        </div>
                      </div>
                      <div className={`hi-percent ${p.percent === 100 ? 'full' : ''}`}>
                        {p.percent}%
                        <span>
                          {p.doneSets}/{p.totalSets}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}

      <div className="hint">
        完成率 = 完成组数 ÷ 总组数，跳过不计入完成
        <br />
        中途退出但已练过的记录也会保留
      </div>
    </div>
  )
}
