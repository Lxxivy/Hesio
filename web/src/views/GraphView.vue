<script setup>
import { computed } from 'vue'
import Icon from '@/components/Icon.vue'
import StatusPill from '@/components/StatusPill.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import { items } from '@/mock/data'

const W = 206
const H = 62

const nodes = [
  { id: 'HE-0140', x: 24, y: 52, tag: '前置' },
  { id: 'HE-0135', x: 24, y: 152, tag: '前置' },
  { id: 'HE-0125', x: 24, y: 252, tag: '前置' },
  { id: 'HE-0144', x: 24, y: 352, tag: '前置' },
  { id: 'HE-0138', x: 300, y: 100, tag: '相关' },
  { id: 'HE-0142', x: 300, y: 258, tag: '当前', selected: true },
  { id: 'HE-0160', x: 300, y: 416, tag: '相关' },
  { id: 'HE-0146', x: 576, y: 52, tag: '下游' },
  { id: 'HE-0148', x: 576, y: 152, tag: '下游' },
  { id: 'HE-0159', x: 576, y: 252, tag: '下游' },
  { id: 'HE-0153', x: 576, y: 416, tag: '下游' },
]

const edges = [
  ['HE-0140', 'HE-0142'],
  ['HE-0135', 'HE-0142'],
  ['HE-0125', 'HE-0142'],
  ['HE-0144', 'HE-0142'],
  ['HE-0140', 'HE-0138'],
  ['HE-0125', 'HE-0160'],
  ['HE-0142', 'HE-0146'],
  ['HE-0142', 'HE-0148'],
  ['HE-0138', 'HE-0146'],
  ['HE-0146', 'HE-0159'],
  ['HE-0142', 'HE-0153'],
  ['HE-0148', 'HE-0153'],
]

const byId = (id) => items.find((i) => i.id === id) || { title: id, code: id, status: 'todo', owner: '', type: '任务' }

const pos = (id) => nodes.find((n) => n.id === id)

const focused = computed(() => new Set(['HE-0142', 'HE-0140', 'HE-0135', 'HE-0125', 'HE-0144', 'HE-0146', 'HE-0148', 'HE-0153']))

const paths = computed(() =>
  edges.map(([a, b]) => {
    const A = pos(a)
    const B = pos(b)
    const x1 = A.x + W
    const y1 = A.y + H / 2
    const x2 = B.x
    const y2 = B.y + H / 2
    const mid = x1 + (x2 - x1) / 2
    const d =
      x2 > x1
        ? `M ${x1} ${y1} H ${mid} V ${y2} H ${x2}`
        : `M ${x1} ${y1} H ${mid} V ${y2} H ${x2}`
    return { d, hot: focused.value.has(a) && focused.value.has(b), id: a + b }
  }),
)

