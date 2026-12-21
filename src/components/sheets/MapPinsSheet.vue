<script setup lang="ts">
import { computed } from 'vue'

import { useAlarmStore } from '@/stores/alarm'
import { useBottomSheetStore } from '@/stores/bottomSheet'
import { useShellStore } from '@/stores/shell'
import { useSubpageStore } from '@/stores/subpage'
import { placeOf } from '@/utils/videoAlarm'

/**
 * 地图点位的预警清单（2026-11-30）
 *
 * 只有一个入口：地图上某个点压着 ≥2 条预警，或者用户点了「N 条未标注位置」。
 * 单条时地图点击直接进详情，不经过这里 —— 多一层选择只会更慢。
 *
 * ## 为什么逐条查 store，而不是把整行数据塞进弹层状态
 *
 * 弹层可能开着的时候后台正好刷新（切回首页会重拉），塞快照会显示旧状态、
 * 点进去还可能拿到已不存在的行。这里只存 `{id}`，渲染时现查监控预警 store：
 * 数据刷新弹层跟着变，查不到就明确写「该预警已更新」而不是空白一行。
 */
const sheet = useBottomSheetStore()
const alarm = useAlarmStore()
const sub = useSubpageStore()
const shell = useShellStore()

interface Row {
  key: string
  id: string
  /** 具体报警名 */
  title: string
  /** 点位 · 时间 */
  sub: string
  /** 待处理 / 已完成 / — */
  status: string
  /** 数据已不在 store 里（刷新后失效） */
  missing: boolean
}

const rows = computed<Row[]>(() => {
  const list = sheet.view?.items ?? []
  return list.map((it) => {
    const a = alarm.byId(it.id)
    if (!a) {
      return { key: `a:${it.id}`, id: it.id, title: '监控预警', sub: '', status: '—', missing: true }
    }
    return {
      key: `a:${it.id}`,
      id: it.id,
      title: a.type,
      sub: `${a.at.slice(5, 16)} · ${placeOf(a)}`,
      status: a.handleStatus === 1 ? '已完成' : '待处理',
      missing: false,
    }
  })
})

/**
 * 打开一条预警的详情，返回目标统一是首页 —— 这个弹层是「从首页地图点进来的」，
 * 与首页撒点直接点进详情同一语义（`openAlarmDetail(id, false)`），
 * 返回不该落到某张从未打开过的列表。
 */
function open(id: string): void {
  if (!alarm.byId(id)) {
    shell.showToast('该预警已更新，请稍后重试', 'warn')
    return
  }
  sheet.close()
  sub.openAlarmDetail(id, false)
}
</script>

<template>
  <div class="pin-sheet">
    <p v-if="sheet.view?.note" class="pin-sheet-note">{{ sheet.view.note }}</p>

    <button
      v-for="r in rows"
      :key="r.key"
      class="pin-sheet-row"
      :class="{ 'is-missing': r.missing }"
      type="button"
      @click="open(r.id)"
    >
      <i class="pin-sheet-dot" aria-hidden="true"></i>
      <span class="pin-sheet-main">
        <strong>{{ r.title }}</strong>
        <em>{{ r.missing ? '该预警已更新，请稍后重试' : r.sub }}</em>
      </span>
      <span class="pin-sheet-tag" :class="{ done: r.status === '已完成' }">{{ r.status }}</span>
      <svg class="pin-sheet-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
    </button>

    <div v-if="!rows.length" class="data-empty">
      <p>该点位暂无预警</p>
    </div>
  </div>
</template>
