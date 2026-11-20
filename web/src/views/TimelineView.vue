<script setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'
import StatusPill from '@/components/StatusPill.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import { items, milestones, stageWindow, projects } from '@/mock/data'

const route = useRoute()
const projectId = computed(() => route.params.projectId || 'hesio')
const project = computed(() => projects.find((p) => p.id === projectId.value) || projects[0])

const DAY = 34
const days = stageWindow.days

const label = ref('事项')
const zoom = ref('日')

const start = new Date(2026, 10, 8)
const dayCells = computed(() =>
  Array.from({ length: days }, (_, i) => {
    const d = new Date(start)
    d.setDate(d.getDate() + i)
    const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()]
    return {
      i,
      md: `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`,
      wd: `周${wd}`,
      weekend: d.getDay() === 0 || d.getDay() === 6,
    }
  }),
)

const rows = computed(() =>
  items
    .filter((i) => i.projectId === projectId.value && i.type !== '决策')
    .sort((a, b) => a.startDay - b.startDay)
    .map((i) => ({
      ...i,
      left: i.startDay * DAY,
      width: Math.max((i.endDay - i.startDay + 1) * DAY - 6, 30),
    })),
)

const todayX = stageWindow.today * DAY + DAY / 2
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <i class="p-dot" :style="{ background: project.color }" />
          <span>{{ project.name }}</span>
          <i class="sep" />
          <span class="muted">{{ stageWindow.start }} → {{ stageWindow.end }}</span>
        </div>
        <h1 class="page-title">项目时间轴</h1>
        <p class="page-sub">同一份事项数据的计划视图：拖动任务条或调整工期都会生成计划变更申请，不直接改动计划。</p>
      </div>

      <div class="page-actions">
        <button class="btn">
          <Icon name="calendar" :size="14" />
          11-08 → 12-01
        </button>
        <button class="btn btn--primary">
          <Icon name="plus" :size="14" />
          新建事项
        </button>
      </div>
    </div>

    <div class="toolbar">
      <ProjectViewTabs />

      <div class="filters">
        <div class="segment">
          <button v-for="l in ['事项', '负责人']" :key="l" :class="{ 'is-active': label === l }" @click="label = l">
            {{ l }}
          </button>
        </div>
        <div class="segment">
          <button v-for="z in ['日', '周']" :key="z" :class="{ 'is-active': zoom === z }" @click="zoom = z">
            {{ z }}
          </button>
        </div>
      </div>

      <div class="legend">
        <span><i class="lg lg--todo" />待开始</span>
        <span><i class="lg lg--doing" />处理中</span>
        <span><i class="lg lg--review" />待验收</span>
        <span><i class="lg lg--done" />已完成</span>
        <span><i class="lg lg--ms" />里程碑</span>
      </div>
    </div>

    <div class="tl card">
      <div class="tl-scroll scroll-y">
        <!-- 表头 -->
        <div class="tl-head">
          <div class="tl-label-col">
            <span class="th">{{ label }}</span>
          </div>
          <div class="tl-days">
            <div v-for="d in dayCells" :key="d.i" class="tl-day" :class="{ 'is-weekend': d.weekend }">
              <b>{{ d.md.slice(3) }}</b>
              <i>{{ d.wd }}</i>
            </div>
          </div>
        </div>

        <!-- 里程碑行 -->
        <div class="tl-row tl-row--ms">
          <div class="tl-label-col">
            <span class="ms-label">
              <Icon name="flag" :size="13" />
              里程碑
            </span>
          </div>
          <div class="tl-track" :style="{ width: days * DAY + 'px' }">
            <div
              v-for="m in milestones"
              :key="m.id"
              class="ms-pin"
              :class="{ 'is-done': m.reached }"
              :style="{ left: m.day * DAY + DAY / 2 - 6 + 'px' }"
            >
              <i class="ms-dia" />
              <span class="ms-cap">{{ m.name }}</span>
            </div>
            <div class="today-line" :style="{ left: todayX + 'px' }" />
          </div>
        </div>

        <!-- 任务行 -->
        <div
          v-for="r in rows"
          :key="r.id"
          class="tl-row"
          :class="{ 'is-blocked': r.blocked }"
        >
          <div class="tl-label-col">
            <span class="rw-code num">{{ r.code }}</span>
            <span class="rw-title" :title="r.title">{{ r.title }}</span>
            <PersonAvatar :name="r.owner" :size="18" />
          </div>
          <div class="tl-track" :style="{ width: days * DAY + 'px' }">
            <i v-for="d in dayCells" :key="d.i" class="grid-cell" :class="{ 'is-weekend': d.weekend }" :style="{ left: d.i * DAY + 'px' }" />
            <div class="today-line" :style="{ left: todayX + 'px' }" />
            <router-link
              :to="`/item/${r.id}`"
              class="tl-bar"
              :class="`bar--${r.status}`"
              :style="{ left: r.left + 'px', width: r.width + 'px' }"
            >
              <span class="tl-bar-txt">{{ r.title }}</span>
              <i v-if="r.blocked" class="tl-bar-block" />
            </router-link>
          </div>
        </div>
      </div>
    </div>

    <div class="note note--info tl-note">
      <Icon name="sparkle" :size="14" />
      <span>
        蓝色竖线为「今天」；带红色左边界的事项存在阻塞，其计划时间可能因阻塞而顺延，调整需走计划变更流程并通知下游负责人。
      </span>
    </div>
  </div>
