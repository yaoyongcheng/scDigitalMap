<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch, watchEffect } from 'vue'

import { useAirHazardStore } from '@/stores/airHazard'
import { useAuthStore } from '@/stores/auth'
import { useBottomSheetStore } from '@/stores/bottomSheet'
import { useCamStore } from '@/stores/cam'
import { useDroneAlarmStore } from '@/stores/droneAlarm'
import { useShellStore } from '@/stores/shell'
import { useSubpageStore } from '@/stores/subpage'
import { useCraneReportStore } from '@/stores/craneReport'
import { setLiveUnits } from '@/data/device'
import { setThemeColor, THEME_COLORS } from '@/utils/themeColor'
import { onFullscreenExit, settleViewport } from '@/utils/orientation'
import { useHistoryBack } from '@/utils/historyBack'
import { useHorizontalGuard } from '@/utils/horizontalGuard'
import { setReloadBlockers } from '@/utils/pwa'
import { useSwipeBack } from '@/utils/swipeBack'
import { clearReportReturn, takeReportSnapshot } from '@/utils/viewRestore'
import { clearOverlay, logNavBoot, restoreTab, takeOverlay } from '@/utils/navRestore'
import StatusBar from '@/components/shell/StatusBar.vue'
import NavBar from '@/components/shell/NavBar.vue'
import TabBar from '@/components/shell/TabBar.vue'
import Toast from '@/components/shell/Toast.vue'
import UpdateBanner from '@/components/shell/UpdateBanner.vue'
import MapLand from '@/components/overlays/MapLand.vue'
import CamPlayer from '@/components/overlays/CamPlayer.vue'
import AirPlayer from '@/components/overlays/AirPlayer.vue'
import HazardPage from '@/components/overlays/HazardPage.vue'
import SubPage from '@/components/overlays/SubPage.vue'
import SheetHost from '@/components/overlays/SheetHost.vue'
import HomePage from '@/views/HomePage.vue'
import WorkPage from '@/views/WorkPage.vue'
import MsgPage from '@/views/MsgPage.vue'
import MinePage from '@/views/MinePage.vue'

/**
 * 应用外壳
 *
 * 对应原 index.html:11-350 的三层壳结构：
 *   .stage > .phone > .phone-screen
 *
 * 结构要点：
 *   - .phone-screen 的直接子元素顺序：status-bar → 4 个覆盖层 → .app → .toast
 *     status-bar 仅剩底色条（模拟的时间/信号内容已移除），但必须保留：
 *     它承担 32px 顶部留白，且底色随视图切换（首页透明 / 全屏层白底 /
 *     横屏黑底），规则见 app.css 的 5 组 .phone-screen:has(...) 选择器
 *   - 4 个覆盖层与 .subpage 常驻 DOM，靠 .open class 切换显隐。
 *     注：移除状态栏前，其 5 组 :has() 深浅色联动规则强制覆盖层必须常驻；
 *     移除后仅剩 3 条作用于 .subpage.open 的 :has() 规则
 *     （app.css:4333/4338/4339，使抽屉打开时标签栏变灰），其匹配条件在
 *     v-if 下依然成立，故不再构成阻碍。若真要改用 v-if，需重新评估
 *     .phone.is-landscape 相关规则（原 app.css:3124-3216）。
 *   - .app.home-mode 由当前 tab 决定（原 app.js:66）
 */
const shell = useShellStore()
const cam = useCamStore()
const air = useAirHazardStore()
const sub = useSubpageStore()
const auth = useAuthStore()
const droneAlarm = useDroneAlarmStore()
const sheet = useBottomSheetStore()
const report = useCraneReportStore()

