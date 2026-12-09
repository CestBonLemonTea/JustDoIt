# 前端界面评审与优化方案

> 评审对象：JustDoIt v1.13.3（React 18 + Vite + Capacitor Android）
> 评审视角：前端开发工程师（响应式 / 交互 / 可访问性 / 性能）
> 评审方式：通读 `App.tsx`、`styles/global.css`（2649 行）、`ui/components.tsx`、9 个页面组件；在 320 / 390 / 768 / 844×390 四个视口实测，并用 Playwright 校验焦点、ARIA 与键盘路径。

---

## 一、总体结论

底子不差：安全区适配（`env(safe-area-inset-*)`）、`100dvh`、`overscroll-behavior`、点击态、空状态、错误兜底都已经考虑到了，说明作者对「当原生 App 用」这件事有明确预期。

问题集中在三处：

1. **只有一套尺寸假设**。所有字号、间距、容器宽度都按「390×844 的竖屏手机」写死，唯一的断点是 `min-width: 520px`（还只是把手机壳居中）。小屏溢出、平板浪费空间、横屏直接错位。
2. **可访问性基本空白**。全局 `outline: none`、弹窗没有 dialog 语义和焦点管理、Toast 没有 `aria-live`、滑杆和分段控件没有可读名称、无限动画不响应 `prefers-reduced-motion`。
3. **交互细节缺一层**。没有加载骨架、没有 hover 反馈、没有键盘操作、异步按钮没有防重复、提示没有语义类型。

按影响面排序：**P0 三项**（横屏训练页错位、弹窗焦点/语义缺失、触控热区过小）已全部修复；**P1 七项**已修复；**P2 若干**给出方案与代码要点，未强行改动（涉及数据层或需要产品决策）。

---

## 二、响应式设计

### 2.1 问题与改进理由

| # | 现状 | 问题 | 改进理由 |
|---|---|---|---|
| R1 | `.app { max-width: 480px }`，唯一断点 `520px` 只是加圆角和阴影 | 768px 平板上仍是 480 宽的窄条，两侧大片空白；手机横屏（844×390）也被锁在 480 | 容器宽度应随设备分档，而不是「手机 or 桌面」二元判断 |
| R2 | 大字号写死：`.ex-target .num: 96px`、`.leadin .num: 150px`、`.result .percent: 88px`、`.timeup .title: 62px` | 320px 宽时 96px 数字 + 单位 + 左右留白 ≈ 溢出临界；平板/横屏又显小 | 用 `clamp()` 做流式排版，一行覆盖全部尺寸，不必为每个断点写一套 |
| R3 | `.train-body { flex: 1 }` + `.ex-center` 垂直居中 | **横屏 844×390 实测：大数字被「开始」按钮压住、要领卡片与数字重叠、底部按钮被裁到屏幕外**（见修复前截图） | 高度不足时不能再用「吃满剩余高度 + 居中」，要么让内容自然撑开滚动，要么换布局 |
| R4 | `.ex-edit-grid` 固定两列、`.theme-grid` 固定三列 | 320px 下输入框被压到 ~120px，数字和单位挤在一起 | 表单在窄屏应退成单列 |
| R5 | `.ex-item .ops button: 28×28`、`.solo-mini`（11px 字 + 3px padding）、`.icon-btn: 38×38` | 全部小于 44×44 的最小触控尺寸，训练时手上有汗更容易点错 | HIG / Material 都建议 44；视觉尺寸可以不变，用伪元素扩命中区 |
| R6 | 底图允许 8MB 原图，直接 `background-image` + `filter: blur()` + `backdrop-filter` | 4000×3000 的图铺在 480px 容器里，位图内存几十 MB，低端机明显掉帧 | 上传时就该降到显示所需的尺寸 |
| R7 | 输入框被软键盘遮挡，仅靠浏览器自动滚动 | 编辑器 / 设置页输入时看不见光标 | `interactive-widget=resizes-content` + `visualViewport` 兜底 |
| R8 | `user-scalable=no, maximum-scale=1.0` | 违反 WCAG 1.4.4，视力不佳的用户无法放大 | 允许缩放，用 `touch-action: manipulation` 单独关掉「双击缩放」即可保住连点手感 |

### 2.2 已落地的实现

