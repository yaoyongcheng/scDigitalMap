import type { MapAnchor, MapCalibration, PinSpace, SpaceCalibration } from '@/data/mapCalibration'

/**
 * 世界坐标 → 底图百分比（2026-11-30）
 *
 * 场景截图是平台用固定的「截图相机」渲染出来的（V2 包里叫
 * `3DSceneCaptureCamera` / `2DSceneCaptureCamera`）。既然相机参数已知，就没必要
 * 再为每张图人工标 4 个控制点做单应 —— 直接按相机的位姿投影，所有点位共用一套
 * 参数，换图只改相机，不用逐点重标。
 *
 * 这里只做纯计算，不读 store、不发请求：
 *   · 透视：ndc = (x/z) / (tan(fov/2) * aspect)，三维图就是这条；
 *   · 正射：ndc = x / (orthoSize * aspect)，二维图是这条；
 *   · 百分比：`u = (ndc.x * 0.5 + 0.5) * 100`，`v = (1 - (ndc.y * 0.5 + 0.5)) * 100`。
 *
 * 注意事项（踩过）：
 *   ① Unity 相机朝 +Z，投影前要把世界向量转到相机本地系（`R^T · (p - cam)`），
 *      不能直接拿世界坐标当相机坐标；
 *   ② 透视相机在点落到相机背后（`z <= 0`）时必须返回 null，否则会「翻到画面
 *      另一侧」画出一个看似合理、其实完全错位的点；
 *   ③ `nudge` 只加在投影结果上，`pct` 手标值不再叠加 —— 手标是绝对百分比，
 *      再叠一次微调会让人算不清到底该改哪。
 */

export interface ProjectedSpot {
  x: number
  y: number
  /** 点靠近右边界：药丸先翻到左侧（MapViewer 还会按实际宽度再判一次） */
  left?: boolean
}

/** 四元数 (x, y, z, w) → 3×3 旋转矩阵 */
function quatToMatrix(q: readonly number[]): number[][] {
  const [x, y, z, w] = q
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ]
}

/** 相机本地系坐标：Rᵀ · (world - position) */
function toCameraSpace(world: readonly number[], cal: SpaceCalibration): number[] {
  const R = quatToMatrix(cal.camera.rotation)
  const d = [world[0] - cal.camera.position[0], world[1] - cal.camera.position[1], world[2] - cal.camera.position[2]]
  return [0, 1, 2].map((i) => R[0][i] * d[0] + R[1][i] * d[1] + R[2][i] * d[2])
}

/**
 * 把一个世界坐标投影成百分比。
 *
 * 返回 null 的情况：点在相机背后、参数非法（正交尺寸为 0）、或算出来不是有限数。
 * 越界（<0 / >100）**不在这里裁掉** —— 调用方可能想看「点在画面外多少」，
 * 但撒点入口会过滤掉，免得在容器边缘出现半截标签。
 */
export function projectWorld(world: readonly number[], cal: SpaceCalibration): ProjectedSpot | null {
  if (world.length < 3 || !world.every(Number.isFinite)) return null
  const aspect = cal.image.width / cal.image.height
  if (!Number.isFinite(aspect) || aspect <= 0) return null

  const v = toCameraSpace(world, cal)
  let ndcX: number
  let ndcY: number

  if (cal.camera.orthographic) {
    const half = cal.camera.orthoSize
    if (!Number.isFinite(half) || half <= 0) return null
    ndcX = v[0] / (half * aspect)
    ndcY = v[1] / half
  } else {
    const depth = v[2]
    if (!Number.isFinite(depth) || depth <= 0.01) return null
    const tan = Math.tan((cal.camera.fov * Math.PI) / 360)
    if (!Number.isFinite(tan) || tan <= 0) return null
    ndcX = v[0] / depth / (tan * aspect)
    ndcY = v[1] / depth / tan
  }

  const x = (ndcX * 0.5 + 0.5) * 100
  const y = (1 - (ndcY * 0.5 + 0.5)) * 100
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x: round2(x), y: round2(y), left: x >= 72 }
}

/** 一个锚点在某张图上的落点：手标 pct 优先，否则按世界坐标投影并加 nudge */
export function projectAnchor(
  anchor: MapAnchor,
  space: PinSpace,
  cfg: MapCalibration,
): ProjectedSpot | null {
  const manual = anchor.pct?.[space]
  if (manual) {
    return { x: manual[0], y: manual[1], left: manual[0] >= 72 }
  }

  const cal = cfg.spaces[space]
  if (!cal) return null
  const spot = projectWorld(anchor.world, cal)
  if (!spot) return null

  const x = round2(spot.x + cal.nudge.x)
  const y = round2(spot.y + cal.nudge.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y, left: x >= 72 }
}

/** 是否落在底图可见范围内（留 0.5% 余量，边缘的点仍算可见） */
export function inFrame(spot: ProjectedSpot | null): spot is ProjectedSpot {
  return !!spot && spot.x >= -0.5 && spot.x <= 100.5 && spot.y >= -0.5 && spot.y <= 100.5
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}
