<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Link, router } from '@inertiajs/vue3'
import BoardCard from './BoardCard.vue'
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import OrderCard from './OrderCard.vue'
import DoneAsk from './DoneAsk.vue'
import RequestCard from './RequestCard.vue'
import ShippingAsk from './ShippingAsk.vue'
import StaffBar from './StaffBar.vue'
import TalkCard from './TalkCard.vue'
import { holding, leaving } from './bell'
import { drafting, flush } from './draft'
import { unsent } from './files'
import { useFresh } from './fresh'
import { changeStage, moving, toast } from './move'
import { cards, DONE, useDesk, type Card, type Column } from './queue'
import { picking, wide } from './screen'
import type { Order, OrderRequest, Titles } from './format'

/** Рабочее место: на компьютере доска и карточка поверх неё, на телефоне список и карточка отдельным экраном. */
const props = defineProps<Titles & {
  admin: boolean
  event: number
  orders: Order[]
  card: { kind: 'order' | 'request' | 'new'; id: number | null; uuid?: string } | null
  requests?: OrderRequest[]
  heard?: Record<string, string>
}>()
const all = computed(() => cards(props.orders, props.requests ?? [], props))
const { place, query, found, columns, current, active } = useDesk(() => all.value, () => props, () => props.admin)
const order = computed(() => props.card?.kind === 'order' ? props.orders.find(o => o.id === props.card!.id) : undefined)
const request = computed(() => props.requests?.find(r => r.id === props.card?.id && props.card?.kind === 'request'))
const talk = computed(() => props.card?.kind === 'new' || !!order.value?.talk || (!!request.value && request.value.status !== 'new'))
/** Новый заказ после первого сохранения получает номер и адрес. Карточка та же: набранное и фокус остаются. */
const fresh = ref<number | null>(null)
const opened = computed(() => !props.card ? '' : props.card.kind === 'order' && props.card.id === fresh.value ? 'new' : props.card.kind + (props.card.id ?? ''))
function created(id: number) {
  fresh.value = id
  if (props.card?.kind === 'new' && !moving.value) router.visit('/atelier/orders/' + id, { replace: true, preserveState: true, preserveScroll: true })
}

/** Завершённого много: сначала немного последних, остальное по кнопке. При поиске видно всё найденное. */
const LIMIT = 8
const whole = ref<string[]>([])
const latest = (column: Column) => query.value || whole.value.includes(column.key) ? column.cards
  : column.cards.slice(0, column.key === DONE ? LIMIT : undefined)
/** Список на телефоне: выбранная стадия, найденное или всё, что в работе. */
const list = computed(() => current.value ? latest(current.value) : query.value ? found.value : found.value.filter(c => c.place !== DONE))
const hidden = (column: Column) => column.cards.length - latest(column).length
const nothing = computed(() => query.value ? `По запросу «${query.value}» ничего нет.` : 'Здесь сейчас пусто.')

// Карточка: фокус на заголовок, после закрытия — обратно на карточку доски. Список на телефоне остаётся там, где его оставили.
let left = 0, last = 0
watch(opened, (_, before) => { if (!before) left = scrollY }, { flush: 'pre' })
watch(opened, async (now, before) => {
  dirty = false
  if (now !== 'new') fresh.value = null
  await nextTick()
  if (!wide.value) scrollTo(0, now ? 0 : left)
  const target = now ? '.acard h2' : `[data-card="${before === 'new' ? 'order' + last : before}"] .bc-title`
  document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
}, { flush: 'post' })
watch(fresh, now => { last = now ?? last })

