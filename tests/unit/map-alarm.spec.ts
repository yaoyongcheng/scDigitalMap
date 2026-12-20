import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import MapLand from '@/components/overlays/MapLand.vue'
import MapViewer from '@/components/ui/MapViewer.vue'
import { useAlarmStore } from '@/stores/alarm'
import { stubImageLoader } from '../helpers/browser'
import { alarmFixtures } from '../fixtures/alarms'
import { useShellStore } from '@/stores/shell'

/**
 * 报警撒点与二维地图（2026-10 版本同步 · 第二批）
 *
 * 这批的风险不在「画不出来」，而在坐标口径：
 *   三维图（透视渲染）与二维图（正射影像）取景不同，
 *   同一组百分比坐标搬到另一张图上就是错的。用例把三件事钉住：
 *   1. 两套坐标各自取对（含靠近边界时标签翻边）
 *   2. 切二维时设施撒点必须隐藏、报警点必须换坐标
 *   3. 关闭地图后复位成三维，下次进来不会停在二维
 *
 * 2026-11-18：底图改由场景截图接口动态取（`stores/scene`）。用例里把 fetch
 * 打成失败桩 —— 一来不联网，二来正好验证「接口没通时回落内置 site-map /
 * site-flat」这条兼容路径，下面这些断言依赖的正是回落后的地址。
 *
 * 2026-12-01：首页背景与全屏地图**都不再撒点**（打点业务暂不实现）。
 * 于是本文件分成两半：
 *   · 前半仍钉住 store / `utils/mapPin` / `MapViewer` 自己的撒点口径
 *     —— 能力保留，将来恢复时不至于从零重写；
 *   · 后半改为钉住「MapLand 一张标记都不画」，三维与二维两次切换都要满足。
 */
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('offline')
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('报警撒点', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 报警只存接口数据，用例注入夹具（生产代码里没有演示种子）
    useAlarmStore().liveAlarms = alarmFixtures()
  })

  it('只撒当日预警，两套坐标各自独立', () => {
    const alarm = useAlarmStore()

    const pins = alarm.mapAlarms('pin')
    expect(pins.map((p) => p.id)).toEqual(['trash', 'cable', 'net', 'soil'])
    expect(pins[0]).toMatchObject({ x: 32, y: 78 })

    const flats = alarm.mapAlarms('flat')
    expect(flats.map((p) => p.id)).toEqual(['trash', 'cable', 'net', 'soil'])
    // 同一条预警在两张图上的位置不同 —— 这正是不能共用一套坐标的证据
    expect(flats.find((p) => p.id === 'trash')).toMatchObject({ x: 34, y: 86 })
    expect(flats.find((p) => p.id === 'soil')).toMatchObject({ x: 60, y: 26 })
    expect(pins.find((p) => p.id === 'soil')).toMatchObject({ x: 66, y: 62 })
  })

  it('第三条预警靠近右边界，标签要翻到点的左侧', () => {
    const alarm = useAlarmStore()
    expect(alarm.mapAlarms('pin').find((p) => p.id === 'net')?.left).toBe(true)
    expect(alarm.mapAlarms('pin').find((p) => p.id === 'trash')?.left).toBe(false)
  })

  it('MapViewer 按坐标渲染并上抛报警 id', async () => {
    const w = mount(MapViewer, {
      props: {
        points: [],
        alarms: [
          { id: 'trash', title: '环境报警', x: 32, y: 78 },
          { id: 'net', title: '防护报警', x: 22, y: 48, left: true },
        ],
      },
    })

    const pins = w.findAll('.alarm-pin')
    expect(pins).toHaveLength(2)
    expect(pins[0].attributes('style')).toContain('left: 32%')
    expect(pins[0].attributes('style')).toContain('top: 78%')
    expect(pins[0].text()).toBe('环境报警')
    expect(pins[1].classes()).toContain('is-left')

    await pins[0].trigger('click')
    expect(w.emitted('alarm')?.[0]).toEqual(['trash'])
    w.unmount()
  })
})

describe('二维 / 三维地图', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useAlarmStore().liveAlarms = alarmFixtures()
    // 换底图要等新图像素就绪才上屏（MapViewer 的双缓冲），happy-dom 不加载图片
    stubImageLoader()
  })

  async function openMap() {
    const shell = useShellStore()
    shell.openMapLand()
    const w = mount(MapLand)
    await nextTick()
    return w
  }

  it('默认三维：底图是 site-map，背景层一个标记都不画', async () => {
    const w = await openMap()

    expect(w.find('.map-canvas img.is-front').attributes('src')).toContain('site-map.webp')
    // 设施撒点早在 2026-11 就下线；报警/预警撒点 2026-12-01 也一并撤掉 ——
    // 即使 store 里有当日预警（beforeEach 注入了夹具），地图上也不该出现按钮
    expect(w.findAll('.map-pin')).toHaveLength(0)
    expect(w.findAll('.alarm-pin')).toHaveLength(0)
    expect(w.find('.map-land-flat').text()).toBe('二维地图')
    w.unmount()
  })

  it('切二维：换正射底图，仍然不撒点', async () => {
    const w = await openMap()

    await w.find('.map-land-flat').trigger('click')
    // 切换要等目标图就绪（不闪旧图的前提），这里把微任务跑完
    await flushPromises()
    await nextTick()

    expect(w.find('.map-canvas img.is-front').attributes('src')).toContain('site-flat.webp')
    expect(w.findAll('.alarm-pin')).toHaveLength(0)
    expect(w.find('.map-land').classes()).toContain('is-flat')
    // 按钮文案跟着当前态走：写的是「点了我回到三维」
    expect(w.find('.map-land-flat').text()).toBe('三维地图')
    expect(w.find('.map-land-flat').attributes('aria-pressed')).toBe('true')
    w.unmount()
  })

  it('关闭地图后复位成三维', async () => {
    const w = await openMap()
    await w.find('.map-land-flat').trigger('click')
    await flushPromises()

    useShellStore().closeMapLand()
    await nextTick()
    expect(w.find('.map-land').classes()).not.toContain('is-flat')

    useShellStore().openMapLand()
    await nextTick()
    expect(w.find('.map-canvas img.is-front').attributes('src')).toContain('site-map.webp')
    w.unmount()
  })
})
