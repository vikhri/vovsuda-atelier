<script setup lang="ts">
import { computed, ref } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import { changedAt, money, type Billing } from './format'

const props = defineProps<{ id: number; billing: Billing; delivery: boolean; email: string | null; repair: boolean }>()
const KIND: Record<string, string> = { stage1: 'этап 1', stage2: 'этап 2', full: 'весь заказ', delivery: 'доставка' }
const url = (path: string) => '/atelier/orders/' + props.id + '/' + path
const rubles = (kopecks: number) => String(kopecks / 100)
const opts = { preserveScroll: true }

const bill = useForm({ kind: '', work: 0, delivery: '0' })
bill.delivery = rubles(props.billing.delivery)
const askDelivery = computed(() => props.delivery && props.billing.offer?.kind !== 'stage1')
function send() {
  bill.kind = props.billing.offer!.kind!
  bill.work = props.billing.offer!.work!
  bill.transform(data => ({ ...data, delivery: askDelivery.value ? data.delivery : '0' })).post(url('invoices'), opts)
}
const act = useForm({})
const revoke = () => act.post(url('invoices/' + props.billing.invoice!.id + '/revoke'), opts)

const editing = ref(false)
const price = useForm({ price: '', deposit: '' })
function edit() {
  price.price = rubles(props.billing.price)
  price.deposit = rubles(props.billing.deposit)
  price.clearErrors()
  editing.value = !editing.value
}
const savePrice = () => price.post(url('price'), { ...opts, onSuccess() { editing.value = false } })

const cancelling = ref(false)
const cancel = useForm({ reason: '' })
const doCancel = () => cancel.post(url('cancel'), { ...opts, onSuccess() { cancelling.value = false; cancel.reset() } })
const restore = () => act.post(url('restore'), opts)
const errors = computed(() => Object.values({ ...bill.errors, ...(act.errors as Record<string, string>) })[0])
</script>

<template>
  <section class="billing">
    <div v-if="billing.cancel" class="cancelled">
      <div class="row">Заказ <b class="alert">Отменён</b></div>
      <p class="history">{{ changedAt(billing.cancel.created_at) }} · {{ billing.cancel.author }} · {{ billing.cancel.reason }}</p>
      <button v-if="billing.can_restore" type="button" class="link" :disabled="act.processing" @click="restore">Вернуть в работу</button>
    </div>
    <div class="row">Стоимость <b>{{ money(billing.price) }}</b></div>
    <template v-if="billing.staged">
      <div class="row">Этап 1, до начала работы <b>{{ money(billing.deposit) }}</b></div>
      <div class="row">Этап 2, до выдачи <b>{{ money(billing.price - billing.deposit) }}</b></div>
      <p class="history">{{ billing.terms_at ? 'Условия подтверждены ' + changedAt(billing.terms_at) : 'Условия клиентка ещё не подтвердила' }}</p>
    </template>
    <div v-if="billing.delivery" class="row">Доставка <b>{{ money(billing.delivery) }}</b></div>
    <div v-for="payment in billing.payments" :key="payment.uuid" class="row paid">
      <span>Получено {{ changedAt(payment.created_at) }} · {{ payment.manual ? 'внесено вручную' : 'ЮKassa' }}</span>
      <b>{{ money(payment.amount) }}</b>
    </div>
    <div v-if="!billing.cancel" class="row">Остаток <b>{{ money(billing.balance) }}</b></div>

    <template v-if="billing.invoice">
      <div class="row">Счёт: {{ KIND[billing.invoice.kind] }} <b>{{ money(billing.invoice.amount) }}</b></div>
      <p class="history">
        <template v-if="billing.invoice.delivery && billing.invoice.kind !== 'delivery'">Вместе с доставкой {{ money(billing.invoice.delivery) }}. </template>
        {{ billing.invoice.paying ? 'Клиентка начала оплату' : 'Ждём оплату в кабинете клиентки' }}</p>
      <button v-if="!billing.invoice.paying" type="button" class="link" :disabled="act.processing" @click="revoke">Отозвать счёт</button>
    </template>
    <p v-else-if="billing.offer?.reason" class="history">{{ billing.offer.reason }}</p>
    <p v-else-if="billing.offer && !email" class="history">Чтобы выставить счёт, укажите почту клиентки</p>
    <form v-else-if="billing.offer" @submit.prevent="send">
      <label v-if="askDelivery">Доставка, ₽<input v-model="bill.delivery" inputmode="decimal" required></label>
      <button :disabled="bill.processing">Выставить счёт: {{ KIND[billing.offer.kind!] }}{{ billing.offer.work
        ? ', ' + money(billing.offer.work) : '' }}{{ askDelivery && billing.offer.work ? ' + доставка' : '' }}</button>
    </form>
    <p v-if="errors" role="alert">{{ errors }}</p>

    <div v-if="billing.can_cancel" class="moves">
      <button v-if="!billing.invoice" type="button" class="link" @click="edit">Изменить цену</button>
      <button type="button" class="link" @click="cancelling = !cancelling">Отменить заказ</button>
    </div>
    <form v-if="editing && billing.can_cancel && !billing.invoice" @submit.prevent="savePrice">
      <label>Новая стоимость, ₽<input v-model="price.price" inputmode="decimal" required></label>
      <label v-if="!repair">Из неё первый этап, ₽<input v-model="price.deposit" inputmode="decimal" required></label>
      <p v-if="!repair" class="history">Клиентка подтвердит условия с новой ценой заново.</p>
      <p v-if="price.hasErrors" role="alert">{{ price.errors.price || price.errors.deposit }}</p>
      <button :disabled="price.processing">Сохранить цену</button>
    </form>
    <form v-if="cancelling && billing.can_cancel" @submit.prevent="doCancel">
      <label>Причина отмены<input v-model="cancel.reason" maxlength="500" required></label>
      <p class="history">Неоплаченный счёт отзовём, вещь и ткань можно будет отдать без оплаты. Деньги сами не возвращаются.</p>
      <p v-if="cancel.hasErrors" role="alert">{{ cancel.errors.reason }}</p>
      <button :disabled="cancel.processing">Отменить заказ № {{ id }}</button>
    </form>
  </section>
</template>
