<script setup>
defineProps({
  title: { type: String, default: '' },
  note: { type: String, default: '' },
  flush: { type: Boolean, default: false },
  grow: { type: Boolean, default: false },
})
</script>

<template>
  <section class="panel" :class="{ 'is-grow': grow }">
    <header v-if="title || $slots.action" class="panel-head">
      <div class="ph-left">
        <h3 class="panel-title">{{ title }}</h3>
        <span v-if="note" class="panel-note">{{ note }}</span>
      </div>
      <div v-if="$slots.action" class="ph-right">
        <slot name="action" />
      </div>
    </header>
    <div class="panel-body" :class="{ 'panel-body--flush': flush }">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.is-grow {
  flex: 1 1 auto;
  min-height: 0;
}

.panel-body {
  flex: 1 1 auto;
  min-height: 0;
}

.ph-left {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.ph-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}
</style>
