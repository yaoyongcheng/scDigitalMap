import type { TabId } from '@/types'

/**
 * 「我现在停在哪一个一级页面」—— 跨整页重载保持（2026-12-01）
 *
 * ## 为什么需要它
 *
 * 本项目**没有路由**：当前在哪个 tab（`shell.activeTab`）是 `stores/shell.ts` 里的
 * 一个 `ref`，地址栏永远只有站点根（`/scDigitalMap/`），历史条目里也只记
 * 「覆盖层开了几层」（`utils/historyBack.ts` 的 `wbLayer`），**没有页面身份**。
 *
 * 于是只要文档被重新执行一次，`activeTab` 必回初值 `'home'` —— 现场的说法就是
 * 「**跳回首页**」。能造成重新执行的有三类，且都不受页面控制：
 *
 *   · 浏览器自己重载：iOS 在内存紧张 / 进程被回收后重开，Android 的「重新加载」；
 *   · 页面主动 reload：PWA 换版（`utils/pwa.ts`，需 https + SW，线上 http 不可用）；
 *   · 历史遍历退过本文档的第一条：`sync()` 的裁剪，已被 `owned` 计数器挡住。
 *
 * 前两类拦不住（拿不到事件），第三类已经堵住。既然如此，正确的做法不是「想办法
 * 不让它重载」，而是**让重载之后仍然停在原来那一页** —— 也就是本文件。
 *
 * ## 存什么
 *
 * 一级页面（首页 / 工作台 / 消息 / 我的）+ **监控层**（2026-12-03 补）。
 *
 * ### 为什么现在连监控层也记
 *
 * 12-01 那版只记 tab、**有意不记覆盖层**，理由是「一进监控就要起流、拉抓拍，
 * 自动重开容易变成重载 → 重开 → 又重载」。上线后现场反馈变了但没消失：
 * 点「视频监控」仍然会重载一次，只是落点从「首页」变成「工作台」—— 用户要
 * 再点一次才进得去。这说明**重载这件事页面拦不住**（WebKit 回收进程），
 * 而「落在工作台」只解决了「找得到入口」，没解决「点了一次还得再点一次」。
 *
 * 所以监控层改为**记，但带三重约束**（见 {@link takeOverlay}）：
 *
 *   · **一次性**：读出即作废，不会每次启动都自动开；
 *   · **60 秒窗口**：超过就不再算「刚才那一下」，避免第二天打开应用突兀起流；
 *   · **只自动恢复一次**：再重载一次就放弃（`tries >= MAX`），
 *     彻底堵死「重载 → 重开 → 又重载」的死循环。
 *
 * 子页 / 弹层仍然不记：那是「某次操作的中途状态」，重载后强行复原会让人
 * 以为操作成功了（隐患填报尤其危险）。
 *
 * 落在「工作台」而不是「首页」，对现场的意义是：点「视频监控」时即使被系统重载，
 * 回来仍是工作台，原地再点一次就进去了 —— 而不是被踢回首页重新找入口。
 *
 * ## 存哪儿、活多久
 *
 * `sessionStorage`：只跟这一个标签页 / 这一次 PWA 会话走，重载不过期，关掉就没了。
 * **不做一次性、也不设 TTL** —— 它不是「一次性的跳转意图」（对比
 * `utils/viewRestore.ts` 的报表快照），而是「我此刻在哪」。刷新十次也该站在原地。
 *
 * 未登录时不复原（`App.vue` 判 `auth.isLoggedIn`）：登录页会盖在上面，复原也没有
 * 意义；那种情况落回首页，与「刚打开应用」的预期一致。
 */

const KEY = 'sc.nav.tab'

/** 结构版本：将来若改存覆盖层等更多字段，抬一位即可让旧记录失效 */
const VERSION = 1

const TABS: readonly TabId[] = ['home', 'work', 'msg', 'mine']

function isTab(v: unknown): v is TabId {
  return typeof v === 'string' && (TABS as readonly string[]).includes(v)
}

/**
 * 记下当前一级页面。
 *
 * 由 `stores/shell.ts` 的 `watch(activeTab)` 调用 —— 全站只有 `TabBar.vue` 与
 * 启动复原（`shell.setTab`）会改这个值，一处 watch 即可覆盖所有入口。
 * 存储不可用（隐私模式 / 配额满）时静默放弃：记不住只是「重载后回首页」，
 * 不影响本次会话的任何行为。
 */
export function rememberTab(tab: TabId): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ v: VERSION, tab }))
  } catch {
    /* 存不下就算了 */
  }
}

/**
 * 启动时读一次「上次停在哪」。
 *
 * 返回 `null` 表示没有记录 / 记录坏了 / 不是合法 tab —— 调用方按正常启动（首页）走。
 * **读出后不删除**：它不是一次性令牌，用户在同一次会话里再刷新还要用。
 */
export function restoreTab(): TabId | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    const rec = JSON.parse(raw) as { v?: number; tab?: unknown }
    if (!rec || rec.v !== VERSION) return null
    return isTab(rec.tab) ? rec.tab : null
  } catch {
    // 坏 JSON、隐私模式抛错：一律当没有记录
    return null
  }
}

