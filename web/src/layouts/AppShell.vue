<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import Sidebar from '@/components/Sidebar.vue'
import TopBar from '@/components/TopBar.vue'

const route = useRoute()
const crumb = computed(() => route.meta.crumb || route.meta.title || '')
</script>

<template>
  <div class="shell">
    <Sidebar />
    <div class="main">
      <TopBar :crumb="crumb" />
      <div class="body">
        <router-view v-slot="{ Component }">
          <component :is="Component" />
        </router-view>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  height: 100vh;
  overflow: hidden;
  background: var(--bg-page);
}

.main {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
}

.body {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}
</style>
