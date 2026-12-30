<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import StatusPill from '@/components/StatusPill.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { itemsApi, projectsApi } from '@/api'
import { useAuth } from '@/composables/useAuth'

/**
 * 事项关系图（live）：节点与依赖来自 /api/items（ItemDto.dependsOn / downstream），
 * 焦点事项的直接下游再用 GET /api/items/:id/downstream 校验并高亮。
 * 焦点与展开层数写在 URL query（focus / depth），点击节点进入事项详情。
 */
const CARD_W = 156
const CARD_H = 64
const COL_GAP = 30
const ROW_GAP = 14
const PAD = 16

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const me = computed(() => auth.user.value)

const projectId = computed(() => String(route.params.projectId || 'hesio'))
const state = reactive({
  loading: true,
  error: '',
  project: null,
  items: [],
})
const directDownstream = ref([])
const directDownstreamId = ref('')
const downstreamError = ref('')
const impact = ref(null)
const impactLoading = ref(false)
const impactError = ref('')
let impactSeq = 0

const RISK_KIND_LABEL = {
  blocked: '阻塞',
  convergence: '依赖汇合',
  branching: '多路分支',
}
const SCHEDULE_LABEL = {
  done: '焦点已完成',
  cancelled: '焦点已取消',
  clear: '下游均已完成',
  conflict: '排期冲突',
  undetermined: '排期待确认',
  ordered: '日期顺序正常',
}

const queryFocus = computed(() =>
  typeof route.query.focus === 'string' ? route.query.focus : '',
)
const depth = computed(() => (route.query.depth === '1' ? 1 : 2))

function setQuery(patch) {
  const next = { ...route.query }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '' || value === false) {
      delete next[key]
    } else {
      next[key] = String(value)
    }
  }
  router.replace({ path: route.path, query: next })
}

async function fetchAllItems(query) {
  const collected = []
  let current = 1
  let total = Infinity
  while (collected.length < total && current <= 20) {
    const data = await itemsApi.listItems({ ...query, page: current, pageSize: 100 })
    const batch = Array.isArray(data?.items) ? data.items : []
    total = Number(data?.total ?? batch.length)
    collected.push(...batch)
    if (!batch.length) break
    current += 1
  }
  return collected
}

async function load() {
  state.loading = true
  state.error = ''
  impactSeq += 1
  impact.value = null
  impactError.value = ''
  impactLoading.value = false
  try {
    const [project, items] = await Promise.all([
      projectsApi.getProject(projectId.value),
      fetchAllItems({ project: projectId.value }),
    ])
    state.project = project
    state.items = items
    if (!queryFocus.value && focusId.value) setQuery({ focus: focusId.value })
  } catch (error) {
    state.error = error?.message || '关系图加载失败'
    state.project = null
    state.items = []
    directDownstream.value = []
  } finally {
    state.loading = false
  }
}

async function loadDownstream() {
  const id = focusId.value
  directDownstreamId.value = id
  directDownstream.value = []
  downstreamError.value = ''
  if (!id) return
  try {
    const data = await itemsApi.listDownstream(id)
    if (directDownstreamId.value !== id) return
    directDownstream.value = Array.isArray(data?.items)
      ? data.items.map((item) => item.id)
      : []
  } catch (error) {
    if (directDownstreamId.value !== id) return
    downstreamError.value =
      error?.message || '下游接口暂不可用，改用事项自带的下游列表'
  }
}

async function loadImpact(targetId = focusId.value) {
  const seq = ++impactSeq
  impact.value = null
  impactError.value = ''
  if (!targetId) {
    impactLoading.value = false
    return
  }
  impactLoading.value = true
  try {
    const data = await itemsApi.getImpact(targetId)
    if (seq !== impactSeq) return
    impact.value = data
  } catch (error) {
    if (seq !== impactSeq) return
    impactError.value = error?.message || '影响分析数据暂不可用'
  } finally {
    if (seq === impactSeq) impactLoading.value = false
  }
}

watch(projectId, () => load(), { immediate: true })

const itemsById = computed(() => new Map(state.items.map((item) => [item.id, item])))

const fallbackFocus = computed(() => {
  const blocked = state.items.find((item) => item.blocked && item.type !== 'milestone')
  const work = state.items.find((item) => item.type !== 'milestone')
  return (blocked || work || state.items[0])?.id || ''
})

