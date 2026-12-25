<script setup lang="ts">
import { computed } from 'vue'
import { useForm } from '@inertiajs/vue3'
import Blk from './Blk.vue'
import FieldError from './FieldError.vue'
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import type { Order, Titles } from './format'
import type { Step } from './step'

/** Получение: вещь в ремонт, способ, отправление и отметки о выдаче. */
const props = defineProps<{ order: Order; admin: boolean; titles: Titles; now: Step }>()
const receipt = computed(() => props.order.handover)
const MARK: Record<string, string> = {
  issue: 'Отметить выдачу клиенту', send: 'Отметить передачу в доставку', deliver: 'Отметить, что доставлено', receive: 'Отметить, что вещь в ателье',
}
const url = () => '/atelier/orders/' + props.order.id + '/handover'
const opts = { preserveScroll: true }
const method = useForm({ method: '' })
const ship = useForm({ shipment: receipt.value.shipment ?? '' })
const mark = useForm({ mark: '' })
const back = useForm({ field: '', change: 0 })
const busy = computed(() => mark.processing || back.processing)
const errors = computed(() => method.errors.method || ship.errors.shipment || mark.errors.mark || back.errors.change)
function choose(event: Event) {
  const select = event.target as HTMLSelectElement
  method.method = select.value
  method.post(url() + '/method', { ...opts, onError: () => { select.value = receipt.value.method } })
}
function put(name: string) {
  mark.mark = name
  mark.post(url(), opts)
}
const undo = computed(() => (['handover_state', 'inbound_state'] as const).filter(field => receipt.value.undo[field]))
const undone = (field: 'handover_state' | 'inbound_state') => field === 'handover_state'
  ? props.titles.handoverStates[receipt.value.state!] : props.titles.inboundStates[receipt.value.inbound!]
function revert(field: 'handover_state' | 'inbound_state') {
  back.field = field
  back.change = receipt.value.undo[field]!.id
  back.post(url() + '/undo', opts)
}
</script>

<template>
  <Blk id="hand" :now="now.block === 'hand'">
    <template v-if="undo.length" #menu>
      <Menu class="dots" title="Получение" label="Ещё действия с получением" :disabled="busy">
        <template #trigger><Icon name="more" /></template>
        <button v-for="field in undo" :key="field" type="button" role="menuitem" class="menu-item" @click="revert(field)">
          <Icon name="back" small />Отменить отметку «{{ undone(field) }}»</button>
      </Menu>
    </template>
    <div class="stack">
      <dl class="kv">
        <template v-if="receipt.inbound"><dt>Вещь в ремонт</dt><dd>{{ titles.inboundStates[receipt.inbound] }}</dd></template>
        <dt>Изделие</dt><dd>{{ receipt.state ? titles.handoverStates[receipt.state] : receipt.method === 'pickup' ? 'Ещё не выдано' : 'Ещё не передано' }}</dd>
        <template v-if="!admin || receipt.state"><dt>Способ</dt><dd>{{ titles.methods[receipt.method] }}</dd></template>
      </dl>
      <div v-if="admin && !receipt.state" class="field">
        <label for="h-method">Способ получения</label>
        <select id="h-method" class="select" :value="receipt.method" :disabled="method.processing" @change="choose">
          <option v-for="(title, key) in titles.methods" :key="key" :value="key">{{ title }}</option>
        </select>
      </div>
      <form v-if="admin && receipt.method === 'delivery'" class="field" @submit.prevent="ship.post(url() + '/shipment', opts)">
        <label for="h-ship">Отправление <span class="opt">— служба и номер, необязательно</span></label>
        <div class="inline">
          <input id="h-ship" v-model="ship.shipment" class="input" maxlength="120">
          <button class="btn ghost" :disabled="ship.processing || ship.shipment === (receipt.shipment ?? '')">Сохранить</button>
        </div>
      </form>
      <p v-if="receipt.awaiting_payment" class="note">Ждём оплату. Изделие отдаём после полной оплаты.</p>
      <div v-if="receipt.marks.length" class="acts">
        <button v-for="name in receipt.marks" :key="name" type="button" class="btn" :class="{ ghost: now.main !== name }"
          :disabled="busy" @click="put(name)">{{ MARK[name] }}</button>
      </div>
      <FieldError v-if="method.hasErrors || ship.hasErrors || mark.hasErrors || back.hasErrors">{{ errors || 'Обновите страницу и повторите' }}</FieldError>
    </div>
  </Blk>
</template>
