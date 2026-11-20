<script setup>
import { computed, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import { notifications, searchResults } from '@/mock/data'

const q = ref('登录态')
const scope = ref('全部')
const scopes = ['全部', '事项', '讨论', '资料', '决策', '变更']
const unreadOnly = ref(false)

const results = computed(() => {
  const key = q.value.trim()
  const filtered = scope.value === '全部' ? searchResults : searchResults.filter((r) => r.type === scope.value)
  if (!key) return filtered
  return filtered.filter((r) => r.title.includes(key) || r.code.includes(key))
})

const notices = ref(notifications.map((n) => ({ ...n })))
const noticeList = computed(() => (unreadOnly.value ? notices.value.filter((n) => n.unread) : notices.value))
const unread = computed(() => notices.value.filter((n) => n.unread).length)

function markAll() {
  notices.value = notices.value.map((n) => ({ ...n, unread: false }))
  unreadOnly.value = false
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1 class="page-title">搜索与通知</h1>
        <p class="page-sub">一次搜索覆盖事项、讨论、资料、决策与变更；结果按权限过滤，只展示你有权查看的内容。</p>
      </div>
      <div class="page-actions">
        <button class="btn">
          <Icon name="filter" :size="14" />
          高级筛选
        </button>
      </div>
    </div>

    <div class="searchbox">
      <Icon name="search" :size="16" class="sb-icon" />
      <input v-model="q" class="sb-input" placeholder="搜索事项、讨论、资料、决策…" />
      <span class="sb-kbd num">⌘K</span>
      <button class="btn btn--sm btn--primary">搜索</button>
    </div>

    <div class="cols">
      <div class="main">
        <div class="scopes">
          <button
            v-for="s in scopes"
            :key="s"
            class="chip"
            :class="{ 'is-on': scope === s }"
            @click="scope = s"
          >
            {{ s }}
          </button>
          <span class="scope-count">共 {{ results.length }} 条结果</span>
        </div>

        <section class="panel">
          <div class="panel-body panel-body--flush">
            <a v-for="r in results" :key="r.code" class="hit" href="#/items/HE-0142">
              <span class="hit-type">{{ r.type }}</span>
              <div class="hit-main">
                <div class="hit-title">
                  <span class="hit-code num">{{ r.code }}</span>
                  <template v-for="(seg, i) in r.title.split(q || '\u0000')" :key="i">
                    <em v-if="i > 0" class="hl">{{ q }}</em>
                    <span>{{ seg }}</span>
                  </template>
                </div>
                <div class="hit-path">{{ r.path }}</div>
              </div>
              <Icon name="arrowRight" :size="14" class="hit-go" />
            </a>
            <div v-if="!results.length" class="empty">
              <Icon name="search" :size="20" />
              <p>没有匹配「{{ q }}」的结果，换个关键词或切换范围试试。</p>
            </div>
          </div>
        </section>

        <div class="tip">
          <Icon name="sparkle" :size="13" />
          演示提示：搜索结果同时包含「已归档」项目的内容，归档后仍可检索但不可编辑。
        </div>
      </div>

      <!-- 通知 -->
      <aside class="side">
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">
              事件与通知
              <span class="badge num">{{ unread }}</span>
            </h3>
            <button class="link-btn" @click="markAll">全部已读</button>
          </header>
          <div class="seg-seg">
            <button class="chip" :class="{ 'is-on': !unreadOnly }" @click="unreadOnly = false">全部</button>
            <button class="chip" :class="{ 'is-on': unreadOnly }" @click="unreadOnly = true">未读 {{ unread }}</button>
          </div>
          <div class="panel-body panel-body--flush">
            <div v-for="n in noticeList" :key="n.id" class="nt" :class="{ 'is-unread': n.unread }">
              <span class="nt-dot" :class="'d-' + n.type" />
              <div class="nt-main">
                <div class="nt-title">{{ n.title }}</div>
                <div class="nt-detail">{{ n.detail }}</div>
                <div class="nt-at">{{ n.at }}</div>
              </div>
            </div>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">最近搜索</h3>
          </header>
          <div class="panel-body">
            <div class="recent">
              <span v-for="t in ['登录态', '验收条件', '依赖链', '阻塞', '内测']" :key="t" class="chip" @click="q = t">{{ t }}</span>
            </div>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.searchbox {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 48px;
  padding: 0 8px 0 16px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line-2);
  background: var(--bg-card);
  flex: 0 0 auto;
}

.sb-icon {
  color: var(--txt-3);
}

.sb-input {
  flex: 1 1 auto;
  height: 100%;
  font-size: 14px;
  color: var(--txt);
}

.sb-input::placeholder {
  color: var(--txt-3);
}

.sb-kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 3px 7px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  color: var(--txt-3);
}

.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 348px;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}

.scopes {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 auto;
}

.scope-count {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--txt-3);
}

.hit {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 13px 18px;
  border-bottom: 1px solid var(--line);
}

.hit:hover {
  background: var(--bg-hover);
}

.hit-type {
  flex: 0 0 auto;
  width: 40px;
  font-size: 10.5px;
  color: var(--txt-3);
  white-space: nowrap;
}

.t-block {
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.t-doing {
  background: var(--st-doing-bg);
  color: var(--st-doing-fg);
}

.t-draft {
  background: var(--st-draft-bg);
  color: var(--st-draft-fg);
}

.t-review {
  background: var(--st-review-bg);
  color: var(--st-review-fg);
}

.t-dec {
  background: var(--st-dec-bg);
  color: var(--st-dec-fg);
}

.hit-main {
  flex: 1 1 auto;
  min-width: 0;
}

.hit-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--txt);
}

.hit-code {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-3);
}

.hl {
  font-style: normal;
  color: var(--brand-hover);
  background: var(--brand-soft);
  border-radius: 2px;
  padding: 0 1px;
}

.hit-path {
  margin-top: 5px;
  font-size: 11px;
  color: var(--txt-3);
}

.hit-go {
  color: var(--txt-3);
  flex: 0 0 auto;
}

.tip {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 11px 14px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--line-2);
  font-size: 11px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.side > * {
  flex: 0 0 auto;
}

.side .panel-body--flush {
  max-height: 330px;
  overflow-y: auto;
  mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 12px), transparent 100%);
  -webkit-mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 12px), transparent 100%);
}

.badge {
  margin-left: 6px;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--r-pill);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.link-btn {
  font-size: 11px;
  color: var(--brand);
}

.seg-seg {
  display: flex;
  gap: 7px;
  padding: 0 16px 12px;
}

.nt {
  display: flex;
  gap: 11px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
}

.nt.is-unread {
  background: var(--hairline);
}

.nt-dot {
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
}

.d-block {
  background: var(--st-block-fg);
}

.d-review {
  background: var(--st-review-fg);
}

.d-change {
  background: var(--st-doing-fg);
}

.d-done {
  background: var(--st-done-fg);
}

.d-todo {
  background: var(--st-todo-fg);
}

.nt-main {
  min-width: 0;
}

.nt-title {
  font-size: 12px;
  color: var(--txt);
}

.nt-detail {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt-3);
}

.nt-at {
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--txt-3);
  opacity: 0.8;
}

.recent {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.recent .chip {
  cursor: pointer;
}
</style>
