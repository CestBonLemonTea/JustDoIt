import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Session, Tag } from '../../domain/types'
import { TAG_META } from '../../domain/types'
import { announcementFor } from '../../domain/announce'
import {
  matchVoiceCommand,
  shouldCaptureKeys,
  shouldListenForVoice,
  voiceActionFor,
  type VoiceCommand,
} from '../../domain/voice'
import { earliestStart } from '../../domain/session'
import {
  adjustRest,
  begin,
  cancelLeadIn,
  closeAlarm,
  completeSet,
  createTrainState,
  currentCycle,
  currentExercise,
  doneSets,
  formatClock,
  isTimingPaused,
  pauseTiming,
  plus15,
  remainingMs,
  restorePhase,
  resumeTiming,
  skipExercise,
  skipRest,
  skipSet,
  skippedSets,
  keepNotifyOnLeave,
  switchSideAndBegin,
  switchSubstitute,
  tagProgress,
  tick,
  timingRemainingMs,
  toRecords,
  totalCycles,
  totalSets,
  type TrainState,
} from '../../domain/machine'
import { Ring, TagChip, Modal, Overlay } from '../../ui/components'
import { useApp } from '../../data/store'
import { haptics, keepAwake } from '../../platform/native'
import { isInCall } from '../../platform/deviceState'
import { playTick, playAlarm, primeAudio } from '../../platform/sound'
import {
  scheduleCountdown,
  cancelCountdown,
  cancelIfPending,
  ensureNotifyPermission,
  scheduleStretchReminder,
  pushTrace,
  postCountdownNow,
  isCountdownPending,
  wasCountdownDelivered,
  dismissDeliveredCountdown,
} from '../../platform/notify'
import { speakLoud, prewarmLoud, stopTts, isTtsSpeaking, onTtsSpeakingChange } from '../../platform/tts'
import { subscribeVoice, startVoiceListening, stopVoiceListening, setKeyCapture } from '../../platform/voiceCommand'
import { pushBackHandler } from '../../platform/backButton'
import { useNow } from '../useNow'

const DONE_GUARD_MS = 300

/** 语音命令冷却：离线模型可能把一句「开始下一组」拆成两次命中，靠冷却 + 开始后的加长守卫兜住 */
const VOICE_COOLDOWN_MS = 900
const KEY_COOLDOWN_MS = 300
/** 执行「开始」后额外拉长的冷却：挡住同一句里后半截「下一组」把刚开始的组直接完成 */
const BEGIN_ECHO_GUARD_MS = 800

/** 语音命令对应的提示文案（和界面按钮一致） */
const VOICE_CMD_LABEL: Record<VoiceCommand, string> = {
  swap: '换边',
  next: '下一组',
  begin: '开始',
  'skip-rest': '跳过休息',
  pause: '暂停',
  resume: '继续',
}

/* --------------------------- 只订阅时间的叶子组件 --------------------------- */

/**
 * 倒计时的数值永远由「结束时间戳 - 现在」推导，所以真正需要随时间刷新的
 * 只有显示数字和圆环的那几个叶子。把它们单独拆出来自己订阅 useNow，
 * 父组件就不会因为秒针流逝而整棵树重渲染。
 *
 * 它们都只吃原始类型（或只在阶段切换时才换引用的 state），
 * 所以不需要 memo：父组件只在状态机真的推进时才重渲染。
 */

function LeadInNumber({ endAt }: { endAt: number | null }) {
  const now = useNow()
  const left = remainingMs(endAt, now)
  const n = endAt ? Math.max(1, Math.ceil(left / 1000)) : 1
  return (
    <>
      {/* key 挂在这里，数字变化时才有 pop 动画 */}
      <div className="num" key={n}>
        {n}
      </div>
      <div className="caption">准 备</div>
    </>
  )
}

function RestRing({ endAt, totalMs, compact }: { endAt: number | null; totalMs: number; compact: boolean }) {
  const now = useNow()
  const left = remainingMs(endAt, now)
  const ratio = totalMs ? 1 - left / totalMs : 0
  return (
    <Ring ratio={ratio} size={compact ? 172 : 232} stroke={12}>
      <div className="rest-clock" style={compact ? { fontSize: 34 } : undefined}>
        {formatClock(left)}
      </div>
    </Ring>
  )
}

function TimingRing({ state, target }: { state: TrainState; target: number }) {
  const now = useNow()
  const paused = isTimingPaused(state)
  const left = timingRemainingMs(state, now)
  const ratio = state.timingTotalMs ? 1 - left / state.timingTotalMs : 0
  return (
    <Ring ratio={ratio} size={252} stroke={13} glow={!paused}>
      <div className="rest-clock" style={{ fontSize: 52 }}>
        {formatClock(left)}
      </div>
      <div className="ex-sub">{paused ? '已暂停' : `${target} 秒`}</div>
    </Ring>
  )
}

/** GIF 模式下的 HUD 时钟；样式类名和暂停态跟原来一致 */
function HudClock({ state }: { state: TrainState }) {
  const now = useNow()
  const paused = isTimingPaused(state)
  return <div className={`hud-clock ${paused ? 'paused' : ''}`}>{formatClock(timingRemainingMs(state, now))}</div>
}

