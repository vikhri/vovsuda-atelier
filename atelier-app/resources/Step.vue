<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'
import Bill from './Bill.vue'
import FieldError from './FieldError.vue'
import Marks from './Marks.vue'
import Stage from './Stage.vue'
import { changedAt, DECISION, INVOICE, lower, meetingTitle, money, whenLong, type Order, type Titles } from './format'
import { step } from './step'

/** Ярлык с главным следующим действием. Что именно показать, решает step.ts, права — сервер. */
const props = defineProps<{ order: Order; titles: Titles }>()
const now = computed(() => step(props.order))
const meeting = computed(() => now.value.meeting)
const ACTION: Record<string, string> = {
  confirm: 'Подтверждено клиентом', request: 'Просит перенос', move: 'Перенести',
  held: 'Примерка состоялась', noshow: 'Неявка',
}
const url = () => '/atelier/orders/' + props.order.id + '/meetings'
const propose = useForm({ starts_at: '' })
const act = useForm({ action: '', from: '', starts_at: '', note: '' })
const result = useForm({ decision: '', outcome: '' })
/** Открытая форма: перенос, запрос переноса или новая примерка. Остальные действия — одна кнопка. */
const asking = ref('')
const box = ref<HTMLElement>()
async function ask(name: string) {
  asking.value = name
  await nextTick()
  box.value?.querySelector<HTMLElement>('form input')?.focus()
}
watch(() => [meeting.value?.id, meeting.value?.status, props.order.stage, props.order.frozen].join(), () => { asking.value = '' }, { flush: 'sync' })

function run(action: string) {
  if ((action === 'move' || action === 'request') && asking.value !== action) {
    act.clearErrors()
    act.starts_at = meeting.value!.starts_at.replace(' ', 'T')
    act.note = ''
    return ask(action)
  }
  act.action = action
  act.from = meeting.value!.status
  act.post(url() + '/' + meeting.value!.id + '/status', { preserveScroll: true, onSuccess() {
    asking.value = ''
    act.reset()
  } })
}
const record = () => result.post(url() + '/' + meeting.value!.id + '/outcome', { preserveScroll: true, onSuccess() {
  const again = result.decision === 'again'
  result.reset()
  if (again && props.order.can_meet) ask('meet')
} })
const offer = () => propose.post(url(), { preserveScroll: true, onSuccess: () => propose.reset() })

const wish = computed(() => meeting.value?.status === 'reschedule' ? meeting.value.history.at(-1)?.note : null)
const title = computed(() => {
  const { order, titles } = props, m = meeting.value
  switch (now.value.kind) {
    case 'cancelled': return order.billing?.refundable && !order.billing.refunds.length ? 'Заказ отменён — решите о возврате денег' : 'Заказ отменён'
    case 'handed': return titles.handoverStates[order.handover.state!]
    case 'outcome': return 'Записать итог: ' + lower(meetingTitle(m!))
    case 'meeting': return m!.status === 'reschedule' ? 'Клиент просит перенести: ' + lower(meetingTitle(m!))
      : meetingTitle(m!) + ' · ' + titles.meetingStatuses[m!.status].toLowerCase()
    case 'bill': return order.stage === 'ready' ? 'Готово к выдаче — выставьте счёт' : 'Выставьте счёт за первый этап'
    case 'paying': return `Счёт выставлен: ${INVOICE[order.billing!.invoice!.kind]}, ${money(order.billing!.invoice!.amount)}`
    case 'inbound': return 'Ждём вещь от клиента'
  }
  return ({
    sewing: order.service === 'repair' ? 'В пошиве — назначьте примерку, если она нужна' : 'В пошиве — назначьте примерку',
    fixes: order.service === 'repair' ? 'Вносим правки' : 'Вносим правки — нужна следующая примерка',
    finishing: 'Финальная отделка', ready: 'Готово к выдаче',
  } as Record<string, string>)[order.stage] ?? titles.stages[order.stage]
})
const meta = computed(() => {
  const { order } = props, m = meeting.value
  switch (now.value.kind) {
    case 'cancelled': return order.billing?.cancel ? `${changedAt(order.billing.cancel.created_at)} · ${order.billing.cancel.reason}`
      : 'Вещь и ткань можно отдать без оплаты'
    case 'handed': return changedAt(order.handover.history.filter(h => h.field === 'handover_state').at(-1)!.created_at)
    case 'outcome': return 'Состоялась ' + whenLong(m!.starts_at)
    case 'meeting': return (m!.status === 'reschedule' ? 'Было: ' : '') + whenLong(m!.starts_at)
    case 'bill': return order.stage === 'ready' ? '' : 'Он оплачивается до начала работы'
    case 'paying': return order.billing!.invoice!.paying ? 'Клиент начал оплату' : 'Клиент видит его в кабинете'
  }
  return ''
})
</script>