const cur = byId('HE-0142')
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <i class="p-dot" />
          <span>Hesio v1.0 内测</span>
          <i class="sep" />
          <span class="muted">以 HE-0142 为中心</span>
        </div>
        <h1 class="page-title">事项关系图</h1>
        <p class="page-sub">箭头方向表示「下游依赖于上游」。默认只看两层，展开前会先计算是否会成环。</p>
      </div>

      <div class="page-actions">
        <button class="btn">
          <Icon name="eye" :size="14" />
          只看两层
        </button>
        <button class="btn">
          <Icon name="link" :size="14" />
          新建依赖
        </button>
      </div>
    </div>

    <div class="toolbar">
      <ProjectViewTabs />

      <div class="scope">
        <span class="muted-3">聚焦</span>
        <span class="num">HE-0142</span>
      </div>

      <div class="toolbar-right">
        <router-link to="/item/HE-0142" class="btn btn--sm btn--ghost">
          <Icon name="arrowRight" :size="13" />
          回到事项详情
        </router-link>
      </div>
    </div>

    <div class="cols">
      <!-- 图区 -->
      <section class="canvas card">
        <header class="cv-head">
          <div class="cv-legend">
            <span><i class="lg lg--up" />上游（我依赖）</span>
            <span><i class="lg lg--down" />下游（依赖我）</span>
            <span><i class="lg lg--rel" />相关</span>
          </div>
          <div class="cv-tools">
            <span class="cv-zoom num">100%</span>
            <button class="btn btn--sm btn--ghost"><Icon name="refresh" :size="13" /></button>
            <button class="btn btn--sm btn--ghost"><Icon name="more" :size="13" /></button>
          </div>
        </header>

        <div class="cv-body">
          <svg class="edges" viewBox="0 0 800 520" preserveAspectRatio="xMidYMin meet">
            <path
              v-for="p in paths"
              :key="p.id"
              :d="p.d"
              :class="['edge', { 'is-hot': p.hot }]"
            />
          </svg>

          <div
            v-for="n in nodes"
            :key="n.id"
            class="gnode"
            :class="[`gnode--${n.tag === '前置' ? 'up' : n.tag === '下游' ? 'down' : n.tag === '当前' ? 'cur' : 'rel'}`, { 'is-selected': n.selected }]"
            :style="{ left: n.x + 'px', top: n.y + 'px', width: W + 'px', height: H + 'px' }"
          >
            <div class="gn-top">
              <span class="gn-code num">{{ n.id }}</span>
              <span class="gn-tag">{{ n.tag }}</span>
            </div>
            <div class="gn-title">{{ byId(n.id).title }}</div>
            <div class="gn-foot">
              <PersonAvatar :name="byId(n.id).owner" :size="16" />
              <StatusPill :status="byId(n.id).status" />
              <span v-if="byId(n.id).blocked" class="gn-block"><Icon name="block" :size="11" />阻塞</span>
            </div>
          </div>
        </div>

        <footer class="cv-foot">
          <span>11 个事项 · 12 条依赖</span>
          <span class="muted-3">拖动画布平移 · 滚轮缩放 · 点击节点查看详情</span>
        </footer>
      </section>

      <!-- 右栏：影响分析 -->
      <aside class="side">
        <div class="side-scroll">
          <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">影响分析</h3>
            <StatusPill status="block" />
          </header>
          <div class="panel-body">
            <div class="focus">
              <span class="focus-code num">{{ cur.code }}</span>
              <h4>{{ cur.title }}</h4>
              <div class="focus-meta">
                <PersonAvatar :name="cur.owner" :size="18" />
                <span>{{ cur.owner }}</span>
                <i class="sep" />
                <span>计划 {{ cur.due }}</span>
              </div>
            </div>

            <div class="kvs">
              <div class="kv"><span class="kv-k">位置</span><span class="kv-v">开发阶段 · 第 3 层</span></div>
              <div class="kv"><span class="kv-k">前置事项</span><span class="kv-v">4 项（1 项已完成）</span></div>
              <div class="kv"><span class="kv-k">下游事项</span><span class="kv-v">4 项</span></div>
              <div class="kv"><span class="kv-k">最长下游路径</span><span class="kv-v">6 天 · 3 跳</span></div>
              <div class="kv"><span class="kv-k">里程碑风险</span><span class="kv-v risk">M-03 可能顺延</span></div>
            </div>

            <div class="path">
              <span class="path-label">关键路径</span>
              <div class="path-chain">
                <span class="pc">HE-0142</span>
                <Icon name="chevronRight" :size="12" />
                <span class="pc">HE-0148</span>
                <Icon name="chevronRight" :size="12" />
                <span class="pc">HE-0153</span>
                <Icon name="chevronRight" :size="12" />
                <span class="pc pc--ms">M-03</span>
              </div>
            </div>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">当前阻塞</h3>
            <span class="panel-note">11-18 登记</span>
          </header>
          <div class="panel-body">
            <p class="block-txt">{{ cur.blockReason }}</p>
            <div class="block-meta">
              <span>阻塞人：林夏</span>
              <span>影响：验收无法开始</span>
            </div>
          </div>
        </section>
        </div>

        <section class="panel">
          <div class="panel-body actions">
            <button class="btn btn--primary">
              <Icon name="flag" :size="14" />
              登记阻塞
            </button>
            <button class="btn">
              <Icon name="calendar" :size="14" />
              发起计划变更
            </button>
          </div>
        </section>
      </aside>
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
  background: var(--brand);
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 auto;
}