/** Набранный и не отправленный текст случайно не теряем. Поля согласования и записи сохраняются сами. */
let dirty = false
function typed(event: Event) {
  const field = event.target as Element
  if (field.matches('textarea, input:not([type=radio], [type=checkbox])') && !field.closest('[data-auto]')) dirty = true
}
const typing = () => dirty || unsent.value || drafting()
const free = async () => (await flush() && !dirty && !unsent.value) || confirm('Закрыть карточку? Не всё сохранилось.')
async function shut() {
  if (!await free()) return
  router.visit('/atelier/orders', { preserveState: true, preserveScroll: true })
}
/** Ссылка «Закрыть» сначала дописывает набранное, затем уходит сама. */
const leave = () => { shut(); return false }
function escape(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.card && wide.value && !document.querySelector('dialog[open]') && !picking()) shut()
}
const offs = [router.on('success', () => { dirty = false })]
onMounted(() => { addEventListener('keydown', escape); addEventListener('dragover', carry); leaving.value = free; holding.value = typing })
onBeforeUnmount(() => { leaving.value = holding.value = null; removeEventListener('keydown', escape); removeEventListener('dragover', carry); offs.forEach(off => off()); clearTimeout(timer) })

// На доске стадию меняют перетаскиванием, в карточке и на телефоне — списком. Правила те же. Над колонкой видна только рамка.
// Браузер рисует карточку у курсора полупрозрачной, поэтому его снимок пустой, а карточку ведём сами.
const blank = new Image()
blank.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const carried = ref({ x: 0, y: 0, width: 0 })
let held = { x: 0, y: 0 }
const carry = (event: DragEvent) => { carried.value = { ...carried.value, x: event.clientX - held.x, y: event.clientY - held.y } }
const dragged = ref<Card | null>(null)
const over = ref('')
const movable = (card: Card) => !moving.value && (props.admin || !!card.order!.moves.length)
function grab(event: DragEvent, card: Card) {
  event.dataTransfer!.effectAllowed = 'move'
  event.dataTransfer!.setData('text/plain', card.title)
  event.dataTransfer!.setDragImage(blank, 0, 0)
  const box = (event.currentTarget as Element).getBoundingClientRect()
  held = { x: event.clientX - box.x, y: event.clientY - box.y }
  carried.value = { x: box.x, y: box.y, width: box.width }
  // Страница меняется после начала переноса: иначе Chrome может его прервать.
  setTimeout(() => { dragged.value = card })
}
function drop(key: string) {
  const card = dragged.value
  dragged.value = null
  over.value = ''
  if (card) changeStage((card.order ?? card.request)!, key, props)
}
useFresh(() => props, () => typing() || !!dragged.value || !!moving.value || picking() || !!document.querySelector('dialog[open], .menu-layer'))
/** Курсор ушёл с доски: рамки нет ни у одной колонки. */
const out = (event: DragEvent) => { if (!(event.currentTarget as Element).contains(event.relatedTarget as Node | null)) over.value = '' }

let timer = 0
/** Сообщение уходит само, но не пока на нём курсор или фокус. */
const hold = () => clearTimeout(timer)
const wait = () => { clearTimeout(timer); timer = window.setTimeout(() => { toast.value = null }, 12000) }
watch(toast, now => { hold(); if (now) wait() }, { immediate: true })
</script>

