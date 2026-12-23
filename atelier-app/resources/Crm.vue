<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
import type { CrmState } from './format'

const props = defineProps<{ id: number; crm: CrmState }>()
const retry = useForm({})
const choice = useForm({ customer: null as number | null })
const titles = {
  sent: 'Передан', waiting: 'Ждёт отправки', retry: 'Не отправлен, повторим сами',
  failed: 'Не принят', choice: 'Нужно выбрать клиентку', none: 'Не передаётся',
}
const url = () => '/atelier/orders/' + props.id + '/crm/'
function choose(customer: number | null) {
  choice.customer = customer
  choice.post(url() + 'customer', { preserveScroll: true })
}
</script>

<template>
  <section class="crm">
    <div class="row">RetailCRM
      <b :class="{ alert: ['retry', 'failed', 'choice'].includes(crm.state) }">{{ titles[crm.state] }}</b>
      <a v-if="crm.url" :href="crm.url" target="_blank" rel="noopener noreferrer">Открыть в CRM</a>
    </div>
    <p v-if="crm.error" role="alert">{{ crm.error }}</p>
    <button v-if="crm.state === 'retry' || crm.state === 'failed'" type="button" class="outline"
      :disabled="retry.processing" @click="retry.post(url() + 'retry', { preserveScroll: true })">Повторить</button>
    <template v-if="crm.state === 'choice'">
      <p>В CRM несколько клиенток с таким телефоном или почтой. Чей это заказ?</p>
      <div class="moves">
        <button v-for="customer in crm.candidates" :key="customer.id" type="button" class="outline"
          :disabled="choice.processing" @click="choose(customer.id)">
          {{ [customer.name || 'Без имени', ...customer.phones, customer.email].filter(Boolean).join(' · ') }}</button>
        <button type="button" class="link" :disabled="choice.processing" @click="choose(null)">Завести новую клиентку</button>
        <span v-if="choice.errors.customer" role="alert">{{ choice.errors.customer }}</span>
      </div>
    </template>
  </section>
</template>
