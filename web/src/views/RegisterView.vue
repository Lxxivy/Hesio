<script setup>
import { ref } from 'vue'
import Icon from '@/components/Icon.vue'
import { useAuth } from '@/composables/useAuth'

const { register } = useAuth()
const username = ref('')
const name = ref('')
const email = ref('')
const pwd = ref('')
const pwd2 = ref('')
const showPwd = ref(false)
const loading = ref(false)
const formError = ref('')
const fieldErrors = ref({})

function validate() {
  const errors = {}
  const u = username.value.trim()
  if (!u) errors.username = '请输入用户名'
  else if (!/^[A-Za-z0-9_]{3,32}$/.test(u)) errors.username = '3–32 位字母、数字或下划线'
  if (!name.value.trim()) errors.name = '请输入姓名'
  else if (name.value.trim().length > 40) errors.name = '姓名不能超过 40 个字符'
  if (email.value.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.value.trim())) errors.email = '邮箱格式不正确'
  if (!pwd.value) errors.password = '请输入密码'
  else if (pwd.value.length < 6) errors.password = '密码至少 6 位'
  if (pwd2.value !== pwd.value) errors.password2 = '两次输入的密码不一致'
  return errors
}

async function submit() {
  if (loading.value) return
  formError.value = ''
  fieldErrors.value = validate()
  if (Object.keys(fieldErrors.value).length) return
  loading.value = true
  try {
    await register({
      username: username.value.trim(),
      name: name.value.trim(),
      password: pwd.value,
      email: email.value.trim() || undefined,
    })
  } catch (error) {
    formError.value = error?.message || '注册失败，请稍后重试'
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="register">
    <div class="card">
      <header class="head">
        <span class="mark">He</span>
        <span class="word">Hesio</span>
      </header>

      <h1>创建账号</h1>
      <p class="sub">注册后即可创建项目、把讨论变成可验收的事项。</p>

      <form class="form" novalidate @submit.prevent="submit">
        <label class="label" for="name">姓名</label>
        <input id="name" v-model="name" class="field" type="text" autocomplete="name" maxlength="40" :disabled="loading" />
        <p v-if="fieldErrors.name" class="field-err">{{ fieldErrors.name }}</p>

        <label class="label" for="username">用户名</label>
        <input
          id="username"
          v-model="username"
          class="field"
          type="text"
          autocomplete="username"
          maxlength="32"
          placeholder="登录时使用，字母、数字或下划线"
          :disabled="loading"
        />
        <p v-if="fieldErrors.username" class="field-err">{{ fieldErrors.username }}</p>

        <label class="label" for="email">工作邮箱（选填）</label>
        <input id="email" v-model="email" class="field" type="email" autocomplete="email" :disabled="loading" />
        <p v-if="fieldErrors.email" class="field-err">{{ fieldErrors.email }}</p>

        <label class="label" for="pwd">密码</label>
        <div class="pwd">
          <input
            id="pwd"
            v-model="pwd"
            class="field"
            :type="showPwd ? 'text' : 'password'"
            autocomplete="new-password"
            placeholder="至少 6 位"
            :disabled="loading"
          />
          <button type="button" class="eye" :title="showPwd ? '隐藏' : '显示'" @click="showPwd = !showPwd">
            <Icon :name="showPwd ? 'eye' : 'lock'" :size="15" />
          </button>
        </div>
        <p v-if="fieldErrors.password" class="field-err">{{ fieldErrors.password }}</p>

        <label class="label" for="pwd2">确认密码</label>
        <input
          id="pwd2"
          v-model="pwd2"
          class="field"
          :type="showPwd ? 'text' : 'password'"
          autocomplete="new-password"
          :disabled="loading"
        />
        <p v-if="fieldErrors.password2" class="field-err">{{ fieldErrors.password2 }}</p>

        <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>

        <button class="btn btn--primary btn--lg submit" type="submit" :disabled="loading">
          {{ loading ? '正在创建…' : '注册并进入' }}
          <Icon v-if="!loading" name="arrowRight" :size="15" />
        </button>
      </form>

      <p class="foot">
        已有账号？
        <router-link to="/login">返回登录</router-link>
      </p>
    </div>
  </div>
</template>

<style scoped>
.register {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 40px 24px;
  background: var(--bg-page);
}

.card {
  width: 100%;
  max-width: 420px;
  padding: 36px 36px 28px;
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  background: var(--bg-card);
}

.head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 28px;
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

h1 {
  font-size: 22px;
  font-weight: 500;
}

.sub {
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--txt-2);
}

.form {
  margin-top: 24px;
  display: flex;
  flex-direction: column;
}

.form .label {
  margin: 14px 0 6px;
}

.form .label:first-child {
  margin-top: 0;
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

.field-err {
  margin-top: 6px;
  font-size: 12px;
  color: var(--st-block-fg);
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
  margin-top: 22px;
  width: 100%;
}

.submit:disabled {
  opacity: 0.7;
  cursor: default;
}

.foot {
  margin-top: 20px;
  text-align: center;
  font-size: 12px;
  color: var(--txt-3);
}

.foot a {
  margin-left: 4px;
  color: var(--brand);
}

.foot a:hover {
  text-decoration: underline;
}
</style>
