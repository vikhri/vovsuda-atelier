<script setup lang="ts">
import logo from './img/logo.png'
import Icon from './Icon.vue'
import { PHONE, SITE, TEL } from './site/links'

/** Шапка и подвал экранов клиента: заявка, вход, кабинет. Полные шапка и подвал сайта — только на главной. */
defineProps<{ stand: boolean; current?: 'orders' }>()
</script>

<template>
  <div class="at client">
    <header class="site-head">
      <a class="logo" href="/atelier/" aria-label="VOVSUDA — Ателье"><img :src="logo" alt="" width="1300" height="263"></a>
      <nav aria-label="Ателье">
        <a href="/atelier/">Ателье</a>
        <a href="/atelier/kabinet" :aria-current="current === 'orders' ? 'page' : undefined">Мои заказы</a>
        <a class="to-site" :href="SITE + '/'">vovsuda.com<Icon name="out" small /></a>
      </nav>
      <a class="head-phone" :href="TEL">{{ PHONE }}</a>
    </header>
    <slot />
    <footer class="site-foot">
      <span>© VOVSUDA · собственное производство в Москве</span>
      <span>{{ stand ? 'Закрытый стенд' : 'Локальная версия' }} · Только вымышленные данные</span>
    </footer>
  </div>
</template>