const focusId = computed(() => {
  if (queryFocus.value && itemsById.value.has(queryFocus.value)) return queryFocus.value
  return fallbackFocus.value
})

watch(focusId, () => {
  if (state.items.length) {
    loadDownstream()
    loadImpact()
  }
})

const focusItem = computed(() => itemsById.value.get(focusId.value) || null)
const projectEmpty = computed(() => !state.loading && !state.error && !state.items.length)
const canWrite = computed(() => state.project && state.project.role !== 'viewer' && state.project.status !== 'archived')
const isMyFocus = computed(() => !!me.value && focusItem.value?.owner?.id === me.value.id)

const myFocusTarget = computed(() => {
  const userId = me.value?.id
  if (!userId) return null
  const mine = state.items
    .filter(
      (item) =>
        item.type !== 'milestone' && item.status !== 'cancelled' && item.owner?.id === userId,
    )
    .sort((a, b) => {
      const blocked = Number(!!b.blocked) - Number(!!a.blocked)
      if (blocked) return blocked
      const done = Number(a.status === 'done') - Number(b.status === 'done')
      if (done) return done
      return byCode(a.code, b.code)
    })
  return mine[0] || null
})

function focusMyTasks() {
  if (myFocusTarget.value) setQuery({ focus: myFocusTarget.value.id })
}

const depMap = computed(() => {
  const map = new Map()
  for (const item of state.items) {
    map.set(
      item.id,
      (item.dependsOn || []).map((ref) => ref.id).filter((id) => itemsById.value.has(id)),
    )
  }
  return map
})

const downMap = computed(() => {
  const map = new Map()
  for (const item of state.items) {
    map.set(
      item.id,
      (item.downstream || []).map((ref) => ref.id).filter((id) => itemsById.value.has(id)),
    )
  }
  return map
})

function downstreamOf(id) {
  const base = downMap.value.get(id) || []
  if (id === focusId.value && directDownstreamId.value === id && directDownstream.value.length) {
    return Array.from(new Set([...base, ...directDownstream.value]))
  }
  return base
}

function byCode(a, b) {
  return String(a).localeCompare(String(b))
}

function buildLevels(startId, direction, maxDepth) {
  const levels = []
  const seen = new Set([startId])
  let frontier = [startId]
  for (let level = 1; level <= maxDepth; level += 1) {
    const next = []
    for (const id of frontier) {
      const neighbors = direction === 'up' ? depMap.value.get(id) || [] : downstreamOf(id)
      for (const neighbor of neighbors) {
        if (!seen.has(neighbor)) {
          seen.add(neighbor)
          next.push(neighbor)
        }
      }
    }
    if (!next.length) break
    levels.push({ depth: level, ids: [...next].sort(byCode) })
    frontier = next
  }
  return levels
}

const upLevels = computed(() => buildLevels(focusId.value, 'up', depth.value))
const downLevels = computed(() => buildLevels(focusId.value, 'down', depth.value))

const columns = computed(() => {
  const list = []
  for (const level of [...upLevels.value].reverse()) {
    list.push({ role: 'up', depth: level.depth, ids: level.ids })
  }
  list.push({ role: 'focus', depth: 0, ids: [focusId.value].filter(Boolean) })
  for (const level of downLevels.value) {
    list.push({ role: 'down', depth: level.depth, ids: level.ids })
  }
  return list
})

const layout = computed(() => {
  const cols = columns.value
  const maxCount = Math.max(1, ...cols.map((column) => column.ids.length))
  const innerHeight = maxCount * (CARD_H + ROW_GAP) - ROW_GAP
  const height = Math.max(500, PAD * 2 + innerHeight)
  const width = Math.max(
    680,
    PAD * 2 + cols.length * CARD_W + Math.max(0, cols.length - 1) * COL_GAP,
  )
  const positions = new Map()
  cols.forEach((column, index) => {
    const x = PAD + index * (CARD_W + COL_GAP)
    const columnHeight = column.ids.length * (CARD_H + ROW_GAP) - ROW_GAP
    const startY = PAD + Math.max(0, (height - PAD * 2 - columnHeight) / 2)
    column.ids.forEach((id, row) => {
      positions.set(id, {
        x,
        y: startY + row * (CARD_H + ROW_GAP),
        role: column.role,
        depth: column.depth,
      })
    })
  })
  return { width, height, positions }
})

const visibleNodes = computed(() => {
  const nodes = []
  for (const [id, position] of layout.value.positions) {
    const item = itemsById.value.get(id)
    if (item) nodes.push({ id, item, ...position })
  }
  return nodes
})

