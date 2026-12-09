import React, { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Tag } from '../domain/types'
import { TAG_META } from '../domain/types'
import type { ToastTone } from '../data/store'
import { pushBackHandler } from '../platform/backButton'

/**
 * 把浮层挂到 .app 上（而不是页面里）。
 * 原因：.screen 是滚动容器，absolute 定位的遮罩会跟着内容滚出视野，
 * 表现为「点了按钮没反应，但弹窗其实开着」。
 */
export function Overlay({ children }: { children: React.ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    setHost(document.getElementById('app-root'))
  }, [])
  if (!host) return null
  return createPortal(children, host)
}

/* ------------------------------- 环形进度 ------------------------------- */

export function Ring({
  ratio,
  size = 180,
  stroke = 10,
  color = 'var(--accent)',
  track = 'rgba(255,255,255,.12)',
  children,
  glow = false,
}: {
  ratio: number
  size?: number
  stroke?: number
  color?: string
  track?: string
  children?: React.ReactNode
  glow?: boolean
}) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(1, ratio))
  return (
    <div className="ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - clamped)}
          style={{
            transition: 'stroke-dashoffset .25s linear',
            filter: glow ? `drop-shadow(0 0 10px ${color})` : undefined,
          }}
        />
      </svg>
      <div className="ring-content">{children}</div>
    </div>
  )
}

/* -------------------------------- 标签 -------------------------------- */

export function TagChip({ tag, count }: { tag: Tag; count?: number }) {
  const meta = TAG_META[tag]
  return (
    <span className="tag-chip" style={{ color: meta.color, background: meta.bg }}>
      <span className="tag-emoji">{meta.emoji}</span>
      {tag}
      {count !== undefined && <b>{count}</b>}
    </span>
  )
}