<template>
  <div class="at staff adm" :class="{ 'has-card': card }">
    <StaffBar section="orders" :inert="wide && !!card" />
    <main v-show="wide || !card" class="adm-body" :inert="wide && !!card">
      <h1 class="sr">Заказы</h1>
      <div class="tools">
        <div class="search"><Icon name="search" />
          <input v-model="query" class="input" type="search" aria-label="Поиск" placeholder="Имя или изделие" autocomplete="off"></div>
        <Menu class="btn ghost pick-stage" title="Показать стадию">
          <template #trigger><span v-if="current" class="chip" :data-place="current.key"></span>
            <span>{{ current?.title ?? 'Все стадии' }} <span class="count">({{ current?.count ?? active }})</span></span><Icon name="down" small /></template>
          <button type="button" role="menuitemradio" class="menu-item" :aria-checked="!current" @click="place = null">
            Все стадии<span class="count">{{ active }}</span></button>
          <button v-for="column in columns" :key="column.key" type="button" role="menuitemradio" class="st" :data-place="column.key"
            :aria-checked="column.key === current?.key" @click="place = column.key">{{ column.title }}<span class="count">{{ column.count }}</span></button>
        </Menu>
        <button type="button" class="btn ghost square" aria-label="Обновить" title="Обновить" @click="router.reload()"><Icon name="reload" /></button>
        <Link v-if="admin" class="btn add" href="/atelier/orders/new" preserve-state preserve-scroll><Icon name="plus" small /><span>Новый заказ</span></Link>
      </div>

      <div v-if="wide" class="board" :class="{ one: current }" scroll-region @dragleave="out">
        <section v-for="column in current ? [current] : columns" :key="column.key" class="col" :data-place="column.key" :aria-label="column.title"
          :class="{ target: over === column.key }"
          @dragover="event => { if (dragged) { event.preventDefault(); over = column.key } }" @drop.prevent="drop(column.key)">
          <h2 class="st" :data-place="column.key">{{ column.title }}<span class="count">{{ column.count }}</span></h2>
          <ul class="cards" scroll-region>
            <li v-for="card in latest(column)" :key="card.key" :draggable="movable(card)"
              @dragstart="grab($event, card)" @dragend="dragged = null; over = ''">
              <BoardCard :card="card" :titles="$props" :open="card.key === opened" :class="{ dragged: dragged?.key === card.key }" /></li>
            <li v-if="hidden(column)"><button type="button" class="btn ghost sm older" @click="whole.push(column.key)">
              Показать ещё: {{ hidden(column) }}</button></li>
            <li v-if="query && !column.cards.length" class="none">Не найдено</li>
          </ul>
        </section>
      </div>
      <ul v-else-if="list.length || (current && hidden(current))" class="cards list">
        <li v-for="card in list" :key="card.key"><BoardCard :card="card" :titles="$props" :open="false" /></li>
        <li v-if="current && hidden(current)"><button type="button" class="btn ghost older" @click="whole.push(current.key)">
          Показать ещё: {{ hidden(current) }}</button></li>
      </ul>
      <div v-if="query ? !(current ?? { cards: found }).cards.length : !wide && !list.length" class="none">
        <p>{{ nothing }}</p>
        <button v-if="query" type="button" class="btn ghost sm" @click="query = ''">Сбросить поиск</button>
      </div>
    </main>

    <div v-if="card && wide" class="veil" @click="shut"></div>
    <section v-if="card" :key="opened" class="acard" :role="wide ? 'dialog' : undefined" :aria-modal="wide || undefined" aria-labelledby="card-title" @input="typed">
      <Link v-if="wide" class="close" href="/atelier/orders" aria-label="Закрыть карточку" title="Закрыть" preserve-state preserve-scroll :on-before="leave"><Icon name="close" /></Link>
      <Link v-else class="back btn ghost sm" href="/atelier/orders" preserve-state preserve-scroll :on-before="leave"><Icon name="back" small />Заказы</Link>
      <TalkCard v-if="talk" :order="order" :request="request" :uuid="card.uuid" :titles="$props" :heard="heard ?? {}" @created="created" />
      <OrderCard v-else-if="order" :order="order" :admin="admin" :titles="$props" />
      <RequestCard v-else-if="request" :request="request" :titles="$props" :heard="heard ?? {}" />
    </section>

    <div v-if="wide && dragged" class="carried" aria-hidden="true" inert :style="{ width: carried.width + 'px', translate: `${carried.x}px ${carried.y}px` }">
      <BoardCard :card="dragged" :titles="$props" :open="false" /></div>
    <ShippingAsk :titles="$props" />
    <DoneAsk />
    <div aria-live="polite">
      <div v-if="toast" class="toast" :class="{ bad: toast.alert }" @mouseenter="hold" @mouseleave="wait" @focusin="hold" @focusout="wait">
        <p>{{ toast.text }}<small v-if="toast.note">{{ toast.note }}</small></p>
        <button type="button" aria-label="Убрать сообщение" @click="toast = null"><Icon name="close" small /></button>
      </div>
    </div>
  </div>
</template>
