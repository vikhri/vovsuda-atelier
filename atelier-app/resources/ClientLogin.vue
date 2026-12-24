<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'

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

function request() {
  ask.post('/atelier/kabinet/kod', { onSuccess: () => check.reset() })
}
function resend() {
  ask.email = props.pending ?? ask.email
  request()
}
</script>

<template>
  <div class="old">
    <main class="login">
      <div class="brand">VOVSUDA</div>
      <small>Ателье</small>
      <h1>Мои заказы</h1>
      <form v-if="step === 'email'" @submit.prevent="request">
        <p>Укажите почту, которую вы оставили в заявке или в ателье. Мы пришлём код для входа.</p>
        <label>Почта<input v-model="ask.email" type="email" autocomplete="email" required></label>
        <p v-if="ask.errors.email" role="alert">{{ ask.errors.email.startsWith('Слишком') ? ask.errors.email : 'Проверьте почту' }}</p>
        <button :disabled="ask.processing">Получить код</button>
      </form>
      <form v-else @submit.prevent="check.post('/atelier/kabinet/vhod')">
        <p>Если по почте <b>{{ pending }}</b> оформлен заказ, мы отправили на неё код. Письмо приходит за пару минут,
          проверьте и папку «Спам». Код действует {{ minutes }} минут.</p>
        <label>Код из письма
          <input v-model="check.code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9 ]*" required>
        </label>
        <p v-if="check.errors.code" role="alert">{{ check.errors.code }}</p>
        <button :disabled="check.processing">Войти</button>
        <div class="row">
          <button type="button" class="link" :disabled="left > 0 || ask.processing" @click="resend">
            {{ left > 0 ? `Отправить код ещё раз через ${left} с` : 'Отправить код ещё раз' }}</button>
          <button type="button" class="link" @click="step = 'email'">Другая почта</button>
        </div>
        <p v-if="ask.errors.email" role="alert">{{ ask.errors.email }}</p>
      </form>
      <p class="history">Заявку можно оставить <a href="/atelier/zayavka">на странице ателье</a>.</p>
      <p class="history">{{ stand ? 'Закрытый стенд' : 'Локальная версия' }} · Только тестовые данные</p>
    </main>
  </div>
</template>
