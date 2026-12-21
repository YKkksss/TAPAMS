<script setup lang="ts">
import {ref} from 'vue'
import {Orbit,UserRound,LockKeyhole,Eye,EyeOff,ArrowRight} from '@lucide/vue'
import type {Profile} from './model'
const props=defineProps<{notice:string}>()
const emit=defineEmits<{signed:[user:Profile]}>()
const registering=ref(false)
const username=ref('')
const password=ref('')
const confirm=ref('')
const visible=ref(false)
const remember=ref(true)
const busy=ref(false)
const error=ref(props.notice)
function toggle() {
  registering.value=!registering.value
  password.value=confirm.value=error.value=''
  visible.value=false
}
async function submit() {
  if (busy.value) return
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(username.value)) {
    error.value='账号需为 3 至 32 位，以字母或数字开头，可含 . _ -'
    return
  }
  if (!password.value.trim() || [...password.value].length<8 || new TextEncoder().encode(password.value).length>72) {
    error.value='密码至少 8 个字符，最多 72 字节'
    return
  }
  if (registering.value && password.value!==confirm.value) {
    error.value='两次输入的密码不一致'
    return
  }
  busy.value=true
  error.value=''
  try {
    const method=registering.value?'register':'login'
    const result=await window.pod[method]({username:username.value,password:password.value,remember:remember.value})
    if (result.ok) emit('signed',result.value)
    else {
      const messages:Record<string,string>={unauthorized:'账号或密码错误',conflict:'该账号已注册，请直接登录',limited:'操作频繁，请稍后再试',input:'账号或密码格式有误'}
      error.value=messages[result.error] || '服务器暂不可用，请稍后重试'
    }
  } catch { error.value='无法连接服务器' }
  finally { busy.value=false }
}
</script>

<template>
  <main class="login">
    <form @submit.prevent="submit">
      <div class="brand"><Orbit :size="26"/>泰国服装 POD 工作台</div>
      <h1>{{registering?'注册账号':'登录工作台'}}</h1>
      <label for="account">账号</label>
      <div class="field"><UserRound/><input id="account" v-model.trim="username" autocomplete="username" placeholder="请输入账号" maxlength="32" required :disabled="busy"></div>
      <label for="password">密码</label>
      <div class="field"><LockKeyhole/><input id="password" v-model="password" :type="visible?'text':'password'" :autocomplete="registering?'new-password':'current-password'" :placeholder="registering?'至少 8 个字符':'请输入密码'" required :disabled="busy">
        <button type="button" :title="visible?'隐藏密码':'显示密码'" @click="visible=!visible"><EyeOff v-if="visible"/><Eye v-else/></button>
      </div>
      <template v-if="registering">
        <label for="confirm">确认密码</label>
        <div class="field"><LockKeyhole/><input id="confirm" v-model="confirm" :type="visible?'text':'password'" autocomplete="new-password" placeholder="请再次输入密码" required :disabled="busy"></div>
      </template>
      <label class="remember"><input type="checkbox" v-model="remember" :disabled="busy">在此电脑保持登录 7 天</label>
      <p v-if="error" role="alert">{{error}}</p>
      <button type="submit" class="primary" :disabled="busy">{{busy?'请稍候…':registering?'注册并登录':'登录'}}<ArrowRight/></button>
      <button class="switch" type="button" :disabled="busy" @click="toggle">{{registering?'已有账号，去登录':'注册新账号'}}</button>
    </form>
  </main>
</template>

<style scoped>
.login .remember {display:flex;align-items:center;gap:8px;width:fit-content;cursor:pointer}
.remember input {margin:0}
.switch {margin:16px auto 0;padding:6px 12px;color:var(--accent);display:flex}
.field button {width:32px;height:32px}
</style>
