<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

import BarChart from '@/components/ui/BarChart.vue'
import ReportPeriod from '@/components/ui/ReportPeriod.vue'
import Skel from '@/components/ui/Skel.vue'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import { craneSnOf } from '@/data/craneSn'
import { deviceSet } from '@/data/device'
import { useCraneReportStore } from '@/stores/craneReport'
import { useDeviceLedgerStore } from '@/stores/deviceLedger'
import { useShellStore } from '@/stores/shell'
import { camStampBrief, dateCompact } from '@/utils/date'
import { unitNo } from '@/utils/deviceLedger'
import {
  analyze,
  DASH,
  formatTons,
  minutesOf,
  peakHourText,
  percentText,
  type ReportSpan,
  type UnitStats,
} from '@/utils/craneReport'
import { reportPdfFile, type ReportDocData } from '@/utils/reportPdf'
import {
  downloadPdf,
  isIOS,
  isMobile,
  openWeChat,
  shareDiag,
  shareDiagText,
  sharePdf,
  type ShareDiag,
} from '@/utils/reportShare'
import { SKEL_DELAY, useSlowLoading } from '@/utils/slowLoading'
import {
  clearReportReturn,
  consumeRestoredLoad,
  markReportReturn,
  restoredPicked,
  takeReportScroll,
  wasReportRestored,
} from '@/utils/viewRestore'
import type { DeviceKind } from '@/types'
import type { ReportUnit } from '@/stores/craneReport'

/**
 * 作业报表（「智能塔机 → 作业报表」页签）
 *
 * ## 版式（2026-11-25 对齐标准版）
 *
 *   粒度 pill（周报 / 月报 —— 日报与「全场」聚合视角 2026-11-25 按现场要求去掉）
 *   周期芯片（本周/本月 + 选日期：周列表 / 月网格）
 *   机组切换（每台，默认第一台）
 *   数据统计（6 格）
 *   作业风险分析（高峰 / 夜间 / 超重三卡，**不带「分析建议」那段文字**）
 *   分布可视化（时段 / 载荷 / 时长三张柱状图）
 *   导出分享（= 当前报表的 A4 PDF，点一下直接交付，无中间页）
 *
 * 「机队对比」分台表 2026-11-25 按现场要求下线 —— 机组页签已经能逐台看，
 * 一屏里再摆一张五行表既挤又重复。
 *
 * ## 数据只有一条源
 *
 * 全部来自 `api/towerCrane.ts` 的 `getWorkCycleInfoHis`（V2 的
 * `CraneWorkCycleRequester`），没有第二套接口、没有占位数字：
 *   · 6 格里每一项都由工作循环明细算出（合计 / 均值 / 峰值）；
 *   · 三张分布图按每条循环的开始小时、最大吊重、时长分箱；
 *   · 夜间作业 = 22–5 时的循环数；超重 = 单次吊重 ≥ 额定 5t 的次数。
 *
 * 「平均载荷利用率」= 平均单次吊重 ÷ 额定 5t —— 与实时卡「当前负荷」
 * （`utils/craneLoad.ts`）同一条口径，可逐条核验，不是平台另算的字段。
 *
 * ## 机组切换的语义
 *
 * 一进页面就是第一台车（这台有数就是这台）。6 格、三卡、三张图都只算
 * 当前这一台；换台就看另一台的分布，不需要再滚到下面找表格。
 *
 * ## 导出分享 = A4 PDF
 *
 * 2026-11-30 现场改定：格式统一成 **PDF**（原来是一张 PNG 长图）。内容、配色、
 * 字号与页面一一对应，按 A4 竖向分页（段标题不落页底、卡片与柱图不跨页切、
 * 每页右下角带页码），绘制与分页见 `utils/reportPdf.ts`。
 *
 * ## 导出分享：点一下就走，没有中间页（2026-11-30 第五版）
 *
 *   作业报表 →「导出分享」→ ① https + Web Share：系统分享面板 → 微信 → 好友
 *                          ② 其余（含 http）：`a[download]` 落 PDF
 *                             → 那一页的底部 ⬆ → 微信
 *
 * 中间那层应用内「分享页」（逐页预览 + 发送/保存/返回）2026-11-30 现场要求**去掉**：
 * 它多一次点击、多一层返回，现场真正要的是 iOS 那一页文件预览（截图那种
 * 「完成 / 文件名 / PDF 文稿 / 底部 ⬆」），所以按钮回到「一键交付」。
 *
 *   ① `navigator.share({files})` 只在 **https** 下存在（Web Share 是安全上下文限定，
 *      http 页面里 iOS 直接不定义它）。它弹的是**操作系统的**面板，网页跳不过去，
 *      但面板里点微信 = 直接进微信发送页，PDF 已作为附件挂好；
 *   ② 其余情况一律 `a[download]` 落文件，带 `download="塔机周报_20261124-20261130.pdf"`。
 *      iOS 会打开 PDF 页，那一页底部的 ⬆ 才是系统分享面板 —— 微信在那里；
 *      「更多…」是「用其他应用打开」，微信**不在**那里（现场已经踩过一次）。
 *
 * ## 为什么 iOS 又改回 `a[download]`（2026-11-30 第十一轮）
 *
 * 第八轮为了让「完成 / 返回」不动本页，iOS 走的是 `window.open(blobUrl)` 开新标签页。
 * 现场随即反馈：从那一页 ⬆ 发到微信，文件名成了 **`Unknown.pdf`** ——
 * `blob:` 地址里**没有文件名**，WebKit 只能给个占位名；PDF 内部的 `/Title` 写得再对
 * 也不作数（系统面板读的是 URL 上的名字）。
 *
 * `a[download]` 的 `download="…"` 才会被 Safari 一路带到「存储到文件」与分享面板，
 * 微信收到的就是这个名字。代价：这一下会把**当前页**交给 PDF 阅读页，
 * 「完成 / 返回」回来是一次重新执行 —— 顺序固定为**启动页 → 作业报表**：
 * `utils/viewRestore.ts` 的快照在首帧之前铺好（零请求、同页签 / 机组 / 周期 /
 * 滚动位置都保留），`#boot` 淡出时下面已经是报表内容。
 *
 * 一句话：**http + iOS 上，「本页不被顶掉」与「文件名正确」只能选一个**。
 * 用户要的是发出去的文件名，所以选后者；要两者兼得只能上 https 走
 * `navigator.share`（`File.name` 就是文件名，且零导航）。
 *
 * ## 手势这件事决定了代码形状
 *
 * `share()` 必须落在点击那一瞬间，否则 iOS 判 NotAllowedError、面板不弹。所以文件
 * 一律**预生成**（`docKey` 变化后 600ms 排一次），点击时同步交付；真赶不上就现排，
 * 排完只走落文件（`deliver(file, fresh=false)`）—— 下载不需要手势。
 *
 * ## 返回 / 取消（2026-11-30 第十二轮口径）
 *
 * 「完成 / 返回」是 iOS PDF 那页的**系统控件**，网页拦不到、也改不了。两个按钮
 * 的作用一样：回到我们的地址 = 重新加载一次应用。所以期望的流程只能做成
 *
 *     启动页（图标 +「正在加载现场数据…」）→ 作业报表
 *
 * 且中间**不允许出现首页、第二张加载页、也不会退回更早的页**。保证它的是三条
 * （细节见 `utils/viewRestore.ts` 文件头）：快照在首帧之前铺好、`#boot` 只淡出
 * 一次、`justRestored()` 挡住 PWA 换版在这几秒里再刷一次。
 *
 * 系统面板取消只是不发送，什么都不改变；微信内置浏览器下载不下来，只给
 * 「右上角…→在浏览器中打开」一块说明。
 */
