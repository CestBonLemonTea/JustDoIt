import React, { useState } from 'react'
import { useApp } from '../../data/store'
import { BackFab, Modal } from '../components'
import { countExercises } from '../../import/raw'
import type { Plan } from '../../domain/types'
import { WEEKDAY_LABEL } from '../../domain/types'

function fmtDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export function PlansPage({
  onBack,
  onImportNew,
  onEdit,
}: {
  onBack: () => void
  onImportNew: () => void
  onEdit: () => void
}) {
  const { data, switchPlan, createPlan, duplicatePlan, renamePlan, deletePlan, showToast } = useApp()
  const [renaming, setRenaming] = useState<Plan | null>(null)
  const [renameText, setRenameText] = useState('')
  const [deleting, setDeleting] = useState<Plan | null>(null)

  const doRename = async () => {
    if (!renaming) return
    await renamePlan(renaming.id, renameText)
    setRenaming(null)
    showToast('已重命名', 'success')
  }

  const doDelete = async () => {
    if (!deleting) return
    const ok = await deletePlan(deleting.id)
    setDeleting(null)
    showToast(ok ? '方案已删除' : '至少保留一个方案', ok ? 'success' : 'error')
  }

  return (
    <div className="screen">
      <BackFab onClick={onBack} />
      <div className="topbar with-fab">
        <div>
          <div className="sub">共 {data.plans.length} 个方案</div>
          <h1>方案库</h1>
        </div>
      </div>

      {data.plans.map((p) => {
        const active = p.id === data.activePlanId
        const total = countExercises(p)
        const trainingDays = p.days.filter((d) => d.exercises.length > 0).length
        return (
          <div className={`plan-card ${active ? 'active' : ''}`} key={p.id}>
            <div className="plan-head">
              <div className="plan-title">
                {p.name}
                {active && <span className="plan-badge">使用中</span>}
              </div>
              <div className="plan-meta">
                {total} 个动作 · {trainingDays} 个训练日 · 导入于 {fmtDate(p.importedAt)}
              </div>
            </div>

            <div className="plan-actions">
              {active ? (
                <button className="plan-btn primary" onClick={onEdit}>
                  编辑
                </button>
              ) : (
                <button
                  className="plan-btn primary"
                  onClick={async () => {
                    await switchPlan(p.id)
                    showToast(`已切换到「${p.name}」`, 'success')
                  }}
                >
                  切换
                </button>
              )}
              <button
                className="plan-btn"
                onClick={() => {
                  setRenaming(p)
                  setRenameText(p.name)
                }}
              >
                重命名
              </button>
              <button
                className="plan-btn"
                onClick={async () => {
                  await duplicatePlan(p.id)
                  showToast('已复制并切换', 'success')
                }}
              >
                复制
              </button>
              {data.plans.length > 1 && (
                <button className="plan-btn danger" onClick={() => setDeleting(p)}>
                  删除
                </button>
              )}
            </div>
          </div>
        )
      })}

      <div className="btn-row" style={{ marginTop: 16 }}>
        <button className="btn secondary" onClick={() => void createPlan()}>
          + 空白方案
        </button>
        <button className="btn primary" onClick={onImportNew}>
          导入新方案
        </button>
      </div>

      <div className="hint">
        切换方案不会删除旧方案的训练记录
        <br />
        删除方案前请确认不再需要它
      </div>

      <Modal open={!!renaming} title="重命名方案" onClose={() => setRenaming(null)}>
        <input value={renameText} onChange={(e) => setRenameText(e.target.value)} autoFocus />
        <div style={{ height: 14 }} />
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setRenaming(null)}>
            取消
          </button>
          <button className="btn primary" onClick={() => void doRename()}>
            保存
          </button>
        </div>
      </Modal>

      <Modal
        open={!!deleting}
        title={`删除「${deleting?.name ?? ''}」？`}
        onClose={() => setDeleting(null)}
      >
        <div className="body">
          方案会被永久删除，该方案的训练记录不再展示（数据仍在本地）。
          {deleting && deleting.id === data.activePlanId && '\n\n这是当前使用中的方案，删除后会切到另一个方案。'}
        </div>
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setDeleting(null)}>
            取消
          </button>
          <button className="btn danger" onClick={() => void doDelete()}>
            确认删除
          </button>
        </div>
      </Modal>
    </div>
  )
}

export function planWeekdaySummary(plan: Plan): string {
  const days = plan.days.filter((d) => d.exercises.length > 0).map((d) => WEEKDAY_LABEL[d.weekday])
  return days.length ? days.join('、') : '全部休息'
}
