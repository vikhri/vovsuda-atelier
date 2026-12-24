<script setup lang="ts">
import { computed } from 'vue'
import { Link, router } from '@inertiajs/vue3'
import ClientShell from './ClientShell.vue'
import Icon from './Icon.vue'
import { finished, lowerTitle, openMeeting, photo, type ClientOrder, type ClientPage } from './client'
import { day, meetingTitle, money, whenLong } from './format'

const props = defineProps<ClientPage & { orders: ClientOrder[] }>()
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
const sorted = computed(() => [...props.orders].sort((a, b) => Number(need(b)) - Number(need(a))))
const groups = computed(() => [sorted.value.filter(o => !finished(o)), sorted.value.filter(finished)])
</script>

<template>
  <ClientShell :stand="stand" current="orders">
    <main class="page">
      <div class="page-head">
        <div>
          <h1>Мои заказы</h1>
          <div class="who">{{ email }} · <button class="link" @click="router.post('/atelier/kabinet/vyhod')">Выйти</button></div>
        </div>
        <a v-if="orders.length" class="btn ghost" href="/atelier/zayavka">Новая заявка</a>
      </div>
      <div v-if="!orders.length" class="empty-state">
        <p>По этой почте заказов пока нет. Если вы оставили заявку, мы позвоним, чтобы договориться о консультации,
          и после неё заказ появится здесь.</p>
        <a class="btn" href="/atelier/zayavka">Оставить заявку</a>
      </div>
      <template v-for="(group, index) in groups" :key="index">
        <h2 v-if="index && group.length" class="group-title">История</h2>
        <div v-if="group.length" class="olist" :class="{ past: index }">
          <Link v-for="order in group" :key="order.id" class="oitem" :href="'/atelier/kabinet/orders/' + order.id">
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
        </div>
      </template>
    </main>
  </ClientShell>
</template>
