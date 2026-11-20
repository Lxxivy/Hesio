<script setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import { items, boardColumns, projects } from '@/mock/data'

const route = useRoute()
const projectId = computed(() => route.params.projectId || 'hesio')
const project = computed(() => projects.find((p) => p.id === projectId.value) || projects[0])

const filter = ref('all')
const onlyMine = ref(false)

const visible = computed(() => {
  let list = items.filter((i) => i.projectId === projectId.value)
  if (filter.value === 'blocked') list = list.filter((i) => i.blocked)
  if (onlyMine.value) list = list.filter((i) => i.owner === '陈晓豪')
  return list
})

const columns = computed(() =>
  boardColumns.map((c) => ({ ...c, list: visible.value.filter((i) => i.status === c.status) })),
)

const total = computed(() => visible.value.length)

function doneCount(it) {
  return it.acceptance.filter((a) => a.done).length
}

function typeTone(t) {
  return t === '问题' ? 'is-issue' : t === '决策' ? 'is-dec' : ''
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <span>{{ project.name }}</span>
          <i class="sep" />
          <span class="muted">{{ project.currentStage }}阶段</span>
        </div>
        <h1 class="page-title">工作事项看板</h1>
        <p class="page-sub">{{ project.goal }}</p>
      </div>

      <div class="page-actions">
        <div class="avatars members">
          <PersonAvatar v-for="m in project.members" :key="m" :name="m" :size="24" />
          <span class="more-members num">+2</span>
        </div>
        <button class="btn">
          <Icon name="download" :size="14" />
          导出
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
        <button class="chip" :class="{ 'is-active': filter === 'all' }" @click="filter = 'all'">
          全部阶段
          <i class="chip-n num">{{ total }}</i>
        </button>
        <button class="chip" :class="{ 'is-active': onlyMine }" @click="onlyMine = !onlyMine">
          仅我负责
        </button>
        <button
          class="chip"
          :class="{ 'is-active': filter === 'blocked' }"
          @click="filter = filter === 'blocked' ? 'all' : 'blocked'"
        >
          有阻塞
        </button>
      </div>

      <div class="toolbar-right">
        <button class="btn btn--sm btn--ghost">
          <Icon name="sort" :size="13" />
          优先级
        </button>
        <button class="btn btn--sm btn--ghost">
          <Icon name="more" :size="14" />
        </button>
      </div>
    </div>

    <div class="board">
      <section v-for="col in columns" :key="col.key" class="col">
        <header class="col-head">
          <span class="col-title">{{ col.title }}</span>
          <span class="col-count num">{{ col.list.length }}</span>
          <button class="col-add" title="在此列新建">
            <Icon name="plus" :size="13" />
          </button>
        </header>

        <div class="col-body scroll-y">
          <router-link
            v-for="it in col.list"
            :key="it.id"
            :to="`/item/${it.id}`"
            class="kcard"
            :class="{ 'is-blocked': it.blocked }"
          >
            <div class="kc-top">
              <span class="kc-code num">{{ it.code }}</span>
              <span class="kc-type" :class="typeTone(it.type)">{{ it.type }}</span>
              <span v-if="it.blocked" class="kc-block">阻塞</span>
            </div>

            <h4 class="kc-title">{{ it.title }}</h4>

            <div class="kc-foot">
              <PersonAvatar :name="it.owner" :size="20" />
              <span class="kc-meta">{{ it.stage }}</span>
              <span class="dot">·</span>
              <span class="kc-meta num">{{ doneCount(it) }}/{{ it.acceptance.length }} 验收</span>
              <span class="kc-spacer" />
              <span class="kc-due num" :class="{ 'is-late': it.blocked }">{{ it.due }}</span>
            </div>
          </router-link>

          <button class="col-new">
            <Icon name="plus" :size="13" />
            添加事项
          </button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.crumb-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--txt-2);
}

.members {
  align-items: center;
  margin-right: 4px;
}

.more-members {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  margin-left: -6px;
  border-radius: 50%;
  border: 1px solid var(--line);
  background: var(--bg-card);
  font-size: 10px;
  color: var(--txt-3);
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
  padding: 0 10px;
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
  align-items: center;
  gap: 8px;
}

.chip-n {
  font-style: normal;
  font-size: 10.5px;
  color: var(--txt-3);
}

.toolbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
}

.board {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  flex: 1 1 auto;
  min-height: 0;
}

.col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-radius: var(--r-xl);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
  overflow: hidden;
}

.col-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  flex: 0 0 auto;
  border-bottom: 1px solid var(--line);
}

.col-title {
  font-size: 12.5px;
  color: var(--txt-2);
}

.col-count {
  font-size: 10.5px;
  color: var(--txt-3);
}

.col-add {
  margin-left: auto;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.col-add:hover {
  background: var(--bg-card);
  color: var(--txt);
}

.col-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 12px), transparent 100%);
  -webkit-mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 12px), transparent 100%);
}

.col-body .kcard,
.col-body .col-new {
  flex: 0 0 auto;
}

.kcard {
  position: relative;
  display: block;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-card);
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.kcard:hover {
  border-color: var(--line-2);
  background: var(--bg-card-2);
}

/* 阻塞卡片：行首一条发丝线，不描整圈 */
.kcard.is-blocked::before {
  content: "";
  position: absolute;
  left: 0;
  top: 12px;
  bottom: 12px;
  width: 2px;
  background: var(--st-block-fg);
}

.kc-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.kc-code {
  font-size: 10.5px;
  color: var(--txt-3);
}

.kc-type {
  font-size: 10.5px;
  color: var(--txt-3);
}

.kc-type.is-issue {
  color: var(--type-issue);
}

.kc-type.is-dec {
  color: var(--type-dec);
}

.kc-block {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--st-block-fg);
}

.kc-title {
  margin-top: 6px;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  color: var(--txt);
}

.kc-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.kc-meta {
  font-size: 10.5px;
  color: var(--txt-3);
}

.dot {
  color: var(--txt-3);
  opacity: 0.6;
  font-size: 10.5px;
}

.kc-spacer {
  flex: 1 1 auto;
}

.kc-due {
  font-size: 10.5px;
  color: var(--txt-3);
}

.kc-due.is-late {
  color: var(--st-block-fg);
}

.col-new {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  border-radius: var(--r-md);
  border: 1px dashed var(--line);
  font-size: 11.5px;
  color: var(--txt-3);
  transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.col-new:hover {
  border-color: var(--line-2);
  color: var(--txt-2);
}
</style>
