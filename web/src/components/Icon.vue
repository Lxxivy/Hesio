<script setup>
/**
 * 线性图标集（24×24，stroke 绘制）。
 * 用静态字符串渲染，内容全部由本文件声明，不接收外部 HTML。
 */
import { computed } from 'vue'

const props = defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 16 },
  stroke: { type: [Number, String], default: 1.6 },
})

const P = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
  folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2c.6 0 1.2.25 1.7.7l1 1H18.5A2.5 2.5 0 0 1 21 9.2v7.3A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  chat: '<path d="M20 12.6c0 3.5-3.6 6.4-8 6.4-.9 0-1.7-.1-2.5-.4L5 20l1-3.2A6.7 6.7 0 0 1 4 12.6C4 9 7.6 6.2 12 6.2s8 2.9 8 6.4z"/>',
  bell: '<path d="M18 15.5V11a6 6 0 1 0-12 0v4.5L4.5 18h15z"/><path d="M9.6 21a2.6 2.6 0 0 0 4.8 0"/>',
  search: '<circle cx="11" cy="11" r="6.4"/><path d="M16 16l4 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  filter: '<path d="M4 5h16l-6.2 7.4V19l-3.6-2v-4.6z"/>',
  more: '<circle cx="6" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18" cy="12" r="1.3"/>',
  chevronRight: '<path d="M9.5 6l6 6-6 6"/>',
  chevronDown: '<path d="M6 9.5l6 6 6-6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  clock: '<circle cx="12" cy="12" r="8.2"/><path d="M12 7.6V12l3 1.9"/>',
  alert: '<path d="M12 4.5l8.5 15h-17z"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none"/>',
  arrowRight: '<path d="M4.5 12h14M13 6.5l5.5 5.5L13 17.5"/>',
  link: '<path d="M10 13.8a3.6 3.6 0 0 0 5.1 0l2.6-2.6a3.6 3.6 0 0 0-5.1-5.1l-1.3 1.3"/><path d="M14 10.2a3.6 3.6 0 0 0-5.1 0l-2.6 2.6a3.6 3.6 0 0 0 5.1 5.1l1.3-1.3"/>',
  file: '<path d="M6 3.5h7.5L19 9v11.5H6z"/><path d="M13 3.8V9h5"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M4.5 19.5h15"/>',
  pin: '<path d="M12 21s6.4-6.1 6.4-10.6A6.4 6.4 0 0 0 5.6 10.4C5.6 14.9 12 21 12 21z"/><circle cx="12" cy="10.2" r="2.3"/>',
  board: '<rect x="3.5" y="4.5" width="4.6" height="15" rx="1.4"/><rect x="9.7" y="4.5" width="4.6" height="10" rx="1.4"/><rect x="15.9" y="4.5" width="4.6" height="13" rx="1.4"/>',
  timeline: '<path d="M4 7h9M4 12h13M4 17h7"/><circle cx="15" cy="7" r="1.6"/><circle cx="19" cy="12" r="1.6"/><circle cx="13" cy="17" r="1.6"/>',
  graph: '<circle cx="6" cy="6.5" r="2.6"/><circle cx="18" cy="8" r="2.6"/><circle cx="11" cy="18" r="2.6"/><path d="M8.3 7.6l7.3.4M16.6 10.3l-4.3 5.4M8.4 8.2l2 7.4"/>',
  list: '<path d="M8.5 6h11.5M8.5 12h11.5M8.5 18h11.5"/><circle cx="4.2" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4.2" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.2" cy="18" r="1" fill="currentColor" stroke="none"/>',
  canvas: '<rect x="3" y="4" width="18" height="16" rx="2.4"/><rect x="6.4" y="7.4" width="5.6" height="4.2" rx="1"/><rect x="13" y="12.4" width="4.6" height="4.2" rx="1"/><path d="M12.4 9.6l3 2.4"/>',
  users: '<circle cx="9" cy="8.5" r="3.4"/><path d="M3 20c0-3.2 2.7-5.2 6-5.2s6 2 6 5.2"/><path d="M16.4 5.6a3.4 3.4 0 0 1 0 6.6M17.6 14.9c2.1.5 3.6 2.2 3.6 4.6"/>',
  calendar: '<rect x="3.5" y="5.5" width="17" height="15" rx="2.2"/><path d="M3.5 10h17M8.2 3.2v4M15.8 3.2v4"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  edit: '<path d="M15.6 4.9l3.4 3.4L8.4 19H5v-3.4z"/>',
  arrowUp: '<path d="M12 19.5V5M6.5 10.5L12 5l5.5 5.5"/>',
  lock: '<rect x="4.5" y="10" width="15" height="10" rx="2.2"/><path d="M8.2 10V7.6a3.8 3.8 0 0 1 7.6 0V10"/>',
  layers: '<path d="M12 3.5l8.5 4.7L12 12.9 3.5 8.2z"/><path d="M3.5 12.6L12 17.3l8.5-4.7M3.5 16.6L12 21.3l8.5-4.7"/>',
  sparkle: '<path d="M12 3.6l1.9 5.1 5.1 1.9-5.1 1.9L12 17.6l-1.9-5.1L5 10.6l5.1-1.9z"/><path d="M18.6 16.4l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  eye: '<path d="M2.8 12S6.4 5.9 12 5.9 21.2 12 21.2 12 17.6 18.1 12 18.1 2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.9"/>',
  archive: '<rect x="3.5" y="4.5" width="17" height="4.4" rx="1.4"/><path d="M5 8.9V19a.9.9 0 0 0 .9.9h12.2a.9.9 0 0 0 .9-.9V8.9"/><path d="M10 12.6h4"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4.6V10h-5.4"/>',
  block: '<circle cx="12" cy="12" r="8.2"/><path d="M6.4 6.4l11.2 11.2"/>',
  target: '<circle cx="12" cy="12" r="8.2"/><circle cx="12" cy="12" r="3.6"/><circle cx="12" cy="12" r=".9" fill="currentColor" stroke="none"/>',
  dot: '<circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/>',
  logout: '<path d="M14.5 8V5.5H5v13h9.5V16"/><path d="M10 12h10.5M17.5 8.6L21 12l-3.5 3.4"/>',
  sort: '<path d="M8 5.5v13M4.6 15.2L8 18.6l3.4-3.4M16 18.5v-13M12.6 8.8L16 5.4l3.4 3.4"/>',
  send: '<path d="M20.5 3.8L3.6 10.4l6.6 2.8 2.8 6.6z"/><path d="M20.5 3.8l-10.3 9.4"/>',
  flag: '<path d="M6 21V4.2c4-1.6 8 1.6 12 0v9.4c-4 1.6-8-1.6-12 0"/>',
  sliders: '<path d="M4 7h8M17 7h3M4 17h3M12 17h8"/><circle cx="14.5" cy="7" r="2.3"/><circle cx="9.5" cy="17" r="2.3"/>',
  palette: '<path d="M12 3.6a8.4 8.4 0 1 0 0 16.8c1.1 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.2-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8h2a3.5 3.5 0 0 0 3.5-3.6c0-4-3.7-7.1-8.2-7.1z"/><circle cx="7.7" cy="11.6" r="1.05" fill="currentColor" stroke="none"/><circle cx="10.3" cy="8" r="1.05" fill="currentColor" stroke="none"/><circle cx="14.6" cy="8.3" r="1.05" fill="currentColor" stroke="none"/>',
  user: '<circle cx="12" cy="8" r="3.4"/><path d="M5 20c0-3.4 3.1-5.6 7-5.6s7 2.2 7 5.6"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.2"/><path d="M6.4 10h.01M9.8 10h.01M13.2 10h.01M16.6 10h.01M7.4 13.6h9.2"/>',
  help: '<circle cx="12" cy="12" r="8.6"/><path d="M9.5 9.4a2.6 2.6 0 1 1 3.8 2.3c-.8.5-1.3 1-1.3 2"/><circle cx="12" cy="16.9" r=".9" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 11.2v5.2"/><circle cx="12" cy="7.9" r=".9" fill="currentColor" stroke="none"/>',
}

const html = computed(() => P[props.name] || '')
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="stroke"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    v-html="html"
  />
</template>
