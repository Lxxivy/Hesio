<script setup>
import { computed, onMounted, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import { THEMES, theme, setTheme } from '@/composables/theme'
import { listProjectItems, listProjects } from '@/api/projects'
import { useAuth } from '@/composables/useAuth'

const { user, ensureLoaded } = useAuth()

/** 第一个可访问项目与其首个事项：用于把原型入口指向真实的项目/事项页面。 */
const sampleProjectId = ref('')
const sampleItemId = ref('')
const sampleError = ref('')
const locating = ref(false)

const projectPath = (view) =>
  sampleProjectId.value ? `/project/${sampleProjectId.value}/${view}` : '/workbench'

const screens = computed(() => [
  { no: '00', title: '应用总览', desc: '本页。12 屏的真实入口索引，项目/事项入口会自动定位到你的数据。', to: '/index', tag: '索引' },
  { no: '01', title: '登录 / 会话', desc: '品牌区 + 登录卡；账号密码登录，成功后回跳原目标页。', to: '/login', tag: '账户' },
  { no: '02', title: '个人工作台', desc: '待我推进、待我确认 / 验收、我被阻塞；项目动态与里程碑。', to: '/workbench', tag: '工作台' },
  { no: '03', title: '项目视图 · 看板', desc: '按阶段分列，卡片带负责人、截止、验收进度与阻塞标记。', to: projectPath('board'), tag: '多视图' },
  { no: '04', title: '项目视图 · 时间轴', desc: '甘特视图，任务条 + 里程碑菱形 + 今日线。', to: projectPath('timeline'), tag: '多视图' },
  { no: '05', title: '事项关系图', desc: '以选中事项为中心展示上下游依赖，右侧给出影响分析。', to: projectPath('graph'), tag: '依赖' },
  {
    no: '06',
    title: '事项详情',
    desc: '验收条件、提交成果、阻塞、依赖、讨论、变更与贡献记录。',
    to: sampleItemId.value ? `/item/${sampleItemId.value}` : '/workbench',
    tag: '核心',
  },
  { no: '07', title: '讨论与事项转化', desc: '讨论线程 → 把某条发言转化为工作事项，保留来源链接。', to: '/discussions', tag: '沟通' },
  { no: '08', title: '计划变更审批', desc: '变更前后对比、受影响事项、下游影响与里程碑风险。', to: '/changes', tag: '变更' },
  { no: '09', title: '贡献确认', desc: '按事项列出参与者的具体贡献，逐条确认或提出异议。', to: '/contribution', tag: '复盘' },
  { no: '10', title: '搜索与通知', desc: '全局搜索（事项 / 讨论 / 成员 / 变更）+ 通知流。', to: '/search', tag: '检索' },
  { no: '11', title: '审计与归档', desc: '操作审计日志与归档项目（只读），按人、对象、时间筛选。', to: '/audit', tag: '治理' },
])

onMounted(async () => {
  try {
    await ensureLoaded()
    if (!user.value) return
    locating.value = true
    const projects = (await listProjects())?.items || []
    const first = projects.find((p) => p.status === 'active') || projects[0]
    if (!first) return
    sampleProjectId.value = first.id
    const items = await listProjectItems(first.id, { pageSize: 1 })
    sampleItemId.value = items?.items?.[0]?.id || ''
  } catch (err) {
    sampleError.value = err?.message || ''
  } finally {
    locating.value = false
  }
})
</script>

<template>
  <div class="idx">
    <header class="idx-head">
      <div class="brand">
        <span class="brand-mark">He</span>
        <span>Hesio · UI 原型</span>
      </div>
      <div class="meta">
        <span>Vue 3 + Vite</span>
        <i class="sep" />
        <span>12 屏 · 真实接口</span>
        <i class="sep" />
        <span>5 套主题可选</span>
      </div>
    </header>

    <section class="idx-hero">
      <h1>让沟通<br />直接落成工作</h1>
      <p class="lede">
        Hesio 以「工作事项」为唯一单元，把讨论、资料、决策、依赖、交付与贡献收敛到同一条主线。
        12 屏已全部接入真实接口（可切换 mock 模式），这里是从零开始体验的入口。
      </p>
      <p v-if="!user" class="lede lede--hint">
        项目与事项入口需先登录；登录后会按你的账号自动定位到第一个可访问项目。
      </p>
      <p v-else-if="sampleError" class="lede lede--hint">项目定位失败：{{ sampleError }}</p>
      <p v-else-if="locating" class="lede lede--hint">正在定位你的项目…</p>
      <div class="cta">
        <router-link to="/login" class="btn btn--primary btn--lg">
          从登录开始
          <Icon name="arrowRight" :size="15" />
        </router-link>
        <router-link to="/workbench" class="btn btn--lg">直接看工作台</router-link>
      </div>
    </section>

    <section class="list">
      <router-link v-for="s in screens" :key="s.no" :to="s.to" class="srow">
        <span class="s-no num">{{ s.no }}</span>
        <div class="s-main">
          <h3 class="s-title">{{ s.title }}</h3>
          <p class="s-desc">{{ s.desc }}</p>
        </div>
        <span class="s-tag">{{ s.tag }}</span>
        <Icon name="arrowRight" :size="14" class="s-go" />
      </router-link>
    </section>

    <section class="themes">
      <div class="th-head">
        <h2>外观 · 5 套主题</h2>
        <span class="muted-3">只换颜色层：布局、层级、字号、动效完全一致，点一下即刻切换</span>
      </div>
      <div class="th-grid">
        <button
          v-for="t in THEMES"
          :key="t.id"
          class="thcard"
          :class="{ 'is-on': theme === t.id }"
          :style="{ borderColor: theme === t.id ? t.accent : 'var(--line)' }"
          @click="setTheme(t.id)"
        >
          <span class="th-prev" :style="{ background: t.page }">
            <i class="th-accent" :style="{ background: t.accent }" />
            <span class="th-lines"><b /><b /><b /></span>
          </span>
          <span class="th-name">
            {{ t.name }}
            <em v-if="theme === t.id">当前</em>
          </span>
          <span class="th-hint">{{ t.hint }}</span>
        </button>
      </div>
    </section>

    <footer class="idx-foot">
      <span>Hesio 团队协作平台 · 软件原型</span>
      <span class="muted-3">需求依据：《Hesio 需求规格说明书 v0.7》· SDS v1.0 · 演示数据均为虚构</span>
    </footer>
  </div>
</template>

<style scoped>
.themes {
  margin-top: 44px;
}

.th-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}

