<script setup lang="ts">
import ClientShell from './ClientShell.vue'
import RequestLabel from './RequestLabel.vue'
defineProps<{
  number: number | null
  /** Только что отправленная заявка. После обновления страницы её нет: сервер помнит её один показ. */
  request: { service: string; repair: boolean; garment: string; customer: string; date: string | null; files: number; link: boolean } | null
  /** Почта той же заявки, тоже на один показ. */
  email: string | null
  /** Почта, с которой клиент сейчас в кабинете. */
  account: string | null
  stand: boolean
}>()
</script>

<template>
  <ClientShell :stand="stand">
    <main class="req" :class="{ plain: !request }">
      <div class="req-main">
        <h1>{{ number ? `Заявка № ${number} принята` : 'Заявка принята' }}</h1>
        <div class="req-done">
          <p>Спасибо! Мы позвоним в рабочее время, чтобы обсудить детали, сроки и стоимость. Если захотите что-то добавить,
            назовите номер заявки.</p>
          <p v-if="email">Заявка оформлена на почту <b>{{ email }}</b>.</p>
          <p>Заявка уже видна в «Моих заказах», а когда мы оформим заказ, он появится там же.
            <template v-if="!account">Вход — по {{ email ? 'этой почте' : 'почте из заявки' }} и коду из письма.</template>
            <template v-else-if="email && email !== account">Сейчас вы вошли с почтой {{ account }}: выйдите из кабинета и войдите с новой.</template></p>
          <div class="acts">
            <a class="btn" href="/atelier/">Вернуться в ателье</a>
            <a class="btn ghost" href="/atelier/kabinet">Мои заказы</a>
          </div>
          <p><a href="/atelier/zayavka">Отправить ещё одну заявку</a></p>
        </div>
      </div>
      <RequestLabel v-if="request && number" v-bind="request" :number="number">Назовите номер заявки, если позвоните в ателье.</RequestLabel>
    </main>
  </ClientShell>
</template>
