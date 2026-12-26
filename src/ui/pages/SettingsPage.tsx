import React, { useEffect, useRef, useState } from 'react'
import { useApp } from '../../data/store'
import { pushBackHandler } from '../../platform/backButton'
import { Segmented, Toggle, Modal, Slider } from '../../ui/components'
import { buildTemplateMarkdown, buildTemplateWorkbook, downloadBlob } from '../../import/template'
import { saveHint, saveLocationHint } from '../../platform/saveFile'
import { storage } from '../../data/storage'
import { countExercises } from '../../import/raw'
import { trainingWeekdayOf } from '../../domain/week'
import { SOUND_STYLES, previewSound } from '../../platform/sound'
import { diagnoseNotifications, sendTestNotification, openExactAlarmSetting } from '../../platform/notify'
import { openBatterySettings } from '../../platform/deviceState'
import { probeTts, speak, speakLoud, openTtsInstall, listZhVoices, type VoiceInfo } from '../../platform/tts'
import { probeVoiceControl, ensureVoicePermission, isNativeApp } from '../../platform/voiceCommand'
import { TRAIN_MODES, WEEKDAY_LABEL, trainModeOf } from '../../domain/types'
import type { Plan, TrainMode } from '../../domain/types'
import { APP_VERSION, APP_VERSION_LABEL } from '../../version'
import { checkUpdate, openDownloadPage, type UpdateInfo } from '../../platform/update'
import { parseBackup } from '../../data/transfer'
import { copyText } from '../../platform/clipboard'

function fmtTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const SECTION_TITLE: Record<'root' | 'training' | 'alert' | 'data' | 'about', string> = {
  root: '设置',
  training: '训练',
  alert: '提醒',
  data: '数据与方案',
  about: '关于',
}

