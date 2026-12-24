<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
defineProps<{ valid: boolean; name?: string | null; email?: string; role?: string; reset?: boolean }>()
const form = useForm({ password: '', password_confirmation: '' })
// Ошибка самой ссылки приходит отдельным ключом, не полем формы.
const linkError = () => (form.errors as Record<string, string | undefined>).link
const submit = () => form.post(location.pathname, { onFinish: () => form.reset() })
</script>

<template>
  <div class="old">
    <main class="login">
      <div class="brand">VOVSUDA</div>
      <template v-if="valid">
        <h1>{{ reset ? 'Новый пароль' : 'Вход в ателье' }}</h1>
        <p>{{ name || email }} · {{ role }}</p>
        <form @submit.prevent="submit">
          <label>Почта<input type="email" autocomplete="username" :value="email" readonly></label>
          <label>Пароль, не короче 10 символов
            <input v-model="form.password" type="password" autocomplete="new-password" minlength="10" required></label>
          <label>Пароль ещё раз
            <input v-model="form.password_confirmation" type="password" autocomplete="new-password" minlength="10" required></label>
          <p v-if="linkError()" role="alert">{{ linkError() }}</p>
          <p v-else-if="form.hasErrors" role="alert">Пароли должны совпадать и быть не короче 10 символов</p>
          <button :disabled="form.processing">{{ reset ? 'Сохранить и войти' : 'Задать пароль и войти' }}</button>
        </form>
        <p>{{ reset ? 'Остальные ваши сессии завершатся.' : 'Ссылка одноразовая.' }}</p>
      </template>
      <template v-else>
        <h1>Ссылка недействительна</h1>
        <p>Срок ссылки истёк, её уже использовали или доступ закрыт. Попросите администратора выдать новую.</p>
        <a href="/atelier/login">Ко входу</a>
      </template>
    </main>
  </div>
</template>
