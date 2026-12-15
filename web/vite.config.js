import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // 服务端未开 CORS，本地开发通过 Vite 代理把 /api 转发到 Spring Boot（127.0.0.1:3001）
  const apiProxyTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3001'

  return {
    plugins: [vue()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5175,
      watch: {
        // 编辑器/tool 落盘时会生成 .xxx.tmpdir 临时目录，Windows 上监听会 EBUSY 崩掉 vite
        ignored: ['**/.*.tmpdir/**', '**/*.tmp', '**/dist/**'],
      },
      proxy: {
        '/api': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
      },
    },
  }
})
