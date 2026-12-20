import { shallowRef } from 'vue'

import raw from './map-calibration.json'

/**
 * 报警撒点的坐标标定（2026-11-30 第二版）
 *
 * ## 为什么不再写死百分比
 *
 * 第一版把「防护 / 用电 / 扬尘 / 环境」四类各标一个固定百分比，结果同一类的
 * 十几条报警全落在同一个点上 —— 现场看到的就是一团叠在一起的标签，既分不清
 * 是哪台相机，也点不准。根因不是渲染，是**位置只有四个，报警有十几条**。
 *
 * 现在改成：位置来自 **V2 场景里的真实点位**（`监控摄像头位置` 节点下每台
 * 相机的世界坐标 + 塔吊 / 地磅 / 材料堆场等锚点），运行时用**平台截图相机**
 * 的参数投影成底图百分比。一条报警属于哪台相机，就落在哪台相机上；不同相机
 * 自然是不同的点，不需要为「不重叠」硬凑偏移。
 *
 * ## 换底图为什么不用改代码
 *
 * 平台每次重新截图都可能换取景。这里的相机参数（position / rotation / fov /
 * orthoSize）就是「这张图是怎么拍出来的」，换图后只改这几项，所有点位自动跟
 * 着走。若只是裁切/缩放有偏移，改 `nudge`；若某个点仍不准，给它加 `pct`
 * 覆盖（手标百分比优先于投影）。
 *
 * 另外 `config/map-calibration.json` 会作为静态资源随构建产出（见
 * `vite.config.ts` 的 `sc-map-calibration`），部署后直接改服务器上的这份
 * JSON 即可生效，不必重新打包 —— 这是「可动态更新」那条要求的落点。
 *
 * ## 兜底
 *
 * 远程 JSON 取不到 / 格式不对时继续用打包进来的 {@link DEFAULT_CALIBRATION}：
 * 撒点坐标可能不是最新的，但页面不会因此没有点、更不会报错。
 *
 * ## 当前状态（2026-12-01）
 *
 * 打点业务暂不实现，首页背景与全屏地图（三维、二维）都不再撒点，因此
 * `loadMapCalibration()` **当前没有调用方**，`calibration` 停在打包默认值。
 * 这份数据与远程覆盖逻辑原样保留：恢复打点时在 `MapLand` 的 `onMounted`
 * 里调一次即可，坐标口径不用重算。
 */

/** 地图空间：三维（透视截图）/ 二维（正射影像） */
export type PinSpace = 'pin' | 'flat'

/** 报警四分类（与 `utils/videoAlarm.ts` 的 `classifyAlarm` 同一套 key） */
export type PinKind = 'net' | 'cable' | 'soil' | 'trash'

/** 截图相机参数（Unity 左手系；rotation 是四元数 x,y,z,w） */
export interface SpaceCamera {
  position: [number, number, number]
  rotation: [number, number, number, number]
  /** 透视相机用：垂直视场角（度） */
  fov: number
  /** true = 正射（二维图），false = 透视（三维图） */
  orthographic: boolean
  /** 正射相机用：orthographicSize（世界单位，画面高度的一半） */
  orthoSize: number
}

/** 一个地图空间的标定 */
export interface SpaceCalibration {
  /** 展示名（三维 / 二维），只用于排查 */
  name: string
  /** 截图原始像素尺寸，用于算宽高比 */
  image: { width: number; height: number }
  camera: SpaceCamera
  /** 整体微调（百分比），用于截图裁切有偏移时快速校正 */
  nudge: { x: number; y: number }
}

/**
 * 一个标定点。
 *
 * 三种来源：
 *   · camera   —— 摄像头点位（可带 `channelNo`，报警按通道落到这里）
 *   · landmark —— 塔吊 / 地磅等实体（只用于兜底区域或以后扩展）
 *   · area     —— 四分类兜底区域（`category` 指明归哪一类）
 */
export interface MapAnchor {
  /** 唯一标识，也是撒点的 `spotId`：`cam:2` / `area:soil` */
  id: string
  /** 点位名，撒点药丸与清单里显示 */
  name: string
  kind: 'camera' | 'landmark' | 'area'
  /** 视频报警的通道号（只有确认过映射的相机才填） */
  channelNo?: number
  /** area 专用：该区域兜底哪一类报警 */
  category?: PinKind
  /** V2 场景世界坐标 [x, y, z]；y 是模型高程，不是「离地高度」 */
  world: [number, number, number]
  /**
   * 手标百分比覆盖（最高优先级）。
   *
   * 只在投影结果与实景差得明显时用：例如某台相机挂在楼侧、模型里没有可投影的
   * 地面点。填了它就完全绕过投影，换图后需要重新核。
   */
  pct?: Partial<Record<PinSpace, [number, number]>>
  /** 该坐标的出处，便于换项目时回溯 */
  source?: string
}

