<script setup lang="ts">
import { computed, ref } from 'vue'
import { useForm } from '@inertiajs/vue3'
import Bill from './Bill.vue'
import FieldError from './FieldError.vue'
import { changedAt, INVOICE, money, type Billing } from './format'

/** Расчёты по заказу, только администратору. bill — форма счёта стоит здесь, а не на ярлыке. */
const props = defineProps<{ id: number; billing: Billing; delivery: boolean; email: string | null; repair: boolean; bill: boolean }>()
const url = (path: string) => '/atelier/orders/' + props.id + '/' + path
const rubles = (kopecks: number) => String(kopecks / 100)
const opts = { preserveScroll: true }

const act = useForm({})
const revoke = () => act.post(url('invoices/' + props.billing.invoice!.id + '/revoke'), opts)

const editing = ref(false)
const price = useForm({ price: '', deposit: '' })
function edit() {
  price.price = rubles(props.billing.price)
  price.deposit = rubles(props.billing.deposit)
  price.clearErrors()
  editing.value = !editing.value
  cancelling.value = false
}
const savePrice = () => price.post(url('price'), { ...opts, onSuccess() { editing.value = false } })

const cancelling = ref(false)
const cancel = useForm({ reason: '' })
function askCancel() {
  cancelling.value = !cancelling.value
  editing.value = false
}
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
</script>

