<script setup lang="ts">
import { computed, ref } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import ClientEmail from './ClientEmail.vue'
import Crm from './Crm.vue'
import Handover from './Handover.vue'
import Meetings from './Meetings.vue'
import Notices from './Notices.vue'
import Files from './Files.vue'
import Payments from './Payments.vue'
import Requests from './Requests.vue'
import Shell from './Shell.vue'
import Stage from './Stage.vue'
import { changedAt, meetingTitle, when, type Attachment, type CrmState, type Meeting, type Notice, type OrderRequest, type Receipt } from './format'

type Order = {
  id: number
  customer: string
  phone: string
  due: string
  garment: string
  service: string
  stage: string
  notes: string | null
  moves: string[]
  undo: { id: number; to: string } | null
  frozen: boolean
  history: { from_stage: string | null; to_stage: string; revert: boolean; author: string; created_at: string }[]
  meetings: Meeting[]
  can_meet: boolean
  attention: 'reschedule' | 'outcome' | null
  handover: Receipt
  reference: string | null
  attachments: Attachment[]
  price?: number
  deposit?: number
  balance?: number
  payments?: { uuid: string; amount: number; created_at: string }[]
  crm?: CrmState
  email?: string | null
  no_telegram?: boolean
  notices?: Notice[]
  email_history?: { from: string | null; to: string | null; author: string; created_at: string }[]
}
const props = defineProps<{
  admin: boolean
  orders: Order[]
  services: Record<string, string>
  stages: Record<string, string>
  meetingStatuses: Record<string, string>
  decisions: Record<string, string>
  methods: Record<string, string>
  handoverStates: Record<string, string>
  inboundStates: Record<string, string>
  requests?: OrderRequest[]
  heard?: Record<string, string>
}>()
const search = ref('')
const creating = ref(false)
const form = useForm({
  customer: '', phone: '', email: '', garment: '', service: '', due: '', notes: '', price: '', deposit: '0',
  no_telegram: false, request_id: null as number | null,
})
const source = ref<OrderRequest | null>(null)
function toggle() {
  form.reset()
  form.clearErrors()
  source.value = null
  creating.value = !creating.value
}
/** Заказ из заявки: контакты, изделие, услуга, срок и пожелания переносятся в форму, цену вносит администратор. */
function accept(request: OrderRequest) {
  form.reset()
  form.clearErrors()
  Object.assign(form, {
    customer: request.customer, phone: request.phone, email: request.email ?? '', garment: request.garment, service: request.service,
    due: request.desired_date ?? '', notes: request.wishes ?? '', no_telegram: request.no_telegram, request_id: request.id,
  })
  source.value = request
  creating.value = true
  scrollTo(0, 0)
}
const fields = [
  ['customer', 'Имя и фамилия', 'text'], ['phone', 'Телефон', 'tel'],
  ['garment', 'Изделие', 'text'], ['due', 'Дата выдачи', 'date'],
  ['price', 'Стоимость, ₽', 'text'], ['deposit', 'Плановая предоплата, ₽', 'text'],
] as const
const stage = (key: string) => props.stages[key] ?? key
/** Что показать в строке очереди: состояние получения или ближайшая встреча. */
function next(order: Order) {
  if (order.handover.state) return props.handoverStates[order.handover.state]
  if (order.attention === 'outcome') return 'Записать итог примерки'
  const open = order.meetings.find(m => m.actions.length || ['proposed', 'confirmed', 'reschedule'].includes(m.status))
  if (open) return `${meetingTitle(open)} · ${when(open.starts_at)} · ${props.meetingStatuses[open.status]}`
  return order.handover.inbound === 'waiting' ? props.inboundStates.waiting : ''
}
const visible = computed(() => props.orders.filter(order =>
  [order.id, order.customer, order.garment, order.phone, stage(order.stage), props.services[order.service], next(order)]
    .join(' ').toLowerCase().includes(search.value.trim().toLowerCase())
))
const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' })
function save() {
  form.post('/atelier/orders', { onSuccess() {
    form.reset()
    source.value = null
    search.value = ''
    creating.value = false
  } })
}
</script>