/**
 * 启动复原：把「刚才那一屏」摆到**首帧之前**（2026-11-30 第八轮）。
 *
 * ## 复原的是「那一屏」，不是「那一页」
 *
 * 现场要求：导出 PDF 之后点「完成」/「返回」，回来的必须是**一模一样的上一屏**
 * —— 不重载出过渡、不重新请求、状态不重置。所以这里不只记住 tab 与设备，而是
 * 把视图快照整份铺回去（见 `utils/viewRestore.ts`）：
 *
 *   · `setLiveUnits()` —— 机组清单先进登记表，机组页签 / 选中项 / 报表立刻在位，
 *     不必等 `:8084` 台账回来（否则先是一片没有页签的空白）；
 *   · `report.seed()` —— 导出那一刻的粒度、周期、汇总与明细直接灌回 store，
 *     `DeviceReport` 首屏就有 6 格 / 三张分布图，**一条请求都不发**；
 *   · `shell.setTab()` + `sub.openDevice()` —— 首帧就是「工作台 + 设备页」。
 *
 * `DevicePage` 的页签初值读 `restoredPageTab()`、`DeviceReport` 的选中机组读
 * `restoredPicked()`、滚动位置由 `takeReportScroll()` 在内容撑起来后写回。
 *
 * ## 为什么必须在首帧之前、且在 `useHistoryBack()` 之前
 *
 * 上一版放在 `onMounted` 里，于是重载后用户依次看到：首页（初值）→ 切到工作台
 * （0.26s 滑入）→ 子页再从右侧滑入（0.26s）→ 报表区先空态后内容。四段接在一起
 * 就是现场说的「点完成回来，页面闪一下、白一下、跳一下」。现在一次绘制就到位。
 *
 * 顺序是硬约束：这一段必须在 `useHistoryBack()` **之前**。它内部的
 * `watch(depth, …, { immediate: true, flush: 'sync' })` 第一次运行时
 * `prev === undefined`，走的是「挂载时已经有一层开着」那条分支 —— 只
 * `scheduleSync()`、**不压条目**。等 `onMounted` 的 `markRoot()` 把当前条目录成
 * 根之后，`sync()` 才按真实层数补齐。
 *
 * 反过来（放在 `useHistoryBack()` 之后）就危险了：depth 会从 0 变 1，走到
 * `pushNow()`，而那一步赶在 `markRoot()` 之前 —— `owned` 与条目数错位，之后
 * 一次裁剪就越过根条目，重新掉回「一退就整页重载」（historyBack.ts 文件头 ⑤）。
 *
 * ## 登录态
 *
 * 未登录不复原（登录页会盖在上面，登录完也回不到报表），但仍把登录页同样提前到
 * 首帧前 —— 否则启动时会先看一眼首页再被登录页盖住，同一种闪烁。
 */
/**
 * 覆盖层快照（2026-12-03）。
 *
 * 现场「刷新 → 工作台 → 视频监控」会重载一次，这是 WebKit 回收进程，页面拦不住；
 * 12-01 只复原了 tab，于是落点从「首页」变成「工作台」——用户还得再点一次。
 * 这里把「刚才正开着监控」也带过重载，让那一次点击**看起来成功**。
 *
 * 必须在 setup 顶层同步读掉（`takeOverlay()` 是一次性令牌，读出即作废并记一次
 * 自动恢复），真正的打开动作延后到首屏稳定之后，见下方 `CAM_RESTORE_DELAY`。
 */
const camBack = auth.isLoggedIn ? takeOverlay() : null
if (!auth.isLoggedIn) clearOverlay()

