<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from './Icon.vue'
import HelpDialog from './HelpDialog.vue'
import { listNotifications } from '@/api/notifications'
import { useAuth } from '@/composables/useAuth'

defineProps({
  crumb: { type: String, default: '' },
})

const route = useRoute()
const router = useRouter()
const { user, logout } = useAuth()

const displayName = computed(() => user.value?.name || '未登录')
const displayTitle = computed(() => user.value?.title || '团队成员')
const avatarText = computed(() => user.value?.shortName || displayName.value.slice(0, 1))
const accountLine = computed(() =>
  user.value?.email || (user.value?.username ? `@${user.value.username}` : ''),
)
const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '')

/* ------------------------------ 未读角标 ------------------------------ */

const unread = ref(0)

/** 拉取未读数；失败时静默（角标不能阻断导航）。 */
async function loadUnread() {
  if (!user.value) {
    unread.value = 0
    return
  }
  try {
    const data = await listNotifications({ limit: 1 })
    unread.value = Math.max(0, Number(data?.unread) || 0)
  } catch {
    /* 静默：下一次事件或刷新时会重试 */
  }
}

function onNotificationsChanged(event) {
  const next = event?.detail?.unread
  if (typeof next === 'number') unread.value = Math.max(0, next)
  else loadUnread()
}

/* ------------------------------ 菜单 / 弹窗 ------------------------------ */

const menuOpen = ref(false)
const helpOpen = ref(false)
const loggingOut = ref(false)
const meWrap = ref(null)

function toggleMenu() {
  menuOpen.value = !menuOpen.value
}

function openHelp() {
  menuOpen.value = false
  helpOpen.value = true
}

function gotoSettings(section) {
  menuOpen.value = false
  helpOpen.value = false
  const query = section ? { section } : {}
  router.push({ path: '/settings', query })
}

function gotoFromHelp() {
  gotoSettings('appearance')
}

async function doLogout() {
  if (loggingOut.value) return
  loggingOut.value = true
  menuOpen.value = false
  try {
    await logout()
  } finally {
    loggingOut.value = false
  }
}

function goNotifications() {
  if (route.path === '/search') {
    if (route.query.panel === 'notifications') window.dispatchEvent(new Event('hesio:focus-notifications'))
    else router.push({ path: '/search', query: { panel: 'notifications' } })
  } else {
    router.push({ path: '/search', query: { panel: 'notifications' } })
  }
}

/* ------------------------------ 键盘快捷键 ------------------------------ */

function openSearch() {
  menuOpen.value = false
  if (route.path === '/search') window.dispatchEvent(new Event('hesio:focus-search'))
  else router.push({ path: '/search', query: { focus: '1' } })
}

function onKeydown(event) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && String(event.key).toLowerCase() === 'k') {
    event.preventDefault()
    openSearch()
    return
  }
  if (event.key === 'Escape') menuOpen.value = false
}

function onDocumentClick(event) {
  if (!menuOpen.value) return
  if (meWrap.value && !meWrap.value.contains(event.target)) menuOpen.value = false
}

function onOpenHelpEvent() {
  openHelp()
}

onMounted(() => {
  loadUnread()
  window.addEventListener('hesio:notifications-changed', onNotificationsChanged)
  window.addEventListener('hesio:open-help', onOpenHelpEvent)
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('click', onDocumentClick)
})

onBeforeUnmount(() => {
  window.removeEventListener('hesio:notifications-changed', onNotificationsChanged)
  window.removeEventListener('hesio:open-help', onOpenHelpEvent)
  window.removeEventListener('keydown', onKeydown)
  document.removeEventListener('click', onDocumentClick)
})

watch(() => user.value?.id, loadUnread)
watch(() => route.fullPath, () => {
  menuOpen.value = false
})
</script>

