<script setup>
import { computed } from 'vue'

const props = defineProps({
  status: { type: String, default: 'todo' },
  label: { type: String, default: '' },
  dot: { type: Boolean, default: false },
})

const TEXT = {
  todo: '待开始',
  doing: '处理中',
  review: '待验收',
  done: '已完成',
  cancelled: '已取消',
  draft: '草稿',
  block: '阻塞',
  ms: '里程碑',
  dec: '决策',
  pending: '待审批',
  recheck: '需重新核对',
  approved: '已批准',
  rejected: '已拒绝',
  open: '进行中',
  closed: '已结束',
}

const text = computed(() => props.label || TEXT[props.status] || props.status)
</script>

<template>
  <span class="pill" :class="`pill--${status}`">
    <i v-if="dot" class="p-dot" />
    {{ text }}
  </span>
</template>

<style scoped>
.p-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}
</style>