export interface MapCalibration {
  schema: number
  version: string
  updatedAt: string
  note?: string
  spaces: Record<PinSpace, SpaceCalibration>
  anchors: MapAnchor[]
}

/** 打包进产物的默认标定（构建时从同目录 JSON 读入） */
export const DEFAULT_CALIBRATION = raw as unknown as MapCalibration

/** 当前生效的标定；远程 JSON 到位后整体替换，引用它的 computed 会自动重算 */
export const calibration = shallowRef<MapCalibration>(DEFAULT_CALIBRATION)

/** 标定来源，排查用：bundle = 打包自带，remote = 部署目录上的 JSON */
export const calibrationSource = shallowRef<'bundle' | 'remote'>('bundle')

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isVec(v: unknown, len: number): boolean {
  return Array.isArray(v) && v.length === len && v.every(isNum)
}

function isSpace(v: unknown): v is SpaceCalibration {
  if (!v || typeof v !== 'object') return false
  const s = v as SpaceCalibration
  const cam = s.camera
  return (
    typeof s.name === 'string' &&
    !!s.image &&
    isNum(s.image.width) &&
    isNum(s.image.height) &&
    !!cam &&
    isVec(cam.position, 3) &&
    isVec(cam.rotation, 4) &&
    isNum(cam.fov) &&
    typeof cam.orthographic === 'boolean' &&
    isNum(cam.orthoSize) &&
    !!s.nudge &&
    isNum(s.nudge.x) &&
    isNum(s.nudge.y)
  )
}

/**
 * 只做「结构对不对」的校验，不猜业务语义。
 *
 * 远程 JSON 是给人手改的，写错一个字段就让整张图没点，现场很难排查；这里宁可
 * 整份拒收、继续用打包自带的那份，并在控制台留一条明确的原因。
 */
export function isCalibration(v: unknown): v is MapCalibration {
  if (!v || typeof v !== 'object') return false
  const c = v as MapCalibration
  if (c.schema !== 1) return false
  if (!c.spaces || !isSpace(c.spaces.pin) || !isSpace(c.spaces.flat)) return false
  if (!Array.isArray(c.anchors) || !c.anchors.length) return false
  const ids = new Set<string>()
  for (const a of c.anchors) {
    if (!a || typeof a.id !== 'string' || !a.id) return false
    if (ids.has(a.id)) return false
    ids.add(a.id)
    if (typeof a.name !== 'string' || !a.name) return false
    if (a.kind !== 'camera' && a.kind !== 'landmark' && a.kind !== 'area') return false
    if (!isVec(a.world, 3)) return false
    if (a.channelNo != null && !isNum(a.channelNo)) return false
    if (a.category != null && !['net', 'cable', 'soil', 'trash'].includes(a.category)) return false
    if (a.pct != null) {
      for (const k of ['pin', 'flat'] as const) {
        const p = a.pct[k]
        if (p != null && !isVec(p, 2)) return false
      }
    }
  }
  return true
}

let pending: Promise<void> | null = null

/**
 * 取部署目录上的 `config/map-calibration.json`（只取一次）。
 *
 * 用 `no-cache` 是为了「改完文件刷新就生效」；文件只有几 KB，没必要为它做
 * 强缓存。失败时静默保留默认值 —— 标定是增强信息，不该拖垮首页。
 */
export function loadMapCalibration(): Promise<void> {
  if (pending) return pending
  pending = (async () => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}config/map-calibration.json`, {
        cache: 'no-cache',
      })
      if (!res.ok) return
      const data: unknown = await res.json()
      if (!isCalibration(data)) {
        console.warn('[map-calibration] 远程标定格式不合法，继续使用打包版本')
        return
      }
      calibration.value = data
      calibrationSource.value = 'remote'
    } catch {
      // 离线 / 首次部署没有这个文件：用打包版本，不影响撒点。
      // 清掉 pending，下次进首页（或网络恢复后再挂载）还能再试一次。
      pending = null
    }
  })()
  return pending
}

/** 测试用：把标定换成指定值（不传则恢复默认） */
export function setCalibration(cfg?: MapCalibration): void {
  calibration.value = cfg ?? DEFAULT_CALIBRATION
  calibrationSource.value = cfg ? 'remote' : 'bundle'
  pending = null
}
