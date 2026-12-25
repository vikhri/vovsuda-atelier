<script setup lang="ts">
import { computed } from 'vue'
import { Link, router } from '@inertiajs/vue3'
import ClientShell from './ClientShell.vue'
import Icon from './Icon.vue'
import { finished, lowerTitle, openMeeting, photo, type ClientOrder, type ClientPage, type ClientRequest } from './client'
import { day, meetingTitle, money, whenLong } from './format'
import { PHONE, TEL } from './site/links'

const props = defineProps<ClientPage & { orders: ClientOrder[]; requests: ClientRequest[] }>()
/** Что клиенту сделать или чего ждать. need — нужно его действие. */
function next(order: ClientOrder): { need: boolean; text: string }[] {
  const meeting = openMeeting(order), list = []
  if (meeting?.status === 'proposed') list.push({ need: true, text: `Подтвердите время: ${lowerTitle(meeting)} ${whenLong(meeting.starts_at)}` })
  if (order.invoice) list.push({ need: true, text: `Оплатите счёт: ${money(order.invoice.amount)}` })
  if (meeting?.status === 'reschedule') list.push({ need: false, text: 'Ждём новое время от ателье' })
  if (meeting?.status === 'confirmed') list.push({ need: false, text: `${meetingTitle(meeting)}: ${whenLong(meeting.starts_at)}` })
  return list
}
const need = (order: ClientOrder) => next(order).some(item => item.need)
type Row = { key: string; order?: ClientOrder; request?: ClientRequest }
const orderRows = (test: (order: ClientOrder) => boolean): Row[] => props.orders.filter(test).map(order => ({ key: 'o' + order.id, order }))
const requestRows = (closed: boolean): Row[] => props.requests.filter(r => r.closed === closed).map(request => ({ key: (request.sent ? 'r' : 'o') + request.id, request }))
/** Сверху то, что ждёт клиента, затем заявки на рассмотрении и остальные заказы. Завершённое — в истории. */
const groups = computed(() => [
  [...orderRows(o => !finished(o) && need(o)), ...requestRows(false), ...orderRows(o => !finished(o) && !need(o))],
  [...orderRows(finished), ...requestRows(true)],
])
const empty = computed(() => !props.orders.length && !props.requests.length)
</script>

<template>
  <ClientShell :stand="stand" current="orders">
    <main class="page">
      <div class="page-head">
        <div>
          <h1>Мои заказы</h1>
          <div class="who">{{ email }} · <button class="link" @click="router.post('/atelier/kabinet/vyhod')">Выйти</button></div>
        </div>
        <a v-if="!empty" class="btn ghost" href="/atelier/zayavka">Новая заявка</a>
      </div>
      <div v-if="empty" class="empty-state">
        <p>По этой почте заявок и заказов пока нет. Заявка появится здесь сразу после отправки.
          Если в ней указана другая почта, войдите по той почте.</p>
        <a class="btn" href="/atelier/zayavka">Оставить заявку</a>
      </div>
      <template v-for="(group, index) in groups" :key="index">
        <h2 v-if="index && group.length" class="group-title">История</h2>
        <div v-if="group.length" class="olist" :class="{ past: index }">
          <template v-for="{ key, order, request } in group" :key="key">
            <Link v-if="order" class="oitem" :href="'/atelier/kabinet/orders/' + order.id">
              <div class="thumb">
                <img v-if="photo(order)" :src="photo(order)!" alt="" loading="lazy">
                <span v-else class="label"><span>№ {{ order.id }}</span></span>
              </div>
              <div>
                <h3 class="oname">{{ order.garment }}</h3>
                <div class="ometa">№ {{ order.id }}{{ index ? '' : ' · выдача ' + day(order.due) }}</div>
                <div v-for="item in next(order)" :key="item.text" class="onext" :class="{ need: item.need }">
                  <Icon v-if="item.need" name="alert" small />{{ item.text }}</div>
              </div>
              <span class="tag" :class="{ light: index }">{{ statuses[order.status] }}</span>
            </Link>
            <div v-else-if="request" class="oitem">
              <div class="thumb">
                <img v-if="photo(request)" :src="photo(request)!" alt="" loading="lazy">
                <span v-else class="label"><span>{{ request.sent ? 'Заявка' : '№ ' + request.id }}</span></span>
              </div>
              <div>
                <h3 class="oname">{{ request.garment }}</h3>
                <div class="ometa">{{ request.sent ? 'Заявка № ' : '№ ' }}{{ request.id }} · {{ services[request.service] ?? request.service }}{{ request.sent ? ' · отправлена ' + day(request.sent) : '' }}</div>
                <div v-if="request.closed" class="onext">Заказ не оформлен. Если вопрос ещё актуален, позвоните: <a :href="TEL">{{ PHONE }}</a>.</div>
                <div v-else class="onext">{{ request.talk ? 'Обсуждаем с вами детали, сроки и стоимость.' : 'Позвоним, чтобы обсудить детали, сроки и стоимость.' }}{{ request.sent ? ' Когда оформим заказ, он появится здесь.' : '' }}</div>
              </div>
              <span class="tag" :class="{ light: request.closed }">{{ request.closed ? 'Заявка закрыта' : request.talk ? 'Согласуем детали' : 'Заявка на рассмотрении' }}</span>
            </div>
          </template>
        </div>
      </template>
    </main>
  </ClientShell>
</template>