新增 `src/styles/adaptive.css`，作为「在什么设备 / 什么输入方式 / 什么系统偏好下怎么变」的独立层，排在 `global.css` 之后导入，靠同选择器后置覆盖，不用 `!important`。

**① 流式排版（一条规则覆盖所有宽度）**

```css
:root {
  --app-max: 480px;
  --page-x: clamp(14px, 4.6vw, 22px);
}

.ex-target .num   { font-size: clamp(48px, min(22vw, 26vh), 96px); }
.leadin .num      { font-size: clamp(64px, min(34vw, 40vh), 150px); }
.timeup-wrap .title { font-size: clamp(34px, min(14vw, 12vh), 62px); }
```

关键点是 **`min(vw, vh)`**：竖屏看 `vw`，横屏高度不够时 `vh` 自动接管，同一个 `clamp` 同时解决「小屏溢出」和「横屏被裁」。

**② 容器分档**

```css
@media (min-width: 600px) { :root { --app-max: 540px; --page-x: 26px; } }
@media (min-width: 900px) { :root { --app-max: 560px; } }
```

不做成 PC 网页（那会破坏 App 心智），只是让平板不再是一条窄缝。

**③ 横屏：用两栏换高度**

横屏只有 390px 高，单列必然放不下「标签 + 动作名 + 组数 + 96px 数字 + 要领 + 两个按钮」。改用 CSS Grid 把要领挪到右栏：

```css
@media (orientation: landscape) and (max-height: 500px) {
  .train-body:has(.ex-center) {
    display: grid;
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr);
    grid-template-areas: 'top cues' 'head cues' 'num cues' 'act act';
  }
  .ex-sub { display: none; }  /* 明细在顶部计数里已有 */
}
```

用 `:has()` 做条件判断：GIF 模式的结构不同，不参与栅格；不支持 `:has()` 的旧内核会整条忽略，退回「单列 + 滚动」，不会错位。

> 配套的 DOM 小改：给动作名容器加 `.ex-head`、给要领块包一层 `.cues-wrap`，让栅格有可命名的区域。

**④ 触控热区：视觉不变，命中变大**

```css
.ex-item .head .ops button::after,
.solo-mini::after,
.banner-btn::after {
  content: '';
  position: absolute;
  inset: -8px;   /* 28px 的按钮 → 44px 的命中区 */
}

@media (pointer: coarse) {
  .icon-btn { min-width: 44px; min-height: 44px; }
}
```

**⑤ 软键盘：把「看不见光标」变成可计算的高度**

`src/ui/useKeyboardInset.ts` 监听 `visualViewport`，把「布局视口 − 可视视口」写到 `--kb`，由 `.screen` / `.train` 的 `padding-bottom` 消化：

```ts
const inset = window.innerHeight - vv.height - vv.offsetTop
root.style.setProperty('--kb', `${inset > 80 ? Math.round(inset) : 0}px`)
```

`> 80px` 的阈值是必要的：地址栏收缩、手势缩放都会产生几像素抖动，不设阈值页面会自己上下跳。

**⑥ 图片自适应**

- 上传即降采样：`src/platform/image.ts`，长边 1600px、WebP 质量 0.82（1600 覆盖 3 倍屏的 560px 容器），只有「确实变小」才替换原图。
- 顺手修了一个真 bug：`uploadAsset` 里预览用的是原始 `file` 而不是「改写后真正存下去的那份」，导致「只播一次的 GIF 被改成无限循环后，当场预览仍然只播一次」。

---

## 三、用户交互体验

### 3.1 加载状态

| 现状 | 问题 |
|---|---|
| 冷启动只有一行灰字「加载中…」 | 没有结构预期，内容出现时布局跳动；读屏用户听不到任何状态 |

改为骨架屏（`AppSkeleton`）：顶部两行文字块 + 圆形进度占位 + 底部按钮占位，`role="status"` + `aria-live="polite"`，并带 `aria-busy`。动画在 `prefers-reduced-motion` 下自动降级为静态。

> 未做：导入大 Excel 的解析进度。`xlsx` 解析是同步阻塞的，几百行时会白屏 0.5~2s。建议后续把解析放进 Web Worker，并给出「正在解析 N 行」的进度条——这涉及 `import/excel.ts` 的改造，属于独立任务。

### 3.2 反馈提示

**问题：** `Toast` 只是一个 `<div>`。读屏软件完全感知不到「已保存 / 保存失败」；而且消息消失时节点被卸载，live region 也一起消失，等于永远念不出来。

