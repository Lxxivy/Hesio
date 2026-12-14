<script setup>
/**
 * 全局加载条 + 行内错误条（非模态，不遮挡操作）。
 * 由 request.js 的 hooks 驱动：beginLoading / endLoading / notifyError。
 */
import { useToast } from '@/composables/useToast'

const { state, hasToast, isLoading, dismissToast } = useToast()

function detailLabel(detail) {
  if (!detail) return ''
  if (typeof detail === 'string') return detail
  const path = detail.path || detail.field
  const message = detail.message || detail.msg || ''
  if (path && message) return `${path}：${message}`
  return message || path || String(detail)
}
</script>

<template>
  <div class="toast-layer" aria-live="polite" aria-atomic="false">
    <div v-if="isLoading && !hasToast" class="progress" role="status" aria-label="加载中">
      <span class="progress-bar" />
    </div>

    <Transition name="toast">
      <div
        v-if="hasToast"
        class="toast"
        :class="`toast--${state.tone}`"
        :role="state.tone === 'error' ? 'alert' : 'status'"
      >
        <span class="dot" aria-hidden="true" />
        <div class="toast-body">
          <p class="toast-message">{{ state.message }}</p>
          <ul v-if="state.details.length" class="toast-details">
            <li v-for="(detail, index) in state.details.slice(0, 5)" :key="index">
              {{ detailLabel(detail) }}
            </li>
          </ul>
        </div>
        <button class="toast-close" type="button" aria-label="关闭提示" @click="dismissToast">×</button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.toast-layer {
  position: fixed;
  top: 10px;
  left: 0;
  right: 0;
  z-index: 400;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}

.progress {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  overflow: hidden;
  background: rgba(107, 138, 255, 0.18);
}

.progress-bar {
  display: block;
  width: 32%;
  height: 100%;
  border-radius: 2px;
  background: linear-gradient(90deg, transparent, #6b8aff, #9fb4ff, transparent);
  animation: progress-slide 1.1s ease-in-out infinite;
}

.toast {
  pointer-events: auto;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-width: min(760px, calc(100vw - 48px));
  padding: 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  background: #1a1e27;
  color: #e7e9f0;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
  font-size: 13px;
  line-height: 1.5;
}

.toast--error {
  border-color: rgba(255, 107, 107, 0.45);
}

.toast--success {
  border-color: rgba(74, 222, 128, 0.4);
}

.toast--info {
  border-color: rgba(107, 138, 255, 0.4);
}

.dot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 6px;
  border-radius: 50%;
  background: #6b8aff;
}

.toast--error .dot {
  background: #ff6b6b;
}

.toast--success .dot {
  background: #4ade80;
}

.toast-body {
  min-width: 0;
}

.toast-message {
  margin: 0;
  overflow-wrap: anywhere;
}

.toast-details {
  margin: 4px 0 0;
  padding-left: 16px;
  color: rgba(231, 233, 240, 0.72);
  font-size: 12px;
}

.toast-close {
  flex: none;
  margin: -2px -2px 0 4px;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: rgba(231, 233, 240, 0.6);
  font-size: 16px;
  line-height: 1.2;
  cursor: pointer;
}

.toast-close:hover {
  color: #fff;
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

@keyframes progress-slide {
  from {
    transform: translateX(-40%);
  }
  to {
    transform: translateX(360%);
  }
}
</style>