<template>
  <Shell>
    <small>Ателье / Тестовая версия</small>
    <div class="row">
      <h1>{{ creating ? 'Новый заказ' : 'Очередь' }}</h1>
      <button v-if="admin" @click="toggle">{{ creating ? 'К очереди' : '+ Новый заказ' }}</button>
    </div>
    <form v-if="admin && creating" class="create" @submit.prevent="save">
      <p v-if="source" class="wide">Из заявки № {{ source.id }}. Вложения и пример останутся в карточке заказа.</p>
      <p v-if="form.errors.request_id" class="wide" role="alert">{{ form.errors.request_id }}</p>
      <label class="wide">Вид услуги
        <select v-model="form.service" required>
          <option value="" disabled>Выберите услугу</option>
          <option v-for="(title, key) in services" :key="key" :value="key">{{ title }}</option>
        </select>
        <span v-if="form.errors.service" role="alert">Выберите вид услуги</span>
      </label>
      <label v-for="[key, title, type] in fields" :key="key">{{ title }}
        <input v-model="form[key]" :type="type" required
          :inputmode="key === 'price' || key === 'deposit' ? 'decimal' : undefined">
        <span v-if="form.errors[key]" role="alert">Проверьте поле «{{ title }}»</span>
      </label>
      <label class="wide">Почта клиентки · для входа в кабинет
        <input v-model="form.email" type="email" autocomplete="off">
        <span v-if="form.errors.email" role="alert">Проверьте почту</span>
      </label>
      <label class="choice wide">
        <input v-model="form.no_telegram" type="checkbox">
        <span>Нет Telegram или неудобно получать в нём сообщения</span>
      </label>
      <label class="wide">Заметки для мастера · без сумм
        <textarea v-model="form.notes" rows="3" maxlength="2000"></textarea>
      </label>
      <p class="wide">Предоплата не может превышать стоимость. Полученные деньги отметьте отдельно в карточке.</p>
      <button :disabled="form.processing">Создать заказ</button>
    </form>
    <template v-else>
      <Requests v-if="admin && requests" :requests="requests" :services="services" :heard="heard ?? {}" @accept="accept" />
      <input v-model="search" type="search" aria-label="Поиск" placeholder="Номер, имя, изделие, стадия или встреча">
      <div class="row meta"><span>Заказов · {{ visible.length }}</span>
        <button class="link" @click="router.reload()">Обновить</button>
      </div>
      <p v-if="!visible.length">Заказов не найдено</p>
      <details v-for="order in visible" :key="order.id" :class="{ attention: order.attention }">
        <summary>
          <span>№ {{ order.id }} · <span class="tag">{{ stage(order.stage) }}</span></span>
          <time :datetime="order.due">Выдача {{ date.format(new Date(order.due + 'T00:00:00')) }}</time>
          <strong>{{ order.garment }}</strong>
          <span v-if="next(order)" class="next" :class="{ alert: order.attention }">{{ next(order) }}</span>
          <span v-if="order.crm && ['failed', 'choice'].includes(order.crm.state)" class="next alert">
            {{ order.crm.state === 'choice' ? 'RetailCRM: выбрать клиентку' : 'Не передан в RetailCRM' }}</span>
          <span v-if="order.notices?.some(n => n.state === 'failed')" class="next alert">Письмо не отправлено</span>
          <span>{{ order.customer }}</span>
        </summary>
        <p class="service">{{ services[order.service] ?? order.service }}</p>
        <a :href="'tel:' + order.phone.replace(/[^+0-9]/g, '')">{{ order.phone }}</a>
        <p class="notes">{{ order.notes || 'Нет рабочих заметок' }}</p>
        <p v-if="order.reference">Пример:
          <a :href="order.reference" target="_blank" rel="noopener noreferrer nofollow">{{ order.reference }}</a></p>
        <Files :files="order.attachments" />
        <section class="stage">
          <div class="row">Стадия <b>{{ stage(order.stage) }}</b></div>
          <p v-if="order.frozen" class="history">Изделие у клиентки или в доставке, стадия закрыта</p>
          <Stage :id="order.id" :stage="order.stage" :moves="order.moves" :undo="order.undo" :stages="stages" />
          <ol class="history" aria-label="История стадий">
            <li v-for="(change, index) in order.history" :key="index">
              <time :datetime="change.created_at">{{ changedAt(change.created_at) }}</time>
              {{ change.from_stage ? stage(change.from_stage) + ' → ' : '' }}{{ stage(change.to_stage) }}
              {{ change.revert ? '· возврат' : '' }} · {{ change.author }}
            </li>
          </ol>
          <p v-if="!order.history.length" class="history">Смен стадии не записано</p>
        </section>
        <Meetings :id="order.id" :meetings="order.meetings" :can-meet="order.can_meet"
          :statuses="meetingStatuses" :stages="stages" :decisions="decisions" />
        <Handover :id="order.id" :receipt="order.handover" :admin="admin" :balance="order.balance"
          :methods="methods" :states="handoverStates" :inbound-states="inboundStates" />
        <ClientEmail v-if="admin && order.email_history" :id="order.id" :email="order.email ?? null"
          :history="order.email_history" />
        <section v-if="admin && order.notices" class="notices">
          <div class="row">Уведомления <b>{{ order.no_telegram ? 'Почта, без Telegram' : 'Почта' }}</b></div>
          <Notices :notices="order.notices" />
        </section>
        <Payments v-if="admin && order.payments" :id="order.id" :price="order.price!"
          :deposit="order.deposit!" :balance="order.balance!" :payments="order.payments" />
        <Crm v-if="order.crm" :id="order.id" :crm="order.crm" />
      </details>
    </template>
  </Shell>
</template>