const props = defineProps<{ kind: DeviceKind }>()

const shell = useShellStore()
const ledger = useDeviceLedgerStore()
const report = useCraneReportStore()

const set = computed(() => deviceSet(props.kind))

/**
 * 机组 → 查询参数。
 *
 * sn 不由台账给（`:8084` 没有这个字段），走 V2 场景里登记的编号表；
 * 台号从设备名首段数字取（`2#楼-智能塔机2` → 2；展示名自带楼栋前缀不影响取号）。
 */
const units = computed<ReportUnit[]>(() =>
  set.value.units.map((u) => ({
    id: u.id,
    sn: craneSnOf(unitNo(u.name)),
  })),
)

/**
 * 台账可能比页签晚到（先点「作业报表」再等台账回来），所以盯住机组 id 集合：
 * 一到齐就按当前粒度查一次。`immediate` 负责首次进入页面。
 *
 * ## 两个守卫是 2026-11-26 补的（「点重试后多出塔机请求」）
 *
 * 原来 key 直接取 `units` 的 id 串，不看机种。而 `DevicePage` 是塔机/电梯共用
 * 的同一个实例，页面从塔机切到电梯时：`props.kind` 先变 → `units` 跟着变成
 * **电梯**的机组 → 而 `DeviceReport` 要到同一次 patch 才被卸载。watch 的 pre
 * 回调赶在卸载之前跑，于是拿电梯机组又去调 `report.load()` —— 只要 `craneSnOf`
 * 能从电梯楼栋号里解出编号，就是货真价实的一轮 `getWorkCycleInfoHis`。
 *
 * 现在：
 *   · key 里带机种 —— 非塔机恒为空串，`if (!key)` 直接不放行；
 *   · `alive` —— 卸载之后即使还有排队中的 flush，也不再发请求。
 *
 * 这两条一起，保证「电梯页做任何事（包括点重试）」都不会冒出塔机接口。
 */
let alive = true
onBeforeUnmount(() => {
  alive = false
})