const downstreamHot = computed(() => {
  const set = new Set([focusId.value].filter(Boolean))
  const seen = new Set([focusId.value])
  let frontier = [focusId.value].filter(Boolean)
  let guard = 0
  while (frontier.length && guard < 20) {
    const next = []
    for (const id of frontier) {
      for (const neighbor of downstreamOf(id)) {
        if (!seen.has(neighbor)) {
          seen.add(neighbor)
          set.add(neighbor)
          next.push(neighbor)
        }
      }
    }
    frontier = next
    guard += 1
  }
  return set
})

const edges = computed(() => {
  const list = []
  for (const item of state.items) {
    if (!layout.value.positions.has(item.id)) continue
    for (const dependency of item.dependsOn || []) {
      if (!layout.value.positions.has(dependency.id)) continue
      list.push({
        id: `${dependency.id}->${item.id}`,
        from: dependency.id,
        to: item.id,
        hot:
          downstreamHot.value.has(dependency.id) && downstreamHot.value.has(item.id),
      })
    }
  }
  return list
})

function edgePath(edge) {
  const from = layout.value.positions.get(edge.from)
  const to = layout.value.positions.get(edge.to)
  if (!from || !to) return ''
  const x1 = from.x + CARD_W
  const y1 = from.y + CARD_H / 2
  const x2 = to.x
  const y2 = to.y + CARD_H / 2
  if (x2 <= x1) {
    const midY = Math.max(y1, y2) + 30
    return `M ${x1} ${y1} C ${x1 + 36} ${midY}, ${x2 - 36} ${midY}, ${x2} ${y2}`
  }
  const dx = Math.max(28, (x2 - x1) / 2)
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}

const focusOptions = computed(() =>
  [...state.items].sort((a, b) => byCode(a.code, b.code)),
)

const directDeps = computed(() => focusItem.value?.dependsOn || [])
const doneDeps = computed(
  () => directDeps.value.filter((ref) => ref.status === 'done').length,
)
const directDownCount = computed(() => {
  if (focusItem.value && directDownstreamId.value === focusId.value && directDownstream.value.length) {
    return directDownstream.value.length
  }
  return (focusItem.value?.downstream || []).length
})
const reachableDownCount = computed(() => Math.max(0, downstreamHot.value.size - 1))

function longestDownstreamPath(startId) {
  if (!startId) return []
  const memo = new Map()
  const walk = (id, stack) => {
    if (memo.has(id)) return memo.get(id)
    let best = [id]
    for (const neighbor of downstreamOf(id)) {
      if (stack.has(neighbor)) continue
      const path = walk(neighbor, new Set([...stack, neighbor]))
      if (path.length + 1 > best.length) best = [id, ...path]
    }
    memo.set(id, best)
    return best
  }
  const path = walk(startId, new Set([startId]))
  return path.length > 1 ? path : []
}

const longestPath = computed(() => longestDownstreamPath(focusId.value))

const downstreamMilestones = computed(() =>
  state.items.filter(
    (item) =>
      item.type === 'milestone' &&
      item.id !== focusId.value &&
      downstreamHot.value.has(item.id),
  ),
)

const milestoneRiskText = computed(() => {
  if (!downstreamMilestones.value.length) return '无下游里程碑'
  return downstreamMilestones.value.map((item) => item.code).join('、')
})

function fmtDate(value) {
  const text = typeof value === 'string' ? value.slice(0, 10) : ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  return match ? `${match[2]}-${match[3]}` : '未排期'
}
</script>

