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

const refund = useForm({ withheld: '', reason: '', available: 0 })
/** Сколько вернём при таком удержании; null — сумма не введена или не подходит. */
const back = computed(() => {
  const value = refund.withheld.trim().replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null
  const left = props.billing.refundable! - Math.round(Number(value) * 100)
  return left > 0 ? left : null
})
function sendRefund() {
  refund.available = props.billing.refundable!
  refund.post(url('refunds'), { ...opts, onSuccess() { refund.reset(); more.value = false } })
}
// После первого решения форма спрятана: удержанное не вернуть случайно.
const more = ref(false)
const again = (id: number) => act.post(url('refunds/' + id + '/retry'), opts)
const RECEIPT = { payment: 'предоплата', refund: 'возврат', closing: 'полный расчёт' }
const RECEIPT_STATE = { new: 'ждёт отправки', pending: 'регистрируется', succeeded: 'зарегистрирован', failed: 'не прошёл',
  manual: 'оформлен вручную' }
const receipt = (id: number, action: 'retry' | 'manual') => act.post(url('receipts/' + id + '/' + action), opts)
const manual = computed(() => props.billing.payments.filter(p => p.manual).reduce((sum, p) => sum + p.amount, 0))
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
      <p class="history">{{ billing.terms_at ? 'Условия подтверждены ' + changedAt(billing.terms_at) : 'Условия ещё не подтверждены' }}</p>
    </template>
    <div v-if="billing.delivery" class="row">Доставка <b>{{ money(billing.delivery) }}</b></div>
    <div v-for="payment in billing.payments" :key="payment.uuid" class="row paid">
      <span>Получено {{ changedAt(payment.created_at) }} · {{ payment.manual ? 'внесено вручную' : 'ЮKassa' }}</span>
      <b>{{ money(payment.amount) }}</b>
    </div>
    <template v-for="(item, index) in billing.refunds" :key="index">
      <div class="row">
        <span>{{ item.state === 'done' ? 'Возвращено' : item.state === 'waiting' ? 'Возврат обрабатывается' : 'Возврат не прошёл' }}
          {{ changedAt(item.created_at) }}</span>
        <b :class="{ alert: item.state === 'failed' }">{{ money(item.amount) }}</b>
      </div>
      <p class="history">Удержано {{ money(item.withheld) }} · {{ item.reason }} · {{ item.author }}</p>
      <div v-for="part in item.failed" :key="part.id" class="moves">
        <span role="alert">{{ money(part.amount) }}: {{ part.error }}</span>
        <button type="button" class="outline" :disabled="act.processing" @click="again(part.id)">Повторить возврат</button>
      </div>
    </template>
    <template v-for="item in billing.receipts" :key="item.id">
      <div class="row">
        <span>Чек, {{ RECEIPT[item.kind] }} {{ money(item.amount) }}</span>
        <b :class="{ alert: item.state === 'failed' }">{{ RECEIPT_STATE[item.state] }}</b>
      </div>
      <div v-if="item.error" class="moves">
        <span role="alert">{{ item.error }}</span>
        <template v-if="item.state === 'failed'">
          <button type="button" class="outline" :disabled="act.processing" @click="receipt(item.id, 'retry')">
            {{ item.kind === 'closing' ? 'Отправить чек снова' : 'Проверить чек снова' }}</button>
          <button type="button" class="link" :disabled="act.processing" @click="receipt(item.id, 'manual')">Чек оформлен в кассе вручную</button>
        </template>
      </div>
    </template>
    <button v-if="billing.refundable && billing.refunds.length" type="button" class="link" :aria-expanded="more" @click="more = !more">
      {{ billing.refunds.some(item => item.returned) ? 'Вернуть ещё' : 'Изменить сумму возврата' }}</button>
    <form v-if="billing.refundable && (more || !billing.refunds.length)" class="refund" @submit.prevent="sendRefund">
      <h3>Вернуть деньги</h3>
      <p class="history">Можно вернуть {{ money(billing.refundable) }}. До начала работы, если ткань не куплена, и по вине ателье
        возвращаем всё. Во время первого этапа удерживаем материалы и сделанную работу. Завершённый первый этап не возвращаем.
        <template v-if="manual">Внесённые вручную {{ money(manual) }} через ЮKassa вернуть нельзя.</template>
        <template v-if="billing.receipts.length && !billing.refunds.length">Верните деньги до отметки о выдаче: после неё на всю
          оставшуюся сумму уйдёт чек «полный расчёт».</template></p>
      <label>Удержать, ₽ · если вернуть всё, поставьте 0
        <input v-model="refund.withheld" inputmode="decimal" required></label>
      <label>Расчёт удержания · его увидит клиент
        <textarea v-model="refund.reason" rows="3" maxlength="1000" required
          placeholder="Например: ткань 3 000 ₽, лекала 2 000 ₽"></textarea></label>
      <p v-if="refund.hasErrors" role="alert">{{ refund.errors.withheld || refund.errors.reason || 'Обновите очередь' }}</p>
      <button :disabled="refund.processing || back === null">{{ back === null ? 'Вернуть' : 'Вернуть ' + money(back) }}</button>
    </form>
    <div v-if="!billing.cancel" class="row">Остаток <b>{{ money(billing.balance) }}</b></div>

    <template v-if="billing.invoice">
      <div class="row">Счёт: {{ KIND[billing.invoice.kind] }} <b>{{ money(billing.invoice.amount) }}</b></div>
      <p class="history">
        <template v-if="billing.invoice.delivery && billing.invoice.kind !== 'delivery'">Вместе с доставкой {{ money(billing.invoice.delivery) }}. </template>
        {{ billing.invoice.paying ? 'Оплата начата' : 'Ждём оплату в кабинете клиента' }}</p>
      <button v-if="!billing.invoice.paying" type="button" class="link" :disabled="act.processing" @click="revoke">Отозвать счёт</button>
    </template>
    <p v-else-if="billing.offer?.reason" class="history">{{ billing.offer.reason }}</p>
    <p v-else-if="billing.offer && !email" class="history">Чтобы выставить счёт, укажите почту клиента</p>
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
      <p v-if="!repair" class="history">Условия с новой ценой нужно будет подтвердить заново.</p>
      <p v-if="price.hasErrors" role="alert">{{ price.errors.price || price.errors.deposit }}</p>
      <button :disabled="price.processing">Сохранить цену</button>
    </form>
    <form v-if="cancelling && billing.can_cancel" @submit.prevent="doCancel">
      <label>Причина отмены<input v-model="cancel.reason" maxlength="500" required></label>
      <p class="history">Неоплаченный счёт отзовём, вещь и ткань можно будет отдать без оплаты. Возврат денег оформите после отмены.</p>
      <p v-if="cancel.hasErrors" role="alert">{{ cancel.errors.reason }}</p>
      <button :disabled="cancel.processing">Отменить заказ № {{ id }}</button>
    </form>
  </section>
</template>
