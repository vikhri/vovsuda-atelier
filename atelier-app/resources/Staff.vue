<script setup lang="ts">
import { ref } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import Shell from './Shell.vue'
import { changedAt } from './format'

type Employee = {
  id: number
  name: string | null
  email: string
  role: string
  state: 'active' | 'invited' | 'blocked'
  self: boolean
  link_expires_at: string | null
  history: { action: string; from: string | null; to: string | null; author: string; created_at: string }[]
}
const props = defineProps<{
  staff: Employee[]
  roles: Record<string, string>
  states: Record<string, string>
  link: { email: string; url: string; expires_at: string; reset: boolean } | null
}>()
const inviting = ref(false)
const form = useForm({ name: '', email: '', role: 'master' })
const action = useForm({})
const copied = ref(false)
const actions: Record<string, string> = {
  invite: 'Приглашение', invite_link: 'Новая ссылка-приглашение', password_link: 'Ссылка для нового пароля',
  activate: 'Задан пароль, учётка действует', password: 'Пароль изменён', role: 'Роль',
  block: 'Заблокирован', unblock: 'Разблокирован',
}
const describe = (change: Employee['history'][number]) => actions[change.action] + (change.action === 'role' || change.action === 'invite'
  ? ': ' + [change.from, change.to].filter(Boolean).map(r => props.roles[r!] ?? r).join(' → ') : '')
function invite() {
  form.post('/atelier/staff', { preserveScroll: true, onSuccess() {
    form.reset()
    inviting.value = false
  } })
}
const post = (employee: Employee, path: string, data = {}) => {
  copied.value = false
  action.transform(() => data).post('/atelier/staff/' + employee.id + '/' + path, { preserveScroll: true })
}
async function copy() {
  await navigator.clipboard.writeText(props.link!.url)
  copied.value = true
}
</script>

<template>
  <Shell>
    <small>Ателье / Сотрудники</small>
    <div class="row">
      <h1>{{ inviting ? 'Приглашение' : 'Сотрудники' }}</h1>
      <button @click="inviting = !inviting">{{ inviting ? 'К списку' : '+ Пригласить' }}</button>
    </div>
    <section v-if="link" class="issued" role="status">
      <p>{{ link.reset ? 'Ссылка для нового пароля' : 'Приглашение' }} для {{ link.email }} действует до
        {{ changedAt(link.expires_at) }}. Ссылка видна только сейчас: скопируйте и передайте её сотруднику лично.</p>
      <input :value="link.url" readonly aria-label="Ссылка для сотрудника" @focus="($event.target as HTMLInputElement).select()">
      <button type="button" class="outline" @click="copy">{{ copied ? 'Скопировано' : 'Скопировать' }}</button>
    </section>
    <form v-if="inviting" class="create" @submit.prevent="invite">
      <label>Имя<input v-model="form.name" autocomplete="off" maxlength="120" required>
        <span v-if="form.errors.name" role="alert">Укажите имя</span></label>
      <label>Почта<input v-model="form.email" type="email" autocomplete="off" required>
        <span v-if="form.errors.email" role="alert">{{ form.errors.email }}</span></label>
      <label class="wide">Роль
        <select v-model="form.role" required>
          <option v-for="(title, key) in roles" :key="key" :value="key">{{ title }}</option>
        </select>
      </label>
      <p class="wide">Мастер не видит цены, платежи и номер отправления. Сотрудник задаст пароль сам по ссылке, она
        действует 72 часа.</p>
      <button :disabled="form.processing">Пригласить</button>
    </form>
    <template v-else>
      <p v-if="action.hasErrors" role="alert">{{ Object.values(action.errors)[0] }}</p>
      <details v-for="employee in staff" :key="employee.id">
        <summary>
          <span><span class="tag" :class="{ alert: employee.state === 'blocked' }">{{ states[employee.state] }}</span></span>
          <span>{{ roles[employee.role] ?? employee.role }}</span>
          <strong>{{ employee.name || employee.email }}</strong>
          <span>{{ employee.email }}{{ employee.self ? ' · это вы' : '' }}</span>
        </summary>
        <section>
          <p v-if="employee.state === 'invited'" class="history">
            {{ employee.link_expires_at ? 'Ссылка действует до ' + changedAt(employee.link_expires_at) : 'Ссылка истекла, выдайте новую' }}
          </p>
          <label v-if="!employee.self">Роль сотрудника
            <select :value="employee.role" :disabled="action.processing"
              @change="post(employee, 'role', { role: ($event.target as HTMLSelectElement).value })">
              <option v-for="(title, key) in roles" :key="key" :value="key">{{ title }}</option>
            </select>
          </label>
          <div class="moves">
            <button v-if="employee.state !== 'blocked'" type="button" class="outline" :disabled="action.processing"
              @click="post(employee, 'link')">{{ employee.state === 'invited' ? 'Новая ссылка-приглашение' : 'Ссылка для нового пароля' }}</button>
            <button v-if="!employee.self && employee.state !== 'blocked'" type="button" class="outline alert"
              :disabled="action.processing" @click="post(employee, 'block')">Заблокировать</button>
            <button v-if="employee.state === 'blocked'" type="button" class="outline" :disabled="action.processing"
              @click="post(employee, 'unblock')">Разблокировать</button>
          </div>
          <p v-if="employee.state !== 'blocked' && !employee.self" class="history">
            Блокировка сразу завершает все сессии сотрудника и гасит выданную ссылку.</p>
          <ol class="history" aria-label="Журнал учётки">
            <li v-for="(change, index) in employee.history" :key="index">
              <time :datetime="change.created_at">{{ changedAt(change.created_at) }}</time>
              {{ describe(change) }} · {{ change.author }}
            </li>
          </ol>
        </section>
      </details>
    </template>
  </Shell>
</template>