<template>
  <div class="page">
    <ArchivedNotice :project="state.project" />
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <i class="p-dot" :style="{ background: state.project?.color || 'var(--brand)' }" />
          <span>{{ state.project?.name || '项目' }}</span>
          <i class="sep" />
          <span class="muted">以 {{ focusItem?.code || '—' }} 为中心</span>
        </div>
        <h1 class="page-title">事项关系图</h1>
        <p class="page-sub">
          箭头方向表示「下游依赖于上游」。默认展开两层；焦点事项的下游由接口校验后高亮。
        </p>
      </div>

      <div class="page-actions">
        <router-link v-if="focusItem" :to="`/item/${focusItem.id}`" class="btn">
          <Icon name="arrowRight" :size="14" />
          回到事项详情
        </router-link>
        <router-link v-if="canWrite" to="/discussions" class="btn">
          <Icon name="chat" :size="14" />
          从讨论转化
        </router-link>
      </div>
    </div>

    <div v-if="state.error" class="note note--warn err-bar">
      <Icon name="alert" :size="14" />
      <span>{{ state.error }}</span>
      <button class="btn btn--sm err-retry" @click="load">重试</button>
    </div>

    <div class="toolbar">
      <ProjectViewTabs />

      <div class="scope">
        <span class="muted-3">聚焦</span>
        <select
          class="select"
          :value="focusId"
          aria-label="选择焦点事项"
          @change="setQuery({ focus: $event.target.value })"
        >
          <option v-for="item in focusOptions" :key="item.id" :value="item.id">
            {{ item.code }} · {{ item.title }}
          </option>
        </select>
      </div>

      <button
        v-if="me"
        type="button"
        class="btn btn--sm my-focus"
        :class="{ 'is-active': isMyFocus }"
        :disabled="!myFocusTarget"
        :title="
          myFocusTarget
            ? `聚焦到本人负责的 ${myFocusTarget.code}`
            : '当前没有本人负责的工作事项'
        "
        @click="focusMyTasks"
      >
        <Icon name="target" :size="13" />
        聚焦我的任务
      </button>

      <div class="segment">
        <button :class="{ 'is-active': depth === 2 }" @click="setQuery({ depth: null })">
          两层
        </button>
        <button :class="{ 'is-active': depth === 1 }" @click="setQuery({ depth: '1' })">
          一层
        </button>
      </div>

      <div class="toolbar-right">
        <span v-if="downstreamError" class="tip muted-3">{{ downstreamError }}</span>
      </div>
    </div>

    <div v-if="state.loading" class="cols">
      <section class="canvas card">
        <div class="cv-head">
          <span class="sk" style="width: 160px; height: 11px" />
          <span class="sk" style="width: 90px; height: 11px" />
        </div>
        <div class="cv-skeleton">
          <span class="sk" style="width: 196px; height: 64px" />
          <span class="sk" style="width: 196px; height: 64px" />
          <span class="sk" style="width: 196px; height: 64px" />
        </div>
      </section>
      <aside class="side">
        <section class="panel">
          <div class="panel-body side-skeleton">
            <span class="sk" style="width: 60%; height: 12px" />
            <span class="sk" style="width: 90%; height: 10px" />
            <span class="sk" style="width: 75%; height: 10px" />
          </div>
        </section>
      </aside>
    </div>

    <div v-else-if="projectEmpty" class="empty-panel card">
      <Icon name="graph" :size="22" />
      <p class="empty-title">项目还没有事项，关系图没有可绘制的节点</p>
      <p class="empty-hint">先创建事项或从讨论转化，依赖关系会出现在这里。</p>
      <div class="empty-actions">
        <router-link
          v-if="canWrite"
          :to="`/project/${projectId}/board?new=1`"
          class="btn btn--primary"
        >
          新建事项
        </router-link>
        <router-link class="btn" to="/discussions">从讨论转化</router-link>
      </div>
    </div>

    <div v-else class="cols">
      <section class="canvas card">
        <header class="cv-head">
          <div class="cv-legend">
            <span><i class="lg lg--up" />上游（我依赖）</span>
            <span><i class="lg lg--cur" />当前</span>
            <span><i class="lg lg--down" />下游（依赖我）</span>
          </div>
          <div class="cv-tools">
            <span class="cv-zoom num">{{ visibleNodes.length }} 个节点</span>
          </div>
        </header>

        <div class="cv-body scroll-y">
          <div
            class="cv-canvas"
            :style="{ width: layout.width + 'px', height: layout.height + 'px' }"
          >
            <svg
              class="edges"
              :width="layout.width"
              :height="layout.height"
              :viewBox="`0 0 ${layout.width} ${layout.height}`"
            >
              <path
                v-for="edge in edges"
                :key="edge.id"
                :d="edgePath(edge)"
                :class="['edge', { 'is-hot': edge.hot }]"
              />
            </svg>

            <router-link
              v-for="node in visibleNodes"
              :key="node.id"
              :to="`/item/${node.id}`"
              class="gnode"
              :class="[
                `gnode--${node.role}`,
                {
                  'is-selected': node.role === 'focus',
                  'is-hot': node.role === 'down',
                  'is-blocked': node.item.blocked,
                },
              ]"
              :style="{
                left: node.x + 'px',
                top: node.y + 'px',
                width: CARD_W + 'px',
                height: CARD_H + 'px',
              }"
              :title="`${node.item.code} · ${node.item.title}`"
            >
              <div class="gn-top">
                <span class="gn-code num">{{ node.item.code }}</span>
                <span class="gn-tag">
                  {{ node.role === 'focus' ? '当前' : node.role === 'up' ? '上游' : '下游' }}
                </span>
              </div>
              <div class="gn-title">{{ node.item.title }}</div>
              <div class="gn-foot">
                <PersonAvatar v-if="node.item.owner" :name="node.item.owner.name" :size="16" />
                <StatusPill :status="node.item.status" />
                <span v-if="node.item.blocked" class="gn-block">
                  <Icon name="block" :size="11" />阻塞
                </span>
              </div>
            </router-link>
          </div>
        </div>

        <footer class="cv-foot">
          <span class="num">{{ visibleNodes.length }} 个事项 · {{ edges.length }} 条依赖</span>
          <span class="muted-3">点击节点查看事项详情 · 箭头方向为上游 → 下游</span>
        </footer>
      </section>

      <aside class="side">
        <div class="side-scroll">
          <div v-if="impactLoading" class="imp-status card" role="status">
            <span class="sk" style="width: 16px; height: 16px; border-radius: 50%" />
            <span>正在分析依赖传导与排期…</span>
          </div>
          <div v-else-if="impactError" class="note note--warn imp-status" role="alert">
            <Icon name="alert" :size="14" />
            <span>{{ impactError }}</span>
            <button class="btn btn--sm impact-retry" @click="loadImpact()">重试</button>
          </div>

          <section v-if="focusItem" class="panel">
            <header class="panel-head">
              <h3 class="panel-title">影响分析</h3>
              <StatusPill :status="focusItem.blocked ? 'block' : focusItem.status" />
            </header>
            <div class="panel-body">
              <div class="focus">
                <span class="focus-code num">{{ focusItem.code }}</span>
                <h4>{{ focusItem.title }}</h4>
                <div class="focus-meta">
                  <PersonAvatar v-if="focusItem.owner" :name="focusItem.owner.name" :size="18" />
                  <span>{{ focusItem.owner?.name || '未指派' }}</span>
                  <i class="sep" />
                  <span class="num">计划 {{ fmtDate(focusItem.dueDate) }}</span>
                </div>
              </div>

              <div class="kvs">
                <div class="kv">
                  <span class="kv-k">阶段</span>
                  <span class="kv-v">{{ focusItem.stage?.name || '未分阶段' }}</span>
                </div>
                <div class="kv">
                  <span class="kv-k">前置事项</span>
                  <span class="kv-v">{{ directDeps.length }} 项（{{ doneDeps }} 项已完成）</span>
                </div>
                <div class="kv">
                  <span class="kv-k">下游事项</span>
                  <span class="kv-v">
                    直接 {{ directDownCount }} 项 · 可达 {{ reachableDownCount }} 项
                  </span>
                </div>
                <div class="kv">
                  <span class="kv-k">最长下游路径</span>
                  <span class="kv-v">
                    {{ longestPath.length ? `${longestPath.length - 1} 跳` : '无下游依赖' }}
                  </span>
                </div>
                <div class="kv">
                  <span class="kv-k">里程碑风险</span>
                  <span class="kv-v" :class="{ risk: downstreamMilestones.length }">
                    {{ milestoneRiskText }}
                  </span>
                </div>
              </div>

              <div class="path">
                <span class="path-label">关键路径</span>
                <div v-if="longestPath.length" class="path-chain">
                  <template v-for="(id, index) in longestPath" :key="id">
                    <Icon v-if="index > 0" name="chevronRight" :size="12" />
                    <span class="pc">{{ itemsById.get(id)?.code || id }}</span>
                  </template>
                </div>
                <p v-else class="muted-3 path-empty">该事项没有下游依赖</p>
              </div>
            </div>
          </section>

          <section v-if="focusItem" class="panel">
            <header class="panel-head">
              <h3 class="panel-title">当前阻塞</h3>
              <span class="panel-note">{{ focusItem.blocked ? '已登记' : '无' }}</span>
            </header>
            <div class="panel-body">
              <p v-if="focusItem.blocked" class="block-txt">
                {{ focusItem.blockReason || '已登记阻塞，原因未填写' }}
              </p>
              <p v-else class="block-txt muted">当前没有登记阻塞。</p>
              <p v-if="focusItem.waitingOn" class="waiting-note">
                <span class="waiting-label">等待</span>{{ focusItem.waitingOn }}
              </p>
              <div class="block-meta">
                <span>负责人：{{ focusItem.owner?.name || '未指派' }}</span>
                <span>下游影响：{{ reachableDownCount }} 项</span>
              </div>
            </div>
          </section>

          <template v-if="focusItem && impact">
            <section class="panel impact-panel">
              <header class="panel-head">
                <h3 class="panel-title">阻塞与等待传导</h3>
                <span class="panel-note">
                  {{
                    impact.waitingFor.length + impact.waitingBy.length
                      ? `${impact.waitingFor.length + impact.waitingBy.length} 项待完成`
                      : '无待完成传导'
                  }}
                </span>
              </header>
              <div class="panel-body">
                <h4 class="imp-sub">
                  <Icon name="clock" :size="13" />
                  等待前置完成
                  <span class="imp-count num">{{ impact.waitingFor.length }}</span>
                </h4>
                <p v-if="!impact.waitingFor.length" class="imp-empty">
                  直接前置均已完成，当前事项没有未完成的前置等待。
                </p>
                <ul v-else class="imp-list">
                  <li v-for="node in impact.waitingFor" :key="node.id" class="imp-row">
                    <router-link :to="`/item/${node.id}`" class="imp-link">
                      <span class="num">{{ node.code }}</span>
                      <span class="imp-name">{{ node.title }}</span>
                    </router-link>
                    <StatusPill :status="node.blocked ? 'block' : node.status" />
                  </li>
                </ul>

                <h4 class="imp-sub imp-sub--gap">
                  <Icon name="arrowRight" :size="13" />
                  等待当前事项完成的下游
                  <span class="imp-count num">{{ impact.waitingBy.length }}</span>
                </h4>
                <p v-if="focusItem.status === 'done'" class="imp-empty">
                  当前事项已完成，不再阻塞下游推进。
                </p>
                <p v-else-if="focusItem.status === 'cancelled'" class="imp-empty">
                  当前事项已取消，不再计入阻塞与等待传导。
                </p>
                <p v-else-if="!impact.waitingBy.length" class="imp-empty">
                  没有尚未完成的直接下游。
                </p>
                <ul v-else class="imp-list">
                  <li v-for="node in impact.waitingBy" :key="node.id" class="imp-row">
                    <router-link :to="`/item/${node.id}`" class="imp-link">
                      <span class="num">{{ node.code }}</span>
                      <span class="imp-name">{{ node.title }}</span>
                    </router-link>
                    <StatusPill :status="node.blocked ? 'block' : node.status" />
                  </li>
                </ul>
              </div>
            </section>

            <section class="panel impact-panel">
              <header class="panel-head">
                <h3 class="panel-title">排期传导</h3>
                <span class="sch-pill" :class="`sch-pill--${impact.schedule.status}`">
                  {{ SCHEDULE_LABEL[impact.schedule.status] || impact.schedule.status }}
                </span>
              </header>
              <div class="panel-body">
                <p class="sch-summary">{{ impact.schedule.summary }}</p>
                <ul v-if="impact.schedule.conflicts.length" class="conflict-list">
                  <li
                    v-for="conflict in impact.schedule.conflicts"
                    :key="conflict.item.id"
                    class="conflict-row"
                  >
                    <div class="conflict-line">
                      <span class="conflict-role">焦点</span>
                      <span class="num">{{ focusItem.code }}</span>
                      <span class="conflict-date num">{{ fmtDate(conflict.focusDueDate) }}</span>
                      <Icon name="arrowRight" :size="12" />
                      <span class="num">{{ conflict.item.code }}</span>
                      <span class="conflict-date num">{{ fmtDate(conflict.downstreamDueDate) }}</span>
                    </div>
                    <span class="conflict-delta">下游计划早 {{ conflict.daysEarly }} 天</span>
                  </li>
                </ul>
                <p v-if="impact.schedule.unscheduled.length" class="sch-unscheduled">
                  未排期下游：
                  <template v-for="node in impact.schedule.unscheduled" :key="node.id">
                    <router-link :to="`/item/${node.id}`" class="num sch-link">
                      {{ node.code }}
                    </router-link>
                  </template>
                  <span class="sch-note">（完成日期无法确认，可能需要补充计划日期）</span>
                </p>
                <p class="sch-disclaimer">
                  仅比较计划日期与依赖关系；未估算工期、产能或实际开始日期。
                </p>
              </div>
            </section>

            <section class="panel impact-panel">
              <header class="panel-head">
                <h3 class="panel-title">瓶颈与风险热点</h3>
                <span class="panel-note">{{ impact.bottlenecks.length }} 处</span>
              </header>
              <div class="panel-body">
                <p v-if="!impact.bottlenecks.length" class="imp-empty">
                  下游没有登记阻塞、多前置汇合或多下游分支。
                </p>
                <div v-for="spot in impact.bottlenecks" :key="spot.item.id" class="risk-row">
                  <div class="risk-head">
                    <router-link :to="`/item/${spot.item.id}`" class="risk-link num">
                      {{ spot.item.code }}
                    </router-link>
                    <span class="risk-name">{{ spot.item.title }}</span>
                  </div>
                  <div class="risk-tags">
                    <span
                      v-for="kind in spot.kinds"
                      :key="kind"
                      class="risk-tag"
                      :class="`risk-tag--${kind}`"
                    >
                      {{ RISK_KIND_LABEL[kind] || kind }}
                    </span>
                    <span class="risk-count">直接影响 {{ spot.directDownstreamCount }} 项</span>
                  </div>
                  <ul v-if="spot.evidence?.length" class="risk-evidence">
                    <li v-for="(line, index) in spot.evidence" :key="index">{{ line }}</li>
                  </ul>
                </div>
              </div>
            </section>
          </template>
        </div>

        <section v-if="focusItem" class="panel">
          <div class="panel-body actions">
            <router-link :to="`/item/${focusItem.id}`" class="btn btn--primary">
              <Icon name="arrowRight" :size="14" />
              打开事项详情
            </router-link>
            <router-link v-if="canWrite" to="/discussions" class="btn">
              <Icon name="chat" :size="14" />
              从讨论转化
            </router-link>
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
}

