<script setup>
import { ref } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'
import { useAuth } from '@/composables/useAuth'

const route = useRoute()
const { login } = useAuth()
const username = ref('chen')
const pwd = ref('demo1234')
const showPwd = ref(false)
const loading = ref(false)
const formError = ref('')

async function submit() {
  if (loading.value) return
  formError.value = ''
  if (!username.value.trim() || !pwd.value) {
    formError.value = '请输入用户名和密码'
    return
  }
  loading.value = true
  try {
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : undefined
    await login({ username: username.value.trim(), password: pwd.value, redirect })
  } catch (error) {
    formError.value =
      error?.status === 401
        ? error.message || '用户名或密码不正确'
        : error?.message || '登录失败，请稍后重试'
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login">
    <!-- 左：产品与人话 -->
    <section class="brand-side">
      <header class="bs-head">
        <span class="mark">He</span>
        <span class="word">Hesio</span>
      </header>

      <div class="bs-main">
        <h1>让沟通<br />直接落成工作</h1>
        <p class="lede">
          讨论不再散落在群聊里。一句话变成事项，一份成果追溯到验收条件，
          一次协作沉淀为可确认的贡献。
        </p>

        <!-- 一屏一个亮点：真实形态的事项存根 -->
        <article class="ticket is-blocked">
          <div class="tk-top">
            <span class="tk-code num">HE-0142</span>
            <span class="pill pill--doing">处理中</span>
          </div>
          <h3 class="tk-title">登录态失效时前端未跳转</h3>
          <div class="tk-rows">
            <div class="tk-row"><span>负责人</span><b>陈晓豪</b></div>
            <div class="tk-row"><span>验收条件</span><b class="num">2 条</b></div>
            <div class="tk-row"><span>计划</span><b class="num">11-18 → 11-20</b></div>
          </div>
          <div class="tk-stub">
            <span class="tk-block">阻塞 · 等待后端补字段</span>
            <span class="tk-src">来自讨论 ds-1</span>
          </div>
        </article>
      </div>

      <footer class="bs-foot">
        <span>© 2026 Hesio</span>
        <i class="sep" />
        <span>需求规格说明书 v0.5 演示原型</span>
      </footer>
    </section>

    <!-- 右：登录 -->
    <section class="form-side">
      <div class="form-wrap">
        <h2>登录协作空间</h2>
        <p class="sub">使用团队邮箱登录，或通过企业 SSO 进入。</p>

        <form class="form" @submit.prevent="submit">
          <label class="label" for="username">用户名或工作邮箱</label>
          <input
            id="username"
            v-model="username"
            class="field"
            type="text"
            autocomplete="username"
            :disabled="loading"
          />

          <div class="pwd-label">
            <label class="label" for="pwd">密码</label>
            <a class="link" href="#">忘记密码？</a>
          </div>
          <div class="pwd">
            <input
              id="pwd"
              v-model="pwd"
              class="field"
              :type="showPwd ? 'text' : 'password'"
              autocomplete="current-password"
              :disabled="loading"
            />
            <button type="button" class="eye" :title="showPwd ? '隐藏' : '显示'" @click="showPwd = !showPwd">
              <Icon :name="showPwd ? 'eye' : 'lock'" :size="15" />
            </button>
          </div>

          <label class="remember">
            <input type="checkbox" checked />
            <span>在此设备保持登录 7 天</span>
          </label>

          <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>

          <button class="btn btn--primary btn--lg submit" type="submit" :disabled="loading">
            {{ loading ? '正在进入…' : '登录' }}
            <Icon v-if="!loading" name="arrowRight" :size="15" />
          </button>
        </form>

        <div class="or"><i /><span>或</span><i /></div>

        <button class="btn btn--lg sso">
          <span class="sso-mark num">SSO</span>
          使用企业单点登录
        </button>

        <div class="invite">
          <span>还没有协作空间？</span>
          <a href="#">创建一个</a>
        </div>

        <p class="demo-hint">
          演示账号：<b class="num">chen</b> / <b class="num">demo1234</b>
          （其他成员 li、zhou、lin、wang、zhao 同密码）
        </p>
      </div>

      <footer class="form-foot">
        <span>© 2026 Hesio · 演示数据</span>
        <router-link to="/index" class="back">返回原型索引</router-link>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.login {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 520px;
  height: 100vh;
  background: var(--bg-page);
}

/* ---------- 品牌侧：平铺，不要色斑 ---------- */
.brand-side {
  display: flex;
  flex-direction: column;
  padding: 40px 64px 32px;
  border-right: 1px solid var(--line);
  overflow: hidden;
}

.bs-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}

.mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  background: var(--btn-solid);
  color: var(--txt-inverse);
  font-family: var(--font-mono);
  font-size: 10px;
}

