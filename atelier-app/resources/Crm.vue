<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import type { CrmState } from './format'

const props = defineProps<{ id: number; crm: CrmState }>()
const retry = useForm({})
const choice = useForm({ customer: null as number | null })
const titles = {
  sent: 'Передан', waiting: 'Ждёт отправки', retry: 'Не отправлен, повторим сами',
  failed: 'Не принят', choice: 'Нужно выбрать клиента', none: 'Не передаётся',
}
const url = () => '/atelier/orders/' + props.id + '/crm/'
function choose(customer: number | null) {
  choice.customer = customer
  choice.post(url() + 'customer', { preserveScroll: true })
}
</script>

<template>
  <dl class="kv">
    <dt>Заказ в CRM</dt>
    <dd><span :class="{ bad: ['retry', 'failed', 'choice'].includes(crm.state) }">{{ titles[crm.state] }}</span>
      <a v-if="crm.url" :href="crm.url" target="_blank" rel="noopener noreferrer" class="small">открыть</a></dd>
  </dl>
  <FieldError v-if="crm.error">{{ crm.error }}</FieldError>
  <div v-if="crm.state === 'retry' || crm.state === 'failed'" class="acts">
    <button type="button" class="btn ghost sm" :disabled="retry.processing" @click="retry.post(url() + 'retry', { preserveScroll: true })">Повторить</button>
  </div>
  <template v-if="crm.state === 'choice'">
    <p>В CRM несколько клиентов с таким телефоном или почтой. Чей это заказ?</p>
    <div class="picks">
      <button v-for="customer in crm.candidates" :key="customer.id" type="button" class="btn ghost"
        :disabled="choice.processing" @click="choose(customer.id)">
        {{ [customer.name || 'Без имени', ...customer.phones, customer.email].filter(Boolean).join(' · ') }}</button>
      <button type="button" class="link" :disabled="choice.processing" @click="choose(null)">Завести нового клиента</button>
    </div>
    <FieldError v-if="choice.errors.customer">{{ choice.errors.customer }}</FieldError>
  </template>
</template>
