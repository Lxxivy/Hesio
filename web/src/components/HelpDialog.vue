<script setup>
/**
 * 帮助弹窗：上手步骤、键盘快捷键与外观入口。
 * - 由顶栏「帮助」按钮或任意页面派发 window 事件 hesio:open-help 打开（open 状态由 TopBar 持有）。
 * - Esc / 点击遮罩 / 关闭按钮 关闭；Tab 焦点保持在弹窗内，关闭后焦点归还触发元素。
 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
})
const emit = defineEmits(['close', 'goto-settings'])

const dialogRef = ref(null)
const closeBtn = ref(null)
let previousFocus = null

const steps = [
  { title: '进入项目', text: '从左侧「我的项目」进入项目；还没有项目时，回工作台点「新建项目」创建第一个。' },
  { title: '在看板推进事项', text: '新建事项并写下验收条件；点开事项可提交成果、登记阻塞或申请变更。' },
  { title: '讨论直接转事项', text: '在「讨论」里选中某条消息「转为事项」，带着上下文进入看板。' },
  { title: '计划变更走审批', text: '在「计划变更」发起申请，负责人批准后自动应用到事项与依赖。' },
  { title: '贡献确认与审计', text: '在「贡献确认」核对协作记录并确认或提出异议；关键动作都留在「审计与归档」。' },
]

const keys = [
  { label: '打开搜索（任意页面）', keys: ['Ctrl / ⌘', 'K'] },
  { label: '在搜索框执行搜索', keys: ['Enter'] },
  { label: '在讨论输入框发送消息', keys: ['Ctrl / ⌘', 'Enter'] },
  { label: '关闭弹窗或菜单', keys: ['Esc'] },
]

function onKeydown(e) {
  if (!props.open) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
    return
  }
  if (e.key !== 'Tab') return
  const nodes = dialogRef.value?.querySelectorAll('button, [href], [tabindex]:not([tabindex="-1"])')
  const list = nodes ? Array.from(nodes).filter((n) => !n.disabled && n.offsetParent !== null) : []
  if (!list.length) return
  const first = list[0]
  const last = list[list.length - 1]
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

watch(
  () => props.open,
  async (open) => {
    if (typeof document === 'undefined') return
    if (open) {
      previousFocus = document.activeElement
      await nextTick()
      closeBtn.value?.focus()
    } else if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus()
      previousFocus = null
    }
  },
)

onMounted(() => window.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="help-mask" @click.self="emit('close')">
      <div
        ref="dialogRef"
        class="help"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hesio-help-title"
      >
        <header class="help-head">
          <div>
            <span class="kicker">Hesio 使用指南</span>
            <h2 id="hesio-help-title" class="help-title">帮助与快捷键</h2>
          </div>
          <button
            ref="closeBtn"
            type="button"
            class="help-x"
            aria-label="关闭帮助"
            title="关闭（Esc）"
            @click="emit('close')"
          >
            <Icon name="x" :size="16" />
          </button>
        </header>

        <div class="help-body">
          <section>
            <h3 class="help-h3">一条工作从哪里开始</h3>
            <ol class="steps">
              <li v-for="(s, i) in steps" :key="s.title">
                <span class="step-n num">{{ i + 1 }}</span>
                <div>
                  <b>{{ s.title }}</b>
                  <span>{{ s.text }}</span>
                </div>
              </li>
            </ol>
          </section>

          <section>
            <h3 class="help-h3">键盘快捷键</h3>
            <ul class="keys">
              <li v-for="k in keys" :key="k.label">
                <span>{{ k.label }}</span>
                <span class="kbd-group">
                  <kbd v-for="part in k.keys" :key="part">{{ part }}</kbd>
                </span>
              </li>
            </ul>
          </section>

          <section class="help-look">
            <div>
              <h3 class="help-h3">外观、账号与通知</h3>
              <p class="help-p">
                点右上角头像打开账号菜单，即可进入「设置」或「外观与主题」，地址栏的 ?theme= 参数会随主题切换同步；左下角的「外观」色点也能快速切换。设置页里还能查看账号信息与快捷键，顶栏「通知」角标则提示未读事项。
              </p>
            </div>
            <button type="button" class="btn btn--sm" @click="emit('goto-settings')">
              <Icon name="sliders" :size="14" />
              前往设置
            </button>
          </section>
        </div>

        <footer class="help-foot">
          <span>Hesio v1.0.0 · 团队协作平台</span>
          <button type="button" class="btn btn--sm btn--primary" @click="emit('close')">知道了</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.help-mask {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.56);
}

.help {
  display: flex;
  flex-direction: column;
  width: min(580px, 100%);
  max-height: calc(100vh - 48px);
  background: var(--bg-card);
  border: 1px solid var(--line-2);
  border-radius: var(--r-2xl);
  box-shadow: 0 24px 70px -22px rgba(0, 0, 0, 0.65);
  overflow: hidden;
}

.help-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 24px 14px;
  flex: 0 0 auto;
}

.help-title {
  margin-top: 4px;
  font-size: 18px;
  font-weight: 500;
  line-height: 1.3;
}

.help-x {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: var(--r-md);
  color: var(--txt-2);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.help-x:hover {
  background: var(--bg-card-2);
  color: var(--txt);
}

.help-body {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 2px 24px 20px;
  overflow-y: auto;
  min-height: 0;
}

.help-h3 {
  margin-bottom: 10px;
  font-size: 13px;
  font-weight: 500;
  color: var(--txt);
}

.steps {
  display: flex;
  flex-direction: column;
  gap: 11px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.steps li {
  display: flex;
  gap: 11px;
  align-items: flex-start;
}

.step-n {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  border-radius: 50%;
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  font-size: 10.5px;
  color: var(--txt-2);
}

.steps b {
  display: block;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
}

.steps div > span {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-2);
}

.keys {
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--line);
}

.keys li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
  font-size: 12.5px;
  color: var(--txt-2);
}

.kbd-group {
  display: inline-flex;
  gap: 5px;
  flex: 0 0 auto;
}

kbd {
  display: inline-block;
  min-width: 22px;
  padding: 2px 6px;
  text-align: center;
  border: 1px solid var(--line-2);
  border-bottom-width: 2px;
  border-radius: 5px;
  background: var(--bg-card-2);
  color: var(--txt);
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.5;
  white-space: nowrap;
}

.help-look {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
  padding: 14px 16px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
}

.help-look .help-h3 {
  margin-bottom: 4px;
}

.help-p {
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt-2);
}

.help-look .btn {
  flex: 0 0 auto;
  white-space: nowrap;
}

.help-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 24px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}
</style>
