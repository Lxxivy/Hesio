<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'

/* 项目工作区的统一切换器：看板 / 时间轴 / 关系图 / 列表 / 自由画布 / 资料库。
   放在组件里，避免每个视图各写一份 —— 之前关系图漏了它，进去就出不来。
   切换时透传公共筛选 query（负责人 / 类型 / 阶段 / 仅我负责 / 有阻塞 / 状态 / 检索词等），
   视图专属的展示配置（列表的分组排序密度、时间轴窗口、关系图聚焦）各自保存在本机或 URL 中；
   自由画布的节点坐标是项目级共享布局，保存在服务端。 */
const route = useRoute()

const projectId = computed(() => route.params.projectId || 'hesio')
const current = computed(() => route.path.split('/').filter(Boolean).pop() || 'board')

const views = [
  { key: 'board', label: '看板', icon: 'board' },
  { key: 'timeline', label: '时间轴', icon: 'timeline' },
  { key: 'graph', label: '关系图', icon: 'graph' },
  { key: 'list', label: '列表', icon: 'list' },
  { key: 'canvas', label: '自由画布', icon: 'canvas' },
  { key: 'resources', label: '项目资料', icon: 'file' },
]

function linkFor(key) {
  const query = { ...route.query }
  delete query.new
  return { path: `/project/${projectId.value}/${key}`, query }
}
</script>

<template>
  <div class="segment">
    <router-link
      v-for="v in views"
      :key="v.key"
      :to="linkFor(v.key)"
      class="seg-btn"
      :class="{ 'is-active': v.key === current }"
    >
      <Icon :name="v.icon" :size="14" />
      {{ v.label }}
    </router-link>
  </div>
</template>

<style scoped>
.seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--r-sm);
  font-size: 12px;
  color: var(--txt-3);
  transition: color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.seg-btn:hover {
  color: var(--txt-2);
}

.seg-btn.is-active {
  background: var(--bg-card-2);
  color: var(--txt);
}
</style>
