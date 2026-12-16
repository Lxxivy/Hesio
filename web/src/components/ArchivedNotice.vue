<script setup>
/**
 * FR-12 归档只读提示：项目归档后保留全部历史内容，但所有项目写操作都被冻结。
 * 仅说明状态与恢复入口，不提供绕过服务端权限的操作。
 */
import Icon from '@/components/Icon.vue'

defineProps({
  project: { type: Object, default: null },
  // 页面使用自己的 project 字段名时可直接传 status；组件统一按 status==='archived' 判断。
  status: { type: String, default: '' },
})
</script>

<template>
  <div
    v-if="status === 'archived' || project?.status === 'archived'"
    class="archive-banner"
    role="status"
  >
    <span class="ab-icon"><Icon name="lock" :size="15" /></span>
    <div class="ab-text">
      <strong>项目已归档 · 只读查阅</strong>
      <span>可继续查看、搜索与导出历史内容；事项、讨论、成果、成员、AI 设置及画布等修改均已冻结。如需继续协作，请项目负责人在「审计与归档」中解除归档。</span>
    </div>
  </div>
</template>

<style scoped>
.archive-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex: 0 0 auto;
  padding: 10px 14px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-lg, 12px);
  background: var(--bg-card-2, var(--bg-card));
  color: var(--txt-2);
}
.ab-icon {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--bg-sunken, transparent);
  color: var(--txt-2);
}
.ab-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.65;
}
.ab-text strong {
  font-size: 12px;
  font-weight: 600;
  color: var(--txt);
}
</style>
