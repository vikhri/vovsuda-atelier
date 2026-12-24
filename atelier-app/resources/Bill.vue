<script setup lang="ts">
import { computed } from 'vue'
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import { INVOICE, money, type Billing } from './format'
/** Счёт, который сейчас можно выставить. Сумму считает сервер. */
const props = defineProps<{ id: number; billing: Billing; delivery: boolean; onLabel?: boolean }>()
const bill = useForm({ kind: '', work: 0, delivery: String(props.billing.delivery / 100) })
const askDelivery = computed(() => props.delivery && props.billing.offer?.kind !== 'stage1')
function send() {
  bill.kind = props.billing.offer!.kind!
  bill.work = props.billing.offer!.work!
  bill.transform(data => ({ ...data, delivery: askDelivery.value ? data.delivery : '0' }))
    .post('/atelier/orders/' + props.id + '/invoices', { preserveScroll: true })
}
</script>

<template>
  <form v-if="billing.offer?.kind" class="bill" :class="{ bare: onLabel && !askDelivery }" @submit.prevent="send">
    <div v-if="askDelivery" class="field">
      <label for="b-delivery">Доставка, ₽</label>
      <input id="b-delivery" v-model="bill.delivery" class="input" inputmode="decimal" required>
    </div>
    <div><button class="btn" :class="{ light: onLabel && !askDelivery }" :disabled="bill.processing">Выставить счёт: {{ INVOICE[billing.offer.kind] }}{{ billing.offer.work
      ? ', ' + money(billing.offer.work) : '' }}{{ askDelivery && billing.offer.work ? ' + доставка' : '' }}</button></div>
    <FieldError v-if="bill.hasErrors">{{ Object.values(bill.errors)[0] }}</FieldError>
  </form>
</template>