const reportKey = computed(() =>
  props.kind === 'crane' ? units.value.map((u) => u.id).join(',') : '',
)

watch(
  reportKey,
  (key) => {
    if (!alive || !key) return
    /*
     * 复原这一次不打请求（2026-11-30 第八轮）。
     *
     * 页面被系统回收后重载回来，`craneReport.seed()` 已经把导出那一刻的
     * 汇总与明细摆回 store 了 —— 再调一次 `load()` 就是现场说的「回来又拉
     * 了一遍、还闪了个骨架」。快照只挡首屏这一次，换周期 / 换机组 / 点重试
     * 照常取数（见 `consumeRestoredLoad`）。
     */
    if (consumeRestoredLoad(key)) return
    void report.load(units.value, report.span, report.anchor)
  },
  { immediate: true },
)

/** 机组 + 各自结果（报表状态与台账顺序对齐，缺数的机组也要占一行） */
interface Row {
  id: string
  name: string
  stats: UnitStats | null
}

const rows = computed<Row[]>(() =>
  set.value.units.map((u) => ({
    id: u.id,
    name: u.name,
    stats: report.rows.find((r) => r.id === u.id)?.stats ?? null,
  })),
)

/** 有没有任何一台取到数（0 吊次算取到；null 才是没取到） */
const hasData = computed(() => rows.value.some((r) => r.stats !== null))

/* ---------------- 机组切换 ---------------- */

/**
 * 页签文案：`2#楼-智能塔机2` → `2#楼-塔机2`。
 *
 * 现场按「几号楼 + 几号塔机」叫设备，页签位置只放得下这个长度；
 * 台账与设备卡仍用完整名（`2#楼-智能塔机2`），这里只做展示层缩写，
 * 与 `utils/deviceLedger.ts::DISPLAY_NAMES` 是同一层的文案处理。
 */
function tabLabel(name: string): string {
  return name.replace('智能塔机', '塔机')
}

/**
 * 当前选中的机组。
 *
 * 初值读复原快照：整页重载回来后，用户看的就是导出时那一台，
 * 不能让他回来先看到「第一台」再去点一次（快照里没有 / 那台已不在台账里时，
 * 下面的 watch 会把它纠正到第一台）。
 */
const picked = ref<string>(restoredPicked())

const devices = computed(() =>
  set.value.units.map((u) => ({ id: u.id, name: tabLabel(u.name) })),
)

/** 默认第一台；台账刷新后选中的那台不在了就落到新的第一台（不留空页签） */
watch(
  () => (props.kind === 'crane' ? units.value.map((u) => u.id).join(',') : ''),
  () => {
    // 切到电梯的那一帧 key 会变空，此时 units 已是别家的机组 —— 不能拿它覆盖选中态
    if (props.kind !== 'crane') return
    if (!units.value.some((u) => u.id === picked.value)) picked.value = units.value[0]?.id ?? ''
  },
  { immediate: true },
)

const pickedName = computed(() => set.value.units.find((u) => u.id === picked.value)?.name ?? '')

/** 当前机组的原始明细 */
const focusCycles = computed(() => report.series.find((s) => s.id === picked.value)?.cycles ?? [])

const analysis = computed(() => analyze(focusCycles.value))

/** 当前机组的汇总（不再有「全场相加」这一档） */
const stats = computed<UnitStats | null>(
  () => rows.value.find((r) => r.id === picked.value)?.stats ?? null,
)

/**
 * 选中单台、而这台没取到数（无编号 / 请求失败）。
 *
 * 这时 6 格全是「—」，但风险卡与分布图如果不拦，会显示「本期无吊次 0次」
 * —— 那是「确实没吊」的结论，与「没取到」完全是两件事。整块换成一句说明。
 */
const focusEmpty = computed(() => stats.value === null)

/**
 * 报表区块还处在「不知道有没有数据」的阶段 —— 骨架的条件。
 *
 * ## 为什么要把 `idle` 也算进来（2026-11-30）
 *
 * `report.state` 与 `ledger.state` 的初值都是 `'idle'`。首帧时台账还没回来、
 * `units` 为空 → `hasData` 为假、`state` 又不是 `'loading'` → 模板落到
 * 「暂无作业报表数据」空态。随后台账到达、请求发出、数据回来，这块再依次换成
 * 骨架、换成内容。三次都是我们自己的状态切换，用户看到的就是
 * 「一片空白 → 闪一下 → 内容」。
 *
 * `'idle'` 的真实含义是「还没开始查」，不是「查过没有」。它必须与 `'loading'`
 * 同等对待：先把位置占住，结论只在 **ready / empty / error** 之后才下。
 *
 * 两条边界：
 *   · 台账 `error` 不算待定 —— 接口就是不通，该显示错误空态（并给重试）；
 *   · 台账 `ok` 而 `units` 仍为空 —— 确实没有机组，请求不会发，一直挂骨架
 *     就是假死，同样落空态。
 */
