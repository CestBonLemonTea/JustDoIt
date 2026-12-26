import React, { useState } from 'react'
import { Modal, Ring, TagChip } from '../../ui/components'
import { useApp } from '../../data/store'
import type { DayPlan, Session } from '../../domain/types'
import { TAG_META, WEEKDAY_LABEL, dayStatus, trainModeOf } from '../../domain/types'
import { formatDateCN, weekKeyOf, trainingWeekdayOf, trainingDayKey } from '../../domain/week'
import { latestSessionFor, progressOfSession, tagDistribution, totalSetsOfDay } from '../../domain/progress'
import { isTrainingNow } from '../../domain/session'

function formatClock2(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function TodayPage({
  onStart,
  onPickDay,
  onImport,
  onSettings,
  onOpenWeek,
  onCustom,
  onResumeCustom,
  onResumeOther,
}: {
  onStart: (day: DayPlan) => void
  onPickDay: () => void
  onImport: () => void
  onSettings: () => void
  onOpenWeek: () => void
  onCustom: () => void
  onResumeCustom: (session: Session) => void
  /** 继续别处挂着的训练（另一天的整套训练 / 单练），用于结束它或接着练 */
  onResumeOther: (session: Session) => void
}) {
  const { data, markDayOff, clearDayOff, dayOffFor } = useApp()
  const [offOpen, setOffOpen] = useState(false)
  const now = new Date()
  const resetHour = data.settings.weekResetHour
  const weekday = trainingWeekdayOf(now, resetHour)
  const weekKey = weekKeyOf(now, resetHour)
  const day = data.plan.days.find((d) => d.weekday === weekday)

  const session = day ? latestSessionFor(data.sessions, day.id, weekKey) : undefined
  // 今天是否已被标成「临时休息」（只影响本周这一天）
  const off = day ? dayOffFor(day.id, weekKey) : undefined
  const progress = progressOfSession(session)
  const total = day ? totalSetsOfDay(day) : 0
  const dist = tagDistribution(day)
  const hasAnyExercise = data.plan.days.some((d) => d.exercises.length > 0)
  // 轮转模式：圈数 = 组数最多的那个动作的组数
  const circuit = trainModeOf(data.plan) === 'circuit'
  const cycles = day ? Math.max(0, ...day.exercises.map((e) => e.sets)) : 0
  // 本周另一天还挂着未结束的训练（幽灵会话不算）
  const aliveIds = new Set(data.plan.days.map((d) => d.id))
  // 挂了「稍后拉伸」提醒的会话
  const pendingStretch = data.sessions.find(
    (x) => isTrainingNow(x) && typeof x.stretchRemindAt === 'number' && x.stretchRemindAt > 0,
  )
  const stretchDay = pendingStretch ? data.plan.days.find((d) => d.id === pendingStretch.dayPlanId) : undefined

  const otherActive = data.sessions.find(
    (x) => isTrainingNow(x) && x.weekKey === weekKey && x.dayPlanId !== (day?.id ?? '') && aliveIds.has(x.dayPlanId),
  )

  // 今天这天的「单练」进行中：它不参与日进度（latestSessionFor 排除 solo），
  // 但会拦住再练一次 / 新训练，所以必须给一个「继续」入口去结束它
  const todaySolo = day
    ? data.sessions.find(
        (x) =>
          x.solo === true &&
          x.custom !== true &&
          isTrainingNow(x) &&
          x.weekKey === weekKey &&
          x.dayPlanId === day.id,
      )
    : undefined

  const otherBanner = otherActive ? (
    <div className="stretch-banner is-active">
      <div>▶ 进行中 · {otherActive.snapshot.dayTitle}</div>
      <button className="banner-btn" onClick={() => onResumeOther(otherActive)}>
        继续
      </button>
    </div>
  ) : null

  const soloBanner = todaySolo ? (
    <div className="stretch-banner is-active">
      <div>▶ 单练进行中 · {todaySolo.snapshot.dayTitle}</div>
      <button className="banner-btn" onClick={() => onResumeOther(todaySolo)}>
        继续
      </button>
    </div>
  ) : null

  // 今天还没结束的自定义计时：临时会话不进 plan 的天，单独给个「继续」入口
  const todayKey = trainingDayKey(now, resetHour)
  const activeCustom = data.sessions.find(
    (x) => x.custom === true && isTrainingNow(x) && trainingDayKey(x.startedAt, resetHour) === todayKey,
  )
  const customBanner = activeCustom ? (
    <div className="stretch-banner is-custom">
      <div>⏱ 自定义计时进行中 · {activeCustom.snapshot.dayTitle}</div>
      <button className="banner-btn" onClick={() => onResumeCustom(activeCustom)}>
        继续
      </button>
    </div>
  ) : null

  const percent = progress.totalSets > 0 ? progress.percent : 0
  // 真正的休息日：没有这一天，或者被明确标成休息日
  const status = dayStatus(day)
  const isRest = status === 'rest'
  // 训练日但一个动作都没填
  const trainDayEmpty = status === 'train-empty'

  return (
    <div className="screen with-tabbar col">
      <div className="topbar">
        <div>
          <div className="sub">
            {WEEKDAY_LABEL[weekday as 1]} · {formatDateCN(now)}
          </div>
          <h1>{day?.title || WEEKDAY_LABEL[weekday as 1]}</h1>
        </div>
        <div className="topbar-actions">
          <button className="icon-btn" onClick={onCustom} aria-label="自定义计时">
            ⏱
          </button>
          <button className="icon-btn" onClick={onSettings} aria-label="设置">
            ⚙
          </button>
        </div>
      </div>

      {!hasAnyExercise ? (
        <div className="empty">
          <div className="big">📋</div>
          <p>
            还没有训练计划。
            <br />
            导入你的表格，或先载入一份示例看看流程。
          </p>
          <button className="btn primary" onClick={onImport}>
            导入训练计划
          </button>
          <div style={{ height: 10 }} />
          <button className="btn ghost" onClick={onOpenWeek}>
            查看周计划
          </button>
          <button className="link-btn" onClick={onCustom}>
            ⏱ 自定义计时 · 临时练一个动作 ›
          </button>
        </div>
      ) : isRest ? (
        <>
          <div className="today-hero" style={{ marginTop: 40 }}>
            <div style={{ fontSize: 46 }}>🛌</div>
            <div className="today-percent" style={{ fontSize: 26, marginTop: 8 }}>
              今天是休息日
            </div>
            <div className="today-sets">恢复也是训练的一部分</div>
          </div>
          {otherBanner}
          {soloBanner}
          {customBanner}
          {day && day.exercises.length > 0 && (
            <button className="btn secondary" style={{ marginBottom: 10 }} onClick={() => onStart(day)}>
              今天还是练一下（{day.exercises.length} 个动作）
            </button>
          )}
          <button className="link-btn" onClick={onPickDay}>
            今天不练这个？换一天练 ›
          </button>
          <button className="link-btn" onClick={onCustom}>
            ⏱ 自定义计时 · 临时练一个动作 ›
          </button>

          <div className="today-footer">
            <button className="btn ghost" onClick={onOpenWeek}>
              去周计划看看
            </button>
          </div>
        </>
      ) : trainDayEmpty ? (
        <>
          <div className="today-hero" style={{ marginTop: 40 }}>
            <div style={{ fontSize: 46 }}>📝</div>
            <div className="today-percent" style={{ fontSize: 26, marginTop: 8 }}>
              训练日还没有动作
            </div>
            <div className="today-sets">去周计划给这天加上动作，或直接改成休息日</div>
          </div>
          {otherBanner}
          {soloBanner}
          {customBanner}
          <button className="btn primary" style={{ marginBottom: 10 }} onClick={onOpenWeek}>
            去加动作
          </button>
          <button className="link-btn" onClick={onPickDay}>
            今天不练这个？换一天练 ›
          </button>
          <button className="link-btn" onClick={onCustom}>
            ⏱ 自定义计时 · 临时练一个动作 ›
          </button>

          <div className="today-footer">
            <button className="btn ghost" onClick={onOpenWeek}>
              去周计划看看
            </button>
          </div>
        </>
      ) : day ? (
        <>
          <div className="today-hero">
            <Ring ratio={progress.ratio} size={196} stroke={11} glow={percent === 100}>
              <div className="today-percent" style={{ color: percent === 100 ? 'var(--green)' : undefined }}>
                {percent}%
              </div>
              <div className="today-sets">
                {progress.doneSets} / {progress.totalSets || total} 组
              </div>
            </Ring>
          </div>

          <div className="today-tags">
            {(Object.keys(TAG_META) as Array<keyof typeof TAG_META>).map((tag) =>
              dist[tag] > 0 ? <TagChip key={tag} tag={tag} count={dist[tag]} /> : null,
            )}
          </div>

          {pendingStretch && stretchDay && (
            <div className="stretch-banner is-remind">
              <div>
                ⏰ 拉伸还没做 · {formatClock2(pendingStretch.stretchRemindAt as number)} 提醒你
              </div>
              <button className="banner-btn" onClick={() => onStart(stretchDay)}>
                现在就开始
              </button>
            </div>
          )}

          {otherBanner}
          {soloBanner}
          {customBanner}

          {off && (
            <div className="stretch-banner is-off">
              <div>🌙 今天已记作临时休息</div>
              <button className="banner-btn" onClick={() => void clearDayOff(day.id, weekKey)}>
                取消
              </button>
            </div>
          )}

          <button className="link-btn" onClick={onPickDay}>
            今天不练这个？换一天练 ›
          </button>
          <button className="link-btn" onClick={onCustom}>
            ⏱ 自定义计时 · 临时练一个动作 ›
          </button>

          {!off && (
            <button
              className="day-pick is-rest off-entry"
              onClick={() => setOffOpen(true)}
              aria-label="今天临时休息"
            >
              <span className="dp-day">🌙</span>
              <span className="dp-title">今天临时休息</span>
              <span className="dp-tag is-rest">跳过今日</span>
            </button>
          )}

          <div className="today-footer">
            {off ? (
              <>
                <button
                  className="btn secondary"
                  onClick={() => {
                    // 决定练了就把「临时休息」撤掉，别让标记和训练记录打架
                    void clearDayOff(day.id, weekKey)
                    onStart(day)
                  }}
                >
                  还是练一下
                </button>
                <div className="hint">今天记作休息，方案没有改动，下周照常</div>
              </>
            ) : progress.finished && progress.totalSets > 0 ? (
              <>
                <button className="btn secondary" onClick={() => onStart(day)}>
                  再练一次
                </button>
                <div className="hint">
                  {progress.full ? '本周这天已 100% 完成 🎉' : `已处理 ${progress.totalSets} 组 · 完成率 ${percent}%`}
                </div>
              </>
            ) : (
              <>
                <button className="btn primary" onClick={() => onStart(day)}>
                  {session && isTrainingNow(session) ? '继续训练' : '开始训练'}
                </button>
                <div className="hint">
                  {otherActive
                    ? `「${otherActive.snapshot.dayTitle}」正在进行中，点上方「继续」结束它再开新的`
                    : circuit
                      ? `${day.exercises.length} 个动作 · ${total} 组 · 轮转 ${cycles} 圈`
                      : `${day.exercises.length} 个动作 · 共 ${total} 组`}
                </div>
              </>
            )}
          </div>
        </>
      ) : null}

      <Modal open={offOpen} title="今天临时休息？" onClose={() => setOffOpen(false)}>
        <div className="hint" style={{ textAlign: 'left', marginTop: 0 }}>
          确认后今天记为休息，今日页不再提示训练进度。
          <br />
          方案本身不改动，下周照常；想练随时点「还是练一下」。
        </div>
        <div className="modal-actions" style={{ marginTop: 14 }}>
          <button className="btn secondary" onClick={() => setOffOpen(false)}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={() => {
              if (!day) return
              void markDayOff(day.id, weekKey)
              setOffOpen(false)
            }}
          >
            确认休息
          </button>
        </div>
      </Modal>
    </div>
  )
}