**实现：** 常驻一个只给读屏看的 live region，视觉层标记 `aria-hidden`，避免同一条消息念两遍。

```tsx
<div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{message ?? ''}</div>
{message && <div className="toast" aria-hidden="true">{message}</div>}
```

**另一个问题（已修）：** 成功和失败原来用同一种样式（灰底白字）。「底图已更新」和「保存失败：本机存储空间不足」长得一样，用户扫一眼分不出轻重。

现在 `showToast(msg, tone)` 支持三种语气，39 处调用点全部显式标注：

| 语气 | 视觉 | 读屏通道 | 停留 |
|---|---|---|---|
| `info` | 原样深灰胶囊 | `role="status"`（polite） | 2.4s |
| `success` | 绿描边 + `✓` 徽标 | `role="status"`（polite） | 2.4s |
| `error` | 红描边 + `!` 徽标 | `role="alert"`（assertive） | 3.4s |

失败必须用 assertive：如果只是 polite，用户很可能在播报前就切走了页面，而失败信息恰恰是最不能漏的。两个 live region 都常驻 DOM，只切换往哪个里塞文本——动态改 `role` 有些读屏不会重新播报。

条件式调用（`ok ? '已恢复备份' : '备份不存在'`）统一写成 `showToast(ok ? ... : ..., ok ? 'success' : 'error')`，避免把失败包在成功样式里。

### 3.3 可访问性（本次改动最大的一块）

| 问题 | 后果 | 修复 |
|---|---|---|
| `Modal` 只有 `.modal-mask` + `.modal` 两个 div | 读屏会把背景内容一起念；Tab 会跑到弹窗后面；关闭后焦点掉到 `<body>` | `role="dialog"` + `aria-modal` + `aria-labelledby`；打开聚焦面板本身；Tab/Shift+Tab 在弹窗内循环；Esc 关闭；关闭时把焦点还给触发按钮 |
| 全局 `input:focus { outline: none }`，按钮没有任何焦点样式 | 键盘用户完全不知道焦点在哪 | `:where(button, a, [tabindex]):focus-visible` 补 2px 主色焦点环；输入框改用内发光（避免被 `overflow:hidden` 的卡片裁掉） |
| `Segmented` 只有 `.active` 类名 | 读屏听不出「哪个被选中」 | `role="group"` + `aria-label` + `aria-pressed` |
| `Slider` 无名称 | 只念「滑块 40」，不知道在调什么 | 新增 `label` 属性 + `aria-valuetext`，8 处调用点全部补上中文名 |
| tabbar 只有颜色区分当前页 | 读屏无法判断当前位置 | `<nav aria-label="主导航">` + `aria-current="page"`，图标 `aria-hidden` |
| 路由切换不改 `document.title` | 历史记录里全是同一个标题 | 按路由同步标题（`今日 · JustDoIt` 等） |
| 「要领」折叠用 `div` + `onClick` | 键盘不可达，也没有展开状态 | 改成真 `<button aria-expanded>`；正文点击保留为手指快捷方式 |
| 无限动画（`glowPulse` / `flash` / `blink`） | 前庭敏感用户不适，低端机白耗电 | `prefers-reduced-motion: reduce` 下全部静态化 |

**焦点管理的实现要点**（`components.tsx`）：

```tsx
// 打开时聚焦面板本身，而不是第一个按钮 —— 避免回车误触「结束训练」这种破坏性操作
const timer = window.setTimeout(() => panel?.focus({ preventScroll: true }), 0)

// Tab 循环：首尾相接，且只在弹窗内
if (e.shiftKey && (active === first || active === panel)) { e.preventDefault(); last.focus() }
else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }

// 关闭时归还焦点，但只在原元素还挂在文档上时（防止抢走别的页面的焦点）
if (prev && document.contains(prev)) prev.focus({ preventScroll: true })
```

### 3.4 键盘与触屏

**键盘（新增）：** 训练页支持 `空格 / 回车` 执行主操作（开始 → 完成 → 跳过休息 → 关闭闹铃，随阶段切换）、`Esc` 弹退出确认。

两个必须处理的坑：

```tsx
// 1. 焦点本来就在按钮上时，浏览器会自己派发 click，再处理就是两次
if (el && el.tagName === 'BUTTON') return

// 2. 弹窗打开时全部交给弹窗，否则 Esc 会「关掉弹窗 + 弹出退出确认」双触发
if (sheetOpen || exitConfirm || skipExConfirm || restPicker) return
```