const pendingReport = computed(() => {
  if (!set.value.units.length) return ledger.state === 'idle' || ledger.state === 'loading'
  if (hasData.value) return false
  return report.state === 'idle' || report.state === 'loading'
})

/**
 * 慢请求才显灰条：快请求闪一下反而更吵。
 *
 * 但「从 PDF 预览页复原」这一次例外 —— 整页重载后 store 是空的，必然要重新
 * 拉一遍，那 280ms 的透明等待就是现场说的「中间空了一下」。跳过延迟，直接
 * 让骨架站住位置（见 `wasReportRestored`）。
 */
const showSkel = useSlowLoading(
  () => pendingReport.value,
  wasReportRestored() ? 0 : SKEL_DELAY,
  // 复原那一次首帧就把灰条摆出来：不等 280ms，也不再让骨架先透明一帧
  wasReportRestored(),
)

/**
 * 复原这一次：内容一到位就把滚动位置摆回导出时那一屏（只做一次）。
 *
 * 现场点「导出分享」时人基本都滚到报表下半部分了；整页重载会把 `#subBody`
 * 的 `scrollTop` 归零，回来时看到的是一下子被拽回顶部 —— 这也是「跳」。
 *
 * 时机必须等 `pendingReport` 变假：骨架阶段容器没那么高，这时写 `scrollTop`
 * 会被浏览器截到当前最大可滚距离（多半是 0），等于没恢复。`flush: 'post'`
 * 保证 DOM 已经换成真实内容、高度已定。内容比原来短时（这台机组本期没数）
 * 浏览器自己会截到最大值，不会写坏。
 *
 * 只做一次：之后切机组 / 换周期都是用户自己的操作，不该被几百毫秒前的记忆拽走。
 */
let scrollRestored = false
function restoreScrollOnce(): void {
  if (scrollRestored) return
  scrollRestored = true
  const y = takeReportScroll()
  if (!y) return
  const el = document.getElementById('subBody')
  if (el) el.scrollTop = y
}

watch(
  pendingReport,
  (on) => {
    if (!on) restoreScrollOnce()
  },
  { flush: 'post' },
)

// 首屏就没有骨架的情况（数据已在 store 里）：挂载后再补一次
onMounted(() => {
  if (!pendingReport.value) restoreScrollOnce()
})

/* ---------------- 数据统计（6 格） ---------------- */

const kpis = computed(() => {
  const s = stats.value
  const a = analysis.value
  const tons = (v: number | null): { n: string; u: string } =>
    v === null ? { n: DASH, u: '' } : { n: v.toFixed(2), u: 't' }
  const weight = tons(s?.weight ?? null)
  const peak = tons(s?.maxWeight ?? null)
  const avg = tons(a.avgWeight)
  return [
    { label: '累计吊次', n: s ? String(s.trips) : DASH, u: s ? '次' : '' },
    { label: '累计吊重', ...weight },
    { label: '峰值载荷', ...peak },
    { label: '平均载荷', ...avg },
    { label: '平均作业时长', n: minutesOf(a.avgDurSec), u: a.avgDurSec === null ? '' : '分' },
    { label: '平均载荷利用率', n: a.utilPct === null ? DASH : a.utilPct.toFixed(1), u: a.utilPct === null ? '' : '%' },
  ]
})

/* ---------------- 作业风险分析（三卡，无「分析建议」） ---------------- */

const risks = computed(() => {
  const a = analysis.value
  const peak = peakHourText(a.peakHours)
  const maxTon = formatTons(a.overMax)
  return [
    {
      key: 'peak',
      tone: 'is-peak',
      icon: 'report-peak' as const,
      label: '作业高峰时段',
      text: peak ? `${peak} 共 ${a.peakCount} 次` : '本期无吊次',
      value: `${a.peakCount}次`,
      alert: false,
    },
    {
      key: 'night',
      tone: 'is-night',
      icon: 'report-night' as const,
      label: '夜间作业',
      text: `22–5时 ${a.night}次占 ${percentText(a.nightPct)}`,
      value: `${a.night}次`,
      alert: false,
    },
    {
      key: 'over',
      tone: 'is-over',
      icon: 'report-over' as const,
      label: '超重情况',
      text: a.over ? `超过额定 5t，最高 ${maxTon}` : `未超过额定 5t，最大 ${maxTon}`,
      value: `${a.over}次`,
      alert: a.over > 0,
    },
  ]
})

/* ---------------- 分布可视化（三图） ---------------- */

/**
 * 长图是静态图片，「（点击图表查看详情）」在图上没有任何可点的东西 ——
 * 导出时把这句后缀剥掉，页面上的文案保持原样。
 */
const NOTE_HINT = '（点击图表查看详情）'

