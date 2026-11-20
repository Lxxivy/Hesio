<script setup>
import { computed } from 'vue'

const props = defineProps({
  name: { type: String, default: '' },
  size: { type: Number, default: 24 },
  tone: { type: String, default: '' },
})

const short = computed(() => (props.name || '?').slice(-2).slice(0, 1))
</script>

<template>
  <span
    class="pav"
    :style="{
      width: size + 'px',
      height: size + 'px',
      fontSize: Math.round(size * 0.42) + 'px',
      background: tone || 'var(--bg-card-2)',
    }"
    :title="name"
  >
    {{ short }}
  </span>
</template>

<style scoped>
.pav {
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  border-radius: 50%;
  border: 1px solid var(--line);
  color: var(--txt-2);
  line-height: 1;
  user-select: none;
}
</style>
