import React, { useMemo, useState } from 'react'
import { useApp } from '../../data/store'
import { BackFab, Segmented, Toggle } from '../components'
import type { Metric, Tag } from '../../domain/types'
import { TAGS } from '../../domain/types'
import type { CustomExerciseInput } from '../../domain/session'
import { normalizeCustomInput } from '../../domain/session'
import { buildScheme } from '../../domain/scheme'

/** 上次填的内容记在本机，下次打开直接接着用；换动作时改一下就行 */
const DRAFT_KEY = 'jdo.customTimerDraft.v1'

const DEFAULT_INPUT: CustomExerciseInput = {
  name: '',
  tag: '拉伸',
  metric: 'duration',
  value: 30,
  sets: 3,
  perSide: false,
  restSec: 30,
}

function readDraft(): CustomExerciseInput | null {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null')
    if (!raw || typeof raw !== 'object') return null
    return normalizeCustomInput({
      name: typeof raw.name === 'string' ? raw.name : '',
      tag: TAGS.includes(raw.tag as Tag) ? (raw.tag as Tag) : '拉伸',
      metric: raw.metric === 'reps' ? 'reps' : 'duration',
      value: Number(raw.value) || DEFAULT_INPUT.value,
      sets: Number(raw.sets) || DEFAULT_INPUT.sets,
      perSide: raw.perSide === true,
      restSec: Number.isFinite(Number(raw.restSec)) ? Number(raw.restSec) : DEFAULT_INPUT.restSec,
    })
  } catch {
    return null
  }
}

const digits = (v: string, maxLen: number) => v.replace(/[^\d]/g, '').slice(0, maxLen)

