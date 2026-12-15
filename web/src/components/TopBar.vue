<script setup>
import { computed } from 'vue'
import Icon from './Icon.vue'
import { useAuth } from '@/composables/useAuth'

defineProps({
  crumb: { type: String, default: '' },
})

const { user } = useAuth()
const displayName = computed(() => user.value?.name || '未登录')
const displayTitle = computed(() => user.value?.title || '团队成员')
const avatarText = computed(() => user.value?.shortName || displayName.value.slice(0, 1))
</script>

<template>
  <header class="topbar">
    <div class="crumb">
      <template v-for="(seg, i) in crumb.split(' / ')" :key="seg + i">
        <span v-if="i > 0" class="crumb-sep">/</span>
        <span :class="i === crumb.split(' / ').length - 1 ? 'crumb-cur' : ''">{{ seg }}</span>
      </template>
    </div>

    <router-link to="/search" class="search">
      <Icon name="search" :size="14" />
      <span class="search-ph">搜索事项、资料、决策</span>
      <span class="keycap">⌘K</span>
    </router-link>

    <div class="tb-right">
      <button class="tb-icon" title="通知">
        <Icon name="bell" :size="16" />
        <i class="dot" />
      </button>
      <button class="tb-icon" title="帮助">
        <Icon name="sparkle" :size="16" />
      </button>
      <i class="sep" />
      <div class="me">
        <span class="me-av">{{ avatarText }}</span>
        <div class="me-txt">
          <b>{{ displayName }}</b>
          <i>{{ displayTitle }}</i>
        </div>
        <Icon name="chevronDown" :size="13" />
      </div>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  display: flex;
  align-items: center;
  gap: 16px;
  height: var(--topbar-h);
  padding: 0 24px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-page);
  flex: 0 0 auto;
}

.crumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--txt-3);
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
}

.crumb-sep {
  color: var(--line-2);
}

.crumb-cur {
  color: var(--txt-2);
}

.search {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 300px;
  height: 32px;
  padding: 0 8px 0 10px;
  margin-left: 8px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
  color: var(--txt-3);
  transition: border-color var(--dur-fast) var(--ease);
}

.search:hover {
  border-color: var(--line-2);
}

.search-ph {
  flex: 1 1 auto;
  font-size: 12px;
  text-align: left;
}

.tb-right {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

.tb-icon {
  position: relative;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: var(--r-md);
  color: var(--txt-2);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.tb-icon:hover {
  background: var(--bg-card);
  color: var(--txt);
}

.tb-icon .dot {
  position: absolute;
  top: 6px;
  right: 7px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--st-block-fg);
  box-shadow: 0 0 0 2px var(--bg-page);
}

.me {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 8px 0 4px;
  margin-left: 4px;
  border-radius: var(--r-md);
  color: var(--txt-3);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease);
}

.me:hover {
  background: var(--bg-card);
}

.me-av {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  font-size: 11px;
  color: var(--txt-2);
}

.me-txt {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.me-txt b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
}

.me-txt i {
  font-size: 10.5px;
  font-style: normal;
  color: var(--txt-3);
}
</style>
