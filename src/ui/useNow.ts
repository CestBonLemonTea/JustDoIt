import { useSyncExternalStore } from 'react'

/**
 * 训练页的「秒针」，按需订阅。
 *
 * 以前整页用 useState 存 now，200ms 一次 setState，于是两百多个节点
 * （SVG 环、渐变、阴影）跟着秒针一起重算，手机上纯属白烧 CPU。
 * 现在改成「谁要显示倒计时，谁自己订阅」：全局只有一个 interval，
 * 订阅者归零时立刻停掉，离开训练页不会在后台空转。
 *
 * 用 useSyncExternalStore 而不是 context/useState，是因为它读的是模块级快照，
 * 只有心跳时才变；组件重渲染不会产生新的「时间值」，天然避免无谓的更新。
 */

const INTERVAL_MS = 200

const subscribers = new Set<() => void>()
let timer: number | null = null
/** 最近一次心跳的时间戳。必须是模块级的：getSnapshot 每次都得返回同一个值 */
let snapshot = Date.now()

function beat() {
  snapshot = Date.now()
  for (const notify of subscribers) notify()
}

function subscribe(notify: () => void) {
  subscribers.add(notify)
  if (timer === null) {
    // 补一次时间：快照可能是几分钟前最后一次心跳留下的
    snapshot = Date.now()
    timer = window.setInterval(beat, INTERVAL_MS)
  }
  return () => {
    subscribers.delete(notify)
    if (subscribers.size === 0 && timer !== null) {
      window.clearInterval(timer)
      timer = null
    }
  }
}

function getSnapshot() {
  return snapshot
}

/** 订阅 200ms 心跳，返回当前时间戳；只有调用它的组件会随秒针重渲染 */
export function useNow(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