const bootBack = auth.isLoggedIn ? takeReportSnapshot() : null
if (bootBack) {
  // 机组先进登记表：页签名、选中项、报表取数全靠它，等台账回来就晚了
  setLiveUnits(bootBack.device, bootBack.units)
  // 报表粒度 / 周期 / 汇总 / 明细直接回灌 —— 这一屏不再打一遍工作循环接口
  if (bootBack.view === 'report' && bootBack.device === 'crane') {
    report.seed({
      span: bootBack.span,
      anchor: bootBack.anchor,
      rows: bootBack.rows,
      series: bootBack.series,
    })
  }
  shell.setTab(bootBack.tab)
  sub.openDevice(bootBack.device)
} else if (!auth.isLoggedIn) {
  // 未登录不复原：这条记录留着也没用（登录完不会跳回报表），顺手清掉免得残留
  clearReportReturn()
  sub.openLogin('当前未登录，请先登录后查看现场数据')
} else {
  /*
   * 只复原「停在哪个一级页面」（2026-12-01）。
   *
   * 没有路由，`activeTab` 是纯内存态：文档被重新执行一次就回 `'home'` —— 现场
   * 报的「刷新后点工作台 → 视频监控，页面跳回首页」正是它。造成重新执行的三类
   * 原因（浏览器重载、进程回收、`sync()` 裁剪越过根条目）页面都拦不住，所以这里
   * 反过来做：**让重载之后仍然站在原地**。
   *
   * 必须排在 `useHistoryBack()` 之前（理由与上面报表复原相同，见该段注释）：
   * 它内部的 `watch(depth, …, { immediate: true, flush: 'sync' })` 首次运行时
   * `prev === undefined` 只排一次对齐、不压条目；等 `onMounted` 的 `markRoot()`
   * 把当前条目录成根之后再按真实层数补齐，`owned` 才不会与实际条目数错位。
   *
   * 不复原覆盖层（监控 / 子页 / 弹层）：一进监控就要起流、拉抓拍，恰是最吃内存
   * 的那一下，自动重开容易变成「重载 → 重开 → 又重载」。落在工作台已经足够 ——
   * 用户原地再点一次就进去了，不会被踢回首页重新找入口。
   */
  const lastTab = restoreTab()
  if (lastTab) shell.setTab(lastTab)
  // 现场排查：本次是「整页重载」还是「历史回退」—— 两类成因的修法完全不同
  logNavBoot(lastTab, !!camBack)
}

/**
 * 重载后把监控层接回来（2026-12-03）。
 *
 * 为什么延后而不是在 setup 里直接开：
 *   · 重载多半就是被内存逼出来的，此刻立刻起 HTTP-FLV 等于把压力原样再来一次，
 *     很容易「重载 → 起流 → 又重载」。等首屏稳定（骨架退场）再开，峰值错开；
 *   · 延后之后走的路径与用户手点**完全一致**（depth 0→1、`pushNow` 压条目），
 *     不依赖「setup 里改 depth」那种容易把 `owned` 算错的时序。
 *
 * 三道闸：用户自己已经点开了 / 弹了别的层 / 切走了 tab —— 任一成立就放弃，
 * 不跟用户抢屏幕。
 */
const CAM_RESTORE_DELAY = 800
if (camBack) {
  window.setTimeout(() => {
    if (!auth.isLoggedIn) return
    if (cam.isOpen || sub.isOpen) return
    if (shell.activeTab !== 'work') return
    cam.openCam(camBack.cam ?? undefined, { restored: true })
  }, CAM_RESTORE_DELAY)
}

/** 全局右滑返回手势（微信式）：见 utils/swipeBack.ts 的约束说明 */
useSwipeBack()

/**
 * 接管浏览器 / 系统导航的返回（2026-11）。
 *
 * 手机上的边缘侧滑是浏览器级手势，页面拦不住 —— 不接管时右滑会直接退出当前
 * 地址，用户以为「应用内返回没生效」。这里让返回落到同一套返回动作上。
 */
useHistoryBack()

/**
 * 横向手势守卫：全站只有首页轮播能横滑（2026-11-24）。
 *
 * 前面两个手势层分别管「应用内右滑返回」与「浏览器返回」，都不处理横滑内容被
 * 拖走的问题。这一层在 document 上统一拦：纵向永远不管，横向除首页轮播与
 * 局部横滑条外一律取消。规则与平台边界见 utils/horizontalGuard.ts 文件头。
 */
useHorizontalGuard()

/**
 * 启动时检查登录态（2026-11 新增）。
 *
 * 全站数据都来自需要鉴权的接口：未登录时首页只有空态，用户看不出「为什么
 * 什么都没有」。所以启动即把登录页摆出来并写明原因，而不是等他自己翻到
 * 「我的」去找入口。会话已过期的情况在 `restore()` 里就被丢掉了，同样落到
 * 这里；请求过程中才失效的 401 由 auth store 的 `expire()` 处理。
 *
 * 用户仍可关掉登录页浏览界面（登录页与其它子页一样有返回）。
 *
 * 注意：**登录页与「导出后复原」都在上面的 setup 里打开了**（首帧之前），
 * 这里只剩挂载后的数据预热 —— 别把状态改动挪回 onMounted，那会让首帧多出
 * 一张「首页」再被盖住，就是上一轮修掉的闪烁。
 */
