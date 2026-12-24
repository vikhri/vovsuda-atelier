<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import StaffBar from './StaffBar.vue'
defineProps<{ valid: boolean; name?: string | null; email?: string; role?: string; reset?: boolean }>()
const form = useForm({ password: '', password_confirmation: '' })
// Ошибка самой ссылки приходит отдельным ключом, не полем формы.
const linkError = () => (form.errors as Record<string, string | undefined>).link
const submit = () => form.post(location.pathname, { onFinish: () => form.reset() })
</script>

<template>
  <div class="at staff">
    <StaffBar />
    <main class="auth">
      <template v-if="valid">
        <h1>{{ reset ? 'Новый пароль' : 'Вход в ателье' }}</h1>
        <p class="sub">{{ name || email }} · {{ role }}</p>
        <form @submit.prevent="submit">
          <div class="field">
            <label for="email">Почта</label>
            <input id="email" class="input" type="email" autocomplete="username" :value="email" readonly>
          </div>
          <div class="field">
            <label for="password">Пароль, не короче 10 символов</label>
            <input id="password" v-model="form.password" class="input" type="password" autocomplete="new-password" minlength="10"
              required :aria-invalid="form.hasErrors" aria-describedby="e-password">
          </div>
          <div class="field">
            <label for="again">Пароль ещё раз</label>
            <input id="again" v-model="form.password_confirmation" class="input" type="password" autocomplete="new-password"
              minlength="10" required :aria-invalid="form.hasErrors" aria-describedby="e-password">
            <FieldError v-if="form.hasErrors" id="e-password">
              {{ linkError() ?? 'Пароли должны совпадать и быть не короче 10 символов' }}</FieldError>
          </div>
          <div><button class="btn" :class="{ loading: form.processing }" :disabled="form.processing">
            {{ reset ? 'Сохранить и войти' : 'Задать пароль и войти' }}</button></div>
        </form>
        <p class="after">{{ reset ? 'Остальные ваши сессии завершатся.' : 'Ссылка одноразовая.' }}</p>
      </template>
      <template v-else>
        <h1>Ссылка недействительна</h1>
        <p class="sub">Срок ссылки истёк, её уже использовали или доступ закрыт. Попросите администратора выдать новую.</p>
        <a class="btn ghost" href="/atelier/login">Ко входу</a>
      </template>
    </main>
  </div>
</template>
