import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { setRequestHooks } from './api/request'
import { beginLoading, endLoading, notifyError } from './composables/useToast'
import { theme, syncUrl } from './composables/theme'
import './styles/tokens.css'
import './styles/base.css'
import './styles/ui.css'

// 每次路由跳转后把 ?theme= 补回地址栏（hash 路由跳转会重建 URL，丢掉查询串）
router.afterEach(() => syncUrl(theme.value))

// 全局请求钩子：顶部加载条 + 行内错误条（请求可通过 { silent, loading } 退出）
setRequestHooks({
  onRequestStart: beginLoading,
  onRequestEnd: endLoading,
  onError: (error) => notifyError(error),
})

createApp(App).use(router).mount('#app')
