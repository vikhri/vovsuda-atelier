<script setup lang="ts">
import front from './img/jacket.jpg'
import skirt from './img/skirt.jpg'
import knit from './img/knit.jpg'
import SiteFooter from './site/SiteFooter.vue'
import SiteHeader from './site/SiteHeader.vue'
import { CHAT, PHONE, TEL } from './site/links'

defineProps<{ stand: boolean }>()
/** Ссылка на заявку: выбранный путь и модель, а рекламные метки страницы переходят дальше как есть. */
const utm = [...new URLSearchParams(location.search)].filter(([key]) => key.startsWith('utm_'))
function apply(service = '', garment = '') {
  const query = new URLSearchParams([...(service ? [['service', service]] : []), ...(garment ? [['garment', garment]] : []), ...utm])
  return '/atelier/zayavka' + (query.size ? '?' + query : '')
}
const routes = [
  ['pattern', 'Модель из коллекции', 'Сошьём по вашим меркам'],
  ['custom', 'Своя идея', 'По эскизу, фото или ссылке'],
  ['repair', 'Подгонка и ремонт', 'Любой вещи из вашего гардероба'],
] as const
const models = [
  ['Жакет с пелериной', 'шерсть', front], ['Мини-юбка к жакету', 'шерсть', skirt], ['Водолазка плиссе', 'трикотаж', knit],
] as const
const care = [
  ['Заявка', 'с сайта'], ['Консультация', 'мерки и ткань'], ['Заказ', 'цена и дата выдачи'],
  ['Примерки', 'столько, сколько нужно'], ['Отделка', 'и выдача'],
] as const
const path = [
  ['Заявка', 'Изделие, желаемая дата, пожелания и референсы.'],
  ['Консультация', 'Уточняем задачу, снимаем мерки, выбираем ткань.'],
  ['Заказ', 'Согласуем цену и дату выдачи. После этого начинаем шить.'],
  ['Примерки', 'После каждой мастер решает: доработать или заканчивать.'],
  ['Отделка', 'Доводим изделие до готовности и пишем вам, что его можно получить.'],
  ['Выдача', 'Забираете готовую вещь в ателье или получаете с доставкой. Она остаётся в истории заказов.'],
] as const
</script>

<template>
  <SiteHeader />
  <main class="landing">
    <section class="hero" aria-labelledby="hero-title">
      <figure class="hero-photo"><img :src="front" alt="Жакет с пелериной из серой шерсти, вид спереди" fetchpriority="high">
        <figcaption>Жакет с пелериной · можно сшить по меркам</figcaption></figure>
      <div class="hero-label label on-taupe">
        <div>
          <h1 id="hero-title">Сошьём и&nbsp;подгоним по&nbsp;вашей фигуре</h1>
          <p class="lede">Ателье при собственном производстве VOVSUDA в&nbsp;Москве.</p>
        </div>
        <div class="hero-do">
          <div class="routes">
            <a v-for="[service, title, note] in routes" :key="service" class="route" :href="apply(service)">
              <span><b>{{ title }}</b>{{ note }}</span>
              <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15M13 6l6 6-6 6" /></svg>
            </a>
          </div>
          <div class="hero-actions">
            <a class="btn light" :href="apply()">Оставить заявку</a>
            <a class="btn outline-light" href="/atelier/kabinet">Мои заказы</a>
          </div>
        </div>
      </div>
      <aside class="care" aria-label="Путь изделия">
        <div class="care-key">Путь изделия</div>
        <ol><li v-for="[title, note] in care" :key="title"><b>{{ title }}</b>{{ note }}</li></ol>
      </aside>
    </section>

    <section class="section" aria-labelledby="start-title"><div class="wrap">
      <h2 id="start-title">С чего начать</h2>
      <p class="sub">Можно взять модель из коллекции и сшить по вашим меркам, с правками по длине и посадке. Можно принести
        свою идею — или готовую вещь, которую хотите обновить.</p>
      <div class="start">
        <div class="models">
          <a v-for="[name, note, photo] in models" :key="name" class="model" :href="apply('pattern', name)">
            <div class="ph"><img :src="photo" :alt="name" loading="lazy"></div>
            <div class="cap"><b>{{ name }}</b><span>{{ note }}</span></div>
          </a>
        </div>
        <div class="idea">
          <h3>Своя идея или готовая вещь</h3>
          <p>Пришлите эскиз, референс или фото вещи. На консультации обсудим, что можно сделать и к какой дате.</p>
          <a class="btn ghost" :href="apply()">Описать задачу</a>
        </div>
      </div>
    </div></section>

    <section class="section" aria-labelledby="path-title"><div class="wrap">
      <h2 id="path-title">Как идёт пошив</h2>
      <p class="sub">Всё, о чём договорились, видно в «Моих заказах»: что сейчас с изделием, ближайшая примерка и дата выдачи.
        Для правок готовой вещи путь короче: мастер осматривает её и закалывает правки на первой же встрече.</p>
      <ol class="path"><li v-for="[title, text] in path" :key="title"><b>{{ title }}</b><p>{{ text }}</p></li></ol>
    </div></section>

    <section class="section" aria-labelledby="facts-title"><div class="wrap">
      <h2 id="facts-title">До заявки</h2>
      <div class="facts">
        <dl>
          <dt>Стоимость и срок</dt><dd>Называем после консультации, когда понятны модель и ткань. За подгонку и ремонт — после осмотра вещи.</dd>
          <dt>Примерки</dt><dd>Предлагаем время в кабинете — подтверждаете или просите перенос.</dd>
          <dt>Уведомления</dt><dd>Письмом на почту: время примерки, напоминание накануне, счёт, готовность.</dd>
          <dt>Вход</dt><dd>По почте и коду из письма — без пароля.</dd>
        </dl>
        <div class="contact">
          <p>Удобнее голосом — позвоните, администратор ответит на вопросы и поможет с заявкой.</p>
          <a class="big" :href="TEL">{{ PHONE }}</a>
          <a class="chat" :href="CHAT" target="_blank" rel="noopener">
            <svg class="icon icon-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4L3 11l6 2 2 6 3-4 5 4 2-15z" /></svg> Написать в Telegram</a>
        </div>
      </div>
    </div></section>

    <section class="label on-taupe closing" aria-labelledby="close-title">
      <div>
        <h2 id="close-title">Расскажите, что хотите сшить или переделать</h2>
        <p>Заявка займёт пару минут. Администратор позвонит, чтобы договориться о консультации.</p>
      </div>
      <div class="hero-actions"><a class="btn light" :href="apply()">Оставить заявку</a></div>
    </section>
    <p class="demo-note">{{ stand ? 'Закрытый стенд' : 'Локальная версия' }} · Только вымышленные данные</p>
  </main>
  <SiteFooter />
</template>
