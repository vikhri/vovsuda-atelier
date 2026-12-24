<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import { money, when } from './format'

type ClientMeeting = { id: number; status: string; starts_at: string; n: number | null; wish: string | null; actions: string[] }
type ClientOrder = {
  id: number; garment: string; service: string; status: string; due: string; handover_method: string
  price: number; deposit: number; paid: number; balance: number; delivery: number; split: boolean; cancelled: boolean
  invoice: { id: number; title: string; amount: number; delivery: number; started: boolean } | null
  refunds: { amount: number; withheld: number; reason: string; done: boolean; created_at: string }[]
  terms: string | null; terms_at: string | null
  payments: { amount: number; created_at: string }[]
  meetings: ClientMeeting[]
}
const props = defineProps<{
  email: string
  orders: ClientOrder[]
  services: Record<string, string>
  statuses: Record<string, string>
  meetingStatuses: Record<string, string>
  methods: Record<string, string>
  online: boolean
  stand: boolean
}>()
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

const pay = useForm({ invoice: 0, terms: false })
/** Заказы, для которых отмечено согласие с условиями. */
const agreed = ref<Record<number, boolean>>({})
/** Заказ, оплату которого открывали последним: рядом с ним показываем ошибку. */
const paying = ref(0)
function open(order: ClientOrder) {
  paying.value = order.id
  pay.invoice = order.invoice!.id
  pay.terms = !!agreed.value[order.id]
  pay.post('/atelier/kabinet/orders/' + order.id + '/pay', { preserveScroll: true })
}

// После страницы оплаты узнаём итог: до 10 раз, раз в 3 секунды.
const checking = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let left = 10
function check() {
  const order = props.orders.find(o => o.invoice?.started)
  if (!order || !left--) {
    checking.value = false
    return
  }
  checking.value = true
  router.post('/atelier/kabinet/orders/' + order.id + '/check', {}, {
    preserveScroll: true, preserveState: true, onFinish() { timer = setTimeout(check, 3000) },
  })
}
onMounted(() => { if (new URLSearchParams(location.search).has('oplata')) check() })
onUnmounted(() => clearTimeout(timer))
</script>

<template>
  <div class="old">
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
          <template v-if="order.split">
            <div class="row">Этап 1, до начала работы <b>{{ money(order.deposit) }}</b></div>
            <div class="row">Этап 2, до выдачи <b>{{ money(order.price - order.deposit) }}</b></div>
          </template>
          <div v-if="order.delivery" class="row">Доставка <b>{{ money(order.delivery) }}</b></div>
          <div v-for="(payment, index) in order.payments" :key="index" class="row">
            Оплачено {{ day(payment.created_at) }} <b>{{ money(payment.amount) }}</b>
          </div>
          <template v-for="(refund, index) in order.refunds" :key="'r' + index">
            <div class="row">{{ refund.done ? 'Возврат' : 'Возврат, обрабатывается' }} {{ day(refund.created_at) }} <b>{{ money(refund.amount) }}</b></div>
            <p class="history"><template v-if="refund.withheld">Удержано {{ money(refund.withheld) }}. </template>{{ refund.reason }}</p>
          </template>
          <div v-if="!order.cancelled" class="row">Осталось оплатить <b>{{ money(order.balance) }}</b></div>
          <details v-if="order.terms && order.terms_at" class="terms">
            <summary>Условия заказа, подтверждены {{ day(order.terms_at) }}</summary>
            <p>{{ order.terms }}</p>
          </details>
        </section>

        <section v-if="order.invoice" class="invoice">
          <div class="row"><span>Счёт. {{ order.invoice.title }}</span> <b>{{ money(order.invoice.amount) }}</b></div>
          <p v-if="order.invoice.delivery" class="history">Вместе с доставкой {{ money(order.invoice.delivery) }}</p>
          <p v-if="checking && order.invoice.started" role="status">Проверяем оплату, это займёт несколько секунд…</p>
          <form v-if="online" @submit.prevent="open(order)">
            <template v-if="order.terms && !order.terms_at">
              <h3>Условия заказа</h3>
              <p class="text">{{ order.terms }}</p>
              <label class="choice"><input v-model="agreed[order.id]" type="checkbox" required>
                <span>Согласен(на) с условиями</span></label>
            </template>
            <button :disabled="pay.processing">{{ order.invoice.started ? 'Продолжить оплату' : 'Оплатить' }} {{ money(order.invoice.amount) }}</button>
          </form>
          <p v-else class="history">Онлайн-оплата пока недоступна. Напишите или позвоните в ателье.</p>
          <p v-if="pay.hasErrors && paying === order.id" role="alert">{{ (pay.errors as Record<string, string>).pay || 'Обновите страницу' }}</p>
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
  </div>
</template>
