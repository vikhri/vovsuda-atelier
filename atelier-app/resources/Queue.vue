<script setup lang="ts">
import { computed, nextTick, onMounted, watch } from 'vue'
import { Link, router } from '@inertiajs/vue3'
import Icon from './Icon.vue'
import OrderCard from './OrderCard.vue'
import OrderForm from './OrderForm.vue'
import RequestCard from './RequestCard.vue'
import StaffBar from './StaffBar.vue'
import { rows, TABS, useQueue } from './queue'
import type { Order, OrderRequest, Titles } from './format'

const props = defineProps<Titles & {
  admin: boolean
  orders: Order[]
  card: { kind: 'order' | 'request' | 'new'; id: number | null } | null
  requests?: OrderRequest[]
  heard?: Record<string, string>
}>()
const all = computed(() => rows(props.orders, props.requests ?? [], props))
const { tab, query, tabs, current, shown } = useQueue(() => all.value, () => props.admin)
const order = computed(() => props.card?.kind === 'order' ? props.orders.find(o => o.id === props.card!.id) : undefined)
const request = computed(() => props.requests?.find(r => r.id === props.card?.id && props.card?.kind !== 'order'))
const opened = computed(() => props.card ? props.card.kind + (props.card.id ?? '') : '')
/** Раздел следует за открытой карточкой: после смены стадии заказ не пропадает из виду. */
const place = computed(() => all.value.find(row => row.key === opened.value)?.tab)
watch([opened, place], () => { if (place.value) tab.value = place.value }, { immediate: true })

// На телефоне список и карточка — разные экраны: карточка открывается сверху, список — там, где его оставили.
const narrow = () => matchMedia('(max-width:820px)').matches
let left = 0
watch(opened, (_, before) => { if (!before) left = scrollY }, { flush: 'pre' })
watch(opened, async now => {
  if (!narrow()) return
  await nextTick()
  scrollTo(0, now ? 0 : left)
  if (now) document.querySelector<HTMLElement>('.acard h2')?.focus({ preventScroll: true })
}, { flush: 'post' })
onMounted(() => document.querySelector('.qrow[aria-current]')?.scrollIntoView({ block: 'nearest' }))
</script>

<template>
  <div class="at staff adm" :class="{ 'has-card': card }">
    <StaffBar section="orders" />
    <main class="adm-body">
      <section class="queue" aria-label="Очередь" scroll-region>
        <h1 class="sr">Очередь</h1>
        <div class="qtools">
          <div class="qfind">
            <div class="search"><Icon name="search" />
              <input v-model="query" class="input" type="search" aria-label="Поиск" placeholder="Имя, изделие, телефон или номер" autocomplete="off"></div>
            <button type="button" class="btn ghost square" aria-label="Обновить" title="Обновить" @click="router.reload()"><Icon name="reload" /></button>
            <Link v-if="admin" class="btn add" href="/atelier/orders/new" preserve-state preserve-scroll><Icon name="plus" small /><span>Новый заказ</span></Link>
          </div>
          <div class="tabs" role="group" aria-label="Разделы очереди">
            <button v-for="item in tabs" :key="item.key" type="button" :aria-pressed="item.key === current" @click="tab = item.key">
              {{ item.title }} <span v-if="item.count" class="count">{{ item.count }}</span>
              <span v-if="item.alert" class="dot"><span class="sr">, есть срочное</span></span>
            </button>
          </div>
        </div>
        <ul v-if="shown.length" class="qlist">
          <li v-for="row in shown" :key="row.key">
            <Link class="qrow" :class="{ flag: row.alerts.length }" :href="row.url" preserve-state preserve-scroll
              :aria-current="row.key === opened ? 'true' : undefined">
              <span class="main"><span class="who">{{ row.who }}</span><span class="item">{{ row.item }}</span></span>
              <span class="aside"><span class="tag" :class="{ light: row.light }">{{ row.tag }}</span><span class="due">{{ row.due }}</span></span>
              <span v-for="text in row.alerts" :key="text" class="meet alert"><Icon name="alert" small />{{ text }}</span>
              <span v-if="row.info" class="meet"><Icon :name="row.tab === 'requests' ? 'phone' : 'cal'" small />{{ row.info }}</span>
            </Link>
          </li>
        </ul>
        <div v-else class="qempty">
          <p>{{ query ? `По запросу «${query}» в разделе «${TABS[current]}» ничего нет.` : `В разделе «${TABS[current]}» сейчас пусто.` }}</p>
          <button v-if="query" type="button" class="btn ghost sm" @click="query = ''">Сбросить поиск</button>
        </div>
      </section>
      <section :key="opened" class="acard" aria-label="Карточка">
        <Link v-if="card" class="back btn ghost sm" href="/atelier/orders" preserve-state preserve-scroll><Icon name="back" small />Очередь</Link>
        <OrderCard v-if="order" :order="order" :admin="admin" :titles="$props" />
        <OrderForm v-else-if="card?.kind === 'new'" :request="request ?? null" :services="services" />
        <RequestCard v-else-if="request" :request="request" :services="services" :heard="heard ?? {}" />
        <div v-else class="qempty">
          <p>{{ admin ? 'Выберите заявку или заказ в очереди слева.' : 'Выберите заказ в очереди слева.' }}</p>
          <p class="hint">Строки, которые ждут вашего решения, подсвечены и стоят первыми.</p>
        </div>
      </section>
    </main>
  </div>
</template>
