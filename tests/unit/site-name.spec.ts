import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import { useAuthStore } from '@/stores/auth'
import { siteCanon, siteText } from '@/utils/siteName'
import MinePage from '@/views/MinePage.vue'

/**
 * 项目名称展示归一（2026-12-21）
 *
 * 平台更名为「石船安置房项目」，但服务端历史数据（账号展示名、航线任务名、
 * 项目名）里仍可能带旧称「向阳村」；展示层统一换新称，内部匹配兼容两种写法。
 */
describe('siteText / siteCanon', () => {
  it('展示文案：旧称统一换成石船安置房，其他字符不动', () => {
    expect(siteText('向阳村客户端用户')).toBe('石船安置房客户端用户')
    expect(siteText('中建三局-向阳村项目')).toBe('中建三局-石船安置房项目')
    expect(siteText('向阳村-全景')).toBe('石船安置房-全景')
    expect(siteText('石船安置房-全景')).toBe('石船安置房-全景')
    expect(siteText('张三')).toBe('张三')
    expect(siteText('')).toBe('')
    expect(siteText(undefined)).toBe('')
  })

  it('匹配口径：新旧两种写法都归一到旧称，便于兼容服务端原值', () => {
    expect(siteCanon('石船安置房-全景')).toBe('向阳村-全景')
    expect(siteCanon('向阳村-全景')).toBe('向阳村-全景')
    expect(siteCanon(' 石船安置房-土方1 ')).toBe(' 向阳村-土方1 ')
    expect(siteCanon('光谷元著-全景')).toBe('光谷元著-全景')
  })
})

describe('我的页 · 展示名去旧称', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('历史会话里的「向阳村客户端用户」显示为「石船安置房客户端用户」', () => {
    const auth = useAuthStore()
    auth.token = 'test-token'
    auth.expiresAt = Date.now() + 3_600_000
    auth.username = 'xiangyangcun'
    auth.displayName = '向阳村客户端用户'

    const w = mount(MinePage)
    expect(w.find('.profile-banner h3').text()).toContain('石船安置房客户端用户')
    expect(w.find('.avatar').text()).toBe('石')
    // 登录账号本身来自服务端，不改写
    expect(w.find('.profile-banner p').text()).toContain('账号 xiangyangcun')
    w.unmount()
  })
})
