<script setup>
import { computed } from 'vue'
import { THEMES, theme, setTheme } from '@/composables/theme'

const current = computed(() => THEMES.find((t) => t.id === theme.value) || THEMES[0])
</script>

<template>
  <div class="tp">
    <div class="tp-head">
      <span class="tp-cap">外观</span>
      <span class="tp-now">{{ current.name }}</span>
    </div>
    <div class="tp-row">
      <button
        v-for="t in THEMES"
        :key="t.id"
        class="tp-dot"
        :class="{ 'is-on': theme === t.id }"
        :title="`${t.name} · ${t.hint}`"
        :aria-label="t.name"
        :style="{ background: t.page, borderColor: theme === t.id ? t.accent : 'var(--line-2)' }"
        @click="setTheme(t.id)"
      >
        <i :style="{ background: t.accent }" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.tp {
  padding: 12px 8px 10px;
  border-top: 1px solid var(--line);
}

.tp-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 0 4px 8px;
}

.tp-cap {
  font-size: 10.5px;
  color: var(--txt-3);
  letter-spacing: 0.02em;
}

.tp-now {
  font-size: 10.5px;
  color: var(--txt-2);
}

.tp-row {
  display: flex;
  gap: 8px;
  padding: 0 4px;
}

.tp-dot {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1px solid var(--line-2);
  padding: 0;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease);
}

.tp-dot:hover {
  border-color: var(--brand);
}

.tp-dot.is-on {
  border-width: 2px;
}

.tp-dot i {
  display: block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
</style>
