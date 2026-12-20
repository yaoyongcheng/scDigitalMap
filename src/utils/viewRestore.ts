import type { ReportRow, ReportSeries } from '@/stores/craneReport'
import type { ReportSpan } from '@/utils/craneReport'
import type { DeviceKind, DeviceUnit, TabId } from '@/types'

/**
 * 「刚才那一屏」的快照 —— 专为「导出 PDF 之后回来」这一场景。
 *
 * ## 它要解决的不是「回哪一页」，而是「回来时那一页还是原来的样子」
 *
 * 本项目**没有路由**：当前在哪个 tab（`shell.activeTab`）、子页栈、设备页的
 * 「实时状态 / 作业报表」页签、报表的粒度与周期、选中的机组，全是内存里的
 * `ref`；地址栏永远只有站点根（`/scDigitalMap/`）。
 *
 * 导出报表时，PDF 那一页要么顶掉当前标签页（`a[download]` 对 `blob:` 在 iOS
 * Safari 上就是直接导航），要么盖在上面而被 WebKit 回收。用户点「完成」或
 * 「返回」回来，拿到的是一次**整页重载**：内存清零、`activeTab` 回 `'home'`、
 * 子页栈是 `none`、报表 store 是空的 —— 于是重新拉台账、重新拉工作循环、
 * 机组回到第一台、滚动回到顶部。现场的说法就是「发个报表，回来全变了」。
 *
 * 交付路径试过两条：`window.open(blob)` 能不顶掉本页，但分享到微信的文件名会变成
 * `Unknown.pdf`（`blob:` 地址里没有名字）；`a[download]` 才带得对文件名，代价是
 * 这一下把当前页交给 PDF 阅读页。2026-11-30 第十一轮按「文件名必须对」定案走后者
 * （见 `utils/reportShare.ts::downloadPdf`），于是这份快照从「第二道网」变成
 * **主路径**：回来就是一次重新执行，全靠它把同一屏摆回去，而且
 * **一条请求都不发** —— 「保留离开前的数据和展示状态」是这里的硬指标，
 * 不是「拉一遍新的再长得差不多」。
 *
 * ## 第十二轮定下的对外口径：加载页 → 报表，中间什么都没有
 *
 * 现场看过之后明确了期望的形状：点「完成」或「返回」，**先看到启动页**
 * （`index.html` 的 `#boot`：深蓝底 + 图标 +「正在加载现场数据…」），
 * 加载完**直接是作业报表**。不允许出现别的页面、不允许两张加载页、
 * 不允许退回更早的页。
 *
 * 这个形状不是靠「拦住系统按钮」实现的（拦不到，见上），而是靠三条：
 *   1. `a[download]` 一定顶掉当前文档 → 回来必然是一次冷加载 → 必然有加载页；
 *   2. 快照在**首帧之前**铺好（`App.vue` setup 顶层），加载页淡出时下面已经是报表；
 *   3. `justRestored()` 让 PWA 换版不要在这几秒里再刷一次（否则「加载页 → 报表
 *      → 加载页 → 首页」，而那时快照已经被这一轮用掉了）。
 * 两个按钮落到同一个地址、同一个入口，行为天然一致。
 *
 * ## 存什么、为什么是这些
 *
 * | 字段 | 不用它复原会怎样 |
 * |---|---|
 * | `tab` / `device` / `view` | 回来落在首页、或落在「实时状态」那一页签 |
 * | `units` | 机组页签要等台账接口回来才长出来，先是一片空白 |
 * | `picked` | 机组回到第一台，用户看的不再是刚才那一台 |
 * | `span` / `anchor` | 周期回到「本周」，月报的数字消失 |
 * | `rows` / `series` | 6 格、三张分布图、风险三卡全要重算，必须先有数据 |
 * | `scroll` | 整页回到顶部（报表三张图很长，用户基本都停在下面） |
 *
 * `units` 就是台账派生出来的那一份 `DeviceUnit[]`（页签名、卡片四格、档案都在
 * 里面），所以复原不必等 `:8084`。它同时喂给「实时状态」那一页签，切过去也
 * 不是空的。
 *
 * ## 口径
 *
 *   · 只在点「导出分享」时写入（全站唯一的 PDF 导出入口）；
 *   · 启动时读一次，读到即从 sessionStorage 删除 —— **一次性**；
 *   · 超过 `TTL_MS` 视同没有；离开报表页（组件卸载）也会清掉，
 *     不能让人明天刷新还跳回报表；
 *   · `rows` / `series` 是**导出那一刻**的数据，复原后不再请求校验。
 *     报表是历史区间（周报 / 月报），几十秒的时差没有意义；用户换周期、
 *     换机组、点重试时才走正常的 `report.load()`。
 *
 * 为什么不写进 `history.state`：`utils/historyBack.ts` 的条目层数是它自己的
 * 记账口径（`wbLayer` / `wbRoot`），往里塞业务字段会被 `withLayer` 原样带下去，
 * 但整页重载时**当前条目的 state 未必是我们最后写的那条**（PDF 导航会压新条目）。
 * `sessionStorage` 与条目无关，跨重载稳定，也不会干扰返回逻辑。
 */

