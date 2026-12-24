<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
defineProps<{ stand: boolean }>()
const form = useForm({ email: '', password: '' })
</script>

<template>
  <div class="old">
    <main class="login">
      <div class="brand">VOVSUDA</div>
      <h1>Вход в ателье</h1>
      <form @submit.prevent="form.post('/atelier/login')">
        <label>Почта<input v-model="form.email" type="email" autocomplete="username" required></label>
        <label>Пароль<input v-model="form.password" type="password" autocomplete="current-password" required></label>
        <p v-if="form.hasErrors" role="alert">Проверьте почту и пароль</p>
        <button :disabled="form.processing">Войти</button>
      </form>
      <p>{{ stand ? 'Закрытый стенд' : 'Локальная версия' }} · Только тестовые данные</p>
    </main>
  </div>
</template>
