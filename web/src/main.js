import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { theme, syncUrl } from './composables/theme'
import './styles/tokens.css'
import './styles/base.css'
import './styles/ui.css'

// 每次路由跳转后把 ?theme= 补回地址栏（hash 路由跳转会重建 URL，丢掉查询串）
router.afterEach(() => syncUrl(theme.value))

createApp(App).use(router).mount('#app')
