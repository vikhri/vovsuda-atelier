<script setup lang="ts">
import { computed, ref } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import Payments from './Payments.vue'
import Stage from './Stage.vue'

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
  history: { from_stage: string | null; to_stage: string; revert: boolean; author: string; created_at: string }[]
  price?: number
  deposit?: number
  balance?: number
  payments?: { uuid: string; amount: number; created_at: string }[]
}
const props = defineProps<{
  admin: boolean
  orders: Order[]
  services: Record<string, string>
  stages: Record<string, string>
}>()
const search = ref('')
const creating = ref(false)
const form = useForm({
  customer: '', phone: '', garment: '', service: '', due: '', notes: '', price: '', deposit: '0',
})
const fields = [
  ['customer', 'Имя и фамилия', 'text'], ['phone', 'Телефон', 'tel'],
  ['garment', 'Изделие', 'text'], ['due', 'Дата выдачи', 'date'],
  ['price', 'Стоимость, ₽', 'text'], ['deposit', 'Плановая предоплата, ₽', 'text'],
] as const
const stage = (key: string) => props.stages[key] ?? key
const visible = computed(() => props.orders.filter(order =>
  [order.id, order.customer, order.garment, order.phone, stage(order.stage), props.services[order.service]]
    .join(' ').toLowerCase().includes(search.value.trim().toLowerCase())
))
const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' })
const moment = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' })
const changedAt = (utc: string) => moment.format(new Date(utc.replace(' ', 'T') + 'Z'))
function save() {
  form.post('/atelier/orders', { onSuccess() {
    form.reset()
    search.value = ''
    creating.value = false
  } })
}
</script>

<template>
  <header><nav>
    <span class="brand">VOVSUDA</span>
    <span>{{ admin ? 'Администратор' : 'Мастер' }}</span>
    <button class="link" @click="router.post('/atelier/logout')">Выйти</button>
  </nav></header>
  <main>
    <small>Ателье / Тестовая версия</small>
    <div class="row">
      <h1>{{ creating ? 'Новый заказ' : 'Очередь' }}</h1>
      <button v-if="admin" @click="creating = !creating">{{ creating ? 'К очереди' : '+ Новый заказ' }}</button>
    </div>
    <form v-if="admin && creating" class="create" @submit.prevent="save">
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
      <label class="wide">Заметки для мастера · без сумм
        <textarea v-model="form.notes" rows="3" maxlength="2000"></textarea>
      </label>
      <p class="wide">Предоплата не может превышать стоимость. Полученные деньги отметьте отдельно в карточке.</p>
      <button :disabled="form.processing">Создать заказ</button>
    </form>
    <template v-else>
      <input v-model="search" type="search" aria-label="Поиск" placeholder="Номер, имя, изделие или стадия">
      <div class="row meta"><span>Заказов · {{ visible.length }}</span>
        <button class="link" @click="router.reload()">Обновить</button>
      </div>
      <p v-if="!visible.length">Заказов не найдено</p>
      <details v-for="order in visible" :key="order.id">
        <summary>
          <span>№ {{ order.id }} · <span class="tag">{{ stage(order.stage) }}</span></span>
          <time :datetime="order.due">Выдача {{ date.format(new Date(order.due + 'T00:00:00')) }}</time>
          <strong>{{ order.garment }}</strong>
          <span>{{ order.customer }}</span>
        </summary>
        <p class="service">{{ services[order.service] ?? order.service }}</p>
        <a :href="'tel:' + order.phone.replace(/[^+0-9]/g, '')">{{ order.phone }}</a>
        <p class="notes">{{ order.notes || 'Нет рабочих заметок' }}</p>
        <section class="stage">
          <div class="row">Стадия <b>{{ stage(order.stage) }}</b></div>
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
        <Payments v-if="admin && order.payments" :id="order.id" :price="order.price!"
          :deposit="order.deposit!" :balance="order.balance!" :payments="order.payments" />
      </details>
    </template>
  </main>
</template>