<template>
  <dl class="money">
    <dt>Стоимость</dt><dd>{{ money(billing.price) }}</dd>
    <template v-if="billing.staged">
      <dt class="sub">Этап 1, до начала работы</dt><dd class="sub">{{ money(billing.deposit) }}</dd>
      <dt class="sub">Этап 2, до выдачи
        <small>{{ billing.terms_at ? 'Условия подтверждены ' + changedAt(billing.terms_at) : 'Условия ещё не подтверждены' }}</small></dt>
      <dd class="sub">{{ money(billing.price - billing.deposit) }}</dd>
    </template>
    <template v-if="billing.delivery"><dt>Доставка</dt><dd>{{ money(billing.delivery) }}</dd></template>
    <template v-for="payment in billing.payments" :key="payment.uuid">
      <dt>Получено<small>{{ changedAt(payment.created_at) }} · {{ payment.manual ? 'внесено вручную' : 'ЮKassa' }}</small></dt>
      <dd>{{ money(payment.amount) }}</dd>
    </template>
    <template v-for="(item, index) in billing.refunds" :key="'r' + index">
      <dt :class="{ bad: item.state === 'failed' }">{{ item.state === 'done' ? 'Возвращено' : item.state === 'waiting' ? 'Возврат обрабатывается' : 'Возврат не прошёл' }}
        <small>{{ changedAt(item.created_at) }} · удержано {{ money(item.withheld) }} · {{ item.author }}</small><small>{{ item.reason }}</small></dt>
      <dd :class="{ bad: item.state === 'failed' }">{{ money(item.amount) }}</dd>
    </template>
    <template v-if="!billing.cancel"><dt class="total">Остаток</dt><dd class="total">{{ money(billing.balance) }}</dd></template>
    <template v-if="billing.invoice">
      <dt>Счёт: {{ INVOICE[billing.invoice.kind] }}
        <small><template v-if="billing.invoice.delivery && billing.invoice.kind !== 'delivery'">Вместе с доставкой {{ money(billing.invoice.delivery) }}. </template>
          {{ billing.invoice.paying ? 'Оплата начата' : 'Ждём оплату в кабинете клиента' }}</small></dt>
      <dd>{{ money(billing.invoice.amount) }}</dd>
    </template>
  </dl>

  <template v-for="item in billing.refunds">
    <div v-for="part in item.failed" :key="part.id" class="trouble">
      <FieldError>{{ money(part.amount) }}: {{ part.error }}</FieldError>
      <button type="button" class="btn ghost sm" :disabled="act.processing" @click="again(part.id)">Повторить возврат</button>
    </div>
  </template>
  <FieldError v-if="act.hasErrors">{{ Object.values(act.errors)[0] }}</FieldError>

  <Bill v-if="bill && email" :id="id" :billing="billing" :delivery="delivery" />
  <p v-if="billing.offer?.reason" class="hint">{{ billing.offer.reason }}</p>
  <p v-else-if="billing.offer && !email" class="hint">Чтобы выставить счёт, укажите почту клиента.</p>

  <div v-if="billing.can_cancel || billing.can_restore || (billing.invoice && !billing.invoice.paying) || (billing.refundable && billing.refunds.length)" class="acts links">
    <button v-if="billing.invoice && !billing.invoice.paying" type="button" class="link" :disabled="act.processing" @click="revoke">Отозвать счёт</button>
    <button v-if="billing.can_cancel && !billing.invoice" type="button" class="link" :aria-expanded="editing" @click="edit">Изменить цену</button>
    <button v-if="billing.can_cancel" type="button" class="link" :aria-expanded="cancelling" @click="askCancel">Отменить заказ</button>
    <button v-if="billing.can_restore" type="button" class="link" :disabled="act.processing" @click="restore">Вернуть в работу</button>
    <button v-if="billing.refundable && billing.refunds.length" type="button" class="link" :aria-expanded="more" @click="more = !more">
      {{ billing.refunds.some(item => item.returned) ? 'Вернуть ещё' : 'Изменить сумму возврата' }}</button>
  </div>

  <form v-if="editing && billing.can_cancel && !billing.invoice" class="panel" @submit.prevent="savePrice">
    <div class="field"><label for="p-price">Новая стоимость, ₽</label>
      <input id="p-price" v-model="price.price" class="input" inputmode="decimal" required></div>
    <div v-if="!repair" class="field"><label for="p-deposit">Из неё первый этап, ₽</label>
      <input id="p-deposit" v-model="price.deposit" class="input" inputmode="decimal" required></div>
    <p v-if="!repair" class="hint">Условия с новой ценой нужно будет подтвердить заново.</p>
    <FieldError v-if="price.hasErrors">{{ price.errors.price || price.errors.deposit }}</FieldError>
    <div><button class="btn" :disabled="price.processing">Сохранить цену</button></div>
  </form>
  <form v-if="cancelling && billing.can_cancel" class="panel" @submit.prevent="doCancel">
    <div class="field"><label for="p-reason">Причина отмены</label>
      <input id="p-reason" v-model="cancel.reason" class="input" maxlength="500" required></div>
    <p class="hint">Неоплаченный счёт отзовём, вещь и ткань можно будет отдать без оплаты. Возврат денег оформите после отмены.</p>
    <FieldError v-if="cancel.hasErrors">{{ cancel.errors.reason }}</FieldError>
    <div><button class="btn" :disabled="cancel.processing">Отменить заказ № {{ id }}</button></div>
  </form>
  <form v-if="billing.refundable && (more || !billing.refunds.length)" class="panel" @submit.prevent="sendRefund">
    <h4>Вернуть деньги</h4>
    <p class="hint">Можно вернуть {{ money(billing.refundable) }}. До начала работы, если ткань не куплена, и по вине ателье
      возвращаем всё. Во время первого этапа удерживаем материалы и сделанную работу. Завершённый первый этап не возвращаем.
      <template v-if="manual">Внесённые вручную {{ money(manual) }} через ЮKassa вернуть нельзя.</template>
      <template v-if="billing.receipts.length && !billing.refunds.length">Верните деньги до отметки о выдаче: после неё на всю
        оставшуюся сумму уйдёт чек «полный расчёт».</template></p>
    <div class="field"><label for="p-withheld">Удержать, ₽ <span class="opt">— если вернуть всё, поставьте 0</span></label>
      <input id="p-withheld" v-model="refund.withheld" class="input" inputmode="decimal" required></div>
    <div class="field"><label for="p-why">Расчёт удержания <span class="opt">— его увидит клиент</span></label>
      <textarea id="p-why" v-model="refund.reason" class="textarea" rows="3" maxlength="1000" required
        placeholder="Например: ткань 3 000 ₽, лекала 2 000 ₽"></textarea></div>
    <FieldError v-if="refund.hasErrors">{{ refund.errors.withheld || refund.errors.reason || 'Обновите страницу и повторите' }}</FieldError>
    <div><button class="btn" :disabled="refund.processing || back === null">{{ back === null ? 'Вернуть' : 'Вернуть ' + money(back) }}</button></div>
  </form>

  <template v-if="billing.receipts.length">
    <h4>Чеки</h4>
    <dl class="money">
      <template v-for="item in billing.receipts" :key="item.id">
        <dt :class="{ bad: item.state === 'failed' }">{{ RECEIPT[item.kind] }}<small>{{ RECEIPT_STATE[item.state] }}</small></dt>
        <dd>{{ money(item.amount) }}</dd>
      </template>
    </dl>
    <div v-for="item in billing.receipts.filter(r => r.error)" :key="'e' + item.id" class="trouble">
      <FieldError>{{ item.error }}</FieldError>
      <template v-if="item.state === 'failed'">
        <button type="button" class="btn ghost sm" :disabled="act.processing" @click="receipt(item.id, 'retry')">
          {{ item.kind === 'closing' ? 'Отправить чек снова' : 'Проверить чек снова' }}</button>
        <button type="button" class="link" :disabled="act.processing" @click="receipt(item.id, 'manual')">Чек оформлен в кассе вручную</button>
      </template>
    </div>
  </template>
</template>