.err-bar {
  align-items: center;
  flex: 0 0 auto;
}

.err-retry {
  margin-left: auto;
}

.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
  flex: 0 0 auto;
}

.scope {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--txt-2);
  min-width: 0;
}

.select {
  height: 30px;
  max-width: 340px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--bg-card);
  color: var(--txt);
  font-size: 12px;
}

.select:hover {
  border-color: var(--line-2);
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

.empty-panel {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--txt-3);
  min-height: 0;
}

.empty-title {
  font-size: 13px;
  color: var(--txt-2);
}

.empty-hint {
  font-size: 12px;
  color: var(--txt-3);
}

.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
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
.lg--cur { background: var(--st-block-fg); }
.lg--down { background: var(--st-done-fg); }

.cv-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}

.cv-zoom {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--txt-3);
}

.cv-body {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  padding: 18px;
  overflow: auto;
  background-image: radial-gradient(var(--grid-dot) 1px, transparent 1px);
  background-size: 16px 16px;
}

.cv-canvas {
  position: relative;
  min-width: 100%;
}

.edges {
  position: absolute;
  inset: 0;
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
  stroke-width: 1.8;
}

.gnode {
  position: absolute;
  display: flex;
  flex-direction: column;
  padding: 9px 12px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-card);
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
  overflow: hidden;
}

