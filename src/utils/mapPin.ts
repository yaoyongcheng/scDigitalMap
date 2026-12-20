import { CAM_PLACE } from '@/data/config'
import { calibration, type MapAnchor, type PinKind, type PinSpace } from '@/data/mapCalibration'
import type { Alarm, MapAlarm, MapAlarmItem } from '@/types'
import { inFrame, projectAnchor, type ProjectedSpot } from '@/utils/mapProjection'
import { classifyAlarm, classTitle } from '@/utils/videoAlarm'

/**
 * 报警 / 预警 → 地图点位的收敛层（2026-11-30 第二版）
 *
 * ## 第一版为什么不对
 *
 * 第一版按「防护 / 用电 / 扬尘 / 环境」四类各取一个固定百分比，再按类别聚合。
 * 结果：**十几条报警只有四个位置**，同一类的全叠在一个点上。用户看到的「十几个
 * 点位重叠在同一位置」不是渲染 bug，是位置本身只有四个。
 *
 * ## 现在怎么定位置
 *
 * 一条报警按下面的优先级找**自己的点位**（每档都返回唯一 `id`，它同时是撒点的
 * `spotId`）：
 *
 *   ① 数据自带图面坐标（`Alarm.pin` / `Alarm.flat`）→ `spot:x,y`；
 *   ② 按 `channelNo` 找 V2 摄像头锚点 → `cam:2`、`cam:3`（生产数据走这条）；
 *   ③ 没有通道号、但有 `CAM_PLACE` 地名 → 按地名找摄像头锚点；
 *   ④ 归不进具体相机的 → 按报警类别落到区域锚点 → `area:net` 等；
 *   ⑤ 类别也归不进去 → **不撒点**，页面写「N 条无位置信息」。
 *
 * 位置来自 `data/map-calibration.json` 的世界坐标 + 截图相机投影，不写死百分比。
 * 同一条相机下的多条报警仍合成一个点（它们本来就在同一处），药丸带条数，
 * 点开是逐条清单；**不同相机 / 不同区域一定是不同的点**。
 *
 * 仍然不编造经纬度：无人机工单的 `lng/lat` 不参与换算，落的是识别类别的区域锚点。
 */

/** 一条待撒点的预警（聚合前） */
export interface PinEntry {
  id: string
  from: 'alarm' | 'drone'
  /** 药丸文案：有摄像头点位时用点位名，否则用类别名 */
  label: string
  /** 清单里的具体报警名 */
  detail: string
  /** 绝对时间 */
  at: string
  x: number
  y: number
  left?: boolean
  /** 聚合键 = 点位唯一标识（`cam:2` / `area:soil` / `spot:32,78`） */
  key: string
  /** 点位名（材料堆场 / 5#门内） */
  place?: string
  /** 视频报警通道号 */
  channelNo?: number
}

/** 当前标定里的全部锚点 */
function anchors(): MapAnchor[] {
  return calibration.value.anchors
}

/** 按通道号找摄像头锚点 */
function cameraByChannel(channelNo: number): MapAnchor | undefined {
  return anchors().find((a) => a.kind === 'camera' && a.channelNo === channelNo)
}

/** 按点位名找摄像头锚点（通道号没有映射、但 CAM_PLACE 有地名时用） */
function cameraByName(name: string): MapAnchor | undefined {
  if (!name) return undefined
  return anchors().find((a) => a.kind === 'camera' && a.name === name)
}

/** 类别 → 区域锚点（兜底） */
function areaByKind(kind: PinKind): MapAnchor | undefined {
  return anchors().find((a) => a.kind === 'area' && a.category === kind)
}

interface SpotResult extends ProjectedSpot {
  /** 聚合键 = 锚点 id */
  key: string
  place?: string
  /** 药丸文案 */
  label: string
}

/** 锚点 → 撒点结果；投影不出来（相机背后 / 越界）就当没有这个点 */
function spotOfAnchor(a: MapAnchor, space: PinSpace, label?: string): SpotResult | null {
  const spot = projectAnchor(a, space, calibration.value)
  if (!inFrame(spot)) return null
  return { ...spot, key: a.id, place: a.name, label: label ?? a.name }
}

/**
 * 一条视频报警的落点。
 *
 * 显式 `pin/flat` 是历史夹具 / 服务端将来若下发图面坐标时的口子，优先级最高：
 * 它已经是百分比，不能再拿去投影。
 */
