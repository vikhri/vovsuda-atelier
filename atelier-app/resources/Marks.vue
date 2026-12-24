<script setup lang="ts">
import { computed } from 'vue'
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import type { Receipt } from './format'
/** Отметки о получении вещи и выдаче изделия и отмена последней отметки. */
const props = defineProps<{
  id: number; receipt: Receipt; onLabel?: boolean
  states: Record<string, string>; inboundStates: Record<string, string>
}>()
const MARK: Record<string, string> = {
  issue: 'Выдано', send: 'Передано в доставку', deliver: 'Доставлено', receive: 'Вещь в ателье',
}
const url = () => '/atelier/orders/' + props.id + '/handover'
const mark = useForm({ mark: '' })
const back = useForm({ field: '', change: 0 })
const busy = computed(() => mark.processing || back.processing)
function put(name: string) {
  mark.mark = name
  mark.post(url(), { preserveScroll: true })
}
function revert(field: 'handover_state' | 'inbound_state') {
  back.field = field
  back.change = props.receipt.undo[field]!.id
  back.post(url() + '/undo', { preserveScroll: true })
}
</script>

<template>
  <button v-for="(name, index) in receipt.marks" :key="name" type="button" class="btn"
    :class="!onLabel ? 'ghost sm' : index ? 'outline-light' : 'light'" :disabled="busy" @click="put(name)">{{ MARK[name] }}</button>
  <button v-if="receipt.undo.handover_state" type="button" class="link" :disabled="busy"
    @click="revert('handover_state')">Отменить «{{ states[receipt.state!] }}»</button>
  <button v-if="receipt.undo.inbound_state" type="button" class="link" :disabled="busy"
    @click="revert('inbound_state')">Отменить «{{ inboundStates[receipt.inbound!] }}»</button>
  <FieldError v-if="mark.hasErrors || back.hasErrors">{{ mark.errors.mark || back.errors.change || 'Обновите страницу и повторите' }}</FieldError>
</template>
