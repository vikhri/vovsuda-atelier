<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import StaffBar from './StaffBar.vue'
defineProps<{ stand: boolean }>()
const form = useForm({ email: '', password: '' })
</script>

<template>
  <div class="at staff">
    <StaffBar />
    <main class="auth">
      <h1>Вход в ателье</h1>
      <p class="sub">Для администратора и мастера. Заказы клиентов — в <a href="/atelier/kabinet">«Моих заказах»</a>.</p>
      <form @submit.prevent="form.post('/atelier/login')">
        <div class="field">
          <label for="email">Почта</label>
          <input id="email" v-model="form.email" class="input" type="email" autocomplete="username" required
            :aria-invalid="form.hasErrors" aria-describedby="e-login">
        </div>
        <div class="field">
          <label for="password">Пароль</label>
          <input id="password" v-model="form.password" class="input" type="password" autocomplete="current-password" required
            :aria-invalid="form.hasErrors" aria-describedby="e-login">
          <FieldError v-if="form.hasErrors" id="e-login">Проверьте почту и пароль</FieldError>
        </div>
        <div><button class="btn" :class="{ loading: form.processing }" :disabled="form.processing">Войти</button></div>
      </form>
      <p class="after">Забыли пароль? Новую ссылку выдаст администратор в разделе «Сотрудники».</p>
      <p class="after">{{ stand ? 'Закрытый стенд' : 'Локальная версия' }} · Только вымышленные данные</p>
    </main>
  </div>
</template>
