import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../../data/store'
import type { DayPlan, Exercise, Metric, Plan, Substitute, Tag, Weekday } from '../../domain/types'
import { TAGS, TAG_META, WEEKDAY_LABEL } from '../../domain/types'
import { buildScheme, canUseForm, nameImpliesPerSide, parseRest, parseScheme } from '../../domain/scheme'
import { buildExercise, uid } from '../../import/raw'
import { BackFab, Segmented, Toggle } from '../components'

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

export function EditorPage({
  weekday,
  onBack,
  onSolo,
}: {
  weekday: Weekday
  onBack: () => void
  /** 单练：只开这一个动作，不带热身和拉伸；传 substitute 表示练的是某个替换方案 */
  onSolo: (day: DayPlan, exercise: Exercise, substitute?: Substitute) => void
}) {
  const { data, savePlan, showToast } = useApp()
  const [selDay, setSelDay] = useState<Weekday>(weekday)
  const [openId, setOpenId] = useState<string | null>(null)
  /** 正在编辑的替换方案：哪个动作的第几条 */
  const [editingSub, setEditingSub] = useState<{ exId: string; index: number } | null>(null)

  const day = useMemo(() => data.plan.days.find((d) => d.weekday === selDay), [data.plan, selDay])
  const [titleDraft, setTitleDraft] = useState(day?.title ?? '')

  useEffect(() => {
    setTitleDraft(day?.title ?? '')
    setOpenId(null)
  }, [selDay, day?.title])

  const mutate = (fn: (plan: Plan) => void) => {
    const next = clone(data.plan)
    fn(next)
    void savePlan(next)
  }

  /** 显式切到文本框的动作（默认由 canUseForm 决定） */
  const [textModeFor, setTextModeFor] = useState<Record<string, boolean>>({})
  /** 记住每个动作原本的次数单位（圈/个/米），切到计时再切回来时不被「秒」顶掉 */
  const repsUnitRef = useRef<Record<string, string>>({})

  const updateExercise = (id: string, patch: Partial<Exercise> & { scheme?: string }) => {
    const { scheme, ...rest } = patch
    mutate((plan) => {
      const d = plan.days.find((x) => x.weekday === selDay)
      const ex = d?.exercises.find((e) => e.id === id)
      if (!ex) return
      Object.assign(ex, rest)
      if (scheme !== undefined) {
        const p = parseScheme(scheme)
        ex.rawScheme = scheme
        ex.metric = p.metric
        ex.value = p.value
        ex.unitLabel = p.unitLabel
        ex.sets = Math.max(1, p.sets)
        ex.perSide = p.perSide
        ex.needsConfirm = []
      }
      if (patch.restSec !== undefined) {
        const r = parseRest(patch.restSec)
        ex.restSec = r.restSec
        ex.restSecRaw = String(patch.restSec)
        ex.restNeedsConfirm = false
      }
    })
  }

  /** 次数 ⇄ 计时 切换：先把单位归位，再生成方案文本 */
  const switchMetric = (ex: Exercise, metric: Metric) => {
    if (metric === ex.metric) return
    if (ex.metric === 'reps' && ex.unitLabel) repsUnitRef.current[ex.id] = ex.unitLabel
    const unitLabel = metric === 'duration' ? '秒' : repsUnitRef.current[ex.id] || '次'
    updateExercise(ex.id, {
      scheme: buildScheme({
        metric,
        value: ex.value,
        unitLabel,
        sets: ex.sets,
        perSide: ex.perSide,
      }),
    })
  }

  const move = (id: string, dir: -1 | 1) => {
    mutate((plan) => {
      const d = plan.days.find((x) => x.weekday === selDay)
      if (!d) return
      const idx = d.exercises.findIndex((e) => e.id === id)
      const target = idx + dir
      if (idx < 0 || target < 0 || target >= d.exercises.length) return
      const [item] = d.exercises.splice(idx, 1)
      d.exercises.splice(target, 0, item)
      d.exercises.forEach((e, i) => (e.order = i))
    })
  }

  const remove = (id: string) => {
    mutate((plan) => {
      const d = plan.days.find((x) => x.weekday === selDay)
      if (!d) return
      d.exercises = d.exercises.filter((e) => e.id !== id)
      d.exercises.forEach((e, i) => (e.order = i))
      // 训练日/休息日只由上面的开关决定，删空动作不会偷偷改这一天的性质
    })
    setOpenId(null)
  }

  const addExercise = () => {
    const ex = buildExercise(
      { name: '新动作', scheme: '10次×3组', rest: '60', cues: '', subs: [], tag: '训练' },
      day?.exercises.length ?? 0,
    )
    mutate((plan) => {
      const d = plan.days.find((x) => x.weekday === selDay)
      if (!d) return
      d.exercises.push(ex)
      // 休息日加动作不改变这一天的性质，避免「填个备选动作就被算成训练日」
    })
    setOpenId(ex.id)
  }

  const saveTitle = () => {
    const t = titleDraft.trim()
    if (!t || t === day?.title) return
    mutate((plan) => {
      const d = plan.days.find((x) => x.weekday === selDay)
      if (d) d.title = t
    })
    showToast('标题已更新', 'success')
  }

  return (
    <div className="screen">
      <BackFab onClick={onBack} />
      <div className="topbar with-fab">
        <div>
          <div className="sub">方案编辑</div>
          <h1>{data.plan.name}</h1>
        </div>
      </div>

      <div className="day-tabs">
        {data.plan.days.map((d) => (
          <button
            key={d.id}
            className={d.weekday === selDay ? 'active' : ''}
            onClick={() => setSelDay(d.weekday as Weekday)}
          >
            {WEEKDAY_LABEL[d.weekday as Weekday]}
          </button>
        ))}
      </div>

      <div style={{ marginBottom: 14 }}>
        <label style={{ fontSize: 11.5, color: 'var(--muted-2)', display: 'block', marginBottom: 5 }}>
          当日标题
        </label>
        <input value={titleDraft} onChange={(e) => setTitleDraft(e.target.value)} onBlur={saveTitle} />
      </div>

      <div className="setting-item" style={{ marginBottom: 14 }}>
        <div>
          <div className="label">训练日</div>
          <div className="desc">
            {day?.isRestDay ? '休息日 · 动作选填，填了也可以当天手动练' : '训练日 · 建议至少 1 个动作'}
          </div>
        </div>
        <Toggle
          checked={!day?.isRestDay}
          onChange={(v) => {
            mutate((plan) => {
              const d = plan.days.find((x) => x.weekday === selDay)
              if (d) d.isRestDay = !v
            })
            showToast(v ? '已设为训练日' : '已设为休息日，动作改为选填', 'success')
          }}
        />
      </div>

      {day && day.exercises.length === 0 && (
        <div className="empty" style={{ padding: '34px 10px' }}>
          <div className="big">{day.isRestDay ? '🛌' : '📝'}</div>
          <p>
            {day.isRestDay
              ? '休息日。想练的话，点下面的「添加动作」也能填。'
              : '训练日还没有动作，点下面的「添加动作」加一个。'}
          </p>
        </div>
      )}

      {day?.exercises.map((ex, idx) => {
        const open = openId === ex.id
        return (
          <div className="ex-item" key={ex.id}>
            <div className="head" onClick={() => setOpenId(open ? null : ex.id)}>
              <span style={{ color: TAG_META[ex.tag].color, fontSize: 13, flex: 'none' }}>
                {TAG_META[ex.tag].emoji}
              </span>
              <span className="name">{ex.name}</span>
              <div className="ops" onClick={(e) => e.stopPropagation()}>
                <button
                  className="solo-btn"
                  onClick={() => day && onSolo(day, ex)}
                  aria-label="单练这个动作"
                  title="只练这个动作，跳过其余动作"
                >
                  ▶ 单练
                </button>
                <button onClick={() => move(ex.id, -1)} disabled={idx === 0} aria-label="上移">
                  ↑
                </button>
                <button
                  onClick={() => move(ex.id, 1)}
                  disabled={idx === day.exercises.length - 1}
                  aria-label="下移"
                >
                  ↓
                </button>
              </div>
            </div>

            {!open && (
              <div className="scheme">
                <span>
                  方案 <b>{ex.rawScheme || '—'}</b>
                </span>
                <span>
                  休息 <b>{ex.restSec}s</b>
                </span>
                <span>
                  {ex.metric === 'duration' ? '时长型' : '次数型'} · <b>{ex.sets}</b> 组
                </span>
                {ex.substitutes.length > 0 && <span>替换 {ex.substitutes.length}</span>}
              </div>
            )}

            {open && (
              <div>
                <div className="ex-edit-grid">
                  <div className="full">
                    <label>动作名称</label>
                    <input
                      value={ex.name}
                      onChange={(e) => updateExercise(ex.id, { name: e.target.value })}
                    />
                  </div>
                  <div>
                    <label>标签</label>
                    <select
                      value={ex.tag}
                      onChange={(e) => updateExercise(ex.id, { tag: e.target.value as Tag })}
                    >
                      {TAGS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label>休息（秒，只填数字）</label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={ex.restSec}
                      onChange={(e) => updateExercise(ex.id, { restSec: Number(e.target.value) })}
                    />
                  </div>
                  <div className="full">
                    <label>方案</label>
                    {(textModeFor[ex.id] ?? !canUseForm(ex.rawScheme)) ? (
                      <>
                        <input
                          value={ex.rawScheme}
                          onChange={(e) => updateExercise(ex.id, { scheme: e.target.value })}
                          placeholder="15次×4组 / 保持35秒×2组 / 每侧20秒×3组"
                        />
                        <div className="field-help">
                          次数型写「次数×组数」，计时型写「时长×组数」；单侧动作在末尾加「（每侧）」
                        </div>
                        <ParsePreview scheme={ex.rawScheme} />
                        {canUseForm(ex.rawScheme) && (
                          <button
                            className="link-inline"
                            onClick={() => setTextModeFor((m) => ({ ...m, [ex.id]: false }))}
                          >
                            改用表单填写
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <Segmented
                          label="计量方式"
                          value={ex.metric}
                          options={[
                            { value: 'reps', label: '次数' },
                            { value: 'duration', label: '计时' },
                          ]}
                          onChange={(v) => switchMetric(ex, v as Metric)}
                        />
                        <div className="scheme-inputs">
                          <input
                            type="number"
                            min={1}
                            inputMode="numeric"
                            value={ex.value}
                            onChange={(e) =>
                              updateExercise(ex.id, {
                                scheme: buildScheme({
                                  metric: ex.metric,
                                  value: Number(e.target.value) || 1,
                                  unitLabel: ex.unitLabel,
                                  sets: ex.sets,
                                  perSide: ex.perSide,
                                }),
                              })
                            }
                          />
                          <span className="sf-unit">{ex.metric === 'duration' ? '秒' : ex.unitLabel}</span>
                          <span className="sf-x">×</span>
                          <input
                            type="number"
                            min={1}
                            inputMode="numeric"
                            value={ex.sets}
                            onChange={(e) =>
                              updateExercise(ex.id, {
                                scheme: buildScheme({
                                  metric: ex.metric,
                                  value: ex.value,
                                  unitLabel: ex.unitLabel,
                                  sets: Number(e.target.value) || 1,
                                  perSide: ex.perSide,
                                }),
                              })
                            }
                          />
                          <span className="sf-unit">组</span>
                        </div>
                        <div className="scheme-side">
                          <span>单侧（左右各做一遍）</span>
                          <Toggle
                            checked={ex.perSide}
                            onChange={(v) =>
                              updateExercise(ex.id, {
                                scheme: buildScheme({
                                  metric: ex.metric,
                                  value: ex.value,
                                  unitLabel: ex.unitLabel,
                                  sets: ex.sets,
                                  perSide: v,
                                }),
                              })
                            }
                          />
                        </div>
                        <div className="scheme-preview">
                          ={' '}
                          {buildScheme({
                            metric: ex.metric,
                            value: ex.value,
                            unitLabel: ex.unitLabel,
                            sets: ex.sets,
                            perSide: ex.perSide,
                          })}
                          {ex.metric === 'duration' && ex.value >= 120 && (
                            <span className="sf-extra">
                              （{Math.floor(ex.value / 60)} 分{ex.value % 60 ? ' ' + (ex.value % 60) + ' 秒' : ''}）
                            </span>
                          )}
                        </div>
                        <button
                          className="link-inline"
                          onClick={() => setTextModeFor((m) => ({ ...m, [ex.id]: true }))}
                        >
                          改为手动填写
                        </button>
                      </>
                    )}
                  </div>
                  <div className="full">
                    <label>动作要领</label>
                    <textarea
                      rows={3}
                      value={ex.cues}
                      onChange={(e) => updateExercise(ex.id, { cues: e.target.value })}
                    />
                  </div>
                </div>

                <div style={{ marginTop: 12 }}>
                  <label style={{ fontSize: 11.5, color: 'var(--muted-2)' }}>
                    替换方案（{ex.substitutes.length}）
                  </label>
                  {ex.substitutes.map((sub, i) =>
                    editingSub?.exId === ex.id && editingSub.index === i ? (
                      <SubstituteForm
                        key={`edit-${sub.label}-${i}`}
                        initial={sub}
                        submitText="保存"
                        onSubmit={(next) => {
                          mutate((plan) => {
                            const d = plan.days.find((x) => x.weekday === selDay)
                            const target = d?.exercises.find((e) => e.id === ex.id)
                            if (target) target.substitutes.splice(i, 1, next)
                          })
                          setEditingSub(null)
                        }}
                        onCancel={() => setEditingSub(null)}
                      />
                    ) : (
                      <div className="preview-row sub-row" key={`${sub.label}-${i}`}>
                        <span className="n">
                          <span className="n-main">
                            <b style={{ color: 'var(--accent)' }}>{sub.label}</b> {sub.name}
                          </span>
                          <span className="sub-v">
                            {sub.metric === 'duration' ? `${sub.value}秒` : `${sub.value}${sub.unitLabel}`} ×{' '}
                            {sub.sets} 组{sub.perSide ? ' · 每侧' : ''}
                          </span>
                        </span>
                        <button
                          className="solo-mini"
                          onClick={() => day && onSolo(day, ex, sub)}
                          aria-label={`单练${sub.name}`}
                          title={`只练${sub.name}`}
                        >
                          ▶ 单练
                        </button>
                        <button
                          className="row-icon"
                          onClick={() => setEditingSub({ exId: ex.id, index: i })}
                          aria-label={`编辑${sub.name}`}
                          title="编辑这条替换方案"
                        >
                          ✎
                        </button>
                        <button
                          className="row-icon"
                          style={{ color: 'var(--muted-2)', fontSize: 12 }}
                          onClick={() =>
                            mutate((plan) => {
                              const d = plan.days.find((x) => x.weekday === selDay)
                              const target = d?.exercises.find((e) => e.id === ex.id)
                              if (target) target.substitutes.splice(i, 1)
                            })
                          }
                          aria-label={`删除${sub.name}`}
                          title="删除"
                        >
                          ✕
                        </button>
                      </div>
                    ),
                  )}
                  <AddSubstitute
                    onAdd={(sub) =>
                      mutate((plan) => {
                        const d = plan.days.find((x) => x.weekday === selDay)
                        const target = d?.exercises.find((e) => e.id === ex.id)
                        if (target) target.substitutes.push(sub)
                      })
                    }
                  />
                </div>

                <div className="btn-row" style={{ marginTop: 12 }}>
                  <button
                    className="btn primary"
                    style={{ height: 42 }}
                    onClick={() => {
                      // 每次输入都已实时落库，这里只是收起面板；给个反馈免得以为没存
                      setOpenId(null)
                      showToast('已保存', 'success')
                    }}
                  >
                    保存
                  </button>
                  <button
                    className="btn danger"
                    style={{ height: 42 }}
                    onClick={() => remove(ex.id)}
                  >
                    删除动作
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      })}

      <button className="btn secondary" style={{ marginTop: 8 }} onClick={addExercise}>
        + 新增动作
      </button>
      <div className="hint">小改动手动编辑，大改整周结构请重新导入（会先自动备份）</div>
    </div>
  )
}

function AddSubstitute({ onAdd }: { onAdd: (s: Substitute) => void }) {
  const [open, setOpen] = useState(false)

  if (!open) {
    return (
      <button
        className="btn ghost"
        style={{ height: 38, fontSize: 13, marginTop: 8 }}
        onClick={() => setOpen(true)}
      >
        + 添加替换方案
      </button>
    )
  }

  return (
    <SubstituteForm
      submitText="添加"
      onSubmit={(s) => {
        onAdd(s)
        setOpen(false)
      }}
      onCancel={() => setOpen(false)}
    />
  )
}

/**
 * 新增 / 编辑替换方案的同一个表单。
 * 传了 initial 就是编辑（回填原值），不传就是新增。
 */
function SubstituteForm({
  initial,
  submitText,
  onSubmit,
  onCancel,
}: {
  initial?: Substitute
  submitText: string
  onSubmit: (s: Substitute) => void
  onCancel: () => void
}) {
  const [label, setLabel] = useState(initial?.label ?? '居家')
  const [name, setName] = useState(initial?.name ?? '')
  /** 编辑时把已有数值还原成方案文本，改完重新解析 */
  const [scheme, setScheme] = useState(() => {
    if (!initial) return ''
    const unit = initial.metric === 'duration' ? '秒' : initial.unitLabel
    return `${initial.value}${unit}×${initial.sets}组${initial.perSide ? '（每侧）' : ''}`
  })

  const submit = () => {
    if (!name.trim()) return
    const p = parseScheme(scheme || '10次×3组')
    onSubmit({
      label: label.trim() || '替换',
      name: name.trim(),
      metric: p.metric,
      value: p.value,
      unitLabel: p.unitLabel,
      sets: Math.max(1, p.sets),
      // 编辑时保留原来的休息时长，别把用户改过的值重置成 60
      restSec: initial?.restSec ?? 60,
      // 名字里带「单腿/单手/单边」的，方案不写「每侧」也算分侧
      perSide: p.perSide || nameImpliesPerSide(name),
      rawText: `${label}：${name} ${scheme}`,
    })
  }

  return (
    <div className="ex-edit-grid" style={{ marginTop: 8 }}>
      <div>
        <label>标签</label>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="居家/出门" />
      </div>
      <div>
        <label>方案</label>
        <input value={scheme} onChange={(e) => setScheme(e.target.value)} placeholder="15次×3组" />
      </div>
      <div className="full">
        <label>动作名</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="跪姿宽距俯卧撑" />
      </div>
      <div className="full btn-row">
        <button className="btn secondary" style={{ height: 38 }} onClick={onCancel}>
          取消
        </button>
        <button className="btn primary" style={{ height: 38 }} onClick={submit}>
          {submitText}
        </button>
      </div>
    </div>
  )
}

/** 实时显示这句话会被识别成什么，避免填完导入才发现理解错了 */
function ParsePreview({ scheme }: { scheme: string }) {
  const parsed = parseScheme(scheme)
  const unit = parsed.metric === 'duration' ? '秒' : parsed.unitLabel
  const warn = parsed.needsConfirm.length > 0
  return (
    <div className={`parse-preview ${warn ? 'warn' : ''}`}>
      {warn ? '⚠ ' : '✓ '}
      识别为{parsed.metric === 'duration' ? '计时' : '次数'}型 · {parsed.value}
      {unit} × {parsed.sets} 组
      {parsed.perSide ? ' · 每侧' : ''}
      {warn && parsed.needsConfirm.includes('sets') ? '（没写组数，按 1 组算）' : ''}
    </div>
  )
}