.gnode:hover {
  border-color: var(--line-2);
  background: var(--bg-card-2);
}

.gnode--up { border-left: 2px solid var(--st-todo-fg); }
.gnode--down { border-left: 2px solid var(--st-done-fg); }
.gnode--focus { border-left: 2px solid var(--st-block-fg); }

.gnode--down.is-hot {
  background: var(--bg-card-2);
}

.gnode--focus.is-selected {
  border-color: var(--edge-line-strong);
  background: var(--bg-card-2);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 10%, transparent);
}

.gn-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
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
  white-space: nowrap;
}

.gn-title {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--txt);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
}

.gn-foot {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: auto;
  padding-top: 5px;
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

.cv-skeleton {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 40px;
  min-height: 420px;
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

.side-scroll > * {
  flex: 0 0 auto;
}

.side-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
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
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 9px;
  color: var(--txt-3);
}

.path-empty {
  margin-top: 8px;
  font-size: 11.5px;
}

.pc {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-2);
}

.block-txt {
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--txt-2);
}

.block-txt.muted {
  color: var(--txt-3);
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
  justify-content: center;
}

.my-focus {
  white-space: nowrap;
}

.my-focus.is-active {
  border-color: var(--brand);
  color: var(--brand);
  background: var(--bg-card-2);
}

