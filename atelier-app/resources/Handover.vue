<script setup lang="ts">
import { computed } from 'vue'
import { useForm } from '@inertiajs/vue3'
import { changedAt, type Receipt } from './format'

const props = defineProps<{
  id: number; receipt: Receipt; admin: boolean; balance?: number
  methods: Record<string, string>; states: Record<string, string>; inboundStates: Record<string, string>
}>()
const MARK: Record<string, string> = {
  issue: 'Выдано', send: 'Передано в доставку', deliver: 'Доставлено', receive: 'Вещь в ателье',
}
const url = () => '/atelier/orders/' + props.id + '/handover'
const mark = useForm({ mark: '' })
const back = useForm({ field: '', change: 0 })
const method = useForm({ method: '' })
const ship = useForm({ shipment: props.receipt.shipment ?? '' })
const busy = computed(() => mark.processing || back.processing || method.processing)
const pending = computed(() => props.receipt.method === 'pickup' ? 'Ещё не выдано' : 'Ещё не передано')
const money = (kopecks: number) => new Intl.NumberFormat('ru', { style: 'currency', currency: 'RUB' }).format(kopecks / 100)

function value(field: string, v: string | null) {
  if (field === 'handover_method') return props.methods[v!] ?? v
  if (field === 'handover_state') return v ? props.states[v] : 'без отметки'
  if (field === 'inbound_state') return props.inboundStates[v!] ?? v
  return v ?? 'не указано'
}
const FIELD: Record<string, string> = {
  handover_method: 'Способ', handover_state: 'Выдача', inbound_state: 'Вещь в ремонт', shipment: 'Отправление',
}
const opts = { preserveScroll: true }
const put = (name: string) => { mark.mark = name; mark.post(url(), opts) }
function revert(field: 'handover_state' | 'inbound_state') {
  back.field = field
  back.change = props.receipt.undo[field]!.id
  back.post(url() + '/undo', opts)
}
function choose(event: Event) {
  method.method = (event.target as HTMLSelectElement).value
  method.post(url() + '/method', opts)
}
</script>

<template>
  <section class="handover">
    <div v-if="receipt.inbound" class="row">Вещь в ремонт <b>{{ inboundStates[receipt.inbound] }}</b></div>
    <div class="row">Получение <b>{{ receipt.state ? states[receipt.state] : pending }}</b></div>
    <label v-if="admin && !receipt.state">Способ получения
      <select :value="receipt.method" :disabled="busy" @change="choose">
        <option v-for="(title, key) in methods" :key="key" :value="key">{{ title }}</option>
      </select>
    </label>
    <div v-else class="row">Способ <b>{{ methods[receipt.method] }}</b></div>
    <form v-if="admin && receipt.method === 'delivery'" class="ship"
      @submit.prevent="ship.post(url() + '/shipment', opts)">
      <label>Отправление · служба и номер, необязательно
        <input v-model="ship.shipment" maxlength="120">
      </label>
      <button class="outline" :disabled="ship.processing || ship.shipment === (receipt.shipment ?? '')">Сохранить</button>
    </form>
    <p v-if="admin && balance && receipt.marks.some(m => m === 'issue' || m === 'send')" role="alert">
      Остаток {{ money(balance) }} · выдачу это не блокирует
    </p>
    <div v-if="receipt.marks.length || receipt.undo.handover_state || receipt.undo.inbound_state" class="moves">
      <span v-if="receipt.marks.length">Отметить</span>
      <button v-for="name in receipt.marks" :key="name" type="button" class="outline" :disabled="busy"
        @click="put(name)">{{ MARK[name] }}</button>
      <button v-if="receipt.undo.handover_state" type="button" class="link" :disabled="busy"
        @click="revert('handover_state')">Отменить «{{ states[receipt.state!] }}»</button>
      <button v-if="receipt.undo.inbound_state" type="button" class="link" :disabled="busy"
        @click="revert('inbound_state')">Отменить «{{ inboundStates[receipt.inbound!] }}»</button>
    </div>
    <span v-if="mark.hasErrors || back.hasErrors || method.hasErrors || ship.hasErrors" role="alert">
      {{ mark.errors.mark || back.errors.change || method.errors.method || ship.errors.shipment || 'Обновите очередь' }}
    </span>
    <ol v-if="receipt.history.length" class="history" aria-label="История получения">
      <li v-for="(change, index) in receipt.history" :key="index">
        <time :datetime="change.created_at">{{ changedAt(change.created_at) }}</time>
        {{ FIELD[change.field] }}: {{ value(change.field, change.from) }} → {{ value(change.field, change.to) }}
        {{ change.revert ? '· возврат' : '' }} · {{ change.author }}
      </li>
    </ol>
  </section>
</template>