export function SettingsPage({
  onImport,
  onPersonalize,
  onPlans,
}: {
  onImport: () => void
  onPersonalize: () => void
  onPlans: () => void
}) {
  const { data, updateSettings, restoreBackup, refresh, showToast, exportData, importData, savePlan } = useApp()
  const [section, setSection] = useState<'root' | 'training' | 'alert' | 'data' | 'about'>('root')
  const [diagOpen, setDiagOpen] = useState(false)
  const [diagText, setDiagText] = useState('检测中…')
  const [tts, setTts] = useState<{ zh: boolean; detail: string } | null>(null)
  const [voiceOpen, setVoiceOpen] = useState(false)
  const [voices, setVoices] = useState<VoiceInfo[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [updateOpen, setUpdateOpen] = useState(false)
  const s = data.settings

  const runUpdateCheck = async (silent: boolean) => {
    setChecking(true)
    const r = await checkUpdate(APP_VERSION)
    setChecking(false)
    if (r.error) {
      if (!silent) showToast(r.error, 'error')
      return
    }
    if (!r.latest) {
      if (!silent) showToast('已是最新版本 ' + APP_VERSION_LABEL, 'success')
      return
    }
    setUpdateInfo(r.latest)
    setUpdateOpen(true)
  }

  /* 进设置页就探一次中文引擎，播不出来时用户能立刻看到原因 */
  useEffect(() => {
    let alive = true
    void probeTts().then((r) => {
      if (alive) setTts({ zh: r.zh, detail: r.detail })
    })
    return () => {
      alive = false
    }
  }, [])

  /**
   * 从系统语音设置回来时自动重探。
   * 用户装完引擎/下完语音包直接切回来，不用手动再点一次「试听」——
   * 而且 probeTts 会顺带清掉音色缓存，列表才不会还是旧的。
   */
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      void probeTts().then((r) => setTts({ zh: r.zh, detail: r.detail }))
      void listZhVoices().then((v) => setVoices(v))
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  /* 训练模式是方案级设置，改完立即生效；进行中的会话锁的是开练时的快照，不受影响 */
  const mode = trainModeOf(data.plan)
  const modeDesc = TRAIN_MODES.find((m) => m.value === mode)?.desc ?? ''
  const switchMode = (next: TrainMode) => {
    if (next === mode) return
    const updated: Plan = { ...data.plan, trainMode: next }
    void savePlan(updated)
    showToast(next === 'circuit' ? '已切换到轮转训练' : '已切换到顺序训练', 'success')
  }

  /** 打开系统语音设置；失败时给出可照着手点的路径 */
  const goInstallEngine = async () => {
    const r = await openTtsInstall()
    if (!r.ok) {
      showToast('打不开系统语音设置，请手动到「设置 → 其他设置 → 文字转语音」', 'error')
      return
    }
    showToast(
      r.exact
        ? '已打开语音设置，装好引擎后返回这里会自动刷新'
        : '已打开设置，请找「文字转语音输出」',
      'success',
    )
  }
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [pending, setPending] = useState<{ text: string; plans: number; sessions: number; exportedAt: string } | null>(null)
  const importRef = useRef<HTMLInputElement>(null)

  const doRestore = async () => {
    if (!confirmRestore) return
    const ok = await restoreBackup(confirmRestore)
    setConfirmRestore(null)
    showToast(ok ? '已恢复备份' : '备份不存在', ok ? 'success' : 'error')
  }

  const doClear = async () => {
    await storage.savePlan({ ...data.plan, days: data.plan.days.map((d) => ({ ...d, exercises: [], isRestDay: true })) })
    await storage.saveSessions([])
    await storage.saveBackups([])
    await refresh()
    setConfirmClear(false)
    showToast('已清空训练数据', 'success')
  }

  /* 打开「关于」时静默查一次，有新版本才弹窗 */
  useEffect(() => {
    if (section === 'about') void runUpdateCheck(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section])

  /* 二级页：物理返回先回设置根目录，而不是直接退出设置 */
  useEffect(() => {
    if (section === 'root') return
    return pushBackHandler(() => {
      setSection('root')
      return true
    })
  }, [section])

  const exportTemplate = async (kind: 'xlsx' | 'md') => {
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

  return (
    <div className="screen with-tabbar">
      <div className="topbar">
        <div>
          <div className="sub">{section === 'root' ? 'JustDoIt' : '设置'}</div>
          <h1>{SECTION_TITLE[section]}</h1>
        </div>
        {section !== 'root' && (
          <button className="icon-btn" onClick={() => setSection('root')} aria-label="返回">
            ←
          </button>
        )}
      </div>

      {section === 'root' ? (
        <>
          <div className="setting-group" style={{ marginTop: 4 }}>
            <button className="list-link" onClick={() => setSection('training')}>
              <span>训练</span>
              <span className="right">训练模式 · 倒计时 · 过渡休息 ›</span>
            </button>
            <button className="list-link" onClick={() => setSection('alert')}>
              <span>提醒</span>
              <span className="right">震动 · 提示音 · 通知自检 ›</span>
            </button>
            <button className="list-link" onClick={onPersonalize}>
              <span>外观</span>
              <span className="right">
                {data.settings.personalization.gifMode ? 'GIF 界面已开' : '主题 · 底图 · 文字亮度'} ›
              </span>
            </button>
            <button className="list-link" onClick={() => setSection('data')}>
              <span>数据与方案</span>
              <span className="right">{data.plans.length} 个方案 · 导入导出 ›</span>
            </button>
            <button className="list-link" onClick={() => setSection('about')}>
              <span>关于</span>
              <span className="right">{APP_VERSION_LABEL} ›</span>
            </button>
          </div>
          <div className="hint" style={{ marginTop: 18 }}>
            数据保存在本机（IndexedDB），不上传任何服务器。
          </div>
        </>
      ) : section === 'training' ? (
        <>
          <div className="section-title">训练</div>
          <div className="setting-group">
        <div className="setting-item">
          <div>
            <div className="label">训练模式</div>
            <div className="desc">{modeDesc}</div>
          </div>
          <Segmented
            label="训练模式"
            value={mode}
            options={TRAIN_MODES.map((m) => ({ value: m.value, label: m.label }))}
            onChange={switchMode}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">动作间过渡休息</div>
            <div className="desc">换动作时至少休息 {s.transitionRestSec} 秒，不短于动作自己的组间休息</div>
          </div>
          <Segmented
            label="动作间过渡休息时长"
            value={s.transitionRestSec}
            options={[
              { value: 0, label: '0' },
              { value: 30, label: '30' },
              { value: 60, label: '60' },
              { value: 90, label: '90' },
            ]}
            onChange={(v) => void updateSettings({ transitionRestSec: v })}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">准备倒计时</div>
            <div className="desc">点「开始」后倒数几秒（不占用动作时长）</div>
          </div>
          <Segmented
            label="开始前倒数"
            value={s.leadInSec}
            options={[
              { value: 0, label: '关' },
              { value: 3, label: '3s' },
              { value: 5, label: '5s' },
            ]}
            onChange={(v) => void updateSettings({ leadInSec: v })}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">训练中不息屏</div>
            <div className="desc">开启后训练时保持亮屏；离开应用或退出训练即恢复系统设置</div>
          </div>
          <Toggle
            checked={s.keepAwakeOnTrain}
            onChange={(v) => void updateSettings({ keepAwakeOnTrain: v })}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">每日 / 每周切换时刻</div>
            <div className="desc">
              当前 {String(s.weekResetHour).padStart(2, '0')}:00 换天 · 现在算
              {WEEKDAY_LABEL[trainingWeekdayOf(new Date(), s.weekResetHour) as 1]}
              {s.weekResetHour !== 0 && '（设成 00:00 就是自然日）'}
            </div>
          </div>
          <select
            value={s.weekResetHour}
            onChange={(e) => void updateSettings({ weekResetHour: Number(e.target.value) })}
            style={{ width: 92, padding: '8px 10px', flex: 'none' }}
          >
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, '0')}:00
              </option>
            ))}
          </select>
        </div>
          </div>
        </>
      ) : section === 'alert' ? (
        <>
          <div className="section-title">提醒</div>
          <div className="setting-group">
        <div className="setting-item">
          <div>
            <div className="label">动作到点持续震动</div>
            <div className="desc">开启后「时间到」会持续震动，直到你点完成或 +15s（最多 60 秒）</div>
          </div>
          <Toggle checked={s.vibrateOnTimeUp} onChange={(v) => void updateSettings({ vibrateOnTimeUp: v })} />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">提示音</div>
            <div className="desc">倒计时最后 5 秒每秒响一下，到点连响</div>
          </div>
          <Toggle checked={s.soundOn} onChange={(v) => void updateSettings({ soundOn: v })} />
        </div>

        <div
          className="setting-item"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10, opacity: s.soundOn ? 1 : 0.45 }}
        >
          <div className="row">
            <div>
              <div className="label">提示音风格</div>
              <div className="desc">{SOUND_STYLES.find((x) => x.id === s.soundStyle)?.desc ?? ''}</div>
            </div>
            <button
              className="pill"
              disabled={!s.soundOn}
              onClick={() => previewSound(s.soundStyle)}
              style={{ flex: 'none' }}
            >
              ▶ 试听
            </button>
          </div>
          <select
            value={s.soundStyle}
            disabled={!s.soundOn}
            onChange={(e) => void updateSettings({ soundStyle: e.target.value as typeof s.soundStyle })}
          >
            {SOUND_STYLES.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </div>

        <div
          className="setting-item"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, opacity: s.soundOn ? 1 : 0.45 }}
        >
          <div className="row">
            <div>
              <div className="label">提示音音量</div>
              <div className="desc">手机上按「媒体音量」调节才是真正生效的那个</div>
            </div>
          </div>
          <Slider
            label="提示音音量"
            value={s.soundVolume}
            min={0}
            onChange={(v) => void updateSettings({ soundVolume: v })}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">语音播报</div>
            <div className="desc">到点、休息结束、换动作时念出来，不用盯着屏幕</div>
          </div>
          <Toggle checked={s.ttsOn} onChange={(v) => void updateSettings({ ttsOn: v })} />
        </div>

        <div
          className="setting-item"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, opacity: s.ttsOn ? 1 : 0.45 }}
        >
          <div className="row">
            <div>
              <div className="label">播报语速</div>
              <div className="desc">{tts ? tts.detail : '检测中…'}</div>
            </div>
            <button
              className="pill"
              style={{ flex: 'none' }}
              onClick={async () => {
                const r = await probeTts()
                setTts({ zh: r.zh, detail: r.detail })
                if (!r.zh) {
                  showToast('系统语音引擎不支持中文，试试下面的「安装语音引擎」', 'error')
                  return
                }
                const ok = await speakLoud('深蹲，第 2 组，10 次。休息 60 秒', {
                  rate: s.ttsRate,
                  voice: s.ttsVoice || undefined,
                })
                if (!ok) {
                  // 引擎声称支持中文，但语音包没下载 —— 只有试听能暴露出来
                  setTts({ zh: false, detail: '引擎支持中文，但语音包没下载（试听失败）' })
                  showToast('播报失败：语音包可能没下载，点下面的「安装语音引擎」', 'error')
                }
              }}
            >
              试听
            </button>
          </div>
          <Slider
            label="语音播报语速"
            value={Math.round(s.ttsRate * 100)}
            min={70}
            max={130}
            step={5}
            suffix="%"
            onChange={(v) => void updateSettings({ ttsRate: v / 100 })}
          />
          <div style={{ marginTop: 2 }}>
            <div className="label" style={{ fontSize: 13 }}>播报音量</div>
            <div className="desc">
              和提示音分开调。默认就比提示音高，嫌小声可以直接拉满
            </div>
          </div>
          <Slider
            label="语音播报音量"
            value={s.ttsVolume}
            min={0}
            onChange={(v) => void updateSettings({ ttsVolume: v })}
          />
          {tts && !tts.zh && (
            <button className="link-inline" onClick={() => void goInstallEngine()}>
              安装语音引擎
            </button>
          )}
        </div>

        <div className="setting-item" style={{ opacity: s.ttsOn ? 1 : 0.45 }}>
          <div>
            <div className="label">音色</div>
            <div className="desc">
              {s.ttsVoice ? s.ttsVoice.replace(/-(local|network)$/i, '') : '系统默认'}
            </div>
          </div>
          <button
            className="pill"
            style={{ flex: 'none' }}
            onClick={async () => {
              setVoiceOpen(true)
              if (!voices) setVoices(await listZhVoices())
            }}
          >
            选择
          </button>
        </div>

        <div className="setting-item" style={{ opacity: s.ttsOn ? 1 : 0.45 }}>
          <div>
            <div className="label">最后 3 秒报数</div>
            <div className="desc">「三、二、一」，做平板支撑这类动作时不用抬头看</div>
          </div>
          <Toggle
            checked={s.ttsCountdown}
            onChange={(v) => void updateSettings({ ttsCountdown: v })}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">语音控制（离线）</div>
            <div className="desc">
              训练中说按钮上的字就能操作：「开始」「下一组 / 完成」「换边」「跳过休息」「暂停 / 继续」；离线识别、不联网，播报时自动暂停监听，需麦克风权限
            </div>
          </div>
          <Toggle
            checked={s.voiceControlOn}
            onChange={async (v) => {
              if (!v) {
                await updateSettings({ voiceControlOn: false })
                return
              }
              const probe = await probeVoiceControl()
              if (!probe.ok) {
                showToast(
                  probe.reason === 'web' ? '语音控制仅支持 Android App' : '离线语音模型不可用，请重新安装 App',
                  'error',
                )
                return
              }
              const granted = await ensureVoicePermission()
              if (!granted) {
                showToast('需要麦克风权限才能使用语音控制', 'error')
                return
              }
              await updateSettings({ voiceControlOn: true })
              showToast('语音控制已开启，训练中说「开始」「换边」「下一组」试试')
            }}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">音量键 / 耳机键控制</div>
            <div className="desc">
              训练中音量上 = 下一组，音量下 = 换边（耳机线控播放键 = 下一组）；只在动作推进阶段生效，休息时照常调音量，不需要权限
            </div>
          </div>
          <Toggle
            checked={s.keyControlOn}
            onChange={async (v) => {
              if (v && !isNativeApp()) {
                showToast('按键控制仅支持 Android App', 'error')
                return
              }
              await updateSettings({ keyControlOn: v })
              if (v) showToast('按键控制已开启：训练中音量上 = 下一组，音量下 = 换边')
            }}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">二次确认</div>
            <div className="desc">
              训练中点「跳过本组」「换边」，以及「休息一下再回来拉伸」选好时间点「确定」后，先弹确认框，避免手滑误触（「跳过动作」本来就会确认；语音和音量键不受影响）
            </div>
          </div>
          <Toggle
            checked={s.confirmSkipSwapOn}
            onChange={async (v) => {
              await updateSettings({ confirmSkipSwapOn: v })
              if (v) showToast('已开启二次确认：跳过本组、换边、休息后再拉伸前会先问一下')
            }}
          />
        </div>

        <div className="setting-item">
          <div>
            <div className="label">通知自检</div>
            <div className="desc">后台到点提醒不弹时，先点这里看看哪一环没通</div>
          </div>
          <button
            className="pill"
            style={{ flex: 'none' }}
            onClick={() => {
              setDiagText('检测中…')
              setDiagOpen(true)
              void diagnoseNotifications().then(setDiagText)
            }}
          >
            检测
          </button>
        </div>

          </div>
        </>
      ) : section === 'data' ? (
        <>
      <div className="section-title">方案</div>
      <div className="setting-group">
        <button className="list-link" onClick={onPlans}>
          <span>方案库</span>
          <span className="right">{data.plans.length} 个方案 ›</span>
        </button>
        <button className="list-link" onClick={onImport}>
          <span>导入 / 替换方案</span>
          <span className="right">Excel · Markdown ›</span>
        </button>
        <button className="list-link" onClick={() => void exportTemplate('xlsx')}>
          <span>下载 Excel 模板</span>
          <span className="right">.xlsx</span>
        </button>
        <button className="list-link" onClick={() => void exportTemplate('md')}>
          <span>下载 Markdown 模板</span>
          <span className="right">.md</span>
        </button>
        <div className="list-link" style={{ cursor: 'default' }}>
          <span>当前方案</span>
          <span className="right">
            {data.plan.name} · {countExercises(data.plan)} 个动作
          </span>
        </div>
      </div>

      <div className="section-title">备份（保留最近 3 次）</div>
      {data.backups.length === 0 ? (
        <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>
          还没有备份。每次导入覆盖前会自动备份当前方案。
        </div>
      ) : (
        <div className="setting-group">
          {data.backups.map((b) => (
            <button key={b.id} className="list-link" onClick={() => setConfirmRestore(b.id)}>
              <span>
                {b.planName}
                <div style={{ fontSize: 11.5, color: 'var(--muted-2)', marginTop: 2 }}>
                  {fmtTime(b.backedUpAt)} · {b.reason === 'restore' ? '恢复前备份' : '导入覆盖前备份'}
                </div>
              </span>
              <span className="right">恢复</span>
            </button>
          ))}
        </div>
      )}

      <div className="section-title">数据</div>
      <div className="setting-group" style={{ marginBottom: 14 }}>
        <button className="list-link" onClick={() => void exportData()}>
          <span>导出训练数据</span>
          <span className="right">{data.plans.length} 个方案 · .json</span>
        </button>
        <button className="list-link" onClick={() => importRef.current?.click()}>
          <span>导入训练数据</span>
          <span className="right">合并或覆盖</span>
        </button>
      </div>
      <div className="hint" style={{ marginTop: -6, marginBottom: 12 }}>
        {saveLocationHint()}
      </div>
      <input
        ref={importRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          const text = await f.text()
          const parsed = parseBackup(text)
          if (!parsed.ok) {
            showToast(parsed.error, 'error')
            return
          }
          setPending({
            text,
            plans: parsed.data.plans.length,
            sessions: parsed.data.sessions.length,
            exportedAt: parsed.data.exportedAt,
          })
        }}
      />
      <button className="btn danger" onClick={() => setConfirmClear(true)}>
        清空训练记录与方案
      </button>
      <div className="hint">
        数据保存在本机（IndexedDB），不上传任何服务器。
        <br />
        {APP_VERSION_LABEL} · 周进度按设定的重置时刻自动归零
      </div>

        </>
      ) : (
        <>
          <div className="section-title">关于</div>
          <div className="setting-group">
            <div className="list-link" style={{ cursor: 'default' }}>
              <span>版本</span>
              <span className="right">{APP_VERSION_LABEL}</span>
            </div>
            <button className="list-link" onClick={() => void runUpdateCheck(false)} disabled={checking}>
              <span>检查更新</span>
              <span className="right">{checking ? '检查中…' : '›'}</span>
            </button>
            <div className="list-link" style={{ cursor: 'default' }}>
              <span>数据位置</span>
              <span className="right">本机 IndexedDB</span>
            </div>
          </div>
          <div className="hint">
            JustDoIt · 训练记录器
            <br />
            周进度按「每日 / 每周切换时刻」自动归零；所有数据仅保存在本机。
          </div>
        </>
      )}

      <Modal
        open={!!confirmRestore}
        title="恢复这个备份？"
        onClose={() => setConfirmRestore(null)}
      >
        <div className="body">
          当前方案会被<strong>全量覆盖</strong>，恢复前会再自动备份一次当前方案。
        </div>
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setConfirmRestore(null)}>
            取消
          </button>
          <button className="btn primary" onClick={() => void doRestore()}>
            确认恢复
          </button>
        </div>
      </Modal>

      <Modal open={!!pending} title="导入训练数据" onClose={() => setPending(null)}>
        <div className="body">
          备份内容：<strong>{pending?.plans ?? 0} 个方案</strong> ·{' '}
          <strong>{pending?.sessions ?? 0} 条记录</strong>
          {pending?.exportedAt ? `\n导出于 ${pending.exportedAt.slice(0, 10)}` : ''}
          {'\n\n'}合并：保留现有数据，只追加备份里没有的部分
          {'\n'}覆盖：用备份完全替换当前数据（不可撤销）
        </div>
        <div className="modal-actions">
          <button
            className="btn secondary"
            onClick={async () => {
              if (!pending) return
              const r = await importData(pending.text, 'merge')
              setPending(null)
              showToast(r.message, r.ok ? 'success' : 'error')
            }}
          >
            合并导入
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              if (!pending) return
              const r = await importData(pending.text, 'replace')
              setPending(null)
              showToast(r.message, r.ok ? 'success' : 'error')
            }}
          >
            覆盖导入
          </button>
        </div>
      </Modal>

      <Modal open={confirmClear} title="清空所有数据？" onClose={() => setConfirmClear(false)}>
        <div className="body">
          方案、训练记录、备份都会被删除，且<strong>无法撤销</strong>。
        </div>
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setConfirmClear(false)}>
            取消
          </button>
          <button className="btn danger" onClick={() => void doClear()}>
            确认清空
          </button>
        </div>
      </Modal>

      <Modal open={updateOpen} title={`发现新版本 v${updateInfo?.version ?? ''}`} onClose={() => setUpdateOpen(false)}>
        <div className="body">
          当前 {APP_VERSION_LABEL}
          {updateInfo?.notes ? (
            <>
              {'\n\n'}
              {updateInfo.notes}
            </>
          ) : null}
        </div>
        <div className="modal-actions">
          <button
            className="btn primary"
            onClick={() => {
              if (updateInfo?.url) void openDownloadPage(updateInfo.url)
              setUpdateOpen(false)
            }}
          >
            去下载
          </button>
          <button className="btn secondary" onClick={() => setUpdateOpen(false)}>
            稍后
          </button>
        </div>
      </Modal>

      <Modal open={voiceOpen} title="选择音色" onClose={() => setVoiceOpen(false)}>
        <div className="body">
          点一下立即试听并生效。优先选「离线」的——「联网」音色断网时会播不出来。
        </div>
        {voices === null ? (
          <div className="hint">读取音色列表…</div>
        ) : voices.length === 0 ? (
          <>
            <div className="hint">
              系统引擎没有可用的中文音色，只能保持默认。
              <br />
              装一个中文语音引擎（如「讯飞语记」）或下载语音包后再回来。
            </div>
            <button className="btn secondary" style={{ height: 40 }} onClick={() => void goInstallEngine()}>
              打开系统语音设置
            </button>
          </>
        ) : (
          <div className="voice-list">
            <button
              className={`voice-item ${s.ttsVoice ? '' : 'on'}`}
              onClick={async () => {
                await updateSettings({ ttsVoice: '' })
                await speak('这是系统默认音色', { rate: s.ttsRate })
              }}
            >
              <span className="v-name">系统默认</span>
              <span className="v-tag">—</span>
            </button>
            {voices.map((v) => (
              <button
                key={v.uri}
                className={`voice-item ${s.ttsVoice === v.uri ? 'on' : ''}`}
                onClick={async () => {
                  await updateSettings({ ttsVoice: v.uri })
                  const ok = await speak('这是当前音色，深蹲，第 2 组，10 次', {
                    rate: s.ttsRate,
                    voice: v.uri,
                  })
                  if (!ok && !v.local) showToast('这个音色需要联网，当前播不出来', 'error')
                }}
              >
                <span className="v-name">{v.label}</span>
                <span className="v-tag">{v.local ? '离线' : '联网'}</span>
              </button>
            ))}
          </div>
        )}
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setVoiceOpen(false)}>
            关闭
          </button>
        </div>
      </Modal>

      <Modal open={diagOpen} title="通知自检" onClose={() => setDiagOpen(false)}>
        <div className="diag-text">{diagText}</div>
        <div className="modal-actions stack">
          <button
            className="btn secondary"
            onClick={async () => {
              const ok = await copyText(diagText)
              showToast(ok ? '日志已复制，可以直接粘贴发我' : '复制失败，请长按文本手动选择', ok ? 'success' : 'error')
            }}
          >
            复制日志
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              const r = await sendTestNotification()
              showToast(
                r.ok
                  ? '已发测试通知，5 秒后到达'
                  : r.reason === 'no-exact-alarm'
                    ? '精确闹钟未授权，点下面的按钮去开'
                    : r.reason === 'no-permission'
                      ? '通知权限未允许，去系统设置开启'
                      : '发送失败：' + (r.detail ?? r.reason ?? '未知'),
                r.ok ? 'success' : 'error',
              )
            }}
          >
            发一条测试通知
          </button>
          <button className="btn ghost" onClick={() => void openExactAlarmSetting()}>
            打开「闹钟和提醒」授权
          </button>
          <button
            className="btn ghost"
            onClick={async () => {
              const ok = await openBatterySettings()
              if (!ok) showToast('仅 Android App 可用；可到系统设置 → 电池 → 应用启动管理里放行本应用', 'error')
            }}
          >
            忽略电池优化（保活）
          </button>
          <button className="btn secondary" onClick={() => setDiagOpen(false)}>
            关闭
          </button>
        </div>
      </Modal>
    </div>
  )
}
