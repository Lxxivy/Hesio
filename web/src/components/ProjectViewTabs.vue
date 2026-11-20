<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'

/* 项目三视图的统一切换器：看板 / 时间轴 / 关系图。
   放在组件里，避免每个视图各写一份 —— 之前关系图漏了它，进去就出不来。 */
const route = useRoute()

const projectId = computed(() => route.params.projectId || 'hesio')
const current = computed(() => route.path.split('/').filter(Boolean).pop() || 'board')

const views = [
  { key: 'board', label: '看板', icon: 'board' },
  { key: 'timeline', label: '时间轴', icon: 'timeline' },
  { key: 'graph', label: '关系图', icon: 'graph' },
]
</script>

<template>
  <div class="segment">
    <router-link
      v-for="v in views"
      :key="v.key"
      :to="`/project/${projectId}/${v.key}`"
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