<template>
  <div ref="box" class="step label on-taupe">
    <div>
      <p class="step-title">{{ title }}</p>
      <p v-if="meta" class="step-meta">{{ meta }}</p>
      <p v-if="wish" class="step-meta">Пожелание: «{{ wish }}»</p>
      <p v-if="order.handover.awaiting_payment" class="step-meta">Ждём оплату. Изделие отдаём после полной оплаты</p>
    </div>

    <form v-if="now.kind === 'outcome' && meeting!.decisions.length" @submit.prevent="record">
      <div class="field">
        <label for="s-outcome">Правки после примерки</label>
        <textarea id="s-outcome" v-model="result.outcome" class="textarea" rows="3" maxlength="2000" required
          placeholder="Например: талия −1 см, рукав короче на 1,5 см"></textarea>
      </div>
      <fieldset>
        <legend>Дальше</legend>
        <label v-for="decision in meeting!.decisions" :key="decision" class="choice">
          <input v-model="result.decision" type="radio" name="decision" :value="decision" required>
          <span><b>{{ DECISION[decision] }}</b>Стадия «{{ titles.stages[titles.decisions[decision]] }}»</span>
        </label>
      </fieldset>
      <FieldError v-if="result.hasErrors">{{ result.errors.outcome || result.errors.decision || 'Обновите страницу и повторите' }}</FieldError>
      <div><button class="btn" :disabled="result.processing">Записать итог</button></div>
    </form>

    <template v-else-if="now.kind === 'meeting'">
      <div v-if="!asking" class="acts">
        <button v-for="action in now.actions" :key="action" type="button" class="btn"
          :class="action === now.actions[0] ? 'light' : 'outline-light'" :disabled="act.processing" @click="run(action)">{{ ACTION[action] }}</button>
      </div>
      <form v-else @submit.prevent="run(asking)">
        <div v-if="asking === 'move'" class="field">
          <label for="s-move">Новое время</label>
          <input id="s-move" v-model="act.starts_at" class="input" type="datetime-local" required>
        </div>
        <div v-else class="field">
          <label for="s-wish">Пожелание клиента по времени</label>
          <input id="s-wish" v-model="act.note" class="input" maxlength="500" required>
        </div>
        <div class="acts">
          <button class="btn" :disabled="act.processing">{{ asking === 'move' ? 'Предложить новое время' : 'Записать запрос' }}</button>
          <button type="button" class="btn ghost" @click="asking = ''">Отмена</button>
        </div>
      </form>
      <FieldError v-if="act.hasErrors">{{ act.errors.action || act.errors.starts_at || 'Проверьте время и повторите' }}</FieldError>
    </template>

    <template v-else>
      <Bill v-if="now.kind === 'bill'" :id="order.id" :billing="order.billing!" :delivery="order.handover.method === 'delivery'" on-label />
      <form v-if="asking === 'meet' && order.can_meet" @submit.prevent="offer">
        <div class="field">
          <label for="s-time">Время следующей примерки</label>
          <input id="s-time" v-model="propose.starts_at" class="input" type="datetime-local" required>
        </div>
        <FieldError v-if="propose.hasErrors">{{ propose.errors.starts_at || 'Проверьте время' }}</FieldError>
        <div class="acts">
          <button class="btn" :disabled="propose.processing">Предложить время</button>
          <button type="button" class="btn ghost" @click="asking = ''">Отмена</button>
        </div>
      </form>
      <div class="acts">
        <Marks :id="order.id" :receipt="order.handover" :states="titles.handoverStates" :inbound-states="titles.inboundStates" on-label />
        <Stage v-if="now.main === 'ready'" :order="order" :stages="titles.stages" main="ready" on-label />
        <button v-if="order.can_meet && asking !== 'meet'" type="button" class="btn"
          :class="now.main === 'meet' ? 'light' : 'outline-light'" @click="ask('meet')">Назначить примерку</button>
        <Stage v-if="now.main !== 'ready'" :order="order" :stages="titles.stages" on-label />
      </div>
    </template>
  </div>
</template>