.imp-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 13px;
  font-size: 11.5px;
  color: var(--txt-2);
}

.impact-retry {
  margin-left: auto;
  flex: 0 0 auto;
}

.waiting-note {
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: var(--r-sm);
  background: var(--bg-card-2);
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--txt-2);
}

.waiting-label {
  display: inline-block;
  margin-right: 6px;
  color: var(--st-block-fg);
  font-size: 10.5px;
  font-weight: 600;
}

.imp-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--txt-2);
}

.imp-sub--gap {
  margin-top: 13px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.imp-count {
  margin-left: auto;
  min-width: 18px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--bg-card-2);
  text-align: center;
  font-size: 10.5px;
  color: var(--txt-2);
}

.imp-empty {
  margin: 7px 0 0;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--txt-3);
}

.imp-list {
  list-style: none;
  margin: 7px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.imp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-card-2);
}

.imp-link {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
  color: var(--txt);
  text-decoration: none;
}

.imp-link:hover {
  color: var(--brand);
}

.imp-link .num {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.imp-name {
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.imp-row :deep(.pill) {
  flex: 0 0 auto;
}

.sch-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  background: var(--bg-card-2);
  color: var(--txt-2);
}

.sch-pill--conflict {
  color: var(--st-block-fg);
}

.sch-pill--ordered,
.sch-pill--clear,
.sch-pill--done {
  color: var(--txt-2);
}

.sch-pill--undetermined {
  color: var(--txt-2);
  border: 1px dashed var(--line-2);
}

.sch-pill--cancelled {
  color: var(--txt-2);
  border: 1px dashed var(--line-2);
}

.sch-summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.75;
  color: var(--txt-2);
}

