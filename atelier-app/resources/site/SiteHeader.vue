<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import logo from '../img/logo.png'
import knit from '../img/knit.jpg'
import SiteIcon from './SiteIcon.vue'
import { buyers, catalog, CHAT, drawer, EMAIL, menu, PHONE, SITE, TEL, tools } from './links'

/** Шапка текущего vovsuda.com. Без счётчиков и скриптов магазина: все ссылки просто ведут на сайт. */
const goods = ref(false)
const searching = ref(false)
const root = ref<HTMLElement>()
const field = ref<HTMLInputElement>()
const side = ref<HTMLDialogElement>()
async function search() {
  searching.value = true
  await nextTick()
  field.value?.focus()
}
const outside = (event: Event) => { if (!root.value?.contains(event.target as Node)) goods.value = false }
function escape(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  goods.value = searching.value = false
}
onMounted(() => { document.addEventListener('click', outside); document.addEventListener('keydown', escape) })
onBeforeUnmount(() => { document.removeEventListener('click', outside); document.removeEventListener('keydown', escape) })
</script>

<template>
  <header ref="root" class="sh">
    <div class="sh-top">
      <nav aria-label="Сайт VOVSUDA">
        <div v-for="[title, url] in menu" :key="title" class="sh-item">
          <a :href="SITE + url">{{ title }}<SiteIcon v-if="title === 'Покупателям'" name="down" /></a>
          <div v-if="title === 'Покупателям'" class="sh-drop">
            <a v-for="[name, link] in buyers" :key="link" :href="SITE + link">{{ name }}</a>
          </div>
        </div>
      </nav>
      <div class="sh-phone">
        <a :href="TEL">{{ PHONE }}<SiteIcon name="down" /></a>
        <div class="sh-contacts">
          <a class="sh-strong" :href="TEL">{{ PHONE }}</a>
          <a class="sh-call" :href="SITE + '/contacts/'">Заказать звонок</a>
          <hr>
          <small>E-mail</small><a :href="'mailto:' + EMAIL">{{ EMAIL }}</a>
          <small>Адрес</small><span>г. Москва, пер. Семеновский, 19 (3 этаж)</span>
          <small>Режим работы</small><span>Пн–Пт 10:00–19:00<br>по предварительной записи</span>
          <a class="sh-tg" :href="CHAT" target="_blank" rel="noopener" aria-label="Telegram">
            <svg width="24" height="24" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="24" fill="#2aa5e0" /><path fill="#fff" d="M35.9 15.7c.2-1.5-1.6-1.1-2.6-.8L9 25.2c-1.4 1 .9 1.7 2.5 2.3 1.8.5 3.8 1.4 5.6.4l10-6.6c.6-.4 2.4-1.7 1.8-.2-2.3 2.5-4.9 4.5-7.3 6.9-.8.7-1.7 2-.7 3l8.7 5.9c1.2 1 3.1.2 3.4-1.3l2.2-13.7z" /></svg>
          </a>
        </div>
      </div>
    </div>
    <div class="sh-main">
      <button type="button" class="sh-burger" aria-label="Меню" @click="side?.showModal()"><SiteIcon name="burger" /></button>
      <a class="sh-logo" :href="SITE + '/'"><img :src="logo" alt="VOVSUDA" width="1300" height="263"></a>
      <button type="button" class="sh-catalog" :aria-expanded="goods" aria-controls="sh-goods" @click="goods = !goods">
        <SiteIcon :name="goods ? 'close' : 'dots'" />Каталог</button>
      <form class="sh-search" :class="{ open: searching }" :action="SITE + '/catalog/'" role="search">
        <input ref="field" name="q" type="text" maxlength="50" placeholder="Поиск по каталогу" aria-label="Поиск по каталогу" autocomplete="off" required>
        <input type="hidden" name="type" value="catalog">
        <button aria-label="Найти"><SiteIcon name="search" /></button>
        <button type="button" class="sh-search-close" aria-label="Закрыть поиск" @click="searching = false"><SiteIcon name="close" /></button>
      </form>
      <div class="sh-tools">
        <a class="sh-narrow" :href="TEL" aria-label="Позвонить"><SiteIcon name="phone" /></a>
        <button type="button" class="sh-narrow" aria-label="Поиск" @click="search"><SiteIcon name="search" /></button>
        <a v-for="tool in tools" :key="tool.url" :href="SITE + tool.url" :class="'sh-' + tool.icon">
          <SiteIcon :name="tool.icon" /><span>{{ tool.title }}</span></a>
      </div>
    </div>
    <div v-show="goods" id="sh-goods" class="sh-goods">
      <nav aria-label="Каталог"><a v-for="[title, url] in catalog" :key="url" :href="SITE + url">{{ title }}</a></nav>
      <a class="sh-card" :href="SITE + '/catalog/'"><img :src="knit" alt="" loading="lazy"><small>Повод</small><span>На свидание</span></a>
    </div>
    <dialog ref="side" class="sh-side" aria-label="Меню сайта" @click="$event.target === side && side?.close()">
      <div>
        <button type="button" class="sh-close" aria-label="Закрыть меню" @click="side?.close()"><SiteIcon name="close" /></button>
        <a class="sh-catalog" :href="SITE + '/catalog/'">Каталог</a>
        <a v-for="tool in tools" :key="tool.url" :href="SITE + tool.url"><SiteIcon :name="tool.menuIcon" />{{ tool.menu }}</a>
        <hr>
        <template v-for="[title, url] in drawer" :key="title">
          <details v-if="title === 'Покупателям'">
            <summary>{{ title }}<SiteIcon name="right" /></summary>
            <a v-for="[name, link] in buyers" :key="link" :href="SITE + link">{{ name }}</a>
          </details>
          <a v-else :href="SITE + url">{{ title }}</a>
        </template>
        <hr>
        <a class="sh-strong" :href="TEL">{{ PHONE }}</a>
        <a :href="'mailto:' + EMAIL">{{ EMAIL }}</a>
        <p>г. Москва, пер. Семеновский, 19 (3 этаж)</p>
        <p>Пн–Пт 10:00–19:00<br>по предварительной записи</p>
      </div>
    </dialog>
  </header>
</template>