/**
 * 标题与说明（2026-11-25 现场定稿，一字不改）：
 *   吊次时段分布 / 按吊次起始时间分时统计，单位：小时（点击图表查看详情）
 *   吊重区间分布 / 按单次吊重分段统计，单位：吨（点击图表查看详情）
 *   作业时长分布 / 按单次作业时长分段统计，单位：分钟（点击图表查看详情）
 *
 * `unit` 不进文案，只用于点柱读数标签（`5 时` / `3.5 t` / `12 分`），
 * 所以说明里写「小时 / 吨 / 分钟」、tip 里仍是简写，两处并不冲突。
 */
const charts = computed(() => {
  const a = analysis.value
  return [
    {
      key: 'hours',
      title: '吊次时段分布',
      note: '按吊次起始时间分时统计，单位：小时（点击图表查看详情）',
      unit: '时',
      bins: a.hours,
      tone: 'blue' as const,
    },
    {
      key: 'loads',
      title: '吊重区间分布',
      note: '按单次吊重分段统计，单位：吨（点击图表查看详情）',
      unit: 't',
      bins: a.loads,
      tone: 'warn' as const,
    },
    {
      key: 'durs',
      title: '作业时长分布',
      note: '按单次作业时长分段统计，单位：分钟（点击图表查看详情）',
      unit: '分',
      bins: a.durs,
      tone: 'ok' as const,
    },
  ]
})

const kindName = computed(() => ({ day: '日报', week: '周报', month: '月报' })[report.span])

/* ---------------- 交互 ---------------- */

function pick(next: ReportSpan): void {
  if (next === report.span && report.state !== 'empty') return
  if (!units.value.length) return
  void report.load(units.value, next, report.anchor)
}

/** 选日期（周期锚点）：日报是某天、周报是某周的周一、月报是某月 1 号 */
function onPickPeriod(d: Date): void {
  if (!units.value.length) return
  void report.load(units.value, report.span, d)
}

/* ---------------- 导出分享 = A4 PDF ---------------- */

/**
 * 文件名：`塔机周报_20261124-20261130`（`电梯` / 月报同理）。
 *
 * 这个名字会一路走到聊天窗口里 —— `File.name` 是微信看到的唯一标识，
 * 落盘、分享面板、好友收到的那条消息全都用它。所以：
 *   · 不用 `~` / 空格 / 括号：微信、文件 App、各安卓文件管理器对它们的处理
 *     各不相同（有的转义、有的截断），一行文件名读起来也碎；
 *   · 日期用紧凑写法（见 `dateCompact`）而不是 `2026-11-24`：三段连字符会把
 *     一个文件名切得像三个数字；
 *   · 机种 + 周期 + 日期段，顺序与人说话的语序一致，缩略时先丢日期也仍可读。
 *
 * 页面上的标题不跟着改（`docData.title` 仍是「塔机周报」）—— 那是给人看的，
 * 文件名是给系统与聊天列表看的。
 */
const docName = computed(
  () => `${set.value.noun}${kindName.value}_${dateCompact(report.range.start)}-${dateCompact(report.range.end)}`,
)

const docData = computed<ReportDocData>(() => ({
  title: `${set.value.noun}${kindName.value}`,
  range: report.range.text,
  scope: pickedName.value,
  kpis: kpis.value.map((k) => ({ label: k.label, value: k.u ? `${k.n}${k.u}` : k.n })),
  risks: risks.value.map((r) => ({ label: r.label, text: r.text, value: r.value, alert: r.alert })),
  charts: charts.value.map((c) => ({
    title: c.title,
    note: c.note.replace(NOTE_HINT, ''),
    bins: c.bins,
    tone: c.tone,
  })),
  // 这台机组没数据时，PDF 跟页面一样只写一句说明，不导三张全是「—」的卡
  emptyRisk: focusEmpty.value ? '这台机组未取到工作循环数据，本次无法分析' : undefined,
  emptyChart: focusEmpty.value ? '这台机组未取到工作循环数据，暂无分布' : undefined,
  stamp: `生成时间 ${camStampBrief()}`,
}))

/** 指纹：数据真变了才重画（computed 的引用每次都是新对象，不能直接 watch） */
const docKey = computed(() => JSON.stringify(docData.value))

/** 排好的一份报表 PDF。数据一变就整体作废 —— 旧数字不能发出去。 */
const readyPdf = shallowRef<File | null>(null)

/**
 * 三个阶段（也是按钮的三种样子）：
 *   idle      可点
 *   preparing 正在排 PDF（数据刚到 / 预生成还没落地时点的那一下）
 *   sharing   系统面板已弹出，等用户选微信 / 文件 / 取消
 */
const phase = ref<'idle' | 'preparing' | 'sharing'>('idle')
const busy = computed(() => phase.value !== 'idle')
const busyText = computed(() => (phase.value === 'sharing' ? '正在分享…' : '正在生成 PDF…'))

/**
 * 导出结果条。
 *
 * **不是中间页**：它是报表底部的一小块说明，讲「文件去哪了、下一步怎么发到微信」。
 * 只有三种时候出现 —— 微信内置浏览器（下载不下来，只能给引导）、
 * 落盘之后的去向提示（含文件名，方便到「文件」里找）、系统面板被拒绝后的退路。
 */
