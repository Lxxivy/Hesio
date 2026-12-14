<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import AppShell from '@/layouts/AppShell.vue'
import AppToast from '@/components/AppToast.vue'

const route = useRoute()
const bare = computed(() => !!route.meta.bare)
</script>

<template>
  <router-view v-if="bare" />
  <AppShell v-else />
  <AppToast />
</template>