const KEY = 'sc.view.reportReturn'

/**
 * 结构版本。字段一改就抬一位，旧记录直接判无效 ——
 * 少一个 `rows` 的旧快照会让报表回到「骨架永远不结束」，不如按没命中处理。
 */
const VERSION = 2

/**
 * 有效期（30 分钟）。
 *
 * 计时起点是**点「导出分享」那一刻**，不是「回来那一刻」—— 用户可能在 PDF 页
 * 停几分钟、在微信里选好友、聊几句再切回来。过期就落到首页，那正是现场
 * 「点完成回来跑到别的页面」的成因，所以这里给得宽。
 *
 * 代价：导出后半小时内若真去冷启动，会落回上次的报表页。可以接受 —— 那本来
 * 就是他最后看的一屏，而且是**一次性**的，读过即删。
 */
const TTL_MS = 30 * 60_000

export interface ReportSnapshot {
  /** 结构版本（见 {@link VERSION}） */
  v: number
  /** 写入时刻（用于 TTL） */
  at: number
  /** 导出时用户所在的 tab（不写死 'work'） */
  tab: TabId
  /** 哪台设备（塔机 / 电梯） */
  device: DeviceKind
  /** 设备页的页签。作业报表才有导出入口，所以实际恒为 `'report'` */
  view: 'live' | 'report'
  /** 该机种在导出那一刻的机组清单（台账派生，复原不必再等 `:8084`） */
  units: DeviceUnit[]
  /** 选中的机组 id（`DeviceUnit.id`） */
  picked: string
  /** 报表粒度：周报 / 月报 */
  span: ReportSpan
  /** 周期锚点（毫秒时间戳；`Date` 进 JSON 会变成字符串，这里只存数） */
  anchor: number
  /** 报表汇总（6 格 / 风险卡用） */
  rows: ReportRow[]
  /** 报表原始明细（三张分布图用） */
  series: ReportSeries[]
  /** 导出那一刻子页的滚动位置（`#subBody.scrollTop`） */
  scroll: number
}

/** 写入时调用方要给的东西（版本 / 时刻 / 滚动位置 / tab / 设备由本模块与入参补） */
export type SnapshotInput = Omit<ReportSnapshot, 'v' | 'at' | 'scroll' | 'tab' | 'device'>

/**
 * 已读出、还没被消费的那一条。
 *
 * 为什么不留在 sessionStorage 里等页面自己读：启动时 `takeReportSnapshot()`
 * 已经把它从存储里删了（一次性），中间只隔几次渲染，放模块变量最直接。
 */
let pending: ReportSnapshot | null = null

/**
 * 这一次启动是否命中过复原（见 {@link wasReportRestored}）。
 *
 * 只置真、不清零：它是「本次页面生命周期里发生过复原」的事实，不是一次性令牌。
 */
let restored = false

/** 复原生效的时刻（monotonic 不必要，只看「刚才」），见 {@link justRestored} */
let restoredAt = 0

/** 还没被调用方取走的滚动位置（见 {@link takeReportScroll}） */
let pendingScroll = 0

/** 首屏那次 `report.load()` 是否已被跳过（见 {@link consumeRestoredLoad}） */
let loadSkips = 0

/** 点「导出分享」时记一笔：现在在哪一页、看的是哪份数据 */
export function markReportReturn(tab: TabId, device: DeviceKind, input: SnapshotInput): void {
  const rec: ReportSnapshot = {
    ...input,
    v: VERSION,
    at: Date.now(),
    tab,
    device,
    scroll: currentScroll(),
  }
  pending = rec
  try {
    sessionStorage.setItem(KEY, JSON.stringify(rec))
  } catch {
    // 隐私模式 / 配额满：内存里那份仍然有效（同一次会话内够用）
  }
}

/**
 * 子页滚动容器的位置（取不到就当 0，例如导出入口在别的容器里）。
 *
 * 整段 try：这里跑在点击导出的**同步栈**里，任何异常都会让「导出分享」直接失败
 * —— 记位置只是顺手的优化，绝不值得让主流程崩掉（与文件里其它读存储的地方同口径）。
 */
function currentScroll(): number {
  try {
    const el = typeof document === 'undefined' ? null : document.getElementById('subBody')
    const y = el?.scrollTop ?? 0
    return Number.isFinite(y) && y > 0 ? Math.round(y) : 0
  } catch {
    return 0
  }
}