export function TrainPage({ session, onExit }: { session: Session; onExit: (finished: boolean) => void }) {
  const { data, saveSession, discardSession, showToast, gifUrl, recoverAsset } = useApp()
  const settings = data.settings
  const gifMode = settings.personalization.gifMode && !!gifUrl
  const isCustom = session.custom === true

  const [state, setState] = useState<TrainState>(() => {
    const hasProgress = session.records.some((r) => r.status !== 'pending')
    const base = createTrainState(session.snapshot, {
      weekKey: session.weekKey,
      transitionRestSec: session.transitionRestSec,
      vibrateOnTimeUp: settings.vibrateOnTimeUp,
      soundOn: settings.soundOn,
      startedAt: session.startedAt,
      records: hasProgress ? session.records : undefined,
    })
    return restorePhase(base, Date.now())
  })

  const [cuesOpen, setCuesOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [exitConfirm, setExitConfirm] = useState(false)
  const [skipExConfirm, setSkipExConfirm] = useState(false)
  /** 误触保护：开了设置里的二次确认后，「跳过本组」「换边」先弹确认 */
  const [riskyConfirm, setRiskyConfirm] = useState<'skip-set' | 'switch-side' | null>(null)
  const [restPicker, setRestPicker] = useState(false)
  /** 二级确认：在「休息多久？」里点确定后，再确认一次才真正退出排提醒 */
  const [restConfirm, setRestConfirm] = useState<number | null>(null)
  const [restMin, setRestMin] = useState('20')
  const restPickerNum = Number(restMin)
  const restPickerValid =
    restMin.trim() !== '' && Number.isFinite(restPickerNum) && restPickerNum >= 1 && restPickerNum <= 180
  const restPickerMinutes = Math.max(1, Math.min(180, Math.round(restPickerNum || 20)))
  const lastDoneAt = useRef(0)
  const stateRef = useRef(state)
  stateRef.current = state
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  /** 记录上一次已经「嘟」过的秒数，避免同一秒重复响 */
  const tickSoundRef = useRef<{ key: string; sec: number }>({ key: '', sec: 99 })
  const prevPhase = useRef(state.phase)
  /** 语音播报用的上一阶段；和提示音的 prevPhase 分开，互不干扰 */
  const prevAnnouncePhase = useRef(state.phase)
  const savedRef = useRef<string>('')
  const gifRetriedRef = useRef(false)
  /** 语音命令冷却：防止同一条命令连发两次 */
  const lastVoiceAt = useRef(0)
  const voiceErrShown = useRef(false)
  const voiceSyncRef = useRef<(() => void) | null>(null)

  /**
   * 200ms 心跳：提示音 + 推进状态机。
   *
   * 注意这里不再 setNow —— 显示用的时间交给叶子组件自己订阅（见 useNow）。
   * tick 在没有任何阶段变化时返回同一个 state 引用，React 会直接跳过重渲染，
   * 所以这个 interval 只在「真的到点」那一刻才触发一次页面更新。
   */
  useEffect(() => {
    const id = window.setInterval(() => {
      const t = Date.now()
      maybeCountdownSound(stateRef.current, t)
      setState((s) => tick(s, t))
    }, 200)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 物理返回键：先关浮层，再弹退出确认，绝不直接退出 */
  useEffect(() => {
    return pushBackHandler(() => {
      if (sheetOpen) {
        setSheetOpen(false)
        return true
      }
      if (listOpen) {
        setListOpen(false)
        return true
      }
      if (skipExConfirm) {
        setSkipExConfirm(false)
        return true
      }
      if (riskyConfirm) {
        setRiskyConfirm(null)
        return true
      }
      if (exitConfirm) {
        setExitConfirm(false)
        return true
      }
      haptics.stop()
      setExitConfirm(true)
      return true
    })
  }, [sheetOpen, listOpen, skipExConfirm, riskyConfirm, exitConfirm])

  /* 阶段一变（比如计时到点），之前弹的「跳过 / 换边」确认就作废，避免对着新阶段点确认 */
  useEffect(() => {
    setRiskyConfirm(null)
  }, [state.phase])

  /* 屏幕常亮：设置里开启才生效，离开训练页立即释放 */
  useEffect(() => {
    if (!settings.keepAwakeOnTrain) return
    void keepAwake.on()
    return () => {
      void keepAwake.off()
    }
  }, [settings.keepAwakeOnTrain])

  /* 提示：动作到点 / 休息到点 / 完成 */
  useEffect(() => {
    const prev = prevPhase.current
    prevPhase.current = state.phase

    if (prev === 'SET_TIMEUP' && state.phase !== 'SET_TIMEUP') haptics.stop()

    /**
     * 这里原来有一句 cancelCountdown()：阶段变化时把待发通知撤掉。
     * 但阶段切换正好发生在「到点」那一刻，和系统投递抢跑 ——
     * 后台时会把刚要弹的通知撤掉（表现：有铃声、没通知）。
     * 现在改成「提前 1.2 秒撤」（见下面的 notifyPlan effect），这里只记录。
     */
    // 挂载/设置变化时 prev === 当前阶段，不必记一条「SET_READY → SET_READY」的噪音
    if (prev !== state.phase) pushTrace('phase', `${prev} → ${state.phase}`)
    /**
     * 补响保护：后台被冻结时，回到前台的那一刻才补跑 tick，会直接跳到「时间到」。
     * 如果这时已经过去好几秒，铃声再响就是「一打开 App 就吵」，所以要判断是否还新鲜。
     */
    const fresh = (dueAt: number | null) => !dueAt || Date.now() - dueAt < 4000

    /**
     * 后台到点时，JS 往往还活着（日志能证明），但系统闹钟可能被推迟几十秒。
     * 所以这里主动发通知：先撤掉系统闹钟（避免 40 秒后又来一条），再立刻投递。
     * App 内已经用 WebAudio 播了铃声，通知就静音，免得两个声音叠在一起。
     */
    const pushNow = (title: string, body: string) => {
      void (async () => {
        /**
         * 分两种情况：
         * - 闹钟已经准点投递（大多数手机）→ 什么都不用做，否则会响两次
         * - 闹钟还压在队列里（国产 ROM 会推迟几十秒）→ 撤掉它，自己立刻发
         */
        const stillPending = await isCountdownPending()
        if (!stillPending) {
          pushTrace('post', '跳过：系统闹钟已准点投递')
          return
        }
        await cancelCountdown('后台到点，改由 JS 即时投递')
        // 声音交给通知（系统级播放），不依赖 WebView 的音频通道
        await postCountdownNow(title, body, false)
      })()
    }

    const cur = state.exercises[state.exIndex]
    const name = cur?.name ?? ''
    const setLabel = `第 ${state.setIndex + 1} / ${cur?.sets ?? 1} 组`

    if (state.phase === 'SET_TIMEUP') {
      if (!fresh(state.timeUpAt)) {
        pushTrace('skip', `SET_TIMEUP 已过期 ${Date.now() - (state.timeUpAt ?? 0)}ms，不补响`)
      } else if (appActiveRef.current) {
        // 通知可能刚响过（用户点通知进来的）：查一下投递时间，响过就别在 App 内再响一遍
        const dueAt = state.timeUpAt ?? 0
        void wasCountdownDelivered(dueAt).then((delivered) => {
          if (stateRef.current.phase !== 'SET_TIMEUP') return
          if (delivered) {
            pushTrace('alarm', '通知已响过，App 内不重复响（动作时间到）')
            return
          }
          if (settings.vibrateOnTimeUp) haptics.startContinuous()
          if (settings.soundOn) playAlarm(settings.soundStyle, 3)
        })
      } else if (cur) {
        // 后台：只发通知，声音和震动都由通知负责，避免双份
        pushNow('动作时间到', `「${name}」${setLabel}完成，该休息了`)
      } else {
        pushTrace('skip', 'SET_TIMEUP 但没有当前动作')
      }
    }
    if (state.phase === 'REST_ALARM') {
      if (!fresh(state.restEndAt)) {
        pushTrace('skip', `REST_ALARM 已过期 ${Date.now() - (state.restEndAt ?? 0)}ms，不补响`)
      } else if (appActiveRef.current) {
        const dueAt = state.restEndAt ?? 0
        void wasCountdownDelivered(dueAt).then((delivered) => {
          if (stateRef.current.phase !== 'REST_ALARM') return
          if (delivered) {
            pushTrace('alarm', '通知已响过，App 内不重复响（休息结束）')
            return
          }
          haptics.alarmPattern()
          if (settings.soundOn) playAlarm(settings.soundStyle, 2)
        })
      } else if (cur) {
        pushNow('休息结束', `该练「${name}」${setLabel}了`)
      } else {
        pushTrace('skip', 'REST_ALARM 但没有当前动作')
      }
    }
    if (state.phase === 'SESSION_DONE' && prev !== 'SESSION_DONE') {
      haptics.stop()
      haptics.tap(80)
    }
  }, [state.phase, settings.vibrateOnTimeUp, settings.soundOn, settings.soundStyle])

  useEffect(() => () => haptics.stop(), [])

  /**
   * 到点提醒（动作时间到 / 休息结束）已经被用户处理掉、进入下一阶段后，
   * 把通知栏里那条已经响过的通知收掉；停在 REST_ALARM / SET_TIMEUP 时不收
   * （回前台看到通知还在，避免「响过又消失」）。
   */
  useEffect(() => {
    if (state.phase === 'REST_ALARM' || state.phase === 'SET_TIMEUP') return
    void dismissDeliveredCountdown()
  }, [state.phase])

  /* 持久化：状态变化就写回，保证中断可恢复（5.5） */
  useEffect(() => {
    const finished = state.phase === 'SESSION_DONE'
    const records = toRecords(state, session.id)
    const sig = JSON.stringify({
      p: state.phase,
      e: state.exIndex,
      s: state.setIndex,
      r: records.map((r) => `${r.status}${r.extraSec}`),
      f: finished,
    })
    if (sig === savedRef.current) return
    savedRef.current = sig

    const next: Session = {
      ...session,
      // 起点对齐到第一组真正开始：只选中了某天、隔很久才点【开始】的话，
      // 用进来那一刻会把干等的时间算进训练时长
      startedAt: earliestStart(records) ?? session.startedAt,
      status: finished ? 'finished' : 'active',
      endedAt: finished ? state.endedAt ?? Date.now() : null,
      records,
      runtime: {
        phase: state.phase,
        exIndex: state.exIndex,
        setIndex: state.setIndex,
        leadInEndAt: state.leadInEndAt,
        timingEndAt: state.timingEndAt,
        timingTotalMs: state.timingTotalMs,
        timingPausedAt: state.timingPausedAt,
        pausedRemainingMs: state.pausedRemainingMs,
        restEndAt: state.restEndAt,
        restTotalMs: state.restTotalMs,
        restKind: state.restKind,
        endedAt: state.endedAt,
      },
    }
    void saveSession(next)
  }, [state, session, saveSession])

  const ex = currentExercise(state)

  /* 后台响铃只能靠通知：WebView 切后台后定时器暂停，playAlarm 不会执行 */
  const notifyPlan = useMemo(() => {
    const name = ex?.name ?? ''
    const setLabel = `第 ${state.setIndex + 1} / ${ex?.sets ?? 1} 组`
    if (state.phase === 'SET_TIMING' && state.timingPausedAt === null && state.timingEndAt) {
      return { at: state.timingEndAt, title: '动作时间到', body: `「${name}」${setLabel}完成，该休息了` }
    }
    if ((state.phase === 'REST' || state.phase === 'TRANSITION_REST') && state.restEndAt) {
      return { at: state.restEndAt, title: '休息结束', body: `该练「${name}」${setLabel}了` }
    }
    if (state.phase === 'SET_LEADIN' && state.leadInEndAt) {
      return { at: state.leadInEndAt, title: '准备开始', body: `「${name}」${setLabel}` }
    }
    return null
  }, [state.phase, state.timingEndAt, state.timingPausedAt, state.restEndAt, state.leadInEndAt, ex?.name, ex?.sets, state.setIndex])

  const notifyPlanRef = useRef(notifyPlan)
  notifyPlanRef.current = notifyPlan
  const notifyWarnedRef = useRef(false)
  /** 真正的前后台状态：Android WebView 切后台后 visibilityState 常常仍是 visible */
  const appActiveRef = useRef(true)

  useEffect(() => {
    if (!notifyPlan) {
      // 关键：只有在前台才撤。后台里 JS 只是被节流仍在跑，
      // 这时撤掉等于把刚要弹的通知自己取消——表现就是「有声无通知」。
      // 同理：App 被冻结时，回到前台才轮到阶段切换，这里若是无条件撤，
      // 会把冻结期间已经弹出来的那条删掉
      if (appActiveRef.current) void cancelIfPending('plan-null')
      return
    }
    void scheduleCountdown(notifyPlan).then((r) => {
      if (r.ok || notifyWarnedRef.current) return
      if (r.reason === 'web') return
      notifyWarnedRef.current = true
      showToast(
        r.reason === 'no-permission'
          ? '通知权限未开启，后台不提醒'
          : r.reason === 'no-exact-alarm'
            ? '精确闹钟未授权，后台提醒可能延迟（设置 → 通知自检）'
            : '通知排期失败，后台可能不提醒',
      )
    })

    /**
     * 前台时提前 1.2 秒把通知撤掉，避免和 App 内铃声重复。
     * 用定时器而不是「阶段变化时撤」：定时器在后台被冻结/节流时不会执行，
     * 通知就安全地留在系统队列里；万一执行了，appActiveRef 也会拦住。
     */
    const lead = notifyPlan.at - Date.now() - 1200
    if (lead <= 0) return
    const timer = window.setTimeout(() => {
      if (!appActiveRef.current) return
      /**
       * 定时器在后台会被节流，可能晚于到点才执行。
       * 这时通知已经投递了，再撤就是「响过一声又消失」，所以加一道到期判断。
       */
      const late = Date.now() - notifyPlan.at
      if (late > -300) {
        pushTrace('cancel', `id=1001 跳过（已到点 ${late}ms，保留通知）`)
        return
      }
      // 来电 / 通话中：App 内 WebAudio 可能被系统压掉，这时撤掉通知就彻底不响了 —— 留给系统通知
      void isInCall().then((calling) => {
        if (calling) {
          pushTrace('cancel', 'id=1001 跳过（通话中，保留通知响铃）')
          return
        }
        void cancelCountdown('pre-due')
      })
    }, lead)
    return () => window.clearTimeout(timer)
  }, [notifyPlan?.at, notifyPlan?.title, notifyPlan?.body])

  /* 语音播报：只在阶段变化时说一句，内容由纯函数推导（domain/announce） */
  useEffect(() => {
    const prev = prevAnnouncePhase.current
    prevAnnouncePhase.current = state.phase
    if (!settings.ttsOn) return
    /**
     * 到点类语音（时间到 / 休息结束）的补播保护：
     * 挂后台时 JS 被冻结，过十来秒才醒来切到 REST_ALARM —— 系统通知早就「哔哔哔」响过了，
     * 这时再补一句「休息结束…」既晚又和通知叠在一起。超过 4 秒就不再补播。
     */
    const dueAt =
      state.phase === 'REST_ALARM' ? state.restEndAt : state.phase === 'SET_TIMEUP' ? state.timeUpAt : null
    if (dueAt && Date.now() - dueAt >= 4000) {
      pushTrace('skip', `TTS 已过期 ${Date.now() - dueAt}ms，不补播`)
      return
    }
    const text = announcementFor(prev, state)
    if (text) {
      // 播报走大音量通道（合成成文件后用 WebAudio 播，和提示音同增益）
      void speakLoud(text, { rate: settings.ttsRate, voice: settings.ttsVoice || undefined })
    }
    // 只在阶段真正变化时触发；setIndex/exIndex 变化一定伴随阶段变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase, settings.ttsOn, settings.ttsRate])

  /* 离开训练页时闭嘴，别让上一页的话飘到别处 */
  useEffect(() => () => void stopTts(), [])

  /**
   * 免手控制（v1.16.2）：离线语音（按钮文案：开始 / 下一组 / 完成 / 换边 / 跳过休息 / 暂停 / 继续）
   * + 音量键 / 耳机键保底。
   *
   * - 语音在可推进阶段与休息阶段监听，播报期间暂停：否则「时间到，换边」会被自己听见。
   * - 按键只在动作推进阶段捕获音量键，休息时音量键照常调音量；
   *   语音和按键都走同一个 onText → matchVoiceCommand → 阶段门控。
   * - 任何一步失败（没权限 / 模型不可用）都安静退回手动按钮，不阻塞训练。
   */
  useEffect(() => {
    const voiceOn = settings.voiceControlOn
    const keyOn = settings.keyControlOn
    if (!voiceOn && !keyOn) return
    let disposed = false
    let listening = false
    let keyCaptured = false
    let unsub: (() => void) | null = null
    let unsubTts: (() => void) | null = null

    const sync = () => {
      if (disposed) return
      const visible = document.visibilityState === 'visible'
      const phase = stateRef.current.phase

      // 按键：只在动作推进阶段捕获（播报时也照常可用，手按一下比等播报说完快）；休息时音量键还给系统
      const wantKey = keyOn && visible && shouldCaptureKeys(phase)
      if (wantKey !== keyCaptured) {
        keyCaptured = wantKey
        void setKeyCapture(wantKey)
      }

      // 语音：休息阶段也听（「跳过休息」）；播报期间必须暂停，避免自己触发自己
      const wantVoice = voiceOn && visible && shouldListenForVoice(phase) && !isTtsSpeaking()
      if (wantVoice && !listening) {
        listening = true
        void startVoiceListening().then((ok) => {
          if (!ok && !disposed) listening = false
        })
      } else if (!wantVoice && listening) {
        listening = false
        void stopVoiceListening()
      }
    }
    voiceSyncRef.current = sync

    const onText = (text: string, kind: string) => {
      const cmd = matchVoiceCommand(text)
      if (!cmd) return
      const s = stateRef.current
      const e = s.exercises[s.exIndex]
      const action = voiceActionFor(cmd, s.phase, {
        perSide: !!e?.perSide,
        side: s.side,
        paused: isTimingPaused(s),
      })
      if (!action) return
      const now = Date.now()
      // 语音误识别可能连发；按键是手按的，间隔短一点
      if (now - lastVoiceAt.current < (kind === 'key' ? KEY_COOLDOWN_MS : VOICE_COOLDOWN_MS)) return
      lastVoiceAt.current = now
      haptics.tap(30)
      // 「完成」和「下一组」是同一个动作，提示按用户实际说的词显示
      const label = cmd === 'next' && /完成/.test(text) ? '完成' : VOICE_CMD_LABEL[cmd]
      showToast(`已识别：${label}`)
      if (action === 'switch-side') setState((cur) => switchSideAndBegin(cur, Date.now()))
      else if (action === 'complete') setState((cur) => completeSet(cur, Date.now()))
      else if (action === 'begin') {
        // 「开始下一组」会被离线模型拆成「开始」+「下一组」两次命中，刚开局先别让后半句把本组完成
        lastVoiceAt.current = now + BEGIN_ECHO_GUARD_MS
        setState((cur) => begin(cur, Date.now()))
      } else if (action === 'close-alarm') setState((cur) => closeAlarm(cur, Date.now()))
      else if (action === 'skip-rest') {
        haptics.stop()
        setState((cur) => skipRest(cur, Date.now()))
      } else if (action === 'pause') setState((cur) => pauseTiming(cur, Date.now()))
      else if (action === 'resume') setState((cur) => resumeTiming(cur, Date.now()))
    }

    const onVis = () => sync()
    document.addEventListener('visibilitychange', onVis)
    unsubTts = onTtsSpeakingChange(sync)
    void (async () => {
      const u = await subscribeVoice(onText, (code) => {
        if (disposed || voiceErrShown.current) return
        voiceErrShown.current = true
        if (code === 'permission') showToast('麦克风权限不可用，语音控制已停用', 'error')
      })
      if (disposed) {
        u()
        return
      }
      unsub = u
      sync()
    })()

    return () => {
      disposed = true
      if (voiceSyncRef.current === sync) voiceSyncRef.current = null
      document.removeEventListener('visibilitychange', onVis)
      unsub?.()
      unsubTts?.()
      if (listening) {
        listening = false
        void stopVoiceListening()
      }
      if (keyCaptured) {
        keyCaptured = false
        void setKeyCapture(false)
      }
    }
  }, [settings.voiceControlOn, settings.keyControlOn, showToast])

  /* 阶段变化时通知上面的 sync 重新判断：该听就听、该放就放 */
  useEffect(() => {
    voiceSyncRef.current?.()
  }, [state.phase])

  /* 预热 3-2-1 报数：到点现合成会晚 200-500ms，报数就落在错误的秒上 */
  useEffect(() => {
    if (!settings.ttsOn || !settings.ttsCountdown) return
    void prewarmLoud(['三', '二', '一'], {
      rate: 1.15,
      voice: settings.ttsVoice || undefined,
    })
  }, [settings.ttsOn, settings.ttsCountdown, settings.ttsVoice])

  /* 切后台时补排一次，回前台时撤掉（前台有 App 内声音兜底） */
  useEffect(() => {
    const handle = (active: boolean) => {
      // 两个来源（visibilitychange / appStateChange）会各报一次，重复的直接忽略
      if (appActiveRef.current === active) return
      appActiveRef.current = active
      pushTrace('appstate', active ? '回到前台' : '切到后台')
      if (active) {
        // 已经弹出来的不要撤，否则用户一看手机就没了
        void cancelIfPending('回前台')
      } else {
        if (notifyPlanRef.current) void scheduleCountdown(notifyPlanRef.current)
      }
    }

    const onVis = () => handle(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onVis)

    // 原生壳里以 App 插件为准：WebView 的 visibilitychange 在 Android 上不可靠
    let detach: (() => void) | null = null
    void (async () => {
      const cap = (window as any).Capacitor
      if (!cap?.isNativePlatform?.()) return
      try {
        const { App } = await import('@capacitor/app')
        const h = await App.addListener('appStateChange', ({ isActive }) => handle(isActive))
        detach = () => void h.remove()
      } catch {
        /* 插件不可用时只靠 visibilitychange */
      }
    })()

    return () => {
      document.removeEventListener('visibilitychange', onVis)
      detach?.()
    }
  }, [])

  /**
   * 注意：这里刻意不在卸载时撤销通知。
   *
   * 之前有一行 `useEffect(() => () => cancelIfPending('离开训练页'), [])`，
   * 结果任何导致组件卸载的原因（主动退出、返回键、系统重建 WebView）
   * 都会把已经排好的「休息结束」通知一起撤掉 —— 用户就再也等不到那声铃。
   * 现在改成在 leave() 里按阶段决定，卸载本身不再碰通知。
   */
  const total = totalSets(state)
  const done = doneSets(state)
  const skipped = skippedSets(state)
  /** 完成率只认 done，跳过不计入完成；跳过的组在进度条里单独标灰 */
  const percent = total ? Math.round((done / total) * 100) : 0
  const segments = tagProgress(state)
  const solo = state.exercises.length <= 1
  const circuit = state.mode === 'circuit'
  /** 分段进度条只在顺序多动作时展示；单练、轮转退化成整条 */
  const showSegments = !solo && !circuit && segments.length > 1

  /**
   * 点进度条展开的清单只看「当前分段」（v1.16.2）：
   * 热身期间只列热身动作，训练/拉伸同理；轮转和单动作没有分段概念，仍列全部。
   */
  const listTag = showSegments ? (ex?.tag ?? null) : null
  const listRows = state.exercises.map((e, i) => ({ e, i })).filter(({ e }) => !listTag || e.tag === listTag)
  const listSeg = listTag ? segments.find((s) => s.tag === listTag) : null
  const listTotal = listSeg ? listSeg.total : total
  const listDone = listSeg ? listSeg.done : done
  const listSkipped = listSeg ? listSeg.skipped : skipped
  const listPercent = listTotal ? Math.round((listDone / listTotal) * 100) : 0

  const doneInEx = ex ? ex.setStatus.filter((s) => s === 'done').length : 0
  const skipInEx = ex ? ex.setStatus.filter((s) => s === 'skipped').length : 0

  /** 只跟状态机有关，和秒针无关 */
  const paused = isTimingPaused(state)

  /** 任何倒计时的最后 5 秒，每秒响一下（含 3-2-1 准备） */
  const maybeCountdownSound = (s: TrainState, t: number) => {
    const cfg = settingsRef.current
    // 提示音和语音报数是两个独立开关：只开语音也得能报数
    const wantVoice = cfg.ttsOn && cfg.ttsCountdown
    if (!cfg.soundOn && !wantVoice) return

    let key = ''
    let remaining = 0
    if (s.phase === 'SET_LEADIN' && s.leadInEndAt !== null) {
      key = 'lead:' + s.exIndex + ':' + s.setIndex
      remaining = s.leadInEndAt - t
    } else if (s.phase === 'SET_TIMING' && s.timingPausedAt === null && s.timingEndAt !== null) {
      key = 'timing:' + s.exIndex + ':' + s.setIndex + ':' + s.timingEndAt
      remaining = s.timingEndAt - t
    } else if ((s.phase === 'REST' || s.phase === 'TRANSITION_REST') && s.restEndAt !== null) {
      key = 'rest:' + s.exIndex + ':' + s.setIndex + ':' + s.restEndAt
      remaining = s.restEndAt - t
    }

    if (!key || remaining <= 0) return
    const sec = Math.ceil(remaining / 1000)
    if (tickSoundRef.current.key !== key) tickSoundRef.current = { key, sec: 99 }
    if (sec <= 5 && sec !== tickSoundRef.current.sec) {
      tickSoundRef.current.sec = sec
      if (cfg.soundOn) playTick(cfg.soundStyle)
      // 语音报数只报最后 3 秒；准备倒计时只有 3 秒，报数会立刻打断刚念的动作名，跳过
      if (sec <= 3 && wantVoice && s.phase !== 'SET_LEADIN') {
        void speakLoud(['一', '二', '三'][sec - 1] ?? String(sec), { rate: 1.15, voice: cfg.ttsVoice || undefined })
      }
    }
  }

  const onBegin = useCallback(() => {
    primeAudio()
    void ensureNotifyPermission()
    haptics.tap(20)
    setState((s) => begin(s, Date.now()))
  }, [])

  const onComplete = useCallback(() => {
    const t = Date.now()
    if (t - lastDoneAt.current < DONE_GUARD_MS) return
    lastDoneAt.current = t
    primeAudio()
    haptics.stop()
    haptics.tap(40)
    setState((s) => completeSet(s, t))
  }, [])

  const onSkipSet = useCallback(() => {
    haptics.stop()
    setState((s) => skipSet(s, Date.now()))
    showToast('已跳过本组')
  }, [showToast])

  const onSkipExercise = useCallback(() => {
    haptics.stop()
    setState((s) => skipExercise(s, Date.now()))
    setSkipExConfirm(false)
    showToast('已跳过整个动作')
  }, [showToast])

  const onPlus15 = useCallback(() => {
    haptics.stop()
    setState((s) => plus15(s, Date.now()))
  }, [])

  const onTogglePause = useCallback(() => {
    haptics.tap(25)
    setState((s) => (isTimingPaused(s) ? resumeTiming(s, Date.now()) : pauseTiming(s, Date.now())))
  }, [])

  const doSwitchSide = useCallback(() => {
    const t = Date.now()
    setState((s) => switchSideAndBegin(s, t))
  }, [])

  /**
   * 跳过本组 / 换边：设置里开了「二次确认」就先弹窗，避免训练中手滑误触。
   * 语音和音量键不走这里（那是明确指令，再要确认就失去免手意义了）。
   */
  const requestSkipSet = () => {
    if (settingsRef.current.confirmSkipSwapOn) {
      setRiskyConfirm('skip-set')
      return
    }
    onSkipSet()
  }

  const requestSwitchSide = () => {
    if (settingsRef.current.confirmSkipSwapOn) {
      setRiskyConfirm('switch-side')
      return
    }
    doSwitchSide()
  }

  const onSwitchSub = (label: string | null) => {
    const res = switchSubstitute(state, label, Date.now())
    setState(res.state)
    setSheetOpen(false)
    if (res.message) showToast(res.message)
  }

  const requestExit = () => {
    haptics.stop()
    setExitConfirm(true)
  }

  /** 点过【开始】没有：没点过就只是「进来看了看」，不该留下会话 */
  const hasBegunNow = () => state.exercises.some((ex) => ex.setStartedAt.some((t) => t != null))

  /** 统一的离场：没真正开练的会话直接丢掉，别让它变成「训练中」 */
  const leave = (finished: boolean, opts?: { silent?: boolean }) => {
    if (!finished && !hasBegunNow()) void discardSession(session.id)
    /**
     * 退出训练页时要不要撤掉待发的通知？
     *
     * 休息中退出 —— 留着。用户退出去看视频、干别的，正是靠这条通知知道休息结束了。
     * 之前是无条件撤销，于是「休息 90 秒，最后只听到语音，通知没响」。
     * 其他阶段退出 —— 撤掉。那是「本组到点」的提醒，人都不练了没意义。
     * 用户显式点了「不提醒」—— 一律撤掉，这是他的明示选择（见 keepNotifyOnLeave）。
     */
    if (!keepNotifyOnLeave(stateRef.current.phase, finished, opts?.silent)) {
      void cancelIfPending(opts?.silent ? '退出训练（用户选择不提醒）' : '退出训练')
    } else {
      // 休息中退出：待发的通知保留；但已经响过的那条（通知栏还挂着）退出时顺手收掉
      void dismissDeliveredCountdown()
    }
    onExit(finished)
  }

  const confirmExit = () => {
    haptics.stop()
    setExitConfirm(false)
    leave(false)
  }

  /** 训练段结束、先休息一会儿再拉伸 */
  const startStretchRest = (minutes: number) => {
    const m = Math.max(1, Math.min(180, Math.round(minutes)))
    const at = Date.now() + m * 60_000
    haptics.stop()
    setRestPicker(false)
    const records = toRecords(stateRef.current, session.id)
    void saveSession({ ...session, records, stretchRemindAt: at }).then(() => {
      void scheduleStretchReminder(at, session.id, m)
      /**
       * 选了「休息 X 分钟」= 主动把拉伸往后推，
       * 那条 60 秒后响的「休息结束，该练拉伸了」就成了噪音，一并撤掉，
       * 只留 X 分钟后的拉伸提醒（id=1002，不会被这里误撤）。
       */
      leave(false, { silent: true })
    })
  }

  /** 结束本次训练：把当前进度定格并标记为已结束 */
  const confirmFinish = () => {
    haptics.stop()
    setExitConfirm(false)
    const records = toRecords(stateRef.current, session.id)
    const anyDone = records.some((r) => r.status === 'done')
    const next: Session = {
      ...session,
      status: anyDone ? 'finished' : 'abandoned',
      endedAt: Date.now(),
      records,
      runtime: null,
    }
    void saveSession(next).then(() => leave(true))
  }

  /**
   * 桌面 / 平板外接键盘的快捷键。
   *
   * 训练场景里手是汗的，用鼠标去点 58px 的主按钮远不如敲一下空格；
   * 而 Esc 给了一个「随时能停下来」的确定性出口，不用去找右上角的返回。
   * 只处理「空格 / 回车 / Esc」三个键，避免和浏览器快捷键打架。
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 浮层打开时全部交给浮层：Esc 由 Modal 自己关，别在这里又弹一个退出确认
      if (sheetOpen || listOpen || exitConfirm || skipExConfirm || riskyConfirm || restPicker || restConfirm !== null)
        return
      const el = document.activeElement as HTMLElement | null
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return

      if (e.key === 'Escape') {
        e.preventDefault()
        haptics.stop()
        setExitConfirm(true)
        return
      }
      if (e.key !== ' ' && e.key !== 'Enter') return
      // 焦点本来就在按钮上时，浏览器会自己派发 click，这里再处理会触发两次
      if (el && el.tagName === 'BUTTON') return

      const phase = stateRef.current.phase
      if (phase === 'SET_READY') {
        e.preventDefault()
        onBegin()
      } else if (phase === 'SET_ACTIVE' || phase === 'SET_TIMING' || phase === 'SET_TIMEUP') {
        e.preventDefault()
        onComplete()
      } else if (phase === 'REST' || phase === 'TRANSITION_REST') {
        e.preventDefault()
        haptics.stop()
        setState((s) => skipRest(s, Date.now()))
      } else if (phase === 'REST_ALARM') {
        e.preventDefault()
        setState((s) => closeAlarm(s, Date.now()))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheetOpen, listOpen, exitConfirm, skipExConfirm, riskyConfirm, restPicker, restConfirm, onBegin, onComplete])

  /* 浮层统一挂在最外层：阶段切换（比如休息到点）时弹窗不会被卸载 */
  const overlays = (
    <>
      {sheetOpen && ex && (
        <Overlay>
          <div className="sheet-mask" onClick={() => setSheetOpen(false)}>
            <div className="sheet" onClick={(e) => e.stopPropagation()}>
              <h3>替换动作</h3>
              <div className="desc">已完成组保留原记录，剩余组按替换动作执行</div>
              {ex.substitutes.map((sub) => (
                <button
                  key={sub.label}
                  className={`sheet-item ${ex.usedSubstitute === sub.label ? 'active' : ''}`}
                  onClick={() => onSwitchSub(sub.label)}
                >
                  <div>
                    <div className="l">{sub.name}</div>
                    <div className="r">
                      {sub.label} · {sub.metric === 'duration' ? `${sub.value}秒` : `${sub.value}${sub.unitLabel}`} ×{' '}
                      {sub.sets} 组
                    </div>
                  </div>
                  <span style={{ color: 'var(--muted-2)' }}>›</span>
                </button>
              ))}
              {ex.usedSubstitute && (
                <button className="sheet-item" onClick={() => onSwitchSub(null)}>
                  <div>
                    <div className="l">还原原动作</div>
                    <div className="r">{ex.origin.name}</div>
                  </div>
                </button>
              )}
              <button className="btn secondary" style={{ marginTop: 8 }} onClick={() => setSheetOpen(false)}>
                取消
              </button>
            </div>
          </div>
        </Overlay>
      )}

      {listOpen && (
        <Overlay>
          <div className="sheet-mask" onClick={() => setListOpen(false)}>
            <div className="sheet plan-sheet" onClick={(e) => e.stopPropagation()}>
              <h3>{listTag ? `${listTag}动作清单` : '今日动作清单'}</h3>
              <div className="desc">
                已完成 {listDone} / {listTotal} 组{listSkipped > 0 ? `（跳过 ${listSkipped} 组）` : ''} · {listPercent}%
              </div>
              <div className="plan-list">
                {listRows.map(({ e, i }, idx) => {
                  const doneN = e.setStatus.filter((x) => x === 'done').length
                  const skipN = e.setStatus.filter((x) => x === 'skipped').length
                  const current = i === state.exIndex
                  const allSkipped = e.setStatus.length > 0 && skipN === e.setStatus.length
                  return (
                    <div
                      key={e.exerciseId}
                      className={`plan-row ${current ? 'current' : ''} ${allSkipped ? 'skipped-row' : ''}`}
                    >
                      <span className="plan-idx">{idx + 1}</span>
                      <div className="plan-info">
                        <div className="plan-name-line">
                          <span className="plan-name">{e.name}</span>
                          {e.perSide && <span className="plan-side">每侧</span>}
                          {current && <span className="plan-now">当前</span>}
                        </div>
                        <div className="plan-meta">
                          <span className="plan-tag" style={{ color: TAG_META[e.tag].color, background: TAG_META[e.tag].bg }}>
                            {e.tag}
                          </span>
                          {e.usedSubstitute && <span className="plan-sub">已替换</span>}
                        </div>
                      </div>
                      <div className="plan-dots">
                        {e.setStatus.map((st, j) => (
                          <span key={j} className={`set-dot ${st}`} />
                        ))}
                        <span className="plan-count">
                          {doneN}/{e.sets}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
              <button className="btn secondary" style={{ marginTop: 4 }} onClick={() => setListOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </Overlay>
      )}

      <Modal open={restPicker} title="休息多久？" onClose={() => setRestPicker(false)}>
        <div className="body">到点会弹通知提醒你回来拉伸</div>
        <div className="rest-pick">
          {[15, 20, 30].map((m) => (
            <button
              key={m}
              className={`rest-pick-item ${restMin === String(m) ? 'active' : ''}`}
              aria-pressed={restMin === String(m)}
              onClick={() => setRestMin(String(m))}
            >
              <span className="rp-num">{m}</span>
              <span className="rp-unit">分钟</span>
            </button>
          ))}
        </div>
        <div className="rest-custom">
          <input
            type="number"
            min={1}
            max={180}
            value={restMin}
            onChange={(e) => setRestMin(e.target.value)}
            aria-label="自定义分钟数"
          />
          <span className="unit">分钟</span>
        </div>
        <button
          className="btn primary"
          style={{ marginTop: 12 }}
          disabled={!restPickerValid}
          onClick={() => {
            setRestPicker(false)
            const m = restPickerMinutes
            // 二次确认开关统一管「跳过本组 / 换边 / 休息一下再拉伸」；关掉就直接开始休息
            if (settingsRef.current.confirmSkipSwapOn) setRestConfirm(m)
            else startStretchRest(m)
          }}
        >
          确定
        </button>
        <div className="modal-foot">
          <button
            className="link-quiet"
            onClick={() => {
              setRestPicker(false)
              haptics.stop()
              // 用户明确选了「不提醒」，休息到点那条也得撤掉，否则一分钟后照样弹
              leave(false, { silent: true })
            }}
          >
            直接退出，不提醒
          </button>
        </div>
      </Modal>

      <Modal
        open={restConfirm !== null}
        title={`确认休息 ${restConfirm ?? ''} 分钟？`}
        onClose={() => {
          setRestConfirm(null)
          setRestPicker(true)
        }}
      >
        <div className="body">
          将退出训练页，{restConfirm ?? ''} 分钟后弹通知提醒你回来拉伸。
          {'\n'}
          训练进度会保留，回来接着做拉伸即可。
        </div>
        <div className="modal-actions">
          <button
            className="btn secondary"
            onClick={() => {
              setRestConfirm(null)
              setRestPicker(true)
            }}
          >
            再选一下
          </button>
          <button
            className="btn primary"
            onClick={() => {
              const m = restConfirm
              setRestConfirm(null)
              if (m !== null) startStretchRest(m)
            }}
          >
            确认休息
          </button>
        </div>
      </Modal>

      <Modal
        open={exitConfirm}
        title={isCustom ? '结束本次自定义计时？' : '结束本次训练？'}
        onClose={() => setExitConfirm(false)}
      >
        <div className="body">
          <div>
            <strong>暂时退出</strong>：进度保留，下次可以接着练
          </div>
          <div style={{ marginTop: 6 }}>
            <strong>{isCustom ? '结束计时' : '结束训练'}</strong>：本次收尾，进度定格在已完成的部分
          </div>
        </div>
        <div className="modal-actions stack">
          <button className="btn primary" onClick={confirmFinish}>
            {isCustom ? '结束计时' : '结束训练'}
          </button>
          <button className="btn secondary" onClick={confirmExit}>
            暂时退出
          </button>
          <button className="btn ghost" onClick={() => setExitConfirm(false)}>
            {isCustom ? '继续计时' : '继续训练'}
          </button>
        </div>
      </Modal>

      <Modal
        open={skipExConfirm && !!ex}
        title={`跳过「${ex?.name ?? ''}」？`}
        onClose={() => setSkipExConfirm(false)}
      >
        <div className="body">
          剩余 {ex ? ex.sets - state.setIndex : 0} 组将标记为跳过，不计入完成率。
        </div>
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setSkipExConfirm(false)}>
            取消
          </button>
          <button className="btn danger" onClick={onSkipExercise}>
            确认跳过
          </button>
        </div>
      </Modal>

      <Modal
        open={riskyConfirm === 'skip-set' && !!ex}
        title="跳过本组？"
        onClose={() => setRiskyConfirm(null)}
      >
        <div className="body">
          第 {state.setIndex + 1} / {ex?.sets ?? 0} 组将标记为跳过，不计入完成率。
        </div>
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setRiskyConfirm(null)}>
            取消
          </button>
          <button
            className="btn danger"
            onClick={() => {
              setRiskyConfirm(null)
              onSkipSet()
            }}
          >
            确认跳过
          </button>
        </div>
      </Modal>

      <Modal
        open={riskyConfirm === 'switch-side' && !!ex}
        title="换到右侧？"
        onClose={() => setRiskyConfirm(null)}
      >
        <div className="body">左侧已完成的记录保留，右侧会立即开始计时。</div>
        <div className="modal-actions">
          <button className="btn secondary" onClick={() => setRiskyConfirm(null)}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={() => {
              setRiskyConfirm(null)
              doSwitchSide()
            }}
          >
            确认换边
          </button>
        </div>
      </Modal>
    </>
  )

  /* ------------------------------- 结果页 ------------------------------- */

  if (state.phase === 'SESSION_DONE') {
    const minutes = Math.max(1, Math.round(((state.endedAt ?? Date.now()) - state.startedAt) / 60000))
    const extra = state.exercises.reduce((n, e) => n + e.setExtra.reduce((a, b) => a + b, 0), 0)
    return (
      <div className="train">
        <div className="result">
          <div className={`percent ${percent === 100 ? 'full' : ''}`}>{percent}%</div>
          <div className="title">
            {percent === 100
              ? isCustom
                ? '计时完成 🎉'
                : '全部完成 🎉'
              : done === 0
                ? '本次未完成任何组'
                : isCustom
                  ? '计时已结束'
                  : '训练已结束'}
          </div>
          <div className="meta">
            {done} / {total} 组{skipped > 0 ? ` · 跳过 ${skipped} 组` : ''} · 用时约 {minutes} 分钟
          </div>
          <div className="result-stats">
            <div className="stat">
              <b>{done}</b>
              <span>完成组</span>
            </div>
            <div className="stat">
              <b>{skipped}</b>
              <span>跳过组</span>
            </div>
            <div className="stat">
              <b>{minutes}</b>
              <span>分钟</span>
            </div>
            {extra > 0 && (
              <div className="stat">
                <b>+{extra}s</b>
                <span>加时</span>
              </div>
            )}
          </div>
        </div>
        <button className="btn primary" onClick={() => leave(true)}>
          返回今日
        </button>
        {overlays}
      </div>
    )
  }

  const headTitle = solo
    ? `第 ${state.setIndex + 1} / ${ex?.sets ?? 1} 组`
    : circuit
      ? `轮转 · 第 ${currentCycle(state)} / ${totalCycles(state)} 圈`
      : `${ex?.tag ?? ''} · 第 ${state.exIndex + 1}/${state.exercises.length} 个动作`
  const headSub = `已完成 ${done} / ${total} 组${skipped > 0 ? `（跳过 ${skipped} 组）` : ''} · ${percent}%`

  /** 一条进度段：已完成主色/亮色填充，跳过的单独标灰，剩余留底 */
  const segBar = (segs: Array<{ key: string; total: number; done: number; skipped: number; current: boolean }>) => (
    <div className="segbar">
      {segs.map((seg) => {
        const donePct = seg.total ? (seg.done / seg.total) * 100 : 0
        const skipPct = seg.total ? (seg.skipped / seg.total) * 100 : 0
        return (
          <span
            key={seg.key}
            className={`seg ${seg.current ? 'current' : ''}`}
            style={{ flexGrow: Math.max(1, seg.total), flexBasis: 0 }}
          >
            <i className="seg-done" style={{ width: `${donePct}%` }} />
            {seg.skipped > 0 && <i className="seg-skip" style={{ left: `${donePct}%`, width: `${skipPct}%` }} />}
          </span>
        )
      })}
    </div>
  )

  const header =
    state.phase !== 'SET_LEADIN' && state.phase !== 'SET_TIMEUP' ? (
      <>
        <div className="train-head">
          {isCustom ? (
            <span className="icon-btn custom-ico" aria-hidden="true">
              ⏱
            </span>
          ) : (
            <button className="icon-btn" onClick={() => setSheetOpen(true)} aria-label="替换动作">
              ⇄
            </button>
          )}
          <button className="head-main" onClick={() => setListOpen(true)} aria-label="查看当前分段动作清单">
            <div className="head-title">
              {headTitle}
              <span className="head-caret">▾</span>
            </div>
            <div className="head-sub">{headSub}</div>
          </button>
          <button className="icon-btn" onClick={requestExit} aria-label="退出">
            ←
          </button>
        </div>
        <button className="progress-block" onClick={() => setListOpen(true)} aria-label="查看当前分段动作清单">
          {showSegments
            ? segBar(
                segments.map((seg) => ({
                  key: seg.tag,
                  total: seg.total,
                  done: seg.done,
                  skipped: seg.skipped,
                  current: seg.tag === ex?.tag,
                })),
              )
            : segBar([{ key: 'all', total, done, skipped, current: true }])}
          {showSegments && (
            <div className="seg-labels">
              {segments.map((seg) => (
                <span
                  key={seg.tag}
                  className={seg.tag === ex?.tag ? 'current' : ''}
                  style={{ flexGrow: Math.max(1, seg.total), flexBasis: 0 }}
                >
                  {seg.tag} {seg.done}/{seg.total}
                </span>
              ))}
            </div>
          )}
        </button>
      </>
    ) : null

  /* ------------------------------- 准备倒计时 ------------------------------- */

  if (state.phase === 'SET_LEADIN' && ex) {
    const go = state.leadInGoAt !== null
    return (
      <div className="train">
        <div className="leadin">
          <div className="lead-name">{ex.name}</div>
          <div className="lead-set">
            第 {state.setIndex + 1} / {ex.sets} 组 · 目标 {ex.value}
            {ex.metric === 'duration' ? '秒' : ex.unitLabel}
            {ex.perSide ? (state.side === 0 ? '（左侧）' : '（右侧）') : ''}
            {state.mode === 'circuit' && ` · 第 ${currentCycle(state)} 圈`}
          </div>
          {go ? (
            <div className="go pop-in">开始</div>
          ) : (
            <LeadInNumber endAt={state.leadInEndAt} />
          )}
        </div>
        <button className="btn ghost" onClick={() => setState((s) => cancelLeadIn(s))}>
          取 消
        </button>
        {overlays}
      </div>
    )
  }

  /* ------------------------------- 时间到 ------------------------------- */

  if (state.phase === 'SET_TIMEUP' && ex) {
    return (
      <div className="train timeup">
        <div className="timeup-wrap">
          <div className="clock">⏰</div>
          <div className="title">时 间 到</div>
          <div className="sub">
            {ex.name} · 第 {state.setIndex + 1} / {ex.sets} 组
          </div>
          {ex.perSide && state.side === 0 && <div className="sub">点「完成」后自动开始右侧</div>}
          {settings.vibrateOnTimeUp && <div className="vibrating">持续震动中</div>}
        </div>
        <div className="train-actions">
          <button className="btn secondary" onClick={onPlus15}>
            +15s 继续
          </button>
          <button className="btn success" onClick={onComplete}>
            ✓　完 成
          </button>
        </div>
        {overlays}
      </div>
    )
  }

  /* ------------------------------- 休息 ------------------------------- */

  if ((state.phase === 'REST' || state.phase === 'TRANSITION_REST') && ex) {
    const isTransition = state.phase === 'TRANSITION_REST'
    /**
     * 「训练段完成 / 热身完成」这两个提示是按「热身→训练→拉伸」线性推进设计的。
     * 轮转模式每圈都会回到第一个动作，跨圈时 ex 往往是热身或拉伸，
     * 沿用这套判断会在每圈开头误弹「热身完成」，所以轮转模式下直接关掉。
     */
    const sequential = state.mode !== 'circuit'
    // 训练段最后一组做完、接下来是拉伸：给一个明确的「可以先去休息」提示
    const prevTag = state.exercises[state.exIndex - 1]?.tag
    const toStretch = sequential && isTransition && ex.tag === '拉伸' && prevTag === '训练'
    // 热身结束、正式训练开始：给个心理准备
    const toWorkout = sequential && isTransition && ex.tag === '训练' && prevTag === '热身'
    const showNotice = toStretch || toWorkout
    return (
      <div className="train">
        {header}
        <div className={`rest-wrap ${showNotice ? 'to-stretch' : ''}`}>
          {showNotice ? (
            toStretch ? (
              <div className="stretch-notice">
                <div className="sn-title">训练部分完成 💪</div>
                <div className="sn-body">
                  接下来是<strong>拉伸</strong>。可以先退出训练歇一会儿，回来再做——进度会保留。
                </div>
              </div>
            ) : (
              <div className="stretch-notice is-workout">
                <div className="sn-title">热身完成 🔥</div>
                <div className="sn-body">
                  接下来是<strong>正式训练</strong>，准备好了吗？
                </div>
              </div>
            )
          ) : (
            <div className="label">
              {state.mode === 'circuit'
                ? isTransition
                  ? '本轮结束'
                  : '换动作'
                : isTransition
                  ? '动作间过渡'
                  : '组间休息'}
            </div>
          )}
          <RestRing endAt={state.restEndAt} totalMs={state.restTotalMs} compact={showNotice} />
          <div className="rest-next">
            {state.mode === 'circuit'
              ? `下一动作：${ex.name} · 第 ${currentCycle(state)} / ${totalCycles(state)} 圈`
              : isTransition
                ? `下一动作：${ex.name}`
                : `下一组：第 ${state.setIndex + 1} / ${ex.sets} 组`}
          </div>
          <div className="rest-adjust">
            <button onClick={() => setState((s) => adjustRest(s, -30, Date.now()))}>−30s</button>
            <button onClick={() => setState((s) => adjustRest(s, 30, Date.now()))}>+30s</button>
          </div>
        </div>
        {toStretch ? (
          <div className="btn-col">
            <button className="btn primary" onClick={() => setState((s) => skipRest(s, Date.now()))}>
              继续拉伸
            </button>
            <button className="btn secondary" onClick={() => setRestPicker(true)}>
              休息一下再拉伸
            </button>
          </div>
        ) : toWorkout ? (
          <button className="btn primary" onClick={() => setState((s) => skipRest(s, Date.now()))}>
            开始正式训练
          </button>
        ) : (
          <button className="btn primary" onClick={() => setState((s) => skipRest(s, Date.now()))}>
            跳过休息
          </button>
        )}
        {overlays}
      </div>
    )
  }

  /* ------------------------------- 休息结束 ------------------------------- */

  if (state.phase === 'REST_ALARM' && ex) {
    return (
      <div className="train">
        <div className="alarm-wrap">
          <div style={{ fontSize: 46 }}>🔔</div>
          <div className="big">休息结束</div>
          <div className="sub">
            {ex.name} · 第 {state.setIndex + 1} / {ex.sets} 组
          </div>
        </div>
        <button className="btn primary" onClick={() => setState((s) => closeAlarm(s, Date.now()))}>
          开始下一组
        </button>
        {overlays}
      </div>
    )
  }

  /* ------------------------------- 就绪 / 进行中 / 计时 ------------------------------- */

  if (!ex) {
    return (
      <div className="train">
        <div className="empty">
          <p>这次训练没有可执行的动作。</p>
          <button className="btn secondary" onClick={() => leave(false)}>
            返回
          </button>
        </div>
        {overlays}
      </div>
    )
  }

  const isTiming = state.phase === 'SET_TIMING'
  const isActive = state.phase === 'SET_ACTIVE'
  const unit = ex.metric === 'duration' ? '秒' : ex.unitLabel || '次'
  const extraForSet = ex.setExtra[state.setIndex] || 0
  // 第一个拉伸动作（前面一个动作是训练）
  // 轮转模式每圈都会重走「热身→训练→拉伸」，这两句提示会变成每圈刷一次，关掉
  const sequential = state.mode !== 'circuit'
  const isFirstStretch = sequential && ex.tag === '拉伸' && state.exercises[state.exIndex - 1]?.tag === '训练'
  const isFirstWorkout = sequential && ex.tag === '训练' && state.exercises[state.exIndex - 1]?.tag === '热身'

  const cuesBlock = ex.cues ? (
    <>
      {/* 点正文展开是给手指的快捷方式；键盘 / 读屏走下面那个真正的按钮 */}
      <div
        className={`cues ${cuesOpen ? '' : 'collapsed'}`}
        onClick={() => setCuesOpen((v) => !v)}
        style={{ marginTop: 10 }}
      >
        {ex.cues}
      </div>
      <button
        type="button"
        className="cues-toggle"
        aria-expanded={cuesOpen}
        onClick={() => setCuesOpen((v) => !v)}
      >
        {cuesOpen ? '收起 ▲' : '要领 ▼'}
      </button>
    </>
  ) : null

  /** 每侧动作还没做右侧时，给一个「换边」出口 */
  const canSwitchSide =
    !!ex?.perSide &&
    state.side === 0 &&
    ['SET_READY', 'SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP'].includes(state.phase)

  const actions = (
    <div className="train-actions">
      {isTiming && (
        <button className={`pause-pill ${paused ? 'on' : ''}`} onClick={onTogglePause}>
          {paused ? '▶  继续' : '❚❚  暂停'}
        </button>
      )}
      {state.phase === 'SET_READY' ? (
        <button className="btn primary" onClick={onBegin}>
          ▶　开 始
        </button>
      ) : (
        <button className="btn success" onClick={onComplete}>
          ✓　完 成
        </button>
      )}
      <div className="btn-row">
        {canSwitchSide && (
          <button className="btn secondary" onClick={requestSwitchSide}>
            换边
          </button>
        )}
        <button className="btn ghost" onClick={requestSkipSet}>
          跳过本组
        </button>
        <button className="btn ghost" onClick={() => setSkipExConfirm(true)}>
          跳过动作
        </button>
      </div>
      {/* 只在有实体键盘的设备上显示（CSS 控制），触屏用户看不到这一行 */}
      <div className="kbd-hint" aria-hidden="true">
        空格 / 回车 完成 · Esc 退出
      </div>
    </div>
  )

  return (
    <div className="train">
      {header}
      <div className="train-body">
        {isFirstStretch && (
          <div className="stretch-banner">
            训练已完成 · 接下来是拉伸，累了可以先退出休息，回来继续
          </div>
        )}
        {isFirstWorkout && (
          <div className="stretch-banner is-workout">热身完成 · 正式训练开始，注意动作质量</div>
        )}
        {gifMode ? (
          <>
            <div className="gif-top">
              <div className="gif-tagrow">
                <TagChip tag={ex.tag as Tag} />
                {ex.substitutes.length > 0 && (
                  <button className="pill" onClick={() => setSheetOpen(true)}>
                    ⇄ 替换
                  </button>
                )}
              </div>

              <div className="ex-name-row">
                <h2 className="ex-name gif">{ex.name}</h2>
                {ex.perSide && (
                  <span className="side-badge">{state.side === 0 ? '左侧' : '右侧'}</span>
                )}
              </div>

              <div className="ex-sub gif-sub">
                已完成 {doneInEx} 组 · 跳过 {skipInEx} 组
              </div>

              <div className="hud-set">
                第 {state.setIndex + 1} / {ex.sets} 组
                {state.mode === 'circuit' && ` · 第 ${currentCycle(state)} / ${totalCycles(state)} 圈`}
              </div>

              {isTiming ? (
                <>
                  <HudClock state={state} />
                  <div className="hud-target">{paused ? '已暂停' : `目标 ${ex.value} 秒`}</div>
                </>
              ) : (
                <>
                  <div className="hud-clock">
                    {ex.value}
                    <span>{unit}</span>
                  </div>
                  <div className="hud-target">{isActive ? '进行中' : '目标'}</div>
                </>
              )}
            </div>

            <div
              className="gif-stage"
              style={{ opacity: Math.max(0.3, Math.min(1, settings.personalization.gifOpacity / 100)) }}
            >
              <img
                src={gifUrl as string}
                alt=""
                style={{
                  objectPosition: `${settings.personalization.gifPosX ?? 50}% ${settings.personalization.gifPosY ?? 50}%`,
                  transform: `scale(${settings.personalization.gifZoom ?? 1})`,
                  transformOrigin: `${settings.personalization.gifPosX ?? 50}% ${settings.personalization.gifPosY ?? 50}%`,
                }}
                onError={() => {
                  if (gifRetriedRef.current) return
                  gifRetriedRef.current = true
                  void recoverAsset('gif')
                }}
                onLoad={() => {
                  gifRetriedRef.current = false
                }}
              />
            </div>
          </>
        ) : (
          <>
            <div className="ex-top">
              <TagChip tag={ex.tag as Tag} />
              {ex.substitutes.length > 0 && (
                <button className="pill" onClick={() => setSheetOpen(true)}>
                  ⇄ 替换
                </button>
              )}
            </div>

            <div className="ex-head">
              <div className="ex-name-row">
                <h2 className="ex-name">{ex.name}</h2>
                {ex.perSide && (
                  <span className="side-badge">{state.side === 0 ? '左侧' : '右侧'}</span>
                )}
              </div>
              <div className="ex-set">
                第 {state.setIndex + 1} / {ex.sets} 组
                {state.mode === 'circuit' && (
                  <span className="ex-cycle">
                    {' '}
                    · 第 {currentCycle(state)} / {totalCycles(state)} 圈
                  </span>
                )}
              </div>
              <div className="ex-sub">
                已完成 {doneInEx} 组 · 跳过 {skipInEx} 组
                {extraForSet > 0 && <span style={{ color: 'var(--accent)' }}> · 已加时 {extraForSet}s</span>}
              </div>
            </div>

            <div className="ex-center">
              {isTiming ? (
                <TimingRing state={state} target={ex.value} />
              ) : (
                <>
                  <div className="ex-target">
                    <span className="num">{ex.value}</span>
                    <span className="unit">{unit}</span>
                  </div>
                  {isActive && (
                    <div className="ex-sub" style={{ marginTop: 10, letterSpacing: '.2em' }}>
                      进行中
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {/* 包一层：横屏时要领单独占右栏（见 adaptive.css 的横屏栅格） */}
        <div className="cues-wrap">{cuesBlock}</div>
        {actions}
      </div>

      {overlays}
    </div>
  )
}