export function alarmSpot(a: Alarm, space: PinSpace): SpotResult | null {
  const raw = space === 'pin' ? a.pin : a.flat
  if (raw) {
    return {
      x: raw[0],
      y: raw[1],
      left: raw[2] === 'left' || raw[0] >= 72,
      key: `spot:${raw[0]},${raw[1]}`,
      place: a.place,
      label: a.title,
    }
  }

  // ② 通道号 → 摄像头点位（生产数据的主路径）
  if (a.channelNo != null) {
    const cam = cameraByChannel(a.channelNo)
    if (cam) return spotOfAnchor(cam, space)
  }

  // ③ 通道号没标定，但 CAM_PLACE 给了地名 → 按地名找同名的摄像头点位
  const placeName = a.place || (a.channelNo != null ? CAM_PLACE[a.channelNo] : '')
  const byName = cameraByName(placeName)
  if (byName) return spotOfAnchor(byName, space)

  // ④ 归四类 → 区域锚点
  const kind = classifyAlarm(a.type)
  if (!kind) return null
  const area = areaByKind(kind)
  if (!area) return null
  return spotOfAnchor(area, space, classTitle(kind))
}

/** 视频报警 → 撒点条目 */
export function alarmPinEntry(a: Alarm, space: PinSpace): PinEntry | null {
  const spot = alarmSpot(a, space)
  if (!spot) return null
  return {
    id: a.id,
    from: 'alarm',
    label: spot.label,
    detail: a.type,
    at: a.at,
    x: spot.x,
    y: spot.y,
    left: spot.left,
    key: spot.key,
    place: spot.place,
    channelNo: a.channelNo,
  }
}

/**
 * 无人机工单 → 撒点条目。
 *
 * 工单的 `lng/lat` **不参与换算**（场景截图没有地理配准，硬套只会把点画到
 * 对不上的位置），按识别类别落到区域锚点；与视频报警同类时聚合成一个点，
 * 点开清单里能看到具体是视频抓拍还是无人机工单。
 */
export function workPinEntry(w: DroneWorkOrderLike, space: PinSpace): PinEntry | null {
  const kind = classifyAlarm(`${w.title} ${w.label}`)
  if (!kind) return null
  const area = areaByKind(kind)
  if (!area) return null
  const spot = spotOfAnchor(area, space, classTitle(kind))
  if (!spot) return null
  return {
    id: w.id,
    from: 'drone',
    label: spot.label,
    detail: w.title || w.label || '无人机识别',
    at: w.at,
    x: spot.x,
    y: spot.y,
    left: spot.left,
    key: spot.key,
    place: spot.place,
  }
}

/** 工单里本模块真正用到的字段（避免把 `api/drone.ts` 的整包类型拖进来） */
interface DroneWorkOrderLike {
  id: string
  title: string
  label: string
  at: string
}

/**
 * 合并 + 聚合。
 *
 * 同一 `key`（同一点位）的条目合成一个点：
 *   · `items` 按时间倒序（清单先看到最新那条）；
 *   · `id` 取最新一条 —— MapViewer 点击时回传它；
 *   · `spotId` 是点位唯一标识，列表 key 用它，避免「同一点位换了一条最新报警就
 *     重建 DOM」；
 *   · 没有时间（服务端缺失）的排最后，不因此丢掉。
 *
 * 同一 `id` 在同一 `key` 下只保留一次：分页重叠、两个页面重复取数都见过，
 * 不去重会让角标数字虚高。
 */
export function buildMapPins(entries: PinEntry[]): MapAlarm[] {
  const groups = new Map<string, { pin: MapAlarm; seen: Set<string> }>()

  for (const e of entries) {
    let g = groups.get(e.key)
    if (!g) {
      g = {
        pin: {
          id: e.id,
          spotId: e.key,
          title: e.label,
          place: e.place,
          channelNo: e.channelNo,
          x: e.x,
          y: e.y,
          left: e.left,
          count: 0,
          items: [],
        },
        seen: new Set(),
      }
      groups.set(e.key, g)
    }
    const uid = `${e.from}:${e.id}`
    if (g.seen.has(uid)) continue
    g.seen.add(uid)
    g.pin.items?.push({
      id: e.id,
      from: e.from,
      detail: e.detail,
      at: e.at,
      place: e.place,
      channelNo: e.channelNo,
    })
  }

  const out: MapAlarm[] = []
  for (const { pin } of groups.values()) {
    const items = pin.items ?? []
    items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    pin.count = items.length
    if (items[0]) pin.id = items[0].id
    out.push(pin)
  }
  return out
}

/** 从聚合点里取清单（单条也返回一项，调用方不必分支） */
export function pinItems(p: MapAlarm): MapAlarmItem[] {
  return p.items ?? [{ id: p.id, from: 'alarm', detail: p.title, at: '', place: p.place }]
}

/** 该报警是否已落到图上（原用于首页「未标注位置」统计，2026-11-30 起无调用方） */
export function hasAlarmPin(a: Alarm, space: PinSpace): boolean {
  return alarmSpot(a, space) !== null
}

/** 该工单是否已落到图上 */
export function hasWorkPin(w: DroneWorkOrderLike, space: PinSpace = 'pin'): boolean {
  const kind = classifyAlarm(`${w.title} ${w.label}`)
  if (!kind) return false
  const area = areaByKind(kind)
  return !!area && inFrame(projectAnchor(area, space, calibration.value))
}