配套在 `@media (hover: hover) and (pointer: fine)` 下显示一行「空格 / 回车 完成 · Esc 退出」，触屏设备完全看不到。

**触屏：** `touch-action: manipulation` 去掉 300ms 双击缩放等待，连点「完成」不再被吃掉一次；同时保留 pinch 缩放（配合 R8 移除 `user-scalable=no`）。

**悬停（新增）：** 原来只有 `:active`，桌面鼠标移上去毫无反馈。用 `@media (hover: hover) and (pointer: fine)` 隔离，避免触屏「按一下就卡在 hover 态」。

### 3.5 动效与性能

| 问题 | 数据 / 影响 | 处理 |
|---|---|---|
| 训练页 200ms `setInterval` 触发 `setNow` | 每秒 5 次整棵树重渲染（200+ 节点，含 SVG 环、渐变、阴影） | **已重构**：`now` 从页面 state 里移除，改由 `useNow()` 叶子组件订阅（见 3.6） |
| `has-bg` 时给**所有**卡片加 `backdrop-filter: blur(12px)` | 底图 + 每张卡片一层模糊，中低端安卓明显掉帧 | 建议降到 1~2 层（只给顶栏和主卡片），或改用半透明纯色。涉及视觉决策，未强行改 |
| 用户底图原图直出 | 8MB → 几十 MB 位图内存 | 已加降采样，通常降到 200~400KB |
| 折叠态要领露出「半行字」 | `white-space: pre-wrap` 会让 `-webkit-line-clamp` 失效，文字照排第三行，被 `overflow` 裁在盒子底部 | 折叠态改 `white-space: normal`，让 line-clamp 生效，并用 `max-height` 兜底 |
| 历史 / 方案列表无虚拟化 | 数据量大（几百条会话）时首屏渲染慢 | 建议 `content-visibility: auto` + `contain-intrinsic-size`，改动小收益明显 |

### 3.6 训练页重渲染治理（已实施）

**问题定位：** `tick()` 在阶段没变化时返回**同一个 state 引用**，所以 `setState` 本身不触发重渲染——真正的渲染源是 `setNow(t)`。200ms 一次，整棵树（200+ 节点）跟着秒针重算。

**做法：** 把「时间」从页面级 state 降级成叶子级订阅。

```ts
// src/ui/useNow.ts —— 模块级单例，不是每个组件各起一个定时器
const subscribers = new Set<() => void>()
let timer: number | null = null
let snapshot = Date.now()

export function useNow() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
```

- 第一个订阅者挂载才起表，订阅者归零立刻 `clearInterval`，离开训练页不在后台空转；
- 订阅时补一次时间戳，避免读到上一次心跳留下的旧值；
- 用 `useSyncExternalStore` 而非 context：快照只在心跳时变，组件重渲染不会产生新的「时间值」。

`TrainPage` 里抽出四个叶子各自订阅：`LeadInNumber`（准备倒计时）、`RestRing`（休息环 + 时钟）、`TimingRing`（计时环）、`HudClock`（GIF 模式 HUD）。DOM 层级、类名、尺寸线宽发光全部保持原样。

**为什么没用 `React.memo`：** `Ring` 的 `children` 每次都是新的 React 元素，memo 必然失效；要 memo 就得把 SVG 拆成独立组件并改公共 API，收益只是省几个节点，风险大于收益，放弃。

**实测：** 休息稳态 2 秒内 `TrainPage` 渲染 **0 次**（改前 5 次/秒）；连续 8 秒计时阶段父组件同样 0 次，提交全部来自叶子。倒计时数字 3→2→1、休息环 `00:06 → 00:04`、`stroke-dashoffset` 599 → 414 均正常。

### 3.7 返回时恢复滚动位置（已实施）

`Week → 编辑某天 → 返回` 原来会跳回列表顶部。`.screen` 才是滚动容器（不是 window），所以：

