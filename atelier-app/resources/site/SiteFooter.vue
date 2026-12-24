<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import logo from '../img/logo-white.png'
import pinterest from '../img/pinterest.svg'
import telegram from '../img/telegram.svg'
import SiteIcon from './SiteIcon.vue'
import { buyers, EMAIL, PHONE, SITE, TEL } from './links'

/** Подвал текущего vovsuda.com. Подписка оформляется на сайте: почту отсюда магазину не передаём. */
const legal = [
  ['Политика обработки персональных данных', '/politika-obrabotki-personalnykh-danny.php'],
  ['Пользовательское соглашение', '/polzovatelskoe-soglashenie.php'],
  ['Политика конфиденциальности', '/konfidentsialnost-i-zashchita-informatsii.php'],
] as const
const columns = [
  { title: 'Покупателям', url: '/help/', links: [...buyers, ['Личный кабинет', '/personal/'], ['Контакты', '/contacts/']] },
  { title: 'Стилистам', url: '/stylists/', links: legal },
]
/** На телефоне колонки сворачиваются, как на сайте. */
const media = window.matchMedia('(min-width:768px)')
const wide = ref(media.matches)
const resized = () => { wide.value = media.matches }
media.addEventListener('change', resized)
onBeforeUnmount(() => media.removeEventListener('change', resized))
</script>

<template>
  <footer class="sf">
    <div class="sf-main">
      <a class="sf-logo" :href="SITE + '/'"><img :src="logo" alt="VOVSUDA" width="1052" height="124"></a>
      <div class="sf-about">
        <p>— Куда в этом пойдем?<br>— Вовсюда́!</p>
        <small>Телефон</small><p><a :href="TEL">{{ PHONE }}</a></p>
        <small>Почта</small><p><a :href="'mailto:' + EMAIL">{{ EMAIL }}</a></p>
        <small>Социальные сети</small>
        <p class="sf-social">
          <a href="https://t.me/vovsuda" target="_blank" rel="noopener"><img :src="telegram" alt="Telegram" width="24" height="24"></a>
          <a href="https://www.pinterest.com/vovsuda/" target="_blank" rel="noopener"><img :src="pinterest" alt="Pinterest" width="24" height="24"></a>
        </p>
      </div>
      <component :is="wide ? 'div' : 'details'" v-for="column in columns" :key="column.title" class="sf-col">
        <a v-if="wide" class="sf-head" :href="SITE + column.url">{{ column.title }}</a>
        <summary v-else>{{ column.title }}<SiteIcon name="down" /></summary>
        <a v-for="[title, url] in column.links" :key="url" :class="{ 'sf-gap': url === '/personal/' }" :href="SITE + url">{{ title }}</a>
      </component>
      <div class="sf-col sf-news">
        <b>Связаться с нами</b>
        <small>Подписаться на новости и акции</small>
        <a :href="SITE + '/personal/subscribe/'" aria-label="Подписаться на новости и акции">Ваш e-mail<SiteIcon name="arrow" /></a>
      </div>
    </div>
    <div class="sf-bottom">
      <span>© {{ new Date().getFullYear() }} VOVSUDA</span>
      <a :href="SITE + '/include/licenses_detail.php'">Конфиденциальность</a>
      <a :href="SITE + '/include/offer_detail.php'">Пользовательское соглашение</a>
    </div>
  </footer>
</template>
