<script setup lang="ts">
import { computed, ref } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import Payments from './Payments.vue'

type Order = {
  id: number
  customer: string
  phone: string
  due: string
  garment: string
  notes: string | null
  price?: number
  deposit?: number
  balance?: number
  payments?: { uuid: string; amount: number; created_at: string }[]
}
const props = defineProps<{ admin: boolean; orders: Order[] }>()
const search = ref('')
const creating = ref(false)
const form = useForm({
  customer: '', phone: '', garment: '', due: '', notes: '', price: '', deposit: '0',
})
const fields = [
  ['customer', 'Имя и фамилия', 'text'], ['phone', 'Телефон', 'tel'],
  ['garment', 'Изделие', 'text'], ['due', 'Дата выдачи', 'date'],
  ['price', 'Стоимость, ₽', 'text'], ['deposit', 'Плановая предоплата, ₽', 'text'],
] as const
const visible = computed(() => props.orders.filter(order =>
  [order.id, order.customer, order.garment, order.phone].join(' ').toLowerCase()
    .includes(search.value.trim().toLowerCase())
))
const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' })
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
      <input v-model="search" type="search" aria-label="Поиск" placeholder="Номер, имя, телефон или изделие">
      <div class="row meta"><span>Заказов · {{ visible.length }}</span>
        <button class="link" @click="router.reload()">Обновить</button>
      </div>
      <p v-if="!visible.length">Заказов не найдено</p>
      <details v-for="order in visible" :key="order.id">
        <summary>
          <span>№ {{ order.id }}</span>
          <time :datetime="order.due">Выдача {{ date.format(new Date(order.due + 'T00:00:00')) }}</time>
          <strong>{{ order.garment }}</strong>
          <span>{{ order.customer }}</span>
        </summary>
        <a :href="'tel:' + order.phone.replace(/[^+0-9]/g, '')">{{ order.phone }}</a>
        <p class="notes">{{ order.notes || 'Нет рабочих заметок' }}</p>
        <Payments v-if="admin && order.payments" :id="order.id" :price="order.price!"
          :deposit="order.deposit!" :balance="order.balance!" :payments="order.payments" />
      </details>
    </template>
  </main>
</template>