</template>

<style scoped>
.crumb-line {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 9px;
  font-size: 12px;
  color: var(--txt-2);
}

.p-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 auto;
}

.seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 11px;
  border-radius: var(--r-sm);
  font-size: 12px;
  color: var(--txt-3);
}

.seg-btn:hover {
  color: var(--txt-2);
}

.seg-btn.is-active {
  background: var(--bg-card-2);
  color: var(--txt);
}

.filters {
  display: flex;
  gap: 8px;
}

.legend {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 11px;
  color: var(--txt-3);
}

.legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lg {
  width: 10px;
  height: 6px;
  border-radius: 2px;
}

.lg--todo { background: var(--st-todo-fg); }
.lg--doing { background: var(--st-doing-fg); }
.lg--review { background: var(--st-review-fg); }
.lg--done { background: var(--st-done-fg); }
.lg--ms {
  width: 7px;
  height: 7px;
  transform: rotate(45deg);
  background: var(--st-ms-fg);
}

.tl {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.tl-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 14px), transparent 100%);
  mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 14px), transparent 100%);
}

.tl-head {
  display: flex;
  position: sticky;
  top: 0;
  z-index: 3;
  background: var(--bg-card);
  border-bottom: 1px solid var(--line);
}

.tl-label-col {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 252px;
  flex: 0 0 252px;
  padding: 0 14px;
  border-right: 1px solid var(--line);
  background: var(--bg-card);
}

.tl-head .tl-label-col {
  height: 48px;
}

.th {
  font-size: 11.5px;
  color: var(--txt-3);
}

.tl-days {
  position: relative;
  display: flex;
  height: 48px;
}

.tl-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 34px;
  flex: 0 0 34px;
  border-right: 1px solid var(--hairline);
}

.tl-day b {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 400;
  color: var(--txt-2);
}

.tl-day i {
  font-size: 9px;
  font-style: normal;
  color: var(--txt-3);
}

.tl-day.is-weekend b {
  color: var(--txt-3);
}

.tl-day.is-weekend {
  background: var(--hairline);
}

.tl-today-flag {
  position: absolute;
  top: 4px;
  transform: translateX(-50%);
  font-size: 9px;
  color: var(--brand);
  background: var(--brand-soft);
  padding: 1px 5px;
  border-radius: var(--r-xs);
}

.tl-row {
  display: flex;
  border-bottom: 1px solid var(--line);
}

.tl-row:hover {
  background: var(--hairline);
}

.tl-row .tl-label-col {
  height: 40px;
}

.tl-row--ms .tl-label-col {
  height: 44px;
}

.tl-row--ms {
  background: var(--bg-sunken);
}

.ms-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--st-ms-fg);
}

.tl-track {
  position: relative;
  height: 40px;
  flex: 0 0 auto;
}

.tl-row--ms .tl-track {
  height: 44px;
}

.grid-cell {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 38px;
  border-right: 1px solid var(--hairline);
}

.grid-cell.is-weekend {
  background: var(--hairline);
}

.today-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--brand);
  opacity: 0.55;
}

.tl-bar {
  position: absolute;
  top: 9px;
  height: 22px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  font-size: 10.5px;
  overflow: hidden;
  border: 1px solid transparent;
  transition: filter 0.15s, transform 0.15s;
}

.tl-bar:hover {
  filter: brightness(1.18);
  transform: translateY(-1px);
}

.bar--todo {
  background: var(--st-todo-bg);
  color: var(--st-todo-fg);
  border-color: var(--track-todo);
}

.bar--doing {
  background: var(--st-doing-bg);
  color: var(--st-doing-fg);
  border-color: var(--track-doing);
}

.bar--review {
  background: var(--st-review-bg);
  color: var(--st-review-fg);
  border-color: var(--track-review);
}

.bar--done {
  background: var(--st-done-bg);
  color: var(--st-done-fg);
  border-color: var(--ok-line);
}

.tl-bar-txt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tl-bar-block {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--st-block-fg);
}

.ms-pin {
  position: absolute;
  top: 9px;
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--txt-3);
}

.ms-dia {
  width: 8px;
  height: 8px;
  transform: rotate(45deg);
  border: 1px solid var(--st-ms-fg);
  background: transparent;
  flex: 0 0 auto;
}

.ms-pin.is-done .ms-dia {
  background: var(--st-ms-fg);
}

.ms-cap {
  font-size: 9.5px;
  white-space: nowrap;
  transform: translateY(-11px);
}

.rw-code {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.rw-title {
  flex: 1 1 auto;
  font-size: 11.5px;
  color: var(--txt-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tl-row.is-blocked .rw-title {
  color: var(--txt);
}

.tl-note {
  flex: 0 0 auto;
}
</style>
