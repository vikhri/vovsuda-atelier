<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import type { Order } from './format'
/** Кнопки смены стадии. На ярлыке — светлые, main выделяет главный переход. */
const props = defineProps<{ order: Order; stages: Record<string, string>; onLabel?: boolean; main?: string }>()
const move = useForm({ from: '', to: '' })
const back = useForm({ change: 0 })
const url = () => '/atelier/orders/' + props.order.id + '/stage'
function go(to: string) {
  move.from = props.order.stage
  move.to = to
  move.post(url(), { preserveScroll: true })
}
function revert() {
  back.change = props.order.undo!.id
  back.post(url() + '/undo', { preserveScroll: true })
}
const look = (to: string) => !props.onLabel ? 'ghost sm' : to === props.main ? 'light' : 'outline-light'
const sorted = () => [...props.order.moves].sort((a, b) => Number(b === props.main) - Number(a === props.main))
</script>

<template>
  <button v-for="to in sorted()" :key="to" type="button" class="btn" :class="look(to)"
    :disabled="move.processing || back.processing" @click="go(to)">{{ stages[to] ?? to }}</button>
  <button v-if="order.undo" type="button" class="link" :disabled="move.processing || back.processing"
    @click="revert">Вернуть в «{{ stages[order.undo.to] ?? order.undo.to }}»</button>
  <FieldError v-if="move.hasErrors || back.hasErrors">{{ move.errors.to || back.errors.change || 'Обновите страницу и повторите' }}</FieldError>
</template>
