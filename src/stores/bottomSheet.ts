import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'

import { useShellStore } from './shell'
import type { DeviceKind } from '@/types'
import { useSubpageStore } from './subpage'

/**
 * 底部弹层（2026-10 版本同步 · 第一批）
 *
 * 原版用一个 `#peoplePop` 容器承载了六种内容：人员分布下钻、设备明细、
 * 巡检大图、无人机航线、塔机/电梯的历史日历、今日任务。它只有一层
 * （openSheet 直接覆写 innerHTML），**不支持嵌套** —— 打开新的就把旧的顶掉。
 * 这里保持同样的约束：状态是一个「当前弹层」而不是栈。
 *
 * 为什么不按原版直接塞 HTML：
 *   项目已全面去 innerHTML（见 data/icons.ts 的重构说明），内容必须是组件；
 *   而内容是六种互不相干的结构，用 v-if 链会越写越长。改为
 *   「kind + id → SheetHost 里的一张映射表」，新增一种内容只加一行。
 *
 * 与其它覆盖层的互斥写在 store 里（本项目约定，组件不重复实现）：
 *   · 切 tab          —— 弹层属于当前页面上下文
 *   · 子页关闭        —— 同上（设备明细是在子页里打开的）
 *   · 进全屏地图      —— 地图是独占的横屏层
 * 监控 / 航拍 / 隐患三个全屏层目前不会从弹层里打开，故暂不接入；
 * 等第四批的设备页接上「从弹层跳监控」时再补，避免现在写一条走不到的守卫。
 */

/**
 * 弹层内容类型
 *
 *   patrol          巡检大图（首页智巡）
 *   people-dist     人员分布（首页「人员管理 → 人员分布」点分类卡片）
 *   device-info     设备信息（塔机/电梯详情页）
 *   device-history  历史数据（同上）
 *   uav-today       今日任务（无人机页）
 *   uav-route       选择航线（无人机页）
 *   map-pins        地图点位的预警清单（同一点位压着多条时，点标记弹出）
 *
 * `map-pins` 自 2026-12-01 起**没有生产入口**：首页背景与全屏地图都不再撒点，
 * 这个清单就没有「点标记打开」的来路了。类型、视图与弹层组件一律保留
 * （`SheetHost` 仍有分支、单测未覆盖它），恢复打点业务时直接复用即可。
 */
export type SheetKind =
  | 'patrol'
  | 'people-dist'
  | 'device-info'
  | 'device-history'
  | 'uav-today'
  | 'uav-route'
  | 'map-pins'

export interface SheetView {
  kind: SheetKind
  /** 内容主键，语义由 kind 决定（patrol 是照片 id，device-* 是机组 id） */
  id: string
  /** device-info / device-history 用：塔机还是电梯 */
  device?: DeviceKind
  /**
   * device-info 用：电梯轿厢 sn。
   *
   * 电梯的**档案**按楼登记（台账 2 行），**实时数据**按轿厢上报（4 个 sn）——
   * 打开「智能电梯1-1」的弹层时 `id` 仍是那栋楼的台账主键（取档案类字段），
   * 读数则必须按这个 sn 取，否则 1-1 会显示 1-2 的楼层。
   */
  sn?: string
  /**
   * map-pins 用：该点位下的预警（逐条带来源）。
   *
   * 同一点位可能同时压着视频报警与无人机工单，两者详情页与返回目标不同，
   * 所以来源必须逐条存；`id` 只用来查 store，不能用 id 前缀猜来源
   * （无人机工单是 uuid，历史夹具的报警 id 也不带 `va-`）。
   */
  items?: { id: string; from: 'alarm' | 'drone' }[]
  /** map-pins 用：清单上方的一句说明（如「这些预警没有可用的点位信息」） */
  note?: string
}

export const useBottomSheetStore = defineStore('bottomSheet', () => {
  const view = ref<SheetView | null>(null)

  const isOpen = computed(() => view.value !== null)
  const kind = computed<SheetKind | null>(() => view.value?.kind ?? null)
  const id = computed(() => view.value?.id ?? '')

  /** 打开「巡检大图」（原 openPatrolPhoto，app.js:623-641） */
  function openPatrol(photoId: string): void {
    view.value = { kind: 'patrol', id: photoId }
  }

  /**
   * 打开「人员分布」（原 #peoplePop 的人员下钻）
   *
   * `scene` 是场景名（场布图 / 2#住宅楼 / 地下室），与 `overview.scenes` 的
   * `name` 一一对应。弹层内容自己按名字回查 units —— 状态里只放一个字符串，
   * 数据刷新后弹层跟着变，不会停在打开那一刻的旧快照上。
   */
  function openPeopleDist(scene: string): void {
    view.value = { kind: 'people-dist', id: scene }
  }

  /**
   * 打开「设备信息」（原 openCraneInfo / openLiftInfo）
   *
   * `sn` 只有电梯用（按轿厢出卡，实时数据按轿厢上报）；塔机传不传都一样。
   */
  function openDeviceInfo(device: DeviceKind, unitId: string, sn?: string): void {
    view.value = { kind: 'device-info', id: unitId, device, sn }
  }

  /** 打开「历史数据」（原 openCraneHistory / openLiftHistory） */
  function openDeviceHistory(device: DeviceKind, unitId: string): void {
    view.value = { kind: 'device-history', id: unitId, device }
  }

  /** 打开「今日任务」（原 openUavToday） */
  function openUavToday(): void {
    view.value = { kind: 'uav-today', id: '' }
  }

  /** 打开「选择航线」（原 openUavDispatch） */
  function openUavRoute(): void {
    view.value = { kind: 'uav-route', id: '' }
  }

  /**
   * 打开地图点位的预警清单。
   *
   * 只在「同一点位压着 ≥2 条」时用：地图上先聚成一个带条数的点，点开这里
   * 再逐条选。标题用点位名（材料堆场 / 安全讲台），没有点位名时退到类别名。
   *
   * `note` 用于「未标注位置」那一组：它们不在图上，点开是为了看到具体条目，
   * 说明必须写清楚，不能让用户以为地图漏画了。
   */
  function openMapPins(
    title: string,
    items: { id: string; from: 'alarm' | 'drone' }[],
    note?: string,
  ): void {
    view.value = { kind: 'map-pins', id: title, items, note }
  }

  function close(): void {
    view.value = null
  }

  const shell = useShellStore()
  const sub = useSubpageStore()

  watch(
    () => sub.isOpen,
    (open) => {
      if (!open) close()
    },
  )

  watch(
    () => shell.activeTab,
    () => close(),
  )

  watch(
    () => shell.mapLandOpen,
    (open) => {
      if (open) close()
    },
  )

  return {
    view,
    isOpen,
    kind,
    id,
    openPatrol,
    openPeopleDist,
    openDeviceInfo,
    openDeviceHistory,
    openUavToday,
    openUavRoute,
    openMapPins,
    close,
  }
})
