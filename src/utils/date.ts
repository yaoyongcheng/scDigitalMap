/**
 * 日期工具
 *
 * 逐字搬运自 js/app.js（原版基线），仅补类型标注。
 * 已排除原版中的死代码：camDayLabel(1057)、calMaxMonth(1086)。
 */

/** 原 js/app.js:1032 */
export function startOfDay(d: Date | number): Date {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

/** 原 js/app.js:1038 */
export function sameDay(a: Date | number, b: Date | number): boolean {
  return startOfDay(a).getTime() === startOfDay(b).getTime()
}

/** 原 js/app.js:1042 */
export function addDays(d: Date | number, n: number): Date {
  const x = startOfDay(d)
  x.setDate(x.getDate() + n)
  return x
}

/** 原 js/app.js:1048 */
export function dayOffsetOf(d: Date | number): number {
  return Math.round((startOfDay(new Date()).getTime() - startOfDay(d).getTime()) / 86400000)
}

/** 原 js/app.js:1052 */
export function formatMD(d: Date | number): string {
  const x = startOfDay(d)
  return String(x.getMonth() + 1).padStart(2, '0') + '/' + String(x.getDate()).padStart(2, '0')
}

/** 原 js/app.js:1061 —— 今天 / 昨天 / MM/DD */
export function formatCamDate(d: Date | number): string {
  const off = dayOffsetOf(d)
  if (off === 0) return '今天'
  if (off === 1) return '昨天'
  return formatMD(d)
}

/** 原 js/app.js:684 —— 'YYYY-MM-DD' */
export function dateKey(d: Date | number): string {
  const x = startOfDay(d)
  return (
    x.getFullYear() +
    '-' +
    String(x.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(x.getDate()).padStart(2, '0')
  )
}

/**
 * 'YYYYMMDD' —— 无分隔符的紧凑日期，只给**文件名**用。
 *
 * 导出报表的 PDF 会带着这个日期段进微信（`塔机周报_20261124-20261130.pdf`）：
 * 好友在聊天里看到的是一行文件名，带 `-` 的 ISO 写法（`2026-11-24`）读起来
 * 断成好几截，紧凑写法一眼扫得过去。别拿它当展示文案用。
 */
export function dateCompact(d: Date | number): string {
  const x = startOfDay(d)
  return (
    x.getFullYear() +
    String(x.getMonth() + 1).padStart(2, '0') +
    String(x.getDate()).padStart(2, '0')
  )
}

/**
 * 原 js/app.js:678 —— 原型基准日（「今天」）。
 *
 * 偏离原版：原版硬编码 2026-10-08，而趋势图（alarmTrendModel）、监控抓拍
 * （camShotDate）、航拍（airDate）、日历「今天」高亮全部取 new Date()。
 * 结果是只有巡检历史这一条链路停在 2026-10：日历可选上界永远是 10-07、
 * 默认选中日永远标「昨天」，而真实系统日期早已走远 —— 用户看到的就是
 * 「历史预警的日期和实际日期对不上」。
 * 改为跟随系统当天，让全项目时间基准统一。
 */
export function protoToday(): Date {
  return startOfDay(new Date())
}

/** 原 js/app.js:694 */
export function inspCalMaxDay(): Date {
  return addDays(protoToday(), -1)
}

/** 原 js/app.js:1079 —— 可选月份下界：当前月往前 11 个月 */
export function calMinMonth(): Date {
  const d = startOfDay(new Date())
  d.setMonth(d.getMonth() - 11)
  d.setDate(1)
  return d
}

/** 原 js/app.js:1086 的等价内联逻辑（原 calMaxMonth 为死代码，此处按调用点原地保留用途） */
export function monthStart(d: Date | number): Date {
  const x = startOfDay(d)
  return startOfDay(new Date(x.getFullYear(), x.getMonth(), 1))
}

/**
 * 原 js/app.js:74-79 camStamp()
 * 监控画面时间戳，输出形如「2026-10-12 星期日 15:30:05 4G」。
 * 被三处消费：首页监控卡片、监控播放器、tick() 定时器。
 *
 * 2026-10 视觉改造·第五批：播放器已改用下面的 camStampBrief()，这里保留
 * 原格式是为了 1:1 对得上原版（同时也是 date.spec 的对照基准）。
 */
export function camStamp(): string {
  const d = new Date()
  const days = '日一二三四五六'
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 星期${days[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} 4G`
}

/**
 * 监控画面时间戳 · 精简版（2026-10 视觉改造·第五批）
 *
 * 播放器上只留「日期 + 时钟」。原格式里的「星期X」与「4G」是早期假设备外壳
 * 的残留（内置假状态栏早已移除），压在监控画面上像十年前的硬盘录像机 OSD，
 * 而且星期对盯画面的人没有信息量。格式化函数与 camStamp 同源，只是去掉噪音。
 */
export function camStampBrief(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