.scope {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--txt-2);
}

.toolbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.tip {
  font-size: 11.5px;
}

.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 348px;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.canvas {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.cv-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
  flex: 0 0 auto;
}

.cv-legend {
  display: flex;
  gap: 16px;
  font-size: 11px;
  color: var(--txt-3);
}

.cv-legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lg {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}

.lg--up { background: var(--st-todo-fg); }
.lg--down { background: var(--st-done-fg); }
.lg--rel { background: var(--txt-3); }

.cv-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}

.cv-zoom {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--txt-3);
  margin-right: 4px;
}

.cv-body {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  padding: 18px;
  overflow: hidden;
  background-image: radial-gradient(var(--hairline) 1px, transparent 1px);
  background-size: 16px 16px;
}

.edges {
  position: absolute;
  inset: 18px;
  width: calc(100% - 36px);
  height: calc(100% - 36px);
  pointer-events: none;
}

.edge {
  fill: none;
  stroke: var(--edge-line);
  stroke-width: 1.4;
  stroke-linejoin: round;
}

.edge.is-hot {
  stroke: var(--edge-line-strong);
}

.gnode {
  position: absolute;
  display: flex;
  flex-direction: column;
  padding: 10px 12px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-card);
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.gnode:hover {
  border-color: var(--line-2);
  background: var(--bg-card-2);
}

.gnode--up { border-left: 2px solid var(--st-todo-fg); }
.gnode--down { border-left: 2px solid var(--st-done-fg); }
.gnode--rel { border-left: 2px solid var(--line-2); }

.gnode--cur.is-selected {
  border-color: var(--edge-line-strong);
  border-left: 2px solid var(--st-block-fg);
  background: var(--bg-card-2);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 10%, transparent);
}

.gn-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.gn-code {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--txt-3);
}

.gn-tag {
  font-size: 9.5px;
  color: var(--txt-3);
  padding: 0 5px;
  border-radius: var(--r-xs);
  background: var(--hairline);
}

.gn-title {
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--txt);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.gn-foot {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: auto;
  padding-top: 6px;
}

.gn-block {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 9.5px;
  color: var(--st-block-fg);
}

.cv-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-top: 1px solid var(--line);
  font-size: 11px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.side {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  gap: 14px;
  min-height: 0;
}

.side-scroll {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  overflow-y: auto;
  mask-image: linear-gradient(180deg, #000 calc(100% - 16px), transparent);
}

/* 卡片不许被压扁：高度不够时让整栏滚动，而不是把卡片内容裁掉 */
.side-scroll > * {
  flex: 0 0 auto;
}

.focus-code {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--st-block-fg);
}

.focus h4 {
  margin-top: 6px;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
}

.focus-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.kvs {
  margin-top: 14px;
  border-top: 1px solid var(--line);
}

.kv {
  padding: 8px 0;
}

.risk {
  color: var(--st-block-fg);
}

.path {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.path-label {
  font-size: 11px;
  color: var(--txt-3);
}

.path-chain {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 9px;
  color: var(--txt-3);
}

.pc {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-2);
}

.pc--ms {
  background: var(--st-ms-bg);
  color: var(--st-ms-fg);
}

.block-txt {
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--txt-2);
}

.block-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 12px;
  font-size: 11px;
  color: var(--txt-3);
}

.actions {
  display: flex;
  gap: 8px;
}

.actions .btn {
  flex: 1 1 0;
}
</style>