const tip = ref<{
  title: string
  lines: string[]
  wechat: boolean
  diag?: string
} | null>(null)

let docSeq = 0
let docTimer = 0
/**
 * 上一次交付结束的时刻。`busy` 只护住「正在生成 / 面板开着」这两段；
 * 下载路径是瞬时的，双击会连落两个同名文件（`xx(1).pdf`），所以再压一道 600ms。
 */
let lastDone = 0

/**
 * 预生成 PDF。
 *
 * 不预生成也能导出（点按钮时现排），但 iOS 上 `canvas.toBlob` 与逐页 JPEG
 * 编码跨了好几个 task —— 点下去再排，那一下的用户手势就过期了，系统面板弹不出来。
 * 数据一变就延迟 600ms 排一次（多页比长图慢一点），既不打断切页签，又能在
 * 用户看完数据点导出时手里已经有文件。
 */
watch(
  docKey,
  () => {
    docSeq += 1
    const key = docSeq
    readyPdf.value = null
    // 数据变了，上一份 PDF 不能再让用户发出去 —— 那会把旧数字传给对方
    tip.value = null
    window.clearTimeout(docTimer)
    if (!hasData.value) return
    docTimer = window.setTimeout(() => {
      void reportPdfFile(docData.value, docName.value)
        .then((f) => {
          if (key === docSeq) readyPdf.value = f
        })
        .catch(() => {
          // 画布不可用（老 WebView / 内存不足）：点导出时再试一次，失败会提示
        })
    }, 600)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  docSeq += 1
  window.clearTimeout(docTimer)
  // 已经离开报表页（切到「设备实时状态」/ 退到别的页）：复原标记不再有意义
  clearReportReturn()
})

/**
 * 点「导出分享」→ **直接交付**，没有中间页。
 *
 * 文件已预生成 → 就在这一下手势里交付（能弹系统面板就弹，否则落文件）；
 * 还没排好 → 现排一次再交付（那时手势已过期，只走落文件，见 `deliver` 的 `fresh`）。
 */
function onShare(): void {
  if (busy.value || !hasData.value) return
  if (Date.now() - lastDone < 600) return
  tip.value = null
  /*
   * 先记一笔「现在这一屏长什么样」（见 `utils/viewRestore.ts`）。
   *
   * 交付走 `a[download]`（为了文件名正确），iOS 上它会把当前页交给 PDF 阅读页。
   * 用户点「完成」或「返回」回来，是一次重新执行：先看到启动页（`#boot`：
   * 图标 + 「正在加载现场数据…」），加载完**直接是这一屏** —— 同一个 tab、同一台
   * 设备、同一个页签、同一台机组、同一个周期、同一份数字、同一个滚动位置，
   * **一条请求都不发**。中间没有首页、没有第二张加载页、也不退回更早的页。
   */
  markReportReturn(shell.activeTab, props.kind, {
    view: 'report',
    units: set.value.units,
    picked: picked.value,
    span: report.span,
    anchor: report.anchor.getTime(),
    rows: report.rows,
    series: report.series,
  })
  const file = readyPdf.value
  if (file) {
    deliver(file)
    return
  }
  void prepareThenDeliver()
}

/** 还没排好就现排一次（生成失败才报错，不静默） */
async function prepareThenDeliver(): Promise<void> {
  phase.value = 'preparing'
  const key = docSeq
  try {
    const file = await reportPdfFile(docData.value, docName.value)
    if (key === docSeq) readyPdf.value = file
    phase.value = 'idle'
    deliver(file, false)
  } catch {
    phase.value = 'idle'
    shell.showToast('PDF 生成失败，请重试', 'error')
  }
}

/**
 * 交付：能弹系统分享面板就直接弹（https + Web Share 文件），否则落 PDF 文件。
 * 两条路都**不经过任何页面**。
 *
 * `fresh` = 这次调用是否紧跟在用户点击里：
 *   true   点下去那一刻手里已经有文件 → 在第一个 await 之前调 `share()`，手势有效；
 *   false  现排完才进来（await 跨了好几个 task）→ 手势已经过期，弹面板必被判
 *          NotAllowedError，所以直接落文件 —— 下载不需要手势。
 */