onMounted(() => {
  if (auth.isLoggedIn) void droneAlarm.load()
})

/**
 * PWA 换版时「现在能不能无声刷新」的判据（2026-11-27）。
 *
 * 只报状态、不做决策 —— 决策在 utils/pwa.ts 的 `canSilentReload`（纯函数，可单测）。
 * 这里必须读 store 而不是查 DOM：同一帧里「状态已改、DOM 未提交」太常见，用 DOM
 * 反推会给出错误答案（`historyBack` 的 `fireBack` 就是这么踩过的，见文档六点一百零六）。
 *
 * 动因见 utils/pwa.ts 文件头 ③：旧壳跑的是没有导航加固的旧 JS，会让线上「首次点
 * 工作台 → 视频监控」跳回首页。换了壳这个故障就没有载体了。
 */
onMounted(() => {
  setReloadBlockers(() => {
    const el = document.activeElement as HTMLElement | null
    return {
      // 刷新后 activeTab 必回 'home'，停在别的 tab 时刷 = 把用户踢回首页
      offHome: shell.activeTab !== 'home',
      // 登录页排除在外：刷新后上面的 onMounted 会自动重新弹出，观感与没刷一样
      subpage: sub.isOpen && sub.view.kind !== 'login',
      cam: cam.isOpen,
      air: air.isOpen,
      hazard: air.hazardOpen,
      sheet: sheet.isOpen,
      land: shell.mapLandOpen,
      typing: !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable),
    }
  })
})

/**
 * 系统侧退出全屏（Android 返回键 / 桌面 Esc / 系统手势）时把「横屏态」收回来。
 *
 * 全屏是页面自己申请的（`utils/orientation.ts`），退出却可能是系统干的：
 * 不收的话 `isLandscape` 还停在 true，页面留在横屏版式里、屏幕已经转回竖的，
 * 直接错位。全屏地图走「收层」（`closeMapLand` 顺带解锁方向），
 * 监控只收横屏态、播放器本身留着。
 */
let offFullscreenExit: (() => void) | null = null

onMounted(() => {
  offFullscreenExit = onFullscreenExit(() => {
    /*
     * 先落定视口，再收状态（2026-11-23）。
     *
     * 系统方式退出全屏时，尺寸已经变了但页面还没意识到：iOS 会留下几十 px 的
     * scrollY，`dvh` / `env(safe-area-inset-*)` 也要一次重排才刷新。放在这里
     * 兜住所有退出路径（含智眸照片的全屏 —— 它不经过下面两个 store 开关）。
     */
    settleViewport()
    if (shell.mapLandOpen) shell.closeMapLand()
    else if (cam.isOpen && shell.isLand) cam.setCamLand(false)
  })
})

onBeforeUnmount(() => {
  offFullscreenExit?.()
  offFullscreenExit = null
})

/**
 * 登录态变化时补拉无人机预警。
 *
 * 两条用途，都不是底栏角标（角标只算监控，2026-11-24）：
 *   · 消息页「无人机预警」卡要显示「今日几条」，不预热就只会写「—」；
 *   · 首页报警轮播 / 报警预警历史页都读同一份 `droneAlarm.items`，
 *     而它们可能一直没被打开过（这台 PWA 是常驻的，启动后一直停在首页）。
 *
 * 登录成功后拉一次，退出登录由 `droneAlarm` 自己的 token watch 清空。
 * `load()` 自带 2 分钟保鲜与并发保护，与消息页同时挂载也只跑一趟。
 */
watch(
  () => auth.token,
  (t) => {
    if (t) void droneAlarm.load()
  },
)

/**
 * 系统状态栏区域的底色
 *
 * PWA 独立窗口下，屏幕最顶端约 43~59pt 是系统状态栏区，**不属于网页内容**，
 * 其底色由 theme-color 决定；iOS 还会按该底色亮度自动选状态栏文字颜色
 * （深底配白字、浅底配黑字）。
 *
 * 这里按当前视图动态取值，判断顺序与 src/styles/app.css 中
 * .phone-screen:has(...) .status-bar 的 5 组规则逐一对应，后写的覆盖先写的。
 */
