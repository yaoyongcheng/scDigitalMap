/**
 * 项目名称展示归一（2026-12-21）
 *
 * 平台已更名为「石船安置房项目」，但历史接口数据（账号展示名、航线任务名、
 * 项目名、塔机设备名等）里仍可能带着旧称「向阳村」。这里统一在**展示层**
 * 把旧称换成新称，内部匹配仍按服务端原值进行 —— 见 {@link siteCanon}。
 *
 * 不能直接改接口常量与匹配表：keehang / 业务平台返回的任务名、项目名还是
 * 旧称，改了会导致航线匹配、照片归类全部落空。所以：
 *   · 展示给用户看：`siteText()`，旧称 → 新称；
 *   · 做比较 / 查表：`siteCanon()`，新旧两种写法都归到旧称再比。
 */

/** 界面上显示的项目名 */
export const SITE_NAME = '石船安置房'

/** 服务端历史数据里的旧称（只用于兼容匹配，不展示） */
const LEGACY_SITE_NAME = '向阳村'

/** 展示用：把任意文案里的旧称统一显示为「石船安置房」 */
export function siteText(text: string | null | undefined): string {
  return String(text ?? '').replaceAll(LEGACY_SITE_NAME, SITE_NAME)
}

/**
 * 匹配用：把新旧两种写法归一到服务端历史口径（旧称）。
 *
 * 这样无论服务端返回「向阳村-全景」还是已经改成「石船安置房-全景」，
 * 与常量（旧称）的精确比较都能命中。
 */
export function siteCanon(text: string | null | undefined): string {
  return String(text ?? '').replaceAll(SITE_NAME, LEGACY_SITE_NAME)
}