.word {
  font-size: 15px;
  font-weight: 500;
}

.bs-main {
  margin: auto 0;
  max-width: 520px;
}

.bs-main h1 {
  font-size: 40px;
  line-height: 1.32;
  font-weight: 500;
}

.bs-main .lede {
  margin-top: 16px;
  max-width: 440px;
}

/* 事项存根：编号 + 虚线撕口 + 阻塞发丝线 */
.ticket {
  position: relative;
  margin-top: 40px;
  max-width: 460px;
  border: 1px solid var(--line);
  border-radius: var(--r-2xl);
  background: var(--bg-card);
  overflow: hidden;
}

.ticket.is-blocked::before {
  content: "";
  position: absolute;
  left: 0;
  top: 16px;
  bottom: 16px;
  width: 2px;
  background: var(--st-block-fg);
}

.tk-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px 0;
}

.tk-code {
  font-size: 11.5px;
  color: var(--txt-2);
}

.tk-title {
  padding: 8px 20px 14px;
  font-size: 15px;
  font-weight: 500;
}

.tk-rows {
  padding: 0 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tk-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  font-size: 12px;
}

.tk-row span {
  color: var(--txt-3);
}

.tk-row b {
  font-weight: 400;
  color: var(--txt-2);
}

.tk-stub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-top: 1px dashed var(--line-2);
  background: var(--bg-sunken);
  font-size: 11.5px;
}

.tk-block {
  color: var(--st-block-fg);
}

.tk-src {
  color: var(--txt-3);
}

.bs-foot {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 11px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

/* ---------- 表单侧 ---------- */
.form-side {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 40px 56px;
  background: var(--bg-shell);
}

.form-wrap {
  width: 100%;
  max-width: 360px;
  margin: 0 auto;
}

.form-wrap h2 {
  font-size: 22px;
  font-weight: 500;
}

.sub {
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--txt-2);
}

.form {
  margin-top: 28px;
  display: flex;
  flex-direction: column;
}

.form .field + .label,
.pwd-label {
  margin-top: 16px;
}

.pwd-label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.pwd-label .label {
  margin-bottom: 8px;
}

.link {
  font-size: 11.5px;
  color: var(--brand);
}

.link:hover {
  text-decoration: underline;
}

.pwd {
  position: relative;
}

.eye {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.eye:hover {
  color: var(--txt-2);
  background: var(--hairline);
}

.remember {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  font-size: 12px;
  color: var(--txt-2);
  cursor: pointer;
}

.remember input {
  width: 14px;
  height: 14px;
  accent-color: var(--brand);
}

.form-error {
  margin-top: 14px;
  padding: 8px 10px;
  border: 1px solid var(--st-block-fg);
  border-radius: var(--r-sm);
  background: var(--st-block-bg, var(--bg-sunken));
  color: var(--st-block-fg);
  font-size: 12px;
  line-height: 1.5;
}

.submit {
  margin-top: 24px;
  width: 100%;
}

.submit:disabled {
  opacity: 0.7;
  cursor: default;
}

.or {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 20px 0;
  font-size: 11px;
  color: var(--txt-3);
}

.or i {
  flex: 1 1 auto;
  height: 1px;
  background: var(--line);
}

.sso {
  width: 100%;
  gap: 8px;
}

.sso-mark {
  font-size: 9.5px;
  padding: 1px 4px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line-2);
  color: var(--txt-3);
}

.invite {
  margin-top: 24px;
  text-align: center;
  font-size: 12px;
  color: var(--txt-3);
}

.invite a {
  color: var(--brand);
  margin-left: 4px;
}

.invite a:hover {
  text-decoration: underline;
}

.demo-hint {
  margin-top: 18px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-3);
}

.demo-hint b {
  font-weight: 500;
  color: var(--txt-2);
}

.form-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 32px;
  font-size: 11px;
  color: var(--txt-3);
}

.back:hover {
  color: var(--txt-2);
}
</style>