export function CustomTimerPage({
  onBack,
  onStart,
}: {
  onBack: () => void
  onStart: (input: CustomExerciseInput) => void
}) {
  const { data, showToast, clearCustomHistory } = useApp()
  const init = useMemo(() => readDraft() ?? DEFAULT_INPUT, [])

  const [name, setName] = useState(init.name)
  const [tag, setTag] = useState<Tag>(init.tag)
  const [tagTouched, setTagTouched] = useState(false)
  const [metric, setMetric] = useState<Metric>(init.metric)
  const [value, setValue] = useState(String(init.value))
  const [sets, setSets] = useState(String(init.sets))
  const [rest, setRest] = useState(String(init.restSec))
  const [perSide, setPerSide] = useState(init.perSide)

  /** 没手动选归类时，按名字里的关键词自动归类，减少一个必填项 */
  const onNameChange = (v: string) => {
    setName(v)
    if (tagTouched) return
    if (/热身/.test(v)) setTag('热身')
    else if (/拉伸|放松|恢复/.test(v)) setTag('拉伸')
    else if (/训练|力量|深蹲|硬拉|卧推|推举|划船|引体|俯卧撑|卷腹|支撑/.test(v)) setTag('训练')
  }

  const valueNum = Number(value)
  const setsNum = Number(sets)
  const restNum = Number(rest)
  const valid =
    value.trim() !== '' &&
    sets.trim() !== '' &&
    rest.trim() !== '' &&
    Number.isFinite(valueNum) &&
    valueNum >= 1 &&
    Number.isFinite(setsNum) &&
    setsNum >= 1 &&
    Number.isFinite(restNum) &&
    restNum >= 0

  const preview = normalizeCustomInput({
    name,
    tag,
    metric,
    value: valid ? valueNum : 1,
    sets: valid ? setsNum : 1,
    perSide,
    restSec: valid ? restNum : 0,
  })
  const unit = preview.metric === 'duration' ? '秒' : '次'
  const scheme = buildScheme({
    metric: preview.metric,
    value: preview.value,
    unitLabel: unit,
    sets: preview.sets,
    perSide: preview.perSide,
  })
  const valuePresets = preview.metric === 'duration' ? ['20', '30', '45', '60'] : ['8', '10', '12', '15']
  const restPresets = ['15', '30', '60', '90']

  /** 最近用过的自定义计时：从本机保存的自定义会话里去重取前 4 个，点一下就能再次使用 */
  const recent = useMemo(() => {
    const seen = new Set<string>()
    const out: CustomExerciseInput[] = []
    const list = data.sessions
      // 只列已经结束/放弃的；正在计时的那条挂在今日页横幅上，不算「历史」
      .filter((s) => s.custom === true && s.status !== 'active' && !!s.snapshot.exercises[0])
      .sort((a, b) => b.startedAt - a.startedAt)
    for (const s of list) {
      const e = s.snapshot.exercises[0]
      const cfg = normalizeCustomInput({
        name: e.name,
        tag: e.tag,
        metric: e.metric,
        value: e.value,
        sets: e.sets,
        perSide: e.perSide,
        restSec: e.restSec,
      })
      const key = `${cfg.name}|${cfg.tag}|${cfg.metric}|${cfg.value}|${cfg.sets}|${cfg.perSide}|${cfg.restSec}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(cfg)
      if (out.length >= 4) break
    }
    return out
  }, [data.sessions])

  const applyRecent = (cfg: CustomExerciseInput) => {
    setName(cfg.name)
    setTag(cfg.tag)
    // 复用后如果又改了名字，仍按名字关键词重新归类
    setTagTouched(false)
    setMetric(cfg.metric)
    setValue(String(cfg.value))
    setSets(String(cfg.sets))
    setRest(String(cfg.restSec))
    setPerSide(cfg.perSide)
  }

  const clearRecent = async () => {
    const n = await clearCustomHistory()
    showToast(n > 0 ? `已清除 ${n} 条最近使用记录` : '没有可清除的记录', 'success')
  }

  const submit = () => {
    if (!valid) {
      showToast('请填写有效的时长 / 次数 / 组数', 'error')
      return
    }
    const input = normalizeCustomInput({
      name,
      tag,
      metric,
      value: valueNum,
      sets: setsNum,
      perSide,
      restSec: restNum,
    })
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(input))
    } catch {
      /* 存不了草稿不影响开始 */
    }
    onStart(input)
  }

  const bumpSets = (delta: number) => {
    const cur = Number(sets) || 1
    setSets(String(Math.max(1, Math.min(99, cur + delta))))
  }

  return (
    <div className="screen custom-page">
      <BackFab onClick={onBack} />
      <div className="topbar with-fab">
        <div>
          <div className="sub">独立小工具 · 临时练一个表外动作，不改周计划</div>
          <h1>自定义计时</h1>
        </div>
      </div>

      {recent.length > 0 && (
        <>
          <div className="section-head" style={{ marginTop: 0 }}>
            <div className="section-title">最近用过</div>
            <button type="button" className="section-clear" onClick={() => void clearRecent()}>
              清除
            </button>
          </div>
          <div className="recent-list">
            {recent.map((cfg) => {
              const unitOf = cfg.metric === 'duration' ? '秒' : '次'
              return (
                <button
                  key={`${cfg.name}|${cfg.metric}|${cfg.value}|${cfg.sets}|${cfg.perSide}|${cfg.restSec}`}
                  type="button"
                  className="recent-item"
                  onClick={() => applyRecent(cfg)}
                >
                  <span className="ri-name">{cfg.name}</span>
                  <span className="ri-meta">
                    {buildScheme({
                      metric: cfg.metric,
                      value: cfg.value,
                      unitLabel: unitOf,
                      sets: cfg.sets,
                      perSide: cfg.perSide,
                    })}{' '}
                    · 休息 {cfg.restSec}s
                  </span>
                </button>
              )
            })}
          </div>
        </>
      )}

      <div className="section-title">动作</div>
      <div className="setting-group custom-form">
        <div className="custom-field">
          <label htmlFor="custom-name">动作名称</label>
          <input
            id="custom-name"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            placeholder="例如：腿部拉伸"
            maxLength={24}
            autoComplete="off"
          />
        </div>
        <div className="custom-row">
          <div>
            <div className="label">归类</div>
            <div className="desc">只影响动作标识的颜色</div>
          </div>
          <Segmented
            value={tag}
            options={TAGS.map((t) => ({ value: t, label: t }))}
            onChange={(v) => {
              setTagTouched(true)
              setTag(v as Tag)
            }}
            label="归类"
          />
        </div>
      </div>

      <div className="section-title">训练量</div>
      <div className="setting-group custom-form">
        <div className="custom-row">
          <div>
            <div className="label">类型</div>
            <div className="desc">计时型到点提醒；次数型自己数，做完点完成</div>
          </div>
          <Segmented
            value={metric}
            options={[
              { value: 'duration', label: '计时' },
              { value: 'reps', label: '次数' },
            ]}
            onChange={(v) => setMetric(v as Metric)}
            label="类型"
          />
        </div>

        <div className="custom-field">
          <label htmlFor="custom-value">{preview.metric === 'duration' ? '每组时长' : '每组次数'}</label>
          <div className="input-unit">
            <input
              id="custom-value"
              inputMode="numeric"
              value={value}
              onChange={(e) => setValue(digits(e.target.value, 4))}
              aria-label={preview.metric === 'duration' ? '每组时长（秒）' : '每组次数'}
            />
            <span className="unit">{unit}</span>
          </div>
          <div className="quick-row">
            {valuePresets.map((p) => (
              <button
                key={p}
                type="button"
                className={`quick-chip ${value === p ? 'active' : ''}`}
                onClick={() => setValue(p)}
              >
                {p}
                {unit}
              </button>
            ))}
          </div>
        </div>

        <div className="custom-row">
          <div>
            <div className="label">组数</div>
            <div className="desc">{perSide ? '每组左右各做一遍' : '同一个动作重复几组'}</div>
          </div>
          <div className="stepper">
            <button type="button" onClick={() => bumpSets(-1)} aria-label="减少组数">
              −
            </button>
            <input
              id="custom-sets"
              inputMode="numeric"
              value={sets}
              onChange={(e) => setSets(digits(e.target.value, 2))}
              aria-label="组数"
            />
            <button type="button" onClick={() => bumpSets(1)} aria-label="增加组数">
              +
            </button>
          </div>
        </div>

        <div className="custom-row">
          <div>
            <div className="label">每侧（换边）</div>
            <div className="desc">左侧做完点「换边」再做右侧，左右都完成才算一组</div>
          </div>
          <Toggle checked={perSide} onChange={setPerSide} label="每侧（换边）" />
        </div>

        <div className="custom-field">
          <label htmlFor="custom-rest">组间休息</label>
          <div className="input-unit">
            <input
              id="custom-rest"
              inputMode="numeric"
              value={rest}
              onChange={(e) => setRest(digits(e.target.value, 3))}
              aria-label="组间休息（秒）"
            />
            <span className="unit">秒</span>
          </div>
          <div className="quick-row">
            {restPresets.map((p) => (
              <button
                key={p}
                type="button"
                className={`quick-chip ${rest === p ? 'active' : ''}`}
                onClick={() => setRest(p)}
              >
                {p}秒
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="custom-summary">
        <div className="cs-main">{valid ? `${scheme} · 组间休息 ${preview.restSec} 秒` : '请先填写完整的训练量'}</div>
        <div className="cs-sub">
          {preview.perSide ? '每侧动作：左侧完成后点「换边」自动开始右侧。' : ''}
          独立小工具：不改动周计划，也不计入训练历史与统计；记录只保存在本机，方便下次再用。准备倒计时按设置里的{' '}
          {data.settings.leadInSec} 秒。
        </div>
      </div>

      <div style={{ marginTop: 18 }}>
        <button className="btn primary" onClick={submit} disabled={!valid}>
          ▶　开始计时
        </button>
      </div>
    </div>
  )
}
