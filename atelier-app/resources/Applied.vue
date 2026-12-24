<script setup lang="ts">
defineProps<{ number: number | null; stand: boolean }>()
</script>

<template>
  <div class="old">
    <main class="apply">
      <div class="brand">VOVSUDA</div>
      <small>Ателье</small>
      <h1>{{ number ? `Заявка № ${number} принята` : 'Заявка принята' }}</h1>
      <p>Спасибо! Мы позвоним в рабочее время, чтобы договориться о консультации. Если захотите что-то добавить,
        назовите номер заявки.</p>
      <a href="/atelier/zayavka">Отправить ещё одну заявку</a>
      <p class="history">{{ stand ? 'Закрытый стенд' : 'Локальная версия' }} · Только вымышленные данные</p>
    </main>
  </div>
</template>
