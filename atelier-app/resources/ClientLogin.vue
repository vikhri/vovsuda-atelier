<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'
import ClientShell from './ClientShell.vue'
import FieldError from './FieldError.vue'
import { PHONE, TEL } from './site/links'

const props = defineProps<{ pending: string | null; wait: number; minutes: number; stand: boolean }>()
const ask = useForm({ email: props.pending ?? '' })
const check = useForm({ code: '' })
/** Шаг кода показывается после запроса; «Другая почта» возвращает к первому шагу. */
const step = ref<'email' | 'code'>(props.pending ? 'code' : 'email')
const left = ref(props.wait)
let timer = 0
function tick() {
  clearInterval(timer)
  if (left.value > 0) timer = window.setInterval(() => { if (--left.value <= 0) clearInterval(timer) }, 1000)
}
tick()
onBeforeUnmount(() => clearInterval(timer))
watch(() => [props.pending, props.wait], () => {
  left.value = props.wait
  if (props.pending) step.value = 'code'
  tick()
})
const field = ref<HTMLInputElement>()
watch(step, async () => {
  await nextTick()
  field.value?.focus()
})

function request() {
  ask.post('/atelier/kabinet/kod', { onSuccess() {
    check.reset()
    // Почта та же, что в прошлый раз: сервер ответил тем же, но шаг всё равно меняется.
    if (props.pending) step.value = 'code'
  } })
}
function resend() {
  ask.email = props.pending ?? ask.email
  request()
}
</script>

<template>
  <ClientShell :stand="stand" current="orders">
    <main class="auth">
      <h1>Мои заказы</h1>
      <template v-if="step === 'email'">
        <p class="sub">Укажите почту, которую вы оставили в заявке или в ателье. Мы пришлём код для входа.</p>
        <form @submit.prevent="request">
          <div class="field">
            <label for="email">Почта</label>
            <input id="email" ref="field" v-model="ask.email" class="input" type="email" autocomplete="email" required
              :aria-invalid="!!ask.errors.email" aria-describedby="e-email">
            <FieldError v-if="ask.errors.email" id="e-email">
              {{ ask.errors.email.startsWith('Слишком') ? ask.errors.email : 'Проверьте почту' }}</FieldError>
          </div>
          <div><button class="btn" :class="{ loading: ask.processing }" :disabled="ask.processing">Получить код</button></div>
        </form>
      </template>
      <template v-else>
        <p class="sub">Если по почте <b>{{ pending }}</b> есть заявка или заказ, мы отправили на неё код. Письмо приходит за пару
          минут, проверьте и папку «Спам». Код действует {{ minutes }} минут.</p>
        <form @submit.prevent="check.post('/atelier/kabinet/vhod')">
          <div class="field">
            <label for="code">Код из письма</label>
            <input id="code" ref="field" v-model="check.code" class="input code" inputmode="numeric" autocomplete="one-time-code"
              maxlength="6" pattern="[0-9 ]*" required :aria-invalid="!!check.errors.code" aria-describedby="e-code">
            <FieldError v-if="check.errors.code" id="e-code">{{ check.errors.code }}</FieldError>
          </div>
          <div class="acts">
            <button class="btn" :class="{ loading: check.processing }" :disabled="check.processing">Войти</button>
            <button type="button" class="link" @click="step = 'email'">Другая почта</button>
          </div>
          <div>
            <button type="button" class="link" :disabled="left > 0 || ask.processing" @click="resend">
              {{ left > 0 ? `Отправить код ещё раз через ${left} с` : 'Отправить код ещё раз' }}</button>
            <FieldError v-if="ask.errors.email">{{ ask.errors.email }}</FieldError>
          </div>
        </form>
      </template>
      <p class="after">Заказа ещё нет? <a href="/atelier/zayavka">Оставьте заявку</a>. Сменили почту — позвоните в ателье:
        <a :href="TEL">{{ PHONE }}</a>.</p>
    </main>
  </ClientShell>
</template>