/**
 * 清掉记录（登出用）。
 *
 * 换账号后不该停在上一个人最后看的那一页；虽然登录页会盖上来，但清掉更干净。
 */
export function clearRememberedTab(): void {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    /* 忽略 */
  }
}

/**
 * 启动诊断（现场排查用，2026-12-01）。
 *
 * 现场报的「刷新后点工作台 → 视频监控，跳回首页」，成因只有一类：
 * **文档被重新执行一次**，于是 `shell.activeTab` 回到初值 `'home'`。但「谁让它
 * 重载的」有两种，只看现象分不开：
 *
 *   · `reload` —— 页面自己 / 系统重载（iOS 回收 web 进程、下拉刷新、SW 换版）；
 *   · `back_forward` —— **历史条目退过了根**，那才是 `historyBack.ts` 的责任。
 *
 * 把 `PerformanceNavigationTiming.type` 打出来就能一刀切开：看到 `reload` 就
 * 说明不是退栈问题，别再在 `historyBack` 里找；看到 `back_forward` 且层数不对，
 * 才是 `sync()` 的账算错了（见 `historyBack.ts` 文件头 ⑤⑥）。
 *
 * 只在非首次导航时打印：正常打开应用不会污染控制台。
 */
export function logNavBoot(restored: TabId | null, overlay = false): void {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined
    const type = nav?.type
    if (type !== 'reload' && type !== 'back_forward' && type !== 'navigate') return
    const kind =
      type === 'reload' ? '整页重载' : type === 'back_forward' ? '历史回退' : '新导航'
    console.info(`[nav] 本次为${kind}，已复原到 ${restored ?? 'home'}${overlay ? ' + 监控层' : ''}`)
  } catch {
    /* 老 WebView 没有 PerformanceNavigationTiming：静默，不影响行为 */
  }
}

/* ------------------------------------------------------------------ *
 * 覆盖层快照：只记「监控层」，三重约束见文件头
 * ------------------------------------------------------------------ */

const OVERLAY_KEY = 'sc.nav.overlay'

/** 多久之内才算「刚才那一下」。超过就不自动开，避免第二天打开突兀起流 */
const OVERLAY_TTL = 60_000

/** 同一次故障里最多自动恢复几次。1 次足够，第 2 次说明重载是它自己引起的 */
const OVERLAY_MAX_AUTO = 1

/** 读出后交给调用方的东西。目前只有监控点位，将来要记别的层在这里扩字段 */
export interface OverlaySnapshot {
  /** 重载前正在看的点位 id；`null` 表示用默认点位 */
  cam: string | null
}

/**
 * 记下「监控层开着」（由 `stores/cam.ts` 的 `openCam()` 调用）。
 *
 * **只在用户/程序主动打开时写**：复原路径会带 `restored` 标记，不写回 ——
 * 否则 `tries` 被重置，一次故障会变成无限自动重开。
 */
export function rememberOverlay(cam: string | null): void {
  try {
    sessionStorage.setItem(
      OVERLAY_KEY,
      JSON.stringify({ v: VERSION, cam, ts: Date.now(), tries: 0 }),
    )
  } catch {
    /* 存不下就算了：退化成「重载后落回工作台」 */
  }
}

/** 监控层正常关闭时清掉（由 `closeCam()` 调用）：用户已经不想看了 */
export function clearOverlay(): void {
  try {
    sessionStorage.removeItem(OVERLAY_KEY)
  } catch {
    /* 忽略 */
  }
}

/**
 * 启动时取一次「上次正开着监控」，并**立刻把自动恢复次数 +1 写回**。
 *
 * 返回 `null` 的四种情况都当「没这回事」，调用方按正常启动走：
 * 没记录 / 坏 JSON / 超过 60 秒 / 已经自动恢复过一次。
 *
 * 先写回再返回是刻意的：即使随后应用又一次被系统回收、再走一遍启动流程，
 * 这次也只能读到 `tries = 1`，`takeOverlay()` 直接返回 `null` —— 自动重开
 * 有且只有一次，不会因为故障本身而自我放大。
 */
export function takeOverlay(): OverlaySnapshot | null {
  try {
    const raw = sessionStorage.getItem(OVERLAY_KEY)
    if (!raw) return null
    sessionStorage.removeItem(OVERLAY_KEY)
    const rec = JSON.parse(raw) as {
      v?: number
      cam?: unknown
      ts?: unknown
      tries?: unknown
    }
    if (!rec || rec.v !== VERSION) return null
    const ts = typeof rec.ts === 'number' ? rec.ts : 0
    const tries = typeof rec.tries === 'number' ? rec.tries : 0
    if (!ts || Date.now() - ts > OVERLAY_TTL) return null
    if (tries >= OVERLAY_MAX_AUTO) return null
    sessionStorage.setItem(
      OVERLAY_KEY,
      JSON.stringify({ v: VERSION, cam: rec.cam ?? null, ts, tries: tries + 1 }),
    )
    return { cam: typeof rec.cam === 'string' && rec.cam ? rec.cam : null }
  } catch {
    return null
  }
}
