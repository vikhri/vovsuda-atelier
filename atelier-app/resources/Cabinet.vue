<script setup lang="ts">
import { ref } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import { when } from './format'

type ClientMeeting = { id: number; status: string; starts_at: string; n: number | null; wish: string | null; actions: string[] }
type ClientOrder = {
  id: number; garment: string; service: string; status: string; due: string; handover_method: string
  price: number; deposit: number; paid: number; balance: number
  payments: { amount: number; created_at: string }[]
  meetings: ClientMeeting[]
}
defineProps<{
  email: string
  orders: ClientOrder[]
  services: Record<string, string>
  statuses: Record<string, string>
  meetingStatuses: Record<string, string>
  methods: Record<string, string>
  stand: boolean
}>()
const money = (kopecks: number) => new Intl.NumberFormat('ru', { style: 'currency', currency: 'RUB' }).format(kopecks / 100)
const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' })
const day = (value: string) => date.format(new Date(value.slice(0, 10) + 'T00:00:00'))
const ordinal = ['Первая', 'Вторая', 'Третья', 'Четвёртая', 'Пятая']
const title = (m: ClientMeeting) => m.n ? (ordinal[m.n - 1] ?? m.n + '-я') + ' примерка' : 'Примерка'
/** Для клиентки: «Предложено» — ателье ждёт ответа. */
const label = (m: ClientMeeting, statuses: Record<string, string>) =>
  m.status === 'proposed' ? 'Ждём вашего подтверждения' : statuses[m.status]

const act = useForm({ action: '', from: '', note: '' })
/** Встреча, для которой открыта форма переноса. */
const asking = ref(0)
function run(order: ClientOrder, meeting: ClientMeeting, action: string) {
  if (action === 'request' && asking.value !== meeting.id) {
    asking.value = meeting.id
    act.note = ''
    return
  }
  act.action = action
  act.from = meeting.status
  act.post('/atelier/kabinet/orders/' + order.id + '/meetings/' + meeting.id, { preserveScroll: true, onSuccess() {
    asking.value = 0
    act.reset()
  } })
}
</script>

<template>
  <header><nav aria-label="Кабинет">
    <span class="brand">VOVSUDA</span>
    <span class="who">{{ email }}</span>
    <button class="link" @click="router.post('/atelier/kabinet/vyhod')">Выйти</button>
  </nav></header>
  <main class="cabinet">
    <small>Ателье</small>
    <h1>Мои заказы</h1>
    <p v-if="!orders.length">По этой почте заказов пока нет. Если вы оставили заявку, мы позвоним, чтобы договориться
      о консультации, и после неё заказ появится здесь.</p>
    <article v-for="order in orders" :key="order.id" class="order">
      <div class="row"><span>Заказ № {{ order.id }}</span><span class="tag">{{ statuses[order.status] }}</span></div>
      <h2>{{ order.garment }}</h2>
      <p class="service">{{ services[order.service] ?? order.service }}</p>
      <div class="row">Дата выдачи <b>{{ day(order.due) }}</b></div>
      <div class="row">Получение <b>{{ methods[order.handover_method] }}</b></div>

      <section>
        <div class="row">Стоимость <b>{{ money(order.price) }}</b></div>
        <div class="row">Предоплата <b>{{ money(order.deposit) }}</b></div>
        <div v-for="(payment, index) in order.payments" :key="index" class="row">
          Оплачено {{ day(payment.created_at) }} <b>{{ money(payment.amount) }}</b>
        </div>
        <div class="row">Осталось оплатить <b>{{ money(order.balance) }}</b></div>
      </section>

      <section v-if="order.meetings.length" class="meetings">
        <div class="row">Примерки</div>
        <div v-for="meeting in order.meetings" :key="meeting.id" class="meeting">
          <div class="row">
            <b>{{ title(meeting) }} · {{ when(meeting.starts_at) }}</b>
            <span class="tag" :class="{ alert: meeting.status === 'proposed' }">{{ label(meeting, meetingStatuses) }}</span>
          </div>
          <p v-if="meeting.wish" class="history">Вы попросили перенести: «{{ meeting.wish }}». Мы предложим новое время.</p>
          <div v-if="meeting.actions.length" class="moves">
            <button v-if="meeting.actions.includes('confirm')" type="button" :disabled="act.processing"
              @click="run(order, meeting, 'confirm')">Подтвердить</button>
            <button v-if="meeting.actions.includes('request')" type="button" class="outline" :disabled="act.processing"
              @click="run(order, meeting, 'request')">Попросить перенос</button>
          </div>
          <form v-if="asking === meeting.id" @submit.prevent="run(order, meeting, 'request')">
            <label>Когда вам удобнее
              <input v-model="act.note" maxlength="500" placeholder="Например, в субботу утром" required>
            </label>
            <button :disabled="act.processing">Отправить</button>
          </form>
          <p v-if="act.hasErrors && meeting.actions.length" role="alert">
            {{ act.errors.action || 'Напишите, когда вам удобнее' }}</p>
        </div>
      </section>
    </article>
    <p class="history">Есть вопрос по заказу? Позвоните или напишите в ателье.</p>
    <p class="history">{{ stand ? 'Закрытый стенд' : 'Локальная версия' }} · Только тестовые данные</p>
  </main>
</template>