<template>
  <header class="topbar">
    <div class="crumb">
      <template v-for="(seg, i) in crumb.split(' / ')" :key="seg + i">
        <span v-if="i > 0" class="crumb-sep">/</span>
        <span :class="i === crumb.split(' / ').length - 1 ? 'crumb-cur' : ''">{{ seg }}</span>
      </template>
    </div>

    <router-link to="/search" class="search" title="搜索事项、资料、决策（Ctrl / ⌘ + K）">
      <Icon name="search" :size="14" />
      <span class="search-ph">搜索事项、资料、决策</span>
      <span class="keycap">{{ isMac ? '⌘ K' : 'Ctrl K' }}</span>
    </router-link>

    <div class="tb-right">
      <button
        type="button"
        class="tb-icon"
        :title="unread ? `通知（${unread} 条未读）` : '通知'"
        aria-label="通知"
        @click="goNotifications"
      >
        <Icon name="bell" :size="16" />
        <i v-if="unread > 0" class="dot" />
      </button>
      <button type="button" class="tb-icon" title="帮助与快捷键" aria-label="帮助" @click="openHelp">
        <Icon name="help" :size="16" />
      </button>
      <i class="sep" />

      <div ref="meWrap" class="me-wrap">
        <button
          type="button"
          class="me"
          :class="{ 'is-open': menuOpen }"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          aria-label="账号菜单"
          @click="toggleMenu"
        >
          <span class="me-av">{{ avatarText }}</span>
          <span class="me-txt">
            <b>{{ displayName }}</b>
            <i>{{ displayTitle }}</i>
          </span>
          <Icon name="chevronDown" :size="13" class="me-caret" />
        </button>

        <div v-if="menuOpen" class="me-menu" role="menu" aria-label="账号菜单">
          <div class="mm-head">
            <span class="mm-av">{{ avatarText }}</span>
            <div class="mm-id">
              <b>{{ displayName }}</b>
              <small>{{ accountLine || displayTitle }}</small>
            </div>
          </div>
          <router-link class="mm-item" role="menuitem" to="/settings" @click="menuOpen = false">
            <Icon name="sliders" :size="15" />
            个人设置
          </router-link>
          <button type="button" class="mm-item" role="menuitem" @click="gotoSettings('appearance')">
            <Icon name="palette" :size="15" />
            外观与主题
          </button>
          <button type="button" class="mm-item" role="menuitem" @click="openHelp">
            <Icon name="help" :size="15" />
            帮助与快捷键
          </button>
          <i class="mm-sep" />
          <button
            type="button"
            class="mm-item mm-item--danger"
            role="menuitem"
            :disabled="loggingOut"
            @click="doLogout"
          >
            <Icon name="logout" :size="15" />
            {{ loggingOut ? '正在退出…' : '退出登录' }}
          </button>
        </div>
      </div>
    </div>

    <HelpDialog :open="helpOpen" @close="helpOpen = false" @goto-settings="gotoFromHelp" />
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
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--st-block-fg);
  box-shadow: 0 0 0 2px var(--bg-page);
}

.me-wrap {
  position: relative;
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
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease);
}

.me:hover,
.me.is-open {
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

.me-caret {
  transition: transform var(--dur-fast) var(--ease);
}

.me.is-open .me-caret {
  transform: rotate(180deg);
}

.me-menu {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 60;
  width: 232px;
  padding: 6px;
  background: var(--bg-card);
  border: 1px solid var(--line-2);
  border-radius: var(--r-xl);
  box-shadow: 0 18px 44px -16px rgba(0, 0, 0, 0.55);
}

.mm-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px 10px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--line);
}

.mm-av {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  font-size: 11px;
  color: var(--txt-2);
}

.mm-id {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}

.mm-id b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
}

.mm-id small {
  font-size: 11px;
  color: var(--txt-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mm-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border-radius: var(--r-md);
  font-size: 12.5px;
  color: var(--txt-2);
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.mm-item:hover {
  background: var(--bg-card-2);
  color: var(--txt);
}

.mm-item:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.mm-item--danger {
  color: var(--st-block-fg);
}

.mm-item--danger:hover {
  color: var(--st-block-fg);
  background: var(--st-block-bg);
}

.mm-sep {
  display: block;
  height: 1px;
  margin: 6px 4px;
  background: var(--line);
}
</style>
