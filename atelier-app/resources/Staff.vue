<script setup lang="ts">
import { ref } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import StaffBar from './StaffBar.vue'
import { changedAt, journalAt } from './format'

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
  block: 'Блокировка', unblock: 'Разблокировка',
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
  <div class="at staff">
    <StaffBar section="staff" />
    <main class="page people">
      <div class="page-head">
        <h1>{{ inviting ? 'Приглашение' : 'Сотрудники' }}</h1>
        <button type="button" class="btn" :class="{ ghost: inviting }" @click="inviting = !inviting">{{ inviting ? 'К списку' : '+ Пригласить' }}</button>
      </div>
      <section v-if="link" class="issued" role="status">
        <p>{{ link.reset ? 'Ссылка для нового пароля' : 'Приглашение' }} для {{ link.email }} действует до
          {{ changedAt(link.expires_at) }}. Ссылка видна только сейчас: скопируйте и передайте её сотруднику лично.</p>
        <div class="inline">
          <input :value="link.url" class="input" readonly aria-label="Ссылка для сотрудника" @focus="($event.target as HTMLInputElement).select()">
          <button type="button" class="btn ghost" @click="copy">{{ copied ? 'Скопировано' : 'Скопировать' }}</button>
        </div>
      </section>
      <form v-if="inviting" class="create" @submit.prevent="invite">
        <div class="field">
          <label for="i-name">Имя</label>
          <input id="i-name" v-model="form.name" class="input" autocomplete="off" maxlength="120" required :aria-invalid="!!form.errors.name" aria-describedby="ie-name">
          <FieldError v-if="form.errors.name" id="ie-name">Укажите имя</FieldError>
        </div>
        <div class="field">
          <label for="i-email">Почта</label>
          <input id="i-email" v-model="form.email" class="input" type="email" autocomplete="off" required :aria-invalid="!!form.errors.email" aria-describedby="ie-email">
          <FieldError v-if="form.errors.email" id="ie-email">{{ form.errors.email }}</FieldError>
        </div>
        <div class="field wide">
          <label for="i-role">Роль</label>
          <select id="i-role" v-model="form.role" class="select" required>
            <option v-for="(title, key) in roles" :key="key" :value="key">{{ title }}</option>
          </select>
          <span class="hint">Мастер не видит цены, платежи и номер отправления. Пароль сотрудник задаёт по ссылке, она действует 72 часа.</span>
        </div>
        <div class="wide"><button class="btn" :class="{ loading: form.processing }" :disabled="form.processing">Пригласить</button></div>
      </form>
      <template v-else>
        <FieldError v-if="action.hasErrors">{{ Object.values(action.errors)[0] }}</FieldError>
        <div class="olist">
          <details v-for="employee in staff" :key="employee.id">
            <summary>
              <span class="main"><span class="oname">{{ employee.name || employee.email }}</span>
                <span class="ometa">{{ employee.email }}</span><span v-if="employee.self" class="ometa"> · это вы</span></span>
              <span class="role">{{ roles[employee.role] ?? employee.role }}</span>
              <span class="tag" :class="{ alert: employee.state === 'blocked', light: employee.state === 'invited' }">{{ states[employee.state] }}</span>
            </summary>
            <div class="manage">
              <p v-if="employee.state === 'invited'" class="muted">
                {{ employee.link_expires_at ? 'Ссылка действует до ' + changedAt(employee.link_expires_at) : 'Ссылка истекла, выдайте новую' }}</p>
              <div v-if="!employee.self" class="field">
                <label :for="'r-' + employee.id">Роль сотрудника</label>
                <select :id="'r-' + employee.id" class="select" :value="employee.role" :disabled="action.processing"
                  @change="post(employee, 'role', { role: ($event.target as HTMLSelectElement).value })">
                  <option v-for="(title, key) in roles" :key="key" :value="key">{{ title }}</option>
                </select>
              </div>
              <div class="acts">
                <button v-if="employee.state !== 'blocked'" type="button" class="btn ghost" :disabled="action.processing"
                  @click="post(employee, 'link')">{{ employee.state === 'invited' ? 'Новая ссылка-приглашение' : 'Ссылка для нового пароля' }}</button>
                <button v-if="!employee.self && employee.state !== 'blocked'" type="button" class="btn ghost danger"
                  :disabled="action.processing" @click="post(employee, 'block')">Заблокировать</button>
                <button v-if="employee.state === 'blocked'" type="button" class="btn ghost" :disabled="action.processing"
                  @click="post(employee, 'unblock')">Разблокировать</button>
              </div>
              <p v-if="employee.state !== 'blocked' && !employee.self" class="hint">
                Блокировка сразу завершает все сессии сотрудника и гасит выданную ссылку.</p>
              <ol class="hist" aria-label="Журнал учётки">
                <li v-for="(change, index) in employee.history" :key="index">
                  <time :datetime="change.created_at">{{ journalAt(change.created_at) }}</time>
                  <span>{{ describe(change) }}<small>{{ change.author }}</small></span>
                </li>
              </ol>
            </div>
          </details>
        </div>
      </template>
    </main>
  </div>
</template>