- **保存**：捕获阶段监听 `document` 的 `scroll`（scroll 不冒泡，但捕获能收到所有滚动容器的事件），rAF 合并后写进 `useRef(new Map())`，滚动时零重渲染；
- **恢复**：`useLayoutEffect` 里按 0 / 16 / 60ms 三档重试找 `.screen`（过滤 `.fullscreen` 与 `clientHeight` 为 0 的隐藏副本），写入 `Math.min(saved, scrollHeight - clientHeight)` 夹住；
- **不跟用户抢**：重试间隙若检测到用户自己滚走了（与上次写入值差 > 1），立即放弃；
- **key 设计**：tab 各自一份、`editor:${weekday}` 按星期分开、`train` 返回 `null` 不记也不恢复。

实测：周计划滚到 300 → 进第 7 天 → 返回，`scrollTop` 仍是 300（误差 0），7 张卡齐全；训练退出后今日页 `scrollTop` 为 0。

### 3.8 一次自己造成的回归（记录在案）

上一版为了「图片尺寸不可控」加了一条全局规则：

```css
/* 错误示范 */
.gif-stage img, .thumb img, .crop-frame img { max-width: 100%; height: auto; }
.gif-stage img { max-height: min(60vh, 520px); }
```

`.gif-stage` 是 `flex: 1` 的剩余空间（实测 409px 高），`60vh` 却算出 648px——图片比容器还高，居中溢出后直接盖住了上方的动作名和「30 秒」。同时 `height: auto` 还会破坏 `.thumb`（92px 封面，靠 `object-fit: cover`）和 `.crop-frame`（拖动/缩放靠 `object-position` 百分比，图片不铺满就错位）。

**修正原则：** 这三个容器都是「固定高度 + object-fit」的设计，尺寸必须由容器决定。全局层只保留 `max-width: 100%` 这条底线，再给 `.gif-stage` 加 `overflow: hidden` 作为双保险——即使以后传入极端比例的图，也只会在动图区域内被裁，不会压到文字。

> 教训：给图片加「自适应」规则前，先确认它所在容器是不是已经在管尺寸。`height: auto` 是个很危险的默认值。

---

## 四、改动清单

| 文件 | 改动 |
|---|---|
| `src/styles/adaptive.css` | **新增**（~430 行）：流式排版、容器分档、窄屏/横屏断点、触控热区、`:focus-visible`、hover 层、`prefers-reduced-motion`、软键盘 inset、骨架屏与 `.sr-only` |
| `src/ui/useKeyboardInset.ts` | **新增**：`visualViewport` → `--kb` |
| `src/ui/useNow.ts` | **新增**：200ms 秒针单例 + `useSyncExternalStore`，按需订阅、归零即停 |
| `src/ui/useScrollMemory.ts` | **新增**：按路由记住 `.screen` 的 `scrollTop`，捕获阶段监听 + 三档重试恢复 |
| `src/platform/image.ts` | **新增**：`downscaleImage()`（createImageBitmap → canvas → WebP，失败回退原图） |
| `src/ui/components.tsx` | `Modal` 重写（dialog 语义 / 焦点陷阱 / Esc / 焦点归还）；`Toast` 双 live region + 三种语气；`Segmented` / `Slider` 补语义与名称；新增 `AppSkeleton` |
| `src/App.tsx` | 骨架屏、`useKeyboardInset`、`useScrollMemory`、tabbar `aria-current`、`document.title` 同步、开练防连点锁、Toast 语气透传 |
| `src/ui/pages/TrainPage.tsx` | 键盘快捷键；要领折叠改真按钮（`aria-expanded`）；`.ex-head` / `.cues-wrap` 包裹供横屏栅格使用；抽出 4 个只订阅时间的叶子组件 |
| `src/data/store.tsx` | `showToast(msg, tone)` 三种语气；底图降采样接入；修复预览 URL 用原文件导致 GIF 循环不生效 |
| `src/ui/pages/{Personalize,Settings,Editor,Import}Page.tsx` | 为 8 个滑杆、5 个分段控件补无障碍名称 |
| `index.html` | 移除 `user-scalable=no`；加 `interactive-widget=resizes-content`、`color-scheme`、`format-detection` |

---

## 五、验证结果

**构建与测试**

```
npx tsc -b                ✓ 无错误
npm run build             ✓ built in 1.11s
npm test                  ✓ 129/129
node scripts/e2e.mjs      ✓ 18/18（含「训练中弹窗被阶段切换打断」回归用例）
```

**多断点实测（Playwright，`scrollWidth === clientWidth` 即无横向溢出）**