.conflict-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 10px 0 0;
  padding: 0;
}

.conflict-row {
  padding: 8px 9px;
  border-left: 2px solid var(--st-block-fg);
  border-radius: var(--r-sm);
  background: var(--bg-card-2);
}

.conflict-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  color: var(--txt-2);
}

.conflict-line .conflict-role {
  color: var(--txt-3);
}

.conflict-line .conflict-date {
  color: var(--txt);
}

.conflict-delta {
  display: inline-block;
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--st-block-fg);
}

.sch-unscheduled {
  margin: 10px 0 0;
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--txt-2);
}

.sch-link {
  text-decoration: none;
  color: var(--txt);
}

.sch-link:hover {
  color: var(--brand);
}

.sch-link + .sch-link::before {
  content: '、';
  color: var(--txt-3);
}

.sch-note {
  font-size: 11px;
  color: var(--txt-3);
}

.sch-disclaimer {
  margin: 10px 0 0;
  padding-top: 8px;
  border-top: 1px solid var(--line);
  font-size: 10.5px;
  line-height: 1.65;
  color: var(--txt-3);
}

.risk-row {
  padding: 9px 0;
  border-bottom: 1px solid var(--line);
}

.risk-row:first-child {
  padding-top: 0;
}

.risk-row:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}

.risk-head {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}

.risk-link {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--txt-3);
  text-decoration: none;
}

.risk-link:hover {
  color: var(--brand);
}

.risk-name {
  font-size: 12px;
  color: var(--txt);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.risk-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 6px;
}

.risk-tag {
  display: inline-flex;
  padding: 1px 6px;
  border-radius: var(--r-xs);
  font-size: 10px;
  color: var(--txt-2);
  background: var(--bg-card-2);
  border: 1px solid var(--line);
}

.risk-tag--blocked {
  color: var(--st-block-fg);
}

.risk-count {
  font-size: 10.5px;
  color: var(--txt-3);
}

.risk-evidence {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  line-height: 1.65;
  color: var(--txt-3);
}

.risk-evidence li::before {
  content: '· ';
}

.sk {
  display: inline-block;
  border-radius: var(--r-xs);
  background: linear-gradient(
    90deg,
    var(--bg-card-2) 25%,
    var(--bg-hover) 37%,
    var(--bg-card-2) 63%
  );
  background-size: 400% 100%;
  animation: sk 1.4s ease infinite;
}

@keyframes sk {
  0% {
    background-position: 100% 50%;
  }
  100% {
    background-position: 0 50%;
  }
}
</style>
