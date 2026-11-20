import { ref } from 'vue'

/* 主题只是颜色层：形状、间距、字体、动效全站一致。
   切换写入 <html data-theme="id">，令牌见 styles/tokens.css */
export const THEMES = [
  { id: 'ledger', name: '工单板', hint: '冷灰蓝深色 · 默认', page: '#0d0f13', accent: '#8ba4d0' },
  { id: 'paper', name: '纸张', hint: '暖白纸面 · 墨黑铜蓝', page: '#f3f1ec', accent: '#3f6b8f' },
  { id: 'blueprint', name: '蓝图', hint: '深海军蓝 · 图纸网格', page: '#071426', accent: '#6fb3e0' },
  { id: 'mist', name: '冷雾', hint: '中性浅灰 · 靛蓝', page: '#f4f6f9', accent: '#3d5bb5' },
  { id: 'contrast', name: '高对比', hint: '纯黑 · 荧光黄', page: '#000000', accent: '#ffe14d' },
]

const KEY = 'hesio-theme'
const ids = THEMES.map((t) => t.id)

function initial() {
  const fromUrl =
    typeof location !== 'undefined' ? new URLSearchParams(location.search).get('theme') : null
  let stored = null
  try {
    stored = localStorage.getItem(KEY)
  } catch (e) {
    stored = null
  }
  return [fromUrl, stored].find((t) => ids.includes(t)) || 'ledger'
}

export const theme = ref(initial())

export function applyTheme(id) {
  document.documentElement.dataset.theme = id
}

/* 把主题同步进地址栏：?theme=xxx 在 hash 之前，切换后链接可直接分享给队员。
   默认主题不写参数，保持地址干净；history.replaceState 不产生新的历史记录。 */
export function syncUrl(id) {
  if (typeof location === 'undefined' || !history.replaceState) return
  try {
    const url = new URL(location.href)
    if (id === 'ledger') url.searchParams.delete('theme')
    else url.searchParams.set('theme', id)
    if (url.href !== location.href) history.replaceState(history.state, '', url)
  } catch (e) {
    /* 非标准环境忽略 */
  }
}

export function setTheme(id) {
  if (!ids.includes(id)) return
  theme.value = id
  applyTheme(id)
  syncUrl(id)
  try {
    localStorage.setItem(KEY, id)
  } catch (e) {
    /* 隐私模式下忽略 */
  }
}

/* 手动改地址栏的 theme、或前进后退回到某个主题时，跟着变 */
function fromLocation() {
  const id = new URLSearchParams(location.search).get('theme') || 'ledger'
  if (!ids.includes(id) || id === theme.value) return
  theme.value = id
  applyTheme(id)
  try {
    localStorage.setItem(KEY, id)
  } catch (e) {
    /* 忽略 */
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', fromLocation)
}

applyTheme(theme.value)