/** 离开报表页时清掉（组件卸载），避免过期后还去复原 */
export function clearReportReturn(): void {
  pending = null
  pendingScroll = 0
  loadSkips = 0
  // 离开这一页了，「本次是复原」这个事实也失效：下次进来按正常骨架节奏
  restored = false
  restoredAt = 0
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    /* 读不到存储就算了 */
  }
}

function isArray(v: unknown): v is unknown[] {
  return Array.isArray(v)
}

function valid(v: unknown): v is ReportSnapshot {
  if (!v || typeof v !== 'object') return false
  const r = v as Partial<ReportSnapshot>
  if (r.v !== VERSION) return false
  if (typeof r.at !== 'number' || Date.now() - r.at > TTL_MS) return false
  if (r.device !== 'crane' && r.device !== 'lift') return false
  if (typeof r.tab !== 'string') return false
  if (!isArray(r.units) || !isArray(r.rows) || !isArray(r.series)) return false
  if (typeof r.anchor !== 'number' || !Number.isFinite(r.anchor)) return false
  return true
}

/**
 * 启动时取一次（读到即失效）。
 *
 * 返回 `null` = 这次加载不是「从 PDF 那一页回来」，正常从首页开始。
 */
export function takeReportSnapshot(): ReportSnapshot | null {
  let rec: ReportSnapshot | null = null
  try {
    const raw = sessionStorage.getItem(KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (valid(parsed)) rec = parsed
    }
  } catch {
    rec = null
  }
  // 无论有效与否都清掉：坏数据留着只会每次启动都解析一遍
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    /* 同上 */
  }
  pending = rec
  restored = !!rec
  restoredAt = rec ? Date.now() : 0
  pendingScroll = rec && Number.isFinite(rec.scroll) && rec.scroll > 0 ? Math.round(rec.scroll) : 0
  loadSkips = rec ? 1 : 0
  return rec
}

/**
 * 设备页用它决定初始页签。
 *
 * 只有「复原的那台设备」才落在作业报表上；用户自己点进别的设备、或者从别处
 * 进来，仍然是默认的实时状态。
 */
export function restoredPageTab(device: DeviceKind): 'live' | 'report' {
  if (!pending || pending.device !== device) return 'live'
  return pending.view === 'report' ? 'report' : 'live'
}

/** 复原时选中的机组 id（没有复原就是空串） */
export function restoredPicked(): string {
  return pending?.picked ?? ''
}

/**
 * 首屏那次 `report.load()` 该不该跳过（读到即失效，只挡一次）。
 *
 * 判据是**机组集合**而不是「有没有复原」：复原之后用户切到电梯又切回来，
 * `DeviceReport` 会重新挂载、`units` 也重新算了一遍，那时 store 里的数据仍然
 * 是复原进来的那份 —— 同样不该打请求。所以一条快照只放行一次跳过，之后
 * 换周期 / 点重试走正常 `load()`。
 */
export function consumeRestoredLoad(unitsKey: string): boolean {
  if (!restored || loadSkips <= 0) return false
  // 机组集合必须仍然对得上：台账若已经刷新并把某台车换掉/改名，
  // 复原那份数字就不属于这一屏了 —— 老老实实走正常取数
  const ready = pending?.rows.map((r) => r.id).join(',') ?? ''
  if (!ready || ready !== unitsKey) return false
  loadSkips -= 1
  return true
}

/**
 * 取回导出那一刻的滚动位置（读到即清零）。
 *
 * 调用方必须是「内容已经渲染出来」的时机 —— 内容没撑起来时写 `scrollTop`
 * 会被浏览器截到当前最大可滚距离（多半是 0），等于没恢复。
 */
export function takeReportScroll(): number {
  const y = pendingScroll
  pendingScroll = 0
  return y
}

/**
 * 本次启动是不是「从 PDF 那一页回来」。
 *
 * 目前只有一个用途：`DeviceReport` 的骨架**不用再等 280ms 才上屏**。
 * 正常从首页点进来，请求很快（45s 内还有缓存），那 280ms 的延迟是为了不闪
 * 一下灰条；但复原这一次用户是「从一个页面回来」，预期就该立刻看到东西。
 */
export function wasReportRestored(): boolean {
  return restored
}

/**
 * 这次复原是不是**刚刚**发生的（默认 10 秒内）。
 *
 * 唯一用途：`utils/pwa.ts` 在 `controllerchange` 时决定要不要自动换版。
 * 那条路径会在页面不可见时直接 `location.reload()`，而复原这一屏偏偏是
 * 「用户正从微信 / PDF 页切回来」的时刻 —— 真撞上就变成
 * 「加载页 → 报表 → 加载页 → 首页」：第二次重载时快照已经被第一次用掉了。
 * 现场把这种叫「重复加载页」，属于本模块要守住的硬指标，所以宁可不换版
 * （新 SW 已接管，下一次冷启动自然是新壳）。
 */
export function justRestored(withinMs = 10_000): boolean {
  return restored && restoredAt > 0 && Date.now() - restoredAt < withinMs
}
