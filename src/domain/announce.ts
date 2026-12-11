import type { Phase, TrainState } from './machine'

/**
 * 把多行要领压成一句能念的话。
 * 存的是「· 收紧核心\n· 膝盖不超过脚尖」这种，直接念会读出符号和断行。
 */
export function speechCues(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s·•\-*—–]+/, '').trim())
    .filter(Boolean)
    .join('。')
    .replace(/。{2,}/g, '。')
    .replace(/。$/, '')
    .trim()
}

/** 「动作名，第 N 组，量」后面挂上要领（要领为空就原样返回） */
function withCues(lead: string, cues: string): string {
  const cue = speechCues(cues || '')
  return cue ? `${lead}。要领：${cue}` : lead
}

/**
 * 由「阶段变化」推导要播报的那句话。
 *
 * 纯函数，不碰 DOM 也不碰音频，方便单测。
 * 返回 null 表示这一刻不需要说话（避免和上一条重复、避免刷屏）。
 *
 * 注意：进入 REST / TRANSITION_REST 时，machine 已经把 exIndex / setIndex
 * 推进到「下一组」，所以这里直接用 state 里的索引就是即将要做的那个动作。
 */
export function announcementFor(prev: Phase, state: TrainState): string | null {
  if (prev === state.phase) return null

  const ex = state.exercises[state.exIndex]
  if (!ex) return null

  const setNo = state.setIndex + 1
  const amount = ex.metric === 'duration' ? `${ex.value}秒` : `${ex.value}${ex.unitLabel}`
  const side = ex.perSide ? (state.side === 1 ? '，右侧' : '，左侧') : ''
  const lead = `${ex.name}，第 ${setNo} 组，${amount}${side}`

  switch (state.phase) {
    case 'SET_LEADIN':
      // 刚休息完进来时，REST_ALARM 已经报过「准备 XXX」，不重复
      if (prev === 'REST_ALARM') return null
      // 每个动作的第一组补念要领；后续组不重复念
      return state.setIndex === 0 ? withCues(lead, ex.cues) : lead
    case 'SET_ACTIVE':
      // 准备倒计时设为 0 会跳过 SET_LEADIN，这里补一句
      if (prev === 'SET_LEADIN') return null
      // 从过渡休息过来时，TRANSITION_REST 已经念过要领了
      return prev === 'REST_ALARM' || state.setIndex !== 0 ? lead : withCues(lead, ex.cues)
    case 'SET_TIMING':
      // 计时动作：前面已经报过内容，这里只报「开始」
      return prev === 'SET_LEADIN' || prev === 'SET_ACTIVE' ? '开始' : null
    case 'SET_TIMEUP':
      // 每侧动作：左侧到点还要接着做右侧，别让人以为整组完了
      return ex.perSide && state.side === 0 ? '时间到，换边' : '时间到'
    case 'SET_READY':
      // 只有「换到右侧」需要说话；休息结束进就绪态时 REST_ALARM 已经报过
      return ex.perSide && state.side === 1 ? `换边，${ex.name}，右侧` : null
    case 'REST':
      return `休息 ${Math.round((state.restTotalMs || 0) / 1000)} 秒`
    case 'TRANSITION_REST': {
      const sec = Math.round((state.restTotalMs || 0) / 1000)
      const base = `休息 ${sec} 秒，下一个：${ex.name}`
      /**
       * 热身 / 拉伸 / 训练一视同仁，都念要领。
       * 早先只念训练动作（怕热身拉伸啰嗦），但这两段恰恰最需要被提醒姿势，
       * 用户后来也明确要求全开。
       */
      return withCues(base, ex.cues)
    }
    case 'REST_ALARM': {
      // 每侧动作要说清下一组做哪一侧，否则「准备侧平板支撑」等于没说
      const nextSide = ex.perSide ? (state.side === 1 ? '，右侧' : '，左侧') : ''
      return `休息结束，准备${ex.name}${nextSide}，第 ${setNo} 组`
    }
    case 'SESSION_DONE':
      return '训练完成，辛苦了'
    default:
      return null
  }
}
