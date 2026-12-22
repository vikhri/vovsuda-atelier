<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
const props = defineProps<{
  id: number; price: number; deposit: number; balance: number
  payments: { uuid: string; amount: number; created_at: string }[]
}>()
const money = (value: number) => (value / 100).toLocaleString('ru', { style: 'currency', currency: 'RUB' })
const form = useForm({ amount: '', uuid: crypto.randomUUID() })
function record() {
  form.post('/atelier/orders/' + props.id + '/payments', {
    preserveScroll: true,
    onSuccess() {
      form.amount = ''
      form.uuid = crypto.randomUUID()
    },
  })
}
</script>

<template>
  <section>
    <div class="row">Стоимость <b>{{ money(price) }}</b></div>
    <div class="row">Плановая предоплата <b>{{ money(deposit) }}</b></div>
    <div v-for="payment in payments" :key="payment.uuid" class="row">
      Получено {{ payment.created_at.slice(0, 10) }} <b>{{ money(payment.amount) }}</b>
    </div>
    <div class="row">Остаток <b>{{ money(balance) }}</b></div>
    <form v-if="balance" @submit.prevent="record">
      <label>Получено, ₽<input v-model="form.amount" inputmode="decimal" required></label>
      <span v-if="form.hasErrors" role="alert">Проверьте сумму и остаток</span>
      <button :disabled="form.processing">Записать платёж</button>
    </form>
  </section>
</template>