function deliver(file: File, fresh = true): void {
  const d = shareDiag(file)

  // 微信内置浏览器：webview 既没有文件分享，也不吃 a[download]（iOS），
  // 只能请用户换到系统浏览器再来一次
  if (d.inWeChat) {
    tip.value = {
      title: '微信内不能直接导出',
      lines: ['点右上角「…」→「在浏览器中打开」，再点「导出分享」就能保存这份 PDF。'],
      wechat: false,
      diag: shareDiagText(d),
    }
    shell.showToast('请先在浏览器中打开', 'warn', 2600)
    return
  }

  if (fresh && d.block === 'ok') {
    phase.value = 'sharing'
    void sharePdf(file, docName.value).then((out) => {
      phase.value = 'idle'
      if (out === 'shared') {
        lastDone = Date.now()
        // 不说「已保存」：用户选的是微信，文件根本没落盘
        shell.showToast('PDF 已发出，好友可直接打开', 'success')
        return
      }
      if (out === 'cancel') {
        lastDone = Date.now()
        shell.showToast('已取消分享')
        return
      }
      // failed（丢手势 / 系统拒绝）与 unsupported（能力中途变了）都改走落文件
      savePdf(file, d)
    })
    return
  }

  savePdf(file, d)
}

/**
 * 交付文件本体 —— `a[download]`，**文件名由它带出去**。
 *
 * iOS 从 `window.open(blob)` 改回这条路的原因写在 `utils/reportShare.ts::downloadPdf`：
 * `blob:` 地址里没有名字，分享到微信就成了 `Unknown.pdf`；只有 `download="…"`
 * 才会被 Safari 带去「存储到文件」与系统分享面板。
 *
 * 代价是这次会把当前页交给 PDF 阅读页，点「完成 / 返回」回来是重新执行 ——
 * 顺序固定为「启动页 → 作业报表」：`utils/viewRestore.ts` 的快照在首帧之前
 * 铺好（零请求、同页签 / 机组 / 周期 / 滚动），`#boot` 淡出时下面已经是报表。
 */
function savePdf(file: File, known?: ShareDiag): void {
  const d = known ?? shareDiag(file)
  lastDone = Date.now()
  downloadPdf(file, docName.value)
  const ios = isIOS()

  tip.value = {
    title: 'PDF 已保存',
    lines: ios
      ? [
          `文件名：${docName.value}.pdf。`,
          '在打开的 PDF 页点底部 ⬆ 分享 → 微信，它就是附件名（「更多…」里没有微信）。',
        ]
      : isMobile()
        ? ['到「文件 → 下载」里取这份 PDF；也可以走微信任意聊天 →「+」→「文件」选中发送。']
        : ['已存到下载目录，在微信里把它当文件发给好友即可。'],
    // iOS 的文件页自带分享（⬆），不必再给一个只会跳到微信首页的按钮
    wechat: isMobile() && !ios,
    diag: shareDiagText(d),
  }
  shell.showToast('PDF 已保存到本机', 'success')
}

/** 「打开微信」：只移动端给；1.8s 没切走就判没装 */
async function onOpenWeChat(): Promise<void> {
  const r = await openWeChat()
  if (r === 'missing') shell.showToast('未检测到微信，请先安装或改用系统分享', 'error', 2400)
}

</script>

