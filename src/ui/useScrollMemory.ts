import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * 按路由记住页面的滚动位置
 *
 * 背景：这是个自己实现路由栈的单页应用，返回/切 tab 时页面组件会被卸载再挂载。
 * 滚动容器不是 window，而是每个页面根节点上的 .screen（height: 100%; overflow-y: auto），
 * 所以 window.scrollY 之类的方案完全用不上，页面一重挂 scrollTop 自然回到 0。
 * 典型场景：周计划滚到第 6、7 天 → 进编辑器改动作 → 返回，又得重新往下滚。
 *
 * 做法分两步：
 *   保存 —— 在 document 上以捕获阶段监听 scroll。scroll 事件不冒泡，
 *          但捕获阶段能收到任意滚动容器的事件，这样不用在每次路由切换时
 *          给新的 .screen 重新挂监听（页面是新建的，监听会跟着旧节点一起丢）。
 *          每条事件只更新一个 pending 变量，用 rAF 合并后再写进 Map，
 *          避免一秒钟几十次滚动就写几十次。
 *   恢复 —— 路由变化后在 useLayoutEffect 里给新的 .screen 赋 scrollTop。
 *          页面可能刚挂载、异步数据还没渲染完，所以按 0 / 16 / 60ms 三档重试，
 *          直到能滚到目标位置为止；始终找不到 .screen 就放弃。
 *
 * routeKey 传 null 表示这个页面不参与记忆（训练页是全屏页，每次都应该从顶部开始）。
 */
export function useScrollMemory(routeKey: string | null) {
  /** 路由 key → 上次的 scrollTop。放 ref 不放 state：滚动时写它不应该触发重渲染 */
  const positions = useRef(new Map<string, number>())
  /** 当前路由的 key。滚动回调靠它判断这一下滚动算哪个页面的 */
  const keyRef = useRef<string | null>(routeKey)
  /** 还没落盘的一次滚动：key 和元素都记下来，路由一切换就立刻补写 */
  const pending = useRef<{ key: string | null; el: HTMLElement } | null>(null)
  const rafId = useRef(0)

  const flushPending = () => {
    const p = pending.current
    if (!p) return
    pending.current = null
    if (!p.key) return
    positions.current.set(p.key, p.el.scrollTop)
  }

  // 保存：捕获阶段收所有 .screen 的滚动，rAF 节流后写 Map
  useEffect(() => {
    const onScroll = (e: Event) => {
      const el = e.target
      if (!(el instanceof HTMLElement)) return
      // 训练页的根节点也是 .screen.fullscreen，但它自己内部滚，不该被记
      if (!el.classList.contains('screen') || el.classList.contains('fullscreen')) return
      pending.current = { key: keyRef.current, el }
      if (!rafId.current) {
        rafId.current = requestAnimationFrame(() => {
          rafId.current = 0
          flushPending()
        })
      }
    }
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      if (rafId.current) {
        cancelAnimationFrame(rafId.current)
        rafId.current = 0
      }
    }
    // 只挂一次：回调里读的都是 ref，不需要跟着渲染重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 恢复：路由变化后把新页面的 .screen 滚回原位
  useLayoutEffect(() => {
    // 先把上一页最后一帧的滚动值补写进 Map。
    // 节流是 rAF，用户「滚一下马上点返回」时最后那点位移可能还没提交
    flushPending()
    keyRef.current = routeKey
    if (!routeKey) return
    const saved = positions.current.get(routeKey)
    // 没记录过、或上次就在顶部，都不需要动
    if (!saved) return

    let cancelled = false
    let timer = 0
    /** 上一次我们写进去的值，用来发现「重试间隙用户自己滚走了」 */
    let applied: number | null = null
    // 依次是第二次、第三次尝试的等待时间，累计 0 / 16 / 60ms
    const delays = [16, 44]

    const tryRestore = (attempt: number) => {
      timer = 0
      if (cancelled) return
      const el = findScreen()
      if (!el) {
        // 页面还没挂出来，再等一档；两档都拿不到就放弃
        if (attempt < delays.length) timer = window.setTimeout(() => tryRestore(attempt + 1), delays[attempt])
        return
      }
      // 用户已经自己滚了，就别再抢回原位
      if (applied !== null && Math.abs(el.scrollTop - applied) > 1) return
      // 内容可能比上次短（删了动作、换了方案），夹到可滚范围内，否则会超出
      const max = Math.max(0, el.scrollHeight - el.clientHeight)
      el.scrollTop = Math.min(saved, max)
      applied = el.scrollTop
      // 还没滚到目标位置，说明内容没渲染完（异步数据晚到），下一档再校正
      if (applied < saved && attempt < delays.length) {
        timer = window.setTimeout(() => tryRestore(attempt + 1), delays[attempt])
      }
    }

    tryRestore(0)

    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey])
}

/**
 * 找当前可见的滚动容器。
 * 正常一屏只有一个 .screen；用 clientHeight > 0 过滤掉隐藏副本（骨架、弹层里的残留）。
 * 训练页是 .screen.fullscreen，按约定不参与记忆，直接跳过。
 */
function findScreen(): HTMLElement | null {
  const list = document.querySelectorAll<HTMLElement>('.screen')
  for (let i = 0; i < list.length; i++) {
    const el = list[i]
    if (!el.classList.contains('fullscreen') && el.clientHeight > 0) return el
  }
  return null
}
