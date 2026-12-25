import React, { useMemo, useRef, useState } from 'react'
import { useApp } from '../../data/store'
import type { ParsedDoc } from '../../import/raw'
import { FIELD_LABEL, toPlan, countExercises } from '../../import/raw'
import type { FieldKey } from '../../import/raw'
import { parseMarkdownPlan } from '../../import/markdown'
import { readExcelFile, tableToDoc } from '../../import/excel'
import type { SheetTable } from '../../import/excel'
import { buildExercise } from '../../import/raw'
import { WEEKDAY_LABEL } from '../../domain/types'
import type { Weekday } from '../../domain/types'
import { Modal, BackFab, Segmented } from '../components'
import { buildTemplateMarkdown, buildTemplateWorkbook, downloadBlob } from '../../import/template'
import { saveHint, saveLocationHint } from '../../platform/saveFile'
import sampleMd from '../../samples/week-plan.md?raw'

type Step = 1 | 2 | 3

/** 粘贴导入没有标题时，用时间戳做方案名，避免多个方案同名 */
function pastePlanName(): string {
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `粘贴导入 ${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

const FIELD_OPTIONS: Array<{ value: FieldKey | ''; label: string }> = [
  { value: '', label: '（忽略）' },
  { value: 'weekday', label: FIELD_LABEL.weekday },
  { value: 'tag', label: FIELD_LABEL.tag },
  { value: 'name', label: FIELD_LABEL.name },
  { value: 'scheme', label: FIELD_LABEL.scheme },
  { value: 'rest', label: FIELD_LABEL.rest },
  { value: 'cues', label: FIELD_LABEL.cues },
  { value: 'sub1', label: FIELD_LABEL.sub1 },
  { value: 'sub2', label: FIELD_LABEL.sub2 },
]

export function ImportPage({
  onBack,
  onDone,
  initialMode = 'overwrite',
}: {
  onBack: () => void
  onDone: () => void
  initialMode?: 'overwrite' | 'new'
}) {
  const { data, importPlan, showToast } = useApp()
  const [step, setStep] = useState<Step>(1)
  const [doc, setDoc] = useState<ParsedDoc | null>(null)
  const [tables, setTables] = useState<SheetTable[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [planName, setPlanName] = useState('')
  const [mode, setMode] = useState<'overwrite' | 'new'>(initialMode)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const plan = useMemo(() => (doc ? toPlan(doc, tables ? 'excel' : 'markdown', planName || doc.name) : null), [doc, tables, planName])

  const totalExercises = plan ? countExercises(plan) : 0
  const flaggedCount = useMemo(() => {
    if (!doc) return 0
    let n = 0
    doc.days.forEach((d) =>
      d.rows.forEach((r) => {
        const ex = buildExercise(r, 0)
        if (ex.needsConfirm.length > 0) n++
      }),
    )
    return n
  }, [doc])

  const handleFile = async (file: File) => {
    setError(null)
    try {
      if (/\.(xlsx|xls|csv)$/i.test(file.name)) {
        const res = await readExcelFile(file)
        if (!res.days.length) {
          const msg =
            res.warnings.find((w) => /超出每周 7 天/.test(w)) ??
            '没有解析到任何训练动作，请检查表头是否包含「动作名称」与「方案」'
          setError(msg)
          showToast(msg, 'error')
          return
        }
        setTables(res.tables)
        setDoc(res)
        setPlanName(res.name)
        setStep(2)
      } else if (/\.(md|markdown|txt)$/i.test(file.name)) {
        const text = await file.text()
        const parsed = parseMarkdownPlan(text, file.name.replace(/\.\w+$/, ''))
        if (!parsed.days.length) {
          const msg =
            parsed.warnings.find((w) => /超出每周 7 天/.test(w)) ??
            '没有识别到「# 周一：xxx」这样的日期标题，或表格格式不匹配'
          setError(msg)
          showToast(msg, 'error')
          return
        }
        setTables(null)
        setDoc(parsed)
        setPlanName(parsed.name)
        setStep(3)
      } else {
        setError('支持 .xlsx / .xls / .csv / .md 文件')
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '解析失败'
      setError(msg)
      showToast(msg, 'error')
    }
  }

  const useSample = () => {
    const parsed = parseMarkdownPlan(sampleMd, '示例训练计划')
    setTables(null)
    setDoc(parsed)
    setPlanName(parsed.name)
    setStep(3)
  }

  const downloadTemplate = async (kind: 'xlsx' | 'md') => {
    const res =
      kind === 'xlsx'
        ? await downloadBlob(
            await buildTemplateWorkbook(),
            '训练计划导入模板.xlsx',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          )
        : await downloadBlob(buildTemplateMarkdown(), '训练计划导入模板.md', 'text/markdown;charset=utf-8')
    showToast(
      saveHint(res, kind === 'xlsx' ? '训练计划导入模板.xlsx' : '训练计划导入模板.md'),
      res.ok ? 'success' : 'error',
    )
  }

  const applyMapping = () => {
    if (!tables) return
    const next = tableToDoc(tables, planName || '导入方案')
    if (!next.days.length) {
      const msg = '映射后仍没有动作，请确认「动作名称」与「方案」已正确映射'
      setError(msg)
      showToast(msg, 'error')
      return
    }
    setDoc(next)
    setStep(3)
  }

  const updateRow = (dayIdx: number, rowIdx: number, patch: { scheme?: string; rest?: string }) => {
    if (!doc) return
    const next: ParsedDoc = JSON.parse(JSON.stringify(doc))
    const row = next.days[dayIdx].rows[rowIdx]
    if (patch.scheme !== undefined) row.scheme = patch.scheme
    if (patch.rest !== undefined) row.rest = patch.rest
    setDoc(next)
  }

  const doImport = async () => {
    if (!plan) return
    await importPlan({ ...plan, name: planName || plan.name }, mode)
    setConfirmOpen(false)
    showToast(
      mode === 'new' ? `已新建方案 · ${totalExercises} 个动作` : `已导入 ${totalExercises} 个动作`,
      'success',
    )
    onDone()
  }

  const existingHasData = countExercises(data.plan) > 0

  return (
    <div className="screen">
      <BackFab
        onClick={() => {
          setConfirmOpen(false)
          setPasteOpen(false)
          if (step === 1) onBack()
          else setStep((s) => (s === 3 && tables ? 2 : 1))
        }}
      />
      <div className="topbar with-fab">
        <div>
          <div className="sub">导入向导</div>
          <h1>{step === 1 ? '选择来源' : step === 2 ? '字段映射' : '导入预览'}</h1>
        </div>
      </div>

      <div className="steps">
        <div className={`s ${step >= 1 ? 'done' : ''}`} />
        <div className={`s ${step >= 2 ? 'done' : ''}`} />
        <div className={`s ${step >= 3 ? 'done' : ''}`} />
      </div>

      {error && (
        <div className="warn-item" style={{ borderColor: 'var(--red)', background: 'rgba(255,90,95,.08)', color: '#ffb3b5' }}>
          {error}
        </div>
      )}

      {step === 1 && (
        <>
          <div className="dropzone">
            <div className="big">📥</div>
            <p>
              支持 Excel（.xlsx / .csv）与 Markdown 表格
              <br />
              也支持你自己的表格，下一步手动映射列
            </p>
            <button className="btn primary" onClick={() => fileRef.current?.click()}>
              选择文件
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv,.md,.markdown,.txt"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void handleFile(f)
                e.target.value = ''
              }}
            />
          </div>

          <div style={{ height: 12 }} />
          <button className="btn secondary" onClick={() => setPasteOpen(true)}>
            粘贴 Markdown 文本
          </button>
          <div style={{ height: 10 }} />
          <button className="btn ghost" onClick={useSample}>
            载入示例计划
          </button>

          <div className="section-title" style={{ marginTop: 24 }}>
            没有模板？
          </div>
          <div className="setting-group">
            <button className="list-link" onClick={() => void downloadTemplate('xlsx')}>
              <span>下载 Excel 模板</span>
              <span className="right">.xlsx ›</span>
            </button>
            <button className="list-link" onClick={() => void downloadTemplate('md')}>
              <span>下载 Markdown 模板</span>
              <span className="right">.md ›</span>
            </button>
          </div>
          <div className="hint">
            模板里已写好表头与示例行，照着填就能一次导入成功
            <br />
            {saveLocationHint()}
          </div>
        </>
      )}

      {step === 2 && tables && (
        <>
          <div className="hint" style={{ textAlign: 'left', marginBottom: 14 }}>
            识别到 {tables.length} 个 sheet。把左边的列对应到右边的字段，核心字段是「动作名称 / 方案 / 休息」。
          </div>
          {tables.map((t, ti) => (
            <div className="card" key={t.sheetName} style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 4 }}>{t.sheetName}</div>
              <div style={{ fontSize: 11.5, color: 'var(--muted-2)', marginBottom: 12 }}>
                第 {t.headerRow + 1} 行作为表头 · {t.rows.length} 行数据
                {t.weekdayFromName ? ` · 已按 sheet 名识别为${WEEKDAY_LABEL[t.weekdayFromName as Weekday]}` : ''}
              </div>
              {t.headers.map((h, hi) => {
                const current =
                  (Object.keys(t.mapping) as FieldKey[]).find((k) => t.mapping[k] === hi) ?? ''
                return (
                  <div className="mapping-row" key={hi}>
                    <span className="from">{h || `（第 ${hi + 1} 列，无表头）`}</span>
                    <span style={{ color: 'var(--muted-2)' }}>→</span>
                    <select
                      value={current}
                      onChange={(e) => {
                        const v = e.target.value as FieldKey | ''
                        setTables((prev) => {
                          if (!prev) return prev
                          const next = prev.map((x) => ({ ...x, mapping: { ...x.mapping } }))
                          const target = next[ti]
                          Object.keys(target.mapping).forEach((k) => {
                            if (target.mapping[k as FieldKey] === hi) delete target.mapping[k as FieldKey]
                          })
                          if (v) target.mapping[v] = hi
                          return next
                        })
                      }}
                    >
                      {FIELD_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )
              })}
            </div>
          ))}
          <button className="btn primary" onClick={applyMapping}>
            下一步
          </button>
        </>
      )}

      {step === 3 && doc && (
        <>
          <div style={{ marginBottom: 16 }}>
            <label style={{ fontSize: 11.5, color: 'var(--muted-2)', display: 'block', marginBottom: 5 }}>
              方案名称
            </label>
            <input value={planName} onChange={(e) => setPlanName(e.target.value)} />
          </div>

          <div className="import-mode">
            <Segmented
              label="导入方式"
              value={mode}
              options={[
                { value: 'overwrite', label: '覆盖当前方案' },
                { value: 'new', label: '新建方案' },
              ]}
              onChange={(v) => setMode(v as 'overwrite' | 'new')}
            />
            <div className="import-mode-hint">
              {mode === 'overwrite'
                ? `会替换「${data.plan.name}」，覆盖前自动备份`
                : `保留「${data.plan.name}」，导入后切到新方案`}
            </div>
          </div>

          <div className="card" style={{ marginBottom: 14 }}>
            <div className="row">
              <span style={{ fontSize: 13, color: 'var(--muted)' }}>识别结果</span>
              <span style={{ fontSize: 13 }}>
                {doc.days.length} 天 · {totalExercises} 个动作
                {flaggedCount > 0 && <span style={{ color: 'var(--yellow)' }}> · {flaggedCount} 处需确认</span>}
              </span>
            </div>
          </div>

          {doc.warnings.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              {doc.warnings.slice(0, 4).map((w, i) => (
                <div className="warn-item" key={i}>
                  {w}
                </div>
              ))}
            </div>
          )}

          {doc.days.map((d, di) => {
            const dayExercises = d.rows.map((r, ri) => buildExercise(r, ri))
            if (!dayExercises.length) return null
            return (
              <div className="preview-day" key={`${d.weekday}-${di}`}>
                <div className="head">
                  <span className="t">
                    {WEEKDAY_LABEL[d.weekday as Weekday]}
                    {d.title ? ` · ${d.title}` : ''}
                  </span>
                  <span className="c">{dayExercises.length} 个动作</span>
                </div>
                {dayExercises.map((ex, ri) => {
                  const flagged = ex.needsConfirm.length > 0
                  const key = `${di}-${ri}`
                  return (
                    <div key={key}>
                      <div className={`preview-row ${flagged ? 'flagged' : ''}`}>
                        <span className="n">
                          {ex.name}
                          {ex.perSide && !/每侧|每边|单侧|每腿|每只|单手|单腿|单臂/.test(ex.rawScheme) && (
                            <span style={{ color: 'var(--muted-2)' }}> · 每侧</span>
                          )}
                        </span>
                        <span className="v">
                          <i className={`type-badge ${ex.metric}`}>
                            {ex.metric === 'duration' ? '计时' : '次数'}
                          </i>
                          {ex.rawScheme || '—'} / {ex.restSec}s
                        </span>
                        {flagged && (
                          <button
                            style={{ color: 'var(--yellow)', fontSize: 11, flex: 'none' }}
                            onClick={() => setEditing(editing === key ? null : key)}
                          >
                            改
                          </button>
                        )}
                      </div>
                      {editing === key && (
                        <div className="ex-edit-grid" style={{ margin: '4px 0 10px' }}>
                          <div>
                            <label>方案</label>
                            <input
                              defaultValue={d.rows[ri].scheme}
                              onBlur={(e) => updateRow(di, ri, { scheme: e.target.value })}
                            />
                          </div>
                          <div>
                            <label>休息（秒）</label>
                            <input
                              defaultValue={d.rows[ri].rest}
                              inputMode="numeric"
                              onBlur={(e) => updateRow(di, ri, { rest: e.target.value })}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}

          <button className="btn primary" onClick={() => setConfirmOpen(true)} disabled={totalExercises === 0}>
            确认导入
          </button>
          <div className="hint">导入会覆盖现有 7 天计划，训练历史保留</div>
        </>
      )}

      <Modal open={pasteOpen} title="粘贴 Markdown 表格" onClose={() => setPasteOpen(false)}>
        <div className="body" style={{ marginBottom: 10 }}>
          支持「# 周一：标题」+「| 动作名称 | 方案 |」这种结构。
        </div>
        <textarea
          rows={8}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder={'# 周一：推日\n### 训练\n| 动作名称 | 方案 | 休息（s） |\n|---|---|---|\n| 平板卧推 | 15次×4组 | 90 |'}
        />
        <div style={{ height: 10 }} />
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setPasteOpen(false)}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={() => {
              const parsed = parseMarkdownPlan(pasteText, pastePlanName())
              if (!parsed.days.length) {
                const msg =
                  parsed.warnings.find((w) => /超出每周 7 天/.test(w)) ??
                  '没有识别到日期标题或表格，请检查格式'
                setError(msg)
                showToast(msg, 'error')
                setPasteOpen(false)
                return
              }
              setTables(null)
              setDoc(parsed)
              setPlanName(parsed.name)
              setPasteOpen(false)
              setStep(3)
            }}
          >
            解析
          </button>
        </div>
      </Modal>

      <Modal
        open={confirmOpen}
        title={mode === 'new' ? '新建方案' : existingHasData ? '将覆盖现有方案' : '确认导入'}
        onClose={() => setConfirmOpen(false)}
      >
        <div className="body">
          {mode === 'new' ? (
            <>
              将新建方案 <strong>{planName || plan?.name}</strong>，共 {totalExercises} 个动作。
              {'\n\n'}当前方案「{data.plan.name}」保持不变，导入后自动切换到新方案。
            </>
          ) : existingHasData ? (
            <>
              当前方案：<strong>{data.plan.name}</strong>
              {'\n'}新方案：<strong>{planName || plan?.name}</strong>
              {'\n\n'}覆盖后：
              {'\n'}· 7 天计划全部替换
              {'\n'}· 手动编辑的内容将丢失
              {'\n'}· 训练历史保留（不受影响）
              {'\n\n'}已自动备份当前方案（设置 → 备份 → 可恢复）
            </>
          ) : (
            <>将导入 {totalExercises} 个动作到 7 天计划。</>
          )}
        </div>
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setConfirmOpen(false)}>
            取消
          </button>
          <button className="btn primary" onClick={() => void doImport()}>
            {mode === 'new' ? '确认新建' : '确认覆盖'}
          </button>
        </div>
      </Modal>
    </div>
  )
}