<template>
  <!--
    台账 / 工作循环同步中：按报表的真实结构铺灰条（6 格 KPI + 风险卡 + 图表），
    结果到手后再决定出报表还是出下面的空态。

    判据是 `pendingReport`（含 `idle`）而不是「正在 loading」—— 首帧还没开始查
    时也得先占住这块位置，否则会先闪一下「暂无数据」再换成骨架再换成内容。
    图表占位不是装饰：SVG 图按 340×168 的宽高比撑高，缺了它内容到位时整块会
    往上/往下顶一次。
  -->
  <section
    v-if="pendingReport"
    class="dev-block skel-fade"
    :class="{ 'is-on': showSkel }"
    aria-busy="true"
  >
    <span class="sr-only" role="status">正在加载{{ set.noun }}作业报表</span>
    <div aria-hidden="true">
      <!--
        顶部控件区（粒度 / 周期 / 机组）也要占位。
        只铺 KPI 的话，真实内容一出现会在上方插进一整块控件，把用户正在看的
        位置整体推下去 —— 那不是「数据到了」，是「页面跳了」。
      -->
      <div class="report-skel-hd">
        <Skel w="104px" h="30px" r="var(--r-pill)" />
        <Skel w="100%" h="56px" r="var(--r-10)" />
        <Skel w="150px" h="10px" />
        <Skel w="100%" h="34px" r="var(--r-10)" />
      </div>

      <div class="report-skel-part"><Skel w="64px" h="12px" /></div>
      <div class="report-kpis is-six">
        <div v-for="i in 6" :key="i" class="report-kpi">
          <Skel w="44px" h="10px" />
          <Skel w="52px" h="18px" r="var(--r-4)" />
        </div>
      </div>

      <div class="report-skel-part"><Skel w="88px" h="12px" /></div>
      <div class="report-analysis">
        <div v-for="i in 3" :key="i" class="report-insight">
          <Skel w="36px" h="36px" r="var(--r-10)" />
          <div>
            <Skel w="96px" h="13px" />
            <Skel class="skel-mt-sm" w="150px" h="13px" />
          </div>
        </div>
      </div>

      <!-- 真实报表固定两张图（吊次时段 / 吊重区间），占位也铺两张 -->
      <div class="report-skel-part"><Skel w="88px" h="12px" /></div>
      <div v-for="i in 2" :key="`c${i}`" class="report-chart-skel">
        <Skel w="100%" h="100%" r="var(--r-8)" />
      </div>
    </div>
  </section>

  <!-- 塔机一台车都没取到（接口不通 / 全部无编号）→ 明确空态 -->
  <section v-else-if="!hasData" class="dev-block">
    <div class="data-empty" data-empty="device-report">
      <p>暂无作业报表数据</p>
      <p class="data-empty-sub">未取到塔机工作循环数据：需要塔机平台接口可达，且设备有平台编号。</p>
    </div>
  </section>

  <section v-else class="dev-block fill-in crane-report">
    <!-- 粒度 -->
    <div class="uav-tabs report-span">
      <button type="button" :class="{ on: report.span === 'week' }" :aria-pressed="report.span === 'week'" @click="pick('week')">周报</button>
      <button type="button" :class="{ on: report.span === 'month' }" :aria-pressed="report.span === 'month'" @click="pick('month')">月报</button>
    </div>

    <!-- 周期：预设 + 选日期（月历 / 周列表 / 月网格） -->
    <ReportPeriod :span="report.span" :anchor="report.anchor" @pick="onPickPeriod" />
    <p class="report-period-range">{{ report.range.text }}</p>

    <!-- 机组切换：每台（默认第一台） -->
    <div class="report-devs" role="tablist" aria-label="机组">
      <button
        v-for="d in devices"
        :key="d.id"
        class="report-dev"
        :class="{ on: picked === d.id }"
        type="button"
        role="tab"
        :aria-selected="picked === d.id"
        @click="picked = d.id"
      >
        <SvgIcon name="dev-crane" />
        <span>{{ d.name }}</span>
      </button>
    </div>

    <h3 class="report-part is-stat">数据统计</h3>
    <div class="report-kpis is-six">
      <div v-for="k in kpis" :key="k.label" class="report-kpi">
        <span>{{ k.label }}</span>
        <b :class="{ 'is-dash': k.n === DASH }">{{ k.n }}<em v-if="k.u">{{ k.u }}</em></b>
      </div>
    </div>

    <h3 class="report-part is-risk">作业风险分析</h3>
    <p v-if="focusEmpty" class="report-none">这台机组未取到工作循环数据，本次无法分析</p>
    <section v-else class="report-analysis">
      <article v-for="r in risks" :key="r.key" class="report-insight" :class="[r.tone, { 'is-alert': r.alert }]">
        <i :class="[r.tone, { 'is-alert': r.alert }]"><SvgIcon :name="r.icon" /></i>
        <div>
          <strong>{{ r.label }}</strong>
          <p>{{ r.text }}</p>
        </div>
        <b>{{ r.value }}</b>
      </article>
    </section>

    <h3 class="report-part is-chart">分布可视化</h3>
    <p v-if="focusEmpty" class="report-none">这台机组未取到工作循环数据，暂无分布</p>
    <template v-else>
      <div v-for="c in charts" :key="c.key" class="crane-chart">
        <div class="crane-chart-hd"><span>{{ c.title }}</span></div>
        <p class="report-chart-note">{{ c.note }}</p>
        <BarChart :bins="c.bins" :tone="c.tone" :unit="c.unit" />
      </div>
    </template>

    <!--
      「导出分享」悬浮条（2026-11-25 现场要求）：贴在视口底部常驻。
      报表三张图一长，滚到下面就看不到按钮了 —— 现在它脱离文档流浮在底部，
      按钮自身（44 高 / 圆角 / 蓝底 / 文案 / busy 态 / disabled 态）一个字没改，
      只是被这条底栏托住。底部占位加在 `.crane-report` 的 padding-bottom 上，
      滚到底时最后一张图（以及微信里的降级大图）不会被压住。
    -->
    <div class="report-share-bar">
      <button
        class="report-share"
        type="button"
        :disabled="busy"
        :aria-busy="busy"
        @click="onShare"
      >
        {{ busy ? busyText : '导出分享' }}
      </button>
    </div>

    <!--
      导出结果条：**不是中间页**，只是报表底部的一小块说明。
      三种时候出现 —— 微信内置浏览器（下载不下来，只能给引导）、落盘后的去向
      （iOS 会弹系统文件页，那一页底部 ⬆ 才是微信）、系统面板被拒后的退路。
    -->
    <div v-if="tip" class="report-tip" role="status">
      <b>{{ tip.title }}</b>
      <p v-for="(line, i) in tip.lines" :key="i">{{ line }}</p>
      <button v-if="tip.wechat" class="report-tip-btn" type="button" @click="onOpenWeChat">打开微信</button>
      <p v-if="tip.diag" class="report-tip-diag">{{ tip.diag }}</p>
    </div>
  </section>
</template>