watchEffect(() => {
  let color: string = THEME_COLORS.light // ① 基类白底

  // ② 首页：home-mode 深色主题
  if (shell.activeTab === 'home') color = THEME_COLORS.home

  // ③ 子页（非预警详情）
  if (sub.isOpen && !sub.isAlarm) color = THEME_COLORS.light

  // ④ 各全屏覆盖层打开
  if (cam.isOpen || air.isOpen || air.hazardOpen || (sub.isOpen && sub.isAlarm)) {
    color = THEME_COLORS.light
  }

  // ④' 深色子页（设备详情 / 日报 / 无人机）
  if (sub.isOpen && sub.isDark) color = THEME_COLORS.dark

  // ⑤ 子页正在退出：提前按“目标页面”取色。
  //    iPhone 的系统状态栏区域不属于网页内容，只认 theme-color ——
  //    等动画结束再切，顶上就会白一条。
  if (sub.leaving && shell.activeTab === 'home') color = THEME_COLORS.home

  // ⑥ 监控横屏（后于 ⑤，故横屏时取黑）
  if (cam.isOpen && shell.isLand) color = THEME_COLORS.camLandscape

  // ⑦ 横屏地图（最后，优先级最高）
  if (shell.mapLandOpen) color = THEME_COLORS.mapLand

  setThemeColor(color)
})
</script>

<template>
  <div class="stage">
    <div class="stage-title">向阳村项目智能建造管理平台</div>
    <div class="phone" :class="{ 'is-landscape': shell.isLandscape }">
      <!--
        has-home-top / has-land-top：给不支持 :has() 的旧内核兜住「顶部色条」。
        支持 :has() 的设备走 app.css 那 5 组 :has() 规则，这两个 class 只在
        `.no-has` 前缀下被使用，对正常设备零影响。
        刻意只兜首页透明与横屏深色两条 —— 它们不生效时最显眼（深色画面上顶一条白边）；
        其余白底场景本来就和默认白底一致，不需要额外规则。
      -->
      <div
        class="phone-screen"
        :class="{ 'has-home-top': shell.activeTab === 'home', 'has-land-top': shell.isLand }"
      >
        <StatusBar />

        <MapLand />
        <CamPlayer />
        <AirPlayer />
        <HazardPage />

        <!--
          has-subpage 是给「不支持 :has() 的旧内核」用的等价标记（2026-11-19）。
          app.css 里底栏显隐原本只靠 `.app:has(.subpage.open)`，而 :has() 需要
          Chrome 105+ / Safari 15.4+；小米、华为、OPPO、vivo 自带浏览器里仍有一批
          老内核，命中不了就会「子页开着、底栏还在下面露着」。
          CSS 侧用 `.no-has`（由 utils/standalone.ts 检测后打到 <html>）把这条规则
          用 class 再写一遍，不改支持 :has() 的设备的任何行为。
        -->
        <div
          class="app"
          id="app"
          :class="{ 'home-mode': shell.activeTab === 'home', 'has-subpage': sub.isOpen }"
        >
          <div class="stack">
            <NavBar />

            <!--
              data-dir 驱动页面转场方向：向右推进的 tab 从右侧滑入，退回时
              从左侧滑入（见 shell.navDir 与 app.css 的 .pages[data-dir]）。
            -->
            <main class="pages" :data-dir="shell.navDir">
              <HomePage />
              <WorkPage />
              <MsgPage />
              <MinePage />
            </main>

            <SubPage />
          </div>

          <TabBar />
        </div>

        <Toast />
        <!--
          底部弹层（2026-10 版本同步·第一批）：挂在 .app 之外、Toast 之前。
          层级 app(无) < 子页(40) < 弹层(45) < Toast(50)：弹层要盖住子页与底栏，
          但不能盖住提示 —— 弹层里点「下发航线」后那条 toast 必须看得见。
        -->
        <SheetHost />
        <UpdateBanner />
        <!-- 横屏引导提示卡已于 2026-12-14 现场要求下线：改由全景全屏底边那行小字常驻 -->
      </div>
    </div>
  </div>
</template>