| 视口 | 文档宽 / 视口宽 | 应用宽 | 训练页滚动高 / 可视高 |
|---|---|---|---|
| 320×568 | 320 / 320 | 320 | 320 / 320（无横向溢出） |
| 390×844 | 390 / 390 | 390 | 390 / 390 |
| 768×1024 | 768 / 768 | 540 | 538 / 538 |
| 844×390（横屏） | 844 / 844 | 540 | **388 / 388（修复前需滚动 117px，按钮在屏幕外）** |

**行为与性能实测**

| 检查项 | 结果 |
|---|---|
| 训练页父组件重渲染（休息稳态 2s） | ✓ **0 次**（改前 5 次/秒） |
| 准备倒计时 | ✓ 3 → 2 → 1 |
| 休息环时钟 / 进度 | ✓ `00:06 → 00:04`，`stroke-dashoffset` 599 → 414 |
| 周计划返回后 `scrollTop` | ✓ 300 → 300（误差 0），7 张卡齐全 |
| 训练退出后今日页 `scrollTop` | ✓ 0 |
| 成功提示 | ✓ `toast success`，绿边 `rgba(74,222,128,.5)`，走 polite 通道 |
| 失败提示 | ✓ `toast error`，红边 `rgba(255,90,95,.55)`，走 `role="alert"` 通道 |
| 失败提示停留时长 | ✓ 3.4s（成功 2.4s） |
| GIF 模式几何 | ✓ `.gif-top` 96–190 / `.gif-stage` 202–610 / 图片 208–604，无重叠 |

**可访问性实测**

| 检查项 | 结果 |
|---|---|
| tabbar `aria-current="page"` | ✓ 命中当前页 |
| `document.title` | ✓ `今日 · JustDoIt` |
| 弹窗 `role` / `aria-modal` / `aria-labelledby` | ✓ `dialog` / `true` / 「今天临时休息？」 |
| 打开后焦点位置 | ✓ 在 `.modal` 面板内 |
| Tab ×6 是否逃出弹窗 | ✓ 6/6 仍在弹窗内 |
| Esc 关闭 + 焦点归还 | ✓ 关闭，焦点回到 `.day-pick.off-entry` |
| Toast live region | ✓ `role="status"` 常驻，内容为最近一条提示 |
| 训练页空格键 | ✓ 进入准备倒计时 |
| 运行时 JS 错误 | ✓ 0 条 |

---

## 六、后续建议（按性价比排序）

第一轮列出的前三项已全部实施（见 3.2 / 3.6 / 3.7），剩下的是：

1. **导入解析进 Worker**（1 天）：`xlsx` 同步解析阻塞主线程，几百行时白屏 0.5~2s。建议把 `readExcelFile` 挪进 Worker，并给出「正在解析 N 行」的进度。
2. **`backdrop-filter` 收敛**（半天，需视觉确认）：`has-bg` 时给所有卡片加 `blur(12px)`，低端机掉帧。建议只保留顶栏 + 主卡片两层。
3. **列表 `content-visibility`**（1 小时）：历史页、方案库，几百条会话时首屏明显。
4. **训练页剩余的两个小成本**（各半天）：
   - 暂停态 `TimingRing` 仍按 200ms 重渲染（剩余时间被冻结，输出恒定）。要优化得在暂停时退订，`useSyncExternalStore` 不支持条件订阅，需要加一层包装。
   - 父组件心跳（驱动提示音）和 `useNow` 是两个独立定时器，相位可能差半周期。目前显示与声音互不依赖，无感知差异；若想更省可以合并成一个 beat。
5. **滚动记忆的重试档位**（半小时）：目前 0 / 16 / 60ms 三档，若某页异步数据超过 60ms 才撑开高度，会停在夹住后的位置。可加到 120ms 或改为 `ResizeObserver` 触发校正。

---

## 附：一条经验

这次三个「看起来是审美问题」的现象，根因都是布局机制：

- 横屏数字被按钮压住 → `flex: 1` + `justify-content: center` 在高度不足时的挤压；
- 折叠文字露出半行 → `white-space: pre-wrap` 让 `-webkit-line-clamp` 静默失效；
- 平板一条窄缝 → 断点只按「手机 / 桌面」二元划分。

它们都不会报错，只会「看着有点怪」。响应式评审的价值不在于加几个 `@media`，而在于把每一条 `px` 换算成「在最小和最大设备上分别是什么样子」。