/* ------------------------------- 基础控件 ------------------------------- */

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`toggle ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="knob" />
    </button>
  )
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (v: T) => void
  /** 这一组按钮在说什么，读屏软件靠它理解上下文 */
  label?: string
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          // aria-pressed 比「active 类名」多一层语义：读屏会念「已按下」
          aria-pressed={o.value === value}
          className={o.value === value ? 'active' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Slider({
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  suffix = '%',
  label,
}: {
  value: number
  min?: number
  max?: number
  step?: number
  onChange: (v: number) => void
  suffix?: string
  /** 滑杆必须有可读名称，否则读屏只念「滑块 40」 */
  label?: string
}) {
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100
  return (
    <div className="slider-row">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={`${value}${suffix}`}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ ['--pct' as string]: `${pct}%` } as React.CSSProperties}
      />
      <span className="slider-value" aria-hidden="true">
        {value}
        {suffix}
      </span>
    </div>
  )
}

/**
 * 弹窗。
 *
 * 可访问性要点（原来一个都没有）：
 *   1. role="dialog" + aria-modal：读屏会把焦点限制在弹窗内，不再念背景内容；
 *   2. aria-labelledby 指向标题：打开时先念「结束本次训练？ 对话框」；
 *   3. 打开时把焦点移进弹窗，关闭时还给触发它的按钮 —— 否则键盘用户焦点会掉到 body；
 *   4. Tab / Shift+Tab 在弹窗内循环，不会跑到背后的页面上；
 *   5. Esc 关闭，和物理返回键行为一致。
 */
export function Modal({
  open,
  title,
  children,
  onClose,
  ariaLabel,
}: {
  open: boolean
  title?: string
  children: React.ReactNode
  onClose?: () => void
  /** 没有可见标题时，给读屏软件一个名字 */
  ariaLabel?: string
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const [host, setHost] = useState<HTMLElement | null>(null)

  useEffect(() => {
    setHost(document.getElementById('app-root'))
  }, [])

  /**
   * 物理返回键：弹窗打开时先关弹窗，而不是直接把整个页面退掉。
   * 之前只有训练页自己处理，裁切图片那种页面内弹窗按返回会直接跳回设置根目录。
   */
  useEffect(() => {
    if (!open || !onClose) return
    return pushBackHandler(() => {
      onClose()
      return true
    })
  }, [open, onClose])

  /* 焦点管理：进入时聚焦面板本身（而不是第一个按钮，避免回车误触「结束训练」） */
  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const prev = document.activeElement as HTMLElement | null
    const timer = window.setTimeout(() => panel?.focus({ preventScroll: true }), 0)

    const focusables = () => {
      if (!panel) return [] as HTMLElement[]
      const list = panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      return Array.from(list).filter((el) => el.offsetParent !== null)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose?.()
        return
      }
      if (e.key !== 'Tab') return
      const list = focusables()
      if (!list.length) {
        e.preventDefault()
        panel?.focus()
        return
      }
      const first = list[0]
      const last = list[list.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKeyDown, true)
      // 焦点归还：只在触发元素还挂在文档上时还原，避免抢走别的页面的焦点
      if (prev && document.contains(prev)) prev.focus({ preventScroll: true })
    }
  }, [open, onClose])

  if (!open || !host) return null
  return createPortal(
    <div className="modal-mask" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title ? undefined : ariaLabel}
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {title && (
          <div className="modal-title" id={titleId}>
            {title}
          </div>
        )}
        {children}
      </div>
    </div>,
    host,
  )
}

/**
 * 轻提示。
 *
 * 原来的实现有两个问题：
 *   - 没有 aria-live，读屏用户完全感知不到「已保存 / 保存失败」；
 *   - 提示消失后节点被卸载，live region 也随之消失，消息就更念不出来了。
 * 现在固定保留只读给读屏的 live region，可见的 toast 标记 aria-hidden，
 * 避免同一条消息被念两遍。
 *
 * 语气分成三种：
 *   - info 中性通知，polite；
 *   - success 成功，polite（不需要打断用户）；
 *   - error 失败，用独立的 role="alert"（assertive）立刻播报 —— 失败必须打断，
 *     否则用户会以为操作成功了。
 * 两个 live region 都常驻 DOM，只切换往哪个里塞文本：动态改 role 有些读屏不会重新播报。
 */
export function Toast({
  message,
  tone = 'info',
}: {
  message: string | null
  tone?: ToastTone
}) {
  const isError = tone === 'error'
  const icon = tone === 'success' ? '✓' : tone === 'error' ? '!' : null
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {!isError ? message ?? '' : ''}
      </div>
      <div className="sr-only" role="alert" aria-atomic="true">
        {isError ? message ?? '' : ''}
      </div>
      {message && (
        <div className={`toast ${tone}`} aria-hidden="true">
          {icon && <span className="toast-ico">{icon}</span>}
          <span className="toast-text">{message}</span>
        </div>
      )}
    </>
  )
}

/**
 * 冷启动骨架屏。
 * 原来的「加载中…」既没有结构预期，也没有可朗读的状态。
 */
export function AppSkeleton() {
  return (
    <div className="app" aria-busy="true">
      <div className="screen skeleton-screen" role="status" aria-live="polite">
        <span className="sr-only">正在读取本机数据…</span>
        <div className="sk sk-line w30" />
        <div className="sk sk-line lg w45" />
        <div className="sk sk-ring" />
        <div className="sk sk-line w60 center" />
        <div className="sk sk-btn" />
      </div>
    </div>
  )
}

/** 悬浮返回键：吸顶在滚动容器顶部，永远可点（不随内容滚走） */
export function BackFab({ onClick, label = '返回' }: { onClick: () => void; label?: string }) {
  return (
    <div className="fab-layer">
      <button className="back-fab" onClick={onClick} aria-label={label}>
        ←
      </button>
    </div>
  )
}

/** 长按按钮：500ms 触发，带震动反馈（5.4） */
export function LongPressButton({
  onLongPress,
  className,
  children,
  duration = 500,
}: {
  onLongPress: () => void
  className?: string
  children: React.ReactNode
  duration?: number
}) {
  const timer = useRef<number | null>(null)
  const [pressing, setPressing] = useState(false)

  const start = () => {
    setPressing(true)
    timer.current = window.setTimeout(() => {
      timer.current = null
      setPressing(false)
      onLongPress()
    }, duration)
  }
  const clear = () => {
    setPressing(false)
    if (timer.current) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }
  useEffect(() => clear, [])

  return (
    <button
      type="button"
      className={`${className ?? ''} ${pressing ? 'pressing' : ''}`}
      onPointerDown={start}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={clear}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  )
}

/** 数字跳变动画（准备倒计时用） */
export function PopNumber({ value, className }: { value: string | number; className?: string }) {
  const [key, setKey] = useState(0)
  const last = useRef(value)
  useEffect(() => {
    if (last.current !== value) {
      last.current = value
      setKey((k) => k + 1)
    }
  }, [value])
  return (
    <div key={key} className={`pop ${className ?? ''}`}>
      {value}
    </div>
  )
}
