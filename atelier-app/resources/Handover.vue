<script setup lang="ts">
import { computed } from 'vue'
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import Marks from './Marks.vue'
import type { Receipt } from './format'

const props = defineProps<{
  id: number; receipt: Receipt; admin: boolean; marks: boolean
  methods: Record<string, string>; states: Record<string, string>; inboundStates: Record<string, string>
}>()
const url = () => '/atelier/orders/' + props.id + '/handover'
const method = useForm({ method: '' })
const ship = useForm({ shipment: props.receipt.shipment ?? '' })
const pending = computed(() => props.receipt.method === 'pickup' ? 'Ещё не выдано' : 'Ещё не передано')
const opts = { preserveScroll: true }
function choose(event: Event) {
  const select = event.target as HTMLSelectElement
  method.method = select.value
  method.post(url() + '/method', { ...opts, onError: () => { select.value = props.receipt.method } })
}
</script>

<template>
  <dl class="kv">
    <template v-if="receipt.inbound"><dt>Вещь в ремонт</dt><dd>{{ inboundStates[receipt.inbound] }}</dd></template>
    <dt>Изделие</dt><dd>{{ receipt.state ? states[receipt.state] : pending }}</dd>
    <template v-if="!admin || receipt.state"><dt>Способ</dt><dd>{{ methods[receipt.method] }}</dd></template>
  </dl>
  <div v-if="admin && !receipt.state" class="field">
    <label for="h-method">Способ получения</label>
    <select id="h-method" class="select" :value="receipt.method" :disabled="method.processing" @change="choose">
      <option v-for="(title, key) in methods" :key="key" :value="key">{{ title }}</option>
    </select>
  </div>
  <form v-if="admin && receipt.method === 'delivery'" class="field" @submit.prevent="ship.post(url() + '/shipment', opts)">
    <label for="h-ship">Отправление <span class="opt">— служба и номер, необязательно</span></label>
    <div class="inline">
      <input id="h-ship" v-model="ship.shipment" class="input" maxlength="120">
      <button class="btn ghost" :disabled="ship.processing || ship.shipment === (receipt.shipment ?? '')">Сохранить</button>
    </div>
  </form>
  <div v-if="marks" class="acts"><Marks :id="id" :receipt="receipt" :states="states" :inbound-states="inboundStates" /></div>
  <FieldError v-if="method.hasErrors || ship.hasErrors">{{ method.errors.method || ship.errors.shipment || 'Обновите страницу и повторите' }}</FieldError>
</template>
