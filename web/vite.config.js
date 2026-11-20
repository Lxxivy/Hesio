import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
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
  },
})