.th-head h2 {
  font-size: 14px;
  font-weight: 500;
  color: var(--txt);
}

.th-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 12px;
  margin-top: 14px;
}

.thcard {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-card);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease);
}

.thcard:hover {
  border-color: var(--line-2);
}

.th-prev {
  position: relative;
  display: block;
  width: 100%;
  height: 52px;
  border-radius: var(--r-sm);
  overflow: hidden;
}

.th-accent {
  position: absolute;
  left: 0;
  top: 0;
  width: 2px;
  height: 100%;
}

.th-lines {
  position: absolute;
  left: 12px;
  top: 14px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 62%;
}

.th-lines b {
  display: block;
  height: 4px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.18;
}

.th-lines b:nth-child(2) {
  width: 78%;
}

.th-lines b:nth-child(3) {
  width: 54%;
}

.th-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--txt);
}

.th-name em {
  font-style: normal;
  font-size: 10px;
  color: var(--brand);
  border: 1px solid var(--brand-soft);
  border-radius: var(--r-xs);
  padding: 1px 4px;
}

.th-hint {
  font-size: 11px;
  color: var(--txt-3);
}

.idx {
  min-height: 100vh;
  padding: 0 64px 40px;
  background: var(--bg-page);
}

.idx-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 60px;
  border-bottom: 1px solid var(--line);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--txt-2);
}

.brand-mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  background: var(--btn-solid);
  color: var(--txt-inverse);
  font-family: var(--font-mono);
  font-size: 10px;
}

.meta {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 11.5px;
  color: var(--txt-3);
  font-family: var(--font-mono);
}

.idx-hero {
  padding: 40px 0 32px;
  max-width: 720px;
}

.idx-hero h1 {
  font-size: 36px;
  line-height: 1.24;
  font-weight: 500;
}

.idx-hero .lede {
  margin-top: 14px;
  max-width: 620px;
}

.idx-hero .lede--hint {
  margin-top: 10px;
  font-size: 12px;
  color: var(--txt-3);
}

.cta {
  display: flex;
  gap: 8px;
  margin-top: 24px;
}

/* 目录：两列清单，不是十二张卡 */
.list {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 48px;
  border-top: 1px solid var(--line);
}

.srow {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 14px 8px 14px 0;
  border-bottom: 1px solid var(--line);
  transition: background var(--dur-fast) var(--ease);
}

.srow:hover {
  background: var(--hairline);
}

.s-no {
  flex: 0 0 auto;
  width: 22px;
  padding-top: 1px;
  font-size: 11px;
  color: var(--txt-3);
}

.s-main {
  flex: 1 1 auto;
  min-width: 0;
}

.s-title {
  font-size: 13px;
  font-weight: 400;
  color: var(--txt);
}

.s-desc {
  margin-top: 2px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-3);
}

.s-tag {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--txt-3);
  padding-top: 1px;
}

.s-go {
  flex: 0 0 auto;
  margin-top: 1px;
  color: var(--txt-3);
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease);
}

.srow:hover .s-go {
  opacity: 1;
}

.idx-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 24px;
  font-size: 11.5px;
  color: var(--txt-3);
}

@media (max-width: 1180px) {
  .list {
    grid-template-columns: 1fr;
  }
}
</style>
